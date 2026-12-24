# 数据与剧本接口

这些 HTTP 接口供网页及未来 Muse/MCP 适配器共用，支持本机预览和独立反向代理入口；尚未实现 MCP 服务或视频转写。每日爆款转写的选片、任务表、储备看板及转写工人使用的服务令牌接口（`/api/service/*`）见 [hit-transcription.md](hit-transcription.md)。

## 身份与权限

`createApp({ identity })` 接收可信身份提供器，返回用户 `id`、`name`、`role`（`admin` 或 `member`），无法验证时返回空。本地预览使用固定管理员身份，启动配置拒绝公网监听；server 模式要求明确的受信代理身份及 HTTPS Origin，保护静态资源、SPA 与 API，不会回退为预览管理员。当前独立账号不等于现有公司登录，详情见 [server-identity.md](server-identity.md)。

除精确的 GET/HEAD 健康检查和只认服务令牌的 `/api/service/*` 外，接口要求已验证身份。写请求的 `Origin` 须与本地请求地址一致，或在 server 模式下与明确配置的公开 HTTPS Origin 一致；JSON 请求使用 `application/json`。只有指定的剧本上传路由接受 multipart。确认身份的 API 响应附 `X-Muse-Data-Authenticated: 1`，因此普通权限 403 可以重新核对角色，不必当作账号失效。服务不会读取 Muse 客户端的登录或会话文件。代理剥去 `/data/` 前缀，外部调用应为 `/data/api/...`。

## 作品与分类

| 方法与路径 | 内容 |
| --- | --- |
| `GET /api/session` | 当前用户、角色及 `local-preview` / `server` 模式 |
| `GET /api/boards?platform=...` | 平台内榜单目录 `boards` 及默认榜单 `defaultBoard`；不受关键词或题材过滤影响 |
| `GET /api/boards/days?platform=...&board=...` | 该平台该榜单有采集的北京时间日期 `days`（新到旧），每项含 `date` 与当天最后一次采集时间 `observedAt`，最多 400 天；还有更早日期时 `truncated` 为 `true` |
| `GET /api/rank/options` | 数据榜筛选条的全部选项：大类、平台顺序、各平台的榜单、默认选择和起止日期最多几天，见下文「数据榜筛选项」 |
| `GET /api/boards/period?platform=...&board=...&period=day\|week\|month&date=YYYY-MM-DD` | 该榜单的日榜、周榜或月榜完整名单，一次返回全部成员；也可用 `from`、`to` 指定起止日期，用 `category` 只看一个大类 |
| `GET /api/boards/themes?platform=...&board=...&windowDays=30` | 每个题材在榜的作品与它们的热度合计，按采集日列出；省略 `board` 用该平台默认榜单 |
| `GET /api/catalog/hongguo/themes?windowDays=8` | 红果全部收录题材数量与综合热播榜独立样本 |
| `GET /api/catalog/hongguo/themes/:topicId/works?page=1&limit=50` | 一项红果题材的全部收录作品分页及最近综合榜状态 |
| `GET /api/boards/batches?platform=...&board=...` | 该平台该榜单的采集批次时间 `batches`（新到旧），最多 2000 个；还有更早批次时 `truncated` 为 `true` |
| `GET /api/boards/compare?platform=...&board=...&from=...&to=...` | 同一平台、榜单、来源中较早批次 `from` 与较晚批次 `to` 的成员和名次对比 |
| `GET /api/works` | 分页作品；支持 `platform`、`board`、`at`、`tag`、`q`、`sort`、`page`、`limit`，以及全部收录用的 `category`、`from`、`to`，默认真实来源 |
| `GET /api/facets` | 当前平台、榜单、批次、关键词范围中的题材分组和作品数 |
| `GET /api/works/:workId?board=...` | 作品、指定榜单的真实观测历史和已绑定剧本 |
| `GET /api/covers/:workId` | 对应作品封面；不接受任意 URL |
| `GET /api/export` | 同样筛选范围的 CSV，最多 10000 条 |

`platform` 为 `hongguo`、`douyin`、`qimao` 或 `fanqie`。作品 ID 是平台与原始字符串 ID 组成的稳定标识，例如 `hongguo:7702763145030290457`；路径参数必须 URL 编码。指标使用原始名称与数值，缺失为 `null`。细分类包含 `source` 和原始 `evidence`，不把关键词线索当作确认结论。

`sort` 的 `rank`、`rising`、`recent` 用于名次、相邻批次变化和最近采集；`heat` 按平台热度从高到低（口径同下文「题材」，未知排最后），必须同时指定 `platform`。抖音另支持 `plays`（本库 `video_plays` 降序，未知排后）与 `published`（原始发布时间降序）；这两个值必须同时指定 `platform=douyin`，不能跨平台或改写 `rank`。播放口径只指精选页单条视频，没有 DTK 主站指标或整剧累计的隐式合并。

