---
name: tweet-drama-background-render
description: Use when 剧变生成视频需要转高清（默认 MediaKit），或 3D 动画、仿真人短剧需要后台合成、试听配乐、检查最终输出或批量导出。
---

# 后台成片

## 剧变视频转高清

用户要求高清，或项目已有覆盖本批视频与费用的明确高清授权时，Muse 自行完成下列流程，不逐条重复确认。仿真人剧默认使用已认可原片，转高清只作可选提示，不因画质判断自动购买。只要求新增能力不等于已指定本次付费素材；未明确的视频范围先查项目和任务。仅有 `needs_upscale=true`、720p 源片或 1080p 导出尺寸不构成高清付费授权。

使用现有 `jubian_video method=upscale`，先用 `jubian_catalog method=models, task_type=20` 读取实时高清目录；未另选时默认 MediaKit，SeedVR2 等其他模型须显式指定，模型、通道、分辨率和计价行仍须来自本次真实目录，不抄历史选择器或固定单价。按项目已有选择和明确授权选用 `model_id`、`platform_id`、`resolution`，必要时用目录模型计价行的 `standard_id` 查询 `rate`。工具按当前目录报价预留预算；目录或报价不可用时报告真实缺项，不猜价格，也不改用新建分镜生成或本地放大冒充高清。默认 1080p 是目标规格／上限，不保证精确 1080×1920；保留提供方报告的实际输出尺寸，不能把目标名称当成实测尺寸。

用户指定剧变普通高清时，在原生工具传入 `upscale_provider="jubian"`。有单独批准的高清额度时，用 `jubian_budget update_upscale_batch` 登记本批原任务和总额，用 `refresh_upscale_batch` 对账。手工转过的镜头也按原结果查单，核实后复用。原单在途时继续查原单，来源或费用待确认时先处理其他镜头。

