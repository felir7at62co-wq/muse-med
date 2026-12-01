---
kind: upgrade-guide
description: "The Muse feedback inbox retires automatic review, duplicate detection, and daily ZIP packages."
---

# Review Muse feedback manually

English | [中文](guide.zh.md)

## Change

The Muse account gateway removes automatic review, duplicate detection, and daily ZIP packages. Administrators review submissions, reply, change status, and archive or export records through the feedback inbox. Existing submissions, screenshots, statuses, and processing history remain available.

Under the former workflow, downloading a package could mark its entries as resolved. Review the existing status and processing history before treating such entries as addressed.

## Migration

1. Remove `MUSE_FEEDBACK_AI_CONFIG` from the gateway environment when upgrading. Keep the feedback directory beside the account store, including any historical `.automation` files.
2. Retire calls to `/api/muse.feedback/automation`, `/api/muse.feedback/automation/run`, `/api/muse.feedback/<id>/triage`, and `/api/muse.feedback/packages`, including `/api/muse.feedback/packages/<date>/download` and `/api/muse.feedback/packages/<date>/confirm-download`. Replace the list views `review`, `duplicates`, `needs_info`, and `failed` with `view=active`, `view=archived`, or `view=all`. Remove dependencies on the `triage` response field. See the [feedback API](../../../../services/muse-accounts/README.md#muse-feedback-api).
3. Open `/feedback` as an administrator and confirm that existing submissions, attachments, and replies are visible. Use **Export records** to find entries whose history contains `action: "package_resolved"`, then reopen individual entries that still need work.
