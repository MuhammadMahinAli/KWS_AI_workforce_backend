# Central project knowledge
Start with [the Billie MVP checklist](BILLIE_MVP_CHECKLIST.md), [the next task](NEXT_TASK.md) and [Stitch integration](FRONTEND_INTEGRATION.md). Billie is the sole product priority until the acceptance gates pass.

Public-safe engineering summary, 2026-12-12; not a full export of private ChatGPT discussions.
Reading order: [Product](PRODUCT.md), [Progress](PROGRESS.md), [Decisions](DECISIONS.md), [Architecture](ARCHITECTURE.md), [Stack](TECH_STACK.md), [Requirements](REQUIREMENTS.md), [Agents](AI_AGENTS.md), [Database](DATABASE.md), [API](API.md), [Security](SECURITY.md), [Testing](TESTING.md), [Research](RESEARCH.md), [Roadmap](ROADMAP.md).
Keep documentation and source synchronized through GitHub so cloud and local Codex use the same context. Record evidence for progress, and distinguish approved requirements from proposals.

See the [migration evaluation and synthetic rollback checks](MIGRATION.md).

## Working with the API

Start with [website and mobile integration](FRONTEND.md) and [API setup](API.md). The implementation guides cover [chat and knowledge](CHAT.md), [browser voice](VOICE.md), [sales and callbacks](SALES.md), [booking](BOOKING.md) and [webhook delivery](WEBHOOKS.md). Keep external provider access disabled in tests.

Use the [cloud deployment runbook](DEPLOYMENT.md) for offline image validation, graceful shutdown, rollback and the checks required before production.
