import { z } from "zod";
import { campaignSchema } from "../sales/contracts";

const zone = z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_+/-]*$/).refine(value => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, "Unknown time zone");
const revision = z.int().positive();
const count = z.int().nonnegative();

export const campaignSettings = campaignSchema.omit({ agentId: true }).extend({
  scheduledAt: z.iso.datetime({ offset: true }),
  timeZone: zone,
  callLimit: z.int().min(1).max(50),
  researchBudgetCents: z.int().nonnegative().max(1_000_000),
});
export const createCampaignDraft = z.strictObject({ strategyId: z.uuid(), settings: campaignSettings });
export const editCampaignDraft = z.strictObject({ revision, settings: campaignSettings });
export const checkCampaignDraft = z.strictObject({ revision });
export const authorizeCampaignDraft = z.strictObject({ reviewId: z.uuid() });

export const campaignReview = z.strictObject({
  id: z.uuid(),
  createdAt: z.iso.datetime(),
  selected: count,
  blocked: count,
  estimatedCents: count,
  prospects: z.array(z.strictObject({
    leadId: z.uuid(),
    businessName: z.string(),
    outcome: z.enum(["selected", "opted_out", "closed", "missing_consent", "callback_pending", "missing", "call_limit", "budget_limit"]),
  })).max(50),
});
export const campaignDraftView = createCampaignDraft.extend({
  id: z.uuid(),
  agentId: z.uuid(),
  strategyRevision: revision,
  revision,
  stage: z.enum(["strategy", "review", "launch", "launched"]),
  review: campaignReview.optional(),
  approvedAt: z.iso.datetime().optional(),
  campaignId: z.uuid().optional(),
});
