# Next development task

Continue KWS Flow with Billie. Review the open milestone PRs, current checks and [MVP checklist](BILLIE_MVP_CHECKLIST.md).

## Add bounded PDF text extraction to Billie training

Extend the existing attachment and owner review contract for small text-based PDFs. Verify the parser's current documentation and security advisories. Bound input bytes, pages, extracted text and runtime, keep external resources disabled and discard original bytes after extraction. Reject encrypted, image-only and unsupported documents with explicit errors. Verify tenant scope, request replay, approval, stale revisions and retrieval using synthetic fixtures. Keep OCR as a separate decision.

Staging acceptance still needs the authorized environment, founder sign-in, retention and provider configuration. Run the reviewed commit with synthetic data. Independent restore, permitted source provider validation and consented live integrations remain separate release gates.
