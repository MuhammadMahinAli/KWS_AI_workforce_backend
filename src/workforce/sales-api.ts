import type { Router } from "express";
import { z } from "zod";
import { resolveAgent } from "./agents";
import { BookingService, bookingSchema, slotSchema } from "./booking";
import { endpoint, operators, owners, staff } from "./http";
import {
  SalesService, callbackSchema, campaignSchema, consentSchema, leadSchema, stageSchema,
} from "./sales";
import { readResearchBatch, researchView } from "./sales/discovery";
import { attemptPage, attemptQuery, attemptView, getAttempt, listAttempts } from "./sales/attempts";
import { attemptReport, reportAttempt } from "./sales/attempt-report";
import { getProfile, profileChange, profileView, replaceProfile } from "./sales/profile";
import { statusStream } from "./streams";

const count = z.int().nonnegative();
// Strict projections reject accidental exposure of private evidence, numbers or job keys.
export const leadResponse = leadSchema.pick({ businessName: true, source: true }).extend({
  id: z.uuid(), score: count.max(100), eligible: z.boolean(),
  stage: stageSchema.shape.stage.or(z.enum(["research", "open"])),
  permission: consentSchema.shape.kind.or(z.enum(["none", "consumed"])),
});
const campaignInput = campaignSchema.extend({ agentId: z.uuid() });
export const campaignResponse = campaignInput.extend({
  id: z.uuid(), status: z.enum(["active", "paused", "stopped"]),
  strategyId: z.uuid().optional(), agentVersion: z.int().positive().optional(),
  queued: count, active: count, simulated: count, spentCents: count, reservedCents: count,
});
export const jobResponse = callbackSchema.omit({ key: true }).extend({
  id: z.uuid(), status: z.enum(["queued", "reserved", "simulated", "cancelled"]),
  callId: z.string().nullable(), conversationId: z.uuid().optional(),
});
export const slotResponse = z.strictObject({
  id: z.uuid(), start: z.iso.datetime(), end: z.iso.datetime(), simulated: z.literal(true),
});
export const appointmentResponse = slotResponse.extend({ slotId: z.uuid(), leadId: z.uuid() });
const summary = z.strictObject({
  leads: count, qualified: count, won: count, simulated: count, spentCents: count,
  conversionRate: z.number().min(0).max(1),
});

