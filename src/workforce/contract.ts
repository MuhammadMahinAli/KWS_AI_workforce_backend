import { z } from "zod";
import { contactStatuses } from "../models/ContactMessage";
import { demoStatuses } from "../models/DemoRequest";
import {
  contactListSchema, contactUpdateSchema, demoListSchema, demoUpdateSchema, loginSchema,
} from "../validators/admin";
import { contactSchema } from "../validators/contact";
import { demoSchema } from "../validators/demo";

export interface Contract {
  method: "get" | "post" | "patch" | "delete";
  path: string;
  name: string;
  body?: z.ZodType;
  response?: z.ZodType;
  query?: z.ZodObject;
  stream?: boolean;
  public?: boolean;
  signed?: boolean;
  status?: number;
}

const workforce = new Map<string, Contract>();

export function registerContract(contract: Contract): void {
  const key = `${contract.method} ${contract.path}`;
  const previous = workforce.get(key);
  if (previous && previous.name !== contract.name) {
    throw new Error(`Conflicting API registrations for ${key}`);
  }
  workforce.set(key, contract);
}

// Request defaults are optional for callers but required in normalized responses.
function schemaOf(schema: z.ZodType, io: "input" | "output" = "input") {
  const json = z.toJSONSchema(schema, { io });
  delete json.$schema;
  return json;
}

const success = z.literal(true);
const receipt = z.object({ success, message: z.string(), id: z.string() });
const confirmation = receipt.omit({ id: true });
const stored = {
  _id: z.string(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  internalNote: z.string().optional(), __v: z.int().optional(),
};
const contact = contactSchema.extend({
  ...stored, status: z.enum(contactStatuses),
  // Normalization can prepend a protocol to the submitted website.
  website: z.string().optional(),
});
const demo = demoSchema.extend({ ...stored, status: z.enum(demoStatuses) });
const meta = z.object({ total: z.int(), page: z.int(), limit: z.int(), pages: z.int() });
const groups = z.array(z.object({ _id: z.string().nullable(), count: z.int() }));
const pagination = { page: z.int().min(1).max(100_000).default(1), limit: z.int().min(1).default(20) };

const legacy: Contract[] = [
  { method: "post", path: "/contact", name: "submitContact", body: contactSchema, status: 201, response: receipt, public: true },
  { method: "post", path: "/demo", name: "requestDemo", body: demoSchema, status: 201, response: receipt, public: true },
  { method: "post", path: "/admin/login", name: "adminLogin", body: loginSchema, response: confirmation, public: true },
  { method: "post", path: "/admin/logout", name: "adminLogout", response: confirmation, public: true },
  { method: "get", path: "/admin/me", name: "adminSession", response: z.object({ success, authenticated: z.literal(true) }) },
  {
    method: "get", path: "/admin/contacts", name: "listContactMessages",
    query: contactListSchema.extend(pagination),
    response: z.object({ success, data: z.array(contact), meta, stats: groups, reasonStats: groups }),
  },
  { method: "get", path: "/admin/contacts/:id", name: "getContactMessage", response: z.object({ success, data: contact }) },
  {
    method: "patch", path: "/admin/contacts/:id", name: "updateContactMessage",
    body: contactUpdateSchema, response: z.object({ success, data: contact }),
  },
  {
    method: "get", path: "/admin/demos", name: "listDemoRequests",
    query: demoListSchema.extend(pagination), response: z.object({ success, data: z.array(demo), meta }),
  },
  { method: "get", path: "/admin/demos/:id", name: "getDemoRequest", response: z.object({ success, data: demo }) },
  {
    method: "patch", path: "/admin/demos/:id", name: "updateDemoRequest",
    body: demoUpdateSchema, response: z.object({ success, data: demo }),
  },
];

function operation(route: Contract, isLegacy: boolean) {
  const securityScheme = isLegacy ? "adminCookie" : "bearerAuth";
  const query = route.query && schemaOf(route.query);
  const parameters = [
    ...Array.from(route.path.matchAll(/:(\w+)/g), ([, name]) => ({
      name, in: "path", required: true,
      schema: isLegacy ? { type: "string", pattern: "^[0-9a-fA-F]{24}$" }
        : schemaOf(name === "provider" ? z.literal("mock") : z.uuid()),
    })),
    ...Object.entries(query?.properties ?? {}).map(([name, schema]) => ({
      name, in: "query", required: query?.required?.includes(name) ?? false, schema,
    })),
  ];
  const status = route.status ?? 200;
  const successSchema = route.response ? schemaOf(route.response, "output") : {};
  const content = route.stream
    ? { "text/event-stream": { schema: { type: "string" } } }
    : { "application/json": { schema: successSchema } };

  return {
    operationId: route.name,
    security: route.signed ? [{ webhookSignature: [], webhookTimestamp: [] }] : route.public ? [] : [{ [securityScheme]: [] }],
    parameters,
    ...(route.body && {
      requestBody: { required: true, content: { "application/json": { schema: schemaOf(route.body) } } },
    }),
    responses: {
      [status]: { description: "Success", ...(status !== 204 && { content }) },
      default: {
        description: "Request failed",
        content: { "application/json": { schema: { $ref: `#/components/schemas/${isLegacy ? "LegacyError" : "ApiError"}` } } },
      },
    },
  };
}

export function getSpecification() {
  const paths: Record<string, Partial<Record<Contract["method"], ReturnType<typeof operation>>>> = {};
  const names = new Set<string>();
  function include(route: Contract, prefix: "/api" | "/v1") {
    if (names.has(route.name)) throw new Error(`Duplicate operationId ${route.name}`);
    names.add(route.name);
    const path = prefix + route.path.replace(/:(\w+)/g, "{$1}");
    (paths[path] ??= {})[route.method] = operation(route, prefix === "/api");
  }
  for (const route of legacy) include(route, "/api");
  for (const route of workforce.values()) include(route, "/v1");

  return {
    openapi: "3.1.0",
    info: { title: "KWS AI Workforce", version: "1.0.0" },
    paths,
    components: {
      securitySchemes: {
        webhookSignature: { type: "apiKey", in: "header", name: "X-KWS-Signature" },
        webhookTimestamp: { type: "apiKey", in: "header", name: "X-KWS-Timestamp" },
        bearerAuth: { type: "http", scheme: "bearer" },
        adminCookie: { type: "apiKey", in: "cookie", name: "kws_admin_token" },
      },
      schemas: {
        LegacyError: schemaOf(z.object({
          success: z.literal(false), message: z.string(),
          errors: z.record(z.string(), z.array(z.string())).optional(),
        })),
        ApiError: schemaOf(z.object({
          error: z.object({ code: z.string(), message: z.string(), requestId: z.string() }),
        })),
      },
    },
  };
}
