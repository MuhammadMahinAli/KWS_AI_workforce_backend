# Cloud deployment runbook

The image packages one Express API with browser voice and chat. Run the same build in isolated staging before requesting owner approval for production. Keep external model, telephone and messaging access disabled during tests. This guide does not provision resources, migrate data or launch campaigns.

## Build and validate

Use a clean checkout of the exact reviewed commit, Node 24 and Docker with BuildKit.

```sh
npm ci
npm run check
npm run check:sdk
node --experimental-strip-types --test migration/*.test.mts
npm audit --omit=dev --audit-level=high
docker build --pull --tag "kws-api:$(git rev-parse --short HEAD)" .
```

The Dockerfile pins Node 24 on Debian bookworm slim by digest. Recheck that pin for security releases before deployment. The install steps verify HTTPS and use the committed npm lockfile. If your network requires a private CA, add `--secret id=proxy_ca,src=/path/to/ca.pem` to the Docker build. Keep credentials and application secrets outside the build context. Scan the resulting image and record its immutable digest, source revision, configuration version and test evidence. Promote the same digest across environments.

## Runtime configuration

- Start with one always-on container in an approved region near the database. Choose a service supporting HTTPS, WebSocket upgrades, streamed HTTP responses and restart on failure. Disable scale-to-zero. A single instance can experience downtime during restarts.
- Use a private MongoDB replica set with TLS, authenticated access, transactions, majority writes and encrypted backups. Use separate databases and credentials per environment. Restrict the app identity to its database. Startup initializes collections and indexes, including unique and TTL indexes. Verify the resulting indexes and database permissions before admitting traffic.
- Run the image as its default non-root user with a read-only root filesystem. Use the default Node command directly to receive termination signals. Target the platform's assigned `PORT` or 4000. The runtime contains compiled code and production dependencies. Run administrative TypeScript scripts from the matching trusted checkout in a private terminal, following [API setup](API.md).
- Inject `MONGODB_URI`, `JWT_SECRET`, `ADMIN_ID_HASH` and `ADMIN_PASSWORD_HASH` from a secret manager. Preserve literal dollar signs in bcrypt hashes. Set `FRONTEND_ORIGIN` to the exact HTTPS origin, `NODE_ENV=production`, `JWT_EXPIRES_IN=1h` and `KWS_PROVIDER_MODE=mock`. Optional [signed mock webhooks](WEBHOOKS.md) require a separate secret. Never share secrets between staging and production.
- Terminate TLS at the trusted edge. Restrict access to that edge, overwrite forwarded client headers and set `TRUST_PROXY_HOPS` only for a verified fixed path. Configure a same-site frontend for strict admin cookies. Disable buffering, caching and automatic retries of writes and streams. Allow WebSocket upgrades on `/v1/voice/stream`, a connection duration exceeding five minutes and idle timeouts sufficient for speech pauses. Keep provider keys and personal data out of logs.

## Health and shutdown

Both probes return only a status and set `Cache-Control: no-store`. Liveness reports `live` with HTTP 200. Readiness reports `ready` with 200 after startup while Mongoose is connected, and `unavailable` with 503 when disconnected or draining. Mongoose connection state can lag an outage by a heartbeat. Continue to monitor failed requests and slow queries.

Set a termination grace period of at least 40 seconds. On SIGTERM or SIGINT the server marks readiness unavailable, stops admission and waits for HTTP requests, the optional simulation poll and final voice receipts. Voice sockets receive close code 1001 and have two seconds to disconnect. The process disconnects MongoDB after draining. A 35-second hard deadline exits with an error if shutdown stalls. Remove the instance from the upstream pool before sending the signal. Recover any interrupted leases before resuming dispatch.

## Release checks

