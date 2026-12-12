import { randomUUID } from "node:crypto";
import { model, Schema, type ClientSession, type InferSchemaType } from "mongoose";
import { z } from "zod";
import { missing, resolveAgent } from "./agents";
import { ChatService } from "./chat";
import { scenarios } from "./voice/sip";
import { ApiError } from "./errors";
import { checkAgent, digest, type Principal } from "./identity";

const maxMessages = 128;
const channel = z.enum(["chat", "voice"]);
const role = z.enum(["user", "assistant"]);
const prompt = z.string().trim().min(1).max(4000);
const receipt = z.object({ role, text: z.string().min(1).max(8192) });
const transcriptReceipt = receipt.extend({ offsetMs: z.int().nonnegative().optional() });
export const createConversationSchema = z.strictObject({ agentId: z.uuid(), channel });
export const chatMessageSchema = z.strictObject({
  message: prompt, key: z.string().regex(/^[A-Za-z0-9:_-]{1,100}$/),
});
export const conversationView = createConversationSchema.extend({
  id: z.uuid(), version: z.int().positive(), status: z.enum(["open", "closed"]),
});
const simulation = z.strictObject({
  callId: z.string().regex(/^mock-[a-f0-9]{64}$/),
  direction: z.enum(["inbound", "outbound"]),
  scenario: z.enum(scenarios),
});
export const transcriptView = conversationView.extend({
  simulation: simulation.optional(),
  messages: z.array(transcriptReceipt).max(maxMessages), summary: z.string(),
});

const schema = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: { type: String, required: true },
  memberId: { type: String, required: true },
  agentId: { type: String, required: true },
  version: { type: Number, required: true },
  channel: { type: String, enum: channel.options, required: true },
  status: { type: String, enum: conversationView.shape.status.options, default: "open" },
  messages: [{
    _id: false,
    role: { type: String, enum: role.options, required: true },
    text: { type: String, required: true },
    keyHash: String,
    offsetMs: Number,
  }],
  summary: { type: String, default: "" },
  simulation: new Schema({
    callId: { type: String, required: true },
    direction: { type: String, enum: simulation.shape.direction.options, required: true },
    scenario: { type: String, enum: scenarios, required: true },
  }, { _id: false }),
  lease: String,
  leaseUntil: { type: Date, default: 0 },
  expiresAt: { type: Date, default: () => Date.now() + 30 * 86400_000, expires: 0 },
}, { timestamps: true });
schema.index({ organizationId: 1, updatedAt: -1 });
schema.index({ organizationId: 1, memberId: 1, agentId: 1, updatedAt: -1 });
schema.index({ organizationId: 1, "simulation.callId": 1 }, {
  unique: true, partialFilterExpression: { "simulation.callId": { $exists: true } },
});
const Conversation = model("WorkforceConversation", schema);
type Row = Pick<InferSchemaType<typeof schema>, "_id" | "organizationId" | "agentId" | "version" | "channel" | "status" | "summary" | "simulation">
  & { messages: (z.infer<typeof receipt> & { offsetMs?: number | null })[] };

function view({ _id: id, agentId, version, channel, status }: Row) {
  return { id, agentId, version, channel, status };
}
function transcript(row: Row) {
  const messages = row.messages.map(({ role, text, offsetMs }) => ({
    role, text, ...(offsetMs != null && { offsetMs }),
  }));
  return { ...view(row), messages, summary: row.summary,
    ...(row.simulation && { simulation: simulation.parse(row.simulation) }) };
}

function summarize(messages: Row["messages"]) {
  return messages.slice(-2).map(m => m.role + ": " + m.text.trim().slice(0, 200)).join("\n");
}

export async function findSimulatedCall(organizationId: string, callId: string) {
  const row = await Conversation.findOne({
    organizationId, "simulation.callId": callId, expiresAt: { $gt: new Date() },
  }).lean();
  return row && transcript(row);
}

// Only a completed offline rehearsal may be stored. Never attach it to a visitor credential.
export async function saveSimulatedCall(
  scope: { organizationId: string; agentId: string },
  details: z.infer<typeof simulation>,
  turn: { version: number; messages: Row["messages"] },
  session?: ClientSession,
) {
  const messages = z.tuple([transcriptReceipt.extend({ role: z.literal("user") }),
    transcriptReceipt.extend({ role: z.literal("assistant") })]).parse(turn.messages);
  const saved = await new Conversation({
    organizationId: scope.organizationId, memberId: "mock-sip", agentId: scope.agentId,
    version: turn.version, channel: "voice", status: "closed", messages,
    simulation: simulation.parse(details), summary: "[Simulated " + details.direction + "] " + summarize(messages),
  }).save({ session });
  return transcript(saved.toObject());
}

// MongoDB's TTL sweep is asynchronous. Expiry is checked on each operation too.
function visibility(who: Principal) {
  const tenant = {
    organizationId: who.organizationId,
    expiresAt: { $gt: new Date() },
  };
  if (who.role !== "visitor") return tenant;
  if (!who.agentId) return missing();
  return { ...tenant, memberId: who.memberId, agentId: who.agentId };
}

export async function recentVoice(who: Principal) {
  if (who.role === "visitor") throw new ApiError(403, "FORBIDDEN", "Access denied");
  const rows = await Conversation.find({ ...visibility(who), channel: "voice" })
    .select("_id agentId status simulation").sort({ updatedAt: -1 }).limit(20).lean();
  return rows.map(row => ({
    id: row._id, agentId: row.agentId, simulated: Boolean(row.simulation), status: row.status,
  }));
}

