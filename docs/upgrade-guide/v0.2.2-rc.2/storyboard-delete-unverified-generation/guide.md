---
kind: upgrade-guide
description: "A storyboard deletion preview records task evidence and an unverified generation state, leaves card audit fields out of its fingerprint, and no longer treats an unreadable status as active."
---

# Storyboard deletion preview evidence

English | [中文](guide.zh.md)

## Change

`jubian_storyboard delete_preview` now freezes each linked task as its id, status and current result identity, and leaves the provider's card audit fields (`updateTime`, `updateBy`, `createTime`, `createBy`, `isGenerate`) out of the content hash. A provider save that only rewrites those fields, or a task list that arrives in another order, no longer changes the preview fingerprint. `delete_reason` and `authorization_basis` stay in the prepared plan and are still validated, but they no longer participate in the fingerprint.

A task whose top-level status is empty is read from its newest `resultList` entry (`resultStatus` or `lastResultStatus`). A status that is neither a known terminal state nor a known in-progress state is recorded under `unverified_generation` and refuses `delete_apply` with the card, task id and provider status; it is no longer treated as an active generation. Known in-progress states still refuse as active.

The prepared file now carries `unverified_generation`, and its schema is validated strictly.

## Migration

1. Prepared deletion previews written by an older version lack `unverified_generation` and are refused. Run `delete_preview` again for those cards; do not edit the prepared file by hand.
2. Callers that expected the fingerprint to change after a provider save, or after `delete_reason` was reworded, should compare the preview's targets and content instead; the fingerprint now covers only target identity and card content.
3. A task with an unrecognized provider status blocks deletion until the provider reports a known status. Read `unverified_generation` in the preview or the refusal to see which task to inspect again.
