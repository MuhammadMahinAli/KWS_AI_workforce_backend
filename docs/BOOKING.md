# Demo booking simulation

The legacy website demo form records an enquiry. Only a successful reservation from the calendar service creates a simulated appointment. Every slot and receipt carries `simulated: true`. No external calendar, payment, invitation, phone call or notification is involved.

## Booking flow

1. Resolve the organization and actor from an authenticated server session. Authorize inventory management separately from viewing availability. Verify the lead belongs to the organization and the caller is authorized to act for that lead before invoking the booking service.
2. Add a future UTC slot on a 30-minute boundary. For example, `2090-01-01T10:30:00Z` ends at 11:00 UTC. The synthetic calendar allows one appointment at a time per organization. Adjacent slots are valid. Duplicate starts return `SLOT_EXISTS`.
3. Read up to 100 unreserved future slots in start order. Ask the customer to choose and confirm a specific time. Viewing availability does not reserve anything.
4. Submit a slot UUID, lead UUID and stable request key. The service rechecks the time and availability during an atomic reservation. Return the appointment ID only after successful execution. For appointments, `id` is the reservation ID and `slotId` identifies the original slot. The appointment list returns the 100 most recently updated reservations.
5. Retry an interrupted request with the same organization, key, lead and slot. The same request returns the original receipt. Changing the slot or lead under that key returns `IDEMPOTENCY_CONFLICT`. For `SLOT_UNAVAILABLE`, refresh availability and ask for a new choice. Treat `CALENDAR_UNAVAILABLE` as unconfirmed until the original request is reconciled.

## Adapter and tests

The `CalendarAdapter` interface separates the service from the synthetic MongoDB inventory. Transactions and tenant-scoped unique indexes enforce single use of a slot and request key. Initialize indexes before serving traffic and use a MongoDB replica set. The booking service validates identifiers and input shape. The calling application remains responsible for role checks, lead ownership and explicit customer intent.

Run `npm test -- tests/booking.test.ts` in the [disposable test environment](TESTING.md). Checks cover tenant isolation, invalid timestamps, duplicate or stale availability, simultaneous bookings, key conflicts and recovery after a lost confirmation.

Live calendar support needs an approved provider, scoped credentials, an explicit distinction between live and simulated receipts, provider-side availability checks and idempotency, calendar event reconciliation, and customer-facing timezone and cancellation policies. No live appointments have been verified.
