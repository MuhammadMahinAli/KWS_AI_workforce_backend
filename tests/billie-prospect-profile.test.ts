import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";

const phone = "+12025550184";
async function fixture() {
  const api = request(createApp());
  const { token } = await createOrganization({ name: "Synthetic profile tenant" });
  const owner = { Authorization: "Bearer " + token };
  const { body } = await api.post("/v1/leads").set(owner).send({
    businessName: "Synthetic studio", phone, sourceRef: "fixture", source: "research",
  }).expect(201);
  const lead = "/v1/leads/" + body.id;
  return { api, owner, lead, profile: lead + "/profile" };
}

const source = (kind: "official" | "independent", url: string, observedPhone = phone) => ({
  kind, source: url, observedPhone, observedAt: new Date(Date.now() - 60_000).toISOString(),
});

it("stores maintained profiles and staff phone evidence with authorization and reachability independent", async () => {
  const { api, owner, profile, lead } = await fixture();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline test"));
  const first = await api.get(profile).set(owner).expect(200);
  expect(first.body).toMatchObject({
    revision: 0, checks: { authorized: false, phoneFormatValid: true, officialNumber: "unverified", reachability: "unknown" },
  });
  const details = {
    industry: "Aesthetic clinics", country: "MY", website: "https://studio.example.test",
    preferredLanguage: "ms", operatingStatus: "operating", notes: "Synthetic profile reminder",
  };
  const official = source("official", "https://studio.example.test/contact");
  const relatedHost = source("independent", "https://directory.studio.example.test/entry");
  const mismatch = source("independent", "https://examples.test/listing", "+12025550185");
  const saved = await api.patch(profile).set(owner).send({
    revision: 0, details, evidence: [official, relatedHost, mismatch],
  }).expect(200);
  expect(saved.body).toMatchObject({
    revision: 1, details, checks: {
      officialNumber: "staff_match", independentNumber: "unverified", reachability: "unknown", authorized: false,
    },
  });
  expect(saved.text).not.toContain(phone);
  expect(saved.text).not.toContain(mismatch.observedPhone);
  expect(saved.body.details.evidence[2].numberMatches).toBe(false);
  const independent = source("independent", "https://examples.test/listing");
  await api.patch(profile).set(owner).send({ revision: 1, details, evidence: [official, independent] }).expect(200)
    .expect(response => expect(response.body.checks.independentNumber).toBe("staff_match"));
  expect((await api.get(lead).set(owner).expect(200)).body).toMatchObject({ eligible: false, stage: "research" });

  await api.post(lead + "/consent").set(owner).send({
    kind: "requested_callback", channel: "voice", evidenceRef: "synthetic-record",
  }).expect(200);
  expect((await api.get(profile).set(owner).expect(200)).body.checks).toMatchObject({
    authorized: true, independentNumber: "staff_match", reachability: "unknown",
  });
  await api.post(lead + "/consent").set(owner).send({
    kind: "opt_out", channel: "voice", evidenceRef: "stop",
  }).expect(200);
  expect((await api.get(profile).set(owner).expect(200)).body.checks).toMatchObject({
    authorized: false, suppressed: true, officialNumber: "staff_match",
  });
  expect(fetch).not.toHaveBeenCalled();
});

it("validates profile updates, serializes races and restricts notes to authorized staff", async () => {
  const a = await fixture();
  const b = await fixture();
  const update = { revision: 0, details: { nextAction: "Review hours" } };
  await a.api.get(a.profile).set(b.owner).expect(404);
  await a.api.patch(a.profile).set(b.owner).send(update).expect(404);
  const viewOnly = await a.api.post("/v1/members").set(a.owner).send({ role: "viewer" }).expect(201);
  const viewToken = { Authorization: "Bearer " + viewOnly.body.token };
  await a.api.get(a.profile).set(viewToken).expect(403);
  await a.api.patch(a.profile).set(viewToken).send(update).expect(403);
  await a.api.patch(a.profile).set(a.owner).send({ ...update, details: { authorized: true } }).expect(400);
  await a.api.patch(a.profile).set(a.owner).send({ ...update, details: { website: "https://owner:code@example.test" } }).expect(400);
  const citation = source("official", "https://studio.example.test/");
  await a.api.patch(a.profile).set(a.owner).send({ ...update, evidence: [citation, citation] }).expect(409);
  await a.api.patch(a.profile).set(a.owner).send({
    ...update, evidence: [{ ...citation, observedAt: "2090-01-01T00:00:00.000Z" }],
  }).expect(409);
  const writes = await Promise.all([
    a.api.patch(a.profile).set(a.owner).send(update),
    a.api.patch(a.profile).set(a.owner).send({ ...update, details: { nextAction: "Review website" } }),
  ]);
  expect(writes.map(result => result.status).sort()).toEqual([200, 409]);
  expect((await a.api.get(a.profile).set(a.owner).expect(200)).body.revision).toBe(1);
});
