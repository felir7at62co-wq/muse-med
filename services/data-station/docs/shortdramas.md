# 短剧创作者中心连接器

数据站保存 `www.shortdramas.com`（短剧创作者中心）的四张作品榜，供成员和已接入的 Muse 代理读取。管理员通过连接器保存公司登录，并通过管理员接口显式同步；成员查询只读已存数据。管理台同步控件和 Muse 数据工具需要单独接入。榜单保留来源，不与红果全量、ADX 或自营经营数据混算。数据站没有向成员或 Muse 提供凭据的接口。

## 凭据

- 管理员粘贴整行 `Cookie` 请求头（可以带 `Cookie:` 前缀），或 Cookie-Editor 导出的 JSON 数组；服务端统一存成请求头文本。每段必须是 `名字=值`，名字只含字母、数字、`_`、`.`、`-`，值里没有空白和分号；整段不超过 16 KB；名字重复时留第一个。格式不对返回 400，用固定的一句话说明哪一类问题（Cookie 是空的 / Cookie 太长 / Cookie 里有换行或控制字符 / Cookie JSON 的格式不对 / Cookie 里有格式不对的一段 / Cookie 里没有可用的一段），不重复粘贴的内容。
- JSON 导出里带 `expirationDate` 的 Cookie 取最早的到期日，存为 `cookieExpiresAt`；已知到期时同步或试读返回 `login-expired`，不会替换已存榜。整行 Cookie 没有到期信息，到期靠读取失败发现。
- 存在表 `shortdramas_credentials`（一行），AES-256-GCM，附加数据 `muse-data-shortdramas-credential-v1`。密钥来自环境变量 `MUSE_DATA_SHORTDRAMAS_KEY_FILE`：32 字节、私有（0600 或 0640）、不是符号链接、路径不在 `.muse` 或 `.dsh` 下，**不复用 ADX 的密钥**。没配密钥时 `manageable` 为 false，保存返回 503。密钥文件单独备份，不放进数据库备份；丢了只是已存的 Cookie 读不出，管理员重新保存即可。
- 已存的 Cookie 只在读取函数里解密。任何响应、状态、日志、错误信息都不含它的任何片段；管理员自己也看不到。存着的记录读不出来（密钥换了、数据损坏）时按「没配置」处理，不抛出细节。

## 读取

只有一个出站函数：`GET https://www.shortdramas.com/api/origin/cp/playlet/rank/list/v:version/`，参数固定为 `rank_channel`、`rank_type`、`genre_type=0`、`count=100`、`aid=791322`；`redirect: 'error'`，15 秒超时，响应不超过 4 MB；Cookie 只发往这一个主机；调用方传不进 URL、方法和请求头。

- 一次只发一个请求（进程内串行），上一个请求结束到下一个开始至少隔 `MUSE_DATA_SHORTDRAMAS_GAP_MS`（默认并且不低于 2000 毫秒）。
- 每个北京日最多 `MUSE_DATA_SHORTDRAMAS_DAILY_LIMIT` 次（默认 500），计数存在库里，重启不清零；试读也算。
- 管理员每次显式同步一张榜，成功后按来源和榜保存完整结果，重启后仍可读取；同一张榜的并发同步共用一次请求。
- 每次成功还按北京日期另存一份历史（表 `shortdramas_history`，按来源、榜、日期一行），同一天读了几次只留最后一次；失败和暂停不进历史。升级前已存的最后结果在启动时记为它那一天的历史。
- `MUSE_DATA_SHORTDRAMAS_CACHE_MINUTES` 是新鲜度阈值（默认 30 分钟），不触发同步。超龄或当前时钟早于采集时间时仍返回最后成功结果并标记 `stale: true`。
- 管理员暂停、凭据过期或同步失败时保留最后成功结果；暂停发生在请求进行中时也不会保存该请求的结果。成员查询始终不读取凭据或访问来源。
- 来源的 64 位作品编号按字符串保留。
- 响应经白名单投影：只保留 `id`、`rank`、`title`、`genreType`、`metricType`、`metricValue`、`changeType`、`changeAmount`、`directors`、`writers`、`actors`、`heatTrend`、`companies`、`description`，来源的其他字段一概丢弃。名次不连续、作品重复、缺标题、数值不对，整张榜失败（`incomplete`）；不足 100 条的榜按来源给的保留。来源文字（标题、简介、人名）是来源原文，不是数据站的判断。

