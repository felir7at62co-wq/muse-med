---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-22-video-setting-origin

English | [中文](2026-12-22-video-setting-origin.zh.md)

## Summary

A video selection event may also identify the session whose owner saved an exact option through the browser menu. This identifies the source of a setting, not consent to submit a video.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-video-setting-origin
baseline: false
changes:
  - root: "event:jubian/video-selection"
    previous: "2026-10-17-session-video-selection"
    after: "a9198a484260bfdc7648e12064931455d3adde7a221455e1f3642bfcc16f9946"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The selection value and revision are unchanged. Existing readers use only the selection. New readers never infer a menu action from an absent field, an inherited event, or a different session. Repeating the same choice still appends nothing. Session format v4 is unchanged.

<a id="verification"></a>
## Verification

An offline browser menu and direct service calls used the same catalogue. Separate processes reopened logs in both directions and checked earlier scopes, declines, setting changes and original orders. The operator, choice and application tests kept their original expectations.

<a id="dev-note"></a>
## Dev Note

None.
