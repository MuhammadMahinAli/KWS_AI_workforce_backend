# Website and mobile integration

The [OpenAPI 3.1 document](../sdk/openapi.json) describes HTTP routes. The [TypeScript client](../sdk/index.ts) uses [generated request and response types](../sdk/schema.d.ts). Copy the SDK directory into a TypeScript application with `openapi-fetch` installed at the version pinned in this repository. No backend code or Node.js secrets belong in the browser bundle. Mobile runtimes need Fetch, readable response streams, TextDecoder and WebSocket support.

Use the API origin as `baseUrl`. The generated paths include `/api` or `/v1`. Use HTTPS and WSS outside local development. Set the backend's `FRONTEND_ORIGIN` to the exact website origin and allow the API endpoints in the site's connect policy.

## Website forms

The client omits cookies by default and refuses redirects. Use a separate client with `credentials: "include"` only for same-site legacy admin workflows. Confirm legacy error responses through `result.error`. A successful demo form submission records an enquiry only.

```ts
import { createKwsClient } from "./sdk";

const forms = createKwsClient({ baseUrl: "https://api.example.test" });
const result = await forms.POST("/api/contact", {
  body: { fullName: "Synthetic Visitor", workEmail: "visitor@example.test", message: "Demo details" },
});
if (result.error) throw new Error(result.error.message);
```

For a mock screen, inject a fetch function. This example cannot send a form or contact a customer.

```ts
const mock = createKwsClient({
  baseUrl: "https://api.example.test",
  fetch: async () => Response.json(
    { success: true, id: "0123456789abcdef01234567", message: "Demo request received" },
    { status: 201 },
  ),
});
await mock.POST("/api/demo", { body: { fullName: "Demo", email: "demo@example.test" } });
```

## Obtain visitor access on the website server

The website server authenticates its user or limits abuse for anonymous traffic. It chooses a published agent from trusted site configuration and requests a visitor credential with a server-side operator credential. Rate-limit this exchange and return only the short-lived visitor token, its expiry and the selected agent ID. Set `Cache-Control: no-store`. Never forward operator or owner credentials to visitors. Keep visitor tokens in memory. Avoid logs, URLs and persistent browser storage. Start a fresh session on expiry.

```ts
// Server only
const server = createKwsClient({
  baseUrl,
  headers: { Authorization: `Bearer ${operatorToken}` },
});
const issued = await server.POST("/v1/visitor-sessions", { body: { agentId } });
if (!issued.data) throw new Error("Visitor session unavailable");
const { token, expiresAt } = issued.data;
```

## Stream a chat turn

Use a fresh client per visitor. Keep the same conversation ID across turns and one key per user submission. Reuse that key on retries of the same turn. The client never retries automatically. Use an AbortController to stop a turn on navigation or cancellation. Disable proxy buffering for streaming routes.

```ts
import { createKwsClient, streamEvents } from "./sdk";

const visitor = createKwsClient({ baseUrl, headers: { Authorization: `Bearer ${token}` } });
const chat = await visitor.POST("/v1/conversations", { body: { agentId, channel: "chat" } });
if (!chat.data) throw new Error("Could not start chat");

const cancel = new AbortController();
const key = crypto.randomUUID();
const turn = await visitor.POST("/v1/conversations/{id}/messages", {
  params: { path: { id: chat.data.id } },
  body: { message: "What are your opening hours?", key },
  parseAs: "stream",
  signal: cancel.signal,
});
if (!turn.response.ok) throw new Error(`Chat request failed (${turn.response.status})`);
let complete = false;
for await (const { event, data } of streamEvents(turn.response)) {
  if (event === "error") throw new Error("Reply interrupted");
  if (event === "delta" && data && typeof data === "object" &&
      "text" in data && typeof data.text === "string") {
    outputElement.append(document.createTextNode(data.text));
  }
  if (event === "done") complete = true;
}
if (!complete) throw new Error("Incomplete reply");
```

