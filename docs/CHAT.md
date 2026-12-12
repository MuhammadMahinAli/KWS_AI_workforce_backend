# Chat and approved knowledge

The chat module provides a tenant-scoped plain-text stream for website chat and voice replies. The default adapter works offline. Its extractive answers and small English synonym list are deterministic test fixtures. A matching reply quotes the best matching chunk and cites its source and revision. An unknown question offers human help.

## Service contract

The caller authenticates the user, resolves the organization and published agent on the server, and authorizes each operation. Only a trusted editor may approve or revoke knowledge. The model receives no database credentials or executable tools. Treat every returned string as plain text, including quoted source content.

```ts
import { ChatService } from "./src/workforce/chat";

const chat = new ChatService();
const scope = { organizationId: "synthetic", agentId: "demo" };
const revision = await chat.putDocument(scope, {
  source: "Opening hours",
  text: "Our test office opens at 10 AM UTC.",
});
for await (const text of chat.stream(scope, {
  instructions: "Answer questions about our test office.",
  history: [],
  message: "What are the opening hours?",
  signal: new AbortController().signal,
})) {
  process.stdout.write(text);
}
await chat.revokeDocument(scope, revision.id);
```

In a server handler, supply the most recent completed messages for that session and an abort signal tied to disconnect or interruption. Keep partial output provisional. A failed or cancelled stream cannot confirm a tool action. Booking, consent and outreach decisions require independently validated business operations.

## Storage and retrieval limits

- The service scopes every database operation by organization and agent. Create the Mongoose indexes before accepting writes. The unique source key prevents duplicate active copies. A source label is case-sensitive, trimmed and limited to 160 characters.
- Each approval accepts up to 8,000 characters of plain text. The service splits text into at most ten chunks of up to 1,000 Unicode code points and embeds them sequentially under a shared 30-second deadline. Identical content in the same embedding space reuses its revision. Concurrent conflicting edits fail with HTTP 409 at the API boundary.
- Replacing a source rotates its UUID and increments the version. Revoking the current UUID clears its chunks, vectors and digest, retaining the source label and revision metadata. A stale UUID cannot revoke a replacement. Revocation affects future retrieval. It cannot recall already transmitted text or remove historical messages.
- The MVP scores the 20 most recently updated active sources in the configured embedding space. For larger corpora, use an indexed retrieval adapter before onboarding. Changing embedding models requires reapproving and embedding the source material. Keep the originals securely outside this retrieval store.
- Retrieval weights token overlap and cosine similarity equally. The top three matching chunks are evidence. The semantic threshold of 0.55 is provisional and needs evaluation with representative approved questions. Simple follow-ups reuse the last user question for lookup. Replies use the latest eight messages, capped at 1,000 characters each for Gemini. A chat turn has a 30-second deadline and an 8,192-character response limit.

## Optional Gemini adapter

Supply a server-side secret through a deployment secret manager. The library never reads environment variables automatically. An example composition root can pass `GEMINI_API_KEY` into `new ChatService(new GeminiAdapter({ apiKey }))` after an explicit opt-in. Keep the default offline adapter for automated tests. Configure privacy, provider region, quotas and spending controls before enabling any billable connection.

The adapter sends approved text to Gemini Embedding 2 and requests 768 dimensions per chunk. Generation uses the Gemini 3.5 Flash-Lite model by default, with an optional server-configured model name. Requests go to the fixed Google endpoint over HTTPS. Explicit rate-limit responses with a short retry delay permit one retry. Other errors or interrupted streams fail without replay. The server excludes thought text from output and requires a completed generation.

The prompt separates instructions from untrusted history and evidence. This improves grounding but cannot guarantee factuality or prevent every injection. Evaluate answers, citations, privacy, latency and cost with approved data before live use.

Run `npm test -- tests/chat.test.ts` for synthetic MongoDB and mocked-provider checks. No live Gemini verification has been performed.

Official references consulted 2026-12-11 include [Gemini content generation](https://ai.google.dev/api/generate-content), [embedding formats](https://ai.google.dev/gemini-api/docs/embeddings) and the [model catalogue](https://ai.google.dev/gemini-api/docs/models).

## HTTP entry points

POST /v1/knowledge/documents as an owner with agentId, source and text. POST /v1/knowledge/documents/{id}/revoke with the same agentId to revoke. POST /v1/conversations with the published agentId and channel chat or voice. POST /v1/conversations/{id}/messages with message and a client-generated key. Parse the text/event-stream as delta, done or error events. Wait for done before treating a turn as committed.

GET the conversation by ID for its transcript. GET /v1/conversations/{id}/events for status snapshots every two seconds, reconnecting after 30 seconds. POST /v1/conversations/{id}/close creates an extractive summary using the final two messages. Transcripts expire 30 days after creation, with at most 128 messages per conversation. GET /v1/usage returns UTC-day counts and caps. Counts represent attempts, including retries and failures, rather than provider invoices.
