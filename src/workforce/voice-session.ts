import type { Session } from "./voice/socket";
import { randomBytes } from "node:crypto";
import { model, Schema } from "mongoose";
import type { Conversations } from "./conversations";
import { ApiError } from "./errors";
import { digest, roles, stillActive, type Principal } from "./identity";
import type { VoiceEvent } from "./voice";

const ticketLifetime = 60_000;
// The bridge stops at five minutes. Leave time to save the final transcript.
const leaseLifetime = 330_000;

const schema = new Schema({
  organizationId: { type: String, required: true },
  conversationId: { type: String, required: true },
  memberId: { type: String, required: true },
  role: { type: String, enum: roles, required: true },
  agentId: String,
  ticketHash: { type: String, required: true, unique: true },
  consumed: { type: Boolean, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
});
schema.index({ organizationId: 1, conversationId: 1 }, { unique: true });
const Lease = model("VoiceLease", schema);

function denied(): never {
  throw new ApiError(401, "VOICE_UNAUTHORIZED", "Voice session unavailable");
}

export class VoiceSessions {
  constructor(private readonly conversations: Conversations) {}

  private async check(who: Principal, id: string) {
    if (who.role === "viewer") throw new ApiError(403, "FORBIDDEN", "Access denied");
    if (!await stillActive(who)) denied();
    const row = await this.conversations.get(who, id);
    if (row.channel !== "voice" || row.status !== "open") {
      throw new ApiError(409, "VOICE_UNAVAILABLE", "An open voice conversation is required");
    }
  }

  async issue(who: Principal, conversationId: string) {
    await this.check(who, conversationId);
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + ticketLifetime);
    const { memberId, role, agentId, organizationId } = who;
    try {
      // Reclaim expired rows even if Mongo's TTL monitor has not swept them.
      await Lease.updateOne({ organizationId, conversationId, expiresAt: { $lte: new Date() } }, {
        $set: { memberId, role, agentId: agentId ?? null, ticketHash: digest(ticket), consumed: false, expiresAt },
      }, { upsert: true });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === 11000) {
        throw new ApiError(409, "VOICE_IN_USE", "Conversation already has a voice session");
      }
      throw error;
    }
    return { ticket, expiresAt: expiresAt.toISOString() };
  }

  async consume(ticket: string): Promise<Required<Session>> {
    if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) denied();
    const ticketHash = digest(ticket);
    const row = await Lease.findOneAndUpdate({
      ticketHash, consumed: false, expiresAt: { $gt: new Date() },
    }, {
      $set: { consumed: true, expiresAt: new Date(Date.now() + leaseLifetime) },
    }, { returnDocument: "after" }).lean();
    if (!row) return denied();
    const { organizationId, memberId, role, conversationId } = row;
    const who: Principal = { organizationId, memberId, role, agentId: row.agentId ?? undefined };
    const lease = { organizationId, conversationId, ticketHash };
    try {
      await this.check(who, conversationId);
    } catch (error) {
      await Lease.deleteOne(lease);
      throw error;
    }

    const conversations = this.conversations;
    const stop = new AbortController();
    let closed = false;
    const valid = async () => !closed && Date.now() < row.expiresAt.getTime() && await stillActive(who);
    // Expired or revoked members must not retain an idle microphone stream.
    async function monitor() {
      try {
        if (await valid()) {
          if (!closed) timer = setTimeout(monitor, 5000).unref();
          return;
        }
      } catch {
        // Authorization failures close the stream, including a database outage.
      }
      stop.abort();
    }
    let timer = setTimeout(monitor, 5000).unref();

    return {
      signal: stop.signal,
      async *reply(message: string, signal: AbortSignal, speechInstructions: string) {
        if (!await valid()) denied();
        const combined = AbortSignal.any([stop.signal, signal]);
        const source = conversations.voiceReply(who, conversationId, message, combined, speechInstructions);
        for await (const text of source) {
          combined.throwIfAborted();
          if (!await valid()) denied();
          yield text;
        }
      },
      async record(event: VoiceEvent) {
        if (closed) return;
        if (event.type === "transcript") {
          if (!await valid()) denied();
          await conversations.appendVoice(who, conversationId, event);
        } else if (event.type === "closed") {
          closed = true;
          clearTimeout(timer);
          stop.abort();
          // A delayed close from a crashed socket must not release its replacement.
          if (Date.now() < row.expiresAt.getTime() && await Lease.exists(lease)) {
            await conversations.finish(who, conversationId);
            await Lease.deleteOne(lease);
          }
        }
      },
    };
  }
}
