# Development progress

## 2026-12-11 UTC · codex/stabilize-api

- Based on master 9ab1b2d (documentation) and 2eac93f (initial Express/MongoDB API). The initial build passed. Isolated HTTP probes reproduced invalid ID and blank field 500s, parser HTML errors and mismatched cookie lifetimes. The initial audit flagged six runtime packages and three development packages.
- Preserved all 11 website and single-admin endpoints. Added isolated app construction, regression coverage, validated filters, safer admin cookies, error handling, proxy configuration, dependency updates and CI.
- Local verification on Node 24 and disposable MongoDB 7.0.50 used a clean staged snapshot. `npm ci`, `npm run check` (lint, type checking, build and 42 Vitest tests) and `npm audit` passed. Audit reported zero known vulnerabilities. No production data or providers used. Hosted CI status must be checked separately.
- Next milestone is migration rehearsal and the multi-tenant foundation. Production deployment, actual migration and live outreach remain owner-gated. See DECISIONS.md and ROADMAP.md.

## Continuing work

Read AGENTS.md and all relevant specifications. Fetch master and current open milestone branches before editing. Continue each open PR on its existing branch. For dependent work use a separate branch based on the unmerged prerequisite and clearly mark review order. Never merge automatically. Recheck tests and update this record with commands, results, blockers and the next safe task.

## 2026-12-12 UTC · codex/migration-rehearsal

- PR #1 is open at c8fa790. This branch adds the [migration decision and rehearsal](MIGRATION.md) without changing the active runtime or data store.
- Re-ran the staged build, lint, strict types, 42 regression tests and npm audit successfully. Five additional mapping and rollback tests passed with `node --experimental-strip-types --test migration/*.test.mts`. ESLint passed for the migration files.
- Ran the SQL exercise in a disposable local PostgreSQL 17.12 cluster. Both non-owner roles passed read/write isolation checks. A separate connection confirmed fixture roles and schema were gone after rollback. No hosted service or actual customer records used.
- Next implement tenant-scoped credentials and immutable agent versions on the current stack. Actual migration and production deployment require owner approval.

## 2026-12-12 UTC · codex/tenant-foundation

- Added expiring organization credentials, roles, scoped visitors, versioned agent publishing, audit metadata, signed webhook inbox and runtime OpenAPI. MongoDB must support transactions. The website API remains separate.
- A staged snapshot passed `npm run check` including 52 tests on disposable MongoDB 7.0.50. Tests cover isolation, credential revocation, publication races and duplicate or malformed signed events. Real webhooks and provider credentials were not used.
- Next connect knowledge, chat and conversation memory, then voice, opt-in sales and the generated SDK.

## 2026-12-12 UTC · codex/streaming-chat

Added approved document revision control, hybrid retrieval, Gemini and offline adapters, bounded persistent conversation memory, streaming chat, snapshots and daily usage.

The staged build, lint, type checks and 70 tests passed, followed by two additional passing HTTP and quota tests and another successful lint and type check. No live model calls. GitHub Actions confirmed success on PRs #1–3.

Next task. Integrate one-use voice sessions and mock telephony.

## 2026-12-12 UTC · codex/voice-sessions

Added [browser voice](VOICE.md), ticket issuance, mock and Fish Audio adapters, a mock SIP boundary and transcript receipts. The audio transport stays on Node. No real calls or provider charges.

The staged snapshot passed npm run check with 110 tests and five additional migration checks. npm audit reported zero findings. Tests included an end-to-end REST ticket, loopback socket and stored mock transcript. GitHub Actions passed PRs #1–4.

Next step is to verify synthetic sales discovery, consent, booking and spending controls.

## 2026-12-12 UTC · codex/sales-simulation

Added [opt-in sales and CRM](SALES.md), synthetic research import, spending and concurrency caps, emergency stop, mock SIP dispatch, callback recovery, conversion totals, staff-authorized conversation tools and [verified synthetic reservations](BOOKING.md). Tested a conversation through demo booking and opt-out. No live outreach, calendar or payment integration.

The staged implementation passed npm run check (141 tests), five mapping tests and npm audit (zero reported vulnerabilities).

