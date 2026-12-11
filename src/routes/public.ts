import { Router } from "express";
import { z } from "zod";
import { contactSchema } from "../validators/contact";
import { demoSchema } from "../validators/demo";
import { ContactMessage } from "../models/ContactMessage";
import { DemoRequest } from "../models/DemoRequest";
import { asyncRoute } from "../middleware/errors";

const router = Router();

function submitForm<T>(
  schema: z.ZodType<T>,
  save: (data: T) => Promise<{ _id: unknown }>,
  message: string
) {
  return asyncRoute(async (req, res) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        success: false,
        message: "Validation failed",
        errors: z.flattenError(result.error).fieldErrors,
      });
      return;
    }

    const doc = await save(result.data);
    res.status(201).json({ success: true, message, id: doc._id });
  });
}

router.post("/contact", submitForm(
  contactSchema,
  (data) => ContactMessage.create(data),
  "Your message has been received. We'll be in touch soon."
));

router.post("/demo", submitForm(
  demoSchema,
  (data) => DemoRequest.create(data),
  "Demo request received. We'll reach out to confirm your session."
));

export default router;
