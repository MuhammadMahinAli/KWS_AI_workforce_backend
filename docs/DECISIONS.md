# Architecture decisions
Observed: existing Express/MongoDB implementation.
Product direction: sales agent first, reusable multi-tenant workforce.
Proposed: modular cloud-hosted TypeScript; Hono/Workers and Supabase migration; managed voice with replaceable model/SIP providers; hybrid RAG and secure tools; bounded functions outside audio path. These require verification and migration approval.
Requested: GitHub docs plus AGENTS.md for shared Codex context.
Safeguard: public-safe documentation only. Open choices: migration path, providers, hosting region, budgets, concurrency, retention and deployment. Record rationale, alternatives, consequences, evidence and owner approval for material changes.
