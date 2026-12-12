# Sales and callback simulation

The sales service tracks permission and CRM state in MongoDB. It can simulate a due voice callback using a deterministic mock SIP receipt. The simulator never contacts a business, opens a telephone connection, sends a message or incurs provider charges.

## Research and permission

1. A trusted operator creates a lead from an approved source. Supply a business name, an E.164 phone number, a source of `research` or `enquiry`, and an opaque `sourceRef`. Use synthetic data during testing. Owners can also import the offline research fixtures described below.
2. Each organization has one lead per phone number. Repeating intake retains the original provenance and any suppression. Both source types start in research. Recording a business need adds 60 points and a decision maker adds 40. A score of at least 60 permits a later transition to qualified. A high score grants no permission.
3. A trusted person must verify and record evidence of a voice opt-in enquiry or a requested callback. The service accepts a `voice` channel, a kind of `opt_in_enquiry` or `requested_callback`, and an opaque `evidenceRef`. It opens the CRM record. Replaying a receipt never renews consumed permission. A receipt cannot authorize a second lead or a different purpose within the organization.
4. Record `opt_out` as soon as requested. Suppression is permanent through this service and cancels queued or reserved callbacks. Marking a lead won or lost also cancels outstanding work. An old worker cannot overwrite a cancellation. The permitted CRM stages after research are open, qualified, contacted, won and lost.

Only a trusted server may resolve organization membership, validate published agent ownership, grant consent or dispatch. Never let a model assert permission. A receipt reference alone cannot establish the truth of the recorded evidence. The operator must retain the evidence securely outside the public repository. Lead responses exclude phone numbers, private notes, source references and consent references.

## Offline discovery

Send `{"source":"synthetic"}` to `POST /v1/research/import` as the organization owner. The local source returns three fictional businesses. The server derives the organization from the credential. Each new record starts in research and remains ineligible until a verified permission is recorded. Repeating the import preserves existing records, including opt-outs and consumed receipts.

The server validates the whole feed before inserting rows. The `ResearchSource` adapter accepts at most ten candidates with reserved fictional numbers in the range `+12025550100` through `+12025550199`. It rejects unknown fields, including permission and tenant fields. The endpoint accepts no arbitrary URLs or uploaded lists and performs no external lookup.

## Campaign controls

Create a campaign with a tenant-owned published agent, a unique name, a positive budget in cents up to 1,000,000 and concurrency from 1 to 20. Schedule a callback with its campaign ID, lead ID, an ISO timestamp including the timezone, and a stable idempotency key. A matching retry returns the same job. Changing the request under that key returns a conflict. Each lead can have only one queued or reserved callback across campaigns in its organization.

Each invocation of `dispatchNext` considers one due job. MongoDB transactions reserve campaign capacity and 25 **fictional** cents per active simulation. Permission is checked at scheduling, reservation and completion. A successful simulation consumes permission, records a mock receipt and charges the simulated budget. A follow-up requires new evidence. The simulator cannot claim that anyone answered or attended a demo.

The service accepts at most 1,000 outstanding jobs per campaign. Stopping a campaign cancels queued and reserved jobs, releases capacity and permanently disables dispatch for that campaign. A failed simulator attempt retains a 60-second lease. Subsequent dispatch invocations reclaim expired leases and cancel a job after three attempts. Replaying an uncertain real-world dial would require separate carrier reconciliation.

Manual dispatch is available by default. Setting `KWS_SIMULATE_CALLBACKS=true` enables automatic polling in that server process. The first poll runs after 15 seconds. Each subsequent poll waits 15 seconds after the previous one finishes. A system cursor visits up to 16 campaigns per poll in ID order and wraps after the last page. Each active campaign can recover expired reservations and simulate at most one due callback per visit. Job queries use the organization stored on the campaign. Manual and automatic dispatch use the same mock SIP provider, permission checks and spending controls. Closing the HTTP server cancels future polls. Use the campaign stop endpoint to cancel queued and reserved jobs.

The summary reports lead count, currently qualified count, wins, wins divided by total leads, completed simulations and simulated spend. The list operations return up to 100 recent records. No external attribution or revenue calculation is implied.

