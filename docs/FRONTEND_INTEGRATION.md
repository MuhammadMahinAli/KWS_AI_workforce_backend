# KWS Flow integration for the Stitch screens

This guide covers the review branches. No environment is deployed by this work. The source of truth for body fields, response variants, enums, security schemes and status codes is the [OpenAPI contract](../sdk/openapi.json). The [generated types](../sdk/schema.d.ts) and [client](../sdk/index.ts) work with Fetch. Use the server's `GET /v1/openapi.json` to check the deployed revision. The original [website guide](FRONTEND.md) covers contact and demo forms, visitor chat, status streams and microphone protocol.

## Authentication and sandbox

Use Node 24, an isolated MongoDB replica set and [local setup](../README.md). Leave `KWS_PROVIDER_MODE=mock` and `KWS_SIMULATE_CALLBACKS=false`. Create a synthetic organization using the [private CLI](API.md). Keep owner credentials in the website server's secret store. The server must authenticate the founder, check organization access and CSRF on mutations, then attach the correct bearer credential. Never give a browser or mobile app an owner token. There is no founder login UI or browser session exchange implemented here. The old admin cookie does not authorize workforce operations. On web, configure the exact `FRONTEND_ORIGIN`. Use HTTPS and disable proxy buffering for streams.

All table paths below are relative to `/v1`. An owner can use every founder operation. Staff means owner, operator or viewer. Writers means owner or operator. An originating visitor can access only their own permitted conversations. Use a stable UUID as a message key and a fresh key for a new command. The SDK accepts the **origin**, without a path prefix.

## AI Employee and Action Center

All routes in this table are implemented and require the organization's owner credential. The organization shares founder history among its owners. The thread pins the selected published agent revision. Founder history is separate from public agent conversations. Every operation uses the same contract on desktop and mobile.

| Screen action | Method and path | Request | Response and state |
| --- | --- | --- | --- |
| Start chat | POST /billie/conversations | `{agentId,title}` | 201 Thread. A draft or unknown agent returns 404 |
| Recent chats | GET /billie/conversations | None | Up to 30 active Threads, most recently updated first |
| Search chat or archives | POST /billie/conversations/search | `{query?,archived?}` | Up to 30 Threads. Literal, case-insensitive title and message search. At most 100 matching message threads considered before archive filtering |
| Resume | GET /billie/conversations/{id} | Conversation UUID | Thread plus ordered `tasks[]`, one per turn |
| Rename, archive or restore | PATCH /billie/conversations/{id} | `{title?,archived?}` with at least one field | Updated Thread. Archive suspends new turns and approvals |
| Delete chat | DELETE /billie/conversations/{id} | Conversation UUID | `{"deleted":true}`. Removes chat and pending tasks. Previously approved changes survive |
| Send command | POST /billie/conversations/{id}/messages | `{key,message,attachment?}` | Task. A changed request under an existing key returns 409 |
| Stream | POST /billie/conversations/{id}/stream | Same command | SSE delta, task, done or error. Reuse the key to resume after disconnect |
| Pending reviews | GET /billie/approvals | None | Latest 30 pending Tasks. Older proposals remain in their chat |
| Read an approved strategy | GET /billie/strategies/{id} | Strategy UUID from the approved card | Immutable strategy revision and its approval time. Owner only |
| Decide | POST /billie/tasks/{id}/decision | Task UUID and `{decision:"approve"\|"reject",attachment?}` | Current Task. Reject or approve once. A stale, changed or opposite decision returns 409 |

Thread fields are `id`, `agentId`, `version`, `title`, `archived`, `turns` and `updatedAt`. Limit each conversation to 50 turns. A task contains `id`, `conversationId`, `sequence`, `message`, `reply`, `status`, `card`, `createdAt` and, after a decision, `decision` and `decidedAt`. Display the server result as plain text. Only enable a review button for `awaiting_approval`. The owner must see the stored proposal and explicitly decide. Never parse reply text to infer an action. A clarification needs a new message. Refresh on 409 and resolve the conflict before retrying. A new proposal is required after a conflicting memory update.

