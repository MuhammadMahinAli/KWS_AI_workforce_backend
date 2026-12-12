import { afterEach, describe, expect, it, vi } from "vitest";
import { MockSipProvider, type SipCall } from "../src/workforce/voice/sip";
import { SalesService, type CampaignView } from "../src/workforce/sales";
import { Job } from "../src/workforce/sales/models";

const sales = new SalesService();
const org = "tenant-a";
const other = "tenant-b";
const fixture = {
  businessName: "Example Studio",
  phone: "+12025550101",
  source: "research",
  sourceRef: "approved-fixture-1",
  need: "Schedule a demo",
  decisionMaker: true,
} as const;
const campaign = {
  name: "Synthetic",
  agentId: "published-agent",
  budgetCents: 100,
  concurrency: 1,
};
const consent = { kind: "requested_callback", channel: "voice", evidenceRef: "receipt" } as const;
const suppression = { ...consent, kind: "opt_out", evidenceRef: "stop" } as const;
const due = "2026-01-01T12:00:00Z";
const callback = (campaignId: string, leadId: string, key = leadId) =>
  ({ campaignId, leadId, key, scheduledAt: due });

async function enqueue(c: CampaignView, phone = fixture.phone as string) {
  const lead = await sales.createLead(org, { ...fixture, phone });
  await sales.recordConsent(org, lead.id, { ...consent, evidenceRef: lead.id });
  return sales.scheduleCallback(org, callback(c.id, lead.id));
}