export function registerSales(router: Router) {
  const sales = new SalesService();
  const bookings = new BookingService();
  endpoint(router, {
    method: "get", path: "/call-attempts/:id/report", name: "reportCallAttempt", response: attemptReport,
  }, staff, ({ who, id }) => reportAttempt(who, id));
  endpoint(router, {
    method: "get", path: "/call-attempts", name: "listCallAttempts", query: attemptQuery, response: attemptPage,
  }, staff, ({ org, query }) => listAttempts(org, query));
  endpoint(router, {
    method: "get", path: "/call-attempts/:id", name: "getCallAttempt", response: attemptView,
  }, staff, ({ org, id }) => getAttempt(org, id));
  endpoint(router, {
    method: "get", path: "/leads/:id/research", name: "getProspectResearch", response: researchView,
  }, staff, async ({ org, id }) => (await readResearchBatch(org, [id]))[0]);

  endpoint(router, {
    method: "get", path: "/leads/:id/profile", name: "getProspectProfile", response: profileView,
  }, operators, ({ org, id }) => getProfile(org, id));
  endpoint(router, {
    method: "patch", path: "/leads/:id/profile", name: "editProspectProfile", body: profileChange, response: profileView,
  }, operators, ({ org, id, body }) => replaceProfile(org, id, body));

  endpoint(router, {
    method: "post", path: "/leads", name: "createLead", status: 201,
    body: leadSchema, response: leadResponse,
  }, operators, ({ org, body }) => sales.createLead(org, body));
  endpoint(router, {
    method: "get", path: "/leads", name: "listLeads", response: z.array(leadResponse),
  }, staff, ({ org }) => sales.listLeads(org));
  endpoint(router, {
    method: "get", path: "/leads/:id", name: "getLead", response: leadResponse,
  }, staff, ({ org, id }) => sales.getLead(org, id));
  endpoint(router, {
    method: "post", path: "/leads/:id/consent", name: "recordConsent",
    body: consentSchema, response: leadResponse,
  }, operators, ({ org, id, body }) => sales.recordConsent(org, id, body));
  endpoint(router, {
    method: "patch", path: "/leads/:id/stage", name: "updateStage",
    body: stageSchema, response: leadResponse,
  }, operators, ({ org, id, body }) => sales.updateStage(org, id, body));

  endpoint(router, {
    method: "post", path: "/campaigns", name: "createCampaign", status: 201,
    body: campaignInput, response: campaignResponse,
  }, owners, async ({ org, body }) => {
    await resolveAgent(org, body.agentId);
    return sales.createCampaign(org, body);
  });
  endpoint(router, {
    method: "get", path: "/campaigns", name: "listCampaigns", response: z.array(campaignResponse),
  }, staff, ({ org }) => sales.listCampaigns(org));
  endpoint(router, {
    method: "get", path: "/campaigns/:id", name: "getCampaign", response: campaignResponse,
  }, staff, ({ org, id }) => sales.getCampaign(org, id));
  endpoint(router, {
    method: "post", path: "/campaigns/:id/pause", name: "pauseCampaign", response: campaignResponse,
  }, owners, ({ org, id }) => sales.pauseCampaign(org, id, true));
  endpoint(router, {
    method: "post", path: "/campaigns/:id/resume", name: "resumeCampaign", response: campaignResponse,
  }, owners, ({ org, id }) => sales.pauseCampaign(org, id, false));
  endpoint(router, {
    method: "post", path: "/campaigns/:id/stop", name: "stopCampaign", response: campaignResponse,
  }, operators, ({ org, id }) => sales.stopCampaign(org, id));
  endpoint(router, {
    method: "post", path: "/campaigns/:id/dispatch", name: "simulateNextCallback", response: jobResponse.nullable(),
  }, operators, ({ org, id }) => sales.dispatchNext(org, id));
  endpoint(router, {
    method: "get", path: "/campaigns/:id/jobs", name: "listCampaignJobs", response: z.array(jobResponse),
  }, staff, ({ org, id }) => sales.listJobs(org, id));
  endpoint(router, {
    method: "get", path: "/campaigns/:id/events", name: "campaignEvents", stream: true,
  }, staff, ({ org, id, who, res }) => statusStream(res, who, async () => {
    const output = campaignResponse.safeParse(await sales.getCampaign(org, id));
    if (!output.success) throw new Error("Unexpected campaign snapshot");
    return output.data;
  }));
  endpoint(router, {
    method: "post", path: "/callbacks", name: "scheduleCallback", status: 201,
    body: callbackSchema, response: jobResponse,
  }, operators, ({ org, body }) => sales.scheduleCallback(org, body));

  endpoint(router, {
    method: "post", path: "/availability", name: "addSlot", status: 201,
    body: slotSchema, response: slotResponse,
  }, owners, ({ org, body }) => bookings.addSlot(org, body));
  endpoint(router, {
    method: "get", path: "/availability", name: "listAvailableSlots", response: z.array(slotResponse),
  }, staff, ({ org }) => bookings.availability(org));
  endpoint(router, {
    method: "post", path: "/appointments", name: "bookDemo", status: 201,
    body: bookingSchema, response: appointmentResponse,
  }, operators, async ({ org, body }) => {
    await sales.getLead(org, body.leadId);
    return bookings.book(org, body);
  });
  endpoint(router, {
    method: "get", path: "/appointments", name: "listAppointments", response: z.array(appointmentResponse),
  }, staff, ({ org }) => bookings.list(org));
  endpoint(router, {
    method: "get", path: "/analytics", name: "salesAnalytics", response: summary,
  }, staff, ({ org }) => sales.summary(org));
}