每个作品带 `firstCollectedAt`：数据站第一次收录它的时间（ISO），换算成北京日期就是收录日期。`from`、`to` 按收录日期筛选，两头都算，可以只给一头，`from` 晚于 `to` 返回 400。`category` 是大类 `manju`（漫剧）、`ai`（AI 剧）或 `real`（真人剧），只用于红果，必须同时指定 `platform=hongguo`。大类先看红果自己的剧种标签（`漫剧`、`AI剧`、`真人剧`），再看作品所在的剧种热播榜，再看发现它的官方分类页；都对不上的作品不属于任何大类。

若官方榜单包含作品而对应官方详情明确不可用，作品可以返回 `title: null`，必须同时带 `metadataStatus: "unavailable"` 与非空 `metadataNote`。其来源 ID、官方名次和观察指标保留；`verified` 或缺少状态的空标题均拒绝入库。展示层的“作品资料暂不可用”不是书名，不存回 `title`，也不用于题材推导。CSV 的空书名不替换为占位文案，另提供资料状态、说明列。

榜单查询默认只返回该榜最新成功批次的成员；带 `at`（须同时带 `board`）时返回该次采集的成员、名次和指标。响应的 `batch` 给出实际读取的批次时间 `observedAt` 及其上一批 `previousObservedAt`，首批的上一批为 `null`，该榜没有批次时 `batch` 为 `null`；`at` 不是该平台该榜单该来源的批次时，作品列表与导出返回 404。题材和导出接受同样的 `at`。涨跌仅比较所读批次与其上一批均在榜的作品；掉榜后重返时变化为 `null`。每条新观察保存该榜自己的 `sourceUpdatedAt`，旧观察没有来源日期时保持未知，不借用其他榜单的日期。

网页的关键词搜索不带 `board`，覆盖当前平台全部已采作品及仍保留的掉榜记录；筛选和导出使用同一范围，清空关键词后恢复原具体榜。搜索结果打开详情时也不带 `board`，读取作品最后已知观测和相应历史；显式指定榜单的详情可读取作品在该榜的最后一次真实观察，即使已经掉榜。历史记录不占据当前榜单名次，不能据此计算连续涨跌。

### 日榜、周榜、月榜与起止日期

日期均为北京时间（Asia/Shanghai，固定 UTC+8）的日历日。`period` 默认 `day`；省略 `date` 时取该榜最近有采集的一天，响应的 `date` 给出实际日期。该平台该榜单该来源从未采集时返回 404；日期格式不对或不存在时返回 400。

`from`、`to` 指定起止日期，两头都算，必须一起给，最多 `maxRangeDays` 天（默认 92），不能和 `period`、`date` 同用，否则返回 400。两天相同时就是那一天的日榜；不同时 `period` 为 `range`，按下面周榜、月榜的规则合算，`start`、`end` 是起止日期，`date` 是 `to`。`category` 只看一个大类（红果和抖音才有，其他平台返回 400），响应的 `category` 给出所选大类，没选时为 `null`：日榜照旧显示官方名次，筛掉的名次留空号；周榜、月榜、起止日期按留下的作品重新排名。

- **日榜**：取该日最后一次采集的完整名单、官方名次和指标。排名变化只对比前一个日历日的最后一次采集；前一天没有采集时 `previous` 为 `null`，所有变化为 `null`，不跨过空缺日去对比更早的日期。
- **周榜、月榜**：本站按日榜计算，不是平台官方榜单。周期是包含 `date` 的周一至周日或自然月，只使用其中有采集的日期（`days`），`daysInPeriod` 是周期总天数，页面据此显示“覆盖 N/7 天”。排序依次为上榜天数（多者在前）、已知名次的平均值（小者在前）、最高名次（小者在前）；三项都相同的作品共用同一个 `position`，下一名按人数顺延。`work` 的名次、指标和采集时间取作品在本期最后上榜日（`lastDate`）的数据，`rankChange` 恒为 `null`。

当天或整个周期没有采集时返回 200，`days` 与 `items` 为空，不补造数据。每项 `items` 含 `position`（日榜为官方名次，来源未给时为 `null`；周、月榜为本站排名）、`daysOnBoard`、`averageRank`、`bestRank`（无已知名次时为 `null`）、`lastDate` 与 `work`（含剧本信息）。只统计同一平台、榜单、来源的观察，示例数据和其他平台的同名榜单不计入。查询沿榜单、来源、时间索引逐日定位，开销随所查天数增长，不随全部历史增长。

网页一次读取所选周期的完整名单，在浏览器内完成分页、本榜搜索与题材筛选；同一账号的标签页按平台、榜单、周期、日期保留已读结果，切回时不再请求，首个榜单显示后在后台预读该平台其他榜单的同一日期。

### 数据榜筛选项

管理台 /data、数据站网页和桌面 Muse 的「数据」栏都按 `GET /api/rank/options` 画同一条筛选条，字段见 `src/shared/rank.ts` 的 `RankOptions`。

