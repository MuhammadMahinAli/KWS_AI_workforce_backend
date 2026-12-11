import { RequestHandler } from "express";
import jwt from "jsonwebtoken";

export const COOKIE_NAME = "kws_admin_token";

export function requireAuth(secret: string): RequestHandler {
  return (req, res, next) => {
    const token: unknown = req.cookies?.[COOKIE_NAME];
    let payload: jwt.JwtPayload | string | undefined;
    if (typeof token === "string") {
      try {
        payload = jwt.verify(token, secret, { algorithms: ["HS256"] });
      } catch {
        // Invalid and expired sessions get the same response.
      }
    }
    if (!payload || typeof payload === "string" || payload.adminId !== "admin" || typeof payload.exp !== "number") {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return;
    }
    res.locals.adminId = payload.adminId;
    next();
  };
}
