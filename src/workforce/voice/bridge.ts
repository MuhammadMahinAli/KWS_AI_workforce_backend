import { randomUUID } from "node:crypto";
import type { ProviderEvent, VoiceEvent, VoiceProvider } from "./provider";

interface Options {
  provider: VoiceProvider;
  reply(message: string, signal: AbortSignal, speechInstructions: string): AsyncIterable<string>;
  emit(event: VoiceEvent): void;
}

interface Reply {
  id: string;
  controller: AbortController;
  submitted: string;
}

/** Single-use. Bind one authenticated session's chat and transcript callbacks here. */
export class VoiceBridge {
  private phase: "new" | "opening" | "ready" | "closed" = "new";
  private active?: Reply;
  private pending = "";
  private turns = 0;
  private audioClock = 0;
  private deadline?: NodeJS.Timeout;
  private lifetime?: NodeJS.Timeout;
  private style = "Speak briefly in plain sentences. Avoid links, markup and stage directions.";

  constructor(private readonly options: Options) {}

  start() {
    if (this.phase !== "new") return;
    this.phase = "opening";
    this.armTimeout(10_000);
    this.lifetime = setTimeout(() => this.close(), 300_000).unref();
    this.guard(() => this.options.provider.start(event => this.guard(() => this.receive(event))));
  }

  audio(data: Uint8Array) {
    if (this.phase !== "ready") return this.fail("voice_not_ready");
    const size = data.byteLength;
    // 24 kHz mono s16le, 20–100 ms frames. Allow half a second of network jitter.
    const now = performance.now();
    this.audioClock = Math.max(now, this.audioClock) + size / 48;
    if (size < 960 || size > 4800 || size % 2 || this.audioClock > now + 500) {
      return this.fail("invalid_audio");
    }
    this.guard(() => this.options.provider.audio(data));
  }

  mockTurn(text: string) {
    const { provider } = this.options;
    if (this.phase !== "ready" || !provider.simulateTurn) return this.fail("unsupported_turn");
    this.guard(() => provider.simulateTurn?.(text));
  }

  interrupt() {
    this.guard(() => this.stopReply(true));
  }

  private receive(event: ProviderEvent) {
    if (event.type === "fault") return this.fail("voice_unavailable");
    if (event.type === "ready" && this.phase === "opening" && event.inputRate === 24000) {
      clearTimeout(this.deadline);
      this.phase = "ready";
      if (event.speechInstructions) this.style += " " + event.speechInstructions;
      this.options.emit({ type: "ready", inputRate: event.inputRate, outputRate: event.outputRate });
      return;
    }
    if (this.phase !== "ready" || event.type === "ready") return this.fail("invalid_voice_event");
    if (event.type === "audio") {
      if (!this.active?.controller.signal.aborted) this.options.emit(event);
      return;
    }
    if (event.type === "turn") {
      const text = event.text.trim();
      if (!text || ++this.turns > 64 || this.pending.length + (this.pending ? 1 : 0) + text.length > 2000) {
        return this.fail("voice_turn_limit");
      }
      this.pending = this.pending ? this.pending + " " + text : text;
      if (this.active) this.stopReply(true);
      else this.nextTurn();
      return;
    }

    const active = this.active;
    if (!active || event.id !== active.id) return;
    if (event.type === "interrupted") return this.stopReply(false);

    // Only the provider's final playback receipt can enter assistant history.
    if (!active.submitted.startsWith(event.heard)) return this.fail("invalid_voice_receipt");
    this.active = undefined;
    clearTimeout(this.deadline);
    active.controller.abort();
    if (event.heard) {
      this.options.emit({ type: "transcript", role: "assistant", text: event.heard, basis: event.basis });
    }
    this.nextTurn();
  }

  private nextTurn() {
    if (!this.pending || this.phase !== "ready") return;
    const message = this.pending;
    this.pending = "";
    const active = { id: randomUUID(), controller: new AbortController(), submitted: "" };
    this.active = active;
    this.armTimeout(30_000);
    this.options.emit({ type: "transcript", role: "user", text: message, basis: "caller" });
    if (!active.controller.signal.aborted) {
      void this.generate(active, message).catch(() => {
        if (!active.controller.signal.aborted) this.fail("voice_reply_failed");
      });
    }
  }

  private async generate(active: Reply, message: string) {
    const { signal } = active.controller;
    const { provider, reply } = this.options;
    let chunks = 0;
    for await (const chunk of reply(message, signal, this.style)) {
      if (signal.aborted) return;
      if (++chunks > 1024 || active.submitted.length + chunk.length > 4000) {
        return this.fail("voice_reply_limit");
      }
      if (!chunk) continue;
      active.submitted += chunk;
      provider.text(active.id, chunk, false);
    }
    if (signal.aborted) return;
    if (!active.submitted.trim()) return this.fail("voice_reply_failed");
    this.armTimeout(90_000);
    provider.text(active.id, "", true);
  }

  private stopReply(cancelProvider: boolean) {
    const active = this.active;
    if (!active || active.controller.signal.aborted) return;
    active.controller.abort();
    this.options.emit({ type: "interrupt" });
    // Wait for heard_text before starting another turn, even if the model is already done.
    if (active.submitted) {
      this.armTimeout(5_000);
      if (cancelProvider) this.options.provider.cancel(active.id);
    } else {
      this.active = undefined;
      clearTimeout(this.deadline);
      this.nextTurn();
    }
  }

  private guard(operation: () => void) {
    if (this.phase === "closed") return;
    try {
      operation();
    } catch {
      this.fail("voice_unavailable");
    }
  }

  private armTimeout(ms: number) {
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => this.fail("voice_timeout"), ms).unref();
  }

  close() {
    this.finish();
  }

  private fail(code: string) {
    this.finish(code);
  }

  private finish(code?: string) {
    if (this.phase === "closed") return;
    this.phase = "closed";
    clearTimeout(this.deadline);
    clearTimeout(this.lifetime);
    this.active?.controller.abort();
    this.active = undefined;
    this.pending = "";
    try {
      this.options.provider.close();
    } catch {
      code = "voice_unavailable";
    }
    // Client transport may already be disconnected when closing.
    try {
      if (code) this.options.emit({ type: "error", code });
      this.options.emit({ type: "closed" });
    } catch {
      return;
    }
  }
}
