import mongoose from "mongoose";
import { expect, it, vi } from "vitest";
import { publish, saveAgent } from "../src/workforce/agents";
import { Conversations } from "../src/workforce/conversations";
import { authenticate, createOrganization, issueCredential, revokeCredential } from "../src/workforce/identity";
import { VoiceSessions } from "../src/workforce/voice-session";

const conversations = new Conversations();
const voice = new VoiceSessions(conversations);

async function tenant() {
  const { token } = await createOrganization({ name: "Synthetic" });
  return authenticate("Bearer " + token);
}

async function setup() {
  const owner = await tenant();
  const agent = await saveAgent(owner.organizationId, { name: "Test", instructions: "Help with sales" });
  await publish(owner.organizationId, agent.id);
  const account = async (role: "visitor" | "viewer") => {
    const { token } = await issueCredential(owner, role, agent.id);
    return authenticate("Bearer " + token);
  };
  const who = await account("visitor");
  const { id } = await conversations.create(who, { agentId: agent.id, channel: "voice" });
  return { id, owner, account, who, agentId: agent.id };
}

it("scopes ticket issuance by tenant, role, visitor, channel and conversation state", async () => {
  const { id, who, account, agentId } = await setup();
  await expect(voice.issue(await tenant(), id)).rejects.toMatchObject({ status: 404 });
  await expect(voice.issue(await account("visitor"), id)).rejects.toMatchObject({ status: 404 });
  await expect(voice.issue(await account("viewer"), id)).rejects.toMatchObject({ status: 403 });
  const chat = await conversations.create(who, { agentId, channel: "chat" });
  await expect(voice.issue(who, chat.id)).rejects.toMatchObject({ status: 409 });
  await conversations.finish(who, id);
  await expect(voice.issue(who, id)).rejects.toMatchObject({ status: 409 });
});

it("admits exactly one issuer and consumer, preserves receipts and closes idempotently", async () => {
  const { id, who } = await setup();
  const race = await Promise.allSettled([voice.issue(who, id), voice.issue(who, id)]);
  const success = race.filter(result => result.status === "fulfilled");
  expect(success).toHaveLength(1);
  expect(race.find(r => r.status === "rejected")?.reason).toMatchObject({ code: "VOICE_IN_USE" });
  const { ticket } = success[0].value;
  expect(JSON.stringify(await mongoose.model("VoiceLease").find().lean())).not.toContain(ticket);
  const sockets = await Promise.allSettled([voice.consume(ticket), voice.consume(ticket)]);
  const connected = sockets.filter(result => result.status === "fulfilled");
  expect(connected).toHaveLength(1);
  await expect(voice.consume(ticket)).rejects.toMatchObject({ status: 401 });
  await expect(voice.issue(who, id)).rejects.toMatchObject({ status: 409 });
  const session = connected[0].value;
  await session.record({ type: "transcript", role: "user", text: "Hello", basis: "caller" });
  let reply = "";
  for await (const chunk of session.reply("Hello", new AbortController().signal, "")) reply += chunk;
  expect(reply).toContain("approved sources");
  await session.record({ type: "transcript", role: "assistant", text: reply.slice(0, 8), basis: "aligned" });
  await session.record({ type: "closed" });
  await session.record({ type: "closed" });
  expect(await conversations.get(who, id)).toMatchObject({
    status: "closed", messages: [{ role: "user", text: "Hello" }, { role: "assistant", text: reply.slice(0, 8) }],
  });
  expect(await mongoose.model("VoiceLease").countDocuments()).toBe(0);
});

it("reclaims expired but unswept tickets and rejects stale closes", async () => {
  const { id, who } = await setup();
  const first = await voice.issue(who, id);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
  // Simulate TTL monitor lag by retaining an expired document.
  await mongoose.model("VoiceLease").updateMany({}, { expiresAt: new Date(0) });
  await expect(voice.consume(first.ticket)).rejects.toMatchObject({ status: 401 });
  const second = await voice.consume((await voice.issue(who, id)).ticket);
  clock.mockReturnValue(now + 400_000);
  await mongoose.model("VoiceLease").updateMany({}, { expiresAt: new Date(0) });
  const third = await voice.issue(who, id);
  await second.record({ type: "closed" });
  const current = await voice.consume(third.ticket);
  await current.record({ type: "closed" });
  expect((await conversations.get(who, id)).status).toBe("closed");
});

it("refuses a revoked visitor's pending ticket", async () => {
  const { id, owner, who } = await setup();
  const { ticket } = await voice.issue(who, id);
  await revokeCredential(owner, who.memberId);
  await expect(voice.consume(ticket)).rejects.toMatchObject({ status: 401 });
  await expect(voice.issue(who, id)).rejects.toMatchObject({ status: 401 });
  expect(await mongoose.model("VoiceLease").countDocuments()).toBe(0);
});

it("rechecks authority while a reply is streaming", async () => {
  const { id, owner, who } = await setup();
  const { ticket } = await voice.issue(who, id);
  const session = await voice.consume(ticket);
  await session.record({ type: "transcript", role: "user", text: "Hello", basis: "caller" });
  const output = session.reply("Hello", new AbortController().signal, "")[Symbol.asyncIterator]();
  expect((await output.next()).done).toBe(false);
  await revokeCredential(owner, who.memberId);
  await expect(output.next()).rejects.toMatchObject({ status: 401 });
  await session.record({ type: "closed" });
  expect((await conversations.get(owner, id)).status).toBe("closed");
});

it("terminates an idle session after the visitor credential expires", async () => {
  const { id, who } = await setup();
  const { ticket } = await voice.issue(who, id);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const session = await voice.consume(ticket);
    await mongoose.model("WorkforceMember").updateOne({ _id: who.memberId }, { expiresAt: new Date(0) });
    const stopped = new Promise<void>(resolve => session.signal.addEventListener("abort", () => resolve()));
    await vi.advanceTimersByTimeAsync(5001);
    await stopped;
    await session.record({ type: "closed" });
  } finally {
    vi.useRealTimers();
  }
});
