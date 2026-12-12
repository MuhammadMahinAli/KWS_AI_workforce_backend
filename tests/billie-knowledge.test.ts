import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { createOrganization } from "../src/workforce/identity";

async function workspace() {
  const api = request(createApp());
  const { token, organizationId } = await createOrganization({ name: "Synthetic knowledge lab" });
  const owner = { Authorization: "Bearer " + token };
  const agent = await saveAgent(organizationId, { name: "Billie", instructions: "Use approved sources." });
  await publish(organizationId, agent.id);
  const thread = await api.post("/v1/billie/conversations").set(owner)
    .send({ title: "Teach Billie", agentId: agent.id }).expect(201);
  const threadPath = "/v1/billie/conversations/" + thread.body.id;
  const send = (message: string) => api.post(threadPath + "/messages").set(owner).send({ message, key: randomUUID() });
  const decision = (id: string, value = "approve") =>
    api.post("/v1/billie/tasks/" + id + "/decision").set(owner).send({ decision: value });
  const rehearse = () => api.post("/v1/voice/simulations/inbound").set(owner)
    .send({ agentId: agent.id, key: randomUUID(), scenario: "services" });
  return { api, owner, agent, send, decision, rehearse };
}

it("publishes the exact approved text once and makes it available in the next simulated call", async () => {
  const unit = await workspace();
  const other = await workspace();
  const text = "Our approved fictional services include appointment reminders.";
  const proposal = (await unit.send("Propose public knowledge service menu: " + text).expect(200)).body;
  expect(proposal).toMatchObject({
    status: "awaiting_approval", card: { tool: "propose_knowledge", mode: "offline", current: null,
      visibility: "agent_answers", document: { source: "service menu", text } },
  });
  const before = await unit.rehearse().expect(200);
  expect(before.text).not.toContain(text);
  await other.decision(proposal.id).expect(404);
  const op = await unit.api.post("/v1/members").set(unit.owner).send({ role: "operator" }).expect(201);
  await unit.api.post("/v1/billie/tasks/" + proposal.id + "/decision")
    .set("Authorization", "Bearer " + op.body.token).send({ decision: "approve" }).expect(403);
  const [a, b] = await Promise.all([
    unit.decision(proposal.id).expect(200), unit.decision(proposal.id).expect(200),
  ]);
  expect(a.body).toEqual(b.body);
  expect(a.body.card.publication).toMatchObject({ version: 1, id: expect.any(String) });
  expect((await unit.rehearse().expect(200)).text).toContain(text);
  expect((await other.rehearse().expect(200)).text).not.toContain(text);
});

it("rejects stale revisions after a different review wins or the current source is revoked", async () => {
  const unit = await workspace();
  const propose = async (body: string) => (await unit.send("Teach Billie services: " + body).expect(200)).body;
  const a = await propose("Our sample services include chat.");
  const b = await propose("Our sample services include booking.");
  const first = await unit.decision(a.id).expect(200);
  await unit.decision(b.id).expect(409);
  const stale = await propose("Our sample services include messaging.");
  const current = first.body.card.publication.id;
  await unit.api.post("/v1/knowledge/documents/" + current + "/revoke")
    .set(unit.owner).send({ agentId: unit.agent.id }).expect(200);
  await unit.decision(stale.id).expect(409).expect(res => expect(res.body.error.code).toBe("STALE_KNOWLEDGE"));
  const undone = await propose("Our fictional services include support.");
  expect(undone.card.current).toMatchObject({ id: current, active: false, version: 1 });
  await unit.decision(undone.id, "reject").expect(200);
  await unit.decision(undone.id).expect(409);
  expect((await unit.rehearse().expect(200)).text).not.toContain("fictional services include support");
});
