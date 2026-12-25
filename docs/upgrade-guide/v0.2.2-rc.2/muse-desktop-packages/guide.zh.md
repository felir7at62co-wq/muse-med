---
kind: upgrade-guide
description: "桌面安装包移除已归档的 Bot 和卡片界面，独立云端 Bot 构建需要显式指定目标。"
---

# 桌面和云端 Bot 使用各自的打包清单

[English](guide.md) | 中文

## 变更

桌面版过去随包安装多项界面，启动时再停用。现在安装包不再包含 DS Bot、Deep View、Visualize、技能市场界面、可选视频工作区及其审阅界面。升级时从内置列表移除归档项目，保留已有插件文件、其他自装插件、会话日志和已保存的剪辑。

桌面宿主包也移除了剪辑编辑器资源。独立 Office 配置未指定编辑器且缺少资源时，仅提供原生剪辑工具。显式启用编辑器或指定资源目录后，如果资源不全，会报告 `MUSE_CUT_CARD_UNAVAILABLE`。

Muse 桌面版仅用 Muse（`short-drama-v2`）新建会话。旧 `short-drama` 预设仍可恢复已保存的会话。显式设置 `MUSE_DEFAULT_PRESET=short-drama` 会导致启动停止。桌面宿主包不再包含主会话协调插件、主会话导航、会话活动摘要、短剧资产核对、短剧流程守卫和提示用量守卫。显式挂载这些插件的自定义配置需自行提供对应包。

## 迁移

1. 移除旧的 `MUSE_DEFAULT_PRESET=short-drama` 设置。更新完整的桌面应用。新建一个 Muse 会话，再打开一个已保存的 `short-drama` 会话。确认可打开原生会话工作区、播放已有会话的视频并导出已保存的剪辑。保留配置备份和原会话文件。
2. 构建独立云端 Bot 时，为 `third_party/plugins/build.mjs` 指定 `--target cloud-bot`，向 `prepareDevelopmentProject` 传入 `composition: 'cloud-bot'`。云端和个人站脚本已选择此配置。检查配置中有 Deep View、Visualize、DS Bot，且 DS Bot 排在最后。
3. 独立 Office 编辑器通过 `cardDirectory` 或 `MUSE_CUT_CARD_DIR` 提供可读且非空的 `shot-card.js` 和 `shot-card.css`。确认 `muse_cut_card` 能打开编辑器。仅使用原生剪辑工具时，将 `cardEnabled` 设为 `false`。
