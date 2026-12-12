import { WorkforceRuntime } from "./workforce/runtime";
import { createWorkforceRouter } from "./workforce/api";
import { randomUUID } from "node:crypto";
import express from "express";
import mongoose from "mongoose";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { Env, loadEnv } from "./config/env";
import { handleError } from "./middleware/errors";
import { createApiRateLimiter } from "./middleware/rateLimiter";
import publicRouter from "./routes/public";
import { createAdminRouter } from "./routes/admin";

export function createApp(env: Env = loadEnv(), runtime = new WorkforceRuntime()): express.Express {
  const app = express();
  app.set("trust proxy", env.TRUST_PROXY_HOPS || false);
  app.use(helmet());
  app.use((_req, res, next) => {
    res.set("X-Request-ID", randomUUID());
    next();
  });
  app.get("/health/live", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ status: "live" });
  });
  app.get("/health/ready", (_req, res) => {
    const ready = !app.locals.draining && mongoose.connection.readyState === 1;
    res.set("Cache-Control", "no-store").status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "unavailable" });
  });
  app.use(
    cors({
      origin: [env.FRONTEND_ORIGIN],
      credentials: true,
      methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Idempotency-Key"],
      exposedHeaders: ["X-Request-ID", "Retry-After"],
    })
  );

  app.use("/api", createApiRateLimiter(), express.json({ limit: "10kb" }), cookieParser());
  app.use("/api", publicRouter);
  app.use("/api/admin", createAdminRouter(env));
  app.use("/v1", createWorkforceRouter(runtime));

  app.use((_req, res) => {
    res.status(404).json({ success: false, message: "Not found" });
  });
  app.use(handleError);
  return app;
}
