import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { BookingService } from "../src/workforce/booking";
import { Task } from "../src/workforce/billie/models";
import { createOrganization } from "../src/workforce/identity";
import { SalesService } from "../src/workforce/sales";
import { Attempt } from "../src/workforce/sales/attempts";

it("counts starts and settlements by UTC date and bounds private review cards and upcoming demos", async () => {
  const api = request(createApp());
  const { organizationId, token } = await createOrganization({ name: "Synthetic Today lab" });
  const other = await createOrganization({ name: "Synthetic other tenant" });
  const owner = { Authorization: "Bearer " + token };
  const agent = await saveAgent(organizationId, { name: "Billie", instructions: "Verify sources." });
  await publish(organizationId, agent.id);
  const thread = await api.post("/v1/billie/conversations").set(owner)
    .send({ title: "Today test", agentId: agent.id }).expect(201);
  await Task.insertMany(Array.from({ length: 12 }, (_, offset) => ({
    organizationId, agentId: agent.id, conversationId: thread.body.id,
    memberId: randomUUID(), sequence: offset + 1, keyHash: randomUUID(), message: "private test message",
    reply: "private test reply", status: "awaiting_approval", card: { tool: "propose_memory" },
  })));

  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setUTCHours(0, 0, 0, 0);
  yesterday.setTime(yesterday.getTime() - 1000);
  const pastCutoff = new Date(now.getTime() - 50_000);
  const until = new Date(now.getTime() + 86_400_000);
  const event = {
    organizationId, campaignId: randomUUID(), leadId: randomUUID(), agentId: agent.id,
    number: 1, estimatedCents: 25, expiresAt: until,
  };
  await Attempt.insertMany([
    { ...event, _id: randomUUID(), jobId: randomUUID(), status: "completed",
      startedAt: yesterday, endedAt: now, settledCents: 25 },
    { ...event, _id: randomUUID(), jobId: randomUUID(), status: "failed",
      startedAt: now, endedAt: now, failureCode: "PROVIDER_UNAVAILABLE" },
    { ...event, _id: randomUUID(), jobId: randomUUID(), status: "completed",
      startedAt: now, endedAt: now, expiresAt: pastCutoff, settledCents: 25 },
    { ...event, _id: randomUUID(), jobId: randomUUID(), status: "completed",
      startedAt: now, endedAt: now, organizationId: other.organizationId, settledCents: 25 },
  ]);

  const calendar = new BookingService();
  const sales = new SalesService();
  const lead = await sales.createLead(organizationId, {
    source: "research", sourceRef: "fixture", businessName: "Sample", phone: "+12025550169",
  });
  const nextSlot = new Date(Math.ceil((now.getTime() + 30_000) / 1_800_000) * 1_800_000);
  const slot = await calendar.addSlot(organizationId, { start: nextSlot.toISOString() });
  const booking = await calendar.book(organizationId, { slotId: slot.id, leadId: lead.id, key: "sample-booking" });

  const response = await api.get("/v1/billie/dashboard").set(owner).expect(200);
  expect(response.body).toMatchObject({
    utcDay: now.toISOString().slice(0, 10), mode: "simulation",
    attempts: { started: 1, completed: 1, failed: 1, settledCents: 25 },
    prospects: { research: 1, qualified: 0 },
    actions: { total: 12 },
    upcomingAppointments: [booking],
  });
  expect(response.body.recentAttempts).toHaveLength(2);
  expect(response.body.actions.taskReviews).toHaveLength(10);
  expect(response.text).not.toContain("private test");
  const foreign = await api.get("/v1/billie/dashboard").set("Authorization", "Bearer " + other.token).expect(200);
  expect(foreign.body).toMatchObject({ actions: { total: 0 }, prospects: { research: 0 }, upcomingAppointments: [] });
  const member = await api.post("/v1/members").set(owner).send({ role: "viewer" }).expect(201);
  await api.get("/v1/billie/dashboard").set("Authorization", "Bearer " + member.body.token).expect(403);
});
