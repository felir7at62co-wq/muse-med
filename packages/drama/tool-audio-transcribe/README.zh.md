---
description: "通过当前 Muse 账号转写已授权的本地媒体，并保留带时间戳的项目版本产物。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-audio-transcribe

[English](README.md) | 中文

## 概述

Host 工具 `audio_transcribe` 通过已登录的 Muse 账号，把本地音频或视频转成带时间戳的文字。`start` 先保存幂等收据，再提交计费云端任务；`inputs` 列表一次调用提交多个文件，每个文件一张收据。`inspect` 查询原任务，不再次上传，完成后把 TXT、JSON 和 SRT 写入 `transcript/raw/`。`refresh` 用一次只读调用读取多张收据，并发布已完成的结果。`status` 可用原 ID 补传尚未受理的暂存音轨，可能产生费用。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

<a id="use-this-package"></a>
## 使用本包

每次上传或补传前，Host 会按已设置的 `MUSE_REFERENCE_MEDIA_EGRESS_ROOT` 目录及 `MUSE_HELD_MEDIA_SHA256` 清单核对原文件与暂存音频。任一限制生效时，还会比对暂存字节和收据摘要。用 `inspect` 可只查原任务而不上传。

桌面在标准、PTC、创造、编辑与短剧模式中装载此工具，极简模式除外。开始前须登录 Muse 账号，云端网关还须单独启用转写。模型不能提供服务商凭据。

```json
{"method":"start","project":"<project root>","input":"<authorized local audio or video>","language":"zh","purpose":"screenplay"}
{"method":"start","project":"<project root>","inputs":["<episode 1 media>","<episode 2 media>"],"language":"zh","purpose":"screenplay"}
{"method":"inspect","project":"<same project root>","receipt":"<start receipt path>"}
{"method":"refresh","project":"<same project root>","receipts":["<receipt 1>","<receipt 2>"]}
```

字幕校时使用 `purpose: "subtitles"`，走极速识别；音视频转剧本使用 `"screenplay"`，走标准识别。新任务默认 `subtitles`。收据和每个音轨分段保存解析后的用途，查询与恢复使用该值。未完成任务不能改用途；同一原片确需另一用途且已获额外计费授权时，必须显式指定用途，新任务使用独立版本收据和任务 ID，旧任务保持不变。省略用途不会跨用途新建付费任务。无用途字段的旧收据在恢复时仍保留旧路由。网关选择标准版本与私有资源。视频转小说和剧本的语音来源优先用已授权 ASR；只有确认队列满时，才将尚未提交且有可靠可见文字的工作按实测速率分给 OCR，不设固定比例。已受理排队任务保留付费身份，排队本身不证明全池容量耗尽。无语音不是识别失败，OCR 与 ASR 保留独立来源，均不能证明未观察的画面动作；标准版本不自动视为质量等价或降级。

`start` 可用 `service`（`flash`、`standard-v1` 或 `standard-v2`）指定档位，不走用途对应的档位。上传之前，工具先向网关查它有哪些档位，网关没开的档位直接拒绝；没有这个接口的网关会忽略该选择、按别的档位计费，所以也同样被拒绝，选择不会被悄悄换掉。收据记下这个档位，每个分段、重试和补传都再次带上它。同一源文件更早的收据若跑在别的档位上，指定了档位的 `start` 不会沿用它，该文件会重新转写、重新计费；没指定档位的 `start` 仍照原样沿用。`{"method":"services"}` 列出网关的档位和每音频小时的标价，带 `inputs` 时按本地时长估每个文件的价钱，分段方式与 `start` 相同；不上传、不计费。结果带 `cost`（`fen`、`yuan`、`state`，只有一种标价时还有 `yuan_per_hour`），分段收据按各段相加：`quoted` 表示任务还在跑，`charged` 表示已完成并计费，`not_charged` 表示失败、没收费，分段收据各段情况不同时为 `partly_charged`。模型要把金额告诉用户。网关没有计费字段时不带 `cost`。

任务回包里写明谁提交、什么时候提交和结束（`submitted_by`、`submitted_at`、`finished_at`）时，回执会记下来并随结果返回；分段回执报最早的提交时间，所有段都结束后报最晚的结束时间。`daily_quota` 被拒时，网关说明了是哪个额度就返回 `quota`：谁的额度、单位、已用、上限和多少秒后恢复。网关没有这些字段时结果里也没有。

