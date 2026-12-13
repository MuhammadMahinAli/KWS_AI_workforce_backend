import { resolveAgent } from "../agents";
import { BookingService } from "../booking";
import { ChatService, knowledgeDocument, OfflineChatAdapter } from "../chat";
import type { Principal } from "../identity";
import { SalesService } from "../sales";
import { discoveryCard, previewDiscovery, readResearchBatch, targeting } from "../sales/discovery";
import { reportAttempt } from "../sales/attempt-report";
import { listAttempts } from "../sales/attempts";
import { z } from "zod";
import { reserve, usage } from "../usage";
import { card, memoryValue, topicSchema, type Plan, type sendMessage } from "./contracts";
import { extractKnowledgeAttachment } from "./extract";
import { previewImport } from "./import";
import { Memory, Task } from "./models";
import { draftStrategy } from "./strategy";
import { recentVoice } from "../conversations";

const calendar = new BookingService();
const sales = new SalesService();
// Founder instructions and private memory must never be forwarded to a public agent or hosted model.
const knowledge = new ChatService(new OfflineChatAdapter());

type Context = {
  who: Principal; agentId: string; version: number; conversationId: string;
  message: string; attachment?: z.infer<typeof sendMessage>["attachment"]; signal: AbortSignal;
  delta: (text: string) => Promise<void>;
};
const clarify = (reply: string): Plan => ({ status: "needs_information", reply, card: { tool: "clarify" } });

async function memory(input: Context, key: string, proposed?: string | null): Promise<Plan> {
  const topic = topicSchema.parse(key.normalize("NFKC").toLowerCase().replace(/\s+/g, " "));
  const prior = await Memory.findOne({ organizationId: input.who.organizationId, agentId: input.agentId, topic })
    .sort({ revision: -1 }).lean();
  const revision = prior?.revision ?? 0;
  const value = prior?.value ?? null;
  if (proposed === undefined) return {
    status: "completed", card: { tool: "recall_memory", topic, revision, value },
    reply: value ?? "There is no active approved memory for this topic.",
  };
  if (proposed === null && value === null) return clarify("There is no active memory to disable.");
  return {
    status: "awaiting_approval",
    reply: "Review this proposed private memory change. It will not change published answers or permissions.",
    card: { tool: "propose_memory", topic, proposed, previous: value, baseRevision: revision },
  };
}

async function proposeKnowledge({ who, agentId }: Context, source: string, text: string,
  origin?: Awaited<ReturnType<typeof extractKnowledgeAttachment>>["origin"]): Promise<Plan> {
  const parsed = knowledgeDocument.safeParse({ source, text });
  if (!parsed.success) return clarify("Provide a source title and the exact content to review.");
  const organizationId = who.organizationId;
  const current = await knowledge.sourceRevision({ organizationId, agentId }, parsed.data.source);
  if (current && !current.compatible) return clarify("The source uses another embedding provider. Choose a new source title.");
  await reserve(organizationId, "knowledgeWrites");
  return {
    status: "awaiting_approval",
    card: {
      tool: "propose_knowledge", agentId, visibility: "agent_answers", mode: "offline",
      document: parsed.data, origin, current,
    },
    reply: "Review this exact text before publishing it as a source for the selected agent’s offline answers.",
  };
}

async function latestDiscovery({ who, agentId, conversationId }: Context) {
  const prior = await Task.findOne({
    organizationId: who.organizationId, agentId, conversationId,
    "card.tool": "discover_businesses", decision: "approve", status: "completed",
  }).select("card").sort({ sequence: -1 }).lean();
  if (!prior) return null;
  const leadIds = discoveryCard.parse(prior.card).prospectIds;
  return leadIds?.length ? { discoveryTaskId: prior._id, leadIds } : null;
}

