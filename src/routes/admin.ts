import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { env } from "../config/env";
import { requireAuth, AuthenticatedRequest } from "../middleware/requireAuth";
import { loginRateLimiter } from "../middleware/rateLimiter";
import { ContactMessage } from "../models/ContactMessage";
import { DemoRequest } from "../models/DemoRequest";

const router = Router();

const COOKIE_NAME = "kws_admin_token";

const cookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === "production",
  sameSite: "strict" as const,
  maxAge: 24 * 60 * 60 * 1000,
  path: "/",
};

// ── Auth ──────────────────────────────────────────────────────────────────────

const loginSchema = z.object({
  adminId: z.string().min(1),
  password: z.string().min(1),
});

router.post(
  "/login",
  loginRateLimiter,
  async (req: Request, res: Response): Promise<void> => {
    const result = loginSchema.safeParse(req.body);

    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid credentials" });
      return;
    }

    const { adminId, password } = result.data;

    // Always run both comparisons to prevent timing attacks
    const [idMatch, pwMatch] = await Promise.all([
      bcrypt.compare(adminId, env.ADMIN_ID_HASH),
      bcrypt.compare(password, env.ADMIN_PASSWORD_HASH),
    ]);

    if (!idMatch || !pwMatch) {
      // Uniform error — don't reveal which field was wrong
      res.status(401).json({ success: false, message: "Invalid credentials" });
      return;
    }

    const token = jwt.sign({ adminId: "admin" }, env.JWT_SECRET, {
      expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions["expiresIn"],
    });

    res.cookie(COOKIE_NAME, token, cookieOptions);
    res.json({ success: true, message: "Authenticated" });
  }
);

router.post("/logout", (_req: Request, res: Response): void => {
  res.clearCookie(COOKIE_NAME, { path: "/" });
  res.json({ success: true, message: "Logged out" });
});

router.get("/me", requireAuth, (_req: Request, res: Response): void => {
  res.json({ success: true, authenticated: true });
});

// ── Contact Messages ──────────────────────────────────────────────────────────

router.get(
  "/contacts",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const skip = (page - 1) * limit;

      const filter: Record<string, unknown> = {};
      if (req.query.status) filter.status = req.query.status;
      if (req.query.reason) filter.reason = req.query.reason;
      if (req.query.industry) filter.industry = req.query.industry;
      if (req.query.aiEmployee) filter.aiEmployee = req.query.aiEmployee;
      if (req.query.search) {
        const s = String(req.query.search);
        filter.$or = [
          { fullName: { $regex: s, $options: "i" } },
          { businessName: { $regex: s, $options: "i" } },
          { workEmail: { $regex: s, $options: "i" } },
          { reason: { $regex: s, $options: "i" } },
          { industry: { $regex: s, $options: "i" } },
          { aiEmployee: { $regex: s, $options: "i" } },
        ];
      }

      const [total, docs] = await Promise.all([
        ContactMessage.countDocuments(filter),
        ContactMessage.find(filter)
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);

      const stats = await ContactMessage.aggregate([
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
          },
        },
      ]);

      const reasonStats = await ContactMessage.aggregate([
        { $match: { status: "unread" } },
        { $group: { _id: "$reason", count: { $sum: 1 } } },
      ]);

      res.json({
        success: true,
        data: docs,
        meta: { total, page, limit, pages: Math.ceil(total / limit) },
        stats,
        reasonStats,
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

router.get(
  "/contacts/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const doc = await ContactMessage.findById(req.params.id).lean();
      if (!doc) {
        res.status(404).json({ success: false, message: "Not found" });
        return;
      }
      res.json({ success: true, data: doc });
    } catch {
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

const contactUpdateSchema = z.object({
  status: z
    .enum(["unread", "contacted", "follow-up", "archived"])
    .optional(),
  internalNote: z.string().max(2000).optional(),
});

router.patch(
  "/contacts/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const result = contactUpdateSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid update fields" });
      return;
    }

    try {
      const doc = await ContactMessage.findByIdAndUpdate(
        req.params.id,
        { $set: result.data },
        { new: true, lean: true }
      );
      if (!doc) {
        res.status(404).json({ success: false, message: "Not found" });
        return;
      }
      res.json({ success: true, data: doc });
    } catch {
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

// ── Demo Requests ─────────────────────────────────────────────────────────────

router.get(
  "/demos",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20));
      const skip = (page - 1) * limit;

      const filter: Record<string, unknown> = {};
      if (req.query.status) filter.status = req.query.status;
      if (req.query.industry) filter.industry = req.query.industry;
      if (req.query.aiEmployee) filter.aiEmployee = req.query.aiEmployee;
      if (req.query.search) {
        const s = String(req.query.search);
        filter.$or = [
          { fullName: { $regex: s, $options: "i" } },
          { businessName: { $regex: s, $options: "i" } },
          { email: { $regex: s, $options: "i" } },
          { industry: { $regex: s, $options: "i" } },
          { aiEmployee: { $regex: s, $options: "i" } },
        ];
      }

      const sortField = req.query.sortBy === "status" ? "status" : "createdAt";
      const sortOrder = req.query.order === "asc" ? 1 : -1;

      const [total, docs] = await Promise.all([
        DemoRequest.countDocuments(filter),
        DemoRequest.find(filter)
          .sort({ [sortField]: sortOrder })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);

      res.json({
        success: true,
        data: docs,
        meta: { total, page, limit, pages: Math.ceil(total / limit) },
      });
    } catch (err) {
      console.error(err);
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

router.get(
  "/demos/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const doc = await DemoRequest.findById(req.params.id).lean();
      if (!doc) {
        res.status(404).json({ success: false, message: "Not found" });
        return;
      }
      res.json({ success: true, data: doc });
    } catch {
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

const demoUpdateSchema = z.object({
  status: z.enum(["new", "scheduled", "closed-lost"]).optional(),
  internalNote: z.string().max(2000).optional(),
});

router.patch(
  "/demos/:id",
  requireAuth,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    const result = demoUpdateSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid update fields" });
      return;
    }

    try {
      const doc = await DemoRequest.findByIdAndUpdate(
        req.params.id,
        { $set: result.data },
        { new: true, lean: true }
      );
      if (!doc) {
        res.status(404).json({ success: false, message: "Not found" });
        return;
      }
      res.json({ success: true, data: doc });
    } catch {
      res.status(500).json({ success: false, message: "Server error" });
    }
  }
);

export default router;