`start` 接受 `input` 或 `inputs` 二者之一，`inputs` 列出 1 至 `maxBatchInputs` 个文件；两者同时给出、空列表或超出上限均为参数错误。批次在任何探测、提取或上传之前，拒绝按相对路径解析后重复列出的文件，以及不是普通文件的条目。随后按列表顺序逐个处理，一次只上传一个；`items` 按输入顺序为每个已处理文件返回一条结果，并以 `input` 原样回显给定字符串。仅在批次中，已有同用途未完成、完成、无语音或失败收据的文件直接返回该收据，不新建计费任务；单个 `input` 在任务结束后会创建新版本。已有源文件摘要的收据只在摘要与当前文件匹配时复用。同一路径重新生成的文件会创建新版本。可复用收据的识别语种与当前请求不同时，停止上传并提示核对原收据。如果两次启动重叠，后发现新收据的一次停止并提示使用该收据。没有源文件摘要的同用途已结束旧收据无法说明它转写的是哪份字节，所以批次在该文件处停下，以 `{input, error}` 写出这份收据，而不是再次计费；用单个 `input` 会把当前文件转写为新版本。自行准备音轨的 Host 工具从 `./runner` 子路径导入收据操作以及 `extractSpeechPcm`、`speechWavHeader` 与 `readPublishedSegments`。网关从未确认提交、仍为 `prepared` 的收据按 `status` 的流程完成：先查询，只用原 ID 上传。某个文件在本次调用中自身的提交或恢复上传被拒，或在本地出错（以 `{input, error}` 报告）后，批次停止，其余文件列入 `not_started`。原样再次发送同一列表即可继续，并沿用已创建的全部收据。待完成条目共用一个顶层 `polling_note`，不逐条附带；试用额度耗尽的提示保留在对应条目上。

`start` 和 `status` 自行处理 `upload_busy` 与 `request_rate` 拒绝：拒绝带整秒 `retry_after` 时，在等待预算 `uploadRetryBudgetMs` 内等待该时长，再以同一 ID 重新提交同一暂存音轨。一个批次共用该预算，只有等待时间计入，长时间提取不会耗尽它。网关在记录 ID 之前拒绝这两类请求，且每个账号和 ID 最多发起一次计费提交，所以重试不会新建第二个任务。等待时长超过剩余预算的拒绝和其他拒绝立即返回；取消会停止等待。

限流拒绝返回安全的 `error_code`、原收据，以及可选的 `retry_after_seconds` 和 `resume_status`。按建议等待后恢复原收据。`status` 先查询；网关确认任务尚未受理后，可能用原 ID 补传一次暂存音轨，产生识别费用。账号额度、登录过期和幂等冲突不提供立即恢复调用：先处理具体障碍，再明确恢复。`inspect` 和 `status` 可传 0–30 秒的 `wait_seconds`（默认 0），正数预算覆盖各分段的网关查询和等待，包括尚未返回的单次查询；0 表示只查一轮，各次请求仍遵守账号的状态查询时限。工具发布已完成结果或返回最后观测到的状态。`status` 仅首轮可以恢复上传，已确认的补传及其重试等待、本地产物发布另有各自限制；后续轮询均只读。取消会停止等待和后续查询。agent 的 next-step inbox 出现用户消息时，`@deepseek-ai/dsh-tools` 共享的 `releaseOnUserMessage` 信号会提前结束 `wait_seconds` 等待；进行中的查询照常完成，任务继续运行，仍在处理的结果保留 `resume_status`。待完成结果提供 `resume_status` 与 `polling_note`；本地收据只是快照，不调用工具便不会更新。`remote_status_unknown` 出现在只读本地文件得到的结果上，表示本次没有查询云端；单看收据文件及其修改时间不能判断任务死活。`refresh` 一次查询 1–100 张收据，逐张实时回读并发布已完成结果，任一张出错只记在该张上；它绝不提交或补传音轨。每张收据还记录提交的音频秒数 `audio_seconds` 和分段数 `segment_count`，旧收据可缺失。遇到 `inspect_receipt` 或需恢复上传时立即结束等待。分段结果返回已完成数与总分段数。可用的 `service_version`、`queued`、`error_code`、`provider_diagnostic` 与 `recovery` 会返回并保留到收据及音轨分段，旧收据可缺失这些字段。带 `resume_upload` 的失败收据仍可恢复：重复 `start` 返回原收据，一次明确的 `status` 最多对每段补传一次原 ID。`poll_original` 查询原任务，`wait` 保留原身份，`resume_upload` 只允许补传已确认尚未向供方提交的原 ID。`inspect_receipt` 停止盲等：已结束且 `no_query` 的极速请求无法靠等待补回丢失响应，绝不自动新建付费任务。客户端网络错误仍先回读网关，不能预判提供方状态；已受理任务的网关记录消失也不自动补传。分段结果显示阻塞分段的诊断，各原始分段的元数据仍在收据中。所有平台返回的绝对路径均使用 `/`。

