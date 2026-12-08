# 短剧创作者中心连接器

数据站读取 `www.shortdramas.com`（短剧创作者中心）的作品榜，供成员和 Muse 的数据工具使用。公司只有一份登录 Cookie，由管理员在管理台「连接器」页保存；数据站自己去读来源，没有采集端容器，也没有「取凭据」的接口。

## 凭据

- 管理员粘贴整行 `Cookie` 请求头（可以带 `Cookie:` 前缀），或 Cookie-Editor 导出的 JSON 数组；服务端统一存成请求头文本。每段必须是 `名字=值`，名字只含字母、数字、`_`、`.`、`-`，值里没有空白和分号；整段不超过 16 KB；名字重复时留第一个。格式不对返回 400，用固定的一句话说明哪一类问题（Cookie 是空的 / Cookie 太长 / Cookie 里有换行或控制字符 / Cookie JSON 的格式不对 / Cookie 里有格式不对的一段 / Cookie 里没有可用的一段），不重复粘贴的内容。
- JSON 导出里带 `expirationDate` 的 Cookie 取最早的到期日，存为 `cookieExpiresAt`；整行 Cookie 没有到期信息，到期靠读取失败（`login-expired`）发现。
- 存在表 `shortdramas_credentials`（一行），AES-256-GCM，附加数据 `muse-data-shortdramas-credential-v1`。密钥来自环境变量 `MUSE_DATA_SHORTDRAMAS_KEY_FILE`：32 字节、私有（0600 或 0640）、不是符号链接、路径不在 `.muse` 或 `.dsh` 下，**不复用 ADX 的密钥**。没配密钥时 `manageable` 为 false，保存返回 503。密钥文件单独备份，不放进数据库备份；丢了只是已存的 Cookie 读不出，管理员重新保存即可。
- 已存的 Cookie 只在读取函数里解密。任何响应、状态、日志、错误信息都不含它的任何片段；管理员自己也看不到。存着的记录读不出来（密钥换了、数据损坏）时按「没配置」处理，不抛出细节。

## 读取

只有一个出站函数：`GET https://www.shortdramas.com/api/origin/cp/playlet/rank/list/v:version/`，参数固定为 `rank_channel`、`rank_type`、`genre_type=0`、`count=100`、`aid=791322`；`redirect: 'error'`，15 秒超时，响应不超过 4 MB；Cookie 只发往这一个主机；调用方传不进 URL、方法和请求头。

- 一次只发一个请求（进程内串行），上一个请求结束到下一个开始至少隔 `MUSE_DATA_SHORTDRAMAS_GAP_MS`（默认并且不低于 2000 毫秒）。
- 每个北京日最多 `MUSE_DATA_SHORTDRAMAS_DAILY_LIMIT` 次（默认 500），计数存在库里，重启不清零；试读也算。
- 榜缓存 `MUSE_DATA_SHORTDRAMAS_CACHE_MINUTES` 分钟（默认 30）；缓存里的好榜不会被一次失败的读取替换；同一张榜同时被多人要，只发一个请求。
- 管理员暂停时不发任何请求；缓存里还新鲜的榜仍然给出（`fromCache: true`）。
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

每次读取（含失败）都记一条「最近一次读取」，日志只有一行 `shortdramas read: <榜> <ok|failed> <原因码>`。

## 接口

管理员（身份的角色为 admin，否则 403）：

| 路由 | 返回 |
|---|---|
| `GET /api/admin/shortdramas/credentials` | 状态：`{manageable, saved, updatedAt, cookieExpiresAt, paused, lastRead, budget}` |
| `POST /api/admin/shortdramas/credentials`，体 `{cookie}` | 同上；503 没配密钥，400 格式不对 |
| `POST /api/admin/shortdramas/settings`，体 `{paused}` | 同上 |
| `POST /api/admin/shortdramas/probe`，体 `{}` | 一次受监督试读：只读 `hongguo_hot`，不用缓存也不写缓存，计入每日次数；`{ok, reason, finishedAt, returned, sample: [{rank, title}×3]}` |

所有已登录成员（桌面 Muse 经 `/api/muse-client/data/shortdramas/…` 同样可读）：

| 路由 | 返回 |
|---|---|
| `GET /api/shortdramas/status` | `{configured, paused, lastRead, budget}` |
| `GET /api/shortdramas/ranking?board=&offset=&limit=` | `{source, sourceUrl, board, observedAt, cachedAt, fromCache, returned, requested: 100, offset, items}`；`board` 为 `hongguo_hot`（默认）、`hongguo_rating`、`hongguo_upcoming`、`douyin_hot`；`offset` 0–99，`limit` 1–25（默认 10）；失败时 `{error, reason}`，`429` 是限频或次数用完，`503` 是暂停或没配置，其余 `502` |

`observedAt` 是数据站从来源读到这张榜的时间，`cachedAt` 是它进缓存的时间（与 `observedAt` 相同），`fromCache` 说明这次是不是缓存里给的；`returned` 是这张榜的总条数，`items` 是 `offset` 开始的一页。

## 配置

`MUSE_DATA_SHORTDRAMAS_KEY_FILE`（密钥文件）、`MUSE_DATA_SHORTDRAMAS_DAILY_LIMIT`、`MUSE_DATA_SHORTDRAMAS_GAP_MS`、`MUSE_DATA_SHORTDRAMAS_CACHE_MINUTES`，见 `deploy/server.env.example`。数据站的出站网络要能连到 `www.shortdramas.com:443`（只这一个域名）。

## 上线后的第一次读取

服务器上线要单独批准。上线后由有人看着的管理员在管理台连接器页粘贴公司账号的 Cookie（不经过聊天），点「试读一次」：成功是返回 100 条左右、前三名合理；失败先看原因码，`risk-control`、`access-denied` 或反复 `login-expired`（可能来源按 IP 或设备限制）要停下来先报告，不要连续重试。
