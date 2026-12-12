import { scenarios } from "../voice/sip";
import { randomUUID } from "node:crypto";
import { Schema, model, type InferSchemaType } from "mongoose";

const identity = {
  _id: { type: String, default: () => randomUUID() },
  organizationId: { type: String, required: true, immutable: true },
} as const;
const text = { type: String, required: true } as const;
const counter = { type: Number, required: true, default: 0, min: 0 } as const;

const lead = new Schema({
  ...identity,
  businessName: text,
  phone: { ...text, select: false, immutable: true },
  source: { ...text, enum: ["research", "enquiry"] },
  sourceRef: { ...text, select: false },
  need: { type: String, select: false },
  decisionMaker: { type: Boolean, default: false },
  score: counter,
  stage: { ...text, enum: ["research", "open", "qualified", "contacted", "won", "lost"], default: "research" },
  permission: {
    ...text,
    enum: ["none", "opt_in_enquiry", "requested_callback", "opt_out", "consumed"],
    default: "none",
  },
  revision: counter,
  permissionReceiptId: { type: String, select: false },
}, { timestamps: true });
lead.index({ organizationId: 1, phone: 1 }, { unique: true });
lead.index({ organizationId: 1, createdAt: -1 });
lead.index({ organizationId: 1, stage: 1 });
export const Lead = model("SalesLead", lead);
export type LeadRecord = InferSchemaType<typeof lead>;

const consent = new Schema({
  ...identity,
  leadId: text,
  channel: { ...text, enum: ["voice"] },
  kind: { ...text, enum: ["opt_in_enquiry", "requested_callback", "opt_out"] },
  evidenceRef: { ...text, select: false },
}, { timestamps: true });
// One positive receipt cannot authorize multiple destinations or purposes.
consent.index({ organizationId: 1, channel: 1, evidenceRef: 1 }, {
  unique: true, partialFilterExpression: { kind: { $in: ["opt_in_enquiry", "requested_callback"] } },
});
consent.index({ organizationId: 1, leadId: 1, createdAt: -1 });
export const Consent = model("SalesConsent", consent);

const campaign = new Schema({
  ...identity,
  name: text,
  agentId: text,
  agentVersion: Number,
  strategyId: String,
  approvedPlan: { type: Boolean, default: false, immutable: true },
  parentCampaignId: String,
  followUpRevision: counter,
  simulationScenario: { type: String, enum: scenarios },
  status: { ...text, enum: ["active", "paused", "stopped"], default: "active" },
  budgetCents: { type: Number, required: true, min: 1 },
  concurrency: { type: Number, required: true, min: 1 },
  queued: counter,
  active: counter,
  simulated: counter,
  spentCents: counter,
}, { timestamps: true });
campaign.index({ organizationId: 1, parentCampaignId: 1 });
campaign.index({ organizationId: 1, name: 1 }, { unique: true });
campaign.index({ organizationId: 1, createdAt: -1 });
campaign.index({ organizationId: 1, status: 1 });
export const Campaign = model("SalesCampaign", campaign);
export type CampaignRecord = InferSchemaType<typeof campaign>;

const job = new Schema({
  ...identity,
  campaignId: text,
  leadId: text,
  key: text,
  consentId: { type: String, select: false },
  scheduledAt: { type: Date, required: true },
  status: { ...text, enum: ["queued", "reserved", "simulated", "cancelled"], default: "queued" },
  attempts: counter,
  leaseId: String,
  leaseUntil: Date,
  callId: String,
  conversationId: String,
}, { timestamps: true });
job.index({ organizationId: 1, key: 1 }, { unique: true });
job.index({ organizationId: 1, leadId: 1 }, {
  unique: true, partialFilterExpression: { status: { $in: ["queued", "reserved"] } },
});
job.index({ organizationId: 1, campaignId: 1, status: 1, scheduledAt: 1 });
job.index({ organizationId: 1, status: 1, scheduledAt: 1 });
job.index({ organizationId: 1, campaignId: 1, createdAt: -1 });
export const Job = model("SalesCallback", job);
export type JobRecord = InferSchemaType<typeof job>;
