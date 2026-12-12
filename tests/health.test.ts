import { once } from "node:events";
import { createServer } from "node:http";
import mongoose from "mongoose";
import request from "supertest";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createApp } from "../src/app";
import { MockVoiceProvider, type VoiceEvent } from "../src/workforce/voice";
import { attachVoiceSocket } from "../src/workforce/voice/socket";

it("keeps probes uncached and excludes dependency details", async () => {
  const api = request(createApp());
  await api.get("/health/live").expect("Cache-Control", "no-store").expect(200, { status: "live" });
  await api.get("/health/ready").expect("Cache-Control", "no-store").expect(200, { status: "ready" });
  vi.spyOn(mongoose.connection, "readyState", "get").mockReturnValue(0);
  await api.get("/health/ready").expect("Cache-Control", "no-store").expect(503, { status: "unavailable" });
  await api.get("/health/live").expect(200, { status: "live" });
});

it("withdraws readiness during a drain even with an active database", async () => {
  const app = createApp();
  app.locals.draining = true;
  await request(app).get("/health/ready").expect(503, { status: "unavailable" });
  await request(app).get("/health/live").expect(200, { status: "live" });
});

it.each(["authorizing", "ready"])("drains %s voice sessions through the final receipt", async phase => {
  const server = createServer();
  const authorized = Promise.withResolvers<void>();
  const saved = Promise.withResolvers<void>();
  const record = vi.fn(async (event: VoiceEvent) => {
    if (event.type === "closed") await saved.promise;
  });
  const consume = vi.fn(async () => {
    await authorized.promise;
    return { async *reply() { yield "synthetic"; }, record };
  });
  const provider = vi.fn(() => new MockVoiceProvider());
  const voice = attachVoiceSocket(server, { origin: "https://example.test", provider, consume });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback listener");
  const socket = new WebSocket("ws://127.0.0.1:" + address.port + "/v1/voice/stream");
  try {
    await once(socket, "open");
    socket.send(JSON.stringify({ type: "auth", ticket: "fixture" }));
    await vi.waitFor(() => expect(consume).toHaveBeenCalledOnce());
    if (phase === "ready") {
      authorized.resolve();
      await once(socket, "message");
    }
    const completed = vi.fn();
    const drained = voice.drain().then(completed);
    expect((await once(socket, "close"))[0]).toBe(1001);
    expect(completed).not.toHaveBeenCalled();
    authorized.resolve();
    await vi.waitFor(() => expect(record).toHaveBeenLastCalledWith({ type: "closed" }));
    expect(completed).not.toHaveBeenCalled();
    saved.resolve();
    await drained;
    expect(provider).toHaveBeenCalledTimes(phase === "ready" ? 1 : 0);
    expect(completed).toHaveBeenCalledOnce();
  } finally {
    authorized.resolve();
    saved.resolve();
    socket.terminate();
    voice.close();
    server.close();
  }
});