Next step is to publish the typed website client and enforce contract drift checks.

## 2026-12-12 UTC · codex/frontend-sdk

Published [website and mobile examples](FRONTEND.md), an OpenAPI 3.1 snapshot for 52 operations on 44 paths, generated TypeScript types and a streaming client. CI checks for contract drift. The loopback test compares the public spec with the snapshot and exercises visitor chat, transcript retrieval and campaign access denial.

npm ci, npm run generate:sdk, npm run check:sdk, npm run check (151 tests), five mapping tests and npm audit passed. No vulnerabilities were reported.

Next step is to verify process health, shutdown, data exposure, concurrent mock chat and container packaging.

## 2026-12-12 UTC · codex/cloud-readiness

Added a non-root [container and rollout guide](DEPLOYMENT.md), uncached health checks and bounded shutdown with voice receipt draining. Reproduced a response projection flaw with synthetic adapter metadata and verified the fix. Added concurrent streaming checks with two organizations and four visitors. The hosted checks on PRs #1–7 passed. These branches are pending owner review.

Clean npm ci, SDK drift check, lint, strict type checks, build, 157 Vitest tests, five mapping tests and both full and production npm audits passed with zero reported vulnerabilities. Local PostgreSQL 17 verified tenant isolation and rollback. Docker BuildKit completed the image stages and offline import check without publishing. Separate compiled-process checks on disposable MongoDB preserved transcripts on SIGTERM and SIGINT. A 20-turn synthetic loopback run measured 83 ms p50 and 110 ms p95 at concurrency four. Host load affects these figures. No staging service, recovery from a real backup, live integration or production deployment was tested.

Next step is to connect simulated inbound and permitted outbound calls to tenant-scoped conversation history. Use only synthetic records and approved knowledge. Keep live providers, paid services, destructive migrations and deployment subject to separate owner approval.

## 2026-12-12 UTC · codex/simulated-call-history

Linked optional outbound callback scenarios and staff-only inbound rehearsals to [voice history](VOICE.md). Both paths use a published agent, the offline knowledge index, mock SIP and mock voice. Added closed transcript markers, read-only tool enforcement, one receipt per simulation, a stable job link and a generated client contract covering 53 HTTP operations. The three fixed questions cover a service enquiry, pricing concern and demo request. No live contact or automatic booking.

Clean npm ci, contract drift check, lint, strict type checks, build, 168 Vitest tests in 21 files, five mapper tests and full and runtime audits passed. Both audits returned zero known vulnerabilities. The 11 new checks cover concurrent replays, revoked knowledge, access boundaries, cancellation and recovery after a failed voice turn. GitHub Actions passed PRs #1–8. No real telephone media, live model or external calendar was tested.

Next step is to verify recovery of tenant data, opt-out receipts, queue leases and booking keys using a disposable synthetic backup and restore exercise. Keep real data and hosted services out of the exercise. Review the open milestone branches in order before any rollout.

## 2026-12-12 · codex/billie-founder-chat

KWS Flow and Billie now take precedence over other platform work. The nine prerequisite PRs are open. Baseline 7f958d6 passed lint, typecheck, build, SDK drift and 168 application tests.

Implemented founder-only conversation lifecycle, JSON and SSE tasks, a Billie template, bounded read tools, approved private memory across chats, literal search, CSV previews and transactional research intake. Approval requires a separate owner action. The [Stitch integration guide](FRONTEND_INTEGRATION.md) and [checklist](BILLIE_MVP_CHECKLIST.md) distinguish the working sandbox from outstanding integration work.

A clean staged install passed SDK drift, lint, strict type checking, build, 177 Vitest tests in 22 files and five migration tests. Both npm audits reported zero vulnerabilities. Nine new tests cover access denial, duplicate and stale approvals, retrieval injection, import validation, opt-out preservation and a typed client across two chats. No real provider, external campaign or production data was used.

Next implement [targeted discovery through chat](NEXT_TASK.md). Production readiness, live testing and owner review remain open.

## 2026-12-12 UTC · codex/billie-discovery

