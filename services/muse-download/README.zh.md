---
description: "按账号交付番茄和七猫指定章节，或合并运行红果分集和离线小说服务。"
kind: "package-reference"
---

# Muse download

[English](README.md) | 中文

## Summary

独立小说服务按目录范围交付番茄和七猫章节的短时 TXT 链接。合并服务提供共享的红果分集和可选的离线番茄书目。网关通过受保护的 Unix socket 传递已认证账号，小说任务和文件归各自账号。

两种部署都拒绝付费、VIP 和受限章节。平台拒绝时停止，不换来源、账号或网络线路。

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

`account` 是 `{id, name}`，`name` 可以不给。`episodes` 是集号列表，不给就是全部。`quality` 是 `auto`、`720p` 或 `1080p`。`client` 是 `cloud`、`mcp`、`console`、`desktop`、`cli` 或 `test`，决定谁先开始。`pages` 是按剧名搜索最多读几页结果，1 到 3，默认 1。`agent` 是调用程序自己报的名字，只在用量里当备注。

任务里有 `job_id`、`state` 和 `state_text`、`series`、`found`（这部剧是怎么找到的）、`requested_episodes`、`done_episodes`、`reused` 和 `fetched`（从已存的里拿到的集数、为这条任务新下的集数）、`failed`（哪一集、代码和原因；比红果标的时长短而没交付的集，还带 `expected_seconds` 和 `seconds`）、`preview_suspected_episodes` 和 `preview_notice`，以及 `episodes`：每一集存下来的实际 `seconds`、红果标的 `expected_seconds`、`bytes`、宽高和 `expires_at`。排队中的任务在 `waiting_for` 里说它在等什么；提前结束的任务在 `code` 和 `reason` 里说为什么。

状态：`queued`、`running`、`done`、`partial`（有的集没下成，或到了每天的上限）、`refused`（红果拒绝了这台服务器）、`failed`、`stopped`、`interrupted`（服务重启过；再要一次，会从已存的集接着下）。任务以 `series_unavailable` 失败，意思是红果上现在已经没有这部剧：这不是网络问题，服务也不会再试。

拒绝的代码：`invalid_request`（400）；`not_found`、`title_not_found`、`episode_not_found`（404）；`title_ambiguous`、`title_not_exact`（409）；`search_failed`（424）；`search_refused`、`search_paused`、`search_pending`（429）。`search_pending` 是按剧名搜索在等待时限内没回来；搜索会继续，结果会记住，所以稍后用同样的请求再要一次会马上得到回答。

链接的回答里每一集已存的给一项（`episode`、`url`、`expires_at`、`bytes`、`sha256`、`seconds`、`preview_suspected`），没存的集写在 `missing` 里。链接不会比这一集的保留时间更长。链接不要写进日志。

通过智能体下载需要单独授予 `dl.use`。用已绑定飞书的账号连接，核对并勾选红果短剧下载，或让智能体只请求 `dl.use`。旧连接不会因刷新获得新权限。查询红果榜单的权限不含下载。

省略 `episodes` 会请求全集。开发站设置 `MUSE_DL_DAILY_EPISODES=0`，不限每天新增集数和每人下载次数。`dl_jobs` 默认每页显示 20 条。其他站点若设置了正数上限，全站共用当日名额。收到 `daily_limit` 后，先取回已下载的集，核对 `missing`。服务器当地时间过零点后，用相同剧号和清晰度新建任务，会复用还在缓存的集。

在 `public` 模式下，服务分别读取官网标明的总集数和开放集数。假如全剧 83 集，官网只开放前 3 集，服务只请求这 3 集的视频。全集任务会返回 `partial` 和 `public_preview_only`，`missing` 列出第 4–83 集。`dl_job.failed` 单列已尝试但失败的集。出错时停止任务，不切换来源。

## Name search

剧名走引擎自带的红果 App 搜索，它用和下载同一个匿名设备给请求签名。只有恰好一部剧的名字完全一样才下载，回答里说明下的是哪一部；否则回答是 `title_ambiguous`、`title_not_exact` 或 `title_not_found`，带候选，不下载。后面的结果页只有请求里要了才读，而且只在还没出现完全同名的剧时才读。读过的每一页都记在库里，同一个剧名不搜第二遍：记下的几页里有完全同名的剧就留一天，没有就只留一小时，这样红果刚上的新剧很快能搜到。

