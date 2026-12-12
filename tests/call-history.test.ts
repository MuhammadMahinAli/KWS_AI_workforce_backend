import { randomUUID } from "node:crypto";
import request from "supertest";
import { beforeEach, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";
import { Job } from "../src/workforce/sales/models";
import { simulationSweep } from "../src/workforce/sales/simulation";
import { MockVoiceProvider } from "../src/workforce/voice/provider";
import { MockSipProvider } from "../src/workforce/voice/sip";

let api: ReturnType<typeof request>;
beforeEach(() => { api = request(createApp()); });
const inbound = "/v1/voice/simulations/inbound";
const history = "/v1/conversations";
const auth = (token: string) => ({ Authorization: "Bearer " + token });
const offer = "Synthetic services are available.";
const lead = {
  businessName: "Fixture Studio", phone: "+12025550133", source: "research",
  sourceRef: "synthetic-source", need: "Private fixture notes",
};
const evidenceRef = "synthetic-request";

async function workspace() {
  const { token, organizationId } = await createOrganization({ name: "Synthetic calls" });
  const owner = auth(token);
  const { body: agent } = await api.post("/v1/agents").set(owner).send({
    name: "Sales", instructions: "Use approved sources.", tools: ["record_opt_out"],
  }).expect(201);
  const agentId: string = agent.id;
  await api.post("/v1/agents/" + agentId + "/publish").set(owner).expect(200);
  await api.post("/v1/knowledge/documents").set(owner)
    .send({ agentId, source: "Offer", text: offer }).expect(200);
  return { owner, agentId, organizationId };
}

it("scopes inbound simulations to staff and stores one closed transcript per tenant and key", async () => {
  const { owner, agentId } = await workspace();
  const other = await workspace();
  const input = { agentId, key: randomUUID(), scenario: "services" };
  const visitor = await api.post("/v1/visitor-sessions").set(owner).send({ agentId }).expect(201);
  const member = (role: string) => api.post("/v1/members").set(owner).send({ role }).expect(201);
  const viewer = auth((await member("viewer")).body.token);
  const operator = auth((await member("operator")).body.token);
  await api.post(inbound).send(input).expect(401);
  await api.post(inbound).set(viewer).send(input).expect(403);
  await api.post(inbound).set(auth(visitor.body.token)).send(input).expect(403);
  await api.post(inbound).set(owner).send({ ...input, phone: lead.phone }).expect(400);
  await api.post(inbound).set(other.owner).send(input).expect(404);

  const simulate = () => api.post(inbound).set(operator).send(input).expect(200);
  const [first, retry] = await Promise.all([simulate(), simulate()]);
  expect(first.body).toMatchObject({
    agentId, channel: "voice", status: "closed", version: 1,
    simulation: { direction: "inbound", scenario: "services", callId: expect.stringMatching(/^mock-/) },
    messages: [{ role: "user" }, { role: "assistant", text: expect.stringContaining(offer) }],
  });
  expect(first.body.summary).toMatch(/simulated inbound/i);
  expect(first.text).not.toContain(input.key);
  expect(retry.body).toEqual(first.body);
  await api.post(inbound).set(owner).send({ ...input, scenario: "demo" }).expect(409);
  await api.get(history).set(viewer).expect(200, [first.body]);
  await api.get(history + "/" + first.body.id).set(auth(visitor.body.token)).expect(404);
  const second = await api.post(inbound).set(other.owner).send({ ...input, agentId: other.agentId }).expect(200);
  expect(second.body.simulation.callId).not.toBe(first.body.simulation.callId);
});

async function queuedCallback() {
  const { owner, agentId, organizationId } = await workspace();
  const campaign = { agentId, name: "Mock", concurrency: 1, budgetCents: 25, simulationScenario: "services" };
  const { body } = await api.post("/v1/campaigns").set(owner).send(campaign).expect(201);
  expect(body.simulationScenario).toBe("services");
  const path = "/v1/campaigns/" + body.id;
  const leadId: string = (await api.post("/v1/leads").set(owner).send(lead).expect(201)).body.id;
  const consent = "/v1/leads/" + leadId + "/consent";
  const callback = { campaignId: body.id, leadId, scheduledAt: "2025-01-01T00:00:00Z", key: "first" };
  await api.post("/v1/callbacks").set(owner).send(callback).expect(409);
  await api.post(consent).set(owner).send({ channel: "voice", kind: "requested_callback", evidenceRef }).expect(200);
  await api.post("/v1/callbacks").set(owner).send(callback).expect(201);
  return { owner, agentId, path, leadId, consent, organizationId };
}

it("links a permitted callback to one private, read-only simulated transcript and one charge", async () => {
  const { owner, agentId, path, leadId } = await queuedCallback();
  const { body: job } = await api.post(path + "/dispatch").set(owner).expect(200);
  expect(job).toMatchObject({
    status: "simulated", callId: expect.stringMatching(/^mock-/), conversationId: expect.any(String),
  });
  expect((await api.post(path + "/dispatch").set(owner).expect(200)).body).toBeNull();
  await api.get(path + "/jobs").set(owner).expect(200, [job]);
  const url = history + "/" + job.conversationId;
  const transcript = await api.get(url).set(owner).expect(200);
  expect(transcript.body).toMatchObject({
    id: job.conversationId, agentId, channel: "voice", status: "closed",
    simulation: { direction: "outbound", callId: job.callId, scenario: "services" },
    messages: [{ role: "user" }, { role: "assistant", text: expect.stringContaining(offer) }],
  });
  expect(transcript.body.summary).toMatch(/simulated outbound/i);
  for (const value of [lead.phone, lead.need, lead.businessName, lead.sourceRef, evidenceRef, leadId]) {
    expect(transcript.text).not.toContain(value);
  }
  await api.get(history).set(owner).expect(200, [transcript.body]);
  await api.get(url).set((await workspace()).owner).expect(404);
  // A regular closed conversation allows this tool. A synthetic receipt cannot authorize it.
  await api.post(url + "/tools").set(owner).send({ tool: "record_opt_out", leadId }).expect(403);
  expect((await api.get("/v1/leads/" + leadId).set(owner)).body.permission).toBe("consumed");
  expect((await api.get(path).set(owner)).body).toMatchObject({ simulated: 1, spentCents: 25 });
});

it.each(["opt_out", "stop"])("discards a pending simulation after %s without a transcript or charge", async action => {
  const { owner, path, consent } = await queuedCallback();
  const resume = Promise.withResolvers<void>();
  const original = MockSipProvider.prototype.dial;
  const dial = vi.spyOn(MockSipProvider.prototype, "dial")
    .mockImplementationOnce(async function (this: MockSipProvider, input) {
      await resume.promise;
      return original.call(this, input);
    });
  const pending = api.post(path + "/dispatch").set(owner).then(response => response);
  let result;
  try {
    await vi.waitFor(() => expect(dial).toHaveBeenCalledOnce(), { timeout: 3000 });
    if (action === "stop") await api.post(path + "/stop").set(owner).expect(200);
    else await api.post(consent).set(owner).send({ channel: "voice", kind: action, evidenceRef: "stop" }).expect(200);
  } finally {
    resume.resolve();
    result = await pending;
    dial.mockRestore();
  }
  expect(result.status).toBe(200);
  expect(result.body).toBeNull();
  await api.get(history).set(owner).expect(200, []);
  expect((await api.get(path + "/jobs").set(owner)).body).toMatchObject([{ status: "cancelled", callId: null }]);
  expect((await api.get(path).set(owner)).body).toMatchObject({
    spentCents: 0, reservedCents: 0, active: 0, simulated: 0,
  });
  const attempts = await api.get("/v1/call-attempts").set(owner).expect(200);
  expect(attempts.body.items).toMatchObject([{
    status: "cancelled", failureCode: action === "stop" ? "CAMPAIGN_STOPPED" : "CONSENT_REVOKED", settledCents: 0,
  }]);
});

it("recovers a failed offline turn on a later sweep without consuming consent or spending twice", async () => {
  const { owner, organizationId, path, leadId } = await queuedCallback();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(MockVoiceProvider.prototype, "text").mockImplementationOnce(() => {
    throw new Error("synthetic failure detail");
  });
  const failed = await api.post(path + "/dispatch").set(owner).expect(503);
  expect(failed.text + JSON.stringify(log.mock.calls)).not.toContain("synthetic failure detail");
  await api.get(history).set(owner).expect(200, []);
  expect((await api.get(path).set(owner)).body).toMatchObject({ spentCents: 0, reservedCents: 25 });
  expect((await api.get("/v1/leads/" + leadId).set(owner)).body.permission).toBe("requested_callback");
  await Job.updateOne({ organizationId, leadId, status: "reserved" }, { $set: { leaseUntil: new Date(0) } });
  await simulationSweep();
  await simulationSweep();
  const jobs = await api.get(path + "/jobs").set(owner).expect(200);
  expect(jobs.body).toMatchObject([{ status: "simulated", conversationId: expect.any(String) }]);
  expect((await api.get(history).set(owner)).body).toMatchObject([{ id: jobs.body[0].conversationId }]);
  expect((await api.get(path).set(owner)).body).toMatchObject({ spentCents: 25, reservedCents: 0, simulated: 1 });
});

it("counts a new inbound simulation once and refuses a change to an existing campaign scenario", async () => {
  const { owner, agentId } = await workspace();
  const input = { agentId, key: randomUUID(), scenario: "demo" };
  const first = await api.post(inbound).set(owner).send(input).expect(200);
  await api.post(inbound).set(owner).send(input).expect(200, first.body);
  expect((await api.get("/v1/usage").set(owner)).body.counts.voiceTickets).toBe(1);
  const campaign = { agentId, name: "Fixed", concurrency: 1, budgetCents: 25 };
  await api.post("/v1/campaigns").set(owner).send(campaign).expect(201);
  await api.post("/v1/campaigns").set(owner).send({ ...campaign, simulationScenario: "pricing" }).expect(409);
});

it("lists paginated attempt history and exposes only grounded rehearsal excerpts", async () => {
  const { owner, path, organizationId } = await queuedCallback();
  const failed = vi.spyOn(MockSipProvider.prototype, "dial").mockRejectedValueOnce(new Error("sensitive transport detail"));
  await api.post(path + "/dispatch").set(owner).expect(503);
  expect(failed).toHaveBeenCalledOnce();
  const listing = "/v1/call-attempts";
  const first = await api.get(listing).set(owner).expect(200);
  expect(first.body.items).toMatchObject([
    { number: 1, status: "failed", failureCode: "PROVIDER_UNAVAILABLE", estimatedCents: 25, settledCents: 0 },
  ]);
  expect(first.text).not.toContain("sensitive transport detail");
  expect(first.text).not.toContain(lead.phone);
  expect(first.text).not.toContain(evidenceRef);
  const retry = await Job.findOne({ organizationId }).orFail();
  await Job.updateOne({ organizationId, _id: retry._id }, { $set: { leaseUntil: new Date(0) } });
  const receipt = await api.post(path + "/dispatch").set(owner).expect(200);

  const top = await api.get(listing).query({ campaignId: retry.campaignId, limit: "1" }).set(owner).expect(200);
  const succeeded = top.body.items[0];
  expect(succeeded).toMatchObject({
    number: 2, status: "completed", conversationId: receipt.body.conversationId, settledCents: 25,
    durationMs: expect.any(Number),
  });
  expect(top.body.next).toBe(succeeded.id);
  const next = await api.get(listing).query({ after: top.body.next, limit: "1" }).set(owner).expect(200);
  expect(next.body).toEqual({ items: first.body.items, next: null });
  await api.get(listing).query({ limit: "51" }).set(owner).expect(400);
  await api.get(listing).query({ organizationId }).set(owner).expect(400);
  const details = listing + "/" + succeeded.id;
  await api.get(details).set(owner).expect(200, succeeded);
  const report = await api.get(details + "/report").set(owner).expect(200);
  expect(report.body).toMatchObject({
    transcriptStatus: "available", topic: "services", customerIntent: "unverified", nextAction: "review_sample",
    evidence: [{ role: "user", excerpt: "What services do you offer?", offsetMs: expect.any(Number) },
      { role: "assistant", excerpt: expect.stringContaining(offer), offsetMs: expect.any(Number) }],
  });
  expect(report.body.evidence[1].offsetMs).toBeGreaterThanOrEqual(report.body.evidence[0].offsetMs);
  const missed = await api.get(listing + "/" + first.body.items[0].id + "/report").set(owner).expect(200);
  expect(missed.body).toMatchObject({ transcriptStatus: "not_recorded", topic: null, evidence: [] });
  const other = await workspace();
  await api.get(details).set(other.owner).expect(404);
  await api.get(details + "/report").set(other.owner).expect(404);
  await api.get(listing).query({ after: top.body.next }).set(other.owner).expect(404);
});

it("keeps a timed-out attempt and prevents an expired worker from overwriting the next result", async () => {
  const { owner, path, organizationId } = await queuedCallback();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const dial = MockSipProvider.prototype.dial;
  vi.spyOn(MockSipProvider.prototype, "dial").mockImplementationOnce(async function (this: MockSipProvider, input) {
    entered.resolve();
    await release.promise;
    return dial.call(this, input);
  });
  const pending = api.post(path + "/dispatch").set(owner).then(response => response);
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Provider never entered"); })]);
    const first = (await api.get("/v1/call-attempts").set(owner).expect(200)).body.items[0];
    expect(first.status).toBe("reserved");
    await api.get("/v1/call-attempts/" + first.id + "/report").set(owner).expect(200).expect(response => {
      expect(response.body).toMatchObject({ transcriptStatus: "awaiting_result", nextAction: "wait" });
    });
    await Job.updateOne({ organizationId, status: "reserved" }, { $set: { leaseUntil: new Date(0) } });
    await api.post(path + "/dispatch").set(owner).expect(200);
  } finally {
    release.resolve();
    await pending;
  }
  expect(await pending).toMatchObject({ status: 200, body: null });
  const attempts = (await api.get("/v1/call-attempts").set(owner).expect(200)).body.items;
  expect(attempts).toMatchObject([
    { number: 2, status: "completed", settledCents: 25 },
    { number: 1, status: "expired", failureCode: "LEASE_EXPIRED", settledCents: 0 },
  ]);
});
