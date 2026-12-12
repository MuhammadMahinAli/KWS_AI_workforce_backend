import { randomUUID } from "node:crypto";
import { model, Schema, type ClientSession } from "mongoose";
import { z } from "zod";
import { missing } from "../agents";
import { ApiError } from "../errors";
import { readResearchBatch } from "../sales/discovery";

const prospect = z.strictObject({
  leadId: z.uuid(),
  businessName: z.string(),
  source: z.literal("synthetic"),
  sourceRef: z.string(),
  observedAt: z.iso.datetime(),
  observation: z.string(),
  evidence: z.string(),
  possibleImpact: z.string(),
  question: z.string(),
  contactStatus: z.enum(["research_only", "consent_recorded"]),
});
const content = z.strictObject({
  discoveryTaskId: z.uuid(),
  agentId: z.uuid(),
  agentVersion: z.int().positive(),
  revision: z.int().positive(),
  prospects: z.array(prospect).min(1).max(50),
  suppressedCount: z.int().nonnegative(),
  opening: z.string(),
  existingSolution: z.string(),
  objection: z.string(),
  close: z.string(),
});
export const strategyView = content.extend({
  id: z.uuid(), approvedAt: z.iso.datetime(),
});
export const strategyCard = z.strictObject({
  tool: z.literal("prepare_strategy"),
  draft: content,
  approvedId: z.uuid().optional(),
});
type Strategy = z.infer<typeof content>;

const identifier = { type: String, required: true } as const;
const schema = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: identifier,
  discoveryTaskId: identifier,
  reviewTaskId: identifier,
  revision: { type: Number, required: true },
  approvedBy: identifier,
  approvedAt: { type: Date, required: true },
  draft: { type: Schema.Types.Mixed, required: true, immutable: true },
});
schema.index({ organizationId: 1, discoveryTaskId: 1, revision: -1 }, { unique: true });
schema.index({ organizationId: 1, reviewTaskId: 1 }, { unique: true });
const ApprovedStrategy = model("BillieStrategy", schema);

async function nextRevision(organizationId: string, discoveryTaskId: string, session?: ClientSession) {
  const latest = await ApprovedStrategy.findOne({ organizationId, discoveryTaskId }).sort({ revision: -1 })
    .select("revision").session(session ?? null).lean();
  return (latest?.revision ?? 0) + 1;
}

export async function draftStrategy(organizationId: string,
  source: { discoveryTaskId: string; agentId: string; agentVersion: number; leadIds: string[] }) {
  const { leadIds, ...identity } = source;
  const reports = await readResearchBatch(organizationId, leadIds);
  const prospects = reports.filter(report => !report.contact.suppressed).map(({ leadId, contact, finding }) => ({
    leadId,
    businessName: finding.businessName, source: finding.source, sourceRef: finding.sourceRef,
    observedAt: finding.observedAt,
    observation: finding.observation, evidence: finding.evidence, possibleImpact: finding.possibleImpact,
    question: finding.discoveryQuestion, contactStatus: contact.authorized ? "consent_recorded" : "research_only",
  }));
  if (prospects.length === 0) return null;

  return content.parse({
    ...identity,
    revision: await nextRevision(organizationId, source.discoveryTaskId),
    prospects,
    suppressedCount: reports.length - prospects.length,
    opening: "I’m Billie, an AI business solution consultant representing KWS Technology. Is this a good time to discuss how you handle enquiries?",
    existingSolution: "Ask what the current setup handles well and where the team would welcome help.",
    objection: "If asked for pricing or capabilities, offer to verify the latest approved information with a person.",
    close: "Agree on a next step only if requested. Respect a refusal and make it easy to end the conversation.",
  });
}

export async function approveStrategy(scope: { organizationId: string; memberId: string },
  reviewTaskId: string, draft: Strategy, session: ClientSession) {
  const { organizationId, memberId } = scope;
  const { discoveryTaskId, revision } = draft;
  const reports = await readResearchBatch(organizationId, draft.prospects.map(item => item.leadId), session);
  const changed = reports.some(({ contact }, index) => contact.suppressed ||
    contact.authorized !== (draft.prospects[index].contactStatus === "consent_recorded"));
  if (changed || revision !== await nextRevision(organizationId, discoveryTaskId, session)) {
    throw new ApiError(409, "STALE_STRATEGY", "Prepare a new strategy using the latest prospect and review state");
  }
  const saved = await new ApprovedStrategy({
    organizationId, discoveryTaskId, reviewTaskId, revision, draft, approvedBy: memberId, approvedAt: new Date(),
  }).save({ session });
  return saved._id;
}

export async function getStrategy(organizationId: string, id: string, session?: ClientSession) {
  const row = await ApprovedStrategy.findOne({ organizationId, _id: id }).session(session ?? null).lean() ?? missing();
  return strategyView.parse({ ...content.parse(row.draft), id: row._id, approvedAt: row.approvedAt.toISOString() });
}
