---
description: "部署并验证 Muse 账号网关、云端知识库和按账号隔离的语音转写。"
kind: "package-reference"
---

# Muse accounts gateway

[English](README.md) | 中文

## Summary

单独部署的 Muse 账号网关支持飞书登录、个人分组和 Token 用量查询，并提供按账号隔离的语音转写、按管理员授权阅读参考资料，以及私有剧本保存。桌面端和工作区包不启动它，也不保存火山或 TOS 凭据。


工作台已下线 LibTV API、命令行和字幕提交入口，历史用量及已导入素材仍可查看。

## 管理员账号概览

`admin: true` 的账号可从 `/account` → 管理账户，或直接进入 `/admin`，查看账号状态、绑定的飞书姓名与组织标识、最近登录和主动任务活动，以及桌面连接数量。在线账号按多台电脑去重，连接不表示有人正在操作。注册账号包含历史与测试账号；飞书绑定人数只统计已验证绑定的账号。今日与近七天使用按北京时间及最近一次主动任务事件统计，不包含停用账号；启用上报之前的历史活动无法还原。普通账号不能进入该页；查看这些信息不读取私人会话和稿件。设了 `MUSE_CONSOLE_PAGES`（管理台在本站的路径，例如 `/console`）时，`GET /admin` 和管理员的 `GET /feedback` 回 302，分别跳到 `<路径>/admin` 和 `<路径>/feedback`；其他 `/admin/…` 页面、所有 POST 和接口、普通账号的 `/feedback` 提交页都不变。值不是这样的路径时网关不启动。

<a id="account-details"></a>
## 个人分组与 Token 用量

登录后，`/account` 展示当前账号的 Muse 分组、已同步的飞书部门路径和 Token 用量。管理员通过 `/admin` 中的**编辑分组**入口分配最多 20 个含说明的分组，清空名称可移除该分组。Muse 分组仅用于信息展示，不授予管理员或飞书权限。分组变更保留账号 ID、登录 revision、密码与会话。

`GET /api/muse/profile` 返回版本 1 的当前账号安全资料、已分配分组和账号级部门路径，独立于 Token 存储。接口不接受查询参数，不能选择其他账号。提供的组织快照必须包含当前账号的完整成员关系路径；同步不可用或不完整时返回 `organization.status: "unavailable"`。未提供快照时，每个已绑定身份都必须具有可用且已验证的组织记录。响应不暴露凭据或其他用户，也不根据 Muse 分组或角色推断部门。使用已同步的组织快照时，`organization` 在已知时还包含 `jobTitle`、`managerName`、`managerOpenId`（上级在同一飞书应用中的 open_id）和 `managerAccountId`（在该应用和企业中绑定这个 open_id 的唯一 Muse 账号）。管理员的 `GET /api/workbench?scope=organization` 为每个成员给出同样四个字段，未知时为 `null`。原先打开在 `/workbench` 的组织总览页已下线（主人 12-07）：`/` 和 `/workbench` 返回 303 跳到 `/console/`，`/workbench.js` 和 `/workbench.css` 不再提供，`/api/workbench` 的 JSON 仍保留给管理台和 Muse 宿主读取。Bot 任务提案（`/api/bot-team/*`）和制作表（`/api/production*`，飞书制作表加管理员审批）也一并下线（主人 12-07）：它们回 410，网关不再读取 `MUSE_BOT_TEAM_DB`、`MUSE_BOT_STATUS_TTL_MS`、`MUSE_PRODUCTION_BOARD_CONFIG` 和 `MUSE_PRODUCTION_BOARD_DB`，已有的 `bot-team.sqlite` 和制作表数据库留在磁盘上，不再读写，也不改动。

`GET /api/muse/usage` 只返回当前登录账号经中转的请求及供应商回报的 token 数，按 UTC 日期分页（游标）；管理员通过 `GET /api/admin/usage` 读取选定账号或全部账号。缺失的计数保持为空，合计只计入已回报的值。Muse 客户端会先请求 `GET /api/muse.account/details`，本网关不提供该接口，返回 404 后客户端改读 `/api/muse/profile` 和 `/api/muse/usage`。

用量查询在一个独立线程上读取记录文件，只保留所请求的一页和累计合计。过去某个 UTC 日期的记录不会再变以后，它的合计保存在用量目录下的 `day-summaries`，网关重启后不再重读那一天；有未结束记录的日期，最早两天后才保存。读取线程还会记住已读日期里已结束的记录，最多 400,000 条，空闲 15 分钟后清空，所以之后的查询只打开新的和未结束的记录，以及所请求那一页的记录。相同的并发查询共用一次读取；等待同一查询的客户端全部断开后，查询停止。每个登录账号同一时间只能运行一个未读记录超过 100,000 条的查询，整个网关最多同时运行四个；超出时，或不同查询总数超过 16 个时，返回 `429` `usage_busy` 和 `Retry-After`。短暂的初始额度之后，读取最多占四分之一的时间、每秒最多 4,000 个文件；有预留或结算正在写入时，每条记录最多等待 100 毫秒。全账号查询最多覆盖 `MUSE_USAGE_ALL_ACCOUNTS_DAYS` 天，默认 7；更长的区间会立即返回 `400` `usage_range_too_long`，`maxDays` 给出上限，未指定日期时覆盖这么多天。单账号查询只受 `MUSE_USAGE_QUERY_DAYS` 限制。打开 `/admin` 不读取合计；点击**查询用量**读取当前 UTC 日期，也可另选区间。

桌面端和云端中转在响应结束后记录供应商回报的用量。桌面端从不直接调用供应商，因此网关不接受客户端上报用量，也不存在 `POST /api/muse.account/usage`。

用量记录保存在私有目录 `MUSE_USAGE_ROOT`，默认是账号文件旁的 `usage`；`MUSE_USAGE_QUERY_DAYS` 限定单次查询的天数，默认 366。供管理员查看的逐次模型用量（账号、模型、结果和供应商回报的 token 数）保存在 SQLite 文件 `MUSE_MODEL_USAGE_FILE`，默认是账号文件旁的 `model-usage/requests.sqlite`。两者都放在发布目录之外并跨部署保留，各由一个网关进程写入。记录不含消息、生成内容、账号 Cookie 或供应商凭据。供应商未回报用量时会留下缺口，因此这些合计不是供应商账单。

用量记录归档：每个请求占一个文件夹和两个小文件，忙的一天要用掉一百多万个文件系统条目。`usage-archive.mjs --root <用量目录> --after-days N`（N 至少为 2）对早于 N 天的每一天，先存好每个账号当天的合计，再把这一天打成用量目录下的 `archive/<日期>.ndjson.gz`，读回核对后写标记 `day-summaries/<日期>/.archived.json`，最后删掉这一天的文件夹。查询对已归档的天用存好的合计作答，不再列出其中的请求。查询范围内某个已归档的天缺少合计时，查询以 `usage_corrupt` 失败，不会把这一天算作 0。`--restore <日期>` 把一天解包回去并删掉标记。`deploy/gateway/usage-archive/` 以网关用户每小时跑一次，每次一天；每个网关发布版的 drop-in 设定该单元的 `ExecStart`。

<a id="production-source"></a>
## 生产源码

本目录与 `../../integrations/localminidrama` 以正式网关发布版 `20261123-r35-jubian-models` 的源码为起点，统一为 LF 换行。这里的账号组织协调器、仅飞书登录策略、工作台、账号数据、用量账本、公司 CLI、制作费用和剧变原生准入均为正式实现。后续网关发布使用 `deploy/gateway` 下的发布脚本从此源码构建。

自助注册：`MUSE_SELF_REGISTRATION=closed` 时 `/register` 的页面和表单都回 403，没人能自己建密码账号（正式环境自 2026-12-01 起）。登录页会隐藏注册入口。飞书登录（成员第一次登录时建账号）和已有账号的密码登录不变。不设或设为 `open` 时保留注册。

飞书旁保留密码表单：配了飞书登录时，登录页和注册页只显示飞书按钮。`MUSE_FEISHU_KEEP_PASSWORD_LOGIN=on` 时那里同时显示用户名和密码表单，开发站的测试账号照样能用密码登录（只有开发站设它）。这时密码登录和注册照原来的规则：`MUSE_SELF_REGISTRATION` 和开发站只许管理员的规则照旧生效。不设或设为 `off` 时只有飞书按钮；`on` 和 `MUSE_FEISHU_ONLY_LOGIN=true` 同时设时网关拒绝启动。

不需要密钥、配置文件或服务器改动的开关默认开启。其余开关在运维人员配置前保持关闭；负责人决定 Flash 分流和开放目录保持关闭：

