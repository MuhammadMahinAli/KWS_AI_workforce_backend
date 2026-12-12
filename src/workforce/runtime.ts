import type { Server } from "node:http";
import { ChatService, GeminiAdapter } from "./chat";
import { Conversations } from "./conversations";
import { FishVoiceProvider, MockVoiceProvider, type VoiceProvider } from "./voice";
import { VoiceSessions } from "./voice-session";
import { attachVoiceSocket } from "./voice/socket";

export class WorkforceRuntime {
  readonly conversations: Conversations;
  readonly sessions: VoiceSessions;

  constructor(readonly chat = new ChatService(), private readonly provider: () => VoiceProvider = () => new MockVoiceProvider()) {
    this.conversations = new Conversations(chat);
    this.sessions = new VoiceSessions(this.conversations);
  }

  attach(server: Server, origin: string) {
    return attachVoiceSocket(server, { origin, provider: this.provider, consume: token => this.sessions.consume(token) });
  }
}

/** Keep the production entry point and tests offline unless a server operator explicitly opts in. */
export function configureRuntime(env: NodeJS.ProcessEnv): WorkforceRuntime {
  const live = env.KWS_PROVIDER_MODE;
  if (!live || live === "mock") return new WorkforceRuntime();
  const { GEMINI_API_KEY, FISH_AUDIO_API_KEY } = env;
  if (env.NODE_ENV === "test" || live !== "gemini-fish" || !GEMINI_API_KEY?.trim() || !FISH_AUDIO_API_KEY?.trim()) {
    throw new Error("Invalid AI provider setup");
  }
  return new WorkforceRuntime(
    new ChatService(new GeminiAdapter({ apiKey: GEMINI_API_KEY, model: env.GEMINI_MODEL })),
    () => new FishVoiceProvider({ apiKey: FISH_AUDIO_API_KEY, voiceId: env.FISH_VOICE_ID }),
  );
}
