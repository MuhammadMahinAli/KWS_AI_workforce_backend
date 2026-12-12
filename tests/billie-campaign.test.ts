import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { createOrganization } from "../src/workforce/identity";
import { SalesService } from "../src/workforce/sales";
import { Campaign, Job } from "../src/workforce/sales/models";
import { MockSipProvider } from "../src/workforce/voice/sip";

const path = "/v1/billie/campaign-drafts";
const date = (offset = 60_000) => new Date(Date.now() + offset).toISOString();
const settings = () => ({
  name: "Clinic pilot", scheduledAt: date(), timeZone: "Asia/Kuala_Lumpur",
  callLimit: 2, budgetCents: 50, researchBudgetCents: 0, concurrency: 1, simulationScenario: "demo",
});
const sales = new SalesService();

async function workspace() {
  const api = request(createApp());
  const { organizationId, token } = await createOrganization({ name: "Synthetic campaign lab" });
  const owner = { Authorization: "Bearer " + token };
  const { id: agentId } = await saveAgent(organizationId, { name: "Billie", instructions: "Verify the source" });
  await publish(organizationId, agentId);
  const thread = (await api.post("/v1/billie/conversations").set(owner)
    .send({ agentId, title: "Pilot" }).expect(201)).body.id;
  const ask = async (message: string) => (await api.post("/v1/billie/conversations/" + thread + "/messages")
    .set(owner).send({ message, key: randomUUID() }).expect(200)).body.id;
  const accept = async (task: string) => (await api.post("/v1/billie/tasks/" + task + "/decision")
    .set(owner).send({ decision: "approve" }).expect(200)).body.card;
  const discovery = await accept(await ask("Find 2 aesthetic clinics in Petaling Jaya"));
  const strategy = await accept(await ask("Prepare a campaign strategy"));
  const input = { strategyId: strategy.approvedId, settings: settings() };
  const created = await api.post(path).set(owner).send(input).expect(201);
  const draft = path + "/" + created.body.id;
  const change = (operation: string, data: object) => api.post(draft + "/" + operation).set(owner).send(data);
  const review = (revision = 1) => change("review", { revision });
  const approve = (reviewId: string) => change("approve", { reviewId });
  const launch = (reviewId: string) => change("launch", { reviewId });
  const consent = (leadId: string, kind: "opt_out" | "requested_callback" | "opt_in_enquiry") =>
    sales.recordConsent(organizationId, leadId, { kind, channel: "voice", evidenceRef: randomUUID() });
  return {
    organizationId, owner, api, agentId, input, draft, thread, id: created.body.id as string,
    leads: discovery.prospectIds as [string, string], review, approve, launch, consent,
  };
}

it("reviews consent, launches once and dispatches one approved mock callback on the pinned agent release", async () => {
  const { api, owner, review, approve, launch, consent, organizationId, leads, input, agentId, thread, id } = await workspace();
  const simulate = vi.spyOn(MockSipProvider.prototype, "dial");
  await consent(leads[0], "requested_callback");
  await consent(leads[1], "opt_out");

  const checked = await review().expect(200);
  expect(checked.body).toMatchObject({ stage: "review", review: {
    selected: 1, blocked: 1, estimatedCents: 25,
    prospects: [{ leadId: leads[0], outcome: "selected" }, { leadId: leads[1], outcome: "opted_out" }],
  } });
  const key = checked.body.review.id;
  await review().expect(200, checked.body);
  await launch(key).expect(409);
  await approve(key).expect(200);
  expect(await Campaign.countDocuments({ organizationId })).toBe(0);
  expect(await Job.countDocuments({ organizationId })).toBe(0);

  await publish(organizationId, agentId);
  const results = await Promise.all([launch(key).expect(200), launch(key).expect(200)]);
  expect(results[0].body).toEqual(results[1].body);
  expect(results[0].body.campaignId).toBe(id);
  expect(await Job.countDocuments({ organizationId, campaignId: id })).toBe(1);
  expect(simulate).not.toHaveBeenCalled();
  const campaign = "/v1/campaigns/" + id;
  await api.get(campaign).set(owner).expect(200).expect(response => {
    expect(response.body).toMatchObject({ strategyId: input.strategyId, agentVersion: 1, queued: 1, spentCents: 0 });
  });
  await api.post("/v1/callbacks").set(owner).send({
    campaignId: id, leadId: leads[0], key: "extra", scheduledAt: date(),
  }).expect(409).expect(response => expect(response.body.error.code).toBe("APPROVED_PLAN_ONLY"));

  const dispatch = () => api.post(campaign + "/dispatch").set(owner);
  await dispatch().expect(200, "null");
  await Job.updateOne({ organizationId, campaignId: id }, { scheduledAt: new Date(0) });
  const result = await dispatch().expect(200);
  expect(result.body).toMatchObject({ leadId: leads[0], status: "simulated", conversationId: expect.any(String) });
  const transcript = await api.get("/v1/conversations/" + result.body.conversationId).set(owner).expect(200);
  expect(transcript.body).toMatchObject({ version: 1, simulation: { direction: "outbound", scenario: "demo" } });
  expect(simulate).toHaveBeenCalledOnce();
  const analysis = await api.post("/v1/billie/conversations/" + thread + "/messages").set(owner)
    .send({ message: "Show the latest call report", key: randomUUID() }).expect(200);
  expect(analysis.body.card).toMatchObject({
    tool: "analyze_call",
    report: {
      attempt: { conversationId: result.body.conversationId, settledCents: 25 },
      topic: "demo", transcriptStatus: "available", customerIntent: "unverified",
    },
  });
  const learning = await api.post("/v1/billie/conversations/" + thread + "/messages").set(owner)
    .send({ message: "Learn from this call", key: randomUUID() }).expect(200);
  expect(learning.body.card).toMatchObject({
    tool: "suggest_learning", publicationRequired: true,
    report: { attempt: { conversationId: result.body.conversationId }, topic: "demo" },
  });
  await api.get("/v1/billie/approvals").set(owner).expect(200, []);
  await dispatch().expect(200, "null");
  expect((await sales.getLead(organizationId, leads[0])).permission).toBe("consumed");
  expect((await sales.getLead(organizationId, leads[1])).permission).toBe("opt_out");
});

