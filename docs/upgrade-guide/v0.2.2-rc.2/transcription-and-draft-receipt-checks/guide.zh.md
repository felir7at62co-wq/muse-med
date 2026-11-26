---
kind: upgrade-guide
description: "批量转写遇到无法证明来源的旧收据时停下，本机剪映草稿拒绝剧本输入已变的字幕。"
---

# 转写和草稿调用拒绝无法证明的输入

[English](guide.md) | 中文

## 变更

批量 `audio_transcribe` `start` 遇到只有同用途已结束、却没有源文件摘要的旧收据的文件时，以 `{input, error}` 停下，不再新建计费版本。

`jianying_draft` 遇到本机某集的 SRT 所依据的台词、人名、待核选择或字幕规则已经变化时拒绝该集：在 `refused` 里列为 `subtitles_stale`，并带 `changed_inputs`。

校验这些工具结果或回放已录制批次的调用方受影响。

## 迁移

1. 批次在旧收据处停下时，用 `status` 读取该收据，或对这个文件单独 start，重新转写当前字节（会计费）。
2. 某集以 `changed_inputs` 被拒时，先对它重新调用 `episode_subtitles` `build`，再重复 `jianying_draft` 调用。
3. 重复调用确认：批次越过该文件继续，该集不再出现在 `refused` 中。
