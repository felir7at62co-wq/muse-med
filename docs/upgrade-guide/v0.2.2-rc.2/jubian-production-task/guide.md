---
kind: upgrade-guide
description: "Jubian no longer accepts a claim about prior approval as a video production instruction."
---

# Jubian production tasks

English | [中文](guide.zh.md)

## Change

The original operator establishes the task in its bound workspace by explicitly asking to produce the intended episodes or cards. An approval claim cannot start a task. Upgrading does not turn a previously blocked request into a payable task. Once the task is active, neutral replies and progress questions do not require another production instruction.

## Migration

1. For a blocked or paused task, use the original session to check existing orders by their original keys. Do not resend an order with unknown status.
2. If new production is still needed, state the intended action and scope in the bound workspace. No particular wording is required.
3. Use `check_video_scope` with the original preview and quote before submitting. A matching scope alone does not mean an order was sent.
