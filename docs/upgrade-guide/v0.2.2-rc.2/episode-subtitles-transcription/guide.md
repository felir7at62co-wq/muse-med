---
kind: upgrade-guide
description: "The episode_subtitles build action now uses local transcripts unless the caller explicitly asks to inspect receipts or request a new transcription."
---

# Choose how to obtain episode transcripts

English | [中文](guide.zh.md)

## Change

Scripts that called `episode_subtitles` with `method: "build"` could start a transcription when local audio had no matching transcript. The default is now `transcription: "local"`. Missing results stop the affected shots. A wait time or upload retry budget does not authorize a submission.

## Migration

1. Keep the default for offline builds. Check the affected episodes and shots for `asr_missing` or `asr_receipt`. With a missing transcript, confirm that no upload starts.
2. To check a saved request, set `transcription: "inspect"`. Preserve the receipt if acceptance remains uncertain. Do not send a replacement.
3. For a new transcription, set `transcription: "request"` in an interactive session. Review the account, audio and estimate before confirming. Declining must leave the upload count unchanged.

See the [subtitle tool](../../../../packages/drama/tool-episode-subtitles/README.md) for selection and recovery details.
