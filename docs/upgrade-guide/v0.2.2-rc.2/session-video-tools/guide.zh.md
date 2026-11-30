---
kind: upgrade-guide
description: Chat 的视频生成进度卡片原位变为导演台，自定义组合需要工具、资源和会话服务。
---

# 会话视频卡片与组合

[English](guide.md) | 中文

## 变更

会话视频插件需要 `tools`，并注册 `muse_video`，用于清单、版本绑定的制作元数据和所选区间审阅。创作镜头区间是可选字段，旧视频没有绑定也可继续播放。

已生成或已交付的视频在各自的 Chat 卡片中直接显示导演台。提交视频生成任务后，Chat 显示进度。该任务记录可播放结果后，导演台原位取代进度卡片。顶栏的**会话视频**和已记录的选区链接在 Chat 末尾打开清单播放器。`ui-session-video` 条目使用 Chat、资源、Session 和输入框服务。若没有其他插件使用 `sidebarRight` 与 `sidebarRightTabs`，可移除专为该条目添加的这两项依赖。建议链接可携带有界的 `suggestion`，为相同来源、版本和所选区间准备未发送的修改请求。Chat 还需要 `conversation`，才能通过所属输入框报告应用资源导航失败。Muse 内置配置已提供所需服务。

`muse_video` 中原本仅含消息的失败，现在在错误工具结果中带有 `error.info.name` 和 `error.info.code`。缺少 Agent 上下文使用 `ToolContextUnavailableError`（`TOOL_CONTEXT_UNAVAILABLE`）；额外的参数检查使用 `ToolArgsError`（`INVALID_ARGS`）；视频领域失败使用 `SessionVideoError`。原本依赖消息文本区分失败的消费者须改用这些身份。已有错误码保留原名。

## 迁移

1. 对于 `session-video`，在同一 Agent 作用域内挂载工具注册表及其系统提示依赖。绑定和审阅上限见[媒体服务参考](../../../../packages/drama/session-video/README.zh.md)。
2. 对于 `ui-session-video`，保留规范条目 id，并提供其[Client 入口](../../../../packages/client/ui-session-video/src/client/index.ts)声明的服务。媒体与 Client 条目按[视频卡片组合说明](../../../../packages/client/ui-session-video/README.zh.md#use-this-package)挂载。
3. 对于 `ui-chat`，在已有会话组装服务之外，挂载提供 `conversation` 的 `ui-conversation` 插件。详见 [Chat 参考](../../../../packages/client/ui-chat/README.zh.md)。
4. 对于处理 `muse_video` 失败的消费者，按 `error.info.name` 和 `error.info.code` 分流，替代解析消息文本。遵循[工具失败恢复说明](../../../../packages/drama/session-video/README.zh.md#tool-failures)。
5. 确认 Client 条目启用时没有缺失服务警告。确认视频生成任务在 Chat 中显示进度，其结果可播放时原位显示导演台。按一次播放键。打开**选择片段**，查看片段轨道和缩放控件。使用**会话视频**浏览 Chat 末尾的清单。通过已有输入框提交所选范围审阅。将一条建议带入草稿，确认未发送的草稿保留已有文字和精确视频引用。确认失败的工具调用保留结构化身份。

已有 Session 文件代际保持不变，私有来源检查点自动重建。
