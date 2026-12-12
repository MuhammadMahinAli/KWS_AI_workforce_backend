import { model, Schema, type ClientSession } from "mongoose";
import { z } from "zod";
import { ApiError } from "../errors";
import { missing } from "../agents";
import { SalesService } from "./index";
import { eligible } from "./contracts";
import { Lead } from "./models";
import { syntheticCandidate } from "./simulation";

const term = z.string().trim().min(2).max(64).regex(/^[\p{L}\p{N}][\p{L}\p{N} &'’-]*$/u);
export const targeting = z.strictObject({
  industry: term, location: term, limit: z.int().min(1).max(50),
});
export const finding = syntheticCandidate.pick({ sourceRef: true, businessName: true }).extend({
  industry: term, location: term, source: z.literal("synthetic"),
  observedAt: z.iso.datetime(), observation: z.string().min(1).max(300),
  evidence: z.string().min(1).max(300),
  possibleImpact: z.string().min(1).max(300), discoveryQuestion: z.string().min(1).max(300),
  verification: z.literal("fixture_only"), approvedSolution: z.null(),
});
const entry = finding.extend({ phone: syntheticCandidate.shape.phone });
type Target = z.infer<typeof targeting>;
type Entry = z.infer<typeof entry>;

export interface DiscoverySource {
  search(target: Readonly<Target>, signal: AbortSignal): Promise<readonly Entry[]>;
}

// Fictional fixtures only. The reserved numbers intentionally cannot verify a Malaysian business.
const clinic = {
  industry: "aesthetic clinics", location: "Petaling Jaya", source: "synthetic",
  observedAt: "2026-12-12T00:00:00.000Z", verification: "fixture_only", approvedSolution: null,
} as const;
const directory: readonly Entry[] = [
  {
    ...clinic, businessName: "Synthetic Clinic A", sourceRef: "fixture-pj-a", phone: "+12025550181",
    observation: "The fixture lists telephone appointment requests.",
    evidence: "Synthetic listing A states “Call reception for appointments”.",
    possibleImpact: "Enquiries outside reception hours may wait for a reply.",
    discoveryQuestion: "How does your team handle appointment enquiries outside reception hours?",
  },
  {
    ...clinic, businessName: "Synthetic Clinic B", sourceRef: "fixture-pj-b", phone: "+12025550182",
    observation: "The fixture lists a web enquiry form.",
    evidence: "Synthetic listing B states “Submit the form for a reply from reception”.",
    possibleImpact: "Manual assignment may affect response time.",
    discoveryQuestion: "How do you route form enquiries to the right person?",
  },
];
const normalize = (value: string) => value.toLowerCase().replace(/\s+/g, " ").trim();
function matches(item: Entry, target: Target) {
  return normalize(item.industry) === normalize(target.industry) &&
    normalize(item.location) === normalize(target.location);
}
const offline: DiscoverySource = {
  async search(target, signal) {
    signal.throwIfAborted();
    return directory.filter(item => matches(item, target)).slice(0, target.limit);
  },
};

export const discoveryCard = z.strictObject({
  tool: z.literal("discover_businesses"), target: targeting, source: z.literal("synthetic"),
  matches: z.array(finding.extend({ status: z.enum(["new", "existing"]) })).max(50),
  prospectIds: z.array(z.uuid()).optional(),
});
export const researchView = z.strictObject({
  leadId: z.uuid(), finding,
  contact: z.strictObject({
    formatValid: z.boolean(), officialMatch: z.literal("unverified"), crossSource: z.literal("unverified"),
    reachability: z.literal("unknown"), suppressed: z.boolean(), authorized: z.boolean(),
  }),
});

const key = { type: String, required: true } as const;
const evidence = new Schema({
  organizationId: key, leadId: key, sourceRef: key, taskId: key,
  finding: { type: Schema.Types.Mixed, required: true },
}, { timestamps: true });
evidence.index({ organizationId: 1, leadId: 1 }, { unique: true });
evidence.index({ organizationId: 1, sourceRef: 1 }, { unique: true });
const Evidence = model("ProspectEvidence", evidence);
const sales = new SalesService();

export async function previewDiscovery(organizationId: string, input: Target, source: DiscoverySource = offline) {
  const target = targeting.parse(input);
  const controller = new AbortController();
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    controller.abort();
    deadline.reject(new Error("Directory timeout"));
  }, 3000).unref();
  let response: readonly Entry[];
  try {
    response = await Promise.race([source.search(Object.freeze(target), controller.signal), deadline.promise]);
  } catch {
    throw new ApiError(503, "DIRECTORY_UNAVAILABLE", "The directory is temporarily unavailable");
  } finally {
    clearTimeout(timer);
  }
  const parsed = z.array(entry).max(target.limit).safeParse(response);
  if (!parsed.success || parsed.data.some(row => !matches(row, target) || Date.parse(row.observedAt) > Date.now()) ||
    new Set(parsed.data.map(row => row.phone)).size !== parsed.data.length ||
    new Set(parsed.data.map(row => row.sourceRef)).size !== parsed.data.length) {
    throw new ApiError(502, "INVALID_DIRECTORY", "Unable to verify the source response");
  }
  const phones = parsed.data.map(row => row.phone);
  const existing = new Set(await Lead.distinct("phone", { organizationId, phone: { $in: phones } }));
  const results = parsed.data.map(({ phone, ...item }) => ({
    ...item, status: existing.has(phone) ? "existing" as const : "new" as const,
  }));
  const review = results.some(row => row.status === "new");
  return {
    status: review ? "awaiting_approval" as const : "completed" as const,
    reply: "The fictional directory returned " + results.length + " of up to " + target.limit +
      " requested matches. " + (review ? "Review the new research records before import." : "No new records to import."),
    card: discoveryCard.parse({ tool: "discover_businesses", source: "synthetic", target, matches: results }),
    // Bound to the displayed order and never serialized into owner responses.
    ...(review && { discoveryPhones: phones }),
  };
}

