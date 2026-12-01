---
kind: upgrade-guide
description: "Muse Desktop assigns separate tool names to subscription image and video generation."
---

# Update subscription generation tool calls

English | [中文](guide.zh.md)

## Change

Earlier Muse Desktop builds tried to register subscription generation under `image_generate` and `video_generate`, using prefixed names if another plugin already registered those tools. Muse Desktop now always uses `dsh_subscriptions_image_generate` and `dsh_subscriptions_video_generate` for subscription generation. The Muse account plugin owns `image_generate` and `video_generate` for generation through the Muse gateway.

Desktop displays historical subscription calls recorded under the unprefixed names in generic tool cards. The Session log retains the original call and result.

## Migration

1. Update scripts and agent instructions that call subscription generation. Use `dsh_subscriptions_image_generate` for image generation and edits, and `dsh_subscriptions_video_generate` for video generation. For reference edits, copy the returned image references into `referenceImages` on `dsh_subscriptions_image_generate`.
2. Keep the `image_generate` and `video_generate` keys in subscription provider `tools` settings. These keys control provider preferences.
3. With the corresponding subscription providers enabled, check the available tool names using `tool_search`. Confirm the prefixed names describe subscription generation and the unprefixed names, when available, describe the Muse gateway. Tool discovery requires no generation request.