## Optional callback scenarios

Owners may set `simulationScenario` to `services`, `pricing` or `demo` when creating a campaign. Omit the field for the original receipt-only behavior. The chosen scenario is fixed for that campaign name. A scenario never bypasses permission, spending, concurrency or stop checks. Both manual dispatch and the optional scheduler use the [offline call runner](VOICE.md).

The worker runs one mock turn outside the database transaction. It then rechecks the lease, campaign and lead eligibility. The transaction saves a closed transcript, links its `conversationId` to the job, consumes the permission and records the single fictional charge together. A cancellation that wins this race discards the result. A failed turn leaves a recoverable lease without consuming permission. A job may retain the conversation ID after the transcript expires. A 404 for that ID must never trigger another callback.

## Verification and rollout

Use a transaction-capable MongoDB replica set and initialize all unique and partial indexes before accepting traffic. Run `npm test -- tests/sales.test.ts tests/simulation.test.ts` with the disposable [test environment](TESTING.md). Verify research import, polling and cancellation, receipt reuse, opt-outs, closed leads, cross-tenant denial, callback races, budget and concurrency limits, stop and retry behavior.

Before any live rollout, obtain owner approval, verify campaign-specific evidence and regional calling restrictions, add encryption and retention controls for phone numbers, reconcile actual carrier fees and implement authenticated carrier events. Keep the simulator in place until these checks pass.

## Staff REST routes

All paths below follow `/v1`. Send a bearer credential for the current organization. Read access covers owners, operators and viewers. Write access covers owners and operators unless the table specifies owner only. Visitors cannot access any of these staff endpoints. Use the generated OpenAPI document for exact request and response types.

| Method and path | Purpose |
| --- | --- |
| POST /research/import | Owner only. Import or retrieve the three synthetic research leads |
| POST /leads | Intake a research record or enquiry without granting permission |
| GET /leads and GET /leads/{id} | Read the CRM queue and an individual lead |
| POST /leads/{id}/consent | Record a verified voice permission or opt-out |
| PATCH /leads/{id}/stage | Update the sales stage |
| POST /campaigns | Owner only. Configure budget and concurrency for a published agent in the same organization |
| GET /campaigns and GET /campaigns/{id} | Read campaign settings, state, reservations and spending |
| GET /campaigns/{id}/events | Read campaign snapshots through authenticated server-sent events |
| POST /campaigns/{id}/stop | Cancel outstanding work and permanently stop this campaign |
| POST /campaigns/{id}/dispatch | Simulate one due callback. An empty queue or full concurrency limit returns JSON null |
| GET /campaigns/{id}/jobs | List recent callback jobs and their outcomes |
| POST /callbacks | Schedule a single eligible callback using a stable key |
| POST /availability | Owner only. Add a future half-hour UTC slot |
| GET /availability | List available synthetic slots |
| POST /appointments | Reserve a synthetic slot for an existing lead in the organization |
| GET /appointments | List recent simulated reservations |
| GET /analytics | Retrieve tenant-scoped counts, simulated spend and conversion rate |

See [booking](BOOKING.md) for reservation conflict handling. Creating an appointment leaves voice permission unchanged. Run `npm test -- tests/sales-api.test.ts` for authenticated API and event-stream checks.

## Conversation tools

Staff can use `GET /v1/templates` to start a sales agent with approved knowledge and a list of allowed tools. An operator or owner can call `POST /v1/conversations/{id}/tools` with the selected tool and its arguments. The server enforces the published release pinned to the conversation. Booking and callback requests require explicit confirmation, a stable key and the usual eligibility checks. Record consent separately. Opt-out remains available after the conversation closes. Operators can review requests for a person at `GET /v1/handoffs`. Requests expire after 30 days.

Model output cannot invoke these operations. A staff member must match the lead to the conversation and verify any confirmation. By default the callback simulator records a receipt only. Scenario campaigns also save a synthetic transcript. Use `tests/tools.test.ts` to exercise the synthetic sales conversation, demo reservation and callback cancellation.
