---
kind: upgrade-guide
description: "短剧创作者中心榜单查询改为返回已存快照，不再访问来源。"
---

# 短剧创作者中心已存榜单

[English](guide.md) | 中文

## 变更

成员请求 `GET /api/shortdramas/ranking` 不再通过来源账号获取榜单，而是返回最后保存的结果，或返回 404 和 `reason: 'not-synced'`。新增的 `GET /api/shortdramas/snapshot` 返回相同字段和必需的 `stale` 标记。旧进程内存里的榜不会转存。

## 迁移

1. 将成员和 Muse 客户端改为读取 `/api/shortdramas/snapshot`，校验包括 `stale` 在内的必需字段。如果接口不存在或字段缺失，显示不可用，绝不回退旧 `ranking` 路径：旧版数据站可能因此访问来源。
2. 由管理员用 `POST /api/admin/shortdramas/sync` 和 `{board}` 对需要的每张榜显式同步。确认成员快照的 `fromCache` 为 true、`cachedAt` 等于 `observedAt` 且榜单正确。受监督试读不会保存榜单。