- **大类**：`categories` 列出漫剧（3D 漫剧）、AI 剧（AI 真人短剧）、真人剧。平台的 `categories` 为假时大类置灰。
- **榜单**：每个平台的 `lists` 按顺序给出 `id`、`label`、`kind` 和 `category`。`all` 是全部收录，读 `/api/works`（抖音读 `/api/douyin-collection`）；`douyin-gain` 是抖音日增榜，读 `/api/douyin-topic/board`；其他 `id` 是榜名，读 `/api/boards/period`。`category` 不为空的榜只收这一个大类（红果三个剧种热播榜）；选了大类时只留 `category` 为空或等于所选的榜。
- **设置**：大类名称、平台顺序、各平台列出的榜、榜单显示名、默认选择和 `maxRangeDays` 都在 `src/server/rank-settings.ts` 的默认设置里，`MUSE_DATA_RANK_FILE` 指向的 JSON 文件可以整项替换（只接受绝对路径的普通文件，不跟随符号链接，最多 256 KiB）。启动时校验，不对就不启动。默认：红果列出全部收录、漫剧热播、AI 热播、真人热播、综合新剧、综合收藏，综合热播和综合必看照常采集但不列出；抖音只有全部收录和抖音日增榜，旧的作者精选页视频不进数据榜；绿泡泡、番茄、七猫列出全部收录和采集到的各个榜（设置里的 `*`）。设置里写了但还没采集到的榜不列出。

### 题材（题材大盘）

`GET /api/boards/themes` 把每个题材的热度按采集日加总，供管理台的「数据榜 → 题材」和 Muse 的只读工具使用。`windowDays` 是回看的日历天数（1–90，默认 30），窗口结束在该榜单最近有采集的一天，两端都算；窗口外不补、不插值。每天用它最后一次采集。

- **热度口径**：按平台取第一个有值的指标——红果 `heat`、绿泡泡 `likes`、番茄和七猫 `currentReaders`、抖音 `video_plays`；响应的 `metric` 给出实际用的键和名。不同平台的值不相加。
- **题材来源**：作品自己的标签和文字推导出来的题材（与 `/api/facets` 同一套规则），不是当天观察里带的字段。没有题材的作品计入 `untagged`，不合成一个「待分类」题材。
- **每行**：`count` 是最近一天在榜且带这个题材的作品数，`heat` 是它们热度之和（都没有时 `null`），`series` 是窗口里这个题材出现过的采集日（旧到新；没出现的日子不列，整张榜有采集的日子见 `days`；某天带它的作品都没有热度时 `heat` 为 `null`），`works` 是最近一天带这个题材的作品（按名次）。
- **涨跌**：`change` 是最近一天与 `since`（这个题材在窗口里第一次有热度的那天）之比，`since` 是最近一天或没有可比的更早一天时为 `null`。
- 该平台没有榜单或该榜从未采集时返回 404；`windowDays` 不是 1–90 的整数返回 400。桌面 Muse 的 `/api/muse-client/data/boards/themes` 走同一条路线。

### 红果全部收录题材

`GET /api/catalog/hongguo/themes` 按 `works` 中 `platform=hongguo`、`origin=live` 的去重作品统计题材，与全部收录同一范围，不代表红果官方全库。`catalogCount` 是作品数，`catalogHeatSampleCount` 是当前目录记录中 `heat` 有值的作品数，`untagged` 是没有题材的作品数；多题材作品在各题材各计一次。`latestCatalogObservationAt` 是目录最新一条记录的观测时间，不表示全库同步刷新。 总体和每题材的 `catalogHeatSources` 按目录记录保存的榜名分组，含 `board`（目录未标榜时为 `null`）、`sampleCount`、`oldestObservedAt` 和 `latestObservedAt`；这些是覆盖与读数时间，不是不同来源热度的合计。`metric` 固定为 `heat`，不以点赞替代。

每个 `themes` 项含 `id`、`label`、`group`、`catalogCount`、`catalogHeatSampleCount`，以及最近一次「综合热播榜」中的 `onBoardCount`、`heatSampleCount`、`heat`。`heat` 只加该榜同一批次有值的 `heat`，不含目录其他作品；无有效值为 `null`，该榜从未采集时在榜和样本数也是 `null`。`boardUpdatedAt` 与目录水位分列。`windowDays` 为 1–90 的自然日，默认 8，结束于该榜最近采集日；`days` 和 `series` 只列有批次的北京时间日历日，每天取最后一批，不跨日加总。 7／30 天页面分别取 8／31 天以包含比较基准；图表只显示最近 7／30 个自然日，不按有数据的点数补齐。实际采集的一天某题材无人上榜时计数为 0、热度为 `null`；没采集的日子不列。`change` 和 `since` 只比较窗口首尾恰好两个自然日且两端有值作品 ID 集合相同、基准总热度大于 0 的情形；否则均为 `null`。

