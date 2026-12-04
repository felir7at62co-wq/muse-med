---
kind: upgrade-guide
description: "muse-account 的配置键 `videoBatchOverrun` 已移除，Muse 视频批次现在停在付款卡上写的花费上限。"
---

# Muse 视频批次停在卡上的花费上限

[English](guide.md) | 中文

## 变更

以前，Muse 视频批次在花费（算上在出镜头的预估）超过整批预估价的 `videoBatchOverrun`（默认 `0.2`）比例时停下。开始和 resume 的付款卡上写的是另一个数：花费上限，即网关逐镜给出的上限之和，或预估价加 `videoCapFallbackPercent`（默认 6）。所以批次可能花过用户确认的上限。

现在，批次在最近一次开始或 resume 以来的花费（算上在出镜头的预估）超过那张卡上的花费上限时停下。resume 卡的上限也包括要查回的结果不确定的镜头。卡片和停下用的兜底比例都只由 `videoCapFallbackPercent` 决定。`muse-account` 插件的 `videoBatchOverrun` 配置键已移除。

`video_batch` 和 `video_generate` 的视图有以下变化：

- 新增 `estimate.cap_fen`：最近一次开始或 resume 卡上的上限；还没开始时，是开始卡会显示的上限。
- `estimate.stop_at_fen` 是最近一次开始或 resume 之前已花的钱加上 `estimate.cap_fen`。
- 那张卡上没有上限时，`estimate.guard` 为 `off-unpriced`。
- 因花费停下时写「花费超过了卡上的花费上限」，并写明确认以来的花费和上限。

## 迁移

1. 从 `cordis.yml`、覆盖配置和 `cordis.patch.yml` 的 `muse-account` 条目中删去 `videoBatchOverrun`。仍设置它的配置照常加载，这个键不起作用。
2. 网关没有给出上限时，如果要允许比预估价多花更多，调高 `videoCapFallbackPercent`，付款卡会随之显示更高的上限。
3. 原先按预估价乘以 `1 + videoBatchOverrun` 理解 `estimate.stop_at_fen` 的读取方，改读 `estimate.cap_fen`，或把 `stop_at_fen` 当作整批的花费线。
4. 确认迁移：用 `video_generate` 加 `quote: true` 规划一个批次，再用 `video_batch` 的 `get` 读取；`estimate.cap_fen` 等于开始卡为它显示的花费上限。
