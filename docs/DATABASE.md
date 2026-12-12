# Data model

## Current MongoDB collections

The existing ContactMessage and DemoRequest models serve the original website. They do not grant sales permission or create tenant records. The workforce module stores separate organizations, memberships, agent drafts and immutable releases, approved knowledge, conversation messages, voice leases, usage counters, signed webhook receipts and audit metadata. Sales collections include leads, consent receipts, campaigns, callback jobs and the simulated calendar. Initialize the declared indexes on a replica set before accepting traffic.

A partial unique index on `organizationId` and `simulation.callId` applies only to simulated calls. Existing conversations need no backfill. The fixed internal member label `mock-sip` cannot match a visitor's UUID. Conversations with a simulation marker are read-only and expire after 30 days. Campaigns without a scenario retain receipt-only behavior. The callback job and conversation link commit in one transaction.

Before rolling back to code without simulation support, disable inbound rehearsals and drain the simulator. Restrict tools on affected conversations until all serving versions enforce the simulation guard. Leave the index and documents intact. Do not resume scenario campaigns on an older worker.

## Proposed PostgreSQL relationships

See [migration and rollback](MIGRATION.md) for the owner approval gate and synthetic verification.
```mermaid
erDiagram
 ORGANIZATIONS ||--o{ MEMBERSHIPS : has
 ORGANIZATIONS ||--o{ AGENTS : owns
 AGENTS ||--o{ AGENT_VERSIONS : versions
 ORGANIZATIONS ||--o{ CONTACTS : owns
 CONTACTS ||--o{ LEADS : qualifies
 CONTACTS ||--o{ CONSENT_RECORDS : records
 AGENTS ||--o{ CONVERSATIONS : handles
 CONVERSATIONS ||--o{ MESSAGES : contains
 CONTACTS ||--o{ APPOINTMENTS : requests
 ORGANIZATIONS ||--o{ KNOWLEDGE_DOCUMENTS : owns
 KNOWLEDGE_DOCUMENTS ||--o{ KNOWLEDGE_CHUNKS : contains
 ORGANIZATIONS ||--o{ USAGE_EVENTS : tracks
```
Additional proposed tables: profiles, agent_tools, knowledge_sources, call_events, recordings, phone_numbers, campaigns, call_jobs, calendar_connections, workflows, workflow_runs, outbox_events, integrations, webhook_events, subscriptions, invoices, audit_logs.
Use tenant-scoped foreign keys, UUIDs, timestamps, RLS, membership checks, indexes, private storage and unique idempotency constraints. Restrict service-role use. Migration: map legacy fields/statuses, test synthetic data, reconcile counts, preserve IDs and plan rollback; obtain approval before touching real data.