function pauseSimulator() {
  const receipt = Promise.withResolvers<SipCall>();
  const entered = Promise.withResolvers<void>();
  const spy = vi.spyOn(MockSipProvider.prototype, "dial").mockImplementationOnce(async () => {
    entered.resolve();
    return receipt.promise;
  });
  return {
    spy, entered: entered.promise,
    finish: () => receipt.resolve({ simulated: true, direction: "outbound", callId: "mock-receipt" }),
  };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("sales intake and permissions", () => {
  it("deduplicates by tenant and E.164, preserves provenance and requires affirmative evidence", async () => {
    const [lead, duplicate] = await Promise.all([
      sales.createLead(org, fixture), sales.createLead(org, fixture),
    ]);
    expect(lead).toEqual(duplicate);
    expect(lead).toMatchObject({ score: 100, eligible: false, stage: "research", permission: "none" });
    expect(lead).not.toHaveProperty("phone");
    expect(lead).not.toHaveProperty("sourceRef");
    const c = await sales.createCampaign(org, campaign);
    await expect(sales.scheduleCallback(org, callback(c.id, lead.id)))
      .rejects.toMatchObject({ code: "PERMISSION_REQUIRED" });
    await expect(sales.updateStage(org, lead.id, { stage: "qualified" }))
      .rejects.toMatchObject({ code: "INVALID_STAGE_CHANGE" });
    const granted = await sales.recordConsent(org, lead.id, { ...consent, kind: "opt_in_enquiry" });
    expect(granted).toMatchObject({ stage: "open", eligible: true, source: "research" });
    expect(granted).not.toHaveProperty("evidenceRef");
    await sales.recordConsent(org, lead.id, suppression);
    const replay = await sales.createLead(org, { ...fixture, source: "enquiry" });
    expect(replay).toMatchObject({ id: lead.id, source: "research", eligible: false, permission: "opt_out" });
    await expect(sales.recordConsent(org, lead.id, consent)).rejects.toMatchObject({ code: "SUPPRESSED" });
    expect(await sales.listLeads(org)).toHaveLength(1);
    const enquiry = await sales.createLead(other, { ...fixture, source: "enquiry" });
    expect(enquiry).toMatchObject({ eligible: false, permission: "none" });
    expect(enquiry.id).not.toBe(lead.id);
  });

  it("rejects unsupported channels, invalid sources, blank evidence, hidden grants and score overrides", async () => {
    const lead = await sales.createLead(org, fixture);
    for (const input of [{ ...consent, channel: "email" }, { ...consent, evidenceRef: " " }]) {
      await expect(sales.recordConsent(org, lead.id, input as typeof consent)).rejects.toThrow();
    }
    for (const input of [
      { ...fixture, source: "scraped" }, { ...fixture, phone: "2025550101" },
      { ...fixture, permission: "opt_in_enquiry" }, { ...fixture, score: 500 },
    ]) {
      await expect(sales.createLead(org, input as typeof fixture)).rejects.toThrow();
    }
    expect((await sales.getLead(org, lead.id)).eligible).toBe(false);
  });

  it("restricts tenant lookups, mutations, aggregate counts and callback references", async () => {
    const c = await sales.createCampaign(org, campaign);
    const job = await enqueue(c);
    const another = await sales.createCampaign(other, campaign);
    for (const op of [
      () => sales.getLead(other, job.leadId),
      () => sales.recordConsent(other, job.leadId, suppression),
      () => sales.updateStage(other, job.leadId, { stage: "lost" }),
      () => sales.scheduleCallback(other, callback(another.id, job.leadId)),
      () => sales.stopCampaign(other, c.id),
      () => sales.listJobs(other, c.id),
      () => sales.dispatchNext(other, c.id),
    ]) await expect(op()).rejects.toMatchObject({ status: 404 });
    expect(await sales.summary(other)).toMatchObject({ leads: 0, conversionRate: 0, simulated: 0 });
    expect(await sales.listCampaigns(other)).toEqual([another]);
    expect(await sales.getCampaign(org, c.id)).toMatchObject({ queued: 1 });
  });

  it("requires a distinct receipt for each lead and each permitted follow-up", async () => {
    const c = await sales.createCampaign(org, campaign);
    const first = await enqueue(c);
    const second = await sales.createLead(org, { ...fixture, phone: "+12025550102", need: undefined });
    const oldReceipt = { ...consent, evidenceRef: first.leadId };
    await expect(sales.recordConsent(org, second.id, oldReceipt))
      .rejects.toMatchObject({ code: "RECEIPT_REUSED" });
    await sales.recordConsent(org, second.id, consent);
    await expect(sales.updateStage(org, second.id, { stage: "qualified" }))
      .rejects.toMatchObject({ code: "LOW_SCORE" });
    await sales.dispatchNext(org, c.id);
    expect(await sales.recordConsent(org, first.leadId, oldReceipt)).toMatchObject({ permission: "consumed" });
    await expect(sales.scheduleCallback(org, callback(c.id, first.leadId, "next")))
      .rejects.toMatchObject({ code: "PERMISSION_REQUIRED" });
    await sales.recordConsent(org, first.leadId, { ...consent, evidenceRef: "new" });
    expect(await sales.scheduleCallback(org, callback(c.id, first.leadId, "next")))
      .toMatchObject({ status: "queued" });
  });
});

describe("offline campaigns", () => {
  it("deduplicates retries, waits for scheduled time and atomically cancels on opt-out", async () => {
    const c = await sales.createCampaign(org, campaign);
    const lead = await sales.createLead(org, fixture);
    await sales.recordConsent(org, lead.id, consent);
    const input = { ...callback(c.id, lead.id), scheduledAt: "2099-01-01T00:00:00Z" };
    const [a, b] = await Promise.all([sales.scheduleCallback(org, input), sales.scheduleCallback(org, input)]);
    expect(a.id).toBe(b.id);
    expect(await sales.dispatchNext(org, c.id)).toBeNull();
    await expect(sales.scheduleCallback(org, callback(c.id, lead.id)))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    await expect(sales.scheduleCallback(org, { ...input, key: "another" }))
      .rejects.toMatchObject({ code: "CALLBACK_PENDING" });
    await sales.recordConsent(org, lead.id, suppression);
    expect(await sales.scheduleCallback(org, input)).toMatchObject({ id: a.id, status: "cancelled" });
    expect(await sales.getCampaign(org, c.id)).toMatchObject({ queued: 0, active: 0 });
  });

  it("serializes racing workers at the spend cap and reports CRM outcomes separately", async () => {
    const c = await sales.createCampaign(org, { ...campaign, concurrency: 2, budgetCents: 25 });
    const first = await enqueue(c);
    await enqueue(c, "+12025550102");
    const results = await Promise.allSettled([sales.dispatchNext(org, c.id), sales.dispatchNext(org, c.id)]);
    expect(results).toContainEqual(expect.objectContaining({
      status: "fulfilled", value: expect.objectContaining({ status: "simulated", callId: expect.stringMatching(/^mock-/) }),
    }));
    expect(results).toContainEqual(expect.objectContaining({
      status: "rejected", reason: expect.objectContaining({ code: "BUDGET_EXHAUSTED" }),
    }));
    expect(await sales.getCampaign(org, c.id)).toMatchObject({ queued: 1, active: 0, spentCents: 25 });
    expect((await sales.getLead(org, first.leadId)).stage).toBe("open");
    await sales.updateStage(org, first.leadId, { stage: "qualified" });
    expect((await sales.summary(org)).qualified).toBe(1);
    await sales.updateStage(org, first.leadId, { stage: "won" });
    expect(await sales.summary(org)).toEqual({
      leads: 2, qualified: 0, won: 1, simulated: 1, spentCents: 25, conversionRate: 0.5,
    });
  });

  it.each(["suppression", "stop"])("prevents a late receipt overriding %s and frees the reservation", async operation => {
    const c = await sales.createCampaign(org, campaign);
    await enqueue(c);
    await enqueue(c, "+12025550102");
    const barrier = pauseSimulator();
    const running = sales.dispatchNext(org, c.id);
    await barrier.entered;
    expect(await sales.getCampaign(org, c.id)).toMatchObject({ queued: 1, active: 1, reservedCents: 25 });
    expect(await sales.dispatchNext(org, c.id)).toBeNull();
    expect(barrier.spy).toHaveBeenCalledTimes(1);
    if (operation === "suppression") {
      const reserved = (await sales.listJobs(org, c.id)).find(job => job.status === "reserved");
      await sales.recordConsent(org, reserved!.leadId, suppression);
    } else {
      await sales.stopCampaign(org, c.id);
      await expect(sales.dispatchNext(org, c.id)).rejects.toMatchObject({ code: "CAMPAIGN_STOPPED" });
      expect(await sales.createCampaign(org, campaign)).toMatchObject({ status: "stopped" });
    }
    barrier.finish();
    expect(await running).toBeNull();
    expect(await sales.getCampaign(org, c.id)).toMatchObject({
      queued: operation === "stop" ? 0 : 1, active: 0, spentCents: 0, reservedCents: 0,
    });
  });

  it("bounds recovery attempts for expired simulator leases", async () => {
    const c = await sales.createCampaign(org, campaign);
    const job = await enqueue(c);
    const spy = vi.spyOn(MockSipProvider.prototype, "dial").mockRejectedValue(new Error("offline"));
    for (let n = 0; n < 3; n++) {
      await expect(sales.dispatchNext(org, c.id)).rejects.toMatchObject({ code: "SIMULATOR_UNAVAILABLE" });
      await Job.updateOne({ organizationId: org, _id: job.id }, { $set: { leaseUntil: new Date(0) } });
    }
    expect(await sales.dispatchNext(org, c.id)).toBeNull();
    expect(spy).toHaveBeenCalledTimes(3);
    expect(await sales.listJobs(org, c.id)).toMatchObject([{ status: "cancelled" }]);
    expect(await sales.getCampaign(org, c.id)).toMatchObject({ active: 0, reservedCents: 0, spentCents: 0 });
  });
});

describe("sales authority and replay boundaries", () => {
  it("requires a scalar tenant and resource identity even for internal callers", async () => {
    const lead = await sales.createLead(org, fixture);
    const c = await sales.createCampaign(org, campaign);
    const invalid = {} as unknown as string;
    for (const op of [
      () => sales.summary(invalid),
      () => sales.listCampaigns(""),
      () => sales.getLead(" ", lead.id),
      () => sales.getCampaign(org, invalid),
      () => sales.recordConsent(org, " ", consent),
      () => sales.listJobs(invalid, c.id),
    ]) await expect(op()).rejects.toMatchObject({ status: expect.any(Number) });
    expect(await sales.getLead(org, lead.id)).toEqual(lead);
  });

  it("allows only one lead to claim the same opt-in receipt under contention", async () => {
    const a = await sales.createLead(org, fixture);
    const b = await sales.createLead(org, { ...fixture, phone: "+12025550102" });
    const outcomes = await Promise.allSettled([a, b].map(lead =>
      sales.recordConsent(org, lead.id, { ...consent, kind: "opt_in_enquiry" }),
    ));
    expect(outcomes.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.find(result => result.status === "rejected")?.reason)
      .toMatchObject({ status: 409, code: "RECEIPT_REUSED" });
    expect((await sales.listLeads(org)).filter(lead => lead.eligible)).toHaveLength(1);
  });

  it("closes a lead and releases its pending reservation across campaigns", async () => {
    const first = await sales.createCampaign(org, campaign);
    const second = await sales.createCampaign(org, { ...campaign, name: "Another" });
    const job = await enqueue(first);
    await expect(sales.scheduleCallback(org, callback(second.id, job.leadId, "second")))
      .rejects.toMatchObject({ code: "CALLBACK_PENDING" });
    await sales.updateStage(org, job.leadId, { stage: "lost" });
    expect(await sales.getCampaign(org, first.id)).toMatchObject({ queued: 0, active: 0 });
    expect(await sales.listJobs(org, first.id)).toMatchObject([{ status: "cancelled" }]);
    expect(await sales.dispatchNext(org, first.id)).toBeNull();
    await expect(sales.scheduleCallback(org, callback(second.id, job.leadId, "another")))
      .rejects.toMatchObject({ code: "PERMISSION_REQUIRED" });
    await expect(sales.recordConsent(org, job.leadId, consent)).rejects.toMatchObject({ code: "LEAD_CLOSED" });
  });
});
