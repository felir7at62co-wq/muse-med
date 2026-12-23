---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-22-video-setting-origin

[English](2026-12-22-video-setting-origin.md) | 中文

## 概述

视频选择事件可以附带通过浏览器菜单保存该精确选项的本人会话标识。它只说明设置来源，不代表同意提交视频。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-22-video-setting-origin
baseline: false
changes:
  - root: "event:jubian/video-selection"
    previous: "2026-10-17-session-video-selection"
    after: "a9198a484260bfdc7648e12064931455d3adde7a221455e1f3642bfcc16f9946"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

选择值和修订号不变。旧读端只读取选择值。新读端不从缺字段、继承或其他会话的事件推断本人菜单操作。相同选项仍然不追加事件。会话格式保持 v4。

<a id="verification"></a>
## 验证

在同一离线目录下对比菜单操作与服务直调，两代读端分别在新进程双向重开，核对原有范围、已拒确认、设置变更和历史订单；操作人、选择及宿主测试保留原期望。

<a id="dev-note"></a>
## 开发备注

无。
