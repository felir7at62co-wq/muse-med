# 从一个 main 提交发布账号网关

[English](README.md) | 中文

从 Muse `main` 的单个提交 S 发布账号与模型网关（云服务器上的 `muse-minimal-accounts.service`）。新发布版用 S 中的 [`services/muse-accounts`](../../services/muse-accounts/README.zh.md) 和 `integrations/localminidrama` 替换运行中发布版的这两个目录，其余内容沿用运行中的发布版。

在能通过 SSH 访问 Git 主机和服务器的任意机器上运行发布脚本。Git 命令只在 Git 主机上执行。每个脚本都接受短或完整提交 ID 作为 S，提交不是本地 `main` 或其祖先时拒绝执行；设置 `ALLOW_OFF_MAIN=1` 可以放宽该限制。

| 变量 | 含义 |
|---|---|
| `MUSE_RELEASE_GIT_HOST` | Git 主机的 SSH 目标，例如 `user@host` |
| `MUSE_RELEASE_GIT_REPO` | 本仓库在 Git 主机上的路径 |
| `MUSE_RELEASE_SERVER` | 云服务器的 SSH 目标，使用 root |
| `MUSE_GATEWAY_RELEASES` | 可选；服务器上的发布根目录，默认 `/opt/muse/platform/releases` |
| `MUSE_GATEWAY_OPS` | 可选；服务器上的运维根目录，默认 `/opt/muse/platform/operations` |
| `NPM_CONFIG_REGISTRY` | 可选；服务器上 `npm ci` 使用的 npm 源 |

`$OPS` = `<运维根目录>/gateway-main-<S 短 ID>`（仅 root 可访问），存放服务器脚本、日志、`prepared.json`、`diff.txt`、保存的 drop-in 和 `activation.json`。

## 步骤

| 步骤 | 命令 | 服务 |
|---|---|---|
| 0 | `./prepare.sh S --check-only` | 不变（只读） |
| 1 | `./prepare.sh S [--from=<发布名>]` | 不变 |
| 2 | 在服务器上阅读 `$OPS/diff.txt`：只应出现 S 要改动的文件 | 不变 |
| 3 | `./switch.sh S check` | 不变（只读） |
| 4 | 在空闲时段、通知云端转写负责人后运行 `./switch.sh S activate` | 停止并启动一次，通常不超过 15 秒 |
| 失败时 | `./switch.sh S rollback` | 停止并启动一次 |

每次网关重启都会影响所有 Muse 用户：把改动合并到一个发布版中，只重启一次。每一轮都记录在服务器的网关变更队列（`<运维根目录>/gateway-queue.md`）中。

## 各脚本的操作与影响范围

- **prepare.sh** 解析 S，把 `git archive S services/muse-accounts integrations/localminidrama` 经运行脚本的机器转发到服务器，并在两端校验 sha256，然后以临时单元 `muse-gateway-prepare-<短 ID>` 运行 `server/prepare-server.sh`：
  1. 基准为该单元正在运行的发布版（取自其 `WorkingDirectory`），或 `--from` 指定的发布版。
  2. 用 `cp -a` 把基准复制到 `<发布根目录>/<北京时间日期>-main-<短 ID>.partial`。这样会沿用共享的 `gateway/services/node_modules`、`gateway/deployment` 和 `gateway/third_party` 链接、`studio/`、`runtime/` 以及私有的 studio 配置，这些内容目前都不由本仓库构建。
  3. 用归档替换 `gateway/services/muse-accounts` 和 `gateway/integrations/localminidrama`，然后用 `npm ci --omit=dev --ignore-scripts` 安装网关锁定的依赖。
  4. 对这两个目录中的每个 `.mjs`、`.js` 和 `.cjs` 文件运行 `node --check`。
  5. `diff.txt`：按 sha256 列出相对基准变更、新增和删除的文件，不含 `node_modules`。
  6. 去掉目录名中的 `.partial`，`SOURCE_COMMIT` 记录 S，`prepared.json` 记录新发布版、基准和线上发布版。
  - 它从不改动服务单元、其 drop-in、`/etc` 或 `/var/lib` 下的配置，也不改动其他发布版。
- **switch.sh** 把服务器脚本复制到 `$OPS` 并运行 `server/switch.py`；`activate` 和 `rollback` 以临时单元运行，SSH 连接中断也不会让它们只做一半。
  - `check` 和 `activate` 要求该单元仍在运行 prepare 记录的线上发布版，否则拒绝执行。生效的 drop-in 是按文件名排序最后一个设置 `ExecStart` 的文件；它还必须设置 `WorkingDirectory`，并至少两次写出线上发布版路径。
  - `activate` 保存该 drop-in，把其中的线上发布版路径替换为新发布版，运行 `daemon-reload` 和 `systemctl restart --no-block`，25 秒后仍未停止的旧主进程会被结束；然后最多等待 150 秒，直到新主进程从新发布版运行，并且在该单元的 `MUSE_PORT` 上以其 `MUSE_PUBLIC_ORIGIN` 的主机名请求 `GET /login` 返回 200。失败时恢复 drop-in 并重启上一发布版。完成后写入 `activation.json`。
  - `rollback` 恢复保存的 drop-in 并重启上一发布版，健康检查相同。
  - 模型目录（`MUSE_MODEL_CONFIG`）、环境文件和密钥不属于发布版；作为单独的步骤修改并记录。

## 发布可能需要的配置

