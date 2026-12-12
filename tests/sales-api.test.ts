import { once } from "node:events";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";

const app = createApp();
const api = request(app);
const auth = (token: string) => ({ Authorization: "Bearer " + token });
const fixture = {
  businessName: "Example Studio", source: "research", phone: "+12025550120",
  sourceRef: "synthetic-source", need: "Automate scheduling",
};
const grant = { channel: "voice", kind: "requested_callback", evidenceRef: "synthetic-request" };
const inventory = { start: "2090-02-01T12:30:00Z" };

async function setup() {
  const owner = auth((await createOrganization({ name: "Synthetic sales" })).token);
  const { body: draft } = await api.post("/v1/agents").set(owner)
    .send({ name: "Synthetic agent", instructions: "Use only approved sources" }).expect(201);
  const campaign = { name: "Demo", budgetCents: 50, concurrency: 1, agentId: draft.id };
  const publish = () => api.post("/v1/agents/" + draft.id + "/publish").set(owner).expect(200);
  async function member(role: "operator" | "viewer") {
    const { body } = await api.post("/v1/members").set(owner).send({ role }).expect(201);
    return auth(body.token);
  }
  return { owner, campaign, publish, member };
}

describe("staff sales API", () => {
  it("checks staff permissions, validates consent and simulates a single approved callback", async () => {
    const { owner, campaign, publish, member } = await setup();
    const viewer = await member("viewer");
    const operator = await member("operator");
    await api.get("/v1/leads").expect(401);
    await api.post("/v1/campaigns").set(owner).send(campaign).expect(404);
    await publish();
    await api.post("/v1/campaigns").set(operator).send(campaign).expect(403);
    const { body: created } = await api.post("/v1/campaigns").set(owner).send(campaign).expect(201);
    const path = "/v1/campaigns/" + created.id;
    await api.get("/v1/campaigns").set(viewer).expect(200, [created]);
    await api.post("/v1/leads").set(operator).send({ ...fixture, permission: "opt_in_enquiry" }).expect(400);
    const { body: lead } = await api.post("/v1/leads").set(operator).send(fixture).expect(201);
    expect(lead).toMatchObject({ eligible: false, stage: "research" });
    expect(lead).not.toHaveProperty("phone");
    expect(lead).not.toHaveProperty("sourceRef");
    await api.get("/v1/leads").set(viewer).expect(200, [lead]);
    const leadPath = "/v1/leads/" + lead.id;
    const input = { campaignId: created.id, leadId: lead.id, key: "example", scheduledAt: "2025-01-01T00:00:00Z" };
    await api.post("/v1/callbacks").set(operator).send(input).expect(409);
    await api.post(leadPath + "/consent").set(viewer).send(grant).expect(403);
    const granted = await api.post(leadPath + "/consent").set(operator).send(grant).expect(200);
    expect(granted.body).toMatchObject({ eligible: true, stage: "open" });
    expect(granted.text).not.toContain(grant.evidenceRef);
    await api.patch(leadPath + "/stage").set(operator).send({ stage: "qualified" }).expect(200);
    const { body: job } = await api.post("/v1/callbacks").set(operator).send(input).expect(201);
    await api.post("/v1/callbacks").set(operator).send(input).expect(201, job);
    await api.get(path + "/jobs").set(viewer).expect(200, [job]);
    await api.post(path + "/dispatch").set(viewer).expect(403);
    const { body: simulated } = await api.post(path + "/dispatch").set(operator).expect(200);
    expect(simulated).toMatchObject({ id: job.id, status: "simulated", callId: expect.stringMatching(/^mock-/) });
    expect((await api.post(path + "/dispatch").set(operator).expect(200)).body).toBeNull();
    expect((await api.get(leadPath).set(viewer).expect(200)).body).toMatchObject({ permission: "consumed" });
    await api.get("/v1/analytics").set(viewer).expect(200, {
      leads: 1, qualified: 1, won: 0, conversionRate: 0, simulated: 1, spentCents: 25,
    });
    await api.post(path + "/stop").set(viewer).expect(403);
    await api.post(path + "/stop").set(operator).expect(200);
    await api.post(path + "/dispatch").set(operator).expect(409);
  });

  it("verifies lead and agent ownership before booking or creating a campaign", async () => {
    const a = await setup(), b = await setup();
    await a.publish();
    await api.post("/v1/campaigns").set(b.owner).send(a.campaign).expect(404);
    const { body: lead } = await api.post("/v1/leads").set(a.owner).send(fixture).expect(201);
    const { body: otherLead } = await api.post("/v1/leads").set(b.owner).send(fixture).expect(201);
    const operator = await a.member("operator");
    await api.post("/v1/availability").set(operator).send(inventory).expect(403);
    const { body: slot } = await api.post("/v1/availability").set(a.owner).send(inventory).expect(201);
    const input = { slotId: slot.id, leadId: lead.id, key: "book" };
    await api.post("/v1/appointments").set(operator).send({ ...input, leadId: otherLead.id }).expect(404);
    await api.post("/v1/appointments").set(b.owner).send({ ...input, leadId: otherLead.id }).expect(404);
    await api.get("/v1/availability").set(operator).expect(200, [slot]);
    const { body: receipt } = await api.post("/v1/appointments").set(operator).send(input).expect(201);
    expect(receipt).toMatchObject({ leadId: lead.id, slotId: slot.id, simulated: true, start: new Date(inventory.start).toISOString() });
    await api.post("/v1/appointments").set(operator).send(input).expect(201, receipt);
    await api.get("/v1/appointments").set(a.owner).expect(200, [receipt]);
    await api.get("/v1/appointments").set(b.owner).expect(200, []);
    await api.get("/v1/availability").set(operator).expect(200, []);
    // Booking a demo cannot grant voice consent.
    await api.get("/v1/leads/" + lead.id).set(operator).expect(200, lead);
  });

  it("denies visitors and scopes live campaign snapshots to the authenticated tenant", async () => {
    const { owner, campaign, publish } = await setup();
    await publish();
    const { body } = await api.post("/v1/visitor-sessions").set(owner).send({ agentId: campaign.agentId }).expect(201);
    const visitor = auth(body.token);
    const { body: created } = await api.post("/v1/campaigns").set(owner).send(campaign).expect(201);
    const path = "/v1/campaigns/" + created.id;
    for (const resource of ["/v1/leads", "/v1/appointments", "/v1/analytics", path, path + "/events"]) {
      await api.get(resource).set(visitor).expect(403);
    }
    await api.post(path + "/dispatch").set(visitor).expect(403);
    await api.get(path + "/events").set((await setup()).owner).expect(404);
    await api.get(path).set(owner).expect(200, created);

    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const controller = new AbortController();
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing server address");
      const response = await fetch("http://127.0.0.1:" + address.port + path + "/events", {
        headers: owner, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
      });
      expect(response.headers.get("content-type")).toContain("text/event-stream");
      const stream = response.body!.getReader();
      let frame = "";
      const decoder = new TextDecoder();
      while (!frame.includes("\n\n")) {
        const { done, value } = await stream.read();
        if (done) break;
        frame += decoder.decode(value, { stream: true });
      }
      expect(frame).toContain("event: snapshot");
      expect(frame).toContain(created.id);
    } finally {
      controller.abort();
      server.closeAllConnections();
      server.close();
    }
  });
});
