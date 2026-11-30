---
kind: upgrade-guide
description: "Muse 桌面使用 Bot 工作台进行制作，通过侧栏搜索打开普通会话的历史记录。"
---

# Muse 桌面 Bot 工作台

[English](guide.md) | 中文

## 变更

Muse 桌面打开原生 Bot 工作台进行制作。内置 `ds-bot` 包提供 profile 的 `bot` 条目，制作 Bot 使用 `short-drama` 预设和剧变工具。通过侧栏搜索中的「历史会话」可打开普通会话。内置 Bot 工作台将状态存放在 `$DSH_HOME/bot`。已保存的会话和旧版 `$DSH_HOME/muse-bot` 目录仍在原处。

## 迁移

1. 保留原应用数据目录、会话日志、两个 Bot 目录和 profile 备份。工作台读取 `$DSH_HOME/bot` 中的状态，旧版 Bot 状态保留在自己的目录。
2. 使用内置的 `bot` 条目。桌面 profile 补丁中的重复自定义 Bot 条目可移除或保持停用。已退役的 `muse-bot` 标识仍停用。
3. 如果启动提示保留的 Desktop profile 内存在单独安装的 `ds-bot`，退出 Muse 并备份 `$DSH_HOME/profiles/desktop/package.json`。仅将 `profiles/desktop/node_modules/ds-bot` 移到 `node_modules` 之外的私密备份处，并移除旧的 `dependencies.ds-bot` 条目（如果存在）。保留 `dsh.profile.bundles` 列表和 Bot 状态目录。
4. 打开 Muse，确认能看到 Muse Bot。打开侧栏的「搜索」，选择「历史会话」，打开一条未归档的普通会话。需要缩小范围时，可输入部分标题。发出制作请求前，在「设置 → 连接器」查看剧变连接状态。
