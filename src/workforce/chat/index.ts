import { createHash, randomUUID } from "node:crypto";
import { model, Schema, type ClientSession } from "mongoose";
import { z } from "zod";
import { ApiError } from "../errors";
import { ChatAdapter, ChatTurn, Evidence, OfflineChatAdapter, terms } from "./provider";

export { OfflineChatAdapter } from "./provider";
export type { ChatAdapter, ChatTurn, Evidence } from "./provider";
export { GeminiAdapter } from "./gemini";

const identifier = z.string().min(1).max(128).regex(/^\S+$/);
const scopeSchema = z.object({ organizationId: identifier, agentId: identifier });
export type ChatScope = z.infer<typeof scopeSchema>;
export const knowledgeDocument = z.object({
  source: z.string().trim().min(1).max(160),
  text: z.string().trim().min(1).max(8000),
});
export const knowledgeRevision = z.strictObject({
  id: z.uuid(), version: z.int().positive(), active: z.boolean(), compatible: z.boolean(),
});
type Revision = z.infer<typeof knowledgeRevision>;

const turnSchema = z.object({
  instructions: z.string().max(8000),
  message: z.string().trim().min(1).max(4000),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    text: z.string().max(8192),
  })).max(8),
});

const schema = new Schema({
  organizationId: { type: String, required: true },
  agentId: { type: String, required: true },
  source: { type: String, required: true },
  revision: { type: String, required: true },
  version: { type: Number, required: true },
  active: { type: Boolean, required: true },
  embeddingSpace: { type: String, required: true },
  digest: String,
  chunks: [{ _id: false, text: { type: String, required: true }, vector: [Number] }],
}, { timestamps: true });

schema.index({ organizationId: 1, agentId: 1, source: 1 }, { unique: true });
schema.index({ organizationId: 1, agentId: 1, revision: 1 });
schema.index({ organizationId: 1, agentId: 1, active: 1, embeddingSpace: 1, updatedAt: -1, _id: -1 });
const Knowledge = model("WorkforceKnowledge", schema);

function splitText(text: string) {
  const chunks: string[] = [];
  const points = Array.from(text);
  let start = 0;
  while (start < points.length) {
    let end = Math.min(start + 1000, points.length);
    if (end < points.length) {
      while (end > start + 800 && !/\s/u.test(points[end])) end--;
    }
    const chunk = points.slice(start, end).join("").trim();
    if (chunk) chunks.push(chunk);
    start = end;
  }
  return chunks;
}

function normalize(vector: number[]) {
  const length = Math.hypot(...vector);
  return length ? vector.map((v) => v / length) : vector;
}

function similarity(query: number[], stored: number[]) {
  if (query.length !== stored.length) throw new Error("Incompatible knowledge embeddings");
  return query.reduce((sum, value, index) => sum + value * stored[index], 0);
}

function retrievalQuery({ message, history }: Pick<ChatTurn, "message" | "history">) {
  // Resolve simple follow-ups against prior *questions*, never generated facts.
  if (/^(?:tell me more|can you elaborate|what do you mean|please explain)[.!?]*$/i.test(message)) {
    return history.slice().reverse().find((item) => item.role === "user")?.text.slice(0, 4000) || message;
  }
  return message;
}

export class ChatService {
  constructor(private readonly adapter: ChatAdapter = new OfflineChatAdapter()) {}

  async sourceRevision(scope: ChatScope, source: string): Promise<Revision | null> {
    const key = { ...scopeSchema.parse(scope), source: knowledgeDocument.shape.source.parse(source) };
    const row = await Knowledge.findOne(key).select("revision version active embeddingSpace").lean();
    if (!row) return null;
    return { id: row.revision, version: row.version, active: row.active,
      compatible: row.embeddingSpace === this.adapter.embeddingSpace };
  }

