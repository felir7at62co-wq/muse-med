---
kind: upgrade-guide
description: "The muse-account key `videoBatchOverrun` is removed, and a Muse video batch now stops at the spending cap its money card showed."
---

# Muse video batches stop at the card's spending cap

English | [中文](guide.zh.md)

## Change

A Muse video batch used to stop when its spending, counting the estimate of shots in flight, passed the whole batch's estimate by `videoBatchOverrun` (default `0.2`). The start and resume money cards showed a different number: the spending cap, which is the sum of the gateway's per-shot caps or the estimate plus `videoCapFallbackPercent` (default 6). A batch could therefore spend past the cap the person confirmed.

A batch now stops when its spending since the latest start or resume, counting the estimate of shots in flight, passes the cap on that confirmation's card. A resume card's cap also covers the uncertain shots it reads back. `videoCapFallbackPercent` alone sets the fallback share for both the card and the stop. The `videoBatchOverrun` key of the `muse-account` plugin is removed.

`video_batch` and `video_generate` views change as follows:

- `estimate.cap_fen` is new: the cap on the latest start or resume card, or, before a start, the cap a start card shows.
- `estimate.stop_at_fen` is what was spent before the latest start or resume plus `estimate.cap_fen`.
- `estimate.guard` is `off-unpriced` when that card had no cap.
- A stop for spending reads 「花费超过了卡上的花费上限」 and names what was spent since the confirmation against the cap.

## Migration

1. Remove `videoBatchOverrun` from the `muse-account` entry in `cordis.yml`, overlays and `cordis.patch.yml`. A configuration that still sets it loads and ignores it.
2. To allow more spending above an estimate when the gateway gives no cap, raise `videoCapFallbackPercent`. The money card then shows the higher cap.
3. Replace readers of `estimate.stop_at_fen` that assumed the estimate times `1 + videoBatchOverrun` with `estimate.cap_fen`, or with `stop_at_fen` as the whole batch's spending line.
4. Confirm the migration: plan a batch with `video_generate` and `quote: true`, then read it with `video_batch` `get`; `estimate.cap_fen` equals the 花费上限 a start card shows for it.
