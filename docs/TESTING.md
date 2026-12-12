# Verification

Use Node 24, `npm ci`, then `npm run check` for ESLint, strict type checks including tests, the production build and Vitest. Run `npm audit` separately. GitHub Actions runs on pull requests and pushes to master with read-only repository access and blocks high or critical runtime advisories.

Vitest starts one disposable MongoDB 7.0.50 replica set, creates a random database per suite and clears synthetic fixtures between tests. It ignores developer database connection strings. The first run downloads the official MongoDB binary through mongodb-memory-server-core. To use an existing local binary, set `MONGOMS_SYSTEM_BINARY` to its absolute path. No cloud provider keys or production data are required.

The legacy integration suite exercises public submissions, the admin cookie lifecycle, access control, rate limiting, CORS, validation, search, pagination, aggregate counts, update allowlists, error handling and environment validation. Run just this suite with `npm test -- tests/legacy.test.ts`.

Keep synthetic fixtures and provider mocks for all new workflows. Require cross-tenant denial, webhook replay and failure recovery checks. Verify retrieval grounding, unsupported claims, interruption handling, human escalation and independent tool authorization. Exercise a full enquiry → qualification → appointment → summary → usage flow. Before release measure queue depth, concurrency, provider latency and expense, and prove backup recovery. Record executed commands and actual results in progress.

Run `npm run check:sdk` to compare generated contracts with the checked-in OpenAPI and TypeScript definitions. A loopback integration test compares the public specification with the SDK snapshot and exercises visitor chat and staff-only route denial. Run `node --experimental-strip-types --test migration/*.test.mts` separately for the synthetic migration mapper. The [migration guide](MIGRATION.md) describes the isolated PostgreSQL rehearsal.
