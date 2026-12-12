import { z } from "zod";
import { upcomingSyntheticAppointments } from "../booking/synthetic";
import { appointmentResponse } from "../sales-api";
import { Attempt, attemptView, listAttempts } from "../sales/attempts";
import { Campaign, Job, Lead } from "../sales/models";
import { usage, usageView } from "../usage";
import { Draft } from "./campaign";
import { FollowUp } from "./follow-up";
import { Task } from "./models";

const count = z.int().nonnegative();
const item = z.strictObject({ id: z.uuid(), at: z.iso.datetime() });
export const actionCenterView = z.strictObject({
  total: count,
  taskReviews: z.array(item.extend({ conversationId: z.uuid(), tool: z.string() })).max(10),
  campaignReviews: z.array(item.extend({ stage: z.enum(["review", "launch"]) })).max(10),
  followUpReviews: z.array(item.extend({ scheduledAt: z.iso.datetime() })).max(10),
});
export const dashboardView = z.strictObject({
  asOf: z.iso.datetime(),
  utcDay: z.iso.date(),
  mode: z.literal("simulation"),
  attempts: z.strictObject({ started: count, completed: count, failed: count, cancelled: count, expired: count, settledCents: count }),
  queue: z.strictObject({ due: count, reserved: count }),
  campaigns: z.strictObject({ active: count, paused: count }),
  prospects: z.strictObject({ research: count, qualified: count }),
  usage: usageView,
  recentAttempts: z.array(attemptView).max(5),
  upcomingAppointments: z.array(appointmentResponse).max(5),
  actions: actionCenterView,
});

const cap = 10;
const timeout = 2000;

export async function actionCenter(organizationId: string, now = new Date()) {
  const tasks = { organizationId, status: "awaiting_approval" as const };
  const campaigns = { organizationId, stage: { $in: ["review", "launch"] as const } };
  const followUps = { organizationId, status: "awaiting_approval" as const, scheduledAt: { $gt: now } };

  const [taskRows, campaignRows, followUpRows, taskCount, campaignCount, followUpCount] = await Promise.all([
    Task.find(tasks).select("_id conversationId card.tool updatedAt").sort({ updatedAt: -1 }).limit(cap).maxTimeMS(timeout).lean(),
    Draft.find(campaigns).select("_id stage updatedAt").sort({ updatedAt: -1 }).limit(cap).maxTimeMS(timeout).lean(),
    FollowUp.find(followUps).select("_id updatedAt scheduledAt").sort({ scheduledAt: 1 }).limit(cap).maxTimeMS(timeout).lean(),
    Task.countDocuments(tasks).maxTimeMS(timeout),
    Draft.countDocuments(campaigns).maxTimeMS(timeout),
    FollowUp.countDocuments(followUps).maxTimeMS(timeout),
  ]);
  const identity = (row: { _id: string; updatedAt: Date }) => ({ id: row._id, at: row.updatedAt.toISOString() });
  return actionCenterView.parse({
    total: taskCount + campaignCount + followUpCount,
    taskReviews: taskRows.map(row => ({ ...identity(row), conversationId: row.conversationId, tool: row.card.tool })),
    campaignReviews: campaignRows.map(row => ({ ...identity(row), stage: row.stage })),
    followUpReviews: followUpRows.map(row => ({ ...identity(row), scheduledAt: row.scheduledAt.toISOString() })),
  });
}

async function dayAttempts(organizationId: string, now: Date) {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  const at = { $gte: day, $lte: now };
  const match = { organizationId, expiresAt: { $gt: now } };
  const [started, outcomes] = await Promise.all([
    Attempt.countDocuments({ ...match, startedAt: at }).maxTimeMS(timeout),
    Attempt.aggregate<{ _id: string; count: number; settledCents: number }>([
      { $match: { ...match, endedAt: at } },
      { $group: { _id: "$status", count: { $sum: 1 }, settledCents: { $sum: "$settledCents" } } },
    ]).option({ maxTimeMS: timeout }),
  ]);
  const counts = new Map(outcomes.map(outcome => [outcome._id, outcome.count]));
  return {
    started,
    completed: counts.get("completed") ?? 0,
    failed: counts.get("failed") ?? 0,
    cancelled: counts.get("cancelled") ?? 0,
    expired: counts.get("expired") ?? 0,
    settledCents: outcomes.reduce((sum, outcome) => sum + outcome.settledCents, 0),
  };
}

export async function dashboard(organizationId: string) {
  const now = new Date();
  const [attempts, actions, recent, upcomingAppointments, accountUsage, active, paused, due, reserved, research, qualified] =
    await Promise.all([
      dayAttempts(organizationId, now),
      actionCenter(organizationId, now),
      listAttempts(organizationId, { limit: "5" }),
      upcomingSyntheticAppointments(organizationId, now),
      usage(organizationId),
      Campaign.countDocuments({ organizationId, status: "active" }).maxTimeMS(timeout),
      Campaign.countDocuments({ organizationId, status: "paused" }).maxTimeMS(timeout),
      Job.countDocuments({ organizationId, status: "queued", scheduledAt: { $lte: now } }).maxTimeMS(timeout),
      Job.countDocuments({ organizationId, status: "reserved" }).maxTimeMS(timeout),
      Lead.countDocuments({ organizationId, stage: "research" }).maxTimeMS(timeout),
      Lead.countDocuments({ organizationId, stage: "qualified" }).maxTimeMS(timeout),
    ]);
  return dashboardView.parse({
    asOf: now.toISOString(), utcDay: now.toISOString().slice(0, 10), mode: "simulation",
    attempts, actions, usage: accountUsage, recentAttempts: recent.items, upcomingAppointments,
    campaigns: { active, paused }, queue: { due, reserved }, prospects: { research, qualified },
  });
}
