---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-10-muse-asset-batch-source

[English](2026-12-10-muse-asset-batch-source.md) | 中文

## 概述

新增只作归属用的用户消息来源 `muse-asset-batch`：一批资产图出完的通知。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有记录仍然有效。该来源只作归属：不认识它的读取方把消息当普通上下文保留，没有任何状态从它回放。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/host/muse-account：全部测试文件通过，其中 asset-batch.spec.ts 检查通知写入的来源。

<a id="dev-note"></a>
## 开发备注

无。
