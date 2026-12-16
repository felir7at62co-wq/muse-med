---
description: "服务器上的红果与可选番茄下载服务，按账号隔离小说任务并交回短时文件链接。"
kind: "package-reference"
---

# Muse download

[English](README.md) | 中文

## Summary

服务在服务器上下载红果短剧与可选番茄小说，交回短时链接。红果分集共享，小说任务和结果归各账号；已认证网关通过受保护 Unix socket 提供身份。小说请求须明确选书，核对当前已发布目录，不把目录齐全当作作者已完结。

两种引擎都原样加载已有插件。付费、VIP 和其他限制小说正文会拒绝；服务不通过换来源、代理模式或账号规避拒绝。

## Interface

请求都是 `POST`，正文是一个 JSON 对象，所以账号不会出现在地址里。HTTP 200 带回要的那个对象。HTTP 4xx 是调用方能处理的拒绝，写成 `{ok: false, code, reason}`：`reason` 是一句给人看的中文；剧名对不上唯一一部剧时还带 `candidates`（`series_id`、`title`、`episodes`）。HTTP 500 是服务自己出了故障。

| 请求 | 正文 | 回答 |
|---|---|---|
| `POST /v1/start` | `account`，`title`、`series_id`、`url` 三样给一样；可选 `episodes`、`quality`、`pages`、`client`、`agent` | 新开的任务，马上返回 |
| `POST /v1/job` | `account`、`job_id` | 一条任务 |
| `POST /v1/jobs` | `account`；可选 `state`、`limit`（最多 50）、`cursor`（上一页的 `next`） | 这个账号的任务，新的在前 |
| `POST /v1/links` | `account`、`job_id`；可选 `episodes`、`ttl_sec`、`loopback` | 限时链接 |
| `POST /v1/stop` | `account`、`job_id` | 停下来的任务 |
| `POST /v1/usage` | 可选 `from`、`to`（毫秒）、`account_id` | 每个人的用量 |
| `GET /v1/status` | | 服务现在在做什么 |
| `GET /healthz` | | 是否活着 |

`account` 是 `{id, name}`，`name` 可以不给。`episodes` 是集号列表，不给就是全部。`quality` 是 `auto`、`720p` 或 `1080p`。`client` 是 `cloud`、`mcp`、`desktop`、`cli` 或 `test`，决定谁先开始。`pages` 是按剧名搜索最多读几页结果，1 到 3，默认 1。`agent` 是调用程序自己报的名字，只在用量里当备注。

任务里有 `job_id`、`state` 和 `state_text`、`series`、`found`（这部剧是怎么找到的）、`requested_episodes`、`done_episodes`、`reused` 和 `fetched`（从已存的里拿到的集数、为这条任务新下的集数）、`failed`（哪一集、代码和原因；比红果标的时长短而没交付的集，还带 `expected_seconds` 和 `seconds`）、`preview_suspected_episodes` 和 `preview_notice`，以及 `episodes`：每一集存下来的实际 `seconds`、红果标的 `expected_seconds`、`bytes`、宽高和 `expires_at`。排队中的任务在 `waiting_for` 里说它在等什么；提前结束的任务在 `code` 和 `reason` 里说为什么。

状态：`queued`、`running`、`done`、`partial`（有的集没下成，或到了每天的上限）、`refused`（红果拒绝了这台服务器）、`failed`、`stopped`、`interrupted`（服务重启过；再要一次，会从已存的集接着下）。任务以 `series_unavailable` 失败，意思是红果上现在已经没有这部剧：这不是网络问题，服务也不会再试。

拒绝的代码：`invalid_request`（400）；`not_found`、`title_not_found`、`episode_not_found`（404）；`title_ambiguous`、`title_not_exact`（409）；`search_failed`（424）；`search_refused`、`search_paused`、`search_pending`（429）。`search_pending` 是按剧名搜索在等待时限内没回来；搜索会继续，结果会记住，所以稍后用同样的请求再要一次会马上得到回答。

链接的回答里每一集已存的给一项（`episode`、`url`、`expires_at`、`bytes`、`sha256`、`seconds`、`preview_suspected`），没存的集写在 `missing` 里。链接不会比这一集的保留时间更长。链接不要写进日志。

## Name search

剧名走引擎自带的红果 App 搜索，它用和下载同一个匿名设备给请求签名。只有恰好一部剧的名字完全一样才下载，回答里说明下的是哪一部；否则回答是 `title_ambiguous`、`title_not_exact` 或 `title_not_found`，带候选，不下载。后面的结果页只有请求里要了才读，而且只在还没出现完全同名的剧时才读。读过的每一页都记在库里，同一个剧名不搜第二遍：记下的几页里有完全同名的剧就留一天，没有就只留一小时，这样红果刚上的新剧很快能搜到。

