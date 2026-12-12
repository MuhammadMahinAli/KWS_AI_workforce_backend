import { randomUUID } from "node:crypto";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";
import { resolveAgent } from "../src/workforce/agents";

const api = request(createApp());
const draft = { name: "Synthetic sales", instructions: "Only use approved facts.", tools: ["check_availability"] };
const tenant = () => createOrganization({ name: "Test " + randomUUID() });
const bearer = (token: string) => ({ Authorization: "Bearer " + token });

describe("tenant credentials and releases", () => {
  it("requires separate bearer authentication and returns safe errors", async () => {
    const response = await api.get("/v1/agents").set("Cookie", "kws_admin_token=private").expect(401);
    expect(response.body.error.requestId).toEqual(response.headers["x-request-id"]);
    expect(response.text).not.toContain("private");
    const { token } = await tenant();
    for (const invalid of [{ ...draft, organizationId: randomUUID() }, { ...draft, tools: ["send_money"] }]) {
      await api.post("/v1/agents").set(bearer(token)).send(invalid).expect(400);
    }
    await api.post("/v1/agents").set(bearer(token)).type("json").send("{").expect(400);
    await api.get("/v1/unknown").expect(404);
  });

  it("scopes draft writes and immutable releases, including publication races", async () => {
    const a = await tenant(), b = await tenant();
    const { body } = await api.post("/v1/agents").set(bearer(a.token)).send(draft).expect(201);
    expect(body.version).toBe(0);
    const path = "/v1/agents/" + body.id;
    await api.get("/v1/agents").set(bearer(b.token)).expect(200, []);
    await api.patch(path).set(bearer(b.token)).send(draft).expect(404);
    await api.post(path + "/publish").set(bearer(b.token)).expect(404);
    await api.post("/v1/visitor-sessions").set(bearer(a.token)).send({ agentId: body.id }).expect(404);
    await api.post(path + "/publish").set(bearer(a.token)).expect(200);
    await api.patch(path).set(bearer(a.token)).send({ ...draft, name: "Draft 2" }).expect(200);
    const releases = await Promise.all([1, 2].map(() => api.post(path + "/publish").set(bearer(a.token)).expect(200)));
    expect(releases.map(r => r.body.version).sort()).toEqual([2, 3]);
    expect(await resolveAgent(a.organizationId, body.id, 1)).toMatchObject(draft);
    expect((await resolveAgent(a.organizationId, body.id)).name).toBe("Draft 2");
    await expect(resolveAgent(b.organizationId, body.id)).rejects.toMatchObject({ status: 404 });
  });

  it("restricts roles, rotation and revocation to the issuing tenant", async () => {
    const a = await tenant(), b = await tenant();
    const { body } = await api.post("/v1/members").set(bearer(a.token)).send({ role: "viewer" }).expect(201);
    const path = "/v1/members/" + body.memberId;
    await api.delete(path).set(bearer(b.token)).expect(200);
    await api.get("/v1/agents").set(bearer(body.token)).expect(200);
    await api.post("/v1/agents").set(bearer(body.token)).send(draft).expect(403);
    await api.post("/v1/members").set(bearer(body.token)).send({ role: "owner" }).expect(403);
    await api.delete("/v1/members/" + a.memberId).set(bearer(a.token)).expect(403);
    await api.delete(path).set(bearer(a.token)).expect(200);
    await api.get("/v1/agents").set(bearer(body.token)).expect(401);
  });

  it("describes both API generations without exposing tenant data", async () => {
    const { body } = await api.get("/v1/openapi.json").expect(200);
    expect(body.openapi).toBe("3.1.0");
    expect(body.paths["/api/contact"].post.operationId).toBe("submitContact");
    expect(body.paths["/v1/agents"].post.security).toEqual([{ bearerAuth: [] }]);
  });
});