// Only a whole founder instruction selects an operation. No model, attachment or stored text enters this parser.
const tools: {
  match: RegExp;
  prepare: (input: Context, parts: RegExpExecArray) => Promise<Plan>;
}[] = [
  {
    match: /^(?:research these businesses|show (?:the )?research)[.!?]?$/i,
    async prepare(input) {
      const source = await latestDiscovery(input);
      if (!source) return clarify("Approve a discovery preview in this chat first.");
      const reports = await readResearchBatch(input.who.organizationId, source.leadIds);
      return {
        status: "completed", card: { tool: "research_businesses", reports },
        reply: "Here is the saved evidence for your latest approved fictional leads. Validate possible impacts with the business.",
      };
    },
  },
  {
    match: /^(?:prepare|draft) (?:a |the )?(?:campaign strategy|call strategies)[.!?]?$/i,
    async prepare(input) {
      const source = await latestDiscovery(input);
      if (!source) return clarify("Approve a discovery preview in this chat first.");
      const draft = await draftStrategy(input.who.organizationId, {
        ...source, agentId: input.agentId, agentVersion: input.version,
      });
      if (!draft) return clarify("All prospects in that discovery have opted out.");
      return {
        status: "awaiting_approval", card: { tool: "prepare_strategy", draft },
        reply: "Review the possible business issues and proposed questions. This approval saves a strategy for planning.",
      };
    },
  },
  {
    match: /^(?:find|discover) (\d{1,3}) (.{2,64}?) in (.{2,64}?)[.?!]?$/i,
    async prepare({ who }, match) {
      const parsed = targeting.safeParse({ limit: Number(match[1]), industry: match[2], location: match[3] });
      if (!parsed.success) return clarify("Choose 1 to 50 businesses, an industry and a location.");
      return previewDiscovery(who.organizationId, parsed.data);
    },
  },
  {
    match: /^(?:propose public knowledge|teach billie)\s+([^:\n]{1,160})\s*:\s*([\s\S]+)$/i,
    prepare: (input, parts) => proposeKnowledge(input, parts[1], parts[2]),
  },
  {
    match: /^(?:remember|update memory)\s+([^:\n]{1,80}?)\s*:\s*([\s\S]+)$/i,
    prepare: (input, match) => memory(input, match[1], memoryValue.parse(match[2])),
  },
  {
    match: /^(?:recall|what do you remember about|show memory for)\s+(.{1,80}?)\??$/i,
    prepare: (input, match) => memory(input, match[1]),
  },
  {
    match: /^(?:forget|disable memory for)\s+(.{1,80})$/i,
    prepare: (input, match) => memory(input, match[1], null),
  },
  {
    match: /^(?:show|check|retrieve)(?: me)?(?: my| our| today's)? usage(?: and costs?)?[?.!]?$/i,
    async prepare({ who }) {
      const data = await usage(who.organizationId);
      return { status: "completed", reply: "Here are today's UTC usage counters. Provider invoices are unavailable.",
        card: { tool: "usage", usage: data } };
    },
  },
  {
    match: /^(?:show|list|find|search)(?: me)?(?: my| our)? prospects(?: (?:named|matching|for) (.{1,80}))?$/i,
    async prepare({ who }, match) {
      const prospects = (await sales.listLeads(who.organizationId, match[1])).slice(0, 20);
      return { status: "completed", reply: "Showing up to 20 matching prospects from your records.",
        card: { tool: "search_prospects", prospects } };
    },
  },
  {
    match: /^(?:show|list|check)(?: me)?(?: my| our)? (?:campaigns|campaign status)[?.!]?$/i,
    async prepare({ who }) {
      const campaigns = (await sales.listCampaigns(who.organizationId)).slice(0, 20);
      return { status: "completed", reply: "Here are your latest campaigns. Spending is simulated.",
        card: { tool: "campaign_status", campaigns } };
    },
  },
  {
    match: /^(?:show|list|check)(?: me)?(?: the)? (?:calendar availability|demo slots|availability)[?.!]?$/i,
    async prepare({ who }) {
      const slots = (await calendar.availability(who.organizationId)).slice(0, 20);
      return { status: "completed", reply: "These are simulated openings. No appointment has been booked.",
        card: { tool: "availability", slots } };
    },
  },
  {
    match: /^learn from this call[.!?]?$/i,
    async prepare({ who, conversationId, agentId }) {
      const prior = await Task.findOne({
        organizationId: who.organizationId, agentId, conversationId, "card.tool": "analyze_call",
      }).select("card").sort({ sequence: -1 }).lean();
      const analysis = prior && card.parse(prior.card);
      if (!analysis || analysis.tool !== "analyze_call") return clarify("Open a call report in this chat first.");
      const report = await reportAttempt(who, analysis.report.attempt.id);
      if (report.transcriptStatus !== "available" || report.attempt.agentId !== agentId) {
        return clarify("Choose a call report for this agent that still has transcript evidence.");
      }
      return {
        status: "completed",
        card: {
          tool: "suggest_learning", report, publicationRequired: true,
          proposedChange: "Check the question and answer against the current service documentation. " +
            "If a fact needs clarification, draft the exact approved wording with its source for owner review.",
        },
        reply: "I saved a review suggestion based on these transcript excerpts. Use Propose public knowledge to submit verified wording.",
      };
    },
  },
  {
    match: /^(?:analy[sz]e (?:call )?([a-f0-9-]{36})|show (?:my |the )?latest call report)[.!?]?$/i,
    async prepare({ who }, match) {
      const id = match[1] ? z.uuid().parse(match[1])
        : (await listAttempts(who.organizationId, { limit: "1" })).items[0]?.id;
      if (!id) return clarify("There are no recorded call attempts yet.");
      const report = await reportAttempt(who, id);
      return {
        status: "completed", card: { tool: "analyze_call", report },
        reply: "Here is the recorded simulation outcome and the available transcript evidence.",
      };
    },
  },
  {
    match: /^(?:show|list)(?: me)?(?: my| our)? (?:recent calls|call history)[?.!]?$/i,
    async prepare({ who }) {
      return { status: "completed", reply: "These are recent voice sessions, including rehearsals.",
        card: { tool: "call_history", calls: await recentVoice(who) } };
    },
  },
  {
    match: /^(?:search knowledge(?: for)?|ask)\s+(.+)$/i,
    async prepare({ who, agentId, version, conversationId, signal, delta }, match) {
      const organizationId = who.organizationId;
      const agent = await resolveAgent(organizationId, agentId, version);
      const recent = await Task.find({ organizationId, agentId, conversationId, "card.tool": "search_knowledge" })
        .sort({ sequence: -1 }).select("message reply").limit(4).lean();
      const history = recent.reverse().flatMap(task => [
        { role: "user" as const, text: task.message }, { role: "assistant" as const, text: task.reply },
      ]);
      let reply = "";
      for await (const chunk of knowledge.stream({ organizationId, agentId }, {
        message: match[1], signal, history, instructions: agent.instructions,
      })) {
        reply += chunk;
        await delta(chunk);
      }
      return { reply, status: "completed", card: { tool: "search_knowledge" } };
    },
  },
];

export async function plan(input: Context): Promise<Plan> {
  const command = input.message.replace(/^(?:hey )?billie[, ]+\s*/i, "").replace(/^please\s+/i, "");
  const attachment = input.attachment;
  if (/^import (?:this |my )?(?:csv|prospects)[.!?]?$/i.test(command)) {
    return attachment && "text" in attachment ? previewImport(input.who.organizationId, attachment)
      : clarify("Attach a CSV with businessName and phone columns to preview prospects.");
  }
  const includeFile = /^(?:teach billie from this file|propose public knowledge from this file)\s*:\s*([^\n]{1,160})$/i.exec(command);
  if (includeFile) {
    if (!attachment || !("contentBase64" in attachment)) {
      return clarify("Attach a TXT, DOCX or text-based PDF file and provide a source title after the colon.");
    }
    const { text, origin } = await extractKnowledgeAttachment(attachment.filename, attachment.contentBase64, input.signal);
    return proposeKnowledge(input, includeFile[1], text, origin);
  }
  if (attachment) return clarify("Use Import this CSV for prospects or Teach Billie from this file: Source title for knowledge.");
  for (const tool of tools) {
    const parts = tool.match.exec(command);
    if (parts) return tool.prepare(input, parts);
  }
  return clarify("I’m Billie, the AI consultant for KWS. Try Show prospects, Show campaigns, Check availability, Ask about services, or Remember preferred language: English. No changes were made.");
}
