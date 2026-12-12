import { randomUUID } from "node:crypto";
import { connection, type ClientSession } from "mongoose";
import { ApiError } from "../errors";
import { saveSimulatedCall } from "../conversations";
import { runScenario } from "../voice/scenario";
import { MockSipProvider } from "../voice/sip";
import { eligible, jobView, simulationCents, type JobView } from "./contracts";
import { finishAttempt, startAttempt, stopAttempts } from "./attempts";
import { Campaign, Job, Lead, type CampaignRecord, type LeadRecord } from "./models";

export function conflict(code: string): never {
  throw new ApiError(409, code, "Sales operation cannot be completed in the current state.");
}

export async function findCampaign(organizationId: string, id: string, session?: ClientSession) {
  const campaign = await Campaign.findOne({ organizationId, _id: id }).session(session ?? null);
  if (!campaign) throw new ApiError(404, "CAMPAIGN_NOT_FOUND", "Campaign not found.");
  return campaign;
}

export async function findLead(organizationId: string, id: string, session?: ClientSession) {
  const lead = await Lead.findOne({ organizationId, _id: id }).select("+permissionReceiptId").session(session ?? null);
  if (!lead) throw new ApiError(404, "LEAD_NOT_FOUND", "Lead not found.");
  return lead;
}

// One pending job per lead across all campaigns, enforced by a partial unique index.
export async function cancelPending(organizationId: string, leadId: string, session: ClientSession,
  failureCode: "LEAD_CLOSED" | "CONSENT_REVOKED" = "CONSENT_REVOKED") {
  const job = await Job.findOneAndUpdate(
    { organizationId, leadId, status: { $in: ["queued", "reserved"] } },
    { $set: { status: "cancelled" }, $unset: { leaseId: 1, leaseUntil: 1 } },
    { session, returnDocument: "before" },
  );
  if (!job) return;
  await finishAttempt(organizationId, job.leaseId, { status: "cancelled", failureCode }, session);
  await Campaign.updateOne({ organizationId, _id: job.campaignId },
    { $inc: job.status === "reserved" ? { active: -1 } : { queued: -1 } }, { session });
}

export async function stopCampaignQueue(campaign: CampaignRecord, session: ClientSession) {
  const { _id, organizationId } = campaign;
  const campaignIds = await Campaign.distinct("_id", { organizationId, parentCampaignId: _id }).session(session);
  campaignIds.push(_id);
  await Campaign.updateMany({ organizationId, _id: { $in: campaignIds } },
    { $set: { status: "stopped", queued: 0, active: 0 } }, { session });
  await stopAttempts(organizationId, campaignIds, session);
  await Job.updateMany({
    organizationId, campaignId: { $in: campaignIds }, status: { $in: ["queued", "reserved"] },
  }, { $set: { status: "cancelled" }, $unset: { leaseId: 1, leaseUntil: 1 } }, { session });
}

function validConsent(lead: LeadRecord & { permissionReceiptId?: string | null }, consentId?: string | null) {
  return eligible(lead) && (!consentId || lead.permissionReceiptId === consentId);
}

const leaseMs = 60_000;
const attemptLimit = 3;
// No network transport is accepted. A live carrier needs separate reconciliation semantics.
const sip = new MockSipProvider();