## Sharing and the gate

一部剧在一种清晰度下的一集只存一份。任务把已存的集算作自己的，只等剩下的；要的集都已存的任务马上完成，不向红果发任何请求。要同一部剧、同一种清晰度的任务共用一次下载。

发给红果的每一个请求（包括搜索）都在同一道闸门前排队：同时最多下几部剧，每分钟最多发几个请求并且均匀发出，每天最多下多少集。云上的任务先于成员的任务开始，成员的先于测试的。这台机器上别的用户的进程正在下红果时，以及它停下后的一分钟内，新的批次先等着；在云上 Muse 自己的下载改走本服务之前，就是靠这个让它先下。

## Refusals

HTTP 403、429、444，或者引擎报告签名、匿名设备被拒，都算拒绝：这是红果不要这台服务器的请求，和哪部剧无关。这次下载的任务停在原地，状态是 `refused`，带一句大白话说明；拒绝被记下来，闸门按设定的时间关上。不重试。时间到了先放一部剧试一下，它存下一集后闸门才全开。搜索被拒同样会关上下载的闸门。

## Honest delivery

每一集存下来都列出实际时长。明显比红果标的时长短的集标成 `preview_suspected`，任务和链接的回答在 `preview_notice` 里点名是哪些集。这个判断由插件做；只标注，不拦截。红果没标时长的集不标；光是短、或者好几集一样长，都不算：有的剧本来就是半分钟一集。引擎因为比红果标的时长短而拒收的集不会存下来；任务把它列在 `failed` 里，带两个时长。

## Storage

- `local` 把片子放在一个私有目录里，自己给链接签名（`/f/<token>`），由一个只听本机的端口发文件，支持按字节范围读。外面要能访问，前面加一层反向代理；`loopback: true` 是给同一台机器上的程序要一个本机地址。没有正式存储钥匙的机器用它。
- `tos` 把片子放在存储桶里一个没有匿名读规则的前缀下面，所以只有带签名的链接才读得到。片子按流上传，传完删掉本地文件，本地磁盘不留东西。它需要 `../muse-accounts/tos-client.mjs` 和 `FW_TOS_*` 这些变量。存储钥匙只需要能在这个前缀下面上传、读取（含 HEAD）和删除对象，别的都不要：不要列目录，不要别的前缀，不要桶的任何设置。

服务不改存储桶的任何设置。它每小时删掉保留时间到了的集，忘掉旧的搜索，清理下载剩下的临时文件，并且不带签名去读一集已存的片子；如果读得到，`GET /v1/status` 和日志里会写明。磁盘剩余空间低于设定的下限时，新的下载先等着。

## Usage

不收费。`POST /v1/usage` 按人汇总任务数、剧数、为他新下的集数、他从已存的里拿到的集数、下载的字节数和被拒次数，并列出他的任务。这些数来自服务自己的库。

## Settings

| 变量 | 含义 | 默认 |
|---|---|---|
| `MUSE_DL_DATA_DIR` | 放数据库、链接密钥、本机片子和工作文件的目录 | 必填 |
| `MUSE_DL_SOCKET`、`MUSE_DL_SOCKET_MODE` | 接口的 Unix socket 和它的文件权限 | 必填、`660` |
| `MUSE_DL_ENGINE_DIR` | 要加载的那份插件 | 必填 |
| `MUSE_DL_SUBPROCESS_MODULE`、`MUSE_DL_CORDIS_MODULE` | `@deepseek-ai/dsh-subprocess-local` 的入口文件；Cordis 不是该模块自己解析到的那份时再给它的入口文件 | 必填、可选 |
| `MUSE_DL_FFMPEG`、`MUSE_DL_FFPROBE`、`MUSE_DL_BYTEVC2` | 插件要运行的程序 | 插件自己的 |
| `MUSE_DL_STORAGE` | `local` 或 `tos` | `local` |
| `MUSE_DL_FILES_PORT`、`MUSE_DL_PUBLIC_BASE` | 发文件的本机端口，链接的开头部分；只用于 `local` | 必填 |
| `MUSE_DL_TOS_PREFIX` | 存储桶里的前缀；只用于 `tos` | `muse-download` |
| `MUSE_DL_MAX_ACTIVE`、`MUSE_DL_PER_MINUTE` | 同时下几部剧，每分钟几个请求 | `1`、`60` |
| `MUSE_DL_DAILY_EPISODES` | 每天下多少集；`0` 是不限 | `20` |
| `MUSE_DL_PAUSE_MINUTES` | 被拒之后闸门关多久 | `30` |
| `MUSE_DL_QUIET_SECONDS`、`MUSE_DL_BUSY_PATTERNS` | 别的下载要安静多久，认它们进程用的词；留空就不看 | `60`、`hongguo-sdk-playback,/hongguo-` |
| `MUSE_DL_RETAIN_DAYS` | 一集留几天 | `7` |
| `MUSE_DL_MIN_FREE_GB` | 磁盘剩余低于它时新的下载先等 | `25` |
| `MUSE_DL_LINK_TTL_SEC`、`MUSE_DL_MAX_LINK_TTL_SEC` | 链接默认多久有效，最长多久 | `3600`、`86400` |
| `MUSE_DL_SEARCH_PAGES`、`MUSE_DL_SEARCH_CACHE_HOURS`、`MUSE_DL_SEARCH_MISS_CACHE_MINUTES`、`MUSE_DL_SEARCH_WAIT_SEC` | 一次请求最多能要到第几页结果，搜到同名剧的结果留几小时，没搜到同名剧的结果留几分钟，`start` 最多等搜索几秒 | `3`、`24`、`60`、`10` |
| `MUSE_DL_QUALITY`、`MUSE_DL_BATCH`、`MUSE_DL_MAX_EPISODES`、`MUSE_DL_SWEEP_MINUTES` | 默认清晰度，引擎一次下几集，一条任务最多几集，隔几分钟清理一次 | `auto`、`5`、`2000`、`60` |

