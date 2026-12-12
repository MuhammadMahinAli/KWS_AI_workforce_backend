import { parse } from "csv-parse/sync";
import type { ClientSession } from "mongoose";
import type { z } from "zod";
import { ApiError } from "../errors";
import { leadSchema, SalesService } from "../sales";
import { Lead } from "../sales/models";
import type { Plan, Upload, prospectRow } from "./contracts";

const fields = ["businessName", "phone"];
const contact = leadSchema.pick({ businessName: true, phone: true });
const sales = new SalesService();

function readCsv(file: Upload) {
  let rows: string[][];
  try {
    if (Buffer.byteLength(file.text) > 12000 || file.text.includes("\0")) throw new Error();
    rows = parse(file.text, { bom: true, skip_empty_lines: true, trim: true, max_record_size: 512 });
  } catch {
    throw new ApiError(400, "INVALID_CSV", "Expected a UTF-8 CSV up to 12000 bytes with two columns");
  }
  const header = rows.shift();
  if (header?.length !== 2 || fields.some((field, i) => header[i] !== field) || !rows.length || rows.length > 25) {
    throw new ApiError(400, "INVALID_CSV", "Use businessName,phone and 1 to 25 data rows");
  }
  return rows.map(([businessName, phone]) => contact.safeParse({ businessName, phone }));
}

export async function previewImport(organizationId: string, file: Upload): Promise<Plan> {
  const parsed = readCsv(file);
  const phones = parsed.flatMap(row => row.success ? [row.data.phone] : []);
  const existing = new Set(await Lead.distinct("phone", { organizationId, phone: { $in: phones } }));
  const seen = new Set<string>();
  const rows = parsed.map((item, index): z.infer<typeof prospectRow> => {
    const row = index + 2;
    if (!item.success) return { row, status: "invalid", issue: "Check business name and E.164 phone format" };
    const { phone, businessName } = item.data;
    const status = seen.has(phone) ? "duplicate" : existing.has(phone) ? "existing" : "new";
    seen.add(phone);
    return { row, businessName, status };
  });
  const count = rows.filter(r => r.status === "new").length;
  const invalid = rows.some(r => r.status === "invalid");
  return {
    status: invalid ? "needs_information" : count ? "awaiting_approval" : "completed",
    reply: invalid ? "Correct the invalid rows and submit a new preview."
      : count ? "Review " + count + " new prospects for research. No outreach will be authorized."
        : "There are no new prospects in this file.",
    card: { tool: "import_prospects", rows, filename: file.filename },
  };
}

// The decision handler checks the original file digest. Skip rows that were not offered for import.
export async function applyImport(organizationId: string, taskId: string, file: Upload,
  preview: z.infer<typeof prospectRow>[], session: ClientSession) {
  const prospects: string[] = [];
  const rows = readCsv(file);
  for (const entry of preview) {
    if (entry.status !== "new") continue;
    const row = rows[entry.row - 2];
    if (!row?.success) throw new ApiError(409, "STALE_PREVIEW", "Preview this file again");
    const lead = await sales.createLead(organizationId, {
      ...row.data, source: "research", sourceRef: taskId + ":" + entry.row,
    }, session);
    prospects.push(lead.id);
  }
  return prospects;
}
