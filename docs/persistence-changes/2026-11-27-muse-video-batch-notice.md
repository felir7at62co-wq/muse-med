---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-11-27-muse-video-batch-notice

English | [中文](2026-11-27-muse-video-batch-notice.zh.md)

## Summary

Adds the qualified user-message source kind muse-video-batch, the end notice of a background Muse video batch.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-11-27-muse-video-batch-notice
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-18-task-skill-version"
    after: "157ee27a26d2c6c4d113a668f838f07b93e45d535305431e33d57718aceab995"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-18-task-skill-version"
    after: "c3829769cdf822fc7ae4513250df254e4796c3803f377aea010382590e1cf9eb"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-18-task-skill-version"
    after: "3a3f9fee6e346addf45c15433162e042d904437bd41996d9a704c294172baa5b"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-18-task-skill-version"
    after: "5a7115517bd6f094ad6d3f067956a746a736ac3491d44110e0a8ebb4bf8fc098"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The kind is qualified with @persistenceAttribution: readers without muse-account keep the message and its kind, form and summary as ordinary context, and no reader validates, replays or authorizes on it. Existing records are unchanged; older readers preserve the unknown kind under the session-source-attribution policy.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/host/muse-account/tests/video-tools.spec.ts: the notice is injected into the confirming Session and recorded in agent/inbox/spliced.

<a id="dev-note"></a>
## Dev Note

None.
