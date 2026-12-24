---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-24-task-skill-provider

[English](2026-12-24-task-skill-provider.md) | 中文

## 概述

会话格式保留 V4，为 `skill-invocation` 消息来源新增可选字段 `taskProvider`。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

旧版 V4 读取器可忽略 `taskProvider`，保留原始指令和 `taskVersion`。新版读取器允许同一份日志混用两种记录。来源标记本身不授予访问权限。即使缺少标记，恢复时也会按实际解析到的技能名称、提供方和指令正文核对版本摘要。缺少版本摘要的调用不会触发任务恢复。标题请求共用消息类型，但仍只接受 `dsh-session-title-llm` 来源。

<a id="verification"></a>
## 验证

`node node_modules/vitest/vitest.mjs run --maxWorkers=1 apps/desktop-host/tests/task-skill-requirements.spec.ts packages/skill/tool-skill/tests/tool-skill.spec.ts` 通过。[旧版调用测试](../../apps/desktop-host/tests/task-skill-requirements.spec.ts)移除提供方字段后，验证了只有提供方匹配时才能恢复技能。三组 V4 内存回放验证了旧记录、新记录和混合记录都能完整保留，并确认标题请求会拒绝以技能调用作为来源。

<a id="dev-note"></a>
## 开发备注

无。
