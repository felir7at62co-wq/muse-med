---
kind: upgrade-guide
description: "剧变 HTTP 403 现在报告访问被拒，不再误称登录过期。"
---

# 区分剧变权限和登录失败

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-jubian` 现在把 HTTP 403 分类为 `PERMISSION_DENIED`，与应用信封 403 一致。HTTP 或信封 401 仍为 `AUTHENTICATION_REQUIRED`。本地凭据失败保留该错误码，并通过包自有说明区分未配置、格式错误和凭据提供方读取失败。不清除凭据，也不重试失败请求。

桌面版改用官方 MCP 工具和按账号保存的官方 MCP Key，停用旧直连工具与其令牌输入框。旧直连部署仍可使用 `jubian_catalog` 的 `method: auth` 检查其项目列表。此检查与官方 MCP 工具目录分开。

## 迁移

1. 此前把 HTTP 403 当成登录过期的消费者应处理 `PERMISSION_DENIED`，将其视为访问被拒，不仅凭该响应反复要求重登。
2. 在桌面版登录 Muse，打开**设置 → 剧变**，粘贴自己的官方 MCP Key，选择**保存 Key**。旧令牌单独保留。需要更换时，粘贴新密钥并选择**更换 Key**。
3. 选择**验证连接**，确认页面显示工具数量。此结果仅确认目录可读，不确认付费权限。检查范围见[工具包](../../../../packages/jubian/tool-jubian/README.zh.md)。
4. 桌面版用 `jubian_official` 核对原单。未完成的旧任务保留原记录，不会自动转单或重发。用 `prepare` 核对支持的项目变更或生成请求，再用 `submit` 由宿主逐次确认。保留 `DSH_HOME` 的本机回执，受理情况不明时先查原单。
