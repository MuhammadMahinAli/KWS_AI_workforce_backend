import type { Router } from "express";
import { z } from "zod";
import { endpoint, owners } from "../http";
import { replyStream } from "../streams";
import {
  createThread, decision, editThread, historyView, searchThreads, sendMessage, taskView, threadView,
} from "./contracts";
import { approvals, decide, edit, history, list, remove, send, start } from "./service";

import { actionCenter, actionCenterView, dashboard, dashboardView } from "./dashboard";
import { getStrategy, strategyView } from "./strategy";
import {
  authorizeCampaignDraft, campaignDraftView, checkCampaignDraft, createCampaignDraft, editCampaignDraft,
} from "./campaign-contract";
import { cancelFollowUp, confirmFollowUp, draftFollowUp, followUpInput, followUpView,
  listFollowUps, scheduleFollowUp } from "./follow-up";
import { approveDraft, createDraft, editDraft, getDraft, launchDraft, listDrafts, reviewDraft } from "./campaign";

const threads = "/billie/conversations";
const thread = threads + "/:id";

export function registerBillie(router: Router) {
  endpoint(router, {
    method: "get", path: "/billie/dashboard", name: "billieDashboard", response: dashboardView,
  }, owners, ({ org }) => dashboard(org));
  endpoint(router, {
    method: "get", path: "/billie/action-center", name: "billieActionCenter", response: actionCenterView,
  }, owners, ({ org }) => actionCenter(org));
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
  registerCampaignDrafts(router);
  registerFollowUps(router);
  endpoint(router, {
    method: "get", path: "/billie/approvals", name: "pendingBillieApprovals", response: z.array(taskView),
  }, owners, ({ who }) => approvals(who));
  endpoint(router, {
    method: "post", path: "/billie/tasks/:id/decision", name: "decideBillieTask", body: decision, response: taskView,
  }, owners, ({ who, id, body }) => decide(who, id, body));
}

function registerCampaignDrafts(router: Router) {
  const path = "/billie/campaign-drafts";
  const draft = path + "/:id";
  endpoint(router, {
    method: "post", path, name: "createBillieCampaignDraft", status: 201,
    body: createCampaignDraft, response: campaignDraftView,
  }, owners, ({ org, body }) => createDraft(org, body));
  endpoint(router, {
    method: "get", path, name: "listBillieCampaignDrafts", response: z.array(campaignDraftView),
  }, owners, ({ org }) => listDrafts(org));
  endpoint(router, {
    method: "get", path: draft, name: "getBillieCampaignDraft", response: campaignDraftView,
  }, owners, ({ org, id }) => getDraft(org, id));
  endpoint(router, {
    method: "patch", path: draft, name: "editBillieCampaignDraft",
    body: editCampaignDraft, response: campaignDraftView,
  }, owners, ({ org, id, body }) => editDraft(org, id, body));
  endpoint(router, {
    method: "post", path: draft + "/review", name: "reviewBillieCampaignDraft",
    body: checkCampaignDraft, response: campaignDraftView,
  }, owners, ({ org, id, body }) => reviewDraft(org, id, body.revision));
  endpoint(router, {
    method: "post", path: draft + "/approve", name: "approveBillieCampaignDraft",
    body: authorizeCampaignDraft, response: campaignDraftView,
  }, owners, ({ who, id, body }) => approveDraft(who, id, body.reviewId));
  endpoint(router, {
    method: "post", path: draft + "/launch", name: "launchBillieCampaignDraft",
    body: authorizeCampaignDraft, response: campaignDraftView,
  }, owners, ({ who, id, body }) => launchDraft(who, id, body.reviewId));
}

function registerFollowUps(router: Router) {
  const path = "/billie/follow-ups";
  endpoint(router, {
    method: "post", path, name: "draftBillieFollowUp", status: 201, body: followUpInput, response: followUpView,
  }, owners, ({ org, body }) => draftFollowUp(org, body));
  endpoint(router, {
    method: "get", path, name: "listBillieFollowUps", response: z.array(followUpView),
  }, owners, ({ org }) => listFollowUps(org));
  endpoint(router, {
    method: "post", path: path + "/:id/approve", name: "scheduleBillieFollowUp",
    body: confirmFollowUp, response: followUpView,
  }, owners, ({ who, id, body }) => scheduleFollowUp(who, id, body.evidenceRef));
  endpoint(router, {
    method: "post", path: path + "/:id/cancel", name: "cancelBillieFollowUp", response: followUpView,
  }, owners, ({ who, id }) => cancelFollowUp(who, id));
}
