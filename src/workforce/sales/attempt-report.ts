import { z } from "zod";
import { Conversations } from "../conversations";
import { ApiError } from "../errors";
import type { Principal } from "../identity";
import { scenarios } from "../voice/sip";
import { attemptView, getAttempt } from "./attempts";

const evidence = z.strictObject({
  role: z.enum(["user", "assistant"]),
  excerpt: z.string().max(800),
  offsetMs: z.int().nonnegative().optional(),
});
export const attemptReport = z.strictObject({
  attempt: attemptView,
  transcriptStatus: z.enum(["available", "awaiting_result", "not_recorded", "expired"]),
  topic: z.enum(scenarios).nullable(),
  evidence: z.array(evidence).max(2),
  customerIntent: z.literal("unverified"),
  nextAction: z.enum(["wait", "inspect_attempt", "review_sample"]),
});

export async function reportAttempt(who: Principal, id: string) {
  const attempt = await getAttempt(who.organizationId, id);
  const pending = attempt.status === "reserved";
  const empty = {
    attempt, topic: null, evidence: [], customerIntent: "unverified" as const,
    nextAction: pending ? "wait" as const : "inspect_attempt" as const,
  };
  if (!attempt.conversationId) {
    return attemptReport.parse({ ...empty, transcriptStatus: pending ? "awaiting_result" : "not_recorded" });
  }

  try {
    const conversation = await new Conversations().get(who, attempt.conversationId);
    if (conversation.simulation?.direction !== "outbound" || conversation.agentId !== attempt.agentId) {
      throw new Error("Call transcript linkage invalid");
    }
    // The script's topic and exact excerpts are available. A rehearsal cannot establish buying intent.
    return attemptReport.parse({
      ...empty, transcriptStatus: "available", topic: conversation.simulation.scenario, nextAction: "review_sample",
      evidence: conversation.messages.slice(0, 2).map(({ role, text, offsetMs }) => ({
        role, excerpt: text.slice(0, 800), offsetMs,
      })),
    });
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    return attemptReport.parse({ ...empty, transcriptStatus: "expired" });
  }
}
