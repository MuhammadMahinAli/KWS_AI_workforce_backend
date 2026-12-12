import { randomUUID } from "node:crypto";
import { connection, model, Schema, type ClientSession, type InferSchemaType } from "mongoose";
import { z } from "zod";
import { missing } from "../agents";
import type { Principal } from "../identity";
import { attemptView, getAttempt } from "../sales/attempts";
import { consentSchema, eligible, simulationCents } from "../sales/contracts";
import { Campaign, Consent, Job, Lead } from "../sales/models";
import { conflict, findCampaign, stopCampaignQueue } from "../sales/queue";

export const followUpInput = z.strictObject({
  attemptId: z.uuid(),
  key: z.uuid(),
  scheduledAt: z.iso.datetime({ offset: true }),
});
export const confirmFollowUp = z.strictObject({ evidenceRef: consentSchema.shape.evidenceRef });
export const followUpView = followUpInput.omit({ key: true }).extend({
  id: z.uuid(),
  status: z.enum(["awaiting_approval", "scheduled", "cancelled"]),
  nextAction: z.literal("callback"),
  mode: z.literal("simulation"),
  leadId: z.uuid(),
  conversationId: z.uuid().optional(),
  campaignId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  jobStatus: z.enum(["queued", "reserved", "simulated", "cancelled"]).optional(),
});

const text = { type: String, required: true } as const;
const schema = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: text,
  attemptId: text,
  key: text,
  leadId: text,
  conversationId: String,
  scheduledAt: { type: Date, required: true },
  status: { ...text, enum: followUpView.shape.status.options, default: "awaiting_approval" },
  consentId: { type: String, select: false },
  campaignId: String,
  jobId: String,
  approvedBy: String,
  cancelledBy: String,
}, { timestamps: true });
schema.index({ organizationId: 1, key: 1 }, { unique: true });
schema.index({ organizationId: 1, updatedAt: -1 });
export const FollowUp = model("BillieFollowUp", schema);

schema.index({ organizationId: 1, status: 1, scheduledAt: 1 });

type Row = InferSchemaType<typeof schema>;
type Attempt = z.infer<typeof attemptView>;
function view(row: Row, jobStatus?: string) {
  return followUpView.parse({
    id: row._id, attemptId: row.attemptId, status: row.status, leadId: row.leadId,
    scheduledAt: row.scheduledAt.toISOString(), nextAction: "callback", mode: "simulation",
    conversationId: row.conversationId ?? undefined, campaignId: row.campaignId ?? undefined, jobId: row.jobId ?? undefined, jobStatus,
  });
}
function future(instant: Date) {
  const elapsed = instant.getTime() - Date.now();
  if (!Number.isFinite(elapsed) || elapsed <= 0 || elapsed > 90 * 86_400_000) conflict("INVALID_SCHEDULE");
}
function completed(attempt: Attempt) {
  if (attempt.status !== "completed" || !attempt.endedAt) conflict("CALL_INCOMPLETE");
  return new Date(attempt.endedAt);
}
async function find(organizationId: string, id: string, session: ClientSession) {
  return await FollowUp.findOne({ organizationId, _id: id }).select("+consentId").session(session) ?? missing();
}

export async function draftFollowUp(organizationId: string, input: z.infer<typeof followUpInput>) {
  const { attemptId, key } = input;
  const scheduledAt = new Date(input.scheduledAt);
  const filter = { organizationId, key };
  const prior = await FollowUp.findOne(filter).lean();
  if (prior) {
    if (prior.attemptId !== attemptId || prior.scheduledAt.getTime() !== scheduledAt.getTime()) conflict("IDEMPOTENCY_CONFLICT");
    return view(prior);
  }
  future(scheduledAt);
  const attempt = await getAttempt(organizationId, attemptId);
  completed(attempt);
  const row = await FollowUp.findOneAndUpdate(filter, {
    $setOnInsert: { attemptId, leadId: attempt.leadId, conversationId: attempt.conversationId, scheduledAt },
  }, { upsert: true, returnDocument: "after" });
  if (row.attemptId !== attemptId || row.scheduledAt.getTime() !== scheduledAt.getTime()) conflict("IDEMPOTENCY_CONFLICT");
  return view(row);
}