公开模式下，红果搜索正常返回却没有完全同名的剧时，服务会查本人已核实的下载记录。只有完整剧名一致、本人请求过的集仍在保留期内，才会匹配，结果标明 `found.source=own_catalog`。同名对应多个剧号时只给候选，不创建任务。搜索失败或平台拒绝时停止。搜索结果不能覆盖官网核实的剧名和集数。核不准时请用剧号或剧集页链接。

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

以下引擎和媒体设置适用于默认合并部署。独立部署的配置见[小说下载](#novel-downloads)。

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
| `MUSE_DL_HONGGUO_NETWORK` | 开发站示例设为 `off`，拒绝新任务并返回 `drama_offline`，保留已有任务的查询和取件。主机出站限制单独控制 | `on` |
| `MUSE_DL_HONGGUO_SOURCE` | 开发站选用 `public`，只取官网播放器明确开放的集。`legacy` 使用随包引擎 | `legacy` |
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

`node server.mjs` 启动服务。合并模式需要 Node 22.19 或更新的版本，一份构建好的检出（提供 `@deepseek-ai/dsh-subprocess-local` 和插件要导入的包），还有 ffmpeg 和 ffprobe。请用它自己的用户运行：看别的下载时会忽略本服务用户的进程。谁能打开 socket 文件，谁就能替任何账号操作，所以 socket 的组只给网关和控制台。重启会把没结束的任务标成 `interrupted`，不会为它们向红果发请求。[开发站部署](../../deploy/dev/README.zh.md#optional-hongguo-drama-service)用运行时包把它跑成一个只能连回环的单元。

## Updating the engine

1. 插件在仓库里从上游更新。先读差异。凡是绕过解锁或付费、用账号或 Cookie、换地址或加代理、伪装来源、走第三方解析站的改动都不拿，并且报告。
2. 把新的插件目录拷到服务器上已有的几份旁边，目录名带上版本和修订号。
3. 用三部剧、每部两集真连红果试一下：`node verify-engine.mjs --engine <新的那份> --subprocess <模块> --work <新的空目录> <剧> <剧> <剧>`。报告列出每一集的实际时长，以及这次用了多少集、多少个请求；遇到第一次拒绝就停。
4. 把 `MUSE_DL_ENGINE_DIR` 指到新的那份，重启服务。已存的集都在；`GET /v1/status` 里能看到引擎的修订号。
5. 下载出问题，就指回之前那份再重启。之前那份留到新的跑了几天没问题为止。

## Tests

在这个目录里跑 `node --test`，整个服务跑在一个不联网的替身引擎上：`testing.mjs` 导出 `startTestService`，别的服务的测试可以启动它，再通过 socket 访问。测试里的剧名匹配和试看判断用的是插件的真函数。

## Novel downloads

番茄和七猫独立部署设置 `MUSE_DL_MODE=novels`、`MUSE_DL_NOVEL_MODE=web`、`MUSE_DL_STORAGE=local`。需要 Node 22.19 及以上、Python 3.9 及以上及其标准库、可信 CA 证书包。无需红果插件、Cordis、媒体程序或设备客户端。socket、文件监听、私有目录和解释器见[开发环境模板](../../deploy/dev/novels/novels.env.example)。只给网关连接 socket 的权限。启动网关前，通过 `GET /v1/status` 核对模式为 `novels` 且 `capabilities.novels` 支持目录翻页、章节范围和成员管理。

官网访问默认关闭。仅在获准使用且部署负责人确认该出口可以发起首次真实请求后开启。隔离的 Python 子进程每次只从 `fanqienovel.com`、`novel.snssdk.com`（只用于番茄关键词检索） 或 `www.qimao.com` 读取一项 HTTPS 资源，不跟随跳转，不接收账号、浏览器状态、任意地址或凭据。只接受能核对完整性的免费章节。另行确认所选作品的使用和分发许可。

番茄阅读器按同一章的可见段落核对网页声明的内容和字数，嵌套段落只计一次。仅供已核对且免费开放的网页章节使用[字符表](novel-engine/python/display/fanqie.json)，页面声明的字体必须完全匹配。分发数据时保留 [MIT 声明、署名及 CC BY-SA 4.0 许可](novel-engine/python/display/LICENSE.txt)。字体未知且正文无法识读时停止交付。七猫以页面的章节记录核对可见段落。服务只核对当前网页版本，不能据此判断与 App 或其他版本一致。

### Finding the original

显式设置 `search_in: "platform"` 才会把公开书名关键词发给所选平台。这是单独一次查询，不会自动换来源。`match: platform` 只表示候选。翻页时保留原查询、来源、筛选和模式，带回原游标。默认的书名查询只查已有书目。

可选的 `MUSE_DL_NOVEL_INDEX` 指向经审核的 UTF-8 JSON 文件，启动时读取，最大 16 MiB。文件须为普通文件，组和其他人不能写。填写 `version: 1` 和 `books` 数组。每本提供 `source`、字符串 `bookId`、`title` 和 `author`，可附 `originalTitle` 和 `chapterCount`。`hongguo` 存放获准使用的短剧与原著关联。所有编号都保留为字符串。

```json
{
  "version": 1,
  "books": [{"source":"fanqie","bookId":"7555555555555555551","title":"纸桥","author":"测试笔名"}],
  "hongguo": [{
    "series": {"id":"9223372036854775818","title":"改编名","related_novel_book_id":"7555555555555555551","novel":{"book_id":"7555555555555555551","title":"纸桥"}},
    "verified": {"source":"fanqie","bookId":"7555555555555555551"}
  }]
}
```

上例为虚构数据。只保留所示字段。扁平记录可用 `series_id_str`、`series_title` 代替 `series.id`、`series.title`，关联书籍字段与它们同级。至少提供 `related_novel_book_id`、`novel` 其中一项。人工核对的 `verified` 必须指向书目中的书，与已给出的书号、原著书名一致。只有核对通过才返回候选书籍。无记录、待核对和冲突分别返回 `not_found`、`pending`、`conflict`。只凭同名无法确定改编关系。这里不运行红果客户端，也不请求视频。

可选的 `MUSE_DL_NOVEL_APPROVED_CATALOG` 指向已有的只读番茄授权原文文件，格式版本为 1。维护者核对完整性、授权依据和公司 TXT 分发权。加载器只接受 `perpetual-company-txt-redistribution-v1` 及相应的依据引用。启动时将这些书号固定到授权版本，关网时也能读取。结果注明 `edition: approved`，`info` 标为 `scope: approved-edition`。正文变化会改变目录摘要。授权无效或作品身份变化即停止。官网拒绝后不会自动切换到本地版本。

### Private operations

以下 POST 请求由网关注入 `account: {id, name?}`。不接收模型指定的身份、文件路径或运行参数。网页模式的搜索、目录和提交接受 `source`，默认 `fanqie`，七猫指定 `qimao`。书号和官方 HTTPS 书页二选一。番茄为 `/page/<bookId>`，书号 10–24 位数字。七猫为 `/shuku/<bookId>/`，书号 1–24 位数字，可带 `_0` 后缀。

| `/v1/novels/` 下的路由 | 其他输入 | 结果 |
|---|---|---|
| `search` | `query` 或 `hongguo_series_id`，可选 `author`、`passback` | 按书号核对、在索引按书名或作者查候选，或按剧号查明确的原著关联 |
| `info` | `bookId` 或 `url`，可选 `offset`、`limit`、`catalog_sha256` | 有序目录、章节开放情况、总数和 SHA-256 |
| `submit` | `bookId` 或 `url`、`request_id`，可选 `expected_catalog_sha256` 及成对的 `from_chapter`、`to_chapter` | 立即返回本人任务 |
| `job` | `job_id` | 当前状态、范围、核验字节数或失败详情 |
| `links` | `job_id`，可选 `ttl_sec` | 一条私有短时 TXT 链接、字节数和 SHA-256 |
| `stop` | `job_id` | 等停止和清理完成，已完成任务保留 |

提交前先选准一本。目录翻页须带首个 SHA-256。目录序号从 1 起，含起止两端。省略范围时默认前 20 条，目录较短或配置上限较低时按较小值取。同一次请求断线后沿用相同 `request_id`（1–128 个英文字母、数字、下划线或连字符）及参数。改变参数会返回 `idempotency_conflict`。新编号只有在账号、来源、书号、范围和摘要都吻合时才可复用文件，复用时不刷新来源。只有 `done` 且 `complete` 和 `downloadVerified` 都为真才表示指定范围完整。`bookFinished: null` 表示作品是否完结未知。

即使 HTTP 200，任务也可能失败或遭拒。检查 `state`、`code`、`reason` 和可公开的 `details`，可见来源代码、HTTP 状态、阶段、章节及冷却时间。服务在取件前后核对目录，发布前逐章核验并校验 TXT 摘要。锁章、正文不可读、截断、身份不符、限流或拒绝都会停止任务，不发半截文件。来源拒绝或限流会暂停该平台各账号排队中和新发起的工作，重启后仍有效。来源要求等待更久时按更长的有效时间执行。冷却结束或重启后均不自动重试。

仅网关可调用 `POST /v1/novels/access`，使用 `action` 为 `check`、`grant` 或 `deny` 并给出 `account.id`，或用 `summary` 查询汇总且不带账号。成员默认可用。收回权限会停止该成员在途任务，收回期间已发链接也无法取件。有效链接可转交，切勿记录或分享。独立服务只在内存保留签名材料，重启后需重新取链接。过期文件定期清理。`POST /v1/usage` 的 `novels` 按账号、来源和北京时间自然日统计工具调用、提交任务、请求和交付章数、TXT 字节及拒绝次数，不计费。私有 SQLite 版本 2 保留版本 1 任务，新增拒绝名单和每日计数。升级前停服备份该私有库。

| `MUSE_DL_NOVEL_` 后缀 | 默认 | 含义 |
|---|---|---|
| `NETWORK`、`CA_FILE` | `off`、系统信任库 | 获批出站后才可设为 `on`，可指定 CA 绝对路径 |
| `MAX_RANGE`、`INTERVAL_MS` | 30、1000 | 单次章节数上限和官网请求最小间隔 |
| `USER_DAILY_CHAPTERS`、`TOTAL_DAILY_CHAPTERS` | 60、300 | 每人及全服务跨来源累计的章节请求上限 |
| `MAX_ACTIVE`、`MAX_PENDING`、`MAX_PER_ACCOUNT` | 1、64、8 | 网页模式串行处理并限制排队数量 |
| `MAX_JOBS`、`MAX_STORED_MIB`、`MAX_BOOK_MIB`、`MAX_CHAPTER_MIB` | 1000、1024、128、2 | 留存任务数和存储限额 |
| `MAX_CATALOG_CHAPTERS`、`CATALOG_PAGE_SIZE` | 20000、200 | 目录和单页上限 |
| `MIN_FREE_MIB` | 256 | 扣除在途任务预留后还须留出的磁盘空间 |
| `TIMEOUT_SEC`、`SEARCH_TIMEOUT_SEC`、`REQUEST_TIMEOUT_SEC` | 1800、45、30 | 操作、搜索与子进程时限 |
| `REFUSAL_MINUTES` | 30 | 来源拒绝的持久冷却时间 |
| `RETAIN_DAYS`、`LINK_TTL_SEC`、`MAX_LINK_TTL_SEC` | 7、300、3600 | 文件和链接保留期，链接不晚于文件过期 |

### Combined deployment

默认的 `MUSE_DL_MODE=combined` 保留红果功能。可选的离线小说读取器需设置 `MUSE_DL_NOVEL_ENGINE_DIR` 指向随服务提供的 `novel-engine`，并提供 `MUSE_DL_NOVEL_PYTHON` 和 `MUSE_DL_NOVEL_APPROVED_CATALOG`。不设置则关闭小说。只读取获授权的整本番茄小说，不接收网页参数，不提供成员控制或官网访问。红果使用 TOS 时，另设 `MUSE_DL_NOVEL_FILES_PORT` 和 `MUSE_DL_NOVEL_PUBLIC_BASE` 供 TXT 监听使用。

在本目录运行 `node --test` 检查 socket、任务和交付，运行 `python3 -I -B novel-engine/python/test_public_reader.py` 检查模拟网页。[开发环境测试](../../deploy/dev/tests/novel-service.test.mjs)在本机检查发现、授权取件、撤权和关网，所用书籍均为自编样本。
