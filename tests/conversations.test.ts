import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { describe, expect, it, vi } from "vitest";
import { publish, saveAgent } from "../src/workforce/agents";
import { ChatService, OfflineChatAdapter } from "../src/workforce/chat";
import { Conversations, transcriptView } from "../src/workforce/conversations";
import type { Principal } from "../src/workforce/identity";

const owner: Principal = { organizationId: randomUUID(), memberId: randomUUID(), role: "owner" };
const visitor = (agentId: string): Principal => ({ ...owner, memberId: randomUUID(), role: "visitor", agentId });
const config = { name: "Example", instructions: "Use approved facts." };
const question = { key: "turn-one", message: "When are you open?" };
const signal = new AbortController().signal;
const data = () => mongoose.connection.collection("workforceconversations");

async function collect(stream: AsyncIterable<string>) {
  let text = "";
  for await (const part of stream) text += part;
  return text;
}

async function setup(channel: "chat" | "voice" = "chat") {
  const adapter = new OfflineChatAdapter();
  const provider = vi.spyOn(adapter, "stream");
  const chat = new ChatService(adapter);
  const conversations = new Conversations(chat);
  const { organizationId } = owner;
  const { id: agentId } = await saveAgent(organizationId, config);
  await publish(organizationId, agentId);
  await chat.putDocument({ organizationId, agentId }, { source: "Hours", text: "Open on Sunday." });
  const who = visitor(agentId);
  const { id } = await conversations.create(who, { agentId, channel });
  return { conversations, agentId, id, who, provider };
}

