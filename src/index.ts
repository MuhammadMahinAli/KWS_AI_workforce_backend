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
  const voice = runtime.attach(server, env.FRONTEND_ORIGIN);
  const stop = process.env.KWS_SIMULATE_CALLBACKS === "true" ? startSimulator() : undefined;

  async function shutdown() {
    if (app.locals.draining) return;
    app.locals.draining = true;
    // Leave time for 30-second streams. A stuck client or database must not block a restart.
    setTimeout(() => {
      console.error("Shutdown deadline exceeded");
      process.exit(1);
    }, 35_000).unref();
    try {
      const http = new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
      await Promise.all([http, voice.drain(), stop?.()]);
      await mongoose.disconnect();
    } catch {
      console.error("Backend shutdown failed");
      process.exit(1);
    }
  }
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

function failStartup(error: unknown): never {
  // Driver errors may include connection details. Only report known-safe diagnostics.
  console.error(error instanceof InvalidEnvironmentError ? error.message : "Backend startup failed");
  process.exit(1);
}

void start().catch(failStartup);
