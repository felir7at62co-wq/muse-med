# 开发环境

[English](README.md) | 中文

在正式服务器上再放一套网关、管理台和它们旁边的进程，跑 main 上的某个提交，账号、数据、配置都是自己的。主人和员工先在这里试；试好了，正式环境拿到的是同一份文件，只有配置不一样。

## 跑着什么

| 开发版单元 | 是什么 | 对应的正式单元 |
|---|---|---|
| `muse-dev-gateway.service` | 网关，在 `127.0.0.1:29889` | `muse-minimal-accounts.service` |
| `muse-dev-console.service` | 管理台和下载页，在 `127.0.0.1:29860` | `muse-console.service` |
| `muse-dev-console-export.timer` | 管理台每分钟一次的导出 | `muse-console-export.timer` |
| `muse-dev-registration-credit.service` | 正式注册送额度程序的代码，每 15 秒扫一遍开发网关 | `muse-registration-credit-week-20261203.service` |
| `muse-dev-spend.timer` | 每 10 分钟把开发网关的模型请求和它们在剧变的请求编号从日志抄到 `/var/lib/muse-dev/spend` | 无 |

开发版不跑云上 Muse、剧本库同步、剧壳导入和正式站的飞书账号对应任务：它们要用正式凭据碰正式数据或外部服务。开发版也没有数据站：开发版管理台的数据榜（`/console/data`）回 503，数据榜在正式站只读测试。[config/peripherals.json](config/peripherals.json) 列着每个加载网关或管理台代码的单元，以及开发版为什么跟或不跟；冒烟发现新的这类单元没登记就会失败。

开发版和正式环境分开：用户是自己的（`muse-dev-gateway`、`muse-dev-console`），数据在 `/var/lib/muse-dev`，配置在 `/etc/muse-dev`，版本在 `/opt/muse/dev/releases`，`/opt/muse/dev/current` 指向在用的那个。开发版进程不能读取正式环境的文件。共用的剧变和飞书凭证在开发版独立保存。`muse-dev.slice` 把整个开发版限制在 4 个 CPU、4 GB 内存以内。登录 cookie 叫 `__Host-muse-dev`，开发版的登录顶替不了正式的。开发版关闭密码自助注册。

`setup` 把[网关模板](config/gateway.env)里的 `MUSE_ENVIRONMENT=development` 写入 `/etc/muse-dev/gateway.env`。成员登录后，`/api/muse.account` 返回的 `environment` 字段为 `development`。切换版本会保留这个文件的原有内容。

[管理台模板](config/console.env)单独在 `/etc/muse-dev/console.env` 设置 `MUSE_ENVIRONMENT=development`。[管理台](../../services/muse-console/README.zh.md)默认打开剧本库并隐藏五个归档入口。旧站没有该变量时，仅当 `MUSE_CONSOLE_COOKIE_NAME=__Host-muse-dev` 和 `MUSE_CONSOLE_STATE_DB=/var/lib/muse-dev/console/state/state.sqlite` 同时精确匹配才按开发站处理。显式配置优先，切换版本会保留原配置文件。

## 怎么进

开发站是 `https://<开发域名>`。门口有一道检查：门口密码（basic auth，默认）或者只放行列出的地址。门口密码只在 nginx 那里核对，不会传到网关。用 bearer token 登录的桌面端过不了门口密码。浏览器先弹框要门口用户（比如 `team`）和它的密码，进门以后才在登录页填开发版账号。`./dev.sh door-mode open` 去掉门口，只剩网关自己的登录；`./dev.sh door-mode basic` 恢复门口；门口用户和密码文件都留着。没有门口时，能打开网站的人都能试开发版账号的密码，登进去的账号会用开发额度花剧变的真钱。

仅对现有的 Desktop 模型目录、试写额度和聊天接口，nginx 转发符合网关格式的 Bearer 会话并清除其他 Authorization 类型；其他路径仍清除 Authorization。已配置的门禁和网关的会话、来源及花费检查都照常生效。basic 密码门禁仍无法在同一个请求头中接收 Bearer 会话。

启用飞书登录时，在同一个企业自建应用中保留正式站重定向 URL，新增 `https://dev.muse.aigc-pipeline.cn/auth/feishu/callback`。HTTPS 回调通过原有门禁后，将查询参数和 Cookie 转给开发网关 `127.0.0.1:29889`。HTTP 直接拒绝该路径，不重定向。两处都不记录回调请求。

