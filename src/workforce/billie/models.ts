import { randomUUID } from "node:crypto";
import { model, Schema } from "mongoose";
import { taskStates } from "./contracts";

const text = { type: String, required: true } as const;
const identity = {
  _id: { type: String, default: () => randomUUID() },
  organizationId: { ...text, immutable: true },
  agentId: { ...text, immutable: true },
} as const;

// Founder history is never returned by the staff and visitor conversation routes.
const thread = new Schema({
  ...identity, title: text, version: { type: Number, required: true },
  archived: { type: Boolean, default: false }, turns: { type: Number, default: 0 },
}, { timestamps: true });
thread.index({ organizationId: 1, archived: 1, updatedAt: -1 });
export const Thread = model("BillieThread", thread);

const task = new Schema({
  ...identity, conversationId: text, sequence: { type: Number, required: true },
  memberId: text, keyHash: text, attachmentHash: String, message: text, reply: text,
  discoveryPhones: { type: [String], default: undefined, select: false },
  status: { ...text, enum: taskStates }, card: { type: Schema.Types.Mixed, required: true },
  decision: { type: String, enum: ["approve", "reject"] }, decidedAt: Date, decidedBy: String,
}, { timestamps: true });
task.index({ organizationId: 1, conversationId: 1, keyHash: 1 }, { unique: true });
task.index({ organizationId: 1, conversationId: 1, sequence: 1 }, { unique: true });
task.index({ organizationId: 1, status: 1, createdAt: -1 });
export const Task = model("BillieTask", task);

const memory = new Schema({
  ...identity, topic: text, revision: { type: Number, required: true },
  value: { type: String, default: null }, sourceTaskId: text, approvedBy: text,
}, { timestamps: true });
memory.index({ organizationId: 1, agentId: 1, topic: 1, revision: -1 }, { unique: true });
export const Memory = model("BillieMemoryRevision", memory);

// A deleted chat must not erase the audit trail of a prior decision. No messages or CSV content.
const review = new Schema({
  ...identity, taskId: text, tool: text, decision: { ...text, enum: ["approve", "reject"] },
  memberId: text, decidedAt: { type: Date, required: true, expires: 90 * 86400 },
});
review.index({ organizationId: 1, taskId: 1 }, { unique: true });
export const Review = model("BillieReview", review);
