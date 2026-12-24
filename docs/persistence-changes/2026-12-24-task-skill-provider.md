---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-24-task-skill-provider

English | [中文](2026-12-24-task-skill-provider.zh.md)

## Summary

Session format V4 now allows an optional `taskProvider` field on the `skill-invocation` message source.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-24-task-skill-provider
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-10-muse-asset-batch-source"
    after: "72b250163da57301cfa35a9be29d5ca72948c512e1e2664e423378feeacfdd80"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-10-muse-asset-batch-source"
    after: "958b9d53dc4b2de36d114f40cc3cb263e64790f802a593127cec855f19c7c71d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-10-muse-asset-batch-source"
    after: "e97effe0e9fb9f818f281e69d17192ce942b0dbd044d1e422dd35ae59cf0ae36"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-10-muse-asset-batch-source"
    after: "8630cceea61bc0b5243f591a9286d56f3993c9ec64f91eec1c69d938d6084339"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older V4 readers can ignore `taskProvider` and keep the original instructions and `taskVersion`. Current readers accept both forms in one log. The provider label grants no access. Recovery checks the version digest against the resolved skill name, provider and instructions even when the label is absent. An invocation without a version digest does not activate task recovery. Title requests share the message type but still require the `dsh-session-title-llm` source.

<a id="verification"></a>
## Verification

`node node_modules/vitest/vitest.mjs run --maxWorkers=1 apps/desktop-host/tests/task-skill-requirements.spec.ts packages/skill/tool-skill/tests/tool-skill.spec.ts` passed. The [legacy invocation test](../../apps/desktop-host/tests/task-skill-requirements.spec.ts) removed the provider field and confirmed that only the matching provider restored the skill. Three in-memory V4 checks preserved old, new and mixed records and rejected a skill invocation as the source of a title request.

<a id="dev-note"></a>
## Dev Note

None.
