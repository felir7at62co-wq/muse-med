---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-01-drama-render-verifier-status

[English](2026-12-01-drama-render-verifier-status.md) | 中文

## 概述

记录每集渲染请求在来源校验服务离线时的等待、恢复和取消状态。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-01-drama-render-verifier-status
baseline: false
changes:
  - root: "event:drama-render/verification-state"
    previous: null
    after: "b6d92dc483547af4b1eba01df575863366f91acb24252bcfacfcb6697646198a"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

当前读取器可读取历史会话，历史记录缺少此事件也不会被解释为已有待验任务。新事件保存项目、集数、调用标识和校验环节。旧读取器遇到未知的必需事件会安全拒绝读取。此事件只记录调用状态，不授予交付或校验通过的权限。会话头格式版本保持一致。

<a id="verification"></a>
## 验证

通过已注册的 drama_render 工具验证了服务延迟挂载、校验中卸载重挂、取消和其他集独立继续。原生会话中的持久化事件对应实际发生等待的集和调用。

<a id="dev-note"></a>
## 开发备注

无。
