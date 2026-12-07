---
kind: upgrade-guide
description: Muse 技能自进化不再接受 maxReviewsPerDay，复盘次数改为按天计数、不设上限。
---

# 去掉技能复盘每日上限

[English](guide.md) | 中文

## 变更

`muse-skill-evolution` 去掉了 `maxReviewsPerDay` 配置项。以前每个 UTC 日开到这个次数就不再开复盘，被取消、失败的复盘也占名额。现在复盘次数按 UTC 日计数，显示在 `muse_skill_evolution` 的 `status` 结果里（`reviewsToday`），不设上限。`cordis.yml` 或补丁里仍写着 `maxReviewsPerDay` 时，插件激活失败，报错写明用什么代替。用默认值的部署不受影响。

同一版本里，排队的任务只等它自己的 Bot 空闲满 `idleMs` 就复盘（`idleScope: source`），新的先跑，排队超过 `maxQueueAgeDays`（默认 7 天）的记为 `expired`。两个可选配置项改变排队方式：`queueOrder: oldest` 先跑最老的就绪任务；`maxIdleWaitMs`（默认 0，关闭）让排队满这么久的任务不再等它的 Bot 空闲就复盘。默认值保持上述行为。

## 迁移

1. 从 `cordis.yml`、配置补丁和覆盖层里所有 `muse-skill-evolution` 条目删掉 `maxReviewsPerDay`。
2. 要停止复盘，改设 `enabled: false`；`maxReviewsPerDay: 0` 没有对应的替代值。
3. 要保留以前"等所有主 Bot 都空闲"的做法，设 `idleScope: host`。
4. 确认：Host 启动时没有 `maxReviewsPerDay was removed` 报错，`muse_skill_evolution` 的 `action: status` 返回 `reviewsToday`。
