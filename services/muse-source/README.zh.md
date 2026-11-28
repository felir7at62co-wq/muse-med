---
description: "集中下载服务：平台的每一集在服务器上只下载一次，存进 TOS，所有 Muse 客户端都从这里取。"
kind: "package-reference"
---

# Muse 来源下载

[English](README.md) | 中文

## Summary

这个服务在服务器上把平台短剧的每一集只下载一次，存进私有的 TOS 桶，再给每个 Muse 客户端一个有时限的链接。桌面 Muse、云 Muse 和管理台都用已登录的账号调用它，谁也不用再去平台上重复下载。它自己的磁盘上除了每次运行后清空的临时目录不留任何媒体，记录里也没有任何凭证。红果是第一个平台，抖音、番茄和七猫随后；绿泡泡继续在用户自己的电脑上下载。

## Interface

| 路径 | 含义 |
| --- | --- |
| `POST /api/muse-client/source/downloads` | 要几集：`platform`、`workId`，可选 `episodes`（不写就是全部）、`quality`（`auto`、`720p`、`1080p`）和 `purpose`（`transcribe`、`edit`、`view`）。已经下好的集立刻带着链接返回。 |
| `GET /api/muse-client/source/downloads/{id}` | 一条请求和每一集的状态（`ready`、`queued`、`running`、`failed`、`skipped`），每个已好的集给一个新链接。 |
| `GET /api/muse-client/source/downloads` | 调用者自己的请求；`scope=visible` 再加上调用者能看的人。 |
| `GET /api/muse-client/source/status` | 是否可用、调用者今天的额度和队列。 |
| `GET /api/muse-client/source/danmaku?workId=&episodes=1,2` | 一部作品某几集的弹幕，所有已登录账号都能读：每集一条，成功时带平台给的弹幕总数，以及每条弹幕的播放位置、文本、点赞和 +1 数；失败时带平台的代码。 |
| `GET` 和 `PUT /api/muse-client/source/settings` | 读取或修改设置，只有管理员。 |
| `GET /api/muse-client/source/summary` | 给管理台的运行次数、按错误码的失败数和字节数，只有管理员。 |
| `GET /api/service/source/works` 和 `link/{platform}/{work}/{episode}` | 哪些作品的哪些集已存好，以及某一集的新链接，只认服务密钥。 |

## Rules

- **每集每档只下一次。** 一条请求分成三类：已存好的集（免费）、别的请求正在下的集（免费）和新的集。去重的键是平台、作品、集和档位。用途为转写、画质为 `auto` 的请求是小档：接受任何已存的版本，优先最小的，自己下载时用限高的转写配置。其他请求都要完整版：`auto` 接受任何不是用限高配置下的版本，`720p` 和 `1080p` 要求完整版的实测短边不少于对应像素。小档版本如果之后被完整下载得到完全相同的字节，就算作完整版。引擎版本只记录、不进键，所以升级引擎不会重新下载已完成的内容。
- **每日额度。** 只有新的集才计数，按中国标准时间的自然日：每人默认 200 集，列为 Bot 的账号 2,500 集，也可以按账号单独改。超出额度的集被跳过，并在回答里说明。
- **顺序。** Bot 先，其次各账号轮流，再按先来后到。同时最多跑配置的路数，每部作品一路，每批最多 20 集。
- **存之前先验证。** 适配器会重新核对每个文件的大小和 SHA-256，并拒绝本次运行目录之外的路径；运行器把每个文件只上传一次且不覆盖，用 HeadObject 确认后才记录。
- **失败。** 失败的集分别等 10 分钟、30 分钟和 2 小时再重试，之后保持失败，直到有人再次要。平台返回限流类的答复时，连续五次运行触发熔断，15 分钟内不再开始新的运行。
- **保留期。** 存好的集从上传起 `MUSE_SOURCE_RETENTION_DAYS`（默认 30）天内可取，用多少次都不延长；过了之后，下一次请求会重新下载。桶给这个前缀设的生命周期规则晚一天删除文件，所以链接不会比文件活得久；服务只忘掉这一行记录。每次上传的键都带上传当天的 UTC 日期，所以过期后的重新下载是一个新对象，有自己的生命周期。