Billie now previews a targeted fictional directory through founder chat. The Petaling Jaya example returns two fixtures. Owners approve the import before any lead is written. Each new record stays in research. The review saves source evidence and the lead together, detects stale previews and preserves prior opt-outs. “Research these businesses” shows the latest approved findings. Staff can also read saved evidence through `GET /v1/leads/{id}/research`.

A clean install passed SDK drift, lint, strict type checks, build, 184 application tests and five migration tests. Both audits reported zero known vulnerabilities. Seven new tests cover tenant and role isolation, consent, audit scope, stale and concurrent approvals, bounded provider responses and timeout handling. PR #10 passed CI.

Next implement [versioned strategy drafts from approved research](NEXT_TASK.md). External directories and live calling still require provider configuration and owner approval.

## 2026-12-12 UTC · codex/billie-strategy-review

The founder can turn the latest approved discovery in a chat into a reviewable call strategy. Each prospect includes its fictional source and observation, possible impact and discovery question. The proposal includes AI disclosure, a response to claims or pricing questions and a respectful exit. Opted-out prospects are excluded. A change to suppression or eligibility can make a preview stale. Approving saves an immutable strategy revision and its review. The owner can retrieve it through `GET /v1/billie/strategies/{id}`.

The clean install and final SDK, lint, typecheck, build and regression checks passed. All 187 application tests and five migration tests passed. Full and runtime npm audits reported zero known vulnerabilities. Three additional integration cases cover tenant and role checks, persistent revisions and review races. GitHub Actions passed PR #11. Discovery and strategy remain tested with fixtures. Strategy approval applies to planning only.

Next connect the strategy revision to a [simulated campaign draft and launch review](NEXT_TASK.md) with current eligibility, opt-out, budget and queue checks.

## 2026-12-12 UTC · codex/billie-campaign-launch

Owners can prepare a strategy-linked simulated campaign, review the selected and blocked prospects, approve a specific review and launch the reviewed set. Launch commits the campaign and callback jobs together. It uses the pinned agent release and rejects changes in eligibility and queue state. The existing queue enforces concurrency and spending. Owners can pause and resume. Emergency stop cancels pending work.

The clean install and SDK drift, lint, typecheck and build passed. All 192 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. The added integration tests exercised a reviewed launch through a recorded simulation, budget and count caps, concurrent retries, tenant denial and opt-out after approval.

Next persist each callback attempt, including failures and cancellation, and expose the results through Calls history.

## 2026-12-12 UTC · codex/billie-call-attempts

Recorded simulated outbound attempts as part of queue reservation and settlement. The Calls history API exposes paginated success, failure, expiry and cancellation records. Timed transcript excerpts appear in the report and through Billie's founder chat. An attempt's cost is a simulated estimate or settlement. Customer intent remains unverified.

Clean install, SDK drift, lint, type checks, build, 194 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. The new checks cover failed then successful dispatch, cursor and tenant isolation, cancellation, expired-worker races and the founder report. GitHub Actions passed PR #13.

Next use saved call evidence to [draft and review a follow-up](NEXT_TASK.md) with separate callback consent and explicit scheduling.

## 2026-12-12 UTC · codex/billie-follow-up

Added owner-reviewed follow-up drafts that link a completed attempt to a proposed time. Approval verifies a separate active callback receipt recorded after the source attempt and creates one simulated job. Retries return its existing schedule, reservation checks the same receipt and stop cancels related work. Operations return queue status without exposing consent proofs.

A clean install passed SDK drift, lint, type checking, build, 198 application tests and five migration tests. Both npm audits reported zero known vulnerabilities. Four new follow-up tests cover stale consent, duplicate approvals, isolation, cancellation and parent emergency stop. GitHub Actions passed PR #14.

Next expose bounded Today and Action Center data for the founder.

## 2026-12-12 UTC · codex/billie-today

Added owner-only Today and Action Center endpoints. Today derives UTC attempt and simulated settlement totals from stored records, reports queue and campaign counts, and links upcoming simulated demos and pending reviews. Action Center returns bounded task, campaign and follow-up links with the complete count. Private message content and callback receipts stay out of the projection.

