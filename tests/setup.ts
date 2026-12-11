import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { afterAll, afterEach, beforeAll, inject } from "vitest";

// Never accept a connection string from the developer's environment.
const uri = inject("testMongoUri");
const dbName = "kws_test_" + randomUUID().replaceAll("-", "");
Object.assign(process.env, {
  NODE_ENV: "test",
  MONGODB_URI: uri,
  FRONTEND_ORIGIN: "https://example.test",
  TRUST_PROXY_HOPS: "0",
  PORT: "4000",
  ADMIN_ID_HASH: bcrypt.hashSync("synthetic-admin", 4),
  ADMIN_PASSWORD_HASH: bcrypt.hashSync("synthetic-demo-only", 4),
  JWT_SECRET: randomBytes(32).toString("hex"),
  JWT_EXPIRES_IN: "1h",
});
beforeAll(async () => {
  await mongoose.connect(uri, { dbName });
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
});
afterEach(async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map(c => c.deleteMany({})));
});
afterAll(async () => { await mongoose.disconnect(); });