目录当前 `heat` 可能来自作品详情，也可能来自其他榜单卡片，读数时间也可能不同；不把这些值直接加成全库同步热度。`GET /api/catalog/hongguo/themes/:topicId/works` 返回 `{topicId,total,page,limit,items,boardUpdatedAt,latestCatalogObservationAt}`，按作品 ID 排序，`page` 从 1 开始，`limit` 为 1–100；未知题材返回 404；`topicId=unclassified` 返回无题材的作品，即使没有也返回空页，与 `untagged` 和现有 `tag=unclassified` 同口径。`items` 的 `catalogHeat`、`catalogHeatObservedAt`、`catalogHeatSourceBoard` 表示该作品目录记录保存的指标与可判定来源；`inBoard`、`rank`、`heat`、`heatObservedAt` 分别表示最新综合热播榜的状态和指标。没有该榜批次时 `inBoard` 为 `null`。两次请求间目录更新时，分页和统计可能读到不同快照。

标签依据、仅文本依据和未分类覆盖的独立统计见[红果全部收录题材依据](hongguo-catalog-evidence.zh.md)（[English](hongguo-catalog-evidence.md)）。

题材 ID 使用与 `/api/works?tag=…` 相同的当前分类规则，可用于筛选番茄小说；同题材或同名不代表改编关系。榜单样本和红果来源水位须由调用方另存，番茄查询不接收这些附加字段。桌面 Muse 以本人的 Muse 账号令牌，通过 `/api/muse-client/data/catalog/hongguo/themes` 和 `/api/muse-client/data/catalog/hongguo/themes/:topicId/works` 只读同一数据，仍须通过数据站成员校验，参数限制与上述接口相同。

### 榜单批次与对比

批次列表和对比都要求 `platform` 与非空 `board`，`origin` 默认 `live`。批次只在同一平台、榜单、来源内列出、读取和比较，示例数据与真实采集互不混入，其他平台的同名榜单也不计入。批次时间是毫秒精度的 UTC ISO 文本，例如 `2026-11-14T10:03:00.000Z`；`at`、`from`、`to` 也接受带时区的同一时刻。

对比要求 `from` 早于 `to`，否则返回 400；任一时间不是该平台该榜单该来源的批次时返回 404。响应包含规范化的 `from`、`to` 与 `entries`。每条记录的 `work` 含 `id`、`sourceId`、`title`、`author` 及资料状态；`status` 为 `stayed`（两批都在榜）、`entered`（只在 `to`）或 `dropped`（只在 `from`）；`fromRank`、`toRank` 为对应批次的官方名次，不在该批或来源未给名次时为 `null`；`rankChange` 为 `fromRank - toRank`，正数表示上升，只有两批都在榜且名次已知时才有值。记录先按 `to` 名次排列，掉榜记录按 `from` 名次排在最后。对比只读取两端批次，中间批次曾掉榜又重返的作品仍为 `stayed`。

## 管理员采集接口

| 方法与路径 | 内容 |
| --- | --- |
| `GET /api/collectors` | 各平台上次尝试、最近成功、下次执行、覆盖范围、失败状态 |
| `POST /api/collectors/:platform/run` | 启动一次后台采集；成功受理 202，正在采集 409 |
| `GET /api/admin/settings` | 当前 `intervalHours` |
| `PUT /api/admin/settings` | JSON `{ "intervalHours": 6 }`，允许整数 1–168 |

以上接口要求管理员；普通成员返回 403。间隔修改保存后生效，正在运行的任务不会覆盖新设置。手动与定时入口共用任务锁和同一份采集代码。

### 旧版抖音来源管理与采集（已停用）

采集管理只返回红果、绿泡泡、番茄和七猫的可用状态记录。旧版抖音来源管理没有页面入口。下列来源接口和 `POST /api/collectors/douyin/run` 返回 410，旧采集器不再定时运行。保留存量记录和以下参数说明，供维护历史数据及解析模块使用。抖音搜索、抖音日增榜与全部收录使用各自的接口。

| 方法与路径 | 内容 |
| --- | --- |
| `GET /api/admin/douyin/sources` | 返回 `sources` 与 `maxSources`（32） |
| `POST /api/admin/douyin/sources/validate` | 核对草稿，返回作者、作者 ID、一条样本及覆盖范围；不入作品库、不保存草稿 |
| `POST /api/admin/douyin/sources` | 保存新来源；验证成功绑定作者 ID，返回 201 |
| `PUT /api/admin/douyin/sources/:id` | 完整编辑；必须携带 `If-Match: <上次读到的 updatedAt>`，版本变化返回 409 |
| `PATCH /api/admin/douyin/sources/:id` | JSON `{ "enabled": false }`，只改变最新记录的启停状态，不回传旧表单 |
| `DELETE /api/admin/douyin/sources/:id` | 移除来源，不删除已采作品或剧本 |

单独启用旧来源模块时，以上路由只允许管理员调用。未登录返回 401，普通成员返回 403。输入为 `DouyinSourceInput`：`label`、`videoId`、`mode`（`creator` 作者公开近期窗口或 `video` 指定视频）、`expectedAuthor`（可留空由官方页面确认）、`includeKeywords`、`excludeKeywords`、`enabled`、`maxVideos`（1–20）。`videoId` 接受字符串 ID 或 HTTPS 的抖音官方完整视频链接，随后只保存 ID；不接受短链接、任意域名、端口或带凭据 URL。服务不会访问管理员任意提供的 URL，只构造固定精选域名的视频路径。

