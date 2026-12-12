# Mock call webhook inbox

Use this endpoint with synthetic data to test delivery, retries and tenant isolation. It records signed call notifications only. Receiving an event cannot dial a number, authorize contact, confirm a booking or change a campaign.

## Configure the sender

Set `WEBHOOK_MASTER_KEY` on the server to 32 cryptographically random bytes encoded as 64 hexadecimal characters. Store this key in a secret manager separately from the admin JWT key. Missing or incorrectly formatted keys disable provisioning and verification. Use the same key on all replicas.

An authorized owner sends `POST /v1/integrations/webhooks` with the bearer credential and `{"provider":"mock"}` to provision a mock integration for their organization. Give the returned `integrationId` and `secret` only to the trusted test sender. MongoDB stores the provider and tenant assignment. The server derives each integration's signing key from the master key, organization and integration UUID. Rotating the master key invalidates all previous sender secrets. Reprovision senders after rotation.

## Deliver a synthetic event

POST to `/v1/webhooks/mock/{integrationId}`. Send uncompressed UTF-8 JSON with a maximum of 8 KiB and the exact bytes used below.

```ts
import { createHmac, randomUUID } from "node:crypto";

const body = JSON.stringify({
  eventId: randomUUID(),
  type: "call.ended",
  callId: randomUUID(),
});
const timestamp = String(Math.floor(Date.now() / 1000));
const signature = createHmac("sha256", secret)
  .update(timestamp + ".").update(body).digest("hex");
const headers = {
  "Content-Type": "application/json",
  "X-KWS-Timestamp": timestamp,
  "X-KWS-Signature": "v1=" + signature,
};
```

Use the returned secret directly as a UTF-8 string. Provide a lowercase event UUID, a type of `call.started`, `call.ended` or `call.failed`, and a call UUID or mock SIP receipt ID. Omit all other fields. The server determines the tenant from the integration record. It accepts timestamps within 300 seconds of server time and verifies the signature before parsing JSON.

## Retry and retention

- HTTP 200 with `{"accepted":true,"duplicate":false}` acknowledges insertion. The same event ID and bytes on that integration return 200 with `duplicate: true`.
- On a network error, 429 or temporary 5xx, use bounded backoff. Preserve the event ID and body byte-for-byte, then regenerate the timestamp and signature. Stop on persistent errors and investigate configuration.
- A mismatched payload for a previously accepted ID returns 409. Treat 400, 401, 409, 413 and 415 as errors requiring correction.
- The inbox stores tenant and integration IDs, event metadata, a body digest and receipt time. MongoDB expires records after 30 days via its TTL monitor. Deduplication lasts while the record exists. Raw payloads, signatures and sender secrets are excluded.

Before adding a live provider, implement and test its actual signature protocol, revocation, retry horizon, approved retention policy and downstream authorization. Use `npm test -- tests/webhooks.test.ts` for the synthetic checks.
