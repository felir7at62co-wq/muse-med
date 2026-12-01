---
kind: upgrade-guide
description: "Video inspection waits in a fair queue sized by the host, frees stalled slots, and a finished sub-agent's long report reaches its parent shortened with the whole text saved in a file."
---

# Video slot queue and sub-agent report bound

English | [中文](guide.zh.md)

## Change

`tool-video-inspect` gives every Session and video tool of one plugin instance a shared pool of inspection slots. `maxConcurrent` now defaults to `0`, which sizes the pool by the host: a quarter of its CPU threads, from 2 to 8, instead of a fixed 2. `slotWaitMs` now defaults to `120000` instead of `0`, so a caller waits in arrival order for a free slot instead of failing at once. A caller whose wait ends receives `VIDEO_INSPECT_BUSY` with its place in the queue, the estimated wait, the tools holding slots and the advice not to replace the tool with raw FFmpeg frames; its place is kept for `slotTicketMs` (default `180000`). A holder that reports no activity for `slotStaleMs` (default `600000`) or whose Session ended loses its slot, is aborted and is logged. The Muse short-drama presets read `MUSE_VIDEO_SLOTS` to set the pool per host.

The subagent service bounds the closing text of a finished child and the text of a message a child sends to its direct parent. `maxReportCharacters` (default `12000`) and `reportBudgetCharacters` (default `48000`) are new host settings. A longer closing text reaches the parent as its start, its end and a note naming the file `.muse/subagent-reports/<child>-<time>-<id>.md` under the parent Session's working directory, which holds the whole text. Lifecycle events and the child's own Session keep the complete output. Before this change the parent received every closing text whole.

## Migration

1. To keep the previous video behavior, set `maxConcurrent: 2` and `slotWaitMs: 0` in the `tool-video-inspect` configuration. On a host with many CPU threads, keep the new default or set `MUSE_VIDEO_SLOTS` to the number of FFmpeg and OCR jobs it should run at once.
2. To keep delivering every sub-agent report whole, set `maxReportCharacters` to `0` in the `subagent` settings. Otherwise tell users and agents that a long report may now be a file under `.muse/subagent-reports/` in the working directory and that the parent can read the part it needs.
3. Add `.muse/subagent-reports/` to workspace cleanup or ignore rules that already cover `.muse/video-ocr/`; the files are created with owner-only permissions and are never overwritten.
