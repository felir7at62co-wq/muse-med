---
kind: upgrade-guide
description: Video batch recovery now checks an existing receipt without submitting a missing task.
---

# Video failure facts and receipt recovery

English | [中文](guide.zh.md)

## Change

Video failure reads include sanitized diagnostic, supplier usage and settlement evidence. An absent provider receipt, an unfinished task, a missing output address or a failed output transfer does not establish that the provider did not charge.

A batch read-back uses `receipt_only: true`. A missing original remains uncertain and does not create a task. A gateway rate limit stops the batch; recovery no longer retries it automatically. Replan refuses failed legacy shots without admission evidence and failed output transfers. Resume applies to all remaining eligible shots.

## Migration

1. Update the Muse Host and generation gateway together. An older gateway may reject `receipt_only`; do not remove the field and resend the old request as a submission.
2. Inspect the original job, its authorized target and the supplier settlement evidence before deciding whether another confirmed generation is appropriate. A gateway receipt lookup does not refresh a terminal supplier status.
3. Keep the updated Host for batch files it wrote: an older Host can discard the optional failure evidence and may resume failed shots under its earlier rules. Verify a missing receipt leaves the shot uncertain and sends no new provider request.
