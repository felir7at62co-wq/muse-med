---
kind: upgrade-guide
description: "The drama settings key `seriesBudgetCents` is removed, and Jubian projects without a saved budget have no ceiling instead of a ¥4,000 default."
---

# Drama default budget removed

English | [中文](guide.zh.md)

## Change

The `drama` settings section no longer has `seriesBudgetCents`, and **Settings → 短剧** no longer shows a per-drama budget box. Previously, a Jubian project without a saved budget inherited that value (default `400000` cents, ¥4,000) as an automatic ceiling for paid calls. In a composition that mounts the drama settings section, such a project now has no ceiling: each paid call still needs a positive CNY quote or estimate, which the ledger records, and the Agent decides from estimates and actual costs. A budget saved for a project through `jubian_budget` or the Settings project budget group remains that project's ceiling. Compositions without the drama settings section still refuse paid calls for projects without a saved budget.

Readers of budget data observe these changes:

- `ProjectBudget.source` is `project`, `uncapped` or `unconfigured`; `default` no longer occurs. `uncapped` carries null `limit_cents` and `remaining_cents`.
- Write receipts for uncapped projects carry `budget.project_accounting: null`.
- `drama_project` results no longer carry `current_settings_budget_cents` or `defaults.initial_budget_cents`, and new bibles omit `project_bible.initial_budget_cents`. Older bibles with that field still load; it remains a creation-time record, never a spending limit.
- `JubianLedgerOptions.defaultLimitCents` is replaced by `unbudgetedProjects`, a function returning the exported `UnbudgetedProjectPolicy` (`refuse` or `uncapped`).

## Migration

1. To keep a ceiling for a project, save it: call `jubian_budget` with `action: update`, the project's `script_id`, the new total `limit_cny` and the `expected_revision` from a read, or use **Settings → 短剧 → 项目实际预算**. A saved `0` refuses that project's priced calls.
2. Remove `seriesBudgetCents` from the `drama-settings` entry in `cordis.yml`, overlays and `cordis.patch.yml`. A saved patch that still carries the key loads, ignores it and keeps it through later writes; a settings update naming the key is rejected as not volatile.
3. Replace checks for `source === 'default'` with `source === 'uncapped'`, and handle null `limit_cents`, `remaining_cents` and `budget.project_accounting`.
4. Stop reading `current_settings_budget_cents` and `defaults.initial_budget_cents` from `drama_project`, and treat `project_bible.initial_budget_cents` as optional.
5. Replace `new JubianLedger({ root, defaultLimitCents })` with `new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })` to send projects without a saved budget uncapped, or omit the option to refuse them.
6. Confirm the migration: `jubian_budget` `action: read` for a project without a saved budget returns `source: "uncapped"` and `limit_cents: null`; after saving a budget it returns `source: "project"` with that amount.
