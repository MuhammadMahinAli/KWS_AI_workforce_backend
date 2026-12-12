# Browser voice and SIP adapters

The voice engine connects a single authorized conversation to a speech provider and the same async text generator used for chat. The offline provider accepts synthetic text turns, emits a 20 ms cue and records a simulated playback receipt. It ignores microphone input. It has no speech recognition or speech synthesis.

## Browser and native clients

1. Obtain a short-lived visitor credential from your site's server or use an authorized operator identity. Create a voice conversation for a published agent, then request a single-use ticket using `POST /v1/voice/sessions` and the conversation ID. Keep the ticket in memory. Never put it in a URL, a subprotocol, telemetry or logs.
2. Connect to `wss://<api-host>/v1/voice/stream`. The browser Origin must exactly match the configured frontend. Native clients can omit Origin. Both must send a valid ticket. Use TLS outside loopback development.
3. Send one JSON text frame `{"type":"auth","ticket":"<single-use>"}` within five seconds. Send nothing else until `{"type":"ready","inputRate":24000,"outputRate":24000}` arrives. Use the actual output rate in the event.
4. For a real speech adapter, send 24 kHz, mono, signed 16-bit little-endian PCM as binary frames of 20–100 ms (960–4,800 bytes). Include silence and pace frames in real time. Play received binary frames at the negotiated rate. For offline testing send `{"type":"mockTurn","text":"What services do you offer?"}` instead. Fish sessions reject this control.
5. To stop speech send `{"type":"interrupt"}` and clear buffered playback immediately. Also clear it on an incoming `interrupt` event. Close the socket when finished. Reconnection requires a new ticket. Never replay audio automatically.

The server sends JSON `transcript` frames containing `role`, `text` and `basis`. User text comes from committed turns. Assistant history uses the final heard prefix with `aligned`, `estimated` or `mock` basis. Estimated playback cannot prove actual listening. The adapter discards speculative turns and cancels unfinished model work after an interruption. The transport serializes non-audio events for persistence. Storage policy and the retention period belong to the conversation service.

## Session authorization

Issue the ticket with an authenticated bearer credential and a JSON body of `{"conversationId":"<uuid>"}`. The response contains `ticket` and `expiresAt`. Connect within 60 seconds. Only an operator, owner or the originating visitor can open the corresponding tenant's voice conversation. A visitor is limited to the agent on their credential. A closed conversation cannot be reused.

MongoDB stores a SHA-256 digest of a random 256-bit ticket. A unique organization and conversation index allows only one outstanding or consumed ticket per conversation. Concurrent attempts return HTTP 409. Consuming the ticket atomically marks it used. A lease expires after 330 seconds so a crashed process cannot block the conversation indefinitely. On normal disconnect the service closes the conversation, records the summary and releases the lease. Start a new conversation after that close.

The service checks membership when issuing and consuming tickets, before storing each transcript receipt and for each generated text chunk. An idle connection rechecks membership every five seconds. Include membership queries in database load tests. A revoked or expired credential cannot authorize a new reply.

## Resource and failure behavior

Each server instance admits up to 32 open or pending WebSockets. A session lasts at most five minutes and allows 64 caller turns, 129 incoming JSON controls including authorization, and 8 KiB per incoming frame. Audio bursts exceeding 500 ms of backlog or an outbound socket buffer above 256 KiB close the session. The bridge bounds the provider handshake, response and interruption waits. Configure upstream limits and shared tenant budgets before running multiple replicas.

Handle a redacted `error` event, `closed` event or transport close. Invalid credentials and unsupported frames can close the connection without a final JSON message. A policy refusal uses 1008, an oversized message 1009, an internal failure 1011 and a slow receiver 1013. Stop recording locally and discard pending playback on any close. Close receipts may be missing during a network or storage outage.

## Provider boundaries

- `FishVoiceProvider` takes a server-only API key with realtime access and an optional approved voice reference ID. The [Duplex protocol](https://docs.fish.audio/api-reference/endpoint/websocket/duplex-api-converse) uses binary MessagePack. The adapter requests English and committed turns only. The [provider guide](https://docs.fish.audio/features/duplex-api) describes playback alignment and billing during silence. Verify scope, retention, supported regions, cost caps and actual device latency before enabling a paid integration.
- `SipProvider` defines inbound acceptance and outbound dialing. `MockSipProvider` produces deterministic simulation IDs scoped to organization, direction and idempotency key. These IDs never establish that anyone was contacted. No real SIP transport or public inbound number is configured. A live carrier requires signed inbound events, verified tenant number mapping, consent and budget enforcement, audio bridging and separate owner approval.

Run `npm test -- tests/voice*.test.ts`. The tests use loopback clients, a synthetic provider and an injected Fish transport. They do not validate live Fish or carrier behavior.

## Server configuration

The default KWS_PROVIDER_MODE is mock. Only after an approved live evaluation, set KWS_PROVIDER_MODE to gemini-fish with both GEMINI_API_KEY and FISH_AUDIO_API_KEY in server secrets. Optional GEMINI_MODEL and FISH_VOICE_ID choose the tested provider configurations. This opt-in can incur charges and transmit audio and text to providers. It is rejected in the test environment. The carrier remains a simulator in both modes. Set external usage caps and obtain data-processing and consent approval before enabling any live provider.

## Simulated telephone history

An owner or operator can send `POST /v1/voice/simulations/inbound` with a published `agentId`, a fresh UUID `key` and one of three fixed scenarios. Use `services` for a service enquiry, `pricing` for a cost objection or `demo` for a booking question. The route accepts no telephone number, recording, free-form prompt or provider URL. A successful HTTP 200 response contains a closed voice transcript with the agent version, summary, messages and a `simulation` object containing `callId`, `direction` and `scenario`.

The mock SIP adapter derives an inbound receipt from the organization and key. During the 30-day transcript lifetime, a matching retry returns the original transcript. Reusing the key with a different agent or scenario returns 409. Replays found before processing consume no quota. Concurrent attempts may each take one unit of the daily voice ticket allowance, but a unique index permits only one saved transcript. Always generate a new key for a new call.

[Campaign callbacks](SALES.md) can opt into the same scenario runner. The runner uses the latest published agent at execution, the offline knowledge index, the voice bridge and a mock audio provider. Each run has a nine-second deadline. It asks one fixed question, discloses AI identity and returns a source excerpt or offers human help. It discards the tone audio. Lead records and phone numbers never enter the prompt. Live provider configuration does not change the simulator. Documents indexed only with a live embedding model cannot be retrieved in this offline mode.

Staff can read the results through `GET /v1/conversations` or `GET /v1/conversations/{id}`. A simulated conversation is closed from creation. It cannot issue a voice ticket, authorize tools, initiate a booking or establish a real call outcome. Label it as a simulation wherever displayed. Run `npm test -- tests/scenario.test.ts tests/call-history.test.ts` to check timing, access, replay, scope, cancellation and retry behavior.
