---
description: "隐去对话里发来的 Muse 连接器 token 的会话事件，以及实时读取方和独立读取方都会应用的纯消息投影。"
kind: "package-reference"
---

# @deepseek-ai/dsh-muse-connector-token-mask

[English](README.md) | 中文

## 概述

用户可以在 Muse 对话里发消耗、剧壳或剧变的 token，让 `muse_connector_token` 存下。本包声明记录"隐去这个 token"这一决定的 `muse-account/connector-token-masked` 会话事件，以及把之前每条消息里的 token 换成占位文字的纯投影。事件只写调用编号；投影从这次调用记在日志里的参数读出 token。实时会话、恢复，以及会话查询、持久化校验这类独立读取方，推出的都是同样隐去后的消息。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

[`dsh-muse-account`](../muse-account/README.zh.md) 通过 `ctx.sessions.registerMessageProjection()` 注册 `connectorTokenMaskProjection`，并在模型自己发起的 `muse_connector_token` 调用之后追加事件：`session.append('muse-account/connector-token-masked', { callId })`。已安装的会话格式目录给独立读取方列出同一个投影。其他代码用导出的辅助函数遵循同样的文字规则：`normalizeConnectorToken()` 像网关那样去掉首尾空白、开头的 `Bearer ` 和结尾的分号；`connectorTokenTail()` 返回长度至少 12 的 token 的末四位；`connectorTokenPlaceholder()` 生成占位文字；`holdsConnectorToken()` 查找原样的 token 和 JSON 字符串里转义后的 token；`hideTokensInTitle()` 把标题里的 token，或标题截在 token 中间时它开头的一段，换成 `TITLE_TOKEN_PLACEHOLDER`。`MUSE_CONNECTORS` 列出连接器编号，`CONNECTOR_NAMES` 是它们的中文名。

只有数据恰好是一个非空 `callId`、并且它指向当前界面上一次 `muse_connector_token` 助手工具调用，或 `run_code` 程序发起、之前有 `tool/ptc-dispatch-start` 事件记着的调用，该调用参数里的 `token` 规范化后至少八个字符时，事件才会被接受。其他事件在提交前就被拒绝。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

### 源码地图

| 文件 | 作用 |
|---|---|
| [`src/index.ts`](src/index.ts) | 事件声明、连接器编号和名称、token 文字规则，以及投影 |

### 投影怎样生效

投影推出事件之前每个界面节点当前的消息，找到指定的调用，在文本、推理和工具调用参数里把原样的 token 和 JSON 转义后的 token 都替换掉。图片、文件和工具列表变化不改。不含 token 的消息保持原来的身份；改过的消息会冻结。事件之后追加的消息不改。

### 为什么单独成包

会话格式目录要给独立读取方装配这个投影，而 `dsh-muse-account` 已经通过会话查询依赖了这个目录。本包只依赖 `dsh-llm`、`dsh-session` 和 `dsh-util-values`，不导入浏览器加载不了的东西。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [插件拥有的消息投影](../../../.agents/notes/implemented/architecture/2026-09-11-plugin-owned-message-projections.zh.md)——为什么由所属包提供纯处理器、由目录装配它。
- [`dsh-muse-account`](../muse-account/README.zh.md)——`muse_connector_token` 工具、谁可以存 token，以及拒绝带着 token 的其他工具调用。
- [会话子系统](../../../docs/subsystems/session.zh.md#plugin-owned-message-projections)——会话怎样校验、应用和回放消息投影。

-----

<a id="model-experience"></a>
## 模型体验

### 隐去的连接器 token

#### 模型看到的内容

追加事件时已在界面上的每条消息里，token 都显示为 `[<名称>，尾号 <末四位>，已从对话中隐去]`，其中 `<名称>` 是消耗 token、剧壳 token、剧变账号令牌或剧变对账令牌（其他值写连接器 token），`，尾号 <末四位>` 只在 token 至少 12 个字符时出现。这个人发的消息、模型在那一步的推理和回复，以及这次调用自己的参数，都带占位文字。

#### Token 影响

占位文字代替 token，所以每处出现的位置，请求按两者长度之差变长或变短。

#### KV Cache 影响

事件会改动之前的消息，所以下一次请求只能复用到第一条含 token 的消息之前的提供方缓存。之后的请求保留占位文字，复用新的前缀。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

- **短 token 不隐去**——规范化后不足八个字符的 token，事件不接受这样的调用，因为替换短字符串也会改到普通词语；工具会拒绝这样的 token，不存。
- **只隐去指定调用的 token**——投影只隐去一次 `muse_connector_token` 调用的 token。`run_code` 程序发起的调用从它的 `tool/ptc-dispatch-start` 事件里找，按日志里的 JSON 读，因为本包不依赖 PTC 包；事件之后的消息和结果不改。
- **程序打印出来的 token**——`run_code` 程序把 token 打印进结果时，结果在隐去事件之后，不会被隐去。
- **隐去之前已经发出去的原文**——用户的消息和那次调用已经到过模型提供方，包括标题模型读到的那份，日志里也留着；隐去只改之后的请求。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