The SSE reader parses UTF-8 JSON and yields an event name and an unknown payload. Validate data before displaying it. Render model output as plain text. Treat partial replies as provisional. On ordinary HTTP errors, use the status and X-Request-ID for support. Avoid recording tokens, transcripts or request bodies. On rate limiting, honor Retry-After. Authenticated GET status streams also use `parseAs: "stream"` and `streamEvents` so the bearer header is retained.

## Track conversation and campaign status

Use the same visitor client to monitor that visitor's conversation. Each `snapshot` contains the conversation ID, status and message count. The server sends an initial snapshot, then updates every two seconds for up to 30 seconds. Reconnect with bounded backoff while the view is active and the session is valid. Stop on authorization failure or cancellation.

```ts
const updates = await visitor.GET("/v1/conversations/{id}/events", {
  params: { path: { id: chat.data.id } },
  parseAs: "stream",
  signal: cancel.signal,
});
for await (const { event, data } of streamEvents(updates.response)) {
  if (event === "error") throw new Error("Status unavailable");
  if (event === "snapshot" && data && typeof data === "object" &&
      "status" in data && data.status === "closed") break;
}
```

For a staff dashboard, use `GET /v1/campaigns/{id}/events` from a trusted server after authorizing the staff member. Snapshots have the same shape as `GET /v1/campaigns/{id}`, including queued jobs, active reservations and simulated spending. Visitors have no campaign access. Keep [signed webhook delivery](WEBHOOKS.md) on the server as well. The SDK does not generate signatures.

## Browser voice

Open a separate conversation with `channel: "voice"`, then exchange its ID for a one-time ticket. Send the ticket in the first frame. Keep credentials out of query strings, subprotocols and logs. This example uses the offline provider's synthetic turn and requires no microphone.

```ts
const voice = await visitor.POST("/v1/conversations", { body: { agentId, channel: "voice" } });
if (!voice.data) throw new Error("Could not start voice");
const grant = await visitor.POST("/v1/voice/sessions", { body: { conversationId: voice.data.id } });
if (!grant.data) throw new Error("Voice session unavailable");
const { ticket } = grant.data;
const url = new URL("/v1/voice/stream", baseUrl);
url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
const socket = new WebSocket(url);
socket.binaryType = "arraybuffer";
socket.onopen = () => socket.send(JSON.stringify({ type: "auth", ticket }));
socket.onmessage = ({ data }) => {
  if (typeof data !== "string") return; // Binary audio omitted for this synthetic check.
  const event = JSON.parse(data);
  if (event.type === "ready") {
    socket.send(JSON.stringify({ type: "mockTurn", text: "What are your opening hours?" }));
  }
  if (event.type === "error" || (event.type === "transcript" && event.role === "assistant")) {
    socket.close();
  }
};
```

The offline provider emits a test tone. Live microphone capture requires explicit user permission and a verified provider. Stop playback on interruption, release media tracks and close the socket when the visitor ends the session.

## Review a synthetic inbound call

Use a trusted staff backend with a published agent and the mock knowledge index. Keep the same UUID when retrying a submission. The result is a training example. Exclude it from customer conversion and attendance metrics.

```ts
const key = crypto.randomUUID();
const rehearsal = await server.POST("/v1/voice/simulations/inbound", {
  body: { agentId, key, scenario: "pricing" },
});
if (!rehearsal.data?.simulation) throw new Error("Simulation unavailable");
const { messages, summary, simulation } = rehearsal.data;
```

An outbound callback job can include a `conversationId` when the owner enabled a [campaign scenario](SALES.md). Use a staff credential to fetch that transcript. Show the direction and a clear simulation label. Do not display controls for booking, opt-out or other conversation tools on these records.

## Maintain the contract

From the backend repository root, run `npm run generate:sdk` after updating registered schemas. Review and commit both generated files together. Check drift with `npm run generate:sdk -- --check` and run `npm test -- tests/sdk.test.ts`. The generator constructs the route descriptions offline. The SDK tests use synthetic fetch responses and run a full visitor chat turn against a loopback Express server and the [disposable test database](TESTING.md).
