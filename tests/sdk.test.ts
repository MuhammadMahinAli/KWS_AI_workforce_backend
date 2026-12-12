import { once } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createKwsClient, streamEvents } from "../sdk";
import specification from "../sdk/openapi.json";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";

const baseUrl = "https://api.example.test";
const headers = { "Content-Type": "text/event-stream; charset=utf-8" };

async function collect(response: Response) {
  const events = [];
  for await (const event of streamEvents(response)) events.push(event);
  return events;
}

describe("typed website client", () => {
  it("streams a visitor turn through the Express API with the offline provider", async () => {
    const server = createApp().listen(0, "127.0.0.1");
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing listener");
      const response = await fetch("http://127.0.0.1:" + address.port + "/v1/openapi.json");
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-expose-headers")).toContain("Retry-After");
      expect(await response.json()).toEqual(specification);
      const client = (token: string) => createKwsClient({
        baseUrl: "http://127.0.0.1:" + address.port,
        headers: { Authorization: "Bearer " + token },
      });
      const owner = client((await createOrganization({ name: "Synthetic SDK" })).token);
      const draft = await owner.POST("/v1/agents", {
        body: { name: "Demo", instructions: "Use approved knowledge." },
      });
      if (!draft.data) throw new Error("Could not create agent");
      expect(draft.data.tools.length).toBe(0);
      const agentId = draft.data.id;
      const release = await owner.POST("/v1/agents/{id}/publish", { params: { path: { id: agentId } } });
      expect(release.data?.version).toBe(1);
      const grant = await owner.POST("/v1/visitor-sessions", { body: { agentId } });
      if (!grant.data) throw new Error("Could not issue visitor session");
      const visitor = client(grant.data.token);
      expect((await visitor.GET("/v1/campaigns")).error?.error.code).toBe("FORBIDDEN");
      const chat = await visitor.POST("/v1/conversations", { body: { agentId, channel: "chat" } });
      if (!chat.data) throw new Error("Could not start chat");
      const params = { path: { id: chat.data.id } };
      const turn = await visitor.POST("/v1/conversations/{id}/messages", {
        params, body: { message: "Opening hours?", key: "first-turn" }, parseAs: "stream",
      });
      const events = await collect(turn.response);
      expect(events[0]).toMatchObject({ event: "delta", data: { text: expect.any(String) } });
      expect(events.at(-1)).toEqual({ event: "done", data: { conversationId: chat.data.id } });
      const transcript = await visitor.GET("/v1/conversations/{id}", { params });
      expect(transcript.data?.messages).toMatchObject([{ role: "user" }, { role: "assistant" }]);
    } finally {
      server.close();
    }
  });

  it("submits a legacy contact with cookies disabled by default", async () => {
    const contact = { fullName: "Synthetic", workEmail: "contact@example.test", message: "Hello" };
    const client = createKwsClient({
      baseUrl,
      async fetch(request) {
        expect(request.credentials).toBe("omit");
        expect(request.url).toBe(baseUrl + "/api/contact");
        expect(await request.json()).toEqual(contact);
        return Response.json({ success: true, message: "Received", id: "synthetic" }, { status: 201 });
      },
    });
    const result = await client.POST("/api/contact", { body: contact });
    expect(result.data?.id).toBe("synthetic");
  });

  it("preserves typed errors and allows explicit legacy cookie authentication", async () => {
    const client = createKwsClient({
      baseUrl, credentials: "include",
      async fetch(request) {
        expect(request.credentials).toBe("include");
        return Response.json({ success: false, message: "Unauthorized" }, { status: 401 });
      },
    });
    const result = await client.GET("/api/admin/me");
    expect(result.response.status).toBe(401);
    expect(result.error?.message).toBe("Unauthorized");
  });

  it("sends bearer authentication, path parameters and an idempotent chat turn through fetch", async () => {
    const body = { message: "Show opening hours", key: "synthetic-turn" };
    const client = createKwsClient({
      baseUrl,
      headers: { Authorization: "Bearer synthetic" },
      async fetch(request) {
        expect(request.method).toBe("POST");
        expect(request.url).toBe(baseUrl + "/v1/conversations/demo/messages");
        expect(request.headers.get("Authorization")).toBe("Bearer synthetic");
        expect(await request.json()).toEqual(body);
        return new Response('event: done\ndata: {"conversationId":"demo"}\n\n', { headers });
      },
    });
    const result = await client.POST("/v1/conversations/{id}/messages", {
      params: { path: { id: "demo" } }, body, parseAs: "stream",
    });
    expect(await collect(result.response)).toEqual([{ event: "done", data: { conversationId: "demo" } }]);
  });
});

describe("KWS streaming responses", () => {
  it("handles split UTF-8, CRLF, multiple records, comments and multiline data", async () => {
    const text = ': heartbeat\r\nevent: delta\r\ndata: {\r\ndata: "text":"👋"}\r\n\r\ndata: 42\r\r';
    const bytes = new TextEncoder().encode(text);
    const response = new Response(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }), { headers });
    expect(await collect(response)).toEqual([
      { event: "delta", data: { text: "👋" } },
      { event: "message", data: 42 },
    ]);
  });

  it("stops reading when the caller exits early", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 1\n\ndata: 2\n\n"));
      },
      cancel,
    }), { headers });
    for await (const event of streamEvents(response)) {
      expect(event.data).toBe(1);
      break;
    }
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
  });

  it.each([
    ["data: sensitive-test-text\n\n", "Invalid KWS event JSON"],
    ["data: {}\n", "Incomplete KWS event"],
    ["data: " + "a".repeat(262145), "KWS event too large"],
  ])("rejects unusable records without echoing their contents ($#)", async (text, reason) => {
    await expect(collect(new Response(text, { headers }))).rejects.toThrow(new Error(reason));
  });

  it("rejects errors or unexpected media types", async () => {
    await expect(collect(new Response(null, { headers, status: 403 }))).rejects.toThrow("403");
    await expect(collect(Response.json({}))).rejects.toThrow("Expected a KWS event stream");
  });
});
