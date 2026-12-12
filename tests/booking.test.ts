import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { BookingService } from "../src/workforce/booking";
import { SyntheticCalendar } from "../src/workforce/booking/synthetic";

const service = new BookingService();
const org = randomUUID();
const other = randomUUID();
const leadId = randomUUID();
const first = { start: "2090-01-01T23:30:00.000Z" };
const second = { start: "2090-01-02T00:00:00.000Z" };

describe("synthetic calendar", () => {
  it("validates organization scope before consulting the adapter", async () => {
    const calendar = new SyntheticCalendar();
    const lookup = vi.spyOn(calendar, "availability");
    const bookings = new BookingService(calendar);
    for (const invalid of ["", " ", "bad tenant", {} as unknown as string]) {
      await expect(bookings.availability(invalid))
        .rejects.toMatchObject({ status: 403, code: "INVALID_TENANT" });
    }
    expect(lookup).not.toHaveBeenCalled();
  });

  it("only accepts future UTC starts on the 30-minute grid", async () => {
    for (const start of [
      "2000-01-01T10:00:00Z", "2090-02-30T10:00:00Z", "2090-01-01T11:30:00+01:00",
      "2090-01-01T10:01:00Z", "2090-01-01T10:00:01Z", "2090-01-01T10:00:00.0001Z",
    ]) {
      await expect(service.addSlot(org, { start })).rejects.toMatchObject({ status: 400 });
    }
    expect(await service.availability(org)).toEqual([]);
  });

  it("persists adjacent slots, rejects duplicates, and orders upcoming availability", async () => {
    const next = await service.addSlot(org, second);
    const initial = await service.addSlot(org, first);
    expect(initial).toEqual({
      id: expect.any(String), ...first, end: second.start, simulated: true,
    });
    await expect(service.addSlot(org, { start: "2090-01-01T23:30:00Z" }))
      .rejects.toMatchObject({ status: 409, code: "SLOT_EXISTS" });
    expect(await new BookingService().availability(org)).toEqual([initial, next]);
  });

  it("isolates inventory, appointment history and idempotency keys by organization", async () => {
    const a = await service.addSlot(org, first);
    const b = await service.addSlot(other, first);
    const input = { slotId: a.id, leadId, key: "request-1" };
    await expect(service.book(other, input)).rejects.toMatchObject({ status: 404 });
    await expect(service.book(org, { ...input, leadId: "" })).rejects.toMatchObject({ status: 400 });
    await expect(service.book(org, { ...input, key: " " })).rejects.toMatchObject({ status: 400 });

    const receipt = await service.book(org, input);
    expect(receipt).toEqual({
      id: expect.any(String), slotId: a.id, start: a.start, end: a.end, leadId, simulated: true,
    });
    expect(await service.availability(org)).toEqual([]);
    expect(await service.availability(other)).toEqual([b]);
    expect(await service.list(other)).toEqual([]);
    await service.book(other, { ...input, slotId: b.id, leadId: randomUUID() });
    expect(await service.list(org)).toEqual([receipt]);
  });

  it("rejects a stale selection even if it appeared available earlier", async () => {
    const slot = await service.addSlot(org, first);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(first.start));
      expect(await service.availability(org)).toEqual([]);
      await expect(service.book(org, { slotId: slot.id, leadId, key: "late" }))
        .rejects.toMatchObject({ status: 409, code: "SLOT_UNAVAILABLE" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("reserves at most once when simultaneous callers select the same slot", async () => {
    const { id: slotId } = await service.addSlot(org, first);
    const outcomes = await Promise.allSettled([
      service.book(org, { slotId, leadId, key: "request-1" }),
      service.book(org, { slotId, leadId: randomUUID(), key: "request-2" }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === "rejected")?.reason)
      .toMatchObject({ status: 409, code: "SLOT_UNAVAILABLE" });
    expect(await service.list(org)).toHaveLength(1);
  });

  it("replays concurrent identical requests and rejects a changed lead", async () => {
    const { id: slotId } = await service.addSlot(org, first);
    const input = { slotId, leadId, key: "request-1" };
    const [a, b] = await Promise.all([service.book(org, input), service.book(org, input)]);
    expect(a).toEqual(b);
    await expect(service.book(org, { ...input, leadId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    expect(await service.list(org)).toEqual([a]);
  });

  it("keeps the losing slot available when one key races across two slots", async () => {
    const choices = await Promise.all([service.addSlot(org, first), service.addSlot(org, second)]);
    const outcomes = await Promise.allSettled(choices.map(({ id: slotId }) =>
      service.book(org, { slotId, leadId, key: "request-1" }),
    ));
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find((outcome) => outcome.status === "rejected")?.reason)
      .toMatchObject({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    expect(await service.availability(org)).toHaveLength(1);
    expect(await service.list(org)).toHaveLength(1);
  });

  it("reconciles a lost confirmation on retry without a duplicate reservation", async () => {
    const { id: slotId } = await service.addSlot(org, first);
    const input = { slotId, leadId, key: "request-1" };
    const adapter = new SyntheticCalendar();
    const book = adapter.book.bind(adapter);
    vi.spyOn(adapter, "book").mockImplementationOnce(async (...args) => {
      await book(...args);
      throw new Error("Synthetic network failure");
    });
    await expect(new BookingService(adapter).book(org, input)).rejects.toMatchObject({
      status: 503, code: "CALENDAR_UNAVAILABLE",
    });
    const receipt = await new BookingService().book(org, input);
    expect(await service.list(org)).toEqual([receipt]);
  });
});
