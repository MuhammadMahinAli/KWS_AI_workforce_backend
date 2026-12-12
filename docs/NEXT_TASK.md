# Next development task

Continue KWS Flow with Billie. Check current review branches and the [MVP checklist](BILLIE_MVP_CHECKLIST.md).

## Connect approved strategy to a simulated campaign draft

Extend the Calls workflow to create a draft linked to an immutable approved strategy. Show Target, Research, Strategy, Review and Launch states. Accept a planned schedule, timezone, research budget, call cap and concurrency. List prospects with their current status and explain why a lead is blocked. Keep draft edits separate from the existing dispatch queue.

Add explicit campaign review and a deliberate simulated launch operation. Validate strategy ownership and revision, require signed-in owner approval, recheck opt-ins, suppression, eligibility and the spending cap before enqueueing. Preserve existing callback idempotency and emergency stop. A dry run should report the selected and blocked counts before approving a scheduled job. Publish the typed Calls contracts and test the flow with a fictional prospect, an authorized callback, an opted-out prospect and conflicting approval attempts. Follow with timed attempt history and evidence-based analysis.