### Server example

Use the generated client on the trusted server. Select the Billie template once via `GET /v1/templates`, POST it to `/v1/agents`, then POST `/v1/agents/{id}/publish`. Save that agent ID in trusted configuration. The following example starts from the published ID. [The integration test](../tests/billie.test.ts) exercises the entire sequence using a disposable tenant.

```ts
import { createKwsClient, streamEvents } from "./sdk";

const api = createKwsClient({ baseUrl, headers: { Authorization: "Bearer " + ownerToken } });
const created = await api.POST("/v1/billie/conversations", {
  body: { title: "Demo planning", agentId },
});
if (!created.data) throw new Error("Conversation unavailable");
const params = { path: { id: created.data.id } };
const message = { key: crypto.randomUUID(), message: "Remember demo format: remote" };
const proposal = await api.POST("/v1/billie/conversations/{id}/messages", { params, body: message });
if (proposal.data?.card.tool === "propose_memory") {
  // Render previous and proposed values. Stop here until explicit founder confirmation.
  showReview(proposal.data);
}
```

Example task before review

```json
{
  "id": "261a5a6c-ec0b-4347-94f6-a05aa047eb28",
  "conversationId": "e98b4106-528c-480a-9d1a-87671039242a",
  "sequence": 1,
  "message": "Remember demo format: remote",
  "reply": "Review this proposed private memory change. It will not change published answers or permissions.",
  "status": "awaiting_approval",
  "card": {"tool":"propose_memory","topic":"demo format","baseRevision":0,"previous":null,"proposed":"remote"},
  "createdAt": "2026-12-12T12:00:00.000Z"
}
```

In the authenticated review handler, after the owner selects Approve, submit only the reviewed task ID and decision. A successful memory decision returns `status: "completed"`. Rejection returns `cancelled`. Ask Billie to recall the topic in any new conversation with the same agent.

```ts
const review = await api.POST("/v1/billie/tasks/{id}/decision", {
  params: { path: { id: taskId } }, body: { decision: "approve" },
});
if (!review.data) throw new Error("Refresh the proposal");
const turn = await api.POST("/v1/billie/conversations/{id}/stream", {
  params, body: { key: crypto.randomUUID(), message: "Recall demo format" }, parseAs: "stream",
});
if (!turn.response.ok) throw new Error("Could not start reply");
for await (const event of streamEvents(turn.response)) {
  // Validate the unknown payload before rendering or forwarding it.
  renderValidatedEvent(event);
}
```

`delta` carries `{text}`. The authoritative `task` event carries the stored Task. `done` carries `{conversationId}`. An error after streaming starts carries `{code}`. Discard provisional text on error or incomplete delivery and reload history. Do not automatically approve proposals. Replayed turns return the latest saved task.

### Supported commands

The command matcher handles an optional Billie or please prefix. Unsupported commands return `needs_information` without side effects. No hosted model sees the founder's chat.

| Example | Card and behavior |
| --- | --- |
| Teach Billie service guide: Approved sample text | `propose_knowledge`. Review exact text and current source revision before offline publication |
| Learn from this call | `suggest_learning`. Review evidence from a call report previously opened in this chat |
| Ask what services are available? | `search_knowledge`. Search approved offline documents for the selected agent. “Ask tell me more” reuses the last knowledge question |
| Remember demo format: remote | `propose_memory`. Review an owner-only, agent-scoped revision |
| Recall demo format | `recall_memory`. Only approved, active values are returned |
| Forget demo format | `propose_memory`. Review a disable request. Prior versions remain stored |
| Import this CSV | `import_prospects`. Review row-level results before importing |
| Find 30 aesthetic clinics in Petaling Jaya | `discover_businesses`. Match industry and location against the fictional directory and show the actual count. Review new findings before import |
| Research these businesses | `research_businesses`. Show evidence and current contact status for the latest approved discovery in this chat |
| Prepare a campaign strategy | `prepare_strategy`. Draft a reviewable strategy for the latest approved discovery in this chat |
| Find prospects matching Studio | `search_prospects`. Latest 20 literal matches, including research records |
| Show campaigns | `campaign_status`. Latest 20 campaigns with simulated spending |
| Show the latest call report | `analyze_call`. Read the latest outbound attempt and its available transcript excerpts. Also accepts `Analyze call <id>` |
| Show call history | `call_history`. Latest 20 unexpired voice sessions. Fetch an ID through the Calls API |
| Check availability | `availability`. First 20 synthetic openings |
| Show usage and costs | `usage`. UTC admission counters and caps. No provider invoice |

