import { inspect } from "node:util";
import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { loadEnv } from "../src/config/env";
import { ContactMessage } from "../src/models/ContactMessage";
import { DemoRequest } from "../src/models/DemoRequest";

const origin = "https://example.test";
const foreignOrigin = "https://untrusted.test";
const credentials = { adminId: "synthetic-admin", password: "synthetic-demo-only" };
const contact = {
  fullName: "  Test Contact  ",
  workEmail: "Contact@EXAMPLE.TEST",
  message: "  Product enquiry  ",
  website: "example.test",
  reason: "pricing",
  industry: "retail",
  aiEmployee: "olivia",
};
const demo = {
  fullName: "  Test Demo  ",
  email: "Demo@EXAMPLE.TEST",
  demoMethod: "video",
  preferredDate: "2035-10-03",
} as const;
const missingId = "0123456789abcdef01234567";
let app: ReturnType<typeof createApp>;

beforeEach(() => {
  app = createApp();
});

async function signedIn() {
  const client = request.agent(app);
  await client.post("/api/admin/login").send(credentials).expect(200);
  return client;
}

describe("legacy configuration", () => {
  it("defaults to a one-day session and direct connections", () => {
    const env = loadEnv({ ...process.env, TRUST_PROXY_HOPS: undefined, JWT_EXPIRES_IN: undefined });
    expect(env.JWT_EXPIRES_IN).toBe(86400);
    expect(createApp(env).get("trust proxy")).toBe(false);
    const proxied = loadEnv({ ...process.env, TRUST_PROXY_HOPS: "1" });
    expect(createApp(proxied).get("trust proxy")).toBe(1);
  });

  it.each([
    ["JWT_EXPIRES_IN", "bad-duration"],
    ["ADMIN_PASSWORD_HASH", "bad-hash"],
    ["JWT_SECRET", "too-short"],
    ["TRUST_PROXY_HOPS", "-1"],
    ["PORT", "99999"],
    ["FRONTEND_ORIGIN", "https://example.test/path"],
  ])("rejects invalid %s without disclosing its value", (field, value) => {
    const parse = () => loadEnv({ ...process.env, [field]: value });
    expect(parse).toThrow(field);
    expect(parse).not.toThrow(value);
  });
});

describe("legacy public API", () => {
  it("persists normalized contact data without accepting admin-only fields", async () => {
    const { body } = await request(app).post("/api/contact")
      .send({ ...contact, status: "archived", internalNote: "ignored" }).expect(201);
    expect(body).toEqual({
      success: true,
      message: "Your message has been received. We'll be in touch soon.",
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
    });
    expect(await ContactMessage.findById(body.id).lean()).toMatchObject({
      fullName: "Test Contact", workEmail: "contact@example.test", message: "Product enquiry",
      website: "https://example.test", status: "unread", internalNote: "",
    });
  });

  it("accepts the website's empty optional fields and preserves explicit URLs", async () => {
    const { body } = await request(app).post("/api/contact")
      .send({ ...contact, website: "http://example.test", reason: "", aiEmployee: "", industry: "" })
      .expect(201);
    expect(await ContactMessage.findById(body.id).lean()).toMatchObject({
      website: "http://example.test", reason: "", aiEmployee: "", industry: "",
    });
  });

  it("records a demo enquiry without confirming an appointment", async () => {
    const { body } = await request(app).post("/api/demo")
      .send({ ...demo, status: "scheduled", internalNote: "ignored" }).expect(201);
    expect(body).toEqual({
      success: true,
      message: "Demo request received. We'll reach out to confirm your session.",
      id: expect.stringMatching(/^[0-9a-f]{24}$/),
    });
    expect(await DemoRequest.findById(body.id).lean()).toMatchObject({
      fullName: "Test Demo", email: "demo@example.test", status: "new", internalNote: "",
      preferredDate: demo.preferredDate, demoMethod: "video",
    });
  });

  it.each([
    ["contact", "fullName", contact, "   "],
    ["contact", "message", contact, "\t\n"],
    ["contact", "message", contact, "x".repeat(5001)],
    ["contact", "workEmail", contact, "invalid"],
    ["contact", "website", contact, "ftp://example.test"],
    ["contact", "website", contact, "https://test-user@example.test"],
    ["demo", "fullName", demo, "  "],
    ["demo", "email", demo, "invalid"],
    ["demo", "demoMethod", demo, "invalid"],
  ] as const)("rejects invalid %s %s before saving (case %#)", async (route, field, form, value) => {
    const { body } = await request(app).post(`/api/${route}`)
      .send({ ...form, [field]: value }).expect(400);
    expect(body).toMatchObject({
      success: false, message: "Validation failed",
      errors: { [field]: expect.arrayContaining([expect.any(String)]) },
    });
    expect(await ContactMessage.countDocuments()).toBe(0);
    expect(await DemoRequest.countDocuments()).toBe(0);
  });

  it("sends safe JSON for parser failures, size limits and missing routes", async () => {
    for (const [payload, status] of [["{", 400], [JSON.stringify({ data: "a".repeat(10241) }), 413]] as const) {
      const res = await request(app).post("/api/contact").type("json").send(payload)
        .expect(status).expect("Content-Type", /json/);
      expect(res.body).toMatchObject({ success: false, message: expect.any(String) });
      expect(res.body).not.toHaveProperty("stack");
    }
    await request(app).get("/api/missing").expect(404, { success: false, message: "Not found" });
  });

  it("rejects unsupported encodings as JSON", async () => {
    await request(app).post("/api/demo").set("Content-Encoding", "unsupported")
      .send(demo).expect(415).expect("Content-Type", /json/);
  });

  it("redacts persistence errors in the response and logs", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(ContactMessage, "create").mockRejectedValueOnce(new Error(contact.workEmail));
    const response = await request(app).post("/api/contact").send(contact).expect(500);
    expect(response.body).toMatchObject({ success: false, message: expect.any(String) });
    expect(response.text).not.toContain(contact.workEmail);
    expect(inspect(log.mock.calls)).not.toContain(contact.workEmail);
    expect(response.headers["x-request-id"]).toBeTruthy();
    expect(inspect(log.mock.calls)).toContain(response.headers["x-request-id"]);
  });

  it("supports credentialed frontend preflight and sends Helmet headers", async () => {
    await request(app).options("/api/admin/contacts").set("Origin", origin)
      .set("Access-Control-Request-Method", "PATCH").expect(204)
      .expect("Access-Control-Allow-Origin", origin).expect("Access-Control-Allow-Credentials", "true")
      .expect("Access-Control-Allow-Methods", /PATCH/).expect("X-Content-Type-Options", "nosniff");
    const response = await request(app).get("/api/admin/me").set("Origin", foreignOrigin).expect(401);
    expect([foreignOrigin, "*"]).not.toContain(response.headers["access-control-allow-origin"]);
  });

  it("shares the public request quota across forms", async () => {
    const client = request(app);
    for (let i = 0; i < 100; i++) {
      await client.post("/api/contact").send({}).expect(400);
    }
    await client.post("/api/demo").send({}).expect(429).expect("Retry-After", /^\d+$/);
  });
});

