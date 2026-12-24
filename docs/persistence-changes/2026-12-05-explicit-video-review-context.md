---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-explicit-video-review-context

English | [中文](2026-12-05-explicit-video-review-context.zh.md)

## Summary

Adds opt-in explicit adjacent-frame requests to complete video review.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-explicit-video-review-context
baseline: false
changes:
  - root: "event:video/review"
    previous: "2026-12-01-video-review-refusal-resume"
    after: "6ef7ff7020ab802af230d88d1fe558aec6f93638ca31fe5667a15cec8c15d59c"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The optional context_policy and context_request fields preserve historical automatic expansion when absent. The explicit policy is selected only for a new review and remains in its start event. No-context decisions preserve uncertainty; existing strict source adoption still rejects it. Prior readers ignore these additions and retain their former automatic behavior, without treating unresolved observations as accepted. Restoring both historical and explicit checkpoints plus their suffix matches full replay.

<a id="verification"></a>
## Verification

Focused actual Loader review tests retained 53 nonvisual concerns without expanding frames; legacy automatic expansion and omitted/empty markers passed. Three current and restored strict-source cases rejected unresolved uncertainty. Two checkpoint/suffix cases matched full replay.

<a id="dev-note"></a>
## Dev Note

None.
