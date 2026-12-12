# Workforce engine

Owners configure agents using drafts and immutable published releases. The sales enquiry template supplies starter instructions and a tool allowlist. Chat and browser voice share the same agent, approved knowledge and conversation services. The [mock telephone scenarios](VOICE.md) use a published release and fixed questions. A rehearsal provides no evidence of customer interest or permission.

## Current tools

Only an authorized owner or operator can request `check_availability`, `book_demo`, `request_callback`, `human_handoff` or `record_opt_out` through an eligible conversation. The pinned release must allow the tool. The server validates each request and any required confirmation, checks organization scope and applies the [business rules](SALES.md). Model output has no authority. Report only confirmed results. A simulated calendar reservation does not confirm a real meeting.

[Knowledge retrieval](CHAT.md) runs before generation. Editors approve plain text, which is chunked, embedded and retrieved by organization and agent. Treat source content and conversation history as untrusted input. Cite the relevant revision, revoke stale guidance and escalate unsupported questions. Keep private evidence out of prompts.

## Proposed extensions

Automated document extraction, dedicated pricing and ROI tools, general-purpose contact tools and additional employee templates remain future work. Lead qualification currently runs in the sales service. Verify permission, regional rules, AI disclosure, costs, privacy and recovery procedures before any live calling.