For a CSV preview, use `{"message":"Import this CSV","key":"test-upload","attachment":{"filename":"demo.csv","text":"businessName,phone\nSynthetic Studio,+12025550125"}}`. Use plain UTF-8, the two exact headers, at most 25 data rows and 12,000 bytes. No server file path or URL is accepted. Preview rows show the logical CSV record number, business name where valid, and `new`, `existing`, `duplicate` or `invalid`. Invalid rows block the entire import. Correct the input and preview under a new key. On approval include the identical attachment in the decision body. The server verifies its digest. After a refresh the user may need to reselect the file. Only newly offered rows are processed. A successful card includes `prospectIds`. E.164 formatting is not proof of identity, reachability or consent.

### Review public agent knowledge

Send `Teach Billie services: Our sample services include appointment reminders.` with a new message key. The card contains the agent, source title, text and current revision. Render the exact text for owner review. `visibility: "agent_answers"` indicates that approved content can be retrieved in the agent's website and rehearsal responses in offline mode. Submit `{"decision":"approve"}` to the existing task decision endpoint. A successful decision includes the published source ID and version. A changed or revoked source returns 409 `STALE_KNOWLEDGE`. Start a fresh proposal after refreshing the source. Rejection leaves the index unchanged. The normal `/knowledge/documents/{id}/revoke` operation disables retrieval.

The command uses the existing 4,000-character message limit. It shares the daily knowledge admission limit. It supports plain text. Sources indexed with a different embedding provider require a separate approved workflow. Use private memory for information that should stay within founder chat.

For a TXT, DOCX or text-based PDF attachment, send the original file bytes as standard base64 in the existing message body. The filename accepts letters, digits, underscores, spaces and hyphens before the extension. The same shape works on the stream route.

```ts
const proposal = await api.POST("/v1/billie/conversations/{id}/messages", {
  params: { path: { id: conversationId } },
  body: {
    key: crypto.randomUUID(),
    message: "Teach Billie from this file: Service guide",
    attachment: { filename: "Service guide.pdf", contentBase64: encodedFile },
  },
});
```

Limit the decoded file to 30 KiB and the extracted text to 8,000 UTF-16 code units. DOCX extraction reads UTF-8 paragraph text from the main Word document, including paragraphs in tables. It skips comments, embedded items and tracked deletion text. PDF extraction reads up to 12 pages of embedded text in four seconds. For scans, offer a text-based PDF, TXT or DOCX instead. An invalid attachment returns 400 and content beyond extraction limits returns 413. A PDF may also return 422 `PDF_ENCRYPTED`, `PDF_NO_TEXT` or `PDF_EXTRACT_TIMEOUT`. Retry 503 `PDF_EXTRACT_BUSY` with backoff using the same message key and file. File changes require a new message key.

Render the exact `card.document.text` with the plain-text renderer and display `card.origin` when present. The review saves the extracted draft and source metadata. Original bytes are discarded after processing. The same approval body as for a pasted source publishes the reviewed text, using only the decision.

Open a rehearsal report in Billie and send “Learn from this call” to create a `suggest_learning` card. It links timed excerpts to a human review suggestion. A suggestion can inform a new public knowledge proposal after a person verifies the claims.

### Review targeted discovery

Send `{key: crypto.randomUUID(), message: "Find 30 aesthetic clinics in Petaling Jaya"}` through the JSON or streaming message endpoint. The fictional directory currently has two matches for that target. Each card includes the requested limit and the returned rows. Render the row's source reference, observation, evidence, possible impact and suggested question. A response with zero matches completes the task without a review. Requests accept 1 to 50 businesses.

