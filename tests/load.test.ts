import { once } from "node:events";
import { expect, it } from "vitest";
import { createKwsClient, streamEvents } from "../sdk";
import { createApp } from "../src/app";
import { createOrganization } from "../src/workforce/identity";

it("isolates answers, transcripts and usage across four concurrent mock chat streams", async () => {
  const server = createApp().listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing listener");
    const client = (token: string) => createKwsClient({
      baseUrl: "http://127.0.0.1:" + address.port,
      headers: { Authorization: "Bearer " + token },
    });
    async function tenant(name: string, text: string) {
      const owner = client((await createOrganization({ name })).token);
      const draft = await owner.POST("/v1/agents", {
        body: { name: "Support", instructions: "Use approved knowledge." },
      });
      if (!draft.data) throw new Error("Missing test agent");
      const agentId = draft.data.id;
      const release = await owner.POST("/v1/agents/{id}/publish", { params: { path: { id: agentId } } });
      expect(release.data?.version).toBe(1);
      const doc = await owner.POST("/v1/knowledge/documents", { body: { agentId, source: "Hours", text } });
      expect(doc.data?.version).toBe(1);
      async function session() {
        const grant = await owner.POST("/v1/visitor-sessions", { body: { agentId } });
        if (!grant.data) throw new Error("Missing visitor grant");
        const visitor = client(grant.data.token);
        const chat = await visitor.POST("/v1/conversations", { body: { agentId, channel: "chat" } });
        if (!chat.data) throw new Error("Missing conversation");
        return { visitor, id: chat.data.id, text };
      }
      return { owner, session };
    }

    const a = await tenant("Synthetic A", "The office opens at noon.");
    const b = await tenant("Synthetic B", "The office opens at sunrise.");
    // Unequal traffic makes swapped usage counters observable.
    const sessions = await Promise.all([a.session(), b.session(), a.session(), a.session()]);
    const durations: number[] = [];
    const turns = 5;
    for (let i = 0; i < turns; i++) {
      await Promise.all(sessions.map(async ({ visitor, id, text }) => {
        const start = performance.now();
        const turn = await visitor.POST("/v1/conversations/{id}/messages", {
          params: { path: { id } }, body: { message: "When does the office open?", key: "turn-" + i }, parseAs: "stream",
        });
        const events = [];
        for await (const event of streamEvents(turn.response)) events.push(event);
        durations.push(performance.now() - start);
        expect(events).toEqual([
          { event: "delta", data: { text } },
          { event: "delta", data: { text: " [Hours v1]" } },
          { event: "done", data: { conversationId: id } },
        ]);
      }));
    }

    for (const { visitor, id } of sessions) {
      const transcript = await visitor.GET("/v1/conversations/{id}", { params: { path: { id } } });
      expect(transcript.data?.messages).toHaveLength(2 * turns);
    }
    const denied = await b.owner.GET("/v1/conversations/{id}", { params: { path: { id: sessions[0].id } } });
    expect(denied.response.status).toBe(404);
    expect((await a.owner.GET("/v1/usage")).data?.counts.chatRequests).toBe(3 * turns);
    expect((await b.owner.GET("/v1/usage")).data?.counts.chatRequests).toBe(turns);

    durations.sort((a, b) => a - b);
    const percentile = (p: number) => Math.round(durations[Math.ceil(p * durations.length) - 1]);
    console.info("Loopback mock chat completion", {
      turns: durations.length, concurrency: sessions.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    });
  } finally {
    server.close();
  }
});
