import express from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env";
import { connectDB } from "./db/connect";
import publicRouter from "./routes/public";
import adminRouter from "./routes/admin";

const app = express();

// ── Security headers ──────────────────────────────────────────────────────────
app.set("trust proxy", 1);
app.use(helmet());

// ── CORS: only allow the configured frontend origin ───────────────────────────
app.use(
  cors({
    origin: env.FRONTEND_ORIGIN,
    credentials: true,
    methods: ["GET", "POST", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type"],
  })
);

// ── Body parsing ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());

// ── Routes ────────────────────────────────────────────────────────────────────
app.use("/api", publicRouter);
app.use("/api/admin", adminRouter);

// ── 404 catch-all ────────────────────────────────────────────────────────────
app.use((_req, res) => {
  res.status(404).json({ success: false, message: "Not found" });
});

// ── Start ─────────────────────────────────────────────────────────────────────
connectDB().then(() => {
  app.listen(Number(env.PORT), () => {
    console.log(`🚀  Server running on port ${env.PORT} [${env.NODE_ENV}]`);
  });
});

export default app;