`inspect` 查询网关从未受理的任务（例如首次上传被拒后）时，返回 `preparing`、`error_code: "job-not-found"`、指向同一收据 `status` 的 `resume_status`，以及不要删除收据的提示；不写入任何文件，也不上传。适用于未记录服务版本或恢复状态、暂存音轨仍在的 `prepared` 或 `uncertain` 收据，也适用于满足同样条件的分段，由 `diagnostic_job_id` 指明该段。无法恢复的缺失任务，即暂存音轨已过期、分段留存已过期，或收据已记录受理服务或恢复状态时，以 `job-not-found` 报错。

相对的 `project` 以当前会话工作区（会话 `cwd`）为基准解析，相对的 `input` 和 `receipt` 以 `project` 为基准解析；都不以 Host 进程目录为基准，会话没有工作区时相对 `project` 为参数错误。`start` 探测素材，用 FFmpeg 提取 16 kHz 单声道 PCM WAV，在 `transcript/jobs/` 记录任务 ID 和音频摘要。Unix 上工具创建的转写目录权限为 0700，暂存音频、收据和转写产物权限为 0600。提交结果不明时保留收据。上传超过账号时限返回 `upload-timeout`；查询未及时返回则返回 `query-timeout`。两者都报告状态待确认，提示用 `inspect` 查询原收据；再次上传前先查询该收据。服务器确认任务不存在时，才能用原密钥和暂存音频 重试。完成后写 `transcript/raw/<素材名>-vN.txt` 、`.json` 与 `.srt`；无语音时只保留收据。离线 Python 技能仅在用户明确要求离线时使用。

取消调用会终止正在执行的媒体提取和 HTTP 请求，停止后续分段提交或查询，并等待已启动的工作结束。保存收据前取消会删除暂存音频；已有收据保留音频与原任务 ID，供之后明确调用 `status` 恢复。云端已受理的任务仍可能继续执行并计费。已经开始的本地写入会先结束，再返回取消结果；之后不再发布产物、替换收据或删除暂存音频。已经发布的文件会保留，供通过原收据恢复时核对。

本地媒体命令超时或诊断输出超限时，即使终止后的进程以成功状态退出，也会拒绝本次命令。每条命令的标准输出最多收集 65,536 个字符，标准错误累计最多 65,536 字节；保存收据前提取失败会删除暂存音频，并且不发起付费提交。

| 配置 | 默认值 | 含义 |
|---|---|---|
| `ffmpegPath`、`ffprobePath` | `ffmpeg`、`ffprobe` | 桌面安装包通过 `DSH_FFMPEG_PATH` 和 `DSH_FFPROBE_PATH` 提供随包路径。 |
| `commandTimeoutMs` | 600,000 | 本地探测或提取的超时毫秒数。 |
| `maxDurationSeconds` | 18,000 | 本地接受的素材最长秒数。 |
| `pollIntervalMs` | 2,000 | 有界等待期间查询原任务的间隔。 |
| `chunkSeconds` | 600 | 每个云端任务的最长秒数；原素材仍受 `maxDurationSeconds` 限制。 |
| `maxAudioBytes` | 100,000,000 | 单段提取音频的最大字节数；服务器另有独立上限。 |
| `uploadRetryBudgetMs` | 120,000 | 单次调用等待 `upload_busy` 或 `request_rate` 后再次提交同一暂存音轨的总等待毫秒数；0 表示立即返回拒绝。 |
| `maxBatchInputs` | 10 | 单次批量 start 接受的 `inputs` 最大数量。 |

