---
kind: upgrade-guide
description: "episode_subtitles 的 build 动作默认只用本地转写，查原单或申请新转写须明确指定。"
---

# 选择分集字幕的转写来源

[English](guide.md) | 中文

## 变更

以往脚本调用 `episode_subtitles` 的 `method: "build"` 时，缺少同源转写可能发起新任务。现在默认使用 `transcription: "local"`，缺少结果的镜头会停下。设置等待时间或上传重试预算都不会授权提交。

## 迁移

1. 离线构建保留默认值。按集和镜头核对 `asr_missing` 或 `asr_receipt`，确认缺少转写时没有上传。
2. 查询已有任务时传 `transcription: "inspect"`。受理不明时保留回执，不另发新单。
3. 需要新转写时，在可交互的会话里传 `transcription: "request"`。核对账号、音频与估价再确认。拒绝后上传次数应保持不变。

选片与恢复详见[字幕工具说明](../../../../packages/drama/tool-episode-subtitles/README.zh.md)。
