import { z } from "zod";

export const personFields = {
  fullName: z.string().trim().min(1, "Full name is required").max(100),
  businessName: z.string().trim().max(200).optional(),
  industry: z.enum([
    "healthcare", "real-estate", "retail", "finance", "hospitality",
    "education", "logistics", "other", "",
  ]).optional(),
  aiEmployee: z.enum([
    "olivia", "billie", "zara", "nova", "lumi", "arthur", "willow", "",
  ]).optional(),
};

export const email = z.string().trim().max(200).pipe(z.email("Invalid email address"));