缺了或写错了哪个值，启动会停下，并说出是哪个变量。

## Running

`node server.mjs` 启动服务。它需要 Node 22.19 或更新的版本，一份构建好的检出（提供 `@deepseek-ai/dsh-subprocess-local` 和插件要导入的包），还有 ffmpeg 和 ffprobe。请用它自己的用户运行：看别的下载时会忽略本服务用户的进程。谁能打开 socket 文件，谁就能替任何账号操作，所以 socket 的组只给网关和控制台。重启会把没结束的任务标成 `interrupted`，不会为它们向红果发请求。

## Updating the engine

1. 插件在仓库里从上游更新。先读差异。凡是绕过解锁或付费、用账号或 Cookie、换地址或加代理、伪装来源、走第三方解析站的改动都不拿，并且报告。
2. 把新的插件目录拷到服务器上已有的几份旁边，目录名带上版本和修订号。
3. 用三部剧、每部两集真连红果试一下：`node verify-engine.mjs --engine <新的那份> --subprocess <模块> --work <新的空目录> <剧> <剧> <剧>`。报告列出每一集的实际时长，以及这次用了多少集、多少个请求；遇到第一次拒绝就停。
4. 把 `MUSE_DL_ENGINE_DIR` 指到新的那份，重启服务。已存的集都在；`GET /v1/status` 里能看到引擎的修订号。
5. 下载出问题，就指回之前那份再重启。之前那份留到新的跑了几天没问题为止。

## Tests

在这个目录里跑 `node --test`，整个服务跑在一个不联网的替身引擎上：`testing.mjs` 导出 `startTestService`，别的服务的测试可以启动它，再通过 socket 访问。测试里的剧名匹配和试看判断用的是插件的真函数。

## Novel downloads

小说引擎由本服务持有。将 `MUSE_DL_NOVEL_ENGINE_DIR` 指向随服务发布的 `novel-engine` 绝对目录，`MUSE_DL_NOVEL_PYTHON` 指向隔离的 Python 3，`MUSE_DL_NOVEL_APPROVED_CATALOG` 指向由维护方管控的只读授权书目。小说仅需 Python 标准库，子进程与 Cordis 复用红果。三项均不设时小说关闭。运行时或书目无效会导致启动失败。提供工具前通过 `GET /v1/status` 核对 `capabilities.novels`。

受保护 socket 接受下列 POST 路由。每个正文都需要网关注入的 `account: {id, name?}`；不能转发模型自报身份、路径、来源选择、运行时设置或凭据。未知字段会拒绝。书号是 10–24 位十进制字符串，只接受官方 `https://fanqienovel.com/page/<bookId>` 书页；一次一本。

| `/v1/novels/` 下的路由 | account 之外的参数 | 结果 |
|---|---|---|
| `search` | `query`；可选 `author`、`passback` | 有上限的书名/作者候选及翻页信息，不自动选第一本 |
| `info` | `bookId` 或 `url`；可选 `offset`、`limit`、`catalog_sha256` | 最新目录数量、SHA-256 和观察时间；安全的章节 ID/标题与 `page.nextOffset` |
| `submit` | `bookId` 或 `url`、`request_id`；可选 `expected_catalog_sha256` | 立即返回本人任务 |
| `job` | `job_id` | 仅本人任务 |
| `links` | `job_id`；可选 `ttl_sec` | 已完成且未过期文件的短时 TXT 地址、字节数、SHA-256 |
| `stop` | `job_id` | 等待执行和清理结束；已完成任务保持完成 |