1. Wait for startup and index creation. Use `GET /health/live` for process liveness and `GET /health/ready` for traffic admission. Route traffic only on HTTP 200. On 503 remove the instance from rotation and inspect MongoDB connectivity. Avoid restarting an entire fleet during a database outage.
2. In staging, use synthetic fixtures and two isolated organizations. Exercise both website forms, admin authorization and cross-tenant denial. Verify chat delivers incremental events through the proxy. Confirm [voice](VOICE.md) ticket reuse fails, mock interruptions persist only heard speech and expired sessions close. Check opt-out, duplicate booking, concurrency and campaign stop with simulators.
3. Test database unavailability, restore a backup into a disposable database and compare counts, tenant boundaries, suppressions and idempotency records. Send SIGTERM to an isolated instance, verify traffic drains and confirm reconnect behavior after restart. A broken voice session needs a fresh conversation and ticket. Never replay microphone audio automatically.
4. Review latency, error rates and monthly costs with the owner. Obtain explicit approval before production rollout, any live operation or purchase. Keep the previous compatible image available. Shift a small share of new connections first and drain active streams before removing old instances. For regressions, stop affected campaigns, route back to the previous image and compatible configuration, and reconcile pending jobs before resuming. Keep the database intact. See the separate [migration and rollback plan](MIGRATION.md).

## Operations and cost

Monitor status counts, readiness loss, p50/p95 latency, first chat event, voice interruption delay, socket saturation, MongoDB pool waits, queue age and recurring job failures. Alert on persistent 5xx responses, rate limits, exhausted budgets and any tenant isolation failure. Log request IDs and aggregate counts. Exclude tokens, raw webhooks, request bodies, transcripts and telephone numbers.

Set infrastructure alerts for compute hours, backups, storage, logs and egress. Compare measured peak demand with the configured 32-socket admission ceiling per instance. Add replicas only after testing shared limits, database pool capacity, credential rotation and connection draining. Application rate limits are per process. Daily usage counters measure attempts. Simulated campaign costs do not estimate provider bills. Before enabling billable integrations, establish separate hard limits for tokens, voice duration, carrier charges and concurrency. Confirm consent, retention, regional restrictions and incident response before using customer data.

## Billie sandbox and release gates

Run the founder workflow with an isolated synthetic organization and a server-side owner credential. Keep both mock defaults, initialize the four [Billie models](DATABASE.md) and run `npm test -- tests/billie.test.ts`. Disable request body logging at the edge and application. Chat messages, previews and memory can be sensitive. CSV text is transient and approval requires the exact file again.

Use separate secret sets and databases for local, staging and production. Keep founder endpoints inaccessible to public frontends until a trusted server authenticates the founder and enforces access, session and CSRF protections. Before live onboarding verify deletion policy, encrypted backups and restoration of private memory, approvals and opt-outs. Roll back the image with pending reviews preserved. No live provider, hosted database or production environment has been validated for this milestone.

Before enabling PDF uploads, test an image rollback with a saved PDF review card. The earlier TXT and DOCX image rejects PDF filenames and formats in saved cards. Prepare a compatible fallback from that release by widening the saved `propose_knowledge` origin filename and format validators to include PDF while keeping its upload formats at TXT and DOCX. In staging, confirm the fallback reads the conversation and pending approvals and lets the owner decide the saved task. Preserve the task records and database during a rollback.

## Disposable Billie recovery rehearsal

Run `npm test -- tests/billie-recovery.test.ts` with Node 24 and the replica-set fixture from [Testing](TESTING.md). The suite uses generated credentials, fictional prospects and mock SIP. It takes an in-memory BSON snapshot of the quiescent fixture database with one expired reservation, restores into a fresh random database and recreates application indexes. The test compares restored BSON documents and unique, partial and TTL indexes before accepting requests.

After restore it checks owner authentication, tenant denial, knowledge and follow-up approval replay, suppression, booking idempotency and a queued callback that recovers its lease exactly once. Old consumed consent cannot schedule a follow-up. A later simulated call retrieves the approved knowledge. The rehearsal uses a second database on the same disposable replica set. Validate independent cluster restoration, encrypted backup retention, point-in-time recovery and real provider reconciliation in approved staging.
