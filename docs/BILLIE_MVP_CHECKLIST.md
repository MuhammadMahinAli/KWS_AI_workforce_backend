# Billie MVP acceptance checklist

**Current status — internal sandbox only.** The review branches have no production deployment. Implemented means code exists. Integration-tested means the Express API ran locally with disposable MongoDB. Simulated means the provider or business outcome is artificial. Pending means work remains. Blocked means external access, configuration or owner approval is required for the named live step. A passing test does not imply acceptance of an entire phase.

KWS Flow should help the founder research a business, listen to its needs, verify a problem, recommend an approved solution and agree on a next step. Keep all other employees and unrelated platform features behind Billie's acceptance gates.

| Phase | Requirement and evidence | Remaining acceptance work |
| --- | --- | --- |
| 0 | Integration-tested. Legacy forms and admin, CI, strict build, SDK and [synthetic mapping](MIGRATION.md) | Keep regression checks green on the reviewed branch |
| 1 | Integration-tested. Organization membership, roles, request validation, audit, signed mock inbox, quota and tenant denial | Founder browser sign-in, private document and recording storage, and production retention configuration pending |
| 2 | Integration-tested. Owner chat lifecycle, SSE, task cards, commands and explicit review in [Billie tests](../tests/billie.test.ts) | More tool intents, attachment types, long-running tasks, progress and resumable task events pending |
| 3 | Integration-tested. Founder review and publication of pasted text and bounded TXT, DOCX and text-based PDF attachments into the offline agent index, plus private cross-chat memory | Add other Office formats, permitted website sources, voice training, memory expiry and scopes. Evaluate OCR separately |
| 4 | Integration-tested. Prospect intake, search, approved CSV import, editable profiles, notes, source evidence, eligibility and suppression | Add Excel, profile filters, verified contact identities and activity view |
| 5 | Integration-tested with a fictional directory. Founder targeting, reviewed intake, source evidence, possible impacts and suppression are covered | Staff can record official and independent number observations. Add permitted provider integration, verification of source provenance, background research and caching. Live sources require approval and configuration |
| 6 | Integration-tested with mock callbacks. Strategy-linked drafts, schedule, dry run, owner approval, idempotent launch, pause, resume and emergency stop | Add campaign reporting, business-hour windows and live provider reconciliation |
| 7 | Integration-tested. Versioned strategy drafts connect prospect-specific questions to reviewed research. The founder approves each revision. The call simulator has three fixed scenarios | Link approved KWS solutions, prior interactions, adaptive objections and exit handling. Bind the selected strategy revision to an authorized campaign |
| 8 | Simulated. Browser socket, interruptions, one-time tickets, Gemini, Fish and SIP transport tests | Device microphone, English and Bahasa Melayu, real provider latency and lifecycle recovery pending. Live authorization blocked |
| 9 | Integration-tested with mocks. Durable outbound attempts record success, failure, cancellation and lease expiry. Simulated transcripts include observed offsets | Add real carrier events, search, authorized recording access, exports and configurable retention |
| 10 | Simulated. Calls and Billie chat show a structured report with the scripted topic, timed excerpts, safe failure states and unverified intent | Add live evidence-based intent, observable reactions, confirmed issues, uncertainty and timeline events |
| 11 | Integration-tested with mocks. Follow-up drafts link to completed attempts and require a fresh callback receipt. Scheduling, cancellation, opt-out, slot checks and conflict-safe mock booking are covered | Add agreed live follow-ups, calendar availability and rescheduling. Real provider use requires approval |
| 12 | Integration-tested. Owner Today counts simulated spend, attempts, queue, campaigns and demo reservations. Action Center links pending task, campaign and follow-up decisions | Add integration alerts, live employee presence, meaningful commercial outcomes and real costs |
| 13 | Simulated. A founder can request a transcript-grounded learning suggestion and review exact proposed public knowledge before publication | Add live quality review and evaluation on an approved dataset |
| 14 | Integration-tested subsets below | Complete all ten journeys before declaring MVP readiness |
| 15 | Integration-tested. The Stitch contract, container, probes and a disposable logical backup and restore rehearsal are documented | Staging acceptance, hosted backup and restore, and monitoring pending. Production requires owner approval |

## End-to-end gates

1. **Chat campaign — partial.** Targeted chat, reviewed research, strategy approval, campaign authorization, execution and transcript reports pass with fixtures. Add verified sources and live validation.
2. **Training — integration-tested for pasted text, TXT, DOCX and text-based PDF.** Propose content, approve the exact extracted text, then retrieve it on a simulated call. Live indexing remains pending.
3. **Memory — integration-tested.** The typed client teaches Billie a private preference, reviews it and retrieves it from a new conversation.
4. **Complete call — partial.** Voice, transcript and tool authorization are tested separately. Add grounded analysis and a verified prospect update.
5. **Interest — partial.** Synthetic demo reservation is tested. Add consented needs discovery and campaign outcome tracking.
6. **Follow-up — partial.** Founder-reviewed follow-up from a prior attempt passes in the sandbox. The owner records a separate callback request, approves a time and can cancel the result. Live customer context and intent verification remain pending.
7. **Rejection and suppression — partial.** Suppression and cancellation races pass. Exercise a spoken refusal through the entire flow.
8. **Outage — partial.** Attempt history records mock failure, retry, expiry and the successful recovery. Validate real provider behavior before launch.
9. **Security — partial.** Tenant denial, owner-only tools, signed events and injected text are tested. Private recording access remains pending.
10. **Spending — simulated.** Spending, concurrency and further-dispatch denial are covered. External billing limits remain blocked.

Use [the next task](NEXT_TASK.md) to resume. After Billie passes all gates, continue in order with Olivia, LUMI, messaging, onboarding, appointment management, shared CRM, workflow automation, marketplace, billing, organization administration, analytics, mobile improvements, enterprise features and scalability.
