import { Router } from "express";
import { z } from "zod";
import { missing, resolveAgent } from "./agents";
import { ChatService } from "./chat";
import { Conversations, conversationView, transcriptView, createConversationSchema, chatMessageSchema } from "./conversations";
import { endpoint, owners, participants, staff } from "./http";
import { roles } from "./identity";
import { chatStream, statusStream } from "./streams";
import { reserve, usage, usageView } from "./usage";

export function registerChat(router: Router, chat: ChatService, conversations: Conversations) {
  endpoint(router, {
    name: "approveKnowledge", method: "post", path: "/knowledge/documents",
    body: z.strictObject({ agentId: z.uuid(), source: z.string().trim().min(1).max(160),
      text: z.string().trim().min(1).max(8000) }),
    response: z.object({ id: z.uuid(), version: z.int() }),
  }, owners, async ({ org, body: { agentId, ...doc } }) => {
    await resolveAgent(org, agentId);
    await reserve(org, "knowledgeWrites");
    return chat.putDocument({ organizationId: org, agentId }, doc);
  });
  endpoint(router, {
    name: "revokeKnowledge", method: "post", path: "/knowledge/documents/:id/revoke",
    body: z.strictObject({ agentId: z.uuid() }), response: z.object({ revoked: z.boolean() }),
  }, owners, async ({ org, id, body }) => {
    if (!await chat.revokeDocument({ organizationId: org, agentId: body.agentId }, id)) return missing();
    return { revoked: true };
  });
  endpoint(router, {
    name: "createConversation", method: "post", path: "/conversations", status: 201,
    body: createConversationSchema, response: conversationView,
  }, participants, ({ who, body }) => conversations.create(who, body));
  endpoint(router, {
    name: "listConversations", method: "get", path: "/conversations", response: z.array(transcriptView),
  }, staff, ({ who }) => conversations.list(who));
  endpoint(router, {
    name: "getConversation", method: "get", path: "/conversations/:id", response: transcriptView,
  }, roles, ({ who, id }) => conversations.get(who, id));
  endpoint(router, {
    name: "closeConversation", method: "post", path: "/conversations/:id/close", response: transcriptView,
  }, participants, ({ who, id }) => conversations.finish(who, id));
  endpoint(router, {
    name: "streamChat", method: "post", path: "/conversations/:id/messages", stream: true, body: chatMessageSchema,
  }, participants, async ({ org, who, id, res, body }) => {
    await conversations.get(who, id);
    await reserve(org, "chatRequests");
    await chatStream(res, id, signal => conversations.stream(who, id, body, signal));
  });
  endpoint(router, {
    name: "conversationEvents", method: "get", path: "/conversations/:id/events", stream: true,
  }, roles, ({ who, id, res }) => statusStream(res, who, async () => {
    const { status, messages } = await conversations.get(who, id);
    return { id, status, messageCount: messages.length };
  }));
  endpoint(router, {
    name: "dailyUsage", method: "get", path: "/usage", response: usageView,
  }, staff, ({ org }) => usage(org));
}
