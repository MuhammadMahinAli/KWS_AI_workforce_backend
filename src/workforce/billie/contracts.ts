import { z } from "zod";
import { knowledgeDocument, knowledgeRevision } from "../chat";
import { chatMessageSchema } from "../conversations";
import { campaignResponse, leadResponse, slotResponse } from "../sales-api";
import { discoveryCard, researchView } from "../sales/discovery";
import { strategyCard } from "./strategy";
import { attemptReport } from "../sales/attempt-report";
import { maxAttachmentBase64Length } from "./extract";
import { usageView } from "../usage";

const title = z.string().trim().min(1).max(120);
export const createThread = z.strictObject({ agentId: z.uuid(), title });
export const editThread = z.strictObject({ title: title.optional(), archived: z.boolean().optional() })
  .refine(value => value.title !== undefined || value.archived !== undefined);
export const searchThreads = z.strictObject({
  query: z.string().trim().max(80).default(""), archived: z.boolean().default(false),
});
export const threadView = createThread.extend({
  id: z.uuid(), version: z.int().positive(), archived: z.boolean(), turns: z.int(), updatedAt: z.iso.datetime(),
});
export const attachment = z.strictObject({
  filename: z.string().regex(/^[\w -]{1,80}\.csv$/i), text: z.string().min(1).max(12000),
});
const knowledgeAttachment = z.strictObject({
  filename: z.string().regex(/^[\w -]{1,80}\.(txt|docx|pdf)$/i),
  contentBase64: z.base64().min(4).max(maxAttachmentBase64Length),
});
export const sendMessage = chatMessageSchema.extend({
  attachment: z.union([attachment, knowledgeAttachment]).optional(),
});
export const decision = z.strictObject({
  decision: z.enum(["approve", "reject"]), attachment: attachment.optional(),
});
export const topicSchema = z.string().trim().min(1).max(80);
export const memoryValue = z.string().trim().min(1).max(1500);
export const prospectRow = z.strictObject({
  row: z.int(), businessName: z.string().optional(), status: z.enum(["new", "existing", "duplicate", "invalid"]),
  issue: z.string().optional(),
});
export const taskStates = ["draft", "needs_information", "awaiting_approval", "scheduled", "running",
  "paused", "completed", "failed", "cancelled"] as const;
export const card = z.discriminatedUnion("tool", [
  discoveryCard,
  strategyCard,
  z.strictObject({
    tool: z.literal("propose_knowledge"),
    agentId: z.uuid(),
    visibility: z.literal("agent_answers"),
    mode: z.literal("offline"),
    document: knowledgeDocument,
    origin: z.strictObject({
      filename: knowledgeAttachment.shape.filename, format: z.enum(["txt", "docx", "pdf"]), bytes: z.int().positive(),
    }).optional(),
    current: knowledgeRevision.nullable(),
    publication: z.strictObject({ id: z.uuid(), version: z.int().positive() }).optional(),
  }),
  z.strictObject({ tool: z.literal("analyze_call"), report: attemptReport }),
  z.strictObject({
    tool: z.literal("suggest_learning"), report: attemptReport,
    proposedChange: z.string(), publicationRequired: z.literal(true),
  }),
  z.strictObject({ tool: z.literal("research_businesses"), reports: z.array(researchView).max(50) }),
  z.strictObject({ tool: z.literal("clarify") }),
  z.strictObject({ tool: z.literal("search_knowledge") }),
  z.strictObject({ tool: z.literal("usage"), usage: usageView }),
  z.strictObject({ tool: z.literal("search_prospects"), prospects: z.array(leadResponse) }),
  z.strictObject({ tool: z.literal("campaign_status"), campaigns: z.array(campaignResponse) }),
  z.strictObject({ tool: z.literal("availability"), slots: z.array(slotResponse) }),
  z.strictObject({ tool: z.literal("call_history"), calls: z.array(z.strictObject({
    id: z.uuid(), status: z.enum(["open", "closed"]), simulated: z.boolean(), agentId: z.uuid(),
  })) }),
  z.strictObject({ tool: z.literal("recall_memory"), topic: topicSchema, revision: z.int(), value: memoryValue.nullable() }),
  z.strictObject({ tool: z.literal("propose_memory"), topic: topicSchema,
    baseRevision: z.int(), previous: memoryValue.nullable(), proposed: memoryValue.nullable() }),
  z.strictObject({ tool: z.literal("import_prospects"), filename: attachment.shape.filename,
    rows: z.array(prospectRow).max(25), prospectIds: z.array(z.uuid()).optional() }),
]);
export const taskView = z.strictObject({
  id: z.uuid(), conversationId: z.uuid(), sequence: z.int().positive(),
  message: chatMessageSchema.shape.message, reply: z.string().max(8192),
  status: z.enum(taskStates), card, createdAt: z.iso.datetime(),
  decision: z.enum(["approve", "reject"]).optional(), decidedAt: z.iso.datetime().optional(),
});
export const historyView = threadView.extend({ tasks: z.array(taskView) });
export type Plan = Pick<z.infer<typeof taskView>, "status" | "reply" | "card">
  & { discoveryPhones?: string[] };
export type Upload = z.infer<typeof attachment>;
