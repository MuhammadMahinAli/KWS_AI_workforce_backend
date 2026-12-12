import { createHmac, randomBytes, randomUUID } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { model } from "mongoose";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/workforce/errors";
import { createWebhookRouter, provisionWebhook } from "../src/workforce/webhooks";

const app = express();
app.use("/v1/webhooks", createWebhookRouter());
const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof ApiError) {
    res.status(error.status).json({ code: error.code });
    return;
  }
  res.sendStatus(500);
};
app.use(errors);
const inbox = model("WebhookInbox");
const integrations = model("WebhookIntegration");
type Integration = Awaited<ReturnType<typeof provisionWebhook>>;

const event = { eventId: randomUUID(), type: "call.ended", callId: randomUUID() };
const payload = JSON.stringify(event);
function deliver(integration: Integration, body = payload, skew = 0, sent = body) {
  const timestamp = String(Math.floor(Date.now() / 1000) + skew);
  const signature = createHmac("sha256", integration.secret).update(timestamp + "." + body).digest("hex");
  return request(app).post("/v1/webhooks/mock/" + integration.integrationId)
    .set("X-KWS-Timestamp", timestamp)
    .set("X-KWS-Signature", "v1=" + signature)
    .type("json").send(sent);
}

beforeEach(() => vi.stubEnv("WEBHOOK_MASTER_KEY", randomBytes(32).toString("hex")));
afterEach(() => vi.unstubAllEnvs());

describe("signed mock webhook inbox", () => {
  it("verifies the exact signed bytes before accepting allowlisted event metadata", async () => {
    const hook = await provisionWebhook("org-a", "mock");
    const raw = JSON.stringify(event, null, 2);
    await deliver(hook, raw, 0, payload).expect(401);
    await deliver(hook, raw).expect(200, { accepted: true, duplicate: false });
    const row = await inbox.findOne().lean();
    expect(row).toMatchObject({ organizationId: "org-a", integrationId: hook.integrationId, ...event });
    expect(row).not.toHaveProperty("body");
    expect(JSON.stringify(await integrations.find().lean())).not.toContain(hook.secret);
    expect(JSON.stringify(row)).not.toContain(hook.secret);
  });

  it("rejects forged tenant routing and isolates the same event ID across integrations", async () => {
    const left = await provisionWebhook("org-a", "mock");
    const right = await provisionWebhook("org-b", "mock");
    await deliver({ ...right, secret: left.secret }).expect(401);
    await deliver({ ...left, integrationId: randomUUID() }).expect(401);
    await deliver(left, JSON.stringify({ ...event, organizationId: "org-b" })).expect(400);
    await deliver(left).expect(200, { accepted: true, duplicate: false });
    await deliver(right).expect(200, { accepted: true, duplicate: false });
    expect(await inbox.countDocuments({ organizationId: "org-a" })).toBe(1);
    expect(await inbox.countDocuments({ organizationId: "org-b" })).toBe(1);
  });

  it("handles concurrent retries and rejects reuse of the same ID for another payload", async () => {
    const hook = await provisionWebhook("org-a", "mock");
    const deliveries = await Promise.all(Array.from({ length: 5 }, () => deliver(hook).expect(200)));
    expect(deliveries.filter(({ body }) => body.duplicate === false)).toHaveLength(1);
    await deliver(hook, payload, 60).expect(200, { accepted: true, duplicate: true });
    await deliver(hook, JSON.stringify({ ...event, type: "call.started" })).expect(409);
    expect(await inbox.countDocuments()).toBe(1);
  });

  it("requires valid signature headers and fresh signed timestamps", async () => {
    const hook = await provisionWebhook("org-a", "mock");
    await request(app).post("/v1/webhooks/mock/" + hook.integrationId).send(event).expect(401);
    await deliver(hook).set("X-KWS-Signature", "v1=invalid").expect(401);
    await deliver(hook).set("X-KWS-Timestamp", "bad").expect(401);
    await deliver(hook, payload, -600).expect(401);
    await deliver(hook, payload, 600).expect(401);
    expect(await inbox.countDocuments()).toBe(0);
  });

  it("bounds input and rejects untrusted actions, malformed JSON and unknown properties", async () => {
    const hook = await provisionWebhook("org-a", "mock");
    await deliver(hook, "{").expect(400);
    await deliver(hook, JSON.stringify({ ...event, type: "place.call" })).expect(400);
    await deliver(hook, JSON.stringify({ ...event, transcript: "unnecessary" })).expect(400);
    await deliver(hook, " ".repeat(8193)).expect(413);
    await deliver(hook).type("text").expect(415);
    await deliver(hook).set("Content-Encoding", "gzip").expect(415);
    expect(await inbox.countDocuments()).toBe(0);
  });

  it("fails closed without a dedicated signing key and invalidates credentials on rotation", async () => {
    const hook = await provisionWebhook("org-a", "mock");
    vi.stubEnv("WEBHOOK_MASTER_KEY", undefined);
    await expect(provisionWebhook("org-b", "mock")).rejects.toMatchObject({ status: 503 });
    await deliver(hook).expect(503);
    vi.stubEnv("WEBHOOK_MASTER_KEY", randomBytes(32).toString("hex"));
    await deliver(hook).expect(401);
    expect(await inbox.countDocuments()).toBe(0);
    expect(await integrations.countDocuments()).toBe(1);
  });
});