搜索接受书名或作者关键词，可选 author 精确过滤作者。`info` 默认每页 50 章；后续 offset 必须带第一页的 `catalog_sha256`，每页重读来源目录，版本变化时拒绝混合章目。目录读取始终返回 `downloadVerified: false`、`complete: false`。`scope: current-published-directory` 与作者已完结不同：现有引擎没有可靠完结字段，`bookFinished` 为 null。

同一次操作断线或重试都保留原 `request_id`，它接受 1–128 位 ASCII 字母、数字、下划线、连字符。同账号、同键、同参数返回原任务，包括失败；改参数返回 `idempotency_conflict`。新键明确指定相同目录摘要时，可续取本人已验证且未过期的文件，返回 `reused: true`；这不刷新来源，也不让其他账号继承权限。需要当前目录时先调用 `info`；没有准确保留版本的请求会重新核目录。临时交付任务和文件会过期，不形成第二个图书库、书架或版本目录。

任务状态为 queued、running、done、failed、refused、stopped、interrupted、expired。只有 done 返回 `complete: true`、`downloadVerified: true` 及文件字节数/摘要/到期时间。HTTP 200 也可能是一条失败任务，须看 state/code/reason。直接请求失败为 `{ok:false,code,reason}`，reason 是固定安全说明；代码包括 invalid_request、not_found、busy、idempotency_conflict、not_ready、expired、authorization_required、source_refused、source_failed、catalog_changed、invalid_catalog、invalid_download、internal_error。他人任务与不存在任务同样回答。重启将未完成任务标 interrupted，清理遗留暂存/发布文件，不恢复来源访问。

只可提供获公司永久 TXT 分发许可的离线版本。维护方须在接入前核实许可和目录完整性。引擎核对授权标记和依据引用，不登录或连接平台，拒绝清单外书号。服务在生成前后复核目录、章节顺序、UTF-8 字节和摘要。浏览器沿用管理台本人登录和 CSRF，目录变更时即使私有 API 返回 422，管理台也返回 409。

TXT 使用已有本机 HMAC 签名和受控 loopback 文件监听，返回 `text/plain; charset=utf-8`、`<bookId>.txt`、`nosniff`、no-store。红果用本机存储时共用监听；红果用 TOS 时另设 `MUSE_DL_NOVEL_FILES_PORT`、`MUSE_DL_NOVEL_PUBLIC_BASE`，小说使用独立私有本机目录和监听，红果 TOS 行为不变。小说 TXT 不直接走现有视频 TOS 直链。有效 TXT URL 是可转发的短时 bearer 凭据，仅签发接口绑定账号；URL/token 不写日志。公开回包与服务日志不含正文、本机路径、设备、密钥或原引擎诊断。未修改的桌面插件仍向原调用者返回本地工作区路径，本服务不转发这些结果。

| `MUSE_DL_NOVEL_` 后缀 | 默认 | 上限或含义 |
|---|---|---|
| `MAX_ACTIVE`、`MAX_PENDING`、`MAX_PER_ACCOUNT` | 1、64、8 | 同时引擎调用、等待调用、单账号调用数 |
| `MAX_JOBS`、`MAX_STORED_MIB`、`MAX_BOOK_MIB`、`MAX_CHAPTER_MIB` | 1000、1024、128、2 | 保留任务和字节预算，读取正文前先预留 |
| `MAX_CATALOG_CHAPTERS`、`CATALOG_PAGE_SIZE` | 20000、200 | 允许的完整目录数量与单页上限 |
| `MIN_FREE_MIB` | 256 | 磁盘余量，另加正在读取的整本预留 |
| `TIMEOUT_SEC`、`SEARCH_TIMEOUT_SEC`、`REQUEST_TIMEOUT_SEC` | 1800、45、30 | 总引擎操作、搜索与来源请求时限 |
| `REFUSAL_MINUTES` | 30 | 来源拒绝的持久冷却时间 |
| `RETAIN_DAYS`、`LINK_TTL_SEC`、`MAX_LINK_TTL_SEC` | 7、300、3600 | 文件保留和短链时限，链接不超过文件保留期 |

清理会移除过期文件和过期终态任务，并重试未确认的发布清理，不暴露链接。数据站原著、不可变版本和成员书架仍归原服务；本路径不读其私有文件、不写占位书目、不启动其下载或特殊模式。复用库内取件与客户端工作区落盘还需独立的身份适配；旧客户端 20 MiB 限制不会因为本 API 改成 128 MiB。运行时、Linux 部署、真实来源和桶/代理配置须另行发布验证。

`novel-testing.mjs` 导出 `startNovelTestService` 供离线 socket 联调，使用真实 FanqieClient、假的受管子进程、虚构小说及原有红果替身服务。在本目录运行 `node --test` 不联系来源；这些夹具不证明真实内容授权、生产部署或真实来源完整性。
