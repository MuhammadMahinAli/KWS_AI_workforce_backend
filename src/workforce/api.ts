import { registerBillie } from "./billie/api";
import { inboundSchema, simulateInbound } from "./inbound";
import { transcriptView } from "./conversations";
import { registerTools } from "./tools";
import { discoverSynthetic } from "./sales/simulation";
import { registerSales, leadResponse } from "./sales-api";
import { registerChat } from "./chat-api";
import { WorkforceRuntime } from "./runtime";
import { reserve } from "./usage";
import { json, Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { agentView, draftSchema, listAgents, publish, resolveAgent, saveAgent } from "./agents";
import { createWebhookRouter, provisionWebhook, webhookEventSchema } from "./webhooks";
import { getSpecification, registerContract } from "./contract";
import { ApiError } from "./errors";
import { apiErrors, endpoint, owners, operators, staff, participants } from "./http";
import { issueCredential, revokeCredential } from "./identity";

const credential = z.object({ memberId: z.uuid(), token: z.string(), expiresAt: z.iso.datetime() });

export function createWorkforceRouter(runtime = new WorkforceRuntime()) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  router.use(rateLimit({
    windowMs: 60_000, limit: 100, standardHeaders: true, legacyHeaders: false,
    handler: (_req, _res, next) => next(new ApiError(429, "RATE_LIMITED", "Try again later")),
  }));
  router.use("/webhooks", createWebhookRouter());
  registerContract({
    method: "post", path: "/webhooks/:provider/:integrationId", name: "ingestSignedEvent", signed: true,
    body: webhookEventSchema, response: z.object({ accepted: z.literal(true), duplicate: z.boolean() }),
  });
  router.use(json({ limit: "48kb", inflate: false }));
  // Registration finishes before the first request. Serialize the static contract once per router.
  let specification: string | undefined;
  router.get("/openapi.json", (_req, res) => {
    specification ??= JSON.stringify(getSpecification());
    res.type("application/json").send(specification);
  });

  endpoint(router, {
    method: "post", path: "/integrations/webhooks", name: "provisionWebhook", status: 201,
    body: z.strictObject({ provider: z.literal("mock") }),
    response: z.object({ integrationId: z.uuid(), secret: z.string() }),
  }, owners, ({ org, body }) => provisionWebhook(org, body.provider));
  endpoint(router, {
    method: "post", path: "/members", name: "issueMember", status: 201, response: credential,
    body: z.strictObject({ role: z.enum(["owner", "operator", "viewer"]) }),
  }, owners, ({ who, body }) => issueCredential(who, body.role));
  endpoint(router, {
    method: "delete", path: "/members/:id", name: "revokeMember", response: z.object({ revoked: z.boolean() }),
  }, owners, ({ who, id }) => revokeCredential(who, id));
  endpoint(router, {
    method: "post", path: "/visitor-sessions", name: "createVisitorSession", status: 201,
    body: z.strictObject({ agentId: z.uuid() }), response: credential,
  }, operators, async ({ who, org, body }) => {
    await resolveAgent(org, body.agentId);
    return issueCredential(who, "visitor", body.agentId);
  });
  endpoint(router, {
    method: "get", path: "/agents", name: "listAgents", response: z.array(agentView),
  }, staff, ({ org }) => listAgents(org));
  endpoint(router, {
    method: "post", path: "/agents", name: "createAgent", body: draftSchema, response: agentView, status: 201,
  }, owners, ({ org, body }) => saveAgent(org, body));
  endpoint(router, {
    method: "patch", path: "/agents/:id", name: "replaceDraft", body: draftSchema, response: agentView,
  }, owners, ({ org, id, body }) => saveAgent(org, body, id));
  endpoint(router, {
    method: "post", path: "/agents/:id/publish", name: "publishAgent", response: agentView,
  }, owners, ({ org, id }) => publish(org, id));

  registerChat(router, runtime.chat, runtime.conversations);
  endpoint(router, {
    name: "issueVoiceSession", method: "post", path: "/voice/sessions", status: 201,
    body: z.strictObject({ conversationId: z.uuid() }),
    response: z.object({ ticket: z.string(), expiresAt: z.iso.datetime() }),
  }, participants, async ({ org, who, body }) => {
    await runtime.conversations.get(who, body.conversationId);
    await reserve(org, "voiceTickets");
    return runtime.sessions.issue(who, body.conversationId);
  });
  endpoint(router, {
    name: "simulateInbound", method: "post", path: "/voice/simulations/inbound",
    body: inboundSchema, response: transcriptView,
  }, operators, ({ org, body }) => simulateInbound(org, body));
  registerSales(router);
  registerTools(router, runtime.conversations);
  registerBillie(router);
  endpoint(router, {
    method: "post", path: "/research/import", name: "discoverSynthetic",
    body: z.strictObject({ source: z.literal("synthetic") }), response: z.array(leadResponse),
  }, owners, ({ org }) => discoverSynthetic(org));

  router.use((_req, _res, next) => next(new ApiError(404, "NOT_FOUND", "Resource not found")));
  router.use(apiErrors);
  return router;
}
