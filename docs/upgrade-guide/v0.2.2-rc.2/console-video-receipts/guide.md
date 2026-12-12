---
kind: upgrade-guide
description: Console video receipt lookup cannot create a new paid task, and reference overflow no longer drops pictures.
---

# Console video receipts and complete references

English | [中文](guide.zh.md)

## Change

The workbench forwards every distinct image reference. The configured video model checks capacity before pricing or submission. An overfull shot no longer gets a quote for a silently shortened list; reduce the reference pictures and quote again. Several asset names may share one image.

After a confirmation first dispatches, every replay carries `receipt_only: true` with the original account, request key, generation fields and price. The gateway returns an existing matching receipt or 404 `receipt_missing`; it never creates a task, reserves money or calls the provider in this mode. A missing row is not evidence that an in-flight request has been rejected. A 429 still precedes lookup and does not establish whether an order exists. The original query can be repeated later.

The button is now 核对原单. A new generation requires a new quoted confirmation. Independent unchanged confirmations still coalesce; full asset facts remain in confirmation validation, while asset-sync display metadata does not split generation identity. Deliberate regeneration retains the observed clip and previous-admission rules.

## Migration

1. Update the console and gateway together. An older gateway rejects the new receipt-only field; do not remove it and resend an old form as a new submission.
2. For a missing or refused receipt, check the generation records and retry the original lookup later. To start another job, reopen the shot, quote its current references and price, and confirm explicitly.
3. Reduce overfull shot references to the model's displayed capacity. Duplicate asset names using the same image count once; no paid image needs to be regenerated.

No account, asset, task, database-schema or permission migration is required. See the [console reference](../../../../services/muse-console/README.md) and [gateway reference](../../../../services/muse-accounts/README.md).
