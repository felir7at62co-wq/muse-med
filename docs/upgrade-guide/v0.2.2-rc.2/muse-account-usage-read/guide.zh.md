---
kind: upgrade-guide
description: Muse account-data-v1 详情不再包含用量，自定义账号实现必须另外提供用量读取。
---

# Muse 中转用量改为单独读取

[English](guide.md) | 中文

## 变更

对于使用 account-data-v1 的网关，`museAccount.details` 返回身份、个人资料、部门和已记录历史；`MuseAccountRelayDetails` 不再包含 `usage`。新增的 `museAccount.usage(request)` Remote 从 `/api/muse/usage` 返回一页 `MuseAccountRelayUsage`，沿用同一已保存登录、修订检查和游标规则。完整个人详情中的 `usage` 保持不变。传给 `MuseAccountController` 或 `MuseAccountService` 的自定义实现补上新方法前无法通过 TypeScript 检查：网关接收 `usage(cookie, request)`，服务控制器接收 `usage(request)`。内置网关和控制器已提供这两个方法。

## 迁移

1. 代码在收窄 `protocol === 'account-data-v1'` 后读取 `details.usage` 的地方，改为调用 `museAccount.usage({ period, offset, limit, cursor, range })`，并读取其中的 `summary`、`items` 和 `nextCursor`。下一次请求把 `nextCursor` 作为 `cursor` 传入，并把已显示的 `from` 和 `to` 作为 `range` 保留。
2. 按照[账号类型](../../../../packages/host/muse-account/src/types.ts)为自定义网关、服务控制器和测试替身添加 `usage`。网关用传入的 cookie 读取 `/api/muse/usage`，不允许调用方指定账号。
3. 运行集成的 TypeScript 检查，登录后打开**设置 → MUSE**。确认个人资料先于用量一格显示，且用量读取卡住时只在用量一格显示**暂时读不到 · 重试**。
