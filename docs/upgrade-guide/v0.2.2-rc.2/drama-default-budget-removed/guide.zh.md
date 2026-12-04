---
kind: upgrade-guide
description: "短剧设置键 `seriesBudgetCents` 已移除；未保存预算的剧变项目不再使用 ¥4,000 默认上限，而是不设上限。"
---

# 短剧默认预算已移除

[English](guide.md) | 中文

## 变更

`drama` 设置段不再有 `seriesBudgetCents`，**设置 → 短剧**也不再显示每部剧预算输入框。此前，未保存预算的剧变项目沿用该值（默认 `400000` 分，即 ¥4,000）作为收费调用的自动上限。现在，在组合了短剧设置段的配置中，这类项目不设上限：每次收费调用仍须有正数人民币报价或估算并由账本记录，由 Agent 根据估算与实际费用自行判断。通过 `jubian_budget` 或设置页项目预算组为项目保存的预算仍是该项目的上限。没有短剧设置段的组合仍拒绝未保存预算项目的收费调用。

读取预算数据的一方会看到以下变化：

- `ProjectBudget.source` 为 `project`、`uncapped` 或 `unconfigured`，不再出现 `default`。`uncapped` 的 `limit_cents` 与 `remaining_cents` 为 null。
- 不设上限项目的写入回执带 `budget.project_accounting: null`。
- `drama_project` 结果不再带 `current_settings_budget_cents` 或 `defaults.initial_budget_cents`，新圣经不写 `project_bible.initial_budget_cents`。带有该字段的旧圣经仍可加载；它仍是初建时的记录，从不作为收费上限。
- `JubianLedgerOptions.defaultLimitCents` 由 `unbudgetedProjects` 取代，它是返回导出类型 `UnbudgetedProjectPolicy`（`refuse` 或 `uncapped`）的函数。

## 迁移

1. 要为某个项目保留上限，就保存它：调用 `jubian_budget`，传 `action: update`、项目的 `script_id`、新的总额度 `limit_cny` 和读取得到的 `expected_revision`；或使用**设置 → 短剧 → 项目实际预算**。保存为 `0` 会拒绝该项目有价格的收费调用。
2. 从 `cordis.yml`、overlay 和 `cordis.patch.yml` 的 `drama-settings` 条目中删除 `seriesBudgetCents`。仍带该键的已保存 patch 可以加载，加载时忽略该键，之后的写入保留它；指定该键的设置更新会因不是 volatile 字段而被拒绝。
3. 把 `source === 'default'` 的判断改为 `source === 'uncapped'`，并处理为 null 的 `limit_cents`、`remaining_cents` 与 `budget.project_accounting`。
4. 不再从 `drama_project` 读取 `current_settings_budget_cents` 和 `defaults.initial_budget_cents`，并把 `project_bible.initial_budget_cents` 视为可选字段。
5. 把 `new JubianLedger({ root, defaultLimitCents })` 改为 `new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })`，让未保存预算的项目不设上限发送；省略该选项则拒绝这些项目。
6. 确认迁移：对未保存预算的项目调用 `jubian_budget` `action: read`，返回 `source: "uncapped"` 和 `limit_cents: null`；保存预算后返回 `source: "project"` 和该金额。
