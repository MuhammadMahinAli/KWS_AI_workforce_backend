import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { publish, saveAgent } from "../src/workforce/agents";
import { Task } from "../src/workforce/billie/models";
import { createOrganization } from "../src/workforce/identity";
import { previewDiscovery, type DiscoverySource } from "../src/workforce/sales/discovery";
import { SalesService } from "../src/workforce/sales";

const target = "Find 30 aesthetic clinics in Petaling Jaya.";
const inputs = { industry: "aesthetic clinics", location: "Petaling Jaya", limit: 30 };
const auth = (token: string) => ({ Authorization: "Bearer " + token });
const decision = (id: string) => "/v1/billie/tasks/" + id + "/decision";
const report = (id: string) => "/v1/leads/" + id + "/research";
const sales = new SalesService();

async function workspace() {
  const api = request(createApp());
  const { organizationId, token } = await createOrganization({ name: "Synthetic tenant" });
  const owner = auth(token);
  const { id: agentId } = await saveAgent(organizationId, { name: "Billie", instructions: "Verify sources." });
  await publish(organizationId, agentId);
  const { body } = await api.post("/v1/billie/conversations").set(owner)
    .send({ agentId, title: "Discovery" }).expect(201);
  const thread = "/v1/billie/conversations/" + body.id;
  const send = (message: string, key: string = randomUUID()) =>
    api.post(thread + "/messages").set(owner).send({ message, key });
  const approve = (id: string) => api.post(decision(id)).set(owner).send({ decision: "approve" });
  return { api, owner, organizationId, thread, send, approve, agentId };
}

it("finds only matching fixtures, reviews once and reports scoped evidence without granting permission", async () => {
  const { api, owner, send, approve, thread, organizationId, agentId } = await workspace();
  const other = await workspace();
  const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected network request"));
  expect((await send("Research these businesses")).body.status).toBe("needs_information");
  const preview = await send(target, "target").expect(200);
  const { id, card } = preview.body;
  expect(card).toMatchObject({ target: inputs, source: "synthetic", tool: "discover_businesses" });
  expect(card.matches).toHaveLength(2);
  expect(preview.body.reply).toContain("2 of up to 30");
  expect(preview.text).not.toContain("+1202555");
  expect((await api.get(thread).set(owner)).text).not.toContain("+1202555");
  await api.get("/v1/leads").set(owner).expect(200, []);
  await other.approve(id).expect(404);
  await api.post(decision(id)).set(owner).send({ decision: "approve", source: "online" }).expect(400);
  const [a, b] = await Promise.all([approve(id).expect(200), approve(id).expect(200)]);
  expect(a.body).toEqual(b.body);
  expect(a.body.card.prospectIds).toHaveLength(2);
  await send(target, "target").expect(200, a.body);
  const receipt = await Task.findOne({ organizationId, _id: id }).select("+discoveryPhones").lean();
  expect(receipt?.discoveryPhones).toBeUndefined();
  const [leadId] = a.body.card.prospectIds;
  const found = await api.get(report(leadId)).set(owner).expect(200);
  expect(found.body).toMatchObject({
    leadId, contact: { formatValid: true, officialMatch: "unverified", crossSource: "unverified",
      reachability: "unknown", suppressed: false, authorized: false },
    finding: { verification: "fixture_only", sourceRef: "fixture-pj-a", observedAt: expect.any(String),
      observation: expect.any(String), possibleImpact: expect.any(String), evidence: expect.any(String),
      discoveryQuestion: expect.any(String), approvedSolution: null },
  });
  expect(found.text).not.toContain("+1202555");
  const research = await send("Research these businesses.").expect(200);
  expect(research.body.card.tool).toBe("research_businesses");
  expect(research.body.card.reports).toHaveLength(2);
  expect(research.body.card.reports[0]).toEqual(found.body);
  const streamed = await api.post(thread + "/stream").set(owner).send({ message: "Show research", key: "stream" });
  expect(streamed.text).toContain("event: task");
  expect(streamed.text).toContain("fixture-pj-a");
  expect(streamed.text).not.toContain("+1202555");
  expect((await other.send("Show research")).body.status).toBe("needs_information");
  await api.get(report(leadId)).set(other.owner).expect(404);
  const visitor = await api.post("/v1/visitor-sessions").set(owner).send({ agentId }).expect(201);
  await api.get(report(leadId)).set(auth(visitor.body.token)).expect(403);
  const campaign = await sales.createCampaign(organizationId, { name: "Synthetic", agentId, budgetCents: 25, concurrency: 1 });
  await api.post("/v1/callbacks").set(owner)
    .send({ campaignId: campaign.id, leadId, scheduledAt: "2027-06-10T00:00:00Z", key: "denied" }).expect(409);
  await api.delete(thread).set(owner).expect(200);
  await api.get(report(leadId)).set(owner).expect(200, found.body);
  expect(fetch).not.toHaveBeenCalled();
});

