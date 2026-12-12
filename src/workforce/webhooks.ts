import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { raw, Router, type RequestHandler } from "express";
import { model, mongo, Schema } from "mongoose";
import { z } from "zod";
import { asyncRoute } from "../middleware/errors";
import { ApiError } from "./errors";

export const webhookEventSchema = z.strictObject({
  eventId: z.uuid().lowercase(),
  type: z.enum(["call.started", "call.ended", "call.failed"]),
  callId: z.union([z.uuid(), z.string().regex(/^mock-[0-9a-f]{64}$/)]),
});

const Integration = model("WebhookIntegration", new Schema({
  _id: { type: String, required: true },
  organizationId: { type: String, required: true, index: true },
  provider: { type: String, required: true, enum: ["mock"] },
}));

const Inbox = model("WebhookInbox", new Schema({
  _id: { type: String, required: true },
  organizationId: { type: String, required: true, index: true },
  integrationId: { type: String, required: true },
  eventId: { type: String, required: true },
  type: { type: String, required: true },
  callId: { type: String, required: true },
  digest: { type: String, required: true },
  receivedAt: { type: Date, default: Date.now, expires: 30 * 86400 },
}));

// Per-integration secrets can be verified without storing them or the master key in MongoDB.
function signingKey(organizationId: string, integrationId: string): string {
  const root = process.env.WEBHOOK_MASTER_KEY;
  if (!root || !/^[a-f0-9]{64}$/i.test(root)) {
    throw new ApiError(503, "WEBHOOK_DISABLED", "Webhook signing is unavailable");
  }
  return createHmac("sha256", Buffer.from(root, "hex"))
    .update(JSON.stringify(["kws-webhook-v1", "mock", organizationId, integrationId]))
    .digest("base64url");
}

export async function provisionWebhook(organizationId: string, provider: "mock") {
  const integrationId = randomUUID();
  const secret = signingKey(organizationId, integrationId);
  await Integration.create({ _id: integrationId, organizationId, provider });
  return { integrationId, secret };
}

const parseRaw = raw({ type: "application/json", limit: 8192, inflate: false });
const readBody: RequestHandler = (req, res, next) => {
  if (!req.is("application/json")) {
    next(new ApiError(415, "JSON_REQUIRED", "Use application/json"));
    return;
  }
  parseRaw(req, res, (error?: unknown) => {
    if (!error) return next();
    const status = error instanceof Error && "status" in error ? error.status : undefined;
    if (status === 413) return next(new ApiError(413, "TOO_LARGE", "Webhook too large"));
    if (status === 415) return next(new ApiError(415, "ENCODING", "Use uncompressed JSON"));
    next(new ApiError(400, "INVALID_EVENT", "Invalid event"));
  });
};

function parseEvent(body: Buffer) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    return webhookEventSchema.parse(JSON.parse(text));
  } catch {
    throw new ApiError(400, "INVALID_EVENT", "Invalid event");
  }
}

export function createWebhookRouter() {
  const router = Router();
  router.post("/:provider/:integrationId", readBody, asyncRoute(async (req, res) => {
    const { provider, integrationId } = req.params;
    const timestamp = req.get("X-KWS-Timestamp") ?? "";
    const signature = /^v1=([0-9a-f]{64})$/.exec(req.get("X-KWS-Signature") ?? "")?.[1];
    const invalid = new ApiError(401, "INVALID_SIGNATURE", "Invalid webhook signature");
    if (provider !== "mock" || !z.uuid().safeParse(integrationId).success ||
        !signature || !/^\d{10}$/.test(timestamp) ||
        Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) throw invalid;

    const row = await Integration.findOne({ _id: integrationId, provider }).lean();
    if (!row || !Buffer.isBuffer(req.body)) throw invalid;
    const { organizationId } = row;
    const expected = createHmac("sha256", signingKey(organizationId, integrationId))
      .update(timestamp + ".").update(req.body).digest();
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw invalid;

    const event = parseEvent(req.body);
    const digest = createHash("sha256").update(req.body).digest("hex");
    // MongoDB's primary key arbitrates concurrent deliveries across replicas.
    const id = integrationId + ":" + event.eventId;
    let duplicate = false;
    try {
      await Inbox.create({ _id: id, organizationId, integrationId, ...event, digest });
    } catch (error) {
      if (!(error instanceof mongo.MongoServerError && error.code === 11000)) throw error;
      const previous = await Inbox.findOne({ _id: id, organizationId, integrationId }).select("digest").lean();
      if (!previous || previous.digest !== digest) {
        throw new ApiError(409, "EVENT_CONFLICT", "Event ID already used");
      }
      duplicate = true;
    }
    res.json({ accepted: true, duplicate });
  }));
  return router;
}