  /** The caller must authorize approval of this source for this exact agent. */
  async putDocument(scope: ChatScope, doc: z.input<typeof knowledgeDocument>,
    approval?: { expected: Revision | null; session: ClientSession }) {
    const { source, text } = knowledgeDocument.parse(doc);
    const key = { ...scopeSchema.parse(scope), source };
    const embeddingSpace = this.adapter.embeddingSpace;
    const digest = createHash("sha256").update(text).digest("hex");
    const session = approval?.session;
    const current = await Knowledge.findOne(key).select("-chunks").session(session ?? null).lean();
    if (approval) {
      const { expected } = approval;
      const changed = current
        ? current.revision !== expected?.id || current.version !== expected.version || current.active !== expected.active
        : expected !== null;
      if (changed || (current && current.embeddingSpace !== embeddingSpace)) {
        throw new ApiError(409, "STALE_KNOWLEDGE", "Review the current source revision again.");
      }
    }
    if (!approval && current?.active && current.digest === digest && current.embeddingSpace === embeddingSpace) {
      return { id: current.revision, version: current.version };
    }

    const signal = AbortSignal.timeout(30_000);
    const chunks = [];
    for (const chunk of splitText(text)) {
      signal.throwIfAborted();
      const vector = await this.adapter.embed(chunk, "document", signal);
      chunks.push({ text: chunk, vector: normalize(vector) });
    }
    // Keep the previous version intact until all embeddings succeed. A slow
    // replacement must never overwrite a concurrent revocation or newer edit.
    const revision = randomUUID();
    const version = (current?.version ?? 0) + 1;
    const fields = { revision, version, active: true, embeddingSpace, digest, chunks };
    if (current) {
      const result = await Knowledge.updateOne(
        { ...key, revision: current.revision, active: current.active },
        { $set: fields }, { session },
      );
      if (result.matchedCount) return { id: revision, version };
    } else {
      try {
        await new Knowledge({ ...key, ...fields }).save({ session });
        return { id: revision, version };
      } catch (error) {
        if (session || !(error instanceof Error && "code" in error && error.code === 11000)) throw error;
      }
    }
    if (session) throw new ApiError(409, "STALE_KNOWLEDGE", "Review the current source revision again.");
    const duplicate = await Knowledge.findOne({ ...key, active: true, digest, embeddingSpace })
      .select("revision version").lean();
    if (duplicate) return { id: duplicate.revision, version: duplicate.version };
    throw new ApiError(409, "KNOWLEDGE_CONFLICT", "Knowledge source changed during approval");
  }

  async revokeDocument(scope: ChatScope, id: string) {
    if (!z.uuid().safeParse(id).success) return false;
    const result = await Knowledge.updateOne(
      { ...scopeSchema.parse(scope), revision: id, active: true },
      { $set: { active: false, chunks: [] }, $unset: { digest: 1 } },
    );
    return result.modifiedCount === 1;
  }

  private async retrieve(scope: ChatScope, message: string, signal: AbortSignal): Promise<Evidence[]> {
    const filter = { ...scope, active: true, embeddingSpace: this.adapter.embeddingSpace };
    if (!await Knowledge.exists(filter).maxTimeMS(2500)) return [];
    signal.throwIfAborted();
    const query = normalize(await this.adapter.embed(message, "query", signal));
    signal.throwIfAborted();
    // Read active content only after the network call, so revocations while
    // embedding take effect before anything is sent for generation.
    const documents = await Knowledge.find(filter)
      .sort({ updatedAt: -1, _id: -1 }).limit(20).maxTimeMS(2500).lean();
    const tokens = terms(message);
    const matches = documents.flatMap(({ source, version, chunks }) =>
      chunks.map(({ text, vector }) => {
        const words = terms(text);
        const overlap = [...tokens].filter((word) => words.has(word)).length;
        const lexical = overlap / Math.max(1, tokens.size);
        const semantic = similarity(query, vector);
        return { score: 0.5 * lexical + 0.5 * semantic, lexical, semantic, source, version, text };
      }),
    );
    return matches.filter(({ lexical, semantic }) => lexical > 0 || semantic >= 0.55)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ source, version, text }) => ({ source, version, text }));
  }

  async *stream(scope: ChatScope, input: ChatTurn): AsyncIterable<string> {
    const key = scopeSchema.parse(scope);
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(30_000)]);
    signal.throwIfAborted();
    const turn = turnSchema.parse({ ...input, history: input.history.slice(-8) });
    const evidence = await this.retrieve(key, retrievalQuery(turn), signal);
    signal.throwIfAborted();
    let size = 0;
    for await (const chunk of this.adapter.stream({ ...turn, evidence, signal })) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > 8192) throw new Error("Chat output limit exceeded");
      if (chunk) yield chunk;
    }
    signal.throwIfAborted();
    if (!size) throw new Error("Empty chat response");
  }
}
