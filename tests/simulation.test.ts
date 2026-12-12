import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";
import { SalesService } from "../src/workforce/sales";
import {
  discoverSynthetic, importResearch, simulationSweep, startSimulator,
} from "../src/workforce/sales/simulation";

const sales = new SalesService();
const campaign = { name: "Simulation", agentId: "fixture", budgetCents: 100, concurrency: 1 };
const now = "2020-01-01T00:00:00Z";
const grant = { kind: "requested_callback", channel: "voice", evidenceRef: "receipt" } as const;

async function due(org: string) {
  const { id: campaignId } = await sales.createCampaign(org, campaign);
  const [{ id: leadId }] = await discoverSynthetic(org);
  await sales.recordConsent(org, leadId, grant);
  await sales.scheduleCallback(org, { campaignId, leadId, scheduledAt: now, key: leadId });
  return { campaignId, leadId };
}

describe("permitted research", () => {
  it("accepts only owner-selected synthetic import and preserves prior opt-outs", async () => {
    const api = request(createApp());
    const { token, organizationId } = await createOrganization({ name: "Fixture" });
    const owner = { Authorization: "Bearer " + token };
    const member = await api.post("/v1/members").set(owner).send({ role: "operator" }).expect(201);
    const path = "/v1/research/import";
    const input = { source: "synthetic" };
    await api.post(path).set("Authorization", "Bearer " + member.body.token).send(input).expect(403);
    await api.post(path).set(owner).send({ ...input, organizationId: "other" }).expect(400);
    await api.post(path).set(owner).send({ source: "unknown" }).expect(400);
    const result = await api.post(path).set(owner).send(input).expect(200);
    expect(result.body).toHaveLength(3);
    for (const lead of result.body) {
      expect(lead).toMatchObject({ source: "research", stage: "research", eligible: false, permission: "none" });
      expect(lead).not.toHaveProperty("phone");
    }
    const { id } = result.body[0];
    const c = await sales.createCampaign(organizationId, campaign);
    await expect(sales.scheduleCallback(organizationId, {
      campaignId: c.id, leadId: id, key: id, scheduledAt: now,
    })).rejects.toMatchObject({ code: "PERMISSION_REQUIRED" });
    await sales.recordConsent(organizationId, id, { ...grant, kind: "opt_out" });
    const repeat = await api.post(path).set(owner).send(input).expect(200);
    expect(repeat.body[0]).toMatchObject({ id, eligible: false, permission: "opt_out" });
    expect(await sales.listLeads(organizationId)).toHaveLength(3);
  });

  it("validates the full bounded feed before admitting any candidate", async () => {
    const row = { phone: "+12025550111", businessName: "Example", sourceRef: "fixture" };
    for (const feed of [
      [row, { ...row, permission: "requested_callback" }],
      [row, { ...row, phone: "invalid" }],
      Array.from({ length: 11 }, () => row),
    ]) {
      await expect(importResearch("one", { candidates: async () => feed })).rejects.toThrow();
    }
    expect(await sales.listLeads("one")).toEqual([]);
  });
});

describe("offline sweeps", () => {
  it("consumes one valid receipt once, leaves future jobs alone and honors stop gates", async () => {
    const a = await due("one"), b = await due("two"), c = await due("three");
    await sales.stopCampaign("two", b.campaignId);
    await sales.recordConsent("three", c.leadId, { ...grant, kind: "opt_out", evidenceRef: "stop" });
    const [, future] = await discoverSynthetic("one");
    await sales.recordConsent("one", future.id, { ...grant, kind: "opt_in_enquiry", evidenceRef: "future" });
    await sales.scheduleCallback("one", {
      campaignId: a.campaignId, leadId: future.id, scheduledAt: "2099-01-01T00:00:00Z", key: future.id,
    });
    await simulationSweep(undefined, AbortSignal.abort());
    expect(await sales.getCampaign("one", a.campaignId)).toMatchObject({ queued: 2, simulated: 0 });
    await simulationSweep();
    await simulationSweep();
    expect(await sales.getCampaign("one", a.campaignId)).toMatchObject({ queued: 1, simulated: 1, spentCents: 25 });
    expect(await sales.recordConsent("one", a.leadId, grant)).toMatchObject({ permission: "consumed", eligible: false });
    expect(await sales.listJobs("two", b.campaignId)).toMatchObject([{ status: "cancelled" }]);
    expect(await sales.listJobs("three", c.campaignId)).toMatchObject([{ status: "cancelled" }]);
  });

  it("visits the next page across organizations and wraps without double spending", async () => {
    const campaigns = await Promise.all(Array.from({length: 17}, (_, index) =>
      sales.createCampaign("tenant-" + index, campaign).then(c => ({ id: c.id, org: "tenant-" + index }))));
    campaigns.sort((a, b) => a.id < b.id ? -1 : 1);
    const first = campaigns[0], last = campaigns[16];
    await due(first.org);
    await due(last.org);
    const cursor = await simulationSweep();
    expect(cursor).toBe(campaigns[15].id);
    expect((await sales.summary(first.org)).simulated).toBe(1);
    expect((await sales.summary(last.org)).simulated).toBe(0);
    expect(await simulationSweep(cursor)).toBeUndefined();
    expect((await sales.summary(last.org)).simulated).toBe(1);
    await simulationSweep();
    expect((await sales.summary(first.org)).simulated).toBe(1);
  });

  it("cancels the automatic poll before dispatch when shutdown starts", async () => {
    const { campaignId } = await due("one");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const stop = startSimulator();
      expect(vi.getTimerCount()).toBe(1);
      stop();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(30_000);
    } finally {
      vi.useRealTimers();
    }
    expect(await sales.getCampaign("one", campaignId)).toMatchObject({ queued: 1, simulated: 0 });
  });
});
