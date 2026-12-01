---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-01-drama-render-verifier-status

English | [中文](2026-12-01-drama-render-verifier-status.zh.md)

## Summary

Record the waiting, resumed and cancelled states of an episode render call while its source verifier is unavailable.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-drama-render-verifier-status
baseline: false
changes:
  - root: "event:drama-render/verification-state"
    previous: null
    after: "b6d92dc483547af4b1eba01df575863366f91acb24252bcfacfcb6697646198a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Sessions written before this event remain readable and do not imply a pending verification. Current readers retain the episode, call identifier, project and verification step. Older readers safely refuse a newer Session containing this unrecognized required event. The event records lifecycle only and grants no verification or delivery authority. The header version remains unchanged.

<a id="verification"></a>
## Verification

The registered drama_render tool was exercised with a late verifier mount, service disposal during verification, cancellation and a second episode continuing independently. Durable events on the native Session describe only the call that actually waited.

<a id="dev-note"></a>
## Dev Note

None.
