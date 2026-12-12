# Architecture decisions
Observed: existing Express/MongoDB implementation.
Product direction: sales agent first, reusable multi-tenant workforce.
Proposed: modular cloud-hosted TypeScript; Hono/Workers and Supabase migration; managed voice with replaceable model/SIP providers; hybrid RAG and secure tools; bounded functions outside audio path. These require verification and migration approval.
Requested: GitHub docs plus AGENTS.md for shared Codex context.
Safeguard: public-safe documentation only. Open choices: migration path, providers, hosting region, budgets, concurrency, retention and deployment. Record rationale, alternatives, consequences, evidence and owner approval for material changes.

## Legacy stabilization

Keep Express 4 and MongoDB. Separate application construction from startup so tests use real middleware against an isolated database. Pin Node 24, align Express types and move to patched Mongoose 9 and Zod 4 after exercising existing contracts. Use a replica set for integration tests so future transaction checks are possible. The legacy KWS collections remain separate from future tenant resources. See README for environment and rollback changes.

## Database rehearsal

Keep Express and MongoDB active. [Evaluate PostgreSQL independently of a Workers migration](MIGRATION.md). Require a single writer, reversible mapping, tenant-aware keys, policy tests and reconciled rollback before an approved cutover. A validated synthetic fixture does not establish production readiness.
