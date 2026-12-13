# API

See the [OpenAPI document](../sdk/openapi.json) for the implemented HTTP operations and [website and mobile integration](FRONTEND.md) for the generated client. Workforce routes start at `/v1`. Organization creation runs in a private terminal. Tool execution requires an authorized operator or owner and a conversation ID.

- [Chat](CHAT.md) covers approved documents, retrieval, message streams, usage and conversation history.
- [Voice](VOICE.md) defines the session ticket and WebSocket frame protocol.
- [Sales](SALES.md) covers research, consent, CRM, authorized tools, campaigns, callbacks and reporting. [Booking](BOOKING.md) defines the synthetic calendar.
- [Webhooks](WEBHOOKS.md) require a signature and timestamp on the original request bytes.

## Legacy contracts

- POST /api/contact takes fullName, workEmail, message and optional website or business fields. POST /api/demo takes fullName, email and optional scheduling preferences. Both return 201 with success, message and id. Validation errors return 400 with field errors. A demo request is an enquiry only.
- POST /api/admin/login accepts adminId and password and sets the HTTP-only kws_admin_token cookie. Use credentials on subsequent browser requests. The cookie is SameSite Strict and Secure in production. Use a same-site frontend and API. POST logout clears the cookie. GET me checks the signed admin identity and expiry.
- GET contacts and demos under /api/admin return data and meta with total, page, limit and pages. Page starts at 1, limit defaults to 20 and caps at 50. Use a literal search of at most 100 characters. Both lists accept status, industry and aiEmployee. Contacts accept reason and return aggregate stats and unread reasonStats. Demos support sortBy (createdAt or status) and order (asc or desc).
- GET and PATCH an individual resource by its 24-character hexadecimal ID. PATCH accepts status and/or internalNote up to 2,000 characters. Contact statuses are unread, contacted, follow-up and archived. Demo request statuses are new, scheduled and closed-lost.
- Errors use success=false and message. Invalid IDs return 400, missing records 404, oversized JSON 413, and throttling 429. Provide the X-Request-ID response header for diagnostics. Never submit cookies or private request data in support reports.

## Workforce v1

The running API describes its routes at GET /v1/openapi.json. All protected /v1 endpoints require a bearer credential. Use a MongoDB replica set with transactions. Run `npx --no-install tsx scripts/create-organization.ts "Synthetic workspace"` from a private interactive terminal to create a development tenant. Store the returned credential in a server-side secret manager immediately. Never place it in a browser or application bundle.

- Owners can issue staff credentials with POST /v1/members and revoke others with DELETE /v1/members/{id}. Rotate before the 90-day expiry by issuing a new owner and revoking the old credential from the new account. If all owners expire there is no self-service recovery.
- Staff list drafts through GET /v1/agents. Owners POST an agent with name, instructions and optional tools, PATCH the full configuration at /v1/agents/{id}, then POST /v1/agents/{id}/publish to append an immutable version. Version zero has never been published.
- Visitor sessions expire after 15 minutes. Owners or operators POST an agentId to /v1/visitor-sessions from a trusted server. Only issue sessions for published agents. A website should proxy this through its backend with visitor abuse controls.
- POST /v1/integrations/webhooks with provider mock as an owner to receive a signing secret once. See [signed webhook delivery](WEBHOOKS.md).
- A failed request returns an error object containing code, message and requestId. Sensitive responses use Cache-Control no-store.

## Billie founder API

Owner-only conversation creation, list, search, resume, rename, archive, delete, JSON turns, streaming turns, pending approvals and review decisions are documented with exact bodies in the [Stitch guide](FRONTEND_INTEGRATION.md). Use the same message key across JSON and stream retries for a conversation. A proposal changes nothing until an authenticated owner approves its task. The Billie template is available from GET /v1/templates.

### Targeted research

The Billie message operations accept the founder instruction “Find 30 aesthetic clinics in Petaling Jaya.” The task card returns a bounded preview from the synthetic directory. An owner approves it via the ordinary Billie decision operation. The follow-up “Research these businesses” shows the saved findings. Staff can fetch one with `GET /v1/leads/{id}/research`. See the [review contract and response example](FRONTEND_INTEGRATION.md#review-targeted-discovery).

The founder command “Prepare a campaign strategy” creates a review task based on the latest approved discovery in that chat. An accepted decision returns a strategy ID. `GET /v1/billie/strategies/{id}` returns one immutable revision to an organization owner. See the [Stitch Strategy and Review contract](FRONTEND_INTEGRATION.md#strategy-and-review).

Versioned campaign drafts, dry run, approval and launch, and pausing or resuming an existing simulation are described in the [Calls campaign contract](FRONTEND_INTEGRATION.md#calls-campaign-draft-and-launch).

`GET /v1/call-attempts`, `GET /v1/call-attempts/{id}` and `GET /v1/call-attempts/{id}/report` provide scoped history for simulated outbound calls. See the [Calls history contract](FRONTEND_INTEGRATION.md#calls-attempt-history).

Owner-only follow-up draft, list, approval and cancellation are described in the [Follow-up review contract](FRONTEND_INTEGRATION.md#follow-up-review). Approval requires a prior completed attempt plus independent, current callback request evidence.

The founder's `GET /v1/billie/dashboard` and `GET /v1/billie/action-center` aggregate scoped simulation data and pending decisions. The [Stitch Today contract](FRONTEND_INTEGRATION.md#today-and-action-center) defines dates, counts and links.

Founder messages support plain-text knowledge proposals and learning suggestions based on an opened call report. Owners decide each publication through the existing task decision endpoint. See [Review public agent knowledge](FRONTEND_INTEGRATION.md#review-public-agent-knowledge).

Authorized staff can read and replace versioned prospect details through `GET /v1/leads/{id}/profile` and `PATCH /v1/leads/{id}/profile`. See the [Prospect profile contract](FRONTEND_INTEGRATION.md#prospect-profile).

Billie accepts bounded TXT, DOCX and text-based PDF knowledge attachments on the existing founder message and stream endpoints. The review card holds the extracted text and optional source filename, format and size. The same task decision publishes the displayed text and checks the current source revision. The parser returns 400 for malformed input, 413 for page or text limits, 422 for encrypted, textless or timed-out PDFs and 503 while both PDF workers are occupied. See [Review public agent knowledge](FRONTEND_INTEGRATION.md#review-public-agent-knowledge).