describe("Conversation isolation and lifecycle", () => {
  it("requires a matching published agent, tenant, visitor and role", async () => {
    const { conversations, agentId, id, who, provider } = await setup();
    const input = { agentId, channel: "chat" } as const;
    const draft = await saveAgent(owner.organizationId, config);
    await expect(conversations.create(owner, { ...input, agentId: draft.id })).rejects.toMatchObject({ status: 404 });
    await expect(conversations.create(visitor(draft.id), input)).rejects.toMatchObject({ status: 403 });
    const viewer: Principal = { ...owner, role: "viewer" };
    await expect(conversations.create(viewer, input)).rejects.toMatchObject({ status: 403 });
    await expect(conversations.finish(viewer, id)).rejects.toMatchObject({ status: 403 });
    expect((await conversations.list(viewer))[0].id).toBe(id);
    const outsider = { ...owner, organizationId: randomUUID() };
    await expect(conversations.create(outsider, input)).rejects.toMatchObject({ status: 404 });
    for (const stranger of [outsider, visitor(agentId), { ...who, agentId: draft.id }]) {
      expect(await conversations.list(stranger)).toEqual([]);
      await expect(conversations.get(stranger, id)).rejects.toMatchObject({ status: 404 });
      await expect(conversations.finish(stranger, id)).rejects.toMatchObject({ status: 404 });
      await expect(collect(conversations.stream(stranger, id, question, signal))).rejects.toMatchObject({ status: 404 });
    }
    expect(provider).not.toHaveBeenCalled();
  });

  it("pins the published version, replays a completed key once and strips private metadata", async () => {
    const { conversations, agentId, id, who, provider } = await setup();
    await saveAgent(owner.organizationId, { ...config, instructions: "New instructions." }, agentId);
    await publish(owner.organizationId, agentId);
    const reply = await collect(conversations.stream(who, id, question, signal));
    expect(reply).toBe("Open on Sunday. [Hours v1]");
    expect(provider.mock.calls[0][0].instructions).toEqual(config.instructions);
    expect(await collect(new Conversations().stream(who, id, question, signal))).toBe(reply);
    await expect(collect(conversations.stream(who, id, { ...question, message: "Other" }, signal)))
      .rejects.toMatchObject({ status: 409 });
    expect(provider).toHaveBeenCalledTimes(1);
    const result = await conversations.get(who, id);
    expect(transcriptView.parse(result)).toEqual(result);
    expect(result).toEqual({
      id, agentId, version: 1, channel: "chat", status: "open", summary: "",
      messages: [{ role: "user", text: question.message }, { role: "assistant", text: reply }],
    });
    const followUp = { key: "turn-two", message: "Tell me more." };
    expect(await collect(conversations.stream(who, id, followUp, signal))).toBe(reply);
    const closed = await conversations.finish(who, id);
    expect(closed).toMatchObject({ status: "closed", summary: "user: Tell me more.\nassistant: " + reply });
    expect(await conversations.finish(who, id)).toEqual(closed);
    await expect(collect(conversations.stream(who, id, { ...question, key: "new" }, signal)))
      .rejects.toMatchObject({ status: 409 });
  });

  it("locks concurrent turns and releases the lease on cancellation or early return", async () => {
    const { conversations, id, who } = await setup();
    const abort = new AbortController();
    const stream = conversations.stream(who, id, question, abort.signal);
    expect((await stream.next()).value).toContain("Open");
    const next = { ...question, key: "next" };
    await expect(collect(new Conversations().stream(who, id, next, signal))).rejects.toMatchObject({ status: 409 });
    await expect(conversations.finish(who, id)).rejects.toMatchObject({ status: 409 });
    abort.abort();
    await expect(stream.next()).rejects.toMatchObject({ name: "AbortError" });
    const another = conversations.stream(who, id, next, signal);
    await another.next();
    await another.return(undefined);
    expect((await conversations.get(who, id)).messages).toEqual([]);
    expect(await collect(conversations.stream(who, id, question, signal))).toContain("Sunday");
  });

  it("recovers an expired lease and rejects the stale writer", async () => {
    const { conversations, id, who } = await setup();
    const stream = conversations.stream(who, id, question, signal);
    await stream.next();
    await data().updateOne({ organizationId: who.organizationId }, { $set: { leaseUntil: new Date(0) } });
    await collect(conversations.stream(who, id, question, signal));
    await expect(collect(stream)).rejects.toMatchObject({ status: 409 });
    expect((await conversations.get(who, id)).messages).toHaveLength(2);
  });

  it("sanitizes upstream failures, retains no partial output and allows a retry", async () => {
    const { conversations, id, who, provider } = await setup();
    provider.mockImplementationOnce(async function* () {
      yield "partial";
      throw new Error("private upstream content");
    });
    await expect(collect(conversations.stream(who, id, question, signal))).rejects.toMatchObject({
      status: 502, message: "Reply unavailable",
    });
    expect((await conversations.get(who, id)).messages).toEqual([]);
    expect(await collect(conversations.stream(who, id, question, signal))).toContain("Sunday");
  });

  it("respects the message limit and denies reads before the MongoDB expiry sweep", async () => {
    const { conversations, id, who, provider } = await setup();
    const filter = { organizationId: who.organizationId };
    const messages = Array.from({ length: 126 }, () => ({ role: "user", text: "Synthetic" }));
    await data().updateOne(filter, { $set: { messages } });
    await collect(conversations.stream(who, id, question, signal));
    expect(provider.mock.calls[0][0].history).toHaveLength(8);
    await expect(collect(conversations.stream(who, id, { ...question, key: "over" }, signal)))
      .rejects.toMatchObject({ status: 409 });
    expect((await conversations.get(who, id)).messages).toHaveLength(128);
    await data().updateOne(filter, { $set: { expiresAt: new Date(0) } });
    expect(await conversations.list(who)).toEqual([]);
    await expect(conversations.get(who, id)).rejects.toMatchObject({ status: 404 });
  });

  it("records voice receipts only and never duplicates the current caller turn in history", async () => {
    const { conversations, id, who, provider } = await setup("voice");
    await expect(collect(conversations.stream(who, id, question, signal))).rejects.toMatchObject({ status: 409 });
    const caller = { role: "user", text: question.message } as const;
    await conversations.appendVoice(who, id, caller);
    const say = (text: string) => collect(conversations.voiceReply(who, id, text, signal, "Be brief."));
    expect(await say(caller.text)).toContain("Sunday");
    expect(provider.mock.calls[0][0]).toMatchObject({ instructions: config.instructions + "\nBe brief.", history: [] });
    const heard = { role: "assistant", text: "Open" } as const;
    await conversations.appendVoice(who, id, heard);
    expect((await conversations.get(who, id)).messages).toEqual([caller, heard]);
    await conversations.appendVoice(who, id, { role: "user", text: "Tell me more." });
    expect(await say("Tell me more.")).toContain("Sunday");
    expect(provider.mock.calls[1][0].history).toEqual([caller, heard]);
    await conversations.finish(who, id);
    await expect(conversations.appendVoice(who, id, heard)).rejects.toMatchObject({ status: 409 });
  });
});
