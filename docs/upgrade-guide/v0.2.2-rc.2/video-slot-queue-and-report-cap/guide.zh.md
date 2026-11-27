---
kind: upgrade-guide
description: "视频检查改为按主机大小配置的公平排队，会回收卡住的槽位；子代理结束时的长报告以缩短形式交给父级，完整文字保存在文件里。"
---

# 视频槽位排队与子代理报告上限

[English](guide.md) | 中文

## 变更

`tool-video-inspect` 为同一插件实例的所有 Session 和视频工具提供一个共享的检查槽位池。`maxConcurrent` 现在默认为 `0`，按主机估算池的大小：CPU 线程数的四分之一，取 2 到 8，不再固定为 2。`slotWaitMs` 现在默认为 `120000`，不再是 `0`，调用方会按到达顺序等待空闲槽位，而不是立即失败。等待结束的调用方收到 `VIDEO_INSPECT_BUSY`，其中包含它在队列中的位置、估计的等待时间、正占用槽位的工具，以及不要改用原始 FFmpeg 抽帧代替本工具的建议；它的位置保留 `slotTicketMs`（默认 `180000`）。持有者在 `slotStaleMs`（默认 `600000`）内没有任何活动，或其 Session 已结束，就失去槽位、被中止并记入日志。Muse 短剧预设读取 `MUSE_VIDEO_SLOTS`，用于按主机设置池的大小。

subagent 服务限制已结束子级的收尾文字，以及子级发给直接父级的消息文字。`maxReportCharacters`（默认 `12000`）和 `reportBudgetCharacters`（默认 `48000`）是新增的 Host 设置。更长的收尾文字会以开头、结尾和一条说明交给父级，说明写明文件 `.muse/subagent-reports/<子级>-<时间>-<编号>.md`，该文件位于父 Session 的工作目录下，保存完整文字。生命周期事件和子级自己的 Session 保留完整输出。此前父级收到的每份收尾文字都是完整的。

## 迁移

1. 要保持原来的视频行为，在 `tool-video-inspect` 配置中设置 `maxConcurrent: 2` 和 `slotWaitMs: 0`。CPU 线程多的主机可以保留新默认值，或把 `MUSE_VIDEO_SLOTS` 设为它应同时运行的 FFmpeg 和 OCR 任务数。
2. 要保持每份子代理报告都完整送达，在 `subagent` 设置中把 `maxReportCharacters` 设为 `0`。否则请告知用户和代理：长报告现在可能是工作目录下 `.muse/subagent-reports/` 里的一个文件，父级可以读取需要的部分。
3. 把 `.muse/subagent-reports/` 加入已经覆盖 `.muse/video-ocr/` 的工作区清理或忽略规则；这些文件以仅所有者可访问的权限创建，且不会被覆盖。
