---
kind: upgrade-guide
description: Muse Skill Evolution no longer accepts maxReviewsPerDay, because reviews are counted per day and never limited.
---

# Skill review daily limit removed

English | [中文](guide.zh.md)

## Change

`muse-skill-evolution` removed the `maxReviewsPerDay` setting. Earlier releases stopped starting reviews after that many per UTC day, and cancelled or failed reviews used the allowance. Reviews are now counted per UTC day in the `muse_skill_evolution` `status` result as `reviewsToday` and never limited. A `cordis.yml` or patch entry that still sets `maxReviewsPerDay` fails plugin activation with an error that names the replacement. Deployments that use the default value are not affected.

The same release reviews a queued turn once its own Bot has been idle for `idleMs` (`idleScope: source`), runs the newest turn first and records turns older than `maxQueueAgeDays` (default 7) as `expired`. Two optional settings change the queue: `queueOrder: oldest` runs the oldest ready turn first, and `maxIdleWaitMs` (default 0, off) reviews a turn that has been queued that long without waiting for its Bot to be idle. The defaults keep the behavior above.

## Migration

1. Remove `maxReviewsPerDay` from every `muse-skill-evolution` entry in `cordis.yml`, profile patches and overlays.
2. To stop reviews, set `enabled: false` instead; `maxReviewsPerDay: 0` has no replacement value.
3. To keep the earlier wait for every root Bot to be idle, set `idleScope: host`.
4. Confirm the change: the Host starts without a `maxReviewsPerDay was removed` error, and `muse_skill_evolution` with `action: status` returns `reviewsToday`.
