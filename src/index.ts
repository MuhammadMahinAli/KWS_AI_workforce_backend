import { startSimulator } from "./workforce/sales/simulation";
import { configureRuntime } from "./workforce/runtime";
import mongoose from "mongoose";
import "dotenv/config";
import { createApp } from "./app";
import { InvalidEnvironmentError, loadEnv } from "./config/env";
import { connectDB } from "./db/connect";

async function start(): Promise<void> {
  const env = loadEnv();
  const runtime = configureRuntime(process.env);
  const app = createApp(env, runtime);
  await connectDB(env.MONGODB_URI);
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
  const server = app.listen(env.PORT, () => {
    console.log(`Server running on port ${env.PORT} [${env.NODE_ENV}]`);
  }).on("error", failStartup);
  runtime.attach(server, env.FRONTEND_ORIGIN);
  if (process.env.KWS_SIMULATE_CALLBACKS === "true") server.once("close", startSimulator());
}

function failStartup(error: unknown): never {
  // Driver errors may include connection details. Only report known-safe diagnostics.
  console.error(error instanceof InvalidEnvironmentError ? error.message : "Backend startup failed");
  process.exit(1);
}

void start().catch(failStartup);
