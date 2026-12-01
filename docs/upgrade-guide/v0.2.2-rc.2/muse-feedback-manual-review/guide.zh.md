---
kind: upgrade-guide
description: "Muse 意见箱移除自动巡检、重复意见识别和每日 ZIP 意见包。"
---

# 人工处理 Muse 意见

[English](guide.md) | 中文

## 变更

Muse 账号网关移除自动巡检、重复意见识别和每日 ZIP 意见包。管理员在意见箱中查看反馈、回复、更新状态，并归档或导出记录。已有意见、截图、状态及处理历史仍可查阅。

旧流程下载意见包后可能将包内条目标记为已解决。确认这些意见已经处理前，请核对当时的状态与处理记录。

## 迁移

1. 升级时从网关环境移除 `MUSE_FEEDBACK_AI_CONFIG`。保留账号存储旁的 `feedback` 目录及其中已有的 `.automation` 文件。
2. 停止调用 `/api/muse.feedback/automation`、`/api/muse.feedback/automation/run`、`/api/muse.feedback/<id>/triage`、`/api/muse.feedback/packages` 及其 `/api/muse.feedback/packages/<date>/download` 和 `/api/muse.feedback/packages/<date>/confirm-download` 路由。将列表中的 `review`、`duplicates`、`needs_info` 和 `failed` 视图替换为 `view=active`、`view=archived` 或 `view=all`。移除对响应中 `triage` 字段的依赖。参见[意见箱 API](../../../../services/muse-accounts/README.zh.md#muse-feedback-api)。
3. 用管理员账号打开 `/feedback`，核对已有意见、附件和回复。使用「导出记录」找出处理历史中含有 `action: "package_resolved"` 的意见，逐条重新打开仍需跟进的意见。
