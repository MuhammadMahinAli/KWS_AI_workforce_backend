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
