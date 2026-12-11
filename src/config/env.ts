import ms from "ms";
import { z } from "zod";

// Match jsonwebtoken's duration syntax and give the cookie the same lifetime.
const tokenLifetime = z.string().min(1).max(100).default("24h").transform((value, ctx) => {
  const seconds = Math.floor(ms(value as ms.StringValue) / 1000);
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 31_536_000) {
    ctx.addIssue({ code: "custom", message: "Invalid session duration" });
    return z.NEVER;
  }
  return seconds;
});

const bcryptHash = z.string().regex(/^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/);

const frontendOrigin = z.url({ protocol: /^https?$/ }).transform((value, ctx) => {
  const url = new URL(value);
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    ctx.addIssue({ code: "custom", message: "Expected an HTTP(S) origin" });
    return z.NEVER;
  }
  return url.origin;
});

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  MONGODB_URI: z.string().trim().regex(/^mongodb(?:\+srv)?:\/\/\S+$/),
  JWT_SECRET: z.string().min(32).refine((value) => value.trim().length >= 32 && !value.startsWith("<replace-")),
  JWT_EXPIRES_IN: tokenLifetime,
  ADMIN_ID_HASH: bcryptHash,
  ADMIN_PASSWORD_HASH: bcryptHash,
  FRONTEND_ORIGIN: frontendOrigin,
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

export type Env = z.infer<typeof envSchema>;

export class InvalidEnvironmentError extends Error {}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const fields = new Set(result.error.issues.map((issue) => issue.path.join(".")));
    throw new InvalidEnvironmentError(`Invalid environment variables: ${[...fields].join(", ")}`);
  }
  return result.data;
}
