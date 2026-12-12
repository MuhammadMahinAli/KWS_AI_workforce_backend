# Security
Threats: cross-tenant access, broken auth, forged/replayed webhooks, prompt injection, unauthorized tools, duplicate booking, spam, secret leakage, denial of service and runaway AI costs.
Controls: JWT verification, RBAC, tenant RLS and storage policies, validated queries, scoped service credentials, signed webhooks, replay defense, safe retries, tool allowlists, spending limits, audit and secret managers. Review secure cookies, CSRF, CORS, proxy configuration and search input validation in existing code. Limit transcript/recording retention and access. Review applicable privacy and telecom obligations before live deployment. Test backup restoration. No production secrets or real customer information in this public repository.

## Legacy safeguards

The configured admin belongs to the original KWS website only. Its cookie grants no authority over other organizations. Admin mutations reject a mismatched browser origin. Clients without an Origin header must still authenticate on protected routes. Logout clears the cookie, but a copied token remains valid until expiry or key rotation. Use short durations and TLS. Keep the signing key separate from external provider credentials.

Request bodies and driver errors must not appear in logs. Public and login rate limits are per process. Use a shared store or upstream limits before scaling replicas. Set trusted proxy hops only for a verified network topology. Route logs by request ID, avoiding identifiers and personal data in metrics.

## Workforce response boundaries

Return only the parsed Zod result from JSON operations. Parsing a copy while sending the original object can leak internal fields added by an adapter. A malformed response fails with a generic server error. Strict campaign snapshots validate before streaming. Conversation status events explicitly select the conversation ID, state and count. Test projections using synthetic storage metadata in `tests/response.test.ts`.

The application enforces organization filters and role checks in MongoDB. The PostgreSQL policies are a rehearsal. Live credentials, paid usage caps, regional calling rules, provider privacy settings, backup recovery and retention sign-off remain release gates. See [deployment](DEPLOYMENT.md) and [sales](SALES.md).

Billie reviews are owner-only and tied to a server-created task. A review accepts no replacement memory or tenant field. A CSV approval verifies a SHA-256 digest of the filename and content and runs validated, research-only upserts in a transaction. Never treat a file digest as a secret. Keep request bodies, previews and audit data private. Use plain text rendering even for data from approved sources. Protect any future spreadsheet export from formula execution. Anonymous website sessions, operators and viewers must never receive founder history.
