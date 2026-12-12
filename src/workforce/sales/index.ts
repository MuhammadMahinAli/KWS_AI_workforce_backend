import { literalPattern } from "../search";
import { connection, type ClientSession } from "mongoose";
import { z } from "zod";
import { ApiError } from "../errors";
import {
  callbackSchema, campaignSchema, campaignView, consentSchema, eligible, jobView,
  leadSchema, leadView, simulationCents, stageSchema, type SalesSummary,
} from "./contracts";
import { stopAttempts } from "./attempts";
import { Campaign, Consent, Job, Lead } from "./models";
import { cancelPending, conflict, findCampaign, findLead, simulateNext } from "./queue";

export {
  callbackSchema, campaignSchema, consentSchema, leadSchema, stageSchema,
  type CampaignView, type JobView, type LeadView, type SalesSummary,
} from "./contracts";

const listLimit = 100;
const qualificationThreshold = 60;
const tenant = z.string().min(1).max(100).regex(/^[a-zA-Z0-9:_-]+$/);
const resource = z.uuid();

// Service callers include HTTP handlers, tool execution and queue workers.
function checkScope(organizationId: string, ...ids: string[]) {
  if (!tenant.safeParse(organizationId).success) {
    throw new ApiError(403, "INVALID_TENANT", "A valid organization is required");
  }
  if (ids.some(id => !resource.safeParse(id).success)) {
    throw new ApiError(400, "INVALID_ID", "A valid resource ID is required");
  }
}

function duplicate(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === 11000;
}

// On a unique-index race, re-read the winner once and compare the request.
async function transaction<T>(operation: (session: ClientSession) => Promise<T>): Promise<T> {
  try {
    return await connection.transaction(operation);
  } catch (error) {
    if (!duplicate(error)) throw error;
    return connection.transaction(operation);
  }
}

export class SalesService {
  async createLead(organizationId: string, input: z.input<typeof leadSchema>, session?: ClientSession) {
    checkScope(organizationId);
    const data = leadSchema.parse(input);
    const score = (data.need ? 60 : 0) + (data.decisionMaker ? 40 : 0);
    const filter = { organizationId, phone: data.phone };
    // Replay must never change provenance or clear an opt-out.
    const lead = await Lead.findOneAndUpdate(filter, { $setOnInsert: { ...data, score } },
      { upsert: true, returnDocument: "after", session });
    return leadView(lead);
  }

  async listLeads(organizationId: string, search = "") {
    checkScope(organizationId);
    const query = z.string().trim().max(80).parse(search);
    const filter = query ? { businessName: literalPattern(query) } : {};
    const rows = await Lead.find({ organizationId, ...filter }).sort({ createdAt: -1 })
      .limit(query ? 20 : listLimit).maxTimeMS(2000);
    return rows.map(leadView);
  }

  async getLead(organizationId: string, id: string) {
    checkScope(organizationId, id);
    return leadView(await findLead(organizationId, id));
  }

  async recordConsent(organizationId: string, id: string, input: z.input<typeof consentSchema>) {
    checkScope(organizationId, id);
    const data = consentSchema.parse(input);
    return transaction(async session => {
      const lead = await findLead(organizationId, id, session);
      if (data.kind === "opt_out") {
        if (lead.permission === "opt_out") return leadView(lead);
        await cancelPending(organizationId, id, session, "CONSENT_REVOKED");
      } else {
        if (lead.permission === "opt_out") conflict("SUPPRESSED");
        const prior = await Consent.findOne({
          organizationId, channel: data.channel, evidenceRef: data.evidenceRef,
          kind: { $in: ["opt_in_enquiry", "requested_callback"] },
        }).session(session);
        if (prior) {
          if (prior.leadId !== id || prior.kind !== data.kind) conflict("RECEIPT_REUSED");
          return leadView(lead);
        }
        if (lead.stage === "won" || lead.stage === "lost") conflict("LEAD_CLOSED");
        if (eligible(lead)) conflict("PERMISSION_ALREADY_RECORDED");
        if (lead.stage === "research") lead.stage = "open";
      }
      await new Consent({ organizationId, leadId: id, ...data }).save({ session });
      lead.permission = data.kind;
      lead.revision++;
      await lead.save({ session });
      return leadView(lead);
    });
  }

  async updateStage(organizationId: string, id: string, input: z.input<typeof stageSchema>) {
    checkScope(organizationId, id);
    const { stage } = stageSchema.parse(input);
    return transaction(async session => {
      const lead = await findLead(organizationId, id, session);
      if (lead.stage === stage) return leadView(lead);
      if (lead.stage === "research" || lead.stage === "won" || lead.stage === "lost") {
        conflict("INVALID_STAGE_CHANGE");
      }
      if (stage === "qualified" && lead.score < qualificationThreshold) conflict("LOW_SCORE");
      if (stage === "won" || stage === "lost") await cancelPending(organizationId, id, session, "LEAD_CLOSED");
      lead.stage = stage;
      lead.revision++;
      await lead.save({ session });
      return leadView(lead);
    });
  }

