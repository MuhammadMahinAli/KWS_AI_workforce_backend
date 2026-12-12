import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setImmediate } from "node:timers/promises";
import WebSocket from "ws";
import { afterEach, expect, it, vi } from "vitest";
import { MockVoiceProvider, type VoiceEvent } from "../src/workforce/voice";
import { attachVoiceSocket } from "../src/workforce/voice/socket";

const origin = "https://example.test";
const auth = JSON.stringify({ type: "auth", ticket: "synthetic" });
const turn = JSON.stringify({ type: "mockTurn", text: "Hello" });
const cleanup: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});

type Options = Parameters<typeof attachVoiceSocket>[1];

async function server(options: Partial<Options> = {}) {
  const service = createServer();
  const events: VoiceEvent[] = [];
  const provider = vi.fn(() => new MockVoiceProvider());
  const tickets = new Set(["synthetic"]);
  const consume = vi.fn(async (ticket: string) => {
    if (!tickets.delete(ticket)) throw new Error("Sensitive details");
    return {
      async *reply(text: string) { yield "Reply to " + text; },
      async record(event: VoiceEvent) { await setImmediate(); events.push(event); },
    };
  });
  const sockets = attachVoiceSocket(service, { origin, provider, consume, ...options });
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  cleanup.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    service.close();
    await once(service, "close");
  });
  const url = "ws://127.0.0.1:" + (service.address() as AddressInfo).port + "/v1/voice/stream";
  async function connect(browser = true) {
    const client = new WebSocket(url, browser ? { origin } : {});
    const received: unknown[] = [];
    client.on("message", (data, binary) => received.push(binary ? data : JSON.parse(data.toString())));
    await once(client, "open");
    return { client, received };
  }
  return { url, connect, sockets, events, consume, provider };
}

it("rejects foreign origins, subprotocols and query parameters before consuming any ticket", async () => {
  const { url, consume } = await server();
  const clients = [
    new WebSocket(url, { origin: "https://other.test" }),
    new WebSocket(url + "?ticket=ignored"),
    new WebSocket(url, "ignored"),
  ];
  await Promise.all(clients.map(async socket => {
    const [error] = await once(socket, "error");
    expect(error.message).toMatch(/Unexpected server response: 401/);
  }));
  expect(consume).not.toHaveBeenCalled();
});

it.each(["bad json", turn, Buffer.alloc(960), '{"type":"auth","ticket":"t","extra":true}'])(
  "denies invalid first frames without allocating a provider (%#)", async frame => {
    const { connect, provider, consume } = await server();
    const { client } = await connect();
    client.send(frame);
    const [code] = await once(client, "close");
    expect(code).toBe(1008);
    expect(consume).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  },
);

it("delivers a mock turn, records the heard text in order, and rejects ticket reuse", async () => {
  const { connect, provider, events } = await server();
  const { client, received } = await connect();
  client.send(auth);
  await once(client, "message");
  client.send(Buffer.alloc(960));
  client.send(turn);
  await vi.waitFor(() => expect(received).toHaveLength(4));
  expect(received).toEqual([
    { type: "ready", inputRate: 24000, outputRate: 24000 },
    { type: "transcript", role: "user", text: "Hello", basis: "caller" },
    expect.any(Buffer),
    { type: "transcript", role: "assistant", text: "Reply to Hello", basis: "mock" },
  ]);
  client.close();
  await once(client, "close");
  await vi.waitFor(() => expect(events).toEqual([received[0], received[1], received[3], { type: "closed" }]));
  const { client: replay } = await connect(false);
  replay.send(auth);
  const [code, reason] = await once(replay, "close");
  expect(code).toBe(1008);
  expect(String(reason)).toBe("");
  expect(provider).toHaveBeenCalledOnce();
});

it("handles a native client's interrupt and suppresses late speech", async () => {
  const events: VoiceEvent[] = [];
  const aborted = vi.fn();
  const { connect } = await server({
    consume: async () => ({
      async *reply(_text, signal) {
        expect(events.at(-1)).toMatchObject({ role: "user" });
        yield "first chunk";
        await new Promise<void>(resolve => signal.addEventListener("abort", () => {
          aborted();
          resolve();
        }, { once: true }));
        yield "late speech";
      },
      async record(event) { events.push(event); },
    }),
  });
  const { client, received } = await connect(false);
  client.send(auth);
  await once(client, "message");
  client.send(turn);
  await once(client, "message");
  client.send(JSON.stringify({ type: "interrupt" }));
  await once(client, "message");
  expect(received.at(-1)).toEqual({ type: "interrupt" });
  expect(aborted).toHaveBeenCalledOnce();
  client.close();
  await vi.waitFor(() => expect(events.map(e => e.type)).toEqual(["ready", "transcript", "interrupt", "closed"]));
});

it("finalizes exactly once if input arrives before ticket verification finishes", async () => {
  let complete!: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  const record = vi.fn(async () => {});
  const { provider, connect } = await server({
    consume: async () => {
      await pending;
      return { record, async *reply() { yield "unexpected"; } };
    },
  });
  const { client } = await connect();
  client.send(auth);
  client.send(turn);
  expect((await once(client, "close"))[0]).toBe(1008);
  complete();
  await vi.waitFor(() => expect(record).toHaveBeenCalledWith({ type: "closed" }));
  expect(record).toHaveBeenCalledOnce();
  expect(provider).not.toHaveBeenCalled();
});

it("shuts down without exposing internals if transcript persistence fails", async () => {
  const record = vi.fn(async (event: VoiceEvent) => {
    if (event.type === "transcript") throw new Error("Private details");
  });
  const reply = vi.fn(async function* () { yield "unexpected"; });
  const { connect } = await server({ consume: async () => ({ record, reply }) });
  const { client, received } = await connect();
  client.send(auth);
  await once(client, "message");
  client.send(turn);
  const [code, reason] = await once(client, "close");
  expect(code).toBe(1011);
  expect(String(reason)).toBe("");
  expect(JSON.stringify(received)).not.toContain("Private details");
  expect(reply).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(record).toHaveBeenLastCalledWith({ type: "closed" }));
});

it("stops a slow receiver and releases the provider", async () => {
  const { sockets, provider, connect } = await server();
  const { client } = await connect();
  client.send(auth);
  await once(client, "message");
  const close = vi.spyOn(provider.mock.results[0].value, "close");
  Object.defineProperty([...sockets.clients][0], "bufferedAmount", { value: 300_000 });
  client.send(turn);
  const [code] = await once(client, "close");
  expect(code).toBe(1013);
  expect(close).toHaveBeenCalledOnce();
});

it("frees consumed sessions when provider setup fails", async () => {
  const { connect, events } = await server({ provider: () => { throw new Error("Provider secret"); } });
  const { client, received } = await connect();
  client.send(auth);
  expect((await once(client, "close"))[0]).toBe(1011);
  expect(received).toEqual([]);
  await vi.waitFor(() => expect(events).toEqual([{ type: "closed" }]));
});

it("rejects oversized frames before processing credentials", async () => {
  const { connect, consume } = await server();
  const { client } = await connect();
  client.send("x".repeat(8193));
  expect((await once(client, "close"))[0]).toBe(1009);
  expect(consume).not.toHaveBeenCalled();
});

it("expires an idle handshake without allocating a provider", async () => {
  const { connect, provider } = await server();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const { client } = await connect();
    const closed = once(client, "close");
    vi.advanceTimersByTime(5001);
    expect((await closed)[0]).toBe(1008);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
