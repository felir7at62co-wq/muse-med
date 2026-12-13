---
description: "通过 Session 文件系统与持久图片附件检查本地视频元数据和带时间码的画面。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-video-inspect

[English](README.md) | 中文

## 概述

`video_inspect` 探测本地视频，或向支持图片的模型返回数量受限的解码画面。`video_ocr` 在本地对有界批次画面识别可见文字，不调用模型或云端语音服务。两者都保留源显示时间码和版本证据。`video_audio_clip` 提取本地原声片段供回听，不发送音频或语音识别请求。

## 目录

- [使用此包](#use-this-package)
- [执行与存储](#execution-and-storage)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用此包

短剧部署启用 `requireCompleteReview`。该部署中的 `video_inspect` 使用 `scan`、`next`、`revisit`、`observe`、`events`、`status`、`metadata`、`timeline`、`compare`、`close` 和 `reopen`，模型不能指定取样数量或扫描范围。`scan` 分块扫描整集，末尾不足一个分析取样间隔的余段并入前一块；切镜评分检查全部解码缩略帧，另一条低帧率 RGB 通道检测累计画面变化并补充连续性观察点。每个检测切点按解码帧序号保留变化发生的那一帧，并保留前后画面，避免时间码取整后抽到相邻帧。分析滤镜在输出元数据或 RGB 字节前按分段时间限制筛选，保留边界帧以衔接切镜，排除解码预读的后续帧。同一组低帧率缩略图还用来补检 scene 评分漏掉的切镜（两个镜头色调和光线相近时常见，AI 生成剧尤甚）：相邻缩略图的灰阶差达到 `reviewDiffCutThreshold`（0.06，为零即关闭），并达到前后一秒中位差的 `reviewDiffCutRatio`（3）倍、且是这一段里最大的一次跳变时，把这一张记为 `cut_frame_diff`、前一张记为 `before_cut`；一个分析取样间隔加 `scenePaddingSeconds` 以内已有 scene 切点的不再重复补。至少 30 秒的新扫描若 scene 评分每分钟找到的切点少于 `reviewSparseCutsPerMinute`（2）个，结果带 `cut_detection`，写明两种切点数，并提示镜头数不可靠、有疑问处用 `timestamps_seconds` 补看。全部候选进入该集清单；超过预算时报错，不截取部分候选冒充完整结果。检测灵敏度、扫描频率、资源预算和批大小由产品配置管理。图像预算拒绝需要卸载尚未查看的画面输入时，后续批次缩小到剩余待查看帧数，最少一张；仅卸载已查看或无关历史图片时，批大小保持不变。现有卸载机制继续恢复请求；被卸载而未呈现的图片不计为已查看。这些是画面变化候选，不是语义主体识别。

外观和帧差候选在分析帧率转换前后保留原帧时间及解码序号；取图返回该原帧，不按近邻时间另找画面。时码元数据缺失、不完整或有歧义时，该扫描区间以 `VIDEO_SCAN_INCOMPLETE` 拒绝；分析元数据受 `reviewMaxScanBytes` 限制。FFmpeg 须提供 `scdet`、`fps`、`trim` 和 `metadata` 滤镜。预处理扫描使用当前分析算法的缓存键；已保存观察不重写，需要新扫描才能替换。

完整审看模式的 `scan.timestamps_seconds` 最多补充 256 个有限来源时刻，且 `0 <= t < duration`。它补足常规全片计划；已扫描的当前版本保留旧帧 ID 和观察，只追加缺失时点；原请求时间或可用的实际解码时间任一匹配即复用旧帧。新帧仍须正常送入图片模型并 `observe`，总数继续受 `reviewMaxFrames` 限制。可按实际 OCR 帧时间或处理区间前后补看缺口，不能把传入时间当作已经看过。 在分叉 Session 中，`scan` 默认保留继承的进度；使用 `scan` 并设置 `fresh_scan: true` 可在当前 Session 开始新审看。严格采用来源要求当前 Session 自行扫描、观察和 OCR。

每个完整复看结果都为当前审阅附带固定大小的 `sampling` 摘要：已解码候选数、不同实际解码时点、重复解码数、尚无解码时间的候选数、实际解码时段及不同解码点间的最大间隔。`completion_scope` 指明扫描及候选观察的完成范围；即使 `complete` 为真，`coverage` 仍为 `decoded_samples_only`。旧记录缺少实际时间时保留未知，不用请求时刻代替；不同实际时刻的相同图片仍是不同时间点。最大间隔不设失败门槛，也不触发抽帧；不足两个不同解码点时不返回间隔。这些事实不证明图片已进入模型或连续观看，不改变已保存审阅、报告、完成状态及源核验。此审阅之外的连续画面条不计入这些数量。

替换同一视频已保存审看的扫描（`fresh_scan`、视频版本变化或扫描未完成）会重新给帧编号，扫描前引用的帧号扫描后可能指向别的画面。被替换的审看有帧时，结果带 `frame_map`：原来的 `review_id`、帧号变了的帧及其原片时间、帧号没变的帧数，以及在 `reviewFrameMapToleranceSeconds`（默认 0.5 秒）内没有对应新帧的旧帧。`source_changed` 表示映射跨了两个视频版本，同一时间可能是另一个画面。完整映射（每一对及两边时间）存为工作区的 `.muse/video-observations/frame-maps/<review_id>.json`，和报告放在一起。重扫及其帧号映射保存后才会替换上次审看。审看记录引用帧以原片时间为准，帧号只作辅助。

创作模式保留 `requireCompleteReview=false` 的旧 `video_inspect` 采样和可信收据，另启用 `sourceReviewCompanion=true`，增加 `video_source_review`。伴随工具使用完整 scan／next／observe／status 流程和相同持久来源核对记录，不限制旧宫格工具。`requireCompleteReview=true` 的短剧模式仍使用完整 `video_inspect` 名称。调用当前部署实际提供的完整入口，无需更换对话。

`next` 将首批未记录画面作为真实图片返回。一批最多 `reviewBatchFrames` 张（默认 4，最多 16；Muse 短剧预设用 12），不超过一条消息能带的图片数（`maxImagesPerMessage`）；模型要求移除图片后，这个 Session 之后的批次会变小。做任何画面处理之前，模型路线不收图片时直接以 `VIDEO_MODEL_NO_IMAGES` 拒绝，并列出同一提供方最多三个能看图的模型。每张图片抽取完成后，先保存附件引用再处理下一张；后续抽取失败时复用已保存的图片。每张图片的具名附件须进入成功的图像模型请求，并由 `observe` 记录具体可见内容和变化，才算完成。可选 `uncertainty` 仅记录需要前后画面帮助澄清的具体疑点；省略时按空字符串保存。一般画面说明放在 `visible` 或 `change`。有实际疑点的记录会补入一轮邻近画面；`无。`、`无疑点`、`无新增疑点`、`none`、`n/a` 等完整空标记不触发补帧，原记录文字保留。导出的 `hasReviewUncertainty` 让 Host 选图复用同一判定；附带具体疑点的描述仍属不确定性，`无新增信息` 不属于空标记。仍无法确认的内容保留为未知，不猜测。全部完成后在 `.muse/video-observations` 写出带版本的完整 JSON 报告，并返回 `observation_report`、`observation_report_sha256`、`observation_session_id` 与 `review_id`，供上下文压缩后的写稿阶段检索早期观察。状态响应最多列一批；`total`、`recorded`、`pending` 和 `frames_not_shown` 对应完整清单。增量 `video/review` 会话事件让进度在重载或上下文压缩后恢复；源文件变化后须重扫。帧图清理只选择仍在当前模型上下文中的消息；被替换的历史消息不会成为清理目标，会话恢复后也一样。未完成的扫描和观察保留为对应视频来源的证据缺口，不限制会话中的 `screenplay_export_docx`、`present` 或其他文件交付。导出或展示文件不完成观察记录，也不批准创作质量。视频检查和证据读取仍校验所选视频的当前来源版本。

同源 OCR 已签发时，完成审看的 `observe` 在 `source_records` 中返回 OCR 文件与审看引用。续做时用 `status` 同时传 `review_id` 和 `include_source_records: true`。它列出当前会话为已记录源片路径和版本签发的 OCR 文件，并在已签发报告与保存的观察一致时提供完整审看引用。按实际选片的覆盖区间选择 OCR 报告。使用方仍核验视频和报告字节、覆盖区间与内容判定。

`close` 结束一份已保存视频审看记录的跟进；Agent 判断任务已经结束时可自行调用，无需再次询问用户。临时中断、报错或切换话题不会关闭审看。提供已保存的 `review_id` 或对应 `file_path`；同时提供时，两者经文件系统提供方解析后的身份必须相同。路径保留提供方的符号链接和上级目录遍历语义，词法归一化后同名的相邻文件属于不同来源。可选 `reason` 记录关闭原因。关闭保留扫描、图片附件、实际呈现状态及观察；`pending` 和 `complete` 继续报告真实证据覆盖，`follow_up.status` 变为 `closed`，`next` 变为 `closed`。关闭不批准视频质量，也不取消运行中的作业或子代理。重复切换到当前状态不会改变已有进度。仅提供 `review_id` 的 `close` 和 `status` 只读保存状态，不解析或打开视频、ASR 或图片，源文件缺失时也可使用。同时提供 `file_path` 时，仍会解析该路径以选择或核对保存来源，但这些操作不读取媒体字节。`reopen` 核对当前视频版本后恢复已有进度；来源不可用或发生变化时明确失败并保持关闭，变化后的来源需要重新扫描。关闭记录仍可显式读取证据和处理画面，这些操作不会静默恢复跟进。没有 `follow_up` 的旧记录仍为活跃状态。

`revisit` 接收当前批上限以内、不重复的已记录或网格 `frame_ids`。没有观察的非网格帧只可单选，并且须已进入成功的具备图像能力的 Agent 请求；仅准备了缓存不能取得资格。它将原缓存附件与已有观察并列返回，标记 `revisited: true`；即使已有观察，渲染器也重新展示这些原图。单图标记区分目标时间与 `decoded_time`，缺少实际解码时间时明确写未知。工具校验缓存附件和当前视频版本，不运行 FFmpeg、不替换图片、不重置已呈现状态或观察、不新增待看事项，也不写观察报告。缓存缺失或不可读明确报错，不触发重新抽帧。显式或已保存 ASR 关联保持原有行为；完整结果通过字节上限检查后，新的显式关联仅可更新对应引用。重看不替代整集扫描。

返回一批画面的 `scan`、`next` 或 `observe` 调用设置 `contact_sheet: true` 时，该批以网格页返回，不再每帧一张图。格子从左到右、从上到下排列，每格下方标注帧 ID 和时间，与单帧标记所写的身份和时间一致；页标记 `VIDEO_FRAME_GRID <review_id>/<frame_ids>` 按同一顺序列出各格。每页最多 `contactColumns × contactRows` 帧，最多 `contactColumns` 列，各行数量均衡，`contactTileWidth` 指定格宽。分页后剩下的单独一帧仍按单图返回。网格页沿用 `frameFormat`；JPEG 网格页使用 `reviewContactJpegQuality`（默认 90）。`maxContactPixels`、`maxContactBytes` 和图片存储上限约束网格页；超限时该次调用以 `VIDEO_REVIEW_GRID_LIMIT` 失败，不缩小格子。每帧仍保存自己的完整尺寸图片，审看记录保存最近一次拼入该帧的网格页。携带该页的成功图片请求与单帧图片一样展示每一格，因此 `observe`、`next`、疑点补帧、报告和来源核对的帧计数不变。`revisit` 也接受已拼入网格页的待记录帧，并返回其完整尺寸缓存图。观察报告不含网格引用。不设此参数时，每帧一张图。

`events` 可选地替换当前视频版本的完整 `event_groups` 表；空数组可清空。每个模型填写的事件引用实际已记录的 `frame_ids`，保留人物、动作、对象、前后状态及疑点。多帧可支持一个事件，不规定事件或动作行数量。Host 从引用帧导出采样时间与观察摘要，不确认动作含义或精确起点。可选事件表通过现有 `video/review` 事件持久化；旧记录无需该字段仍可读取。引用的观察发生变化后，比较结果将其 `evidence_current` 标为 false，直至重新整理。每个返回事件旁的 `evidence` 列出当前引用帧的原始观察，标为 `model_authored_observations`，即使这些帧不在常规批次中也就近展示，以便直接对照事件概括；不验证两者含义。完成后的观察报告包含事件表，并使用对应内容的文件名。ASR 路径以相对视频目录的位置参与摘要，使等价工作区副本保持稳定；报告正文仍保留实际规范路径，已有报告不变。

媒体和证据操作可附带 `transcript_path`，读取 `audio_transcribe` 保存的完整 JSON：秒制片段数组、`{segments:[...]}`，或毫秒制原生 `{result:{utterances:[...]}}`。结果保留全部原始行、原话、时间、声学编号、文件版本和 SHA-256。相邻同号段列为 `continuous_speech_candidates`，保留每段及间隔；不自动合并或去重，未知声组不归并。每段及候选均标记 `speaker_identity_unverified`：同人可能换号、同号可能混人、一段可能包含多人。时间检查以当前视频为准，但时间范围相符不证明文件同源。ASR 输入受 `maxTranscriptBytes` 限制，完整合并结果受 `reviewCompareMaxBytes` 限制。显式成功读取后，在当前视频版本中保存仅含路径、版本和 SHA-256 的可选 `transcript_reference`；后续调用无需重复给路径，安全回读同一引用，不搜索替代文件。隐式回读遇到缺失、变化、不可读或超限时返回 `speech_unavailable`，画面事件与正文对照仍可继续；完整 ASR 导致合并结果超限时也降为不可用诊断，不静默截断。可显式提供路径刷新关联；显式路径校验失败仍报错。新视频版本不继承旧引用。成功读取也登记版本以供受版本保护的编辑使用。本操作不提交语音识别，不产生供应商费用。

普通 `scan` 和核对来源后的 `status` 结果带回精简的 `source_timeline_index`，列出时间窗、实际已记录／待记录数量和已关联 ASR 段引用，不重复观察正文，也不新增语义结论。`observe`、`next`、`revisit` 和 `events` 结果不带索引，逐批查看时不会每批重发；当前索引用 `status` 读取，完整时间窗用 `timeline` 读取。完整结果无法容纳详细索引时，在预算允许的情况下返回精简的预算说明；索引不使原本有效的结果失败。

`timeline` 返回 `source_timeline`：按源版本划分的时间窗并列画面 ID 与模型观察、可选事件笔记、原始重叠 ASR 段及连续发言候选引用。`reviewTimelineWindowSeconds` 默认 10 秒，仅控制材料归组，不代表场景或动作分界。可选的 `timeline_start_seconds` 和 `timeline_end_seconds` 只选择核对材料，不减少扫描或观察要求。局部结果标明范围，保留疑点，并明确列出尚未记录的帧；连续发言跨越请求范围时仍保留完整原段上下文。材料 SHA-256 随来源、观察、事件、ASR 或所选范围变化；仅改变跟进状态不改变证据身份。读取时间线不创造动作、不批准含义，完整输出受 `reviewCompareMaxBytes` 限制。

`compare` 接收本集已保存的 UTF-8 `draft_path`，返回经版本核对的文件摘要和完整带行号正文，以及全部已记录画面、可选事件表和提供的 ASR。每个事件列出时间重叠的 ASR 段 ID 和正文的字面命中候选行，注明命中字段；字面命中不等于语义覆盖，未命中也不证明事件遗漏。尚未归组的已记录帧 ID 明确保留。这些可选材料连接独立动作行、对白括注、无对白反应、道具状态和实际转场，不判断其含义。待查看画面仍然待查看；不写文件、不标记动作已采用、不要求交付前调用，也不增加审批。`reviewCompareMaxBytes` 默认 262144 个 UTF-8 字节，同时限制正文输入和完整序列化结果；超限明确报错，不返回部分材料。视频或正文在读取期间变化时，本次对照失败；成功后为普通受版本保护的编辑登记已读取的正文版本。

未启用 `requireCompleteReview` 时，下文的有界抽帧和概览接口保持原有行为。完整观察另需 `sessionProjections` 和 `llm` 服务。操作见 [Muse 迁移指南](../../../docs/upgrade-guide/v0.2.1-alpha.1/muse-video-observation/guide.zh.md)。

挂载函数插件，并提供 `tools`、`fs`、`subprocess`、`attachments` 和 `sandboxPolicy`。将 `ffmpegPath`、`ffprobePath` 配置为与文件系统同执行环境的程序。抽帧要求当前准确模型明确声明图片输入；`metadata` 不需要图片输入。两种操作都不会自行调用模型或语音供应商。

```json
{"file_path":"source/episode-01.mp4","method":"sample","start_seconds":0,"end_seconds":60,"frame_count":6,"manifest_path":"qa/video-01.json"}
```

均匀采样选择等长区间的中间点。`timestamps_seconds` 可指定源文件中的具体时刻。每次默认最多 12 帧、覆盖 120 秒区间；默认区间最多 60 秒。源文件还有剩余区间时，`next_start_seconds` 指明下一个区间。画面可见或内嵌文字使用 `video_ocr`；语音对白另用现有 `audio_transcribe` 工具，并遵守其账号与计费要求。

视频流和容器都明确从零开始且视频流时长有效、大于零时，OCR 按视频流时长规划抽帧；其他情况使用容器时长。这避免音轨稍长时在视频终点请求不存在的画面。普通视频检查元数据、宫格和 ASR 范围校验仍使用容器时长；请求区间内真正失败的采样仍表示覆盖不完整。

`video_ocr` 对请求的视频区间抽样，每批把数量和大小受限的 JPEG 交给已配置的本地 OCR bridge，并在工作区创建原始 JSON 证据和带时间码的合并 TXT。每批先探测源片显示时间戳，选择每个请求时刻实际显示的画面；同一帧覆盖多个采样时复用该帧。探测先读本批自身的时间跨度，再逐步扩大到晚于本批最后采样的画面或真实文件末尾，以处理重排序帧；真正不可用或无法核实的采样仍计为失败覆盖。非零或未知时间轴起点的视频会被拒绝，因为完整审看尚无法核实相同时间基准；请保留原片并审看零起点副本。原始 JSON 记录 `evidence_algorithm: decoded-pts-spatial-v2`；严格来源审核遇到缺少该字段的旧文件时要求重新扫描。相同文字仅在连续采样且位置重叠时合并。原始证据保留每行文字、可用的词框、源时间码、扫描范围和保守分类。长时间、位置稳定且完全相同的文字可以标记为 `persistent_text_candidate`，这只表示视觉重复，不表示该文字不是剧情。两类文字都保留为内容候选并计入 `segment_count`，绝不静默删除；同一时间的多行文字保留 OCR 阅读顺序。

解码帧的整数 PTS 及其有理数时间基必须与探测帧精确对应。探测秒值须按 FFprobe 精度匹配源 PTS 时钟；解码秒值须匹配已支持的 FFmpeg 六位有效数字或小数格式，包括亚秒和半偶舍入。非法十进制文本或不一致时钟证据均明确拒绝，返回时间戳仍保留规范的探测值。每次帧探测均指定不超过源时长的有限终点，最后一个窗口也不省略终点。合法的定位探测元数据仍无法证明采样覆盖时，最多另做一次零起点探测，在相同命令限制内补充帧上下文；其选中 PTS、时间基和 JPEG 证据仍须通过相同的严格解码核验，缺少覆盖就明确失败。

成功结果包含 `raw_json_sha256`，即工具实际写入并回读的完整原始文件 SHA-256。Host 来源核对可将该摘要绑定到 Session 中真实成功的工具结果；修改文件或复制 JSON 不会产生新的工具签发记录。非 JSON 工具文本、失败或不匹配的嵌套结果不签发来源证据。缺少该绑定的旧结果需要实际重跑 OCR。

```json
{"file_path":"source/episode-01.mp4","start_seconds":0,"end_seconds":120,"frame_interval_seconds":0.5,"language":"zh-Hans-CN","raw_json_path":"transcript/raw/episode-01-ocr.json","merged_text_path":"transcript/raw/episode-01-ocr.txt"}
```

配置了 `prepDirectory` 时，本注册还会在调用方之前准备好字幕识别，使用一个由全部 Session 共享的 Host 级存储。内容键按字节认定同一份内容，与路径无关：文件大小、头尾各 4 MiB 的 SHA-256、探测时长，以及一个处理版本——它把每个影响存储识别结果的部署取值、随包桥接脚本的解码 FFmpeg 构建一并散列。准备过程重放模型在默认间隔下会做的整片 `video_ocr` 调用：从 0 开始，按每次返回的 `next_start_seconds` 续扫；每个默认网格采样时刻存下现场抽取所选的源帧和该帧的识别结果。识别按源帧保存，因此改用其他采样间隔、范围或语言的调用仍在本次调用中解码和识别。全部采样都已存好的 `video_ocr` 调用返回与现场调用相同的帧、文字行、合并片段和文本，只是帧 ID 与产物路径新生成，且不占用看视频的名额。尚未存好的调用会让这一集插到后台工作之前，并最多等待 `prepWaitMs`；仍未就绪时返回 `scan_status=preparing`，附已好的区间、排队状态、预计等待和一句明说，而不是报错，也不写证据文件。只有整部片子都在默认网格覆盖之内时调用才请求预处理；其他范围、间隔或语言在调用中解码。预处理与看视频各用各的名额：`prepPoolSize`（默认 2）限制同时进行的预处理数，不占看视频的名额，等待中的调用所属那一集排在后台工作之前。`prepDirectory` 是没有默认值的绝对 Host 目录；不配置就不做预处理，也不注册 `drama_prep`。插件加载时创建这个目录，并写入再删除一个探针文件以证明可写；建不出来或写不进去时加载即报错，不拖到第一次写入。加载时不检查剩余空间：每次预取在可用空间低于 `prepMinFreeBytes`（10 GiB）时暂停。`prepMaxBytes`（默认 8 GiB，0 表示不限）限制这个目录里文字结果的总大小；帧图另有上限。会让总量超限的写入直接不存：已存的识别结果一条不删，日志里说明，这一集的准备停在 `paused`，这次 `video_ocr` 调用当场识别其余采样；绝不为腾地方删除识别文字。两个短剧预设把它放在 `<DSH_HOME>/perception/video-prep`，`MUSE_VIDEO_PREP_DIR` 指向别处时以它为准；云端部署把这个变量设为 `/opt/muse/cloud/state/video-prep`，设为空则关闭预处理。目录、上限和其余取值全部来自部署配置。每条记录以内容摘要命名的目录原子替换，另一内容键或另一处理版本的记录读作不存在。`prepAssumedSeconds`（120）在三次运行完成前估算排队集的等待，之后取最近运行的中位数。卸载插件会中止并等待每次正在进行的预处理；每次解码或识别仍沿用普通命令截止时间与结束宽限。

注册了完整审看时，同一存储还保存每个源的完整审看扫描，每次准备都先存扫描再做字幕识别。存下的扫描就是 `scan` 现场找到的候选帧表，用同样的 FFmpeg 处理和设置得出：每帧的编号、时间、原因和切点的解码位置，归在一个扫描处理版本下，版本哈希了扫描灵敏度设置（`reviewAnalysisFps`、`reviewChangeThreshold`、`reviewCheckpointSeconds`、`reviewChunkSeconds`、`sceneThreshold`、`scenePaddingSeconds`）。源已有扫描记录时，`scan` 返回与现场扫描相同的帧，不占媒体名额、不解码；候选数超过当前 `reviewMaxFrames` 或探测时长不同的记录按不存在处理。没有记录时，`scan` 把这个源排到后台工作之前，最多等 `prepWaitMs`；仍没好就返回一个空结果，说明里写预计等待时间，已保存的审看记录不变。后台扫描失败会记日志，由这次调用当场扫描并自己报告失败；存储没有空间时本次准备暂停，调用同样当场扫描。`scan` 也会像 `video_ocr` 一样推动该集所属剧的预取窗口。

扫描和字幕识别之后，准备流程还会用 `next` 现场用的同一条 FFmpeg 命令解出已存扫描的每一帧，把图片存成该内容键的一组帧图，归在一个帧图处理版本下，版本哈希了扫描版本、`frameMaxDimension`、`frameFormat` 和 `frameJpegQuality`。字幕识别失败或暂停都不影响这一步；磁盘可用空间少于 `prepMinFreeBytes` 时不解码。`next` 或 `scan` 的第一批取帧时，帧的编号、时间和解码位置与已存帧一致、文件与记录的 SHA-256 相符，就直接取用存好的图；图片和解码时间与现场解码相同，照旧存进 Session 附件；整批都来自已存图片时不占媒体名额。其余帧（如补看时间、不确定上下文）在调用里当场解码。帧图是可丢的副本，有自己的上限 `prepFrameMaxBytes`（2 GiB，为零不准备），不计入 `prepMaxBytes`：一次审看拿到这组里每一帧的图之后立即删除，因为之后的批次和 `revisit` 都用 Session 自己的副本；`prepFrameTtlHours`（72）小时没人读的组由清理删除，清理在插件加载时运行一次、加载期间每隔这段时间的二十四分之一运行一次，也会删掉停掉的进程留下的暂存目录；新的一组放不下时先删最久没读的组，比整个上限还大的组不存。每组先写进暂存目录再整体改名就位，读取永远看不到半组。

`drama_prep` 接收一个原片目录，按文件名中的集号自然排序准备各集：第 1 集先做，其余按顺序，最多比 `video_ocr` 已读到的最大集号多 `prepLookaheadEpisodes`（12）集。它只列这一层、不递归，文件规则与 `video_ocr` 相同，所以会话能读到的工作区之外目录同样可用。只有文件系统报告为普通文件的项才算：名字像剧集、但路径本身是软链接、FIFO、设备或 socket 的项列在 `skipped` 里并写明原因，绝不解码；列表之后还会不跟随链接地再查一次，因为路径可能已被换掉。`prepDramaMaxBytes`（4 GiB）与 `prepDramaTotalBytes`（64 GiB）分别限制单集和整个目录的体积；超过上限的一集记为跳过并写明原因，不让整个调用失败。目录里名字像视频的项全部被跳过时，返回 `episode_count: 0` 和逐条原因。对同一目录再调一次返回每集状态（`waiting`、`queued`、`running`、`ready`、`paused`、`failed`）、已达到的预取集号、预取是否因存储所在盘可用空间低于 `prepMinFreeBytes`（10 GiB）而暂停（`paused_for_disk`），以及是否因存储达到 `prepMaxBytes` 而暂停（`paused_for_capacity`，原因写明已存的识别保留、其余在调用时识别）；等待中的调用所属那一集照常准备。状态里写出正在处理（`running`）和排队（`queued`）的集数；排队的集写出前面还有几个排队的预处理（`ahead`）和预计要等的秒数（`estimated_wait_seconds`），处理到一半的集（运行中或排队中）列出已处理的时间段（`ready_ranges`）。有集在排队、没有一集在运行、预取也没有暂停时，`note` 说明预处理正在启动或卡住了，调用方不要干等，直接用 `video_ocr` 读这一集。本工具不调用模型，也不发起任何付费请求。

`scan_status` 区分 `complete`、`partial` 和 `failed`。只有该次调用的全部计划采样都处理成功时才可能返回 `text_status=no_text_detected`，但抽样 OCR 仍不能证明视频绝对没有字幕。`next_start_seconds`、未扫描范围和失败时间点会明确暴露覆盖缺口。计划采样的画面全部未能提取时，结果返回 `failure_code=frame_extraction_failed` 和 `next_action`，原始证据保留错误码，合并文本也会显示同样的排查办法。指定的 Windows 语言缺失、解码失败或超时保持 `indeterminate`；本工具没有 ASR 回退能力，也不能授权或计费云端请求。部署可配置语言、采样间隔边界、范围/帧数/批次限制、图片与 JSON 字节限制、超时和文字重复判定阈值。识别进程失败会停止后续批次，不重复启动不可用的引擎。运行时不会安装识别引擎、模型或语言包。包默认 `ocrEngine=windows-native` 使用 Windows 已安装的识别器；`ocrEngine=rapidocr` 使用 `ocrPythonPath` 和固定的 CPU 模型，可在 Windows、macOS、Linux 运行，线程由 `ocrCpuThreads` 配置（默认 2）。Muse 桌面端从内置解释器启用 RapidOCR；其中英文模型接受 `auto`、`zh-Hans-CN`、`en-US`，`zh-Hant-TW` 明确失败，不静默换引擎。运行环境或模型缺失也明确失败。只有另有明确覆盖本素材、用途和扣费的授权时，调用方才可沿现有 ASR 计费与收据流程继续；OCR 失败不会授权新的付费调用，也不能把 ASR 来源写成 OCR。

`strategy=scene_dialogue` 在实际 FFmpeg 镜头切换的前后选帧；`transcript_path` 指向同一完整视频的 `audio_transcribe` JSON 时，也取发声片段中点。说话人编号用于区分识别任务中的声音，不能直接当作人物姓名。调用方必须使用相同完整视频的转写，时间范围校验本身不能确认这种关联。`sampling_plan.selected` 解释本次返回的观察点，`sampling_plan.deferred` 列出未查看的时间点。选中的发声观察点保留原始 ASR 的 `start`、`end`、可选 `speaker_id`、受限 `text` 预览及 `text_truncated`；选中时间重合的片段分别保留；待查看点只返回时间与原因，完整语音文本仍在原始 ASR JSON，帮助按发声时段核对画面，不推断人物姓名或声线一致性；后续通过 `timestamps_seconds` 分批复看，并在行动或人物归属不明处缩小区间。切镜检测可能漏掉渐变转场。

部署可配置 `sceneThreshold`（默认 0.25）、`scenePaddingSeconds`（0.12）、`maxPlanPoints`（1000）、`maxTranscriptBytes`（2097152）和 `utterancePreviewCharacters`（80 个可见 Unicode 字符）。候选点超过预算时拒绝调用并提示缩短区间，不隐藏事件。没有转写也能按镜头切换抽帧；读取或抽帧期间转写发生变更时停止发布。

创作部署可启用 `trustedEvidence`（默认 false）。真实 `metadata` 调用随后返回 `window_plan`，将实际探测的完整时长划分为连续窗口，每窗不超过 `min(60, maxRangeSeconds)`。可信抽帧要求先成功探测同一当前视频的元数据。计划窗口仍未查看，只有后续成功抽帧调用返回真实画面后才有采样依据；可用窄区间复看冲突、起因、结果、集尾和疑点。切镜与 ASR 时间码只提供候选时刻，不识别故事含义。

<a id="execution-and-storage"></a>

`video_contact_sheet` 返回带时间标签的视频概览图，默认3列3行九宫格，`columns: 3, rows: 2` 为六宫格。按从左到右、从上到下的源时间顺序排列；`frame_count` 可跨多页，`timestamps_seconds` 指定具体时刻，或用 `frame_interval_seconds` 按间隔取帧且不同时指定帧数。`strategy: scene` 优先查看检测到的切点两侧，在结果和清单中保留 `sampling_plan.selected` 与全部尚未查看的 `sampling_plan.deferred` 候选。清单保留原始抽帧引用。成功结果按可用的 `video_inspect` 声明说明细看选项：完整审看通过 `scan` 与 `timestamps_seconds` 增加候选，旧 `sample` 在所需元数据核对后接受有界区间内的指定时刻。该工具未提供时，`manifest_path` 仍保留实际单元时码；概览序号不是 review 帧号。本次仅返回概览页图像，宫格不会签发受信任的视频检查凭据。启用 `requireCompleteReview` 时，只有 `reviewContactSheets` 为 true 才注册此工具；Muse 短剧预设打开它，让转写把一集排成连续画面条来看（`columns: 6`、`rows: 2`、`frame_interval_seconds: 0.25`，每次 6 秒）。这些页不给完整审看增加帧或观察记录，也不会让审看完成。完整审看只接受两种调用：不留空档的画面条，即 `frame_interval_seconds` 不超过 `reviewContactSheetMaxIntervalSeconds`（默认 0.25），且不带 `frame_count`、`timestamps_seconds` 或 `strategy: scene`；以及放大看的指定时刻，即 `timestamps_seconds` 相邻不超过同一间隔。其他调用一律以 `VIDEO_REVIEW_REQUIRED` 拒绝，抽样概览不能代替逐图查看。

概览配置为 `contactColumns`、`contactRows`（默认均为3）、`contactTileWidth`（320像素）、`maxContactFrames`（32帧）、`maxContactRangeSeconds`（300秒）、`maxContactPixels`（每页16,000,000像素）和 `maxContactBytes`（全部页合计8MiB）。单格保持源比例，标签使用实际解码时间。还须满足图片存储的尺寸限制。超大布局、冲突的采样参数、源文件变化和已有清单均报错，不静默丢帧；长视频按 `next_start_seconds` 继续查看。人物或动作的细节验收不能只用缩略图。

`image_contact_sheet` 把多张本地静态图片拼成带标签的网格页，一次调用即可检查一批图片（例如三十张生成素材）。`file_paths` 接受 1 到 `maxContactImages` 张图片；`columns`、`rows`、`tile_width` 默认值与视频概览相同；`labels` 为每个路径提供一条标题（默认是从 1 开始的序号加文件名，按单格宽度截短）；`ocr`（默认 true）为每张图增加识别出的文字行；`language` 选择 OCR 语言。单格采用可读图片的典型宽高比，完整容纳、不裁剪。页面为按 `reviewContactJpegQuality` 编码的 JPEG 图片。结果列出每张图的 `index`、`label`、`path`、`width`、`height`、`page`、`cell` 和 `ocr_text`；无法读取、过大或无法解码的文件各自带 `error`，只有没有任何可读图片时调用才失败。OCR 复用 `video_ocr` 的引擎与桥接；引擎缺失时结果报告 `ocr.status: unavailable` 及失败码，网格照常返回。配置新增 `maxContactImages`（48）、`maxContactImageBytes`（每张源图 32MiB）和 `maxContactOcrCharacters`（每张图 400 字符）；`maxContactPixels`、`maxContactBytes` 和 `maxSourcePixels` 同样适用。该工具在完整审看部署中也会注册，且从不把文件内容作为文本返回。

## 执行与存储

`video_audio_clip` 沿用视频检查的文件读取权限、子进程沙箱、槽位与取消管理。它接受原片路径、开始／结束来源秒数和可选的预期 `source_version`；每次提取均在返回前复验来源可读性与版本。`maxAudioClipSeconds` 默认30秒，`maxAudioClipBytes` 对完整 WAV 默认限制为8 MiB。第一条音轨解码为48 kHz、16位 PCM，保留单声道或双声道，更多声道明确失败。结果保留请求区间、实测第一份音频样本的来源时间、实际时长、SHA-256及持久 WAV 附件。不修改原片，版本复验失败不返回部分附件。既有成片听校的来源回执与检查保持独立。

读取经由 `ctx.fs`；探测和解码经由 `ctx.subprocess`，遵守当前 Session 文件策略。受限执行要求有可用沙箱提供方。FFmpeg 只接受本地文件与管道协议。源文件大小、编码画面面积（`maxSourcePixels`，默认 33,177,600）、时长、画面尺寸、完整图像字节数、进程超时和同时检查数量均可按部署配置。`maxConcurrent` 统一限制同一插件实例所有 Session 和视频工具的解码工作。只有解码时才占槽位：扫描、抽帧、OCR、取样，以及 `video_contact_sheet` 和 `image_contact_sheet` 的整次调用。完整审看的网格页（`contact_sheet: true`）用已经抽好的帧拼成，在释放槽位之后进行，所以从不等槽位。探测元数据、读取和记录（`status`、`observe`、`events`、`timeline`、`compare`、`revisit`、`close`、`reopen`），以及图片都已缓存的 `next` 批次，都不等槽位。接着取下一批的 `observe` 保留已记录的观察，只在马上有空闲槽位时才取下一批；没有时提示稍后用 `next` 继续，不等待。扫描在拿到槽位之后才记录新的审看，所以等槽时繁忙或取消，你正在读的审看保持不变。默认值 `0` 按主机估算：Node 报告的本进程可用 CPU 数的四分之一，取 2 到 8，并且本进程可用内存每 2 GiB 最多一个槽位；Muse 短剧预设允许用 `MUSE_VIDEO_SLOTS` 按主机设置。每次要发出槽位时都检查整个 Host 进程的内存，所以其他 Agent 的插件实例上的检查也受它限制：使用中的 JavaScript 堆超过其上限的 `maxHeapRatio`（默认 0.8），或常驻内存超过本进程可用内存的 `maxMemoryRatio`（默认 0.7）时，新的调用立即被拒，收到 `VIDEO_INSPECT_LOW_MEMORY` 错误，其中给出这些数字、正在运行的检查，以及稍后再调用、同时只让 3 到 4 个子代理做视频工作的建议；正在等待的调用方继续等待，内存降到限值以下后再获得槽位。内存开始不足时记一条警告日志。设为 `0` 关闭对应的检查。所有槽位都占用时，调用方按到达顺序最多等待 `slotWaitMs`（默认 120000；`0` 立即失败）。仍未获得槽位的调用方收到 `VIDEO_INSPECT_BUSY` 错误，其中给出它在队列中的位置、按最近运行时间估算的等待时间、当前占用槽位的工具、请再次调用的建议，以及不要改用原始 FFmpeg 抽帧代替本工具的建议。位置保留 `slotTicketMs`（默认 180000），所以再次调用会接着等；空出的槽位交给最早且正在等待的调用方，不会为不在场的调用方空置。持有者在 `slotStaleMs`（默认 600000；每条媒体命令的启动、输出块和结束都算活动）内没有任何活动，或其 Session 已结束，就失去槽位、被中止，并记一条警告日志。短剧部署把 `slotWaitMs` 设为 300000，因为扫描会用 FFmpeg 解码整集，而并行转写工作者否则会在普通批次上收到繁忙错误。取消和卸载插件会停止等待中的调用方。每条命令都等待进程范围退出，包括取消和失败。卸载插件会取消并等待其活动检查。

选择 `windows-native` 时，随包 `scripts/ocr_bridge.ps1` 通过 stdin 接收有界的 base64 JPEG JSON。每批只创建一个 Windows OCR 引擎，并通过 stdout 返回有界 JSON；不使用可预测的临时图片、shell 字符串拼接、网络访问或运行时安装。固定的随包脚本使用仅限当前进程的 `ExecutionPolicy Bypass`，应用不会改变机器或用户策略。明确指定的识别语言不可用时失败关闭。源文件变化会中止发布；输出路径必须互不相同且位于工作区内，已有文件不覆盖。

选择 `rapidocr` 时，随包 `scripts/ocr_bridge.py` 在 CPU 识别前核对 RapidOCR 3.10.0、ONNX Runtime 1.23.2 及三个模型的 SHA-256。解释器以隔离的 UTF-8 模式读写 JSON，不受 Windows 代码页影响。模型随固定 wheel 提供，通过明确路径加载，识别时不下载。该模型没有逐词位置，返回行框及空的词数组，不编造词框。该 bridge 在一次 `video_ocr` 调用内只启动一个进程：RapidOCR 只加载一次，每批回答一行 JSON，直到调用关闭其 stdin，因此后续批次不再重复解释器启动、模型摘要核对和引擎创建。识别一批时同步抽取下一批画面；画面仍按顺序读取，识别文字不变。输入输出限制、取消、源版本检查和文件发布与 Windows 引擎共用。

画面先进入规范化附件存储，再作为图片块返回。清单在当前工作区创建，不覆盖已有文件，之后回读核对。源文件版本发生变化时中止发布。原视频保持不变；结果不包含远程媒体链接或账号凭证。清单与附件各有唯一的存储所有者，因此不发布 invariant 配套模块。

构建后的 `@deepseek-ai/dsh-tool-video-inspect/source-qa` 入口导出 `createVideoObservationVerifier`、`createVideoSourceQaVerifier`、`normalizeOcrText` 及核验器类型，与插件入口共享运行时 chunk，因此使用同一视频观察与来源签发投影。

`createVideoObservationVerifier(ctx)` 为当前 Session 的完整视频观察准备无需 OCR 的只读 Host 核验函数。插件启动时等待它，在所属插件生命周期内保留返回的 `VideoObservationVerifier`，再以 `(session, binding, signal)` 调用。其 `VideoObservationEvidenceBinding` 包含 `mediaPath`、调用方独立核实的 `mediaSha256`、`inspectionPath`、`inspectionSha256`、`sessionId` 和 `reviewId`。Host 要求每帧均已实际展示、记录观察且无未解决疑点，核对准确报告与持久观察、成功工具主体签发记录，并检测核验期间的源片或观察变化。不能用继承的观察替另一 Session 签发认可。它不读 OCR 文件、不调用媒体命令或模型。内容判断、必需时间区间和媒体 SHA-256 核对仍由消费方负责。

`createVideoSourceQaVerifier(ctx)` 为严格来源采用流程准备只读 Host 核验函数，调用方先独立核对媒体 SHA-256 与 OCR 内容。它要求真实发起 Session、成功且绑定摘要的 OCR 结果，以及当前已完整扫描、实际看图、逐帧记录且无疑点的持久视频观察，准确报告字节与真实返回路径必须一致。每份证据最多读取 64 MiB，并核文件系统版本；不会启动 OCR、抽帧或付费任务。同一 Session 恢复后，在工具主体签发记录存在时可复用原持久证据；缺少该记录的旧结果须重新扫描和 OCR。另一 Session 需自行实际本地审看与 OCR。这不使用旧采样收据，不改变已归档交付收据，也不认证剧情质量。

短剧源片审看可在每帧的 `observe.character_checks` 里记录角色核对。将一张清晰帧与项目正式参考并排看，记录角色、参考资产 ID、结果和可见理由。对照实际图片后填 `match` 或 `mismatch`。画面证据不够或缺正式参考时填 `needs_review`。复看同一帧只更新这次核对的角色，原有其他记录保留。严格来源核验会为现行 `mismatch` 或 `needs_review` 报出实际画面时间并暂停选用。条目保存的是模型看图结论。普通画面观察和不带角色核对的历史观察仍可读取。

Host 消费方先在插件启动时等待 `createVideoReviewReader(ctx)`，并在自身生命周期内保留该领域读取函数。将它传给 `videoReviewSummaries(reader, session)`，以及 `readVideoSourceTimeline(ctx, session, id, options, signal, reader)` 的最后一个参数。读取函数保有私有投影句柄，其他注册卸载后仍有效。Host 消费方可用 `videoReviewSummaries` 读取当前已记录的视频身份与显式 ASR 引用，再以明确的来源区间和字节／图片预算调用 `readVideoSourceTimeline`。请求的已记录 `frameIds` 从附件缓存读取，以真实图片块与时间线一同返回；省略 ID 时仅返回文字。该读取校验视频版本与缓存图片，不可用的可选 ASR 返回诊断，不另选来源、不抽帧、不修改观察进度。缓存缺失、源版本变化、无效帧选择和完整结果超限仅使本次证据读取失败，不新增交付条件。消费方须将返回块接入普通有日志的上下文或工具结果路径。`buildVideoSourceTimeline` 对已读取材料提供同一纯归组逻辑。

可选 `transcriptCandidates` 包含 Host 提供的当前任务起点与实际成功读取 JSON 的收据。review 没有显式 ASR 引用时，提供方规范化这些路径，排除旧任务与其他目录文件，在 `maxTranscriptBytes` 内完整读取结构化 ASR，并检查当前版本、SHA 和视频时间范围。只有一个不同的有效文件时标记为 `successful_read_candidate`；多个有效文件保持 `ambiguous`，不按读取顺序或修改时间选择。`transcript_resolution` 保留诊断与真实收据，材料摘要排除收据 ID 和诊断中的绝对路径。已有显式引用即使不可用也始终优先；候选解析不更新该引用，不搜索替代文件。同目录和时间相符不代表已验证视频与 ASR 同源。读取缓存图片后再次检查 ASR；变化后的语音材料被省略，不提交转写、不改变观察进度。


自适应抽帧在输出切镜元数据前按所选来源时间区间裁定解码帧，并按返回帧数预算划分区间，在每个时段内优先选择切镜、再选择发声片段。开头密集切镜不会占满整次概览；其余观察点仍保留为待复看，概览不代表连续观看。切镜只说明画面变化，须结合地点、时间和闪回标记判断是否换场；无对白段也可能转场，渐变可能不触发切镜检测。其余源时间区间沿 `next_start_seconds` 继续查看。

仅供 Host 使用的 `resolveTrustedVideoEvidence` 导出函数将导入清单与当前注册的真实执行记录匹配。它要求规范工具输出未变、各层外部执行成功、工具结果已提交，以及后续完成且支持图片的 AgentLoop 请求在供应商投影后保留全部返回图片。凭据绑定视频路径与文件系统版本、探测时长、元数据计划、实际采样区间、请求时刻、解码时间戳、附件、清单原字节摘要、投影后模型输入摘要与 Session 事件引用。`verified_readback` 仅说明清单回读一致；模型自填 JSON 不能签发凭据。单份凭据不表示全部计划窗口已抽帧。

未保存 Host 签发凭据的观察需要当前注册的真实证据；卸载或重启后须重新检查。Host 可在整集验收前或后向同一函数提供已保存的观察凭据，无需当前 Session。恢复通过 `sessionQuery` 读取原 Session，核对真实视频工具结果与成功的执行链，重建后续模型实际包含图片的输入，再检查当前源版本、清单与附件。它不重跑媒体命令或模型。原日志缺失或文件变化会阻断恢复。凭据依赖可信的 Host Session 存储，不是抵抗管理员修改该存储的签名。导出的 `TRUSTED_VIDEO_INSPECTION_RECEIPT` 解析器只校验文件字段；解析成功本身不建立可信性。

<a id="model-experience"></a>
## 模型体验

### `video_audio_clip` 工具

#### 模型看到什么

延迟发现的工具说明原声提取与回听用途。结果返回 `status=replay_only`、`listening_verified=false`、`paid_request=false`、来源／版本／时间依据及文件附件，明确写出“仅供回听，未听到。此文件不会作为音频输入送给当前模型。” 普通模型请求接收附件文字句柄，不接收音频字节。打开或返回文件不表示有人听过或辨认出声音。

#### Token 影响

查目录后加载一项定义；结果增加受限元数据和文件句柄。WAV 字节作为附件保存，不向普通请求增加原生音频输入。不产生 ASR、模型或付费请求。

#### KV Cache 影响

发现通过既有工具加载机制引入定义。每次结果追加来源／版本元数据和附件句柄，不重写先前消息。

### `video_inspect` 工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-video-inspect) 记录参数。完整观察结果分别提供跟进状态与证据覆盖；关闭结果停止建议下一批，保留实际缺口。结果追加精简元数据、清单路径、采样区间、适用时的下一区间，以及前置源时间码的真实图片块。结果明确写出“These are sampled frames, not continuous viewing. Audio has not been transcribed.” 通用持久工具卡展示调用及元数据。配置了预处理时，源仍在准备中的 `scan` 不返回帧，只给一句写明预计等待时间的说明，让模型先做别的集、语音识别或字幕识别，过后再扫描，不连续重试，也不在 bash 里另跑 FFmpeg。scene 切点偏少的新扫描附带 `cut_detection`：scene 与帧差两种切点数和一句说明。可选参数 `contact_sheet` 说明每格是一帧、计为已查看，单帧可用 `revisit` 获取；网格结果在每个 `VIDEO_FRAME_GRID` 标记后展示网格页，标记列出各格帧 ID。

#### Token 影响

工具参数定义增加固定请求开销。结果增加受限文字及最多配置数量的图片输入；图片计费与请求缩放归选定供应商所有。时间窗索引只随 `scan` 或 `status` 调用进入上下文，不随每次 `observe` 结果重复，长时间逐批查看时每批结果只含本批帧、计数和说明。可选 ASR 读取保留完整原始段，对照保留完整正文，受完整结果的配置字节上限约束；后续调用会回读已关联转写，仍受完整结果上限约束；原始段增加每次结果的文字量，不可用诊断不包含替代台词。事件归组、时间线读取和对照均不调用模型或语音服务。Host 返回的缓存图片最多按消费方确定的图片预算进入下一次有日志的请求。启用 `offloadObservedFrames` 时，每次成功的 `observe` 为其记录的各帧的所有保留图片写入一条 `image/offload` 决定。每次成功的 agent 循环请求之后，还有一条决定覆盖该请求开始前已记入日志的每张带标签帧图，唯一例外是未关闭审看中仍待观察帧的最新一份工具结果图片；无论模型这次回复的是工具错误、其他工具调用还是繁忙重试，这份图片都保留到 `observe` 记录该帧。因此重看结果、Host 附加的帧图、待观察帧的较早副本、已记录帧以及已关闭或已被替换审看的帧，都会在模型对展示它们的请求首次回复后移除。每条决定都记录说明 `该帧图已在之前的步骤中展示给你，为控制请求大小已从之后的请求中移除。你当时记录的observe仍有效；需要再看时，单帧用video_inspect的revisit，待查看帧用next。`，之后的请求在图片标识后发送这段说明，而不会使用请求上限占位文字。启用此项时，每个结果末尾附一条文字说明，区分附图与纯文字结果。附图结果写明本次图片数量；进度结果说明 `status` 不重复附图，不能用它判断此前图片是否送达。历史移除说明不否定原观察。模型可记录仍可见的待观察帧、用 `next` 获取待查看图片，或在记录前用 `revisit` 重看一帧已送达画面。短剧部署启用此项，否则每张帧图会在之后每一步重复发送。启用 `reviewObserveNextBatch` 时，已完整扫描且仍有待看帧的 `observe` 在同一结果里返回下一批图片，每批只需一步模型请求而不是两步；短剧部署启用此项并保持默认每批四帧，因为盲评对比中每批八帧明显降低了说话人归属和动作覆盖。模型设置 `contact_sheet` 时，每批按网格页数而非帧数发送图片。默认 320 像素格宽下，720×1280 源片的四帧批次从 3,686,400 像素降至 762,880（20.7%），八帧批次从 7,372,800 降至 1,716,480（23.3%）；1280×720 源片降至 7.2% 和 8.1%。实测质量 90 的 JPEG 网格页字节约为 `frameJpegQuality: 3` 单帧的 58%（竖屏）和 20%（横屏）。每个看不清的格子需要额外一张 `revisit` 图片。启用 `offloadObservedFrames` 时，网格页要等所有格子都不再待记录后才从后续请求移除。完整视频字节不会进入模型上下文。显式启用的元数据计划为每个窗口增加一条区间。Host 证据核验与已验收记录恢复不新增模型请求或模型可见上下文。

#### KV Cache 影响

工具结果追加，不改写之前的消息。参数定义或描述改变会改变可复用的请求前缀；画面附件在后续请求中增加视觉输入，直到常规图片卸载策略生效，或由 `offloadObservedFrames` 在观察记录后卸载，不待观察的帧则在展示它们的请求首次得到回复后卸载；每次这样的决定都会改变之前的消息，提供方缓存复用止于第一张被卸载的图片。

### `video_ocr` 工具

#### 模型看到什么

模型只收到精简且带来源标记的摘要：源版本、请求与实际扫描区间、扫描和文字状态、覆盖计数与范围、数量受限的片段预览，以及完整原始 JSON 和合并 TXT 路径。完整词框和所有片段保留在文件中，不膨胀每次工具结果。本工具不会把 OCR 与 ASR 来源混合。配置预处理后，尚未准备好的区间返回 `scan_status=preparing`，附已好的区间、预计等待和一句说明，不给证据路径；工具说明要求模型先用已好的区间或做别的步骤、过后再调用，而不是重试或在 shell 里另跑 FFmpeg 或 OCR。

#### Token 影响

参数定义增加固定请求开销。结果只增加受 `ocrPreviewSegments` 控制的有界文本；帧字节和原始 OCR JSON 不进入模型上下文。长视频继续扫描需要更多工具调用，但每次都提供明确续扫点，内部不增加模型轮次或 ASR 请求。

#### KV Cache 影响

结果追加，不改写之前的消息。固定参数定义会改变可复用请求前缀；只有调用方主动读取证据文件时，其内容才进入上下文。`preparing` 结果不含图片或证据路径，只增加一段有界文本，不增加图片输入。

### `drama_prep` 工具

#### 模型看到什么

注册目录的状态：显示路径、已准备的集数、已达到的预取集号、是否因磁盘压力暂停预取、每集的文件名、从 1 开始的集号与状态，以及每个名字像视频却被跳过的文件及其原因。对同一目录再次调用返回同一份报告和当前状态。

#### Token 影响

参数定义增加固定请求开销。每次调用增加一份有界状态文档，篇幅随集数增长；图片、转写和 OCR 文本都不进入模型上下文，调用本身不发起模型请求、ASR 请求或付费工作。

#### KV Cache 影响

结果追加，不改写之前的消息。固定参数定义会改变可复用请求前缀；重复查询各自追加报告，不改动更早的消息。

### `image_contact_sheet` 工具

#### 模型看到什么

先是摘要（图片、页、列、行数量，OCR 状态，失败文件），随后每页给出格子清单（序号、标签、路径、尺寸、格号、识别文字）和实际的网格图片。OCR 文字是机器识别，结果中已如此标注；模型对照图片核对要求的文字，并用 `read_image` 打开存疑路径。

#### Token 影响

参数定义增加固定请求开销。结果每页增加一张图片（默认九格）和每格一行文本，每张图的识别文字受 `maxContactOcrCharacters` 限制。三十张图约占四张页面图片，而不是三十次 `read_image` 调用。

#### KV Cache 影响

结果追加，不改写之前的消息。固定参数定义会改变可复用请求前缀；页面图片在后续请求中增加视觉输入，直到常规图片卸载策略生效。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延期工作

- 原声回听文件不等于自动听音。模型听音需要另有获权且计价明确的音频线路；本工具不选择或调用线路。缺音频样本不证明静音，片段提取不分类声源或统计事件次数。

- 采样可能漏掉短暂动作、转场和口型变化。需要检查有疑点的时间码和后续区间；采样不证明全片已覆盖。
- 抽样 OCR 可能漏掉短时、艺术字、移动或低对比度字幕。即使 `complete` 且 `no_text_detected`，也只描述计划采样，不能数学证明视频没有字幕；面向用户的流程必须显式决定是否回退。
- Windows OCR 的质量与语言支持取决于本机已安装的识别器。本包会报告语言或引擎缺失，不负责安装。
- 画面观察不能证明对白、说话人归属或声线一致。语音转写与人工听辨是独立步骤。
- 事件含义、连续发言归组和事件在正文中的覆盖，需要结合实际来源判断；工具只报告引用、时间重叠和字面候选，不执行语义审校。
- 解码支持取决于安装的 FFmpeg。工具不获取网页链接、不使用供应商原生视频输入，也不自动识别人物。
- 后轮图片输入凭据要求全部目标帧仍可见，不计已卸载的图片。它仅证明采样图片送达，不证明注意力、故事理解、艺术质量或连续观看。故事覆盖、未解关键问题与语义判断仍由调用方负责。
- 证据恢复要求原模型路由及其支持图片的投影仍可用。助手带有其他供应商的私有回放状态，而此处不能重建适配器专属投影时，不签发凭据；此类供应商切换须使用新 Session。
- 网格格子把画面缩到 `contactTileWidth`，字幕、小道具和面部可能无法辨认。无论格子是否清晰，拼入网格的帧都计为已展示；单帧仍可通过 `revisit` 获取。
- `image_contact_sheet` 的缩略图和 OCR 可能漏掉或误识小字、标志和人脸；OCR 需要已配置的引擎（`windows-native` 只能在 Windows 运行），且工具不判断某个标志是否为现实品牌。存疑图片由模型用 `read_image` 确认。
- 路线请求图片预算挤掉的帧图（含仍待观察的一帧）会带上 `dsh-compaction-image-offload` 的请求上限占位说明，而不是帧移除提示；批次收缩让这类遗漏保持少见。
- 预存帧图只覆盖已存扫描里的帧；补看时间和不确定上下文的帧在调用里当场解码并占媒体名额。一组帧图只保留到某次审看拿全为止，之后同一内容的第二次审看在调用里当场解码。文字结果（字幕识别和扫描）绝不为腾空间而删除。容量上限绝不删除已存的识别文字：会让总量超过 `prepMaxBytes` 的源停在 `paused`，在需要它的那次调用里当场识别。`prepMinFreeBytes`（10 GiB）另在可用空间不足时暂停预取，等待中的调用照常服务。配置了不同 `prepDirectory` 的两个注册不共享记录。

<a id="dev-note"></a>
### 开发备注

视频 EOF 比较夹具启动真实媒体进程，并沿用已配置的[测试和清理预算](../../../docs/testing.zh.md)。

聚焦测试使用原创合成 FFmpeg 素材、真实 PTC 执行、文件系统读取、规范化附件与无密钥脚本模型，检查实际请求中的图片块，并覆盖注册丢失与已验收记录的日志恢复。记录 Session 场景通过正式 profile 加载插件，只替换确定性的媒体进程输出。

`frameFormat` 可选 `png`（默认）或 `jpeg`；`frameJpegQuality` 指定 FFmpeg JPEG 量化值，范围 1–31（默认 2，PNG 忽略）。创作模式使用 JPEG，每次默认返回四帧，降低请求上传体积并保留源时间戳。画面尺寸应足以辨认字幕和人物；编码完成不代表模型已观察画面。

OCR 单元测试无需识别器即可覆盖多语言证据、MJPEG 边界、严格水印标记和部分覆盖。bridge 路径夹具使用本机绝对 file URL，并以本机分隔符精确比对 ASAR 展开、源码及已展开的完整路径。Windows 组合测试使用真实 FFmpeg 抽帧，只对 OCR bridge 输出使用确定性进程内替身。随包 PowerShell bridge 和已安装语言行为仍需在 Windows 打包验收中确认。
