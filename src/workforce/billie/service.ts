import { ChatService, OfflineChatAdapter } from "../chat";
import { connection, type InferSchemaType } from "mongoose";
import type { z } from "zod";
import { missing, resolveAgent } from "../agents";
import { ApiError } from "../errors";
import { digest, stillActive, type Principal } from "../identity";
import { approveDiscovery } from "../sales/discovery";
import { literalPattern } from "../search";
import { reserve } from "../usage";
import {
  card, taskView, type createThread, type editThread, type decision, type sendMessage,
} from "./contracts";
import { applyImport } from "./import";
import { Memory, Review, Task, Thread } from "./models";
import { approveStrategy } from "./strategy";
import { plan } from "./registry";

type ThreadRow = InferSchemaType<typeof Thread.schema>;
type TaskRow = InferSchemaType<typeof Task.schema>;

function owner(who: Principal) {
  if (who.role !== "owner") throw new ApiError(403, "FORBIDDEN", "Owner access required");
  return { organizationId: who.organizationId };
}
function conflict(): never {
  throw new ApiError(409, "BILLIE_CONFLICT", "Refresh the conversation and review the latest state");
}
function duplicate(error: unknown) {
  return error instanceof Error && "code" in error && error.code === 11000;
}
function threadInfo(row: ThreadRow) {
  return { id: row._id, agentId: row.agentId, version: row.version, title: row.title,
    archived: row.archived, turns: row.turns, updatedAt: row.updatedAt.toISOString() };
}
function present(row: TaskRow) {
  return taskView.parse({
    id: row._id, conversationId: row.conversationId, sequence: row.sequence,
    message: row.message, reply: row.reply, status: row.status, card: row.card, createdAt: row.createdAt.toISOString(),
    ...(row.decision && { decision: row.decision, decidedAt: row.decidedAt?.toISOString() }),
  });
}

export async function start(who: Principal, input: z.infer<typeof createThread>) {
  const scope = owner(who);
  const { version } = await resolveAgent(scope.organizationId, input.agentId);
  return threadInfo(await Thread.create({ ...scope, ...input, version }));
}

export async function list(who: Principal, query = "", archived = false) {
  const scope = owner(who);
  const pattern = literalPattern(query);
  const matches = query ? await Task.aggregate<{ _id: string }>([
    { $match: { ...scope, $or: [{ message: pattern }, { reply: pattern }] } },
    { $group: { _id: "$conversationId", last: { $max: "$createdAt" } } },
    { $sort: { last: -1 } }, { $limit: 100 },
  ]).option({ maxTimeMS: 2000 }) : [];
  const filter = query ? { $or: [{ title: pattern }, { _id: { $in: matches.map(row => row._id) } }] } : {};
  return (await Thread.find({ ...scope, archived, ...filter }).sort({ updatedAt: -1 }).limit(30)
    .maxTimeMS(2000).lean()).map(threadInfo);
}

export async function history(who: Principal, id: string) {
  const scope = owner(who);
  const thread = await Thread.findOne({ ...scope, _id: id }).lean() ?? missing();
  const tasks = await Task.find({ ...scope, conversationId: id, sequence: { $lte: thread.turns } })
    .sort({ sequence: 1 }).lean();
  return { ...threadInfo(thread), tasks: tasks.map(present) };
}

export async function edit(who: Principal, id: string, input: z.infer<typeof editThread>) {
  const thread = await Thread.findOneAndUpdate({ ...owner(who), _id: id },
    { $set: input }, { returnDocument: "after" }).lean();
  return threadInfo(thread ?? missing());
}

export async function remove(who: Principal, id: string) {
  const scope = owner(who);
  return connection.transaction(async session => {
    const removed = await Thread.deleteOne({ ...scope, _id: id }, { session });
    if (!removed.deletedCount) return missing();
    await Task.deleteMany({ ...scope, conversationId: id }, { session });
    return { deleted: true };
  });
}

export async function approvals(who: Principal) {
  return (await Task.find({ ...owner(who), status: "awaiting_approval" })
    .sort({ createdAt: -1 }).limit(30).lean()).map(present);
}

function fileHash(file?: z.infer<typeof sendMessage>["attachment"]) {
  if (!file) return undefined;
  return digest(JSON.stringify("text" in file
    ? [file.filename, file.text]
    : ["knowledge", file.filename, file.contentBase64]));
}