After explicit owner review, submit `{"decision":"approve"}` to the task decision endpoint. The resulting card includes `prospectIds`. If another import wins first, reload with a new preview after the 409. A completed import is idempotent. Use a new key to send `{"message":"Research these businesses"}` in the same chat, or retrieve a saved finding with `GET /v1/leads/{id}/research`. An unavailable source returns 503 `DIRECTORY_UNAVAILABLE` and a malformed source response returns 502 `INVALID_DIRECTORY`.

A saved finding looks like this in the Prospects screen.

```json
{
  "leadId": "261a5a6c-ec0b-4347-94f6-a05aa047eb28",
  "finding": {
    "source": "synthetic",
    "sourceRef": "fixture-pj-a",
    "businessName": "Synthetic Clinic A",
    "industry": "aesthetic clinics",
    "location": "Petaling Jaya",
    "observedAt": "2026-12-12T00:00:00.000Z",
    "observation": "The fixture lists telephone appointment requests.",
    "evidence": "Synthetic listing A states “Call reception for appointments”.",
    "possibleImpact": "Enquiries outside reception hours may wait for a reply.",
    "discoveryQuestion": "How does your team handle appointment enquiries outside reception hours?",
    "verification": "fixture_only",
    "approvedSolution": null
  },
  "contact": {
    "formatValid": true,
    "officialMatch": "unverified",
    "crossSource": "unverified",
    "reachability": "unknown",
    "suppressed": false,
    "authorized": false
  }
}
```

The review grants research intake only. Read current permission through the lead or research endpoint before showing calling actions. Replayed chat cards preserve the original snapshot.

### Strategy and review

In a conversation with approved discovery, send “Prepare a campaign strategy” with a new message key. The `prepare_strategy` task card includes a `draft` containing `discoveryTaskId`, `agentId`, `agentVersion`, `revision`, `prospects`, `suppressedCount`, `opening`, `existingSolution`, `objection` and `close`. Each prospect has the synthetic source label, reference, observation time, quoted evidence, possible impact, proposed question and review-time contact status. Describe possible impacts as questions to validate. Render all source text as plain text.

Reviewers approve or reject using the usual task decision operation. An approval returns `card.approvedId`. Read that revision from the server using an owner credential.

```ts
const saved = await api.GET("/v1/billie/strategies/{id}", {
  params: { path: { id: approvedId } },
});
if (!saved.data) throw new Error("Strategy unavailable");
renderStrategy(saved.data);
```

The response includes the draft fields, `id` and `approvedAt`. Show a planning status. Display the lead's current eligibility separately when opening it. Suppression or changed eligibility during review can return 409 `STALE_STRATEGY`. Prepare a fresh draft to refresh the review. Staying within the same discovery group advances revision by one on each successful review. Product claims and pricing require approved sources. Creating or scheduling a campaign remains a separate operation.

### Calls campaign draft and launch

Start with the approved strategy ID from Billie. Target and Research come from the approved discovery. Strategy settings, Review and Launch use the draft routes. Each scheduled callback uses the submitted ISO instant. The selected time zone controls how the UI displays it.

| Step | Request relative to `/v1` | Response |
| --- | --- | --- |
| Save settings | POST /billie/campaign-drafts with `{strategyId,settings}` | Draft at stage `strategy` |
| List and resume | GET /billie/campaign-drafts or /billie/campaign-drafts/{id} | Latest 30 drafts or one draft |
| Update configuration | PATCH /billie/campaign-drafts/{id} with `{revision,settings}` | Updated draft with a new revision. Review and approval reset |
| Review | POST /billie/campaign-drafts/{id}/review with `{revision}` | Stage `review` and a snapshot of selected and blocked prospects, reasons and estimated simulated cost |
| Approve | POST /billie/campaign-drafts/{id}/approve with `{reviewId}` | Stage `launch` |
| Launch simulation | POST /billie/campaign-drafts/{id}/launch with the same `{reviewId}` | Stage `launched` and `campaignId` |
| Pause or resume | POST /campaigns/{id}/pause or /resume | Campaign status `paused` or `active` |
| Emergency stop | POST /campaigns/{id}/stop | Irreversible `stopped` status. Pending callbacks cancel |

