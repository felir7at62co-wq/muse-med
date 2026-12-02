# Muse Bot

[English](README.md) | 中文

Muse Bot 是 Muse 对 [DS Bot](https://github.com/Fei2411/DS-Bot) 的集成，提供团队侧栏、长期 Bot 会话、群聊与 Bot 设置。[源码清单](../sources.json)记录上游来源和许可证。

## Desktop use

点击「新建制作会话」并输入名称，即可开始一条独立的 Bot 制作会话。侧栏显示 Muse 主 Bot、其他 Bot 和群聊，点击相应条目即可继续对话。

打开侧栏的「搜索」，选择「历史会话」即可浏览最近未归档的普通会话。输入部分标题可以缩小范围。选择一条会话即可继续对话。通过省略号菜单新建自定义 Bot、群聊或分组。Bot 详情显示当前与历史会话、权限和工作目录。点击 Bot 详情顶部的「文件树」可以浏览项目文件。群设置管理成员、回复顺序和共享工作目录。

在网页端，通过「设置 → 通用 → 经典 Agent 模式」可切换到普通会话界面，点击该界面侧栏的「返回 Muse」即可切回 Bot 模式。切换时正在运行的工作留在原会话。同一个 Host 的桌面端和构建后的网页端使用相同的 Bot 与会话存储。

## Jubian production

通过「设置 → 连接器 → 剧变」配置连接。剧变模型可用时，可以在对话输入框或 Bot 详情里选择当前会话的视频模型。短剧预设使用剧变处理项目、剧本、资产、视频生成和审阅。付费操作沿用已有的权限与确认提示。

## Use dsh-im for IM

[原生 IM 集成](../README.zh.md#muse-remote-desktop-and-feishu)负责平台账号、凭据迁移和消息授权。通过「设置 → 高级设置 → IM」选择已有 IM 账号并关联一个 Bot。该账号之后接收的消息会发送给关联的 Bot。未关联账号继续使用原生 IM 界面。已有飞书权限和聊天绑定沿用对应的账号设置。

## Data and backups

DS Bot 将团队成员、会话对应的 Bot 身份与记忆保存在当前 Harness 主目录的 `bot/` 下。消息内容保存在会话存储。旧版 Muse 的 Bot 状态位于 `muse-bot/`，仍可用于归档恢复。要同时备份 Bot 状态和会话历史，请在 Host 停止后备份 Harness 主目录。

持有团队写锁的 Host 才能修改数据。另一个实例读取同一团队时为只读。独立测试使用各自的 Harness 主目录。

## Source and packaging

[组合补丁](cordis.patch.yml)使用配置 ID `bot` 注册 `ds-bot`，采用 `short-drama` 预设。Muse 提供产品更新、账号接入和模型线路。打包会重建浏览器与 Office 入口，保留上游的手机连接产物，并移除上游的网页搜索插件与独立诊断命令。

运行 `npm run --prefix third_party/plugins/ds-bot build` 可重新生成保留的浏览器和 Office 入口。运行 `pnpm --dir third_party/plugins/toolchain run test:bot` 可核验 Host 组合和归档包内容。[上游开发文档](https://github.com/Fei2411/DS-Bot/tree/5e9b7da8882da3b68d8a0624342708c2150a9156/ds-bot)涵盖独立项目。

## License

[Apache-2.0](LICENSE)。[Muse 源码记录](MUSE_SOURCE.json)和[声明](NOTICE)记录归属与本地适配。
