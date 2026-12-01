---
kind: upgrade-guide
description: "Batch transcription stops at an unproven legacy receipt, and local Jianying drafts refuse subtitles whose script inputs changed."
---

# Transcription and draft calls refuse unproven inputs

English | [中文](guide.zh.md)

## Change

A batch `audio_transcribe` `start` stops with `{input, error}` at a file whose only ended same-purpose receipt has no source digest, instead of starting a new billable version.

`jianying_draft` refuses a local episode whose SRT was written from script lines, names, review decisions or subtitle rules that have changed since: the episode is listed under `refused` as `subtitles_stale` with `changed_inputs`.

Callers that validate these tool results or replay recorded batches are affected.

## Migration

1. For a batch that stops on a legacy receipt, read that receipt with `status`, or start that file alone to transcribe the current bytes again (charged).
2. For an episode refused with `changed_inputs`, run `episode_subtitles` `build` for it again, then repeat the `jianying_draft` call.
3. Confirm by repeating the call: the batch continues past the file, and the episode no longer appears under `refused`.
