import { randomUUID } from "node:crypto";
import mongoose, { mongo } from "mongoose";
import request from "supertest";
import { expect, inject, it, vi } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { BookingService } from "../src/workforce/booking";
import { createOrganization } from "../src/workforce/identity";
import { SalesService } from "../src/workforce/sales";
import { Attempt } from "../src/workforce/sales/attempts";
import { Job } from "../src/workforce/sales/models";
import { MockSipProvider } from "../src/workforce/voice/sip";

type Db = NonNullable<typeof mongoose.connection.db>;
type Backup = Array<{ collection: string; data: Uint8Array; indexes: mongo.Document[] }>;

// The only caller passes the disposable test connection. No files or external credentials.
async function snapshot(source: Db): Promise<Backup> {
  return Promise.all((await source.listCollections({ type: "collection" }).toArray()).map(async ({ name }) => {
    const collection = source.collection(name);
    const data = await collection.find().sort({ _id: 1 }).toArray();
    return { collection: name, data: mongo.BSON.serialize({ data }), indexes: await collection.indexes() };
  }));
}

function applicationIndexes(indexes: mongo.Document[]) {
  return indexes.map(({ name, key, unique, partialFilterExpression, expireAfterSeconds }) => ({
    name, key, unique: unique ?? false, partialFilterExpression, expireAfterSeconds,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

it("restores a synthetic workspace with reusable credentials, approved knowledge, suppression, booking and queue recovery", async () => {
  const source = mongoose.connection.db;
  if (!source || !source.databaseName.startsWith("kws_test_")) throw new Error("Requires the disposable test database");
  const root = mongoose.connection.getClient();
  const restoredName = "kws_test_restore_" + randomUUID().replaceAll("-", "");
  const destination = root.db(restoredName);
  expect(await destination.listCollections().toArray()).toHaveLength(0);

  const sales = new SalesService();
  const calendar = new BookingService();
  const api = request(createApp());
  const { organizationId, token } = await createOrganization({ name: "Synthetic restore lab" });
  const other = await createOrganization({ name: "Synthetic outside tenant" });
  const owner = { Authorization: "Bearer " + token };
  const agent = await saveAgent(organizationId, { name: "Billie", instructions: "Use approved knowledge." });
  await publish(organizationId, agent.id);
  const thread = (await api.post("/v1/billie/conversations").set(owner)
    .send({ title: "Recovery rehearsal", agentId: agent.id }).expect(201)).body.id;
  const fact = "Our approved sample services include appointment reminders.";
  const proposal = (await api.post("/v1/billie/conversations/" + thread + "/messages").set(owner)
    .send({ message: "Teach Billie services: " + fact, key: "restore-source" }).expect(200)).body.id;
  const approve = (client: typeof api) => client.post("/v1/billie/tasks/" + proposal + "/decision")
    .set(owner).send({ decision: "approve" }).expect(200);
  const accepted = await approve(api);

  const queued = await sales.createLead(organizationId, {
    businessName: "Synthetic requested callback", phone: "+12025550177", source: "enquiry", sourceRef: "fixture",
  });
  const suppressed = await sales.createLead(organizationId, {
    businessName: "Synthetic opted out", phone: "+12025550178", source: "research", sourceRef: "fixture",
  });
  await sales.recordConsent(organizationId, suppressed.id, {
    kind: "opt_out", channel: "voice", evidenceRef: "fixture-optout",
  });
  const permission = { kind: "requested_callback", channel: "voice", evidenceRef: "fixture-request" } as const;
  await sales.recordConsent(organizationId, queued.id, permission);
  const campaign = await sales.createCampaign(organizationId, {
    agentId: agent.id, name: "Restored rehearsal", concurrency: 1, budgetCents: 25, simulationScenario: "services",
  });
  const requestCallback = { campaignId: campaign.id, leadId: queued.id, key: "restore-one", scheduledAt: new Date(0).toISOString() };
  const job = await sales.scheduleCallback(organizationId, requestCallback);
  const halfHour = 30 * 60_000;
  const start = new Date(Math.ceil((Date.now() + 60_000) / halfHour) * halfHour).toISOString();
  const slot = await calendar.addSlot(organizationId, { start });
  const bookingInput = { slotId: slot.id, leadId: queued.id, key: "restore-booking" };
  const appointment = await calendar.book(organizationId, bookingInput);

  const earlierLead = await sales.createLead(organizationId, {
    businessName: "Synthetic prior callback", phone: "+12025550179", source: "enquiry", sourceRef: "prior-fixture",
  });
  await sales.recordConsent(organizationId, earlierLead.id, { ...permission, evidenceRef: "prior-request" });
  const earlierCampaign = await sales.createCampaign(organizationId, {
    agentId: agent.id, name: "Prior rehearsal", concurrency: 1, budgetCents: 25,
  });
  const earlierJob = await sales.scheduleCallback(organizationId, {
    campaignId: earlierCampaign.id, leadId: earlierLead.id, key: "prior-call", scheduledAt: new Date(0).toISOString(),
  });
  await sales.dispatchNext(organizationId, earlierCampaign.id);
  const priorAttempt = await Attempt.findOne({ organizationId, jobId: earlierJob.id }).orFail();
  const followUpInput = {
    attemptId: priorAttempt._id, key: randomUUID(), scheduledAt: new Date(Date.now() + 300_000).toISOString(),
  };
  const createFollowUp = (client: typeof api) => client.post("/v1/billie/follow-ups")
    .set(owner).send(followUpInput).expect(201);
  const followUp = await createFollowUp(api);

  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = MockSipProvider.prototype.dial;
  const dial = vi.spyOn(MockSipProvider.prototype, "dial").mockImplementationOnce(async function (this: MockSipProvider, input) {
    entered.resolve();
    await release.promise;
    return original.call(this, input);
  });
  const stranded = sales.dispatchNext(organizationId, campaign.id);
  let backup: Backup;
  try {
    await Promise.race([entered.promise, stranded.then(() => { throw new Error("Simulation did not reserve a job"); })]);
    await Job.updateOne({ organizationId, _id: job.id, status: "reserved" }, { $set: { leaseUntil: new Date(0) } });
    backup = await snapshot(source);
  } finally {
    release.resolve();
    await stranded;
    dial.mockRestore();
  }
  await expect(stranded).resolves.toBeNull();

  for (const { collection, data } of backup) {
    await destination.createCollection(collection);
    const rows = mongo.BSON.deserialize(data).data as mongo.Document[];
    if (rows.length) await destination.collection(collection).insertMany(rows);
  }

  await mongoose.disconnect();
  await mongoose.connect(inject("testMongoUri"), { dbName: restoredName });
  for (const model of Object.values(mongoose.models)) await model.createIndexes();

  const database = mongoose.connection.db;
  expect(database?.databaseName).toBe(restoredName);
  if (!database) throw new Error("Restore connection unavailable");
  for (const entry of backup) {
    const collection = database.collection(entry.collection);
    expect(await collection.find().sort({ _id: 1 }).toArray()).toEqual(mongo.BSON.deserialize(entry.data).data);
    expect(applicationIndexes(await collection.indexes())).toEqual(applicationIndexes(entry.indexes));
  }

  const recovered = request(createApp());
  await approve(recovered).expect(200, accepted.body);
  await createFollowUp(recovered).expect(201, followUp.body);
  await recovered.post("/v1/billie/follow-ups/" + followUp.body.id + "/approve")
    .set(owner).send({ evidenceRef: "prior-request" }).expect(409);
  await recovered.get("/v1/billie/conversations/" + thread)
    .set("Authorization", "Bearer " + other.token).expect(404);
  await recovered.post("/v1/leads/" + suppressed.id + "/consent").set(owner).send(permission).expect(409);
  expect(await sales.getLead(organizationId, suppressed.id)).toMatchObject({ permission: "opt_out", eligible: false });
  expect(await calendar.book(organizationId, bookingInput)).toEqual(appointment);
  expect(await sales.scheduleCallback(organizationId, requestCallback)).toMatchObject({ id: job.id, status: "reserved" });

  const resumed = await recovered.post("/v1/campaigns/" + campaign.id + "/dispatch").set(owner).expect(200);
  expect(resumed.body).toMatchObject({ status: "simulated", id: job.id, conversationId: expect.any(String) });
  const report = await recovered.get("/v1/conversations/" + resumed.body.conversationId).set(owner).expect(200);
  expect(report.text).toContain(fact);
  await recovered.post("/v1/campaigns/" + campaign.id + "/dispatch").set(owner).expect(200, "null");
  expect(await sales.getCampaign(organizationId, campaign.id)).toMatchObject({ simulated: 1, spentCents: 25 });
  expect((await recovered.get("/v1/call-attempts").query({ campaignId: campaign.id }).set(owner).expect(200)).body.items).toMatchObject([
    { number: 2, status: "completed", settledCents: 25 }, { number: 1, status: "expired", settledCents: 0 },
  ]);
}, 20_000);
