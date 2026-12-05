---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-muse-connector-token-masked

[English](2026-12-05-muse-connector-token-masked.md) | 中文

## 概述

新增 muse-account/connector-token-masked 事件：把一次 muse_connector_token 调用里的 token 从之后的每个模型请求中隐去。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有日志和其他根都不变。新事件只记调用 ID，不带 token。它在读取时必需，并带消息投影：不认识它的旧版本会拒绝这类日志，当前读取方要加载 muse-account 才能推出消息。事件信封和会话格式版本不变。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/host/muse-account/tests：70 个文件、1644 个测试通过；connector-token-tool.spec.ts 覆盖事件校验、冻结的消息投影、恢复和 fold 回放。无密钥快照 muse-connector-token 回放了保存、隐去事件，以及之后只带占位文字的请求。

<a id="dev-note"></a>
## 开发备注

无。