async function reserve(organizationId: string, campaignId: string) {
  return connection.transaction(async session => {
    const campaign = await findCampaign(organizationId, campaignId, session);
    if (campaign.status === "paused") return null;
    if (campaign.status !== "active") conflict("CAMPAIGN_STOPPED");
    if (campaign.parentCampaignId) {
      const root = await findCampaign(organizationId, campaign.parentCampaignId, session);
      if (root.status === "paused") return null;
      if (root.status !== "active") conflict("CAMPAIGN_STOPPED");
    }
    const scope = { organizationId, campaignId };
    const now = new Date();
    const stale = { ...scope, status: "reserved" as const, leaseUntil: { $lte: now } };
    if (campaign.active) {
      // Crash recovery is safe only for deterministic simulated calls.
      const expired = await Job.find(stale).session(session);
      for (const old of expired) {
        await finishAttempt(organizationId, old.leaseId, { status: "expired", failureCode: "LEASE_EXPIRED" }, session);
        old.status = old.attempts >= attemptLimit ? "cancelled" : "queued";
        old.leaseUntil = old.leaseId = undefined;
        await old.save({ session });
        campaign.active--;
        if (old.status === "queued") campaign.queued++;
      }
      if (expired.length) await campaign.save({ session });
    }
    if (campaign.active >= campaign.concurrency || !campaign.queued) return null;
    if (campaign.spentCents + (campaign.active + 1) * simulationCents > campaign.budgetCents) {
      conflict("BUDGET_EXHAUSTED");
    }

    const job = await Job.findOne({ ...scope, status: "queued", scheduledAt: { $lte: now } })
      .sort({ scheduledAt: 1, _id: 1 }).select("+consentId").session(session);
    if (!job) return null;
    const lead = await Lead.findOne({ organizationId, _id: job.leadId }).select("+phone +permissionReceiptId").session(session);
    if (!lead || !validConsent(lead, job.consentId)) {
      await cancelPending(organizationId, job.leadId, session);
      return null;
    }

    job.status = "reserved";
    job.leaseId = randomUUID();
    job.leaseUntil = new Date(now.getTime() + leaseMs);
    job.attempts++;
    campaign.active++;
    campaign.queued--;
    // Concurrent workers must write the same campaign row to acquire a slot.
    await campaign.save({ session });
    await job.save({ session });
    await startAttempt({
      _id: job.leaseId, organizationId, campaignId, jobId: job._id, leadId: job.leadId,
      agentId: campaign.agentId, strategyId: campaign.strategyId, number: job.attempts, startedAt: now,
      estimatedCents: simulationCents,
    }, session);
    return {
      id: job._id, leaseId: job.leaseId, phone: lead.phone,
      agentId: campaign.agentId, agentVersion: campaign.agentVersion ?? undefined, scenario: campaign.simulationScenario,
    };
  });
}

export async function simulateNext(organizationId: string, campaignId: string): Promise<JobView | null> {
  const reservation = await reserve(organizationId, campaignId);
  if (!reservation) return null;
  const { id, leaseId, phone, agentId, agentVersion, scenario } = reservation;
  // Failures leave a bounded lease. The next sweep retries only this mock job ID.
  let call;
  try {
    call = await sip.dial({ organizationId, idempotencyKey: id, to: phone });
  } catch {
    await finishAttempt(organizationId, leaseId, { status: "failed", failureCode: "PROVIDER_UNAVAILABLE" });
    throw new ApiError(503, "SIMULATOR_UNAVAILABLE", "Simulation temporarily unavailable.");
  }
  if (!call.simulated || call.direction !== "outbound") {
    await finishAttempt(organizationId, leaseId, { status: "failed", failureCode: "PROVIDER_UNAVAILABLE" });
    conflict("SIMULATION_REQUIRED");
  }
  // No lead metadata goes to the offline model. Do not hold a write transaction during inference.
  const turn = scenario ? await runScenario({ organizationId, agentId, agentVersion, scenario }).catch(async error => {
    await finishAttempt(organizationId, leaseId, { status: "failed", failureCode: "SCENARIO_UNAVAILABLE" });
    throw error;
  }) : undefined;

  return connection.transaction(async session => {
    const job = await Job.findOne({ organizationId, campaignId, _id: id, status: "reserved", leaseId })
      .select("+consentId").session(session);
    if (!job || !job.leaseUntil || job.leaseUntil <= new Date()) return null;
    const campaign = await findCampaign(organizationId, campaignId, session);
    const lead = await Lead.findOne({ organizationId, _id: job.leadId }).select("+permissionReceiptId").session(session);
    if (!lead || campaign.status === "stopped" || !validConsent(lead, job.consentId)) {
      await cancelPending(organizationId, job.leadId, session);
      return null;
    }
    if (turn && scenario) {
      const saved = await saveSimulatedCall({ organizationId, agentId },
        { direction: "outbound", callId: call.callId, scenario }, turn, session);
      job.conversationId = saved.id;
    }
    lead.permission = "consumed";
    lead.permissionReceiptId = undefined;
    campaign.active--;
    campaign.simulated++;
    campaign.spentCents += simulationCents;
    job.status = "simulated";
    job.callId = call.callId;
    job.leaseId = job.leaseUntil = undefined;
    await lead.save({ session });
    await campaign.save({ session });
    await job.save({ session });
    await finishAttempt(organizationId, leaseId, {
      status: "completed", settledCents: simulationCents, conversationId: job.conversationId,
    }, session);
    return jobView(job);
  });
}
