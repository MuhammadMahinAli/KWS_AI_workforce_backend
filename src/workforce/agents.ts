import { randomUUID } from "node:crypto";
import { connection, model, Schema } from "mongoose";
import { z } from "zod";
import { ApiError } from "./errors";

export const tools = ["check_availability", "book_demo", "request_callback", "record_opt_out", "human_handoff"] as const;
export const draftSchema = z.strictObject({
  name: z.string().trim().min(1).max(100),
  instructions: z.string().trim().min(1).max(6000),
  tools: z.array(z.enum(tools)).max(tools.length).default([]),
});
export const agentView = draftSchema.extend({ id: z.uuid(), version: z.int().nonnegative() });
const identity = {
  _id: { type: String, default: () => randomUUID() },
  organizationId: { type: String, required: true },
  version: { type: Number, default: 0, required: true },
};
const draft = new Schema({ ...identity, config: { type: Schema.Types.Mixed, required: true } }, { timestamps: true });
draft.index({ organizationId: 1, updatedAt: -1 });
const Agent = model("WorkforceAgent", draft);
const release = new Schema({
  ...identity,
  agentId: { type: String, required: true },
  config: { type: Schema.Types.Mixed, required: true, immutable: true },
}, { timestamps: true });
release.index({ organizationId: 1, agentId: 1, version: 1 }, { unique: true });
const Release = model("AgentRelease", release);

export function missing(): never {
  throw new ApiError(404, "NOT_FOUND", "Resource not found");
}
type Config = z.input<typeof draftSchema>;
function view(row: { _id: string; version: number; config: unknown }) {
  return { id: row._id, version: row.version, ...draftSchema.parse(row.config) };
}
export async function saveAgent(organizationId: string, input: Config, id?: string) {
  const config = draftSchema.parse(input);
  if (!id) return view(await Agent.create({ organizationId, config }));
  const row = await Agent.findOneAndUpdate({ organizationId, _id: id }, { $set: { config } },
    { returnDocument: "after" });
  return view(row ?? missing());
}
export async function listAgents(organizationId: string) {
  return (await Agent.find({ organizationId }).sort({ updatedAt: -1 }).limit(100)).map(view);
}

export async function publish(organizationId: string, id: string) {
  return connection.transaction(async session => {
    const row = await Agent.findOneAndUpdate({ organizationId, _id: id }, { $inc: { version: 1 } },
      { session, returnDocument: "after" });
    if (!row) return missing();
    await new Release({ organizationId, agentId: id, version: row.version, config: row.config }).save({ session });
    return view(row);
  });
}

export async function resolveAgent(organizationId: string, agentId: string, version?: number) {
  const row = await Release.findOne({ organizationId, agentId, ...(version === undefined ? {} : { version }) })
    .sort({ version: -1 }).lean();
  if (!row) return missing();
  return { id: agentId, version: row.version, ...draftSchema.parse(row.config) };
}
