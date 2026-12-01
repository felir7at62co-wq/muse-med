---
kind: upgrade-guide
description: "Muse 不再连接镜流和剧本工坊，相关工具、侧栏页面和抽屉标签一并删除。"
---

# Muse 删除镜流和剧本工坊

[English](guide.md) | 中文

## 变更

Muse 不再连接镜流和剧本工坊。`jingliu_*`、`muse_billing`、`script_finalize`、`script_library` 和 `workshop_script_editor` 工具，以及右侧栏中的镜流和剧本工坊页面及其登录均已删除。Bot 抽屉不再有「镜流」和「剧本」标签；「资产库」和「数据」保留，数据标签移入 `@deepseek-ai/dsh-client-ui-muse-data` 包，该包同时保留右侧栏的「工作间」标签。Bot 侧栏的额度按钮、「设置 → 余额与费用」中的镜流余额和账本、管理页的「积分」标签以及 `company_credit` 工具已删除；花钱确认门槛保留。`episode_subtitles` 和 `jianying_draft` 只接受 `source: "local"`。生成卡片读取转写进度和各 Bot 的模型用量。账号网关保持不变。

## 迁移

1. 本地项目文件夹、会话历史和已下载的媒体保留在原处。镜流项目和剧本工坊里的剧本留在各自的服务器上；仍需要的内容请在服务停止前从那里导出。
2. 从桌面环境中删除 `MUSE_JINGLIU_ORIGIN`、`MUSE_JINGLIU_MEDIA_HOSTS`、`MUSE_JINGLIU_LOCAL_PREVIEW` 和 `MUSE_SCRIPT_WORKSHOP_ORIGIN`，Muse 不再读取它们。profile 补丁中如仍配置 `jingliu-connection`、`tool-jingliu`、`workshop-connection` 或 `ui-jingliu` 行，这些包已不再随附，请删除这些行。
3. 字幕和剪映草稿按本地项目文件夹生成。要用剧变制作，见[剧变改为可选的制作渠道](../huanchang-video-default/guide.zh.md)。
