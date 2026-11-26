---
kind: upgrade-guide
description: "Muse Desktop 在 Desktop profile 中启用内置 Bot 工作区及其设置界面。"
---

# Muse 打开 Bot 工作区

[English](guide.md) | 中文

## 变更

Desktop profile 内置 `ds-bot`，并以 `bot` 为条目 ID 加载。全新 profile 默认打开 Bot 工作区。经典 Agent 模式提供原生工作区和既有会话历史。Bot 会话使用现有的 `short-drama` 预设。内置插件随 Muse 应用更新。

## 迁移

1. 升级前保留应用主目录中的会话文件与 Bot 目录。工作区从 `$DSH_HOME/bot` 读取 Bot 状态。原有的 `$DSH_HOME/muse-bot` 归档可继续保留。
2. 如果 Desktop profile 中有旧的自定义 Bot 条目，查看 `$DSH_HOME/profiles/desktop/cordis.patch.yml` 的备份，将需要的设置应用到内置 `bot` 条目。只启用一个 Bot 条目。
3. 打开 Muse，确认 Bot 侧栏出现。需要打开旧的普通会话时，在“设置 → 通用”中切换到经典 Agent 模式，再从工作区历史选择会话。
