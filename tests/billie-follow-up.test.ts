import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { createOrganization } from "../src/workforce/identity";
import { SalesService } from "../src/workforce/sales";
import { Attempt } from "../src/workforce/sales/attempts";
import { Campaign, Job } from "../src/workforce/sales/models";

const sales = new SalesService();
const base = "/v1/billie/follow-ups";
const receipt = <K extends "requested_callback" | "opt_in_enquiry" | "opt_out">(kind: K) => ({
  kind, channel: "voice" as const, evidenceRef: randomUUID(),
});

async function workspace() {
  const api = request(createApp());
  const { organizationId, token } = await createOrganization({ name: "Synthetic follow-up lab" });
  const owner = { Authorization: "Bearer " + token };
  const { id: agentId } = await saveAgent(organizationId, { name: "Billie", instructions: "Verify facts" });
  await publish(organizationId, agentId);
  const campaign = await sales.createCampaign(organizationId, {
    agentId, budgetCents: 25, concurrency: 1, simulationScenario: "demo", name: "Initial mock call",
  });
  const lead = await sales.createLead(organizationId, {
    businessName: "Sample business", phone: "+12025550165", source: "research", sourceRef: "fixture",
  });
  const grant = receipt("requested_callback");
  const consent = (data: ReturnType<typeof receipt>) => sales.recordConsent(organizationId, lead.id, data);
  await consent(grant);
  const job = await sales.scheduleCallback(organizationId, {
    campaignId: campaign.id, leadId: lead.id, key: "initial", scheduledAt: new Date(0).toISOString(),
  });
  await sales.dispatchNext(organizationId, campaign.id);
  const attempt = await Attempt.findOne({ organizationId, jobId: job.id }).orFail();
  const input = {
    attemptId: attempt._id, key: randomUUID(), scheduledAt: new Date(Date.now() + 60_000).toISOString(),
  };
  const draft = () => api.post(base).set(owner).send(input);
  const result = await draft().expect(201);
  const path = base + "/" + result.body.id;
  const approve = (evidenceRef: string) => api.post(path + "/approve").set(owner).send({ evidenceRef });
  return {
    api, owner, organizationId, campaign, lead, attempt, grant, consent, input, draft,
    followUp: result.body, path, approve,
  };
}

it("requires fresh explicit callback consent and schedules one simulated follow-up after owner review", async () => {
  const { api, owner, organizationId, followUp, approve, draft, grant, consent, input, attempt, lead } = await workspace();
  expect(followUp).toMatchObject({
    status: "awaiting_approval", leadId: lead.id, conversationId: attempt.conversationId,
  });
  await draft().expect(201, followUp);
  await api.post(base).set(owner).send({ ...input, scheduledAt: new Date(Date.now() + 61_000).toISOString() }).expect(409);
  await approve(grant.evidenceRef).expect(409);
  await consent(grant);
  await approve(grant.evidenceRef).expect(409);
  const requested = receipt("requested_callback");
  await consent(requested);
  await approve(randomUUID()).expect(409);
  const [a, b] = await Promise.all([approve(requested.evidenceRef).expect(200), approve(requested.evidenceRef).expect(200)]);
  expect(a.body).toEqual(b.body);
  expect(a.body).toMatchObject({ status: "scheduled", campaignId: followUp.id, jobId: expect.any(String) });
  expect(a.text).not.toContain(requested.evidenceRef);
  expect(await Job.countDocuments({ organizationId, campaignId: followUp.id })).toBe(1);
  const current = (await api.get(base).set(owner).expect(200)).body[0];
  expect(current.jobStatus).toBe("queued");
  await Job.updateOne({ organizationId, _id: current.jobId }, { scheduledAt: new Date(0) });
  await sales.dispatchNext(organizationId, current.campaignId);
  expect(await sales.getCampaign(organizationId, current.campaignId)).toMatchObject({ simulated: 1, spentCents: 25 });
  await api.post(base + "/" + followUp.id + "/cancel").set(owner).expect(409);
  expect((await api.get(base).set(owner)).body[0].jobStatus).toBe("simulated");
});

