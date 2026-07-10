import { z } from "zod";

export const demoSchema = z.object({
  fullName: z.string().min(1, "Full name is required").max(100).trim(),
  businessName: z.string().max(200).trim().optional(),
  email: z.string().email("Invalid email address").max(200).trim(),
  whatsapp: z.string().max(30).trim().optional(),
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
  preferredDate: z.string().max(50).trim().optional(),
  businessNeed: z.string().max(2000).trim().optional(),
  demoMethod: z.enum(["video", "whatsapp"]).optional(),
});

export type DemoInput = z.infer<typeof demoSchema>;
