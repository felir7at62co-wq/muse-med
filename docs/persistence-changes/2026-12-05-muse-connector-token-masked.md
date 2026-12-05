---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-muse-connector-token-masked

English | [中文](2026-12-05-muse-connector-token-masked.zh.md)

## Summary

Adds the muse-account/connector-token-masked event, which hides the token of one muse_connector_token call from every later model request.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-muse-connector-token-masked
baseline: false
changes:
  - root: "event:muse-account/connector-token-masked"
    previous: null
    after: "f91e6d5ed5c3eacf46a2528bf0e76741151f7743fae8cd387adc495f9bad0049"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs and every other root are unchanged. The new event names only a call ID and carries no token. It is required on read and has a message projection: older builds that do not recognize it refuse those logs, and current readers need muse-account loaded to derive their messages. Event envelopes and the Session format version are unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/host/muse-account/tests: 70 files, 1644 tests passed; connector-token-tool.spec.ts covers event validation, the frozen message projection, restore and fold replay. The keyless snapshot muse-connector-token replays the save, the masking event and a later request that carries only the placeholder.

<a id="dev-note"></a>
## Dev Note

None.
