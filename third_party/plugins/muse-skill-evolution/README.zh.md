---
title: Muse Skill Evolution
description: 空闲任务复盘、自有 Skill 版本、考后技能提案与有数量限制的产品反馈。
kind: reference
---

# Muse Skill Evolution

[English](README.md) | 中文

Muse 从新完成的工具任务中学习可复用流程。本独立插件沿用 DS Bot 的经验复盘标准，不加载已归档的 Bot 运行时。它生成普通 Markdown Skill，通过原生技能发现服务提供，并保留可查看和回退的提案及版本。同一次无工具权限的复盘也可以向现有 Muse 意见箱提交长度受限的产品建议；产品代码修改和 PR 处理交给后续维护者或 Codex 工作流。开启考后提案后，它还会读取已开卷的考试材料，把对一个可考技能的单处修改投进考试收件箱。

## 学习与所有权

用户发起的主会话回合完成，且工具调用达到 `minToolCalls`、至少一个结果成功时，会保存有长度限制的证据批次。批次保留用户和助手的文字、工具名和结果，以及每个工具输出的前 `toolResultMaxChars` 个字符（绝对路径只留文件名，凭据已脱敏）。纯聊天、委派复盘、失败和取消的回合不参与。排队的回合只等它自己的来源会话空闲满 `idleMs` 就复盘，其他 Bot 在忙既不推迟也不取消它。设 `idleScope: host` 可恢复以前等所有主 Agent 空闲的做法。新的回合先复盘；排队超过 `maxQueueAgeDays` 的回合记为 `expired`，不请求模型。复盘开始前来源会话又开始工作时，回合继续排队；复盘进行中来源会话开始工作时，复盘取消。不扫描已有会话历史；中断或取消的复盘不会自动重复请求模型。

复盘在独立持久化原生会话里进行，不提供任何工具。配置了 `provider`、`model` 及可选的 `reasoningEffort` 时使用这条路线，否则沿用来源回合选择的服务商、模型及思考强度；配置路线可以避开只在来源会话里可用的服务商。请求、响应、用量和来源会话身份均可查。复盘会话登记为所复盘对话的一次性子会话，DSH 通过那个对话的地址读取它，用量统计和会话视图都这样读。它的标题和子会话名都是「技能复查」（考后提案的会话标题是「考后技能提案」），会话列表显示这个名字，不显示会话编号。结果可以是新建、更新或无需改动。回合完成不代表用户验收；复盘要求可复用证据，并排除密钥、个人事实、复制日志及一次性进度。

自动应用仅限新建的 `muse-learned-*` 技能，以及插件已拥有且文件未改动的技能。更新只把当前技能正文里的一处原文从 `old` 换成 `new`，不整篇重写，并且必须匹配复盘时的精确基线。开启考后提案时，对可考技能的更新改投考试收件箱，不进提案列表。现有手动、内置和工作区技能只生成提案。手动修改、重名、只读权限或超出来源会话可写目录时，保留提案且不覆盖文件。不写生成脚本、全局指令或记忆文件。自动应用还要求真实来源会话仍然存在。

## 管理与文件

可以让 Muse 使用 `muse_skill_evolution` 查看已学习技能、提案、版本历史、自动反馈收据或考试技能候选。写入操作使用实际调用会话的权限；应用提案不能接管无关技能。回退从已保存版本写入一个新版本，并检查当前文件哈希，旧版本仍保留。

默认私有状态目录为 `<DSH_HOME>/muse-skill-evolution`，生成文件位于 `<DSH_HOME>/skills/<name>/SKILL.md`。两个位置均可配置为绝对路径。带版本号的索引、不可变版本文件和恢复日志维护文件与索引事务。损坏或未来版本状态会明确报错。记录达到容量限制后拒绝新增并保留已有历史。恢复仅确认已经写入的技能文件；尚未写入文件的中断事务保留为阻塞回执，等待重新授权的应用。Skill 提案和复盘记录留在本地。产品反馈候选及其原始提交请求在发送意见箱请求前保存在同一私有索引中。已有反馈元数据损坏或版本不受支持时明确报错，不会重置提交历史。插件不发布技能，也不修改产品源码。

## 产品反馈

