---
kind: upgrade-guide
description: "剪辑导出响应返回成片的实测时长。"
---

# 剪辑导出时长回执

[English](guide.md) | 中文

## 变更

`muse_cut_export` 和 `POST /api/muse-cut/export` 原先把剪辑计划的 `totalMs` 作为 `durationMs` 返回，现在返回成片探测得到的容器时长。输出帧取整可能使它与计划时间线长度不同。成片的音画时长无法与剪辑对齐时，导出会失败，不会覆盖上一版。

## 迁移

1. 调用方如果用 `durationMs` 表示计划时间线长度，改用已保存剪辑的 `totalMs`；展示成片时长时使用返回的 `durationMs`。
2. 导出剪辑，用 `ffprobe` 读取成片时长，与返回的 `durationMs` 对照，允许毫秒取整误差。