Draft routes and pause and resume require the owner role. Stop remains available to an operator. The body below uses a synthetic campaign and a future time. Substitute an approved strategy UUID and validate the time before sending.

```json
{
  "strategyId": "261a5a6c-ec0b-4347-94f6-a05aa047eb28",
  "settings": {
    "name": "Clinic pilot",
    "scheduledAt": "2027-01-05T10:00:00+08:00",
    "timeZone": "Asia/Kuala_Lumpur",
    "callLimit": 10,
    "budgetCents": 250,
    "researchBudgetCents": 0,
    "concurrency": 2,
    "simulationScenario": "demo"
  }
}
```

Launch accepts a future instant within 90 days. Display the per-prospect outcome from the review and the simulated total. Review evaluates current phone consent, suppression, queue conflicts, call count and budget in strategy order. A 409 `STALE_REVIEW` means the founder must refresh the preview. `NO_ELIGIBLE_PROSPECTS` requires resolving eligibility or adjusting the budget before approval. Repeat a launch request with the same review ID after network interruption. If it committed earlier, it returns the original campaign. A paused campaign takes no new work and lets already reserved simulations settle. Stop cancels reservations too.

Launch pins the agent release for the existing simulated scenarios and links the reviewed strategy for audit. Draft research budget is a planning value. No paid research provider is connected. Use the existing typed campaign job and event routes to display queue results.

### Calls attempt history

Use `GET /v1/call-attempts?limit=20`. Pass `campaignId` when viewing one campaign and pass the prior response's `next` as `after` to load the next page with the same filters. Each result includes the job, campaign and lead IDs, status, reservation time, eventual end time, estimated and settled simulation amounts and an optional conversation ID. The latest 90 days are available. Queued callbacks that never received a lease appear in job history.

```ts
const page = await api.GET("/v1/call-attempts", {
  params: { query: { campaignId, limit: "20", after: next ?? undefined } },
});
const report = await api.GET("/v1/call-attempts/{id}/report", {
  params: { path: { id: attemptId } },
});
```

Report `evidence` contains up to two transcript excerpts and observed milliseconds measured from the start of the mock conversation. Attempt duration measures reservation to settlement. Show the transcript status and render evidence as plain text. Display customer intent as unverified in this simulated workflow. An old attempt can outlive its transcript. A report in that state displays `expired` with an empty evidence list.

### Follow-up review

In a completed attempt's report, the founder can propose a callback time. Choose the time from the confirmed request, then display the UTC instant in the founder's time zone. The draft response shows an attempt ID and any transcript link. It begins at `awaiting_approval`.

| Action | Request relative to `/v1` | Result |
| --- | --- | --- |
| Draft | POST /billie/follow-ups with `{attemptId,key,scheduledAt}` | Saved draft. Use a UUID key for retries |
| List | GET /billie/follow-ups | Latest 50 founder follow-ups with job status when scheduled |
| Approve | POST /billie/follow-ups/{id}/approve with `{evidenceRef}` | Scheduled simulation with job and campaign IDs |
| Cancel | POST /billie/follow-ups/{id}/cancel | Cancelled draft or simulation. A completed job returns 409 |

These operations require an owner. An actual callback request must be recorded in the existing consent endpoint before approval. For local tests use a synthetic request. Supply the evidence reference to confirm the active request recorded after the source attempt ended. The API checks the receipt, consent, destination, parent campaign and future instant. The report is context for review. Use the returned `jobStatus` for operational status after approval. A parent emergency stop cancels its scheduled follow-ups too.

