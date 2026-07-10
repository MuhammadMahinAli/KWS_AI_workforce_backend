import { z } from "zod";

export const contactSchema = z.object({
  fullName: z.string().min(1, "Full name is required").max(100).trim(),
  businessName: z.string().max(200).trim().optional(),
  workEmail: z.string().email("Invalid email address").max(200).trim(),
  phone: z.string().max(30).trim().optional(),
  website: z
    .string()
    .max(500)
    .trim()
    .optional()
    .transform((val) => {
      if (!val) return val;
      if (/^https?:\/\//i.test(val)) return val;
      return `https://${val}`;
    }),
  industry: z
    .enum([
      "healthcare",
      "real-estate",
      "retail",
      "finance",
      "hospitality",
      "education",
      "logistics",
      "other",
      "",
    ])
    .optional(),
  reason: z
    .enum([
      "demo",
      "custom-ai",
      "pricing",
      "integration",
      "support",
      "partnership",
      "",
    ])
    .optional(),
  aiEmployee: z
    .enum([
      "olivia",
      "billie",
      "zara",
      "nova",
      "lumi",
      "arthur",
      "willow",
      "",
    ])
    .optional(),
  message: z.string().min(1, "Message is required").max(5000).trim(),
});

export type ContactInput = z.infer<typeof contactSchema>;