保存结果另含 `id`、`expectedAuthorId`、`updatedAt`、`validatedAt`。绑定的作者 ID 优先于昵称，名称变化不等于换人；没有可验证 ID 的来源继续严格核对名称。首次初始化安装八个筛选过的来源预设，之后始终使用持久配置，删除、停用和空列表不会复活。当前任务使用开始时的启用来源快照，编辑对下次任务生效；未启用任何来源时拒绝发出请求并保留旧数据。

验证失败返回 422，错输入 400，重复来源、旧版本编辑或超过数量上限返回 409。改变定位视频、模式、关键词或核对姓名时重新验证；仅改变标签、开关或采集条数不发起额外网络核对。旧模块只处理人工指定的公开视频或作者，覆盖范围以保存的来源和筛选条件为准。

## 持续发现

`GET /api/admin/discovery` 返回已启用的三个平台的独立扩库状态；`POST /api/admin/discovery/:platform/run` 继续该平台队列，接受空 JSON 对象。仅管理员可用，未登录返回 401、成员返回 403、已停用平台返回 410、未配置入口返回 503、平台任务锁忙返回 409。状态中的 `count` 为累计成功页，`newWorks` 为累计新增作品，`lastRunNewWorks` 为本轮新增，`pending` 为待处理页，`failed` 为待重试失败页。`lastPublishedAt` 只说明已有页面入库，不表示平台全库采完。

`GET /api/admin/metric-refresh` 返回各平台作品指标自动刷新状态（`MetricRefreshStatus`）：`due` 为上一轮时仍待刷新的目录作品数，`refreshed` 为累计更新数，`lastRunRefreshed` 和 `lastRunFailed` 为本轮更新与失败数。`POST /api/admin/metric-refresh/:platform/run` 立即运行一轮，接受空 JSON 对象。权限与状态码同扩库接口；没有详情来源的平台返回 503。作品的 `metricsObservedAt` 存在时表示指标的测量时间早于该作品的 `observedAt`。

## 抖音搜索

已登录成员可用；未配置 `MUSE_DATA_DTK_ORIGIN` 与 `MUSE_DATA_DTK_KEY_FILE` 时搜索与合集接口返回 503。返回字段见 `src/shared/douyin-search.ts`，缺失的计数为 `null`，不是 0。

| 方法与路径 | 内容 |
|---|---|
| `GET /api/douyin/status` | `{ enabled }`：本部署能否搜索抖音。 |
| `GET /api/douyin/search?type=posts\|accounts&q=&cursor=` | 一页作品（`DouyinPost`，含合集 `mix` 与红果匹配 `hongguo`）或账号（`DouyinAccount`）。`q` 为 1–100 字；`cursor` 原样传回上一页的值，`hasMore` 为假时没有下一页。每页带 `cached`（是否来自缓存）和 `observedAt`（这一页从抖音读到的时间）。 |
| `GET /api/douyin/mix?id=&cursor=` | 一个合集的作品，按作者排的顺序，每页 20 条。 |

作品搜索、账号搜索和合集的成功页按（搜索类型、规范化后的搜索词或合集编号、原样的翻页位置）在数据库表 `douyin_search_cache` 里保留 `MUSE_DATA_DOUYIN_SEARCH_CACHE_HOURS`（默认 24）小时：搜索词按全角半角、大小写和连续空白规范化后比较，翻页位置是不透明值，按原样比较。命中缓存的请求不发往 DTK、不占整站搜索额度，但仍计入成员每分钟次数。账号因验证暂停或管理员停止搜索期间，缓存里的页也不返回：数据站先判断暂停和停止、再看缓存，按已暂停回答，不显示旧结果；额度用完但没停止时，缓存照常回答。失败的搜索和数据站解析不了的页不缓存。

搜索词无效返回 400；每个成员每分钟超过 20 次或同时进行的搜索超过 4 个返回 429；超出整站每小时或每天额度返回 429，`code: "SEARCH_BUDGET"`；管理员暂停搜索返回 503，`code: "SEARCH_STOPPED"`；账号因抖音要求验证而暂停返回 503，`code: "SEARCH_PAUSED"` 并带 `resumeAt`（几点恢复），这一次不会换账号重试；账号记录损坏、需要管理员修复返回 503，`code: "SEARCH_IDENTITY_INVALID"`；DTK 连不上返回 503；排队超过一分钟返回 504；其他上游失败返回 502。错误正文为固定中文提示 `error`，不转发上游内容。

## 抖音日增榜与抖音全部收录

