# Architecture decisions
Observed: existing Express/MongoDB implementation.
Product direction: sales agent first, reusable multi-tenant workforce.
Proposed: modular cloud-hosted TypeScript; Hono/Workers and Supabase migration; managed voice with replaceable model/SIP providers; hybrid RAG and secure tools; bounded functions outside audio path. These require verification and migration approval.
Requested: GitHub docs plus AGENTS.md for shared Codex context.
Safeguard: public-safe documentation only. Open choices: migration path, providers, hosting region, budgets, concurrency, retention and deployment. Record rationale, alternatives, consequences, evidence and owner approval for material changes.

## Legacy stabilization

Keep Express 4 and MongoDB. Separate application construction from startup so tests use real middleware against an isolated database. Pin Node 24, align Express types and move to patched Mongoose 9 and Zod 4 after exercising existing contracts. Use a replica set for integration tests so future transaction checks are possible. The legacy KWS collections remain separate from future tenant resources. See README for environment and rollback changes.

## Database rehearsal

Keep Express and MongoDB active. [Evaluate PostgreSQL independently of a Workers migration](MIGRATION.md). Require a single writer, reversible mapping, tenant-aware keys, policy tests and reconciled rollback before an approved cutover. A validated synthetic fixture does not establish production readiness.

## Tenant identity and signed events

Start with server-issued random bearer credentials and a fresh membership lookup on each request. Persist only credential digests. An organization comes from membership, never from a caller-supplied tenant field. Only the local operator CLI can bootstrap owners. Write attempts record action and request IDs without bodies for 90 days. Keep the original cookie separate. Require privileged membership for agent changes and publish immutable snapshots transactionally. Signed mock webhook events enter a deduplicated inbox and have no downstream side effects.

## streaming chat

Pin each conversation to one published version. Scope knowledge to tenant and agent, transcripts to tenant and visitor. Cap history, stream time and daily requests. Count failed and replayed admission attempts for protection. The default adapter is deterministic. Gemini requires explicit server wiring and approval before paid tests.

## voice sessions

Authorize the first WebSocket frame with a short-lived one-time ticket. Bind membership and conversation before accepting audio. Store only transcript receipts for spoken output. Discard interrupted audio. Use mocks by default. Real providers require owner-approved evaluation, pricing and data handling controls.

## sales simulation

Keep all research ineligible until staff verify a voice opt-in enquiry or explicit callback request. Consume evidence once. Human authorization and a pinned tool allowlist are required for tool execution. The optional scheduler is off by default and only creates deterministic simulated receipts. Real provider retries need carrier reconciliation.

## frontend sdk

Generate the SDK schemas from the registered route contracts offline. Keep credential exchange on the website server. Use fetch with bearer authentication for visitor streams. Limit each decoded event and fail safely on malformed or interrupted data. Cache the serialized specification per router and expose Retry-After to browsers.

## cloud readiness

Keep the container on Node and Express. Use database readiness for admission and separate liveness for restarts. Drain HTTP, mock polls and voice writes before disconnecting MongoDB, with a 35-second deadline. Serialize only parsed workforce response objects. Treat loopback metrics as smoke tests. Keep provider, carrier and infrastructure billing disabled in tests.

## simulated call history

Use the same voice bridge and transcript storage for simulated calls. Never import caller details into the scenario. Cap a turn at nine seconds and leave receipt-only campaigns unchanged. Commit the optional outbound transcript and simulated spending together after checking the lease, consent and campaign status again. Forbid tool execution on rehearsal transcripts, even after closure. Mark simulation results explicitly so clients can exclude them from customer outcomes.

## Billie as the first product

The owner prioritizes the KWS Flow founder experience over other employees. Keep the existing public conversation endpoints intact. Use separate owner-only data for a founder thread and its task cards, including when rolling back to an older server. Select actions from bounded instructions and validate their parameters in the backend. Use read-only offline retrieval for questions and explicit decisions for private memory and CSV import. No new paid API is needed.

The CSV preview stores a digest and review data. Requiring the exact file at approval avoids a permanent raw attachment store. Use the existing lead service with a transaction session to preserve duplicate and suppression rules. Review metadata survives deletion for 90 days. Limit a chat to 50 turns, a preview to 25 rows and read cards to 20 results. These are initial sandbox limits.

## Targeted discovery and evidence

Use a bounded provider contract and a fictional directory for the founder workflow. Validate industry, location, limit, returned fields and fixture numbers. Save the reviewed observation, possible impact and suggested question with the new research lead. Keep actual call permission in the existing consent service. Reject stale previews as a unit to preserve the reviewed set. Keep source verification and reachability open even when a number has valid formatting. Report unavailable sources without exposing provider errors.

