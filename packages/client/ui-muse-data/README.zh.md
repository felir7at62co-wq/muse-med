---
description: "Muse 工作间标签和会话历史中的连接器调用只读摘要。"
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-muse-data

[English](README.md) | 中文

## 概述

「工作间」标签显示当前会话的文件夹，也可以添加其他文件夹。历史会话中的「连接器令牌」行隐藏原始参数和结果。榜单查询使用原生工具视图。

## 目录

- [使用此包](#use-this-package)
- [模型体验](#model-experience)
- [已知限制和后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

打开右侧栏的「工作间」即可查看当前文件夹。点击「添加工作间」，选定文件夹后会打开对应的工作间。取消选择会保留当前工作间。如果选择器或工作间无法打开，标签页会显示错误提示，可以重试或选择其他文件夹。

在会话中直接询问榜单。[Muse 账号宿主](../../host/muse-account/README.zh.md) 提供 `data_station_rank` 工具。打开侧栏不会触发榜单查询。

历史会话中的 `muse_connector_token` 调用仅显示一行只读摘要，没有表单或可展开的详情。此视图保留已存储的 Session 事件原样。

<a id="model-experience"></a>
## 模型体验

### 查看工作间和历史记录

#### 模型看到什么

查看标签页或历史 `muse_connector_token` 摘要不会新增提示词、工具或 Session 事件。

#### Token 影响

查看标签页或历史摘要不消耗模型 token。

#### KV 缓存影响

查看标签页或历史摘要不会改变模型请求前缀。

## 已知限制和后续工作

<a id="known-limitations-and-deferred-work"></a>

- 客户端提供目录选择器后，「添加工作间」按钮才可用。
- 本包已移除数据抽屉、榜单卡片和连接器表单。即使旧宿主声明对应插槽，这些界面也不会出现。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护备注</summary>

未登录时也要保留连接器只读摘要。默认工具视图可能显示历史调用中的原始参数。

</details>