只用数据站已经在读的两个来源：每天的话题播放量（`douyin_topic_daily`，见 [hit-transcription.md](hit-transcription.md)）和成员搜索真去抖音读到的页。这些接口不发抖音请求，旧的作者采集也不会重开。数据站没有配置 DTK 时返回 503。返回字段见 `src/shared/rank.ts`。

| 方法与路径 | 内容 |
|---|---|
| `GET /api/douyin-topic/board?from=&to=&category=` | 抖音日增榜（`DouyinGainBoard`）。`from`、`to` 规则同榜单的起止日期，都不给时取有读数的最近一天；从没读过话题时返回 404。 |
| `GET /api/douyin-collection?from=&to=&category=&q=&sort=&page=&limit=` | 抖音全部收录的一页（`DouyinCollectionPage`）。`from`、`to` 按收录日期筛，可以只给一头；`q` 搜剧名、话题名和合集名；`sort` 为 `heat`（最新话题播放量，默认）、`recent`（收录早晚，新的在前）或 `gain`（最新一天的涨幅）；`limit` 为 1–100。`latestReadingDay` 是所有话题读数里最新的那天（还没读过为 null）；话题每天轮着读，每行 `topic.day` 可能比它早，两个一比就知道这行的播放量是几天前的。 |
| `GET /api/douyin-collection/:id/days?days=` | 一部剧最近 `days` 天（1–365，默认 30）每天的记录，从早到晚：话题读数 `views`、`gain`，搜索看到的 `posts`、`likes`、`episodes`；那天哪个来源都没有就不出这一行。全部收录里没有这部剧时返回 404。 |

- **日增**：某天的涨幅是当天读数减前一天读数，两天都要有读数、而且是同一个话题；缺一天就没有涨幅，也不补。日增榜按所选日子的涨幅合计从大到小排，一样的同名次；所选日子里一天涨幅都算不出的剧不上榜。只看一天时，`previous` 是前一天（那天有读数时），`rankChange` 是前一天的名次减今天的名次。`rising` 表示最近 `MUSE_DATA_DOUYIN_TOPIC_RISING_DAYS` 天每天都在涨。话题每天轮着读（见 [hit-transcription.md](hit-transcription.md) 「每天读一次话题播放量」），只有每天都读的剧（默认涨得最快的 60 部）和刚好连着两天轮到的剧算得出日增，所以日增榜每天约 60 多部，不是全部收录的剧。
- **收录**：有话题读数的红果剧都收进来；成员搜索每读到一页新的（缓存里读出的页不算），帖子对得上红果剧的记在那部剧下，带合集但对不上红果剧的记在合集下（`douyin-mix:<合集编号>`）。合集后来对上了红果剧，就并到那部剧下，收录时间取早的那次。数据站启动时把搜索缓存里还在的页按它们当初读到的时间补记一遍。
- **留存**：话题读数每天一行；搜索看到的也每天一行（`douyin_seen_days`），同一天再看到就合进那一行，最多记 500 条帖子。之前的日子不改。
- **收录日期**：`firstCollectedAt` 是两个来源里最早的一次，`lastSeenDate` 是最近一次读到的北京日期。大类取对上的红果剧的大类；对不上红果剧的合集没有大类，选了大类时不显示。

### Muse 桌面端

桌面端 Muse 用成员自己的账号令牌（`X-Muse-Account-Token`）读同样的搜索，规则与网页接口相同：`GET /api/muse-client/douyin/status` 和 `GET /api/muse-client/douyin/search?type=&q=&cursor=`。这些路由只在 Muse 登录方式（`muse-session`，或 `console` 时的 TCP 端口）下注册，拒绝带 `Origin` 的浏览器请求，计入同一份成员每分钟次数和整站额度。

## 抖音账号管理

仅管理员可用（成员 403）。数据站管理一个抖音搜索账号：账号是 DTK 身份池里的身份，数据站只保存身份编号、备注、暂停时间和最近一次登录检查，不保存 cookie。字段见 `src/shared/douyin-accounts.ts`。写请求须来自页面同源并使用 JSON。

| 方法与路径 | 内容 |
|---|---|
| `GET /api/admin/douyin-identity` | 账号状态（`DouyinIdentityList`）：登记了的账号及其状态、没有登记时 DTK 自带轮换的暂停时间、能否管理（`manageable`）和验证后的暂停分钟数。保存的记录解析不了时 `damaged: true`，账号和轮换暂停都按 null 显示 |
| `POST /api/admin/douyin-identity` | `{ "cookie": "…", "userAgent": "Mozilla/…", "label": "抖音搜索小号" }`，`userAgent` 和 `label` 可省略。数据站先读一遍现有记录（损坏时在请 DTK 预检之前就返回 409，不留没人用的身份），再请 DTK 先预检、带登录态才保存，保存为保留身份（只服务点名它的请求）；201 返回新状态和 `added: { id, expiresAt }`，替换原有账号时另带 `previous: { id, dtk }`，旧身份从 DTK 删除没确认时为 `unconfirmed`。cookie 和 user-agent 可带 `cookie:` / `user-agent:` 前缀 |
| `POST /api/admin/douyin-identity/reset` | 只在保存的记录解析不了时可用：清掉数据站的记录，返回新状态和 `repaired: true`；记录正常时返回 409。DTK 里的身份和 cookie 不受影响，修复后需要重新登记 |
| `POST /api/admin/douyin-identity/resume` | 提前解除暂停：登记了账号时解除它，否则解除 DTK 自带轮换的暂停 |
| `POST /api/admin/douyin-identity/check` | 请 DTK 检查这个账号的登录（最多等 90 秒），记下结果 |
| `DELETE /api/admin/douyin-identity` | 不再用这个账号并请 DTK 删除；返回 `removed: { id, dtk: "deleted" \| "unconfirmed" }`。DTK 没有确认删除时数据站照样不再用它，页面提示运维在 DTK 控制台核对；之后搜索改用 DTK 自带轮换的账号 |