```ts
const draft = await api.POST("/v1/billie/follow-ups", {
  body: { attemptId, key: crypto.randomUUID(), scheduledAt },
});
// After explicit owner review and verified request input, confirm that same draft.
if (draft.data) {
  const scheduled = await api.POST("/v1/billie/follow-ups/{id}/approve", {
    params: { path: { id: draft.data.id } },
    body: { evidenceRef },
  });
  showScheduleResult(scheduled);
}
```

### Today and Action Center

Use an owner credential for `GET /v1/billie/dashboard` and `GET /v1/billie/action-center`. Today counts starts by reservation date and completed, failed, cancelled and expired attempts by outcome date. Spending counts the actual **simulated** settlement for the current UTC day. A retry can add an attempt. An idempotent receipt replay adds no spending. Queue due counts jobs whose scheduled instant has arrived, including jobs held by a pause. Upcoming appointments are confirmed reservations of synthetic calendar slots.

The dashboard returns the latest five attempts, five upcoming appointments, usage counters and Action Center. The Action Center independently returns the total and up to ten items per category. Link `taskReviews` to the relevant founder conversation and task, `campaignReviews` to the draft's review or launch screen and `followUpReviews` to its scheduled time and decision screen. Use the same action-specific authorization flows. Expired unscheduled follow-ups are omitted. The dashboard reads current records and can change while a campaign is active.

```ts
const today = await api.GET("/v1/billie/dashboard");
if (today.data) {
  renderAttempts(today.data.attempts, { timeZone: "UTC", mode: today.data.mode });
  renderActionCenter(today.data.actions);
}
```

### Prospect profile

Owners and operators can read a profile with `GET /v1/leads/{id}/profile` and replace its reviewed fields with `PATCH /v1/leads/{id}/profile`. Pass the current `revision`, the complete intended `details` and the `evidence` to keep. Revision zero represents a lead with no saved profile. A concurrent change returns 409 `STALE_PROFILE`. Reload before editing again.

The details can include industry, description, address, two-letter country code, website, preferred language, operating status, opening hours, contact role, next action and private notes. Each evidence row includes the staff-selected source kind, credential-free HTTPS link, time observed and number the reviewer found. The saved API projection returns only the number comparison and source metadata. Distinct reviewed hosts can support a staff cross-check. Display that as a staff observation. Reachability stays unknown. Calling authorization and suppression are read from lead consent state.

```ts
const result = await api.PATCH("/v1/leads/{id}/profile", {
  params: { path: { id: leadId } },
  body: {
    revision,
    details: { industry: "Aesthetic clinics", country: "MY", preferredLanguage: "ms" },
    evidence: [],
  },
});
```

## Other Stitch destinations

These operations are implemented unless marked pending. For all JSON request and response schemas, select the corresponding method and path in [the generated contract](../sdk/openapi.json). The example names below correspond to the TypeScript `operations` keys. UUID path parameters use `params.path.id`. Lists without a request take no body. Never substitute a partial list length for a platform-wide metric.

