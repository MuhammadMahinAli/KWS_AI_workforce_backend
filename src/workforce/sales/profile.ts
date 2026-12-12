import { model, Schema } from "mongoose";
import { z } from "zod";
import { missing } from "../agents";
import { eligible, leadSchema } from "./contracts";
import { Lead, type LeadRecord } from "./models";
import { conflict } from "./queue";

const text = (limit: number) => z.string().trim().min(1).max(limit);
const sourceUrl = z.string().trim().max(500).pipe(z.url({ protocol: /^https$/ })).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
}, "Use an HTTPS source without credentials, query parameters or fragments");
const review = z.strictObject({
  source: sourceUrl, observedAt: z.iso.datetime(), kind: z.enum(["official", "independent"]),
});
const characteristics = z.strictObject({
  industry: text(80).optional(), description: text(600).optional(), address: text(200).optional(),
  country: z.string().regex(/^[A-Z]{2}$/).optional(), website: sourceUrl.optional(),
  preferredLanguage: z.enum(["en", "ms"]).optional(),
  operatingStatus: z.enum(["unknown", "operating", "closed"]).default("unknown"),
  openingHours: text(160).optional(), contactRole: text(80).optional(),
  nextAction: text(160).optional(), notes: text(1200).optional(),
});
const profile = characteristics.extend({
  evidence: z.array(review.extend({ numberMatches: z.boolean() })).max(6),
});
export const profileChange = z.strictObject({
  revision: z.int().nonnegative(),
  details: characteristics,
  evidence: z.array(review.extend({ observedPhone: leadSchema.shape.phone })).max(6).default([]),
});
export const profileView = z.strictObject({
  leadId: z.uuid(), businessName: z.string(), revision: z.int().nonnegative(),
  details: profile,
  checks: z.strictObject({
    phoneFormatValid: z.boolean(),
    officialNumber: z.enum(["staff_match", "unverified"]),
    independentNumber: z.enum(["staff_match", "unverified"]),
    reachability: z.literal("unknown"),
    suppressed: z.boolean(),
    authorized: z.boolean(),
  }),
});

const textId = { type: String, required: true } as const;
const schema = new Schema({
  organizationId: textId, leadId: textId,
  revision: { type: Number, required: true },
  details: { type: Schema.Types.Mixed, required: true },
}, { timestamps: true });
schema.index({ organizationId: 1, leadId: 1 }, { unique: true });
const Profile = model("SalesProspectProfile", schema);
type Details = z.infer<typeof profile>;

function hostname(value: string) {
  return new URL(value).hostname.replace(/^www\./, "").replace(/\.$/, "");
}

function view(lead: LeadRecord, revision: number, details: Details) {
  const officialSources = new Set(details.evidence.filter(record => record.kind === "official" && record.numberMatches)
    .map(record => hostname(record.source)));
  const independent = details.evidence.some(record =>
    record.kind === "independent" && record.numberMatches &&
    ![...officialSources].some(host => hostname(record.source) === host ||
      hostname(record.source).endsWith("." + host) || host.endsWith("." + hostname(record.source))));
  return profileView.parse({
    leadId: lead._id, businessName: lead.businessName, revision, details,
    checks: {
      phoneFormatValid: leadSchema.shape.phone.safeParse(lead.phone).success,
      officialNumber: officialSources.size ? "staff_match" : "unverified",
      independentNumber: officialSources.size && independent ? "staff_match" : "unverified",
      reachability: "unknown",
      suppressed: lead.permission === "opt_out",
      authorized: eligible(lead),
    },
  });
}

async function contact(organizationId: string, leadId: string) {
  return await Lead.findOne({ organizationId, _id: leadId }).select("+phone").lean() ?? missing();
}

export async function getProfile(organizationId: string, leadId: string) {
  const lead = await contact(organizationId, leadId);
  const row = await Profile.findOne({ organizationId, leadId }).lean();
  return view(lead, row?.revision ?? 0, profile.parse(row?.details ?? { evidence: [] }));
}

export async function replaceProfile(organizationId: string, leadId: string, input: z.infer<typeof profileChange>) {
  const { revision, evidence } = input;
  const lead = await contact(organizationId, leadId);
  const now = Date.now();
  const urlKeys = evidence.map(record => new URL(record.source).href);
  if (new Set(urlKeys).size !== urlKeys.length || evidence.some(record => Date.parse(record.observedAt) > now)) {
    conflict("INVALID_CONTACT_EVIDENCE");
  }
  const details = profile.parse({
    ...input.details,
    evidence: evidence.map(({ observedPhone, ...record }) => ({ ...record, numberMatches: observedPhone === lead.phone })),
  });
  try {
    const next = await Profile.findOneAndUpdate({ organizationId, leadId, revision }, {
      $set: { details }, $inc: { revision: 1 },
    }, { upsert: revision === 0, returnDocument: "after" });
    if (next) return view(lead, next.revision, details);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
  }
  conflict("STALE_PROFILE");
}