cookie 至少 20 个可打印 ASCII 字符、含 `=`，最多 16384 字符；不合格或 DTK 认为没有登录态时返回 400，不保存。未配置 `MUSE_DATA_DTK_ADMIN_FILE` 时状态照常返回（`manageable: false`），登记和检查返回 503，删除只让数据站不再用它。没有登记的账号时检查返回 404。任何响应和日志都不含 cookie。

## 抖音下载到 TOS

已登录成员可用；同时配置了 DTK 与可读的 `MUSE_DATA_TOS_ENV_FILE` 才启用，否则 `status` 返回 `enabled: false` 和 `reason`（如「TOS 未配置」），其余接口返回 503。字段见 `src/shared/douyin-downloads.ts`。写请求须来自页面同源并使用 JSON。

| 方法与路径 | 内容 |
|---|---|
| `GET /api/douyin/downloads/status` | `{ enabled, access, linkSeconds, dailyLimit, usedToday, unlimited, maxMixEpisodes }` |
| `POST /api/douyin/downloads` | `{ "awemeId": "7570…" }`，排队一个作品；202 `{ queued, existing, skipped }` |
| `POST /api/douyin/downloads/mix` | `{ "mixId": "7529…" }`，经 DTK 翻页列出整个合集（最多 300 集，超过返回 400），按集数排队；超出当天额度的集数计入 `skipped` |
| `GET /api/douyin/downloads?mine=0\|1&mixId=&awemeIds=&limit=100` | 全组下载记录（新到旧）；`mine=1` 只看自己的；`awemeIds`（逗号分隔，最多 100 个）只取这些作品的记录，页面用它把每个作品的按钮变成「准备中」或下载链接；公开模式下已完成的记录带公开地址 `url` |
| `GET /api/douyin/downloads/:id/file` | 302 到文件：公开模式（默认）为公开地址，私有模式为 `linkSeconds` 秒内有效的签名链接；未完成返回 409 |