1. 先按 [已有视频清点与补下载](../tweet-drama-project-inspect/SKILL.md#已有视频清点与补下载)核对真实分集和原卡，用 `jubian_video method=sources` 找到本卡已有来源，不只按 `EPxx-Pn` 父任务名筛选。默认从归属本卡、已成功且有输出 URL 的候选中选择最新来源；优先按提供方生成时间倒序，缺少时间时用任务 ID 倒序。不能把别的分集或卡当作“最新”来源；查询不完整时保留已核实来源和缺口。已有当前来源的成功高清结果直接复用；有未结束高清任务则继续查询，不重投。
2. `upscale` 输入是源任务 `task_id`，由工具回读来源身份。工具按提供方创建时间倒序读取子结果，选首个带视频 URL 且未标为未完成或失败的结果，使用它的当前 `video_url`，包括最新去字幕后的版本；不再优先退回 `base_video_url`。保留源任务、子结果和 URL 记录，无需因多个候选结果再向用户询问。聚合父任务含其他卡的结果时，须能精确定位本次选定子结果；无法定位则报告，不冒用同父任务的其他卡。用户明确指定旧版本时遵从指定；工具不能精确定位该版本则报告，不冒用默认来源。
3. 对已核对来源调用 `jubian_video({method:"upscale",task_id:<源任务ID>,task_name:"EP01-P1-HD",idempotency_key:<本来源固定键>})`，遵守既有项目预算、审批与账本规则。保存 `outcome`、原 key 和 `accepted_task_id`；`accepted` 只表示受理。结果未知时保留原 key，对账或查询，不能换 key 再买一次；不以 `retry` 自动重投付费处理。
4. `accepted_task_id` 非空时，用它启动 `jubian_watch({task_id:<高清任务ID>,stage:"upscale"})` 并保存返回的 `job_id`。用 `job_output(job_id=..., wait=true)` 收取结果；后台查询期间继续独立工作，不用模型轮次忙轮询。重启后用已保存的高清任务 ID 查询 `jubian_video task/subtasks`；缺少受理 ID 时用原账本和源任务结果对账，不虚构任务 ID。
5. 从后台结果或高清任务 `subtasks.rows` 确认当前高清任务已成功、结果属于本任务、当前高清 URL 非空且有转高清记录（`last_task_type=20` 或 `hd_count>0`）。满足这些条件就直接采用当前高清 URL，并在交付或后续流程需要本地文件时用 `jubian_media method=download, media_kind=video` 下载；不退回 `base_video_url`。保留任务 ID、原 key 和结果路径供恢复；pending、failed、unknown 或缺少输出地址时继续查询或报告失败，不当作完成。
6. 高清任务完成时报告来源、目标规格、实际尺寸（未提供就注明未知）、费用口径和是否替换原片；默认不覆盖已认可版本。状态成功只证明任务完成，不证明画质改善或精确达到目标像素。无需为高清另设人脸、文字或音画质量门禁；用户要求质量检查时再追加，不因此重复付费。后续合成或交付沿用该流程已有的媒体检查，不把高清成功代替成片验收。

只做视频转高清时交付成功的高清视频及来源记录，不进入后面的整集成片流程。整集渲染规则只适用于单独请求的合成任务，不作为采用高清结果的前置条件。

## 整集成片

历史会话续做或 Muse 更新后，先重新读取本技能和当前 `drama_render` schema；旧手写 ASS、FFmpeg 命令或历史绝对字体路径不会自动采用当前产品默认。整集直出优先走 `drama_render subtitles → prepare → render`，以 prepare 返回的真实候选字幕和同一时间线制作 MP4 与草稿；源画面字幕有覆盖计划时按下述 resolved SRT 与报告操作。仅当工具确实缺能力时才采用替代方案，记录具体缺口并核对实际字幕、字体、位置和适用片尾效果，不把手写命令当作产品默认已生效。此指导不拦截任意手写命令，不新增用户审批步骤。

用户只要求剪映草稿时，使用[剪辑与字幕技能](../tweet-drama-draft-build/SKILL.md)：Windows 通过同一 `jianying_draft` 的 `audio_mode: "embedded"` 保留视频原声，BGM 独立添加，字幕复用同源云转写时间轴并对照剧本纠字，片尾仅在 `9:16` 草稿末尾追加，`16:9` 不追加。不要为了加字幕、配乐或证明草稿可用而先合成整集 MP4，也不把整集 WAV 替换原声或预混 BGM 当作默认草稿流程；Mac 与旧独立音轨请求的范围见该技能。下面的编码流程仅用于用户需要成片的任务。

只消费内容审核通过的剧变结果和实际发声字幕。pending 只能做标注“未完成，非最终交付”的草稿/预览，模型安排后续查询与来源替换；最终必须 clean 或 not_required，未知或失败不可放行。对实际选用文件审核残字、损伤、分辨率及音画，不能只信成功状态或 URL。按来源映射硬切拼接；动作描述不得成为字幕。

输出最终 MP4、同名 SRT、渲染日志和可编辑草稿。渲染前用 ffprobe 校验每段真实时长；渲染后检查总时长、音视频流、黑帧、静音、**首/中/尾各抽一帧真实解码**和字幕 cue 越界。**元数据不算证据**：容器里的时长、帧率、码率在一份大量丢帧的成片上照样正常，`drama_render verify` 的 `decode_probe` 与 `render_episode.py` 的 `assert_decodes_throughout` 都会在首、中、尾各解一帧，任何一处解不出画面就判失败。编码失败时保留中间文件，只重跑失败集。

现有生成字幕的切点失效时，若已取得当前各镜声音的同源对齐，向 `drama_render prepare` 一起传 `lines`、`alignment` 和原 `subtitle_srt`。每镜对齐须带当前声音的 `source_sha256`。工具最多重建一次，保留原字幕及回执，文字和顺序一致且新时钟复验通过后才使用。没有同源证据或需要改词时保持待核，避免猜整体偏移。

## 源画面文字与字幕叠加

完整审看入口优先使用当前会话提供的 `video_source_review`，否则使用已启用完整模式的 `video_inspect`；下文的 `scan`、`next`、`observe` 和补采时间均作用于这个完整入口。普通creation会话保留原 `video_inspect` 的抽样及视频转剧本能力，不能把旧抽样结果当作完整源复验，也无需另开会话或让用户切换预设。

对本集选源清单的实际 `video` 路径运行 OCR 和审看。若已 `prepare`，使用 `clips[].source`，每包都在同一个路径完成检查。渲染生成的 `video/NN/shot_NNN.mp4` 供编码使用，即使字节相同也有独立的文件身份。启用 `require_source_review` 时，先用 `video_ocr` 按 0.5 秒间隔读取全源。查看原始文字行和时段，再把待核时段的时间或实际处理前后区间一次传给完整审看的 `scan.timestamps_seconds`，按 `next` 和 `observe` 实看记录。疑似对白烧字须对照同源 SRT。招牌、物件文字与合规水印需要据图判定。OCR 失败、漏扫和噪声都不足以决定清理，禁止因此购买去字或重生成。

确认源分包有应去除的烧录对白时，先复用同一原片已复验的干净输出。新镜头用 `jubian_storyboard method=erase_subtitle`，传原 `task_id`、实际 `video_width/video_height` 和固定的 `idempotency_key`。默认省略模型、渠道和人工估价，按剧变羽点、剧变火山、Muse 网关火山的顺序选路。只允许免费处理时，按下文免费路线指定实时模型与平台并传 `only_if_verified_free=true`。此顺序仅用于擦除字幕；转高清沿用上文的模型与报价规则。

换路前先查原单。剧变返回 `accepted_task_id` 后保存，用 `jubian_watch stage=erase_subtitle` 和 `job_output` 读取原操作的成功子结果，再用 `jubian_media download resume=true` 下载。网关返回 `processing_job_key` 后保存，用 `jubian_media status` 后台查原任务，完成后用 `download_processed`。已受理、排队、超时、状态未知或缺回执时，保留原 key 与任务编号并继续其他镜头，避免为同一镜头重复下单。

仅在前一渠道确认不可用、明确失败或实看有残字、画面损伤时，才在原预算内尝试下一渠道。需要指明路线时，剧变羽点用 `model_id=quzimuToB`、`platform_id=YU_DIAN`，剧变火山用 `model_id=ark-erase-video-subtitle-pro`、`platform_id=AI_MEDIA_KIT`，Muse 网关火山用 `erase_provider=muse_gateway`。三路都无合格结果时，再查独立免费路线。当前工具只认可实时目录中的 `ark-erase-video-subtitle-pro / AI_MEDIA_KIT / 67` 精确匹配零元；显式传该模型和平台并设 `only_if_verified_free=true`。若该原片已试过同一渠道和规格，就复用原结果；没有独立可用的免费路线时记录原因，进入局部处理。区域模型需要位置时，从源帧取得坐标。

输出与原片分别留下载回执。复看原问题区间的残字、人物、纹理、动作与音画；通过后用处理片作画面，保留原分包独立原声。剧变清理结果记 `subtitle_cleanup=clean` 和 `subtitle_erasure: {stage:"erase_subtitle",source_task_id,operation_task_id,result_id,output_url_sha256,download_receipt_path}`。网关结果记录 `provider:"volcengine-mediakit"` 和真实 `processing_job_key` 替代剧变两个结果编号，原任务身份取自下载回执。两类结果均以返回的 `source_sha256` 填输出地址摘要，原片回执填 `original_download_receipt_path`。无须去字的干净原片记 `not_required`。

正式与免费路线都有明确终态后才考虑局部处理。保留原片、原声和处理前后独立抽帧，复看整段字幕区和人物。通过时记 `subtitle_erasure: {stage:"local_erase",route_version:2,yudian:{status,reason},jubian_volcengine:{status,reason},gateway:{status,reason},free:{status,reason},intervals:[{start_seconds,end_seconds}],original_review_frame}`，各通道 status 取 `unavailable`、`failed` 或 `rejected_quality`，处理后抽帧写在 `review_frames`。仍有残字、画面损伤或证据不足时，记录本集待修包与秒点，暂停该集叠加新字和交付，继续独立分包。

明确保留已有对白字时，写项目内 `subtitle_plan`：`schema_version: 1`，`decisions` 每项包含 `shot`、当前源文件 `source_sha256`、镜头内 `start_seconds/end_seconds`、实际画面 `text`、`action: "retain_embedded"`、`reason`，可选 `evidence_paths` 指向真实 OCR 或抽帧文件。区间是镜头内时间，不是整集时间；只有整条 cue 被已确认的同文区间覆盖才跳过后加字幕，局部重叠与文字不符保留提醒，不猜词级切点。计划是调用方决定，不是 OCR 检查或人工验收凭证。

沿正常 `prepare` 使用相同选源与时间线；`render` 传原 SRT 和可选 `subtitle_plan`，工具另存实际叠加的 `resolved-overlay.srt` 与 `decision-report.json`，不改原 SRT。仅需先生成草稿时，可用 `drama_render method=subtitle_overlay`，传同一 timeline、subtitle_srt、subtitle_plan；可选 `output` 指定新的导出 SRT，已有文件不覆盖。给 `jianying_draft` 的 `subtitle_srt` 必须使用结果中的 `resolved_srt`，同时传 `subtitle_overlay_report` 为对应报告路径，不能又把原来全部 SRT 叠回去。

交付说明区分后加字幕与源画面烧录字：后者不能变成可编辑字幕，也不能由 ASS 或剪映字幕样式统一字号、位置与标点。保留烧字时明确列出这些镜头和局限，不能宣称整集字幕均可编辑或样式完全统一。需要全片统一样式时先展示无字素材方案与当前候选，不自动购买去字或重生成。其余后加字幕沿项目已认可样式，实际抽帧核对单行、无标点、大小与位置，而不是只验 SRT 文本。

## 视频禁用标签

开工先用 `drama_video` list/inspect 查本项目标签；ban 至少给一个自由可读 labels（如“人物对调”），reason 可选，不要证据。SHA256 标记具体字节版本，同字节副本也禁用。标错用 unban；查询无标签或解除禁用不等于审核通过，不替代下面的 hashreview。禁止改用通用 FFmpeg、项目手写 render 或复制旧成片绕过禁用。

`scripts/render_episode.py` 在任何 FFmpeg 前检查实际 `video/NN/shot_NNN.mp4`，无需选源审核 manifest 才能识别禁用；旧缓存缺来源哈希或来源变动时重建，发布最终路径前重查源和结果。失败不覆盖已有成片。检查只覆盖该项目官方执行路径，不拦截任意外部命令；历史成片缺来源映射时不能凭查询无禁用宣称通过。

## 审核证据绑定

复用剧变生成分包时，一包完整成片对应 `shots` 的一个输入，填实际的 `package`。包内分镜用原片时钟核对，不为了字幕把已验的包拆成多份新源。确实要剪片时用现有局部裁切工具保留原片和正式回执。首次下载即用 `jubian_media download resume=true`，以返回的实际文件和下载回执为准。同一分镜有多个回片时，调用 `drama_repair_clip` 同时填写当前选片的路径和 `expected_input_sha256`。原片和供体先落实路径，再修音、转写和审看。

单包返工重做整集时，从上一版 `editing/NN-sources.json` 派生 `shots` 清单，仅替换明确返工的包。其余镜头保留原路径，把上一版的 `sha256` 和已记录的 `audio_sha256` 分别填入 `expected_video_sha256` 和 `expected_audio_sha256`；未换原声且音画来自同一文件时可用同一摘要。`prepare` 会校验这两项可选摘要，防止整集重建时退回旧片或旧音轨。

使用当前渲染工具前读取 schema 和 prepare 输出。prepare 的 `shots[]` 每行在有显式 package 映射且 `episode_packages/NN/package.json` 存在时记录 `package_sha256`（不是顶层字段）。审核记录的 `package_sha256`、该选源行的值与当前 package 文件字节 SHA256 必须一致；`video_sha256` 独立匹配实际选用视频，并保留内容、字幕清理及抽帧证据。审核者须对照当前 package 检查实际视频，不能机械复制新哈希来批准旧视频。package 任何字节变化（含格式化、同镜头数重编译）都保守要求重新核验证据；缺证据保持 review，不标 completed。

选用去字幕后的画面并保留原片声音时，审核记录同时保存所选画面的 `video_path`、`video_sha256` 和独立原声的 `audio_path`、`audio_sha256`，再在 `prepare` 的分包来源中显式填入两条路径。剪映草稿应使用 `prepare` 生成的同一份独立主音轨。无审核记录可先做工作预览，另用原声但缺来源审核时停止归档。技术复验仍需配合内容听看。

启用 `delivery.require_source_review` 的新整剧，在正式归档前逐包保留实际选片的 `review_frames`，并在 `content_review` 记录人物身份、服装、场景、道具、动作和对白、可见损伤、镜头衔接、角色声线和说话人、音画同步、敏感画面。分别对应 `identity`、`wardrobe`、`scene`、`prop`、`action_and_dialogue`、`visible_artifacts`、`continuity`、`voice_and_speaker`、`av_sync`、`sensitive_content`，已逐项通过才写 `pass`。原片烧录对白已确认无残留才写 `embedded_subtitles: "absent"`。跨包衔接、人物口型和敏感动作区间看连续画面与原声，仅抽一帧或任务成功不够。局部被挡住或颜色接近时，按[审片证据与返工](../tweet-drama-core/references/production-quality.md#审片证据与返工)补看后再判断。发现可定位的缺陷只修受影响片段，回看切点和字幕后再归档。

完成观察后用 `observe` 的 `source_records`，续做时可用同会话的 `status` 传入 `review_id` 和 `include_source_records: true` 取回。从中选择完整覆盖的 OCR 和 `inspection` 引用，以 `prepare.clips[].source_sha256` 对应实际选片，写入 `reviews/epNN-pNN.json` 的 `source_qa.selected`。多次 OCR 扫描按实际覆盖选取有序分段。逐时段补写看过的文字判定与帧号。处理片还需原片记录和实际处理区间的前后观察。缺少观察时只补相关时间，再读取新记录。缺少可信内容结论时保留待核，继续独立镜头。路径和文件不变时复用本会话已完成的扫描；换片时按新源重新核验。现有授权无需重复确认。

真人写实剧先用已有源片核对每个入画主角首个能看清脸的画面。并排看当前项目正式角色图，在完整审看工具的每帧 `observe.character_checks` 记录角色标识、参考资产 ID、可见依据，以及 `match`、`mismatch` 或 `needs_review`。缺正式参考或始终看不清时保留 `needs_review`。复看后更新原帧同一角色的结论。出现 `SOURCE_QA_CHARACTER_IDENTITY` 时先核对该分包的正式素材版本、原始任务回执及实际源片，按已有授权局部修复并复验。其他分包继续各自复验。

## 媒介与交付策略

项目用 `project_config.json` 的 `project_bible.visual_medium` 明确选择 `animation_3d` 或 `photorealistic`，原有自由文本 `style` 保留。`prepare` 将所选媒介与 `width`、`height`、`fps` 写入时间线的 `delivery`。`animation_3d` 的草稿与成片只交付正文，不添加 AI 水印、2 秒末帧、片尾音或特效，不读取或生成片尾素材；正常字幕、正文声音与 BGM 保留。`photorealistic` 的两份交付都保留右下 AI 标识与 2 秒片尾。此策略不移除源文件中已有的标记。

Python 入口从项目字段或时间线快照读取明确媒介；两者都存在时必须一致，冲突要求重新 `prepare`，无效显式值直接报错。两处都缺失时明确警告并保留旧版的 2 秒片尾和 AI 标识，不从风格文字、模型名称或横竖比推断。3D 时间线的 `body_end` 必须等于正文末尾，已有片尾标记须回到选源和 `prepare` 修正，不能直接当正文输出。

`delivery.width/height` 必须是正安全偶整数，`fps` 为 1–240 的整数。Python 同时兼容旧 `canvas: {width, height}`；它与快照尺寸不符时拒绝，缺少快照时保留原 `1440×2560 @60fps` 默认。交付尺寸不改变源媒体原生分辨率。ASS 设计画布按交付横竖比设置、短边固定 1080，字幕边距与水印位置随画布调整。

## 已确认交付样式

SD2.5（Seedance 2.5）默认使用通过内容审核的原片合成，不自动调用或等待付费转高清。needs_upscale 只是分辨率差异提示，不是原片禁用或必须购买后处理的判定；其他模型也不得仅凭该字段自动付费。仅在用户明确要求或项目已有明确高清授权时执行。用户确认的普通导出尺寸可以通过常规缩放实现，但要如实区分源分辨率、导出尺寸与高清增强，不冒称提升了原生细节。此规则优先于旧工具的强制高清提示，内容及音画 QA 不省略。

保留项目已确认的画幅、帧率和混音交付规格；Muse 短剧产品的竖版新直出正文字幕使用统一视觉，旧项目或时间线样式不覆盖，非产品部署维持各自配置。生成分辨率来自当前分镜，交付分辨率单独验收。使用 `scripts/render_episode.py` 或当前渲染工具前读取参数/schema；缺少所需能力先报告，不凭默认值宣称满足。最终输出须经 QA，渲染成功不等于验收完成。出片走 `drama_render` 的 `subtitles` → `prepare` → `render`：字幕样式、按媒介选择的水印与片尾字节都由工具校验，手写 ffmpeg 一律不继承这些校验，只有工具确实缺能力时才手工拼，拼完必须逐条复刻本节固定样式并照本节做目视复核。

将已确认的宽高和帧率写入 `project_config.json` 的 `project_bible.delivery: {width, height, fps}`，不是根级 `delivery`；prepare 读取前者，缺失时沿用旧默认。prepare 可同时提供 `bgm` 纯配乐轨和 `bgm_plan` 分段计划，在 `render_preview` 核对最终 width/height/fps、字幕文件与字族、ASS 设计字号/边距及名义输出像素、原声和 BGM 绝对路径与增益；render 返回并记录实际使用值。prepare 可选计划缺失、不可读或校验失败只作提示并保留准备成果，render 仍在编码前严格校验传入计划；空 `bgm_plan` 不证明没混入音乐，不能据此诊断漏配乐。不得把含对白的混音审查件当独立 BGM 再叠一次。SRT 不携带审查视频的字体样式，不能因用了同一 SRT 就宣称复现已认可字幕观感；普通样式差异先提示、抽帧核对，不新增批准或要求提示清零。

`drama_render` 支持在同一 `project_bible.delivery` 保存旧 `subtitle: {font_family?, font_size_px?, margin_bottom_px?}` 和 `audio: {master_gain?, bgm_gain?}`。Muse 短剧产品竖版输出强制使用统一正文字幕视觉，不继承旧字幕节；其他部署仍按时间线、项目、部署默认的顺序读取字幕。音频节（包括 `{}`）依旧按原优先级选择，增益接受 0–8 线性数值，零为静音，实际 BGM 增益受部署上限约束。剪映草稿读取同一显式音频节，Muse 原生 BGM 增益同样封顶 1；未配置时草稿仍为 1/1，正式成片为 1.45/0.24，要求一致时显式指定两项。Python `render_episode.py` 在产品环境同样使用统一字幕视觉，但仍不读取项目音频设置，不用它冒充当前自动配乐能力已验证。

当前 `drama_project.changes.delivery` 接受画幅、独立草稿样式和下面的共享视觉配置；旧 `subtitle`/`audio` 字段仍不通过该 API 写入。需要旧两节时，先读取现有 `project_config.json`，用文件编辑工具仅增量加入，保留 `schema_version`、`revision`、`history`、预算、远端绑定及其它已有字段；不得拿局部示例整份覆盖项目配置。随后重新 prepare 并核对预览。正常项目更新会保留已保存的节。

字幕外观和混音响度以同一份 `drama_render` 正式候选为审查对象，审查与交付使用相同的 delivery、字体和增益。`ffmpeg_subtitle` 加 SRT 的临时预览只证明文字与时间，不能据此宣称正式样式或混音已验收。最终交付沿用用户实际试听观看的同一候选；修改样式、delivery 或增益时另存新候选重新听看，不覆盖旧批准文件。抽帧、离线信号分析和工具技术检查不能代替实际听看；这些是流程提示，不新增硬门禁或批准步骤。

- **输出** 宽高与帧率以项目已确认值和 prepare 的 `render_preview.delivery` 为准；1440×2560 @60fps 只是旧项目缺字段时的默认，不得覆盖已认可的其他交付规格。h264，目标码率 `24M`、上限 `30M`、bufsize `48M`，现有工具检查码率下限 4.6 Mbps，交付前读取其实测结果。优先 `h264_nvenc`（`p5 -cq 19`）；探测失败自动回退 `libx264`，并把回退原因写进渲染日志。
- **正文字幕** 使用 `prepare` 的实际 `render_preview`；Muse 短剧产品的竖版新输出强制使用朱雀仿宋的统一视觉配置，旧项目及时间线的正文字幕样式不覆盖，名义字号不等于白字像素高度。白字黑边、水平居中、单行无普通标点；长句按真实发声时间切分并测量实际宽度。使用 `drama_render` 的 ASS 和滤镜，避免自己复制另一渲染器的参数；帧率滤镜须放在字幕滤镜之后。剪映使用单独的编辑器单位，不能直接复用 ASS 字号或描边值。
- **仿真人及旧项目水印**：草稿与成片仅在右下角全程显示一次「内容由AI生成」，纯白无描边，不加右上提示。成片由 ASS 的 `Watermark` 事件携带，不再叠 `drawtext` 或第二条水印；草稿使用独立可编辑文本轨，不进入发声字幕 SRT。QA 放大右下角确认只有一条。3D 动画两条路径均不添加此标识。
- **音频** 先读剧本、实际采用视频与 `project_bible.bgm_feedback`，结合情节推进、人物关系和对白真实含义选择音乐；用词、曲名和情绪距离不能代替剧情理解。相接段落用上一实选曲的 `previous_track_id` 比较候选，核对整条序列；相邻两集尽量不重复同曲，读取本项目 N−1 及已制作 N+1 集的实际用曲，传 `adjacent_episode_track_ids` 优先选择合适替代曲；R7 提醒跨集重复，剧情确需延续时保留并记录理由。同一情绪发展可沿用一曲，确有剧情转折才合理改变音乐。按[剧情选曲与切点](references/story-bgm-selection.md)记录真实片段、标签、对白含义和过渡依据，再预览合成。Muse 自动配乐每段源曲增益封顶 −10 dB，后续正式混音和原生草稿 BGM 增益封顶 1；核对摘要绑定的合成记录及最终总增益，不把旧音乐床当成已满足新衰减要求。保留对白、已有原声和用户认可的选择；主音频旧默认 `1.45`、BGM 后续旧默认 `0.24` 及限幅算法仍适用。可以只用一首，也可以不额外添加 BGM；可按剧情留白。没有实际剧情或音乐作用的变化需要时，整集沿用一首合适的曲子；场景数、镜头数和分析段落数都不决定曲目数量；曲数、复用、边界和衔接 `policy_findings` 均是复核建议，不要求清零或新增门禁。实际试听与参数检查分别记录，不冒称听过。
- **仿真人及旧项目片尾 2 秒** 从最后一镜 MP4 的真实尾部抽最后一帧定格；`framemd5` 与顺序解码尾帧不同时按帧号重抽，仍不同时停止，不能用分镜图代替。片尾素材使用随包 `assets/ending_effect.mp4`（904502 字节，SHA-256 `49308bce84b964c5ec6768655e84920731dcaabe14509a0d84b4c92aea590010`）和 `assets/ending_audio.mp3`（83432 字节，SHA-256 `d1649e9c9231283a93ee3d28816c741ac3d389528654fca5ac69d75139943c0f`），音频保持原速并仅取前两秒；3D 动画不添加片尾。
- **片尾特效播放**：Muse 短剧产品新建 timeline 默认保存 `ending_effect_fit: "stretch_to_window"`，已存在的 timeline 未声明时按产品配置选择同样的两秒适配；1.020 秒素材按 0.51 速度单次铺满，不循环，不修改素材原有淡出。明确设置 `source_once` 的 timeline 仍按原速播放一次并保留余下定格。非产品部署没有设置时保留旧原速行为。成片和草稿复用 timeline，核对返回的 fit、时长、速度与实际片尾；不要用手写循环素材代替标准 `drama_render`。
- **禁止**转场、额外音效、调色、滤镜、画面特效和花字；全片只有基础硬切与上述片尾特效。

**字幕交付两条路径保持一致**：无覆盖计划时使用 `drama_render prepare` 返回的 `render_preview.subtitle.path` 作为成片及草稿的同一字幕输入；短剧产品会另存普通对话标点和换行已规范化的候选，原 SRT 保留，数字中的小数点和分组逗号保留。已有同源词级转写时向 prepare 传 `speech_transcripts` 映射，它测量真实字形并仅在完整匹配、时间不重叠的词界拆分过宽字幕；若证据或测量不足，保留原句并核听处理，不猜时码。使用覆盖计划时，成片传原 SRT 和计划重新解析，草稿使用返回的绑定报告与 resolved SRT，两边共用显示文本规则；此模式仍需单独按词界处理超宽句。对长句调用 `subtitle_layout` 测实际字形宽度，用已取得的同源转写字词时间按语义拆分并核听，重做候选；14 个有效字只是初筛，不代表字形能放入画幅，没有可靠切点不按字数猜时码。缺对齐、声文不符、样式或配乐问题由 Muse 处理，不新增用户审批门禁。手写 FFmpeg 不会自动继承产品配置；优先原生 `drama_render`，确需手写时明确传包内字体目录和字体名，并核对 fontselect 及实际画面。非产品部署按其配置处理；剪映草稿使用单独编辑器单位并保留可编辑性。

## 共享字幕视觉配置

共享 `delivery.subtitle_visual` 包含 `schema_version: 1`、参考画布 `reference_width/reference_height`、参考像素 `font_size_px/outline_px`、从上往下的文字框中心 `center_y_ratio`（0–1）和单行可用宽度 `max_width_ratio`（大于 0 且不大于 1），可选 `font_family` 仅请求已存在字体，不证明两边实际采用同一字族。名义字号不是实测字高，也不是剪映 UI 字号；不能直接复制两套渲染数值。Muse 短剧产品强制统一竖版新输出的正文视觉，旧项目与时间线字幕样式不会覆盖；非产品部署仍按自己的配置或旧默认解析。该策略不改项目文件与已生成成片，水印独立；草稿字幕仍可编辑。

剪映字号、描边和位置使用编辑器 UI 单位，不把成片名义像素再按草稿画布高度累乘。Muse 产品竖版新草稿使用统一配置及公共 `center_y_ratio` 适配，忽略旧 `draft_style.subtitle`，字幕仍可编辑；其他模式继续读取项目的独立剪映配置。实际字族与两套渲染器的像素对齐必须在剪映预览核对，不新增用户弹窗。Windows 原声草稿不能仅凭写入最大行宽宣称禁止自动折行或不会裁边，须检查实际画幅预览。

先用 `drama_render method=subtitle_layout`，传实际 timeline 和最终 `subtitle_srt`，获取 libass 真实 PNG、字形宽度、可用宽度和字体解析日志路径。正式 render 在显式新视觉模式下也测量并记录。描边余量明确为估算，不等于实测黑边；FFmpeg 能容纳不代表剪映一定相同。超宽、字体解析不足或探针失败只提示，不阻断整集，不偷偷缩小单条字幕。按真实字词时间作语义切分后再次预览；没有可靠切点就保留候选并说明，不用字符数均分时间。分别抽查短句、最长句、靠近切镜的字幕，并在剪映打开、播放、关闭、重开检查文字、位置、折行和可编辑性；效果示意不能替代真实渲染。

渲染前先按[完整显示字幕文字核对](../tweet-drama-draft-build/references/cloud-subtitles.md#final-display-text-review)，将实际选用的完整显示 SRT 与已核对原稿的台词计划比较。文字相符只说明它与给定计划一致，不证明原稿来源、核听或全片时序通过；有未核差异时保留候选并标明待核。最终交付前沿[字词与最终字幕双向核查](../tweet-drama-draft-build/SKILL.md#字幕交付样式)使用 `speech_coverage`：对所有同源识别字词逐项比最终完整显示 SRT，检查有声无字及有字无对应发声候选，尤其一两个字与剧本外额外发声。核听后补字或记录不加理由，MP4 和草稿复用同一最终文本与时间。识别匹配、SRT 合规及保存成功均不等于实际听看通过；普通发现给 Agent 处理，不新增用户逐项审批或付费调用。

## 配乐试听与反馈

新一轮整剧启用 `delivery.audio.require_music_decision`。剪辑完成后、正式渲染前，制作 Bot 对照已选画面和对白显式发现并调用 `bgm_match.story`，按本集需要选曲或说明留白，不能把曲库没返回结果当作已决定留白。选择用曲时保存带 `music_decision: "music"`、`decision_reason` 和曲目片段的本集计划，使用 `drama_bgm compose` 返回的实际 WAV 和合成回执，正式渲染传 `bgm_plan`、`bgm` 和 `bgm_generation`。每段新选曲记录曲库 `track_id` 与 `source_sha256`。沿用认可曲目使用 `selection_origin: "approved_reuse"`、`source_sha256`、逐段理由和对应回执。有剧情依据决定保留原声时用 `music_decision: "none"`、非空 `decision_reason`、`segments: []` 与显式 `mix_profile.mode: "no_bgm"`，渲染传 `bgm_plan`，省略音乐床和合成回执。

选曲前先 `drama_project action=read` 读取项目既有 `project_bible.bgm_feedback`，只在本项目相近语境使用明确反馈；同曲有后续明确改口时，以追加的新决定为准。按正文情绪分段选曲，并将曲库的情绪测量作为候选依据，实际音频和混音仍需试听。

给完整版配乐时，先按[剧情选曲与切点](references/story-bgm-selection.md)读取剧本、观众信息和实际时间线，为每个情绪段明确希望观众感受到什么，再用 `bgm_match.story` 查询候选。保持已认可的项目配乐决定；不要把整集压成一个平均情绪坐标，不用台词关键词代替剧情理解。返回的曲名线索与情绪标签均不是已试听证据。 生产检索必须带 `story.evidence` 的真实剧本原文和实际画面检查记录，核对当前采用视频的 SHA-256；禁止编造对白、把人物笑脸直接当喜剧、合并不同情绪段一次选曲。按工具的出处检查补齐缺项；`evidence_matched` 只证明引用和视频版本匹配，不代表剧情或听感已通过。

计划可在本集 `episodes[]` 中明确写 `music_decision: "none"`、有依据的 `decision_reason` 和 `segments: []`，正文时长仍取当前时间线；`drama_bgm` 返回 `status: "no_added_music"`，不生成或验证 WAV，空 `output` 不能传作已存在音乐。明确 `music_decision: "music"` 时可以单曲或为对白留出无音乐区间；省略决定则保留旧的连续覆盖行为。自主决定不额外配乐不等于用户已拒绝某曲，只有明确用户反馈才写入项目反馈。

先把当前项目的明确混音选择保存到项目内 JSON，并用 `mix_profile` 将同一文件传给 `drama_render audio_preview` 与正式 `render`。配置包含 `schema_version: 1`、`mode: legacy|no_bgm|ducking`、`analysis_window_ms`（10–1000），可选 `original_gain` 和 `music_gain`（0–8）；旧调用不传配置时保持旧默认。`no_bgm` 不读取 `bgm` 或 `bgm_plan`，只去掉后加配乐，不会分离或删除原片里已有的音乐。`ducking` 必须明确提供 threshold_db、ratio、attack_ms、release_ms、knee；它由原声能量驱动，不是语义 VAD 或纯对白分离，不能保证所有音效都不触发压低。

例如项目明确选择沿用旧增益时，`editing/audio-mix.json` 可为 `{"schema_version":1,"mode":"legacy","analysis_window_ms":100,"original_gain":1.45,"music_gain":0.24}`；这些数值不是所有项目的新推荐。实际试听调用形如 `drama_render({method:"audio_preview",project:".",episode:1,timeline:"editing/01-timeline.json",audio:"audio/01.wav",bgm:"audio/bgm/01.wav",mix_profile:"editing/audio-mix.json",start_seconds:0,duration_seconds:8,intended_use:"unknown"})`，将集号、文件与时间窗换成当前真实素材，时长大于 0、最多 60 秒且不越正文末尾。可附 `bgm_plan` 交接许可，附 `bgm_generation` 回读该条 BGM 实际 generation.json 的源窗口响度与增益；收据 SHA-256 必须匹配完整配乐文件，缺收据就如实标为未提供，不能推算冒充。

选曲或混音信心低时，先生成同一对白片段的实际可播放 A/B 试听，A 为拟交付混音，B 为无后加配乐的原声；另留纯配乐 stem 便于定位遮盖与对白叠播。只用现有本地素材，不为试听新购视频、图片或转写。给出短片路径、时间窗、差异和未确认点，集中一次请求反馈，不逐曲反复打断；普通曲数、复用和风格差异不新增批准步骤。未实际播放不能写成“试听通过”，RMS/peak 只能说明测量结果，不能代替听感。用户明确反馈后，按项目圣经技能以新 ID 追加 `bgm_feedback`；Agent 自己的偏好不落成用户反馈。

`audio_preview` 返回新目录中的 `selected_mix`、`without_added_music` 和 `analysis` 路径，有后加配乐时另返回 `music_stem` 路径，不覆盖旧试听；`no_bgm` 的 `music_stem` 为空，不生成假配乐文件。分析里的固定短窗 RMS/peak 与 R128 Momentary（400ms）、Short-term（3s）分别解读，不把它们统称纯对白响度或用户已认可。正式 `render` 复用同一 `mix_profile`，有配乐时把返回的独立纯配乐 stem 交给草稿；不能把含对白的审查混音再次作为 BGM 轨。

BGM 授权信息交接：`match/download` 的 `intended_use` 与计划中本集的 `intended_use` 保持一致，未知用途写 `unknown`，不能默认非商业。选定后把下载结果的 `license_info`、`track_id` 原样写入每段；把 `download.sha256` 写入 `source_sha256`，本地候选使用返回的同名摘要，以便合成前核对源曲字节。缺失信息保留 `unknown`，不能补造许可证或写成已审批；`declared` 只表示来源声明完整。检查候选/下载的 `license_warnings` 及合成/渲染的 `license_records`，交付保留来源、署名和范围。曲目许可与分析模型许可分别核实，不能将二者互相替代：m-a-p/MERT-v1-95M 标注仅限非商业用途，商业使用须另核该模型及分析链路许可；这不自动说明每首曲目都禁止商用。风险提示不阻断、可下载或用户认可效果，都不等于获得使用权。

## 本地依赖与入口

本包包含维护源码和片尾这两份素材（本技能目录下的 `assets/ending_effect.mp4`、`assets/ending_audio.mp3`），不包含 BGM、字体或 FFmpeg 二进制。安装 FFmpeg/ffprobe（需字幕滤镜和所选编码器）；路径读取 `DSH_FFMPEG_PATH` / `DSH_FFPROBE_PATH`，兼容 `FFMPEG_PATH` / `FFPROBE_PATH`，否则使用 PATH。Windows 与 macOS 产品媒体运行时均准备锁定的随包字体，具体安装包仍需验证；macOS 源码准备与模拟测试不能代替实际 Mac 安装及渲染验收。正式直出正文请求 `Zhuque Fangsong (technical preview)`，水印仍请求 OFL 授权的 Noto Sans CJK SC。Python 通过 `MUSE_FONTS_DIR`、`MUSE_SUBTITLE_FONT_FAMILY` 与 `MUSE_WATERMARK_FONT_FAMILY` 使用包内字体；产品环境的 `MUSE_FORCE_SUBTITLE_VISUAL=1` 与 `MUSE_DEFAULT_SUBTITLE_VISUAL` 共同对竖版启用统一视觉，不继承旧项目或时间线字幕样式，`MUSE_NORMALIZE_SUBTITLE_TEXT` 处理普通对白标点。正式 `drama_render` 由产品配置传入相同视觉意图。Python 不做字形宽度测量或词级断句，必须复用主流程按真实发声时间准备并核对过的 SRT；宽句不能因关闭折行就被视作安全。旧 `MUSE_FONT_FAMILY` 在对应专用变量缺失时仍作为两者的兼容回退。非产品部署没有随包字体，字族回落为系统发现的 SimHei（正文）与 Microsoft YaHei（水印），或用 `DSH_FONTS_DIR` 指定已授权目录，需自行确认字体可用且已获授权；字体名称与实际 FFmpeg 命中须分别核对。脚本仅依赖 Python 标准库和相邻 `tweet-drama-core/scripts/video_bans.py`，建议 Python 3.11+，运行时用 `python -B`。

单集入口 `scripts/render_episode.py` 的旧调用仍需显式提供 `--bgm`（本集实际选择并试听的配乐音轨，不限定曲数）；无后加配乐或项目级混音使用当前 `drama_render` schema 支持的显式方案，不以静音文件假装已经选曲。仿真人及旧项目还必须提供 `--ending-audio` 和 `--ending-effect`，指向本技能 `assets/` 下的两份素材，缺失或字节不符都明确失败。3D 动画无需片尾参数，即使传入也不读取。批量入口 `scripts/render_batch.py` 使用 `--bgm-dir` 中逐集的 `NN.mp3`，每集独立执行同一媒介策略。选曲情绪与使用授权由项目分段记录和试听核验，脚本不从已混音文件推断曲目。生成规格服从当前模型目录与分镜，脚本按时间线 `delivery` 快照输出并校验尺寸和帧率，缺少快照时保留上面的旧版默认。

`drama_render` 和单集、批量脚本的所有项目输入/输出相对路径均以 `project` 为基准，绝对路径保持不变。跨工具传递绝对项目根目录；相对 `project` 只在入口按调用进程的工作目录解析一次。字幕、时间线、清单、BGM、片尾、显式输出及单集 `--freeze-image` 都遵循此规则；批量 `--bgm-dir` 同样以项目为基准。项目外的随包片尾素材使用本技能实际安装位置的绝对路径，不把 `assets/` 误当 Host 工作目录。字体和 FFmpeg 部署配置不属于项目路径，不改变工作目录来适配它们。

FFmpeg 的许可取决于安装构建的组件；音乐和字体各自需要使用授权。随包的两份片尾素材按操作者授权收录，只担保本机使用，不构成公开再分发授权。维护源码未附独立上游许可证；不把本机可访问等同于可公开分发。

## 交付两份

每集默认准备两份交付物：`exports/<episode>.mp4` 工作成片和本集项目内 `02_剪映草稿` 下的可编辑草稿。两份一起归档时，首次调用 `jianying_draft` 就使用 `audio_mode: "independent"`，将本次 `prepare` 的 `render_preview.audio.master_path` 作为 `audio`，将本集 `02_剪映草稿` 的绝对路径作为 `drafts_dir`。渲染前用 ffprobe 逐段核对真实时长，成片和草稿复用同一份选片、时间线、实际字幕、配乐及适用的片尾。仅制作草稿时才用 `drama_draft_dir` 获取编辑器根目录。

正式工作成片用 `drama_render render resume=true`，沿用本集工作输出路径并以实际返回的 `output` 为准，保留与该文件对应的 `.source-record.json`。用 `drama_render verify` 复验同一成片，再向 `drama_render stage_delivery` 传入实际成片、时间线、字幕和同版草稿。归档后从交付位置重开草稿并播放。Shell 或 Python 渲染的预览可保留为待验工作候选。正式归档采用带原生渲染回执的成片，原生流程遇到缺项就按返回结果补齐后续跑。

无人值守归档若返回已复验的独立字幕时码修订，使用该字幕重渲本集和同版草稿。局修只改一个分包内整句唯一匹配、偏差至少 350 毫秒且无相邻重叠的时点，其他声文疑点留待核听。

无人值守渲染前，将本集定稿对白按分包顺序存为 `editing/NN-lines.json`，格式同 `drama_render subtitles` 的 `lines`。渲染回执记录此文件摘要后，归档用当前原声的同源词级证据核对对白先后。确证问答倒置时，先修对应分包的图声或换合格源片，再重做同版字幕和草稿。疑似错读先核听原声，同音异字或单次转写差异只记待核。已有合格同角色、同句回片时，优先复用经核验的音频片段进行局部修音。

当前会话提供 `drama_review_audio` 时，同版成片校验后先调用 `preflight`，有同版完整显示字幕时一并传入 `subtitle_srt`。按返回时段复查掉声、错位和末字幕后仍有信号的位置，并在修复后复测。台词、发音、说话人和正式交付仍须用各自的实测证据核对。若专用听校中断，先用 `review_status` 按原尝试回读已有结果及用量，确认费用后再考虑下一次请求。