开发网关环境设置 `MUSE_FEISHU_LOGIN_CONFIG=/var/lib/muse-dev/gateway/feishu-login.json` 和 `MUSE_FEISHU_KEEP_PASSWORD_LOGIN=on`。私密文件的属主为 `muse-dev-gateway`，权限为 `0600`，重定向 URL 与开发站回调完全一致，设置 `"organizationSync": false`，不另用环境变量开启部门同步。先用已有的开发站管理员密码登录，在「我的账户」绑定飞书，再用飞书登录。未绑定的飞书身份首次登录会创建普通成员。

进门以后用开发版账号登录。`./dev.sh accounts add <名字> --owner` 或 `--admin` 建一个管理台主人或管理员账号，加 `--gateway-admin` 再给网关管理员标记；第一次的密码在服务器 `/etc/muse-dev/passwords/<名字>`，只有 root 能读。第一次的密码请在你自己的终端里看：`ssh -S ~/.ssh/muse-server-control root@<server address> cat /etc/muse-dev/passwords/<名字>`；`dev.sh` 不会打印密码。`./dev.sh accounts password <名字>` 改密码（输入时不显示，或者从标准输入读一行），新密码也写进那个文件，加 `--generate` 由服务器随机生成；`./dev.sh accounts disable <名字>` 让账号不能登录，并把它从管理台管理员里拿掉，`accounts enable` 两样都恢复。另有两个冒烟专用账号（`devprobeadmin`、`devprobemember`）。

## 第一次搭起来

每一步都会改服务器；主人同意了才做。

1. 给开发域名加一条 A 记录，指向服务器的公网地址（`<服务器公网 IP>`）。
2. `./dev.sh retire-old` 停掉旧的 `muse-dev-accounts.service`，把它的 `/var/lib/muse-dev` 挪到一边。`./dev.sh retire-old-undo` 两样都放回去。
3. `./dev.sh setup <开发域名> basic`（或 `ip <地址>,<地址>`）建用户、目录、配置和单元。这一步什么都不启动。
4. `./dev.sh deploy` 构建 main，启动开发版，跑冒烟。
5. `./dev.sh nginx-apply` 申请证书并打开站点；`./dev.sh door <名字> --generate` 加一个门口用户，密码由服务器生成，放在服务器 `/etc/muse-dev/passwords/door-<名字>`（不带 `--generate` 就自己输入，输入时不显示）。
6. 照正式环境的主人和每位管理员，用同样的账号名 `./dev.sh accounts add <名字> --owner`（或 `--admin`，正式环境有网关管理员标记的再加 `--gateway-admin`）。
7. `./dev.sh model-key --from-production` 复制正式的剧变 key（见「模型花费」）；`./dev.sh model-key` 则装一个测试 key，输入时不显示。

## 跟着 main 走

`./dev.sh deploy [提交]` 构建一个提交（默认 `main`），切过去，跑冒烟；不在 main 上的提交（比如合进 main 之前先试的分支）要设 `ALLOW_OFF_MAIN=1`。`./dev.sh follow` 只在 main 比上次装到开发版时变了才装 main（上次的记在 `~/.muse-dev/followed-main`），所以手动装上去的提交会一直留着，直到 main 变了或者有人跑 `./dev.sh deploy main`。

`./dev.sh schedule-on <时:分>` 让 launchd 按这台 Mac 的本地时间每天运行一次 `follow`。它把同一提交的 `deploy/dev` 和 `deploy/common/server-host.sh` 复制到 `~/.muse-dev/follow`。缺少所需文件或有未提交的改动时，安装会停止，原副本保持不变。任一路径更新后，重新运行 `schedule-on` 才能更新副本。`./dev.sh schedule-off` 会移除定时任务和副本。

运行时 Mac 要保持唤醒，主连接要开着。定时任务的登录 shell 需要能从 `MUSE_SERVER_HOST` 或 `~/.config/muse/server.env` 等来源取得服务器地址。每次运行的日志都写入 `~/Library/Logs/muse-dev-follow.log`。`follow` 失败时会弹出 macOS 通知。

开发版的版本 = 正式网关正在用的版本 + 从它的 `SOURCE_COMMIT` 到这个提交的 git 差异：整个换掉 `services/muse-accounts`（保留它的 `node_modules`），再换上 `integrations/localminidrama/cloud` 里改了的文件。文件差异和 git 差异不完全一样时，或者 `package.json`、`package-lock.json` 变了时，构建拒绝；依赖变了要走完整的网关发版（[deploy/gateway](../gateway/README.zh.md)）。管理台也取这个提交。下载页在本机的一个临时 worktree 里构建，构建完就删掉。git 只读提交、加这个临时 worktree，所以哪个工作区、哪个分支、main 都不会动，有人在主工作区干活时也能构建。