describe("legacy admin sessions", () => {
  it("matches cookie and token lifetimes, authenticates requests and clears the cookie", async () => {
    const client = request.agent(app);
    const login = await client.post("/api/admin/login").set("Origin", origin)
      .send(credentials).expect(200, { success: true, message: "Authenticated" });
    const [cookie] = login.get("Set-Cookie") ?? [];
    expect(cookie).toMatch(/^kws_admin_token=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Max-Age=3600;");
    const claims = jwt.verify(cookie.split(";")[0].split("=")[1], loadEnv().JWT_SECRET);
    if (typeof claims === "string") throw new Error("Expected JWT claims");
    expect(claims.adminId).toBe("admin");
    expect(Number(claims.exp) - Number(claims.iat)).toBe(3600);
    await client.get("/api/admin/me").expect(200, { success: true, authenticated: true });
    await client.post("/api/admin/logout").set("Origin", origin).expect(200)
      .expect("Set-Cookie", /kws_admin_token=;.*Expires=Thu, 01 Jan 1970/);
    await client.get("/api/admin/me").expect(401);
  });

  it("uses secure cookies in production", async () => {
    const production = createApp(loadEnv({ ...process.env, NODE_ENV: "production" }));
    await request(production).post("/api/admin/login").send(credentials).expect(200)
      .expect("Set-Cookie", /; Secure/);
  });

  it("rejects untrusted browser origins on each state-changing admin action", async () => {
    await request(app).post("/api/admin/login").set("Origin", foreignOrigin).send(credentials).expect(403);
    const client = await signedIn();
    await client.post("/api/admin/logout").set("Origin", foreignOrigin).expect(403);
    await client.patch(`/api/admin/demos/${missingId}`).set("Origin", foreignOrigin)
      .send({ status: "scheduled" }).expect(403);
  });

  it("returns a validation error when a credential is missing", async () => {
    await request(app).post("/api/admin/login").send({ adminId: credentials.adminId })
      .expect(400, { success: false, message: "Invalid credentials" });
  });

  it("limits failed logins and keeps credential errors uniform", async () => {
    const client = request(app);
    await client.post("/api/admin/login").send(credentials).expect(200);
    for (let i = 0; i < 5; i++) {
      const field = i % 2 ? "password" : "adminId";
      await client.post("/api/admin/login").send({ ...credentials, [field]: "incorrect" })
        .expect(401, { success: false, message: "Invalid credentials" });
    }
    await client.post("/api/admin/login").send(credentials).expect(429).expect("Retry-After", /^\d+$/);
  });

  it("rejects malformed, expired, incomplete and out-of-scope tokens", async () => {
    const { JWT_SECRET } = loadEnv();
    const claims = { adminId: "admin" };
    for (const token of [
      "invalid",
      jwt.sign(claims, JWT_SECRET, { expiresIn: -60 }),
      jwt.sign(claims, JWT_SECRET),
      jwt.sign({ adminId: "viewer" }, JWT_SECRET, { expiresIn: 60 }),
      jwt.sign(claims, JWT_SECRET, { algorithm: "HS384", expiresIn: 60 }),
    ]) {
      await request(app).get("/api/admin/me").set("Cookie", `kws_admin_token=${token}`)
        .expect(401, { success: false, message: "Unauthorized" });
    }
  });
});

describe.each(["contacts", "demos"])("legacy admin %s", (resource) => {
  const path = `/api/admin/${resource}`;
  const update = { status: resource === "contacts" ? "follow-up" : "scheduled", internalNote: "Reviewed" };

  it("authenticates before list, lookup or mutation", async () => {
    const client = request(app);
    await client.get(path).expect(401);
    await client.get(`${path}/invalid-id`).expect(401);
    await client.patch(`${path}/invalid-id`).send({}).expect(401);
  });

  it("distinguishes malformed IDs from absent documents", async () => {
    const client = await signedIn();
    for (const [id, status] of [["invalid-id", 400], [missingId, 404]] as const) {
      await client.get(`${path}/${id}`).expect(status);
      await client.patch(`${path}/${id}`).send(update).expect(status);
    }
  });

  it("restricts edits to supported statuses and notes", async () => {
    const client = await signedIn();
    const route = resource === "contacts" ? "contact" : "demo";
    const { body } = await client.post(`/api/${route}`).send(route === "contact" ? contact : demo).expect(201);
    const url = `${path}/${body.id}`;
    for (const patch of [{}, { fullName: "ignored" }, { status: "invalid" }, { internalNote: "x".repeat(2001) }]) {
      await client.patch(url).send(patch).expect(400);
    }
    const result = await client.patch(url).send(update).expect(200);
    expect(result.body).toMatchObject({ success: true, data: { _id: body.id, ...update } });
    const saved = await client.get(url).expect(200);
    expect(saved.body.data).toMatchObject(update);
  });

  it("validates scalar filter values, pagination and search length", async () => {
    const client = await signedIn();
    for (const query of [
      "page=1.2", "page=Infinity", "page=100001", "limit=-1", "status=invalid", "industry=a&industry=b",
      "search[nested]=value", "search=" + "x".repeat(101),
    ]) {
      await client.get(`${path}?${query}`).expect(400);
    }
  });

  it("searches punctuation literally without broadening matches", async () => {
    const client = await signedIn();
    const [route, form] = resource === "contacts" ? ["contact", contact] : ["demo", demo];
    await client.post(`/api/${route}`).send({ ...form, businessName: "Studio A.B" }).expect(201);
    await client.post(`/api/${route}`).send({ ...form, businessName: "Studio A B" }).expect(201);
    const { body } = await client.get(path).query({ search: "a.b" }).expect(200);
    expect(body.meta).toEqual({ page: 1, limit: 20, total: 1, pages: 1 });
    expect(body.data).toMatchObject([{ businessName: "Studio A.B" }]);
  });
});

it("keeps aggregate contact counts separate from list filters and groups unread reasons", async () => {
  const client = await signedIn();
  await ContactMessage.create([contact, { ...contact, status: "contacted", reason: "demo" }]);
  const { body } = await client.get("/api/admin/contacts")
    .query({ status: "unread", reason: "pricing", industry: "retail", aiEmployee: "olivia" }).expect(200);
  expect(body.meta.total).toBe(1);
  expect(body.data).toMatchObject([{ status: "unread" }]);
  expect(body.stats).toHaveLength(2);
  expect(body.stats).toEqual(expect.arrayContaining([{ _id: "unread", count: 1 }, { _id: "contacted", count: 1 }]));
  expect(body.reasonStats).toEqual([{ _id: "pricing", count: 1 }]);
});

it("supports demo status ordering and pagination with a capped page size", async () => {
  const client = await signedIn();
  await DemoRequest.create([demo, { ...demo, status: "scheduled" }]);
  const { body } = await client.get("/api/admin/demos")
    .query({ sortBy: "status", order: "asc", page: 2, limit: 1 }).expect(200);
  expect(body.meta).toEqual({ page: 2, limit: 1, total: 2, pages: 2 });
  expect(body.data).toMatchObject([{ status: "scheduled" }]);
  const capped = await client.get("/api/admin/demos?limit=80").expect(200);
  expect(capped.body.meta.limit).toBe(50);
});
