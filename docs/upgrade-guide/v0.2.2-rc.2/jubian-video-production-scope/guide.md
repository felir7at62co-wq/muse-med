---
kind: upgrade-guide
description: Muse Desktop now requires an operator production scope before sending new paid video jobs.
---

# Approve a production scope before submitting videos

English | [中文](guide.zh.md)

## Change

Previously, a selected model, prepared storyboard and available budget allowed the Agent to submit a video even during a manual editing request. Muse Desktop now checks the operator's current request at submission. A later request to bind assets or preview cards stops new submissions. Accepted jobs remain available for status reads.

A `check_video_scope` call that only lacks per-card quotes now returns an `unavailable` result with `scope_recovery.reason: quote_missing` where callers previously received a tool error. Invalid proposals and paid submissions without the required quote still return tool errors.

## Migration

1. Open the original project directory and prepare the storyboard cards as usual.
2. When you want to produce videos, name the episode or production scope in the project conversation. For example, “生成第17集” covers the matching episode, and “把这部剧全部做完” covers the current project’s source episodes and any confirmed assignment. When the total is unavailable, name it once, for example “把这部50集剧从头到尾做完”. A smaller first batch takes precedence. The existing budget controls still apply. An interactive request with an implicit target can confirm the actual cards together.
3. To dispatch one unattended episode from Main, send the start instruction, absolute workspace path, Jubian project ID, matching final script, and explicit payment authorization in one message. A direction to stop and report applies if an order or expected charge is uncertain. The existing budget and duplicate submission checks still apply.

   ```text
   启动无人值守制作任务。请派发一项制作任务，在工作区 D:\Muse\我的剧 使用剧变项目 12345，按 episodes\17.txt 定稿生成第17集并交付成片和同版剪映草稿。明确授权剧变提交本集视频生成。订单状态不明或无法可靠核对扣费时，保留成果并报告。
   ```

4. Check the submission receipt. A manual editing or preview request should produce no new paid order. A repeated status check uses the original job.
5. Update callers of `jubian_storyboard.check_video_scope` to handle `unavailable` and `quote_missing` before processing a checked reference. Read current pricing, fill in the returned `required_fields`, and rerun the free check with the original previews and keys. Verify that the missing-quote response has `put_sent: false` and no `actions.checked_ref`.