供应商额度诊断区分普通轮询与试用额度耗尽。可查询任务确认 lifetime 额度耗尽时，返回 `inspect_receipt` 并提示管理员恢复原应用对应资源，保留原任务和收据。`no_query` 的极速任务保留停止查询提示和额度诊断。`recovery.retry_after` 同步到 `retry_after_seconds`。再次轮询前，等待网关建议时间和 `pollIntervalMs` 中较长的一项。等待预算先到时，工具返回最近一次状态。后续查询成功会清除过时错误字段，直接发布原任务结果，不再次提交。

<a id="understand-the-implementation"></a>
## 实现说明

Host 账号服务读取绑定网关源地址的已保存会话，把音频发送到 `POST /api/asr/jobs`，再以同一账号查询 `GET /api/asr/jobs/:id`。cookie、TOS 签名 URL 和提供方密钥均不返回给模型。网关负责账号隔离、限额、提供方执行与临时音频清理。标准版使用私有 TOS 对象；极速版直接发送私有暂存音频。提交状态不明时保留原 ID 供回读核对。服务器配置和发布步骤见 [`services/muse-accounts`](../../../services/muse-accounts/README.zh.md)。

网关选择标准版或极速版识别。极速版使用[录音文件极速识别接口](https://www.volcengine.com/docs/6561/1631584?lang=zh)，每次最多两小时、100 MB。工具自动切分长媒体，将源文件 SHA-256 和分段任务 ID 保存在收据中，再把句子与字词时间戳合并到原媒体时间轴。默认十分钟 PCM 分段约 19.2 MB。提取时按重采样后的采样点数截取并重置输出时间戳，避免压缩音频包时间戳让分段变长。旧收据低估已提交音轨时长时，回读会核对原音轨摘要与实际时长，再接受超出计划范围的语音；真正超出音轨的时间戳仍会报错。分段在原身份和摘要下保留已验证时长，暂存音轨清理后，后续查询仍保留警告，并能根据云端原任务重建缺失产物。`timing_warnings` 标识这些旧分段，保留原词和原时间戳，边界可能重叠。未保留时长的旧收据仍可读取完整的已发布产物；恢复时核验仍在的原暂存音轨，若时长证据和产物都已缺失，则明确提示恢复原音轨，不用识别时间戳推测时长，也不为补回证据新建付费任务。已完成任务不需补传。产物原子发布，不覆盖不同内容；重复查询会核对已存在的相同产物。极速请求结果未知时保持未解决状态，不自动再次计费。

Host 提供 `museTranscribeRelease`（DS Bot 的转写放行）时，`start` 提交项目与输入的绝对路径，并提供读取在途收据的函数。被拒时直接返回原因，媒体处理尚未开始。放行后，新收据记录各自的放行编号（主人本人这一轮记 `owner`），调用结束时归还积压预留名额。复用旧收据以及 `inspect`、`refresh` 和 `status` 都沿用已有放行编号。

工具未声明并发安全，同一消息中的 `start`、`inspect` 和 `status` 调用逐个执行，也不保留本地上传队列。工具在发起网关请求前用本地保存的账号核对收据归属，身份读取与聊天模型目录刷新互不依赖。网关已按账号串行处理上传，本地并行上传只会触及其待上传数量上限；上传和查询共用网关每账号每分钟 60 次请求的限制，并行轮询会耗尽该额度。`inspect` 也会保存收据并发布产物，同一素材的两个并发 start 可能都错过收据扫描，从而创建两个计费版本。

不发布运行时 invariant 伴随模块，因为任务收据和已注册工具各由一处存储或注册表持有，没有可能独立产生分歧的第二份状态。

保留可用的说话人编号到带时间码 JSON；TXT 和 SRT 保持原有的纯台词格式。合并分段时为每个编号添加原始任务标识，避免不同任务里的同号声音悄悄合并。完成发布与缓存回读都从实际 JSON 计算 `speaker_summary`，包含总片段数、有标签与缺失标签片段数、观察到的声学分组数及 `available`、`partial` 或 `not_provided` 覆盖状态。缺少标签仍可使用原转写，不触发重新提交。分组数不是人数，一个分组不能证明只有一位说话人。角色归属须另行核对声画证据；这些标签不能证明已试听音色或核实跨集身份。

<a id="model-experience"></a>
## 模型体验

### `audio_transcribe` 工具

#### 模型看到什么

[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-audio-transcribe)记录 start/inspect/status/refresh/services schema。结果包含状态、收据路径、任务 ID、完成产物路径，以及可用时的 `audio_seconds`、`segment_count`；只读本地文件得到的结果另带 `remote_status_unknown`，实时查询网关得到的结果另带 `account_inflight`，即该账号尚未结束（含结果不明）的任务数。`refresh` 返回按收据顺序排列的 `items`，每张给出实时状态或该张自己的错误。完成回读另附说话人标签覆盖摘要，简短提示读取 `output_json` 并按时间码结合画面核对角色归属。通用持久化工具卡展示调用与结果。`inspect` 或 `status` 的等待因用户消息提前结束且任务仍在处理时，结果的 `polling_note` 为“用户发来了新消息，本次等待已提前结束；转写仍在云端进行，原收据有效。先回复用户，之后按 resume_status 调用 inspect 查询；不要重新 start。”`queue_full` 结果在原样 JSON 前增加“Muse 转写队列已满，请稍后重试”，明确指向 Muse 自身队列，而非提供方容量；本地超时另附提示，指向原收据。批量结果的一行摘要按输入顺序标明各项状态，并列出本次未开始的数量。批量 start 返回按输入顺序排列的 `items`，每条是带 `input` 的单文件结果，或使批次停止的 `{input, error}`，另附 `not_started` 和一个共用的 `polling_note`；任一条目为 `queue_full` 时，队列提示只出现一次。`screenplay` 用途结果为 `silent` 时，JSON 前附一条提示：服务判为无语音不能证明本集没有对白，应以 `video_ocr` 核对硬字幕、以 `video_inspect` 核对口型和画面；确有对白时用单个 `input` 并带 `purpose: "screenplay"` 重转一次，新建计费版本，因为批次只返回原有 silent 收据；重转仍为 silent 时不再重转，以字幕和画面为准；批量结果中只出现一次。`inspect` 查询从未受理的任务时返回 `job-not-found`、`status` 调用参数和不要删除收据的提示。媒体字节、账号 cookie、对象 URL 和提供方凭据不进入参数或结果；工具调用及返回路径仍属于 Session 数据。

#### Token 影响

可选用途和档位枚举、`inputs` 参数、`services` 方法和描述中关于批次与档位的句子增加有限的请求开销；每次结果增加简短状态、收据已有的用途、网关报了价时的花费和本地路径；完成回读另附固定大小的说话人计数与提示，队列拒绝或本地超时另增加一句解释。批次为每个已处理文件返回一个状态标签和结果，`not_started` 只列出未处理路径，轮询说明只附一条，总量受 `maxBatchInputs` 限制。展示批次分支的结果类型（如 PTC 提示）会在 `items` 内再列出一次结果字段。刷新结果每条只加收据、状态、查询时间和产物路径，`refreshed` 只记条数。

#### KV Cache 影响

工具结果追加，不改写已有消息；描述和 schema（包括 `inputs`、`receipts`、`service` 与批次、刷新、档位结果分支）属于可复用的请求前缀，改动它们会改变该前缀。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与后续工作

- 云端识别要求已登录 Muse 账号，且服务器已部署并配置 ASR。工具不抓取网页链接；原始媒体必须在本地可读。
- 无语音时不生成原始转写。提供方时间戳与识别内容仍须人工核对，离线模型不会自动回退启用。
- 远端任务超过留存时间仍未解决时，网关删除临时音频；下一次 `status` 删除本地暂存音频，但保留收据和原任务 ID 供只读对账。
- 批次按顺序处理上传，在调用返回时报告各项状态。拒绝或超时后，不会在后台继续暂存剩余输入。
- 同一账号的并发调用者会争用网关的待上传数量上限，每次重试都是一次新的上传请求，计入每分钟请求上限。
- 暂存音轨已过期或收据已记录受理服务时，`inspect` 以错误报告 `job-not-found`，不提供恢复调用。

<a id="dev-note"></a>
### 开发备注

修改收据恢复或响应校验前，应运行聚焦 runner 与账号客户端测试。`services/muse-accounts` 的网关测试用替身覆盖账号隔离、限额和状态不明的提供方提交，不产生真实计费调用。