export async function listFollowUps(organizationId: string) {
  const rows = await FollowUp.find({ organizationId }).sort({ updatedAt: -1 }).limit(50).lean();
  const jobIds = rows.flatMap(row => row.jobId ? [row.jobId] : []);
  const jobs = await Job.find({ organizationId, _id: { $in: jobIds } }).select("_id status").lean();
  const status = new Map(jobs.map(job => [job._id, job.status]));
  return rows.map(row => view(row, row.jobId ? status.get(row.jobId) : undefined));
}

export async function scheduleFollowUp(who: Principal, id: string, evidenceRef: string) {
  const { organizationId } = who;
  return connection.transaction(async session => {
    const row = await find(organizationId, id, session);
    if (row.status === "cancelled") conflict("FOLLOW_UP_CANCELLED");
    const evidence = { organizationId, leadId: row.leadId, kind: "requested_callback", channel: "voice", evidenceRef } as const;
    if (row.status === "scheduled") {
      if (!await Consent.exists({ ...evidence, _id: row.consentId }).session(session)) conflict("IDEMPOTENCY_CONFLICT");
      return view(row);
    }
    future(row.scheduledAt);
    const attempt = await getAttempt(organizationId, row.attemptId, session);
    const endedAt = completed(attempt);
    const lead = await Lead.findOne({ organizationId, _id: row.leadId }).select("+permissionReceiptId").session(session) ?? missing();
    if (!eligible(lead) || lead.permission !== "requested_callback" || !lead.permissionReceiptId) conflict("CALLBACK_REQUEST_REQUIRED");
    const receipt = await Consent.exists({
      ...evidence, _id: lead.permissionReceiptId, createdAt: { $gte: endedAt },
    }).session(session);
    if (!receipt) conflict("CALLBACK_REQUEST_REQUIRED");
    if (await Job.exists({
      organizationId, leadId: row.leadId, status: { $in: ["queued", "reserved"] },
    }).session(session)) conflict("CALLBACK_PENDING");

    // Give the founder-approved follow-up its own single-job budget and preserve the parent campaign's reviewed limit.
    const previous = await findCampaign(organizationId, attempt.campaignId, session);
    if (previous.status === "stopped") conflict("CAMPAIGN_STOPPED");
    if (previous.status === "paused") conflict("CAMPAIGN_PAUSED");
    const root = previous.parentCampaignId
      ? await findCampaign(organizationId, previous.parentCampaignId, session) : previous;
    if (root.status === "stopped") conflict("CAMPAIGN_STOPPED");
    if (root.status === "paused") conflict("CAMPAIGN_PAUSED");
    // Both an emergency stop and follow-up approval write these rows.
    await Campaign.updateMany({ organizationId, _id: { $in: [root._id, previous._id] } },
      { $inc: { followUpRevision: 1 } }, { session });
    lead.revision++;
    await lead.save({ session });
    const campaign = await new Campaign({
      _id: row._id, organizationId, name: "Follow-up " + row._id,
      agentId: previous.agentId, agentVersion: previous.agentVersion, strategyId: previous.strategyId,
      parentCampaignId: root._id, approvedPlan: true, queued: 1,
      budgetCents: simulationCents, concurrency: 1, simulationScenario: previous.simulationScenario,
    }).save({ session });
    const job = await new Job({
      organizationId, campaignId: campaign._id, leadId: row.leadId, key: row._id,
      scheduledAt: row.scheduledAt, consentId: receipt._id,
    }).save({ session });
    row.status = "scheduled";
    row.campaignId = campaign._id;
    row.jobId = job._id;
    row.consentId = receipt._id;
    row.approvedBy = who.memberId;
    return view(await row.save({ session }));
  });
}

export async function cancelFollowUp(who: Principal, id: string) {
  const { organizationId } = who;
  return connection.transaction(async session => {
    const row = await find(organizationId, id, session);
    if (row.status === "cancelled") return view(row);
    if (row.campaignId && row.jobId) {
      const campaign = await findCampaign(organizationId, row.campaignId, session);
      const job = await Job.findOne({ organizationId, campaignId: row.campaignId, _id: row.jobId }).session(session) ?? missing();
      if (job.status === "simulated") conflict("FOLLOW_UP_ALREADY_COMPLETED");
      await stopCampaignQueue(campaign, session);
    }
    row.status = "cancelled";
    row.cancelledBy = who.memberId;
    return view(await row.save({ session }));
  });
}