失败只有固定的原因码，不带响应、地址或 Cookie：

| 原因码 | 意思 |
|---|---|
| `login-expired` | 401、被重定向、或来源的失败码/文字表示未登录 |
| `access-denied` | 403 或来源拒绝访问 |
| `risk-control` | 来源要求验证或安全检查 |
| `rate-limited` | 429 或来源限频 |
| `network` | 连不上、超时、5xx |
| `site-changed` | 响应形状对不上、体积过大、未知失败码 |
| `incomplete` | 榜单没有读完整 |
| `paused` | 管理员暂停了读取 |
| `budget-exhausted` | 今天的读取次数用完了 |
| `not-configured` | 没有密钥、没有保存凭据或保存的记录读不出 |
| `snapshot-unavailable` | 已存榜无法安全读写 |

已发出的榜单读取（含失败）记为「最近一次读取」，日志只有一行 `shortdramas read: <榜> <ok|failed> <原因码>`；字段试读只记日志 `shortdramas read: ip_list|ip_detail <ok|failed> <原因码>`。数据存储不可用时可能无法记录。暂停、凭据已过期、未配置或额度用完会在发送前拒绝，不更新这条记录。

## 接口

管理员（身份的角色为 admin，否则 403）：

| 路由 | 返回 |
|---|---|
| `GET /api/admin/shortdramas/credentials` | 状态：`{manageable, saved, updatedAt, cookieExpiresAt, paused, lastRead, budget}` |
| `POST /api/admin/shortdramas/credentials`，体 `{cookie}` | 同上；503 没配密钥，400 格式不对 |
| `POST /api/admin/shortdramas/settings`，体 `{paused}` | 同上 |
| `POST /api/admin/shortdramas/probe`，体 `{}` | 一次受监督试读：只读 `hongguo_hot`，不用缓存也不写缓存，计入每日次数；`{ok, reason, finishedAt, returned, sample: [{rank, title}×3]}` |
| `POST /api/admin/shortdramas/ip-probe`，体 `{kind: 'list', adaptation?, sortType?, page?}` 或 `{kind: 'detail', adaptation?, ipId, bookId}` | 核小说字段用的一次试读：读「版权 IP」列表的一页（每页 12 本）或一本的详情。`adaptation` 是来源的 `ip_adaptation_type`（默认 3，即插件读的漫剧库），`sortType` 是 `sort_type`（默认 1），都只收一位数字；`page` 1–50。计入每日次数，排在榜单读取的同一队列里，什么都不存，不改「最近一次读取」。成功 `{ok: true, kind, finishedAt, total, hasMore, rows, first: {ipId, bookId}, fields: [{path, types, seen, samples, lengths?}]}`：每个字段路径的值类型、有值的次数和打码样子（数字只留首位，文字逐字换成「某/a/#」，链接只留域名和路径，`tag`、`type`、`status`、`category` 一类短标签原样），不回作品内容。失败和 `sync` 一样回 `{ok: false, error, reason}`，原因码出现 `login-expired`、`access-denied`、`risk-control`、`rate-limited` 时停下，不重试。 |
| `POST /api/admin/shortdramas/sync`，体 `{board}` | 只同步指定的一张榜；成功 `{ok: true, board, observedAt, returned}`，失败返回 `{ok: false, error, reason}` 和对应状态码，不替换最后成功结果 |

所有已登录成员（桌面 Muse 经 `/api/muse-client/data/shortdramas/…` 同样可读）：

