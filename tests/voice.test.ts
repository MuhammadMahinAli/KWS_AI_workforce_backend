import { EventEmitter } from "node:events";
import { setImmediate } from "node:timers/promises";
import { decode, encode } from "@msgpack/msgpack";
import { describe, expect, it, vi } from "vitest";
import {
  FishVoiceProvider, MockSipProvider, MockVoiceProvider, VoiceBridge,
  type VoiceEvent, type VoiceProvider,
} from "../src/workforce/voice";

type Reply = ConstructorParameters<typeof VoiceBridge>[0]["reply"];

function session(provider: VoiceProvider, reply: Reply = async function* (text) { yield text; }) {
  const events: VoiceEvent[] = [];
  const bridge = new VoiceBridge({ provider, reply, emit: e => events.push(e) });
  bridge.start();
  return { bridge, events };
}

class TestSocket extends EventEmitter {
  bufferedAmount = 0;
  frames: Array<Record<string, unknown>> = [];
  terminate = vi.fn(() => this.emit("close"));
  private seq = 0;

  send(data: Uint8Array) {
    this.frames.push(decode(data) as Record<string, unknown>);
  }

  frame(message: object) {
    this.emit("message", Buffer.from(encode({ seq: this.seq++, ...message })), true);
  }

  turn(id: string, text: string) {
    this.frame({ type: "turn.committed", turn_id: id, kind: "turn", text });
  }

  get replyId() {
    return this.frames.find(frame => frame.type === "reply.text")?.reply_id;
  }
}

function fish(reply?: Reply, ready = true) {
  const socket = new TestSocket();
  const dial = vi.fn(() => socket);
  const provider = new FishVoiceProvider({ apiKey: "synthetic" }, dial);
  const result = session(provider, reply);
  socket.emit("open");
  if (ready) {
    socket.frame({
      type: "session.started",
      limits: { max_text_bytes: 6 },
      text_rules: { numbers: "spoken" },
      audio: { encoding: "pcm_s16le", sample_rate: 24000, output_sample_rate: 16000 },
    });
  }
  return { socket, dial, ...result };
}

describe("voice session", () => {
  it("provides a deterministic cue and transcript offline", async () => {
    const { bridge, events } = session(new MockVoiceProvider(), async function* () {
      yield "Hello";
      yield " there";
    });
    bridge.start();
    bridge.audio(Buffer.alloc(960));
    bridge.mockTurn(" Hi ");
    await setImmediate();
    bridge.close();
    bridge.close();
    bridge.mockTurn("Ignored");
    expect(events).toEqual([
      { type: "ready", inputRate: 24000, outputRate: 24000 },
      { type: "transcript", role: "user", text: "Hi", basis: "caller" },
      { type: "audio", data: expect.any(Uint8Array) },
      { type: "transcript", role: "assistant", text: "Hello there", basis: "mock" },
      { type: "closed" },
    ]);
  });

  it("drops a late first token after a new caller turn", async () => {
    const held = Promise.withResolvers<void>();
    const { bridge, events } = session(new MockVoiceProvider(), async function* (message) {
      if (message === "first") await held.promise;
      yield "answer to " + message;
    });
    bridge.mockTurn("first");
    bridge.mockTurn("second");
    held.resolve();
    await setImmediate();
    bridge.close();
    expect(events.filter(e => e.type === "transcript" && e.role === "assistant")).toEqual([
      expect.objectContaining({ text: "answer to second" }),
    ]);
  });

  it("aborts pending model work when the client disconnects", () => {
    let signal: AbortSignal | undefined;
    const { bridge } = session(new MockVoiceProvider(), async function* (_text, current) {
      signal = current;
      yield "response";
    });
    bridge.mockTurn("hello");
    bridge.close();
    expect(signal?.aborted).toBe(true);
  });

  it("bounds model replies and does not log provider errors in events", async () => {
    const { bridge, events } = session(new MockVoiceProvider(), async function* () {
      yield "x".repeat(4001);
    });
    bridge.mockTurn("hello");
    await setImmediate();
    expect(events.slice(-2)).toEqual([{ type: "error", code: "voice_reply_limit" }, { type: "closed" }]);
  });
});

