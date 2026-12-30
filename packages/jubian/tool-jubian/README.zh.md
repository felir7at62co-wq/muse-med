---
description: "Muse 桌面版通过剧变官方 MCP 核对原单、确认项目修改和生成费用、取回视频。直连工具仅适用于独立部署。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-tool-jubian

[English](README.md) | 中文

桌面版的剧变入口见[官方 MCP Key](#official-jubian-mcp)。下文的直连模型、费用和写入仅适用于独立的直连部署。

模型目录支持 task_type 1（视频）、2（生图）、10（去字幕）和20（转高清）。单张及批量生图可用目录中的 `image_model_id`、`image_platform_id`、`image_resolution` 与可选的精确规格 `image_spec_id`，显式模型选择不继承其他模型的部署固定行。转高清接受 model_id、platform_id 与 resolution；省略模型时以 1080p 使用 MediaKit，SeedVR2 或其他实时模型须显式指定。新增去字幕模型接受实时 model_id 及显式 erase_mode（automatic 或 region）。这些选择保留预算、身份与幂等检查；目录可用及请求准备成功不代表实际付费生成成功。

每次新转高清都读取 task_type 20 实时目录，请求与预算预留绑定同一模型、平台和计价行。单位为 `元/条` 的正数 `unitPrice` 生成向上取整到分的人民币预留。MediaKit 所列的 `元/分钟(1系数)` 以价格乘以所选规格的系数，再乘以源片开始计费的每一分钟。`AI_MEDIA_KIT / enhance-video-generative` 的 720p 或 1080p 子规格可直接提供 30 fps 每分钟单价。Muse 根据实时基准价和[官方分辨率系数](https://docs.volcengine.com/docs/intelligent-processing/video-tool-billing?lang=zh)核对此价格。由于提交请求未指定输出帧率，预算按最高支持帧率档预留。缺少价格、单位不受支持或系数无法读取时，仍须有既有的操作者批准估算；预算拒绝会分别报告 `price_missing`、`unit_unsupported` 或 `coefficient_unreadable`，让缺失的计价依据可见。无效价格或无法读取目录时停止提交。已有记录的键不会重复读取目录或发送付费请求。

Muse 自有批量制作通过导出的 `productionRows`、`readProductionLibrary`、`productionCard` 和 `publishProductionCard` 复用原生免费写入；模型入口由[镜头脚本工具](../../drama/tool-shot-script/README.zh.md#muse-batch-production)负责。绑定素材前和最终回读时均核对卡名与排序，新卡用计划排序，编辑原卡沿用原排序。可读的旧卡片可以缺少集号或排序元数据，版本摘要保留其未设置状态，不修改原卡。仅当提示词已无图片标记时，图片选择才可显式为空；这只清除卡片引用，保留音频，不删除父资产。

## 概述

桌面版使用 `jubian_official` 核对项目与原单、确认修改和生成费用、取回视频。独立直连部署提供十二个核心工具，普通会话另有项目私有人物图授权工具。直连支持目录和剧本查询、授权认领、资产与分镜、组织查询、上传、图片和视频生成、去字幕、转高清、下载与后台作业。直连读取免费。付费提交和明确带键的写入按调用方提供的幂等键记录意图和结算。重放同一个键可以重新读取对账，不会重复写入。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

### 上传剧本与创建项目

`jubian_manuscript` 读取当前登记选项和稿件身份，原样上传本地 DOC/DOCX/UTF-8 TXT 对象，登记 Word 剧本与原文文件，并通过 `start_produce` 创建绑定稿件的手动项目。登记要两份 Word：剧本稿和单独的原文；原创稿也要用户另交一份原文 Word，剧本稿不能顶替原文。`jubian_project` 创建或读取手动项目，并查询原操作回执。版权、原文文件、团队和项目设置须明确提供；迭代、重写、剧本重做类登记还要写明来源剧本名和来源平台，采买改编只能在剧变工作台登记。上传、登记和项目创建分别报告；项目回读须核对精确 ID 和稿件绑定。本次调用发出的登记会被回读：在同名的可绑定稿件中按两份 Word 的 objectKey 找到新稿件（查找范围受 `projectSharePageSize` 和 `projectSharePageLimit` 限制），逐项比对发送的字段，剧变存成空值的（`lost_fields`）或存成别的值的（`changed_fields`）都在结果和提示里点名；原 key 回放不发请求。`start_produce` 本身已经创建项目，同一请求不要再调用 `create`。这些操作不会启动 AI 解析或视频生成。

内容项目创建前检查平台是否已有同稿件、同工作台的关联。在同一账本内，两个创建入口共用持久关联锁：已有提交会阻止不同 key 再建，即使原结果未知。此保护不协调不同账本目录或电脑。

每次上传、登记和创建均使用稳定的 `idempotency_key` 与持久业务回执。结果未知时保留原 key，通过 `jubian_project operation` 查询；回放不会重复提交原写入。上传回放标识原文件哈希，不表示后续本地修订也已上传。`documentUploadMaxBytes` 默认将本地文档读取限制为 33554432 字节。`documentUploadTimeoutMs` 默认将目标发现与传输限制为 120000 毫秒；停止工具会取消网络请求，并保留已提交但结果未知的上传供对账。对象上传支持 TXT，但稿件登记接受 Word。[项目上传 Skill](../../drama/skills/skills/jubian-project-upload/SKILL.md) 说明账号与文件流程。

<a id="share-an-existing-project"></a>
### 分享已有项目

`jubian_project share_targets` 读取可选用户与部门，姓名不能代替精确接收人 ID。`shares` 读取提供方可见的项目分享记录。`share_preview` 冻结选定项目、操作者、接收人、当前分享与请求。用户确认具体接收人与目标后，`share_apply` 要求原预览 ID、指纹、`confirm: true` 和稳定的 `idempotency_key`。账号、目录身份或分享基线改变时停止提交。一次请求链固定凭证快照，不在预览或结果中保存 token。

分享目标 1 是漫剧视频、2 是无限画布，不代表只读或编辑权限。工具不创建公开链接。已有接收人类型混合、其他目标、无法读取的记录和不完整清单会阻止提交。请求受理和回读核实分别报告：只有看到指定接收人及保留的可见记录时，才报告已核实。结果未知保留原 key 供 `operation` 查询，并阻止对该未解决项目操作换本地 key 再发。

提供方可见清单不是全局访问权限审计。本地锁不协调其他电脑，提供方未提供条件写入保证。离线夹具验证已观察到的官方前端请求；真实账号分享、不可见授权的保留与接收人访问仍须在目标账号实际验证。工具不删除已有分享，不自动重试提交。

`projectSharePageSize`（100，范围 1–1000）和 `projectSharePageLimit`（20，范围 1–100）限制单次项目、分享或同名稿件清单扫描。`projectShareMaxDirectoryItems`（10000，范围 1–100000）限制接收人解析，`projectShareMaxPreviewBytes`（2097152，范围 1024–33554432）限制冻结预览，`projectShareMaxResultChars`（24000，范围 2048–1000000）限制查询结果。达到限制不能形成可安全提交的基线。

在需要读取或改变剧变制作的任意 preset 里挂载这一行，然后把任务交给模型；工具会在描述中说明各自的副作用。

### 何时选择

当 agent 需要查询或认领当前账号剧本池里的本、按名字查剧本、整理资产、上传参考图、保存主体选择、准备和提交视频、确认出演、生成图片、擦除字幕、转高清或下载提供方媒体时，选择本包。凭证能解析的地方都可以挂载它；会话不接触剧变时不要挂载，因为这些 schema 在挂载期间始终对模型可见。

<a id="extract-or-reuse-existing-video"></a>
### 提取或复用已有视频

补下载时按分集的原分镜卡 ID 清点已有来源。已知合并任务 ID 时，翻页展开子结果，并用供应商给出的 `storyboard_id` 核对归属。子结果缺少分镜卡 ID 时，先通过原卡的来源核实，再放入对应的交付位置。

提取声线或复用成片前，用 `jubian_video sources` 提供精确 `script_id` 与原 `storyboard_id` 查询已有媒体。它只读核对卡片、任务及子结果身份，在配置范围内翻页读取历史，返回成功视频 URL 和原任务／结果 ID，不要求与当前模型或分辨率一致。原卡已关联的任务即使未出现在完整项目列表中，也会继续核对；两份历史不一致时，查询覆盖标记为不完整。 同一任务的卡片归属冲突时也标记覆盖不完整，来源卡片只能由独立任务详情及子结果证据确认。`available` 表示存在已核实媒体，`pending` 表示原任务或子任务仍在运行，`none_found` 表示完整查询后未找到成功媒体，`unknown` 保留查询不完整或无法读取的状态。这些结论不授权生成，也不证明实际说话人或视频内容合格。

`jubian_video` 的 `method: tasks` 默认查询全部任务类型。可传入正整数 `task_type` 筛选；`task_type: 1` 保留生成任务筛选。`tasks.scope` 标明 `script_id` 和选定类型，其中 `task_type: null` 表示未发送类型筛选。某类型的空页不代表项目没有任务。即使项目列表为空，也应使用 `method: task` 与原 `task_id` 单独回读已知任务。缺少记录或查询来源都不授权收费生成。

`tasks` 与 `subtasks` 实际传递 `page_num`、`page_size`，并返回查询时间、返回数量、`total_verified`、`complete`、`has_more` 与 `next_page`。`total_verified` 只表示提供方返回了本次查询的有效数值总数。`complete` 只描述相应查询范围内的本次响应；读到末页不代表前页已查。对于 `tasks`，只有未按类型筛选且本次响应包含提供方报告的完整项目列表时，`project_complete` 才可能为 true；它不证明提供方保留了全部历史任务。部分查询未返回某条记录，不证明该卡从未生成。`prepare_video` 同时返回提示性 `existing_video_sources`，这些观测不写进冻结预览，也不改变生成指纹。历史查询失败时，准备仍可完成，来源覆盖标记为未知。

来源查询使用 `videoSourcePageSize`（100）、`videoSourcePageLimit`（20）、`videoSourceTaskLimit`（50）、`videoSourceResultLimit`（20），四项范围均为 1–100；`videoSourceMaxResultChars` 默认将完整结果限制为 12000 个 JSON 字符，范围 2048–1000000。达到限制时保留能容纳的已核实记录，删除整行而不截断 URL，并明确覆盖不完整。来源查询或缺少声线样本不会发起付费请求。新用户消息不再自动追加提取或复用提示；历史提示仍作为已保存的普通上下文保留。

`jubian_video episode_downloads` 只读地把一集和本地下载对账：读完项目全部分镜卡分页，按给定的远端 `episode_id` 选出本集卡，逐卡按上文查询来源，再扫描绝对路径 `download_dir`（含子文件夹，不跟随链接）里 `jubian_media download resume=true` 留下的回执。只有回执的 `source_sha256` 等于该卡某个已核实来源 URL 的 SHA-256，文件才归这张卡；文件名不参与归属和计数。每张卡标为 `downloaded`、`changed`（只有文件已丢失或被改过的回执）、`not_downloaded`、`no_source`（完整查询未找到来源）或 `unknown`（来源或回执覆盖不全，无法确认是否缺下载）。每个文件写出回执对上的已核实结果（`task_id`、`subtask_id`，以及原始生成结果 `first_result_id`）和 `version`：回执的 URL 是这条结果现在的文件时为 `current`，是后来转高清或去字幕替换掉的旧文件时为 `earlier`。每张卡和每个来源用 `current_downloaded` 说明有没有已核实的现在的文件，汇总里的 `earlier_only` 列出只下到旧文件的卡；`version` 不说明卡上选用了哪一条结果。结果还列出本集没有卡认领的回执，以及名字和所属卡对不上、但仍按回执归属的文件。`episodeDownloadCardLimit`（100，1–500）、`episodeDownloadScanEntryLimit`（5000，1–100000）和 `episodeDownloadScanDepth`（4，0–16）限制工作量；达到限制或来源查询不完整时 `complete: false`，不能据此判定缺片。

部署可以启用 `historicalVideoSourceVerification`，为制作会话记录剧变原片来源凭据。在同一个普通会话中，用原生 `jubian_video sources` 完整查询制作卡片，再用原生 `jubian_media download`（`resume: true`）把核实的原片下载到项目。Host 核对实际原始结果、原生下载回执和当前文件字节。原会话复用本地文件时可以沿用已核实的下载凭据。新会话需要建立自己的凭据。内容仍需审核。

正式的托管人物引用 `character_reference` 只用于 `image_generate`。为兼容自动填充可选字段的调用方，`image_generate`、`task`、`tasks`、`subtasks`、`sources` 和 `unresolved` 会忽略五项身份字符串均为空（或省略 `managed_reference_id`）、`authorization_version` 为 `0` 或 `1` 的占位对象；这时 `image_generate` 按不用人物库参考图的普通出图处理，不做授权校验；只允许托管生图的隔离 QA Host 会拒绝这种调用。上述只读方法收到其他引用时，会在访问剧变前拒绝调用。`image_generate` 收到只填了部分身份字段的引用时，在任何授权校验之前拒绝，并写出哪几个字段是空的。

查找已有转高清或去字幕任务时，将原视频结果 ID 传给 `parent_result_id`，并分别指定 `task_type=20` 或 `task_type=10`。查询从第 1 页开始，只返回已读页面中的精确匹配。`complete` 为 false 时，匹配数量可能不完整。复用文件前，回读任务及其子结果，核对所属集、视频结果和状态。

### 会话视频模型选择

通过当前会话聊天框菜单选择视频模型和分辨率。

配置 `sessionVideoSelection: true` 会增加会话视频模型／分辨率菜单与 `jubian_video_model` 提问工具。菜单沿用语言模型选择器的不透明、受窗口高度限制的样式：“模型／分辨率”入口进入同一面板内的可滚动列表，按通道分组并标记当前选择。会话聊天框挂载时提前读取账号模型目录；打开菜单时保留已有选项并刷新，重叠读取共用一个请求。只有尚无目录数据时才在已打开的菜单内部显示加载提示，聊天框与按钮位置保持稳定。可选 `defaultVideoModel` 用 `modelId`、`platformId` 和 `resolution` 指定未保存选择的会话默认值；Muse 配置为 FZ_HUAN_CHANG 通道的 Seedance 2.5（`doubao-seedance-2.5`）、480p。该通道的短模型 ID 保留已核实的 Seedance 时长限制，不改写目录身份。读取选择工具或准备新生成时，核对实时目录并只记录一次默认值，已有选择始终保留；默认值不可用时报告错误，用户仍可明确选择其他可用规格。读取项目不替用户选模型，也不修改项目默认值。用户确认后记录 `jubian/video-selection`，在下一个正常模型步骤前注入带来源的上下文消息；不会单独发起模型请求或替换系统提示词。动态上下文在压缩或恢复后重建最新选择。

没有已存选择的全新子代理，在创建时记录父级当前视频选择，并使用自己的修订序号。继承对话的子代理保留已有选择，不重复追加事件；子代理已有选择不会被替换。父级切换只影响新建子代理，子代理后续选择不会修改父级。父级切换后，若仍有在线子代理用着别的选择或没有选择，注入父级的上下文会说明有几个子代理保留原设置，它们要重新派出才会用新模型。父级未选择时，子代理沿用正常的配置默认值流程。这些记录和上下文注入不读取目录，也不发起付费请求。

选择服务要求提供 `sessionProjections`，在发布读取方法前等待注册完成。Host 消费者通过 `current(agent)` 或 `selectionFor(session)` 读取，不扫描历史。服务通过已有选择事件折叠出 `jubianVideoSelection` 投影。聊天框通过投影读取已存选择，不会恢复 Agent 或启动原来的选择订阅。独立的只读 `defaults` 调用返回 `VideoModelDefault`（`modelId`、`platformId`、`resolution`），未配置默认值时返回 `null`。聊天框仅在投影确认没有已存选择后使用该初始显示值，不会记录尚未核对的目录身份。恢复或目录读取失败时，保留当前模型并显示紧凑警告；打开菜单即可重试或展开诊断详情，重连成功后清除错误。

Host 消费者可通过 `registerContextReviewer`，将纯同步建议追加到已提交选择的同一条已记录上下文消息。返回的释放函数用于注销检查器。检查器出错时追加重试警告，不拒绝模型选择，也不另发模型请求。Muse 的[镜头脚本检查](../../drama/tool-shot-script/README.zh.md#session-video-settings)通过此扩展点比较最近已检查分包与新的时长上限，不修改系统提示词或平台视频卡。

生成以会话选择为准。`prepare_video` 先通过免费的 `isGenerate=0` 保存，仅同步本次指定的已有视频卡，并核对回读的设置、提示词与素材，保留画幅和时长。选择不同模型后，旧的冻结预览不能发起新的付费请求。原来已记录的提交 key 仍可对账；已提交任务保留原设置。

会话已选择视频模型时，`select_assets` 返回 `video_model_readback`。它把卡片回读的模型、通道、目录 ID 和分辨率逐项与会话选择比对，并在可读时报告卡片保存的视频子规格 ID。素材已经选好时也会报告差异。生成前用 `prepare_video` 核对并同步卡片。名称或项目音频 key 表明是音频的提示词标记不参与图片 key 比较；每个这样的 key 在 `pending_audio_markers` 中列出一次，`next` 指向 `audio_preview` → `audio_apply`，而不是报告图片标记不匹配。

视频包超过已知时长上限时，模型对本批受影响视频包统一调用一次 `jubian_video_model duration_conflict`。用户选择保留模型并重新规划完整视频包，或选择能够容纳原最长视频包的模型。工具不会悄悄缩短时长。Seedance 2.0 上限为 15 秒，Seedance 2.5 为 30 秒，`happywan` 为 45 秒。同一段连续表演优先合在一包，尽量接近上限，不凑时长，不截断台词。其他模型在核实前保留未知上限。

`imageAllowedStandardIds` 按实时目录行 ID 限制生图目录、设置选项和单张／批量生图执行器。Muse 使用 `[76, 66, 86]`：两条 `gpt-image-2` 通道及 `gpt-image-2.5-sunburst-c`。被排除的行在付费请求前即校验失败；原来已记录的 key 仍可对账。不配置该限制的已有部署保留完整目录。

受限时，`jubian_catalog` 读生图目录（`models`，`task_type=2`）还会返回 `excluded_models`（每条被滤掉的行一项，带 `excluded_by` 配置项和 `reason`）和 `excluded_note`。只选中被滤掉的行的提交，会在付费请求前带着同样的说明被拒。`imageAllowedStandardIds` 和 `imageAllowedRoutes` 在 Muse 启动时读取，改了要重启 Muse 才生效。

### 最小配置

```yaml
- insert:
    - id: tool-jubian
      name: '@deepseek-ai/dsh-tool-jubian'
      # config is optional:
      # ledgerRoot: D:\somewhere\jubian-ledger   # default <DSH_HOME>/jubian/ledger
      # characterReferenceQaAuthorizationDataRoot: D:\outside-repository\character-reference-qa
      # characterReferenceQaAuthorizationDatabasePath: D:\outside-repository\character-reference-qa\authorization.sqlite
      # baseUrl: https://web.jubianai.net/prod-api
      # timeoutMs: 30000
      # maxResponseBytes: 2097152               # default 2 MiB, up to 32 MiB
      # workspaceSecrets: true                   # default true
      # imagePlatformId: KU_AI                   # which gpt-image-2 platform the paid image route buys from
      # imageStandardId: 66                      # or the catalogue row's own id, instead of the platform
      # imageActiveTimeoutMs: 180000             # default 180000
      # imageActivePollMs: 3000                  # default 3000
      # imageBatchConcurrency: 3                 # concurrent image requests, 1..8
      # imageBatchMaxItems: 12                   # batch size limit, 1..100
      # videoBatchConcurrency: 3                 # concurrent storyboard submissions, 1..8
      # videoBatchMaxItems: 100                  # video batch size limit, 1..100
      # nameSeparator: '｜'                      # default '｜'
      # seriesLabel: 全剧                        # default 全剧
      # assetIndexPath: _probe/asset-index.md    # default _probe/asset-index.md
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ledgerRoot` | `<DSH_HOME>/jubian/ledger` | 存放写账本的目录；每天一个 NDJSON 文件 |
| `officialMcp` | `false` | 只启用账号专属的官方 MCP 工具和密钥设置。Muse 桌面版始终使用此模式。隔离 QA 与历史回查不启用远端操作或密钥变更。 |
| `characterReferenceQaAuthorizationDataRoot` | 无；路径关闭 | 仓库外的绝对、所有者私有受信根目录，用于容纳隔离 QA 授权库及 SQLite sidecar；必须与 `characterReferenceQaAuthorizationDatabasePath` 一起配置 |
| `characterReferenceQaAuthorizationDatabasePath` | 无；路径关闭 | 必须严格解析到 `characterReferenceQaAuthorizationDataRoot` 之下的 SQLite 绝对路径；两项都配置才启用，两项都省略则关闭 |
| `baseUrl` | 传输层自己的默认 origin | 覆盖所有请求的 origin |
| `timeoutMs` | 传输层自己的默认值 | 单次调用的中止预算，单位毫秒 |
| `maxResponseBytes` | `2097152` | 接受的最大响应体字节数；1..33554432 范围内的整数。大项目的完整清单读取会超过默认值，此时扫描直接失败，而不是返回不完整结果 |
| `watchPollIntervalMs` | `15000` | 观察轮询间隔，毫秒；1..60000 范围内的整数 |
| `watchTimeoutMs` | `1800000` | 观察期限，毫秒；1..86400000 范围内的整数 |
| `leaseWaitMs` | `60000` | 付费视频提交遇到工作区租约被别的持有方占着时最多等多久，毫秒；0..600000 范围内的整数，设 0 表示不等。租约提前释放就提前返回，超时后的拒绝会写明等了多少秒及每个占用方 |
| `leasePollMs` | `2000` | 等待期间每次重试的间隔，毫秒；100..60000 范围内的整数 |
| `generationWatch` | `false` | 为 Host 会话中的原生视频提交启用可恢复的自动观察 |
| `generationWatchRoot` | `<DSH_HOME>/jubian/generation-watches` | 保存原生视频提交检查点和待送达通知的私有目录 |
| `claimPollIntervalMs` | `5000` | 剧本池认领轮询间隔，毫秒；整数 1000..60000 |
| `claimMaxWindowMs` | `7200000` | 授权认领窗口的最长毫秒数 |
| `claimMaxLeadMs` | `86400000` | 认领窗口开始前允许的最长等待毫秒数 |
| `claimScanPageSize` | `300` | 一次剧本池扫描请求的行数；整数 1..1000 |
| `claimScanPageLimit` | `50` | 一次完整剧本池扫描的最多页数；整数 1..100 |
| `claimMaxItems` | `100` | 一项作业最多尝试的不同剧本 ID 数；整数 1..100 |
| `workspaceSecrets` | `true` | 凭证库没有值时，是否允许用 workspace 的流水线密钥文件顶替 |
| `imagePlatformId` | 无 | `taskType=2` 目录里 `image_generate` 从哪个 `platformId` 购买，如 `KU_AI`；这是兜底锁定，只在短剧设置段没有锁定行时生效 |
| `imageStandardId` | 无 | `image_generate` 从哪一行（`standardId`，即该行自己的 `id`）购买；它与 `imagePlatformId` 给出其一即可锁定一行，同样受设置页优先级约束 |
| `imageActiveTimeoutMs` | `180000` | 新建资产等待本次生成图的上限；重生现有资产须精确回读新任务，旧 Active 图不能证明本次成功 |
| `imageActivePollMs` | `3000` | 上面这次回读的轮询间隔 |
| `imageBatchConcurrency` | `3` | 一批同时执行的图片请求上限；整数 1..8 |
| `imageBatchMaxItems` | `12` | 一批图片请求的项数上限；整数 1..100 |
| `imageReferencePageSize` | `1000` | 已采用角色图库存每页行数；整数 1..1000 |
| `imageReferencePageLimit` | `100` | 每次完整已采用角色图库存最多页数；整数 1..100 |
| `videoBatchConcurrency` | `3` | 整包预检后同时发送的分镜 PUT 上限；整数 1..8 |
| `videoBatchMaxItems` | `100` | 一批不同分镜 preview 的项数上限；整数 1..100 |
| `promptRiskReview` | 无 | 字面命中提示：`terms` 必填且为不重复的非空词语；`contextChars` 默认 24，范围 0..200；`maxMatches` 默认 100，范围 1..1000 |
| `nameSeparator` | `｜` | 由 `episode` 参数组合出来的名字里，各段之间的分隔符 |
| `seriesLabel` | `全剧` | 服务全剧的资产的集号 token；调用方把它当作 `episode` 原样传入 |
| `assetIndexPath` | `_probe/asset-index.md` | `jubian_organize` 写索引的位置，相对于项目目录 |
| `assetNameMaxChars` | 未设置 | `jubian_asset` 的 `register`、`image_generate`、`rename` 与 `create_folder` 接受的最长资产名或文件夹名，范围 1..200，按 UTF-16 字符计。未设置则不设上限 |

`nameSeparator` 或 `seriesLabel` 为空白会让挂载失败：用它们组合出来的名字无法再切回各段。

新建父资产可能不提供 `hsAssetStatus`，但其生成材质已为 Active。回读只接受属于该新父资产的唯一 Active HTTPS 材质，不替代确认出演。重生已有父资产时，即使旧状态为 Active，提交结果仍保持未核实；结果回显 `requested_parent_asset_id`，须对这个精确资产执行 `jubian_asset generated_image`，区分最新任务与旧材质后才能宣称有新图。

生成图记录带有任务状态时，只有 `succeeded` 可以确认图片可用；即使带有 URL，等待中或未知状态仍未确认。失败任务直接报告，不重复提交。未提供任务状态的旧响应保留原有回读行为。

`jubian_asset materials` 保留 `materials.total` 供现有调用方使用。`total_source: provider` 表示总数由供应商提供；`page_count` 表示供应商未提供总数，该值只统计本页，并非全部素材总数。后一种结果还包含说明这一限制的提示。

角色重生成提供 `parent_asset_id` 且省略 `references` 时，从当前项目完整库存继承该父资产唯一已采用的 Active 图。显式参考（包括 `[]`）保留其含义；新父资产、场景和道具不会被猜配人脸参考。`identity_reference` 报告来源资产、材质和 URL，或说明未建立身份参考。批量在任何付费请求前解析全部参考，首次写入共用一份库存快照。歧义或不完整库存不能当作可用参考。继承参考不确认出演，也不证明视觉相似度。

图片重放仍受请求哈希保护。原请求后已采用图片改变时，省略参考的重放可能返回 `CONTRACT_CHANGED`，但不重复付费请求。沿原 key 与记录的来源对账，不换 key 重试。匹配的重放将原参考来源报告为未知，不把当前图片归到历史请求。新建换装或状态父资产时，agent 须从素材记录显式提供已认可的人脸参考。

原生视频准备及首次提交在规范引用前比较卡片保存的图片列表，包括渠道 ID。`IMAGE_REFERENCE_CONFLICT` 指出来源不一致，不代选来源，也不发送付费请求。用已有 `select_assets` 明确选择目标正式资产，回读两份列表一致后重新准备。这是身份一致性检查，不是审美评分或新增逐集审批要求。

主体行或父资产只给出一个渠道 ID、或一个都没有时，`select_assets` 照样绑定，和剧变网页自己的做法一样；绑上的素材带着这些实时记录给出的 ID。未更换的主体还会保留卡上已保存的渠道 ID，更换了的主体不沿用上一张图的任何 ID。主体和父资产对同一个 ID 给出不同的值时，拒绝信息会说明素材 key、资产、字段，以及这条素材各渠道的校验状态，并且不发送 PUT。视频准备在 `stage=subject_validation` 之后保留这样的具体原因，不再换成笼统的检查清单。如果已尝试生成且实际使用的渠道图片未经确认，按原提交 key 对账。

剧变出视频只接受 https 图片地址。选中的资产在用的图片地址是 http 时，`select_assets` 改绑同名同类别、在用版本已确认出演、`Active`、有托管编号且地址是 https 的唯一另一个资产，并在 `substituted` 里列出这次替换；没有或有多个这样的资产时，在发送 PUT 之前拒绝，说明是哪个资产、什么原因。`prepare_video` 遇到图片地址是 http 的素材，也同样指名说明。

`select_assets` 和 `save` 写卡之前，拿这次写入本来就要读的那份卡（不多发剧变请求），把能编辑的内容（名字、集、顺序、模型设置、绑定的素材）和这个对话上次经 `get` 读到的、或自己上次写下的比较。中间有人改过这张卡，就不写入：回答 `status: card_changed`，带 `changed_by`、`changed_at`（按剧变的记录）和 `changed_fields`（模型设置按 `modelConfig.<字段>` 一项项列出），让对话重新读卡再决定。生成进度和审计字段不算改动。这些读取记录放在本机 Host 的内存里，所有对话合计最多 `cardReadLimit`（默认 2000）张卡，所以重启后一个对话的第一次写入不做比较；`edit_apply` 等别的写卡操作，可能让同一对话下一次 `select_assets` 再要求读一次 `get`。这项检查比较的是写入前读回的卡。读卡之后、剧变收到写入之前发生的改动仍可能被覆盖。

一个账户目录可能把同一个 modelId 按平台列成多行，各自单价不同；`image_generate` 不会替你挑其中一行，所以目录里有多行 `gpt-image-2` 而没有锁定行时，请求体构造阶段就会失败，并列出每个候选行的 `platformId`、`standardId`、单价与单位。

锁定行有两个去处，设置页优先：**设置 → 短剧 → 资产图生成通道**把选择存进 `drama` 设置段，并按实时目录列出每个候选及其价格；这两个 config 字段则留给没有那个页面的部署。锁定在每次计费调用发生时解析，因此页面上的改动不需要重启就能到达下一次调用；而页面锁定的那一行就是整个选择——旁边的 config 平台会被丢掉，而不是并进一个人并没有做出的锁定里。

`jubian_video image_generate` 可为单次调用设置 `image_platform_id`，优先从实时目录选择该平台的一行，覆盖已保存或部署锁定。Muse 随包部署在用户尚未选定通道时锁定 `KU_AI`；获授权的备用通道可显式指定 `DUO_YUAN_TAN_SUO`。切换前核对实时价格及上一笔收费任务：超时或结果未知不等于扣费失败，必须先对账，才能使用新 key 或新通道。

单张和批量生图都从构造请求所用的同一目录行读取单张人民币金额，用于预算预留。支持的按次单位为 `张`、`条`、`元/张` 和 `元/条`。按用量计价、单位不受支持或价格缺失时，先采用调用方的 `estimated_cost_cny` 与 `estimate_basis`，再回落到已有的人工授权单次估算；回执用 `estimated: true` 标明金额来自估价，调用方估价另带 `estimate_basis`。目录给出的按张价格始终优先于调用方估价。两种金额均缺失时，工具在提交前拒绝该项。重放返回原预留金额并保留原账本。历史计价疑点需按对应任务的供应商回执核对。

`jubian_asset generated_image` 对可用图片返回 `{image: {url, material_id}}`。多行记录无法根据显式提供的 `task_id` 唯一匹配时，返回 `image: null`、`requires_review: true` 及 `unverified_candidates`，逐行列出可用的身份、状态和 URL（可能为空）。此读取操作不会选择、绑定或确认候选；旧的 Active／已用材质不能证明本次生成成功。后续单独调用的 `confirm_casting` 不受 `requires_review` 硬性拦截，调用方须先人工核对身份。接口提供任务状态时，`generation` 保留原任务与结果 ID，区分生成中、成功、失败和未知状态。失败任务返回 `image: null`、分类后的 `error_code` 和已确认的参考图上限；供应商消息不会直接进入模型输入。KU_AI 最多接受五张参考图，单项与批量生成都会在付费写入前检查；批量会检查完所有项目再提交。生成失败不会抹掉账本中已受理的费用。

`image_generate` 和 `image_generate_batch` 的 `image_aspect_ratio` 接受 `16:9`（默认）或 `9:16`。批量请求将顶层图片模型、平台、规格、分辨率及画幅字段用作默认值，各项可分别覆盖。单项切换到不同模型时清除继承的平台与规格选择，切换到不同平台时清除继承的规格；重复相同选择会保留规格。工具在任何计费请求前对照实时目录校验全部批次项。`imageStandardId` 仍锁定计价模型行，匹配的 `videoStandardId` 选择尺寸。`references` 的顺序原样进入 `materialList`。不支持的画幅或缺少规格会在计费前被拒绝。远端是否受理 9:16 图片仍须另行验证。

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-jubian)是每个受支持字段及其 JSDoc 的穷尽式真源。这一行注入 `tools` 与 `credentials`，注册十二个核心工具及普通会话中的项目私有授权工具，并挂载三个 Remote 命名空间：账户凭证使用的 `jubianToken`、账户 `gpt-image-2` 行使用的 `jubianImage`，以及设置页读取和修改实际项目额度与账务使用的 `jubianBudget`；既没有按工具启用的开关，也没有单独的一行页面配置。

### 旧式直连凭据

本节凭据仅供仍使用直连接口的部署使用，与 Muse 桌面版中的官方 MCP Key 分开。直连接口每次调用时通过 `ctx.credentials` 解析该引用。

| 项 | 位置 |
|---|---|
| 引用名 | `JUBIANAI_ADMIN_TOKEN`，由传输层包声明 |
| 值的存储 | `$DSH_HOME/.credentials.yaml`，经 DSH `credentials` 服务读取 |
| 环境变量覆盖 | `JUBIANAI_ADMIN_TOKEN` |

凭证提供方按以下顺序解析，越靠前优先级越高，来自 [`credentials-local`](../../credentials/credentials-local/src/index.ts)：

```text
inherited process environment (read-only, highest)
> $DSH_HOME/.credentials.yaml (provider-managed, writable)
> <launch directory>/.env
> $DSH_HOME/.env
```

继承的进程环境优先级最高，所以 `JUBIANAI_ADMIN_TOKEN=… dsh` 会盖过已存储的值并让它显示为只读。当改过的 token 看起来没生效时，先查这个顺序。传输层会修复粘贴通常带来的边界痕迹——首尾空白、一个 `;`、一对引号——且从不改写 token 本身；值内部还有空白时本地就失败，一个请求都不会发出。明文永远不会进入工具结果。

当凭证库解析不出任何值时，这一行才会回落到流水线自己的密钥文件 `.agents/secrets/pipeline.env`，从启动目录逐级向上查找；[共享工作间解析函数](../jubian/README.zh.md)优先使用非空的 `JUBIANAI_ADMIN_TOKEN`，再使用遗留的 `JUBIANAI_TOKEN`。该文件每次调用都重新读取，所以改动无需重启即可生效，值也永远不会被回显。把 `workspaceSecrets` 设为 `false` 可以让凭证库成为唯一来源。

`jubian_catalog` 的 `auth` 方法使用 直连接口凭据，只发一次免费 GET 读取本人项目列表首条并丢弃项目内容；它不写远端、不提交生成、不记费用账本、不重试。成功只确认该目录可读，不确认指定项目权限或付费能力。失败保留认证被拒、权限不足、限流、网络或响应格式分类；本地未配置、格式错误和凭据源读取失败各有说明。

<a id="official-jubian-mcp"></a>

### 剧变时代官方 MCP Key

Muse 桌面版已内置剧变官方 MCP。登录 Muse 后，打开**设置 → 剧变**，在密码框粘贴自己的剧变 API Key，选择**保存 Key**。无需填写服务器地址。请勿在聊天中发送密钥。密钥仅为当前 Muse 账号保存在本机。提交后输入框清空，不回显已保存的密钥。

**验证连接**只读取官方 MCP 工具目录。连接正常仅说明目录可读，具体操作及付费权限需另行核实。粘贴新密钥后选择**更换 Key**即可替换。**清除 Key**需要确认，并保留历史记录。

`jubianToken` 的 Remote 方法 `officialStatus`、`officialSet`、`officialCheck` 和 `officialUnset` 使用已核实的 Muse 登录。此模式下 Host 拒绝针对旧引用的 `describe`、`set` 和 `unset`，首次保存前及清除后也一样。登录不可用或无法确认写入结果时，请先刷新状态再编辑。

桌面版使用 `jubian_official`。缺主单编号时，向 `discover_episode` 提供 `scriptId`、`episodeId` 和按应交顺序排列的 `storyboardIds`。它只列候选。遇到一张分镜对应多笔任务，或同一集还有其他分镜，交付前要核清各自用途。不能按标题或数量认领原单。

用 `query_task` 和 `query_task_sub_results` 核对主单和子单。向 `query_task` 同时提供 `scriptId` 和 `taskId`，匹配唯一完结主单后可从 `providerReportedCostCny` 查看平台回报的元数。零值与缺值保留为未知。分别记录估价、平台回报与最终结算，子单费用不重复累加。

用 `inspect_video` 核一张分镜，提供原提示词、模型设置、时长、收费行和规格编号。按图片、视频、音频分组列出 `assetMaterialIds`，各组按从 1 开始的顺序排列。无素材时填 `[]`。字段一致只说明本次比对通过。

配置本地词表后，`draft` 和 `prepare` 标出拟写提示词的命中位置。`inspect_video` 和视频生成预览核对已保存的提示词，只报告位置，不回显原话。视频预览还会提醒有对白却未挂声线参考的分镜，并结合本地 `assets_manifest.json` 检查具名资产。缺清单或显示集号时，对应项目留待人工核查。带编号的素材标签要对照实际挂载版本。这些提醒不改词、不授权也不拦截提交。

用 `inspect_episode` 按交付顺序提供应交分镜和任务编号，匹配只表明清单内的原单一致。用 `recover_video` 精确取件时提供 `source: official`、`scriptId`、`episodeId`、`storyboardId`、`taskId`、`subTaskId` 和 `resultId`。长子单号和结果号写成十进制字符串。宿主核实主子单和结果后将视频保存到会话可写工作区。一个子单有多个结果时，只有主单和子单明细逐项相符，才可按指定结果号取其中一个。整集检查仍要求每张卡只有一个可核实的结果。只有分镜历史能唯一核实一条成功结果时，才能同时省略 `episodeId`、`subTaskId`、`resultId`。取件失败时不会更换来源。确认实际播放、字幕、混音和片尾后再报告交付。缺少 Key、权限或所需能力时停止，不回退到直连接口。

用 `describe` 和 `name: prepare` 查看支持的操作。新建项目需要未绑定的工作区。增改分镜、批量改模型、挂载已有项目素材、生图或生成视频前先绑定原项目。`draft` 在本机检查支持的草稿。`prepare` 核对实际目标，生成操作需要先核实估价。返回的预览仅限本次请求使用一次，十分钟内有效。新的预览会替换旧预览。

调用 `submit` 时只传预览编号。在宿主弹窗核对目标、素材使用授权和预估费用。本人确认后，宿主再次核对身份、工作区、目标和报价。项目只读或写权限不明时停止提交。选择只提交并汇报后，即使报价变化导致提交取消，也要等新的用户请求才能继续使用其他工具。核对旧单只需重新确认项目可读和付费身份，无需余额足够再付一遍。余额或预估都不能证明实扣。受理情况不明时只查原单。重启时保留 `DSH_HOME` 中的私有回执目录。中断、重新预览或打乱同批视频卡顺序都不能授权重复提交。

### 独立直连部署的生图通道

第二个命名空间 `jubianImage` 只为一次读取而存在：`routes()` 返回账户目录里的 `gpt-image-2` 行——`standardId`、`platformId`、单价与单位——好让 **设置 → 短剧** 按价格把它们摆出来，而不是让人从一条报错里抄。每一行另带 `price_check`（`priced`、`needs_an_explicit_estimate`、`unavailable`）与 `price_check_reason`，判定与付费闸门的按张计价规则一致，所以列表本身就能说明哪些通道可以直接通过付费检查。它免费，读的是计费调用所读的同一份目录、走同一条传输，且这里没有任何方法会写入或回传令牌。

读不动的目录报告为 `jubian-image/catalogue-unreadable`，消息就是传输层自己的原因，页面原样显示。这里不缓存：每次调用都重读账户，因为某一行的价格与是否存在属于账户状态，而不是插件状态。

### 工具

启用了对应直连功能的独立会话还会显示 `jubian_character_reference_authorize`：它只读核对当前项目、角色及待审核图，并请已登录用户直接确认本人委托生成、亲自上传及本项目一次衍生生图权利；此步不等于公共库审核或付费请求。

`jubian_budget` 和 `jubianBudget` 设置命名空间共享 `<账本目录>/authorization.json` 及计费调用账务读取方。组合短剧设置段时，未保存预算的项目读取为 `source: uncapped`，`limit_cents` 与 `remaining_cents` 为 null；其收费调用带有正数报价或估算即可不设上限发送；已保存的项目预算就是该项目的上限。没有该设置段时，未保存预算的项目在保存预算前被拒绝。聊天更新要求真实用户预算文字明确对应项目或 Session 的绑定项目，或真实 `ask_user_question` 回答明确询问该项目总预算。Assistant 自述、无关答案、已撤回授权或金额不符均不能授权更新。读取返回精确修订；更新保留已花、预留及估算，立即返回实际保存数据，无需重启。[项目圣经技能](../../drama/skills/skills/tweet-drama-project-bible/SKILL.md) 描述缺少授权时的询问。设置写入方将用户提交项目总额度视为授权；这一本地流程不对拥有直接文件访问权限的用户隔离文件。

`jubian_catalog` 的视频目录（`models`，`task_type=1`）按准确模型 ID 在对应行给出 `duration_seconds`。当 `source` 为 `client_validation` 时，`minimum` 和 `maximum` 是[客户端校验](../jubian-api/src/native.ts)允许的最短和最长秒数，含两个端点。当 `source` 为 `planning_only` 时，两项均为 `null`。`planning_maximum` 仅供分镜规划。`Seedance_2.5` 和 `dreamina-seedance-2.5` 为 30 秒，`doubao-seedance-2.6`、`Seedance_2.6` 和 `dreamina-seedance-2.6` 为 45 秒。平台限制尚未核实。Flash 和未知变体省略该字段。此提示不改变计价和提交校验。

独立直连部署将 `directOnly` 设为 true 时，直接从剧变读取余额、模型和价格，不向 Muse 查询额度或模型信息。预览按匹配规格的每条或每秒单价估算，受支持的 Seedance 模型也可以按目录中的画面尺寸、帧数和计量单价估算。数据缺失或有歧义时没有估价。实际费用按原任务的 `real_cost` 核实。共享声线登记和需要 Muse 核验所有者身份的私有人物参考不可用。其他宿主默认保留下述行为。

`jubian_budget` 的 `funds` 读取已保存的剧变登录属于哪个账号（`jubian_account`：来自 `/getInfo` 的 `user_id`、登录名 `user_name` 和昵称 `nick_name`，从不含令牌）、该账号余额（`available_cny` 是剩余金额减去运行中任务的预扣）和已登录用户的 Muse 额度。各部分分别读取，读不到的部分返回固定代码和原因；带 `script_id` 时结果还包含该项目预算。这些数值只供 Agent 和用户参考，从不拒绝、预留或扣费。剧变视频提交前没有剧变报价，Agent 按 `prepare_video` 的 `price_estimate`（公司网关按剧变价目算）填 `estimated_cost_cny`，实际扣费可能不同；任务生成后，实际费用见任务行的 `real_cost`；读到后，本地已结算按该实扣计入。

已注册工具就是全部面向模型的表面。本包不发布系统提示词区段，因此模型需要的每条操作事实都写在工具描述或 schema 描述里。

| 工具 | 方法 | 计费与副作用 |
|---|---|---|
| `jubian_budget` | `read`、`update`、`funds` | 免费；读取真实账务、剧变账号及其余额与 Muse 额度，或核实用户授权后保存项目总额度 |
| `jubian_catalog` | `auth`、`models`、`rate`、`script`、`episodes` | 只读，不产生费用 |
| `jubian_find` | `scope`（`mine`、`pool`）、`mine` 的 `production_type`／`share_target_type` 过滤 | 只读，不产生费用 |
| `jubian_claim` | `inspect`、`claim` | inspect 只读；claim 需要用户明确授权、`canClaim=1` 与幂等键 |
| `jubian_snatch` | `ids`、`new_claimable` | 在明确授权的 UTC 时间窗口内后台有限认领 |
| `jubian_asset` | `get`、`list`、`materials`、`generated_image` | 只读，不产生费用；`list` 每行带 `preview_url`、`status`、`failed` 与 `is_local`，`same_name` 按 ID 从大到小列出本页重名的版本 |
| | `publish`、`publish_batch` | 免费写入；把上传的图片变成能用的资产版本（新建资产，或作为 `parent_asset_id` 的新版本），等剧变审核后确认出演 |
| | `confirm_casting` | 用 `GET` 改变远端状态；需要 `idempotency_key` |
| | `remove` | 不可恢复地删除已检查的图片父资产；音频必须使用专门的删除方法 |
| | `upload_reference` | 免费且不创建任务；向提供方对象存储写入一个对象 |
| | `upload_character_reference` | 仅限隔离 QA；Host 重读一张精确的 Catalog 图片并执行该授权唯一一次托管上传，不返回路径、对象 key 或 URL |
| | `upload_audio` | 免费且不创建任务；测量最长 15 秒的本地 PCM WAV 参考，再上传一个对象 |
| | `register`, `audio_list`, `audio_get` | 按明确类别登记已上传媒体；音频类别为 4，读取限定项目的真实身份 |
| | `audio_delete_preview`, `audio_delete_apply` | 检查授权音频及引用，再删除一次并回读验证 |
| | `create_folder`、`move`、`rename` | 改变控制台里资产库的组织方式；各自需要 `idempotency_key` |
| `jubian_organize` | `index` | 只读、免费；写一个本地索引文件 |
| `jubian_model` | `preview`、`apply` | Preview 对远端只读；apply 以 `isGenerate=0` 保存用户批准的已有分镜设置 |
| `jubian_storyboard` | `list`、`get`、`create`、`save` | List/get 只读；create/save 是免费写入，强制 `isGenerate=0`，包括调用方提供的创建请求体 |
| | `edit_preview`、`edit_batch_preview`、`edit_apply` | 检查并原位保存已有卡片，保留 ID；不生成 |
| | `audio_preview`, `audio_apply` | 在一张原卡上替换最终音频列表，保留图片与生成配置 |
| | `delete_preview`、`delete_apply` | 检查精确授权目标后删除一次；执行前检查 Hook、过期拒绝与回读 |
| | `select_assets` | 免费，强制 `isGenerate=0`；需要 `idempotency_key` |
| | `prepare_video` | 免费；可用 `isGenerate=0` 同步会话模型，再写入本地预览 |
| | `generate` | 兼容别名：新调用无预览时免费准备，有预览时付费提交；旧 key 仅只读账本 |
| | `submit_video`、`erase_subtitle` | 计费且不可撤销；需要 `idempotency_key` |
| | `submit_video_batch` | 每个分镜可能计费；`video_previews` 各项需要自己的 fingerprint key |
| `jubian_video` | `task`、`tasks`、`subtasks` | 只读，不产生费用 |
| | `image_generate`、`upscale` | 计费且不可撤销；需要 `idempotency_key` |
| | `image_generate_batch` | 每项都可能计费且不可撤销；每项各需独立的 `idempotency_key` |
| | `retry` | 改变提供方任务状态；需要 `idempotency_key` |
| `jubian_media` | `download` | 免费且不需要凭证；写入一个本地文件 |
| `jubian_watch` | `task_id`, `stage` | 只读后台观察；返回当前进程内的 job ID |

免费 `prepare_video` 结果让 Agent 按用户最新请求决定后续：只预览时到此展示结果，即使此前已有制作授权。仅当本次请求包含已授权生成时，才按系统提示词的固定自检清单核对后，以原 fingerprint 调用 `submit_video` 或 `submit_video_batch`。准备不创建生成任务、不收费；预算或预览指纹不代表提交授权。提醒不增加审批令牌或额外工具步骤，原有参数、预算和幂等校验继续生效。

旧提示词格式或素材顺序命中时，返回一个已知 `original_idempotency_key` 供只读对账。`outcome` 属于旧 key；本次精确格式请求未发送，结果不代表该请求已生成视频。原预览或远端任务缺失不允许再次收费；存在多个旧版本记录时，也不表示已经唯一认领任务。

- `jubian_catalog` 读取某一任务类型的账户模型目录（`task_type` 1 视频、2 图片、10 去字幕）、用 `standard_id` 读取单个计价标准、用 `script_id` 读取剧本身份，以及它的分集分页。通过 Muse 账号读到的公司网关视频模型列表里有同一模型 ID 时，每行视频模型还带网关给的信息：效果说明 `quality`、`note`、实测数 `stats`，以及按网关默认清晰度算的每秒价钱 `price_per_second`（单位元，网关按剧变自己的价目算），`price_basis` 列出各清晰度的价钱；网关给不出价钱的行写「没有价钱」，不写 0。读不到网关列表时，每行都写「没有价钱」，`gateway_note` 说明原因；没有 Muse 账号的 Host 跳过网关信息。因为剧变提交前不报价，`prepare_video` 会加上 `price_estimate`：这张卡的秒数乘以它所选清晰度的每秒价钱，拿不到时写「没有价钱」并说明原因；剧变实际扣费以任务行的 `real_cost` 为准。智能体按效果说明、实测数、价钱和状态选视频模型和分辨率，不会自动换，换了在回复里说清用了哪个、为什么；`jubian_model`、分镜卡的新建和编辑以及项目设置都一样。
- `jubian_character_reference_authorize` 仅在普通 Muse 会话中显示。它核对当前项目、角色与待审核图，再直接请已登录用户声明本人委托生成并上传、拥有本项目一次衍生生图权利；不会批准公共库使用或发出付费请求。
- `jubian_find` 在调用方的画布项目（`mine`，`GET /aigc/script/list`）或可认领池（`pool`，`GET /script/center/pool/list`）中定位剧本。工具统一空白和大小写，再用 `name` 子串匹配剧本名与原稿名，不支持拼音、别名或模糊匹配。省略 `name` 时只列请求的起始页。按名称查询从 `page_num` 连续读取，直到覆盖 `total`、遇到空页或达到 `scan_page_limit`；`page_size` 限制每次请求。`complete: false` 表示扫描未覆盖总数；`truncated: true` 独立表示匹配结果被输出条数上限截断。`scanned_pages` 和 `returned` 分别记录请求页数与返回匹配数。`status` 是仅供 `pool` 使用的提供方状态字符串；`production_type` 与 `share_target_type` 是仅供 `mine` 使用的提供方整数编码，原样转发为 `productionType` 与 `shareTargetType`，无默认值。两者分别为 `0` 和 `1` 时查询漫剧项目。过滤项用于错误的 scope 会被拒绝。查询免费，不改远端状态、不需要幂等键、不写账本、不检查预算、不重试。无法识别的响应抛出 `CONTRACT_CHANGED`，不会当作空结果。
- `jubian_asset` 读取单个资产、项目资产分页（并说明这一页是否就是整个项目）、已确认的主体设定材质，或某个资产的生成图 URL。`confirm_casting` 接受的是生成材质 ID——不是父资产，也不是任务 ID——并让该材质被本次制作采用。`remove` 发出 `DELETE /aigc/asset/removeAsset/{assetId}?scriptId=<id>&isParent=1`：父资产与其媒体版本被移除，引用它的镜头匹配不会因此重建，已生成的视频也不会重新生成。取消一次选用决定是另一个动作；`remove` 不是它。`upload_reference` 接受本地 `image_path`，检查两条边是否都是 16 的倍数（提供方图片流水线要求的那条规则），上传到实时前端 bundle 配置的目的地，并返回资产请求或 `image_generate` 的 `references` 所需的 `materialUrl`/`materialType`/`sortOrder` 条目。它不收费、不创建任务，但确实会向提供方对象存储写入一个对象。三个资产库写方法见下文「组织资产库」。
- `jubian_organize` 为一个项目建立一份只读视图：每一集用到哪些角色、场景与道具，各自远端的标识与状态；命名审计；类别审计；以及个人资产库每个类别的文件夹树。它不改动任何远端，只写一个本地索引文件。详见下文「组织视图」。
- `jubian_storyboard` 无需模型设置或本地项目文件即可列出项目分镜身份、读取单个分镜、用调用方给出的完整请求体新建分镜、保存而不生成、提交生成，或擦除烧录字幕。`generate` 使用下文的分镜原生预览与提交流程，不再有独立的直接生成路径。`erase_subtitle` 需要任务 ID、视频画面尺寸和一个明确的 `model_id`：`quzimuToB`（区域性——擦除矩形按提供方对画面的默认比例推导，所以 `subtitle_box` 可选且通常省略）或 `ark-erase-video-subtitle-pro`（自动，不接受 `subtitle_box`）。它没有默认模型，所以省略 `model_id` 的调用方会被告知缺哪个参数，而不是被替它挑一个。项目、分集与源身份从任务及其子结果读取，因此不需要 `script_id`。三个分镜原生方法见下文「主体视频的分镜原生通道」一节。

`delete_preview` 要求精确的 `storyboard_ids`、用户的 `authorization_basis` 与具体 `delete_reason`。它读取卡片内容和关联任务，冻结项目绑定的预览。执行前 Hook 要求 Agent 检查这些目标，并在 `delete_apply` 中给出预览的 `preview_path`、全部 `checked_storyboard_ids`，以及作为 `idempotency_key` 的指纹；拒绝时逐个写明缺了哪一项。第一次删除之前，应用把每个目标与预览的完整快照比对，拒绝任何已变化的卡片或任务、运行中的生成任务、无法核实的生成状态，以及预览没有明确包含授权删除的关联生成媒体。因生成任务运行中而拒绝时，逐个写出还没结束的任务：任务 id、子任务所属的父任务、类型（视频生成、去字幕、转高清，或提供方的类型编号）、提供方状态和创建时间，并说明卡上的 `isGenerate` 标记不是原因，因为剧变对每张卡都存 1；预览在 `active_tasks` 里列出同样的任务。预览把每个任务记为 id、状态与当前结果身份，读不出可分类状态的任务记入 `unverified_generation`，不当作运行中。预览的 `finished_video_storyboard_ids` 列出已经出过成片的卡（提供方报告成功的任务，或没有任务记录但卡上有视频），`next` 要求删除前向用户点名这些卡。提供方公开分镜页（`chunk-7652bf40.2c84d891.js`，模块 `917c`，2026 年 9 月 30 日）确认了 `DELETE /aigc/storyboard/{id}` 端点。每次写入记录为 `storyboard_remove`；响应丢失或不可读时回读。删除每个剩余目标前都会再检查一次，比对预览展示的字段（名称、分集、时长、提示词、素材数、任务和生成状态），因为删掉同一批里前面的卡可能改写其余卡的其他字段。这时内容变了的卡记为 `stale` 跳过，没能再次检查的卡记为 `not_deleted` 并带 `error` 与 `error_detail`；两者都不发请求，批次继续。已发出删除后，只有确认该卡已不存在、且响应丢失时原 unknown 操作记录仍有效，才继续处理批次；结果未核实或操作记录不可读时，停止后续删除。单卡回读没有返回卡片（包括不带 `data` 的成功信封）即确认已不存在。单卡回读失败时，改由完整的项目分镜清单判断：该项报告 `readback: project_inventory`，单卡回读的失败保留在 `card_read_error`；清单也读不全时，该卡保持 `unknown`，并带 `error_detail` 与 `inventory_error_detail`。本次调用删掉至少一张卡时，`inventory_check` 比较目标所在分集在第一次删除前和批次结束后的项目清单：`consistent` 表示卡数正好少了删掉的张数，再加上只在之后出现的卡，这些卡记在 `created_after_delete`，带剧变记录的创建时间和创建人；`inconsistent` 时仍被清单列出的已删卡记在 `still_listed`；`unavailable` 带清单读取失败的原因。用同一个 key 重试时不再做完整快照比对：已经发过删除请求的卡只回读（`earlier_attempt: true`），绝不再发；没发过请求的卡照第一次调用的做法检查后删除；回读仍在或结果不明的卡会停止后面的卡。同一批卡内容没变时重新预览得到同一个指纹，所以调用丢失后重新预览，也是接着处理同一批。每项结果将已存的提供方响应 `response_status` 与当前删除回读核验 `verified_readback` 分开；重试核验逐卡账本的方法、项目与请求哈希。关联任务读取必须覆盖所报告的完整总数，部分分页结果不能用于删除。Apply 只读取当前项目内指纹对应的预览文件，在读取前拒绝符号链接。远端删除不可恢复。

生成历史仅返回一条记录时仍按列表读取。历史响应为空或无法解析，并不证明没有任务：删除检查会读取完整项目任务清单和候选详情，并要求第二次完整清单保持一致。父记录没有明确分镜 ID 时，还须独立读取完整且不变的子结果清单，核验子结果、父任务、项目和分镜身份。完整批次的子结果可以属于多张卡；关联任务的全部子结果均保留在冻结证据中。父任务已完成不能覆盖子结果仍活动或状态未知的事实。仅排除明确的生图任务；归属缺失、分页不完整、总数或快照变化、扫描超限均拒绝预览，并指出卡号和核验失败原因。`storyboardDeleteTaskPageSize` 默认 100，`storyboardDeleteTaskPageLimit` 默认 20，均为 1–100 的整数，约束每次项目或子结果清单读取。子结果通过只读 POST 查询；这条补充核验路径不提交或删除任何内容。

`create_batch` 接收一个项目的 `script_id` 和 `storyboards` 数组，每项独立 key，并提供 `body` 或 `body_path`。工具先读取并检查所有项。账本里没有记录的项还要对照项目的分镜卡清单：同一集里已经有同名卡时整批拒绝，返回 `INVALID_ARGUMENT`，逐个列出撞名的卡，`…-P{n}` 这样的名字还给出下一个可用编号；已记录 key 的重放不读这份清单。之后再以 `isGenerate=0` 并发 POST；`storyboardBatchConcurrency` 默认 4，范围 1–8；`storyboardBatchMaxItems` 默认 1000，范围 1–1000。结果逐项保留序号、名称、key 与账本结果：`outcome: "not_sent"` 表示账本中没有该 key 的发送意图，`outcome: "unknown"` 则带上可能已发送那次写入的 `record_id`（按条目顺序编号，与并发读取谁先完成无关）与 `response_sha256`，账本无法读取时另加 `ledger_error`。部分失败或结果不明时沿用原 key 对账，已成功项不重建。每条创建后回读，再选材和准备整批视频。

`create` 和 `create_batch` 在记账或发送前核对目标项目。优先读取显式 `project_dir` 的 `project_config.json`，否则在当前会话目录存在该文件时读取。每个请求体的项目 ID 须和传入的 `script_id` 一致。本地绑定无效或与目标项目不一致时，在写入前返回 `PROJECT_BINDING_INVALID`。会话没有本地绑定时，可直接指定远端项目 ID。

写镜头脚本或视频包提示词时，先按剧情、对白、表演与节奏确定内容分包，再映射到当前分集已有视频卡。列出并读取卡片后默认原位填写，已有卡数量不决定包数，多余空卡保留不用。本地新建视频包不代表远端需要新建卡。单卡用 `edit_preview` 提供一个 `storyboard_id`，或用 `edit_batch_preview` 提供含明确 ID 与 `changes` 的 `edits` 数组；两者都要求绑定的 `script_id` 与 `project_dir`。Changes 接受提示词、已存模型设置、`name`、`episode_id` 与 `sort_order`。提示词写入 `modelConfig`；旧卡片缺少配置时，预览和执行会按相同的请求字段顺序补齐。显式修复分集归属时，ID 必须属于当前项目的实时分集目录。两种预览都在 `next` 简短提醒按系统提示词的固定自检清单核对本次修改。两种预览和新执行的 `edit_apply` 还返回提示性的 `subject_marker_review`：读取一次 `/aigc/material/list?isUsed=1`，按卡与 key 核对每个 `@[display](key)` 标记的 `unresolved`、`other_project` 与 `type_mismatch`，并在没有图片标记时报告 `image_marker_missing`；条目有上限，不回显素材 URL，列表不可读时降级为 `unavailable`，且从不阻断保存。Agent 自主检查后，用返回的 `preview_path` 与 `idempotency_key=fingerprint` 调用 `edit_apply`；提醒不增加审校批准、令牌或工具步骤。编辑拒绝过期卡片，保留身份、有序素材和其他服务端字段，并按创建批次上限只发免费 `isGenerate=0` PUT。回读核验已存值与保留素材。第二版预览分开核对音频和图片顺序，允许重建的素材关联归属保存人。第一版预览沿用原校验。提示词标记变化返回 `needs_reselect`：保存批准的文本并保留素材。当前账号的本地账本会阻止准备和新提交，直到 `select_assets` 核验映射；同一 key 改名称也需要重新选源。这项记录只作用于当前账本，不跨设备同步。结果不明时用原 preview 和 key 对账；重放不发送请求。编辑应用先校验预览文件的固定路径并拒绝符号链接，再读取预览。仅已有视频卡不足或用户明确要求新增时才创建。

提示词保存于 `modelConfig.prompt`，不是顶层 `prompt`。每镜用到的已有角色、场景、道具、音频，都在对应画面、动作或声音描述中内联使用 `@[名称](material_key)` 并明确用途；后续镜头再次提及时继续引用，包首清单不能代替正文引用。原文对白内部不插入标记。名称和 key 来自实际查询并与选材绑定一致，不依赖其他包的引用。图片按 key 首次出现顺序去重选材一次，重复引用不重复绑定；音频沿专用工具处理。不添加未用素材，不为补引用新增资产。`get.material_keys` 表示已经绑定的素材行；新分镜该字段为空不能证明提示词不存在。

`jubian_storyboard list` 接收 `script_id` 和可选的 `page_num`/`page_size`，返回 `storyboards.rows`、`total`（未提供时为 null）和请求页号。空项目返回空列表。未绑定的分集表示为 `episode_id: null`；来自其他项目的行会被拒绝。按总数分页读取；没有总数时继续到空页。详情用 `get`。模型 `preview` 需要已存设置或明确的 `changes`；缺字段或缺分集归属时会点名受影响分镜。它不是查询入口。

`create` 使用 `scriptId`、从 `jubian_catalog episodes` 获取的真实 `episodeId`、显示集号 `episodeCount`、`scriptName`、`storyboardName`、从零开始的 `sortOrder` 和 `isGenerate: 0`。`modelConfig` 编码为 JSON 字符串，包含完整包提示词和当前目录选择器（`modelId`、`platformId`、`standardId`、`genType`、`modelGenerationTypeId`、`videoStandardId`、`ratio`、`resolution`、`genNum`），以及含收束的整数秒 `duration`。不要复制旧记录 ID、账号字段或任务列表。创建时 `storyboardMaterialList` 和 `modelConfig.materialList` 必须省略、为 null 或空数组；JSON 编码的值也会检查。非空或格式错误的绑定在任何 POST 前拒绝，包括批内后续项。创建后读取返回 ID，用 `select_assets` 核验绑定项目正式图片；音频通过 `audio_preview`/`audio_apply` 绑定后再准备视频。每份请求体可冻结在项目 `video_tasks/`，通过 `body_path` 提交。剧变对每张卡都存 `isGenerate=1`，所以以 0 创建的卡读回是 1，`is_generate` 不表示生成状态。`jubian_storyboard` 的说明以及 `create`、`create_batch` 的 `next` 写明这一点，并让 Agent 在用户要去剧变网页批量生成前提醒先核对勾选范围。
- `jubian_video` 读取单个任务（含观测到的费用）、项目视频任务分页，或某个任务的子结果——子结果带成片 `video_url`、字幕像素框、阶段历史、每个结果的分辨率与 `needs_upscale` 判定。`subtasks` 用 `POST` 请求体承载查询，但仍然只读。`image_generate` 生成一张计费的资产图：必填 `asset_name`、资产类别、`prompt`，可选有序的 `references`；给出 `parent_asset_id` 时用 `PUT` 重生成该资产，否则用 `POST` 新建。写入是异步的：新建父资产时核实本次生成材质后才返回 `material_id` 和 `image_url`；重生现有父资产时先保持未核实，须读回本次新任务和新材质，不能把旧 Active 图片当新图；见下文「计费生图路径」。`upscale` 按实时模型、规格与价格提交一次计费转换，只需 `task_id` 与 `idempotency_key`；其他身份都从父任务与其首个子结果读取。`retry` 重新执行一次已终止且未计费的失败；它先读父任务与子结果，只有在父任务已终止失败、没有任何子结果持有文件或处于活动/成功状态、且任务没有真实费用时才发送请求。
- `jubian_media` 下载一个提供方媒体，返回路径、探测出的媒体类型、字节数与 SHA-256。保存的文件后缀按探测出的类型定，因为提供方的图片链接可能以 `.jpg` 结尾、内容却是 PNG；`image_generate` 出好图时会提示智能体这样保存 `image_url`，并以返回的路径为准。`output_path` 缺少扩展名或与实际格式冲突时，按探测出的格式修正。使用返回的 `path`。设置 `resume: true` 时，只有回执对应同一 URL 和媒体种类，且本地文件字节数和 SHA-256 与回执一致，才复用本地文件。否则保留已有候选文件，并下载到未占用的路径。首次下载与复用都返回 `download_receipt_path` 和 `source_sha256`。后者是完整来源 URL 的 SHA-256，以 64 位十六进制表示。回执记录此摘要与保存文件的身份。

### 账号剧本池认领

`jubian_claim.inspect` 只读检查一个 ID 的账号专属 `can_claim`。工具 schema 在查询账号前验证认领方法和观察范围。`jubian_claim.claim` 要求用户明确授权依据、同一个剧本 ID 和调用方给出的 `idempotency_key`；它读取 `viewRole`、完整扫描池子，只有该 ID 是 `canClaim=1` 才发送一次 POST。组长使用 `/script/center/pool/claim/{id}`，组员使用 `/script/center/pool/memberClaim/{id}`，未知角色直接拒绝。账本在提交前记录无请求体的认领尝试。超时或收据不清楚时按已登录账号 ID 回读；同一账本里给这本换一个 key 不会再发送请求。

`jubian_snatch` 在明确的 UTC 开止窗口中启动当前进程内的作业。`scope=ids` 要求已授权的 ID 列表；`scope=new_claimable` 启动时先取得完整池子基线，只考虑后来新出现且 `canClaim=1` 的行。每本的 key 由调用方给出的 `idempotency_prefix` 与 ID 构成；作业到窗口或数量上限即停止，逐本结果由 `job_output` 返回。工具不会把列表结果当成授权。随包的 [jubian-snatch skill](../../../packages/drama/skills/skills/jubian-snatch/SKILL.md) 要求 agent 在认领前核对用户原话；工具调用里的授权摘要可供审计，但不是独立的同意证明。Host 重启会结束作业，不会自动恢复。

### 付费提交跟用户的话走

Agent 按用户委托判断制作范围。用户需要整集或整剧时，Agent 可自行分包，无需用户逐镜点名。付费前核对明确授权和跨服务总费用，缺少授权或可能超限时先停下询问。单次授权不含重做或范围外的集。工具不会从对话自动判断用户是否同意付费。用户只要求修改时，保存并回读后报告改动，随后停下。用户叫停、要求先检查或禁止提交后，需获得新的明确授权才可继续付费。提交前的 `reconcile_conflict` 不发请求、不扣费；返回内容要求 Agent 把候选任务告诉用户并等待，不新建卡、不换 key、不改用批量提交。

### 后台观察操作

生成通知在生产者缺席时仍保留正文、来源元数据与消息身份。桌面端是否启用 DS Bot 仅由桌面配置决定，剧变插件本身不会激活它。带旧群组分配的记录保留待核实；来源元数据不能决定其他通知接收者。

启用 `generationWatch` 后，原生 `submit_video`、`submit_video_batch` 及 `generate` 的原生提交阶段在派发前登记原预览 key。可信工具体结果记录原 Session、模型与推理级别、工作目录和带版本的工作区成员关系；工具返回 `generation_watch_id`。Host 观察已有提供方任务，缺少回执时按原 key 只读对账。新视频 PUT 共用账本写锁，并在派发前持久记录发送栅栏。只有已结束的初次派发提供可信未发送证据，才允许显式更正的同 key 后继记录；旧回执保持原样。同一 Session 的新分组（例如跨集批量）在所有 key 都没有账本意图时，接收当前所属记录带有该证据的 key；旧记录保留其余 key 与回执，任何记录已设发送栅栏的 key 仍归该记录。结果不明不授权重发。

所有分包取得已核实的终态或观察到期后，自动续聊解析原普通 Session，并重新核查它的目录和未归档工作区归属。启用 `generationWatch` 时可用 `after_submission` 请求后续处理。`submit_only` 只提交并汇报。选择 `download` 或 `episode` 时，宿主须取得用户确认并绑定发起消息和原始预览。缺少确认或出现新的用户消息时，这条通知仅可核对并汇报原单。用户叫停后不继续制作。通知不授予付费或重试权限。下载仅限本批已核实的结果。继续整集制作还须核对 `episode_packages/<NN>/package.json` 未变，且同一批、同一项目、同一集的每个应有分包都能对应一份已核实的结果。不能凭多条通知推断齐包。有缺口先汇报，核验成片可播放后才能宣告交付。桌面端提供独占的后继工作区存储，保留原始 JSON 和 ID。已付费的生成沿用原预览、模型配置和幂等键。绑定中记录的会话模型和推理强度用来核验提交请求。新对话步骤在准备时读取会话当时的选择。缺少历史绑定、归属已被替换或已有其他占用方时，通知留待核查。租约保护模型请求和工具执行，归属撤销会取消续聊。同一在线 Agent 的提交和通知在工作区归属和目录相同时共享租约，各项操作可分别取消。同一 Agent 上的其他占用方（例如片源审核）收到 `GenerationWorkspaceBusy`，其中列出当前占用方。同一 Session 的不同 Agent 对象在归属相同时按引用计数共享工作区租约。Agent 空闲时，或后续步骤未领取任何通知且已没有待处理通知时，续聊释放租约。

原通知 ID 与持久 inbox claim 在重启后区分排队、已领取和已完成的输入。尚未送入模型请求的通知，经 Host 复核绑定后可以恢复。已经送入请求但结果不明的输入保留原记录，不自动重放。用户取消和续聊失败需要复核。生产者卸载时先暂停自己排队的自动输入，再释放守卫。重载后须重新核实绑定。宿主中断后，观察器可根据保存的分包结果发出一次恢复通知。若待送达的恢复提示与当前规则不符，保留原记录并转人工复核。两种通知都要求 Agent 先核对用户最新委托。用户已叫停、只要求核对或只要求提交时，报告现有回执和缺口，不下载、不渲染。失败或未核实的包只沿原 key 只读对账。仅在本批全部核实成功时才附带有条件的取件说明。用户要求整集成片时，Agent 合成前须核齐每集全部分包，并复用已核实的文件。本批成功或通知送达均不能单独证明整集完整可播。

所有权核实要求项目与预览使用绝对路径，且原普通 Session 仍可读取；子代理 Session 不能提供该模型身份。送达流程在解析 Agent 后及重新核实待续聊绑定后再次检查所有权。恢复通知投影时，持久记录中的领取、结算或 inbox 拼接关系不一致，会阻止继续执行。未取得执行绑定的原生通知保留在队列中，不得进入模型请求。

被拒绝的所有权认领会列出冲突的具体原始 key、记录的所属 Session 与 run，以及无法读取的观察记录文件（相对路径）；同时指明 `jubian_storyboard reconcile_video` 这一只读对账入口。被阻止的提交不报错，而是返回 `put_sent: false`、`status: "reconcile_required"`、`conflicting_keys`、简短的 `owner_session` 与 `owner_run` 以及 `reconcile_with`；此类拒绝不会发出任何付费请求。

写到一半中断或崩溃留下的空的、全零的或无法解析的归属索引不再拒绝所有认领。下一次认领把损坏索引原样复制到 `ownership.v2.json.damaged-<时间>`，原件一直保留到重建索引替换它。恢复时按从旧到新的顺序读取检查点，在旁边写入 `repair-<时间>.json`。同一 Session 与预览下再次出现的 key 交给较晚的 run，较早的 run 记为未发送的 run。宿主通过对等依赖 `@deepseek-ai/dsh-atomic-write` 提供 `renameAtomicTemp`。恢复时持有写锁，在原目录将损坏的检查点及冲突的运行记录改名留存，并保留 Windows 重试。冲突指更早的一次运行已为另一会话或预览占用该 key。下一次提交结果带有 `generation_watch_repair`：说明留存了什么，并列出被留存 run 的供应商任务 ID。它还请用户先对账这些 key，再重新生成。重建后的检查点的每个 key 仍被占用，因此修复绝不会为它放行第二次付费请求。一直没有释放的写锁或恢复锁会报出锁的路径、锁记录显示的情况及改名移开的步骤，而不是只报超时。

回执带有 `generation_watch_id` 时，`generation_watch.registration` 说明宿主本次新建了监看（`created`）还是沿用原监看（`reused`）。原通知可能已经送达。`guidance` 提醒同一任务无需另开监看。请另看提交结果判断是否受理。受理不明时只按原 key 对账，不重提。

已受理的操作没有持久监看时，用**本次操作**的任务 ID 调用 `jubian_watch({ task_id, stage })`。不要用源视频任务 ID 代替。`task_id` 必须是正安全整数，`stage` 为 `generate`、`upscale` 或 `erase_subtitle`。接纳任务需要 `jobs` 和已挂载的任务控制器，接纳后立即返回 `{ job_id, task_id, stage, status: "running" }`。缺少 `jobs` 只影响本工具。观察器读取同一任务及其分页子结果，可在本地账本为原单登记实扣，不重投收费请求。

完成要求本次操作以所请求类型成功，且子结果列表完整、身份唯一并全部属于该操作。每个子项都必须成功且能确认输出属于请求阶段；属于本次生成的原始文件无需下游阶段标记。缺失 ID、未知阶段、不完整总数、源任务的旧成功状态和历史高清标记都不能确认完成。这些情况保持未验证，直到配置期限到达而使任务失败。提供方失败或读取失败也会使观察任务失败；都不授权重新收费提交。

现有[任务工具](../../jobs/tool-jobs/README.zh.md)通过唤醒空闲 Agent 或向忙碌 Agent 注入消息来通知完成。其 `maxConsecutiveWakes` 策略（默认 3）仍然生效，观察器不会绕过它。用 `job_output` 收集结果；`job_kill` 中止轮询及进行中的读取，不取消提供方操作。观察任务和 job ID 仅属于当前进程，重启后不恢复。返回的输出仍需抽帧、音频和交付分辨率检查；提供方成功和去字幕阶段证据不等于视觉审核通过。

### 命名规范

提供方在资产上没有分组、标签或集数字段，所以调用方能控制「控制台怎么呈现这个资产」的只有两件事：它的名字，以及本包新增资产库写方法之后的文件夹。这一行两样都管。

```text
EP05｜道具｜红包
全剧｜角色｜陆沉舟
EP05-P3-sb12-去字幕
```

前两个是资产名，第三个是处理任务名，按集数与包号排序。命名是按调用选择的：给了 `episode` 就套规范；没给就完全按调用方自己的 `asset_name` 与 `task_name` 原样发送，因此这个能力出现之前的每一次调用含义都不变。

| 参数 | 出现在 | 作用 |
|---|---|---|
| `episode` | `image_generate`、`erase_subtitle`、`upscale`、`rename` | `5` 与 `05` 都规范成 `EP05`；配置的 `seriesLabel` 表示跨集母版 |
| `asset_category` | `image_generate`、`rename` | `角色`、`场景` 或 `道具`；既是名字里的类别段，也决定提供方的 `assetType` |
| `package_number` | `erase_subtitle`、`upscale` | 在阶段自己的任务名前加 `EP05-P3-` |

`asset_category` 是对一个真实缺陷的根因修复：早先的 schema 只提供 `asset_type`，而只有 `1` 有证据，于是流水线在建场景或道具时也发 `1`，控制台就把它们归进了角色库。场景是 `2`、道具是 `3`，与资产库文件夹用的是同一套编号。`image_generate` 仍然接受 `asset_type` 以兼容旧调用方，两者必须一致——名字写着场景、类型却写角色的资产会在任何请求离开前失败。

### 组织资产库

三个写方法改变人在控制台里看到的东西。每个都需要调用方给出的 `idempotency_key`；凡是提供方只用同一个拒绝码、分不清两种失败的地方，它们都先读再写。

| 方法 | 端点 | 参数 | 做什么 |
|---|---|---|---|
| `create_folder` | `POST /aigc/assetFolder/add` | `folder_name`、`asset_scope_type`、`root_category_type`，可选 `parent_id` | 在某个类别库里建文件夹，随后回读文件夹树报告它的 `folder_id` |
| `move` | `PUT /aigc/material/move` | `material_ids`、`target_folder_id`、`asset_scope_type`、`root_category_type` | 把材质行移进文件夹，或移回库根目录 |
| `rename` | `PUT /aigc/material/reName` | `material_id`、`asset_name`，可选 `episode`/`asset_category` | 改资产的显示名称；给了 episode 就按规范组合 |

`asset_scope_type` 是 `1` 团队资产、`2` 个人资产；`root_category_type` 是 `1`/`2`/`3` 对应角色/场景/道具——与 `assetType` 同一套编号。不给 `parent_id` 时文件夹建在库根下；库根自己的 ID 就是类别数字，这也正是控制台传的值。要移出所有文件夹，就把同一个数字当作 `target_folder_id`。

两种拒绝在本地、在任何请求发出之前就定下来：同级已有同名文件夹会返回 `folder_exists` 与那个文件夹的 ID；`target_folder_id` 不在该库的文件夹树里会返回 `target_folder_missing`。至于提供方自己对改名或移动的拒绝，会以下面某个稳定失败码到达——传输层刻意不让提供方的文本进入结果。其中 `PERMISSION_DENIED` 按「资产属于别人」解释，而不是当成临时故障：资产读取与材质读取都不提供创建者字段，所以说明里点名试过的是哪个 `material_id`，说明该资产很可能是另一个账号创建的、只有创建它的账号能改，并交代账本保留它已经记下的结论。

这三个方法都不动图片、不动 ID、不换类别。改名改的是人读到的字；它不会把资产在控制台的角色/场景/道具页签之间搬——只有按正确 `assetType` 重新生成才能做到。配了 `assetNameMaxChars` 时，`register`、`image_generate`、`rename` 与 `create_folder` 会在任何请求发出前拒绝超长名字，失败信息给出计得的字符数、上限，以及本次没有创建任何东西。默认不设上限：提供方自己的长度限制从这里观察不到，凭空定一个反而会拒掉现在能用的名字。

### 组织视图

`jubian_organize` 的 `index` 回答「这个项目按集数到底有什么」，且什么都不改。它读取项目的分页资产列表、已使用的主体材质、视频任务与每个类别的文件夹树，再与项目自己的 `assets_manifest.json` 连接。

```text
GET /aigc/asset/list?scriptId=
GET /aigc/material/list?scriptId=&isUsed=1
GET /admin/aigc/video/task/list?scriptId=&taskType=1
GET /aigc/assetFolder/tree?assetScopeType=2&rootCategoryType=1|2|3
<project_dir>/assets_manifest.json
```

资产列表会分页读到最后一页；清单就是集数映射。清单某行的 `type` 可以写成约定的两种语言词形（`character`/`角色`、`scene`/`场景`、`prop`/`道具`），也可以写成提供方自己的类别号（`1`、`2`、`3`），因为两者命名的是同样三个类别。读不懂的行会让整次调用失败并点名该条目与字段：`<path> 的第 3 条资产（酒店大堂）的 type="unknown" 不是 character/角色、scene/场景、prop/道具，或类别号 1/2/3`；字段确实缺失时则列出该行自身的键名。文档层的失败同样会说明实际读到的结构，因此资产放在意外键名下的清单会报出那个键，而不是声称某个资产缺少 name。

结果带四样东西。同样的内容会原子替换 `<project_dir>/<assetIndexPath>`，并在支持的平台上使用仅所有者可访问的权限：

- `episodes`——每集一条，`categories`（角色/场景/道具）列出该集用到的资产及其 `asset_id`、`material_id`、清单状态、远端名与远端状态，外加名字里带该集号 token 的视频任务。
- `series`——清单里没有写集号的资产，也就是跨集母版。`episodes` 写 `all`、`*` 或配置的 `seriesLabel` 声明的是同一件事——该资产服务全剧而不是某一集——因此归到这里，而不是让读取失败。
- `naming_violations`——每个读起来不是 `EP{nn}｜{类别}｜{名称}` 或 `全剧｜{类别}｜{名称}` 的远端资产名与材质名，以及原因。它只报告，绝不改名。
- `category_mismatches`——提供方 `assetType` 与清单声明或自身名字声明（名字里的 场景/道具 段、`scene_`/`prop_` 前缀、日/夜 场次标记）不一致的资产。那 77 个场景与 21 个道具按 `assetType` 1 建出来的资产就在这张表里。

这里没有任何自动动作。想把任一张表变成行动，用 `rename`、`create_folder` 与 `move`——并且先问用户，因为这些是人正在读的名字与位置。

返回值和索引文件都带 `generated_at`——读取远端资产的时刻——并写明索引只是那一刻的快照：之后上传的资产不在里面，找不到某个资产的调用方应重新运行索引，不要把旧索引里的「没有」读成「不存在」。这个工具唯一自己写的是索引文件。文件系统拒绝写入时——项目目录只读、磁盘写满、路径其实不是目录——调用会以 `CONTRACT_CHANGED` 失败，说明里点名索引路径、errno 错误码和两条恢复办法：把项目目录改成可写，或用 `assetIndexPath` 在项目内换一个可写位置。走到这一步时远端资产已经读完，不会重新读取，远端也没有任何改动。

### 按范围配置模型

调用 `jubian_model preview`，提供 `project_dir`、与之绑定的 `script_id`、明确的 `scope` 与非空 `changes`。`storyboards` 接受精确远端 `storyboard_ids`；`episodes` 接受远端 `episode_ids`，不是显示集号；`project` 表示全部已有分镜，不涉及未来默认值。未指定的设置保留，选择器 ID 从实时目录重新解析。更换 `modelId` 而未给 `platformId` 时，要求唯一兼容平台，不沿用旧平台。Preview 返回每项 before/after，写入 `<project_dir>/video_tasks/<fingerprint>.model-settings.prepared.json`，不产生任何远端写入。

用户批准范围与设置后，调用 `apply`，提供同一项目绑定、`preview_path` 及等于 `fingerprint` 的 `idempotency_key`。它在第一次写入前拒绝被改动的计划、变化的成员、过期的目标或变化的目录选择器，并在每项 `PUT` 前即时回读目标。请求体从实时目标构造，只改模型设置，并强制 `isGenerate=0`。回读核验设置、提示词、资产身份/顺序与非模型值。错误会停止剩余目标并逐项报告；重放只对已尝试目标进行回读对账，不重发也不续写该计划。 提供方接受写入但本地 outcome 无法记录时，该目标仍返回 `unknown`，停止剩余目标，重放保留原 key 而不再次写入。已生成媒体与项目未来默认值保持不变。

项目和分集预览在 `excluded_invalid` 中报告异常卡片，只规划有效成员。缺少可用 `episodeId` 的孤立卡片不会阻塞其他分集。精确 `storyboards` 范围仍报告该卡片的错误；用 `edit_preview` 显式修复分集绑定或时长，再重新预览目标模型范围。工具不会把显示用 `episodeCount` 推断为远端分集 ID。

### 主体视频的分镜原生通道

冻结预览所属项目的 `pipeline_state.json` 中，人工设为 `blocked` 的本集 `video_tasks` 记录会暂停新的付费视频提交。绑定的暂停记录在阶段元数据中保存剧变项目 `script_id` 和 `provider_episode_id`。Host 在登记新的任务观察前核对对应集，在预留费用前再次核对。状态文件无法读取，或命中的暂停记录缺少可核验的集 ID 时，新提交等待复核。免费准备、原键对账和媒体下载仍可进行。上游变更会保留暂停记录，等待操作者解除。

`edit_apply` 逐张回报卡片。失败的卡带 `error`（类别），出错来自剧变调用时还带 `error_detail`（它的说明）；`readback_mismatch` 的卡在 `mismatched_fields` 里列出保存值和要改的值对不上的字段。

配置 `promptRiskReview` 后，`edit_preview`、`edit_batch_preview` 和 `prepare_video` 在正常成功结果中返回 `prompt_risk_review`，扫描完整的拟写入或已保存提示词，包括否定清单、备注和引号内文字。每条命中包含 `storyboard_id`、`card_name`、`term`、以 UTF-16 计数的 `offset` 和保留完整 Unicode 字符的 `context`。`total_matches` 包含未展示的命中；共享 `maxMatches` 限制截断明细时，`truncated` 为真。报告不修改提示词、指纹、保存权限或提交权限。字面命中不等于内容违规，也不能确认原台词；Agent 须对照来源，首次保留原台词，仅在确认生成失败与该词有关后最小修改对应词语。修正后重新预览编辑、核对保存回读，再重新准备视频。没有命中不代表完整审核通过。Muse 在 Desktop Host 配置中提供词表，其他部署没有隐含词表。

`prepare_video` 还会根据项目资产清单返回 `asset_reference_review`，提醒正文点名却漏加 `@` 的资产，以及只登记在其他集的已引用场景。缺少卡片集号时，请人工核对场景的适用集数。

选材和预检会排除明确标记 `isUsed=0` 的未使用历史记录；待处理、状态未知或多个已使用记录仍视为歧义。身份、项目与 URL 校验照常执行。

已存图片没有合法的数字型 `materialAssetId` 时，`prepare_video` 只读有效主体清单，要求正式主体 ID、图片 URL 与项目唯一对应一条记录，再读取该记录的数字型父资产。缺失或不唯一的映射会在预览和计费提交前阻断；本地 `asset-...` ID 不会用作数字父资产路径。读取失败会标出预检步骤及可用的数字远端错误码，不暴露提供方消息原文。 本地预览校验还会保留具体违反的约束，便于调用方修正输入。

主体素材和视频任务列表可读取仅含一条记录的顶层数组，视频模型目录也支持同样格式。素材身份、分页完整性和生成安全校验仍然生效。

图片 `register`（`asset_type=1|2|3`）将发送前的完整库存与原请求哈希保存到 `<ledgerRoot>/asset-registration-receipts/` 下的私有版本化回执。只有唯一新增资产的项目、类别、名称及上传 URL 全部匹配才确认；父记录缺少字段时，须由对应项目库存或材料记录补足证据。`created_asset_id` 在同 key 恢复时保留，重放的 `new_asset_ids` 为空。`verified_readback` 只核验登记，不代表已采用为制作参考图。歧义、缺失或身份变化保持未确认，不能据此再发 POST。回执目录须与账本一起保留；没有回执的旧 key 返回 `receipt_missing`。`assetRegistrationPageSize`（默认 1000，范围 1–1000）与 `assetRegistrationPageLimit`（默认 100，范围 1–100）限制完整扫描；扫描不完整时不认领资产身份。本次调用的创建请求失败且回读无法确认资产时，`write_error` 写明类别和说明。

图片 `publish` 与 `publish_batch` 把上传好的图片（`upload_reference` 返回的地址）变成分镜卡和出视频能直接用的版本，和剧变自己生成的图一样可用：绑图和提交视频都要求资产在用的版本带 `isUsed=1`、`Active` 的托管状态和托管编号，且图片地址与资产一致。素材或父资产带渠道编号时还需核对编号。不给 `parent_asset_id` 时按 `register` 的方式新建资产；给了就把这张图加为同项目同类别那个资产的新版本（`POST /aigc/material`，带该资产的托管组），重做人物脸参考图就是这样回到原角色下。同一个本地账本里，每个父资产和图片地址只接受一个发布 key。写入待确认时保留原 key。之后读取该资产的版本列表，直到剧变素材库审核把这一版标为 `Active` 或 `Failed`，再确认出演，并回读项目的版本列表和资产。每张图回答 `matchable`、`hosting`（审核、出演状态或渠道编号仍待核对，用原 key 继续查询）或带本包所写原因的 `refused`，并带上资产 ID、这一版的素材编号和托管编号。`publish_batch` 一次最多 `assetPublishBatchMaxItems`（默认 20）张，每张各自一个 key，同时处理 `assetPublishBatchConcurrency`（默认 3）张；每张一次最多等 `assetPublishWaitMs`（默认 120000）毫秒，每 `assetPublishPollMs`（默认 3000）毫秒读一次。不生成内容、不收费。

`jubian_asset register asset_type=4` 登记已上传声线。`audio_list`、`audio_get` 读取真实项目音频身份与 URL，不猜时长。登记通过完整列表对照项目、名称、URL；结果不唯一时不猜 ID。同 key 对账不再次登记。`jubian_storyboard audio_preview` 接受原卡 ID、项目绑定、完整提示词与最终有序 `audio_references`；`[]` 移除全部音频。可选 `audio_asset_id` 核对项目、类别与 URL，不编造提供方材质 ID。`audio_apply` 要求同一原卡 ID、已检查指纹与 key；发送一次 `isGenerate=0` PUT，保留图片、模型、时长、集数，再核对真实回读。分镜音频行缺失 `materialName` 或 `audioDuration` 时，仅当 `modelConfig.materialList` 中同 key、同 URL 的唯一音频行保留完全一致的请求值才接受；有值但矛盾、两处都缺少证据以及图片变化仍判不一致。制作方案发布的最终音频回读也遵循同一规则。未知写入只沿用原 key 对账。改动后重新 `prepare_video`。

新音频引用必须提供非空 `fileName` 或 `materialName`。预览保留明确提供的非空 `fileName`，否则在冻结请求前把 `materialName` 复制为 `fileName`。音频关系表保存 `fileName`，模型配置同时保留提供的 `materialName`。相同显示名不会合并不同 key、URL 或组内位置；音频标签不能为空，同一 key 重复出现时标签须一致。只有 `status=applied` 且 `verified_readback=true` 才能报告绑定完成；`readback_mismatch` 或 `unknown` 必须按原 key 对账，不再发 PUT。已认领旧预览按原快照核对，不补缺失名称、不换 key；不兼容的未认领旧预览需要新的已审预览，原预览文件保持不变。绑定核验不能证明生成角色的实际声音效果。

卡片正文中的音频标记若尚未进入选择列表，保留名称与 key，提供已核对的同项目音频资产 ID，即可补回绑定。旧模型配置已有对应音频行时，也可清除失配标记。任一保存列表中仍属于图片的 key 按图片处理。

角色感知引用同时提供 `character_id`，分期声线还须提供 `voice_period_id`。其精确资产 ID 和 URL 必须匹配当前项目角色及人生时期；儿童声线不能替代成年声线，更换服装保留声线时期。已删除资产不能绑定；分期引用还须有提供方明确有效的证据（delFlag=0 且没有矛盾的删除字段）。删除字段明确有歧义时，所有带资产 ID 的音频引用都不能保存该卡；分期引用还会在有效状态证据缺失时停止。其他独立工作可继续。冻结预览保存选定声音配置，并在新保存前复验。制作方案发布会把共享人物和时期 ID 转交同一核验器，不会代为采纳或认可声线。提供方材质行不接收本地身份字段。带 `audio_asset_id` 且解析到共享槽的引用，以及匹配已采纳分期配置的引用，必须显式提供本地身份字段，不能通过省略字段选择旧式检查。项目圣经尚未采纳声线时会报告本地配置错误与所需修正。未分期旧引用和无关的仅 URL 音频保留已有兼容性，但不验证说话人身份。没有资产 ID、也不匹配本地已采纳配置的 URL 无法证明远端共享身份。

共享声线登记同时提供 character_id 与 voice_period_id。规范音频名称后缀保留精确项目／人物／人生时期，普通名称不能认领声线。完整库存先复用已有候选。首次创建带共享身份的音频需要仅供 Host 使用的 Muse 账号协调器：认领槽、持久化开始状态，再用原账本 key 提交一次。忙碌、不可用或已经提交的状态不会另发 POST。完成时核对真实音频资产，再向协作者发布，客户端还会独立回读资产。coordination_state 与 exclusive_registration 表示协调状态，atomic_registration=false 保留供应商限制。旧客户端和剧变网页不参与协调，重复条目仍如实报告且不自动删除。已提交认领不会到期后放行新创建。共享登记完成回执丢失时，只读取一次原操作，并再次核对音频资产后才报告就绪。仍未确认时沿原 key 对账。采用录音仍需核对实际说话人与时期。迁移或清理前，用[共享用途查询](../../drama/tool-drama-assets/README.zh.md#shared-project-uses)定位当前绑定。

已明确删除、此前已就绪的声线可以接受另行授权的替代登记。新操作发出 POST 前，[网关](../../../services/muse-accounts/README.zh.md#shared-voice-registration)必须退役原操作，并返回 replaces_asset_id，与完整本地清单中同槽位的已删除资产匹配。删除证据缺失、矛盾或未经共享登记跟踪时仍保持待处理。替换已删除声线不会重新开放结果不确定的原请求，也不允许用其 key 再发 POST。

新分期角色音频须同时提供这两项身份字段，仅未分期旧音频可省略。coordination_unavailable、coordination_busy 和 coordination_pending 返回 submission_attempted=false、retry_registration=false 和原 key。保留候选并对账原操作，不能重试登记或删除身份字段。待处理状态只影响声线登记，无此参考的已授权初始视频或其他独立工作可继续。槽位被一次已提交、还没登记完的登记占着时，coordination_busy 另返回 character_id、voice_period_id，网关提供时再返回北京时间的 blocked_since、reconcile_after 和 same_account（是否调用者本账号占着）；next 说明换 key 或换样本仍会卡住，应在 reconcile_after 以后再试，届时网关核对剧变资产并核销或释放槽位。

voice_reference_pending 与协调等待不同，reason_code 为 asset-missing、asset-deleted、asset-liveness-unknown 或 asset-identity-changed。保留候选和原 key，沿精确 audio_get 核对资产，不另发登记 POST。POST 尚未尝试时 submission_attempted=false；已经尝试 POST 后保留 submission_attempted=true 和实际 registration_created_asset_id。该标记不证明登记成功，待处理也不能证明没有写入。work_can_continue=true 指独立工作可继续。项目、类别、资产 ID 或协议数据矛盾仍拒绝调用。

删除音频先做 `audio_delete_preview`，明确授权 ID 与原因。工具枚举资产媒体版本，检查当前项目圣经声线与全部项目分镜；检查不完整或不可读时拒绝删除。先移除或替换引用，再重新预览。`audio_delete_apply` 要求 `checked_audio_asset_id`，以预览指纹为 key；再次核对目标与引用，删除一次，再独立回读确认不存在。通用 `remove` 拒绝音频。删除至回读期间排除本地 audio_apply 与项目圣经写入。其他写工具和外部控制台不参与这些锁；删除期间避免并发修改引用。删除不取消历史任务或退费。`audioReferencePageSize`（默认 1000，范围 1–1000）、`audioReferencePageLimit`（默认 100，范围 1–100）限定完整扫描。列表响应超过字节限制也计一次请求。工具缩小分页，从第一张未检查的卡继续。

统一角色声音时，加载[声线参考技能](../../drama/skills/skills/tweet-drama-voice-continuity/SKILL.md)。`jubian_asset upload_audio` 接受 `audio_path`，测量实际 16 位 PCM WAV 样本，在上传前拒绝超过 15 秒的文件，返回 `materialUrl`、`audioDuration`、SHA-256 和 `duration_verified: true`。它不创建资产或生成任务。`select_assets` 更新图片选源时保留已有上传音频；音频有独立组内顺序，无需图片父资产 ID。原生准备冻结这些参考，分别报告已保存时长与字节验证状态；未知远端时长保持未核实。提交的音频必须在子结果有序 `audioMaterials[].audioUrl` 中回读一致，才能认领任务。参考错误时修复并保存原分镜。

`prepare_video` 另返回 `voice_continuity_review`：提示词含明确对白但没有音频参考时为 `dialogue_without_voice_reference`，有参考时为 `voice_reference_present_unverified`。它识别有标签的对白和旁白、引用或声明的说话人台词、明确人物列表中的角色台词，以及角色名下的引号台词。发声标签和姓名台词均支持括号内的表演指示。配音指令段的姓名台词、编号镜头描述中的明确开口提示和画外心声均算发声。有标签的台词字段可以在同一行的非空场景或画面文字值之后用空格分隔。明确不发声的指示、动作描述、嵌套场景、画面文字和负面字段、引号内的道具文字及空台词占位不算发声。句末边界或明确的发声字段可结束动作描述；单独的句末边界不能结束画面文字或负面字段，发声标签也不能结束负面字段。未识别的发声仍须人工核对。这是免费预检提示，不会自动生成、绑定或改写台词，也不批准提交或证明实际录音合格。跨包角色先听核第一包的实际发声并建立认可参考，再生成后续包；即使已绑定，仍须听核角色与音色，不能把素材存在视作音色一致。

主体视频由提供方从一次 `isGenerate=1` 的分镜 `PUT` 创建；直接的建任务 `POST` 不会保留主体身份。生产证据把这条差异钉死了：任务 `335343` 来自分镜 `PUT`，七项身份全部保留并成功；`335470` 来自 direct `POST /admin/aigc/video/task/create`，丢失 `assetId`/`materialName` 并失败。因此本包不支持那条路径，也没有任何方法调用它。

`generate` 是这条原生通道的兼容别名。新调用没有 `preview_path` 时，必须提供 `storyboard_id` 和已绑定的 `project_dir`，执行免费的 `prepare_video`，返回真实预览和指纹，标明 `canonical_method: prepare_video`，不提交生成。可选 `content_duration_ms` 仅按原生规则交叉核对已保存时长，不再作为独立提示词编译器的输入。没有通用的 4–14 秒、9:16 或 720p 限制，以原生通道的实时目录模型和规格校验为准。提供 `preview_path` 时，`generate` 转交 `submit_video`，标明 `canonical_method: submit_video`，`idempotency_key` 必须是预览原有 fingerprint，全部预算、任务、素材和会话选择校验均保留。启用会话选择时，以会话模型和分辨率为准；准备保留已存比例、提示词、素材和时长。

账本已记录为 `storyboard_generate` 的原 key 遵循单独的只读兼容规则：以原 `idempotency_key` 调用 `generate`，不需要 `storyboard_id`、`content_duration_ms` 或 `project_dir`。结果标明 `canonical_method: legacy_generate_replay`，只报告原账本事实，不代表重新核验过远端，也绝不重发写入。结果未知或未完成对账，不授权换 key 或重新提交。

准备生成时通常省略可选输入 `content_duration_ms`；提供时必须等于 `(已存卡时长 - 1) * 1000`。不要直接透传 `drama_shot` 报告的净内容时长：短包可能增加结尾停留以达到四秒，因此净内容时长与这个交叉校验值不同。

唯一正常的顺序是三次调用：

```text
select_assets  (isGenerate=0, free)  -> prepare_video (free, local preview) -> submit_video (one PUT, paid)
```

`select_assets` 区分保存前任务核对失败、保存响应无法读取和保存后任务核对失败。保存前任务核对失败表示本次调用没有发送绑定 PUT。保存响应无法读取或保存后任务核对失败时，保留原保存 key，先核对分镜和任务清单再继续。

- `select_assets` 保存一次有序的主体设定选择。每个图片 `material_key` 必须按提示词里 `@[名称](key)` 的顺序出现，每个选择必须唯一对应同一项目里的一行有效主体设定与一个非音频父资产，而该行的可信 `hsAssetId` 就是提供方会翻译成子任务身份的那个值。已有音频会保留；音频标记和类别 4 父资产须使用 `audio_preview`/`audio_apply`。请求体永远强制 `isGenerate=0`。这一次 `PUT` 之后，该方法会回读分镜并重新拉取项目任务列表：各 key 对应的身份、名称、URL、类型或组内顺序变化会报错，仅改变数组物理顺序则允许；而一次"仅保存选择"却带来了新视频任务时，会返回 `billing_safety_violation`，让调用方停下来而不是继续往下走。提供方声明总数时，绑定校验会把同一页重复出现的本项目类型 3 任务按实际返回行数计入总数。生成任务 ID 重复，或任何 ID 跨页重复，仍会阻止绑定。
- `prepare_video` 免费，启用会话选择时先应用上文的会话选择规则，再用实时 `scriptId` 校验 `project_dir` 里的 `project_config.json`，按素材 key 和数字父资产 ID，从实时分镜、主体设定与父资产补齐图片，保留上传音频、比例、提示词、素材身份与时长，从当前目录解析所选模型／通道／分辨率的精确选择器，要求 `genNum=1`。未启用会话选择时保留已存模型设置。Seedance 2.0（`doubao-seedance-2-0-260128`）接受 4–15 秒总时长；Seedance 2.5（`doubao-seedance-2-5-260628`）接受 4–30 秒。总时长包含至少一秒自然收束；不支持或不唯一的选择直接失败，不用默认值替换。它把一份 preview 通过临时文件加重命名写进 `<project_dir>/video_tasks/storyboard-<id>-<key12>.storyboard-native.prepared.json`。模型同步只执行经回读验证的免费 `isGenerate=0` 保存；准备绝不发送生成 PUT、创建任务或收费。 已保存的十进制时长字符串会在模型校验前规范为数字秒；免费模型编辑允许提供方以等价的数字或字符串回读，冻结请求与重试校验保持不变。其他精确目录型号要求正整数秒，上限保持未知；仅缺少上限信息不会阻止准备或提交。 新的写入前，任务和主体素材清单必须提供稳定 ID，且 `total` 和布尔型 `hasMore` 必须一致。仅 `select_assets` 接受上文说明的同页类型 3 任务重复。响应缺少 `total` 时，分页读取直到空页；达到页数上限会使清单无法核实。接口不遵守页码时需要排查，不能把首页直接当作完整清单。

- `submit_video` 接受该 `preview_path` 与一个**必须等于 preview 自带 fingerprint** 的 `idempotency_key`。重建实时状态前先检查原账本；已有记录的 key 只执行只读对账。对于未记录的 key，key 不符、预览无效或实时指纹变化均在付费 PUT 前拒绝；未提交预览的保存指纹与规范化素材请求体不同时，须重新准备预览。同一提交的旧去除首尾空白／压平提示词或图片后音频分组 key 已有记录时，返回 `reconcile_conflict` 和 `original_idempotency_key`，不以规范化后的 key 再收费；即使原文件或远端任务缺失也如此，批量预检会在预约费用前拒绝整批。它先取一份完整的分页任务快照，若第二次读取同一快照发生漂移就拒绝继续，最多发送一次 `isGenerate=1` 的 `PUT /aigc/storyboard`，再取第二份快照，认领那个有序 `assetId`/`materialName`/`imageUrl` 与模型、提示词证据都与 preview 完全一致的新任务。`PUT` 前后都一样：一条任务行只有在能被证明属于当前分镜时才算认领的候选——行自带 `storyboardId`、任务详情自带，或它的某个子结果自带。未确认分镜归属的任务行不能建立匹配；相互矛盾的分集证据按下文的归属规则核对。
- 剧变以账户余额不足拒绝这次 `PUT` 时，`submit_video` 把记录保持为 `unknown`，记下 `refusal: insufficient_balance` 和响应证据，返回 `status: balance_refused`：附上经免费 `/getInfo` 读到的剧变账户（从不带 token）、可用余额、重交时要沿用的估算，以及一句 `next`，让 Agent 停下并告诉用户：是这个账户没钱、这一包没有提交成功、跟项目预算无关。只有之后用同一个预览、同一个 key、第一次的估算加上 `resubmit_basis`（用户要求重交的原话）再调，才可能重发：工具先按上面的做法连读两次完整任务清单；两次不一致、已有完全一致的任务，或这张分镜卡在第一次提交之后多了相关任务时都不发；否则在账本里记下清除（同时释放本地预留），再按原 key 走正常的预算检查重发。重交不进生成观察，账本让每次清除最多发一次。重交后找到不止一个新任务时返回 `possible_double_charge` 并列出任务 ID。超时、5xx 和读不懂的回包仍只对账。
- `submit_video_batch` 接受同一项目不同分镜的 `video_previews: [{preview_path, idempotency_key}]`。agent 要先准备并审阅用户要求的范围，把拟提交的 preview 全部列入本次提交清单；工具能验证已提供的清单，无法发现漏传的分镜。工具逐项比对实时分镜、查已有任务和两次完整项目快照，再在账本写锁保护下一次检查整批估算金额，并在任何 PUT 前登记全部 intent。任一 preview 过期、分镜或 key 重复、任务列表漂移或缺 ID、已有任务冲突、整批预算不足，都会零 PUT。全部预约后，最多同时发送 `videoBatchConcurrency` 个独立分镜 PUT；对账读取也独立受同一并发数限制，不占收费 PUT 的提交槽。每笔返回后尽早读取该任务，再以最终项目快照和各项的分镜、有序主体、模型与提示词证据按输入顺序报告。只有最终身份完整才是 `submitted`；PUT 结果未知或回读身份被剥离时是 `reconcile_required`，不可重发。若不同分镜回读到相同的父任务 ID，受影响项改为 `reconcile_required`，并在 `ambiguous_task_id` 保留该 ID。其余已核实项保持已提交，原 key 重放也执行相同检查。全部原 key 重放只读对账；新旧 key 混合时拒绝执行，先逐笔核对旧 key，再组织新的授权批次。账本以进程内队列及跨进程写锁串行化预算预留和修改；新视频 PUT 前仍须写入逐 key 的持久发送栅栏。

提交与对账会保留集 ID 与集号（`episodeCount`）相互矛盾的任务行，直到任务详情与完整子结果清单能够确认分镜归属。确认属于其他分镜的任务会被排除；同分镜冲突或归属仍无法确认时拒绝继续。任务详情或子项若显式指向另一任务或项目，不能作为属于其他分镜的证据。明确声明属于当前分镜的任务行，即使两个分集字段都不同也仍是候选。缺失 ID 保持 null，绝不从集号推断。其他明确不同的分集会在读取详情前排除，缺失字段仍保留为候选。无效别名或归属冲突报 `VIDEO_TASK_EVIDENCE_INVALID`，详情为 `VIDEO_EPISODE_INVALID` 或 `VIDEO_EPISODE_CONFLICT`。分集冲突诊断指出任务、请求的分镜、归属核验状态及任务／预览各自的分集字段，不暴露原始任务正文。保留的候选超过 100 条时，在读取详情前报 `VIDEO_TASK_SCAN_LIMIT`，其中包括尚未核实归属的分集冲突。这些只读检查失败不授权重新提交，保留原 preview 与 key。完整任务快照和账本最多一次 PUT 的保护保持不变。

冲突诊断与任务匹配共用经过校验的集 ID 别名；两个别名都未提供 ID 时，报告 `episode_id: null`。

判定本身就是契约。归属核对会读取所有声明的子任务页，拒绝总数不一致或子任务 ID 重复。`submitted` 表示已认领唯一任务且身份完整；`subject_identity_lost` 是终态——子结果保住了 URL 却丢了身份字段，答案是人工核对，绝不是第二次 `PUT`；`reconcile_conflict` 表示出现多个候选或证据不完整，同样不是重试信号；`reconcile_required` 表示那一次 `PUT` 已经发生但暂时看不到任务，用同一个 preview 与同一个 key 再调一次只会重新对账。任何原因失败的 `PUT`——超时、`5xx`、连接中断——都会被记成 `outcome: unknown` 与 `put_ambiguous: true`：不存在自动重试，同一个 key 也永远不会发出第二次 `PUT`。

`submit_video` 及批次中每个已提交项返回 `put_error`，值为 null 或已去除凭据的传输诊断 `{code, message}`；意外的本地异常只显示通用信息。`put_sent: true` 表示已尝试发出 PUT，包括业务拒绝或连接失败，不代表任务已创建或已计费。结果不明的提交保留预约金额，原键仍只做只读对账。

由于 key 就是 preview 的 fingerprint，同一个 preview 文件一生只能造成一次请求。因此 preview **不能**与 CLI 自己产出的 prepared 文件互换：两边的序列化文本不同，一方写出的 preview 在另一方那里会被判为过期而拒绝。

preview 不绑定准备它的会话；`prepare_video` 之后卡片的提示词或设置、绑定素材或模型目录有变，它就过期。过期拒绝会写明分镜卡、变了的提交字段（`modelConfig` 内再列到下一层键）和恢复办法：在提交的会话里对这张卡重新 `prepare_video`，再提交新预览。开了会话视频模型选择时，预览里保存的模型不是提交会话当前的选择，会以 `SESSION_VIDEO_SELECTION_CHANGED` 拒绝，并写出两边的选择。

### 计费生图路径

图片计费请求已受理但随后回读超时时，结果明确标为 `generation_status: submitted_pending`，并回显原 `idempotency_key`、如有的提供方 `parent_asset_id`，以及显式重生目标 `requested_parent_asset_id` 供对账。`succeeded` 要求核实属于本次生成的图，不能用已有 Active 旧材质冒充；`asset_status: generated` 表示候选图仍需审图和确认出演，`failed` 要求提供方终态失败，`not_submitted` 表示批次项在账本登记前被拒绝，`reconciliation_required` 涵盖重放或写入结果不明。`jubian_asset generated_image` 可以指定已知的 `task_id`，唯一匹配时只认领该任务；多行记录无法唯一匹配所指定任务时列出待核对候选，不根据任务 ID 大小或列表顺序推断新旧。额度不足时报告 `insufficient_credits`，不把旧材质当新结果。这些状态都不改变计费重试规则。

`image_generate` 是「一次计费写 + 一次免费回读」，而它到底写在哪一行目录上，是部署决定而不是猜测：

`image_generate_batch` 接受一个 `script_id` 和若干 `items`，默认 1–12 项。每项带独立的键、名称、提示词、类别或类型，并可带集号、参考图、父资产 ID 和通道。方法先在任何网络访问或账本操作前校验全部本地参数，拒绝重复键、最终资产目标和父资产 ID，再按默认上限同时提交三项计费请求。全部提交返回后，再以相同并发上限回读已受理资产；慢速图片轮询不会占用提交槽。多个新资产可在 `references` 中共用一张已确认的身份图 URL；`parent_asset_id` 则通过 `PUT` 更新同一个远端资产，因此重复父资产 ID 会发生写冲突。每项沿用 `image_generate` 的预算占用与账本；一项报错不会盖掉其他结果。无论重放单图请求还是批次项，都会读取当前目录，并对比完整请求体与项目和旧账本哈希；资产、提示词、参考图或所选模型行变化时拒绝重发。按输入顺序返回的 `results` 含每项请求身份、`status`、`outcome`、`response_sha256`，以及图片回读结果或错误和对账指引。`status: returned` 与总计 `returned` 只表示调用已返回；只有 `asset_status: active` 或 `generated` 表示图已可审；`generated` 仍须审图后确认出演。回读失败时仍保留已受理的 `parent_asset_id` 供后续查询。`not_sent` 表示没有账本 intent；`accepted` 但未取得图片仍要回读，`unknown` 必须先对账再决定后续收费请求。

计费请求开始前，方法只读一次实时模型目录并解析每项所选行。只要某项通道缺失或有歧义，整批就不会提交。如果该键已有账本记录，出错的项会报告旧记录的 `record_id`、`record_script_id` 与 `request_sha256`。错误行的 `outcome` 属于那笔旧记录，不能当作新请求资产已受理。

```text
pin the gpt-image-2 row (short-drama settings page, else imagePlatformId / imageStandardId)
  -> POST (or PUT) /aigc/asset                          paid, accepted with the new asset id
  -> GET /aigc/asset/{id}                               free, parent status (may be empty before casting)
  -> GET /aigc/material/getGeneratedImageByAssetId      free, the material id and the image URL
```

这次写会在资产还没有图的时候就返回。新父资产确认出演前，Hosting 状态可能为空；同父 ID 下唯一 Active 且未采用的材质表示候选图已生成。因此结果用 `asset_status` 说明回读结论，而不是让调用方把「受理」读成「已有图」：

| `asset_status` | 含义 | 调用方该做什么 |
|---|---|---|
| `active` | 资产已读到 `Active`，生成图也已读回 | 用 `material_id` 调 `confirm_casting`，用 `image_url` 作为图片；此时才可安全落盘或送审 |
| `generated` | 新父资产状态为空，但已核实同父 ID 下唯一 Active 未采用候选图 | 先审图，再用 `material_id` 确认出演；父资产尚未正式采用 |
| `timeout` | 回读预算用尽时仍未取得可用图 | 没有任何重投；稍后用 `jubian_asset` 的 `get` 或 `generated_image` 续读，绝不要换 key |
| `still_running` | 用户发来了新消息，回读停止等待，图片仍在生成 | 先回复用户；没有任何重投，之后用 `jubian_asset` 的 `get` 或 `generated_image` 续读，绝不要换 key |
| `failed` | 提供方把本次生成判为终止失败 | 先核对失败原因与实际费用；再次生成须另行授权并使用新 key，不重发旧 key |
| `replayed` | 该 key 已有记录，本次既没有发送也没有回读 | 用 `jubian_asset` 读取该资产 |
| `unverified` | 即使已知现有目标资产，本次生成仍未被证实 | 如有 `requested_parent_asset_id`，对精确资产读 `jubian_asset generated_image`；不可从旧材质推断成功 |

回读超时是**报告**出来的，不是抛出来的：计费写已经被受理、账本也已经记下，抛异常会把一次已经完成的扣费呈现成一次失败调用。任何未完成的结果都带 `readback_error`，写明确认了什么、没确认什么；无论哪种结论，结果都带 `parent_asset_id`、`model_selection`（`standard_id` 与 `platform_id`，即实际购买的那一行）、`observed_asset_status` 与 `waited_ms`。agent 的 next-step inbox 一出现用户消息（`@deepseek-ai/dsh-tools` 共享的 `releaseOnUserMessage` 信号），`jubian_video` 调用就不再在回读轮询之间等待；尚未回读完成的已受理图片都报告 `still_running` 与 `generation_status: submitted_pending`，计费请求继续生成。

### 用户本人上传图的项目私有参考

普通 Muse 会话可将本人委托生成并亲自上传、仍为 `pending_review` 的图片，仅用于**当前单个项目的一张衍生参考生图**。Agent 实际看图后调用 `jubian_character_reference_authorize`；Host 重读经验证的项目、已登记角色、Catalog 原图字节与 SHA-256，直接询问当前用户图片来源及交给剧变做本项目参考生图的权利。Agent 消息、metadata 声明或聊天推断不能替代本人在界面的确认。拒绝或界面不可用时不会创建授权。用户回答后，Host 再次核对身份，才将一次性授权写入 `<DSH_HOME>/jubian/character-reference-private/authorizations.sqlite`，并将它绑定当前 Session、项目、角色、Catalog ID 与 SHA。它不修改 TOS metadata，也不把图片变成公共库已批准素材。

用返回的授权 ID 与版本调用 `jubian_asset upload_character_reference`，再把 Host 私有的 `managed_reference_id` 交给一次 `jubian_video image_generate`。不得传路径、TOS key、原始 URL 或 `references`。可选的 `episode` 只说明剧情来源，不改变已核验的项目角色身份。Host 为这张一次性衍生图生成稳定且绑定授权的候选资产名，避免与该角色已有的正式资产或回退生成资产重名。项目预算与付费幂等账本照常生效；上传或生成结果未知时，只用原 key 做只读对账，不得换 key。生图结果标明 `project_private_only: true`、`qa_only: false`，但原图和衍生图仍不得自动确认出演、正式绑定、发布、供他人使用或跨项目复用；这些动作需要另行审核。本人确认只是**项目私有权利声明**，不是公共库权威审核。

申请上传额度前，Host 使用现有 FFmpeg 路径，在本地临时副本中对齐尺寸不合规的项目私有图片。TOS 原图字节与授权 SHA 保持不变。规范化后，Host 重新核对所有者与授权，并校验上传副本的摘要。取消时会等待 FFmpeg 子进程关闭后再清理临时文件。隔离 QA 仍只接受尺寸合规且字节不变的原图。

### 隔离 QA 托管人物参考

只有 Host 挂载 `characterReferenceAuthority`，并把 `characterReferenceQaAuthorizationDataRoot` 与 `characterReferenceQaAuthorizationDatabasePath` 都配成仓库外的绝对路径、且数据库严格位于该受信根目录之下时，这条**独立的隔离 QA 路径**才会启用。只配一项、逃逸根目录或使用符号链接都会关闭失败；在 POSIX 上，已有目录、数据库文件与 SQLite sidecar 必须已经仅限所有者访问。只追加的 Host 私有授权带版本，并精确绑定当前项目、人物、角色级别、Catalog 素材 ID、原图 SHA-256 与 `pending_review` 状态。Agent 可把这些身份交给 `jubian_asset upload_character_reference` 和 `jubian_video image_generate`，但没有任何 Tool 能创建、扩大或撤销隔离 QA 授权；这些操作只属于 Host 操作面。启用此路径不会将旧 QA 授权转成用户项目私有授权。

一份有效授权只允许一次 Host 托管上传和一次计费生图，两次操作分别固定为首次使用的幂等键。Host 会在上传前重读当前项目人物及精确 Catalog 字节，并在消耗生图额度前再次重读。上传结果只返回 `managed_reference_id`；路径、对象 key 与材质 URL 始终由 Host 私下保管，只有同一授权版本、项目、人物、角色级别、Catalog ID 与 SHA 仍然一致时，`image_generate` 才会在内部注入已记录的材质 URL。上传或生图结果未知时，禁止再次发送，只能由 Host 使用同一个 key 对账。

`pending_review` 仍是非生产证据：生成结果固定保留 `publish_allowed: false`、`formal_bind_allowed: false` 与 `cross_project_reuse_allowed: false`。这条路径不能替换已有资产，也不授权确认出演、发布、正式绑定或跨项目复用。它不会写入源人物库 TOS；该存储始终只是托管剧变上传所用精确字节的只读来源。

配置这份授权数据库后，工具行会拒绝其他所有写操作。目录与项目查询、明确列出的资产及任务读取和预算读取仍可使用；只有精确的托管上传及其一次托管 `image_generate` 可以写入。确认出演、普通登记或上传、资产整理、分镜／模型／认领写入、批量生图、高清转换、重试和模型发起的媒体下载都会在访问提供方或写本地文件前被拒绝。

### 资产清单的素材同步服务

插件加载后，Host 服务 `jubianAssetSync`（`src/asset-sync.ts`）让别的 Host 插件把本地短剧项目里的一张图片放进这部剧的剧变素材库；`@deepseek-ai/dsh-muse-account` 里 Muse 的资产清单用它存用户选定的版本。`upload` 从项目的 `project_config.json` 读 `jubian_script_id`，没有时回答 `no-project`，拒绝项目外的文件，并按 `jubian_asset` `upload_reference` 完全相同的方式把图片作为参考图上传（免费；尺寸对齐被拒时以 `refused` 带回提示）。`register` 把上传地址按资产类型 1（角色）、2（场景）或 3（道具）登记，走与 `jubian_asset` `register` 相同的账本、幂等 key、回执和回读，并执行 `assetNameMaxChars`。`publish` 对一张上传的图片执行 `jubian_asset` 的 `publish`，可选 `parentAssetId`。`selectVersion` 会核对既有版本的项目、类别、资产、素材和图片地址。需要时以本次选版的 key 确认该素材出演，回读确认它正在使用后才报告可用。各步都不生成内容、不花钱，所以都不询问；剧变没有海报类型，海报不提供。

### 剪辑卡的生成状态服务

插件加载后，Host 服务 `jubianGenerationStatus`（`src/generation-status.ts`，类 `JubianGenerationStatus`）告诉别的 Host 插件每个已提交的视频包走到哪一步；Muse 的剪辑卡读它，不自己打开生成观察记录。`read({ projectDir, storyboardIds, keys })` 至少要给一个筛选条件，给了几个，包就要同时满足几个：项目的绝对路径（预览准备文件在它 `video_tasks` 文件夹里的包，经链接解析后比较）、剧变分镜卡 ID，或生成用的幂等 key。返回 `{ packages, unreadable }`。每个包带 `key`、`storyboardId`（取自记录，没有时取自预览文件名）、`taskId`、`state`、`updatedAt`（记录最后一次写入的时间，毫秒），`unconfirmed` 时还带记录里的 `reason`。`failed` 的包带 `reasonCode`——`content_refused`、`insufficient_credits`、`reference_limit` 或 `provider_failure`（记下分类之前写的记录也算这一类）——以及本包按这一类写给用户的中文 `reason`。分类取自被观察任务下失败子结果的 `resultMsg`；剧变原文从不保存，也不展示。`queued` 表示已提交、还没认出剧变任务；`generating` 表示任务已认出、还没有结果；`done` 表示任务和每条子视频都已核实（之后还要下载和审片）；`failed` 表示剧变报告失败；`unconfirmed` 表示记录没能核实它（观察到期、匹配不唯一，或记录留待人工核对），只能按原 key 对账，绝不重提。包按最近更新排在前面；转到更正后批次的 key 按那个后来的批次报告，用新 key 重新生成的分镜卡每个 key 各占一条。没有记录的包不列出，`unreadable` 是读不出而被略过的记录数。无论 `generationWatch` 开没开，服务都读 `generationWatchRoot`；它不加锁、不改任何东西、不向剧变发请求、不花钱；剧变不给进度，所以也不报进度。

### 安全写入：幂等与账本

付费提交和显式资产库写入要求非空的 `idempotency_key`；`image_generate_batch` 要求每一项提供，不使用顶层键。免费原生准备会派生稳定的预览指纹，以 `idempotencyKey` 返回供之后提交。任何操作都不会在结果未知后另造重试 key，以免绕过第一次尝试的记录。

同一个 key 再调一次不会重复写入。普通写方法不编译请求体、不读取提供方，直接返回已记录结果并带 `replayed: true`。批量图片会先把当前请求与旧账本的请求体哈希核对；不一致就拒绝重放。`submit_video` 与 `jubian_model apply` 则执行只读对账；模型配置计划不会续写剩余目标。

账本位于 `<ledgerRoot>/YYYY-MM-DD.ndjson`，分两阶段追加：

- **出网前**落一条 `intent`，含 key、方法、请求体的 `sha256` 与报价快照；
- **出网后**回填一条 `settle`，含 `http_status`、`application_code`、`response_sha256` 与 `outcome`。

只有 intent 没有 settle 的那条，就是超时留下的"未知态"，也是回答那次调用到底扣没扣费的唯一依据。只有 HTTP 为 2xx 且信封 `code` 为 `0` 或 `200` 时 `outcome` 才是 `accepted`；其余一律 `unknown`。

受账本保护的写入回执将本次预留与项目累计分开。`budget.this_submission.reservation` 的 `recorded` 状态包含 `amount`、`unit` 和 `quote_or_estimate` 依据；`not_required` 表示非付费方法，`unavailable` 则保留付费历史记录缺少金额或货币的未知状态。`provider_billing: not_observed` 表明本回执不能证明提供方实扣，即使预留为已核实的零价也如此。账本记下与该请求关联的每个任务的 `real_cost` 后，`provider_billing` 为 `{status: observed, amount, unit: CNY, task_ids}`。`this_submission.estimated: true` 标明该金额来自估价；由调用方估价时，`this_submission.estimate_basis` 保留其声明的依据。

`budget.project_accounting` 用 `accepted_reservations_cents` 和 `pending_reservations_cents` 报告本次提交前项目已接受与待定的本地预留合计，并带 `scope: project_before_submission`、`basis: local_reservations` 和 `unit`。未检查项目额度（包括不设上限的项目）或重放时，该字段为 null。新写入保留 `budget.status: authorized`；重放报告 `not_rechecked` 和原始预留，不重复授权，也不用当前项目累计替代原提交金额。原生视频提交／恢复与旧生成操作回放均使用这些分组；新批次每项分别报告自己的预留，并使用整批提交前共同的项目累计。

实际费用报告单独采用提供方任务行 `real_cost` 观测。工具得知任务 ID 时把请求与任务关联：原生视频提交或对账认领到自己的任务、超分或去字幕被接受，以及生图请求的生成图行指向同项目的生图任务时。通过 `jubian_video` 的 `task` 或 `tasks` 读到已结束的任务行，或在生图回读中读到任务行时，其 `real_cost` 记入关联的那一次请求；`budget_settled` 列出本次新记入的实扣，项目已结算随后按实扣计入该请求。同时关联多次请求的任务不记给任何一方。包括 ASR 在内的未返回费用保持未知，不当作零；已知任务行合计不代表整集官方总实扣。

`erase_subtitle` 未提供显式估算时，会从实时 taskType=10 目录读取所选模型价格。`quzimuToB` 按源片时长向上取整到整分钟，再按目录元/分钟单价计算，并将人民币金额向上取整到分；仅当实时目录唯一匹配 `ark-erase-video-subtitle-pro / AI_MEDIA_KIT / 67`、数值价格为 `0` 且单位为 `元/条` 时，允许不依赖项目额度按 `0.00 CNY` 提交去字幕。提交前记录零价、模型规格和观察时间，原幂等 key 仍防止重复请求。其他零价路线保留正额预留；缺价、身份不唯一或单位不受支持不能证明免费。这些是保守的预算预留，并非实际结算账单。已知模型若无权读取目录，仍可沿用现有可信授权文件中的估算；两者都没有时，没有报价的请求仍被拒绝。调用方也可同时提供 `estimated_cost_cny` 和 `estimate_basis`，据当前价格或可比实际费用作正额人民币预留。估算不发送给提供方、不提高项目预算上限；同一 key 回放不会发出新请求。

同一段原片已经交过去字幕后，只有用户明确要求才再交一次：用新的 `idempotency_key`，`erasure_fallback_for_key` 填这段原片最近一次的 key，`resubmit_basis` 填用户的原话，照常过项目额度授权，渠道可以相同也可以换。`erase-attempt.ts` 在账本目录下记下每段原片的各次提交，只有最近一次被剧变明确返回「字幕位置信息不能为空」且没有受理任务，或已受理且它建的每个任务现在都读成终止失败、没有成功结果时，才放行新 key。最近一次还在跑、已经成功、读不到或结果不明（超时、没有拒收凭证的旧记录）时，新 key 被拒并说明上面的规则，只能用原 key 对账。之前单次备用渠道版本写的状态文件按两次提交读取。

只允许免费时，设置 `only_if_verified_free: true`，省略两个估算字段。即使项目还有预算，这次调用也必须在自己的实时报价读取中核实该免费行才会提交。`verified_free: true` 表示本次提交或原 key 有已核实的零价凭据。保存首次返回的 `accepted_task_id` 以便回读。同一 key 回放会返回原结果，不会再次发送。若该 key 缺少已核实的零价凭据，先对账原提交。

<a id="errors"></a>
### 错误

失败使用稳定码，且永不携带提供方的响应文本或 token。

`jubian_catalog episodes` 的分集页在总数范围内却为空时返回 `CONTRACT_CHANGED`，并注明页码、页大小和总数。

| 码 | 触发 |
|---|---|
| `AUTHENTICATION_REQUIRED` | 无 token、token 含内部空白、HTTP 401 或 403，或信封 `code` 401 或 403 |
| `PERMISSION_DENIED` | HTTP 为 2xx 而信封 `code` 为 403 |
| `RATE_LIMITED` | HTTP 429 或信封 `code` 429 |
| `CONTRACT_CHANGED` | 非 JSON 对象、非法 UTF-8、超出字节上限、信封形状不符，或读取器字段缺失 |
| `INVALID_ARGUMENT` | 缺少必填参数，或本地参考图片不可读；报错信息会点名参数并说明如何修正 |
| `NETWORK_ERROR` | 连接失败、超时、重定向被拒，或其他非 2xx 状态 |

`upload_reference` 与 `upload_audio` 把相对的 `image_path` 或 `audio_path` 按调用会话当前的工作目录（即它的 shell 命令运行的目录）解析，从不按 Host 进程目录解析；没有会话的调用会拒绝相对路径。`jubian_storyboard` 的 `create`、`create_batch` 读相对的 `body_path`，`jubian_media` 的 `download` 把相对的 `output_path` 存到同一个会话工作目录；没有会话时，在创建或下载之前就拒绝相对路径。`upload_reference` 与 `upload_audio` 都在读取前端或发起上传请求前拒绝缺失或不可读的本地文件。文件缺失时，报错会要求确认上一步已在该路径创建文件；其他读取失败则要求检查路径和文件权限。相对路径的报错会说明是在会话工作目录里查找的，所有报错都明确说明没有尝试上传。结果只包含包内编写的指引，不附本地路径或文件系统原始异常。

### 提交异步阶段

`upscale` 将源身份与从实时目录解析出的选择字段（未指定模型时为 MediaKit）提交到 `/aigc/storyboard/hdConversion`，不发送 `videoResolution` 字段。任何端点（包括错误路径）产生的 `unknown` 记录，在路由修复后仍受同一账本 key 保护。考虑再次提交前必须核对提供方任务与费用；修改路径不构成换新 key 的授权（[路由证据](../../../.agents/notes/implemented/bug-fix/2026-09-21-jubian-upscale-route.zh.md)）。

`1080p` 等高清分辨率表示目标档位，不保证精确像素。报告须区分目标与输出文件探测得到的实际宽高；成功任务的实际尺寸不同，不因此判为高清失败。目标档位和成功解码都不证明画质已经改善。

去字幕与转高清都是提供方的异步任务。`erase_subtitle` 与 `upscale` 在提供方受理后立刻返回，并附上被受理的任务 ID；实测一次转高清会持续几分钟到十几分钟。

```text
submit -> receive the accepted task id -> do other work -> re-read subtasks
```

`needs_upscale` 仅比较实际分辨率与 `delivery_resolution`：`true` 表示低于目标，`false` 表示达到或高于目标，`null` 表示未知。它不是内容不可用判定，也不构成付费处理义务，不会自动提交或付费。要不要转高清、要不要先问用户，由智能体按成片用途和价钱判断。普通导出尺寸与真实源分辨率须分别如实报告；本地缩放不等于恢复源画质。

`upscale` 按提供方创建时间倒序读取子结果，选择首个有视频地址且成功、或旧记录未提供状态的结果。提交其当前 `video_url`，包括已去字幕的版本，不再优先使用原始 `base_video_url`。明确未完成或失败的结果会被跳过；没有可用结果时不提交付费请求。去字幕保留现有原始来源选择规则。既有幂等键仍重放已记录的结果。

已获授权的提交完成后先做别的，稍后回读 `subtasks`；用上文的操作观察器核验是否完成，而不是靠最初的响应。

新建资产时，`image_generate` 会在调用内部等待本次生成图，上限由 `imageActiveTimeoutMs` 决定，超时以 `asset_status: timeout` 报告而不是抛错。重生现有资产时，不把旧 Active 图当作本次结果；须精确回读新任务和新材质后才能核实。

`image_generate` 的 `image_style` 支持 `"live_action"`（真人写实）、`"anime"`（二维／三维动漫）和 `"realistic_3d"`（3D 写实）。`image_generate_batch` 中需要指定风格时，在对应的 `items` 项内填写。批次顶层传值会被拒绝。显式选择须与提示词开头已识别的风格声明一致。省略字段时，工具优先采用开头声明，其次采用剧变项目保存的风格。项目未保存风格时仍用真人写实。若项目保存的风格不受支持，须通过参数或开头声明指定受支持的风格，才可提交计费请求。

回执回显已解析的请求风格。请查看生成图核对画风，并在提示词中保留完整风格和材质细节。用原 `idempotency_key` 核对结果不明的提交。请求体变化时，原记录无法被覆盖。

-----

<a id="original-key-video-recovery"></a>
### 原 key 视频恢复

`jubian_storyboard(method="reconcile_video", project_dir, idempotency_key)` 只读取原始已记录提交。它核对项目、冻结预览与请求指纹，并排除提交前已经存在的任务。旧记录缺少恢复元数据时保持未知；恢复不会发明 key、发送生成 PUT 或新增预算预留。

两种后台入口默认关闭且互斥。`videoRecoverySettings: true` 提供经过认证的 `jubianVideoRecovery` 方法 `status`、`configure`、`review`、`adopt` 和 `deliverApprovedMp4`。`videoRecovery` 则固定绝对 `projectDir`、绝对 `ffmpegPath` 及可选原始 `keys`；它需要 subprocess 与 working-directory 服务，并增加 `jubian_video_review`。固定入口的复核写入要求当前有效工作目录属于配置项目，且用户最新真实消息完整等于 `approve <key> <digest>` 或 `reject <key> <digest>`。同时配置两种入口会在加载时失败。

Settings 入口可用绝对路径 `videoRecoveryFfmpegPath` 覆盖解码器；省略时使用可用的 Host 启动解码器。`videoRecoveryDecodeTimeoutMs` 独立配置解码期限；省略时使用固定配置的 `decodeTimeoutMs` 或既有 watch 期限，同时指定两种期限覆盖会被拒绝。终止宽限和输出收集上限分别由 `videoRecoveryDecodeGraceMs` 与 `videoRecoveryDecodeMaxOutputBytes` 配置；无效已提供值在工作者启动前拒绝。原生解码只允许捕获的 MOV/MP4 文件，分别检查画面与音轨。解码通过是技术证据，不代表画面审核通过。

Muse 桌面版的**设置 → 剧变**只显示官方 MCP Key 表单。独立部署的直连版本在 Host 明确停用官方 MCP 且能提供恢复状态时，仍在原页面显示项目视频恢复和整集导出操作。现有报告和原始媒体保留在原处。

报告与独立决定保存在 `video_tasks/review`。人工决定绑定当前报告 digest；退回后可带理由重新开启一次。导入衍生视频时先捕获项目内普通文件并计算摘要，再执行解码。直接交付把已批准的精确字节复制到 `exports/Muse-approved-<task>-<digest>.mp4`，另存 `.direct-delivery.json` 回执。状态会核验实际输出文件。输出丢失可以修复；已有同字节输出可补回执，保留 inode 且不再次下载；已有不同字节永不覆盖。本地片段捕获使用视频下载大小上限。

每份复核标明预期的项目相对源路径与已捕获 SHA-256。只有 `source.state: "verified"` 证明当前普通文件的实际字节完全相符；丢失、改变或无法读取状态仍保留预期值，不代表当前文件的摘要。源可用性不改变不可变复核 digest。读取与退回只检查本地文件。新批准会核验实际源文件，且可明确下载提供方原片，不会生成视频。提供方缓存不存在不能说明过去是否下载过。已批准成片的实际字节相符时，即使源缓存丢失，仍可离线复用并修复回执。

卸载先停止接收新操作，再取消并等待已接收的初始化、请求、工作者读取、原生进程和文件操作。已经原子写完的设置、已发布的决定或回执不会因响应取消而回滚。原子替换不承诺断电持久性。保存的项目丢失时报告不可用，仍可更换或关闭，不阻断 Host 启动。

<a id="approved-episode-export"></a>
### 已审批片段整集导出

Settings 恢复入口同时挂载经过认证的独立 `jubianEpisodeDelivery` 命名空间。其 `episodeReadiness`、`admitEpisode`、`episodeStatus` 和 `episodeHistory` 方法分别准备、受理、观察和查找本地整集任务，不增加模型工具或提交提供方生成。Desktop 提供已配置渲染器；其他部署缺少该提供者时，就绪检查会报告不可用。

就绪检查要求为第 1–99 集准备 `editing/NN-episode-delivery.json`，按连续镜号排列唯一的原始已审批片段，并具有对应时间线、SRT，以及明确的混音配置和可选 BGM。它测量这些当前输入并保留项目绑定，不创建计划或批准片段。[计划读取器](src/approved-episode-plan.ts)负责接受字段及其校验。

受理方法先提交原逻辑任务再返回，由服务生命周期持有排队的长时间渲染。重复的普通请求只查找该任务。POSIX 上的状态查询在状态文件持续原子替换时读取完整的有界快照，再核验原任务和发布证据。Windows 保留严格的路径身份读取，并可能拒绝同时发生的替换。其输出描述发布时已测量的字节，不代表再次检查媒体或播放。Host 返回 `canResume` 时，可明确调用带 `resume: true` 的 `admitEpisode` 继续原任务。前次执行已有运行引用时，另起实际执行必须先核对相匹配的退出证据；不能用新 UUID 绕过未确认清空的媒体进程范围。

核对已有执行时，如果 `job.json` 在打开期间被替换，服务会按相同的严格校验再读一次。重读时再次发现替换或记录已不存在，服务会等下一次状态查询确认后才允许续跑。重读仍会核验项目和原任务身份。

独立交付接口仅在明确发起检查后执行就绪检查。历史查找在所选项目和集数内有界读取本地意图与状态记录，返回原任务和摘要、记录状态、不可读记录数及是否截断。已处理条目数不包括为判断截断而最多额外读取的一个名称；稳定读取记录失败时，按预留字节保守扣除额度。记录状态为 null 时仍保留合法原身份，不授予恢复权限。查找不核验源媒体。选择原记录后才查询其当前状态，界面不会自动挑选最新记录。连接或响应丢失后仍保留原目标，重新连接后须取得新鲜状态才可继续。已有可恢复发布物可以在不重新检查源文件就绪情况的条件下补回执。

私有版本一的意图、状态、取消和交付记录保存在已捕获项目的 `.muse/episode-delivery/<attempt>/` 内。准备发布的元数据把输出绑定到实际已完成的执行。发布拒绝覆盖已有不同字节；恢复可以在不还原已丢失源文件的情况下，为字节相符的已有输出补回执并保留 inode。无效或矛盾记录会拒绝恢复。这些记录与片段审批及直接复制回执分开，技术检查不代表创作验收通过。

`episodeDeliveryMetadataMaxBytes` 限制单个编辑元数据读取，`episodeDeliveryRecordBytes` 限制单个持久化记录，`episodeDeliveryLockWaitMs` 限制锁争用等待。历史查找还通过 `episodeDeliveryHistoryScanLimit`、`episodeDeliveryHistoryResultLimit` 和 `episodeDeliveryHistoryMetadataMaxBytes`，分别限制访问条目数、返回身份数及元数据总字节数。Host 校验 `episodePollIntervalMs` 并在启动时投影给浏览器；该间隔只控制待完成任务的状态轮询，可在工具插件行配置，默认 1000 毫秒，接受 100–60000 毫秒内的整数。插件在注册 effect 前校验这些字段；默认值及限制以[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-jubian)为准。

<a id="episode-execution-library"></a>
### 整集执行库

`@deepseek-ai/dsh-tool-jubian/episode-delivery` 库把一个逻辑任务绑定到不可变的输入与审批身份，并为每次实际执行保留独立身份。严格的版本化记录区分文件缺失与内容无效。登记与渲染共用流式摘要读取，分别保留各自的文件身份和修改检查。登记执行时，先持久化执行引用，再写运行记录或启动首个媒体命令。后续执行必须具有与前次运行相符的退出证据；任务推进后，所有已登记执行 UUID 仍被占用。调用方须在登记前核验当前人工批准，记录中的审批引用不授权新的决定。

`EpisodeExecutionOwner` 将短暂的持久化登记与串行工作分开。相同的重复登记共享同一次完成结果。dispose（资源释放）同步停止接收登记，取消排队及运行中的工作，并等待全部已登记操作结束。队列结束本身不能证明媒体进程已退出，调用方仍须核验守护者证据。该库不注册模型工具、Remote 方法或自动启动扫描。进程所有权由 [Desktop 守护者](../../../apps/desktop-host/README.zh.md#episode-execution-supervision)负责。

Host 调用方通过 `jubianVideoRecovery.withApprovedSources` 在同一所选项目代际下持有一批已批准片段。媒体哈希与调用方工作在恢复队列外执行；`lease.commit` 在一次短暂的已准备发布前，重新核对审批、账本意图、项目配置及当前文件版本。其回调只能发布已准备文件和小型回执，不能复制或计算媒体哈希，也不能调用恢复操作。切换项目或卸载会停止接收新操作，并等待旧调用方结束。可选的调用方 Hook 在取消信号触发前记录取消意图；Hook 失败仍会取消并等待调用方结束。开始新工作前应调用 `lease.assertActive()`，即使取消日志 Hook 尚未完成、信号尚未触发，也能拒绝已取消的工作。调用方断线不会回滚已提交的发布。

就绪检查可以保留 `lease.admission`，稍后通过同一所有者的 `admitApprovedSources` 提交短暂的任务声明。所有者重新核对元数据和已捕获文件版本，不再次计算媒体哈希。复制的令牌、另一恢复所有者、已变化文件和已退休项目代际都会在声明回调运行前被拒绝。令牌只在其所有者进程内使用，并观察所选项目的取消信号；它不拥有资源或 disposer，也不能序列化审批。

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

发布的 Client 代码使用 `lib/client.js`；`lib/types/client` 只包含声明文件。

本节解释这一行是怎么搭起来的；可观察行为已在[使用本包](#use-this-package)中完整说明。

Client TypeScript 项目引用 `dsh-jubian`，由后者拥有生成的 Remote 声明使用的共享项目预算类型。该项目将这些类型编译到自己的 `lib/types` 目录。

Host 对 `dsh-tools`、`dsh-credentials`、`dsh-jubian` 和 `dsh-jubian-api` 的调用通过 peer 依赖解析。部署提供共享的传输构造函数和错误构造函数，以及每个已解析账本根目录唯一的队列；安装独立包副本不得拆分同一运行时内的额度预留。生成续跑也将 `dsh-llm` 和 `dsh-workspace` 保留为共享 peer，用于路由和工作区身份；会话持久化的类型导入仅列在开发依赖中。

生成检查点与归属索引共用一把写入锁，并在每次改名提交前刷到磁盘，因此断电不会留下空记录。创建只在原始 Session、key、预览及绑定进入索引后发布检查点；替换保留这些输入、截止时间及已发布通知的身份。归属证明将持久化 Session 事件与供应商账本核对，并拒绝在 Host 验证期间发生变化的版本或归属。受管媒体检查等待解码器退出后才删除捕获的输入，无法确认退出时保留这些输入。

### 设计理念

本包建立在三个决定之上：

- **描述承载 schema 装不下的事实。** 每个工具描述都用模型自己阅读的语言写明哪些方法花钱、哪些动词会说谎、以及超时永远不等于"可以重试"。注册表负责类型与校验；描述负责这些操作事实。
- **计费写入要求项目额度。** 没有匹配的 `<账本目录>/authorization.json` 项目记录，也没有已挂载短剧设置提供的整剧自动人民币上限时，共享账本写路径在记录 intent 或发送请求前拒绝计费；同一个 key 重放不再发送。可写的授权文件和设置文档都不能证明人已批准，需要由使用者掌控的同意时，部署方还须单独强制执行。
- **传输层拥有线上行为，账本拥有金钱问题。** 凭证解析、信封归一、错误分类、重定向与字节上限都属于 `dsh-jubian`。两阶段账本与惰性编译的请求体留在这里，因为只有这一层知道哪些方法是写。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`Config` 接口、账本/客户端/命名规范的构造、凭证回落、十一次 `ctx.tools.register`，以及共享的参数与输出约定 |
| [`src/methods.ts`](src/methods.ts) | 每个工具一个 async 函数：方法派发、请求塑形，以及本地媒体写入 |
| [`src/find.ts`](src/find.ts) | 剧本名查找：两条范围路径、共用的名字归一，以及 `complete` 判定背后的有界扫描 |
| [`src/claim.ts`](src/claim.ts) | 账号剧本池核对、记账的单本认领，以及有界后台认领窗口 |
| [`src/naming.ts`](src/naming.ts) | 集数与类别的命名规范：名字组合、提供方的类别编号，以及两份审计 |
| [`src/folders.ts`](src/folders.ts) | 三个资产库写方法：建文件夹、移动、改名，以及两种在本地判定的拒绝 |
| [`src/organize.ts`](src/organize.ts) | 只读的组织视图：分页读取、清单连接、markdown 渲染与本地原子写入 |
| [`src/write.ts`](src/write.ts) | 两阶段 `writeUnderLedger` 助手、请求体哈希，以及所有写路径共用的"必须有 key"检查 |
| [`src/native.ts`](src/native.ts) | 分镜原生流程：分页双快照、唯一一次 `PUT`、任务认领，以及 preview 的原子写入 |
| [`src/storyboard-edit.ts`](src/storyboard-edit.ts) | 已有卡片的冻结编辑、选材诊断与免费保存回读核验 |
| [`src/reference.ts`](src/reference.ts) | 本地参考图上传：读文件、可选的 `ffmpeg` 重编码、读取前端 bundle，以及带签名的对象 `PUT` |
| [`src/asset-sync.ts`](src/asset-sync.ts) | Host 服务 `jubianAssetSync`：把项目里的一张图片作为参考图上传，并登记或发布为 `project_config.json` 所写项目的角色、场景或道具 |
| [`src/asset-publish.ts`](src/asset-publish.ts) | 把上传的图片发布成可用的资产版本：`jubian_asset` `publish`/`publish_batch` 与 `jubianAssetSync.publish` |
| [`src/generation-status.ts`](src/generation-status.ts) | Host 服务 `jubianGenerationStatus`：按项目、分镜卡或 key，从生成观察记录读出每个已提交视频包的状态 |
| [`src/token.ts`](src/token.ts) | `jubianToken` Remote 命名空间：只围绕那一个凭据引用，由 `apply` 与工具一起挂载 |
| [`src/image.ts`](src/image.ts) | 计费生图通道的锁定——`drama` 设置段压过本行 config，逐次调用解析——以及只读的 `jubianImage` Remote 命名空间，用来列出人可以锁定的那些行 |
| [`src/character-reference-qa-authorization.ts`](src/character-reference-qa-authorization.ts) | 隔离 QA 的 Host 私有只追加 SQLite 授权，以及一次上传、一次生图状态机 |
| [`src/character-reference-qa-bridge.ts`](src/character-reference-qa-bridge.ts) | 重读精确项目与 Catalog 证据，隐藏托管材质 URL，并只把它注入唯一一次获授权的生图请求 |
| [`src/client/mount.ts`](src/client/mount.ts) | 浏览器半边：生成 Remote 贡献的挂载生命周期、设置项注册与注入面 |
| — | 不发布运行时不变量配套入口，因为这是面向模型的适配器、不拥有独立生命周期事件流；执行关系属于它调用的能力 seam。 |

### 写路径

写方法先拒绝缺失的 key，再向账本查这个 key 是否已存在。命中时直接返回已存结果，既不编译请求体也不发请求。未命中时编译请求体——可能需要先读提供方，例如图片生成要取实时选择器——记录报价快照，追加 intent，只发送一次请求，再追加 settle。请求抛错时仍追加 `unknown` 的 settle：提供方拒绝会保留已观察到的 HTTP 状态、应用码和响应摘要，不保存响应正文；传输失败的响应字段为 null。两者都不能自动重发。

### 读路径

读方法从不触碰账本。每次发送一个请求，把信封的 `data` 交给 `dsh-jubian-api` 里的读取器，由它返回带具名字段的归一对象，而不是提供方的原始形状。无法识别的提供方值会以 `null` 保留而不是被猜测，这也解释了 `needs_upscale` 为什么可能是 `null`：无法识别的分辨率标签没有诚实的判定。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从生成目录进入这一行之下的两个包，以及它所依赖的凭证规则。

- [生成工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-jubian)——已注册工具的精确 schema 与描述。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-jubian)——每个受支持配置字段及其源声明。
- [dsh-jubian 传输层源码](../jubian/src/index.ts)——这一行所依赖的客户端、五个稳定失败码、凭证修复与写账本。
- [dsh-jubian-api](../jubian-api/README.zh.md)——每个方法背后的读取器与请求构造器。
- [dsh-credentials](../../credentials/credentials/README.zh.md)——凭证引用与记录 seam，以及解析顺序。
- [凭证记录与授权流程](../../../.agents/notes/implemented/architecture/2026-08-13-credential-records-and-authorization-flows.zh.md)——token 值为何由提供方管理。

-----

<a id="model-experience"></a>
## 模型体验

### 工具 schema

#### 模型看到的内容

模型会看到 `jubian_catalog`、`jubian_find`、`jubian_claim`、`jubian_snatch`、`jubian_asset`、`jubian_organize`、`jubian_model`、`jubian_storyboard`、`jubian_video`、`jubian_media` 与 `jubian_watch` 的 schema 与描述，即[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-jubian)中生成的那一份。每个 schema 都是一个开放 JSON 对象：派发型工具用必填的 `method` 枚举做选择器，其他工具用本次调用自己的必填参数。认领工具会明确写出已授权 ID 或范围、UTC 时间窗口与用户授权依据。参数与枚举描述是纯中文文本，因为它们面向模型而不是面向本地化 UI。提供方定义的数字码照原样出现——`task_type`（`1` 视频、`2` 图片、`10` 去字幕）、`asset_type` 与 `asset_category`（`1`／`2`／`3` 对应角色／场景／道具）、`asset_scope_type`（`1` 团队、`2` 个人），以及 `subtasks` 的 `hd_count`／`last_task_type`／`resolution`。

#### Token 影响

这一行挂载期间每次请求固定开销：九份工具定义及其枚举与参数描述，没有提示词区段。启用或移除这一行是这笔开销的唯一手段。

#### KV Cache 影响

只要挂载的工具集与包版本不变，前缀就保持稳定；包升级、挂载变化，或任何描述序列化形式的改变，都可能使从第一处变化的定义 token 起的复用失效。

### 描述中的幂等约定

#### 模型看到的内容

付费提交与资产库写入的描述写明 `idempotency_key` 必填（`image_generate_batch` 的每一项各有一个）、同一请求带同一个 key 再调一次会带 `replayed: true` 而不重复写入，以及超时或结果未知时应改用同一个 key 而不是新 key 再调一次。不同请求不能复用该 key。免费准备返回预览的 `idempotencyKey`；旧账本读取要求原 key。目录与资产读取不需要 key。

#### Token 影响

每次写方法描述里的固定增量，并在共享的 `idempotency_key` 参数描述中重复一次；不占提示词 token。

#### KV Cache 影响

只要描述文本不变，前缀就保持稳定。改动这些句子属于包变更，因此会从第一处变化的工具定义起使复用失效。

### 描述中的费用与副作用警告

#### 模型看到的内容

描述把 `jubian_video` 的 `image_generate`、`image_generate_batch` 与 `upscale`、`jubian_storyboard` 的 `submit_video` 与 `erase_subtitle`、以及 `jubian_asset` 的 `remove` 标为计费或不可撤销，并写明 `confirm_casting` 虽然动词像读取，却用 `GET` 改变了远端状态。`generate` 的描述区分免费准备、带预览的付费提交和旧 key 的只读账本返回。`jubian_video` 的 `subtasks` 写明它的 `POST` 只读。`jubian_video` 的 `image_generate` 另外写明它新建资产须核实生成图，重生现有资产则须精确核对新任务，不能沿用旧 Active 材质、每个 `asset_status` 取值是什么含义、目录里有多行 `gpt-image-2` 而未锁定行时会失败、锁定行要么是人在短剧设置页上选的、要么是 `imagePlatformId`/`imageStandardId` 配置给的，以及Agent 可依据项目需求与已批准预算自主选择精确目录行，只有偏好不明时再询问用户，还有类别决定 `assetType`、场景与道具不能按角色发。`image_generate_batch` 写明批内逐项独立计费和记录、`status: returned` 不代表图已可用。`jubian_asset` 写明 `create_folder`、`move` 与 `rename` 会真实写入、同名文件夹或目标文件夹不存在时只报告不发送，以及批量改名或搬家必须先取得用户明确同意。`jubian_organize` 写明它只读、不重命名也不移动，但仍会写一个本地索引文件。`jubian_storyboard` 写明整条分镜原生顺序：`select_assets` 强制 `isGenerate=0`、`prepare_video` 不生成、不收费，但同步会话模型时可以免费保存，以及 direct 建任务 `POST` 被禁止。异步方法写明它们受理即返回、完成与否要之后从 `subtasks` 回读。

#### Token 影响

每个工具的固定描述文本；计费工具带着本包最长的描述。不占提示词 token，在模型调用之前也不产生结果 token。

#### KV Cache 影响

只要挂载集合与这些描述不变，前缀就保持稳定；改写它们的包变更会从第一处变化的定义起使复用失效。

### 工具结果

#### 模型看到的内容

每次调用都按注册的输出 schema 返回一个美化打印的 JSON 对象，按发问的方法命名（`asset`、`assets`、`storyboard`、`subtasks`、`task` 等），并附模型用的指引字段；只有 `jubian_find` 按它扫描的范围命名自己的结果。写结果带 `replayed`、`outcome`、`response_sha256` 与信封数据；`erase_subtitle` 与 `upscale` 另加 `accepted_task_id` 和一句告诉模型不要等待的 `next`。`image_generate` 返回 `parent_asset_id`、`model_selection`、`asset_status`、`material_id`、`image_url`、`observed_asset_status`、`waited_ms`、`readback_error` 与一句 `next`，因此模型从结果里读到这张图的身份，而不是把「受理」当成「已有图」。`create_folder` 返回 `sent`、`status`、`folder_id`、`confirmed` 与一句 `next`；`move` 与 `rename` 返回 `sent`、`status` 与一句 `next`，两种本地拒绝则返回 `status: folder_exists` 或 `status: target_folder_missing` 并带 `sent: false` 与它查找过的 ID。`jubian_organize` 返回 `episodes`、`series`、`unmatched_remote_assets`、`naming_checked`、`naming_violations`、`category_mismatches`、`folders` 与 `index_path`，与它写出的文件内容一致。`jubian_find` 返回它扫描的 `scope` 与 `name`、`total`、`scanned_pages`、`complete`、`returned`、`truncated` 与 `scan_page_limit`，以及 `matches`——每行带 `script_id`、`script_name`、`manuscript_name`、`episode_count`、`status` 与 `script_style`（提供方自己的风格编码，用来区分真人与漫剧），`scope: pool` 时另有 `can_claim`、`claim_leader_name` 与 `claim_member_name`，而 `script_style` 在 pool 下不出现，因为池子的行没有被实测到带这个字段。`prepare_video` 返回整份 preview 及其 `preview_path`；`submit_video` 返回认领判定（`submitted`、`subject_identity_lost`、`reconcile_conflict` 或 `reconcile_required`）、认领到的 `task_id`，以及一句只指出唯一安全动作的 `next`。`jubian_model` 的 preview 返回冻结的 before/after 设置与 fingerprint；apply/重放则逐项目标报告 `applied`、`stale`、`unknown`、`readback_mismatch` 与 `not_attempted`。固定恢复入口的 `jubian_video_review` 还会返回已捕获的复核与当前本地源可用性。Settings 恢复操作不会增加模型消息或工具。每个工具结果产生后都会留在会话里。 `image_generate_batch` 返回 `total`、`returned`、`errors` 与按输入顺序排列的 `results`。另返回提交前快照 `quote`：逐项目录 `unit_price` 与 `unit`、计划数量、可预留的 `amount`（目录无按张价格时为 `null`，不是 0）及 `pricing_basis`；批次合计 `total` 在每一项都有金额前保持 `null`，`project` 给出与 `readProjectBudget` 相同的上限、已花、已占与剩余。生成报价不发送任何付费请求。每项都有自己的键、目标身份与账本结论；`status: returned` 只表示请求已返回，`asset_status: active` 或 `generated` 才确认生成图可供审核。回读期间用户发来消息时返回 `asset_status: still_running`、`readback_error: 用户发来了新消息，回读等待已提前结束。`，以及一句说明图片仍在生成、并给出该资产 ID 的 `jubian_asset get/generated_image` 续读的 `next`。  `jubian_video subtasks` 返回 `{ subtasks: { total, rows }, guidance }`。遍历 `subtasks.rows`；`subtasks` 是分页对象，`total` 是提供方报告的总数。每行保留 `parent_task_id`、`status` 和 `video_url`。指引只统计本页中父任务与查询任务一致、状态为 `succeeded` 或 `completed`、且 URL 非空的行。运行中、失败、身份不明或缺少 URL 的行不计为可下载；继续读取或报告失败前，先检查每行状态。视频输出 schema 在生成的 PTC 返回类型中展示这些字段，同时保留其他视频方法的结果字段。  `jubian_storyboard get` 的已存提示词位于 `storyboard.model_config.prompt`，分集 ID 位于 `storyboard.snapshot.episodeId`；供应商明确返回无此卡时给出 `storyboard: null` 与 `status: "absent"`，可选的 `script_id` 不属于该卡时返回 `status: "project_mismatch"` 与 `actual_script_id`，不把其他项目的卡当成本项目的卡。`create_batch` 在 `results` 返回有序的逐项回执，`data` 保留供应商原值；数字 `data` 就是新卡 ID，不能按含 `id` 字段的对象读取。

#### Token 影响

在本次会话余下时间里持续保留。一次分页的资产或子结果列表可能很大，因此 `page_size` 与 `delivery_resolution` 是模型自己控制结果大小的手段，而 `jubian_media` 刻意返回路径而不是媒体本身。

#### KV Cache 影响

仅追加：新的工具结果追加在可复用请求前缀之后，不会使现有 KV Cache 条目失效。

### 失败

#### 模型看到的内容

失败的调用会变成错误工具结果，包含 `JubianError` 中包内编写的信息。必填参数校验和本地参考文件读取使用 `INVALID_ARGUMENT`；缺失参数在派发前失败。参考文件不存在时，信息要求模型核实上一步是否已在 `image_path` 创建图片；其他读取失败则提示检查路径与权限。两种情况均明确说明没有尝试上传，不暴露本地路径或原始文件系统异常。信封层与读取器层的意外使用 `CONTRACT_CHANGED`，所以单看这个码无法判断请求是否发出过；账本可以。调用方事先看不到的前置条件（例如 `content_duration_ms` 与该分镜已保存的时长不一致）同样使用 `CONTRACT_CHANGED`。提供方自己的响应文本与 token 永远不出现在结果里。

#### Token 影响

只有保留下来的错误结果会增加 token；请求之前抛出的失败什么都没发出。

#### KV Cache 影响

仅追加；错误位于可复用请求前缀之后，不会使现有 KV Cache 条目失效。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明本包在哪些地方有意不完整，或需要调用方配合。它们是当前约束，不是任务清单。

- **模型配置不是远端事务** —— 共享同一规范化根目录的账本实例及协作的本地 Host 进程会串行认领计划。即时回读会检测先前编辑，但提供方没有条件 PUT，无法排除回读之后发生的竞争写入。错误会停止整批但不回滚；保留账本，先对账再创建另一份计划。项目/分集列表超过 40 页时直接失败，不应用不完整范围。
- **本地项目额度不是由人掌控的批准** —— 账本会拒绝没有匹配手工额度或短剧设置额度的计费调用，并以本地跨进程写锁串行预留；但有文件写权限的 agent 可修改这些文档。不使用该锁的旧实现及其他主机不参与协调。组员部署需要另行强制执行归属人的策略，才可允许计费。`rename`、`create_folder` 与 `move` 等免费资产库写入仍会改变控制台展示；描述会要求先征得同意，但本行不会强制执行。
- **类别错了只能重新生成资产** —— 资产库写方法能改名、能移动，没有一个能改它的 `assetType`。按错类别建出来的资产会一直保持那个类别，索引把它列进 `category_mismatches` 而不是提供一个修复动作。
- **工作区构建不会重新生成加载器实际导入的那个 bundle** —— `pnpm run build:lib:host` 只把本包的 TypeScript 产出到 `lib/types/`；若部署是从工作副本加载本包，宿主会一直运行旧的 `lib/index.js`，直到运行 `pnpm exec tsdown --config packages/jubian/tool-jubian/tsdown.config.ts` 重写它并重启宿主。只重启不会改变任何东西，而只改 TypeScript 会看起来已经生效、实际宿主仍在执行旧 bundle。
- **`move` 与 `rename` 收的是材质 ID，不是父资产 ID** —— 控制台自己的改名与移动是 `PUT /aigc/material/reName` 与 `PUT /aigc/material/move`，它们的 `id`／`ids` 是材质行的标识，也就是 `jubian_asset` 的 `materials` 返回的 `material_id`。传父 `asset_id` 会以未知行的身份到达提供方，回来时是某个稳定失败码，而不是可区分的「没有这个材质」。
- **组织视图只读个人资产库的文件夹** —— 读树用的是 `assetScopeType=2`，即控制台默认打开的那个范围。团队资产库里的文件夹不会出现在索引里；`create_folder` 与 `move` 仍然接受显式的 `asset_scope_type`，在两个库里都能用。
- **清单里有一行 `type` 无法识别就会让整次索引失败** —— 清单是集数映射，所以读不懂的一行会让调用停下，而不是产出一个悄悄漏掉某个资产的索引。失败会点名条目、实际读到的字段与可接受的拼写，这也让一份干净的清单不会再被报成缺少 `name` 或 `type`。
- **被拒绝的读取报的是信封，而不是字段** —— `@deepseek-ai/dsh-jubian-api` 的读取方读不懂的载荷，以及仍然装着不可读载荷的被容忍信封形态，都会以 `CONTRACT_CHANGED` 失败。传输层自己的拒绝会带一段脱敏的响应体描述；读取方的拒绝不带，因此要看远端真正发来了什么，正确手段是 `DSH_JUBIAN_DEBUG_DUMP` 文件：它为每个响应记录一行脱敏 JSONL，含该次调用的信封形态、状态、哈希与载荷。见[传输层自己的页面](../jubian/README.zh.md#dumping-responses-on-purpose)。
- **计费生图只会从部署锁定的那一行购买** —— 账户目录可能把 `gpt-image-2` 按平台列成多行、各自定价，而本插件没有在它们之间选择的规则：多行且没有锁定行时，请求体构造阶段就会失败并列出全部候选。这是刻意的——给一个默认值意味着在没人选过的平台上花真钱——但代价是：新账户一旦多出第二行 `gpt-image-2`，`image_generate` 就得等有人去锁定：在短剧设置页上选一行，或（没有那个页面的部署）在本行的 `imagePlatformId`/`imageStandardId` 里写一行。
- **选择器读的是实时账户状态，存下的锁定行不是** —— `jubianImage.routes()` 每次调用都重读目录，而 `drama` 设置段存的是当初选中的行 id。目录里消失的那一行仍会被存着，下一次计费调用会失败并列出幸存者，而不是退回到其中一行；这与锁定错行是同一种失败，也是唯一诚实的那种。
- **生图回读超时是一个结论，不是一次失败** —— `image_generate` 报 `asset_status: timeout` 而不抛错，因为计费写已被受理、账本也已记账。只有受理响应给出明确身份的新建父资产才进入轮询；缺少身份，或现有父资产的旧图，仍是未验证。调用方仍需自己回读；到底是提供方慢还是生成失败，本包无法从截止时间上看出来。
- **`upload_reference` 处理不合规图片时需要本地 `ffmpeg`** —— 提供方图片流水线要求两条边都是 16 的倍数，Node 没有内置图像编解码器，而本包不增加运行时依赖，所以已经合规的文件按原字节上传，其余文件交给外部 `ffmpeg` 重编码；该二进制按 `DSH_JUBIAN_FFMPEG`、`FFMPEG_PATH`、`MUSE_FFMPEG_EXECUTABLE`、`PATH` 的顺序解析。找不到 `ffmpeg` 时该调用返回 `alignment_required` 并给出应有的尺寸，一个字节都不会上传；它永远不会把不合规的文件送上去。
- **prepared preview 绑定在本包的序列化器上** —— fingerprint 哈希的是本插件的规范化 JSON，因此流水线 Python 客户端写出的 preview 与这里写出的 preview 不能互换，任一方都会把另一方的产物判为过期而拒绝。
- **MediaKit 系数读自未标注的目录字段** —— 实时目录以 `元/分钟(1系数)` 为 MediaKit 定价，没有给出系数字段。其规格中 1080p 的 `height` 为 4、720p 为 2，`width` 为 0，预留把该值当作系数。尚未拿已结算的 MediaKit 费用与之核对；普通 MediaKit 规格的 `width` 不为 0 或缺少正整数 `height` 时，该次转高清没有报价。大模型版按目录预留预算，实际费用以提供方结算回执为准。
- **`retry` 有前置门禁，但看不到尚未写回的费用** —— 它在发送任何请求前先读父任务与子结果，并在任务已有结果文件、有活动或成功的子结果、或已记录真实费用时拒绝。它看不到提供方还没写到任务上的扣费，所以刚失败后的重试仍然是调用方的判断。
- **端点集合是从抓包转写的** —— 每个路径、查询参数与请求形状都以抓到的证据存在于 `dsh-jubian-api`，而不是已发布的契约。提供方一变，表现出来就是 `CONTRACT_CHANGED` 或某个字段读回 `null`；验证一条新路径需要重新抓包，所以这里没有哪个方法可以当作有 schema 版本。对象存储签名是唯一的例外：它照实时 bundle 里的 SDK 复刻，并对真实 bucket 做过验证。
- **结果未知要靠账本而不是靠本包来判定** —— 超时后这一行记录 `outcome: unknown` 并抛错。只有调用方能决定要不要用同一个 key 回读，也没有任何东西会自动对账"只有 intent 没有 settle"的那条。`submit_video` 是最严格的一例：它记录这次不明确的 `PUT`、返回对账指引，并且在任何情况下都不会用同一个 key 发出第二次 `PUT`。
- **`jubian_media` 写入调用方指定的本地路径** —— `output_path` 会被解析，扩展名按下载格式修正，然后按需创建。默认下载方式覆盖该路径上的已有文件。它的 origin 白名单刻意排除了某些载荷字段返回的镜像 origin。
- **提供方的 `taskExecute` 与 `terminate` 没有实现** —— 流水线自己的客户端从不调用它们，在这里加上就只是没有证据的转写。如果哪天需要中止一个失控任务，`terminate` 就是最明显的缺口。
- **不注册系统提示词区段** —— 部署方无法在不改包的情况下调整这些工具的模型指引，提供方一旦重命名某个方法，描述会一直过时到包被改动为止。

视频提交接受每个 preview 的 Agent 估算 `estimated_cost_cny` 与 `estimate_basis`，依据项目模型的当前目录价格和用量或同规格已结算费用。剧变视频提交前没有剧变报价，估算取 `prepare_video` 的 `price_estimate`，实际扣费可能不同；任务生成后，实际费用见提供方任务行的 `real_cost`。估算用于预留额度，直到读到任务行的 `real_cost`，此后该请求按实扣结算。批量提交在任何 PUT 前预留总额。时长上限未知不会阻止正整数秒，也不授权更换当前会话选定的模型。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文：开放问题与尚未决定的探索方向。它明确不具权威性——已交付的行为、限制与既定理由以上文为准。

#### 未来：付费写的预估成本

`jubian_catalog` 的 `rate` 已经能读单个计价标准，`image_generate` 也把展示单价快照进了 intent，但没有任何方法在提交前给出整批的完整预估，描述里也没有这一步。今天想要预估的调用方需要自己用目录读取拼出来。

#### 未来：账本的对账读取

没有任何东西回读账本。一个列出"只有 intent 没有 settle"的命令，本可以在不手写扫描 `<ledgerRoot>/YYYY-MM-DD.ndjson` 的情况下回答"还有什么没定论"，但目前没有这样的表面。

</details>
