---
kind: upgrade-guide
description: "MCP 生成读取期间连接结束时返回 401。"
---

# 处理 MCP 读取期间授权结束

[English](guide.md) | 中文

## 变更

发送到 `POST /api/muse/mcp` 的 `gen.read` 调用此前可能在连接结束后仍返回结果或请求成品链接。网关现在会在 `gen_job` 请求签名链接前以及返回生成读取结果前，复查原凭据、账号、连接和授权范围。权限已结束时返回 401 `unauthorized`，不返回结果。已经开始的签发可能完成，但不会交付结果。此前交付的链接仍遵守原有存储规则。

## 迁移

1. MCP 客户端收到 HTTP 401 及其 `WWW-Authenticate` challenge 时，应按原有规则使用仍有效的刷新凭据续期。连接已撤销或续期失败时，经本人同意后重新连接。只用有效凭据重新执行 `gen.read`，不要使用被拒绝调用的结果。
2. 验证在 `gen_job` 读取任务期间断开连接后，不会继续签发链接并返回 401；授权有效的调用仍返回结果。会修改状态的工具继续使用各自的 `operation_outcome_unknown` 处理方式。
