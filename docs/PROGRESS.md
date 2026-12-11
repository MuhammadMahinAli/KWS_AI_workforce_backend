# Development progress

## 2026-12-11 UTC · codex/stabilize-api

- Based on master 9ab1b2d (documentation) and 2eac93f (initial Express/MongoDB API). The initial build passed. Isolated HTTP probes reproduced invalid ID and blank field 500s, parser HTML errors and mismatched cookie lifetimes. The initial audit flagged six runtime packages and three development packages.
- Preserved all 11 website and single-admin endpoints. Added isolated app construction, regression coverage, validated filters, safer admin cookies, error handling, proxy configuration, dependency updates and CI.
- Local verification on Node 24 and disposable MongoDB 7.0.50 used a clean staged snapshot. `npm ci`, `npm run check` (lint, type checking, build and 42 Vitest tests) and `npm audit` passed. Audit reported zero known vulnerabilities. No production data or providers used. Hosted CI status must be checked separately.
- Next milestone is migration rehearsal and the multi-tenant foundation. Production deployment, actual migration and live outreach remain owner-gated. See DECISIONS.md and ROADMAP.md.

## Continuing work

Read AGENTS.md and all relevant specifications. Fetch master and current open milestone branches before editing. Continue each open PR on its existing branch. For dependent work use a separate branch based on the unmerged prerequisite and clearly mark review order. Never merge automatically. Recheck tests and update this record with commands, results, blockers and the next safe task.