Muse 工具使用只认服务令牌的同一套接口 `/api/service/douyin/downloads*`，见 [hit-transcription.md](hit-transcription.md#抖音视频下载muse-抖音工具)。

每个作品只下载一次：已排队、进行中或已存入的作品返回在 `existing` 里；失败的作品再次请求时重新排队。新排队的作品计入请求人当天（北京时间）额度，默认 50 条，管理员不限；额度用完时单个作品返回 429。

流程：下载前经 DTK `GET /api/v1/douyin/video?aweme_id=` 现取无水印地址 → 服务器带 `Referer: https://www.douyin.com/` 下载到数据目录内的临时文件（≤1 GiB，边下边算 SHA-256）→ `@volcengine/tos-sdk@2.9.1` 上传到桶 `muse` 的 `download-video-date/douyin/<YYYYMMDD>/<合集ID或作品ID>/video/<三位集数>-<作品ID>.mp4`，禁止覆盖、对象元数据记录 SHA-256 → HeadObject 核对大小和 SHA-256 → 删除临时文件。同名对象已存在且大小和 SHA-256 相同则直接记为完成，不同则失败、不覆盖。默认 3 个下载通道，每个通道完成一次后停顿 3 秒。临时失败按 [自动重试设置](../README.md#抖音下载到-tos) 继续；服务重启时仅将进行中的下载重新排队，冷却任务保持原定时间。

记录增加 `errorCode`（安全错误码或 null）、`nextRetryAt`（下次自动重试最早 UTC 时间或 null）、`cooldownRounds`（已进入冷却的轮数）；`attempts` 累计尝试次数。等待重试仍是 `state: "queued"`，客户端保持轮询，不再提交新的下载请求。重试沿用原 ID、对象路径和每日额度；`done` 不会再次排队。`failed` 表示需要人工处理，保留原因；人工重新请求同一作品会清空重试计数。旧版本未携带新增字段的响应不由服务端伪造重试时间。

## 短剧创作者中心

成员读 `GET /api/shortdramas/status`、已存榜 `GET /api/shortdramas/snapshot`（带 `date` 读某一天的历史）和有历史的日期 `GET /api/shortdramas/periods`；管理员用 `/api/admin/shortdramas/credentials`、`/settings`、`/probe`、`/sync` 管理连接、试读和逐榜同步，用 `/ip-probe` 试读一次「版权 IP」列表或详情，只回字段和打码后的样子。旧 `ranking` 路径也只读已存榜。读取方式、兼容限制和原因码见 [shortdramas.md](shortdramas.md)。

## 剧本绑定与个人书架

| 方法与路径 | 内容 |
| --- | --- |
| `POST /api/works/:workId/script` | 管理员上传 multipart 字段 `file`，绑定到现存作品 |
| `GET /api/scripts/:scriptId/download` | 取得真实文件；校验失败拒绝，不返回替代内容 |
| `POST /api/bookshelf` | 客户端确认取得文件后，提交 JSON `{ "scriptId": "UUID" }` 加入本人书架 |
| `GET /api/bookshelf` | 本人下载记录、对应文件及作品最新数据 |
| `DELETE /api/bookshelf/:scriptId` | 仅移出本人书架 |

上传响应为 `ScriptArtifact`：`id`、`workId`、`fileName`、`contentType`、`byteLength`、`sha256`、`createdAt`。同作品同内容上传幂等，不同内容创建独立版本。列表和详情的 `work.script` 为最新版本，没有文件时为 `null`；接口不会泄露物理文件路径。

允许 UTF-8 文本、Markdown、DOCX、PDF，最多 20 MiB，扩展名、MIME 和内容特征需要一致。下载响应使用附件文件名和原始字节。网页核对长度和摘要后触发保存，并单独确认入架；取消或失败的文件请求不会自动创建书架记录。书架与作品 ID 关联，采集更新指标时不改动已下载的文件版本。

未来云端转写流程应先查找准确作品 ID，再上传真实交付文件，并记录上传结果；重试复用同一内容摘要。云端执行、公司账号接入与 MCP 工具包装均不在当前实现范围。

## 原小说文件与准备任务

| 方法与路径 | 内容 |
| --- | --- |
| `GET /api/works/:workId/original` | 当前原文文件、最近准备任务及来源是否启用 |
| `POST /api/works/:workId/original/jobs` | 登录用户提交空 JSON 对象，按需准备原文；同书活动任务复用 |
| `GET /api/original-jobs/:jobId` | 读取该共享原文准备任务的状态与已核验章节进度 |
| `GET /api/originals/:artifactId/download` | 取得通过清单、文件长度及 SHA-256 校验的真实 TXT |
| `POST /api/bookshelf/originals` | 网页核对并保存文件后，提交 JSON `{ "artifactId": "UUID" }` 加入本人原小说书架 |
| `GET /api/bookshelf/originals` | 本人原小说书架、下载的版本及作品最新数据 |
| `DELETE /api/bookshelf/originals/:artifactId` | 仅移出本人原小说书架记录 |

状态响应为 `NovelState`，包含 `available`、`job` 和 `artifact`。任务状态为 `queued`、`running`、`ready` 或 `failed`；只有整个当前目录通过核验，才保存公开文件版本。来源授权、结构或完整性失败不会发布部分正文，旧文件版本不删除。队列满返回 429，不支持的作品来源返回 422。所有路由要求登录；成员可准备和下载，接口不返回本地路径、匿名设备标识、密钥或正文缓存位置。

启用 `MUSE_DATA_NOVEL_FULL_MODE=1` 时接口路径、状态与校验规则不变；成功文件仍只在整本目录通过核验后发布，区别是番茄/七猫改为通过官方移动端阅读接口取得完整已发布目录正文。该模式默认关闭，属于平台条款与版权风险范围，由数据站负责人决定。

`NovelArtifact` 保留 `workId`、`platform`、`fileName`、`contentType`、`byteLength`、`sha256`、`createdAt`、`sourceUrl`、`directoryObservedAt`、`chapterCount` 和 `scope`。`complete-book` 仅用于来源明确已完结且目录完整的版本；其他成功文件的 `current-published-directory` 只代表当时已发布章节，不表示未完结作品已有全集。更新另建不可变版本，准备与下载均不写剧本书架。

原小说有独立的个人书架：`POST /api/bookshelf/originals` 在网页核对文件长度和 SHA-256 并保存后提交 JSON `{ "artifactId": "UUID" }`，重复下载只更新下载时间；`GET /api/bookshelf/originals` 返回本人的 `NovelShelfItem`（作品最新数据、下载的版本、下载时间及该作品最新版本 ID `latestArtifactId`）；`DELETE /api/bookshelf/originals/:artifactId` 仅移出本人记录，不删除共享文件或他人记录。版本不存在返回 404，所有路由要求登录。

## ADX 题材

成员可通过 `GET /api/adx/themes` 和 `GET /api/adx/themes/{id}/works` 读取保留原标签和逐日覆盖的 ADX 题材与作品。参数、数据口径、方向线索和读取上限见 [ADX 题材](adx-themes.zh.md)（[English](adx-themes.md)）。
