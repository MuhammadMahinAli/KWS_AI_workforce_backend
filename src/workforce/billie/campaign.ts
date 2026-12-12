import { randomUUID } from "node:crypto";
import { connection, model, Schema, type ClientSession, type InferSchemaType } from "mongoose";
import type { z } from "zod";
import { missing, resolveAgent } from "../agents";
import { ApiError } from "../errors";
import { digest, type Principal } from "../identity";
import { eligible, simulationCents } from "../sales/contracts";
import { Campaign, Job, Lead, type LeadRecord } from "../sales/models";
import { conflict } from "../sales/queue";
import { getStrategy } from "./strategy";
import {
  campaignDraftView, campaignReview, campaignSettings, type createCampaignDraft, type editCampaignDraft,
} from "./campaign-contract";

const text = { type: String, required: true } as const;
const schema = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: text,
  strategyId: text,
  strategyRevision: { type: Number, required: true },
  agentId: text,
  agentVersion: { type: Number, required: true },
  revision: { type: Number, required: true, default: 1 },
  settings: { type: Schema.Types.Mixed, required: true },
  stage: { ...text, enum: campaignDraftView.shape.stage.options, default: "strategy" },
  review: Schema.Types.Mixed,
  reviewDigest: { type: String, select: false },
  approvedAt: Date,
  approvedBy: String,
  launchedBy: String,
  campaignId: String,
}, { timestamps: true });
schema.index({ organizationId: 1, updatedAt: -1 });
schema.index({ organizationId: 1, stage: 1, updatedAt: -1 });
export const Draft = model("BillieCampaignDraft", schema);

type DraftRecord = InferSchemaType<typeof schema>;
type Settings = z.infer<typeof campaignSettings>;
type ReviewRow = z.infer<typeof campaignReview>["prospects"][number];

function view(row: DraftRecord) {
  return campaignDraftView.parse({
    id: row._id, strategyId: row.strategyId, agentId: row.agentId, strategyRevision: row.strategyRevision,
    revision: row.revision, settings: row.settings, stage: row.stage, review: row.review,
    approvedAt: row.approvedAt?.toISOString(), campaignId: row.campaignId,
  });
}

function requireFuture(settings: Settings) {
  const when = new Date(settings.scheduledAt);
  const elapsed = when.getTime() - Date.now();
  if (elapsed <= 0 || elapsed > 90 * 86_400_000) {
    throw new ApiError(409, "INVALID_SCHEDULE", "Schedule a future time within 90 days.");
  }
  return when;
}

async function find(organizationId: string, id: string, session?: ClientSession) {
  return await Draft.findOne({ organizationId, _id: id }).select("+reviewDigest").session(session ?? null) ?? missing();
}

export async function createDraft(organizationId: string, input: z.infer<typeof createCampaignDraft>) {
  requireFuture(input.settings);
  const strategy = await getStrategy(organizationId, input.strategyId);
  await resolveAgent(organizationId, strategy.agentId, strategy.agentVersion);
  return view(await Draft.create({
    organizationId, strategyId: strategy.id, strategyRevision: strategy.revision,
    agentId: strategy.agentId, agentVersion: strategy.agentVersion, settings: input.settings,
  }));
}

export async function listDrafts(organizationId: string) {
  return (await Draft.find({ organizationId }).sort({ updatedAt: -1 }).limit(30).lean()).map(view);
}

export async function getDraft(organizationId: string, id: string) {
  return view(await find(organizationId, id));
}

export async function editDraft(organizationId: string, id: string, input: z.infer<typeof editCampaignDraft>) {
  requireFuture(input.settings);
  return connection.transaction(async session => {
    const row = await find(organizationId, id, session);
    if (row.stage === "launched" || row.revision !== input.revision) conflict("STALE_DRAFT");
    row.settings = input.settings;
    row.stage = "strategy";
    row.revision++;
    row.review = row.reviewDigest = row.approvedAt = row.approvedBy = undefined;
    return view(await row.save({ session }));
  });
}

function blocked(lead: LeadRecord | undefined, pending: boolean): ReviewRow["outcome"] | undefined {
  if (!lead) return "missing";
  if (lead.permission === "opt_out") return "opted_out";
  if (lead.stage === "won" || lead.stage === "lost") return "closed";
  if (!eligible(lead)) return "missing_consent";
  if (pending) return "callback_pending";
}

