import { RequestHandler, Response, Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { isObjectIdOrHexString } from "mongoose";
import { Env } from "../config/env";
import { asyncRoute } from "../middleware/errors";
import { COOKIE_NAME, requireAuth } from "../middleware/requireAuth";
import { createLoginRateLimiter } from "../middleware/rateLimiter";
import { ContactMessage } from "../models/ContactMessage";
import { DemoRequest } from "../models/DemoRequest";
import {
  contactListSchema,
  contactUpdateSchema,
  demoListSchema,
  demoUpdateSchema,
  loginSchema,
} from "../validators/admin";

const validateId: RequestHandler = (req, res, next) => {
  if (!isObjectIdOrHexString(req.params.id)) {
    res.status(400).json({ success: false, message: "Invalid ID" });
    return;
  }
  next();
};

function sendDocument(res: Response, doc: unknown) {
  if (!doc) {
    res.status(404).json({ success: false, message: "Not found" });
    return;
  }
  res.json({ success: true, data: doc });
}

function buildFilter(
  fields: Record<string, string | undefined>,
  search: string | undefined,
  searchFields: string[]
) {
  const filter: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value) filter[key] = value;
  }
  if (search) {
    const literal = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = searchFields.map((key) => ({ [key]: { $regex: literal, $options: "i" } }));
  }
  return filter;
}

export function createAdminRouter(env: Env): Router {
  const router = Router();
  const authenticate = requireAuth(env.JWT_SECRET);
  const cookieOptions = {
    httpOnly: true,
    secure: env.NODE_ENV === "production",
    sameSite: "strict" as const,
    path: "/",
  };

  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const origin = req.get("Origin");
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(req.method);
    if (mutation && origin !== undefined && origin !== env.FRONTEND_ORIGIN) {
      res.status(403).json({ success: false, message: "Forbidden" });
      return;
    }
    next();
  });

  router.post("/login", createLoginRateLimiter(), asyncRoute(async (req, res) => {
    const result = loginSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid credentials" });
      return;
    }

    // Always check both fields and send the same error for either failure.
    const { adminId, password } = result.data;
    const [idMatch, pwMatch] = await Promise.all([
      bcrypt.compare(adminId, env.ADMIN_ID_HASH),
      bcrypt.compare(password, env.ADMIN_PASSWORD_HASH),
    ]);
    if (!idMatch || !pwMatch) {
      res.status(401).json({ success: false, message: "Invalid credentials" });
      return;
    }

    const token = jwt.sign({ adminId: "admin" }, env.JWT_SECRET, {
      algorithm: "HS256",
      expiresIn: env.JWT_EXPIRES_IN,
    });

    res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: env.JWT_EXPIRES_IN * 1000 });
    res.json({ success: true, message: "Authenticated" });
  }));

  router.post("/logout", (_req, res) => {
    res.clearCookie(COOKIE_NAME, cookieOptions);
    res.json({ success: true, message: "Logged out" });
  });

  router.get("/me", authenticate, (_req, res) => {
    res.json({ success: true, authenticated: true });
  });

  router.get("/contacts", authenticate, asyncRoute(async (req, res) => {
    const result = contactListSchema.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid query" });
      return;
    }
    const { page, limit, search, ...fields } = result.data;
    const filter = buildFilter(fields, search, [
      "fullName", "businessName", "workEmail", "reason", "industry", "aiEmployee",
    ]);

    // The legacy dashboard shows totals over all contacts, independent of search.
    const [total, docs, stats, reasonStats] = await Promise.all([
      ContactMessage.countDocuments(filter),
      ContactMessage.find(filter).sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit).limit(limit).lean(),
      ContactMessage.aggregate([
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ]),
      ContactMessage.aggregate([
        { $match: { status: "unread" } },
        { $group: { _id: "$reason", count: { $sum: 1 } } },
      ]),
    ]);

    res.json({
      success: true,
      data: docs,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
      stats,
      reasonStats,
    });
  }));

  router.get("/contacts/:id", authenticate, validateId, asyncRoute(async (req, res) => {
    sendDocument(res, await ContactMessage.findById(req.params.id).lean());
  }));

  router.patch("/contacts/:id", authenticate, validateId, asyncRoute(async (req, res) => {
    const result = contactUpdateSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid update fields" });
      return;
    }

    const doc = await ContactMessage.findByIdAndUpdate(
      req.params.id,
      { $set: result.data },
      { returnDocument: "after", runValidators: true }
    ).lean();
    sendDocument(res, doc);
  }));

  router.get("/demos", authenticate, asyncRoute(async (req, res) => {
    const result = demoListSchema.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid query" });
      return;
    }
    const { page, limit, search, order, sortBy, ...fields } = result.data;
    const filter = buildFilter(fields, search, [
      "fullName", "businessName", "email", "industry", "aiEmployee",
    ]);
    const sortOrder = order === "asc" ? 1 : -1;

    const [total, docs] = await Promise.all([
      DemoRequest.countDocuments(filter),
      DemoRequest.find(filter).sort({ [sortBy]: sortOrder, _id: sortOrder })
        .skip((page - 1) * limit).limit(limit).lean(),
    ]);

    res.json({
      success: true,
      data: docs,
      meta: { total, page, limit, pages: Math.ceil(total / limit) },
    });
  }));

  router.get("/demos/:id", authenticate, validateId, asyncRoute(async (req, res) => {
    sendDocument(res, await DemoRequest.findById(req.params.id).lean());
  }));

  router.patch("/demos/:id", authenticate, validateId, asyncRoute(async (req, res) => {
    const result = demoUpdateSchema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({ success: false, message: "Invalid update fields" });
      return;
    }

    const doc = await DemoRequest.findByIdAndUpdate(
      req.params.id,
      { $set: result.data },
      { returnDocument: "after", runValidators: true }
    ).lean();
    sendDocument(res, doc);
  }));

  return router;
}