| 路由 | 返回 |
|---|---|
| `GET /api/shortdramas/status` | `{configured, paused, lastRead, budget}` |
| `GET /api/shortdramas/snapshot?board=&offset=&limit=&date=` | `{source, sourceUrl, board, period, previousPeriod, observedAt, cachedAt, fromCache: true, stale, returned, requested: 100, offset, items}`；`board` 为 `hongguo_hot`（默认）、`hongguo_rating`、`hongguo_upcoming`、`douyin_hot`；`offset` 0–99，`limit` 1–25（默认 10）。尚未成功同步返回 404 和 `reason: 'not-synced'`，已存数据不能安全读取返回 503 和 `reason: 'snapshot-unavailable'` 带 `date`（北京日期 `YYYY-MM-DD`）读那一天存的历史，那天没有返回 404 和 `reason: 'not-synced'`；不带是最后一次成功结果。`period` 是这份榜的北京日期，`previousPeriod` 是最近一个已保存的更早采集日，可能为空榜（无前期为 null）；每条的 `previousRank` 是前次名次。优先按可靠作品编号匹配。一方无编号时仅在两期完整榜单中标题均唯一、编号无冲突且名次未被编号占用时按标题匹配。没有前期、未上榜或身份不明时名次为 null。仅身份不明时附加 `previousRankAmbiguous: true`，显示「无法比较」。 |
| `GET /api/shortdramas/periods?board=` | `{board, periods: [{period, observedAt, returned}]}`：这张榜有历史的北京日期，新的在前，最多 400 个；已存数据不能安全读取返回 503 和 `reason: 'snapshot-unavailable'` |
| `GET /api/shortdramas/ranking?board=&offset=&limit=` | 兼容旧路径，只查与 `snapshot` 相同的已存结果，保留原成功字段并增加 `stale`；永不触发来源请求 |

`observedAt` 是数据站从来源读到这张榜的时间，`cachedAt` 与它相同；`returned` 是整张榜条数，`items` 是 `offset` 开始的一页。`stale` 为真时仍是最后成功结果，不代表来源现在的内容。

旧版数据站可能没有 `snapshot`，其旧 `ranking` 还可能回源。调用方遇到旧站 404 或缺少 `stale` 等必需字段时应显示不可用，不调用旧 `ranking` 兜底。升级不会转存旧进程内存里的榜；管理员需要逐榜显式同步。桌面 Muse 代理只放行成员读取，不放行同步、试读或配置。

## 配置

`MUSE_DATA_SHORTDRAMAS_KEY_FILE`（密钥文件）、`MUSE_DATA_SHORTDRAMAS_DAILY_LIMIT`、`MUSE_DATA_SHORTDRAMAS_GAP_MS`、`MUSE_DATA_SHORTDRAMAS_CACHE_MINUTES`，见 `deploy/server.env.example`。数据站的出站网络要能连到 `www.shortdramas.com:443`（只这一个域名）。

## 上线后的第一次读取

服务器上线要单独批准。管理员可以在管理台连接器页试读检查账号；试读不保存榜，若要供成员使用，再通过管理员同步接口对所需的每张榜分别显式同步。`risk-control`、`access-denied` 或反复 `login-expired` 先停止并报告，不要连续重试。

## English: stored rankings and migration

The station stores the last successful Short Drama Creator Center ranking separately for each of its four boards. An administrator explicitly syncs one board through `POST /api/admin/shortdramas/sync` with `{board}`. A supervised probe is separate and never saves a ranking. `POST /api/admin/shortdramas/ip-probe` reads one page of the 版权 IP list or one IP's detail for a field check: it counts against the allowance, stores nothing, and answers only field paths with value types, counts and masked samples, the list total and the first listed ids. The desktop Muse proxy exposes neither administrator action nor credentials.

Members read `GET /api/shortdramas/snapshot?board=&offset=&limit=&date=` without accessing the source account. Each success is also kept as the reading of its Beijing day (`period`); a day keeps its last success, and `date` reads a stored day. `previousPeriod` names the latest earlier stored day, even if its ranking was empty, and each item's `previousRank` is its rank that day, matched by reliable book ID first. If an ID is missing, title matching requires a unique title in both full readings and no conflicting ID match. A null rank with `previousRankAmbiguous: true` means the identity is uncertain. Only an unambiguous absence with a previous period counts as new. `GET /api/shortdramas/periods?board=` lists the stored days, newest first. A success retains the ranking fields, sets `fromCache` to true and `cachedAt` to `observedAt`, and adds `stale`. A missing board returns 404 with `reason: 'not-synced'`; an invalid or unreadable snapshot returns 503 with `reason: 'snapshot-unavailable'`. Paused, expired or failed syncs preserve the last success. The legacy `ranking` route on this version reads the same saved data and never fetches the source.

Older stations may not implement `snapshot`, and their `ranking` route may still access the source account. Consumers must report the data unavailable when `snapshot` returns an old-station 404 or omits required fields, including `stale`; they must not fall back to `ranking`. In-memory rankings from the old process are not migrated, so an administrator must explicitly sync each required board after upgrade.
