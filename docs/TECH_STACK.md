# Technology stack

The current API runs on Node.js 24, TypeScript, Express 4 and Mongoose 9. Use a MongoDB replica set for transactions. Zod validates requests and produces the OpenAPI schemas. The SDK uses openapi-typescript and openapi-fetch. Browser voice uses ws and the Fish adapter uses MessagePack. Vitest, a disposable MongoDB replica set and GitHub Actions cover the local contracts.

The website admin API uses a signed JWT cookie. Workforce routes use scoped bearer tokens with server-side membership checks. Express middleware handles headers, origin control and per-process rate limits. See [security](SECURITY.md) for remaining operational safeguards.

The default runtime is offline. Gemini and Fish adapters have synthetic transport tests only. SIP and calendar operations are simulations. Google Calendar, WhatsApp, transactional email, external monitoring and production telephone providers remain candidates. Verify price, regional availability, data retention, quotas and operational latency before selecting providers.

Hono on Cloudflare Workers and Supabase PostgreSQL remain subject to the [migration evaluation](MIGRATION.md) and owner approval. The PostgreSQL rehearsal uses local synthetic fixtures.