版本目录是 `/opt/muse/dev/releases/<日期>-<时间>-<提交前 10 位>`，里面有 `platform/`、`console/`、`peripherals/`、`build.json`、`SHA256SUMS` 和 `LINKS`。只留最新的 6 个。`./dev.sh rollback` 回到上一次切换前的版本。

冒烟检查这些：每个开发版单元都在开发版的限额里用当前版本、只读开发版配置；能用开发版 cookie 登录；账本能发额度，24 个同时写入不出错；管理台页面有应答；注册送额度程序在扫当前的网关；导出跑过；没有崩溃也没有重启。装了真 key 时，用探针成员聊一句能得到回答，它在剧变的请求编号也记进了花费文件。结果写在 `/opt/muse/dev/operations/smoke-<版本>.json`。

付费模型冒烟使用 Desktop 固定线路，输出设置为 `max_tokens: 16`，只尝试一次；遇到 404 或拒绝时原有模型和花费记录门禁仍失败，不切回普通聊天。为本项目执行时，将实扣或未决占用计入项目授权预算。

## 模型花费

主人 12-04 定了开发版用正式的剧变 key 调模型。`./dev.sh model-key --from-production` 在服务器上把正式环境在用的模型目录里地址是 `https://gw.jubianai.net` 的所有供应商，连同它们共用的那一个凭据，复制进开发版的模型目录（`/var/lib/muse-dev/gateway/model.json.native`，只有开发网关能读）。正式的其他凭据不复制，key 也不离开服务器。`/opt/muse/dev/operations/model-key.json` 记着 key 从哪来，不记 key 本身。

开发版里聊天花的是剧变的真钱，但只扣开发版自己账本上的额度：开发版账号的余额是自己的，在开发版管理台里发，正式账本看不到开发版的任何扣费。

剧变的调用记录（`GET /api/log/token`）列出用这把 key 的每次调用，带 `request_id` 和 `quota`（每元 500000），分不出开发版和正式。开发网关每个模型请求都会在日志里记下它在剧变的请求编号；`muse-dev-spend.timer` 每 10 分钟把这些记录从日志（这台机器只留大约两天）抄到 `/var/lib/muse-dev/spend/jubian-requests.jsonl`（只有 root 能读）。每行有 `at`、`serverRequestId`、请求的和实际回答的模型、`usage` 和 `jubianRequestIds`。对一段时间的账，就拿剧变这段时间的调用记录：`request_id` 在 `jubianRequestIds` 里的是开发版的，其余是正式的。`./dev.sh spend-record` 马上抄一次。

## 晋升到正式环境

每次晋升都要主人对这个版本点头。它把冒烟通过的开发版版本原样复制到正式环境的版本目录。

| 步骤 | 命令 | 会发生什么 |
|---|---|---|
| 查 | `./dev.sh promote-check <版本>` | 只读：挡住晋升的问题，以及提示（正式的注册送额度程序信不信这个版本的 `store.mjs`、数据库版本、Node 版本）。 |
| 复制 | `./dev.sh promote-copy <版本>` | `platform/` 复制到 `/opt/muse/platform/releases/<版本>`，`console/` 复制到 `/opt/muse/console/releases/20261127-console-<提交>`，都按校验和核对。不重启任何东西。 |
| 网关 | `./dev.sh promote-activate <版本>` | 先复制一份正式账本，加一个排在所有现有 drop-in 之后的 drop-in，正式网关重启一次，等 `/login` 返回 200、`/register` 返回 403。失败就删掉 drop-in，重启回原来的版本。 |
| 管理台 | `deploy/console/release.sh stage <提交>`，再 `switch <提交>` | stage 找到已复制的目录就不再复制；switch 就是管理台平常的发版。 |
| 撤回 | `./dev.sh promote-undo`、`deploy/console/release.sh rollback` | 网关回到之前的版本；账本或视频项目的版本号在这期间变过就拒绝。 |

## 命令

| 命令 | 做什么 |
|---|---|
| `./dev.sh check` | 只读看一眼服务器：开发版用户、旧开发网关、端口、单元、没人管的进程、周边单元。 |
| `./dev.sh status` | 只读：当前版本、提交、基础版本、所有版本。 |
| `./dev.sh build [提交]` / `activate [版本]` / `smoke` | `deploy` 的三步，一步一步来。 |

