---
kind: package-reference
description: "使用固定版本的 GPL 引擎和 Muse 会话权限下载红果分集。"
---

# Muse 红果下载

[English](README.md) | 中文

<a id="use"></a>
## 使用

本插件使用 [jackotom/hongguo-drama 8.5](https://github.com/jackotom/hongguo-drama/releases/tag/v8.5)，固定提交为 `d71d6472056969493a2aedff05d5e8662369efbe`。Node 引擎包含 openhongguo SDK、App 片源以及网页和旧接口的回退。Muse 提供 JavaScript 引擎，并在加载引擎前注入 SDK 取源钩子：本机存在红果短剧 App 时，只有 App 通道才能取到的片源由 App 包内的 `hongguo-sdk-playback` 解析；没有可用执行文件时钩子返回空，引擎保持原有的无 SDK 行为。上游桌面 SDK helper 的 `--serve` 会话和批量模式未启用。自动画质可使用通过校验的网页完整分集。指定画质时须满足所选分辨率。对应源码、GPL-3.0 许可和原始声明位于 `upstream/`。

创作预设按会话启用插件。部署配置 `quality` 默认 `auto`，也可固定为 `1080p` 或 `720p`；`sdkMaxHeight` 默认 `null`，设为整数（例如 `480`）时 SDK 取源只保留短边不超过该像素的最高一档（竖屏源的 `vheight` 是长边，口径与 `quality` 的清晰度一致），过滤后为空则不过滤；`sdkSourceBudgetMs` 默认 `60000`（5–300 秒），是引擎给 SDK 来源的取源预算，执行文件超时始终比该预算小 5 秒，保证超时由执行文件先报 `SDK_TIMEOUT`；`ffmpegExecutable`、`ffprobeExecutable`、`bytevc2Executable` 必须是绝对路径。ByteVC2 片源保持分辨率转换为 H.264/AAC；`bytevc2Concurrency` 限制并行转换数（默认 1），`bytevc2Threads` 限制解码及编码线程数（默认 2）。ByteVC2 密钥只在线程内传递，不进入进程参数。`decryptionConcurrency` 默认 1，`maxDecryptionBytes` 默认 256 MiB，`decryptionWorkerHeapMb` 默认 128。桌面预设使用内置媒体工具。新下载引擎不需要旧 Java 签名器、原 Python 模块或 v2 授权服务。共享 Python 准备仍供独立的番茄下载使用。

SDK 执行文件按顺序解析：环境变量 `MUSE_SDK_PLAYBACK_BIN`（绝对路径）、插件包内 `native/sdk-playback/<平台目录>/`、环境变量 `MUSE_SDK_PLAYBACK_PY`（源码 `resolve_cli.py`，用 `MUSE_SDK_PYTHON` 或 `python3` 运行）、macOS 上红果短剧 App 包内的执行文件；都不满足时不做 SDK 取源。超时默认 90 秒，`MUSE_SDK_TIMEOUT_MS` 可调（钳 5–300 秒）；缓存目录默认在系统用户缓存目录下的 `hongguo-drama/sdk-playback`，`MUSE_SDK_CACHE` 可覆盖。执行文件是第三方的 PyInstaller 程序，由上游项目为 macOS 和 Windows x64 构建、随其桌面 App 发布；它不在本仓库里，Git 忽略 `native/sdk-playback/`。只有打包的人在运行 `scripts/pack.mjs` 之前把它放进 `native/sdk-playback/<平台目录>/`，包里才会带上；`scripts/pack.mjs` 打完会列出包里带了哪些平台，一个都没带时给出警告。macOS 上由已安装的红果短剧 App 提供执行文件；云端运行 Linux 版，通过 `MUSE_SDK_PLAYBACK_BIN` 指向它（[云端部署](../../../deploy/cloud-muse/README.zh.md#hongguo-downloads-on-the-cloud)）。上游不出 Linux 版；[`scripts/build-sdk-playback-linux.sh`](scripts/build-sdk-playback-linux.sh) 用 `SOURCE.json` 里那个版本的上游检出，在 linux/amd64 容器里按上游 macOS 构建的输入、包版本和 PyInstaller 选项构建，并在旁边写下镜像摘要和 SHA-256。SDK 取源因为找不到执行文件、或找到的执行文件起不来而失败时，`source_unavailable` 的说明会写出每一级跳过的原因或执行文件路径。

下载参数为十进制字符串 `seriesIds`，可选正整数集号 `episodes`、`quality`（`1080p`、`720p`、`auto`）和 `outputDir`。每次请求固定所选画质，并发请求和重试不会改变其他请求的来源。开源引擎省略 `quality` 时采用部署配置；官网公开播放器和授权媒体目录则默认 `auto`，保持原有的源文件语义。固定画质要求实际短边至少达到对应像素数，不会暗降级；更高分辨率保留原样。`auto` 沿用上游兼容优先的选源规则。

`hongguo_download` 和 `hongguo_download_info` 也可以不给 `seriesIds`，改在 `title` 里给剧名（1–100 字）；一次调用两者只给一个。默认的 `legacy` 来源模式下，剧名用引擎自带的红果 App 搜索查找，它和下载用同一个匿名播放设备，不登录。比较剧名时不分全半角和大小写，忽略空格和标点。搜索先读第 1 页结果（约 20 部），只有还没出现剧名完全相同的才往后翻，最多 `titleSearchPages` 页（1–3，默认 3），每页一次请求。搜到的里面恰好一部剧名相同时，按它的编号执行，结果加上 `titleMatch`：所给剧名、`source: hongguo_app_search`、剧集编号、剧名和集数。几部同名（`title_ambiguous`）或只有别的剧名（`title_not_exact`，按红果给的顺序取前 10 部，并请用户给更准的剧名）时返回 `candidates`，不下载；搜不到（`title_not_found`）时不下载，请核对剧名或用红果剧集页链接里的编号。搜索一次只跑一个，两次之间至少隔 `titleSearchIntervalMs`（默认 5000），每次最多等 `titleSearchTimeoutMs`（默认 8000）；同一个剧名已读过的页在 `titleSearchCacheMs`（默认 24 小时，最多记 `titleSearchCacheEntries` 个剧名，默认 500）内直接复用；这些页里没有剧名完全相同的剧时只留 `titleSearchMissCacheMs`（默认 1 小时），新上的剧或改对的剧名很快就能搜到。红果对搜索或匿名设备注册回 HTTP 403、429 或 444，或者对带签名的搜索请求回业务错误时，返回 `search_refused`，说明红果搜索暂时用不了，所有搜索暂停 `titleSearchPauseMs`（默认 30 分钟），因为搜索和下载共用同一条 App 通道。搜索出错或被拒时，改经 `@deepseek-ai/dsh-muse-account` 在开启数据站时提供的 `museHongguoTitles` 服务查找；这时结果写 `source: data_station`，并在 `search` 里保留搜索的问题，数据站查不了时返回带数据站 `reason` 的 `title_lookup_failed`。后面的页出错、数据站也没有时，结果保留前面几页搜到的剧名。两者都没有时，返回搜索问题的代码（非 `legacy` 模式是 `search_unavailable`）。插件把这个搜索作为 `hongguoAppSearch` 服务提供，`hongguo_search` 用它；Muse 的预设把两个插件放在同一个组里，这个服务只留在这个智能体里；包入口还导出 `HongguoAppSearch`、`resolveTitle` 和 `previewFacts`，单独的服务进程可以用同样的办法搜索、按剧名找编号和判断试看段。

默认写入当前会话工作区的 `downloads`。输出路径里有目录名带 19 位红果编号时，这次要下载的每部剧都必须是目录名里写的编号之一；否则在发出任何请求前以 `series_folder_mismatch` 失败，写明目录名里的编号和这次要下载的编号，不新建、不修改、不删除任何目录。剧目录是 Bot 自己起名的，编号写错会在第一次往里下载时被拦下。只读会话拒绝下载，工作区权限仅允许写工作区；只有完全权限可以指定外部绝对目录。输出路径的符号链接被拒绝。

成功回执前会核对完整有序目录、传输完整性、解密后的 MP4 结构、预期尺寸和时长、请求清晰度、全部音视频解码以及 SHA256。取消和失败保留已验证分集与恢复日志，以相同参数再次调用可续下。服务器以 HTTP 429 或 5xx 拒绝的媒体请求最多重试 `retries` 次，每次等待是上一次的两倍（从 `retryDelayMs` 起），并至少等服务器 `Retry-After` 要求的时间，上限 `maxRetryAfterMs`（60 秒）。失败或部分完成的结果按剧列出已验证的集号区间（`completedEpisodes`）、失败的集号及原因码（`failedEpisodes`），以及是否保留了任何一集（`partial`）。输出目录里同一来源和清晰度的较早请求（回执或未完成的进度）已验证过的集，会重新校验后复用，不再下载；它以硬链接放进本次请求的剧目录，所以每项结果指出的目录（`items[].path`；`folder.reused` 表示同一请求较早的运行是否已建过它，`folder.episodeFiles` 是其中的分集文件数）包含本次请求的全部分集。每次请求有自己的恢复目录，不同清晰度的请求从不共用文件。引擎升级前的完整回执在文件重新校验通过后，仍可供相同清晰度的请求复用；未完成的下载和任务只在同一引擎版本下续下。只有声明全集均验证成功才设置 `complete: true`；目录成功不代表媒体可下载。卸载插件会中止调用并等待清理完成。

<a id="model-experience"></a>
## 下载任务

向 `hongguo_download` 传入 `mode: background` 可启动会话拥有的后台任务；默认 `wait` 保留前台取消语义。`hongguo_download_task` 可以列出、查看、暂停、继续、取消、重试任务，或移除已结束的记录。下载以 HTTP 429 或 5xx 结束的任务会自动从进度继续，最多 `rateLimitResumes`（3）次，第一次前等 `rateLimitResumeDelayMs`（60 秒），之后每次加倍；等待期间暂停、取消或卸载就停止，结果写明 `rateLimitResumes`。暂停和取消必须携带状态查询返回的精确 `expectedRunId`；只有 `acknowledged` 才表示清理和最终状态写入均已完成，`pending` 不表示停止成功。已记录的来源失败可在任务状态和列表的 `summary.sourceDiagnostic` 中查看阶段、是否可重试和已知来源错误码。旧任务可能只有总错误码。后台任务没有完成时，任务通知的状态说明写出错误码和原因。

当前工作区在 `.muse-downloads/hongguo` 保存私有记录，可通过 `taskDirectory` 配置。任务固定原会话或 CLI 所有者、规范工作区、输出目录、清晰度和来源标识。显式继续时重新检查当前写入权限与已验证进度。重启不会自动请求；进程清理未知时保持阻塞。移除记录保留视频和下载进度。指定分集的任务完成不代表整剧已下载。

[CLI profile](CLI.md) 提供不调用模型、不共用 Desktop 账号的本地命令。CLI 前台操作复用同一任务库，显式选择已有会话所有者时仍限定在该工作区。

## 合并分集

`hongguo_merge` 与 CLI 的 `merge` 命令从已停止下载任务的验证回执中合并分集，不访问网络。多剧任务须指定 `seriesId`。省略 `episodes` 保留原任务的选集；原任务选全集时则使用完整目录，缺少任一集即停止。显式选集按数字排序。每个输入重新核对路径、大小与 SHA256，合并期间持有原任务与下载进度的写入锁。

`mode: auto` 在 H264/HEVC 流配置完全一致时直接拼接，否则使用 `compatible`。`copy` 遇不同流参数拒绝。`compatible` 输出 H264；全部无音频时保留无音轨，否则使用 AAC 双声道 48 kHz，并为无音轨分集补静音。共同的偶数画布取各输入最小尺寸，保持宽高比缩放并补边。原分集不变。`outputFile` 可指定原任务下载进度目录中的 `.mp4` 文件名，已有视频或回执不覆盖。成功结果另附 JSON 回执、所选集号、实测尺寸和时长、完整解码验证及 SHA256。只选部分集时保持 `complete: false`。

`maxMergeEpisodes` 默认 1000，`maxMergeBytes` 默认 8 GiB；字节上限约束源文件与归一化文件的暂存合计，并单独约束最终 MP4。`mergeTimeoutMs` 默认两小时，`mergeThreads` 为 2，`mergePreset` 为 `veryfast`，`mergeFrameRate` 为 30，`mergeCrf` 为 23，`mergeAudioBitrate` 为 128000，`mergeDurationToleranceMs` 为 2000。时长差异取配置容差与“两输出帧或所选总时长百分之一的较大值”中较小者。取消会等待原生进程退出；清理未知时保留暂存和进程标记并阻止复用。合并重验当前权限，外部输出目录仍须完全权限。

## 模型体验

无法确认进程退出时，`cleanup_unconfirmed` 保留私有暂存目录及持久进程记录，`cleanupStep` 写明是哪一步，例如 `probe`、`decode`、`convert`、`decrypt-worker` 或 `merge`。`cleanupCause` 为 `exit_unconfirmed` 时，本 Host 之后的视频处理全部暂停，重启后恢复，并在 stderr 写一行，写明这一步和保留的路径。`cleanupCause` 为 `pending_lease` 时，是此前运行留下的进程记录，只拒绝它所在的下载目录，检查对应进程和文件并删掉该记录后才能继续。扫描进程记录时跳过目录已经不在的记录，所以扫描期间刚收尾的同批分集不会被当成残留。任务记录保存这两个字段。已有目标文件不会被覆盖。

模型看到目录集数、真实文件路径、校验值和安全错误。意外失败（`operation_failed`）在安全时写明原因：引擎已知的分集数据错误「官网分集数据异常」或已知的系统原因，如没有写入权限、磁盘已满、网络不通；其他报错内容不显示，仍用通用说明。引擎的官方线路说这部剧暂不可用时，结果改为 `series_unavailable`：照实说红果上现在找不到这部剧、多半已经下架，不是网络问题，以前下好的文件补不回来。下载回执区分 `requestedQuality` 与各集实测的 `width`、`height`、`quality`、`videoCodec`。旧已验证文件缺少测量记录时返回 `null`，不会用请求画质编造尺寸。每集还记录目录给出的时长（`expectedDurationSeconds`）、红果网页是否公开这一集（`webAvailable`）、给出片源的引擎路线（`sourceRoute`，引擎写明时才有）和 `previewSuspected`。一集实际下到的比红果标的时长短，差距至少 3 秒并且超过 5% 时，才标为疑似试看段，这说明红果只给了开头一段；不同清晰度的流、片尾黑场差不到这么多。默认的开源引擎模式下，红果标的时长是它给这份片源标的时长；实际比它短 1 秒以上且超过 1% 的集根本不交付，以 `shorter_than_stated` 失败，说明里写明第几集、红果标多少秒、实际拿到多少秒、可能没下全，`failedEpisodes` 里这一集也带 `expectedDurationSeconds` 和 `durationSeconds`；所以这个模式下这种集不会出现在 `previewNotice` 里。光是短、或者好几集一样长都不算，有的剧本来就切成半分钟一集；网页公开几集也不算。每项结果写出红果网页公开能看的集数（`accessibleEpisodeCount`，不知道时为 null）；开源引擎的目录没给这个数时，下载会为每部剧读一次公开播放页的剧集信息，不取片源、不重试，读不到就留 null。每项结果还写出疑似集数和中文说明 `previewNotice`；成功或失败的结果只要有疑似集，就在顶层 `previewNotice` 里汇总。这只是给 Muse 和用户的信息，从不拦下载。只有来源和画质标识匹配才允许复用。结果不含媒体直链、签名、匿名设备信息或解密密钥。工具结果进入普通会话日志；只查目录不会下载媒体。

`hongguo_download` 的工具描述同时告知模型：抖音上有的完整短剧也用本工具下载，给剧名、链接或 `seriesId` 都可以，不逐条下载抖音视频。Muse Desktop 将 `hongguo_download` 设为常驻；目录、任务与合并工具按需通过工具搜索加载。

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

ByteVC2 使用内置 Librempeg 解码组件；组件缺失或不兼容时停止操作。转换结果同样经过完整解码和校验，保留独立的原始传输哈希。上游可能变化或拒绝请求。超时、网络失败或 5xx 响应会重新取源，最多重试 `sourceRetries` 次（默认 2），每次等待 `sourceRetryDelayMs`（默认 2000）乘以重试序号。网页只提供预览且其余来源返回空的播放信息时，也按暂时失败重试。下载需要完整片源。App 或设备明确拒绝时立即停止取源。开源引擎模式下，重试后仍暂时失败的集会延后：先下载其余集，等待 `deferredSourceCooldownMs`（默认 60000）后对每个延后集再执行一轮取源，沿用同一个重试上限。仍缺的集列在可重试的错误中，重复同一请求即可续下载。取源失败会在 `sourceFailures` 中报告标准化的上游错误码；本机 SDK 的 `TIMEOUT`、`SDK_TIMEOUT`、`SDK_HELPER_FAILED` 按可重试超时处理，`SDK_SPAWN_FAILED`、`SDK_INVALID_RESPONSE` 与平台明确拒绝一样立即停止，不再合并成 `NO_PLAYABLE_SOURCE`。App 注册有明确的失败原因时，同时返回标准化的 `registrationFailure`。媒体重定向被拒时报告目标主机，确认是官方 CDN 后可加入 `mediaHosts`。尚未验收所有剧目、集数、地区和平台。旧进度文件保留，但不同引擎标识或清晰度不复用。组合插件以 GPL-3.0 分发，并附带上游和所打包依赖的对应源码。
