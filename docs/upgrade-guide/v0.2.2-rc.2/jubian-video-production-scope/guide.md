---
kind: upgrade-guide
description: Muse Desktop now requires an operator production scope before sending new paid video jobs.
---

# Approve a production scope before submitting videos

English | [中文](guide.zh.md)

## Change

Previously, a selected model, prepared storyboard and available budget allowed the Agent to submit a video even during a manual editing request. Muse Desktop now checks the operator's current request at submission. A later request to bind assets or preview cards stops new submissions. Accepted jobs remain available for status reads.

## Migration

1. Open the original project directory and prepare the storyboard cards as usual.
2. When you want to produce videos, name the episode or production scope in the project conversation. For example, “生成第17集” covers the matching episode, and “把这部剧全部做完” covers the current project’s source episodes and any confirmed assignment. When the total is unavailable, name it once, for example “把这部50集剧从头到尾做完”. A smaller first batch takes precedence. The existing budget controls still apply. An interactive request with an implicit target can confirm the actual cards together.
3. Check the submission receipt. A manual editing or preview request should produce no new paid order. A repeated status check uses the original job.
