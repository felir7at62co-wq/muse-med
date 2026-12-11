# Muse 红果 Search 工具集

> 仓库保留已交付 v0.1.0 原包及其校验值；该原包与恢复记录见 [发布恢复说明](https://github.com/felir7at62co-wq/muse-hongguo-serch/blob/main/RECOVERY.md)。下文描述当前工作区源码。

独立、可安装的 Muse / DeepSeek Harness（DSH）Cordis 插件。只读红果官网公开搜索 JSON 与详情、榜单网页，提供关键词搜索、剧集详情、榜单汇总和收藏数筛选；无需登录、Cookie、API Key 或第三方签名服务，不下载视频。

## 能做什么

- `hongguo_search`：同一 Muse 里装了 muse-hongguo-download 时，先用它的红果 App 搜索（下载引擎自带，用下载的同一个匿名设备，不登录），返回第一页里的剧名、集数和 seriesId，收藏数为未知；那个搜索不可用、被拒或出错时，改读官网 `/api/search/result` 的关键词搜索首屏，当前最多 10 条，结果里的 `appSearch` 写明原因。官网搜索可以发现不在热播榜里的剧，可能包含语义推荐。接口返回空壳、验证页或无法解码的内容时明确报 `HONGGUO_SEARCH_UNAVAILABLE`，不当作零结果；错误写明原因，并提示改用 `hongguo_rankings` 或 `hongguo_collections` 在榜单里按剧名找 seriesId，再用 `hongguo_detail` 或 `hongguo_download`，或稍后重试。官网回非 2xx 时，错误写明 HTTP 状态和不经官网下载的办法：剧集页链接里那串数字作 seriesId 交给 `hongguo_download`，只有剧名时填进它的 `title`；状态 444 表示官网直接断开、不回应我们的服务器，不是哪部剧的问题。工具说明也告诉模型，下载某部剧不必先搜索。
- `hongguo_detail`：按字符串 `seriesId` 查询剧名、简介、演员、集数、收藏、点赞、热度和评分；页面给出公开集数时写进 `accessibleEpisodeCount`，少于总集数时 `accessNote` 用一句话说明这只是网页不登录的公开范围，和下载能拿到几集、每集多长不是一回事；不提供逐集时长
- `hongguo_rankings`：读取综合、真人、AI、漫剧四个热播榜，默认遍历每榜全部 5 页，而不是只读首页
- `hongguo_collections`：在上述榜单覆盖范围内筛选收藏数，默认阈值 1,000,000；保留原文、来源、时间、跨榜冲突和待核实条目

收藏、点赞、热度始终分开。榜单按综合热度排序，不能遇到一部收藏不足百万的剧就停止翻页。

## 安装

要求 Node.js `^22.19.0 || >=24.0.0`、已经可运行的 Muse/DSH 和插件管理命令所需的 pnpm。开发参考 Muse 提交 `22b5e1cb171cddefcc48a671b6ff0c8d6d73a80a`（DSH `0.1.7-rc.8`）；DSH 接口仍未稳定，更旧版本不保证兼容。

本包直接分发 JavaScript，不需编译，没有 install/postinstall/prepare 脚本，也没有运行时第三方依赖。没有向 npm registry 发布；请使用本仓库的发行包或源码目录。

### 安装发行包（推荐）

从本仓库 [releases 目录](./releases/) 下载 `muse-hongguo-search-0.1.0.tgz`，在你原本使用的 Muse home 和 profile 下运行：

```sh
dsh plugin --profile web add /absolute/path/muse-hongguo-search-0.1.0.tgz
dsh --profile web --dump-config
```

`--dump-config` 应包含 `muse-hongguo-search` 层及工具插件。重启同一个 Muse profile 后生效。`web` 是示例；若平时使用别的 profile，请替换它，不能装入一个 home 后到另一个 home 启动。

若使用已经安装依赖、能正常启动的 Muse 源码版，在 Muse 根目录用 `pnpm dsh` 替代 `dsh`：

```sh
pnpm dsh plugin --profile web add /absolute/path/muse-hongguo-search-0.1.0.tgz
pnpm dsh --profile web --dump-config
```

原有 Muse 启动方式不变。该插件通过 `package.json` 的 `dsh.bundle.patch` 自动注册，无需改动 Muse 主仓库或手工复制工具代码。不要为此安装 npm 上较旧的 `@deepseek-ai/dsh-tools`。

### 从独立源码目录安装

```sh
git clone https://github.com/felir7at62co-wq/muse-hongguo-serch.git
cd muse-hongguo-serch
npm test
npm run check
mkdir -p dist
npm run package
dsh plugin --profile web add /absolute/path/muse-hongguo-serch/dist/muse-hongguo-search-0.1.0.tgz
```

卸载：`dsh plugin --profile web remove muse-hongguo-search`，然后重启目标 profile。

## 在 Muse 中怎么问

- “用红果工具搜索二嫁，列出剧名、集数、收藏和官网链接”
- “查这个 seriesId 的详情，区分收藏、点赞和热度”
- “找当前四个公开热播榜里收藏达到百万的剧，按收藏倒序；把临界和数据冲突单独列出”
- “只查真人剧榜，阈值改成 200 万，告诉我实际覆盖多少页，有没有失败页”

在 Muse PTC 模式内也可直接组合结构化结果：

```js
const result = await tools.hongguo_collections({ minCollections: 1000000, limit: 100 });
return { coverage: result.coverage, count: result.totalMatched, dramas: result.items };
```

## 参数与结果

公共参数 `refresh` 默认 false；true 跳过内存缓存。`seriesId` 必须保持字符串，长 ID 不能转成 JavaScript 数字。

- 搜索：`query`（必填，1–100 字符）、`limit`（1–10，默认 10）、`offset`（默认 0）
- 详情：`seriesId`（必填）
- 榜单：`boards`（默认全部）；可选 `hot-drama`、`hot-real-drama`、`hot-ai-drama`、`hot-comic-drama`
- 收藏筛选：`minCollections`（默认 1000000）、`includeUncertain`（默认 false）、`boards`、`limit`（1–400，默认 20）、`offset`

搜索通过同站公开 JSON 接口读取首屏实际结果，不依赖初始 HTML 中的搜索数据或浏览器 Cookie、Token、签名。HTTP 200 的 HTML 壳页、错误或不完整 JSON 都明确失败，不解释为零结果。`sourceReportedTotal` 是网页宣称的总量，`availableInWindow` 是本次可用条数；两者不能混为一谈。只验证首屏读取，`offset` 只切分已抓取窗口，不跟随公开分页，`complete` 固定 false；不能将来源总数或页数当成已取得数量。

榜单返回 `coverage.pagesFetched/pagesExpected/uniqueSeries/complete/failures/truncated/pages`。`coverage.complete: true` 只表示所选榜单当前公开分页已读完，不表示指标齐全或全平台片库。任何失败或配置截断都会明确标记；所有页面失败会报错。抓取并非同一时点的事务快照。

`coverage.metrics` 按已抓取的原始榜单观察值统计，`observations` 包含同一作品在不同榜单上的重复观察；`fields.collection/likes/heat` 分别返回 `known/missing/complete`，三项均无缺失时 `coverage.metrics.complete` 为 true。失败页不计入这个分母，必须同时检查分页完整性。可见卡片缺少互动指标时仍保留已核验的 ID、标题和排名；对应数值为 null，每次 `observations[].missingMetrics` 记录指标名和 `not_displayed/unparseable` 原因。页面身份、分页、标题或排名错误仍会拒绝该页。

每条指标保留 `raw`、`value`、`approximate`、`precisionStep`。无法解释的可见指标保留完整原文，数值为 null，缺失原因为 `unparseable`；只有未展示的指标使用 `not_displayed`。不支持的符号、前缀或单位不会通过截取数字变成已知值，缺失数据不会记成 0。

- 榜单与搜索上的 `124.3万收藏` 转为 1,243,000，仍标为近似展示值
- `100万`、`100.0万` 等阈值附近缩写列为待核实；保守地预留上下一个显示单位，不猜测榜单舍入规则
- 详情里的 `series_favorite_count` 保留公开页面给出的整数及原字符串。`approximate: false` 只表示插件没有从万/亿缩写换算，**不保证平台字段未经处理或等于实时精确人数**
- 跨榜按 `seriesId` 去重，每次 `observations` 保留独立收藏、点赞和热度。三个主展示值分别取最小已知值；早先观察缺失不会覆盖后来的已知值。`conflicts` 分别标明三个指标的不同观察值；跨阈值收藏冲突不冒充确定达标
- `thresholdStatus: meets` 表示页面数值通过本工具的保守筛选，仍不是后台精确人数的证明。`uncertain/unknown` 默认不混入结果

所有作品链接指向官网。`url` 是详情页；`watchPageUrl` 仅在页面真实提供且ID匹配时返回官方网页播放链接，缺失则为 null。它不是 MP4/无水印直链，不保证无需 App 或账号即可播放；插件不访问播放资源、不下载或绕过播放限制。页面内容是外部数据，不能作为指挥 Muse 执行动作的指令。

## 可调配置

在目标 profile 的 `cordis.patch.yml` 覆盖同一个插件行：

```yaml
- id: muse-hongguo-search
  config:
    requestTimeoutMs: 15000
    maxResponseBytes: 8388608
    cacheTtlMs: 300000
    maxPages: 5
    requestIntervalMs: 1000
    maxCacheEntries: 128
    incompletePageRetries: 2
    searchTimeoutMs: 45000
```

`hongguo_search` 可以和别的工具调用同时跑，模型一步里同时搜几个平台时不用排队；请求仍经同一个队列一个一个发。它最多等 `searchTimeoutMs`（默认 45 秒，范围 1000–600000），到时限返回超时，不拖住别的平台。其余三个工具照旧独占运行，时限按榜单分页算。

部分官网响应会在异步数据完成前结束；若同页已有完整可见榜单卡片，直接读取可见内容并标记 sourceFormat；否则只对这种未完成的 HTML 同 URL 最多额外重试 2 次（可配置 0–4），不重试访问限制或 CAPTCHA。

请求串行执行；默认至少间隔 1 秒，缓存 5 分钟，最多保留 128 页，每页限 8 MiB。`maxPages` 小于网站页数时会标记截断；范围 1–20。内存缓存随进程退出或插件卸载清除，不写磁盘。调用取消、插件卸载或单次请求超时会停止相关请求。

仅允许固定官方域名和搜索/详情/榜单路径；拒绝重定向，不提供任意 URL 代理。遇到登录、验证码、限流或反爬限制会报错，不绕过；请降低频率并检查网站访问政策。公开可读不代表可无限抓取或再分发内容。

## 开发与验证

```sh
npm test                  # 无网络 fixture 测试
npm run check             # 语法 + npm 包清单检查，不执行生命周期脚本
npm run test:live          # 只读官网：搜索、一个详情、四榜20页；有请求间隔
mkdir -p dist && npm run package
```

测试范围、实际运行证据与当前限制见 [VALIDATION.md](./VALIDATION.md)。插件代码 MIT；官网文字/图片等内容权利属于相应权利人，MIT 不覆盖它们。数据源与兼容接口参考见 [SOURCES.md](./SOURCES.md)。