## Review strategy before campaign setup

Draft planning content from the latest reviewed discovery in the same founder chat. Use prospect-specific evidence and questions, a clear AI introduction and a graceful exit. Keep possible impacts provisional. The first strategy revision avoids product and pricing assertions and refers questions about claims to a person. Reuse task decisions for owner review. Persist approved revisions independently of the chat and reject changes to the draft's eligible set at review. Scheduling will need separate consent, budget and stop checks against current campaign and prospect state.

## Schedule only reviewed campaign callbacks

Use a separate draft collection so owner edits and dry runs cannot send a job to the worker. Save a review fingerprint over the selected prospects, their consent revisions and the plan version. Recompute it before approval and launch. A changed result requires a fresh review. Launch creates a campaign and its job set atomically with idempotent replay. Seal that set against manual additions. Keep the existing spending, lease, concurrency and consent checks at dispatch and settlement.

## Record simulation attempts with the lease

Create the attempt as part of reservation and settle it in the same transaction as a successful charge and transcript link. Record safe failure codes and close outstanding records during expiry, opt-out or campaign stop. A terminal attempt remains immutable during later retries. Return a projected, paginated history and an on-demand transcript report so analysis expires when the underlying transcript does. A fictional conversation cannot establish buyer interest.

## Require a fresh receipt for follow-up scheduling

Use a completed attempt as the research and review context. Require a separate recorded callback request from after the original attempt. Match the proof against the active consent receipt during approval, reservation and settlement. Store the receipt ID privately, and keep one job and a fixed simulation budget under the owner decision. Use the original campaign's pinned agent release when available. An emergency stop cancels the original queue and its follow-up campaigns in the same transaction.

## Derive Today from stored activity

Aggregate attempts by UTC start and end times. Count only stored simulation settlements as spend and exclude expired attempt history. Reuse the synthetic calendar and current usage service. Present bounded review links in each Action Center category alongside the complete count. Keep prompts and consent evidence out of dashboard projections. The operation reads current state and may observe concurrent changes during a request.

## Review exact agent knowledge before publication

Use the existing owner task decision for plain-text sources. Show the content, target agent and current revision first. Update the offline knowledge index in the same transaction as the review. Refuse changed, revoked or incompatible source revisions. A review of a simulated call can suggest questions for a person to verify. A separate explicit proposal and approval authorizes any publish.

## Rehearse recovery with synthetic BSON

Take a quiescent in-memory BSON image of the disposable test workspace. Restore into a fresh database, rebuild indexes from the models and verify application behavior before resuming simulation. Keep the exercise reproducible in CI with the existing MongoDB test dependency. Independent cluster restores and hosted backup policy remain staging checks.

## Record prospect source checks without inferring outreach permission

Support staff-entered HTTPS source evidence and compare the observed number with the stored lead number. Expose an official-source match and a different-host staff cross-check as staff observations. Leave reachability unknown and derive authorization only from voice consent and lead state. The API stores citation metadata and does not retrieve the submitted URLs. Keep editing optimistic and tenant-scoped.

## Extract reviewed training attachments in memory

Extend the existing Billie message attachment contract with a bounded base64 variant for TXT and DOCX. Keep the CSV import and its decision contract. Validate the container and decode only the Word document body and content type. Bound file size, archive entries, inflated XML and nesting. Use the existing source-revision check and owner decision for publication. Persist the extracted draft, source metadata and request digest. Raw file bytes remain in memory during extraction. Exclude external resources and macro execution from the parser.

## Extract PDF text in a bounded worker

Use the PDF.js 6.5.438 bundle in pinned `unpdf` 3.1.0 for local extraction without a hosted provider or native rendering dependency. Extract text in a disposable worker with a 4-second deadline, JavaScript heap limits and up to two occupied workers per API process. Deny external parser resources, and disable font loading from the operating system, XFA and WebAssembly. Cap uploads at 30 KiB, 12 pages and 8,000 units of UTF-16 text. Encrypted PDFs and PDFs without extractable text return explicit errors. Reuse the same founder review and source-revision checks before publication. OCR and any higher capacity require separate evaluation. Audit the bundled `pdfjs-dist` version alongside the normal package audit.

Resolve package exports with TypeScript's `NodeNext` mode for the existing Node 24 runtime. The application continues to emit CommonJS, and the PDF worker loads the ESM parser through a dynamic import.
