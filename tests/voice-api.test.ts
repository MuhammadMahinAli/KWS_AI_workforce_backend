import { once } from "node:events";
import { createServer } from "node:http";
import request from "supertest";
import WebSocket from "ws";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { loadEnv } from "../src/config/env";
import { createOrganization } from "../src/workforce/identity";
import { publish, saveAgent } from "../src/workforce/agents";
import { configureRuntime } from "../src/workforce/runtime";

it("rejects a billable provider configuration in the test environment", () => {
  expect(() => configureRuntime({ NODE_ENV: "test", KWS_PROVIDER_MODE: "gemini-fish",
    GEMINI_API_KEY: "synthetic", FISH_AUDIO_API_KEY: "synthetic" })).toThrow();
});

it("uses a REST ticket to complete a mock WS turn and retain the heard transcript", async () => {
  const runtime = configureRuntime({ KWS_PROVIDER_MODE: "mock" });
  const app = createApp(loadEnv(), runtime);
  const { token, organizationId } = await createOrganization({ name: "Fictional" });
  const draft = await saveAgent(organizationId, { name: "Demo", instructions: "Use approved knowledge" });
  await publish(organizationId, draft.id);
  const api = request(app);
  const auth = { Authorization: "Bearer " + token };
  const conversation = await api.post("/v1/conversations").set(auth)
    .send({ agentId: draft.id, channel: "voice" }).expect(201);
  const conversationId = conversation.body.id;
  const { body } = await api.post("/v1/voice/sessions").set(auth).send({conversationId}).expect(201);
  const server = createServer(app);
  const sockets = runtime.attach(server, "https://example.test");
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const listening = server.address();
  if (!listening || typeof listening === "string") throw new Error("Missing listener");
  const client = new WebSocket("ws://127.0.0.1:" + listening.port + "/v1/voice/stream", { origin: "https://example.test" });
  try {
    await once(client, "open");
    const frames: string[] = [];
    client.on("message", (raw, binary) => {
      if (binary) return;
      const event = JSON.parse(raw.toString());
      frames.push(event.type);
      if (event.type === "ready") client.send(JSON.stringify({type:"mockTurn",text:"Hello"}));
      if (event.role === "assistant") client.close();
    });
    client.send(JSON.stringify({ type: "auth", ticket: body.ticket }));
    await once(client, "close", {signal:AbortSignal.timeout(5000)});
    expect(frames).toEqual(["ready","transcript","transcript"]);
    await vi.waitFor(async () => {
      const result = await api.get("/v1/conversations/" + conversationId).set(auth).expect(200);
      expect(result.body.status).toBe("closed");
      expect(result.body.messages).toMatchObject([{role:"user",text:"Hello"},{role:"assistant"}]);
    }, {timeout: 3000});
  } finally {
    client.terminate();
    sockets.close();
    server.close();
  }
});
