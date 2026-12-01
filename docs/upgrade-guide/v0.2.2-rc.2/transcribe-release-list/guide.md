---
kind: upgrade-guide
description: "DS Bot returns a drama summary by default from transcribe_release list and pages the detailed rows."
---

# DS Bot transcription release lists

English | [中文](guide.zh.md)

## Change

A `transcribe_release` call with `action: "list"` and no other arguments now returns `dramas` and `dramas_total`. Previously it returned the detailed grants, withdrawals and unreleased attempts directly. Detailed lists now return up to 20 rows per section and include `totals` and, when more rows exist, `next_page`.

## Migration

1. Use the default list for a drama overview. If you read individual records, pass `project` with the drama folder or pass `detail: true` to read across all projects.
2. Start at page 1 and pass each returned `next_page` as `page` until it is absent. Check that the collected row counts match `totals`. In each page, `revoked_grants` contains the grant IDs referenced by that page's `revoked` rows.
