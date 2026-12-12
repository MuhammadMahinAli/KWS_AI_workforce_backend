import { model, Schema, type ClientSession, type InferSchemaType } from "mongoose";
import { z } from "zod";
import { missing } from "../agents";

const nonnegative = z.int().nonnegative();
const states = ["reserved", "completed", "failed", "cancelled", "expired"] as const;
const failures = ["PROVIDER_UNAVAILABLE", "SCENARIO_UNAVAILABLE", "LEASE_EXPIRED", "CAMPAIGN_STOPPED", "CONSENT_REVOKED", "LEAD_CLOSED"] as const;
const count = z.string().regex(/^(?:[1-9]|[1-4][0-9]|50)$/);
export const attemptQuery = z.strictObject({ campaignId: z.uuid().optional(), after: z.uuid().optional(), limit: count.default("20") });
export const attemptView = z.strictObject({
  id: z.uuid(),
  campaignId: z.uuid(),
  jobId: z.uuid(),
  leadId: z.uuid(),
  strategyId: z.uuid().optional(),
  agentId: z.uuid(),
  mode: z.literal("simulation"),
  number: z.int().positive(),
  status: z.enum(states),
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().optional(),
  durationMs: nonnegative.optional(),
  failureCode: z.enum(failures).optional(),
  estimatedCents: nonnegative,
  settledCents: nonnegative,
  conversationId: z.uuid().optional(),
});
export const attemptPage = z.strictObject({ items: z.array(attemptView).max(50), next: z.uuid().nullable() });

const text = { type: String, required: true } as const;
const schema = new Schema({
  _id: text,
  organizationId: text,
  campaignId: text,
  jobId: text,
  leadId: text,
  agentId: text,
  strategyId: String,
  number: { type: Number, required: true },
  status: { ...text, enum: states, default: "reserved" },
  startedAt: { type: Date, required: true },
  endedAt: Date,
  failureCode: { type: String, enum: failures },
  estimatedCents: { type: Number, required: true },
  settledCents: { type: Number, required: true, default: 0 },
  conversationId: String,
  expiresAt: { type: Date, required: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ organizationId: 1, startedAt: -1, _id: -1 });
schema.index({ organizationId: 1, endedAt: -1 });
schema.index({ organizationId: 1, campaignId: 1, startedAt: -1, _id: -1 });
schema.index({ organizationId: 1, jobId: 1, number: 1 }, { unique: true });
export const Attempt = model("SalesCallAttempt", schema);
type AttemptRow = InferSchemaType<typeof schema>;
type Outcome = Pick<AttemptRow, "failureCode" | "settledCents" | "conversationId"> & {
  status: Exclude<AttemptRow["status"], "reserved">;
};

export async function startAttempt(input: Pick<AttemptRow,
  "_id" | "organizationId" | "campaignId" | "jobId" | "leadId" | "agentId" | "strategyId" |
  "number" | "startedAt" | "estimatedCents">, session: ClientSession) {
  const expiresAt = new Date(input.startedAt.getTime() + 90 * 86_400_000);
  await new Attempt({ ...input, expiresAt }).save({ session });
}

export async function finishAttempt(organizationId: string, id: string | null | undefined,
  outcome: Partial<Outcome> & Pick<Outcome, "status">, session?: ClientSession) {
  if (!id) return;
  await Attempt.updateOne({ organizationId, _id: id, status: "reserved" },
    { $set: { ...outcome, endedAt: new Date() } }, { session });
}

export async function stopAttempts(organizationId: string, campaignIds: string[], session: ClientSession) {
  await Attempt.updateMany({ organizationId, campaignId: { $in: campaignIds }, status: "reserved" },
    { $set: { status: "cancelled", failureCode: "CAMPAIGN_STOPPED", endedAt: new Date() } }, { session });
}

function view(row: AttemptRow) {
  const { _id: id, campaignId, jobId, leadId, strategyId, agentId, number, status, startedAt,
    endedAt, failureCode, estimatedCents, settledCents, conversationId } = row;
  return attemptView.parse({
    id, campaignId, jobId, leadId, strategyId: strategyId ?? undefined, agentId, number,
    status, mode: "simulation", startedAt: startedAt.toISOString(), endedAt: endedAt?.toISOString(),
    durationMs: endedAt ? Math.max(0, endedAt.getTime() - startedAt.getTime()) : undefined,
    failureCode: failureCode ?? undefined, estimatedCents, settledCents, conversationId: conversationId ?? undefined,
  });
}

function scope(organizationId: string, campaignId?: string) {
  return { organizationId, expiresAt: { $gt: new Date() }, ...(campaignId && { campaignId }) };
}

export async function listAttempts(organizationId: string, input: z.infer<typeof attemptQuery>) {
  const query = scope(organizationId, input.campaignId);
  const cursor = input.after
    ? await Attempt.findOne({ ...query, _id: input.after }).select("_id startedAt").lean() ?? missing()
    : null;
  const limit = Number(input.limit);
  const range = cursor ? { $or: [
    { startedAt: { $lt: cursor.startedAt } },
    { startedAt: cursor.startedAt, _id: { $lt: cursor._id } },
  ] } : {};
  const rows = await Attempt.find({ ...query, ...range }).sort({ startedAt: -1, _id: -1 })
    .limit(limit + 1).maxTimeMS(2000).lean();
  return { items: rows.slice(0, limit).map(view), next: rows.length > limit ? rows[limit - 1]._id : null };
}

export async function getAttempt(organizationId: string, id: string, session?: ClientSession) {
  const row = await Attempt.findOne({ ...scope(organizationId), _id: id }).session(session ?? null).lean() ?? missing();
  return view(row);
}
