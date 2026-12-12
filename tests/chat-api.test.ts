import request from "supertest";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";
import { reserve, usage } from "../src/workforce/usage";

it("streams approved answers, isolates visitors, and replays completed turns only once", async () => {
  const api = request(createApp());
  const staff = await createOrganization({ name: "Synthetic" });
  const owner = { Authorization: "Bearer " + staff.token };
  const agent = await api.post("/v1/agents").set(owner)
    .send({ name: "Test", instructions: "Use approved knowledge." }).expect(201);
  const agentId = agent.body.id;
  await api.post("/v1/agents/" + agentId + "/publish").set(owner).expect(200);
  const visitor = async () => {
    const { body } = await api.post("/v1/visitor-sessions").set(owner).send({ agentId }).expect(201);
    return { Authorization: "Bearer " + body.token };
  };
  const a = await visitor(), b = await visitor();
  const knowledge = "/v1/knowledge/documents";
  const doc = { agentId, source: "Hours", text: "The office opens at noon." };
  await api.post(knowledge).set(a).send(doc).expect(403);
  const revision = await api.post(knowledge).set(owner).send(doc).expect(200);
  const created = await api.post("/v1/conversations").set(a).send({ agentId, channel: "chat" }).expect(201);
  const path = "/v1/conversations/" + created.body.id;
  const message = { message: "When does the office open?", key: "turn-1" };
  await api.get(path).set(b).expect(404);
  for (let i = 0; i < 2; i++) {
    const result = await api.post(path + "/messages").set(a).send(message)
      .expect(200).expect("Content-Type", /text\/event-stream/);
    expect(result.text).toContain("event: delta");
    expect(result.text).toContain("noon");
    expect(result.text).toContain("event: done");
  }
  await api.post(path + "/messages").set(a).send({ ...message, message: "Changed" }).expect(409);
  expect((await api.get(path).set(a)).body.messages).toHaveLength(2);
  await api.post(knowledge + "/" + revision.body.id + "/revoke").set(owner).send({ agentId }).expect(200);
  const unknown = await api.post(path + "/messages").set(a).send({ ...message, key: "turn-2" }).expect(200);
  expect(unknown.text).not.toContain("noon");
  const closed = await api.post(path + "/close").set(a).expect(200);
  expect(closed.body.status).toBe("closed");
  expect(closed.body.summary.length).toBeGreaterThan(0);
  await api.get("/v1/usage").set(a).expect(403);
  expect((await api.get("/v1/usage").set(owner)).body.counts.chatRequests).toBe(4);
});

it("keeps quota reservations tenant scoped under contention", async () => {
  const results = await Promise.allSettled(Array.from({length: 53}, () => reserve("A", "voiceTickets")));
  expect(results.filter(r => r.status === "fulfilled")).toHaveLength(50);
  expect((await usage("A")).counts.voiceTickets).toBe(50);
  await expect(reserve("A", "voiceTickets")).rejects.toMatchObject({status:429});
  await reserve("B", "voiceTickets");
  expect((await usage("B")).counts.voiceTickets).toBe(1);
});
