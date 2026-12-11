# Security
Threats: cross-tenant access, broken auth, forged/replayed webhooks, prompt injection, unauthorized tools, duplicate booking, spam, secret leakage, denial of service and runaway AI costs.
Controls: JWT verification, RBAC, tenant RLS and storage policies, validated queries, scoped service credentials, signed webhooks, replay defense, safe retries, tool allowlists, spending limits, audit and secret managers. Review secure cookies, CSRF, CORS, proxy configuration and search input validation in existing code. Limit transcript/recording retention and access. Review applicable privacy and telecom obligations before live deployment. Test backup restoration. No production secrets or real customer information in this public repository.

## Legacy safeguards

The configured admin belongs to the original KWS website only. Its cookie grants no authority over other organizations. Admin mutations reject a mismatched browser origin. Clients without an Origin header must still authenticate on protected routes. Logout clears the cookie, but a copied token remains valid until expiry or key rotation. Use short durations and TLS. Keep the signing key separate from external provider credentials.

Request bodies and driver errors must not appear in logs. Public and login rate limits are per process. Use a shared store or upstream limits before scaling replicas. Set trusted proxy hops only for a verified network topology. Route logs by request ID, avoiding identifiers and personal data in metrics.
