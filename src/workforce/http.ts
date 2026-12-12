import { ErrorRequestHandler, Response, Router } from "express";
import { z } from "zod";
import { asyncRoute } from "../middleware/errors";
import { Contract, registerContract } from "./contract";
import { ApiError } from "./errors";
import { authenticate, auditAttempt, Principal, Role } from "./identity";

export const owners = ["owner"] as const;
export const operators = [...owners, "operator"] as const;
export const staff = [...operators, "viewer"] as const;
export const participants = [...operators, "visitor"] as const;

type Context<T, Q> = { who: Principal; org: string; id: string; body: T; query: Q; res: Response };
export function endpoint<T extends z.ZodType = z.ZodUndefined, Q extends z.ZodObject = z.ZodObject>(
  router: Router,
  spec: Omit<Contract, "body" | "query" | "public"> & { body?: T; query?: Q },
  roles: readonly Role[],
  run: (context: Context<z.output<T>, z.output<Q>>) => Promise<unknown>,
) {
  registerContract(spec);
  router[spec.method](spec.path, asyncRoute(async (req, res) => {
    const who = await authenticate(req.get("Authorization"));
    if (!roles.includes(who.role)) throw new ApiError(403, "FORBIDDEN", "Access denied");
    const id = req.params.id === undefined ? "" : z.uuid().parse(req.params.id);
    const body = spec.body?.parse(req.body) as z.output<T>;
    const query = spec.query?.parse(req.query) as z.output<Q>;
    if (spec.method !== "get") {
      await auditAttempt(who, spec.name, String(res.getHeader("X-Request-ID")));
    }
    const result = await run({ who, org: who.organizationId, id, body, query, res });
    if (!spec.stream) {
      // Always serialize the projection. Validation alone can leave internal fields on the original.
      const output = spec.response?.safeParse(result);
      if (!output?.success) throw new Error("Unexpected response");
      res.status(spec.status ?? 200).json(output.data);
    }
  }));
}

export const apiErrors: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (res.headersSent) {
    if (!res.writableEnded) res.end('event: error\ndata: {"code":"STREAM_FAILED"}\n\n');
    return;
  }
  const requestId = res.getHeader("X-Request-ID");
  const type = error instanceof Error && "type" in error && error.type;
  let safe = new ApiError(500, "INTERNAL_ERROR", "Request failed");
  if (error instanceof ApiError) safe = error;
  else if (error instanceof z.ZodError || error instanceof URIError || type === "entity.parse.failed") {
    safe = new ApiError(400, "INVALID_INPUT", "Invalid request");
  } else if (type === "entity.too.large") safe = new ApiError(413, "TOO_LARGE", "Request body too large");
  else if (type === "encoding.unsupported" || type === "charset.unsupported") {
    safe = new ApiError(415, "UNSUPPORTED_ENCODING", "Unsupported encoding");
  } else if (error instanceof Error && "code" in error && error.code === 11000) {
    safe = new ApiError(409, "CONFLICT", "Resource conflict");
  }
  if (safe.status >= 500) console.error("Workforce request failed", { requestId, code: safe.code });
  res.status(safe.status).json({ error: { requestId, code: safe.code, message: safe.message } });
};
