import { z } from "zod";
import { email, personFields } from "./common";

export const demoSchema = z.object({
  ...personFields,
  email,
  whatsapp: z.string().trim().max(30).optional(),
  preferredDate: z.string().trim().max(50).optional(),
  businessNeed: z.string().trim().max(2000).optional(),
  demoMethod: z.enum(["video", "whatsapp"]).optional(),
});

export type DemoInput = z.infer<typeof demoSchema>;