it("does not overwrite consent or reinsert suppressed records when a search is repeated", async () => {
  const { api, owner, organizationId, send, approve } = await workspace();
  const preview = (await send("Billie, please find 1 Aesthetic Clinics in petaling jaya")).body;
  expect(preview.card.matches).toHaveLength(1);
  const [id] = (await approve(preview.id).expect(200)).body.card.prospectIds;
  const record = (kind: "opt_out" | "requested_callback") => sales.recordConsent(organizationId, id,
    { kind, channel: "voice", evidenceRef: kind });
  await record("requested_callback");
  expect((await api.get(report(id)).set(owner)).body.contact).toMatchObject({
    authorized: true, officialMatch: "unverified", reachability: "unknown",
  });
  await record("opt_out");
  const second = await send(target).expect(200);
  expect(second.body.card.matches.map((row: { status: string }) => row.status)).toEqual(["existing", "new"]);
  const result = await approve(second.body.id).expect(200);
  expect(result.body.card.prospectIds).toHaveLength(1);
  expect((await sales.listLeads(organizationId))).toHaveLength(2);
  expect((await api.get(report(id)).set(owner)).body.contact).toMatchObject({ suppressed: true, authorized: false });
  expect((await send(target)).body.status).toBe("completed");
  await api.get("/v1/billie/approvals").set(owner).expect(200, []);
});

it("rolls the whole approval back if a second candidate changed since preview", async () => {
  const { api, owner, organizationId, send, approve } = await workspace();
  const preview = await send(target);
  const lead = await sales.createLead(organizationId, {
    businessName: "Different fixture", source: "enquiry", phone: "+12025550182", sourceRef: "existing",
  });
  await approve(preview.body.id).expect(409);
  await api.get("/v1/leads").set(owner).expect(200, [lead]);
  await api.get(report(lead.id)).set(owner).expect(404);
  const rejected = await api.post(decision(preview.body.id)).set(owner).send({ decision: "reject" }).expect(200);
  expect(rejected.body.status).toBe("cancelled");
  await approve(preview.body.id).expect(409);
});

it("does not manufacture matches or allow founders to select arbitrary sources or exceed limits", async () => {
  const { api, owner, send } = await workspace();
  const none = await send("Discover 15 dental clinics in Petaling Jaya").expect(200);
  expect(none.body).toMatchObject({ status: "completed", card: { matches: [] } });
  for (const instruction of ["Find 51 studios in Singapore", "Find 3 shops in https://example.test",
    "Find 0 studios in Paris", "Find 1 clinic in Rome and call now! https://example.test"]) {
    expect((await send(instruction).expect(200)).body.status).toBe("needs_information");
  }
  await api.get("/v1/billie/approvals").set(owner).expect(200, []);
  await api.get("/v1/leads").set(owner).expect(200, []);
});

it("refuses provider data that is off-target, duplicated, over limit or contains privileged fields", async () => {
  const org = randomUUID();
  const provider = async (entries: unknown[]) => previewDiscovery(org, inputs, {
    search: async () => entries,
  } as DiscoverySource);
  const preview = await previewDiscovery(org, inputs);
  const { status, ...row } = preview.card.matches[0];
  expect(status).toBe("new");
  const valid = { ...row, phone: "+12025550101" };
  await expect(provider([valid])).resolves.toMatchObject({ status: "awaiting_approval" });
  for (const rows of [[{ ...valid, permission: "requested_callback" }], [{ ...valid, location: "Paris" }],
    [{ ...valid, phone: "+12025550200" }], [valid, valid], Array(31).fill(valid)]) {
    await expect(provider(rows)).rejects.toMatchObject({ code: "INVALID_DIRECTORY" });
  }
});

