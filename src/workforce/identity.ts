import { createHash, randomBytes, randomUUID } from "node:crypto";
import { connection, model, Schema } from "mongoose";
import { z } from "zod";
import { ApiError } from "./errors";

export const roles = ["owner", "operator", "viewer", "visitor"] as const;
export type Role = typeof roles[number];
export type Principal = {
  organizationId: string;
  memberId: string;
  role: Role;
  agentId?: string;
};

const Organization = model("Organization", new Schema({
  _id: { type: String, default: () => randomUUID() },
  name: { type: String, required: true },
}, { timestamps: true }));

const membership = new Schema({
  _id: { type: String, default: () => randomUUID() },
  organizationId: { type: String, required: true, index: true },
  role: { type: String, enum: roles, required: true },
  agentId: String,
  digest: { type: String, unique: true, required: true, select: false },
  expiresAt: { type: Date, required: true, expires: 0 },
}, { timestamps: true });
const Membership = model("WorkforceMember", membership);

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const credential = () => "kws_" + randomBytes(32).toString("base64url");

export const organizationSchema = z.strictObject({ name: z.string().trim().min(1).max(100) });

/** Operator CLI only. The public API cannot bootstrap a tenant. */
export async function createOrganization(input: z.input<typeof organizationSchema>) {
  const { name } = organizationSchema.parse(input);
  const token = credential();
  return connection.transaction(async session => {
    const org = await new Organization({ name }).save({ session });
    const owner = await new Membership({
      organizationId: org._id, role: "owner", digest: digest(token),
      expiresAt: new Date(Date.now() + 90 * 86400_000),
    }).save({ session });
    return { organizationId: org._id, memberId: owner._id, token, expiresAt: owner.expiresAt.toISOString() };
  });
}

export async function issueCredential(principal: Principal, role: Role, agentId?: string) {
  const site = role === "visitor";
  if (site ? !agentId || !["operator", "owner"].includes(principal.role) : principal.role !== "owner") {
    throw new ApiError(403, "FORBIDDEN", "Access denied");
  }
  const token = credential();
  const member = await Membership.create({
    organizationId: principal.organizationId, role, agentId: site ? agentId : undefined,
    digest: digest(token), expiresAt: new Date(Date.now() + (site ? 15 * 60_000 : 90 * 86400_000)),
  });
  return { memberId: member._id, token, expiresAt: member.expiresAt.toISOString() };
}

export async function revokeCredential(principal: Principal, memberId: string) {
  if (principal.role !== "owner" || principal.memberId === memberId) {
    throw new ApiError(403, "FORBIDDEN", "An owner cannot revoke their current credential");
  }
  await Membership.deleteOne({ organizationId: principal.organizationId, _id: memberId });
  return { revoked: true };
}

export async function authenticate(header?: string): Promise<Principal> {
  const token = /^Bearer (kws_[\w-]{43})$/.exec(header ?? "")?.[1];
  const row = token && await Membership.findOne({
    digest: digest(token), expiresAt: { $gt: new Date() },
  }).lean();
  if (!row) throw new ApiError(401, "UNAUTHORIZED", "A valid credential is required");
  return { memberId: row._id, organizationId: row.organizationId, role: row.role, agentId: row.agentId ?? undefined };
}

export async function stillActive(who: Principal) {
  return Boolean(await Membership.exists({
    _id: who.memberId, organizationId: who.organizationId, expiresAt: { $gt: new Date() },
  }));
}

export function checkAgent(who: Principal, agentId: string) {
  if (who.role === "visitor" && who.agentId !== agentId) throw new ApiError(403, "FORBIDDEN", "Access denied");
}

const auditSchema = new Schema({
  organizationId: { type: String, required: true },
  memberId: { type: String, required: true },
  requestId: { type: String, required: true },
  action: { type: String, required: true },
  at: { type: Date, default: Date.now, expires: 90 * 86400 },
});
auditSchema.index({ organizationId: 1, at: -1 });
const Audit = model("WorkforceAudit", auditSchema);
export async function auditAttempt(who: Principal, action: string, requestId: string) {
  await Audit.create({ organizationId: who.organizationId, memberId: who.memberId, action, requestId });
}