| 设置 | 未设置时 | 修改方式 |
|---|---|---|
| `MUSE_DEEPSEEK_FLASH_ROUTING` | `deepseek-official` 使用其配置的供应商，网关不做故障切换 | [DeepSeek Flash 供应商路由](#deepseek-flash-supplier-routing) |
| `MUSE_PUBLIC_MODEL_CATALOG` | `selected`：只公开 `MUSE_PUBLIC_MODEL_IDS` 里的公司模型，没设时用 [`public-model-catalog.mjs`](public-model-catalog.mjs) 中的 `PUBLIC_MODEL_IDS` | `all`：公开除内部 `jubian-gpt` 改路目标外的所有已配置供应商；其他值会阻止启动 |
| `MUSE_WORKBENCH_LOGIN_CONFIG` | 关闭：`/workbench-login` 和 `/api/workbench-login/*` 返回 404 | 需要各工作台的服务端密钥；见[工作台登录](#workbench-sign-in) |
| 飞书登录 `organizationSync` | 开启：登录时申请三项通讯录权限并保存用户所在部门 | 设为 `false` 关闭；见[飞书登录](#feishu-login) |
| `MUSE_VOICE_SLOTS_DIR` | 开启：使用账号文件旁的 `voice-slots` | 改为其他绝对私密目录，或设为空以关闭[共享声线登记](#shared-voice-registration) |
| `MUSE_WEB_SEARCH_ORDER` | `deepseek,gpt`：`/api/web/search` 先用 DeepSeek 自己的搜索接口，再通过剧变搜索（`gpt`，用 `jubian` 路由的钥匙；默认不用 `claude`，因为剧变只给标准 Claude Code 客户端用 Claude）；没有钥匙的来源跳过，所以没有 DeepSeek 钥匙时仍走剧变，一把能用的钥匙都没有时回 503 `web_search_unavailable`；所有来源都失败时，回第一个来源的失败（比如 DeepSeek 的 429 或 504，而不是备用来源没有通道），服务器日志列出每个来源的错误代码。`gpt` 向剧变要 `MUSE_WEB_SEARCH_GPT_MODEL`（默认 `gpt-5.2`），`claude` 要 `MUSE_WEB_SEARCH_CLAUDE_MODEL`（默认 `claude-haiku-5-5`）；启动时，顺序里哪个来源的模型不在 `jubian` 路由的模型表里，网关就为它记一行 `[muse-web-search]` 告警，因为剧变对这样的模型回 503 `model_not_found` | 逗号分隔，最多三个，从 `deepseek`、`gpt`、`claude` 里选，按顺序试 |
| `MUSE_WEB_SEARCH_DEEPSEEK_CREDENTIAL` | `MUSE_DEEPSEEK_RECOVERY_API_KEY`：DeepSeek 搜索用模型目录里网关最早直连 DeepSeek 官方时的钥匙；目录里没有这把时，用指向 `api.deepseek.com` 的 `deepseek-native` 或 `deepseek-official` 路由的钥匙 | 模型目录里一个凭据的名字，比如没有路由在用的那一个；它只发给 `api.deepseek.com`，有别的地址的路由也用这把钥匙时不用 |
| `MUSE_FEISHU_ORGANIZATION_SYNC` | 由飞书登录配置里的 `organizationSync` 决定 | `off`：登录时不申请通讯录权限，和以前的正式环境一样；`on`：强制申请；其他值会阻止启动。后台组织同步不受影响 |
| `MUSE_QUOTA_BLOCKED_FILE` | 开启：生成提交查 `/var/lib/muse-console/quota/blocked.json`，名单上的账号回 402 `quota_exhausted`；聊天不限量，从不查这个名单；文件不存在时谁也不拦；`MUSE_QUOTA_STALE_OPEN` 为 `on`（默认）时，超过 10 分钟没更新的名单不生效 | 改成其他路径；`MUSE_QUOTA_STALE_OPEN=off` 时过期名单照样生效 |
| （无） | 开启：供应商回 402，或回 401/403 且说明余额用尽（`insufficient_user_quota`、余额不足、额度不足）时，聊天回 503 `upstream_unavailable` 并带 `Retry-After: 3600`，不再原样转出供应商的状态码；一小时比客户端重试策略最长的等待还长，所以桌面端马上停止重试，有别的路由能用这个模型时换过去。供应商说没有这个模型的通道（`model_not_found` 或「No available channel」）时也一样回 503。回复里写明 `reason`（`quota` 或 `no_channel`）和请求的 `model`，提示语写明是哪个模型、为什么，并建议换 `deepseek-v4.1-flash`。网关还在内存里记这两种拒绝：一个模型 5 分钟内被拒 2 次、中间没有成功，`/api/desktop-models/providers` 就给它加 `unavailable: {reason, since, until}`，description 前面加「暂不可用：…」；任何账号成功一次就去掉，否则最后一次拒绝后 10 分钟去掉，网关重启也清空 | 不能配置 |
| `MUSE_MODEL_CONNECT_RETRIES`、`MUSE_MODEL_CONNECT_RETRY_DELAY_MS`、`MUSE_MODEL_DNS_CACHE_MS` | 开启：模型请求在发出任何字节前连接失败时，250 毫秒后重试一次；供应商地址缓存 30 秒 | `MUSE_MODEL_CONNECT_RETRIES=0` 关闭重试，`MUSE_MODEL_DNS_CACHE_MS=0` 关闭缓存；`MUSE_MODEL_CONNECT_RETRY_DELAY_MS` 设等待时间（0 表示立刻重试） |
| `MUSE_GEN_DB` | 开启：启动时在账号文件旁建 `generations/generations.sqlite`（目录 0700，文件 0600），并拉取剧变的公开价目；对象存储的变量配好之前，出图和出视频接口回 503 `gen_not_configured`（它们还用模型目录里的剧变钥匙）；画质提升和擦字幕还需要 MediaKit 的变量 | 改成其他数据库路径 |
| `MUSE_GEN_HOLD_CHECK` | `on`：网关按生成恢复一节所述去剧变查结果不明的冻结 | `off`：只留管理员的按钮 |
| `MUSE_SHUTDOWN_DRAIN_MS`、`MUSE_SHUTDOWN_DEADLINE_MS` | 开启：收到 SIGTERM 或 SIGINT 后，进行中的请求最多再给 10 秒，进程最迟在信号后 20 秒退出 | 在各自范围内改成别的毫秒数；见[监听与停止](#listening-and-shutdown) |
| `MUSE_MARKET_CONFIG` | 已停用 | 旧配置无法重启[独立市场入口](#skill-market-proxy) |

`deployment/` 下的补丁工具只接受已退役的 `20261117-r24-native-company` 和 `20261117-r25-account-profile` 输入。

<a id="muse-feedback-api"></a>
## 意见箱

已登录账号可以在 `/feedback` 页面或通过 `POST /api/muse.feedback` 提交问题或建议，并通过 `GET /api/muse.feedback` 或 `GET /api/muse.feedback/<id>` 读取本人记录。管理员可查看全部记录、导出或归档意见，并在核对 revision 后更新状态与回复。从 r43 起，管理台替 Muse 用户处理意见时会用请求头 `x-muse-via: muse` 标记这类改动，只认这一个值：对应的处理历史多记 `via: "muse"`，`/feedback` 页面在回复或归档说明旁边显示「经 Muse」。要等管理台开始发这个头、并且 r43 的 nginx 配置把公网请求里的这个头清掉，标记才会出现；这两半到位之前没有人会带它。从 r43 起别的请求都不带 `via`；这个头不给任何权限，就算被冒充，也只是把一条本来就有权写的历史记错标签，管理员检查、同源检查和写入限流都不变。从公网进来的请求，由 nginx 把这个头清掉。提交和处理须通过同源校验。收到用户反馈后，先评估再决定是否改动代码或发布版本。

网页用一个输入框提交意见，可选附上最多三个文件，每个不超过 2 MiB。第一行用作标题。页面加载提交脚本后启用「发送意见」。网页和 Agent 提交的意见均进入「待解决」。`GET /api/muse.feedback` 的 `status=unresolved` 筛选包含状态为 `new`、`reviewing` 或 `planned` 的记录。「已解决」和「已关闭」使用各自的精确状态筛选。更新状态时填写存储状态值。列表默认包含已归档记录，可通过 `view=active` 或 `view=archived` 缩小查询范围。

在 API 中，`attachments` 的每一项包含 `name` 和 Base64 编码的 `data`。网关根据文件签名识别 PNG、JPEG 和 WebP，其他文件使用 `application/octet-stream`。意见提交者和管理员可以通过 `GET /api/muse.feedback/<id>/attachments/<index>` 下载存下的文件，附件序号从 0 开始。响应提供经清理的文件名。

从 r55 起，网关给每一条新意见的个人号码打码，不管是网页、桌面还是 Muse 工具提交的：1 开头、第二位 3–9 的 11 位手机号，以及 18 位身份证号（第一位 1–9，出生日期在 1900 或 2000 年代，最后一位是数字或 X）。只有前后都不挨着数字、字母、`_` 或 `-` 时才打，所以订单号和各种编号的数字保持原样。打码的地方换成 `[已打码]`，范围是标题、正文，以及不含 NUL 的 UTF-8 文本附件；图片和其他文件照原样存。正文末尾加一行 `〔已打码〕号码：标题 <n> 处 · 正文 <n> 处 · <文件名> <n> 处`，写明在哪里、几处；正文末尾已经有管理台自己的 `〔已打码〕` 一行时，网关在那一行后面接 ` · 号码：…`，一条意见只有一行，正文因此可能超过 8000 字。提交编号的内容指纹按提交时的原文算，所以重试仍能找到这一条。r55 之前存下的意见保持原样。

客户端可附带长度为 1–128 个 ASCII 字符的 `requestId`，以字母或数字开头，其余字符仅限字母、数字、`.`、`_`、`:` 或 `-`。同一账号以相同编号和相同标题、正文、类别、规范化附件重复提交时，返回 HTTP 201 和原记录，包含后来更新的状态与 revision。相同编号用于不同内容时返回 HTTP 409。网关将编号与内容的 SHA-256 指纹随记录原子保存，重启后仍能识别重复请求。没有每日条数上限；提交和修改按账号和来源地址每分钟最多 30 次。不带编号的客户端逐次创建独立意见。客户端决定是否重试结果不明的提交，重试时须沿用原编号和内容。一个意见箱目录仅由一个网关进程写入。

启动时，`record.json` 缺失或无效、写的是别的 id、缺少必需字段，或者与更早一条记录的提交编号重复的记录会被跳过，并记一行 `[muse-feedback] skipped damaged record <id>: <原因>`。被跳过的记录文件原样保留，其余记录照常提供。目录或文件读不了时，网关仍然停止启动。

<a id="skill-market-proxy"></a>
## Skill 市场代理

历史配置 `MUSE_MARKET_CONFIG` 不再由 Muse 账号网关读取。即使组合服务传入旧代理，`/market`、`/market/*`、`/api/market` 和 `/api/market/*` 仍返回 HTTP 404。根路径和 `/desktop/<设备 UUID>` 下的这些请求均受限制，也包括已登录的协议升级请求。网关不向市场转发浏览、下载、上传、邀请发布者或审核请求。已安装的本地技能和通过管理台读取的公司技能使用各自原有路径。

旧版 `bots-and-skills` 和 `skills` 曾通过单独的回环目录处理私有草稿和发布审核。仅离线协议测试加载[历史适配器](test-fixtures/archived-market.mjs)。旧页面和独立目录服务配置已移出账号服务。其他独立部署的目录服务和静态站点拥有各自的访问策略。

组合服务的调用者可向 `createAccountServer` 传入空的 `httpServer`。它可先监听回环端口零，让调用者取得实际源地址。工厂拒绝已有 request 或 upgrade 处理器的服务器，将自己的处理器挂到同一实例，并负责关闭清理。省略时仍创建新服务器。

<a id="feishu-login"></a>
## 飞书登录

将 `MUSE_FEISHU_LOGIN_CONFIG` 设为发布目录之外、绝对路径且仅所有者可读的普通 JSON 文件；省略时关闭飞书入口。企业内部使用配置 `appType: "custom"`，并在飞书后台将应用可用范围设为允许登录的企业成员。已有机器人应用可增加网页能力；企业自建应用不开放给其他企业或飞书个人版用户。`appType: "store"` 仅适用于另行发布的商店应用，其安装与可用范围仍由飞书控制。开启网页应用能力，将重定向 URL 精确设为公开源地址加 `/auth/feishu/callback`。基础登录不申请手机号、邮箱、通讯录、消息或 `offline_access` 权限。复用已有应用时，飞书可能显示用户此前已授予的权限；Muse 保存已验证登录身份和明确启用的部门同步结果，不持久保存飞书令牌。

```json
{
  "appType": "custom",
  "appId": "cli_REPLACE_WITH_APP_ID",
  "appSecret": "REPLACE_WITH_PRIVATE_APP_SECRET",
  "redirectUri": "https://muse.aigc-pipeline.cn/auth/feishu/callback"
}
```

`organizationSync` 默认为 `true`：登录时申请 `contact:contact.base:readonly`、`contact:user.department:readonly` 和 `contact:user.department_path:readonly`，并通过[飞书官方 Contact v3 用户接口](https://open.feishu.cn/document/server-docs/contact-v3/user/get)读取当前用户。发布前须在飞书应用中开通并发布这些用户身份权限，或把 `organizationSync` 设为 `false`：此时登录不申请这些权限，也不保存部门记录；已有用户在下次登录后看到部门。回调只在本次请求中使用临时用户令牌，不保存令牌。身份验证完成后，部门查询单独受 `requestTimeoutMs` 限制，查询超时记录为部门不可用，登录继续。服务关闭或回调连接断开仍会取消整个登录，阻止账号或会话提交。账号记录保存部门 ID、名称、格式化部门路径、上级部门 ID 和同步时间。缺少权限及同步不可用均有明确状态，不会覆盖成功登录；旧记录未同步时提示重新登录。部门信息是上次登录的同步快照，不是实时组织目录；租户标识不等于组织名称。

企业自建应用可设 `MUSE_FEISHU_DEPARTURE_POLL=on`。定时或手动同步通讯录时，确认 `status.is_resigned: true` 才会自动撤权。此开关默认关闭，登录授权范围和部门同步各自独立。要通过 `POST /auth/feishu/departure` 接收加密签名的 `contact.user.deleted_v3` 通知，请把 `MUSE_FEISHU_DEPARTURE_CONFIG` 指向包含 `appId`、`encryptKey` 和 `verificationToken` 的私有 JSON 文件。网关每次收到通知时读取该文件，配置缺失或不可用时返回 503。

两条路径都要求已启用的管理员能确认唯一企业，目标账号在该应用中只有一个绑定身份，租户和 open ID 一致，账号修订号仍然有效。确认离职后，网关会停用账号，使原有登录会话、MCP 访问令牌和刷新令牌失效。所有者、最后一名可用管理员和存在歧义的绑定需人工核对。仅凭查询失败、查无此人或冻结状态不会停用账号。

重新启用账号或显式重新绑定同一身份时，网关会记录新的生效时间。创建时间早于或等于该时间的通知，以及与上次已处理离职事件编号相同的通知，都不改变权限。通讯录的离职状态没有发生时间，须先明确查到该身份已在职，后续轮询才能依据再次离职停号。时间更晚且编号不同的签名离职通知仍可立即撤权。重新启用账号不会恢复原有授权。

`tokenEndpointVersion` 默认为 `"v3"`；`"v2"` 显式选择固定的 v2 端点以兼容。Muse 不自动回退，也不复用换取失败的授权码；选择版本后须从全新授权开始验证。[授权码文档](https://open.feishu.cn/document/authentication-management/access-token/obtain-oauth-code) 描述了 PKCE 搭配 v2 的方式；[SDK issue #230](https://github.com/larksuite/oapi-sdk-go/issues/230) 报告了 v3 返回 `20049`、v2 对照成功的情况，这不代表官方确认。

可选策略字段为 `requestTimeoutMs`（默认 15000，范围 1000–60000）、`attemptTtlMs`（300000，范围 60000–600000）、`maxAttempts`（1000，范围 1–10000）和 `requestRatePerMinute`（60，范围 1–1000）。OAuth 使用 PKCE S256、一次性 state 和绑定浏览器的临时 Cookie；换取令牌失败不会重试。仅含已启用飞书授权表单的页面在 CSP `form-action` 中加入固定的 `https://accounts.feishu.cn` Origin 以允许 OAuth 跳转；其他页面仍只允许同源。反向代理不能把回调查询参数写入访问日志，因为其中含授权码和 state。Nginx 可使用精确的 `location = /auth/feishu/callback`，配置 `access_log off` 并沿用网关代理设置。令牌和应用密钥只留在服务器，不进入账号记录、桌面凭据、模型上下文或界面。失败诊断仅含阶段、固定错误分类、HTTP 状态、数值供应商错误码和耗时，不包含响应正文、身份或凭据。

启用飞书后只显示飞书登录入口，登录和注册页面不渲染用户名、密码或注册表单。旧 POST 接口与账号数据继续兼容，未配置飞书的网关保留原有页面。普通飞书用户无需注册 Muse 用户名、设置密码或绑定账号。`GET /auth/feishu/start` 发起网页登录；`POST /auth/feishu/bind` 仍仅供已认证账号页发起明确的同源绑定，以衔接既有账号。绑定保留原 Muse ID、管理员标记、密码与工作区；新身份创建不带密码的普通账号。姓名与邮箱不合并账号。为所有者启用登录前，应在已认证的原 `ylk` 管理员会话中绑定其已验证飞书身份；首次登录顺序不能授予管理员权限。

隔离本地验收仅在 `MUSE_ENVIRONMENT=development`，或两个库工厂均接收明确的开发环境时，允许 `http://localhost:<port>/auth/feishu/callback` 或 `http://127.0.0.1:<port>/auth/feishu/callback`。登记回调必须与公开 Origin 精确匹配。正式环境仍要求 HTTPS；其他 HTTP 主机、用户信息与回调查询参数均拒绝。Secure、HttpOnly、`__Host-` Cookie 与 OAuth 校验保持启用。监听仅限回环地址，并使用独立账号与会话文件；不得转接正式回调或复用正式环境可写数据。真实供应商授权与浏览器 Cookie 行为须在本地验证。

`POST /api/muse.activity` 仅接受已登录同源客户端的 `{ "activity": "task-start" }`，为当前账号记录服务器时间。桌面端上报用户主动发起的轮次，排除子代理、自动目标、模型重试和目录刷新；不携带任务内容与本地路径。这是尽力上报的使用统计元数据，不是全部用户操作的审计；离线或请求失败时不重试、不补传。`MUSE_ACTIVITY_RATE_PER_MINUTE` 配置每账号／IP 每分钟最多接收次数（默认 120，范围 1–10000）。账号存储读取版本 1 和 2，变更时写入版本 2；切换或回滚网关前须遵循[账号升级指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-feishu-accounts/guide.zh.md)。

<a id="shared-voice-registration"></a>
<a id="workbench-sign-in"></a>
## 工作台登录

剧本工坊（`script-workshop`）和镜流（`jingliu`）分别注册客户端。将 `MUSE_WORKBENCH_LOGIN_CONFIG` 指向仅文件所有者可读写的 JSON 配置文件绝对路径。以工作台标识为键，值为含 `callbackUri`（固定 HTTPS 回调地址，本机测试可用数字回环地址的 HTTP）和 `serverSecret`（生成 32 字节随机值后用 base64url 编码）的对象。未配置文件时网关关闭此组接口。每个工作台后端仅持有自己的密钥。

浏览器登录时，工作台后端创建本地登录请求，生成随机 state 与 verifier，携带自己的 bearer 密钥向 `/api/workbench-login/start` 发送 JSON 格式的 POST 请求 `{audience, challenge, state}`。state 和 challenge 都为 43 个 base64url 字符，challenge 由 verifier 的 SHA-256 摘要编码而成。后端将浏览器引向返回的 `authorizeUrl`。用户在 Muse 确认当前账号后，Muse 跳回登记的地址，携带 `state` 以及 `code` 或 `error=access_denied`。每个登录请求十分钟后过期。工作台接收回调时核对发起登录的浏览器和 state。

桌面登录时，Muse 宿主使用自己的网关会话和完整 Muse Origin 向 `/api/workbench-login/grant` 发送 POST 请求 `{audience, challenge}`，随后将收到的 `{code, expiresIn}` 交给工作台。两种登录方式均由工作台后端携带自己的 bearer 密钥，向 `/api/workbench-login/redeem` 发送 JSON 格式的 POST 请求 `{audience, code, verifier}` 兑换身份。授权码有效期 60 秒，仅可兑换一次，兑换时检查原 Muse 会话、账号和权限版本仍有效。返回值为 `{issuer, sub, username}`。工作台核对预先配置的 issuer，将本地会话关联到稳定的 `(issuer, sub)`，并负责本地会话的有效期和撤销。

登录请求和授权码保存在单个网关进程内。重启后需重新发起登录。完整登录流程应路由至同一实例。代理和应用日志应排除回调查询参数、授权请求正文和凭据。

## 共享声线登记

POST /api/jubian/voice-slots 的状态保存在 MUSE_VOICE_SLOTS_DIR，路径必须是不可变发布目录之外的绝对私密持久目录；默认使用账号文件旁的 voice-slots，设为空值则关闭该接口。MUSE_VOICE_SLOTS_LEASE_MS、MUSE_VOICE_SLOTS_LOCK_WAIT_MS、MUSE_VOICE_SLOTS_LOCK_POLL_MS 和 MUSE_VOICE_SLOTS_TIMEOUT_MS 分别配置认领到期、锁等待／轮询及供应商核验超时。接口要求有效的 Muse Cookie 或 Bearer 会话、同源写请求和私密 X-Jubian-Token。每项操作通过固定源地址核验精确剧变项目访问权；ready／complete 还要求 delFlag=0 且无冲突删除标记，并核对真实音频资产及 HTTPS 地址。新的桌面端登记（12-03 起的 Muse 1.3.7）核对认领时固定在人物／时期上的名称与地址指纹（registration_sha256），较早的回执仍核对规范名称后缀。不认识该字段的网关会对这类请求回 400 invalid_request，桌面端随后会把该角色之后所有带对白的镜头留着不提交，因此账号服务要与桌面端更新同时或先行部署。供应商凭据不持久化、不返回。

操作为 acquire、start、complete、abandon 与 read，键包含项目／人物／人生时期及原登记操作。排他文件系统锁在多个网关进程间串行化写入。只有尚未开始的认领会到期，持久化 submitted 操作不会放行第二次创建。完成后保留精确资产 ID，不悄悄更换。未知结果沿原操作对账，或由下文的过期登记核对处理。遗留锁目录须确认写进程已停止后由运维核查，不能删除 submitted 回执，不能把登录过期当成重新创建许可。接口关闭时返回 503。服务协调参与的新 Muse 客户端，不阻止剧变网页或旧客户端写入，也不自动删除资产。

acquire 返回 busy 时还带 blocked_since（卡住回执的 updated_at，毫秒时间戳）、same_account（卡住的登记是否属于调用者的 Muse 账号），只有属于本账号时才带 blocking_operation_key。卡住的是 submitted 登记时还带 reconcile_after：从这一毫秒起，重试 acquire 会去剧变核对它。不读这些字段的客户端照常工作。核对要求同账号的 submitted 回执已满 MUSE_VOICE_SLOTS_STALE_OWN_MS（默认 1800000，即 30 分钟），其他账号的已满 MUSE_VOICE_SLOTS_STALE_OTHERS_MS（默认 86400000，即 24 小时）；两项都必须是正整数毫秒，否则网关不启动。核对在槽位锁之外、用调用者自己的剧变 token 读本项目的音频父资产（GET /aigc/asset/list?scriptId=…&assetType=4&isParent=1，每页 100 条，最多 20 页），找未删除、名称以该槽位 ⟦muse-voice:v1:…⟧ 标签结尾的资产；带 registration_sha256 的回执则找无标签名称与地址符合该指纹的资产。正好一个且通过精确资产读取时，回执改为 ready 并记上该资产，原操作迟到的同一资产 complete 仍然成功。一个都没有时，原操作以放弃形式退役（retired-<hash>.json，状态 submitted 并带 abandoned_at），其迟到的 complete 回 operation_retired，槽位改为预留给调用者。多个匹配、匹配资产失败、删除标记不明、列表超过 2000 条或前后不一致、任何读取失败都不改动任何内容，仍回 busy。只有回执自读取以来未变时才写入。每次核对记一行 [muse-voice] 日志，含项目、槽位哈希前缀、结果和账号 ID，不含 token 和名称。释放之后原创建若才落到剧变上，项目里会多出一个带该槽位标签的资产，需要在剧变上删除，网关不删除资产。

替换已就绪声线前，须独立核验精确旧资产所属项目、槽位及明确删除状态，仅成功的 data:null 不能释放槽位。新操作接收仅向其所有者返回的 replaces_asset_id 许可，start 再次核验删除状态。当前回执改变前，原账号／key 已通过 retired-<hash>.json 持久化关闭。使用已退役 key 的 read 可以核验已就绪的替代声线，不取得其租约。未使用的替代登记预留在到期或放弃后仍保留此许可，重新预留时再次核验删除状态。备份整个 MUSE_VOICE_SLOTS_DIR，包含已退役回执；参见[升级指南](../../docs/upgrade-guide/v0.2.2-rc.2/deleted-voice-replacement/guide.zh.md)。不要通过移除 submitted 或已退役回执来解除登记阻塞。

## 生成转发

视频模型列表的 `capabilities` 包含网关请求默认值、参考图上传限制、输入互斥关系、声音和产出数量。可选时长、分辨率与比例仍以该模型的列表为准；省略参数时若默认值不在列表内，网关拒绝请求。同一列表由 `gen_models` 返回。

`/api/muse/gen/*` 为已登录账号运行花钱的出图、出视频、画质提升和字幕擦除任务（Bearer 会话或 Cookie；写请求需要公开 Origin）。请求和回答都是 JSON，带 `cache-control: no-store`；出错一律是 `{code, reason}`，`reason` 是客户端照原话显示的中文短句。每个账号每分钟的上限：`POST /api/muse/gen/image` 600 次、`POST /api/muse/gen/{video|upscale|erase}` 各 60 次，立即回 `202 {job_id, request_id, state}`；`POST /api/muse/gen/{kind}/quote` 1200 次、`POST /api/muse/gen/video/estimate` 60 次（最多 200 项），只报价，不记录、不花钱；`GET /api/muse/gen/jobs/{id}` 和 `GET /api/muse/gen/jobs` 合计 1200 次；`POST /api/muse/gen/media` 120 次（1–120 个结果编号，每个对象一条签名链接，最长一小时）；`POST /api/muse/gen/upload` 60 次（一条 15 分钟有效的签名 PUT，图片不超过 20 MB，视频不超过 2 GB）；`GET /api/muse/gen/models` 60 次。

`GET /api/muse/gen/jobs?kind=erase|upscale&id=<job_id>` 按原单号读取一笔已记录的媒体任务，不受时间窗口限制。这种查询只收 `kind` 和 `id`，返回 `{items, next:null, window:null}`：原单不存在或类型不同就返回空列表；类型匹配时沿用本人及原查看人的权限检查。它不读取供应商目录、不补写镜头、不派单或结算。普通列表和通用 `jobs/{id}` 查询保持原行为。内部 MCP 的 `jobs` 读取即使用这种查询，也仍只限本人任务。

`GET /api/muse/gen/jobs?kind=video&project_id=<native_id>&ids=<逗号分隔的原单号>` 回读已登记本人视频片段的原单，不受时间窗口限制，且只收这三个参数。接收 1–50 个原号项，拒绝空集或更多条目；重复号去重后按主键读取。每个命中必须属于当前登录账号、在该项目中有本人的原生片段登记，并通过当前项目、集和镜头归属检查；缺失、他人、类型不同或没有可靠关联的原单统一不返回，不给逐号原因。无权项目与不存在项目回答相同。返回 `{items, next:null, window:null}`；每项只有 `job_id`、`kind`、`state`、`clip_target`，以及仅运行时已知的发件／进度记录。该分支不补写片段、不请求供应商／目录／报价／存储、不发件或收费，不按名称匹配、不扫描无关原单，也不改变普通列表的权限、窗口或同步行为。

出图全网关同时做 `MUSE_GEN_IMAGE_TOTAL` 张（1–500，默认 60），单个账号同时做 `MUSE_GEN_IMAGE_PER_ACCOUNT` 张（1–500，默认 20），所以一批图是一起出的；一个账号最多有 400 个任务在排队或运行，整个网关最多 2000 个。被剧变以 429 挡回的出图请求没有被受理、也不扣费：网关用同一个模型再发最多 4 次，间隔大约 3、6、12、24 秒，仍不行才让任务以 `upstream_unavailable` 结束。

同一个 `request_id` 加同样的请求体，回原来那张回执；`carded` 和 `project`、`purpose`、`episode` 这几个标签不算请求体不同，只改了它们的重试也拿到原来那张回执。其他不同回 409 `request_conflict`。任何提交之前，停用名单上的账号收到 402 `quota_exhausted` 和名单里的原因。不点名模型的出图请求用 `muse-image`：提交时定一次，取模型表 `image.chain` 里第一个可用、并且支持这组比例、张数和参考图的模型（主人 12-07：换不换出图模型由 Agent 定，不由网关定）。任何任务都不换模型：供应商出错时任务以 `upstream_unavailable` 结束，说明写出模型名、原因和「没有自动换别的模型」，`alternatives` 列出剧变能用、也没在出错的其他模型，出图按每张、出视频按每秒带价钱；超时的任务在这个模型上记 `uncertain`。模型列表里 `muse-image` 一项把这个顺序列为 `chain`，第一个列为 `current`，并写 `switches: false`。出图请求可以带 `resolution`（`1K`、`2K` 或 `4K`，不带按 `1K`）。GPT 出图模型的 1K 1:1 和 2:3 按模型表出；别的规格（`specs`：1K 的 3:2、9:16、16:9，2K 的 1:1，2K 和 4K 的 9:16、16:9）只在剧变的生图目录给 gpt-image 模型列着这个比例和清晰度时才开，宽高照目录（主人 12-07）。网关用主人存的剧变登录读这个目录：启动后 10 秒读一次，之后每隔 `MUSE_GEN_IMAGE_CATALOG_MINUTES` 分钟（5 到 1440 的整数，默认 60）读一次；后来哪次没读到就沿用上次读到的，一次都没读到时这些规格都列为不可用。模型列表里每个出图模型带现在能出的 `ratios` 和 `resolutions`，`specs` 列出每个规格的 `status`（`available`，或 `unavailable` 加 `reason`）；出图一节的 `catalog` 写上次读到的时间（`read_at`），没读到时写原因。目录里来的规格在提交时定下来，按像素数报价：1:1 的输出 token 按 1024×1024 等比放大；按实测每张定价的模型还是那个价。花钱的调用拿不到明确回答就记 `uncertain`，绝不重交。出图模型只回了文字、没给图时（剧变的错误码 `upstream_text_reply`），任务以 `failed` 结束，`error.kind` 就是它，带 `error.retryable: true`，说明写可以再试一次，不扣钱。重启后，还没发出的排队任务重新运行，供应商任务继续查进度，没得到回答的调用记 `uncertain`。成品复制进 TOS，键为 `muse-gen/out/<年月>/<任务>/<序号>.<扩展名>`（剧变的 base64 图从内存写入，地址类结果由 TOS 服务端拉取）；上传放在 `muse-gen/in/<年月>/<编号>.<扩展名>`。出视频、画质提升和字幕擦除的任务完成后成品没能存进 TOS 时，任务保持 `running`、冻结的钱不动，网关隔 `MUSE_GEN_OUTPUT_REFETCH_MINUTES`（整分钟 1–240，默认 10）重新查一次任务拿新地址再存，最多 `MUSE_GEN_OUTPUT_REFETCH_TRIES` 次（0–48，默认 6）；次数记在任务上，重启后接着算。每次都失败时，任务以 `storage_failed` 结束为 `failed`，沿用网关原有费用处理，并标上 `output_lost` 供退款核对。视频的说明只报告成品存储失败并提示核对原单和费用；`diagnostic.supplier_charge` 区分供应商实扣已记下与未知。记录只存提示词前 500 个字，不进日志。提交可以带标签 `project`（最多 100 字）、`purpose`（`asset`、`shot`、`poster` 或 `other`）和 `episode`（1–10000）；网关原样记录，并在任务里返回。`MUSE_GEN_UNAVAILABLE` 不替换模型表也能把模型标为不可用：用逗号分隔的 `<模型 id>=<原因>`（原因最多 100 字，不含 `,`、`=` 和控制字符），效果和在 `MUSE_GEN_MODELS_FILE` 的模型上写 `unavailable: {reason}` 相同。`MUSE_GEN_NOTES` 用同样的写法（`<模型 id>=<说明>`）给模型表里的模型加一句说明，效果和在 `MUSE_GEN_MODELS_FILE` 的模型上写 `note` 相同；`/models` 把它列为 `note`，供选模型的界面显示，别的都不受影响。模型表里模型的 `quality`（1–200 字，说这个模型的效果和别的模型比怎么样；主人 12-07：Agent 用它来选）由 `/models` 列出，出视频失败时也跟着模型出现在 `alternatives` 里；内置表写的是主人的话（出图首选 gpt-image，gpt-image 做不了时再用别的；出视频首选 Seedance 2.5，2.0 已淘汰，2.0 fast 和 2.5 flash 不稳定），表里的 `video.resolutionNote`（480p 便宜，是常用的）列为 `video.resolution_note`。用 `MUSE_GEN_MODELS_FILE` 改这些不用改代码。因为账号权限被剧变拒绝的出视频模型（401 以外的 `supplier_refused`：403，比如 AccessDenied；404；或者没有这个模型的渠道）在本进程里 `MUSE_GEN_REFUSED_HOLD_MINUTES`（整分钟 1–10080，默认 360）内列为 `unavailable`，原因写「供应商拒绝了这个模型，<MM-DD HH:MM> 后再试」并带 `until`，提交和估价也照样拒绝；过了这段时间，下一次提交会再试剧变，成功一次就解除。内容审核拒绝和剧变不认钥匙（401）都不会拦模型。`/models` 列出不可用的模型时带 `status: "unavailable"` 和原因；点名它的提交回 400 `model_unavailable`，`/video/estimate` 对它报不可用而不报价，`muse-image` 不会选它，也从不把它作为备选。写了模型表里没有的 id 时，生成部分在启动时关闭，网关其余部分照常运行。供应商那一次失败时，日志记任务、模型、失败类别、HTTP 状态和供应商的简短错误码，不记错误原文。

视频提交可带 `expected_quote_fen`（非负整数或 `null`）。价格变化会在占额度、记任务之前返回 409 `quote_changed`。该字段不改变请求身份，已受理的请求在价格变化后仍返回原回执。所有生成类型先写入失败、费用为零的准入标记，再冻结报价并进入队列。初次落盘被拒绝不占额度；进入队列的写入失败只释放该已准入任务自己的冻结。启动时释放未完成的准入，包括旧 `clip_admission_pending` 视频记录，不把它们发给供应商。正常结算、成片和重启恢复读取同一组已落盘的最终费用字段。供应商回执不完整时保留报价，将 `cost_fen` 写为 `null`、`cost_state` 写为 `unpriced`，暂按未定价记零元并等待核对；`uncertain` 结果继续保留冻结。

视频准入带原生 `clip` 时，在尝试写片段之前，将已经核对的 `project_id`、`episode_id` 和 `shot_ids` 存为私有 `params_json.clip_target`，不放入通用消耗单位和账本。任务详情和列表只在调用者仍有原生项目权限、且项目、分集、镜头仍可读时，从该记录或同账号的原生片段返回 `clip_target`。它表示目标位置，不表示片段已登记或已经成片。缺失、无效、删除或不再可读的关系不返回；旧未落片单不按名称、集号标签、提示词或去重散列回填。结算向账本转出前，从解析后的消耗副本剔除旧 `clip_target`，不改原单、用量、定价或历史账行。读取不创建片段、不冻结额度、不派发生成，既有费用、提交身份和准入回滚不变。

视频 `POST /api/muse/gen/video` 可带 `receipt_only: true` 及原生成内容、请求号，只按同账号、请求号和生成身份核对既有回执，兼容旧记录散列，不同步或选用片子。没有记录时在模型、定价、准入、额度预留和派发之前回 404 `receipt_missing`；在途请求仍可能稍后写入该记录。此标记不改变生成身份，不接受其他生成种类或报价使用。只核原单与任务查询共用每户有上限的读取频次，不占用视频提交次数。只读核对的 429 不表示没有订单；正常明确的视频提交仍限每分钟 60 次。视频参考图超过所选模型实际容量时，先于定价拒绝，不丢弃图片。


`GET /api/muse/gen/models` 给每个出图和出视频模型列出 `stats`：网关用自己的任务记录量出的近 30 天结果，和主人写的 `quality` 说明并列；两个字段互不覆盖，出视频失败时的 `alternatives` 也带同样的 `stats`。任务进入 `done` 或 `failed` 才计数；网关自己中断的任务、被拒绝的受理、已取消的任务和结果不明（`uncertain`）的任务都不算。`stats` 是 `{window_days, jobs, done, failed, enough}`；出完的任务满 10 条（`enough` 为真）才多出 `fail_rate`、`content_rejected`（供应商以 `content_rejected` 回答的失败，能看出它的审核有多严）和 `avg_cost_yuan`（带费用的已出完任务的平均记录费用，含估算；一条都没有时是 `null`）。没量过的模型列出 `jobs: 0`。网关最多每分钟读一次记录，只数自己转发的任务，在别处发起的剧变任务不在里面。

人像让视频在剧变的审核下保住真人样貌。`POST /api/muse/gen/portraits`（每分钟 20 次）收 `{ref, project_id?}`：`ref` 是调用者能引用的已上传或已生成的 png、jpeg 或 webp 图片，最大 `MUSE_GEN_PORTRAIT_MAX_MB`（整数 MB，1–30，默认 10）。网关从对象存储读出这张图，用自己的 key 上传给剧变（不收钱；同一张图回同一个编号，并带 `reused: true`），回 `{char_id, status, reused, project_id?, checked_at, created_at}`。人像属于上传它的人，以及它被加入的每个视频项目的成员；其他人用 `GET /api/muse/gen/portraits/{char_id}` 查得到 404，在视频里引用得到 403。`GET /api/muse/gen/portraits` 列出调用者的人像，带 `?project_id=` 列出一个项目的人像（只有成员能看；所有读取合计每分钟 120 次）。剧变在跑这个人像第一条视频的线路上入库之前，`status` 是 `pending`，之后是 `active`；没通过是 `failed`，并带 `fail_reason` 和 `fallback_text`。存下的状态超过 `MUSE_GEN_PORTRAIT_CHECK_SECONDS`（5–3600，默认 30）秒就向剧变再读一次；视频提交之后，还是 pending 的人像每隔这么多秒读一次，最多 `MUSE_GEN_PORTRAIT_CHECK_TRIES` 次（0–120，默认 20）。视频在 `refs` 或 `first_frame` 里写 `portrait:<char_id>` 引用人像：剧变收到的是 `portrait://<char_id>`，价格不变，任务的 units 里记下用了哪些编号；因为剧变在提交时入库，提交最多等 `MUSE_GEN_PORTRAIT_SUBMIT_SECONDS`（60–600，默认 180）秒。引用的人像入库没通过时，剧变改用原图，可能被审核拦下（被拦下不扣钱）：这时报价回包带 `portrait_fallback: [{char_id, fail_reason?, text}]`，提交时不带 `confirm_portrait_fallback: true` 就回 409 `portrait_fallback_unconfirmed`，附同样的列表。`POST /api/muse/gen/video/estimate` 的每一项可以用 `portraits: [char_id, …]` 列出这条视频要引用的人像（不能重复，不超过这个模型的参考图张数，一次估价最多 100 个不同的人像）；调用者不能用的人像回 403，估价回包顶层带一份整批的 `portrait_fallback`，每个没通过的人像只列一次，确认仍然放在每条视频的提交里。`portraits` 和 `portrait_grants` 两张表放在生成数据库里，原地新建，所以表结构版本还是 2，旧网关照样能打开这个文件。日志只写人像编号。

价格取自剧变免钥匙的公开 `/api/pricing`，缓存一小时：有计费公式的按回报用量精确结算，只有倍率的行和模型表里实测的 `fenPerImage` 记为估算，MediaKit 画质提升按标准版每输出分钟 0.75 元乘分辨率和帧率系数，字幕擦除（精细化版）每输出分钟 1 元（火山公开价，12-01）；火山这两项都按输出扣钱，网关也按输出结算（主人，12-07）。GPT 出图按模型表里每张的估价用量（`quoteTokens`）报价，出图后按供应商回报的用量结算：输出 token 按比例估，比 12-07 gpt-image-2.6-sunburst 实测（1024×1024 出 1056，1024×1536 出 1584，正是 OpenAI 中等质量的数）多约 14%：还没量过实扣的 sunburst 和 flare 1:1 按 1200、2:3 按 1800，gpt-image-2-high 按高质量的 4200 和 6300；`quoteTokens.output` 可以是一个数，也可以按比例各写一个。每张参考图加输入 1100 token；`/models` 按一张 1:1 报价，并写出每种比例的价。带 `fenPerImage` 的模型按剧变每张实际扣的钱报价和收费：gpt-image-2.5-flare 不管 token 多少都是 ¥0.20，gemini-3.1-flash-lite-image ¥0.40，gemini-3.1-flash-image ¥0.09（12-05）；gpt-image-2.6-sunburst 不管尺寸和 token 都是 ¥0.20（12-07：三张图剧变先记 ¥0，一个多小时后对账成 ¥0.20）。转高清和擦字幕的报价和提交可以带 Muse 自己用 ffprobe 量的源视频：`source_seconds`（大于 0 的秒数），转高清另可带 `source_fps`（大于 0、不超过 1000），都按 3 位小数四舍五入；别的值回 400 `invalid_request`。这两个数算请求体的一部分，同一个 `request_id` 重试要带一样的数。网关也用 ffprobe（`MUSE_GEN_FFPROBE`，绝对路径，默认用 PATH 里的 `ffprobe`）通过五分钟有效的签名链接读源视频的时长和帧率，因为上传是直接传到存储的；同一个上传只读一次，我们出的片用记下的时长，Muse 量的数改不了它。两边差不到 1 秒、也不到 2% 时，报价用 Muse 的时长；差得比这多，报价就用长的那个，帧率落在不同的价格档（≤30、≤60、60 以上）就用贵的那档，因为 Muse 的数网关核实不了。每次差太多都记一行日志：`[muse-gen] source <ref> length differs: Muse read X s, gateway read Y s` 或 `[muse-gen] source <ref> frame rate differs: …`。两边都量不出时长时，报价和提交都回 422 `source_length_unknown`（「量不出这段视频的时长，换个文件试试」），不冻结钱，也不记任务。源视频超过 `MUSE_GEN_MEDIAKIT_MAX_SECONDS`（整秒 10–7200，默认 600，在这里改）就拒绝，回「源视频超过 10 分钟，请先剪短或分段再转」，上限是整分钟时按分钟说，否则按秒说。报价回包带 `source_seconds`，就是报价用的时长；报价只是预估，`basis` 末尾写着「按实际输出结算」。任务做完按 MediaKit 实际做出来的扣钱，和火山扣我们的口径一样：时长用 MediaKit 回报的输出时长；转高清的帧率档用输出的帧率，分辨率档看输出画面的短边（1920×800 算 1080p 档；2K、4K、6K、8K 按 16:9 的短边 1440、2160、3456、4320 分界）。输出的帧率和尺寸由网关用 ffprobe 通过五分钟有效的签名链接读自己存下的那份成片。那份读不出来时，用报价的帧率和要的分辨率，日志记 `output frame rate and size unreadable`；MediaKit 没回输出时长就按报价扣（「火山没回输出时长，按报价扣」）。任务的 units 里 `seconds` 和 `fps` 记报价用的时长和帧率，`muse_seconds`、`gateway_seconds`、`muse_fps`、`gateway_fps` 记两边各自量到的数，`mediakit_seconds` 记 MediaKit 回报的时长，`output_fps`、`output_width`、`output_height` 记成片的帧率和尺寸；回报的时长和报价的差到 1 秒或 2% 时，日志记 `output length differs`，成片落在别的帧率档或分辨率档时记 `output frame rate differs` 或 `output resolution differs`。报价还不要求时长时报的旧任务，按 MediaKit 回报的时长和要的分辨率扣，MediaKit 没回就按报价扣。模型列表里转高清按分辨率列价（`prices`，30 帧以内每输出秒多少元；`price` 是不选分辨率时用的那档），擦字幕每秒 1/60 元，两项都带 `max_seconds`。Seedance 估价按「秒数 × 24 + 1」帧和火山方舟文档给这个模型系列、分辨率、比例的输出尺寸算（480p 9:16 在 Seedance 2.0 是 496×864，在 2.5 是 480×854，都实测过；估价项和每秒价格没给比例时按 9:16，和提交一样；提交或估价项没给分辨率时按 480p（主人 12-07），模型列表里出视频模型的 `yuan_per_unit` 是 480p 的每秒价；它的 `price.by_resolution` 按分辨率列出剧变定了价的每秒元数，比如 `{"480p": 0.3, "720p": 0.62}`，剧变没定价的模型是 `{}`；出视频失败时的 `alternatives` 也带这个字段，`basis` 那句话照旧），出片后按供应商回报的 token 结算。提交时用请求体的 `generate_audio` 要声音或静音，分辨率、时长、比例写在提示词末尾。视频估价（`POST /api/muse/gen/video/quote`，以及 `video/estimate` 的每一项和合计）还带 `cap_fen` 和 `cap_yuan`，是这条片最多能扣到的钱，给批准卡显示：实测过出片的模型和分辨率（Seedance 2.0、2.5、2.5-flash 的 480p）就是估价，其他是估价加 `MUSE_GEN_VIDEO_CAP_MARGIN_PERCENT`（整数百分比 0–100，默认 10）。视频的账本扣费带上剧变给这次提交的请求编号（`upstream_request_id`），以后可以按编号对账；但和聊天、出图不同，它不按剧变调用日志结算，因为还不知道剧变怎样记视频任务。算不出的价格是 `null`，不记 0。剧变钥匙用模型目录里 `jubian` 供应商的凭据（与联网搜索相同）；`MUSE_GEN_JUBIAN_BASE_URL` 可替换 `https://gw.jubianai.net`。`MUSE_GEN_DB` 默认是账号文件旁的 `generations/generations.sqlite`（目录 0700，文件 0600，WAL；管理台按 `updated_at` 只读复制）。可为空的 `cost_micros` 列在启动时原地加上，不提高库版本（`user_version` 仍是 2），所以旧网关照样能打开这个文件，写入时只写它点名的列，它自己写的行 `cost_micros` 为空。`MUSE_GEN_MODELS_FILE` 替换内置模型表（出图的默认顺序 `chain`、出视频模型、画质提升分辨率；表里旧有的 `cooldownMinutes` 和 `moveOn` 不再起作用），`MUSE_GEN_THUMBS=off` 时回原文件而不是 TOS 缩略图。对象存储读镜流的 `FW_TOS_ACCESS_KEY_ID`、`FW_TOS_ACCESS_KEY_SECRET`、`FW_TOS_BUCKET`、`FW_TOS_REGION`、`FW_TOS_ENDPOINT` 和 `FW_TOS_PUBLIC_ENDPOINT`；MediaKit 读 `FW_MEDIAKIT_API_KEY`、`FW_MEDIAKIT_RESOLUTION`、`FW_MEDIAKIT_SCENE` 和 `FW_MEDIAKIT_BASE_URL`。缺哪一部分，对应接口回 503 `gen_not_configured`；生成部分启动失败时，网关其余部分照常运行。

MediaKit 使用持久队列。在途上限计入正在提交和火山已接收的任务。`MUSE_GEN_MEDIAKIT_TOTAL` 默认 20，`MUSE_GEN_MEDIAKIT_ERASE` 和 `MUSE_GEN_MEDIAKIT_UPSCALE` 默认取总上限。`MUSE_GEN_MEDIAKIT_PER_ACCOUNT` 限制每个 Muse 账号在两个工具合计可用的名额，默认 3。四项均填 1 至 500 的整数，实际配置按火山账号获批的配额设置。遇到火山明确返回 429，任务退回队列，从 30 秒开始逐次翻倍退避（最长十分钟），用同一请求凭证重交；每次提交都重新签发有效期六小时的原片链接。尚未发给火山的任务排队满八小时后结束并退还冻结额度；火山接单后另有八小时可查询，查询临时失败后退避，三次 404 之间未确认仍在排队或运行时标为结果不确定。交付成片前，网关用 `MUSE_GEN_FFPROBE`（默认 PATH 里的 `ffprobe`）核对原片与成片的视频流：去字幕时长容差 100 毫秒，转高清 50 毫秒，两项的帧数容差均为一帧。最多同时核对两条任务，每次读取使用私有临时文件。视频流无法读取或核对不符时，返回 `media_verification_failed`，成片引用留空，退还用户冻结额度。火山账单仍可能产生费用。

`GET /api/muse/gen/media-capacity` 向已登录用户返回 `sampled_at` 时刻的 MediaKit 容量：`limit`、`occupied`（本地为提交中及已接单任务预留的名额）、`confirmed`（已接单且最近一次供应商观测仍支持占用的任务数）、`available`、`waiting` 和 `own_waiting`。`state` 为 `available`、`full`，或本地预留已占满但无法确认全部名额状态时的 `unconfirmed`。`POST /api/muse/gen/{erase|upscale}?capacity=offer` 在确认共享满额时于建任务和冻结额度前回 409 `mediakit_shared_capacity`，带同源 `media_capacity`，以及 `media_options` 中的 Muse 报价和对应剧变操作。剧变需要匹配的原任务及项目权限。剧变报价在从剧变取得之前为 null。省略查询参数可在 Muse 排队。相同请求已有 Muse 任务时优先返回原回执。MediaKit 回执带共享容量和 `media_queue`。MediaKit 任务读取带同源 `media_queue`，包含 `provider_accepted`（接单状态未知时为 null），当前在队列时另带 `earlier_waiting`，表示排在它前面仍在等待的件数，不能预测何时开工。任务和成片签名链接的权限沿用现有校验。

管理台写停用名单 `MUSE_QUOTA_BLOCKED_FILE`（默认 `/var/lib/muse-console/quota/blocked.json`）和查看名单 `MUSE_GEN_VIEWERS_FILE`（默认 `/var/lib/muse-console/access/viewers.json`）；网关按修改时间检查：停用名单最多每 30 秒一次，查看名单最多每秒一次。停用名单坏了保留上一份好的；超过十分钟没更新，在 `MUSE_QUOTA_STALE_OPEN=on`（默认）时当作空名单，设为 `off` 时继续生效。名单里可选的 `quotas`（`{<账号>: {quota_fen, used_fen}}`，本期设了额度的每个人）供 `GET /api/muse/gen/quota`（每分钟 60 次）使用，回答已登录本人的 `{period, month, limit_fen, used_fen, left_fen, unpriced, enforced, blocked, reason?, as_of, stale}`：没设额度或没有名单时金额为 null，`left_fen` 最小为 0，`used_fen` 比最新的任务晚一个管理台复制周期。`unpriced` 是没定价的调用次数，`used_fen` 不含它们；当前名单带 `quotas` 时 `enforced` 为 true，管理台只在拦截开着时写 `quotas`。`quotas` 每项里不认识的键一律忽略。名单里有本人的金额时，生成提交的 402 `quota_exhausted` 也带上 `limit_fen` 和 `left_fen`。停用项的 `reason` 原样显示；可选的 `kind`（`unallocated` 或 `used_up`）和 `lead_name`（最多 40 字）以 `quota_kind`、`lead_name` 出现在这个 402 和额度接口里，两者的其他取值一律忽略。聊天从不查这份名单，改由额度账本限制（见「额度账本」）。供应商因为没钱拒绝（402 或额度不足的回答）时改回 503 `{error: {code: "upstream_unavailable"}}`，不说成个人额度。看别人的记录、任务和媒体要过查看名单（`all`，或 `sees[看的人]`）；名单缺失、损坏或超过一小时没更新时只认本人。

无效的生成秒数仍回 400 `invalid_request`，说明该模型完整的整数范围或明确可选秒数；单条报价与批量估价都在计价前说明同一限制。允许集合、缺省值和素材实际时长的计量保持原样。

进行中视频原单的读取可带可选字段 `submission: submitting|tracking`：网关正在提交、尚未记录服务方任务号，或已取号并在跟踪。这只表达网关已知的本地阶段，不证明服务方实际运行。字段不返回服务方任务号，不改变任务、费用或权限规则，非进行中视频不带此字段；旧客户端可忽略。

## 额度账本

每一笔花钱的调用都受同一本个人账限制（主人 12-01）：两个模型转发里的聊天，出图、出视频、画质提升、字幕擦除任务，转写和联网搜索。`MUSE_CREDIT_DB`（默认是账号文件旁的 `credit/credit.sqlite`，目录 0700，文件 0600，WAL；设为空则关闭账本）记钱包（`company`、`d:<飞书部门>`、`g:<组长>`、`p:<账号>`）、划拨和每次调用一笔扣费，单位是百万分之一元。只有网关进程会升级账本结构、跑一次性补写，每项补写在 `meta` 表里记一个标记；其他加载 `credit-store.mjs` 的进程（例如注册送额度进程）打开账本时什么都不写，账本版本比代码旧就拒绝打开。每次写入最多等五秒，等别的连接放开写锁。开关文件 `MUSE_CREDIT_MODE_FILE`（默认 `credit/mode.json`，内容 `{"mode":"off"|"record"|"enforce"}`，最多每 30 秒重读一次；文件不存在就是 `off`）不用重启就能切换：`record` 只记不拦，`enforce` 还会拦。

付钱的永远是会话所属的账号；`x-muse-bot-id`、`x-muse-bot-name`（百分号编码）、`x-muse-session`、`x-muse-batch` 和 `x-muse-project` 只给报表打标签。聊天请求在任何模型看到之前，先占住它估计要花的钱，剩的钱要大于 0。估法：输入按字节数 ÷ 3 算 token，加上输出上限（`max_tokens`，没给就是 8192），按所请求模型的价格算；同一段对话（按 `x-muse-session`，没有就按同账号同模型）上一次调用的输入有多大比例命中了供应商的缓存，这次就把同样比例的输入按缓存价算；最多占 `chatHoldCapYuan`（默认 2 元），也不超过这个人剩下的钱（不会占成负数，所以占用不会把显示的余额压到 0 以下）。实际花得比占的多，结算时照实扣；主人的模型链换到下一个模型时重新估占用；请求结束后按实测用量、以实际回答的模型价格扣，回答了但没有用量的按输入估算扣，没有任何供应商回答的整笔退回。模型链跳过的尝试，如果供应商报了用量（比如空回答），单独记一笔（键 `chat:<id>:f<n>`），按实际发给供应商的模型计价，最终请求退回时也单独结算。出图、出视频等任务在任务行建立之前、中间不等待，整笔占住报价（同一个 `request_id` 只占一次），结束时按实际花费结算，没花钱或被取消就退回，结果不明（`uncertain`）时继续占着。转写和搜索在开始前检查，没钱了就拦；转写完成后按核实过的时长和服务扣（每小时：`flash` 4.5 元、`standard-v1` 2.3 元、`standard-v2` 0.8 元），搜索按来源扣（`deepseek` 每次 0.005 元，其余未定价、记 0）；`MUSE_CREDIT_PRICES_FILE` 可替换这些默认价。拦截回 402 `quota_exhausted`，发生在调用任何供应商之前，带一句说清找谁加钱的中文 `reason`、`quota_kind`（`unallocated`、`used_up`、`not_enough`）、`left_fen`，知道时还带 `need_fen` 和 `lead_name`；聊天把这些放在 OpenAI 格式的 `error` 对象里，模型链遇到它不会往下换。聊天请求没有结束的占用，30 分钟后退回。供应商回了错误状态码，或者报了上游错误且没有任何输出的聊天请求，整笔退回，不收钱。每一笔扣费都带价格依据：进行中是 `hold`，`list`（剧变公式）、`ratio`（剧变只有倍率）、`learned`（剧变价目里只有倍率的模型，按网关从剧变实扣学到的价格算）、`supplier`（剧变调用记录里实际扣的金额）、`configured` 或 `estimate`（`MUSE_CREDIT_PRICES_FILE` 里的 `chatPerMillion: {模型: {input, cached, output, estimate?}}`，单位元/百万 token，用来代替剧变的价目），`quote`、`unpriced`、`released`，以前的空值记为 `unrecorded`。剧变对有些模型（Gemini 那几个）在价目里只给默认倍率 37.5，实际扣钱却按它自己上游的真实成本，低 50 到 700 倍。这样的模型按网关学到的价格记：取 7 天内按剧变实扣结算过的、这个模型最近 200 笔调用（至少要 20 笔），分别拟合出未命中缓存的输入、命中缓存的输入和输出每百万 token 的价格；拟合一次后去掉最不合的一成，再拟合一次；网关启动时，从账本里最近一天这样结算过的调用学起。学到的价格不超过倍率价。不到 20 笔时按倍率价算，但每百万 token 最多 `chatRatioCapPerMillion` 元（默认 5）。两个上限都在 `MUSE_CREDIT_PRICES_FILE` 里改。按剧变价目算的扣费在 `price_version` 里记价目表的 `pricing_version`；按实测每张价算的出图记 `measured <分> fen/image`，转高清、擦字幕记 `volc-mediakit upscale|erase <元> yuan/min`。生成任务冻结时记报价用的版本，结算时只有重新算了价才换成新的版本，所以按报价结算的扣费留着报价的版本；r54 以前的扣费没有这一项。`MUSE_CREDIT_CORRECTIONS_FILE` 列出更正批次 `[{id, rule, before, reason, dryRun?}]`，启动后每批只执行一次：试跑只在日志里写每个账号的笔数和金额；正式执行给每一笔扣费追加一条更正（原扣费记录不改），改动这个人的已花金额，可以从 `GET /api/muse/credit/corrections?who=` 读到。规则 `chat-zero-output` 退回 `before` 前无输出记录的估算聊天费，每笔退款在写事务内核对该扣费先前已退的金额。`GET /api/muse/credit/summary` 把每条更正在发生账期计入一次，所有分组沿用原扣费标签，不设行数上限。按账号、类别或天汇总时，整天的部分读账本的 `charge_days` 表；按模型或 Bot 汇总时读 `charge_labels` 表（按人、天、模型和 Bot）。两张表都在每次写扣费时由触发器同步更新，只扫首尾不满一天的那部分扣费。按组或部门汇总时扫窗口内的扣费。网关第一次打开缺其中一张表的账本时，在一个写事务里从全部扣费建一次（`meta` 里记 `charge_days_build` 或 `charge_labels_build`，删掉哪条，下次启动时重建哪张表；在 12-10 的 257 万条扣费账本副本上，建 `charge_labels` 约 4 秒）。扣费明细翻页时，将返回的 `next` 和 `next_key` 作为下次请求的 `before` 和 `before_key`。

`MUSE_CREDIT_SUPPLIER_LOG`（`<路由>/<模型>`，默认不设）让聊天和出图按剧变实际扣的钱扣（主人 12-04），不拿价目表兜底。网关读剧变的调用记录（用这个路由的地址和 key 读 `/api/log/token`，只给最新 1000 条，不能翻页，也不能按时间查）。剧变每个地址 20 分钟大约只让读 20 次，所以网关在任意 `MUSE_CREDIT_SUPPLIER_LOG_WINDOW_MS`（默认 1200000，60000–86400000）内最多读 `MUSE_CREDIT_SUPPLIER_LOG_READS` 次（默认 16，1–1000），两次之间至少隔平均间隔，让额度够用一整个窗口；上一次读到的记录覆盖了多长时间，过了其中 60% 就再读一次，但两次之间最长不超过 `MUSE_CREDIT_SUPPLIER_LOG_MS`（默认 90000，5000–600000），读取次数少到做不到这一点时网关拒绝启动。最新 1000 条覆盖的时间短于平均间隔时，怎么排都会漏读。网关把每条扣费记录的 `quota` 按每元 `MUSE_CREDIT_SUPPLIER_QUOTA_PER_YUAN`（默认 500000）换算成钱，向上取整到百万分之一元。异步任务（Seedance 视频）在调用记录里有两条，带同一个任务编号：提交时按 1080p、729000 token 预扣一笔（12-05 Seedance 2.0 是 37.179 元），记在提交的请求编号下；任务结束时再记一笔结算，用新的请求编号，12-05 看到的是退款（type 6），它的 `actual_quota` 是这个任务实际扣的全部金额。网关从不把预扣当成扣费：它按任务编号记下预扣的请求编号，把结算的金额记到这个编号下，所以退款抵掉了预扣；没读到预扣的结算（预扣在两次读之间掉出了最新 1000 条，或在这次启动之前）直接丢掉。带剧变请求编号（`X-Oneapi-Request-Id`）的聊天或出图扣费先按价目表或报价记成 `estimated`（待对账），等它的记录到了，再按剧变的金额记成 `exact`，价格依据记为 `supplier`；剧变之后对账改了金额的，差额记一条更正。过了 `MUSE_CREDIT_SUPPLIER_UNMATCHED_MS`（默认 600000，60000–86400000）还没等到记录的扣费仍是 `estimated`，日志里写一行 `supplier_charge_unmatched`，按模型和价格依据记笔数和金额；这些调用算多少钱由主人定。出图改等 `MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS`（默认 3600000，60000–86400000；主人，12-07），因为剧变有些出图先记 ¥0，几分钟后才在同一条上补金额：¥0 不结算出图（任务记录保留报价估算，第一次见到 ¥0 时日志记一行 `剧变 logged image call <编号> at ¥0; waiting up to <n> minutes for its amount`）；第一次见到大于 ¥0 的金额就按剧变实扣结算；等满仍没有，就按出图时任务记下的估价结算成 `exact`（有回报 token 的按 token 价，没有的按报价），任务记录的 basis 末尾写「剧变一直没回实扣，按出图时的估价结算」，日志记 `剧变 logged image call <编号> at ¥0 for <n> minutes; charged its quote of <微元> micro-yuan (<模型>)`（根本没有记录时写 `did not log image call <编号>`）；之后再来的金额不再改动。还设着已停用的 `MUSE_CREDIT_SUPPLIER_FALLBACK_MS` 时网关拒绝启动。网关启动后、第一次读之前，把账本里带剧变请求编号、仍是 `estimated`、在最近 `MUSE_CREDIT_SUPPLIER_UNMATCHED_MS`（出图是 `MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS`）内结算的扣费重新放回等待名单，所以只要重启时间短于最新 1000 条覆盖的时间，就不会漏对。调用记录读不到时只报一次，直到恢复；收到 429 后网关在 `Retry-After` 到期前不再读（最长一小时）。前后两次读到的记录没有一个相同的请求编号，说明中间有记录掉出了最新 1000 条：这些调用仍是 `estimated`，按没对上的报出来，日志只报一次，直到前后两次读到的记录又重叠为止。出图任务的记录跟着它的 `gen:` 扣费走：剧变的金额结算或更正这笔扣费后，任务把这个金额记进 `cost_micros`，把它向上取整到分的数记进 `cost_fen`（0.0841 元记 9 分），`cost_state` 记为 `exact`，费用依据末尾写上这个金额，例如「按剧变实际扣费 ¥0.0841 结算」（之后更正时换掉这一段）。读任务时多出 `cost.micros`；`cost.fen` 和 `cost.yuan`（两位小数）给的是取整到分的数。任务记录在另一个文件里，在账本之后写：记录写不进去时，任务保留原来的费用，账本仍按剧变的金额，第一次写不进去时日志记一行。网关等生成服务打开以后才开始读调用记录。Seedance 视频、剧变搜索、转写、MediaKit 和 DeepSeek 官方搜索仍按价目表扣。

**主人的剧变访问令牌**（连接器 `jubian-billing`，主人 12-04）：设了 `MUSE_CREDIT_SUPPLIER_LOG`、`MUSE_OWNER_ACCOUNT_ID` 指向主人、并有连接器钥匙时，主人可以把剧变的系统访问令牌连同剧变用户 ID 存进网关（`PUT /api/muse/connectors/jubian-billing/token` 带 `{token, user}`，或用管理台「连接器」页）。保存时先用 `GET /api/user/self`（请求头 `Authorization` 和 `New-Api-User`）试一次，剧变答的必须是这个用户 ID，然后把令牌和用户 ID 一起封存。其他人访问它一律得到 404，列表里也看不到。存着的令牌不是 `expired` 时，网关改从主人的个人日志（`/api/log/self`，扣费记录，每页 100 条）读剧变的扣费，不再读 key 的调用记录；启动时和之后每分钟选一次，先停一个再开另一个。按时间往前读：从上一段读完的终点往前 `MUSE_CREDIT_SUPPLIER_SELF_OVERLAP_MS`（默认 120000，0–3600000）开始，但不早于它和 `MUSE_CREDIT_SUPPLIER_UNMATCHED_MS` 中较长的那个之前，读到现在前两秒，一页一页读到某页不满为止。剧变给每条记录记的是写入的时间，所以已经过去的时间段不会再多出记录，页也不会变。页数用完时（任意一分钟最多 `MUSE_CREDIT_SUPPLIER_SELF_PAGES_PER_MINUTE` 页，默认 40，1–600；一次最多 `MUSE_CREDIT_SUPPLIER_SELF_MAX_PAGES` 页，默认 40，1–1000），一秒后从下一页接着读这一段，不再从第 1 页重来。一段读完以后，再按模型（`model_name`）窄窄地查几次，每次最多读 `MUSE_CREDIT_SUPPLIER_SELF_LOOKUP_PAGES` 页（默认 10，0–600）。先查有出图在等金额的模型：从最早那张等待中的出图扣费前五分钟查到现在。剧变有些出图先记 0，过几分钟才在同一条记录上补上金额，12-05 是 1.5–7 分钟。然后每次轮流查下面补对的三段。查的时候用剧变记账用的模型名，这个名字是从对上过扣费的记录里学来的（`glm-5.3-flash-260828` 在剧变那边叫 `ZHIPU/GLM-5.3-Flash`）；还没学到时，用网关自己的名字。每 `MUSE_CREDIT_SUPPLIER_SELF_MS`（默认 60000，10000–600000）读一次。一次读取五分钟还没完，就放弃这次，这一段从头再读，读取照常往下排；清点出错也不会停掉读取。连续五分钟没读完一段时，日志写一行 `no complete read of 剧变's personal log for <n> minutes`，之后读完一段时再写一行 `剧变 personal log reads complete again`。读到的记录和调用记录一样结算扣费。**补对**（主人 12-08：只从 r59 上线往后补）：每 `MUSE_CREDIT_SUPPLIER_CATCHUP_EVERY_MS`（默认 1800000，60000–86400000）挑一次要补对的聊天扣费，条件是：最近 `MUSE_CREDIT_SUPPLIER_CATCHUP_MS`（默认 172800000，即两天；0–604800000，0 表示不补）内写的，不早于账本里的 `supplier_catchup_from` 标记（带补对功能的网关第一次启动时记下），已经等了超过 `MUSE_CREDIT_SUPPLIER_UNMATCHED_MS`，仍是带剧变请求编号的 `estimated`，价格依据也不是 `list`（`list` 和剧变实扣差不多）。从中取金额最大的 200 笔，重新等剧变的金额：每笔从它开始的时刻查到它结算后一分钟。日志记一行 `catch-up: <n> charges written since <time> still wait for 剧变's amount; looking them up in <m> windows`。重启时只把最近 `MUSE_CREDIT_SUPPLIER_UNMATCHED_MS` 内结算的扣费重新放回等待名单（出图是 `MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS`），更早的交给补对去查。剧变对它要和上游对账的聊天调用（Gemini 那几个），先记 ¥0，过后才在同一条记录上补上金额（12-08：18:05 记 ¥0，对账后是 ¥0.79）。所以价格依据不是 `list` 的扣费遇到 ¥0 的记录不结算，最多等 `MUSE_CREDIT_SUPPLIER_IMAGE_WAIT_MS`，像等金额的出图一样按模型去查；等满还是 ¥0 的，仍留在 `estimated`，日志记 `supplier_charge_zero_unfilled`。按 `list` 计价的调用记 ¥0 就扣 ¥0。任务的预扣在这里也跳过，但任务的结算是退款，不是扣费记录，所以个人日志结算不了任务。收到 429 等 `Retry-After`；收到 401 或 403 就把令牌标成 `expired`，原因「剧变说访问令牌或用户 ID 不对」，网关改回读 key 的调用记录，直到主人重新保存令牌。每次完整读取在 `connector_calls` 里记一行 `jubian-billing/log`（页数、条数、字节、耗时）。

**按逐笔实收重算过去的扣费**（`supplier-reprice.mjs`，单独的命令，用网关用户和网关的环境变量运行）：`list --origin <剧变 https 地址> --from <ISO 时间> --to <ISO 时间> --out <绝对路径> [--models a,b] [--pages-per-minute N]` 只读账本，用存着的访问令牌从最早的时间段往后读主人的个人日志（默认每分钟 30 页）。它写一个 0600 的 TSV：时间范围内创建、带剧变请求编号、没按剧变金额结算的每笔聊天或出图扣费一行，列为 `key, account, kind, model, created_at`（北京时间）、`basis, recorded_micros, corrected_micros, jubian_micros, diff_micros, request_id`；剧变日志里没有的扣费金额留空。它打印时间范围内有多少笔没有请求编号，以及按人、按模型的合计。`write --list <文件> --id <更正编号> --backup <绝对路径>` 先用 `VACUUM INTO` 复制账本（0600，用 `quick_check` 检查），再把每个差额按这个编号记成一条更正，原因「按剧变逐笔实收重算 <编号>」；列表做出来之后金额或更正变过的扣费跳过并计数，再跑一遍不会重复记。`undo` 用同样的参数记 `<编号>-undo` 更正，正好撤回 `<编号>` 记过的，原因「撤回按剧变逐笔实收的重算 <编号>」。两个命令都可以带 `--reason <文字>`（1–200 个字符，不能有控制字符），用于不是按剧变逐笔金额来的更正，比如主人同意的补收；这一次记的每条更正都写这段文字，打印的汇总里也带上它。整个过程不打印也不写出令牌。

钱只能经 `POST /api/muse/credit/transfer` `{request_id, from, to, fen, reason?, via}` 移动（每分钟 60 次；同一个 `request_id` 只给一次）：主人和管理员能动任何钱，包括给自己；管理台钱款名单文件 `MUSE_MONEY_TREE_FILE`（`{version:1, generated_at, groups:{组长:[账号]}, departments:{编号:{heads:[账号]}}, names?}`，超过一小时不用）里的部门负责人，能把部门的钱分给本部门的组和人，也能收回；组长能把组里的钱分给组员，也能收回。从公司给某人或某组的钱，记账时经过收钱一方所在的部门：在他所在部门或其上级里、城市（根以下第一级）以下，离他最近、名字以「部」结尾的飞书部门；没有的话，取城市下面的第一级；同名的部门后面加上级名称最后一个「-」后的部分，比如「AIGC制作部（国内）」。按旧规矩记下的扣费，在第一次组织同步之后统一改成今天的部门标签，只改一次；划拨记录保持原样。在 `MUSE_CREDIT_OPENING_BEFORE`（ISO 时间）之前建的账号，一次性开户 5000 元：在第一次花钱的调用时，或在启动后 2 分钟和 10 分钟的批量里；之后新建的账号不会自动拿到。`GET /api/muse/credit/{me,summary,charges,wallets,transfers,notices}` 按看的人能看到的范围读钱（单位分）：主人和管理员看全部，部门负责人看本部门，组长看本组，其他人只看自己。用到 80%、95% 和 100% 时（主人另外在 50% 和「照最近三天的花法三天内会用完」时）发提醒，用登录用的飞书应用私信本人，80% 起也发给他的组长；服务账号（`svc-…`，比如 `svc-kb-embedding`）的提醒改发给主人，开头写「服务账号 <编号>」。发送失败记日志，提醒留在账本里。

`GET /api/muse/credit/recipients` 返回调用者可见的启用账号、对应的账本余额及调用者有权使用的资金来源。账号和资金来源可以在钱包建立前出现。每条记录包含账号 ID、登录名、姓名、部门 ID、可用时的部门显示名和组长账号 ID。已核对的个人发放可传 `expected_dept`，值为部门 ID，无部门时传 `null`。新转账写入前，网关检查收款账号仍在启用且部门匹配。已入账的请求只向仍有权限的原操作者按原参数返回原回执，换部门后也不重复发放；改过参数的同号请求会被拒绝。既有转账客户端可省略此字段。

<a id="spend-audit"></a>
## 花钱核对

`spend-audit.mjs`（独立的命令；[`muse-spend-audit.timer`](../../deploy/gateway/README.zh.md#spend-audit) 每天上海时间 04:30 跑）核一个上海日（`--day YYYY-MM-DD`，默认昨天）里每一笔花钱的决定有没有明说的确认。它只核、只报：不改账、不退款、不拦；「可疑」的意思是没找到确认，不代表花错了。它用 `VACUUM INTO` 把 `--ledger` 和 `--gen` 复制到 `--tmp`（默认 `/var/tmp`）下的私有目录，每份副本先过 `quick_check`，核完删掉整个目录。出图、出视频、转高清、擦字幕、转写和额度转账逐笔核。按下面的顺序，命中第一条就算有确认：主人在花钱卡上确认过（生成任务的 `carded`）；会话里最后一句话之后有批准；扣费前人说的最后一句里有明说的词（确认、提交、生成、出图等）；别的智能体、团队协调或定时任务派的活；管理员在管理台的转账。开户额度列为「自动发放」。只有含糊词（可以的、好、嗯、ok 等）的话算「含糊」，不算确认。没有会话标签的扣费（现在所有转写都是）和会话不在 `--sessions` 日志里的扣费（桌面的）算「对不上」。会话文件夹以会话 id 命名，所以用文件夹名的 SHA-256 对扣费的 `session_key`，只打开逐笔核对点到的那些日志；日志头里写的是别的 id 的不算。为了检验这种找法，报告的「说明」里列出当天带会话标签的聊天和搜索有几成在服务器上找得到，按 Bot 分。聊天和联网搜索只列总额，以及单笔超过 ¥5 的调用和一天超过 ¥100 的 Bot；没有 Bot 标签的调用另算一个总数，不算异常。剧变对账以外的更正连同原因列出。`<日期>.md` 和 `<日期>.json`（0600）写进 `--out`，再打一行 `[spend-audit]`，写四堆的笔数和金额，以及前几笔可疑。报告用 `--accounts` 里的飞书名字称呼人，手机号和身份证号打码，从不引用任何人写的原文，只写命中的词。退出码 0 表示报告写好了，1 表示失败。

## 视频项目

`/api/muse/video-projects/*` 存视频工作台的文字记录（主人 12-01）：项目、集、按顺序的镜头，以及片子。一条片子是盖住一个或几个相邻镜头的一段生成视频，带着它的溯源：入口（`ours` 或 `jubian`）、谁让出的、怎么出的、发出去的提示词和它的 SHA-256、模型和参数、用到的资产版本和对应的剧变资产编号、报价、花费、任务号，以及当时在剪辑卡里引用的那段和写的意见。视频留在 TOS（`muse-gen/out/…`）或剧变项目里，记录只存存储位置和剧变任务号。`MUSE_VIDEO_PROJECTS_DB`（默认在账号文件旁边的 `video-projects/video-projects.sqlite`，目录 0700、文件 0600、WAL；设成空就关掉）存这些记录；库打不开时，这些地址回 503 `video_projects_not_configured`。生成服务商不可用时，仍可通过这个库创建和列出项目。看一个项目要是它的主人、成员，或者查看名单允许；改要是主人或成员；删只能主人。写请求要公开 Origin，每个账号每分钟最多 600 次，要带上读到的 `rev`（过时的回 409 `stale`，附上现在的样子），不认识的字段一律拒绝。项目带 `episode_count`，计划的集数（1–2000；没设是 null，写 null 就清掉）。`defaults`（`model`、`resolution`、`ratio`、整数秒的 `seconds`、`audio`）必须是出视频服务的视频模型表给得出的值（主人 12-11）：写了 `model` 就按这个模型的时长、清晰度和比例查，没写就按所有视频模型都给得出的查。不合的回 400 `invalid`，带 `field` 和 `allowed`，不存也不改。模型表的时长只查是不是 1–60 的整数秒，所以 `MUSE_GEN_MODELS_FILE` 里低于 4 秒的时长不会被拒。没有出视频服务时，`defaults` 只做一般检查。

地址：`GET|POST projects`（列表给调用方能看的最新项目：自己的、把他写成成员的、以及看人名单允许他看的主人的；先筛再按 `limit` 截，默认 500）、`GET|PATCH|DELETE projects/{id}`、`POST episodes`、`GET|PATCH|DELETE episodes/{id}`（回这一集按顺序的镜头，每个带它选中的片子和最新的片子）、`POST shots`（`after` 决定插在哪）、`PATCH|DELETE shots/{id}`、`POST shots/{id}/choose {clip_id}`、`GET clips?shot=|episode=|project=`、`GET clips/{id}`，`POST clips` 和 `PATCH clips/{id}` 只给剧变入口的片子用，以及 `GET clips/{id}/media`（我们的片子给它自己任务产出的一小时签名链接，只有有权看项目的人能拿到，且已完成的视频任务须属于片子记录里的账号并登记了该存储位置；剧变的片子给任务号，由调用方去剧变要新地址）。我们的片子只记存储位置，由出视频服务写；剧变的片子只记剧变任务号。发到 `/api/muse/gen/video` 的出视频请求可以带 `clip: {project_id, episode_id, shot_ids, replaces?, ask?, assets?, via?}`（`via` 是 `muse`（默认）或 `console`，记成这次是从哪里出的）：先校验位置并写入片子记录（同一集里相邻的镜头，而且调用方能改这个项目），再冻结额度。只有记录和冻结都完成才会派单。派单前写入失败时，任务记为 `failed`，花费为零，账本确认额度已退回后返回 500 `clip_not_recorded`。网关启动时会退回因中途停止而遗留的冻结。已受理的片子跟着任务变成 `running`，最后是 `done`（带花费和存储位置）、`failed`（带原因）或 `uncertain`。变成 `done` 的片子会成为它盖住的每个镜头选中的片子；片子从不删除，重新生成的那条记着它 `replaces` 了哪一条。带不带 `clip` 不让一次重发变成另一个请求。片子用到的资产可以带 `jubian_asset_id`、`hs_asset_id`（剧变分镜卡素材里存的素材库编号）和 `material_id`；没写资产的片子取它盖住的镜头所用的资产版本。网关每 5 分钟按 `seen_at` 和任务号分批读取剧变副本（`video-projects-jubian.mjs`，无需调用供应商，首次读取在启动一个间隔后）。只有副本显示成片记录的账号能看到任务所属的剧变项目，才向前同步成片状态。成片尚无费用分类时，副本中的任务金额 `realCost` 以分保存为剧变记录，费用状态留空。任务尚无对应成片，且视频项目绑定了同一个 `jubian_script_id`、该项目的所有者在副本可见名单中、任务在视频项目创建时或之后开始并已满 10 分钟，网关才在项目所有者名下记一条未对上镜头的成片（`via: jubian_web`）。同一个任务只记一次，副本知道剧变集数时归入同一集。剧变副本里有现成地址时，`GET clips/{id}/media` 回这个地址和任务号。`GET projects/{id}` 里每一集带 `updated_at`，页面可以轮询项目，只重读变了的那几集。

片段的资产条目可以在解析后的 `version` 和 `kind` 之外带 `snapshot: {id, account, ref}`，记录原资产卡身份和精确图片引用；引用为 null 表示这项资产未使用图片。生成网关只接受本次请求已获授权的图片引用作为快照。快照身份不授予权限：历史预览仍为当前查看者签发原引用的链接。任务收尾、查回原请求和重启恢复均保留这些依据。旧条目没有快照时保留原版本编号，历史图片仍待核实；管理台不使用当前资产卡或另一账号的同名资产补图。

`GET /api/muse/video-projects/episodes/{id}/shots` 按顺序返回最多 8 镜和 `next_cursor`，权限与整集读取相同。集改动后，旧游标会返回 `stale`，读取方从第一页重新读取。分页不带片子的媒体数据。新片子登记时保存原镜头时长，分页摘要有记录时通过 `shot_seconds` 返回。片子列表和详情在有记录时也返回 `shot_seconds`，切换版本后仍能读取旧片的分段时长。没有这项数据的旧记录保持原样。

项目里还存它的资产（主人 12-11：一个资产现在用哪一版，以网关为准）：人物、场景、道具和海报，同一个项目里没删的资产按 `category` 和 `name` 不重复，各带当前的 `prompt`、`ratio`、`model`、`base`（同一个人的主造型，是项目里的另一个资产）和 `allow_text`。每一版是一张图，按资产从 1 往上编号，记着它的入口（出的图是 `muse` 或 `console`，还有 `upload`、`import`）、账号、出图任务、图（`go_…` 是我们出的图，`kb:` 是私有存放的上传）、模型、发出去的提示词和它的 SHA-256、参考图、报价、花费和原因；版本从不删除。地址：`GET|POST projects/{id}/assets`（建的资产和一个没删的资产同类同名时，回那个资产并带 `existed: true`，什么都不改，所以重试是安全的）、`GET|PATCH|DELETE assets/{id}`（只能改提示词、比例、模型、主造型和 allow_text；删是软删除，名字空出来，以它为主造型的资产清掉主造型）、`POST assets/{id}/choose {n, rev}`（只能选 `done` 的版）、`POST assets/{id}/versions/upload`（请求体就是图，最多 20 MiB，由下面的素材路由私有存放，算进它们每天的上限；415 `not_image`、429 `daily_limit`）、`POST assets/{id}/versions/import {n, ref, at?, model?, prompt?, files?, quote_fen?, cost_fen?}`（只收调用方自己出图任务出好的图；版本号空着就沿用 Muse 卡片上的，不然回 409 `version_taken`）和 `GET assets/{id}/versions/{n}/media`（给能看项目的人一小时的签名链接）。发到 `/api/muse/gen/image` 的出图请求可以带 `asset: {asset_id, via?}`，这时 `count` 要是 1（`via` 是 `muse`（默认）或 `console`，记成这一版的入口）：先校验并把这一版记成 `making`，再冻结额度；回执（包括重发拿到的）带 `asset: {asset_id, n}`。额度冻结被拒时，这一版和任务一起删掉；写入失败回 500 `asset_not_recorded`，不派单、不扣钱。这一版跟着任务变成 `done`（带图和花费）、`failed`（带原因）或 `uncertain`，网关启动时把没收尾的版本对齐到任务。资产还没有在用的版时，第一版出好（`done`）的就成为 `picked`；之后只有 `choose` 能换。没有出图服务时，上传、导入和链接都回 503 `storage_unavailable`；素材路由没开时上传也是。

队列恢复分别对图片池和视频／转高清／去字幕共用池执行 `queueTotal`，再对两池合计执行 `queuePerAccount`。按已记录的顺序保留最早且符合限制的未发送任务；时间戳相同时保留入库顺序。仅超出这些准入限制的任务按零费用失败并释放冻结。原请求编号仍只读回该终态回执，不重新入队或再冻结费用。恢复不会补回旧失败记录中已移除的提示词。

所有带供应商任务号的运行中任务都会恢复查询，包括高于当前新单准入门槛的已受理存量。它们共用现有定时轮询和在途查询预算。每项派查后让出排列位置，同时保留原到期时间、失败退避和 busy 状态，使反复到期的队首不饿死排尾。挂起查询继续占用查询槽位，直到结果返回或现有传输取消它。原任务号与未决预占保持不变；恢复不会重新提交供应商任务，也不虚构结果或退款。

轮询同一任务时，如果供应商三次返回 `not_found`（404），期间未确认该任务仍在排队或运行，网关会停止查询，标为结果待确认（`uncertain`）并保留预占。确认原任务仍在排队（`queued`）或运行（`running`）时，网关清零该任务的计数。未知状态、任务号不符或 429 等查询错误都不改变计数。计数只保存在内存中。

恢复生成任务之前，网关会核对冻结记录对应任务的最终状态，确认付款人、请求编号和操作类别一致。零费用失败和取消会退回冻结，其余最终任务按记录费用结算，未定价结果保持未定价。缺少任务或仍在排队、运行、结果不明时保留冻结。账本恢复失败时，生成服务保持不可用，待下次启动恢复成功。随后核对尚在排队、运行或结果不明的自有片子，要求它对应同一账号的视频任务。完成的片子恢复任务已登记的视频产出，只为尚未选片的镜头补上选片。片子写入失败会记日志，在有权读取原任务或原单回执时以及下次启动重试。读取只补写同一视频任务、同一账号已有的未结束片段，不发起任务、再次拷片、再次结算或改变任务记录。重复恢复保持已结算金额。

结果一直不明的任务保持冻结，直到有证据结清（`gen-hold-check.mjs`，主人 12-17）。网关每 10 分钟用剧变只读的任务状态接口查至多 10 个冻着的剧变视频，每单最多一小时查一次；没有任务号的，按提交请求号在剧变调用日志里预扣时记下的任务去查，两样都没有的不查。遇到 429 按 `Retry-After` 暂停。任务成功的，像正常完成的视频一样扣费：有回报用量按 token 计，否则按报价；任务失败且没有用量的退回冻结。其他回答、查不到、任务号对不上、超时、失败但记了用量的，都继续冻着。冻满 7 天停止自动查；MediaKit 的活和图片从不自动查。每次查和每次手工结清都记一行 `hold_checks`（问了什么、剧变怎么回的、时间、做了什么、谁做的）；结清的账本记账在 units 里写明这行（`hold_check`、`hold_check_by`），任务的 `cost_basis` 加一句话；剧变回了视频地址的原样写进去，并注明剧变的链接大约 24 小时内有效。任务仍是 `uncertain`：不取成片，片子只改费用。主人和管理员用 `GET /api/muse/credit/holds` 看冻着的额度（带最新证据和自动核对状态，以及最近 30 天凭证据结清的），用 `POST /api/muse/credit/holds/check` `{job}` 再查一次（每单每分钟一次），用 `POST /api/muse/credit/holds/resolve` `{job, action: charge|release, evidence_id}` 结清：`charge` 按报价扣；`evidence_id` 不是最新的回 409 `evidence_changed`；其他人一律 403。

<a id="connectors"></a>
## 知识库向量

公司知识库的按意思搜（主人 12-07）通过网关算向量，所以向量服务商的密钥只在网关里。`POST /api/internal/embed` 收 `{texts, purpose?}`（1 到 16 段，每段 1 到 6000 个字；`purpose` 是 `index` 或 `query`），答 `{model, dimensions, vectors, tokens}`；带 `tokens_estimated: true` 表示服务商对某一段没给出 token 数。每段是对服务商多模态向量接口的一次调用，同时最多两个。这条路径在登录检查之前回答，要在 `x-muse-embed-token` 里带共用的服务令牌：别的请求，不管来自哪个地址（nginx 把公网请求从 127.0.0.1 转进来），一律回 404；没有密钥文件和令牌文件，这条路由就不存在。只有设了 `MUSE_EMBED_KEY_FILE`（服务商密钥，一个值）和 `MUSE_EMBED_TOKEN_FILE`（共用令牌，32 个字符以上）才开，两个都要是私有的普通文件（`$CREDENTIALS_DIRECTORY` 下的 systemd 凭据可以显示组读权限，部署用 `LoadCredential=` 交给网关）；文件有问题就关掉这条路由，日志写明原因。可选：`MUSE_EMBED_MODEL`（默认 `doubao-embedding-vision-251215`）、`MUSE_EMBED_ENDPOINT`（https；默认火山方舟的多模态向量接口）、`MUSE_EMBED_DIMENSIONS`（64 到 4096；默认模型自己的 2048）和 `MUSE_EMBED_BILL_ACCOUNT`（默认 `svc-kb-embedding`，是一个服务账号，钱包由公司发额度）。每个请求把它的 token 记成一笔 `embedding`（单位是 token；默认模型每百万 token ¥0.7，别的模型不定价），记到这个服务账号，不记在搜索的人头上（账本在 `enforce` 模式下，账号没有额度时，请求在问服务商之前就回 402 `quota_exhausted`，管理台退回按字搜）；服务商调用失败时只记它已经答出的那几段，账本写入失败只记日志，不让请求失败。服务商回 429 就回 429，其他失败回 502 `provider_failed`，带它的状态码，不带服务商的文字。这条路由每分钟 3000 个请求。

## 知识库素材原件

管理台的资产库给收进来的每张图自己留一份（主人 12-08），存储密钥只在网关里。所有接口都在 `/api/internal/kb-assets/` 下，在登录检查之前回答，要在 `x-muse-kb-token` 里带共用的服务令牌；别的请求一律回 404。`POST copy` 收 `{source, picked_by, reason?, via?}`，`source` 是 `{"go":"go_…"}`（一件生成好的成品）或 `{"tos":"<桶>/<键>"}`（桶要在 `MUSE_KB_ASSETS_SOURCE_BUCKETS` 里，默认只有 `muse`）。`PUT upload?picked_by=…&reason=…&via=…` 的请求体就是图片本身。`picked_by` 是账号 id，`reason` 最多 500 个字，`via` 是 `web`、`muse` 或 `import`。两个接口都答 `{key, sha256, mime, width, height, bytes, existed, thumb_key}`：只收 20 MB 以内的 PNG、JPEG、WebP，按内容定名存成 `kb/assets/<sha256 前两位>/<sha256>.<扩展名>`，同一张图只存一份，另用 TOS 的图片处理做一张 480 像素宽的 WebP 缩略图（做不出来时 `thumb_key` 是 null）。`GET link?key=…&ttl=…` 答 `{url, expires_at}`；`POST links` 收 `{keys, ttl?}`（最多 120 个），答 `{links:{<键>:{url, expires_at}}}`，不是素材的键不在回答里；`ttl` 是 60 到 86400 秒，默认 3600，`expires_at` 是以秒计的时间戳。`GET log?limit=…&before=…` 答 `{items, next}`，新的在前。没有删除接口，也不往额度账本记钱。拒绝时回 `{error}`：400 `invalid_request` 或 `source_not_allowed`，410 `source_gone`，413 `too_large`，415 `not_image`，429 `daily_limit` 带 `retry_after`（到上海时间下一天的秒数），502 `source_unreachable` 或 `storage_unavailable`。

原件写入时对象权限设为私有，只能用签名链接读。如果桶策略放开了匿名读，它会盖过对象权限；这时把 `MUSE_KB_ASSETS_BUCKET` 指到一个私有桶。只有设了 `MUSE_KB_ASSETS_TOKEN_FILE`（32 个字符以上，私有的普通文件或 systemd 凭据）和 `FW_TOS_*` 存储配置，这些接口才开；配置有问题就关掉，日志写明原因。可选：`MUSE_KB_ASSETS_BUCKET`（原件写到哪个桶，默认就是存储桶）、`MUSE_KB_ASSETS_DAILY_FILES`（每个上海日最多新存几张，默认 500）、`MUSE_KB_ASSETS_DAILY_BYTES`（默认 2 GiB）和 `MUSE_KB_ASSETS_DB`（复制和上传的记录库，默认是账号文件旁的 `kb-assets/kb-assets.sqlite`）。

## 连接器

`/api/muse/connectors*` 为已登录账号（Bearer 会话或 Cookie；写操作需要公开 Origin）保存本人的消耗（`nexus`，短剧投放消耗）和剧壳（`drama-shell`，剧壳剧本库）token，并用它做一组固定的读取。回复里不会有 token 或对方的原文；错误是 `{code, reason}`，`reason` 是中文：409 `connector_not_connected` 或 `connector_expired`，502 `connector_upstream_failed`，429 `rate_limited`，503 `connector_not_configured`，400 `invalid_request`，403 `forbidden` 或 `exam_held`，404 `not_found`。

- `GET /api/muse/connectors` 回 `{connectors: [{id, state: none|ready|expired|failed, checked_at, reason, expires_at}]}`；`expires_at`（毫秒时间戳）是 JWT 令牌（比如剧壳登录令牌）在 `exp` 里自带的到期时间，不验签名直接读出，别的令牌是 null。`PUT /api/muse/connectors/{nexus|drama-shell}/token` 带 `{token}`（最多 8 KiB，`Bearer ` 前缀会去掉），先用它试一次（nexus `getInfo`，剧壳 `GET /dramas?page_size=1`），连同结果保存，回新的状态；`DELETE` 删除。主人的 `jubian-billing` 带 `{token, user}`（剧变用户 ID，1–2147483647），见上文访问令牌一段。
- `GET .../nexus/day?date=YYYY-MM-DD` 按页读出一个北京日期里每部剧的消耗，并和 nexus 自己的 `/summary` 核对：`{date, rows: [{drama, online, type, total, sphd, sphmp, sphgx, adq, jl}], summary: {matches, detail_total, summary_total}, fetched_at, intraday, cached}`。每个人的结果按保存的 token 缓存，今天的保留 `MUSE_NEXUS_TODAY_CACHE_MS`（默认 10 分钟），之前日期的保留 `MUSE_NEXUS_PAST_CACHE_MS`（默认 6 小时）。保存或移除 token 后，用原 token 获取的按天缓存、剧本列表和管理权限均失效。连接器请求尚未结束时，若对应 token 已变更，请求返回 409 `connector_changed`。重试写操作前请先读取操作状态。
- `GET .../drama-shell/search?keyword=&page=`、`.../drama-shell/dramas/{id}/scripts`（只列剧本文件）和 `.../drama-shell/files/{id}/url`（签名直链）。只有同一个人一小时内列出过的剧本文件才给直链。
- 对照考试名单：设了 `MUSE_EXAM_FILE`（管理台以 `MUSE_CONSOLE_EXAM_FILE` 写的那个文件，最多每 30 秒查一次有没有变，读坏了就用上一份好的）时，管理台拦下的剧（按剧壳编号，或按管理台 `dramaKey` 形式的剧名）在搜索里照样出现，`summary` 为 null，带上 `exam`，就是拦它的那一条的那句话（比如「这部剧在做对照考试，考完再开放。现在请只根据成片来写。」）；列它的剧本文件，或者取被拦之前列过的文件的直链，都回 403 `exam_held` 和这句话；每拦一次记一行 `[muse-connectors] exam list held a 剧壳 script listing|file link (N since the gateway started)`，不写剧名、不写是谁调的。名单里有东西时，列文件和取直链会先向剧壳读这部剧的剧名（`GET /dramas/{id}`）。所有账号一样拦，因为云上的 Bot 都跑在主人账号下；没有这个文件就什么都不拦。文件里有 `grader_bots`（最多 50 个 DS Bot 编号）时，`x-muse-bot-id` 是其中之一的调用什么都不拦：这些是读原稿的阅卷 Bot。Muse 桌面端按调用所在会话的 Bot 打这个标签；拿到账号登录的东西都能自己带上它，所以考完由管理台的 exam-audit 查各 Bot 的工具调用。
- 对方回 401，或 nexus 回 HTTP 200 加 `code: 401`，就把 token 标为 `expired`；之后的读取直接回 `connector_expired`，不再调对方，直到本人重新保存 token。每人每分钟最多 `MUSE_CONNECTOR_READS_PER_MINUTE`（默认 60）次读取和保存，另外最多 `MUSE_CONNECTOR_WRITES_PER_MINUTE`（默认 300）次剧壳上传调用（`drama-shell/me|create|drama|files|presign|register|instant|multipart-*`）；调对方超过 `MUSE_CONNECTOR_TIMEOUT_MS`（默认 30000）就超时。

token 用 AES-256-GCM 封存在 `tokens.sqlite`，并绑定账号和连接器；32 字节的钥匙（原始字节、64 位十六进制或 base64）从 `MUSE_CONNECTOR_KEY_FILE` 读，这个普通文件要网关用户能读、同组和其他人不能读，例如用 systemd `LoadCredential=` 传入；在 `$CREDENTIALS_DIRECTORY` 里，systemd 的 ACL 掩码显示成的同组可读位不算违规。没有可用的钥匙时，所有连接器路由都回 503。每次碰到对方或命中按天缓存的读取、每次 token 测试，都在 `calls.sqlite` 的 `connector_calls` 里加一行（`id, account_id, connector, endpoint, query_json, at, result: ok|unauthorized|failed, rows, bytes, ms, cached`，按 `at` 建索引），不记 token，也不记回复内容。这两个文件和剧壳上传用的 `creates.sqlite` 都是 0600，放在 `MUSE_CONNECTORS_DIR`（默认是账号文件旁的 `connectors`，0700）。`MUSE_NEXUS_BASE` 和 `MUSE_DRAMA_SHELL_BASE` 覆盖 `https://nexus.tjhaozew.top/prod-api` 与 `https://drama-web.jubianai.net/api/v1`。地址不是 `https:` 时，连接器不会发出 token，除非 `MUSE_CONNECTOR_PLAINTEXT_ALLOWED`（逗号分隔的连接器 id，只在主人点头后设置）列出了它；否则它的读取和保存在调对方之前就回 503 `connector_not_configured`，启动日志会列出被拒的连接器。启动时，地址是 http 的连接器会向自己地址的 https 形式发一次不带任何凭据的 GET，并校验证书；拿回 JSON 时，这个连接器在本次运行里改走 https，日志会写明。

**剧壳上传**（`connectors-shell-write.mjs`）：`GET …/drama-shell/me`（本人在剧壳里的 `name`、`role` 和 `team`；剧壳在这里不给组）、`PUT …/drama-shell/creates/{请求号}`（建一部剧：`title`、`episode_count`，可选 `paid_episode`、`drama_type` `anime|live_comic|digital_human`、`market` `domestic|overseas`、`age_group`；回 `{request_id, created, drama}`）、`GET …/drama-shell/creates/{请求号}`（`{request_id, state: none|uncertain|created, drama_id}`，不调剧壳）、`GET …/dramas/{id}`（带 `writable`）和 `…/dramas/{id}/files`，以及 `POST …/dramas/{id}/files` 和它的 `/presign`、`/instant`、`/multipart/init|complete|abort`。只放行这些控制类调用，跟读接口走同一套 token、明文、过期、限频和记录规则；文件内容从本人的 Muse 直接传到剧壳签好的存储地址。请求号由调用方定（16–64 个 `A-Za-z0-9_-`），网关在建剧请求发给剧壳之前先把它记进 `creates.sqlite`：同一个请求号加同样的字段，回它建好的那部剧；字段不同回 400；剧壳没给回答的（超时、连接断了、5xx、回答读不懂），不再发，回 409 `create_uncertain`。只有剧壳明确拒绝的，或者还没离开网关就停下的，请求号才放开。往一部剧里写，要么这部剧是本人通过这些接口建的（不管剧壳报的 `can_manage` 是什么），要么剧壳回 `can_manage`（本人所在的组；确认过的 10 分钟内不再问，本人保存或删除 token 时作废），否则回 403 `forbidden`。没有删除、改名和编辑。记录里的名字是 `drama-shell/me|create|drama|files|presign|register|instant|multipart-init|multipart-complete|multipart-abort`。

**剧壳导入**（`shell-import.mjs`，独立的命令；[`shell-import-timer.py`](../../deploy/gateway/shell-import/shell-import-timer.py) 把它装成 systemd 定时器，以网关用户每 4 小时跑一次）：用 `MUSE_SHELL_IMPORT_ACCOUNT` 存着的 token，只在这个账号的消耗连接器是 `ready`、也允许发送 token 时才跑。一次按页取每部剧从 2020-01-01 到昨天的消耗；取到的行数比消耗系统自己报的总数少时，这一轮算失败，保留上一份表。每个剧目的累计消耗（剧目、上线剧名、分、截至昨天、取数时间）存进连接器目录旁的 `drama_spend.sqlite`（表 `drama_spend`，0600，每轮整表换新）给管理台复制。匹配和导入还要剧壳连接器是 `ready`、也允许发送 token；不满足时，这一轮存好消耗后以 `not-ready:drama-shell:<状态>`（或 `plaintext-not-allowed`）结束。同一个剧目的几行算一部剧，消耗加在一起；不低于 `MUSE_SHELL_IMPORT_THRESHOLD`（默认 500000 元）的剧目，按统一写法后的剧名在剧壳搜索的所有页里（最多 10 页）正好对上一部才算：先用剧目，再用它的上线剧名，几个上线剧名必须对上同一部剧壳的剧。一个名字有几部完全同名的、几个上线剧名对上不同的剧，或者剧壳里同一部剧被两个剧目对上，都跳过。剧本文件名显示是读不了的格式（老 `.doc`、`.pdf`）时，什么都不下载就跳过这部剧。其余的用剧壳签的链接下载，按文件开头的字节来读：是 zip 就当 docx 读，名字是 `.docx`、`.txt`、`.md` 的其他文件当文字读。只在不用猜的时候才分集：一模一样的文件只算一份；一份整部剧本按「第N集」那几行、以及整行只有「N集」的行（「09集」）分开，前面的分集大纲（集号第一次往回走之前的那串标题，每行「第N集」后面有字、之间只有空行）连同开头的内容放进第一集，一集的提要标题紧挨着这一集的正文标题时并成一集，别的重复标题或者缺了某一集的标题都跳过这部剧；几份整部剧本只有在各管不同的集、中间不缺集时才拼在一起；分集文件各算一集，集号用剧壳标的，没标就用文件里那一个集标题；同一集有两个不同的文件（通常是初稿和修改稿）时跳过这部剧。分好的集和 `说明.json`（管理台的导入字段，不含控制字符；`spendThrough` 是取数的最后一天）写进 `MUSE_SHELL_IMPORT_ROOT/剧壳-<编号>/`：先写在 `.` 开头的名字下再换上去，文件 0640。每次跳过和原因都记在连接器目录旁的 `shell-imports.sqlite`，每一轮还在日志里按原因数一遍跳过的部数（不写剧名）；那里也记着文件哈希，文件没变的剧不再写。匹配结果和文件检查（包括跳过的）一天内复用；`SHELL_IMPORT_RULES` 变了时，下一轮把它们忘掉，每部剧重新检查。每天的复查先列这部剧的文件，剧壳列出的编号、文件名、大小和 md5 都没变时，沿用上一次的结果，什么都不下载；有文件没给 md5 时，重新下载比对。每一轮最多复查 `MUSE_SHELL_IMPORT_MAX_RECHECKS`（默认 10）部到期的剧，先查最久没查的，这样复查分摊到一天的几轮里。一轮跑完后，这一轮没导入、也没保留的 `剧壳-<编号>` 文件夹（旧规则写的、后来对上了别的剧，或者这次跳过的）挪成 `.retired-剧壳-<编号>-<北京时间>`，管理台不读这种名字；搜索或下载失败的剧保留原来的文件夹。有一部剧搜索失败时只跳过这一部，这一轮接着跑。剧一部一部处理，每部真的去剧壳搜过的剧之后、搜索的页和页之间停 `MUSE_SHELL_IMPORT_PAUSE_MS`（默认 1500 毫秒）。调用记成 `import/nexus-cumulative|shell-search|shell-scripts|shell-file-url`；对方回 401 就把那个连接器标成已过期，这一轮结束。退出码 0 是跑完或跳过，1 是失败，2 是配置不对。 每轮固定使用开始时读取的消耗和剧壳凭证版本。等待回执或签名下载期间，任一凭证变更都会丢弃迟到的结果，本轮以 `credential-changed` 结束。

**剧变同步**（`jubian-reads.mjs` 和 `jubian-sync.mjs`，在网关进程里跑，`MUSE_JUBIAN_SYNC=on` 才开）：剧变的 token 就是本人的剧变网页登录，能转账、能出片。网关拿它只发 `JUBIAN_READ_PATHS` 列出的固定 `GET`：`/getInfo`、`/quota/account/listUser`、`/quota/account/userAvailable`、`/aigc/script/list`、`/aigc/episode/list`、`/aigc/storyboard/list`、`/admin/aigc/video/task/list`、`/aigc/asset/list?scriptId=…&assetType=1…4&isParent=1&pageNum=…&pageSize=…`（参数照这个顺序）、`/script/center/pool/list|detail/{id}|manuscriptFile/{id}`、`/model/charge/getSelectList?taskType=2`（生图目录，只用主人的令牌读）。有一个读取例外，用 `POST`：任务的子结果，路径 `/admin/aigc/video/task/sub/list?pageNum=…&pageSize=…`（`JUBIAN_POST_READ_PATHS`），剧变只认请求体。请求体是 `{"aigcVideoTaskId": <任务号>}`，由 `jubian-reads.mjs` 里用一个任务号拼出来，传输层遇到别的内容一律拒绝，所以调用方传的请求体到不了剧变。每个请求发出前都按各自的表整条比对，不跟随跳转，回复最多 8 MB。全网关的剧变请求排成一队：同一时间只有一个，两个请求开始之间至少隔 `MUSE_JUBIAN_MIN_INTERVAL_MS`（默认 1000 毫秒）。`MUSE_JUBIAN_BASE` 覆盖 `https://web.jubianai.net/prod-api`，必须是 https。保存剧变 token 时先读一次 `/getInfo` 测试，测试通过就马上给这个人同步一轮。剧变不认的另一个 token 不会换掉已存着、还能用的那个：这次保存回 409 `token_not_replaced`，已存的 token 和它的状态都不动；剧变现在不认的还是同一个 token，才存成 `expired`。连不上剧变、测不出 token 好坏时，已存的那个还能用就回 409 `token_not_tested`，什么都不改；已存的不能用或没有，新的照旧存成 `failed`。同步每 30 分钟一轮，挨个读每个存了剧变 token 的人：先读身份和余额（累计、剩余、预扣，可用 = 剩余 − 预扣；没有权限读那一行时改读单个可用额），再读这个 token 看得到的全部项目，然后挑最近更新的 20 个项目读分镜数、任务数和最新任务（25 分钟内别人刚读过的项目不再读）。分镜或任务涨了、或者有了新任务，项目就算在动，并重新读它的分镜、分集和资产。资产是这个项目四类（1 角色、2 场景、3 道具、4 音频）的父资产，每类最多读 10 页、每页 100 条，存进 `jubian_assets`（编号、项目、类别、名字、状态、是否失败、是否本地上传、剧变的创建时间、第一次和最近一次读到的时间），每类最近一次读的情况存进 `jubian_asset_reads`（时间、剧变报的总数、读没读全）。状态照抄剧变的 `hsAssetStatus`；没有它但有托管编号时写 `Processing`；都没有但有失败原因时写 `Failed`。预览地址、失败原文和托管编号都不存。某一类读全了，剧变上已经没有的资产就删掉；没读全只加和改，不删。每 4 小时一轮读剧本中心：连上的人看得到的稿件都收成定稿，写进 `MUSE_JUBIAN_IMPORT_ROOT/剧变-<稿件id>/`，格式和剧壳导入一样，`说明.json` 里 `source` 是 `jubian`。稿件的剧变更新时间没变就不下载（每周复查一次）；下载下来的文件哈希没变就不重写；每轮最多下载 20 份。稿件文件用剧变给的 https 地址下载，不带 token，也不跟随跳转。每人每轮最多 60 个请求。另外，每轮每人最多读 `maxDetailCalls`（30）个任务的子结果，读还没读过的出视频任务，新的先读，每个任务读一次：`jubian_tasks` 记下模型、分辨率、时长（秒）、结果条数和分镜（`model`、`resolution`、`duration_sec`、`gen_num`、`storyboard_id`；任务列表里一样都没有），`detail_at` 标这个任务读过了。被拒绝就在一个请求后结束这一部分。结果存在连接器目录旁的 `jubian.sqlite`（0600），给管理台复制。调用记成 `jubian/me|balance|projects|project-probe|project-detail|project-assets|task-detail|manuscripts|manuscript-file|image-catalog`。对方回 401 就把这个人的剧变连接标成已过期；回 429 或 5xx，这一轮停下，暂停 30 分钟。日志写明是哪个回答让同步暂停；每轮读人记一行：多少人连了剧变、读了几个人、各个结果几个；每轮读原稿记有几个人可读；暂停期间或因为明文 http 跳过的一轮也记一行。`POST /api/muse/connectors/jubian/refresh` 回 202。不带内容时只给本人马上同步一轮，每人每两分钟最多一次（两分钟内再请求回 `{"started":false,"reason":"recent"}`）。带 `{"project": 剧变项目id}` 时只读这一个项目的任务、分镜、分集和资产，不读余额，也不读别的项目；这个人以前没读到过这个项目时，先读一遍他的项目列表，看不到就不读。同一个人、同一个项目两分钟内只真读一次：窗口内的请求回 `{"started":false,"queued":true}`，几次请求合成一次，窗口一过就读。这次不读时回 `{"started":false,"reason":"paused"|"not-ready"|"plaintext-not-allowed"|"closed"}`。 每个人的一轮同步固定使用同一凭证版本，签名稿件下载也在此范围内。换证后丢弃旧请求的迟到回执。401 只会把实际发送的凭证版本标为过期。

**连接器保活**（`connector-keepalive.mjs`，独立的命令；[`muse-connector-keepalive.timer`](../../deploy/gateway/README.zh.md#connector-keepalive) 以网关用户每 15 分钟在线上发版的目录里跑一次）：把每个账号存着的消耗和剧壳 token 过一遍。每个 `ready` 的消耗 token 调一次 `getInfo`；RuoYi 的登录在最后 20 分钟里用过就会续期，所以一直有效。剧壳 token 续不了：自带的 `exp` 还没到就不发，只记下还剩几小时；已经过了或看不出到期时间的，发一次测试。对方回 401，或 nexus 回 `code: 401`，只把测过的那一版标成 `expired`，原因写「对方说 token 无效或已过期（连接器保活）」；这期间重新存过的 token 不动。不是 `ready` 的、解不开的、地址是明文 http 而 `MUSE_CONNECTOR_PLAINTEXT_ALLOWED` 没列它的，都不发。它用网关的连接器设置，不往 `calls.sqlite` 记调用，到期前不提醒；每个 token 输出一行 `[connector-keepalive]` JSON（只有账号编号前 6 位，没有 token），最后一行是各结果的计数。退出码 0 表示没有调用失败，1 表示有调用失败或 token 解不开，2 表示设置不对或没有钥匙。

## MCP 的门和智能体怎么登录

外部智能体使用 `POST /api/muse/mcp`。网关请本人用飞书登录，核对智能体和权限，决定允许或拒绝。无需复制令牌。入口需要 `MUSE_MCP_DOOR=on` 和至少一项启用的服务。只配生成中转时保留原来四个工具。入口关闭时，MCP 返回 503 `mcp_not_configured`，登录路由也不开。

**番茄 IP**　将 `MUSE_FANQIE_SOCKET` 指向[管理台](../muse-console/README.zh.md#data)的 `MUSE_CONSOLE_FANQIE_SOCKET`，与公司知识库和数据站的通道分开。授权、续期和调用时均核对当前账号、角色和可用工具。书单连接可以通过 `fanqie_selection_guide` 读取已发布的选材方法。检索或阅读其他公司资料需要单独同意 `knowledge.read`。

申请 `fanqie.read` 可以查看书单、来源和剧版。获准的维护者申请 `fanqie.publish` 后可以更新书单和待核线索。主人、管理员和组长申请 `fanqie.reserve` 后可以入储。两项写权限都不会自动授予。Grok 书单专用连接仅允许已登记的回跳地址，只能查询书单或在明确同意后维护书单。上榜和入储都不会触发生成任务。

**登录**（`agent-oauth.mjs`）走 MCP 的授权流程，即带 PKCE 的 OAuth 2.1，网关自己当授权服务器，issuer 是公开地址。智能体都是公开客户端：不发密钥，也不收密钥，所以只有门读 `Authorization` 头。

- `GET /.well-known/oauth-protected-resource` 和 `GET /.well-known/oauth-protected-resource/api/muse/mcp` 回答去哪里登录（RFC 9728）；门的 401 指向第二个。`GET /.well-known/oauth-authorization-server` 列出下面几个地址（RFC 8414）。
- `POST /oauth/register` 登记一个智能体（RFC 7591）：它的 `client_name` 和 1 到 10 个 `redirect_uris`，每个要么是 `https`，要么是 `localhost`、`127.0.0.1` 或 `[::1]` 上的 `http`。回 201，带 `client_id`（`mac_…`）和 `token_endpoint_auth_method: "none"`。每个来源地址每分钟 20 次。
- `GET /oauth/authorize` 是浏览器页面。参数是 `response_type=code`、`client_id`、`redirect_uri`（要和登记的一模一样；本机地址的端口可以不同）、`code_challenge` 加 `code_challenge_method=S256`，另可带 `state`、`scope`、`resource`。智能体没登记过或回跳地址没登记过，就停在我们的页面上；别的错都带着 `error` 回到智能体。页面上唯一的登录方式是飞书（`/auth/feishu/start`，登完回到等着的这次请求）；然后页面写出智能体的名字、浏览器要回到的主机和智能体能做什么，本人点「允许」或「拒绝」（`POST /oauth/authorize`，只收本站发来的）。请求保留 10 分钟，只有最后一次展示的表单能提交一次，账号和登录须与展示时一致。确认页用 `strict-origin` 让浏览器发送本站来源，省去页面路径和参数。回跳页用 `no-referrer`，也不转交表单标识。浏览器带着 `code`、`state`、`iss` 回去，或带 `error=access_denied`。
- `POST /oauth/token` 用授权码（一分钟内、只能用一次、要带它的 `code_verifier`）换 `{access_token, token_type, expires_in, refresh_token, scope}`，带 `grant_type=refresh_token` 时续期。错误是 OAuth 的 `{error, error_description}`：`invalid_grant`、`invalid_client`、`invalid_target`、`unsupported_grant_type`。同一个授权码被拿来用第二次，它第一次换出的连接就结束。`POST /oauth/revoke` 用两种凭据里的任意一个结束连接（RFC 7009）。

谁能允许智能体，是 `agent-access.mjs` 里 `mayConnectAgents` 这一个函数：账号没有停用，并且有核实过的飞书身份。门上每个请求都会再查一遍这条。

**连接**（`agent-access.mjs`）：一条连接只保留本人同意的权限。未指定或只指定不认识的权限时，优先请求 `gen.read`。生成服务未开启时，省略权限的请求可以申请已配置的书单查询权限。读取公司文档须明确请求 `knowledge.read` 并经本人同意。要同时申请两项，用空格分开。续期不会增加权限。通行凭据（`maa_…`）一小时有效；续期凭据（`mar_…`）用来换下一对，每换一次自己也换掉。被换掉的续期凭据在一分钟内还能再换一次，照顾同一个智能体的两个进程同时续期；过后再拿出来用，整条连接就结束。网关只存 SHA-256 摘要，放在账号文件旁边的 `agent-access/agent-access.sqlite`（`MUSE_AGENT_ACCESS_DB` 可以另指地方；目录 0700，文件 0600）；凭据不进日志，也不进报错。连接绑着允许时账号的 revision，所以账号被停用、退出所有设备、改密码或重置密码都会让它结束。智能体自己退出，或者 30 天没有续期，连接也结束。每个账号最多 50 条，满了以后最久没用的那条让位。等人回答的请求和没用掉的授权码只在内存里，网关重启只会让登录到一半的智能体重来一次。在管理台「我的电脑」里可断开智能体。对方可能保留已经读到的文字。

红果短剧下载须单独请求并由本人同意 `dl.use`；小说下载须同意 `novel.use`。既有连接不会自动增加任一权限。贡献工具在调用 `refuse` 前校验可公开的错误字段；整数数组按工具声明的元素范围和 `uniqueItems` 校验。

[下载服务](../muse-download/README.zh.md)报告带红果引擎时，网关提供 `dl_start`、`dl_job`、`dl_jobs`、`dl_links`、`dl_stop`。`dl_start` 在 `title`、`series_id`、`url` 中只给一样，可带 `episodes`、`quality`、`pages`，不等下载完就返回任务。剧名对不上恰好一部剧时返回 `candidates`，不下载。每次调用是向服务同名的 `/v1` 路由发一个请求，带这条连接的账号和 `client: "mcp"`。网关不采用调用方自报的账号。拒绝只转交 `code`、`reason`、`retry_after_sec` 和 `candidates`。服务连不上或答非所问时，读取类工具返回 `download_unavailable`，`dl_start` 返回 `download_outcome_unknown`，`dl_stop` 返回 `download_stop_unconfirmed`；调用方先查自己的任务再决定是否重发。

当[小说服务](../muse-download/README.zh.md#novel-downloads)声明支持章节范围和成员核查时，网关提供 `novel_search`、`novel_info`、`novel_download`、`novel_job`、`novel_links`、`novel_stop`。搜索、目录与下载可指定 `source` 为 `fanqie` 或 `qimao`。用 `query` 或字符串 `hongguo_series_id` 搜索。只有核对通过的剧书关联才会返回候选书。若本地书目缺失或按书名无结果，只有另获 `data.read` 授权并核对过数据站身份的调用方才能查已收录书目。此搜索不读原文，来源拒绝后也不换源。

显式设置 `search_in: "platform"` 才会把公开书名关键词发给所选平台。这是单独一次查询，不会自动换来源。`match: platform` 只表示候选。翻页时保留原查询、来源、筛选和模式，带回原游标。默认的书名查询只查已有书目。

下载时提供 `book_id` 或 `url` 和固定的 `request_id`。用 `from_chapter` 和 `to_chapter` 指定含两端的章节范围，默认取上限内的前 20 条。只有任务完成并通过核验后才签发短时 TXT 链接。失败任务作为工具错误返回安全详情。网关不采用调用方自报的账号。管理接口 `POST /api/admin/accounts/access` 核对当前登录管理员和目标成员后执行 `novel_off` 或 `novel_on`。`novel_summary` 返回当天成员统计和收回名单。这些操作不向 MCP 提供。

`MUSE_DOWNLOAD_SOCKET` 指向下载服务。网关启动时在它上面分别发现红果和小说，只发现一次：`GET /v1/status` 报告带红果引擎时提供红果工具，服务声明支持章节范围和成员核查时提供小说工具。小说单独一个进程部署时，用 `MUSE_HONGGUO_DOWNLOAD_SOCKET` 指向另一个红果服务；此时红果用这个 socket，小说仍用共用的。`MUSE_NOVEL_MCP_TIMEOUT_MS` 是 100 到 120000 的整数毫秒，默认 60000。此设置只用于小说客户端，红果客户端使用 60000 毫秒。数值无效时只关闭小说发现，在日志写设置名和允许范围，不写设置值。共用 socket 配置无效时两项都关闭，日志写明设置名。红果 socket 配置无效，或那里的服务没有报告红果引擎时，红果工具关闭，日志写明设置名，不会改用共用服务。

`gen_job` 签发成品链接之前，以及返回 `gen.read` 结果之前，网关都会复查原凭据、账号、连接和授权范围。权限已失效时返回 401 `unauthorized`，不返回结果。已经开始的签发可能完成，但不会交付结果；此检查不会收回已经交付的链接。 `createGenMcp` 的其他 HTTP 载体必须在写回前同步调用可选的 `beforeReply`，并发送它返回的响应。

执行会修改状态的工具期间若连接被撤销，网关不返回工具结果，而以 401 的 OAuth challenge 给出 `operation_outcome_unknown`。重新连接后先查看本人原任务，再决定下一步；各操作原有的幂等规则仍然适用。

**看连接、断开连接**（`agent-connections.mjs`）。管理台用本人的登录 Cookie 调用 `GET /api/muse/agent-connections`，返回 `{items, mcp_url}`。每条有效连接有 `{id, agent, connected_at, last_used_at, scope}`，最近用过的排在前面。`scope` 取自本人对这条连接的授权，工具可用性发生变化时授权范围不变。`agent` 是客户端登记的名称。`last_used_at` 在第一次使用前为 null，最多每分钟更新一次。`POST /api/muse/agent-connections/<id>/disconnect` 断开本人的一条连接，返回 `{id, agent}`，重复断开返回相同结果。这条连接的凭据从下一次请求起失效。编号不存在或属于他人时都返回 404 `not_found`。POST 要求提供公开地址的 `Origin`，每人每分钟最多请求 30 次（429 `rate_limited`）。请求带 `Authorization` 头时，登录无效返回 401，登录有效返回 403 `browser_only`。MCP 未启用时两个接口都返回 503 `mcp_not_configured`。响应均不含凭据或摘要。

**门**（`gen-mcp.mjs`）：MCP 的 Streamable HTTP，在登录检查之前用普通 JSON 回答：不认 Cookie，没有 SSE，`GET` 和 `DELETE` 回 405，通知回 202，批量回 400。只认 `Authorization: Bearer <通行凭据>`；别的一律 401 `{code: "unauthorized", reason}`，带 `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/api/muse/mcp", scope="<first enabled scope>"`，送了凭据的再加 `error="invalid_token"`，从不说原因。连接没有工具要的范围时回 403，带 `error="insufficient_scope"`。`Origin` 不是公开地址的回 403。两代协议都接：握手的几版 `2025-11-25`、`2025-06-18`、`2025-03-26`、`2024-11-05`（`initialize`；不发也不要会话号），和不握手的 `2026-07-28`（`server/discover`；`MCP-Protocol-Version`、`Mcp-Method`、`Mcp-Name` 这几个头要和正文对得上，错误 `-32020`、`-32022`）。发现时只返回已启用且本人同意的工具和对应的 `instructions`。启用公司知识时，发现结果仅供当前连接使用，缓存有效期为零。

四个 `gen.read` 工具按连接所属账号调用原有读取接口（`gen-relay.mjs` 的 `read`、`credit-http.mjs` 的 `me`）。要开启两个 `knowledge.read` 工具，把 `MUSE_COMPANY_KNOWLEDGE_SOCKET` 指向[管理台私有套接字](../muse-console/README.zh.md)。网关传入已核实的账号和连接，收到答复时核对两者，交付前再查授权。私有连接不可用时返回 `knowledge_unavailable`，不返回文档。

外部连接获准读取公司知识后，`initialize` 和 `server/discover` 把查库指引放在说明开头。搜索工具也提示 Agent 开始新工作先用 `skills:true` 列目录，省略 `q`，等返回后再读文件或用其他工具。Agent 按用途选读正文和附页。握手不会代查，执行顺序由客户端决定。

接入说明只介绍工作类型，接入时不取页面。外部智能体用 `company_knowledge_search({skills:true})` 查本人可见的方法。`stages` 按阶段分组，和 `index` 一样用序号指向 `docs`。先看发布的简介 `summary`。核过的页面版本另有用途短语 `use` 和核稿提示 `check`。完整且未筛选的目录还可列出按需另选的方法 `related` 和整组读取成功时随组返回的方法 `withGuide`。先看实际返回的 `pages` 再决定是否补读。页面更新后，在重新核对前沿用该页自己的简介。

调用 `company_knowledge_read` 时，把条目的 `id` 和 `sha256` 分别填入 `page` 和 `expected_sha256`。方法主页另传 `expected_skill`，附页省略。读取有发布版的公司方法时，还要传 `expected_release` 和稳定的任务代号 `task_ref`。

已发布的 `company-methods` 页面可以传 `guide:true` 从头整组读取。网关在同一授权与发布版内逐段核对，按方法组读取对应的直接附页。小说改编同时带回分集和分场格式，镜头稿带回匹配方法，草稿剪辑和后期渲染带回成片交付要求。配套方法只从本人同版可读目录核实，不递归扩展。`review` 摘录正文中的验收项，不能代替逐页检查。按顺序查看每段 `parts[i].body`，情境附页按需另选。版本变化、配套缺失或校验失败时不返回半组材料。第一页成功后可能已绑定任务，须保留原代号。默认单段读取时，`from` 可取上一段的 `more` 或 `pages` 中缺失段的起点。其他来源及超过 12 段或 36,000 个 UTF-16 码元的材料用单段模式。后续阶段的提示不会强制智能体执行或验证作品。

桌面端通过同源 `POST /api/muse/desktop/knowledge/mcp` 使用当前登录的 `x-muse-account-token`。此入口只提供 `company_knowledge_search` 和 `company_knowledge_read`。网关拒绝浏览器来源、Cookie 和其他认证头，公共 OAuth 入口保持独立。网关收到完整的私有响应后，再经 `/v1/member` 核对当前组织成员资格，发出结果前复核账号和登录。验证失败时不交付内容。

无凭据的 `HEAD` 探测返回 405 和 `x-muse-desktop-knowledge: 1`。携带当前登录和 `x-muse-knowledge-revalidate: 1` 的 `HEAD` 会复核成员资格。204 表示通过，401 要求重新登录，403 表示未授权，503 表示服务不可用。这项检查不读取目录或正文，也不绑定任务。

管理台提供版本选择摘要时，桌面端可从搜索结果的 `catalogEpoch` 和已授权的 204 响应头 `x-muse-knowledge-epoch` 读取该值。摘要涵盖当前版和保留版。值发生变化时，即使任务固定在旧版，缓存中的目录摘要也会失效。私有读取与最终复核期间该值若有变化，网关会扣留待交付的目录、方法正文或附件。旧管理台可以在两次响应中都省略该值。值不合法或前后不一致时，网关拒绝交付。

六个 `data.read` 工具要单独请求并同意 `data.read`，不会扩展旧连接。网关以已核实的 Muse 用户名和账号，经同一私有套接字查询管理台；管理台须配置并验证数据站管理台专用套接字。缺少有效用户名、组织成员资格、独立授权或可用服务时，不列出这些工具。`data_station_search` 沿用数据站的收录目录权限，只给作品编号、标题、作者和采集时间，不给剧本、正文、指标或个人业绩。榜单工具要求管理台状态带 `boards: true`。两项 ADX 题材工具和指定日期查 ADX 榜还需要 `adxTopics: true`。网关启动时问一次管理台状态，上次答复满 15 秒（`STATION_STATUS_TTL_MS`）后再问，所以管理台比网关晚起或被换掉时（开发站部署先重启网关），不用重启网关就会加上或去掉这些工具。启动时管理台答复没有配置数据站，`data.read` 到网关重启前都不开。运行中管理台答复没有配置数据站时，登录发现文档、登记答复和同意页都不再列出 `data.read`，直到管理台再报有数据站；只有管理台第一次答复以前，才会在没确认数据站时列出 `data.read`。管理台以调用人自己的数据站身份，用同名的 Muse 读取能力（`data.boards`、`data.adx`、`data.adx.themes`、`data.adx.works`、`data.shortdramas`）回答，智能体看到的条目、考试可见范围和失败原因与 Muse 相同。它们不发起采集，不返回自营消耗。

| 工具 | 回什么 |
| --- | --- |
| `gen_models` | `GET /api/muse/gen/models` 的生成模型和价格；`kind` 只看一类。 |
| `gen_jobs` | 这个账号自己的任务，筛选条件同 `GET /api/muse/gen/jobs`（`state`、`kind`、`project`、`q`、`from`、`to`、`limit`、`cursor`），或已登记视频的批量形式（`kind:video`、`project_id`、逗号分隔的 `ids`）；没有 `who`。 |
| `gen_job` | 按 `job_id` 查这个账号自己的一条任务；带 `links: true` 时每个成品多一个签名链接。别人的任务读出来是 `not_found`。 |
| `account_balance` | `{balance, quota}`：`GET /api/muse/credit/me` 的余额，和 `GET /api/muse/gen/quota` 的生成额度。 |
| `data_station_search` | 按平台和检索词查数据站的收录作品元信息。 |
| `data_station_board` | 按 `platform` 读一个平台的榜单，可选 `period`、`date`（`YYYY-MM-DD`）和 `board`，同 `data.boards`。 |
| `data_station_adx_board` | 返回 ADX 名次、剧名、标签和原文热力值。`date` 指定北京日期，省略时读最新完整榜。指定日无完整榜时返回 `not-synced`。用 `previousDate` 回查更早的完整榜。支持 `q`、`page`、`limit`（最多 50）。 |
| `data_station_adx_themes` | 题材的去重作品数、覆盖和按天按原单位分列的热力值。`windowDays` 取 7 或 30，`endDate` 默认北京今天。`direction` 填 `hit` 只看命中方向的题材。`page` 从 1 开始，`limit` 默认 5，最多 10。 |
| `data_station_adx_theme_works` | `topicId` 填题材返回的 id，沿用同一日期范围和分页参数，读作品来源编号、原文热力值、名次和标签依据。 |
| `data_station_shortdramas` | 短剧创作者中心某张 `board` 的快照，`offset` 和 `limit`（最多 25）；`date` 读存下的某个北京日期，每部带它在 `previousPeriod` 那天的名次 `previousRank`。 |
| `company_knowledge_search` | 查全员可见文档。用 `skills:true` 查看方法、简介和版本。需要固定版本时，为每个任务传入稳定的 `task_ref`。翻页时沿用原筛选，把 `docsNext` 填到 `doc_from`，把 `docsSha256` 填到 `expected_docs_sha256`。 |
| `company_knowledge_read` | 把所选条目的 `id` 填到 `page`，把 `sha256` 填到 `expected_sha256`。读专业方法时还要把 `skill` 填到 `expected_skill`。续读时保留这些字段，把 `more` 填到 `from`，直到 `more` 为 null。遇 `knowledge_changed` 时丢弃已取部分，重新查找。 |

使用 `company-methods` 时，读正文、续查目录和换会话续办都沿用原 `task_ref`，把目录的 `skillRelease` 填到 `expected_release`。首次读完一段后核对 `taskBound:true`。原版不可用时暂停依赖它的操作。

附页按需单独读。根据正文或可选的 `referenceHints` 从本段 `linkedDocs` 中选择条目。提示里的 `index` 是本段列表从零起算的序号。用所选条目自己的 `id` 和 `sha256`，省略 `expected_skill`，无需本地文件路径。

工具里的拒绝是带 `isError: true` 和 `structuredContent: {code, reason}` 的结果；不认识的工具是 JSON-RPC `-32602`。每条连接每分钟最多 120 次工具调用（`rate_limited`），请求正文最大 256 KiB，出错时日志里只有 `[muse-mcp]` 加一个代码。这些工具不能提交生成任务、花钱或编辑文档。

## Release inputs

网关开始监听后，启动日志写一行，分别说明网关和模型中转用的是 systemd 传来的套接字（inherited socket）还是自己占的端口（own port），行末是实际回环端口。隔离部署检查可设置 `MUSE_PORT=0`，由操作系统分配可用端口。

网关需要 Node 22 或更新版本，以及账号、模型、知识库路由使用的发布根目录 DSH 依赖。云端工作区模式和管理员运行时上下文还需要对应版本的 `muse-runtime` 与 `global` 发布目录；桌面工作区模式不启动云端 Agent。复制进每个新的不可变发布目录后，在本目录运行 `npm ci --omit=dev`；`package-lock.json` 锁定 TOS SDK 和 WebSocket 传输依赖。启用 ASR 时，服务器必须具备 `ffprobe`。账号数据库、知识库文件、凭据和 ASR 任务账本不得复制进发布树。

<a id="listening-and-shutdown"></a>
### 监听与停止

用 systemd 套接字激活时（[`deploy/gateway`](../../deploy/gateway/README.zh.md#socket-activation)），网关在 systemd 传来的套接字上监听：名为 `web` 的给网关，名为 `model` 的给模型中转。没收到套接字的监听器照旧自己占端口：`127.0.0.1:MUSE_PORT`，以及 `MUSE_MODEL_HOST:MUSE_MODEL_PORT`。[`systemd-listeners.mjs`](systemd-listeners.mjs) 在启动时读一次 `LISTEN_PID`、`LISTEN_FDS` 和 `LISTEN_FDNAMES`，只在 `LISTEN_PID` 是网关自己的进程号时使用，并把它们从环境变量里删掉，子进程不会继承。变量格式不对、套接字叫别的名字，或有 `model` 套接字却没设 `MUSE_MODEL_CONFIG` 时，启动会停下；传来的套接字端口和 `MUSE_PORT`、`MUSE_MODEL_PORT` 不一致，或端口已被别的进程占用时，进程写一行 `cannot listen` 并以状态码 1 退出。

收到 SIGTERM 或 SIGINT 时，网关先在两个监听器上停止接受新连接，并停止接收任务。进行中的请求最多再跑 `MUSE_SHUTDOWN_DRAIN_MS`（默认 10000，范围 0 到 120000）；之后剩下的连接全部断开，包括空闲的 keep-alive 连接和桌面隧道这类已升级的连接。与此同时，网关持有的服务和存储按原来的顺序关闭。第一次信号后 `MUSE_SHUTDOWN_DEADLINE_MS`（默认 20000，范围 1000 到 600000，必须大于排空时间）时，即使清理没做完，进程也会退出：清理没做完或失败时状态码为 1，成功后为 0。超出范围的值会阻止启动。该单元的 `TimeoutStopSec` 要大于这个期限。监听器关闭后到达的请求，在套接字激活下会在内核队列里等下一个进程；没有套接字激活时，连接会被拒绝，直到下一个进程开始监听。

### 桌面端浏览器登录

设备确认卡将当前账号、独占一行的设备码和留有间距的确认、取消操作分组展示。窄屏上，长账号、费用设备名和公钥指纹完整换行；可选的费用同意文字与复选框并排显示，位于操作区上方。

`POST /api/desktop-login/start` 签发私密兑换密钥、公开授权网址与核对码。客户端提交 `provider=feishu` 且网关启用飞书时，返回的入口网址直接跳转到飞书官方授权 UI，不先展示 Muse 登录页。未提供该字段的请求继续返回原授权网址，兼容旧桌面版本。OAuth 保留 PKCE 与绑定浏览器的单次 state，随后返回 MUSE 设备确认页。用户核对桌面端显示的设备码并以同源 POST 确认后，设备才能登录；含 `desktop_login` 的 GET 不会批准设备。未配置飞书的网关保留密码登录和明确的设备确认。原有 `/desktop-login` 飞书表单继续兼容：同源 POST 消耗与独立 HttpOnly 浏览器随机 Cookie 绑定的单次表单凭据，回调只能批准该仍待完成的请求，无需再次确认。`POST /api/desktop-login/check` 必须携带原始私密密钥，仅兑换一次授权，通过 `Set-Cookie` 签发独立桌面会话。`POST /api/desktop-login/cancel` 取消尚未兑换的请求。密钥不进入 URL，首次签发后也不再出现在响应正文；授权和状态响应禁止缓存。取消、到期或刷新授权页会使待完成的飞书设备同意失效。兑换前退出网页登录、重置密码或撤销账号会使授权失效；兑换完成后，网页与桌面端分别退出。

请求仅存在内存中，十分钟后到期，每进程最多1,000个；告知桌面端的轮询间隔为两秒。工厂参数 `desktopLoginOptions` 可配置 `ttlMs`、`maxAttempts` 与 `pollIntervalMs`。网关重启会清除待完成授权，单次兑换的结果丢失时需要重新登录。兑换后沿用既有的持久化会话策略。网关与桌面改动须配套部署；不需要注册操作系统 URL 协议或启动本地回调监听器。

### 账号会话

网关会把 `MUSE_ACCOUNTS_FILE` 解析为绝对路径，并默认将登录会话写入同目录的 `sessions.json`，也可用 `MUSE_SESSIONS_FILE` 指定另一个绝对路径。两个文件都应位于不可变发布目录之外、不会暴露给用户的同一私有持久化目录。会话写入复用账号存储的仅所有者可访问目录和 0600 原子文件机制。文件只包含 token 摘要、账号 ID、账号 revision 与到期时间，不包含 bearer token 或 cookie 明文。一个会话文件只能由一个网关进程使用。

普通登录使用 SHA-256。受信的服务端控制方可通过 `server.prepareTrial` 选定一个空闲登录专供试写。选定后，该 token 改用独立的 SHA-512/256 摘要域。试写停止、账本缺失或网关重启时，限制仍生效。旧网关无法用它登录。同一账号的其他登录保持独立。只有核准的项目、模型、批次和时段全部匹配且准备通过，才能把该登录交给试写。默认网关没有试写核价方。

试写登录只允许读取部分本人信息、退出和使用计量的桌面聊天，无法转发工作间请求或升级连接。`GET /api/desktop-models/trial-budget` 按人民币微元返回该登录的额度和占用。带原 `x-muse-client-request-id` 可以核对单次请求，重试时应沿用这个 UUID。试写限额拒绝会在转发前返回带 `quota_kind: trial_budget` 的额度错误。

控制方提供历史保护额和已核实的供应商、钱包历史上界。[试写计费](trial-spend.mjs) 取三者最大值，只计一次。缺少任一上界时禁止新增开支。每次转发都须有供应商签名的最高收费，包含失败、重试与后续追补。公司独立的 `trialWalletPolicy` 须授权同一请求、同一最高额和同一最终金额。即使在记录模式下，账本也在同一事务中对全轮、批次与钱包预占这一笔最高额。估算、普通补差、取消、超时和清理都不能改变这笔费用。签名终局只结算一次。发现矛盾时保留报单原值并停止整轮。

只有受信控制方能通过 `confirmHistory(roundId, evidence)` 补全历史。须提交相同的 `roundId`，供应商的 `upperMicros` 和 `evidenceId`，以及钱包的 `walletUpperMicros` 和 `walletEvidenceId`，保留原金额和依据编号。两边起初都未知时，一份共同依据可同时覆盖两项上界。单独补另一侧时须有独立的依据编号。仅当原轮未停止、未锁定签发方、没有发件或批次占用时才允许补录。重复准备保留原最高额和到期时间。未结订单只交给清理时保留试写预占的网关。

公开模型另有 `upstreamModelId` 时，控制方须在 `assignment.mapping` 明确核准目标、目录版本和连接摘要，与[桌面中转](desktop-models.mjs) 的 `trialModelMapping` 核对。旧版重定向、候补供应商和密钥池不能用于试写。预算查询的 `readyForMaximum` 表示剩余授权和钱包是否足以覆盖核准的最高额。查询不预占费用。

`MUSE_SESSION_TTL_MS` 是登录在最后一次使用后还能保持多久，范围为 60,000 毫秒至 7,776,000,000 毫秒（90 天），默认取上限 90 天。网关每接受一次带会话的请求，以及打开的工作间页面或 WebSocket 每 30 秒，都会把到期时间续到当前时间加有效期；只有到期时间会后移至少有效期的三十分之一（默认三天）时才改写文件。所以一直在用的登录不会到期，闲置的登录在有效期后失效。续期只改写记录的到期时间，文件格式不变，旧网关也能读。会话 cookie 的 `Max-Age` 为 400 天（浏览器上限），登录是否有效以服务端到期时间为准。会话数到 10,000 上限时，最久没用的会话让位。启动时不恢复已过期记录，并从文件中清理。

退出登录、修改或重置密码、停用或启用账号、在所有设备上退出，都会撤销受影响记录并断开该账号的在线连接，然后才答复触发它的请求。网关账号页（`/admin`）每个账号的「停用」旁有「退出所有设备」；`POST /admin/signout` 用表单字段 `id` 执行，退出自己会回到 `/login`。管理台人员页用查看者自己的会话调用 `POST /api/admin/accounts/access`，表单字段为 `id` 和 `action`（`disable`、`enable` 或 `signout`）。账号会话撤销后答复 `{version:1,id,action,disabled}`；账号存储拒绝时答复 403 `{error:{code}}`，code 为 `forbidden`、`administrator_protected`、`account_protected` 或 `last_administrator`；账号不存在、动作不认识、或停用启用自己时答复 400。只有管理员能调用；只有主人能改主人或别的管理员。

网关因登录无效拒绝 `/studio`、`/api/muse/…`、`/api/admin/usage`、`/api/admin/accounts` 或 `/api/admin/studio-usage` 的请求时，答复 401 `{error:{code:'account_session_expired',reason}}`；`/api/muse/gen/…` 和 `/api/muse/video-projects/…` 仍用各自带中文提示的 `{code,reason}`。`reason` 取以下之一：`no_token`（没带 cookie 或 Bearer token）、`no_session`（本网关进程不认识的 token）、`session_expired`、`session_signed_out`（退出登录或 `/admin/control/lock`）、`session_revoked`（在所有设备上退出、修改或重置密码、被取消管理员）、`account_disabled`、`account_missing`、`not_admin`（只允许管理员登录的开发网关）。网关只在内存里记住每个 token 为什么失效，最多记会话容量那么多个，所以上次重启之前失效的 token 读作 `no_session`。

会话文件不存在是有效状态，网关以空会话启动，因此未增加新配置的部署仍可沿用原账号配置。旧网关进程中仅存于内存的会话无法重建，所以首次上线可能要求现有用户登录一次。启用持久化后签发的会话可跨后续网关重启和发布指针切换恢复。升级和回滚都应保留会话文件，且不得在开发与生产环境之间复制会话数据。

服务从 `MUSE_ASR_CONFIG` 指向的私有 JSON 文件读取配置。省略此变量即关闭 ASR，已登录的 ASR 请求返回 503。Linux 上该文件须为权限 0600 的普通文件，包含以下字段：

| 字段 | 用途 |
|---|---|
| `appId`、`accessToken` | 旧单应用的服务器专用凭据。使用资源池时，以 `defaultPoolId` 保留原应用；若同时提供顶层 `appId`，它必须与该资源一致。 |
| `providerKind` | 旧单资源默认值：`standard`（1.0）或 `flash`；显式资源分别声明版本。 |
| `resources`、`quotaGroups`、`defaultPoolId` | 资源声明 `poolId`、`appId`、私密 `accessToken`、`quotaGroup`、`maxConcurrentJobs` 及对应 `serviceVersion`／`resourceId`。组声明 `id`、共享 `maxConcurrentJobs` 及可选日额度；默认资源处理未提供用途的请求并保留旧归属。 |
| `routes` | 用途映射：`{ "subtitles": "flash", "screenplay": "standard-v2" }`；兼容时显式选择 `standard-v1`。混合池须使用这些服务类型并提供对应资源。 |
| `speakerDiarization`, `speakerDiarizationVersion`, `speakerLongAudioSeconds` | 剧本标准转写默认启用说话人分离，使用版本 `200`，以 180 秒区分短、长音频模式。可显式关闭或选择 `300`，后者不发送仅适用于 `200` 的模式。保留 `speaker_id`、`additions.speaker_id` 和实际 AUC `additions.speaker` 字段，别名冲突会使结果失败；编号区分同一任务内的声音，不能直接确定角色姓名。 |
| 组 `submitQps`、`queryQps` | 标准版提交与查询的独立频率，各默认 10；合计不超过 20 QPS。提交间隔从写入持久回执后开始计算。这两个值不表示在途任务数。 |
| 组 `rollingAudioWindowSeconds`、`maxRollingAudioSeconds` | 可选且成对配置的组时长上限，覆盖所有账号与版本。标准版部署使用 1,800 秒／1,800,000 音频秒，对应官方半小时提交 500 小时限制。 |
| `legacyAppId` | 用于迁移无资源字段收据的原应用 ID，默认取保留的顶层 `appId`。显式资源池存在旧收据时必须提供此归属，并与默认应用一致。 |
| `maxConcurrentJobs`、`maxQueuedJobs` | 全局工作线程上限与真实等待容量（默认 20）。旧线程默认 5 且不能超过 5；资源池按组与应用／服务组合计算容量，显式全局上限不得更大。标准版名额保留到完成，包括未知结果；连续确认终止失败时释放名额，不重提原任务。提供方排队超时 `55001011` 属于终止失败。等待队列满时返回 429。 |
| `requestRatePerMinute` | 每账号／IP 每分钟共享的 ASR 提交／状态请求上限，默认 60；须覆盖并发客户端轮询需求，不改变提供方提交／查询 QPS。 |
| `maxPendingUploadsPerAccount` | 每账号未完成上传上限（默认 4）；请求等待前次账号上传与额度预约后才暂存，超过上限返回 429。 |
| `storageKind`、`gatewayStorage` | 标准版存储：`tos`（旧默认）或显式 `gateway`。网关需要独立的绝对私有 `root`、路径严格为 `/api/asr/audio/` 的 HTTPS `baseURL` 及至少 32 UTF-8 字节的服务器私密 `secret`；极速版均不需要。 |
| `accessKeyId`、`secretAccessKey` | 服务器私密 TOS 凭据，仅标准版 `storageKind: tos` 需要。 |
| `bucket`、`region`、`endpoint`、`prefix` | 使用 TOS 时的私有桶、匹配区域的官方端点及以 `/` 结尾的临时前缀。 |
| `root` | 发布树外的私有绝对路径，保存按账号隔离的任务收据和短期暂存音频。 |
| `ffprobePath` | 服务器 `ffprobe`，核验真实编码和时长以执行限额。 |
| `timeoutMs`、`signedUrlTtlSeconds`、`pollIntervalMs` | 提供方／验证超时；覆盖媒体时长加一小时且不超过七天的签名期限；标准版查询间隔默认 5,000 毫秒，允许 1,000–60,000 毫秒。 |
| `queryBackoffMaxMs`、`queryBlockedRetryMs` | 标准查询失败从 `pollIntervalMs` 指数退避，默认上限 60,000 毫秒；已知 lifetime 额度及 HTTP 401／403 默认间隔 300,000 毫秒。两项均为不超过一天的正整数毫秒，前者不得小于查询间隔，后者不得小于前者。 |
| `maxAudioBytes`、`maxDurationSeconds` | 上传大小与时长上限；极速版逐请求另限 100,000,000 字节／7,200 秒，标准版时长不超过 18,000 秒。混合池可使用较长的标准版时长，同时保留极速版限制。 |
| `terminalQueryConfirmations` | 标准任务连续返回相同明确终止状态的确认次数，默认3次；随后失败并释放 worker。处理中或查询不可用会重置计数。 |
| `maxProcessingSeconds` | 标准任务提交后超过此秒数仍在处理（默认 21,600 秒）即报告 `uncertain`：供应商可能已受理并计费，因此收据保留原任务 ID、不表示可以重新提交，工作线程继续查询原任务。巡检对既没有工作线程在跑、也不在排队等工作线程的已提交收据应用同一上限。 |
| `maxDailySeconds`、`maxDailyJobs`、`maxActiveJobs` | 每账号计费上限；兼容字段 `maxActiveJobs` 保持 1，预约串行执行。已受理任务可按共享工作线程限制排队。 |
| `retentionSeconds`、`sweepIntervalSeconds` | 音频留存覆盖媒体时长加一小时；标准版留存不得超过下载签名有效期。清理间隔至少 60 秒且不超过留存时间。 |

标准版音频使用私有 TOS 或网关存储。TOS 上传前核验桶 ACL 与策略，只接受所有者授权及没有 Allow 语句的策略。对象使用私有 ACL，匿名 GET 必须返回 403，签名分段 GET 必须成功后才计费。预检失败留下失败收据，不提交提供方任务。网关存储在启动时检查私有目录，监听就绪后才恢复排队任务。

网关存储在账号鉴权前处理 `/api/asr/audio/` 的签名 GET／HEAD，禁止无签名读取。HMAC 绑定对象 UUID、期限与内容摘要，有效签名支持单段 HTTP Range，替换内容使旧签名失效。完成、静音或留存到期删除暂存文件并保留收据；反向代理转发该路由时不得记录查询参数（`access_log off` 或只记录 URI）。签名 URL 是临时下载凭据，无须 TOS 账号或客户端上传凭据。

账号鉴权 API 接受 `audio/mpeg` 与 `audio/wav`，计费前核验 MP3 或 16 kHz 单声道 PCM16 WAV。两个服务类型均持久排队，独立于提供方完成时间返回 202；排队显示为 `processing`。结果含以秒计的 `start`、`end`、`text` 及可选 `words`，省略空白词与零时长标点。极速版直接发送 base64 `audio.data`，不使用 URL 存储。启动恢复未提交的极速版工作；持久写入 `submitting` 后中断则转为 `uncertain`，不查询也不自动重提。无效响应仍保留未知，只有提交前失败允许重试上传。

标准 1.0 与 2.0 工作线程只提交一次，随后查询原任务直到完成或静音。标准任务处于处理中或未知状态时，活动的恢复工作线程占用应用／服务／组并发名额，重启后会恢复原任务的工作线程；状态读取不额外查询提供方。留存到期删除音频，但留存到期本身不授权另起计费请求，也不释放仍未解决的标准任务工作线程名额。已经结束但结果未知的极速请求保留原收据和计费身份，没有活动或重启恢复的本地工作线程；没有本地工作线程不证明提供方完成、取消或退款。日额度与滚动音频额度仍按收据账本计算。修改容量前核查未解决的提供方任务。缺 `providerKind` 的旧收据保持标准 1.0 语义，须保留原存储与服务定义。每份账本只运行一个网关，多个部署须分配共享额度；`close()` 停止受理与轮询并等待自身操作完成，不取消提供方任务。 网关收到 `SIGTERM` 或 `SIGINT` 时先停止新 ASR 上传，自身响应结束前保留签名音频及状态读取，随后关闭 HTTP 与模型监听器；重复信号共享一次关闭。账本 Worker 故障及所持有的留存清理故障在资源释放后报告；客户端上传被拒绝本身不会导致关闭失败。服务管理器的停止超时须大于最长提供方超时加上传与清理时间，强制终止不能保留尚未返回的极速响应。 提供方状态码 `20000002` 返回 `queued: true`，进入 `20000001` 识别中后清除该标记。标准请求把中文映射为 `audio.language: "zh-CN"`，自动识别使用 `request.enable_auto_lang`。请求显式关闭语义顺滑（`enable_ddc: false`），保留语气词和重复表达；剧本说话人分离使用配置的长短非会议模式，声音编号不等于角色姓名。

标准查询失败保留原收据，并持久保存连续失败次数与下次查询时间，重启后沿用。HTTP 429 明确指出 `qps` 或 `concurrency` 时，延后已声明共享额度组的查询；其他 429 只延后原应用／服务组合，防止一个耗尽额度的应用阻塞健康应用。提供方有效的 1–86,400 秒数字 `Retry-After` 优先于较短的配置间隔。缓存状态通过 `recovery.retry_after` 返回剩余秒数。`provider_diagnostic.quota_type` 仅保留识别出的额度名称（`qps`、`concurrency`、`audio_duration`、`audio_duration_saas`、`audio_duration_lifetime`、`text_words_lifetime`、`tokens_lifetime`），不返回响应正文；没有可识别额度消息的数字限制码保持未分类。已知 lifetime 额度返回 `recovery.next_action: "inspect_receipt"`，管理员须恢复原资源额度后才能恢复原任务；后台低频查询不表示额度会自行重置。鉴权错误也需要管理员检查。查询成功清除失败退避，不改变任务、应用、服务或计费预约。

状态读取或留存清理会把已过期、尚未提交的等待任务标记为 `failed` 并带上 `retentionExpired`，删除其暂存音频、释放等待预约，无须等到工作线程空闲。收据保留原任务身份，返回 `inspect_receipt`，不自动重试上传。受理、调度与等待任务过期处理串行执行；已派发的工作线程仍负责自身任务与清理。

网关启动时核验已有收据，并在内存中保留精简账本供受理和调度使用。收据原子替换成功后才更新内存账本；重启后仍以持久收据为准。留存清理仍会读取收据文件并报告无效数据，但无需清理的已完成收据不会进入受理队列。每份账本只运行一个网关，运行期间不要修改账本。

极速版对客户端允许的 `zh` 和 `auto` 都使用提供方默认语言检测，不发送显式语言选项。标准版中文转剧本请求使用提供方默认中英模型以保留说话人分离能力；旧标准版请求保留原有语言参数。

标准查询返回 45000006（来源音频下载失败）、45000092（任务不存在）或 55001010（任务超时）时，只有连续 terminalQueryConfirmations 次相同响应才记为 failed。保留原回执和任务 ID，已提交的失败 key 不再提交，已预留的计费额度仍保留；这不证明退款或实际收费结果。其他未知响应继续查询原任务。调度在每个账号内选择当前可用资源，避免被堵住的标准任务阻止该账号的快速转写。

### ASR 应用资源池

资源／组 ID 为稳定的小写 ASCII 标识；应用 ID 接受 ASCII 字母、数字、下划线与连字符，不允许前后空白。服务为 `flash`（`volc.bigasr.auc_turbo`）、`standard-v1`（`volc.bigasr.auc`）及 `standard-v2`（`volc.seedasr.auc`）。容量按 `(appId, resourceId)` 识别，同一组合的两个 key 须声明同组及同并发，key 不扩大组容量。只有供应商独立授予的资源组才扩大可用线程容量。标准版可在多个应用间共享一个保守资源组，该组上限与全局上限由部署显式配置；服务行数及 key 数量不证明独立的供应商额度。

可选 `X-Muse-Asr-Purpose: subtitles|screenplay` 选择服务器路由：字幕用极速版，混合池剧本转写默认标准 2.0，可显式配置标准 1.0。未提供用途时保留旧客户端默认路由；每个幂等键永久保留原用途，包括未提供用途，改变则返回 409。可选 `X-Muse-Asr-Service: flash|standard-v1|standard-v2` 在本服务器已有资源的服务里直接选一个，不走用途路由（别的值返回 400 `invalid_request`），同一个幂等键换服务返回 409。`GET /api/asr/services` 列出这些服务和账本按每小时音频收的列表价（`yuan_per_hour`，账本不收钱时为 null）、默认服务和用途路由。任务回报带核实过的 `duration_sec`；账本收钱时还带 `cost` `{yuan_per_hour, fen, yuan, state}`：任务结束前是 `quoted`，有音频地结束（完成或静音）是 `charged`（账本扣的就是这个数），失败是 `not_charged`、金额 0。路由变更只影响新键；等待容量与日额度独立，部署保留等待 30、每账号每天 1,000 任务／180,000 秒。组日额度按 UTC 日统一预约所有账号；滚动时长额度跨午夜计入未知计费及排队预约，在接受新计费收据前返回 `provider_rate`。

预约优先使用有空位的应用／服务；调度轮流处理账号，在可用资源内保留等待顺序并执行资源／组／全局限制。只有尚无提交时间戳的排队请求可以在核验共享日额度和滚动预约后，转到原服务版本的空闲应用；重新绑定先持久化再向提供方发请求。用途、任务 ID、音频摘要和预约时间戳不变；提交中、处理中及未知任务始终保留原应用和服务。启动先核验全部归属，再给旧收据补缺失绑定，原字段、提供方类型与未提供用途不变；缺应用字段时要求 `legacyAppId` 与保留默认资源一致，旧单应用代码不能恢复新绑定。资源缺失或应用／组／服务／存储变更会拒绝启动。存在收据时保留定义；私有账本字段不改变已发布 Session 数据。

响应保留旧状态值、可选 `queued: true` 和实际 `service_version`；带用途请求再增加 `purpose`。失败可报告 `provider_rejected`、`provider_unavailable` 或提交前的 `storage_unavailable`。可选 `provider_diagnostic` 只含校验过的操作、HTTP／提供方状态和固定原因 `timeout`、`transport`、`http`、`response`、`json`、`result` 或 `audio`；旧收据缺原因时仍省略。它还带：提供方自己的原文 `provider_message`（`X-Api-Message` 响应头，最多 200 个字符，链接写成 `<url>`，24 个以上连续的类密钥字符写成 `<redacted>`，控制字符换成空格）；火山的链路编号 `provider_request_id`（`X-Tt-Logid`，8–64 个字母、数字或连字符，提工单时用它）；`attempts`（上次正常答复以后失败的调用次数）；`first_failed_at` 和 `last_failed_at`（UTC 的 ISO 时间）；以及 `category`：`provider_arrears`（码 45000030——12-07 火山账户欠费时每个标准查询都回它，火山文档里没有这个码——或原文提到欠费、余额），`rate_limited`（HTTP 429 或 `qps`、`concurrency` 额度），`quota_exhausted`（别的额度类型，或原文提到额度、资源包），`auth_failed`（HTTP 401 或原文提到鉴权、令牌、密钥），`task_not_found`（码 45000092 或原文说任务不存在、已过期），`forbidden_unclassified`（以上都对不上的 HTTP 403），`unavailable`（HTTP 5xx、超时或连接失败）；哪一类都对不上就不带 category。正常答复会清掉诊断，次数重新算。一个任务的失败变了（原因、状态、码或原文不同）时，日志记一行 `[muse-asr] job <编号> pool <资源> <操作> failed (<原因>) http <状态> code <码> logid <编号> message "<原文>" body "<开头>"`，body 部分是提供方响应正文前 500 字节脱敏后的样子；正文从不进收据和响应，这一行也不写账号和链接。标准版提交或极速版识别收到 HTTP 429 时，`quota_type` 保留提供方明确返回且在白名单内的额度类型。仍须按原任务对账。`recovery` 说明支持的操作：查询原标准任务、等待当前极速响应、核查已结束的未知极速收据、使用结果，或用同 ID 恢复未提交上传；不授权再次付费提交。未知极速任务没有提供方查询能力，反复读取不变的服务器收据无法恢复丢失的同步响应。诊断不证明收费或退款；凭据、签名 URL、响应正文、原始异常与应用身份不进入响应。每个有收据的任务响应还带 `account_inflight`，即该账号尚未结束（含结果不明）的收据数；收据本身不保存这个字段。

账号自己的音频仍在暂存、持久收据尚未写入时，查询返回 `preparing` 和恢复动作 `wait`。此临时响应不代表已向提供方提交，也不会跨网关重启保留；上传失败后仍可能返回 404。

HTTP 拒绝保留 `error` 并增加 `error_code`：`queue_full`、`upload_busy`、`daily_quota`、`provider_rate`、`request_rate`、`server_draining`、`invalid_request` 或 `idempotency_conflict`。队列／上传上限与排空状态带 `Retry-After: 2`，滚动额度给出最早重试间隔；提交与查询共享每账号／IP 每分钟 `requestRatePerMinute` 次限制（默认 60），超出带 `Retry-After: 60`，日额度不带 `Retry-After` 响应头。`daily_quota` 的正文另带 `retry_after`（到下一个 UTC 日的秒数）和 `quota: {scope, unit, used, limit}`：`scope` 是 `account`（本账号）或 `service`（所有账号共用的应用组），`unit` 是 `jobs`（个数）或 `audio_seconds`（音频秒数）。任务回包带 `submitted_by: {account_id, session?}`（`session` 是提交时的 `x-muse-session` 请求头，1 到 64 个 `A–Z a–z 0–9 _ . : -`）；音频发给服务商后带 `submitted_at`，任务变成 `complete`、`silent` 或 `failed` 后带 `finished_at`，都是 ISO 8601 UTC；在这版网关之前结束的任务没有 `finished_at`。未受理上传在容量恢复后沿用原 ID；已受理或未知收据须对账，不以新 ID 重提。

`GET /api/admin/asr/diagnostics` 只允许已登录且短时提升权限仍有效的管理员访问，并把访问写入管理员审计日志。审计持久化后重新核验授权；已取消的请求不读取诊断。响应禁止缓存，只包含内存聚合数量和配置上限：active、worker 与 waiting 占用，按服务版本和额度组汇总的使用量，标准版未解决任务的年龄桶，以及本次网关进程启动以来的 `queue_full` 类别。该接口不读取或修改收据，也不返回账号、任务、应用、音频、路径、提供方响应或凭据数据；网关重启后计数清零。

凭据值不得进入 Git、systemd `Environment=`、桌面设置、日志或模型工具结果。开发环境和正式环境都通过 `MUSE_KB_VAULT` 与私有 `MUSE_KB_SECRET` 文件启用知识库机器端点。`MUSE_KB_DOCUMENT_GRANTS` 指向由管理员维护、位于可写共享 vault 和编辑器可写目录外的普通 JSON 文件；在 POSIX 上，用户组和其他用户不能写入该文件。未设置文件路径时，不授权任何共享文档。网关在检索或阅读前核对每份共享文档的完整 SHA-256。不能仅凭开发 vault 的文件数量或标题把它复制到正式环境。未配置知识库时机器端点不存在；启用后，未鉴权的 `/api/kb/mcp` 请求返回 401。

启用知识库的网关启动前，须把 `MUSE_KB_USER_ROOT` 指向共享 vault 外已存在、仅所有者可访问的绝对目录。目录缺失、权限过宽或与共享 vault 重叠会阻止启动。已登录账号每次可用 `ingest_script` 提交 1–12 段复核后的 Markdown 剧本；请求上限为 2 MiB，单段上限为 400,000 字符。每段的标题、项目相对来源标识与不可变正文按稳定账号 ID 分开保存；结果逐项报告已写入、已存在或失败。账号可通过 `search`、`read` 和 `read_opening` 阅读自己的 `private/SRC-...` ID；其他账号和机器令牌不能读取这些私有 ID。Muse 召回使用目录、全文关键词和页面链接；MCP 端点不调用语义向量。此工具不上传视频二进制。桌面端使用前，服务器须完成部署和配置；只发布源码不会启用此功能。

桌面模型调用复用网页版的账号会话和全局模型目录。`GET /api/desktop-models/providers` 返回公开元数据；`POST /api/desktop-models/:provider/chat/completions` 接受会话令牌作为 Bearer 凭据，并要求已配置的公开 Origin。上游密钥始终保留在服务器。私有目录中的 `zhipu-official` 凭据数组在桌面和云端工作间路由上都使用[共享模型 Key 资源池](#model-key-pools)。单个凭据及其他供应商对已认证请求不设置 Muse 自有的每账号或共享并发上限；Desktop 路由没有 Muse 模型请求频率限制。上游供应商限流与模型输出上限仍然有效。退出登录、账号撤销、会话过期与客户端取消会中止所属请求。由凭据检查造成的拒绝会带 `x-muse-auth`：`upstream` 表示供应商拒绝了网关自己的凭据，`session` 表示本人的 Muse 登录已结束，`missing` 表示这条路由还没配凭据。这个头说明哪一项检查失败，让桌面端照实报告：登录结束和未配凭据都不算供应商故障，因此也不按供应商故障重试；供应商以余额不足拒绝时仍是普通的供应商回答，不带这个头。其他回答都不带它。桌面模型请求因为 Muse 登录被拒时，每个客户端每小时记一行 `[muse-accounts] refused …`，每小时最多记 1000 个客户端：写明原因（没登录、登录不认识或已过期、账号不存在或已停用、账号变动结束了登录）、令牌 SHA-256 的前 10 位十六进制（从不写令牌本身）、`x-real-ip` 地址和 user agent。启动网关前删除已移除的环境设置 `MUSE_DESKTOP_MODEL_MAX_ACTIVE` 和 `MUSE_DESKTOP_MODEL_MAX_TOTAL`；存在这些设置会拒绝启动并给出迁移提示。

全局目录中的各模型可将 `defaultReasoningEffort` 声明为其 `reasoningEfforts` 映射中已启用的键。两条转发路径只在请求未提供 `reasoning_effort` 时将默认档位映射成上游值；请求显式选择的受支持档位优先。未配置默认档位时保留提供方默认行为。GLM-5.3 请求通过 `clear_thinking: false` 在工具续接时保留思考，关闭该模型思考的请求会被拒绝。Gemini 模型（上游模型 ID 按 `/` 分段后最后一段以 `gemini-` 开头）遇到工具参数定义里有非字符串的 `enum` 值时，会以 HTTP 400 拒绝整个请求，报错指向 `enum[0]` 和 `TYPE_STRING`；因此两个中转在转发给它之前删掉每个这样的 `enum`，并在该定义的说明末尾追加 `Allowed values: <JSON 数组>.`。工具收到参数后仍会自行检查，发给其他模型的请求逐字节原样转发。配置中的 `maxTokens` 为省略输出上限的请求提供默认值并限制更大的请求，显式更小的上限保持原值。直接编辑私有目录文件后须重启网关；管理员设置更新实时生效。

上游拒绝通过固定的 `error.code` 与 `error.message` 区分认证、额度、限流、上下文、输出上限和无效参数。提供方内容审核的拒绝为 `content_filter`，`error.reason` 为 `image`、`text` 或 `input`；提供方点名图片时另带 `error.image_index`（提供方从 0 起的序号，只有数字）。413 或因请求体大小被拒为 `payload_too_large`，带 `error.request_bytes`（转发的字节数）；请求体超过 24 MiB 时中转自己以 413 `payload_too_large` 拒绝，带 `error.limit_bytes`。其他 `invalid_request_error` 在提供方指明原因时还带 `error.reason` 和该原因的固定文字：`empty_content`、`tool_sequence`（工具调用没有对应结果）、`image` 或 `parameter`。分类最多读取 64 KiB，提供方控制的诊断和凭据不会返回。仅提及额度而未说明耗尽，不会归为额度耗尽。上游 429 拒绝会保留经验证的整数 `Retry-After`。未知服务器失败返回通用错误；结束原因 `finish_reason: length` 仍报告输出截断。

桌面端直连供应商已移除：网关从不向客户端发送供应商地址或密钥，`GET /api/desktop-models/access` 和 `/api/desktop-models/zhipu-official/leases` 不再存在。`MUSE_DESKTOP_MODEL_TRANSPORT` 取 `relay` 以外的值，或存在已移除的 `MUSE_ZHIPU_DIRECT_TOKEN_MS`、`MUSE_ZHIPU_DIRECT_REQUEST_MS`、`MUSE_ZHIPU_DIRECT_CHECK_MS`、`MUSE_ZHIPU_DIRECT_GRACE_MS` 和 `MUSE_USAGE_RATE_PER_MINUTE` 时，启动会拒绝并给出迁移提示；部署前删除这些设置。曾以 `direct` 运行的网关已把真实供应商密钥分发给所有已登录的桌面端，因此要在各供应商处轮换这些密钥：在此之前，网关之外的副本仍然有效。账号文件旁遗留的 `model-direct-leases.json` 不含密钥，可以删除。

选定的 Muse 账号目录供应官方 DeepSeek Flash、V4 Pro，七个云映模型（包括 GLM-5.3-Flash），以及 [`selected-models.mjs`](selected-models.mjs) 定义的智谱官方 GLM-5.3-Flash 与 FlashX。DeepSeek 和智谱分别使用官方 Chat Completions 路由；云映路由沿用运营者现有 API 根地址。各路由使用独立的服务器凭据引用；用户登录 Muse 后无需填写供应商密钥。桌面端的自定义供应商与独立 Codex 订阅各自保留其凭据与目录。准备这份目录不会部署或启用它。

对外公开的目录比这份目录更窄：`selected` 策略只列出 `MUSE_PUBLIC_MODEL_IDS` 里的条目（逗号分隔，1–64 个互不相同的条目，按显示顺序；每条是 `<路由>/<模型 id>`，或是 `jubian` 路由下的裸 id；路由按它第一次出现的顺序排列，第一个模型是默认），没设时是 `jubian` 下的 `deepseek-v4.1-flash`、`deepseek-v4.1-flash-abliterated` 和 `gpt-6-astra`，名称都是各自的 id；写错的值会让网关启动失败；`MUSE_PUBLIC_MODEL_ROLES` 给公开的模型写一行用途（`|` 分隔的 `<条目>=<用途>`，每条用途最多 80 字），作为该模型的 `description` 公开，客户端和 Muse 选模型时能看出每个模型用来做什么；`MUSE_TEXT_ONLY_MODELS`（逗号分隔，条目写法同上）里的模型不管目录写的输入类型是什么，都公开成只收文字，Muse 发请求前会去掉图片，不会再被上游以 400 拒绝；它从不列出原生 DeepSeek 部分，也不列出其他路由或 id。未列出的路由仍会处理请求，因此在目录移除它之前，用它保存的选择仍有回复。`missingPublicModels` 会报告目录缺少公开 id 中的哪几个；一个一个都没有的目录会公开空清单，所以切换发布前先运行它。`selected-models.mjs` 生成的路由对应云映和智谱，不再对外公开。

标准登录账号可以主动使用 `POST /api/desktop-models/<route>/direct/chat/completions` 只向配置的上游尝试一次；退役、合池、自动选线、型号重映射、缺失或非原生转发返回 409 `direct_route_unavailable`，受限试写登录仍遵守原规则且不能使用此路径。登录、来源、取消、账务、额度和用量检查与普通聊天相同；固定线路既不进入模型链，也不对连接失败重试，不约束供应商内部处理或后补。旧网关返回 404，不能自动改用普通路径重发。

模型链：`MUSE_MODEL_FALLBACK_CHAIN` 按主人定的顺序列出 2–16 个条目，写法同 `MUSE_PUBLIC_MODEL_IDS`。请求链里的某个模型时，如果供应商因为凭据、余额、通道、限流、内容审核或上下文长度拒绝，或回 5xx，或回了 HTTP 200 却到结束都没有任何文字、思考、工具调用、结束原因或错误（代码 `empty_answer`；这样的模型开始回答之前，客户端收不到任何内容），或在回出任何内容前连接失败，就交给链里的下一个模型，一路往下；带图的请求跳过只收文字的模型，当前标为暂不可用的模型放到最后再试。由后面的模型回答时，回复带 `x-muse-model-answered: <模型>`，请求元数据在 `model_fallbacks` 里列出跳过的模型（每一条带着那次尝试的状态码、网关判定的跳过原因、剧变请求编号和去掉密钥的 `upstream_error`；空回答那一条还带着那次尝试的 `usage`），日志里每跳过一个模型写一行 `[muse-model-chain] passed over <模型> (<状态码>, <原因>); trying <下一个>`，、在 `answered_model` 里写回答的模型；最后一个模型的拒绝照旧回给客户端。`MUSE_RETIRED_MODEL_IDS`（要先有模型链）列出从清单里撤下的模型：它们仍留在目录里，带 `unavailable: {reason: "retired"}`，这样已保存的会话还有可调用的模型；请求它们时由链的第一个模型起依次回答。不设时一切照旧。

运行 `node services/muse-accounts/prepare-selected-models.mjs`，通过 `--source` 和 `--output` 提供绝对路径；输出必须位于仓库与分发目录之外。源文件是现有版本二私密模型目录（`MUSE_MODEL_CONFIG` 加 `.native`）；新输出的父目录必须已存在，且仅所有者可访问。DeepSeek 密钥从仅所有者可读的 `--deepseek-key-file` 或运营者进程的 `DEEPSEEK_API_KEY` 读取。单个独立智谱密钥可由运营者 `MUSE_ZHIPU_API_KEY` 提供，多个密钥可通过 JSON 数组环境变量 `MUSE_ZHIPU_API_KEYS` 提供；仅所有者可读的 `--zhipu-key-file` 支持每行一个密钥，单行仍保持单值行为。现有私有目录中的 `MUSE_ZHIPU_API_KEY` 同样可以是单值或数组。云映通常沿用唯一明确的现有端点和凭据，也可通过 `--yunying-base-url`、`--yunying-key-file` 或运营者 `MUSE_YUNYING_API_KEY` 覆盖。继承和覆盖始终保留已验证的云映来源站点；其他供应商的相同模型 ID 不授权复用凭据。命令以排他创建方式生成 0600 候选文件和原文件的精确 `.source-backup`，不修改源文件。已有输出会被拒绝；仅打印模型 ID、修订号及文件摘要，候选文件和备份不得提交或打包。

部署前必须将当前源文件与收据的 `sourceSha256` 比对，保留私密备份，再原子替换服务器 `.native` 文件并重启网关。报告可用前，应核查登录后的目录并实测工具连续调用。回滚时还原精确私密备份并重启网关。此次替换会撤回其他全部共享模型；已有会话若选中了撤回模型，必须重新选择可用模型。选定容量和输出预算见[模型预算表](#selected-model-budgets)，上游限制仍然有效。准备的目录不添加并发上限。

<a id="model-key-pools"></a>
### 模型请求诊断

两个模型中转入口将 `x-muse-client-request-id` 严格校验为 UUID，并为每次 HTTP 请求生成独立的 `server_request_id`，通过 `x-muse-server-request-id` 返回。诊断把这些标识关联到收到与转发的请求字节数、请求与实际模型 ID、HTTP 状态、长度受限的响应标识、提供方原始结束原因及可用的数值用量。客户端标识重复可能表示 SDK 重试，不代表同一次 HTTP 尝试。

有界响应观察器保持转发字节不变，记录是否看到了 `[DONE]`、普通 EOF、取消或传输错误。元数据过大或格式无效时保持不可用，不作为语义核对成功。诊断不包含请求和响应正文、凭据、Cookie、完整标头或异常原文；例外是上游拒绝后的 `upstream_error`：提供方的 `code`、`type` 和 `message`，先将已知凭据替换为 `<redacted>`，再分别截断至 64、64 和 120 个字符，只留在服务器日志里，不进用量账本，也不回给客户端；每次拒绝还在日志里写一行 `[muse-model-relay] upstream status <状态码> for <发出的模型> (<网关判定>[/<细分原因>]; upstream code <供应商错误码>; request id <请求编号>)`，只写格式固定的值；供应商给出自己的请求编号时（剧变的 `X-Oneapi-Request-Id`，也是剧变逐条扣费记录的键），诊断记录（服务器日志里的 `[muse-model-metadata]` 行）把最后一次供应商尝试的编号记为 `upstream_request_id`，`supplier_attempts` 里每次尝试各记自己的编号；用量账本的结果把最后一次尝试的编号记为 `upstreamRequestId`；剧变出图任务完成时把它记在 `units_json` 的 `upstream_request_id` 里，剧变拒绝或回了不能用的结果时记在那次尝试的 `attempts_json` 条目里；不保存原始请求或 SSE 正文，不证明稿件质量，也不改变准入、重试与计费。网关改动的部署与桌面构建分别进行。

流式请求的服务端日志中，`timing_ms` 以网关开始观察请求为起点，单位为毫秒。可比较首次和末次转发（`first_dispatch`、`dispatch`）、末次上游响应头（`upstream_headers`）、观察到的首个响应体字节（含心跳，`first_byte`）、中转放行（`accepted`）、首次推理、工具调用和非空白正文（`first_reasoning`、`first_tool`、`first_text`）以及记录结束（`finished`）。只有 `queue_wait` 是单独的耗时，表示实际测得的 Key 名额等待时间。缺值表示未知，不是零。换路后，响应标识、结束标记和输出时间只对应最后一次尝试。若换路后没有再发出请求，日志的 `timing_ms` 只保留 `first_dispatch` 和 `finished`。中转支持开头的 UTF-8 BOM 和 CR、LF、CRLF 分隔符，不必等下一个事件才放行首段回答。若同一块数据里有完整事件，后面紧跟完整的 `[DONE]` 事件，中转会在上游关闭期间先转发前面的完整事件。关闭完成后才转发结束事件，期间若请求已撤销，就不再转发结束事件。这些时间不代表屏幕显示时间或整轮对话耗时。

### 模型上游连接

模型转发和接口探测只把供应商主机解析为公网 IPv4 地址，并连接第一个结果。`MUSE_MODEL_DNS_CACHE_MS`（默认 30000，范围 0–300000；0 表示不复用）按主机复用已校验的结果；解析失败和非公网结果不缓存。解析失败在诊断 `error_code` 中保留解析器错误码，如 `EAI_AGAIN` 或 `ENOTFOUND`；非公网结果报告 `ERR_MUSE_NO_PUBLIC_IPV4`，不重试。

新连接在解析、TCP 连接或 TLS 握手阶段失败、尚未发出任何请求字节时，网关等待 `MUSE_MODEL_CONNECT_RETRY_DELAY_MS`（默认 250，范围 0–5000）后重新解析主机并重试一次。`MUSE_MODEL_CONNECT_RETRIES`（默认 1，范围 0–1）设定重试次数。TLS 握手完成后、复用的长连接上、收到上游 HTTP 状态后或请求取消后的失败一律不重试，因为供应商可能已收到并计费。重试过的请求在诊断记录中增加 `connect_retries` 和 `connect_retry_error_code`。取值无效时网关启动失败。启用 DeepSeek Flash 供应商路由时，第一条线路的连接前失败改走另一条线路，不重试同一线路。

### DeepSeek Flash 供应商路由

将 `MUSE_DEEPSEEK_FLASH_ROUTING` 指向私有 JSON 文件，即可提供一个 DeepSeek V4.1 Flash 入口。`jubian` 和 `bailian` 各包含私有模型目录中的 `provider` 和准确的 `model`。剧变使用 `https://gw.jubianai.net` 与 `deepseek-v4.1-flash`，百炼使用阿里云百炼工作空间端点或 `https://dashscope.aliyuncs.com`，路径为 `/compatible-mode/v1`，模型为 `deepseek-v4.1-flash-1017`。两条线路各自需要可用凭据。统一入口公布两条线路共同支持的能力。

```json
{
  "jubian": { "provider": "jubian-flash-upstream", "model": "deepseek-v4.1-flash" },
  "bailian": { "provider": "alibaba-bailian", "model": "deepseek-v4.1-flash-1017" },
  "hide": []
}
```

桌面模型目录隐藏两条源线路及可选 `hide` 中列出的模型。网关把 64 位小写十六进制 `x-muse-model-session` 限定在已验证的账号内。旧客户端按账号固定线路。开始向客户端发送数据前遇到可重试故障，网关可以尝试另一条线路一次，对方接受后该会话固定到新线路。已接受的切换保存到账号文件旁的 `deepseek-flash-affinity.json`。会话路由标识留在网关。已向客户端发送的流不会触发供应商切换。

用独立网关、账号存储与模型目录测试。在测试目录的 `jubian-pro` 供应商下添加 `deepseek-v4-pro`，即可使用 DS Bot 的默认 Pro 档案。Flash 环境变量与 DS Bot `taskRouting` 配置分别启用对应功能。

### 剧变自动选模试点

运行 `node services/muse-accounts/prepare-selected-models.mjs --source <私有目录文件> --output <私有试点文件> --append-jubian-tested <凭据引用>` 可以准备单独的原生模型目录。凭据引用须已在源目录中绑定到剧变供应商。命令保留源文件、凭据绑定、现有模型和默认选择。新增的 `jubian-tested` 线路将试点名单中的模型请求发往剧变。用独立网关和测试账号加载输出。在 DS Bot 配置中设置 `taskRouting.enabled: true` 和 `taskRouting.mode: auto` 即可启用自动派单。

### 模型 Key 资源池

智谱数组凭据让桌面和云端工作间请求共用一个网关并发池，由 `MUSE_ZHIPU_KEY_CONCURRENCY`（默认 20）、`MUSE_ZHIPU_QUEUE_LIMIT`（1000）和 `MUSE_ZHIPU_QUEUE_TIMEOUT_MS`（120000）配置。队列满或等待超时会在调用供应商前失败；领取结果不明时不会自动重试。

流式中转原样转发字节，直到完整的 SSE `data: [DONE]` 事件，随后关闭上游响应和请求，并在下游发送完成后释放名额。仅收到 `finish_reason` 不会结束转发：后续工具调用片段、其他候选回复和用量仍然保留。支持分片 UTF-8 以及 LF、CRLF 和 CR 事件分隔符；最后一个 CR 立即结束事件，已收到的可选 LF 一并保留。不含 `[DONE]` 的流仍在普通 EOF 时结束；非流式 JSON 保持不变。已转发响应的 `Server-Timing` 字段仅包含耗时：`gateway-queue` 表示使用 Key 资源池时的名额等待时间，`upstream-headers` 表示从发送请求到收到上游 HTTP 响应头的时间，包含建连。这两项都不是模型首 token 延迟，也不包含请求内容、账号标识或凭据。

## Desktop website access

网关入口默认使用 `MUSE_WORKSPACE_MODE=desktop`。桌面安装通过 `/api/desktop/connect` 连接。没有有效登录的连接只完成握手，收到 `{"type":"rejected","reason":"login-invalid"}` 后以关闭码 1008 关闭。只有这一帧会暂停重连：较早的桌面端停止重连，带 `remoteRejectedRetryMs`（见 [muse-account](../../packages/host/muse-account/README.zh.md)）的桌面端等这段时间后再试。网关因其他原因关闭隧道时用带编码的关闭帧，桌面端会重连：控制消息格式错误用 1007，处理消息失败用 1011，登记电脑失败用 1013，网关停机用 1012。网关对每条被接受、被断开或被拒绝的隧道记一行日志（`desktop up`、`desktop down`、`desktop refused`），写账号编号、电脑编号、原因和连了多久，不写电脑名称和登录信息。`desktop up` 和 `desktop refused` 还写来源地址，被替换的隧道在 `desktop down` 的原因里写替换它的连接的地址。其他 WebSocket 路径没有登录时仍回 401，被拒的升级请求和被拒的普通请求一样，每个客户端每小时记一行 `refused`。`MUSE_DESKTOP_REFUSED_RATE_PER_MINUTE` 限制同一来源地址每分钟被拒的次数（默认 120，范围 1–10000），同一分钟内再连回 429 和 `Retry-After: 60`。浏览器登录后，`/` 在仅一台电脑在线时自动进入；多台或没有电脑在线时显示电脑选择页。`/computers` 始终打开选择页，显示账号所属电脑的名称、操作系统、在线状态和最近连接时间。普通浏览器访问不会启动云端 agent。显式设置 `MUSE_WORKSPACE_MODE=cloud` 可保留云端工作间；`createAccountServer` 库工厂为兼容现有调用者，仍保留该默认值。

显式管理员账号上下文在独立口令提升权限后，使用 `MUSE_RUNTIME_SOCKET` 指定的既有运行时 broker（默认 `/run/muse-runtime/broker.sock`）。普通桌面接口既不启动云端工作间，也不延长其活动时间。每个管理员上下文仍绑定其登录、目标与到期时间；其他账号或后续登录不能复用该授权。这些上下文不会改变用户的桌面绑定。

桌面用 Muse cookie 和安装 UUID 认证，并发送电脑名称和操作系统。不同安装可以同时连接。同一 UUID 重连时，仅替换该安装的旧连接。账号存储保留离线电脑，并兼容旧 `desktopDeviceId` 记录；旧客户端使用基于 UUID 的名称。电脑列表只显示当前已登录且在线的安装。重设密码、停用、退出与过期会撤销对应连接。浏览器退出仅关闭自己的观察，不会让单独登录的桌面退出。

HTTP 上传、事件流、Range 响应和原生 `/api/remote.mux` 数据帧按段确认。浏览器取消仅移除本地代理，桥接不会重放请求或取消 Agent 轮次。桌面注入自己的私有 Host cookie，以及其 Host 监听地址的 Origin（桌面端为回环地址），保留 Host 信任校验。账号、模型、ASR、Wiki 和反馈接口仍由网关处理；设置与自定义模型提供者属于桌面。每个浏览器标签页通过 `/desktop/<installation-UUID>/` 请求资源、HTTP 接口和原生 WebSocket。网关检查账号归属，并在转发前去掉前缀。多台电脑在线时，未选择目标的请求以 `desktop-selection-required` 失败。工作区、文件和会话仍属于各自电脑。`desktopRelayOptions` 工厂参数配置传输限额与 `maxDevices`（默认每账号保留 20 台安装）。达到上限时，新安装替换最久没上线的那台离线安装；保留的安装都在线时拒绝新安装，网关日志记 `MUSE desktop registration failed for account <id>`。同时设置 `MUSE_OWNER_ACCOUNT_ID` 与 `MUSE_CLOUD_BOT_DEVICE_ID` 时，桥接只接受主人账号连接这台安装；其他账号在登记前被拒并记入日志，这台电脑不会进入其列表。

桥接每隔 `heartbeatIntervalMs`（15 秒）向在线桌面发送 Ping；`heartbeatTimeoutMs`（30 秒）内没有 Pong 时，将桌面标为离线并关闭浏览器的观察连接。选择页与入口页面可见时每五秒查询状态。聊天页显示当前电脑；**切换电脑** 在新标签页打开选择页，保留当前标签页。另一台电脑在线时，断线标签页仍等待原来的 UUID。断线与登录过期提示会保留当前工作区和未发送内容；重连移除提示，不刷新页面。只有完整、未压缩的入口 GET 页面会加入观察脚本；HEAD、部分响应、压缩内容和事件流保留原始字节。本地 Host 响应或 WebSocket 升级失败只结束对应浏览器请求，桌面控制连接保持可用。

手机入口使用所选电脑的 `/desktop/<installation-UUID>/?mobile=1` 地址。电脑选择与重连会保留手机模式及所选安装实例。相对 manifest、启动地址和作用域让添加到主屏幕的入口绑定这台电脑；媒体 Range 请求与 Bot 事件流使用同一个经过账号认证的挂载路径。

桌面模式需要 TLS 反向代理把 WebSocket 转发到此进程。仅安装客户端不会切换已部署的网关。本地集成与 Chromium 测试验证了电脑选择、独立标签页、隔离、Range 播放、取消与撤权；生产手机登录和反向代理仍需要部署验证。

浏览器表单页使用 `Referrer-Policy: same-origin`，使同源导航 POST 保留 Origin 供 CSRF 校验。跨源与 null 源写入仍被拒绝。仓库安装为该夹具提供 `ws`；独立网关部署仍安装此目录自身的依赖。从仓库根目录运行 `node --test services/muse-accounts/desktop-{devices,remote,tunnel}.test.mjs` 验证传输和存储；构建 Host、Client 与 Web 后，运行 `pnpm exec vitest run --config vitest.web.config.ts apps/web/tests/muse-multi-computer.e2e.ts` 检查登录、标签页、草稿和响应式页面。

## Muse LLM Wiki

Muse LLM Wiki 通过既有 `/api/kb/access` 接口复用当前 Muse 登录，不需要用户 API Key 或新的存储根目录。Muse 主模型通过 MCP 阅读原始资料并综合为相互链接的 Markdown；网关不运行第二个模型。检索使用目录、全文关键词和 Wiki 链接。网关启动忽略 `MUSE_KB_EMBEDDING_*`、`MUSE_KB_VECTORS` 和语义评分变量；既有向量文件仅作为归档保留，不会打开。兼容的 `search` 和 `ingest` 也不调用嵌入。

| 范围 | 所有权与 ID |
|---|---|
| `private` | 默认范围，仅当前账号可用。原件使用 `private/SRC-...`，页面使用 `private/wiki/concepts/...`。 |
| `project` | 当前账号与安全的 `project_id` 共同限定范围；ID 以 `project/<project_id>/` 开头。项目 ID 不能选择其他账号或磁盘目录。 |
| `shared` | 沿用管理员按完整字节摘要维护的授权。原件 ID 仍为 `SRC-...`，页面 ID 仍为 `wiki/...`。 |

使用 `wiki_capture_source` 保存 Markdown 原件并建立来源页提纲；重复入库返回既有不可变来源 ID。`ingest_script` 保留已复核剧本校验，并尝试建立相同的来源页，结果提示模型继续综合。提纲的状态是 `skeleton`，仅包含预览，不表示资料已完成分析。共享入库要求管理员账号；原件须获授权后才能阅读或总结。

使用 `wiki_directory` 浏览 ID 和修订号，使用 `wiki_search` 进行全文匹配，使用 `wiki_read` 每次阅读 6,000 字符，并跟随 `next_start` 续读。共享范围的 `wiki_search` 和兼容的 `search` 对最大 4 MiB 的受支持文件匹配完整获授权正文。共享资料的开头阅读授权仍限制为 24,000 字符。私有与项目来源读取既有不可变来源包；`read` 和 `read_opening` 继续接受旧私有来源 ID，`read` 也接受私有 Wiki 页面 ID。`wiki_status` 返回账号、配置状态、私有或项目数量，以及通过校验的共享数量。

阅读有关原件后使用 `wiki_write_page`，传入范围内的 `page_id`、标题、综合后的 Markdown、`expected_revision` 和 `citations: [{id, start, end}]`。引用偏移按 Unicode 字符计算；每个范围最多 6,000 字符，并且须指向可读取的原始资料。保存的引用包含原件完整 SHA-256；展示的摘录从当前仍获授权的原件重新生成。派生正文最多 100,000 字符。新页面的期望修订号为 0；既有页面使用读取或目录结果返回的修订号。既有的 `[[concepts/name]]`、`[[entities/name]]` 和 `[[sources/SRC-...]]` 支持带目录的链接导航；目标缺失或歧义会拒绝写入。先建立目标页面，再添加指向它的链接。

`wiki_history` 列出不可变的编号修订；`wiki_read` 接受历史 `revision`。更新旧页面时，完整旧正文保存为修订 0。进程锁和修订号检查拒绝重叠或过期写入；重读当前页面并合并后再重试。若 Markdown 投影写入失败，已提交的修订仍为权威数据，写入结果返回 `projection_pending`。崩溃进程留下的锁须由管理员检查。`wiki_links` 返回向外链接、反向链接和引用，并标明截断数量。

普通账号不能写入共享资料；兼容的 `ingest` 即使使用机器令牌，也要求管理员账号。管理员可依据获授权原件建立共享页，或更新当前完整字节已获全文阅读授权的既有页面。每次共享页面写入都返回 `grant_update_required` 和新摘要；管理员更新外部授权文件并重启网关后，账号才能读取新字节。共享历史修订仅在完整字节与当前授权摘要相符时可读。写入不会扩大账号权限。

`wiki_migration_preview` 报告旧页面、已有原件和缺少提纲的来源，不重写原件、不移动数据、不建立授权，也不宣称已完成综合。既有来源 ID 和管理员授权继续有效。链接索引、解析、Unicode 标题归一化和来源页提纲改编自 `@zosmaai/pi-llm-wiki` 0.6.3；[锁定记录](wiki-upstream.json) 保存来源文件的精确摘要，[MIT 许可](wiki-upstream.LICENSE) 保留其版权声明。系统不加载 Pi 宿主钩子、QMD 或上游模型执行流程。

保存原始资料前拒绝链接指向的存储目录；判断重复资料时核验原文字节。

`wiki_record_project` 在当前账号私有 Wiki 登记计划或实际参与内容。稳定 `project_key`（最多 75 个 ASCII 字符）与 `contribution_id` 用于更新和重试；不同账号可以使用相同标识，记录仍相互隔离。工具保存不可变依据，写入带引用的参与详情并读回，再更新可浏览的项目概览。`synced` 确认两页都已同步；`partial` 表示详情已保存，须用同一记录重试概览。状态来自 Agent 汇报（`completion_basis: "agent-report"`），不独立核验产物。被外部修改的参与页保留，须先解决冲突。

`wiki_project_portfolio` 分页返回参与项目和阶段状态统计，或某项目的工作摘要、状态与产物引用。普通账号会话仅查看本人记录。将 `MUSE_KB_PORTFOLIO_READERS` 指向管理员维护的外部 JSON 文件，内容为 `{ "version": 1, "accountIds": ["<16 字符账号 ID>"] }`，可授权指定、已启用的账号读取其他启用账号的参与记录。文件须为常规文件，位于两个 Wiki 根目录之外；POSIX 上不得允许组或其他用户写入。未设置时不授予跨账号权限；无效配置会停止启动。一般管理员和机器令牌不会自动获得组合权限。结果不返回原始资料、会话或其他私人 Wiki 页面；此授权不会把私有项目变成共享知识。

<a id="selected-model-budgets"></a>
## Selected model budgets

`prepare-selected-models.mjs` 生成含十一款模型的私有目录，不执行部署。[GPT Sol](https://developers.openai.com/api/docs/models/gpt-6-sol) 与 [Astra](https://developers.openai.com/api/docs/models/gpt-6-astra) 使用 1,050,000 上下文与 128,000 输出 tokens；[Claude Opus 5.5/Fable 5.1 与 Sonnet 5.5](https://platform.claude.com/docs/en/models/overview) 使用 1,000,000 上下文与 128,000 输出 tokens。[Gemini 3.1 Pro](https://ai.google.dev/gemini-api/docs/models/gemini-3.1-pro-preview) 使用 1,048,576 上下文与 65,536 输出 tokens；云映目录为该模型声明文本和图像输入。[GLM-5.3-Flash 与 FlashX](https://docs.bigmodel.cn/cn/guide/models/vlm/glm-5.3-flash) 标注 1M 上下文、128K 输出及文本和图像输入；目录分别声明 1,048,576 上下文与 128,000 输出上限。云映 Flash 沿用供应商默认思考档位；智谱官方 Flash 与 FlashX 默认使用 `max` 并开启思考。官方 [DeepSeek Flash/Pro](https://api-docs.deepseek.com/api/create-chat-completion/) 使用 1,048,576 上下文与 393,216 输出 tokens。GPT 与 DeepSeek 默认使用低思考档位。这些是模型规格，不保证云映开放了上游全部能力。部署前须验证所配置的接口；短回复不能证明完整上下文或最大输出容量。有限输出预算仍可能以 `max-tokens` 结束；部分输出保留在会话中，可继续生成。

云端管理员模型发现复用本地设置的 pi-ai 列表解析器。已保存的目录无需调用供应商；显式接口探测固定公网 DNS 结果、拒绝跳转，使用草稿密钥或指定路由存储的凭据。发现只返回候选模型，不修改配置。管理员选择并保存后，账号目录才会包含它们。探测失败返回安全的字段诊断，并保留手动添加能力。

## Verification and release

在本目录运行 `node --test *.test.mjs`；测试中的提供方和 TOS 操作均由替身实现。真实提供方请求须另行获得付费集成检查授权。切流前保存现行服务单元和发布指针，保留上一不可变版本，并备份任务账本及账号状态，且不输出其内容。先发布开发版，再发布正式版。检查 `/login` 返回 200；配置好知识库后，未鉴权 `/api/kb/mcp` 返回 401；配置好 ASR 后，已登录账号 GET 一个随机 `/api/asr/jobs/:id` 返回 404，503 表示未启用。使用两个测试账号保存一段经复核的短剧本：所有者须能检索并阅读其 `private/SRC-...` ID，另一账号不能。再核验获授权的共享资料检索，并对一段另行批准的短音频执行真实 ASR，方可判定服务可用。检查失败时把服务单元切回上一版本；保留持久任务账本，以便继续查询已提交的任务 ID。回滚时不删除旧发布目录或临时 TOS 对象。

`node verify-models-live.mjs <私有目录文件>` 只列出已配置的路由，不调用提供方。授权计费检查后，添加 `--run`，通过 Muse 安装的 pi-ai 序列化器验证工具调用及其续接，同时处理两个模型，每个请求限时 45 秒。探测请求 `max_tokens: 32768`；参数被接受和短续接成功不能说明模型可以输出这么多 token。条目带有 `upstreamModelId` 时，发往上游的是这个模型 ID。GLM-5.3 系列 ID 和 `deepseek-official` 路由上的所有模型，都按 DeepSeek 思考协议以 low 档位请求，与桌面端对这些路由的处理一致。工具选择默认使用 Muse 的自动选择；`--tool-choice=forced` 改为检查显式指定的函数。`--model=<id>` 选择 ID，`--exclude-model=<id>` 排除 ID。结果只包含固定的失败代码和 token 数；用量缺失时为 `null`，pi-ai 的全零默认用量也按缺失处理。探测不修改目录，不输出提供方诊断、思考文本、凭据、余额或费用。

服务单元名分别是 `muse-dev-accounts.service` 与 `muse-accounts.service`。发布工具仅在源码和配置检查通过后，将各单元的工作目录设为新的不可变发布目录。持久账号、ASR 和 Wiki 数据保留在发布目录之外。本目录本身不会部署。

## Provider basis

[模型列表](https://docs.volcengine.com/docs/DoubaoVoice/model-list?lang=en) 标明标准 2.0 和极速版资源；[旧控制台鉴权](https://docs.volcengine.com/docs/DoubaoVoice/old-version-console-authentication-reference-example?lang=zh) 支持其应用／Access Token 鉴权。[说话人分离](https://docs.volcengine.com/docs/DoubaoVoice/speaker-separation?lang=zh) 文档确认标准 1.0／2.0 共用 v3 `/auc/bigmodel/submit` 与 `/query` 链路。[标准版限制](https://docs.volcengine.com/docs/DoubaoVoice/ProductOverview-6?lang=zh) 区分 20 QPS 与半小时提交 500 小时音频上限。[TOS 签名](https://docs.volcengine.com/docs/TorchObjectStorage/URLcontainsasignature?lang=en) 最长七天，[桶策略](https://docs.volcengine.com/docs/TorchObjectStorage/ManagingBucketPoliciesNodejsSDK?lang=en) 与 [ACL](https://docs.volcengine.com/docs/TorchObjectStorage/ManagingBucketACLsNodejsSDK?lang=zh) 均影响隐私；旧 `/api/v1/auc` 小模型接口不适用。测试模拟提供方调用，真实版本验收为另行授权的发布操作。

网关关闭时停止接收新的剧变同步轮次，等待已接收的读取结束，再关闭连接器和同步副本数据库。生成和同步排空前，视频项目存储保持打开。

## Recorded provider observations

视频失败的 `error.diagnostic` 给出受限诊断码、阶段、受理证据、经允许的供应商码和参数，以及供应商实际报告的重试和用量信息。 `supplier_usage_tokens: null` 表示未知；`supplier_charge` 单独说明供应商结算已记录、未发送因此不适用，或未知。 `cost` 仍是网关账本。供应商原文和地址不透传。本人读取原单时可取得获权的输入快照和镜头目标；字段缺失或资产版本不全不能证明原输入。

网关沿用视频生成、转高清和去字幕的轮询，只记录与原任务匹配且已确认的 `queued` 和 `running` 回报。进度是 0 到 1 的数值，缺失时保持未知。公开的 `provider_observation` 包含 `phase`、`phase_recorded_at`，核实进度记录时间后才包含 `progress_recorded_at`。两个时间都是本机记录时的 Unix 毫秒数。`submission: tracking` 只证明已取号。服务方开跑时间、排位、容量和预计完成时间仍未知。

`generations.provider_observation_json` 是可空列，最多存 512 个 UTF-8 字节。网关和管理台导出用内部字段 `recorded_progress` 保存记录时间对应的进度值。旧版改写 `progress` 导致数值不匹配，或缺少当时的数值时，读取方保留有效进度，省略进度时间。下次收到同一数值的确认回报时，网关只补记一次本次回报时间。仅阶段变化时，数值匹配的进度保留原时间。重复回报、未确认回报和较早的本机观测不会刷新时间。没有服务方时间的回报无法证明上游事件顺序。

网关原位补列，`user_version` 保持 2。旧版仍可按列名读写，旧行起初没有观测。只有运行中任务的既有条件更新会记录变化。查询不增加写入、轮询或提交。项目权限、任务状态流转、准入与计费不变。
