---
kind: upgrade-guide
description: "Muse Desktop 为订阅生图和生视频分配独立的工具名。"
---

# 更新订阅生成工具调用

[English](guide.md) | 中文

## 变更

此前 Muse Desktop 尝试以 `image_generate` 和 `video_generate` 注册订阅生成工具，只有在其他插件已注册同名工具时才使用带前缀的名称。现在 Muse Desktop 一律使用 `dsh_subscriptions_image_generate` 和 `dsh_subscriptions_video_generate` 调用订阅生成。`image_generate` 和 `video_generate` 归 Muse 账号插件，用于通过 Muse 网关生成。

Desktop 用通用工具卡片展示以无前缀名称记录的旧订阅调用。Session 日志保留原始调用与结果。

## 迁移

1. 更新调用订阅生成的脚本和 agent（智能体）指令。生图和编辑图片使用 `dsh_subscriptions_image_generate`，生视频使用 `dsh_subscriptions_video_generate`。带参考图编辑时，把返回的图像引用填入 `dsh_subscriptions_image_generate` 的 `referenceImages`。
2. 在订阅供应商的 `tools` 设置中保留 `image_generate` 和 `video_generate` 键。这两个键控制供应商偏好。
3. 启用相应的订阅供应商后，通过 `tool_search` 查看可用工具。确认带前缀的工具说明指向订阅生成，且可用的无前缀工具说明指向 Muse 网关。查找工具无需发起生成请求。
