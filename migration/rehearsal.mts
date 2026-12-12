// In-memory contract exercise only. No database client, environment or file input.
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { contactStatuses, IContactMessage } from "../src/models/ContactMessage.ts";
import type { demoStatuses, IDemoRequest } from "../src/models/DemoRequest.ts";

const common = ["fullName", "businessName", "industry", "aiEmployee", "internalNote"] as const;
const contact = [
  ...common, "workEmail", "phone", "website", "reason", "message",
] as const satisfies readonly (keyof IContactMessage)[];
const demo = [
  ...common, "email", "whatsapp", "preferredDate", "businessNeed", "demoMethod",
] as const satisfies readonly (keyof IDemoRequest)[];

export const statuses = {
  contact_messages: ["unread", "contacted", "follow-up", "archived"] satisfies typeof contactStatuses,
  demo_requests: ["new", "scheduled", "closed-lost"] satisfies typeof demoStatuses,
};

type Metadata = { _id: string; __v?: number; createdAt: Date; updatedAt: Date };
export type Legacy =
  | { table: "contact_messages"; doc: Metadata & Pick<IContactMessage, typeof contact[number] | "status"> }
  | { table: "demo_requests"; doc: Metadata & Pick<IDemoRequest, typeof demo[number] | "status"> };

type Row = {
  table: Legacy["table"];
  tenant_id: string;
  id: string;
  legacy_id: string;
  created_at: string;
  updated_at: string;
  status: Legacy["doc"]["status"];
  legacy_fields: Record<string, string | number>;
};

// Stable UUIDv8 scoped to the source identity. Database uniqueness is still required.
function rowId(tenant: string, table: Legacy["table"], oid: string) {
  const bytes = createHash("sha256").update(`kws:v1:${tenant}:${table}:${oid}`).digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

// Tenant must come from a reviewed assignment outside the source document.
export function rehearse(tenant: string, sources: readonly Legacy[]): Row[] {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(tenant) ||
      tenant === "00000000-0000-0000-0000-000000000000") throw new Error("Invalid tenant");
  const ids = new Set<string>();
  return sources.map(({ table, doc }) => {
    const { _id, status, createdAt, updatedAt, ...fields } = doc;
    if (!/^[a-f0-9]{24}$/.test(_id)) throw new Error("Invalid legacy ID");
    const id = rowId(tenant, table, _id);
    if (ids.has(id)) throw new Error("Duplicate source or ID collision");
    ids.add(id);
    const allowed: readonly string[] = table === "contact_messages" ? contact : demo;
    const validStatuses: readonly string[] = statuses[table];
    if (!validStatuses.includes(status)) throw new Error("Unknown status");
    if (!doc.fullName || (table === "contact_messages" ? !doc.workEmail || !doc.message : !doc.email)) {
      throw new Error("Missing legacy field");
    }
    if (table === "demo_requests" && doc.demoMethod !== undefined &&
        !["video", "whatsapp"].includes(doc.demoMethod)) throw new Error("Unknown demo method");
    for (const [key, value] of Object.entries(fields)) {
      if (key === "__v" && Number.isSafeInteger(value) && Number(value) >= 0) continue;
      if (!allowed.includes(key) || typeof value !== "string") throw new Error("Unexpected legacy field");
    }
    return {
      table, id, tenant_id: tenant, legacy_id: _id, status,
      created_at: createdAt.toISOString(), updated_at: updatedAt.toISOString(),
      legacy_fields: fields,
    };
  });
}

// Reverse the compatibility projection to the exported shape, including absent vs empty fields.
function reverse(row: Row) {
  return {
    table: row.table,
    doc: {
      ...row.legacy_fields, _id: row.legacy_id, status: row.status,
      createdAt: new Date(row.created_at), updatedAt: new Date(row.updated_at),
    },
  };
}

export function verifyParity(tenant: string, sources: readonly Legacy[], target: readonly Row[]) {
  const expected = rehearse(tenant, sources);
  const index = new Map(target.map(row => [row.id, row]));
  if (target.length !== sources.length || index.size !== target.length) {
    throw new Error("Count mismatch or duplicate target ID");
  }
  expected.forEach((row, i) => {
    const actual = index.get(row.id);
    if (!actual || !isDeepStrictEqual(row, actual) || !isDeepStrictEqual(reverse(actual), sources[i])) {
      throw new Error("Row or rollback mismatch");
    }
  });
}
