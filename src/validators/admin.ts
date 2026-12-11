import { z } from "zod";
import { contactStatuses } from "../models/ContactMessage";
import { demoStatuses } from "../models/DemoRequest";
import { contactSchema } from "./contact";
import { personFields } from "./common";

export const loginSchema = z.object({
  adminId: z.string().min(1),
  password: z.string().min(1),
});

const positiveInteger = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().positive());
const listFields = {
  page: positiveInteger.pipe(z.int().max(100_000)).default(1),
  limit: positiveInteger.transform((value) => Math.min(value, 50)).default(20),
  search: z.string().trim().max(100).refine((value) => !value.includes("\0")).optional(),
  industry: personFields.industry,
  aiEmployee: personFields.aiEmployee,
};

export const contactListSchema = z.strictObject({
  ...listFields,
  status: z.enum([...contactStatuses, ""]).optional(),
  reason: contactSchema.shape.reason,
});

export const demoListSchema = z.strictObject({
  ...listFields,
  status: z.enum([...demoStatuses, ""]).optional(),
  sortBy: z.enum(["status", "createdAt"]).default("createdAt"),
  order: z.enum(["asc", "desc"]).default("desc"),
});

function updateSchema<T extends string>(status: z.ZodType<T>) {
  return z.strictObject({
    status: status.optional(),
    internalNote: z.string().max(2000).optional(),
  }).refine((value) => Object.keys(value).length > 0);
}

export const contactUpdateSchema = updateSchema(z.enum(contactStatuses));
export const demoUpdateSchema = updateSchema(z.enum(demoStatuses));
