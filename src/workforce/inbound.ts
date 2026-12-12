import { z } from "zod";
import { findSimulatedCall, saveSimulatedCall } from "./conversations";
import { ApiError } from "./errors";
import { reserve } from "./usage";
import { MockSipProvider, scenarios } from "./voice/sip";
import { runScenario } from "./voice/scenario";

export const inboundSchema = z.strictObject({ agentId: z.uuid(), key: z.uuid(), scenario: z.enum(scenarios) });

// This staff-only simulator accepts no caller identity, audio, provider URL or free-form prompt.
export async function simulateInbound(organizationId: string, input: z.infer<typeof inboundSchema>) {
  const { agentId, key, scenario } = input;
  const { callId } = await new MockSipProvider().accept({ organizationId, idempotencyKey: key, providerCallId: key });
  async function replay() {
    const prior = await findSimulatedCall(organizationId, callId);
    if (prior && (prior.agentId !== agentId || prior.simulation?.scenario !== scenario)) {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "Call key already in use");
    }
    return prior;
  }

  const prior = await replay();
  if (prior) return prior;
  await reserve(organizationId, "voiceTickets");
  const turn = await runScenario({ organizationId, agentId, scenario });
  try {
    return await saveSimulatedCall({ organizationId, agentId }, { direction: "inbound", scenario, callId }, turn);
  } catch (error) {
    // A simultaneous retry may already have committed the same receipt.
    if (error instanceof Error && "code" in error && error.code === 11000) {
      const winner = await replay();
      if (winner) return winner;
    }
    throw error;
  }
}
