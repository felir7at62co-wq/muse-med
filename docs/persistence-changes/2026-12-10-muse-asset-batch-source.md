---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-10-muse-asset-batch-source

English | [中文](2026-12-10-muse-asset-batch-source.zh.md)

## Summary

Adds the attribution-only user message source `muse-asset-batch`: the notice that a batch of asset images has ended.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-10-muse-asset-batch-source
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-05-muse-connector-card"
    after: "60ef608829a40cf4dc711d4eb6e526322c1147dfdf8e31280ad538001b2e63c0"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-05-muse-connector-card"
    after: "0ccfcc79fda9c362397bafc7fb8e0eb29bd1b17e29890b57855e13a672ef3f52"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-05-muse-connector-card"
    after: "cb7d2e7dddf17b346f8b9b9f379919c5b758ac48846fb928f14a1457d21c2799"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-05-muse-connector-card"
    after: "10fc0975a6e1acdd7ee409fdab462f15c00d04fb6370665bb0fe49d5fac46b26"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing records remain valid. The source is attribution only: a reader that does not know it keeps the message as ordinary context, and no state is replayed from it.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/host/muse-account: every test file passed, including asset-batch.spec.ts, which checks the source the notifier writes.

<a id="dev-note"></a>
## Dev Note

None.