describe("Fish Duplex binary protocol with a fake socket", () => {
  it("negotiates audio, sends only committed replies and splits UTF-8 at reported limits", async () => {
    const { socket, bridge, events, dial } = fish(async function* (_message, _signal, style) {
      yield style.includes("Spell out") ? "Hi 👋" : "no";
    });
    expect(dial).toHaveBeenCalledWith("wss://api.fish.audio/v1/duplex/converse", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic" }, followRedirects: false,
    }));
    expect(socket.frames).toEqual([expect.objectContaining({ type: "session.start", turns: { eager: false } })]);
    expect(events[0]).toEqual({ type: "ready", inputRate: 24000, outputRate: 16000 });
    bridge.audio(Buffer.alloc(960));
    expect(socket.frames[1]).toMatchObject({ type: "audio", data: expect.any(Uint8Array) });
    socket.frame({ type: "audio", data: new Uint8Array(640) });
    expect(events.at(-1)?.type).toBe("audio");
    socket.frame({ type: "turn.eager", text: "draft" });
    socket.frame({ type: "turn.committed", turn_id: "aside", text: "aside", kind: "aside" });
    socket.turn("one", "hello");
    socket.turn("one", "duplicate");
    await setImmediate();
    const id = socket.replyId;
    expect(socket.frames.slice(2)).toEqual([
      { type: "reply.text", reply_id: id, text: "Hi ", last: false },
      { type: "reply.text", reply_id: id, text: "👋", last: false },
      { type: "reply.text", reply_id: id, text: "", last: true },
    ]);
    expect(events.filter(e => e.type === "transcript")).toHaveLength(1);
    socket.frame({ type: "reply.done", reply_id: id, status: "completed", heard_text: "Hi 👋", basis: "aligned" });
    expect(events.at(-1)).toMatchObject({ role: "assistant", text: "Hi 👋", basis: "aligned" });
    bridge.close();
    expect(socket.terminate).toHaveBeenCalledOnce();
  });

  it("stops playback once, ignores partial receipts and waits for heard text before continuing", async () => {
    const { socket, bridge, events } = fish();
    socket.turn("first", "hello there");
    await setImmediate();
    const reply_id = socket.replyId;
    socket.frame({ type: "reply.interrupted", reply_id, final: false, heard_text: "h" });
    socket.frame({ type: "reply.interrupted", reply_id, final: true, heard_text: "hel" });
    socket.frame({ type: "audio", data: Buffer.alloc(960) });
    socket.turn("second", "wait");
    expect(events.filter(e => e.type === "interrupt")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "interrupt" });
    const done = { type: "reply.done", reply_id, status: "interrupted", heard_text: "hello",
      unheard_text: " there", basis: "estimated" };
    socket.frame(done);
    socket.frame(done);
    expect(events.slice(-2)).toEqual([
      { type: "transcript", role: "assistant", text: "hello", basis: "estimated" },
      { type: "transcript", role: "user", text: "wait", basis: "caller" },
    ]);
    bridge.close();
  });

  it("cancels an ongoing stream and ignores uncooperative model output after interruption", async () => {
    const held = Promise.withResolvers<void>();
    let aborted = false;
    const { socket, bridge } = fish(async function* (_message, signal) {
      signal.addEventListener("abort", () => { aborted = true; });
      yield "hello";
      await held.promise;
      yield "late";
    });
    socket.turn("first", "test");
    await setImmediate();
    bridge.interrupt();
    bridge.interrupt();
    held.resolve();
    await setImmediate();
    expect(aborted).toBe(true);
    expect(socket.frames.slice(2)).toEqual([{ type: "reply.cancel", reply_id: socket.replyId }]);
    bridge.close();
  });

  it("rejects a receipt containing text that was never submitted", async () => {
    const { socket, events } = fish();
    socket.turn("first", "hello");
    await setImmediate();
    socket.frame({ type: "reply.done", reply_id: socket.replyId, status: "completed",
      heard_text: "unsubmitted", basis: "aligned" });
    expect(events.slice(-2)).toEqual([{ type: "error", code: "invalid_voice_receipt" }, { type: "closed" }]);
  });

  it.each(["bad binary", "wrong frame size", "overspeed", "provider error", "mock turn", "backpressure", "early audio"])(
    "closes once and redacts failure details for %s", scenario => {
      const { socket, bridge, events } = fish(undefined, scenario !== "early audio");
      if (scenario === "bad binary") socket.emit("message", Buffer.from([0xc1]), true);
      if (scenario === "wrong frame size") bridge.audio(Buffer.alloc(961));
      if (scenario === "overspeed") for (let i = 0; i < 8; i++) bridge.audio(Buffer.alloc(4800));
      if (scenario === "provider error") socket.emit("error", new Error("synthetic details"));
      if (scenario === "mock turn") bridge.mockTurn("test");
      if (scenario === "backpressure") socket.bufferedAmount = 100000;
      bridge.audio(Buffer.alloc(960));
      socket.emit("close");
      expect(events.slice(-2)).toEqual([{ type: "error", code: expect.any(String) }, { type: "closed" }]);
      expect(JSON.stringify(events)).not.toContain("synthetic");
      expect(socket.terminate).toHaveBeenCalledOnce();
    },
  );

  it("times out a missing provider handshake", () => {
    vi.useFakeTimers();
    try {
      const { events, socket } = fish(undefined, false);
      vi.advanceTimersByTime(10001);
      expect(events).toEqual([{ type: "error", code: "voice_timeout" }, { type: "closed" }]);
      expect(socket.terminate).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("isolates synthetic SIP receipts by tenant, operation and idempotency key", async () => {
  const sip = new MockSipProvider();
  const request = { organizationId: "test", idempotencyKey: "one", to: "+12025550101" };
  const first = await sip.dial(request);
  expect(await sip.dial(request)).toEqual(first);
  expect(first).toMatchObject({ simulated: true, direction: "outbound" });
  expect(first.callId).not.toContain(request.to);
  expect((await sip.dial({ ...request, organizationId: "other" })).callId).not.toEqual(first.callId);
  const inbound = await sip.accept({ ...request, providerCallId: "fake" });
  expect(inbound.direction).toBe("inbound");
  expect(inbound.callId).not.toEqual(first.callId);
  await expect(sip.dial({ ...request, idempotencyKey: "" })).rejects.toThrow("Missing SIP scope");
});
