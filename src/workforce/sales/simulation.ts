import { z } from "zod";
import { ApiError } from "../errors";
import { leadSchema, SalesService, type LeadView } from "./index";
import { Campaign, Job } from "./models";

const sales = new SalesService();
export const syntheticCandidate = leadSchema.omit({ source: true }).extend({
  phone: z.string().regex(/^\+120255501\d{2}$/),
});
const importLimit = 10;

// The caller selects a trusted source. No provider URL, consent or tenant comes from the feed.
export interface ResearchSource {
  candidates(limit: number): Promise<readonly z.input<typeof syntheticCandidate>[]>;
}

const synthetic: ResearchSource = {
  async candidates(limit) {
    return [
      { businessName: "Fixture A Studio", phone: "+12025550171", sourceRef: "fixture-a", need: "Demo scheduling" },
      { businessName: "Fixture B Market", phone: "+12025550172", sourceRef: "fixture-b", decisionMaker: true },
      { businessName: "Fixture C Services", phone: "+12025550173", sourceRef: "fixture-c" },
    ].slice(0, limit);
  },
};

export async function importResearch(organizationId: string, source: ResearchSource): Promise<LeadView[]> {
  const rows = z.array(syntheticCandidate).max(importLimit).parse(await source.candidates(importLimit));
  const results: LeadView[] = [];
  for (const row of rows) {
    results.push(await sales.createLead(organizationId, { ...row, source: "research" }));
  }
  return results;
}

export function discoverSynthetic(organizationId: string): Promise<LeadView[]> {
  return importResearch(organizationId, synthetic);
}

const pageSize = 16;
const pollMs = 15_000;

// System-only cursor across campaign IDs. Reads of jobs and leads always require
// the organization stored on the campaign. Visit each campaign at most once per pass.
export async function simulationSweep(after?: string, signal?: AbortSignal) {
  const page = await Campaign.find(after ? { _id: { $gt: after } } : {})
    .select("_id organizationId status active queued").sort({ _id: 1 })
    .limit(pageSize + 1).maxTimeMS(2000).lean();
  const now = new Date();
  for (const campaign of page.slice(0, pageSize)) {
    if (signal?.aborted) break;
    if (campaign.status !== "active" || !(campaign.active || campaign.queued)) continue;
    const { _id: campaignId, organizationId } = campaign;
    try {
      const due = await Job.exists({
        organizationId, campaignId,
        $or: [
          { status: "queued", scheduledAt: { $lte: now } },
          { status: "reserved", leaseUntil: { $lte: now } },
        ],
      }).maxTimeMS(2000);
      if (due && !signal?.aborted) await sales.dispatchNext(organizationId, campaignId);
    } catch (error) {
      if (error instanceof ApiError && ["CAMPAIGN_STOPPED", "BUDGET_EXHAUSTED"].includes(error.code)) continue;
      // Keep processing other organizations. Never log job contents or driver errors.
      console.warn("Callback simulation skipped one campaign");
    }
  }
  return page.length > pageSize ? page[pageSize - 1]._id : undefined;
}

// Only the server's explicit opt-in starts polling. Never overlap sweeps.
export function startSimulator(): () => Promise<void> {
  const controller = new AbortController();
  let cursor: string | undefined;
  let pending = Promise.resolve();
  function schedule() {
    return setTimeout(() => { pending = tick(); }, pollMs).unref();
  }
  async function tick() {
    try {
      cursor = await simulationSweep(cursor, controller.signal);
    } catch {
      console.warn("Callback simulation sweep unavailable");
    } finally {
      if (!controller.signal.aborted) timer = schedule();
    }
  }
  let timer = schedule();
  return () => {
    controller.abort();
    clearTimeout(timer);
    return pending;
  };
}