一次复盘可以分别提出 Skill 和一条产品报告，也可以只提出报告。报告包含实际与预期表现、已观察步骤或明确未知、验收检查，以及指向本次复盘实际收到材料的证据索引。报告标明是自动提出、尚未独立复现的候选。无效报告会留下可查看的拒绝结果，合法 Skill 仍可应用。Skill 的操作、名称或文本无效时，会记录技能校验失败，不创建 Skill 提案或写入技能文件；合法报告仍按现有本地保留规则和提交限额处理。JSON 格式损坏或回答不是对象时，整次复盘失败。Skill 失败或意见箱请求失败不会抹掉另一项结果。

插件使用实际来源会话、`includeDiagnostics:false` 和稳定请求编号，调用当前可用的 `museAccount.feedback` 服务。纯文本摘要不主动包含原始对话摘录、复制日志、私人路径或凭据。复盘会要求用中文写标题和摘要各项，摘要的栏目名也是中文；只有 `Origin: Muse automatic idle review` 这一行保留英文，因为管理台意见箱靠它认出自动复盘。现有账号服务负责登录、已知密钥过滤和账号变化检查。服务不可用或原始会话已不存在时，候选保留在本地。反馈是供后续审阅的产品报告，不是代码、部署命令或要求执行修复的指令。 读取既有的英文回执时，按原始正文和请求编号校验。

一次原子本地领取会在保留记录中检查归一化后完全相同的内容、预留按 UTC 日期计算的尝试额度，并在唯一一次 POST 前保存不可变原始请求。证据索引和来源身份不影响内容身份。这可跨会话抑制内容完全相同的重复报告，不能保证识别所有语义相近的改写。与先前待提议、限额、未确认或已提交候选相同的报告不会自动再发，设置变化、下一个 UTC 日期或账号变化也不触发重投。

只有收到确认的意见箱收据才标记为提交成功。收据保留意见编号、修订号和服务端是否确认重复保护；旧服务端缺少确认时显示保护不可用。响应丢失、账号变化或提交中断保持未确认，均不自动重试。意见箱请求开始后，账号服务撤销和插件关闭会等待其在限定时间内完成，并保存实际收据或未确认结果。报告保存不代表 Codex 已创建 PR，也不代表修复已合并或发布。

`muse_skill_evolution` 的 `action:feedback` 可列出保留的候选、校验拒绝和收据，不包含来源材料摘录。该工具不提供重试操作。

## 考后提案

设 `afterExam.enabled:true`，并给出绝对路径 `afterExam.root`、`afterExam.skillsFile` 和 `afterExam.dropBox`，已开卷的考试材料就能用来改进可考技能。插件每隔 `afterExam.scanMs`（默认五分钟）读取 `root` 下一层的文件夹。文件夹里有 `索引.md`，且 `复盘.md` 的 frontmatter 带有 `afterExam.doneMarker`（默认 `status: done`）时才算就绪。就绪文件夹只读 `复盘.md`、`索引.md`、`对照/` 里的 Markdown 页面，以及各子文件夹的 `对照.md` 和分页的 `对照-*.md`。从不读 `原稿/` 或 `稿/`，不跟随任何符号链接，超过 `fileMaxBytes` 的文件跳过。同一份 `复盘.md` 内容只复盘一次，复盘改动后会重新排队。考后复盘排在普通回合之前，不等任何 Bot 空闲，其他 Bot 的活动也不会取消它。

`skillsFile` 里的可考清单（`{version:1, skills:[{name, path, retired}]}`）列出每个技能和存放其当前正文的文件。一次无工具、只走一步的复盘先拿到所有清单技能的完整正文、已退役的改动和已经提过的候选，再按顺序拿材料页面，直到 `afterExam.inputMaxChars`。放不下的那一页会截短，后面的页面在保存的输入里记为省略。请求前，完整输入保存在 `<home>/inputs/` 下。路线依次取 `afterExam.provider` 和 `afterExam.model`、复盘路线、Host 默认模型。没有路线或清单读不到时，文件夹留到下次扫描，`status` 会写明原因。