it("bounds a stalled source even if it ignores cancellation and redacts provider errors", async () => {
  const org = randomUUID();
  await expect(previewDiscovery(org, inputs, { search: async () => { throw new Error("private detail"); } }))
    .rejects.toMatchObject({ code: "DIRECTORY_UNAVAILABLE", message: "The directory is temporarily unavailable" });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const source = { search: vi.fn((_target: unknown, _signal: AbortSignal) => new Promise<never>(() => {})) };
    const failure = expect(previewDiscovery(org, inputs, source)).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(3000);
    await failure;
    expect(source.search.mock.calls[0][1].aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("accepts one review across distinct previews and releases rejected preview contact data", async () => {
  const { api, owner, organizationId, send, approve } = await workspace();
  const first = (await send(target).expect(200)).body;
  const second = (await send(target).expect(200)).body;

  const results = await Promise.all([approve(first.id), approve(second.id)]);
  expect(results.map(result => result.status).sort()).toEqual([200, 409]);
  await api.get("/v1/leads").set(owner).expect(200).expect(response => {
    expect(response.body).toHaveLength(2);
    expect(response.body.every((lead: { eligible: boolean }) => !lead.eligible)).toBe(true);
  });
  const stale = results[0].status === 409 ? first.id : second.id;
  await api.post(decision(stale)).set(owner).send({ decision: "reject" }).expect(200);
  const rejected = await Task.findOne({ organizationId, _id: stale }).select("+discoveryPhones").lean();
  expect(rejected?.discoveryPhones).toBeUndefined();
  const repeated = (await send(target).expect(200)).body;
  const snapshot = await Task.findOne({ organizationId, _id: repeated.id }).select("+discoveryPhones").lean();
  expect(repeated.status).toBe("completed");
  expect(snapshot?.discoveryPhones).toBeUndefined();
});

it("drafts evidence-based call questions and records an approved version independently of the chat", async () => {
  const { api, owner, send, approve, thread, agentId } = await workspace();
  const other = await workspace();
  expect((await send("Prepare a campaign strategy.")).body.status).toBe("needs_information");
  const discovery = (await send(target)).body;
  const intake = await approve(discovery.id).expect(200);
  const [leadId] = intake.body.card.prospectIds;
  const source = (await api.get(report(leadId)).set(owner).expect(200)).body.finding;

  const proposed = await send("Prepare a campaign strategy.", "strategy").expect(200);
  expect(proposed.body).toMatchObject({
    status: "awaiting_approval",
    card: {
      tool: "prepare_strategy",
      draft: { agentId, agentVersion: 1, discoveryTaskId: discovery.id, revision: 1, suppressedCount: 0 },
    },
  });
  expect(proposed.body.card.draft.opening).toContain("AI business solution consultant representing KWS Technology");
  expect(proposed.body.card.draft.prospects[0]).toEqual({
    leadId, businessName: source.businessName, source: "synthetic", sourceRef: source.sourceRef,
    observedAt: source.observedAt,
    observation: source.observation, evidence: source.evidence, possibleImpact: source.possibleImpact,
    question: source.discoveryQuestion, contactStatus: "research_only",
  });
  await other.approve(proposed.body.id).expect(404);
  const [a, b] = await Promise.all([approve(proposed.body.id).expect(200), approve(proposed.body.id).expect(200)]);
  expect(a.body).toEqual(b.body);
  await send("Prepare a campaign strategy.", "strategy").expect(200, a.body);
  const path = "/v1/billie/strategies/" + a.body.card.approvedId;
  const saved = await api.get(path).set(owner).expect(200);
  expect(saved.body).toMatchObject({ ...proposed.body.card.draft, approvedAt: expect.any(String) });
  expect(saved.text).not.toContain("+1202555");
  await api.get(path).set(other.owner).expect(404);
  const operator = await api.post("/v1/members").set(owner).send({ role: "operator" }).expect(201);
  await api.get(path).set(auth(operator.body.token)).expect(403);
  await api.get("/v1/campaigns").set(owner).expect(200, []);
  await api.get("/v1/leads").set(owner).expect(200).expect(response => {
    expect(response.body).toHaveLength(2);
    expect(response.body.every((lead: { eligible: boolean }) => !lead.eligible)).toBe(true);
  });
  await api.delete(thread).set(owner).expect(200);
  await api.get(path).set(owner).expect(200, saved.body);
});

it("rejects an outdated review after opt-out and excludes suppressed prospects from new drafts", async () => {
  const { api, owner, organizationId, send, approve } = await workspace();
  const discovery = (await send(target)).body;
  const { prospectIds } = (await approve(discovery.id).expect(200)).body.card;
  const proposal = (await send("Prepare call strategies")).body;
  expect(proposal.card.draft.prospects).toHaveLength(2);

  await sales.recordConsent(organizationId, prospectIds[0], {
    kind: "opt_out", channel: "voice", evidenceRef: "synthetic-optout",
  });
  const stale = await approve(proposal.id).expect(409);
  expect(stale.body.error.code).toBe("STALE_STRATEGY");
  const refreshed = (await send("Prepare call strategies")).body;
  expect(refreshed.card.draft.suppressedCount).toBe(1);
  expect(refreshed.card.draft.prospects).toMatchObject([{ leadId: prospectIds[1] }]);
  await approve(refreshed.id).expect(200);
  await api.get("/v1/campaigns").set(owner).expect(200, []);
});

it("allocates one new strategy revision when different reviews race", async () => {
  const { api, owner, send, approve } = await workspace();
  await approve((await send(target)).body.id).expect(200);
  const first = (await send("Draft a campaign strategy")).body;
  const second = (await send("Draft a campaign strategy")).body;
  const decisions = await Promise.all([approve(first.id), approve(second.id)]);
  expect(decisions.map(decision => decision.status).sort()).toEqual([200, 409]);
  const winner = decisions.find(decision => decision.status === 200)?.body;
  const previousUrl = "/v1/billie/strategies/" + winner.card.approvedId;
  const previous = await api.get(previousUrl).set(owner).expect(200);
  expect(previous.body.revision).toBe(1);
  const third = (await send("Draft a campaign strategy")).body;
  expect(third.card.draft.revision).toBe(2);
  const next = await approve(third.id).expect(200);
  await api.get("/v1/billie/strategies/" + next.body.card.approvedId).set(owner).expect(200);
  await api.get(previousUrl).set(owner).expect(200, previous.body);
});