## 弹幕

弹幕接口经红果插件的 `danmaku` 命令读取，用的是打包进去的 openhongguo SDK，匿名、不下载、除了这次读取的临时目录不产生任何文件。弹幕没有发送者，平台也只给其中精选的一部分，所以一集实际拿到的条数通常远少于它的 `total`。一集的结果会被复用 `MUSE_SOURCE_DANMAKU_CACHE_MINUTES`（默认 360）分钟；失败的结果不保留，下次请求会重新去读。全站同时最多 `MUSE_SOURCE_DANMAKU_CONCURRENCY`（默认 1）个读取，一次请求最多 `MUSE_SOURCE_DANMAKU_MAX_EPISODES`（默认 20）集。整次读取失败回 `502 danmaku-unavailable`，并带平台的代码。

## Settings

| 设置 | 默认值 |
| --- | --- |
| `perPersonDaily`、`botDaily`、`botAccounts`、`accountDaily` | 200、2500、无、无 |
| `streams`、`batchEpisodes` | 6、20 |
| `maxEpisodesPerRequest` | 300 |
| `breakerRuns`、`breakerMinutes`、`retryMinutes` | 5、15、10 30 120 |

## Records

一个 SQLite 文件保存设置和它们的修改记录、已存好的集（TOS 键、SHA-256、大小、实测尺寸、引擎版本、到期时间）、仍在等的集、每条请求和它的各集、每次运行的结果和错误码，以及每日计数。管理员和管理台通过上面的路径读取；普通人只看自己的请求，组长按管理台的 viewers 文件看组员的，管理员看所有人的。

## Configuration

`deploy/source.example.env` 列出所有变量。必填：状态目录、网关地址和对外主机名、TOS 密钥文件和红果命令。密钥文件或命令缺失、权限对其他人开放或格式不对时，服务在启动时就停下。

## Deploy

1. 建用户 `muse-source`、`/var/lib/muse-source`（权限 0700）和 `/opt/muse/source/current`，放入本目录并用 `pnpm install --prod --frozen-lockfile --ignore-workspace --ignore-scripts` 装好钉死版本的 `@volcengine/tos-sdk`。
2. 在火山引擎控制台建一个子账号，它的密钥只能读写桶里的 `muse-source/` 前缀，把它的两行写进 `/etc/muse/source-tos.env`，并给这个前缀加一条生命周期规则：比 `MUSE_SOURCE_RETENTION_DAYS` 晚一天删除（默认 30 天对应 31 天）。
3. 提供 dsh 运行环境、`hongguo` 配置，以及复制出来的 `hongguo-480`（`sdkMaxHeight` 设 480），并在子进程的配置里用 `MUSE_SDK_PLAYBACK_BIN` 指向引擎的本机 helper；子进程只拿到 `PATH`、`LANG`、`LC_ALL`、`TZ` 和配置里设的变量。
4. 把 `deploy/source.example.env` 复制成 `/etc/muse/source.env`。用它里面的 `MUSE_SOURCE_TOS_*` 变量跑 `node deploy/check-tos.mjs`：它会在前缀下传一个小探针、用签名链接读回来，并指出钥匙卡在哪一步；探针对象留给生命周期规则删除。
5. 装上 `deploy/muse-source.service`，把 `deploy/nginx-source.conf` 加进站点，重载 nginx 并启动单元。
6. 先查回环端口的 `GET /healthz`，再用 Muse 客户端里一个真实账号的令牌查 `GET /api/muse-client/source/status`。

## Tests

在本目录运行 `node --test` 就能跑全部测试，用的是内存里的桶和脚本化的平台适配器，不需要网络、TOS 或 dsh。