export async function approveDiscovery(organizationId: string, taskId: string,
  card: z.infer<typeof discoveryCard>, phones: readonly string[], session: ClientSession) {
  const ids: string[] = [];
  for (const [i, row] of card.matches.entries()) {
    if (row.status !== "new") continue;
    const snapshot = finding.strip().parse(row);
    const item = entry.parse({ ...snapshot, phone: phones[i] });
    if (await Lead.exists({ organizationId, phone: item.phone }).session(session)) {
      throw new ApiError(409, "STALE_PREVIEW", "Run discovery again to check duplicates");
    }
    const lead = await sales.createLead(organizationId, {
      businessName: item.businessName, phone: item.phone, source: "research", sourceRef: item.sourceRef,
    }, session);
    await new Evidence({
      organizationId, leadId: lead.id, taskId, sourceRef: item.sourceRef, finding: snapshot,
    }).save({ session });
    ids.push(lead.id);
  }
  return ids;
}

export async function readResearchBatch(organizationId: string, ids: string[], session?: ClientSession) {
  const leadIds = z.array(z.uuid()).min(1).max(50).parse(ids);
  const evidenceQuery = Evidence.find({ organizationId, leadId: { $in: leadIds } }).lean();
  const leadQuery = Lead.find({ organizationId, _id: { $in: leadIds } }).select("+phone").lean();
  // MongoDB requires sequential reads on a transaction session.
  const [records, leads] = session
    ? [await evidenceQuery.session(session), await leadQuery.session(session)]
    : await Promise.all([evidenceQuery, leadQuery]);
  const byId = new Map(leads.map(lead => [lead._id, lead]));
  const findings = new Map(records.map(record => [record.leadId, record.finding]));
  return leadIds.map(leadId => {
    const lead = byId.get(leadId) ?? missing();
    return researchView.parse({
      leadId, finding: findings.get(leadId) ?? missing(),
      contact: {
        formatValid: syntheticCandidate.shape.phone.safeParse(lead.phone).success,
        officialMatch: "unverified", crossSource: "unverified", reachability: "unknown",
        suppressed: lead.permission === "opt_out", authorized: eligible(lead),
      },
    });
  });
}
