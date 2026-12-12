# API
Observed: POST /api/contact, POST /api/demo; /api/admin: POST /login, POST /logout, GET /me, GET /contacts, GET/PATCH /contacts/:id, GET /demos, GET/PATCH /demos/:id. Verify against current source; demo requests are not confirmed appointments.
Proposed /v1 endpoints: POST /organizations; GET/POST /agents; PATCH /agents/:id; POST /agents/:id/publish; POST /voice/sessions; POST /callbacks; GET /conversations; GET /leads; POST /knowledge/documents; GET/POST /appointments; GET /analytics; GET /usage; POST /tools/:name; POST /webhooks/:provider.
Use validated schemas, trusted tenant membership, scoped agent credentials, signed webhooks, pagination, idempotency, consistent error codes and request IDs. Generate OpenAPI alongside implementation. Preserve legacy compatibility until approved cutover.

## Legacy contracts

- POST /api/contact takes fullName, workEmail, message and optional website or business fields. POST /api/demo takes fullName, email and optional scheduling preferences. Both return 201 with success, message and id. Validation errors return 400 with field errors. A demo request is an enquiry only.
- POST /api/admin/login accepts adminId and password and sets the HTTP-only kws_admin_token cookie. Use credentials on subsequent browser requests. The cookie is SameSite Strict and Secure in production. Use a same-site frontend and API. POST logout clears the cookie. GET me checks the signed admin identity and expiry.
- GET contacts and demos under /api/admin return data and meta with total, page, limit and pages. Page starts at 1, limit defaults to 20 and caps at 50. Use a literal search of at most 100 characters. Both lists accept status, industry and aiEmployee. Contacts accept reason and return aggregate stats and unread reasonStats. Demos support sortBy (createdAt or status) and order (asc or desc).
- GET and PATCH an individual resource by its 24-character hexadecimal ID. PATCH accepts status and/or internalNote up to 2,000 characters. Contact statuses are unread, contacted, follow-up and archived. Demo request statuses are new, scheduled and closed-lost.
- Errors use success=false and message. Invalid IDs return 400, missing records 404, oversized JSON 413, and throttling 429. Provide the X-Request-ID response header for diagnostics. Never submit cookies or private request data in support reports.

## Workforce v1

The running API describes its routes at GET /v1/openapi.json. All protected /v1 endpoints require a bearer credential. Use a MongoDB replica set with transactions. Run `npx --no-install tsx scripts/create-organization.ts "Synthetic workspace"` from a private interactive terminal to create a development tenant. Store the returned credential in a server-side secret manager immediately. Never place it in a browser or application bundle.

- Owners can issue staff credentials with POST /v1/members and revoke others with DELETE /v1/members/{id}. Rotate before the 90-day expiry by issuing a new owner and revoking the old credential from the new account. If all owners expire there is no self-service recovery.
- Staff list drafts through GET /v1/agents. Owners POST an agent with name, instructions and optional tools, PATCH the full configuration at /v1/agents/{id}, then POST /v1/agents/{id}/publish to append an immutable version. Version zero has never been published.
- Visitor sessions expire after 15 minutes. Owners or operators POST an agentId to /v1/visitor-sessions from a trusted server. Only issue sessions for published agents. A website should proxy this through its backend with visitor abuse controls.
- POST /v1/integrations/webhooks with provider mock as an owner to receive a signing secret once. See [signed webhook delivery](WEBHOOKS.md).
- A failed request returns an error object containing code, message and requestId. Sensitive responses use Cache-Control no-store.
