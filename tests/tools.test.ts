import request from "supertest";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";

const api = request(createApp());
const auth = (token: string) => ({ Authorization: "Bearer " + token });

async function setup(allowed?: string[]) {
  const owner = auth((await createOrganization({ name: "Synthetic sales lab" })).token);
  const { body: [template] } = await api.get("/v1/templates").set(owner).expect(200);
  const { body: agent } = await api.post("/v1/agents").set(owner)
    .send({ ...template, tools: allowed ?? template.tools }).expect(201);
  await api.post("/v1/agents/" + agent.id + "/publish").set(owner).expect(200);
  const { body } = await api.post("/v1/visitor-sessions").set(owner).send({ agentId: agent.id }).expect(201);
  const visitor = auth(body.token);
  const { body: session } = await api.post("/v1/conversations").set(visitor)
    .send({ agentId: agent.id, channel: "chat" }).expect(201);
  const path = "/v1/conversations/" + session.id;
  const tool = (input: object) => api.post(path + "/tools").set(owner).send(input);
  return { owner, visitor, agent, session, path, tool };
}

it("pins the permitted tools to the published release and requires staff authorization", async () => {
  const a = await setup(["check_availability"]);
  const b = await setup();
  const handoff = { tool: "human_handoff" };
  await api.patch("/v1/agents/" + a.agent.id).set(a.owner)
    .send({ name: "Updated", instructions: "Provide help", tools: ["human_handoff"] }).expect(200);
  await api.post("/v1/agents/" + a.agent.id + "/publish").set(a.owner).expect(200);
  await a.tool(handoff).expect(403);
  await api.post(a.path + "/tools").set(b.owner).send(handoff).expect(404);
  await api.post(b.path + "/tools").set(b.visitor).send(handoff).expect(403);
  await b.tool({ ...handoff, organizationId: "external" }).expect(400);
  await b.tool({ tool: "unavailable" }).expect(400);
  const receipt = { conversationId: b.session.id, status: "requested" };
  await b.tool(handoff).expect(200, receipt);
  await b.tool(handoff).expect(200, receipt);
  await api.get("/v1/handoffs").set(b.owner).expect(200, [receipt]);
  await api.get("/v1/handoffs").set(a.owner).expect(200, []);
});

it("grounds a demo enquiry, verifies availability, replays a booking and cancels a callback on opt-out", async () => {
  const { owner, visitor, agent, path, tool } = await setup();
  await api.post("/v1/knowledge/documents").set(owner)
    .send({ agentId: agent.id, source: "Demo FAQ", text: "A demo takes thirty minutes." }).expect(200);
  const turn = await api.post(path + "/messages").set(visitor)
    .send({ message: "How long is a demo?", key: "one" }).expect(200);
  expect(turn.text).toContain("thirty minutes");
  const { body: lead } = await api.post("/v1/leads").set(owner)
    .send({ source: "enquiry", businessName: "Fixture", sourceRef: "form-a", phone: "+12025550138" }).expect(201);
  const { body: slot } = await api.post("/v1/availability").set(owner)
    .send({ start: "2090-10-08T10:00:00Z" }).expect(201);
  await tool({ tool: "check_availability" }).expect(200, [slot]);
  const booking = { tool: "book_demo", slotId: slot.id, leadId: lead.id, key: "booking-a" };
  await tool(booking).expect(400);
  const confirmed = { ...booking, confirmed: true };
  const booked = await tool(confirmed).expect(200);
  expect(booked.body.simulated).toBe(true);
  await tool(confirmed).expect(200, booked.body);
  await tool({ tool: "check_availability" }).expect(200, []);
  const { body: campaign } = await api.post("/v1/campaigns").set(owner)
    .send({ name: "Fixture", budgetCents: 50, concurrency: 1, agentId: agent.id }).expect(201);
  const callback = {
    tool: "request_callback", campaignId: campaign.id, leadId: lead.id, key: "callback-a",
    confirmed: true, scheduledAt: "2090-10-10T12:00:00Z",
  };
  await tool(callback).expect(409);
  await api.post("/v1/leads/" + lead.id + "/consent").set(owner)
    .send({ channel: "voice", kind: "requested_callback", evidenceRef: "verified-request-a" }).expect(200);
  await tool(callback).expect(200);
  await tool({ tool: "record_opt_out", leadId: lead.id }).expect(200);
  const jobs = await api.get("/v1/campaigns/" + campaign.id + "/jobs").set(owner).expect(200);
  expect(jobs.body).toMatchObject([{ status: "cancelled" }]);
  const closed = await api.post(path + "/close").set(visitor).expect(200);
  expect(closed.body.summary).toContain("thirty minutes");
  expect((await api.get("/v1/usage").set(owner).expect(200)).body.counts.chatRequests).toBe(1);
  await tool({ tool: "check_availability" }).expect(409);
});