Clean install, SDK drift, lint, type checks, build, 200 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. Two added checks cover UTC boundaries, expired history, review limits, tenant denial and duplicate follow-up replays. GitHub Actions passed PR #15.

Next add [reviewed knowledge publishing in founder chat](NEXT_TASK.md).

## 2026-12-12 UTC · codex/billie-knowledge-review

Added reviewed plain-text agent knowledge through founder chat. The owner sees the target, exact content and source revision. Approval writes the offline index and audit decision together. Another publication, revocation or provider mismatch can invalidate a draft. Transcript-grounded learning suggestions preserve the evidence and require separate reviewed wording for publication.

Clean install, SDK drift, lint, type checks, build, 202 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. New integration checks cover owner and tenant denial, approval replay, stale revision and revoked source handling, and retrieval in a subsequent simulated call. GitHub Actions passed PR #16.

Next rehearse synthetic backup and recovery.

## 2026-12-12 UTC · codex/billie-restore-rehearsal

Verified a logical backup and restore of a synthetic Billie workspace into a fresh disposable database. The rehearsal compared records and indexes, preserved owner and tenant boundaries, replayed a knowledge decision and a follow-up draft, retained opt-out and booking idempotency and reclaimed an expired lease with one mock settlement. It also rejected a consumed callback receipt after restore. The prior knowledge milestone passed GitHub Actions on PR #17.

Clean install, SDK drift, lint, type checking, build, 203 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. The rehearsal uses the existing test replica set. An approved independent staging restore and hosted backup checks remain outstanding.

Next add versioned prospect profiles with staff-reviewed contact evidence.

## 2026-12-12 UTC · codex/billie-prospect-profile

Added tenant-scoped, revisioned prospect profiles and staff-reviewed number observations. An HTTPS citation and observation date support each recorded comparison. Phone formatting, source matches, reachability and consent are independent. Profile writes preserve the original lead and its suppression state. Two tests cover foreign tenants, role restrictions, invalid evidence, concurrent edits and verified provider-free behavior.

Clean install, SDK drift, lint, strict type checks, build, 205 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. GitHub Actions passed PR #19. The revised prospect and Calls contracts are documented for Stitch.

Next review the milestone stack and continue staging acceptance and permitted source integration. See NEXT_TASK.md and BILLIE_MVP_CHECKLIST.md for open gates.

## 2026-12-12 UTC · codex/billie-knowledge-attachments

Added TXT and DOCX attachment extraction to the existing founder knowledge review. The AI Employee screen can show the extracted text and source metadata before an owner decision. Original bytes are discarded after extraction, and the message digest preserves replay checks. The parser reads only the relevant Word XML entries with fixed size, depth and entry limits. The write remains in the existing knowledge review transaction and requires no database migration.

Clean install, SDK drift, lint, strict type checking, build, 208 application tests and five migration tests passed. Both npm audits reported zero known vulnerabilities. Three additional integration tests verify extraction, owner approval, source replay, tenant boundaries, rejected uploads and retrieval in a simulated call. GitHub Actions passed PR #20.

Next add bounded PDF extraction for text-based documents. Staging, live indexing and provider acceptance remain approval gates.

## 2026-12-13 UTC · codex/billie-knowledge-pdf

Added text-based PDF uploads to Billie founder chat and the AI Employee knowledge review. The worker extracts embedded text locally and discards the original bytes. The same owner decision publishes the reviewed text to the offline index after checking its source revision. PDF support adds an optional attachment format to the existing card structure and requires no database migration. Added a saved-card rollback check to the deployment runbook.

Clean install, SDK drift, lint, strict type checking, build, 211 application tests, five migration tests and the compiled worker smoke test passed. The PDF cases covered explicit approval, stream and JSON replay, stale updates, tenant denial, unsupported input, worker saturation, cancellation and timeout. Both npm audits reported zero known vulnerabilities. The npm advisory check for the bundled PDF.js version returned no advisories.

Next add tenant-scoped prospect filters for Stitch. Live indexing, approved staging, consented provider validation and the remaining Billie acceptance journeys are open.
