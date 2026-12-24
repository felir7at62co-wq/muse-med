---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-05-muse-connector-card

English | [中文](2026-12-05-muse-connector-card.zh.md)

## Summary

Adds the muse-account/connector-card event, which records what saving a token from a connector fill-in card found, and the muse-connector-card message source of the notice that tells the model about it.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-muse-connector-card
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-27-muse-video-batch-notice"
    after: "e85bbe2c84dd8a1b95429a79d7b2d956422a7a8ded57dd0087bd3fc8c98dd356"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-27-muse-video-batch-notice"
    after: "0cdc1e7dbe80275e3093b8f0fc61e1f3082ee2fde3df0a82a257ff2394a6665a"
    decision: same-version
  - root: "event:muse-account/connector-card"
    previous: null
    after: "9997411a15aa6d35d0ed68ff435f1c004cd7b5d30b8b0e4c2e40b2d4043803df"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-27-muse-video-batch-notice"
    after: "bee396f62ab6ba4713ae601da99e2a40391f8f3477f7a3cc66df13c4e910c2d2"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-27-muse-video-batch-notice"
    after: "db3862a0df7b936076675dad405026ab03a396a3b07685f090ccf5899e2d0dac"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing logs and every other root are unchanged. The new event names the call, connector, state, tail and the gateway's reason, never the token. It is required on read: older builds that do not recognize it refuse those logs. The muse-connector-card source kind is attribution-only; readers that do not know it still read the notice as a user message. Event envelopes and the Session format version are unchanged.

<a id="verification"></a>
## Verification

pnpm exec vitest run packages/host/muse-account/tests/connector-card.spec.ts: 10 tests passed, covering a real card turn, the event, the museConnectorCards projection, the notice delivered once and a log without the token. All eight tests in the former `ui-muse-data` suite `connector-card.client.spec.tsx` passed at the time of this change.

<a id="dev-note"></a>
## Dev Note

None.
