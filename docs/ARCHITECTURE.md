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