回答只能是不改，或替换一个清单技能里恰好一处原文。以下改动会被拒绝：原文找不到或出现不止一次、改后与原文相同、提到该文件夹 `索引.md` frontmatter 里列出的剧名、剧壳或作品编号（数字编号按整数比对）、超过长度上限、与已退役或已提过的改动重复。通过的改动先写成临时 `.tmp-` 文件，再改名为 `dropBox` 里的 `skill-<UTC 时间>-<随机串>.json`。字段为 `version:1`、`kind:"skill-candidate"`、`skill`、`base_sha256`（技能文件原始字节的 SHA-256）、`old`、`new`、`why`、`expect`、`evidence`（读过的页面）、`by`、`review` 和 `created_at`。同一改动不会投递两次。普通回合复盘对清单技能提出的更新也投到这个收件箱，`evidence` 为空，不进提案列表。

是否采用由考试台决定。`receiptBox`（默认是 `dropBox` 旁边的 `.exam-drop-done`）里出现同名回执时，候选标为 `accepted` 或 `rejected`；写入失败的候选在下次扫描时重试。`muse_skill_evolution` 的 `action:candidates` 列出保留的候选和回执。插件自己从不修改可考技能。

## 配置与模型用量

包内补丁在 Host 中激活插件。`enabled`、`autoApplyOwned` 和 `autoSubmitFeedback` 默认均为 `true`。设 `enabled:false` 可停止收集新复盘、发起新意见箱提交和写入技能；设 `autoApplyOwned:false` 则保留 Skill 提案供显式应用。设 `autoSubmitFeedback:false` 会将产品候选保留在本地。`maxFeedbackPerDay:4` 按 UTC 日期限制意见箱提交尝试数，零表示不提交。被禁用或限额的候选保留后不会自动补发。`home`、`skillsRoot` 可覆盖私有目录。

默认值为 `idleMs:600000`、`idleScope:source`、`maxQueueAgeDays:7`、`minToolCalls:3`、`inputMaxChars:24000`、`outputMaxTokens:4096`、`requestTimeoutMs:120000`、`maxSkills:20`、`maxRuns:1000`、`maxProposals:200`、`maxVersions:1000`、`descriptionMaxChars:300`、`catalogDescriptionMaxChars:160`、`contentMaxChars:8000`、`toolOutputMaxChars:24000`、`toolResultMaxChars:400`。同时设 `provider` 和 `model`（可加 `reasoningEffort`），所有回合都走这一条复盘路线。`queueOrder` 默认 `newest`，也可设为 `oldest`，先复盘排得最久的回合。`maxIdleWaitMs` 默认 `0`，回合排多久都等它的 Bot 空闲；设了以后，排满这么久的回合在 Bot 工作时也会复盘，复盘进行中该 Bot 变更状态也不会取消它。`afterExam` 默认关闭，其上限默认为 `scanMs:300000`、`inputMaxChars:80000`、`fileMaxBytes:262144`、`changeMaxChars:2000`、`whyMaxChars:300`、`expectMaxChars:120`。激活时校验配置；仍写着已去掉的 `maxReviewsPerDay` 会让激活失败，迁移方法见 `docs/upgrade-guide/v0.2.2-rc.2/skill-evolution-review-limit`。每个 UTC 日开始的复盘数显示在 `status` 的 `reviewsToday` 里，不设上限。模型复盘计入所选服务商正常用量，可能产生相应费用。设 `enabled:false` 可停止复盘请求。启动时和任何 Bot 状态变化时都会检查队列；除考后扫描外，不设轮询任务。

## Model Experience

管理工具通过正常记录的执行路径返回本地状态、提案和版本回执。复盘模型接收有长度限制且已脱敏的任务证据，然后依次获得放得下的全部技能名、截短到 `catalogDescriptionMaxChars` 的摘要和完整正文。复盘请求记录目录覆盖范围及范围外的技能名数量。新建技能要求技能名目录完整；更新所列技能要求提供完整正文，且只改其中一处。复盘会话记录模型可见的输入和输出。下一次任务可用 `skill` 加载已保存的技能。

模型仍可能提出不合适的流程或错误的产品报告。版本和所有权检查保护文件，不能证明经验内容的语义质量。无密钥场景验证执行、日志、权限、发现及回退，不证明真实服务商的创作质量。

## 开发

在已构建且 Host 依赖匹配的仓库中，运行 `pnpm --dir third_party/plugins/muse-skill-evolution test` 执行针对性检查，运行 `pnpm --dir third_party/plugins/muse-skill-evolution run package -- --out /absolute/output` 生成归档。打包使用私有临时目录，包含源码哈希、精确 Host 身份、Apache 署名和保留的 Bot 修订号，不读取真实 Muse 用户目录。
