---
kind: upgrade-guide
description: "DS Bot 的 transcribe_release list 默认返回剧目摘要，明细改为分页。"
---

# DS Bot 转写放行列表

[English](guide.md) | 中文

## 变更

`transcribe_release` 只传 `action: "list"` 时，现在返回 `dramas` 和 `dramas_total`。此前会直接返回逐条放行、撤回和未放行尝试。明细每个分类每页最多 20 条，返回 `totals`，还有更多记录时返回 `next_page`。

## 迁移

1. 看剧目概况时使用默认列表。需要读取逐条记录时，传 `project` 指定剧目目录，或传 `detail: true` 查看所有项目。
2. 从第 1 页开始，把每次返回的 `next_page` 传给 `page`，直到没有下一页。核对各类汇总行数与 `totals` 相符。每一页的 `revoked_grants` 列出该页 `revoked` 记录指向的放行编号。
