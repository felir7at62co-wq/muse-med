---
kind: upgrade-guide
description: "Edit export responses report the measured output duration."
---

# Edit export duration reports

English | [中文](guide.zh.md)

## Change

`muse_cut_export` and `POST /api/muse-cut/export` returned the cut's planned `totalMs` as `durationMs`. They now return the finished file's probed container duration. Frame rounding can make that value differ from the planned timeline duration. An export whose audio and video durations cannot be reconciled with the cut fails without replacing the previous export.

## Migration

1. If a caller uses `durationMs` as the planned timeline length, use the saved cut's `totalMs` for that purpose. Use the returned `durationMs` to display the finished file's duration.
2. Export a cut and compare `durationMs` with the output file's duration from `ffprobe`; allow for millisecond rounding.
