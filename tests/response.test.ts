import { randomUUID } from "node:crypto";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";
import { WorkforceRuntime } from "../src/workforce/runtime";

it("sends only contracted transcript fields and fails closed on a malformed result", async () => {
  const { token } = await createOrganization({ name: "Synthetic privacy check" });
  const runtime = new WorkforceRuntime();
  const api = request(createApp(undefined, runtime));
  const id = randomUUID();
  const path = "/v1/conversations/" + id;
  const visible = {
    id, agentId: randomUUID(), version: 1, channel: "chat" as const, status: "open" as const,
    messages: [{ role: "user" as const, text: "Synthetic question" }], summary: "",
  };
  // A storage adapter may accidentally return metadata on an otherwise valid receipt.
  const internal = { ...visible.messages[0], keyHash: "synthetic-private-field" };
  vi.spyOn(runtime.conversations, "get")
    .mockResolvedValueOnce({ ...visible, messages: [internal] })
    .mockResolvedValueOnce({ ...visible, messages: [{ ...internal, text: "" }] });
  const read = () => api.get(path).set("Authorization", "Bearer " + token);
  await read().expect(200, visible);

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = await read().expect(500);
  expect(failure.body.error.code).toBe("INTERNAL_ERROR");
  expect(failure.text).not.toContain(internal.keyHash);
  expect(JSON.stringify(log.mock.calls)).not.toContain(internal.keyHash);
});