function scope(who: Principal, id: string) {
  return { ...visibility(who), _id: z.uuid().parse(id) };
}

function requireWriter(who: Principal) {
  if (who.role === "viewer") throw new ApiError(403, "FORBIDDEN", "Access denied");
}
function conflict(): never {
  throw new ApiError(409, "CONVERSATION_CONFLICT", "Conversation cannot accept this operation");
}

export class Conversations {
  constructor(private readonly chat = new ChatService()) {}

  async create(who: Principal, input: z.input<typeof createConversationSchema>) {
    requireWriter(who);
    const { agentId, channel } = createConversationSchema.parse(input);
    checkAgent(who, agentId);
    const { organizationId, memberId } = who;
    const { version } = await resolveAgent(organizationId, agentId);
    return view(await Conversation.create({ organizationId, memberId, agentId, version, channel }));
  }

  private async read(who: Principal, id: string) {
    return await Conversation.findOne(scope(who, id)).lean() ?? missing();
  }

  async get(who: Principal, id: string) {
    return transcript(await this.read(who, id));
  }

  async list(who: Principal) {
    return (await Conversation.find(visibility(who)).sort({ updatedAt: -1 }).limit(20).lean()).map(transcript);
  }

  async finish(who: Principal, id: string) {
    requireWriter(who);
    const row = await this.read(who, id);
    if (row.status === "closed") return transcript(row);
    const summary = summarize(row.messages);
    // Only close if no new receipts were added while building the summary.
    const closed = await Conversation.findOneAndUpdate({
      ...scope(who, id), status: "open", leaseUntil: { $lte: new Date() },
      messages: { $size: row.messages.length },
    }, { $set: { status: "closed", summary }, $unset: { lease: 1 } }, { returnDocument: "after" }).lean();
    return transcript(closed ?? conflict());
  }

  private async *reply(row: Row, message: string, signal: AbortSignal, speech?: string) {
    const { agentId, organizationId, version } = row;
    const agent = await resolveAgent(organizationId, agentId, version);
    const recent = speech === undefined ? row.messages.slice(-8) : row.messages.slice(-9, -1);
    const history = recent.map(({ role, text }) => ({ role, text }));
    const instructions = agent.instructions + (speech ? "\n" + speech.slice(0, 1500) : "");
    try {
      yield* this.chat.stream({ organizationId, agentId }, { instructions, history, message, signal });
    } catch {
      if (signal.aborted) throw new DOMException("Turn cancelled", "AbortError");
      throw new ApiError(502, "CHAT_UNAVAILABLE", "Reply unavailable");
    }
  }

  async *stream(who: Principal, id: string, input: z.input<typeof chatMessageSchema>, signal: AbortSignal) {
    requireWriter(who);
    const { message, key } = chatMessageSchema.parse(input);
    signal.throwIfAborted();
    const keyHash = digest(key);
    const lease = randomUUID();
    // One atomic claim across replicas. A crashed producer loses the right to
    // commit after 45s, longer than the chat provider's 30s deadline.
    const row = await Conversation.findOneAndUpdate({
      ...scope(who, id), status: "open", channel: "chat", leaseUntil: { $lte: new Date() },
      "messages.keyHash": { $ne: keyHash }, [`messages.${maxMessages - 2}`]: { $exists: false },
    }, { $set: { lease, leaseUntil: new Date(Date.now() + 45_000) } }, { returnDocument: "after" }).lean();

    if (!row) {
      const { messages } = await this.read(who, id);
      const index = messages.findIndex(m => m.keyHash === keyHash);
      if (index < 0 || messages[index].text !== message || messages[index + 1]?.role !== "assistant") {
        return conflict();
      }
      signal.throwIfAborted();
      yield messages[index + 1].text;
      return;
    }

    let committed = false;
    try {
      let text = "";
      for await (const chunk of this.reply(row, message, signal)) {
        text += chunk;
        yield chunk;
      }
      signal.throwIfAborted();
      const result = await Conversation.updateOne({
        ...scope(who, id), status: "open", lease, leaseUntil: { $gt: new Date() },
      }, {
        $push: { messages: { $each: [{ role: "user", text: message, keyHash }, { role: "assistant", text }] } },
        $unset: { lease: 1 }, $set: { leaseUntil: new Date(0) },
      });
      if (!result.matchedCount) return conflict();
      committed = true;
    } finally {
      if (!committed) {
        await Conversation.updateOne({ ...scope(who, id), lease }, {
          $unset: { lease: 1 }, $set: { leaseUntil: new Date(0) },
        });
      }
    }
  }

  async appendVoice(who: Principal, id: string, input: z.input<typeof receipt>) {
    requireWriter(who);
    const message = receipt.parse(input);
    const result = await Conversation.updateOne({
      ...scope(who, id), channel: "voice", status: "open", [`messages.${maxMessages - 1}`]: { $exists: false },
    }, { $push: { messages: message } });
    if (!result.matchedCount) {
      await this.read(who, id);
      conflict();
    }
  }

  async *voiceReply(who: Principal, id: string, message: string, signal: AbortSignal, speechInstructions: string) {
    requireWriter(who);
    const row = await this.read(who, id);
    const last = row.messages.at(-1);
    if (row.channel !== "voice" || row.status !== "open" || last?.role !== "user" || last.text !== message) {
      return conflict();
    }
    // Only appendVoice records the part of speech actually heard.
    yield* this.reply(row, prompt.parse(message), signal, speechInstructions);
  }
}