// Runs within the caller's transaction. The order of the immutable strategy breaks ties.
async function evaluate(row: DraftRecord, session: ClientSession) {
  const { organizationId, strategyId } = row;
  const strategy = await getStrategy(organizationId, strategyId, session);
  const settings = campaignSettings.parse(row.settings);
  const scheduledAt = requireFuture(settings);
  const ids = strategy.prospects.map(item => item.leadId);
  const leads = await Lead.find({ organizationId, _id: { $in: ids } }).session(session);
  const pending = new Set(await Job.distinct("leadId", {
    organizationId, leadId: { $in: ids }, status: { $in: ["queued", "reserved"] },
  }).session(session));
  const indexed = new Map(leads.map(lead => [lead._id, lead]));
  const selected: typeof leads = [];
  const prospects: ReviewRow[] = strategy.prospects.map(({ leadId, businessName }) => {
    const lead = indexed.get(leadId);
    let outcome = blocked(lead, pending.has(leadId));
    if (!outcome && lead) {
      if (selected.length >= settings.callLimit) outcome = "call_limit";
      else if ((selected.length + 1) * simulationCents > settings.budgetCents) outcome = "budget_limit";
      else {
        outcome = "selected";
        selected.push(lead);
      }
    }
    return { leadId, businessName, outcome: outcome ?? "missing" };
  });
  const counts = {
    selected: selected.length, blocked: prospects.length - selected.length,
    estimatedCents: selected.length * simulationCents, prospects,
  };
  // Bind the decision to the exact list and permission revision that the owner saw.
  const fingerprint = digest(JSON.stringify([row.revision, counts, selected.map(lead => [lead._id, lead.revision, lead.permission])]));
  return { settings, scheduledAt, selected, counts, fingerprint };
}

export async function reviewDraft(organizationId: string, id: string, revision: number) {
  return connection.transaction(async session => {
    const row = await find(organizationId, id, session);
    if (row.stage === "launched" || row.revision !== revision) conflict("STALE_DRAFT");
    const next = await evaluate(row, session);
    if (row.stage === "review" && row.reviewDigest === next.fingerprint) return view(row);
    row.review = { id: randomUUID(), createdAt: new Date().toISOString(), ...next.counts };
    row.reviewDigest = next.fingerprint;
    row.stage = "review";
    row.approvedAt = row.approvedBy = undefined;
    return view(await row.save({ session }));
  });
}

function requireReview(row: DraftRecord, reviewId: string) {
  if (!row.review || campaignReview.parse(row.review).id !== reviewId) conflict("STALE_REVIEW");
}

export async function approveDraft(who: Principal, id: string, reviewId: string) {
  return connection.transaction(async session => {
    const row = await find(who.organizationId, id, session);
    requireReview(row, reviewId);
    if (row.stage === "launch" || row.stage === "launched") return view(row);
    if (row.stage !== "review") conflict("REVIEW_REQUIRED");
    const current = await evaluate(row, session);
    if (current.fingerprint !== row.reviewDigest) conflict("STALE_REVIEW");
    if (!current.selected.length) conflict("NO_ELIGIBLE_PROSPECTS");
    row.stage = "launch";
    row.approvedAt = new Date();
    row.approvedBy = who.memberId;
    return view(await row.save({ session }));
  });
}

export async function launchDraft(who: Principal, id: string, reviewId: string) {
  const { organizationId } = who;
  return connection.transaction(async session => {
    const row = await find(organizationId, id, session);
    requireReview(row, reviewId);
    if (row.stage === "launched") return view(row);
    if (row.stage !== "launch" || !row.approvedAt) conflict("APPROVAL_REQUIRED");
    const current = await evaluate(row, session);
    if (current.fingerprint !== row.reviewDigest) conflict("STALE_REVIEW");
    if (!current.selected.length) conflict("NO_ELIGIBLE_PROSPECTS");

    const { name, budgetCents, concurrency, simulationScenario } = current.settings;
    const campaign = await new Campaign({
      _id: row._id, organizationId, name, budgetCents, concurrency, simulationScenario,
      agentId: row.agentId, agentVersion: row.agentVersion, strategyId: row.strategyId,
      approvedPlan: true, queued: current.selected.length,
    }).save({ session });

    // Writing each lead serializes launch with suppression, stage changes and the existing callback API.
    for (const lead of current.selected) {
      lead.revision++;
      await lead.save({ session });
    }
    await Job.insertMany(current.selected.map(lead => ({
      organizationId, campaignId: campaign._id, leadId: lead._id,
      key: campaign._id + ":" + lead._id, scheduledAt: current.scheduledAt,
    })), { session });

    row.campaignId = campaign._id;
    row.stage = "launched";
    row.launchedBy = who.memberId;
    return view(await row.save({ session }));
  });
}
