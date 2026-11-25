---
kind: package-reference
description: "在 Muse 会话中查找并调用镜流影视制作工作流。"
---

# @deepseek-ai/dsh-tool-jingliu

[English](README.md) | 中文

## 概述

用 `jingliu_projects` 搜索并确认制片项目。`jingliu_studio` 可回读分集、导入素材、列出和编辑字幕文字。`episode_subtitles` 设置字幕时间。`jingliu_image` 默认使用 GPT Image 2。通过 `jingliu_workflows` 和 `jingliu_run` 查找并运行工作流。Muse 写好并锁定已审校的提示词后提交镜头。剪映导出将可编辑轨道与经核验的媒体放入本机草稿目录，并返回路径。

请求使用当前账号的[镜流连接](../jingliu-connection/README.zh.md)。

`muse_billing` 查询当前用户的镜流积分余额，可同时读取最近十条积分流水。流水金额带正负号，记录预扣和结算调整等余额变动。

## 目录

- [运行工作流](#running-a-workflow)
- [模型体验](#model-experience)
- [已知限制与待办](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="running-a-workflow"></a>
## 运行工作流

每次调用都会读取当前目录。项目操作优先使用本会话确认的项目。尚未关联时可以按用户要求给出具体项目编号。服务声明为修改、生成或计费的操作会请求一次确认，计费操作展示服务端报价。宿主有花钱规则时（Muse 的主人门槛），低于主人门槛的付费提交不弹卡直接执行，达到门槛的在任何审批策略下都在主人的卡片上询问；价格取工作本身的价（`cost_fen`，管理员或闸门关着时镜流也照报）或报价，0 只有在镜流标明 `priced` 时才算价格，报不出价或没标明的 0 按大额处理，覆盖 `jingliu_run`、`jingliu_image` 和 `jingliu_narration`。没有花钱规则时，付费操作走普通审批。服务要求额外确认不可逆修改时，Muse 展示原服务器的具体原因，获准后以原调用编号提交。桌面工具网关收到的调用编号来自发起会话与工具调用，异步任务返回的任务 ID 可用于查看进度或等待完成。

`jingliu_media` 在会话工作区和镜流之间传递文件。`download` 把 `/fw/media/...` 存储地址放到 `<工作区>/jingliu/<项目>/<目录>/<文件名>`，每个文件只下载一次，供 `jianying_draft` 等本机工具使用；只有桌面 Host 保存本机文件，其他环境下该操作以 `JINGLIU_MEDIA_LOCAL_DISABLED` 失败。`upload` 在用户确认后上传一个本机图片、音频或视频文件，返回 `/fw/media/uploads/...` 地址，供需要上传素材的工作流参数使用。导出剪映时，素材下载到同一项目文件夹，再链接或复制进草稿，同一制片的各集复用已下载的镜头。没有本机媒体的 Host（例如 Web Host）不安装草稿，直接返回镜流的导出结果。

`jingliu_narration` 支持解说剧·角色开口流程，包括读取状态和核对报告、切换项目可用模型、拆台词、出片或单镜重做、接受单句差异和导出剪映草稿。拆解与出片使用服务端报价。Muse 在自身私有目录记录任务提交，同一调用重新执行时可取回已确认的任务编号。提交中断时，应先核对项目里的任务。

其他 Host 工具使用 `@deepseek-ai/dsh-tool-jingliu/library`。`plannedDrafts` 按 `POST /projects/{pid}/jianying/plan` 安装批量剪映草稿，每次请求最多十集：已存字幕过期、缺失或未核验的集被拒绝并列出镜号，调用方为选择保留老数据的用户设了 `keepLegacy` 时接受未核验的集；每个素材只下载一次到 `<工作区>/jingliu/<项目>`，再链接进各份草稿，封面用调用方的 FFmpeg 抽取，草稿以重命名方式装入。草稿指纹由账号、项目、集号和计划的 `draft_sha256` 组成，所以重复调用返回已装好的草稿，计划变化时在旁边装一份新的；没有这条路由的服务器使所有集报 `jingliu_outdated`。`submitOnce` 是解说剧与生图工具使用的只提交一次的任务提交。`jingliu_run export_jianying` 仍安装镜流的 zip 草稿包。

<a id="model-experience"></a>
## 模型体验

### 查找和运行工作流

#### 模型看到什么

模型使用 `jingliu_projects` 确认项目，使用 `jingliu_studio` 审校素材和字幕，通过 `jingliu_image` 生图，通过 `jingliu_media` 下载或上传文件。发现工具分页返回简要说明，或返回一个工作流的完整参数定义。执行工具按此定义校验业务参数，连同工作流名称和项目编号返回服务器结果。解说剧工作流使用同一账号和项目编号。

#### Token 影响

仅所选工作流的参数与结果进入会话。工具目录按页读取，不向系统提示写入完整目录。`jingliu_media` 增加一个工具定义，结果只列出存储地址、本机路径、大小和媒体类型。

#### KV 缓存影响

服务端更新目录不会改变这些工具的定义。目录查询结果记录在发起会话中。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与待办

- 需要已开放桌面工具网关的镜流服务和可登录的账号。生成任务在项目服务器运行；媒体保存在其对象存储中，工具或界面需要时再下载到本机。
- 解说剧任务接口可对运行中的任务去重，但没有可持久重放的请求标识。提交后丢失响应时，实际支出可能尚无法确定。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护备注</summary>

无。

</details>
