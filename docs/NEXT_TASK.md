# Next development task

Continue KWS Flow with Billie. Check the open review branches and the [MVP checklist](BILLIE_MVP_CHECKLIST.md).

## Draft a callback follow-up from a call report

Let an owner create and review a follow-up from the existing attempt and transcript. Preserve the evidence and distinguish proposed next steps from actual customer requests. For scheduling, require a fresh callback request receipt and an explicit time, then reuse the idempotent queue, spending and stop checks. Never derive permission from a mock transcript. Test an eligible callback, expired or missing evidence, opt-out after review and duplicate approval. Expose pending reviews and confirmed actions in the Stitch Today and Action Center screens.
