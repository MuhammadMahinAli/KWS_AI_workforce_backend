import { resolveAgent } from "../agents";
import { ChatService, OfflineChatAdapter } from "../chat";
import { ApiError } from "../errors";
import { VoiceBridge } from "./bridge";
import { MockVoiceProvider } from "./provider";
import type { scenarios } from "./sip";

type Scenario = typeof scenarios[number];
type Message = { role: "user" | "assistant"; text: string; offsetMs: number };

const questions: Record<Scenario, string> = {
  services: "What services do you offer?",
  pricing: "I'm concerned about cost. How does your pricing work?",
  demo: "How can I book a demo?",
};

function unavailable() {
  return new ApiError(503, "SIMULATOR_UNAVAILABLE", "Simulation temporarily unavailable.");
}

// The caller authorizes the simulation and persists its result. No runtime provider or lead data enters this turn.
export async function runScenario({ organizationId, agentId, agentVersion, scenario }: {
  organizationId: string;
  agentId: string;
  agentVersion?: number;
  scenario: Scenario;
}) {
  const deadline = Promise.withResolvers<never>();
  const timer = setTimeout(() => deadline.reject(unavailable()), 9_000).unref();
  let bridge: VoiceBridge | undefined;
  try {
    const agent = await Promise.race([resolveAgent(organizationId, agentId, agentVersion), deadline.promise]);
    const chat = new ChatService(new OfflineChatAdapter());
    const messages: Message[] = [];
    const started = performance.now();
    const playback = Promise.withResolvers<void>();
    bridge = new VoiceBridge({
      provider: new MockVoiceProvider(),
      async *reply(message, signal) {
        yield "I'm an AI assistant. ";
        yield* chat.stream({ organizationId, agentId }, {
          message, signal, instructions: agent.instructions, history: [],
        });
      },
      emit(event) {
        if (event.type === "error" || event.type === "closed") playback.reject(unavailable());
        if (event.type !== "transcript") return;
        messages.push({ role: event.role, text: event.text, offsetMs: Math.floor(performance.now() - started) });
        if (event.role === "assistant") playback.resolve();
      },
    });
    bridge.start();
    bridge.mockTurn(questions[scenario]);
    await Promise.race([playback.promise, deadline.promise]);
    if (messages.length !== 2 || messages[0].role !== "user") throw unavailable();
    return { version: agent.version, messages };
  } finally {
    clearTimeout(timer);
    bridge?.close();
  }
}
