import assert from "node:assert/strict";
import { test } from "node:test";
import { rehearse, statuses, verifyParity, type Legacy } from "./rehearsal.mts";

const a = "00000000-0000-4000-8000-000000000001";
const b = "00000000-0000-4000-8000-000000000002";
const base = {
  _id: "0123456789abcdef01234567", __v: 2,
  createdAt: new Date("2026-01-02T01:02:03.456Z"), updatedAt: new Date("2026-02-03T04:05:06.789Z"),
  fullName: "Synthetic Example", businessName: "Example", industry: "retail", aiEmployee: "nova",
};
const contact = {
  table: "contact_messages",
  doc: {
    ...base, status: "follow-up", internalNote: "",
    workEmail: "sales@example.invalid", message: "Synthetic enquiry", reason: "pricing",
    phone: "", website: "https://example.invalid",
  },
} satisfies Legacy;
const demo = {
  table: "demo_requests",
  doc: {
    ...base, status: "scheduled", internalNote: "Synthetic note", email: "sales@example.invalid",
    preferredDate: "next week", businessNeed: "Synthetic example", demoMethod: "video",
  },
} satisfies Legacy;

test("round trips legacy fields and timestamps without interpreting preferences as bookings", () => {
  const rows = rehearse(a, [contact, demo]);
  assert.equal(rows[0]!.legacy_id, base._id);
  assert.equal(rows[0]!.created_at, "2026-01-02T01:02:03.456Z");
  assert.equal(rows[0]!.legacy_fields.internalNote, "");
  assert.equal(rows[1]!.legacy_fields.preferredDate, "next week");
  assert.equal(Object.hasOwn(rows[1]!.legacy_fields, "whatsapp"), false);
  verifyParity(a, [contact, demo], rows.reverse());
});

test("retains each legacy status and accepts missing optional fields and version", () => {
  for (const status of statuses.contact_messages) {
    const one = { ...contact, doc: { ...contact.doc, status } };
    verifyParity(a, [one], rehearse(a, [one]));
  }
  for (const status of statuses.demo_requests) {
    const { _id, createdAt, updatedAt, fullName } = base;
    const one = { ...demo, doc: { _id, createdAt, updatedAt, fullName, status, email: "demo@example.invalid" } };
    verifyParity(a, [one], rehearse(a, [one]));
  }
});

test("repeated exports are stable and matching ObjectIds in different tables or tenants stay distinct", () => {
  const rows = rehearse(a, [contact, demo]);
  assert.deepEqual(rows, rehearse(a, [contact, demo]));
  const ids = [...rows, ...rehearse(b, [contact, demo])].map(row => row.id);
  assert.equal(new Set(ids).size, 4);
  assert.match(ids[0]!, /^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.throws(() => rehearse(a, [contact, contact]), /duplicate/i);
});

test("refuses invalid identities, status drift, malformed shapes and tenant fields in legacy data", () => {
  assert.throws(() => rehearse("", [contact]), /tenant/i);
  for (const change of [{ _id: "bad" }, { status: "new" }, { message: "" }, { tenant_id: b }, { __v: -1 }]) {
    const bad = { ...contact, doc: { ...contact.doc, ...change } } as Legacy;
    assert.throws(() => rehearse(a, [bad]), /legacy|status/i);
  }
});

test("rejects dropped, duplicated, extra, reassigned or altered rows before rollback", () => {
  const source = [contact, demo];
  const rows = rehearse(a, source);
  const first = rows[0]!;
  const second = rows[1]!;
  for (const target of [
    [first], [first, first], [...rows, second], rehearse(b, source),
    [{ ...first, tenant_id: b }, second],
    [first, { ...second, legacy_id: "b".repeat(24) }],
    [first, { ...second, legacy_fields: { ...second.legacy_fields, internalNote: "changed" } }],
    [{ ...first, updated_at: first.created_at }, second],
    [{ ...first, status: "archived" as const }, second],
  ]) assert.throws(() => verifyParity(a, source, target), /mismatch/i);
});
