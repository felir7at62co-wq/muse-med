# Muse Bot

[English](README.md) | 中文

## 概述

在 Muse 中创建持久化的 Bot 和群聊。每个 Bot 保留自己的会话、工作目录、模型选择和设置。打开设置 → 通用 → 模式，即可在 Bot 工作区和原生 Agent 界面之间切换。

## 使用 Bot

在 Bot 侧栏创建 Bot 或群聊。打开 Bot 的详情可查看其会话和工作、选择模型或调整权限。会话列表包含所选工作区中的普通 Muse 会话。

在设置 → IM 配置账号和聊天绑定。即时通讯插件声明支持外部 Bot 消费者时，可绑定由该插件管理的账号。即时通讯插件管理连接。Muse Bot 管理绑定的聊天和回复。

## 构建与验证

Muse 桌面版从此目录构建固定版本的 Bot 软件包。桌面配置在 `short-drama` 预设上挂载 `bot` 条目，并使用现有的 Muse 账号和工具。[源码清单](MUSE_SOURCE.json)记录 Muse 的本地修改。

在仓库根目录运行 Bot 软件包检查。

```sh
pnpm --dir third_party/plugins/toolchain run test:bot
```