it("revokes stale approvals when consent or the selected set changes", async () => {
  const { review, approve, launch, consent, leads, organizationId } = await workspace();
  const empty = await review().expect(200);
  await approve(empty.body.review.id).expect(409).expect(res => {
    expect(res.body.error.code).toBe("NO_ELIGIBLE_PROSPECTS");
  });
  await consent(leads[0], "requested_callback");
  await approve(empty.body.review.id).expect(409);
  const checked = await review().expect(200);
  await approve(checked.body.review.id).expect(200);
  await consent(leads[0], "opt_out");
  const disconnected = await launch(checked.body.review.id).expect(409);
  expect(disconnected.body.error.code).toBe("STALE_REVIEW");
  expect(await Campaign.countDocuments({ organizationId })).toBe(0);
  expect(await Job.countDocuments({ organizationId })).toBe(0);
});

it("enforces preview spending and call limits and requires a fresh review after edits", async () => {
  const { api, owner, input, draft, review, approve, launch, consent, leads, organizationId } = await workspace();
  for (const id of leads) await consent(id, "opt_in_enquiry");
  const edit = (revision: number, callLimit: number, budgetCents: number) => api.patch(draft).set(owner)
    .send({ revision, settings: { ...input.settings, callLimit, budgetCents } });
  await edit(1, 2, 25).expect(200);
  const capped = await review(2).expect(200);
  expect(capped.body.review.prospects.map((row: { outcome: string }) => row.outcome)).toEqual(["selected", "budget_limit"]);
  await approve(capped.body.review.id).expect(200);
  await edit(2, 1, 50).expect(200);
  await edit(2, 1, 50).expect(409);
  await launch(capped.body.review.id).expect(409);
  const reviewed = await review(3).expect(200);
  expect(reviewed.body.review.prospects.map((row: { outcome: string }) => row.outcome)).toEqual(["selected", "call_limit"]);
  await approve(reviewed.body.review.id).expect(200);
  await launch(reviewed.body.review.id).expect(200);
  expect(await Job.countDocuments({ organizationId })).toBe(1);
  await edit(3, 2, 50).expect(409);
});

it("denies foreign owners and operators and rejects missing approvals, invalid time zones and expired schedules", async () => {
  const a = await workspace();
  const b = await workspace();
  await a.api.get(a.draft).set(b.owner).expect(404);
  await a.api.post(a.draft + "/review").set(b.owner).send({ revision: 1 }).expect(404);
  await a.api.post(path).set(b.owner).send(a.input).expect(404);
  await a.launch(randomUUID()).expect(409);
  const operator = await a.api.post("/v1/members").set(a.owner).send({ role: "operator" }).expect(201);
  const auth = { Authorization: "Bearer " + operator.body.token };
  await a.api.get(path).set(auth).expect(403);
  await a.api.post(a.draft + "/approve").set(auth).send({ reviewId: randomUUID() }).expect(403);
  await a.api.post(path).set(a.owner).send({ ...a.input, settings: { ...a.input.settings, timeZone: "Malaya" } }).expect(400);
  await a.api.post(path).set(a.owner).send({ ...a.input, settings: { ...a.input.settings, scheduledAt: date(-1_000) } }).expect(409);
});

it("blocks duplicate pending callbacks and preserves pause, resume and emergency stop", async () => {
  const { api, owner, organizationId, review, approve, launch, consent, leads, agentId, id } = await workspace();
  const [first, second] = leads;
  await consent(first, "requested_callback");
  await consent(second, "requested_callback");
  const old = await sales.createCampaign(organizationId, { name: "Existing", agentId, budgetCents: 25, concurrency: 1 });
  await sales.scheduleCallback(organizationId, { campaignId: old.id, leadId: second, key: "existing", scheduledAt: date() });
  const checked = await review().expect(200);
  expect(checked.body.review.prospects[1]).toMatchObject({ leadId: second, outcome: "callback_pending" });
  await approve(checked.body.review.id).expect(200);
  await launch(checked.body.review.id).expect(200);
  const run = "/v1/campaigns/" + id;
  await api.post(run + "/pause").set(owner).expect(200);
  await Job.updateOne({ organizationId, campaignId: id }, { scheduledAt: new Date(0) });
  await api.post(run + "/dispatch").set(owner).expect(200, "null");
  await api.post(run + "/resume").set(owner).expect(200);
  await api.post(run + "/stop").set(owner).expect(200);
  await api.post(run + "/resume").set(owner).expect(409);
  expect(await Job.findOne({ organizationId, campaignId: id })).toMatchObject({ status: "cancelled" });
  expect((await sales.getLead(organizationId, first)).permission).toBe("requested_callback");
});
