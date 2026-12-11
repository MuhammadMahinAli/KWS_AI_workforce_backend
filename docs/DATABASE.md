# Proposed database
Existing models: ContactMessage and DemoRequest.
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