it("declines opt-in enquiries, stale or foreign receipts and a later opt-out", async () => {
  const { api, owner, consent, approve, input, organizationId, attempt } = await workspace();
  const other = await workspace();
  await api.post(base).set(other.owner).send({ ...input, key: randomUUID() }).expect(404);
  const operator = await api.post("/v1/members").set(owner).send({ role: "operator" }).expect(201);
  await api.get(base).set("Authorization", "Bearer " + operator.body.token).expect(403);
  const enquiry = receipt("opt_in_enquiry");
  await consent(enquiry);
  await approve(enquiry.evidenceRef).expect(409);
  await consent(receipt("opt_out"));
  await approve(enquiry.evidenceRef).expect(409);
  expect(await Campaign.countDocuments({ organizationId })).toBe(1);
  await Attempt.updateOne({ organizationId, _id: attempt._id }, { $set: { status: "failed" } });
  await api.post(base).set(owner).send({ ...input, key: randomUUID() }).expect(409);
});

it("cancels a scheduled follow-up when the founder stops its parent campaign", async () => {
  const { api, owner, consent, approve, campaign, organizationId, followUp } = await workspace();
  const requested = receipt("requested_callback");
  await consent(requested);
  const child = (await approve(requested.evidenceRef).expect(200)).body.campaignId;
  await api.post("/v1/campaigns/" + campaign.id + "/stop").set(owner).expect(200);
  expect(await sales.getCampaign(organizationId, child)).toMatchObject({ status: "stopped", queued: 0, simulated: 0 });
  const row = (await api.get(base).set(owner)).body[0];
  expect(row).toMatchObject({ id: followUp.id, jobStatus: "cancelled" });
});

it("cancels the dedicated follow-up idempotently and leaves permission untouched", async () => {
  const { api, owner, consent, approve, campaign, organizationId, followUp, lead, path } = await workspace();
  const requested = receipt("requested_callback");
  await consent(requested);
  await approve(requested.evidenceRef).expect(200);
  const cancelled = await api.post(path + "/cancel").set(owner).expect(200);
  await api.post(path + "/cancel").set(owner).expect(200, cancelled.body);
  await approve(requested.evidenceRef).expect(409);
  expect(await sales.getCampaign(organizationId, campaign.id)).toMatchObject({ status: "active" });
  expect(await sales.getCampaign(organizationId, followUp.id)).toMatchObject({ status: "stopped" });
  expect(await sales.getLead(organizationId, lead.id)).toMatchObject({ permission: "requested_callback" });
});

it("shows pending follow-ups and server-side activity totals without exposing consent details", async () => {
  const { api, owner, followUp, organizationId, campaign, consent, approve, lead } = await workspace();
  const other = await workspace();
  const pending = await api.get("/v1/billie/action-center").set(owner).expect(200);
  expect(pending.body).toMatchObject({ total: 1, followUpReviews: [{ id: followUp.id }] });
  const requested = receipt("requested_callback");
  await consent(requested);
  await approve(requested.evidenceRef).expect(200);
  await approve(requested.evidenceRef).expect(200);
  expect((await api.get("/v1/billie/action-center").set(owner)).body.total).toBe(0);
  const snapshot = await api.get("/v1/billie/dashboard").set(owner).expect(200);
  expect(snapshot.body).toMatchObject({
    mode: "simulation", attempts: { started: 1, completed: 1, settledCents: 25 },
    queue: { due: 0, reserved: 0 }, campaigns: { active: 2, paused: 0 },
    recentAttempts: [{ campaignId: campaign.id, leadId: lead.id }],
  });
  expect(snapshot.text).not.toContain(requested.evidenceRef);
  expect(snapshot.text).not.toContain(other.lead.id);
  expect(snapshot.text).not.toContain("+12025550165");
  expect(await Job.countDocuments({ organizationId })).toBe(2);
});
