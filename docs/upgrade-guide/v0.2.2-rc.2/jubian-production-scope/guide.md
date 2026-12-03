---
kind: upgrade-guide
description: Fresh Jubian generation respects the root user’s episode limits and pause instructions.
---
# Jubian generation uses the user’s episode range

English | [中文](guide.zh.md)

## Change

Fresh video and image generation stops outside the root user's stated episode range. Background notifications and child prompts cannot extend that range or lift a pause. Existing original-key reconciliation remains available.

## Migration

1. State a concrete episode range once, such as “制作第6–10集”; add another range explicitly when required. “全部提交” continues within the retained range.
2. Keep the real episode number in native previews. For scoped image generation, supply the `episode` label. A provider episode ID is not an episode number.
3. After pausing, explicitly resume in the root conversation. Confirm that an out-of-range submission reports `PRODUCTION_SCOPE_EXCEEDED` before a new request is sent.
