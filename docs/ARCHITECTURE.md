# Proposed architecture
Current Express/MongoDB application remains intact until migration is approved.
```mermaid
flowchart TD
 A[Web / Mobile / Admin] --> B[HTTPS gateway]
 B --> C[Modular KWS API]
 C --> D[Auth / Tenancy / Agent configuration]
 C --> E[CRM / Booking / Secure tools]
 C --> F[Knowledge / Conversations / Usage]
 D --> G[(PostgreSQL + RLS)]
 E --> G
 F --> G
 F --> H[(pgvector / Private storage)]
 C --> I[Queues / Cron / Workers]
 I --> G
 J[Browser voice / SIP] <--> K[Managed voice runtime]
 K --> L[Signed webhooks]
 L --> C
 K <--> E
 E --> M[Calendar adapter]
 F --> N[Text AI adapter]
 C --> O[Messaging adapter]
 C --> P[Monitoring / Audit]
```
Keep real-time audio outside short-lived API functions. Use versioned agent configuration, trusted tenant/session context, validated tools, durable events, bounded retries, deduplication and asynchronous post-call analysis. Start modular monolith; scale on measured concurrency, database load, queue age, provider limits and latency. Use backups, restore tests and cost caps. No unsupported capacity guarantees.

## Implemented Billie founder workflow

KWS Flow uses the existing Express router, owner membership, Zod contracts, MongoDB transactions and generated client. The founder message entry points share a deterministic command registry. It invokes read operations or creates an immutable proposal. A separate authenticated decision commits the proposed change and a review record together. A chat message, a model answer, CSV contents or retrieved evidence can never act as a decision.

Founder threads have separate storage because the existing customer conversation list grants staff access. They pin a published agent version, reuse offline chat retrieval and never send founder messages to hosted models. Up to four prior knowledge turns are used for follow-up questions. The private memory ledger is separate from published customer knowledge. See [Billie acceptance](BILLIE_MVP_CHECKLIST.md) for the remaining phases.
