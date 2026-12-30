---
description: "Web GUI 的短剧设置：持久 `drama` 设置段（交付目录、剪映草稿根目录、交付规格、BGM 库、生图通道行）、编辑它并管理剧变项目预算的设置页，以及页面上那份只读组件清单；供短剧流水线的使用者与维护者使用。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-drama-settings

[English](README.md) | 中文

## 概述

持有持久 `drama` 设置段、编辑它的 **设置 → 短剧**页，以及页面上那份只读的组件清单。设置段承载交付与剪映草稿目录、交付规格、本地 BGM 库和计费生图通道的 `gpt-image-2` 目录行。Host 半把 schema 注册进设置服务；Client 半编辑解析后的值，并把被拒绝的写入报告出来，而不是显示成已保存。未保存项目预算时，剧变计费调用不设上限，由 Agent 判断；保存的预算仍是该项目的上限。项目工具保留已确认规格、已完成任务与版本历史。

## 目录

- [使用本包](#use-this-package)
- [迁移到另一个制作项目](#project-migration)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

本组合包的 `cordis.patch.yml` 会向 profile 插入这一行；也可以在运行 Web GUI 的组合里手动挂载同一行。Host 半需要一个已组合的设置提供方；没有它时不注册任何东西，Client 半则把该命名空间报告为不可用。

```yaml
- insert:
    - id: drama-settings
      name: '@deepseek-ai/dsh-drama-settings'
```

交付配置使用 schema 默认值，可在设置页或 `$DSH_HOME/settings.yaml` 的同一个命名空间修改。桌面配置可从 `MUSE_LOCALMINIDRAMA_URL` 读取 `standaloneStudioAddress`。先启动独立服务或已授权的 SSH 隧道，再将此环境变量设为明确的 `http://127.0.0.1:<端口>` 地址并启动 Muse，侧栏会显示「制作平台」。地址不写入设置文档，也不会转发给生成服务。

启用后，可以在对话中请 Muse 按项目编号和集号读取已保存的剧本并提出计划。`muse_standalone_episode_script` 仅在后端确认生成已关闭后读取剧本文本。在对话中审阅计划，再到平台修改记录；嵌入页无法发送对话消息或提交生成任务。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `deliveryDir` | 空 | 成片交付的绝对目录；留空表示 `<项目>/delivery`，即交付模板填充的那个根（`00成片`、`01主角`、`02海报`、`05剧本&简介`） |
| `jianyingDraftDir` | 空 | 已安装剪映专业版中设置的绝对草稿根目录；留空表示未配置，不会自动探测目录 |
| `deliverySpec` | `1440` × `2560`、`60` fps、`4.6` Mbps | 成片的分辨率、帧率与码率下限 |
| `bgmDir` | （空） | 下载的曲目落到哪里；留空时唯一来源就是已发布曲库与 matcher 自己的下载缓存 |
| `imageStandardId` | 缺省 | 计费资产图通道从哪一行 `gpt-image-2` 购买，写该行自己的 `id`；缺省表示交给通道自己判断，而那只在账户目录里恰好一行时成立 |

旧版本保存的设置段可能仍带 `seriesBudgetCents`；它照常加载，该键被忽略，之后的写入保留它不动。

### 项目圣经

桌面版配置 `localProjectOnly: true` 时，可继续编辑本地剧名、人物、美术风格、分集计划、画幅、交付规格与配乐反馈。已有供应商标识留存在原文件。剪映草稿目录和交付设置仍可在**设置 → 短剧**中修改。

桌面版启用剧变官方 MCP 后，仅已有 `project_config.json` 的项目可以设置 `changes.jubian_script_id`。使用 `drama_project` 先预览再更新，可首次绑定项目编号，也可按原编号修复 `project-bible.md`。两步各用当前 Muse 登录账号的官方密钥调用 `get_script_detail`，只读核对远端项目，要求返回的项目编号完全一致。更换登录、密钥、插件实例或本地版本后须重新预览。权限不足、编号冲突或连接中断时停止保存。桌面版禁用 `bind_only`、跨项目迁移和换绑。读取项目和普通本地编辑不会访问剧变。

关闭 `localProjectOnly` 后，可以使用以下绑定流程。已有远端项目且已核对本地工作目录归属、但目录缺少 `project_config.json` 和 `project-bible.md` 时，可用 `drama_project action=bind_only` 指定该目录与 `changes: { jubian_script_id: <已核实的ID> }`，只建立本地绑定。该操作不覆盖已有配置，不创建项目圣经，也不写预算或交付默认值。调用前核对目录实际属于目标项目，不凭目录名称推断归属。报错时先回读同一目录的配置，确认是否已创建及实际 ID 再决定是否重试；不支持硬链接的文件系统会报错。完整项目设置仍使用预览和更新流程。

`drama_project` 在已有绝对项目目录中读取、预览和更新项目。没有结构化圣经时，`read` 返回 `unconfigured`，保留旧配置并给出当前 Settings 交付默认值，不创建文件。新项目记录交付默认值。旧圣经可能带有初建时的 `initial_budget_cents` 记录；它仍可加载并校验，从不作为收费上限。已绑定项目在桌面版返回 `budget.status = unavailable`。提供项目预算读取服务的宿主还会从计费调用的授权来源读取实时 `budget` 账务。保存了额度时为 `source: project`；未保存时为 `source: uncapped`，`limit_cents` 与 `remaining_cents` 为 null。可编辑项目 JSON 不复制当前金额；工具返回的 Markdown 包含实时回读，磁盘圣经指向实际授权。通过 `jubian_budget` 或项目预算编辑器调整额度。`preview` 合并已确认的修改并列出受影响阶段；`update` 要求相同 changes/reason、精确 `expected_revision` 和匹配的 `preview_fingerprint`。

`project_config.json` 是权威数据。`project_bible` 保存风格、明确的视觉类型、比例、精确视频模型/平台/生成分辨率、独立的交付宽高/帧率/码率、灵活分集计划、可选角色身份与已确认声音描述、稳定视频包与分镜映射、已完成任务引用和版本历史。风格接受自由文本，保留已确认的自填答案。顶层 `jubian_script_id` 与 `delivery.max_effective_chars_per_shot` 继续供现有读取方使用。其他旧字段在更新后保留。已有项目和视频包绑定不能被静默替换；已完成任务引用只追加，不抹掉旧记录。

`bgm_feedback` 追加明确的用户决定，只作用于本项目及相近的 `context_tags`，不是全局黑名单。每条须包含唯一且不可变的 `feedback_id`、`track_id` 或 `source_sha256`（64 位十六进制，可带 `sha256:` 前缀）、`decision`（`accept` 或 `reject`）、非空文本标签、`reason` 和带明确时区的有效 ISO `recorded_at`。可选 `episode` 为正安全整数；`user_quote` 保留非空原话。调用方提供已知反馈时间，不得把 Agent 审美判断记成用户反馈；存储只验证字段，不验证发言人身份。用户后来明确改口时，在旧记录之后追加新 ID。原样重传同一记录幂等；改写已有 ID 的内容会失败。省略字段或传 `[]` 保留历史。反馈变更只建议复核草稿和成片，不删除已完成工作，也不授权重新付费生成。

每个角色可记录项目拥有的 `role_class`，值为 `lead`、`important_support`、`support` 或 `extra`。Host 工作流默认只为主角检索公共人物参考库，其他角色必须提供具体剧情理由；Catalog metadata 不决定角色重要性，也不授予使用权限。

`changes.delivery.draft_style` 通过相同的预览及版本保护更新，记录已确认的可编辑草稿排版。提供草稿样式节时整节替换原值；`{}` 在重新准备后恢复导出器默认，省略则保留原值。这些字段使用编辑器 UI 单位，不是正式成片像素。[渲染器参考](../tool-episode-render/README.zh.md#project-draft-style)定义可用字段及时间线优先级。记录请求字体不会下载它，也不验证资源可用性或许可；导出器报告实际回退供复核。

`changes.delivery.subtitle_visual` 通过相同的预览及更新流程，记录已确认的带版本字幕目标。提供时整节替换旧值；`{}` 在重新准备后恢复旧样式，省略则保留当前目标。[渲染器参考](../tool-episode-render/README.zh.md#subtitle-visual)定义参考画布字段及预览边界。正式成片像素与编辑器 UI 值仍相互独立；保存目标不认证输出一致，也不会令烧录字可编辑。

`changes.delivery.subtitle.require_speech_coverage` 和 `require_no_punctuation` 分别启用字幕归档核查。通过预览和更新设置，省略的规则与既有字体样式继续沿用。重新准备时间线以记录选定要求。

`changes.delivery.require_source_review` 要求归档前核对当前分包及选源证据。`changes.delivery.audio.require_music_decision` 要求明确配乐决定并核对实际混音。通过预览和更新设置各项规则，修改音频规则保留已有增益。

`visual_medium` 接受 `animation_3d` 和 `photorealistic`，与自由文本 `style` 独立。3D 漫的草稿和成片不新增片尾或水印；仿真人保留二者。旧项目缺值时保留缺值并明确提示类型未确认，沿用旧版带标识交付，绝不从风格文本或比例猜测。类型变化写入版本记录，并提示复核资产、镜头、视频、草稿和成片阶段，不删除已完成任务。[项目圣经技能](../skills/skills/tweet-drama-project-bible/SKILL.md) 负责明确选择，[渲染器](../tool-episode-render/README.zh.md) 负责时间线快照与交付规则执行。

每个角色的 `voice_profile` 可用 `reference_audio`（HTTPS URL）、`reference_audio_asset_id`、`reference_audio_sha256`（64 位十六进制）和 `reference_audio_duration_seconds`（实测，大于 0 且不超过 15）绑定已认可音频资产。替换已绑定参考须同时提供四项；更换服装或省略声音字段会保留当前声线。在已预览的更新中设 `reference_audio: null` 会删除这四项引用，保留描述和说话人 ID，落盘不存 null。旧的未绑定路径或 ID 参考仍有效。[声音连续性技能](../skills/skills/tweet-drama-voice-continuity/SKILL.md) 负责音频库回读、样本认可和原卡绑定；存储这些字段不验证远端媒体，也不能替代实际听音。

`voice_profiles` 保存同一 `character_id` 在童年、成年等不同人生时期的独立声线。每项包含唯一且非空的 `voice_period_id`、可选 `label` 及相同的平铺声音字段；新时期须提供 `description`。更新按时期 ID 合并，保留其他时期和旧 `voice_profile`。省略该数组或传 `[]` 不删除时期。`reference_audio: null` 只清除该时期的引用字段。服装和情绪变化不代表不同声音时期。删除检查分别报告每个仍引用资产的时期。

工具在项目独占写入锁下原子替换 JSON，再原子替换派生的 `project-bible.md`。两次替换均请求 `0600` 权限，使用共享的原子重命名操作，遇到 Windows 临时干扰时有限重试。绑定官方项目时，每次重命名 JSON 前都会核查本地授权是否失效。持续失败会保留原目标文件内容。含符号链接或 junction 的路径被拒绝。文件版本过期、预览被改、字段无效或锁被占用时，两份输出都不改变。JSON 提交后 Markdown 渲染失败时，错误给出已提交版本；重试前先读配置。遗留 `.project-bible.lock` 需检查后才能手工删除。视频选择仍须由实时剧变目录及准备工具验证；存储的声音指导不保证提供方能强制相同生成音色。

<a id="project-migration"></a>
### 迁移到另一个制作项目

关闭 `localProjectOnly` 且用户明确要求迁移到另一个剧变项目时，先核实两个远端项目 ID，再预先创建空的独立本地目标目录。调用 `drama_project action=preview`，将 `project_dir` 设为目标目录，传入 `migration_from: { project_dir: <来源目录>, script_id: <来源ID> }`，并将 `changes.jubian_script_id` 设为不同的目标 ID。应用预览时使用相同的 `migration_from`、changes 和 reason，以及返回的 `expected_revision` 与 `preview_fingerprint`。预览同时绑定来源修订；来源数据变化后须重新预览。普通更新仍拒绝替换已有项目绑定。

迁移以可移植的创作、生成、交付与分集设定、稳定角色身份及声音描述初始化目标，排除来源资产 ID、音频引用、视频包绑定、已完成任务、预算记录和版本历史。来源目录保持不变。迁移不复制或创建远端项目、资产或分镜；绑定前须另行核实并登记目标项目的引用。回读目标的 `jubian_script_id` 并核对目标映射后，才从目标目录继续制作。

### 设置页

生成草稿前，Agent 无参数调用 `drama_draft_dir`。ready 结果以 `path` 返回本机已有、可读写的编辑器绝对根目录；空设置返回 `unconfigured`。路径缺失或失效时，用 `ask_user_question` 询问本机编辑器实际草稿根目录。把回答作为 `path` 传入后，工具验证目录、以修订号保护只保存 `jianyingDraftDir`，并回读确认。生成器使用返回路径且拒绝覆盖已有草稿；有效设置不重复询问。此前的写作和制作步骤不依赖此设置。

**设置 → 短剧**显示交付目录、剪映草稿根目录、四项交付规格和配乐库。剧变服务可提供资产图生成通道和项目预算组。每组显示的都是解析后的值，路径框留空即表示使用 schema 默认值。剪映专业版草稿根目录的默认值是未配置，占位符提示填写软件里设置的真实目录，不显示其他人的路径。

**保存**把表单编译成一次原子的命名空间写入，并报告结果：`已保存。`；宿主保留了另一个设置段时给出失败行；某个数字字段或资产图通道无效时给出对应提示（这种情况一个请求都不发）。**恢复默认**一次重置当前显示的字段。项目预算组需要 `jubianBudget` 服务，资产图通道需要 `jubianImage` 服务。已经等于默认值的字段保持清空状态，而不是存一份默认值的副本，因此用户层永远不会说出它并不表示的意思。设置为只读文档时两个按钮都禁用，并说明原因。

项目预算组读取精确剧变项目 ID，显示实际总额度、已花和预留，使用聊天相同的带修订保护的授权写入方保存用户填写的新总额度。未保存额度的项目显示不设上限，其收费调用不受上限限制。保存后下一次计费立即生效，无需重启；保留已有消费，并拒绝过期版本或低于已记账消费的额度。刷新会重新读取实际数据。恢复 Settings 默认值不会清空项目授权。

### 资产图生成通道

账户目录把 `gpt-image-2` 按平台各列一行、各自定价，而计费的 `image_generate` 拒绝在它们之间替人选：没有锁定行时它会失败并列出全部候选。这一组就是用来锁定的。下拉里除了「不指定」，每个 `gpt-image-2` 行一项——`KU_AI · 0.12 元/条 · #66`——实时读自 `@deepseek-ai/dsh-tool-jubian` 持有的 `jubianImage` Remote 命名空间，因此读取背后的令牌不会进入浏览器。设置段里锁定、而目录里已经没有的那一行仍可选，显示为 `#66（当前目录里没有这一行）`；保存永远不会把它丢掉：这个页面读不到的清单，不是清掉别人已经做过的选择的许可。已启用通道服务时，页面会分别显示读取失败和目录为空的情况。

在这里锁定一行优先于工具行自己的 `imageStandardId`/`imagePlatformId` 配置，因为只有这个页面能把每个候选的单价摆在人眼前。

### 组件清单

页面最后是按流水线顺序排列的组成，以及只读插件清单此刻对每个包的结论：`@deepseek-ai/dsh-tool-shot-script`（`drama_shot`）、`@deepseek-ai/dsh-perception-bgm`（`bgm_match`）、`@deepseek-ai/dsh-tool-bgm-compose`（`drama_bgm`）与 `@deepseek-ai/dsh-tool-episode-render`（`drama_render`）。匹配器是独立插件，不属于短剧包；行文案如此说明，而 BGM **目录**仍是它上面的一项独立设置。

镜头脚本行显示“镜头脚本检查与分包建议（drama_shot）”。Muse 短剧模式配置其[提示型检查模式](../tool-shot-script/README.zh.md#review-modes)；设置页不选择此模式，也不把内容警告变成阻塞检查。

每一行带一个状态：已加载、启动中、加载失败、按条件加载、未加载、清单里没有，或无法查询。页面通过 `ctx.get` 读取 `pluginInventory`——宿主那份只读的 Loader 与 preset 投影——因此该命名空间是可选的：没有组合插件清单的部署对每个包都显示无法查询，并附上「这些包随 short-drama preset 或宿主 cordis patch 加载」的说明。沉默永远不会被渲染成「已加载」。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内幕——点击展开</summary>

Host 通过 `dsh-tools` 的 peer 依赖导入 `defineTool`，由部署提供工具注册表使用的同一实例。Client 与纯类型导入仍属于开发依赖。

| 文件 | 作用 |
|---|---|
| [`src/settings.ts`](src/settings.ts) | 两个编译面共用：命名空间、字段名、默认值，以及 Host 注册、浏览器校验所用的 schemastery schema |
| [`src/project-bible.ts`](src/project-bible.ts) | 权威项目数据、版本保护的变更预览及可读 Markdown 渲染 |
| [`src/index.ts`](src/index.ts) | Host 半：导出该行自己的 `Config`，并在 `ctx.inject(['settings'])` 下调用 `settings.configure({ auto: false })`——命名空间 `drama-settings` 由 settings 服务拥有 |
| [`src/client/index.ts`](src/client/index.ts) | Client 半：一次 `ctx.configForms.get('drama-settings')`、字典、设置页注册，以及可选的清单与生图通道探针 |
| [`src/client/section.ts`](src/client/section.ts) | 页面的草稿编译器：表单值到设置段、设置段加当前值到路径操作，以及「写进去了没有」的判定 |
| [`src/client/routes.ts`](src/client/routes.ts) | 页面读到的计费生图行：一次 `jubianImage.routes` 回答的含义，包括它可能「没有行」的两种情形 |
| [`src/client/components.ts`](src/client/components.ts) | 组成生产的那些包，以及从一次清单回答折算出每行状态的过程 |
| [`src/client/DramaSettingsSection.tsx`](src/client/DramaSettingsSection.tsx) | 设置页组件，含通道选择器与组件清单 |
| [`src/client/locales.ts`](src/client/locales.ts) | 页面的文案，包括每个组件的职责与每个状态标签 |

页面通过 `ctx.slots.inject` 注册：它会等待设置外壳声明该槽位，并在声明崩塌时移除贡献。

Client 构建从已声明的 `@deepseek-ai/dsh-typert-protocol` 构建依赖内联 `RemoteError`。构建产物冒烟测试 `tests/built-client.e2e.ts` 使用随包平台模块，通过生产模块表激活生成的 `lib/client.js`；Client 构建后，在仓库根目录运行 `node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts packages/drama/drama-settings/tests/built-client.e2e.ts`。缺少 Client 产物时此测试跳过。

写入结论是读出来的，不是假设的。写入被拒绝时设置作用域不抛异常——它恢复宿主的当前状态后正常返回——所以 [`section.ts`](src/client/section.ts) 把解析后的设置段与目标设置段比对，用的正是页面渲染的那份快照：没写进去就报告失败，写进去了就报告宿主实际存下的值。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当上面的界面不够用时读这些页面。它们从本包的设置段走到持有它的接缝，以及读取它的各行。

- [设置子系统参考](../../../docs/subsystems/settings.zh.md) —— 命名空间注册、默认值 → 组合基础层 → 用户层的解析顺序，以及页面写入所经的浏览器传输。
- [ui-settings](../../client/ui-settings/README.zh.md) —— 本包从其 `configForms` 读取自己的表单，并注册进它的设置外壳。
- [drama-gate](../../guard/drama-gate/README.zh.md) —— 拥有流水线硬规则的工具分发门禁。
- [dsh-tool-jubian](../../jubian/tool-jubian/README.zh.md) —— 持有本页列出可购行所经 `jubianImage` 命名空间的包，也是 `imageStandardId` 配置作为兜底锁定的那个工具行。

-----

<a id="model-experience"></a>
## 模型体验

### settings 与 tools 可用时的工具 schema

#### 模型看到什么

两个服务都已组合时，本包提供 `drama_draft_dir` 和 `drama_project`，见[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-drama-settings)。启用独立平台时也提供 `muse_standalone_episode_script`，按项目编号、集号和可选字符偏移读取剧本，并在已记录的工具结果中返回。本包不添加系统提示词。

#### Token 影响

已注册工具增加固定的 schema 开销。Settings 值与项目数据不进入工具定义。可选的分集读取工具每次最多返回 12,000 个 UTF-16 代码单元的剧本文本。

#### KV Cache effect

已注册定义形成稳定的重复前缀。挂载、卸载或改变工具定义可能改变该前缀；编辑 Settings 或项目文件不会改变这些 schema。

### 草稿目录工具结果

#### 模型看到什么

`drama_draft_dir` 通过已记录的工具结果返回含 `status` 和 `path` 的 JSON。空设置返回 `unconfigured` 与空路径；有效且已存在的编辑器根目录返回 `ready` 与规范化后的绝对路径。保存只改变 `jianyingDraftDir`；工具不创建目录或草稿。

#### Token 影响

每次调用追加简短的状态和路径结果。结果长度取决于宿主路径；设置页编辑的值只有被工具读取后才直接影响 token。

#### KV Cache effect

工具结果追加到 transcript 并保留已有前缀。目录编辑改变后续结果的 token；它不替换已记录结果，也不发起单独的模型请求。

### 项目圣经工具结果

#### 模型看到什么

`drama_project action=read` 用 `project_identity.source = local` 标明来源为本地目录。只有 `project_config.json` 明确记录了 `jubian_script_id`，`project_identity.jubian.status` 才为 `recorded`，并附上对应的 `script_id`。缺少该字段时状态为 `unbound`。即使项目圣经为 `unconfigured`，目录也可能已有绑定。此次读取将 `account` 和 `video_project` 标为 `not_checked`。账号归属与对应的 Muse 视频项目需要另行核实。`drama_project` 返回当前配置、项目路径、精确文件修订与当前 Settings 默认值。预览增加拟议配置、审阅指纹、变更字段、受影响阶段和可读 Markdown；更新返回已提交配置与新修订。迁移还返回来源目录、项目 ID 与修订、目标 ID、继承字段和排除的记录类别。结果使用标准 JSON 文本展示。[项目圣经技能](../skills/skills/tweet-drama-project-bible/SKILL.md) 持有集中启动询问与现有剧变流程。

#### Token 影响

调用追加随数据变化的 JSON。配置长度随角色声音档案、稳定包映射、已完成任务、配乐反馈和修订历史增长；预览还包含拟议配置及其 Markdown 投影。

#### KV Cache effect

读取、预览和更新结果追加到 transcript，不替换此前结果。项目或 Settings 改变影响后续结果的 token；本包不发起独立模型请求。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制标出本包有意不完整、或需要运营者配合的地方。它们是当前约束，不是任务清单。

- **项目预览报告影响但不改变制作状态**——流程持有 stale 阶段对账和真实媒体 QA。项目工具记录目录选择与已确认声音指导。官方项目核验只确认读取权限，不授予付费权限，也无法保证原生生成音色固定或支持参考音频。
- **设置页接受路径字符串** —— 不检查存在性，也不展开环境变量。`drama_draft_dir` 在返回路径供生成使用前验证宿主上的草稿根目录；这不能证明编辑器实际配置使用了哪个目录，因此该位置由用户提供。单集渲染器不创建原生草稿。
- **交付变更不会重写已有产物** —— 明确修改类型或画布后，重新准备时间线并重建受影响的草稿与成片。源素材保持不变；交付规则只控制新增片尾和水印。渲染器继续使用自己的码率下限。
- **默认值属于本包** —— 想要不同默认值的部署要改 schema；这个命名空间的组合没有声明 `base` 层，所以每个默认值只有一处出处。反面是升级可能改掉某个部署正在依赖的默认值，这也是页面把每个解析后的值都显示出来的原因。
- **路径框留空会清除其覆盖值** —— 解析后的 `deliveryDir` 表示 `<项目>/delivery`；解析后的 `jianyingDraftDir` 仍为空，不能因此认为已找到本机安装的剪映目录。这个页面不拿路径对宿主文件系统作校验。
- **组件清单的可信度取决于它所读的清单** —— 状态来自 `pluginInventory`，而部署未必组合它；那时页面对每个包都报无法查询，而不是做任何假设。即便有清单，如果某个包实际挂载的模块说明符与列出的不同，它会显示为「清单里没有」；只带条件的 preset 行显示为「按条件加载」，因为这个判断归 Loader。多个组合都点名同一个包时（两个 preset，或 preset 与宿主 Loader），由带 fiber 状态的那一行作答，因为已挂载的组合才是会话能跑的组合；页面每个包只显示一行，不说明它来自哪个组合。
- **通道选择器的可信度取决于目录读取** —— 行来自 `jubianImage` 命名空间，它属于 `@deepseek-ai/dsh-tool-jubian`；未启用通道服务时隐藏选择器，已启用时会显示目录读取失败的原因。存下的锁定行不受这两种情况影响：页面读不到的东西，它也不会去清掉。
- **写入时不拿存下的行 id 去核对目录** —— schema 接受任何正整数，因此直接写进文档的行 id 即便账户从未列过它也会被存下。它会在下一次计费调用处明确报错：列全部候选，而不是从不存在的行购买。
- **组件清单说的是包，不是能力** —— 它只说明生产由哪些插件组成，不说明后续某一步一定会成功：`drama_render` 已加载不等于交付规格可达，而行里的职责也只是一句话，不是实时配置。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>

**Runtime invariant:** 不发布运行时不变量配套入口，因为这一行不拥有独立生命周期事件流：它只注册一个设置命名空间，以及一处注册进并非自己声明的槽位的贡献，而 HMR 安全测试证明销毁会移除这两者。
