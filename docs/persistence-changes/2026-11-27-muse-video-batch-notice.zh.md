---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-27-muse-video-batch-notice

[English](2026-11-27-muse-video-batch-notice.md) | 中文

## 概述

新增经限定的用户消息来源种类 muse-video-batch，即 Muse 后台视频批次的结束通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

该种类以 @persistenceAttribution 限定：没有 muse-account 的读取方把该消息及其 kind、form 和 summary 作为普通上下文保留，没有读取方据此校验、回放或授权。已有记录不变；旧读取方按 session-source-attribution 策略保留未知种类。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/host/muse-account/tests/video-tools.spec.ts：通知注入发起确认的会话，并记录在 agent/inbox/spliced 中。

<a id="dev-note"></a>
## 开发备注

无。