  async createCampaign(organizationId: string, input: z.input<typeof campaignSchema>) {
    checkScope(organizationId);
    const data = campaignSchema.parse(input);
    const campaign = await Campaign.findOneAndUpdate(
      { organizationId, name: data.name }, { $setOnInsert: data },
      { upsert: true, returnDocument: "after" },
    );
    if (campaign.approvedPlan || campaign.agentId !== data.agentId || campaign.budgetCents !== data.budgetCents ||
      campaign.simulationScenario !== data.simulationScenario || campaign.concurrency !== data.concurrency) conflict("CAMPAIGN_NAME_CONFLICT");
    return campaignView(campaign);
  }

  async listCampaigns(organizationId: string) {
    checkScope(organizationId);
    const rows = await Campaign.find({ organizationId }).sort({ createdAt: -1 }).limit(listLimit);
    return rows.map(campaignView);
  }

  async getCampaign(organizationId: string, id: string) {
    checkScope(organizationId, id);
    return campaignView(await findCampaign(organizationId, id));
  }

  async pauseCampaign(organizationId: string, id: string, paused: boolean) {
    checkScope(organizationId, id);
    return transaction(async session => {
      const campaign = await findCampaign(organizationId, id, session);
      if (campaign.status === "stopped") conflict("CAMPAIGN_STOPPED");
      const status = paused ? "paused" : "active";
      if (campaign.status !== status) {
        campaign.status = status;
        await campaign.save({ session });
      }
      return campaignView(campaign);
    });
  }

  async stopCampaign(organizationId: string, id: string) {
    checkScope(organizationId, id);
    return transaction(async session => {
      const campaign = await findCampaign(organizationId, id, session);
      if (campaign.status === "stopped") return campaignView(campaign);
      campaign.status = "stopped";
      campaign.queued = campaign.active = 0;
      await stopAttempts(organizationId, id, session);
      await campaign.save({ session });
      await Job.updateMany(
        { organizationId, campaignId: id, status: { $in: ["queued", "reserved"] } },
        { $set: { status: "cancelled" }, $unset: { leaseId: 1, leaseUntil: 1 } }, { session },
      );
      return campaignView(campaign);
    });
  }

  async scheduleCallback(organizationId: string, input: z.input<typeof callbackSchema>) {
    checkScope(organizationId);
    const { campaignId, leadId, scheduledAt, key } = callbackSchema.parse(input);
    const when = new Date(scheduledAt);
    return transaction(async session => {
      const prior = await Job.findOne({ organizationId, key }).session(session);
      if (prior) {
        if (prior.campaignId !== campaignId || prior.leadId !== leadId ||
          prior.scheduledAt.getTime() !== when.getTime()) conflict("IDEMPOTENCY_CONFLICT");
        return jobView(prior);
      }

      const campaign = await findCampaign(organizationId, campaignId, session);
      if (campaign.approvedPlan) conflict("APPROVED_PLAN_ONLY");
      if (campaign.status === "paused") conflict("CAMPAIGN_PAUSED");
      if (campaign.status !== "active") conflict("CAMPAIGN_STOPPED");
      if (campaign.spentCents + simulationCents > campaign.budgetCents) conflict("BUDGET_EXHAUSTED");
      if (campaign.queued + campaign.active >= 1000) conflict("QUEUE_FULL");
      const lead = await findLead(organizationId, leadId, session);
      if (!eligible(lead)) conflict("PERMISSION_REQUIRED");
      if (await Job.exists({ organizationId, leadId, status: { $in: ["queued", "reserved"] } })
        .session(session)) conflict("CALLBACK_PENDING");

      // Write both rows so a concurrent stop or opt-out forces a transaction retry.
      lead.revision++;
      campaign.queued++;
      await lead.save({ session });
      await campaign.save({ session });
      const job = await new Job({ organizationId, campaignId, leadId, scheduledAt: when, key })
        .save({ session });
      return jobView(job);
    });
  }

  async listJobs(organizationId: string, campaignId: string) {
    checkScope(organizationId, campaignId);
    await findCampaign(organizationId, campaignId);
    const jobs = await Job.find({ organizationId, campaignId }).sort({ createdAt: -1 }).limit(listLimit);
    return jobs.map(jobView);
  }

  async dispatchNext(organizationId: string, campaignId: string) {
    checkScope(organizationId, campaignId);
    return simulateNext(organizationId, campaignId);
  }

  async summary(organizationId: string): Promise<SalesSummary> {
    checkScope(organizationId);
    const [pipeline, usage] = await Promise.all([
      Lead.aggregate<Pick<SalesSummary, "leads" | "qualified" | "won">>([
        { $match: { organizationId } },
        { $group: {
          _id: null, leads: { $sum: 1 },
          qualified: { $sum: { $cond: [{ $eq: ["$stage", "qualified"] }, 1, 0] } },
          won: { $sum: { $cond: [{ $eq: ["$stage", "won"] }, 1, 0] } },
        } },
      ]),
      Campaign.aggregate<Pick<SalesSummary, "simulated" | "spentCents">>([
        { $match: { organizationId } },
        { $group: { _id: null, simulated: { $sum: "$simulated" }, spentCents: { $sum: "$spentCents" } } },
      ]),
    ]);
    const { leads = 0, qualified = 0, won = 0 } = pipeline[0] ?? {};
    const { simulated = 0, spentCents = 0 } = usage[0] ?? {};
    return { leads, qualified, won, simulated, spentCents, conversionRate: leads ? won / leads : 0 };
  }
}