export async function send(who: Principal, id: string, input: z.infer<typeof sendMessage>,
  signal: AbortSignal = new AbortController().signal, delta: (text: string) => Promise<void> = async () => {}) {
  const scope = owner(who);
  const filter = { ...scope, _id: id };
  const thread = await Thread.findOne(filter).lean() ?? missing();
  const key = { ...scope, conversationId: id, keyHash: digest(input.key) };
  const attachmentHash = fileHash(input.attachment);
  async function previous() {
    const prior = await Task.findOne(key).lean();
    if (prior && (prior.message !== input.message || prior.attachmentHash !== attachmentHash)) conflict();
    return prior && present(prior);
  }

  const prior = await previous();
  if (prior) {
    await delta(prior.reply);
    return prior;
  }
  if (thread.archived || thread.turns >= 50) conflict();
  await reserve(who.organizationId, "chatRequests");
  const { version, agentId } = thread;
  const result = await plan({
    who, agentId, version, signal, delta, conversationId: id, message: input.message, attachment: input.attachment,
  });
  signal.throwIfAborted();
  if (!await stillActive(who)) throw new ApiError(401, "UNAUTHORIZED", "Credential expired");
  // Only read operations run before this point. A racing retry must reuse the original card.
  const stored = await connection.transaction(async session => {
    const claimed = await Thread.updateOne({ ...filter, turns: thread.turns, archived: false },
      { $inc: { turns: 1 } }, { session });
    if (!claimed.modifiedCount) return null;
    const task = await new Task({
      ...key, attachmentHash, memberId: who.memberId, agentId, message: input.message,
      sequence: thread.turns + 1, ...result,
    }).save({ session });
    return present(task);
  });
  const task = stored ?? await previous() ?? conflict();
  if (result.card.tool !== "search_knowledge") await delta(task.reply);
  else if (result.reply !== task.reply) conflict();
  return task;
}

export async function decide(who: Principal, id: string, input: z.infer<typeof decision>) {
  const scope = owner(who);
  const filter = { ...scope, _id: id };
  try {
    return await connection.transaction(async session => {
      const task = await Task.findOne(filter).select("+discoveryPhones").session(session) ?? missing();
      const data = card.parse(task.card);
      const approve = input.decision === "approve";
      if (input.attachment && (!approve || data.tool !== "import_prospects" ||
          fileHash(input.attachment) !== task.attachmentHash)) conflict();
      if (task.decision) return task.decision === input.decision ? present(task) : conflict();
      if (task.status !== "awaiting_approval") conflict();
      if (approve) {
        // Serialize against simultaneous archive and deletion, even across replicas.
        const current = await Thread.findOneAndUpdate({ ...scope, _id: task.conversationId, archived: false },
          { $set: { updatedAt: new Date() } }, { session });
        if (!current) conflict();
        if (data.tool === "propose_memory") {
          const topic = { ...scope, agentId: task.agentId, topic: data.topic };
          const last = await Memory.findOne(topic).sort({ revision: -1 }).session(session);
          if ((last?.revision ?? 0) !== data.baseRevision) conflict();
          await new Memory({ ...topic, revision: data.baseRevision + 1, value: data.proposed,
            sourceTaskId: id, approvedBy: who.memberId }).save({ session });
          task.reply = data.proposed === null ? "Private memory disabled." : "Private memory approved.";
        } else if (data.tool === "propose_knowledge") {
          const knowledge = new ChatService(new OfflineChatAdapter());
          const publication = await knowledge.putDocument({ ...scope, agentId: task.agentId }, data.document,
            { expected: data.current, session });
          task.card = { ...data, publication };
          task.reply = "The reviewed source is published for offline agent answers.";
        } else if (data.tool === "prepare_strategy") {
          const approvedId = await approveStrategy(who, id, data.draft, session);
          task.card = { ...data, approvedId };
          task.reply = "The approved strategy revision is ready for campaign planning.";
        } else if (data.tool === "discover_businesses") {
          const prospectIds = await approveDiscovery(who.organizationId, id, data, task.discoveryPhones ?? [], session);
          task.card = { ...data, prospectIds };
          task.reply = "Fictional prospects saved for research. No outreach is authorized.";
        } else if (data.tool === "import_prospects") {
          if (!input.attachment) conflict();
          const prospectIds = await applyImport(who.organizationId, id, input.attachment, data.rows, session);
          task.card = { ...data, prospectIds };
          task.reply = "Prospect records saved. No calling permission was granted.";
        } else conflict();
      } else task.reply = "Proposal rejected. No changes were applied.";
      task.discoveryPhones = undefined;
      task.status = approve ? "completed" : "cancelled";
      task.decision = input.decision;
      task.decidedAt = new Date();
      task.decidedBy = who.memberId;
      await new Review({
        ...scope, taskId: id, agentId: task.agentId, tool: data.tool, decision: task.decision,
        memberId: who.memberId, decidedAt: task.decidedAt,
      }).save({ session });
      return present(await task.save({ session }));
    });
  } catch (error) {
    if (!duplicate(error)) throw error;
    const winner = await Task.findOne(filter).lean();
    if (winner?.decision === input.decision) return present(winner);
    conflict();
  }
}
