import { Router, Request, Response } from "express";
import { contactSchema } from "../validators/contact";
import { demoSchema } from "../validators/demo";
import { ContactMessage } from "../models/ContactMessage";
import { DemoRequest } from "../models/DemoRequest";
import { apiRateLimiter } from "../middleware/rateLimiter";

const router = Router();

router.use(apiRateLimiter);

router.post("/contact", async (req: Request, res: Response): Promise<void> => {
  const result = contactSchema.safeParse(req.body);

  if (!result.success) {
    res.status(400).json({
      success: false,
      message: "Validation failed",
      errors: result.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const doc = await ContactMessage.create(result.data);
    res.status(201).json({
      success: true,
      message: "Your message has been received. We'll be in touch soon.",
      id: doc._id,
    });
  } catch (err) {
    console.error("Contact form error:", err);
    res.status(500).json({ success: false, message: "Server error. Please try again." });
  }
});

router.post("/demo", async (req: Request, res: Response): Promise<void> => {
  const result = demoSchema.safeParse(req.body);

  if (!result.success) {
    res.status(400).json({
      success: false,
      message: "Validation failed",
      errors: result.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const doc = await DemoRequest.create(result.data);
    res.status(201).json({
      success: true,
      message: "Demo request received. We'll reach out to confirm your session.",
      id: doc._id,
    });
  } catch (err) {
    console.error("Demo form error:", err);
    res.status(500).json({ success: false, message: "Server error. Please try again." });
  }
});

export default router;