| Screen | Request and method | Result | Access and limitations |
| --- | --- | --- | --- |
| Today | GET /billie/dashboard | UTC activity and spend, queue and campaign counts, upcoming simulated demos and review links | Owner. Live employee presence and real outcomes remain pending |
| Prospects | GET /leads and /leads/{id}, POST /leads with `businessName,phone,source,sourceRef` plus optional need and decisionMaker | Lead has id, name, score, source, stage, permission and eligibility | Staff read, writers create. List capped at 100. No raw phone returned |
| Prospects | POST /research/import with `{"source":"synthetic"}` | Three fictional records on an empty tenant | Owner. For targeted discovery with review, use Billie chat |
| Prospects | GET or PATCH /leads/{id}/profile | Revisioned prospect details, source records and distinct reachability and consent checks | Owners and operators. Private notes are scoped to tenant |
| Prospects | GET /leads/{id}/research | `{leadId,finding,contact}` with source, evidence, hypothesis and separate contact checks | Staff. 404 for unknown leads and leads without saved research |
| Prospects | POST /leads/{id}/consent with `channel,kind,evidenceRef`, PATCH /leads/{id}/stage with `stage` | Updated lead or 409 for an unsafe transition | Writers. Check evidence manually. Public numbers never authorize calling |
| Calls | POST /campaigns with `name,agentId,budgetCents,concurrency,simulationScenario?` | 201 campaign with status, counts and fictional spending | Owner. Legacy receipt simulation. Use the Billie draft workflow for reviewed, strategy-linked campaigns |
| Calls | GET /campaigns/{id}, /campaigns/{id}/jobs and /campaigns/{id}/events | Snapshot, recent jobs or SSE snapshot events | Staff. See [live status example](FRONTEND.md). No carrier connection status |
| Calls | POST /callbacks with `campaignId,leadId,scheduledAt,key`, POST /campaigns/{id}/dispatch or /stop without body | Job, simulated result or null, or permanently stopped campaign | Writers. 409 on permission, budget or state conflict. Stop cannot be undone |
| Calls | GET /call-attempts with optional `campaignId,after,limit`, GET /call-attempts/{id} and /call-attempts/{id}/report | Paginated outbound attempt history and structured report | Staff. Includes failures, cancellations, lease expiry and simulated receipts |
| Calls | GET /conversations and /conversations/{id} | Latest 20 conversations or one transcript with version, channel, status, summary, messages containing role and text, optional simulation metadata | Staff, originating visitor for own detail. Filter for voice. New rehearsals include observed transcript offsets. Recording access and live analysis are pending |
| Calls | POST /voice/simulations/inbound with `agentId,key,scenario` | Closed simulated voice transcript | Writers. Synthetic greeting and one question only |
| Calls | GET /availability, POST /appointments with `slotId,leadId,key` | Future slots or 201 simulated reservation | Staff read, writers book. Conflict returns 409. A requested demo does not count as confirmed |
| AI Employee | GET /templates and /agents, POST /agents with `name,instructions,tools?`, PATCH /agents/{id} with full draft, POST /agents/{id}/publish | Templates, draft or immutable published version | Staff read, owner writes. Draft changes do not affect a pinned conversation |
| AI Employee | POST /knowledge/documents with `agentId,source,text` or POST /knowledge/documents/{id}/revoke with `agentId` | Active revision ID and version, or revoked flag | Owner direct publication only. Use reviewed synthetic text. Founder memory decisions do not publish to customers |
| AI Employee | POST /conversations with `agentId,channel:"voice"`, POST /voice/sessions with `conversationId` | Conversation then short-lived ticket and expiry | Writer or scoped visitor. [WebSocket frames](VOICE.md) use a one-time ticket. Device and language validation pending |
| Settings | POST /members with `role`, DELETE /members/{id}, POST /integrations/webhooks with `provider:"mock"` | Credential, revocation or integration secret | Owner only, server-side secret store. Use [signed webhook delivery](WEBHOOKS.md). No live connection wizard |
| Action Center | GET /billie/action-center, /handoffs, /billie/approvals | Pending Billie task, campaign and follow-up links, and separate human handoff requests | Owner for Billie, writers for handoffs. Failure inbox and budget alerts remain pending |
| Reports | GET /analytics and /usage | Counts, wins divided by total leads, simulated spend, UTC usage and caps | Staff. No billing, attribution or conversion claims from simulations |

### Error and retry behavior

Workforce errors use `{"error":{"code":"FORBIDDEN","message":"Access denied","requestId":"..."}}`. Handle 400 invalid fields, 401 expired or missing credentials, 403 denied access, 404 absent, expired or foreign resource, 409 conflict, 413 oversized data, 415 wrong encoding and 429 quota or throttling. Retry a transient 5xx only when the operation has an idempotency contract. Use the request ID for support. Suppress body, transcript, API key and token logs. Public form errors use the [legacy contract](API.md).

For sandbox examples of creation, search, review and errors see [Billie](../tests/billie.test.ts). For exact payloads and expected responses for other screens see [campaigns and callbacks](../tests/sales-api.test.ts), [call history](../tests/call-history.test.ts), [booking and tools](../tests/tools.test.ts) and [the visitor SDK](../tests/sdk.test.ts).
