---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-muse-connector-card

[English](2026-12-05-muse-connector-card.md) | 中文

## 概述

新增 muse-account/connector-card 事件，记录在连接器填写卡里存 token 的结果；新增 muse-connector-card 消息来源，用于把这件事告诉模型的通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有日志和其他根都不变。新事件写调用编号、连接器、状态、尾号和网关的原因，从不写 token。它在读取时必需：不认识它的旧版本会拒绝含有它的日志。muse-connector-card 来源类型只用于归属；不认识它的读取方仍把通知当作用户消息读取。事件信封和会话格式版本不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/host/muse-account/tests/connector-card.spec.ts：10 个测试通过，覆盖真实的出卡轮次、事件、museConnectorCards 投影、只送一次的通知，以及不含 token 的日志。pnpm exec vitest run packages/client/ui-muse-data/tests/connector-card.client.spec.tsx：8 个测试通过。

<a id="dev-note"></a>
## 开发备注

无。
