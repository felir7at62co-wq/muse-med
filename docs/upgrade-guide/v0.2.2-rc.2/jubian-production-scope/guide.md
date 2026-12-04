---
kind: upgrade-guide
description: Fresh Jubian generation stops while the root user has paused production.
---
# Jubian generation stops while the user pauses

English | [中文](guide.zh.md)

## Change

Fresh video and image generation stops while the root user has paused production, including through a paused goal or a preview-only instruction. Background notifications and child prompts cannot lift a pause. The tool does not refuse a submission because of its episode number; the Agent keeps to the episodes the user named. Existing original-key reconciliation remains available.

## Migration

1. To stop production, say so in the root conversation, such as “暂停” or “第十集先不要生成”. Resume with an explicit instruction, such as “继续” or “做第16集”; a question such as “继续吗？” does not resume.
2. Confirm that a paused submission reports `PRODUCTION_PAUSED` before any new request is sent.
