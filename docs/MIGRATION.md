# Database and runtime migration rehearsal

**Proposed, 2026-12-11 UTC.** Keep Express and MongoDB as the active stack. The baseline at `9ab1b2d` has two Mongoose collections and one cookie-based admin identity. Neither collection has a tenant key. No data movement, hosted resources, credentials or production changes are authorized by this document.

## Evaluate two independent changes

| Option | Benefit | Evidence needed before choosing |
| --- | --- | --- |
| Keep Node, Express and MongoDB | Reuse the website API and current operations. Lowest immediate engineering cost. | Prove application-level isolation for every query, aggregate, job and file. Measure search quality and cost, database contention, backup recovery and request latency. |
| Keep Express, trial Supabase PostgreSQL | Transactions and composite keys for bookings, usage and memberships. [Row-level security](https://supabase.com/docs/guides/database/postgres/row-level-security) adds isolation. [Hybrid search](https://supabase.com/docs/guides/ai/hybrid-search) combines full text and vector retrieval. | Verify membership policies, query plans, index size, regional latency, pool saturation, restoration and forecast costs. Keep identity migration separate. Start with disposable local PostgreSQL. |
| Trial Hono on Cloudflare Workers separately | A thin HTTP adapter can reuse domain services, Zod contracts and provider interfaces. Test bounded HTTP routes and streamed responses first. | [Hono supports Workers](https://hono.dev/docs/getting-started/cloudflare-workers). [Node compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/) is partial. Verify dependency bundling, cookie and proxy handling, streaming cancellation, raw webhook signatures, CPU, memory, connection limits and database distance. Keep media transport and durable jobs outside request handlers. |

Prefer a PostgreSQL trial first if approved. Keep one public API. Reuse service tests across HTTP adapters and repository tests across data stores. Exercise a capped pool on Node and [transaction pooling](https://supabase.com/docs/guides/database/connecting-to-postgres) for short-lived clients, with prepared statements disabled where unsupported. Use transaction-scoped identity and test consecutive requests as different tenants on the same connection.

**Cost check.** Vendor pages checked 2026-12-11 UTC list [Supabase Pro](https://supabase.com/pricing) from USD 25/month and [Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) from USD 5/month. These are separate starting prices. Compare against measured current hosting, including parallel operation during rollback. Add compute, CPU time, requests, indexes, egress, backups, storage, queue, logging, model tokens, carrier and voice minutes. [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and plan allowances vary. Benchmark identical synthetic workloads at expected and peak concurrency, recording p50/p95 latency, error rate, queue age and cost per completed conversation. Recheck terms, approved region, budget and retention before any purchase. No benchmarks or savings are claimed here.

## Compatibility projection

| Legacy export | Candidate destination | Invariant |
| --- | --- | --- |
| `ContactMessage` | `contact_messages` | Retain `workEmail`, message, notes and statuses `unread`, `contacted`, `follow-up`, `archived`. |
| `DemoRequest` | `demo_requests` | Retain `email`, method, preferred date string, notes and statuses `new`, `scheduled`, `closed-lost`. No inferred appointment or outreach permission. |
| Both | `tenant_id`, `id`, `legacy_id`, `status`, `created_at`, `updated_at`, `legacy_fields` | Map canonical lowercase ObjectId to `legacy_id`. Preserve millisecond timestamps in UTC. Keep remaining allowlisted fields, including `__v`, as private JSONB for exact reconstruction. Preserve absent and empty values separately. |

Assign each export to an owner-verified tenant using a protected manifest. Quarantine ambiguous ownership, unexpected fields or invalid records. Never derive membership from contact details, model output or submitted tenant IDs. The rehearsal derives a stable [UUIDv8](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.8) from the tenant, table and legacy ID. Require a primary key and a unique `(tenant_id, legacy_id)` per table. Abort on collisions, including any conflict with previously imported rows. Only replay a matching identity and expected revision. Use composite tenant foreign keys and enforce both read and write policies, including on storage objects.

Retain legacy `/api` request and response bodies, ObjectIds, validation, cookie behavior, admin filters, sorting, pagination and aggregate semantics within the assigned tenant. Legacy admin credentials confer no organization memberships. For PostgreSQL-originated legacy writes, allocate a compatible ObjectId and record it durably before returning success. Introduce new organization and agent operations under `/v1`.

## Rehearsal and evidence

Run from the repository root with Node 24. Only type imports refer to application models. No runtime package, network or database is used by the Node rehearsal.

```sh
node --experimental-strip-types --test migration/*.test.mts
```

Five tests passed on Node 24.22.3. They check all current statuses, stable tenant and table identities, duplicate rejection, field and timestamp parity, invalid shapes, and reverse mapping. This exercises synthetic in-memory projections only. It cannot validate SQL, BSON decoding, data quality, real backup restore, RLS or deployment compatibility.

The separate [tenant-rls CI job](../.github/workflows/ci.yml) runs the [SQL exercise](../migration/tenant-rls.sql) on a disposable PostgreSQL cluster with a private Unix socket and TCP disabled. To repeat locally from the repository root, use a non-root shell with PostgreSQL server and client binaries on PATH and no external database settings.

```sh
(
  set -eu
  PGHOST=$(mktemp -d)
  export PGHOST PGDATA="$PGHOST/data"
  initdb --auth-local=peer --auth-host=reject --no-locale --encoding=UTF8
  pg_ctl -w -o "-k '$PGHOST' -c listen_addresses=''" start
  trap 'pg_ctl -m fast -w stop && rm -rf -- "$PGHOST"' EXIT
  createdb kws_rls_rehearsal
  export PGDATABASE=kws_rls_rehearsal
  psql -X -f migration/tenant-rls.sql
  psql -XAt -v ON_ERROR_STOP=1 -c "
    SELECT to_regnamespace('kws_fixture') IS NULL
      AND NOT EXISTS (SELECT FROM pg_roles WHERE rolname IN ('kws_fixture_a', 'kws_fixture_b'))
  " | grep -x t
)
```

**Local result, 2026-12-11 UTC.** PostgreSQL 17.12 passed the transaction on a disposable cluster. Two non-owner roles saw only their respective rows. Cross-tenant writes were blocked and the authorized update succeeded. After `ROLLBACK`, a separate connection confirmed both roles and the fixture schema were absent. This verifies a synthetic policy example. Repeat against the proposed application schema, authenticated claims, revoked memberships, missing identity, pooled sessions and private storage before approval. [Database owners, superusers and bypass roles](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) can evade ordinary policies. Exclude them from user request paths.

## Proposed cutover and rollback

1. **Before real data or a framework change**, obtain explicit owner approval. Agree on maximum downtime, recovery time, acceptable latency and cost thresholds. Require zero tenant leaks, zero lost writes and exact legacy parity. Test encrypted backup restoration in isolation, including [separate object backups](https://supabase.com/docs/guides/platform/backups).
2. **Rehearse with synthetic records** through both repositories. Compare every returned field, ID, per-tenant count and status histogram. Replay create, update and delete events twice. Test stale writes, duplicate IDs, outages, direct object reads, admin statistics and reverse replay. Keep all outbound effects disabled.
3. **After separate data authorization**, keep MongoDB the only writer. Capture an ordered change stream and durable resume token before an aligned snapshot. Verify source topology supports consistent capture. Otherwise require an approved write freeze for the entire copy. Load in restartable batches, reconcile updates and tombstones, and compare shadow reads without exposing data in logs. Abort on gaps or drift.
4. **Only after production approval**, pause mutations and consumers, drain changes to a recorded boundary and repeat reconciliation. Switch one writer to PostgreSQL behind a routing flag. Write a transactionally ordered rollback journal alongside each mutation, including original identity, revision and deletes. Keep the old store recoverable and block incompatible new write shapes throughout the rollback window.
5. **On any isolation, parity, budget or reliability breach**, stop writes and consumers. Before cutover, retain MongoDB routing. After cutover, replay the journal once per event ID into isolated MongoDB staging, verify parity through the last acknowledged write and restore MongoDB routing only after verification. On a gap, remain read-only and escalate. Reconcile webhook and outbox IDs before resuming consumers. Require separate approval to retire the old store.
6. **Evaluate the runtime independently** after database stability. Canary read-only traffic against the same database and contracts, then authorized writes through the same idempotency store. Revert the HTTP routing flag on regression without changing the database.
