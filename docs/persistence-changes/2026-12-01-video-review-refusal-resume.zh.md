---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-video-review-refusal-resume

[English](2026-12-01-video-review-refusal-resume.md) | 中文

## 概述

记录供应商拒绝审片请求后应从上下文移除的原始帧图像，并允许在逐帧记录中保留拒绝请求的序号。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-video-review-refusal-resume
baseline: false
changes:
  - root: "event:video-review/refused-images"
    previous: null
    after: "f6a966a09f645e4dbe255597ffe4131abb46a80ee6853181cfeb19ebc292aa24"
    decision: same-version
  - root: "event:video/review"
    previous: "2026-11-22-video-character-observations"
    after: "118ded7e4483464445b0ba68aee96fe9f1091e8c13b8c18d480d95e90bd1f763"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

历史审片记录可省略新增的请求序号，回放结果与原先一致。当前读取器通过已注册的拒绝帧投影恢复相同的上下文。旧读取器遇到未知的必需投影会拒绝打开该会话，避免把已移除的图像重新送审。会话头格式版本保持一致。

<a id="verification"></a>
## 验证

通过已注册的审片工具和原生 AgentLoop 注入供应商内容拒绝，覆盖终态、适配器抛错以及通用图像卸载启用和关闭的情况。另有未识别图像或未保留的帧时不会继续发送；被拒输入可完整核对时，其余独立样本继续处理。

<a id="dev-note"></a>
## 开发备注

无。
