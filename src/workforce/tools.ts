import { Router } from "express";
import { model, Schema } from "mongoose";
import { z } from "zod";
import { resolveAgent, tools } from "./agents";
import { BookingService, bookingSchema } from "./booking";
import type { Conversations } from "./conversations";
import { ApiError } from "./errors";
import { endpoint, operators, staff } from "./http";
import { callbackSchema, SalesService } from "./sales";
import { appointmentResponse, jobResponse, leadResponse, slotResponse } from "./sales-api";

const Request = model("HumanHandoff", new Schema({
  _id: { type: String, required: true },
  organizationId: { type: String, required: true, index: true },
  createdAt: { type: Date, default: Date.now, expires: 30 * 86400 },
}));

// Each invocation is a staff-authorized request. No model response can call this dispatcher.
const input = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("check_availability") }),
  z.strictObject({ tool: z.literal("human_handoff") }),
  z.strictObject({ tool: z.literal("record_opt_out"), leadId: z.uuid() }),
  bookingSchema.extend({ tool: z.literal("book_demo"), confirmed: z.literal(true) }),
  callbackSchema.extend({ tool: z.literal("request_callback"), confirmed: z.literal(true) }),
]);
const handoff = z.object({ conversationId: z.uuid(), status: z.literal("requested") });

export function registerTools(router: Router, conversations: Conversations) {
  const sales = new SalesService();
  const calendar = new BookingService();
  endpoint(router, {
    method: "get", path: "/templates", name: "listTemplates",
    response: z.array(z.object({ name: z.string(), instructions: z.string(), tools: z.array(z.enum(tools)) })),
  }, staff, async () => [{
    name: "Sales enquiry assistant",
    instructions: [
      "Identify yourself as an AI assistant. Use only approved sources for services and pricing.",
      "Ask what the business needs. Address objections with supported facts and offer a demo or human help.",
      "Never claim an appointment or callback is confirmed. Respect a refusal and stop the pitch immediately.",
    ].join(" "),
    tools: [...tools],
  }, {
    name: "Billie",
    instructions: [
      "Identify yourself as Billie, an AI business solution consultant representing KWS Technology.",
      "Ask permission to continue. Learn about the existing workflow before recommending an approved solution.",
      "Ask about possible problems without assuming them. Respect refusal and offer a human when unsure.",
      "Use approved facts only. Confirm next steps only after a verified result.",
    ].join(" "),
    tools: ["check_availability", "book_demo", "request_callback", "record_opt_out", "human_handoff"],
  }]);
  endpoint(router, {
    method: "get", path: "/handoffs", name: "listHandoffs", response: z.array(handoff),
  }, operators, async ({ org }) => {
    const rows = await Request.find({ organizationId: org }).sort({ createdAt: -1 }).limit(100).lean();
    return rows.map(row => ({ conversationId: row._id, status: "requested" }));
  });
  endpoint(router, {
    method: "post", path: "/conversations/:id/tools", name: "executeApprovedTool", body: input,
    response: z.union([z.array(slotResponse), handoff, leadResponse, appointmentResponse, jobResponse]),
  }, operators, async ({ who, org, id, body }) => {
    const session = await conversations.get(who, id);
    if (session.simulation) throw new ApiError(403, "SIMULATION_ONLY", "Rehearsals cannot authorize tools");
    const agent = await resolveAgent(org, session.agentId, session.version);
    if (!agent.tools.includes(body.tool)) throw new ApiError(403, "TOOL_DISABLED", "Tool disabled for this release");
    if (session.status !== "open" && body.tool !== "record_opt_out") {
      throw new ApiError(409, "CONVERSATION_CLOSED", "Conversation closed");
    }
    switch (body.tool) {
      case "check_availability":
        return calendar.availability(org);
      case "human_handoff":
        await Request.updateOne({ _id: id, organizationId: org }, { $setOnInsert: { organizationId: org } }, { upsert: true });
        return { conversationId: id, status: "requested" };
      case "record_opt_out":
        return sales.recordConsent(org, body.leadId, {
          channel: "voice", kind: "opt_out", evidenceRef: id,
        });
      case "book_demo":
        await sales.getLead(org, body.leadId);
        return calendar.book(org, { slotId: body.slotId, leadId: body.leadId, key: body.key });
      case "request_callback": {
        const { campaignId, leadId, scheduledAt, key } = body;
        const campaign = await sales.getCampaign(org, campaignId);
        if (campaign.agentId !== session.agentId) throw new ApiError(403, "AGENT_MISMATCH", "Campaign agent mismatch");
        return sales.scheduleCallback(org, { campaignId, leadId, scheduledAt, key });
      }
    }
  });
}
