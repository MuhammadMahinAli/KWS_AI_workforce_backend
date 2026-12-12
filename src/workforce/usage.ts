import { model, Schema } from "mongoose";
import { z } from "zod";
import { ApiError } from "./errors";

const caps = { chatRequests: 1000, knowledgeWrites: 100, voiceTickets: 50 } as const;
type Metric = keyof typeof caps;
const DailyUsage = model("DailyUsage", new Schema({
  _id: { type: String, required: true },
  organizationId: { type: String, required: true },
  chatRequests: { type: Number, default: 0 },
  knowledgeWrites: { type: Number, default: 0 },
  voiceTickets: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now, expires: 90 * 86400 },
}));
const day = () => new Date().toISOString().slice(0,10);

export async function reserve(organizationId: string, metric: Metric) {
  const key = { organizationId, _id: organizationId + ":" + day() };
  // Admission attempts, including failures, count against the daily ceiling.
  try {
    const accepted = await DailyUsage.updateOne({ ...key, [metric]: { $lt: caps[metric] } },
      { $inc: { [metric]: 1 } }, { upsert: true });
    if (accepted.modifiedCount || accepted.upsertedCount) return;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === 11000)) throw error;
    // Simultaneous first writes may both try to initialize the daily row.
    const result = await DailyUsage.updateOne({ ...key, [metric]: { $lt: caps[metric] } },
      { $inc: { [metric]: 1 } });
    if (result.modifiedCount) return;
  }
  throw new ApiError(429, "QUOTA_EXCEEDED", "Daily organization limit reached");
}

const counts = z.object({ chatRequests: z.int(), knowledgeWrites: z.int(), voiceTickets: z.int() });
export const usageView = z.object({ day: z.string(), counts, limits: counts });
export async function usage(organizationId: string) {
  const date = day();
  const doc = await DailyUsage.findOne({ organizationId, _id: organizationId + ":" + date }).lean();
  return {
    day: date, limits: caps,
    counts: { chatRequests: doc?.chatRequests ?? 0, knowledgeWrites: doc?.knowledgeWrites ?? 0,
      voiceTickets: doc?.voiceTickets ?? 0 },
  };
}
