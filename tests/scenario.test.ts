import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import * as agents from "../src/workforce/agents";
import { ChatService } from "../src/workforce/chat";
import { MockVoiceProvider } from "../src/workforce/voice/provider";
import { runScenario } from "../src/workforce/voice/scenario";

async function fixture() {
  const organizationId = randomUUID();
  const { id: agentId } = await agents.saveAgent(organizationId, {
    name: "Synthetic", instructions: "Use only approved sources.",
  });
  return { organizationId, agentId };
}

it("runs one disclosed mock turn against the latest published release and approved source", async () => {
  const scope = await fixture();
  await agents.publish(scope.organizationId, scope.agentId);
  await agents.publish(scope.organizationId, scope.agentId);
  const chat = new ChatService();
  const text = "Our services include website chat.";
  await chat.putDocument(scope, { source: "Services", text });
  const close = vi.spyOn(MockVoiceProvider.prototype, "close");
  const result = await runScenario({ ...scope, scenario: "services" });
  expect(result).toEqual({
    version: 2,
    messages: [
      { role: "user", text: "What services do you offer?", offsetMs: expect.any(Number) },
      { role: "assistant", text: "I'm an AI assistant. " + text + " [Services v1]", offsetMs: expect.any(Number) },
    ],
  });
  expect(close).toHaveBeenCalledOnce();
});

it("excludes other tenants, other agents and revoked guidance when handling a pricing objection", async () => {
  const scope = await fixture();
  await agents.publish(scope.organizationId, scope.agentId);
  const chat = new ChatService();
  const doc = { source: "Pricing", text: "Pricing is ten fictional credits." };
  await chat.putDocument({ ...scope, organizationId: randomUUID() }, doc);
  await chat.putDocument({ ...scope, agentId: randomUUID() }, doc);
  const { id } = await chat.putDocument(scope, doc);
  await chat.revokeDocument(scope, id);
  const { messages } = await runScenario({ ...scope, scenario: "pricing" });
  expect(messages[0].text).toContain("pricing");
  expect(messages[1].text).toContain("speak with a person");
  expect(messages[1].text).not.toContain(doc.text);
});

it("denies drafts and cross-tenant agents before opening a voice session", async () => {
  const scope = await fixture();
  const start = vi.spyOn(MockVoiceProvider.prototype, "start");
  await expect(runScenario({ ...scope, scenario: "demo" })).rejects.toMatchObject({ status: 404 });
  await agents.publish(scope.organizationId, scope.agentId);
  await expect(runScenario({ ...scope, organizationId: randomUUID(), scenario: "demo" }))
    .rejects.toMatchObject({ status: 404 });
  expect(start).not.toHaveBeenCalled();
});

it("discards a partial turn and redacts failures from the mock provider", async () => {
  const scope = await fixture();
  await agents.publish(scope.organizationId, scope.agentId);
  const close = vi.spyOn(MockVoiceProvider.prototype, "close");
  vi.spyOn(MockVoiceProvider.prototype, "text").mockImplementationOnce(() => {
    throw new Error("synthetic provider failure");
  });
  await expect(runScenario({ ...scope, scenario: "demo" })).rejects.toMatchObject({
    status: 503, code: "SIMULATOR_UNAVAILABLE", message: "Simulation temporarily unavailable.",
  });
  expect(close).toHaveBeenCalledOnce();
});

it("bounds the whole scenario even if the agent lookup stalls", async () => {
  const scope = await fixture();
  vi.spyOn(agents, "resolveAgent").mockImplementationOnce(() => new Promise(() => {}));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const result = expect(runScenario({ ...scope, scenario: "demo" })).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(10_000);
    await result;
  } finally {
    vi.useRealTimers();
  }
});
