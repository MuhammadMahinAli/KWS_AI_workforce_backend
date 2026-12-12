# KWS AI Workforce backend

TypeScript, Express and MongoDB. Start with the [project knowledge](docs/README.md), [progress](docs/PROGRESS.md) and [engineering instructions](AGENTS.md). The website contact and demo endpoints remain available. Submitting a demo enquiry does not reserve a calendar slot.

## Run locally

1. Use Node.js 24 and run `npm ci`.
2. Copy `.env.example` to `.env`. Use an isolated MongoDB replica set for transactional workforce operations and your exact frontend origin, including scheme and port.
3. Generate a strong signing secret and bcrypt hashes using `npm run generate-hashes` in a private terminal with temporary `PLAIN_ADMIN_ID` and `PLAIN_ADMIN_PASSWORD` environment variables. Clear those variables after use. Never paste output into logs or source control.
4. Use `npm run dev` or `npm run build && npm start`. The default port is 4000.

Run `npm run check`, `npm run check:sdk`, `node --experimental-strip-types --test migration/*.test.mts` and `npm audit` before submitting changes. See [testing](docs/TESTING.md) for disposable MongoDB setup.

## Try the workforce API

Create a synthetic organization following [API setup](docs/API.md). The default runtime uses offline providers. See the [website and mobile guide](docs/FRONTEND.md) for visitor access, streaming chat and voice examples. The [generated SDK](sdk/index.ts) and [OpenAPI description](sdk/openapi.json) include the legacy endpoints and workforce v1 routes. [Sales and bookings](docs/SALES.md) use synthetic calendars and simulated calls. No migration, payment or external provider is required.

## Upgrade from the initial API

- Node 24 is the supported runtime. Reinstall dependencies from the lockfile. Express remains on 4.x. Mongoose 9 uses the MongoDB 7.x **driver**. Verify your database server version and stage against a backup before adopting this change. The automated suite targets MongoDB server 7.0.
- Direct connections default to `TRUST_PROXY_HOPS=0`. Set the actual number of trusted reverse proxies only if the edge overwrites forwarded headers and there are no shorter paths to the server. Configure this before moving behind a proxy.
- Supply valid bcrypt hashes, a signing secret of at least 32 characters, an HTTP(S) origin without a path and an explicit JWT duration such as `1h` or `24h`. Signing and cookie expiry now agree.
- Existing route names and success responses are retained. Malformed inputs can now return JSON 400 or 413. Send scalar filters, integer pagination and only editable fields. Admin browser mutations require the configured origin. See [API](docs/API.md).
- No database conversion is required. Roll back the code and lockfile together if contract checks in your deployment fail. Do not roll back security fixes without assessing exposure.
