import type { Router } from "express";
import { z } from "zod";
import { endpoint, owners } from "../http";
import { replyStream } from "../streams";
import {
  createThread, decision, editThread, historyView, searchThreads, sendMessage, taskView, threadView,
} from "./contracts";
import { approvals, decide, edit, history, list, remove, send, start } from "./service";

import { getStrategy, strategyView } from "./strategy";

const threads = "/billie/conversations";
const thread = threads + "/:id";

export function registerBillie(router: Router) {
  endpoint(router, {
    method: "post", path: threads, name: "createBillieConversation", status: 201,
    body: createThread, response: threadView,
  }, owners, ({ who, body }) => start(who, body));
  endpoint(router, {
    method: "get", path: threads, name: "listBillieConversations", response: z.array(threadView),
  }, owners, ({ who }) => list(who));
  endpoint(router, {
    method: "post", path: threads + "/search", name: "searchBillieConversations",
    body: searchThreads, response: z.array(threadView),
  }, owners, ({ who, body }) => list(who, body.query, body.archived));
  endpoint(router, {
    method: "get", path: thread, name: "billieHistory", response: historyView,
  }, owners, ({ who, id }) => history(who, id));
  endpoint(router, {
    method: "patch", path: thread, name: "editBillieConversation", body: editThread, response: threadView,
  }, owners, ({ who, id, body }) => edit(who, id, body));
  endpoint(router, {
    method: "delete", path: thread, name: "deleteBillieConversation", response: z.object({ deleted: z.literal(true) }),
  }, owners, ({ who, id }) => remove(who, id));
  endpoint(router, {
    method: "post", path: thread + "/messages", name: "sendBillieMessage", body: sendMessage, response: taskView,
  }, owners, ({ who, id, body }) => send(who, id, body));
  endpoint(router, {
    method: "post", path: thread + "/stream", name: "streamBillieMessage", body: sendMessage, stream: true,
  }, owners, ({ who, id, body, res }) => replyStream(res, id, (signal, delta) => send(who, id, body, signal, delta)));
  endpoint(router, {
    method: "get", path: "/billie/strategies/:id", name: "getBillieStrategy", response: strategyView,
  }, owners, ({ org, id }) => getStrategy(org, id));
  endpoint(router, {
    method: "get", path: "/billie/approvals", name: "pendingBillieApprovals", response: z.array(taskView),
  }, owners, ({ who }) => approvals(who));
  endpoint(router, {
    method: "post", path: "/billie/tasks/:id/decision", name: "decideBillieTask", body: decision, response: taskView,
  }, owners, ({ who, id, body }) => decide(who, id, body));
}
