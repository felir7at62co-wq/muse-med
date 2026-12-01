---
kind: upgrade-guide
description: "Muse short-drama landscape subtitles follow a product landscape style, and the Windows-only landscape draft size and position keys are removed."
---

# Landscape short-drama subtitles use the product landscape style

English | [中文](guide.zh.md)

## Change

With `enforceSubtitleVisual: true`, `drama_render` and both Jianying draft backends used to keep project subtitle styles for landscape output: the MP4 used the legacy bottom style, Mac drafts used `transform_y` -0.465625 without a requested font, and Windows drafts used editor size 7 at editor Y -879.

The new `tool-episode-render` and `jianyingDraft` config field `landscapeSubtitleVisual` is now enforced for output wider than tall. The shipped presets and packaged Desktop (`MUSE_LANDSCAPE_SUBTITLE_VISUAL`) set an 854×480 reference, 23 px text, 0.625 px outline, `center_y_ratio` 0.86 and `max_width_ratio` 0.9 in Zhuque Fangsong. This is half the portrait glyph on the same short side, centred at 86% of the height. Drafts use editor size 5.5, `transform_y` -0.72 and the bundled Zhuque file. Square output keeps project styles.

The short-drama delivery check now requires landscape candidates to carry this visual, measured Zhuque glyphs and the draft's font evidence. Landscape candidates rendered or staged earlier are refused.

The Desktop Host keys `jianyingDraft.windowsLandscapeSubtitleSize` and `jianyingDraft.windowsLandscapeSubtitleY` are removed, and `MUSE_JIANYING_LANDSCAPE_SUBTITLE_SIZE` and `MUSE_JIANYING_LANDSCAPE_SUBTITLE_Y` are no longer read.

Operators with custom `cordis.yml` renderer or draft settings and projects with landscape episodes in progress are affected.

## Migration

1. In a custom `tool-episode-render` config that sets `enforceSubtitleVisual: true`, copy `landscapeSubtitleVisual` from `apps/desktop-host/presets/short-drama/agent.cordis.yml`. Without it, landscape output keeps project styles and the short-drama delivery check refuses it.
2. Remove `windowsLandscapeSubtitleSize` and `windowsLandscapeSubtitleY` from any `jianyingDraft` config.
3. For each landscape episode, run `drama_render` prepare, render and `stage_delivery` again, then generate its Jianying draft with a new name prefix.
4. Confirm that the new timeline's `delivery.subtitle_visual` has `reference_height` 480 and `center_y_ratio` 0.86, and that the draft's `muse-review.json` has `draft_style.subtitle.font_size_ui` 5.5 and `subtitle_font.status` `localFileBound`.
