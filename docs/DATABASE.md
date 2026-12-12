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

## Billie collections and indexes

All four models are scoped by organization. Only an authenticated owner can access the founder routes. Conversation history is shared by the owners of an organization, so key rotation does not orphan it.

- BillieThread pins an agent release, title, archive flag and turn count. The organization, archive flag and modification time support recent chat lookup.
- BillieTask stores a question, reply, validated card, author and optional decision. Unique indexes cover organization plus conversation with either key digest or sequence. The thread counter and accepted task commit together. The CSV file is discarded after each request. Its digest, display name and preview remain with the task.
- BillieMemoryRevision appends an approved value or a disable marker. The unique key includes organization, agent, normalized topic and revision. Keep approval and source task references. A stale proposal cannot overwrite a newer revision.
- BillieReview records task ID, action, decision, approver and time without importing the conversation text. One decision per organization and task survives chat deletion for 90 days, subject to MongoDB TTL cleanup.

Initialize collections and indexes before routing requests. Existing records need no conversion. Deleting a thread removes its tasks transactionally. Memory revisions and CRM records persist independently. Disable is logical and preserves the older values. A production deletion policy remains open. Roll back by disabling founder routes and restoring the previous compatible image. Leave new collections intact.

### Reviewed discovery evidence

ProspectEvidence stores the organization, prospect, discovery task, source reference and validated finding. Unique indexes enforce one finding per prospect and one use of each fixture reference per organization. Approval inserts leads, findings and the review in one transaction. The finding survives chat deletion. No backfill is required.

Pending previews hold reserved fictional numbers in a private task field. The server removes that field when approval or rejection commits. The original CRM phone remains protected by the lead projection. Evidence views recalculate current suppression and eligibility from the lead. Task cards show data as of the turn.

### Approved strategy revisions

BillieStrategy stores the reviewed plan, agent release, source discovery task, review task, approver and approval time. Unique indexes scope revisions to the organization and discovery task and enforce one strategy per review. Saving a revision commits in the owner decision transaction. Retrieving a version requires owner membership. Store review-time contact status for audit and fetch current eligibility before a future execution. The additive collection requires index initialization.

### Campaign drafts

BillieCampaignDraft stores settings, the parent strategy revision, the review result and owner approvals. Review snapshots project prospect IDs, names and outcomes. The private digest binds the reviewed set to current permission revisions. The new campaign ID equals its originating draft ID. Launch updates the draft, creates the existing campaign and callback rows, and acquires write locks on selected leads in one transaction. Additive campaign fields pin the strategy and agent release.

### Callback attempts

SalesCallAttempt records the reservation ID, organization, job, campaign, prospect, attempt number and status. It stores an end time and safe terminal outcome when available. Unique organization, job and attempt number prevents replayed reservations from duplicating history. A TTL index purges records after 90 days. No raw phone, contact receipt, provider authorization or recording is stored here. Existing jobs have no reconstructed attempts. New mock transcripts can include an optional observed offset on each message.

### Follow-up approval and queue binding

BillieFollowUp stores the source attempt, requested instant, idempotency key, review state and resulting job. The organization and key form a unique index. Existing lead and callback collections gain optional private receipt IDs. Legacy callbacks continue using the existing consent check. For a reviewed follow-up the queue also matches the active receipt ID, with locator metadata withheld from responses. The separate simulation campaign reserves a fixed budget for one call. Its root campaign reference lets stop cancel all associated work.

### Today query indexes

The owner dashboard reads existing collections. Add tenant and time indexes for attempt settlement, queued callback dates, appointment inventory and pending decisions. Review snapshots use bounded projections. Counts are calculated separately from the display limit. No migration of existing records is required.

### Prospect profiles

SalesProspectProfile stores optional descriptive fields and capped staff-reviewed source observations beside the original lead. The organization and lead form a unique key. Updates compare the current revision and save one replacement atomically. Persist dates, source links and number comparison results. The original CRM number remains in SalesLead. Profile edits never alter consent or dispatch state.

### Training attachment drafts

BillieTask stores a training attachment's review-ready text and optional origin metadata in the existing knowledge proposal card. The message replay digest binds the submitted filename and bytes. A decision publishes the saved text through the normal knowledge revision transaction. No new collection or migration is required. Deleting the founder thread removes its drafts. Published sources follow the existing knowledge revocation workflow.
