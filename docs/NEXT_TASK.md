# Next development task

Continue KWS Flow with Billie. Check the open review branches and the [MVP checklist](BILLIE_MVP_CHECKLIST.md).

## Persist callback attempts and their outcomes

Write a durable attempt record for each reserved simulation. Include timestamps, status, campaign and job IDs, safe error codes and the linked transcript when present. Reuse the queue's leases and transactions. Persist failures, timeouts, opt-outs and emergency stops. Test successful settlement, crash recovery, failed simulations, cancellation races and tenant denial. Provide a typed paginated Calls history endpoint. Follow with transcript-grounded analysis and simulated follow-up review.
