---
kind: upgrade-guide
description: "Muse 短剧横屏字幕改用产品横屏样式，只属于 Windows 的横屏草稿字号与位置配置键被移除。"
---

# 短剧横屏字幕使用产品横屏样式

[English](guide.md) | 中文

## 变更

开启 `enforceSubtitleVisual: true` 时，`drama_render` 与两种剪映草稿后端此前对横屏输出保留项目字幕样式：成片用旧版底部样式，Mac 草稿用 `transform_y` -0.465625 且不请求字体，Windows 草稿用编辑器字号 7、编辑器 Y -879。

新的 `tool-episode-render` 与 `jianyingDraft` 配置字段 `landscapeSubtitleVisual` 现在对宽大于高的输出强制生效。随包预设和打包版 Desktop（`MUSE_LANDSCAPE_SUBTITLE_VISUAL`）设为参考画布 854×480、字号 23 像素、描边 0.625 像素、`center_y_ratio` 0.86、`max_width_ratio` 0.9，字体朱雀仿宋。即同短边下竖屏字形的一半，中线在画面 86% 高。草稿使用编辑器字号 5.5、`transform_y` -0.72，并绑定随包朱雀字体文件。方形输出保留项目样式。

短剧交付检查现在要求横屏候选带有该视觉配置、实测朱雀字形和草稿字体证据。此前渲染或归档的横屏候选会被拒绝。

Desktop Host 配置键 `jianyingDraft.windowsLandscapeSubtitleSize` 与 `jianyingDraft.windowsLandscapeSubtitleY` 已移除，`MUSE_JIANYING_LANDSCAPE_SUBTITLE_SIZE` 与 `MUSE_JIANYING_LANDSCAPE_SUBTITLE_Y` 不再读取。

自定义了 `cordis.yml` 渲染或草稿设置的部署者，以及有横屏剧集正在制作的项目受影响。

## 迁移

1. 自定义的 `tool-episode-render` 配置若设了 `enforceSubtitleVisual: true`，从 `apps/desktop-host/presets/short-drama/agent.cordis.yml` 复制 `landscapeSubtitleVisual`。不配置时横屏输出保留项目样式，短剧交付检查会拒绝。
2. 从所有 `jianyingDraft` 配置中删除 `windowsLandscapeSubtitleSize` 与 `windowsLandscapeSubtitleY`。
3. 每个横屏剧集重新运行 `drama_render` 的 prepare、render 和 `stage_delivery`，再用新的名称前缀生成剪映草稿。
4. 确认新时间线的 `delivery.subtitle_visual` 中 `reference_height` 为 480、`center_y_ratio` 为 0.86，草稿 `muse-review.json` 中 `draft_style.subtitle.font_size_ui` 为 5.5、`subtitle_font.status` 为 `localFileBound`。
