import { decode, encode } from "@msgpack/msgpack";
import WebSocket, { type RawData } from "ws";
import { z } from "zod";
import type { ProviderEvent, VoiceProvider } from "./provider";

const maxBytes = 131_072;
const rate = 24_000;
const envelope = z.object({ seq: z.int().nonnegative(), type: z.string().max(64) });
const started = z.object({
  audio: z.object({
    encoding: z.literal("pcm_s16le"),
    sample_rate: z.literal(rate),
    output_sample_rate: z.union([z.literal(8000), z.literal(16000), z.literal(rate),
      z.literal(44100), z.literal(48000)]),
  }),
  limits: z.object({
    max_message_bytes: z.int().positive().optional(),
    max_text_bytes: z.int().min(4).optional(),
  }),
  text_rules: z.object({
    numbers: z.enum(["spoken", "written"]).optional(),
    ack_in_t: z.boolean().optional(),
    avoid: z.array(z.string().max(64)).max(20).optional(),
  }),
});
const committed = z.object({
  turn_id: z.string().min(1).max(128),
  kind: z.enum(["turn", "aside"]),
  text: z.string().max(2000),
});
const replyId = z.object({ reply_id: z.string().min(1).max(64) });
const receipt = replyId.extend({
  status: z.enum(["completed", "interrupted", "partial", "replaced", "failed", "rejected"]),
  basis: z.enum(["aligned", "estimated"]),
  heard_text: z.string().max(4000),
});

interface FishSocket {
  on(event: "open" | "close" | "error", listener: () => void): void;
  on(event: "message", listener: (data: RawData, binary: boolean) => void): void;
  readonly bufferedAmount: number;
  send(frame: Uint8Array): void;
  terminate(): void;
}

type Dial = (url: string, options: WebSocket.ClientOptions) => FishSocket;

/** One authenticated backend-only socket per voice session. No automatic reconnection. */
export class FishVoiceProvider implements VoiceProvider {
  private socket?: FishSocket;
  private seq = -1;
  private ready = false;
  private maxText = 4096;
  private maxMessage = maxBytes;
  private turns = new Set<string>();

  constructor(
    private readonly config: { apiKey: string; voiceId?: string },
    private readonly dial: Dial = (url, options) => new WebSocket(url, options),
  ) {}

  start(receive: (event: ProviderEvent) => void) {
    const { apiKey, voiceId } = this.config;
    if (this.socket || !apiKey.trim() || (voiceId !== undefined && !/^[\w-]{1,128}$/.test(voiceId))) {
      throw new Error("Invalid voice setup");
    }
    const socket = this.socket = this.dial("wss://api.fish.audio/v1/duplex/converse", {
      headers: { Authorization: "Bearer " + apiKey },
      handshakeTimeout: 5_000,
      maxPayload: maxBytes,
      perMessageDeflate: false,
      followRedirects: false,
    });
    const fault = () => {
      if (this.socket === socket) receive({ type: "fault" });
    };
    socket.on("error", fault);
    socket.on("close", fault);
    socket.on("open", () => {
      if (socket !== this.socket) return;
      try {
        this.send({
          type: "session.start",
          language: "en",
          ...(voiceId && { voice: { reference_id: voiceId } }),
          audio: { encoding: "pcm_s16le", sample_rate: rate, output_sample_rate: rate },
          turns: { eager: false },
          playback: { delay_ms: 260 },
        });
      } catch {
        fault();
      }
    });
    socket.on("message", (data, binary) => {
      if (socket !== this.socket) return;
      if (!binary || !(data instanceof Uint8Array) || data.byteLength > maxBytes) return fault();
      try {
        const frame = decode(data, {
          maxStrLength: 16_384, maxBinLength: maxBytes, maxArrayLength: 64,
          maxMapLength: 64, maxExtLength: 0,
        });
        this.handle(frame, receive);
      } catch {
        fault();
      }
    });
  }

  private handle(frame: unknown, receive: (event: ProviderEvent) => void) {
    const { type, seq } = envelope.parse(frame);
    if (seq <= this.seq) return;
    this.seq = seq;
    if (type === "session.started" && !this.ready) {
      const { audio, limits, text_rules: rules } = started.parse(frame);
      this.maxText = Math.min(this.maxText, limits.max_text_bytes ?? this.maxText);
      this.maxMessage = Math.min(this.maxMessage, limits.max_message_bytes ?? maxBytes);
      this.ready = true;
      // Map only known protocol flags into speech guidance.
      const hints: string[] = [];
      if (rules.numbers === "spoken") hints.push("Spell out numbers as words.");
      if (rules.numbers === "written") hints.push("Use digits for numbers where appropriate.");
      if (rules.ack_in_t === false) hints.push("Avoid opening with an acknowledgement.");
      if (rules.avoid?.length) hints.push("Avoid colons, semicolons and spaced dashes.");
      receive({ type: "ready", inputRate: rate, outputRate: audio.output_sample_rate,
        speechInstructions: hints.join(" ") });
      return;
    }
    if (!this.ready || type === "session.started" || type === "error") return receive({ type: "fault" });

    switch (type) {
      case "audio": {
        const { data } = z.object({ data: z.instanceof(Uint8Array) }).parse(frame);
        if (!data.length || data.length % 2) return receive({ type: "fault" });
        receive({ type: "audio", data });
        break;
      }
      case "turn.committed": {
        const turn = committed.parse(frame);
        if (turn.kind === "aside" || this.turns.has(turn.turn_id)) return;
        this.turns.add(turn.turn_id);
        receive({ type: "turn", text: turn.text });
        break;
      }
      case "reply.interrupted":
        receive({ type: "interrupted", id: replyId.parse(frame).reply_id });
        break;
      case "reply.done": {
        const done = receipt.parse(frame);
        if (done.status === "failed" || done.status === "rejected") return receive({ type: "fault" });
        receive({ type: "done", id: done.reply_id, heard: done.heard_text, basis: done.basis });
        break;
      }
      // Speech onset, provisional turns and progress are never authoritative.
    }
  }

  private send(frame: object) {
    const bytes = encode(frame);
    if (!this.socket || bytes.length > this.maxMessage || this.socket.bufferedAmount > 65_536) {
      throw new Error("Voice stream unavailable");
    }
    this.socket.send(bytes);
  }

  audio(data: Uint8Array) {
    this.send({ type: "audio", data });
  }

  text(id: string, text: string, last: boolean) {
    // Split by Unicode code point, measuring the encoded byte limit.
    let part = "";
    let size = 0;
    for (const character of text) {
      const length = Buffer.byteLength(character);
      if (size + length > this.maxText) {
        this.send({ type: "reply.text", reply_id: id, text: part, last: false });
        part = "";
        size = 0;
      }
      part += character;
      size += length;
    }
    this.send({ type: "reply.text", reply_id: id, text: part, last });
  }

  cancel(id: string) {
    this.send({ type: "reply.cancel", reply_id: id });
  }

  close() {
    const socket = this.socket;
    this.socket = undefined;
    socket?.terminate();
    this.turns.clear();
  }
}
