---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-05-explicit-video-review-context

[English](2026-12-05-explicit-video-review-context.md) | 中文

## 概述

为完整视频审看增加显式申请邻近补帧的可选模式。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-05-explicit-video-review-context
baseline: false
changes:
  - root: "event:video/review"
    previous: "2026-12-01-video-review-refusal-resume"
    after: "6ef7ff7020ab802af230d88d1fe558aec6f93638ca31fe5667a15cec8c15d59c"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

可选context_policy和context_request字段缺失时保留历史自动补帧语义。显式模式只在新审看建立时写入start事件。不补帧决策保留不确定性，既有严格选源仍拒绝未决疑点。旧读取方忽略新增字段并保持原自动行为，不将未决观察当作通过。历史和显式模式检查点加尾部事件恢复均与全量重放一致。

<a id="verification"></a>
## 验证

实际Loader定向测试保留53条非视觉疑点且不扩帧；旧自动补帧及省略与空标记行为通过。三组当前和重放的严格选源测试拒绝未决疑点。两组检查点加尾部事件恢复与全量重放一致。

<a id="dev-note"></a>
## 开发备注

无。
