---
description: "在本地预览 Muse Console V2 的任务表，并配置飞书排期。"
kind: "reference"
---

# Muse Console V2

[English](README.md) | 中文

## 概要

管理员可以查看和编辑已配置的飞书排期，从当前定稿剧本创建任务，并在已关联的项目中标记或撤销交付。Console V2 也提供自有任务表、剧本库、项目、额度、连接器和资产库。

## 本地预览

使用 Node.js 22.12 或更高版本，在仓库根目录运行以下命令，并打开命令输出的本机地址。

```sh
node services/muse-console-v2/fixtures/feishu-preview.mjs
```

预览使用 12 条示例记录和内存数据库。可以编辑排期字段和创建示例任务，改动保留到预览进程退出。

## 飞书配置

将 `MUSE_CONSOLE_FEISHU_SCHEDULE_CONFIG` 设为私有 JSON 配置文件的绝对路径，文件中填写 `viewUrl`、`appConfigFile` 和 `mapping`。使用确切的飞书表和视图地址，并将受支持的列映射到对应的字段 ID 和类型。使用 systemd 凭据时，排期和应用文件分别命名为 `feishu-schedule.json` 与 `feishu-app.json`，且将 `appConfigFile` 设为 `feishu-app.json`。其他环境使用私有应用 JSON 文件的绝对路径。服务还需要通过 `MUSE_CONSOLE_SEGMENTS_FILE` 指定受众分组配置。

## 测试

在仓库根目录运行本地 HTTP 测试。测试使用模拟飞书 API，覆盖原有控制台导航、管理员和成员权限、日期编辑、从定稿建排期，以及项目交付和撤销。

```sh
node --test services/muse-console-v2/test/feishu-schedule.spec.mjs
```
