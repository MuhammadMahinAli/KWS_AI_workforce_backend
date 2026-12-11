import { z } from "zod";
import { email, personFields } from "./common";

const website = z.string().trim().max(500).transform((value, ctx) => {
  if (!value) return value;
  const address = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const url = URL.parse(address);
  if (!url || url.username || url.password || /^[a-z][\w+.-]*:\/\//i.test(value) && address !== value) {
    ctx.addIssue({ code: "custom", message: "Invalid website address" });
    return z.NEVER;
  }
  return address;
});

export const contactSchema = z.object({
  ...personFields,
  workEmail: email,
  phone: z.string().trim().max(30).optional(),
  website: website.optional(),
  reason: z.enum([
    "demo", "custom-ai", "pricing", "integration", "support", "partnership", "",
  ]).optional(),
  message: z.string().trim().min(1, "Message is required").max(5000),
});

export type ContactInput = z.infer<typeof contactSchema>;
