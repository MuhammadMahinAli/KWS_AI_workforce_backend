import { scenarios } from "../voice/sip";
import { z } from "zod";
import type { CampaignRecord, LeadRecord, JobRecord } from "./models";

const reference = z.string().trim().min(1).max(100).regex(/^[a-zA-Z0-9:_-]+$/);
export const leadSchema = z.strictObject({
  businessName: z.string().trim().min(1).max(160),
  phone: z.string().regex(/^\+[1-9]\d{7,14}$/),
  source: z.enum(["research", "enquiry"]),
  sourceRef: reference,
  need: z.string().trim().min(1).max(500).optional(),
  decisionMaker: z.boolean().optional(),
});
export const consentSchema = z.strictObject({
  channel: z.literal("voice"),
  kind: z.enum(["opt_in_enquiry", "requested_callback", "opt_out"]),
  evidenceRef: reference,
});
export const stageSchema = z.strictObject({
  stage: z.enum(["qualified", "contacted", "won", "lost"]),
});
export const campaignSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  agentId: reference,
  simulationScenario: z.enum(scenarios).optional(),
  budgetCents: z.number().int().positive().max(1_000_000),
  concurrency: z.number().int().positive().max(20),
});
export const callbackSchema = z.strictObject({
  campaignId: z.uuid(),
  leadId: z.uuid(),
  scheduledAt: z.iso.datetime({ offset: true }),
  key: reference,
});

// Fictional unit price for offline budget checks only.
export const simulationCents = 25;
export function eligible(lead: LeadRecord): boolean {
  return (lead.permission === "opt_in_enquiry" || lead.permission === "requested_callback")
    && lead.stage !== "research" && lead.stage !== "won" && lead.stage !== "lost";
}

export function leadView(lead: LeadRecord) {
  const { _id: id, businessName, source, stage, score, permission } = lead;
  return { id, businessName, source, stage, score, permission, eligible: eligible(lead) };
}
export function campaignView(campaign: CampaignRecord) {
  const { _id: id, name, agentId, status, budgetCents, concurrency, queued, active, simulated, spentCents } = campaign;
  return {
    id, name, agentId, status, budgetCents, concurrency, queued, active, simulated, spentCents,
    ...(campaign.simulationScenario && { simulationScenario: campaign.simulationScenario }),
    ...(campaign.strategyId ? { strategyId: campaign.strategyId, agentVersion: campaign.agentVersion ?? undefined } : {}),
    reservedCents: active * simulationCents,
  };
}
export function jobView(job: JobRecord) {
  const { _id: id, campaignId, leadId, status, scheduledAt, callId } = job;
  return {
    id, campaignId, leadId, status, scheduledAt: scheduledAt.toISOString(), callId: callId ?? null,
    ...(job.conversationId && { conversationId: job.conversationId }),
  };
}

export type LeadView = ReturnType<typeof leadView>;
export type CampaignView = ReturnType<typeof campaignView>;
export type JobView = ReturnType<typeof jobView>;
export type SalesSummary = {
  leads: number;
  qualified: number;
  won: number;
  simulated: number;
  spentCents: number;
  conversionRate: number;
};
