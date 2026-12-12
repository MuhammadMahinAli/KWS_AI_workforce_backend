export type SpeechBasis = "mock" | "aligned" | "estimated";

type Media = { type: "audio"; data: Uint8Array };
type Ready = { type: "ready"; inputRate: number; outputRate: number };

export type VoiceEvent =
  | Ready
  | Media
  | { type: "transcript"; role: "user" | "assistant"; text: string; basis: SpeechBasis | "caller" }
  | { type: "interrupt" }
  | { type: "error"; code: string }
  | { type: "closed" };

export type ProviderEvent =
  | (Ready & { speechInstructions?: string })
  | Media
  | { type: "turn"; text: string }
  | { type: "interrupted"; id: string }
  | { type: "done"; id: string; heard: string; basis: SpeechBasis }
  | { type: "fault" };

export interface VoiceProvider {
  start(receive: (event: ProviderEvent) => void): void;
  audio(data: Uint8Array): void;
  text(id: string, text: string, last: boolean): void;
  cancel(id: string): void;
  close(): void;
  simulateTurn?(text: string): void;
}

/** Text-driven development provider. Audio input is ignored. Output is a brief test tone. */
export class MockVoiceProvider implements VoiceProvider {
  private receive?: (event: ProviderEvent) => void;
  private reply = "";

  start(receive: (event: ProviderEvent) => void) {
    if (this.receive) throw new Error("Provider in use");
    this.receive = receive;
    receive({ type: "ready", inputRate: 24000, outputRate: 24000 });
  }

  simulateTurn(text: string) {
    this.receive?.({ type: "turn", text });
  }

  audio() {
    // Microphone data never leaves the mock.
  }

  text(id: string, text: string, last: boolean) {
    this.reply += text;
    if (!last) return;
    const cue = Buffer.alloc(960);
    for (let i = 0; i < 480; i++) {
      cue.writeInt16LE(Math.round(800 * Math.sin(i * Math.PI / 24)), i * 2);
    }
    this.receive?.({ type: "audio", data: cue });
    const heard = this.reply;
    this.reply = "";
    this.receive?.({ type: "done", id, heard, basis: "mock" });
  }

  cancel(id: string) {
    this.reply = "";
    this.receive?.({ type: "done", id, heard: "", basis: "mock" });
  }

  close() {
    this.receive = undefined;
    this.reply = "";
  }
}