`dev.sh` 在放着这个仓库的电脑上跑，只通过已经开着的主连接连服务器（`~/.ssh/muse-server-control`，可用 `MUSE_RELEASE_MASTER` 改）。会改东西的步骤在服务器上用 `systemd-run` 跑，连接断了也不会停在半路。`MUSE_DEV_REPO` 让 git 用同一个仓库的另一个工作区；每天跑的那份复制把它设成主工作区。`build`、`deploy`、`follow` 用 `pnpm` 构建下载页，`PATH` 里找不到 `pnpm` 时，还没连服务器就停下；请在登录 shell（`zsh -l`）里跑，每天跑的那份复制也是这样。

## 可选小说服务

常规 `dev.sh` 发布不含[小说服务](../../services/muse-download/README.zh.md#novel-downloads)。先在开发机上断网验收，取件只走回环。开发站和正式站共用 nginx 进程与出站地址。**启用 HTTPS 取件和首次从服务器访问小说官网，分别需要主人明确同意。**

1. 将同一提交的 `services/muse-download` 和 `deploy/dev/novels` 按原目录放到 `/opt/muse/dev/novels/current/`。使用现有 Node、带系统 CA 的 Python 3.9 及以上版本和独立的 `muse-dev-novels` 用户及同名组。确认回环端口 29864 空闲。[开发单元](novels/muse-dev-novels.service)创建私有数据目录和同组可进入的 socket 目录。`dev.py unit_texts()` 排除本开发环境的 `muse-dev-*` 单元，小说单元不用登记进[正式周边单元清单](config/peripherals.json)。
2. **备份仅限升级，首次安装跳过。** 私库是 `$MUSE_DL_DATA_DIR/novels.sqlite`，按[环境样例](novels/novels.env.example)即 `/var/lib/muse-dev-novels/novels.sqlite`。首次启动自动建库并设置 `PRAGMA user_version=2`。已有库先停小说单元并一致备份整个私有数据目录，包含存在的 WAL、SHM 和文件对象，再启动新版。无需手改版本号或复制正式库。
3. 在 `/opt/muse/dev/novels/current` 执行下列步骤安装[自编两章样书《纸桥》](novels/approved.example.json)。样书使用虚构书号 `7555555555555555551`。只安装有权分发完整 TXT 的书。授权文件必须是普通文件，禁止符号链接和组或其他人写入。

   ```sh
   install -d -o root -g muse-dev-novels -m 0750 /opt/muse/dev/novels/metadata
   install -o root -g muse-dev-novels -m 0640 deploy/dev/novels/approved.example.json /opt/muse/dev/novels/metadata/approved.json
   ```

4. 首次用样例建立仅 root 可读的 `/etc/muse-dev/novels.env`。取消 `MUSE_DL_NOVEL_APPROVED_CATALOG=/opt/muse/dev/novels/metadata/approved.json` 的注释。`MUSE_DL_NOVEL_INDEX` 只放书目元数据，样书无需设置。保留 `MUSE_DL_MODE=novels`、`MUSE_DL_NOVEL_NETWORK=off`、`MUSE_DL_PUBLIC_BASE=http://127.0.0.1:29864` 和单元的回环限制。装入单元并启动，变更书目后重启小说单元。
5. 先确认启动检查通过，再给 `muse-dev-gateway.service` 安装[补充配置](novels/gateway.conf.example)。确认 `MUSE_MCP_DOOR=on`，网关环境文件未覆盖 socket 路径。网关在启动时发现工具，管理台与网关使用配套版本，管理台无需加入 socket 组。以已授权测试成员依次调用 `novel_info`、`novel_download`（仅第 2 章）、`novel_job` 和 `novel_links`。在同一开发机上直接取回短链，核对 TXT 只有《纸桥》的「风停了」一章和对应 SHA-256。验证撤权及过期后不能取件，红果下载未开放。不要记录完整链接。
6. 回环验收不创建标记、不执行 `nginx-apply`。获准后由部署负责人在 `/etc/muse-dev/novel-files.enabled` 放一个属于 root、模式为 `0600` 的普通空文件，再按开发站流程生成并核验 nginx 配置。[站点模板](nginx/muse-dev.conf.in)在每次生成时读取此开关，只在开发站 TLS 主机把 `/novel-files/f/` 转给 `127.0.0.1:29864/f/`。不要再单独插入[路由示例](novels/files.nginx.example)。确认路由后将 `MUSE_DL_PUBLIC_BASE` 改成 `https://dev.muse.aigc-pipeline.cn/novel-files`，重启小说单元后重新取链接。回退时先恢复回环地址，再撤下标记并重新生成配置。
7. 另获首次官网访问同意后，仅按批准的范围同步调整单元出站限制和联网开关。允许 DNS 与直连 HTTPS，域名限 `fanqienovel.com`、`novel.snssdk.com`（仅番茄关键词搜索）、`www.qimao.com`。只有代理可用时保持关闭。每个获准来源先试小范围，被拒即停。停用服务时先关闭联网、回退取件路由，再移除网关补充配置、重载相关服务并停止小说单元，保留私库。

## 可选红果下载服务

常规 `dev.sh` 发布不含[红果下载服务](../../services/muse-download/README.zh.md)。[开发单元](hongguo/muse-dev-hongguo.service)装上后只能连回环：服务能启动、能回答网关，但任何请求都出不了这台机器，所以这时下载不会成功。开发站和正式站共用 nginx 进程与出站地址，云上 Muse 也从这个地址下红果。**首次从服务器向红果发请求和启用 HTTPS 取件，分别需要主人明确同意。**

1. 在发布提交的已构建检出里执行 `node deploy/dev/hongguo/pack-runtime.mjs <检出之外的新目录>`。它复制插件目录和服务要加载的已构建包，再检查这份副本能独立加载。在主机上解到 `/opt/muse/dev/hongguo/runtime/`，属于 root，服务所在组可读。
2. 把同一提交的 `services/muse-download` 和 `deploy/dev/hongguo` 放到 `/opt/muse/dev/hongguo/current/` 下，保留两个路径。使用现有 Node 运行时、`/usr/bin/ffmpeg`、`/usr/bin/ffprobe`，以及专用的 `muse-dev-hongguo` 用户和组。服务不能和别的服务共用用户：它靠别的用户有没有红果下载进程来给云上 Muse 让路，自己用户的进程不算。确认回环端口 29865 空闲。
3. 按[示例](hongguo/hongguo.env.example)创建 `/etc/muse-dev/hongguo.env`，仅 root 可读；文件里没有密钥。安装并启动单元。私有 socket 上的 `GET /v1/status` 报告带红果引擎时，就绪检查通过。
4. 把[网关配置片段](hongguo/gateway.conf.example)装为 `muse-dev-gateway.service.d/hongguo.conf`，确认 `MUSE_MCP_DOOR=on` 并重启网关，网关只在启动时发现 socket。小说仍用 `MUSE_DOWNLOAD_SOCKET`。管理台不加入 socket 所在组。
5. 请一位同意参与的普通成员通过飞书登录，单独勾选红果短剧下载，或仅申请 `dl.use`。验证 `dl_start`、`dl_job`、`dl_jobs`、`dl_links`、`dl_stop` 和「我的电脑」里的授权说明。验证旧连接仍无此权限，其他成员无法读取或停止此人的任务。示例配置 `MUSE_DL_HONGGUO_NETWORK=off` 使 `dl_start` 返回 `drama_offline`，不创建任务。
6. 另获首次访问同意后，避开云上 Muse 正在下载的时段，按批准范围调整单元出站限制并设置 `MUSE_DL_HONGGUO_NETWORK=on`，重启单元。只试有权下载的免费样本。先试两集，再请求全集，首次被拒即停。核对目录、实际文件、失败和缺集。遇到限额按[下载服务说明](../../services/muse-download/README.zh.md#interface)续取。撤回时把开关改回 `off`，恢复回环限制并重启单元。
7. HTTPS 取件另行批准。仅在开发域名将[限时取件配置](hongguo/files.nginx.example)安装到 `/etc/nginx/muse-dev-hongguo.location`，创建归 root 所有、模式为 `0600` 的空文件 `/etc/muse-dev/hongguo-files.enabled`。核对站点差异，校验并平滑重载 nginx，再把公开地址改为示例中的 HTTPS 地址，重启下载服务。普通 HTTP 应拒绝取件。取件路径不写入日志、重定向或报告。撤销时先移出标记并重新生成站点，确认不再引用配置后再移出配置文件。
8. 开发站显式设置 `MUSE_DL_DAILY_EPISODES=0`，不限每天的新增集数和成员下载次数。任务列表默认每页 20 条。保留单剧排队、每分钟请求节奏、平台拒绝即停和磁盘余量检查。

## 测试

`python3 -m unittest discover -s deploy/dev/tests` 和 `node --test deploy/dev/tests/*.test.mjs` 不连服务器，检查渲染、单元文件、周边单元、用真 git 归档的构建、校验清单、每天的定时、复制模型 key、花费记录和注册送额度程序。
