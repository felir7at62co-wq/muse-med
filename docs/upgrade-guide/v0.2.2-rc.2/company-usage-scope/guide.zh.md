---
kind: upgrade-guide
description: 管理台的用量回包写明数字覆盖谁，组长的本组用量不会再被当成全公司用量。
---

# 公司用量覆盖范围

[English](guide.md) | 中文

## 变更

`/console/api/usage` 现在总会回一个 `scope` 对象：`role` 是 `owner`、`admin` 或 `lead`，`everyone` 只在主人和全权管理员时为 true。组长的数字本来就已经限制在本人和本组成员，现在回包里写明了这一点。

`company_status` 的 `view: "usage"` 会原样带上 `scope`，并在 `everyone` 为 false 时加上 `coverageNote`，提示 Bot 报告时说明这是谁的用量。仅管理员可看的视图被拒绝时，提示也写明组长仍能读什么。

## 迁移

1. 把 `muse-console` 和读它的桌面版一起部署。带这次改动的桌面版会把旧管理台的用量回包判为 `invalid-response`，因为 `scope` 是必填。
2. 其它读管理台 JSON 的地方改用 `scope.everyone`，不要假定拿到的是管理员口径：组长的合计、每日曲线、成员和排名只覆盖本人和本组成员。
3. `company_status` 为组长报告用量时，保留 `coverageNote` 的说法，让本人知道这是本组数字。
4. 部署后确认：用组长账号令牌请求 `/console/api/usage`，看到 `scope.everyone` 为 false；换管理员令牌看到 true；在组长登录的 Main Bot 里让 `company_status` 读 usage，看到回包带 `coverageNote`。