网关新功能大多在配置前保持关闭，但有几项默认开启：查停用名单、供应商余额类拒绝改回 503、连接重试和地址缓存、启动时建生成库；[生产源码表](../../services/muse-accounts/README.zh.md#production-source)列出了每项设置及默认值。`activate` 之前，把该单元的环境文件与 S 中网关启动时会拒绝的设置对照：移除供应商直连后，`MUSE_DESKTOP_MODEL_TRANSPORT` 取 `relay` 以外的值，以及已退役的 `MUSE_ZHIPU_DIRECT_*` 和 `MUSE_USAGE_RATE_PER_MINUTE` 变量，都会阻止启动，`switch.py` 随后自动回滚。除非飞书登录配置把 `organizationSync` 设为 `false`，否则登录时会查询飞书部门；首次发布含此功能的版本前，确认飞书应用已开通并发布三项用户身份通讯录权限，或设为 `false`，或在单元里设 `MUSE_FEISHU_ORGANIZATION_SYNC=off`。环境文件和配置文件的修改与发布版放在同一次重启中，并记录这次修改。

## 剧壳导入定时器

剧壳导入（[`shell-import.mjs`](../../services/muse-accounts/README.zh.md)）用 `services/muse-accounts` 在某个 `main` 提交 C 上的单独一份运行，放在网关发布版旁边，所以换到新提交时什么都不用重启。[`shell-import/shell-import-timer.py`](shell-import/shell-import-timer.py)（root）负责准备、检查，并把它装成 `muse-shell-import.service` 和 `.timer`，每 4 小时（北京时间 02:20、06:20……）以 `muse-gateway` 身份、用主人存着的连接器 token 跑一次：

1. 在有仓库的机器上：`git archive --format=tar -o muse-accounts-<C10>.tar C services/muse-accounts`，`<C10>` 是 C 的前 10 个字符，再 `shasum -a 256 muse-accounts-<C10>.tar > SHA256SUMS`。把两个文件拷进 `/opt/muse/platform/operations/shell-import/incoming/`（只有 root 能进）。
2. `shell-import-timer.py prepare C`：核对 sha256，确认包是 C，解到 `/opt/muse/platform/releases/shell-import-<C10>`，再以 `muse-gateway` 身份加载导入任务的模块。
3. `shell-import-timer.py trial C`：用一个没有 token 的账号跑一次，必须在调用对方之前停下。C 改了匹配或分集规则时，这第一次打开会让下一轮把每部剧重新检查一遍。
4. `shell-import-timer.py install C`：按 C 写好两个单元并开启定时器。定时器会补跑：关着的时候错过了整点，装上时马上跑一轮；否则下一次在下一个 4 小时整点跑。`run-now` 马上跑一轮并打印数量；`status` 显示定时器、正在用的提交和最近几轮；`remove` 关掉定时器，导入文件夹留着。

脚本只打印状态和数量，从不打开连接器钥匙文件、连接器数据库或环境文件。

<a id="connector-keepalive"></a>
## 连接器保活

[`connector-keepalive/`](connector-keepalive/) 里是 `muse-connector-keepalive.service` 和 `.timer`，以 `muse-gateway` 身份每 15 分钟（:07、:22、:37、:52）跑一次 [`connector-keepalive.mjs`](../../services/muse-accounts/README.zh.md#connectors)。服务每次启动都读 `muse-minimal-accounts.service` 的 `WorkingDirectory`，在那里跑这个文件，所以用的总是线上发布版，每次 `switch.sh activate` 和 `rollback` 都自动跟着走，不用另做一步；那个目录不是以 `/gateway/services/muse-accounts` 结尾时，它以退出码 2 停下。它的连接器设置照抄网关 r41.1 的 drop-in，两边要一起改。

在第一个 `services/muse-accounts` 里有 `connector-keepalive.mjs` 的发布版 `activate` 之后，装一次：

1. 把两个文件拷到 `/etc/systemd/system/`，再 `systemctl daemon-reload`。它们替换 2026-12-04 试运行写的同名单元，那一版跑的是 `/opt/muse/platform/connector-keepalive-20261204` 下的副本；那个目录可以留着，要删就另做一步并记下来。
2. `systemctl start muse-connector-keepalive.service`。`systemctl show -p Result muse-connector-keepalive.service` 必须打印 `success`，`journalctl -u muse-connector-keepalive.service -n 10` 里必须是每个存着的 token 一行，外加一行 `summary`。
3. `systemctl enable --now muse-connector-keepalive.timer`，并在网关变更队列里记一笔。

`systemctl disable --now muse-connector-keepalive.timer` 就停了。退回到没有这个文件的发布版后，每次运行都会在 Node 找模块时失败；这样退回之前先关掉定时器。

<a id="spend-audit"></a>
## 花钱核对

[`spend-audit/`](spend-audit/) 里是 `muse-spend-audit.service` 和 `.timer`，每天上海时间 04:30 跑一次 [`spend-audit.mjs`](../../services/muse-accounts/README.zh.md#spend-audit)，核前一天。脚本只用 Node 自带的模块，跑的是 `/opt/muse/platform/spend-audit/spend-audit.mjs`，即某个 main 提交里那个文件的副本，所以不跟网关发版走，也不用重启网关。服务以 root 身份跑，只是为了读得到账本、生成库和云上 Muse 的会话日志；`ProtectSystem=strict` 只留 `/var/lib/muse/spend-audit` 可写，`PrivateTmp=yes` 让副本放在跑完就消失的私有 `/var/tmp` 里，`PrivateNetwork=yes` 让它不联网。

主人同意后装一次：

1. 把那个提交的 `services/muse-accounts/spend-audit.mjs` 拷到 `/opt/muse/platform/spend-audit/`（权限 0644），提交号写进旁边的 `COMMIT`；建 `/var/lib/muse/spend-audit`，权限 0700。
2. 把两个单元拷到 `/etc/systemd/system/`，再 `systemctl daemon-reload`。
3. `systemctl start muse-spend-audit.service`。`systemctl show -p Result muse-spend-audit.service` 必须打印 `success`，`journalctl -u muse-spend-audit.service -n 5` 里必须有一行以「账本和生成库副本已删」结尾的 `[spend-audit]`，报告目录里必须有当天的 `.md` 和 `.json`。
4. `systemctl enable --now muse-spend-audit.timer`，并在网关变更队列里记一笔。

`systemctl disable --now muse-spend-audit.timer` 就停了，报告留着。更新脚本就把新文件盖上去，再改 `COMMIT`。

## 下次发版要带的设置

[`next-release.conf`](next-release.conf) 列出下一次网关发版要写进自己 drop-in 的 `Environment=` 行。发版脚本把它们抄进新的 drop-in，发完把这个文件清回只剩 `[Service]`。

<a id="socket-activation"></a>
## 套接字激活

[`socket-activation/`](socket-activation/) 放着两个套接字单元和 `muse-minimal-accounts.service` 的一个 drop-in。`muse-minimal-accounts-web.socket` 占住 `127.0.0.1:19389`（nginx 的上游，也是该单元的 `MUSE_PORT`），以名为 `web` 的套接字交给网关。`muse-minimal-accounts-model.socket` 占住模型中转地址，以 `model` 交给网关；先把该单元的 `MUSE_MODEL_PORT`（以及不是 `127.0.0.1` 时的 `MUSE_MODEL_HOST`）写进文件，占位符还在时 systemd 拒绝加载它。`10-socket-activation.conf` 把两个套接字写进 `Sockets=`，并设 `TimeoutStopSec=30`；它的文件名排在所有发版 drop-in 之前，发版脚本找到的最后一个 drop-in 仍是它们自己的。网关这一侧（含停止时的排空和期限）见[监听与停止](../../services/muse-accounts/README.zh.md#listening-and-shutdown)。

按这个顺序安装：

1. 正在运行的发布版必须已经带 `services/muse-accounts/systemd-listeners.mjs`：更早的网关不理会传来的套接字，会在 systemd 占住的端口上以 `EADDRINUSE` 失败。
2. 把模型中转端口写进 `muse-minimal-accounts-model.socket`。
3. 把两个套接字文件复制到 `/etc/systemd/system/`，把 `10-socket-activation.conf` 复制到 `/etc/systemd/system/muse-minimal-accounts.service.d/`，再运行 `systemctl daemon-reload`。
4. 运行 `systemctl enable muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket`，不加 `--now`：正在运行的网关还占着这两个端口。
5. 切换一次，中断和平常重启一样：先 `systemctl stop muse-minimal-accounts.service`，再 `systemctl start muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket`，再 `systemctl start muse-minimal-accounts.service`。
6. 核对网关的启动日志写着 `(web inherited socket, model relay inherited socket)`，并且 `systemctl show -p TimeoutStopUSec muse-minimal-accounts.service` 输出 `30s`；后面的 drop-in 若设了 `TimeoutStopSec=`，会盖过这里的值。

`systemctl restart muse-minimal-accounts.service` 只重启网关。systemd 一直开着两个套接字，所以旧进程排空、新进程启动期间到达的请求在内核队列里等（每个套接字 `Backlog=1024`），不会收到 502，新进程开始监听后接着回答它们。每个请求要等排空（最多 `MUSE_SHUTDOWN_DRAIN_MS`，默认 10 秒）加上启动时间；这个和要小于 nginx 的 `proxy_read_timeout`（站点没另设时为 60 秒），否则等着的请求会收到 504。

停掉网关时套接字单元也要一起停：`systemctl stop muse-minimal-accounts-web.socket muse-minimal-accounts-model.socket muse-minimal-accounts.service`。套接字还在监听时，下一个请求会把服务重新拉起来。对两个套接字运行 `systemctl disable`，重启机器后它们就不再监听。要回到网关自己占端口：按上面停掉套接字和服务，disable 两个套接字，删掉 drop-in，运行 `systemctl daemon-reload`，再启动服务。

启动失败时，排队的请求会挂着：nginx 已经连上了套接字，每个请求要等到 `proxy_read_timeout` 才收到 504。服务随后达到启动次数上限时，systemd 连套接字也停掉，新请求又会被拒绝、收到 502。每次重启后都要看日志。

下一个发版脚本不能在 25 秒时 SIGKILL 旧进程，`r52g-20261204/r52g.py`（`health(kill_after=25)`）和 `server/switch.py` 现在都这样做。网关会在 `MUSE_SHUTDOWN_DEADLINE_MS`（默认 20 秒）内自己退出，否则由 systemd 的 `TimeoutStopSec=30` 结束；25 秒时的强杀会把更长的停止过程（例如调高了期限的）截断在写盘中途。只让停止超时去强杀，并且至少等 `TimeoutStopSec` 加上启动时间再判定启动失败。已发布的脚本保持不变。

## r40 发布脚本

2026-11-28 的 r40 发布改动的不只是上面脚本替换的两个目录：它还新增了一个模型目录，以及一个自带公开模型设置的 drop-in。它的服务器脚本放在 [`r40-20261127/`](r40-20261127/)；提交、路径、模型 ID 和 drop-in 名称都按那次发布写死在脚本里。

- `r40-build.sh` 在 r38 发布版（全是实文件）的副本上，从脚本里写定的 `main` 提交构建 `<发布根目录>/20261127-r40`；写入目标解析到新目录之外或是链接时就停止。
- `make-models-1128.py`（root）写出模型目录 `models-1128`：在 `models-1126` 的基础上加 `deepseek-v4.1-flash-abliterated`、`kimi-k3.1-pro` 和 `kimi-k3.1-pro-highspeed`。只打印 ID、数量和摘要。
- `r40.py`（root）有 `check`、`stage`、`stage-check`、`stage-stop`、`activate`、`after` 和 `undo` 几种模式。试跑用单独的 `muse-r40-staging.service`，监听 `127.0.0.1:19395`，有自己的测试账号和目录。没有通过的 `stage-check` 记录时 `activate` 拒绝执行；它只重启一次，健康检查失败就回到上一发布版；`undo` 删除 r40 的 drop-in 并重启一次。

## r41 发布脚本

2026-11-28 的 r41 发布保留 r40 的 drop-in，只在它后面加一个 drop-in：改发布版路径，并用 `LoadCredential=` 把连接器钥匙文件交给网关。它的服务器脚本放在 [`r41-20261128/`](r41-20261128/)；提交、路径和 drop-in 名称都按那次发布写死在脚本里。

- `r41-build.sh` 在线上 r40 发布版的副本上，从脚本里写定的 `main` 提交构建 `<发布根目录>/20261128-r41`，写入路径检查和 r40 的构建一样。
- `r41.py`（root）的模式和 r40 相同。`check` 和 `activate` 只用 `lstat` 看 `/etc/muse/connector.key`（root:root、0600、大小能装下 32 字节钥匙），从不打开它；不符合时 `activate` 拒绝执行。`stage` 给试跑单元一把自己的临时钥匙。`stage-check` 多查连接器状态、用假 token 测真实的 nexus 和剧壳、过期、剧本直链限制、调用记录、静态加密、删除，以及上游拒绝时带原因并写进日志。`undo` 删掉 r41 的 drop-in，回到 r40。

## r41.1 和 r42 发布脚本

这两版都保留之前所有的 drop-in，各自在后面加一个；服务器脚本在 [`r41.1-20261128/`](r41.1-20261128/) 和 [`r42-20261128/`](r42-20261128/)，提交、路径和 drop-in 名称都按那次发布写死在脚本里。每个 `*-build.sh` 都在线上发布版的副本上构建新发布目录，写入路径检查和 r40 的构建一样。`r411.py` 和 `r42.py`（root）的模式和 r41 相同（`check`、`stage`、`stage-check`、`stage-stop`、`activate`、`after`、`undo`）；`stage-check` 跑上一版的所有检查，再加上自己的。

- r41.1：连接器地址写明，连接器的 token 只对主人点名的连接器走明文 http（`activate` 加 `--allow-plaintext=nexus,drama-shell`），对方主机能用 https 以后自动改走 https。`undo` 回到 r41。
- r42：额度名单不再拦聊天，供应商没钱时报成暂时不可用，记下剧变的请求编号，`gpt-6.1-sol` 公开，剧壳上传接口单独限速。`undo` 回到 r41.1；在 r41.1 上，新鲜的停用名单里的账号聊天又会被拒，而管理台写的理由却说聊天照常，所以退回前先看 `check` 里的停用名单。

## r43 发布脚本

r43 发布保留之前所有的 drop-in，在 r42 的后面加一个：改发布版路径，把 `MUSE_STUDIO_CONFIG` 指向发布版自己的 `studio-config.json`，并取消已退役的 `MUSE_FEEDBACK_AI_CONFIG`；公开模型设置仍在 r42 的 drop-in 里。它的服务器脚本放在 [`r43-20261128/`](r43-20261128/)。`make-r43.py` 在本机用一个完整的 `main` 提交运行，通过每处都必须精确匹配的文本替换，从 r42 的脚本写出 `r43.py` 和 `r43-build.sh`；再跑一次就能把这次发布换到更新的提交。

- `r43-build.sh` 在线上 r42 发布版的副本上，从那个提交构建 `<发布根目录>/20261128-r43`，写入路径检查和 r40 的构建一样，并给副本一个自己的 Studio：抄过来的 backend 和 web 文件必须和 r23 的逐个相同，backend 里指向 r5 的 `node_modules` 链接换成一个逐文件核对过的副本，`studio/` 下任何链接都不能指向发布版之外，`studio-config.json` 是 r23 的 Studio 设置只把两个根改到 r43，按 r23 的所有者和 0600 写出，并以网关账号用发布版自己的加载器读一遍。
- `r43.py`（root）的模式和 r42 相同。`stage-check` 跑 r42 的所有检查，其中剧壳建剧接口和它的记录落在试跑连接器目录里，再加上 `studio-config`：以网关账号用发布版自己的加载器读发布版的 Studio 设置，并用两个 Node 各开一个内存数据库。健康检查通过后，`activate` 用改名把退役的意见 AI 文件移到 `/root/retired-20261128`（从不打开它）并记下这次移动；这一步失败只报告，网关留在 r43。`undo` 回到 r42、回到 r23 的 Studio 设置和那个文件原来的位置，退回前先确认 r42 自己的意见存储能打开现有记录。

## r44 发布脚本

r44 保留之前所有的 drop-in，在 r43 的后面加一个：改发布版路径，加 `MUSE_CONSOLE_PAGES=/console`、`MUSE_JUBIAN_SYNC=on` 和 `MUSE_JUBIAN_IMPORT_ROOT=/var/lib/muse-shell-import`；`MUSE_STUDIO_CONFIG` 仍由 r43 的 drop-in 指向 r43 的文件。服务器脚本在 [`r44-20261201/`](r44-20261201/)；提交、路径和 drop-in 名称都写死在脚本里。

- `r44-build.sh`（root）把 r43 复制成 `<发布根目录>/20261201-r44`，`gateway/services/muse-accounts` 换成这个提交的文件，保留发布版自己的 `node_modules`。它核对归档的提交和成员，并要求相对 r43 的文件差异和给定的 git diff 完全一致。
- `r44.py`（root）有 `check`、`stage`、`stage-check`、`stage-stop`、`activate`、`after`、`undo`、`nginx-check`、`nginx-apply` 和 `nginx-undo`；`local-trial` 在任意机器上跑试跑的那套检查。试跑单元是 `muse-r44-staging.service`，监听 `127.0.0.1:19396`，用自己的空状态和钥匙，不读线上环境文件。`activate` 要有通过的 `stage-check` 记录，只重启一次，健康检查失败就回到 r43；`undo` 删掉 drop-in，重启一次回到 r43。nginx 几个模式给 `/console/` 加 90 秒读超时，把 `/data/` 网页入口换成数据站的 service、Muse 客户端和 health 接口；其他 `/data/api/` 回 404，其他 `/data/` 页面跳到 `/console/data`。两个文件的 sha256 和写死的不一样就拒绝，改之前把两个文件备份到 `/root` 下，数据站的钥匙只显示成 `<hidden>`。

## r45 发布脚本

r45（2026-12-01）保留之前所有的 drop-in，在 r44 的后面加一个：r44 的设置，再加 `next-release.conf` 里的 `MUSE_TEXT_ONLY_MODELS=deepseek-v4.1-flash-abliterated`；nginx 不变。服务器脚本在 [`r45-20261201/`](r45-20261201/)；提交、路径和 drop-in 名称都写死在脚本里。

- `r45-build.sh`（root）把 r44 复制成 `<发布根目录>/20261201-r45`，去掉 r44 的回执，`gateway/services/muse-accounts` 换成这个提交的文件，保留发布版自己的 `node_modules`。它核对归档的提交和成员，并要求相对 r44 的文件差异和给定的 git diff 完全一致。
- `r45.py`（root）有 `check`、`stage`、`stage-check`、`stage-stop`、`activate`、`after` 和 `undo`；`local-trial` 在任意机器上跑试跑的那套检查。试跑单元是 `muse-r45-staging.service`，监听 `127.0.0.1:19397`。`activate` 要有通过的 `stage-check` 记录，只重启一次，健康检查失败就回到 r44；`undo` 删掉 drop-in，重启一次回到 r44。`after` 统计切换以后 nginx 在聊天和模型清单两个接口上的回复。
- `kimi-off.py`（root，放在 `r45.py` 旁边，用它的函数）把 `kimi-k3.1-pro` 和 `kimi-k3.1-pro-highspeed` 从公开清单里拿掉（主人 2026-12-01 11:15），用一个十九个 z 的 drop-in 覆盖 r42 的 `MUSE_PUBLIC_MODEL_IDS` 和 `MUSE_PUBLIC_MODEL_ROLES`。试跑（`127.0.0.1:19398`）用合成的模型目录运行 r45。`stage-check` 核对成员清单是否按配置顺序列出指定的四个型号，以及 `deepseek-v4.1-flash-abliterated` 是否只收文本。任一检查失败时以非零状态退出。`activate` 要求最近一次检查全部通过且试跑已经停止。`undo` 删掉 drop-in，重启一次，两个 kimi 就回来。

## r46 发布脚本

r46（2026-12-01 12:23，主人 11:31 批准）关掉自助注册：把 r45 复制一份，换上这个提交的 `services/muse-accounts`，在 kimi-off 后面加一个二十个 z 的 drop-in，设 `MUSE_SELF_REGISTRATION=closed`，`/register` 回 403。飞书登录和已有账号的密码登录不变，r45 和 kimi-off 的 drop-in 照旧生效。服务器脚本在 [`r46-20261201/`](r46-20261201/)，用法和 r45 一样；试跑单元是 `muse-r46-staging.service`，监听 `127.0.0.1:19400`，拒绝注册后会核对账号列表，确认该次尝试没有创建账号。切换前必须有与构建提交一致的试跑记录，且账号列表等所有检查均通过。服务重启后核对 `/login` 返回 200、`/register` 返回 403。`r46.py undo` 删掉 drop-in，重启一次回到 r45。

- `disable-two.py`（root）在 2026-12-01 12:49 按主人（12:46）的话停用了两个自助注册的账号：董佳琪（`a95fd033c16b7eb1`）和董佳棋（`d08c05d2e818f757`）。做法是停网关，以主人的账号 `ylk` 的身份用网关自己的 `store.setDisabled` 打上停用标记，对比全部 572 个账号（只有这两个变了，变的只有 `disabled` 和 `revision`），再启动网关（停了 13 秒）。停用前的账号文件留在 `/root/accounts-before-disable-20261201T124900.json`。网关停用账号不记审计日志，这一条就是记录；要恢复，用同样的办法把标记改成 `false`。 账号更新无法通过校验时，脚本会恢复原账号文件。停用校验和网关恢复均通过后才写成功记录。

## r47 发布脚本

r47（2026-12-01 18:30，主人 18:24 批准）按主人定的顺序公开六个模型，并把它们串成一条链：把 r46 复制一份，换上这个提交的 `services/muse-accounts`；`make-models-1201.py write` 在 `models-1128` 基础上建出 `models-1201`（给 `jubian` 线路加上 `deepseek-v4.1-flash-1017` 和 `gemini-4-argon`/`carbon`/`hydrogen`，钥匙只在进程里复制，从不打印）；在 r46 后面加一个二十一个 z 的 drop-in，写入新目录的 `EnvironmentFile`、`MUSE_PUBLIC_MODEL_IDS`、`MUSE_PUBLIC_MODEL_ROLES`、`MUSE_MODEL_FALLBACK_CHAIN` 和 `MUSE_RETIRED_MODEL_IDS`。服务器脚本在 [`r47-20261201/`](r47-20261201/)，用法和 r46 一样；试跑（`127.0.0.1:19401`）用假的模型目录，检查成员看到的清单：先是按顺序、带用途说明的六个，再是标成暂不可用的已下架模型。`after` 还按请求的模型统计实际由谁回答、跳过了哪些。`r47.py undo` 删掉 drop-in，重启一次回到 r46（旧清单和 `models-1128`）。

## r48 发布脚本

r48（2026-12-01 19:20，主人 19:15 批准）是 r47 只加上模型链的内存修复（后面的模型从记下的那几个字段重建请求，不再复制整个请求体）；常驻内存从 r47 上线 15 分钟时的约 3 GB 降到 r48 的约 1 GB。它的二十二个 z 的 drop-in 只把服务指向 r48；r47 的 drop-in（`models-1201`、六个模型、模型链和下架清单）照旧生效。服务器脚本在 [`r48-20261201/`](r48-20261201/)，用法和 r47 一样（试跑在 `127.0.0.1:19403`）。`r48.py undo` 回到 r47；不要退到 r47 之前，因为云上 Bot 现在用的是 `deepseek-v4.1-flash-1017`。

## r49 发布脚本

r49（2026-12-01 22:26，按主人 20:52 的常备批准发版）是 r48 加上额度账本：每次付费调用都按人冻结、扣费。它的二十三个 z 的 drop-in 把服务指向 r49，并设 `MUSE_CREDIT_OPENING_BEFORE`（切换那一分钟：在它之前建的账号拿一次开户额度）和 `MUSE_MONEY_TREE_FILE`；`activate` 会先建 `<账号目录>/credit/` 和它的模式文件。按主脑的要求，模式文件先设成 `record`（只记账、不拦人），等管理台能给人加钱、提醒确实能送到主人以后再改；`r49.py mode enforce` 不用重启就能切换，`r49.py mode record` 或 `off` 是最快的撤回。服务器脚本在 [`r49-20261201/`](r49-20261201/)，用法和 r48 一样（试跑在 `127.0.0.1:19405`，另外检查账本的启动日志和成员的 `/api/muse/credit/me`）；`after` 还统计账本自己的日志和 402 回复。`r49.py undo` 回到 r48；`credit/` 留着，对 r48 无害。

## r50 发布脚本

r50（2026-12-02 12:35，按主人 2026-12-01 20:52 的常备批准发版）给缺少有效创建时间的账号发放开户额度。意见箱取消每日条数限制（主人 2026-12-02 09:26），并把每个账号和来源地址组合的写入限流从每分钟 12 次提高到 30 次。下面的主人钱包检查也收进仓库。二十四个 z 的 drop-in 将服务指向 r50，继承 r49 的账本设置。

[r50 脚本](r50-20261202/)在 `127.0.0.1:19407` 试跑。`stage-check` 等待定时开户发放，确认旧测试账号收到 5,000 元、新账号收到 0 元，再在试跑账本里重放发放逻辑，确认余额和唯一的开户流水保持原样。提交意见前，从本轮检查开始至少经过一分钟，让该成员上轮的限流窗口自然结束。随后要求同一个 UTC 日内一分钟提交 30 条均成功，第 31 条返回 HTTP 429。`local-trial` 在临时目录检查同样的开户和意见箱行为。

`activate` 和 `undo` 在重启前核对生效的工作目录和启动命令。`undo --dry-run` 只读检查当前配置和 r49 的 drop-in。更新 drop-in、重载、核对配置或重启失败时，命令会尝试恢复并验证切换前的版本。无法验证恢复结果时，会报告原 drop-in 的路径和失败原因。`undo` 切回 r49，保留原账本模式、已入账的划拨和已提交的意见。`r50.py mode` 读取或设置付费调用的记账模式。即使是 `off`，定时开户发放仍会运行。

## r51 发布脚本

r51（2026-12-02 15:51，按主人 2026-12-01 20:52 的常备批准发版；范围是主脑 12-02 13:0x/13:10 定的）是 r50 加上：主人模型链上不是最后一个的模型，如果回 HTTP 200 却什么都没有（没有文字、思考、工具调用、结束原因或错误），就像被拒一样交给下一个模型，代码 `empty_answer`，那次的用量留在 `model_fallbacks` 里；网页搜索默认顺序是 `deepseek,gpt`，都失败时回第一个来源自己的失败；视频项目库在账号文件旁边打开。14:06 起服务跑的是有人手工改过的一份 r50（多了桌面字幕接口，靠它自己的 drop-in）；主人 15:20 决定不保留，所以 `activate` 把那个 drop-in 挪到 `/etc/systemd/system/muse-minimal-accounts.service.d.disabled-20261202/`，它的发布目录原样留着。r51 的二十五个 z 的 drop-in 只把服务指向 r51。服务器脚本在 [`r51-20261202/`](r51-20261202/)（试跑在 `127.0.0.1:19413`，因为线上网关占着 19410；试跑自己的账本用 `enforce`）。`r51.py undo` 回到 r50；`r51.py undo --subtitle` 同时把挪走的 drop-in 放回去，回到那份手工字幕版。

## r52 和 r52b 发布脚本

r52 在 2026-12-04 00:43 到 00:56 上线后被撤回：注册送额度进程会加载线上网关的 `credit-store.mjs`，r52 的版本每次打开账本都在写锁下把全部扣费扫一遍，于是网关的聊天预扣和结算报 `database is locked`（两次聊天回 502，一笔扣费没结算）。r52b 加上账本修复：每次账本写入最多等五秒，等别的连接放开写锁；只有网关会迁移或补写，每项一次性补写在账本的 `meta` 表里记一个标记。它的二十六个 z 的附加配置只把单元指向 r52b。r52b 按 main 构建，所以也带着 main 的对照考试名单读取代码；单元不设 `MUSE_EXAM_FILE` 时它不扣下任何剧（线上单元没设）。脚本在 [`r52-20261203/`](r52-20261203/)（暂存在 `127.0.0.1:19415`，管理台在 `29620`）。`stage` 还会加一个线上注册活动会计入的飞书注册账号，并通过 [`registration-drill.mjs`](r52-20261203/registration-drill.mjs) 让线上注册送额度进程的扫描对着暂存网关的文件跑；`stage-check` 在线上账本的副本上跑 [`lock-drill.mjs`](r52-20261203/lock-drill.mjs)：另一个进程像注册送额度进程那样扫描账本（不迁移地打开、用 `transfer` 发放、关闭），并每次持写锁 250 毫秒，同时网关的连接不停预扣和结算，每笔预扣、结算和扫描都必须成功。r51 的账本写入也不等待：`r52.py lock-drill r51` 用 r51 的 `credit-store.mjs` 跑同一个演练，注册送额度进程的扫描和网关的写入都会报 `database is locked`。`activate` 先把线上账本复制到 `/var/backups/muse-credit/<时间>/`（路径写进 `activation.json`），把账本标成 2、视频项目库标成 3，并删掉账本的一次性标记，让 r52b 重新打部门标签、补写 r51 留下的 basis。`r52.py undo` 删掉标记，把账本标成 1、视频项目库标成 2，再回到 r51；只删附加配置的话，r51 两个文件都打不开。只有主人决定要时，`activate --asr-cap=<任务数>,<秒数>` 才会在重启前一并设置 ASR 配置里每账号每天的两个上限（按 UTC 日），上线失败时改回原值；`r52.py asr-cap` 显示这两个数，`asr-cap <任务数> <秒数>` 或 `asr-cap off` 改写它们，网关下次启动时生效，`undo` 不动它们。

## r52c 发布脚本

r52c 是 r52b 加两个网关修复，没有别的改动：声线槽位的校验接受 Muse 桌面端 1.3.7 在 `acquire` 时发的 `registration_sha256`（r52b 回 400 `invalid_request`，桌面端就停止登记声线，那个说话人之后的对白镜头全被扣住）；发给 `gemini-*` 上游模型的请求，工具参数里不再带非字符串的 `enum` 值（Gemini 会拒掉整个请求）。账本、视频项目库、`store.mjs`、`credit-store.mjs`、`package.json` 和 Studio 云端文件都和 r52b 一样，所以 `activate` 和 `undo` 不改任何数据库标签或标记。它的二十七个 z 的附加配置只把单元指向 r52c。脚本在 [`r52c-20261204/`](r52c-20261204/)；暂存沿用 r52 的单元名、端口和目录，所以要先跑 `r52.py stage-stop`。`activate` 重启前先把线上账本复制到 `/var/backups/muse-credit/<时间>/`，r52c 起不来时回到 r52b；`r52c.py undo` 把附加配置挪开，重启一次回到 r52b。

## r52d 发布脚本

r52d 是 r52c 再加聊天按剧变实际扣的钱扣（主人 12-04），网关没有别的改动：它的附加配置还设了 `MUSE_CREDIT_SUPPLIER_LOG=jubian/deepseek-v4.1-flash`，网关用 jubian 路由的 key 读剧变的调用记录，把每笔聊天扣费按剧变的金额再结算一次，价格依据记为 `supplier`（剧变的所有路由用同一个 key，所以一份记录就覆盖全部聊天）；10 分钟内剧变没列出的扣费保留价目表金额。账本结构、视频项目库、`store.mjs`、`credit-store.mjs`、`package.json` 和 Studio 云端文件都和 r52b 一样，所以 `activate` 和 `undo` 不改任何数据库标签或标记；已经按剧变金额结算的扣费，`undo` 之后保持不变。暂存的调用记录路由指向一个 `.invalid` 主机，所以暂存的读取器会启动、会失败，但碰不到剧变；`stage-check` 要求恰好一行启动日志和一行读不到的日志。`after` 另外统计调用记录的日志行，以及切换以来按价格依据分的聊天扣费笔数。脚本在 [`r52d-20261204/`](r52d-20261204/)；暂存沿用 r52 的单元名、端口和目录，所以要先跑 `r52c.py stage-stop`。`activate` 重启前先把线上账本复制到 `/var/backups/muse-credit/<时间>/`，r52d 起不来时回到 r52b；`r52d.py undo` 把附加配置挪开，重启一次回到 r52b。

## r52f 发布脚本

r52f 是 r52d 再加两处改动，都是让聊天和出图按剧变实际扣的钱扣（主人 12-04：不拿价目表兜底），网关没有别的改动。调用记录的读取器启动时先读一次，之后任意 20 分钟内最多读 16 次，两次至少隔 37.5 秒；上一次读到的记录覆盖了多长时间，过了其中 60% 就再读，但两次之间最长不超过 90 秒；前后两次读到的记录没有一个相同的请求编号时会报出来。带剧变请求编号的聊天或出图扣费一直是 `estimated`，等剧变的记录到了再记成 `exact`；网关启动时把最近 10 分钟内结算的这类扣费重新放回等待名单；10 分钟内剧变没列出的扣费仍是 `estimated`，日志里写一行 `supplier_charge_unmatched`，记笔数和金额。`credit.mjs` 和 `credit-store.mjs` 有改动，但不迁移数据；账本结构、视频项目库、`store.mjs`、`package.json` 和 Studio 云端文件都和 r52d 一样，所以 `activate` 和 `undo` 不改任何数据库标签或标记。它的附加配置和 r52d 一样设 `MUSE_CREDIT_SUPPLIER_LOG`，排在 r52d 和考试名单的附加配置之后。`stage-check` 和 r52d 一样，要求恰好一行启动日志和一行读不到的日志。`after` 另外统计漏读和没对上的日志行，以及切换以来按种类、状态和价格依据分的聊天和出图扣费笔数。脚本在 [`r52f-20261204/`](r52f-20261204/)；暂存沿用 r52 的单元名、端口和目录，所以要先跑 `r52d.py stage-stop`。`activate` 重启前先把线上账本复制到 `/var/backups/muse-credit/<时间>/`，r52f 起不来时回到 r52d；`r52f.py undo` 把附加配置挪开，重启一次回到 r52d，那时仍是 `estimated` 的扣费保留价目表金额或报价。

## r52g 发布脚本

r52g 是 r52f 再把调用记录的读取均匀摊开，网关没有别的改动。任意 20 分钟内仍最多读 16 次，但两次至少隔 75 秒，不再是 37.5 秒：按 12-04 的流量 r52f 大约每 62 秒读一次，每个 20 分钟窗口开始后约 16 分钟就用完 16 次，然后停约 4 分钟，比最新 1000 条覆盖的时间还长，所以 17:10 那次停顿后有 1,465 笔扣费一直是 `estimated`。`MUSE_CREDIT_SUPPLIER_LOG_READS` 少到做不到每 `MUSE_CREDIT_SUPPLIER_LOG_MS` 读一次时，网关拒绝启动；附加配置两个都没设。运行代码里只有 `supplier-charges.mjs` 有改动，所以 `activate` 和 `undo` 不改任何数据库标签或标记，扣费在两个方向上都按 r52f 的规则。它的附加配置排在 r52f 的之后。脚本在 [`r52g-20261204/`](r52g-20261204/)；暂存沿用 r52 的单元名、端口和目录，所以要先跑 `r52f.py stage-stop`。`activate` 重启前先把线上账本复制到 `/var/backups/muse-credit/<时间>/`，r52g 起不来时回到 r52f；`r52g.py undo` 把附加配置挪开，重启一次回到 r52f。

## r53 发布脚本

r53 就是 `r53-20261205/r53-build.sh` 里 `COMMIT` 写的那个 `main` 提交，含 r52g 的全部改动，另外有：主人的剧变访问令牌和个人日志、连接器到期提醒、P-C5、P-C8、P-C10、P-C11、P-C13 的日志行、收到 SIGTERM 后的排空和 systemd 套接字代码（这次不装套接字）、视频暂停、花费上限和成片重拉、人像、精确到百万分之一元的供应商金额，以及任务退款抵掉预扣。账本、视频项目文件、`credit-store.mjs`、`store.mjs`、`package.json` 和 Studio 云端文件都是 r52g 的。r53 第一次启动时在生成库里原地加 `portraits`、`portrait_grants` 两张表和 `generations.cost_micros` 一列，`user_version` 仍是 2，r52g 照样能打开，所以 `activate` 和 `undo` 不改任何数据库标签或标记。它的附加配置排在 r52g 的之后，保留 `MUSE_CREDIT_SUPPLIER_LOG`，另加 `MUSE_OWNER_ACCOUNT_ID`、`MUSE_GEN_NOTES`（2026-12-04 在网关变更队列登记的值）和 `TimeoutStopSec=30`；30 秒盖过稳定性附加配置的 20 秒，让网关自己 20 秒的停止期限先到。`r53.py` 从不强杀旧进程，只让 systemd 的停止超时去杀，符合[套接字激活](#socket-activation)一节的要求。

脚本在 [`r53-20261205/`](r53-20261205/)；暂存沿用 r52 的单元名、端口和目录，所以要先跑 `r52g.py stage-stop`。暂存以探测管理员为主人，带线上的 `MUSE_GEN_NOTES` 和 `TimeoutStopSec=30`。`stage-check` 在 r52g 的检查之外还查：两个端口都是自己监听的启动行；访问令牌卡只有主人看得到；说明能被 r53 自己的解析器读通；按剧变公开价目，2.0 480p 5 秒 9:16 报价和上限都是 233 分；暂存生成库和暂存管理台的副本里有人像两张表和新列；线上生成库的副本先被 r53 打开两次、再被 r52g 打开；还有停止演练：第三个 r53 网关（`muse-r53-stop-drill.service`，`127.0.0.1:19417`）挂着一个空闲的长连接，经 systemd 停止要在 20 秒内结束，不出现超期行，也不被强杀；`r53.py stop-drill r52g` 用 r52g 的网关跑同样的演练。`activate` 重启前先把线上账本和生成库复制到 `/var/backups/muse-credit/<时间>/`，重新加载后 `TimeoutStopUSec` 不是 `30s` 就拒绝，r53 起不来时回到 r52g；`r53.py undo` 把附加配置挪开，重启一次回到 r52g，停止超时回到 20 秒，排队中引用 `portrait:` 的视频在那里失败，不扣钱。

## 主人钱包检查

[`wallet-check/`](wallet-check/) 是 2026-12-02 装在 `/opt/muse/platform/wallet-check/` 的只读检查，用来每小时看一次主人的账本钱包（主脑要求低于 ¥2000 和低于 ¥1000 时各说一声）。`owner-wallet.sh` 以网关用户运行 `owner-wallet.mjs`，只读打开 `credit/credit.sqlite`，只打印已花、冻结、剩余三个数（元）。不读钥匙，不改任何东西。
