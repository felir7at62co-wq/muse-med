# 从一个 main 提交发布云端 Muse

[English](README.md) | 中文

从本地 Muse `main` 分支的单个提交准备、切换、检查或回滚 `muse-cloud.service`。准备过程与线上服务并行。切换通常等正在执行的工作完成或暂停后再重启服务。

## 配置发布环境

在能通过 SSH 访问 macOS Git 主机和云服务器的机器上运行发布脚本。脚本在 Git 主机上执行 Git 命令。每条命令中的 `S` 都应使用同一个短或完整提交 ID。提交必须位于 Git 主机的本地 `main`，显式设置 `ALLOW_OFF_MAIN=1` 可以放宽该限制。

| 变量 | 含义 |
|---|---|
| `MUSE_RELEASE_GIT_HOST` | Git 主机的 SSH 地址，例如 `user@host` |
| `MUSE_RELEASE_GIT_REPO` | 本仓库在 Git 主机上的绝对路径 |
| `MUSE_RELEASE_SERVER` | 云服务器的 SSH 地址，以 root 登录 |

发布前按服务器上 `/opt/muse/cloud/staging/queue.md` 及同目录 README 记录改动。由一位负责人汇总队列，安排一次重启。服务器上的 `$OPS` 表示仅 root 可访问的 `/opt/muse/cloud/operations/release-main-<S 的前 10 个字符>`。其中的 `release.path` 指向发布目录，发布目录中的 `SOURCE_COMMIT` 记录完整提交 ID。

## 准备、切换与检查

| 步骤 | 命令 | 预期结果 |
|---|---|---|
| 预检 | `./prepare.sh S --check-only`、`./switch.sh S --check-only`、`./check.sh S --check-only` | 只读检查资源、当前服务和任务空闲状态。即使命令正常退出，也要查看切换预检的输出。 |
| 准备 | `./prepare.sh S` | 核验源码、构建运行时及插件、创建下一版配置、执行演练并生成 `$OPS/prepared.json`。 |
| 审查 | 在服务器读取 `$OPS/carry.txt` 和 `$OPS/dump/compare.txt` | 切换前审查相对线上插件和组合配置的变更，核对随包构建的红果引擎哈希。 |
| 切换 | `./switch.sh S [--wait-minutes 60]` | 重启并检查就绪状态，转写运行器保持暂停。 |
| 检查 | `./check.sh S [--keep-paused]` | 确认已安装版本及其状态，并输出队列处理计划。默认恢复由本次发布暂停的运行器。 |
| 收尾 | `./finish.sh S`，再执行 `./finish.sh S --apply` | 审查计划后移出已发布条目。应用计划需要 `$OPS/checked.ok`。 |

[准备脚本](prepare.sh)传输 Git 归档，服务器核验校验和后开始构建。默认传输路径使用 Git 主机上临时启动的 tailnet HTTP 服务。Git 主机到服务器的链路较慢时，可用 `--relay` 经发起命令的机器转发归档，或用 `--delta=B` 从已准备的版本发送差量。服务器重建的完整目录必须与 Git 主机的清单一致。服务器在 `$OPS/stages` 记录已完成的阶段，重试时跳过这些阶段。若先前阶段的输入发生变化，先查看该阶段输出及记录，再重新执行。

准备阶段按锁文件构建工作区和插件归档，创建独立的 `muse-cloud-next` 配置，检查其链接，并与线上组合配置对比。要发布配置变更，运行准备脚本前将完整候选配置放到 `/opt/muse/cloud/staging/next/cloud.patch.yml`。脚本会输出差异。该文件不存在时沿用线上配置。由他人直接在线上更新的插件，用 `--carry-live=<插件>` 原样沿用线上目录，不安装本次构建的版本。这类插件的线上版本与构建不同时，准备会停止，除非本次发布沿用它，或用 `--replace-live=<插件>` 指明替换它。演练使用一次性的 home 和私有回环监听地址，在隔离环境中检查组合加载、客户端静态资源和 Bot 状态接口。线上 Bot 调度、生产账号访问和飞书投递需要单独验证。

[切换脚本](switch.sh)在临时 systemd 单元中持发布锁运行。它按准备记录核对待切换配置、下一版配置目录和生效中的服务 drop-in。线上配置目录在准备之后有变动、其中有暂存待装的插件，或 `/opt/muse/cloud/operations` 下有其他操作仍在等待（其 `activate*.sh` 旁没有 `activated.ok`、`rolled-back.ok` 或 `abandoned.ok`）时，切换会停止。停服前会再查一遍。清除这些阻挡之前，先问明该项工作的负责人。空闲检查涵盖运行器批次状态、会话、待处理收件箱或队列、终端、调度及 Bot 工作。使用 `--allow-desk-turns` 放行能识别的转写工作台轮次，或使用 `--restart-busy` 记录在途工作后直接切换前，先查看完整状态。

确认可停止后，脚本写入 `before.json`、停止服务并生成仅 root 可读的状态备份。随后将线上配置目录的用户自定义层复制到下一版本，保留准备结束后写入的模型设置。脚本再交换配置目录，安装发布 drop-in 与待切换的云端配置，等待新 PID 和新客户端就绪。若计划停用数据站 webhook，可在切换前创建 `$OPS/retire-station-events`。切换会备份生效中的 webhook drop-in 并关闭其密钥文件设置。回滚会恢复原 drop-in。停服后失败时默认自动回滚，可用 `--no-auto-rollback` 关闭。

[检查脚本](check.sh)将正在提供的 Bot 客户端与构建产物对比，将 Bot 和会话清单与 `before.json` 对比，并检查飞书是否就绪、绑定是否与保存状态一致。它核对生效版本和配置，默认观察新 PID 和重启次数五分钟，写入 `after.json` 并在通过后生成 `checked.ok`。脚本通过管道把一次性登录链接写到 Git 主机的 `~/Muse云端登录链接.txt`，文件模式为 `0600`。只读的 `--check-only` 输出当前诊断，不发送链接，也不恢复转写运行器。`--accept-feishu-additions` 在主人同意之后接受新增的飞书聊天绑定，例如发布为聊天建的 Bot：切换前已有的每一条绑定都必须不变，取自 `before.json`，早于该开关的发布则取自 `$OPS/feishu-before.json`，它由 `gate.py bindings-from-state <state.json>` 根据保存的状态生成。不带开关时绑定必须完全相同。

[收尾脚本](finish.sh)按队列条目中的首个提交 ID 判断该项是否随 `S` 发布。它保留其他服务的条目，并将标为已应用的条目移出留档。若改动通过另一提交合入或被后续条目替代，核对当前队列后按需使用 `--ship "<标题片段>"` 或 `--keep "<标题片段>"`。应用计划时会检查队列哈希、备份原队列并在 `staging/shipped/` 生成发布记录。

## 云端的红果下载

云端把红果 SDK 播放限制在 480p，并使用 Linux 版 SDK 播放助手。插件归档两者都不带：桌面版不限高度，也没有 Linux 助手。这两项是云端设置，准备阶段从线上服务带过去。

在 `cloud.patch.yml` 中保留下面这一行。补丁行会替换插件的整个配置，所以这一行要重写 `third_party/plugins/muse-hongguo-download/cordis.patch.yml` 里插件自己的设置；那边改了，这里也要跟着改。

```yaml
- id: muse-hongguo-download
  config:
    quality: auto
    ffprobeExecutable: !!js process.env.DSH_FFPROBE_PATH || process.env.FFPROBE_PATH || ''
    ffmpegExecutable: !!js process.env.DSH_FFMPEG_PATH || process.env.FFMPEG_PATH || ''
    sdkMaxHeight: 480
```

助手是 `hongguo-sdk-playback`，一个 37 MB 的 x86-64 Linux 可执行文件，SHA-256 为 `9910c5be71740e6ad1d6e9aed28b6e278dd2bf56c25f78fb539689f0878c23ef`。把它放在配置目录之外，`muse-cloud` 可读可执行，并在发布 drop-in 里用 `Environment=MUSE_SDK_PLAYBACK_BIN=<绝对路径>` 指向它。准备阶段从线上 drop-in 生成下一个 drop-in，所以这一行会一直保留。插件只通过托管的 `subprocess` 服务启动助手，不会把凭据传给它。

发布改装构建出的插件、而不是用 `--carry-live=muse-hongguo-download` 时，先确认 `cloud.patch.yml.next` 有这一行，drop-in 指向了助手。

### 经统一下载服务

账号插件在云上和桌面一样提供统一下载服务的客户端。发布改装构建出的插件之后，云上的下载先试[统一下载服务](../../services/muse-source/README.zh.md)，服务暂时接不了时回到本机引擎。同一次发布在这一行里加上 `remotePurpose: transcribe`，让云上要转写小版本；并在 drop-in 里加上 `Environment=MUSE_SOURCE_CLIENT=cloud`，让服务把云上记为客户端。服务上线、已经为云上下载过之后，再在这一行加上 `remoteMode: only`：云上从此不再运行本机引擎，下载改为等服务。把云上登录的账号列进服务的 `botAccounts`，因为云上所有 Bot 都用这个账号下载。

## 常驻设置

发布 drop-in 旁边有两个 drop-in，放的是主人给这台主机定的设置。发布从不写它们，所以重建的主机要在第一次发布前重新装上；缺了第一个时，准备和检查都会停下。

| Drop-in | 设置 | 原因 |
|---|---|---|
| `machine-ssh.conf` | `Environment=MUSE_MACHINE_SSH_HOSTS=1` | 机器探测列出这台主机的 SSH 主机别名，Bot 靠它们连到主人的 Mac（主人，2026-11-28）。 |
| `video-slots.conf` | `Environment=MUSE_VIDEO_SLOTS=8` | 转写 Bot 可以同时检查 8 个视频；不设时按主机的 CPU 线程数算。 |

## 发布之间保持服务在线

以 root 运行一次 [`health/install.sh`](health/install.sh)，`muse-cloud.service` 就会开机自启，并装上一个每分钟一次的定时器去跑 [`health/health.py`](health/health.py)。检查探测 tailnet 地址上的网页入口：任何 HTTP 状态都算有应答，重定向不会被跟随，Muse 忙着做 Bot 的事不算卡死。卡死指单元是 `active` 却连续五次没有应答，或单元是 `failed`。单元是 `inactive` 时不动它，因为有人停了它（发布在停与启之间，或运维手动停），正在启动或停止的单元则等待。这台机器没有探测地址时（例如 tailnet 断了）什么都不计数。单元卡死时，检查不等待地取部署锁，所以不会抢在发布前面，并且每小时最多重启一次；连续两次重启都没用之后只记录。重启先写进状态再执行，所以卡住的重启不会下一分钟重复。重启前，以 Muse 用户身份读到的在途会话编号进入记录。检查不读任何密钥，也不对外发送：`/var/log/muse-cloud-health/` 里的 `alerts.jsonl` 每行一个 JSON，事件有 `probe-failing`、`stuck`、`restarted`、`restart-failed`、`restart-skipped`、`recovered`、`gave-up`、`deploy-running`、`unit-inactive` 和 `address-missing`，由巡查读取并上报。`install.sh --remove` 移除定时器。

## 回滚与清理

运行 [`./rollback.sh S --check-only`](rollback.sh) 查看回滚计划。切换后的检查失败时运行 `./rollback.sh S`。该命令恢复先前的配置目录、服务 drop-in 和云端配置，带回当前用户设置，并确认正在提供先前版本的客户端。它只解除本次发布设置的转写暂停。仅在状态受损时使用 `--restore-state`，恢复备份会覆盖切换后新增的 Bot 和会话变更。

若回滚脚本无法运行，手动操作前先查看 `$OPS/prepared.json`、`$OPS/before.json` 和回滚日志。

1. 停止 `muse-cloud.service`。若下一版已上线，先保全 `profiles/muse-cloud/cordis.patch.yml` 中当前的用户自定义层。
2. 若配置目录已经交换，移开失败版本，将 `profiles/muse-cloud.before-<S 的前 10 个字符>` 恢复为 `profiles/muse-cloud`。把保全的用户自定义层复制到恢复后的目录。
3. 确认安装的发布 drop-in 与本次准备的文件一致后再移除。恢复上一版发布 drop-in、本次保存的 webhook drop-in（若存在），以及 `$OPS/backup/cloud.patch.yml.before`。只有 `$OPS/station-events-retired.created` 表明本次发布创建了 `station-events-retired.conf`，才移除该文件。
4. 重新加载 systemd，确认 `ExecStart` 指向上一版本。启动服务，将提供的客户端与 `before.json` 中的哈希比对。
5. 仅在 `$OPS/runner-pause.json` 记录了 `"wePaused": true` 时，才将运行器 `control.json` 中的 `"paused"` 设为 `false`。

在恢复窗口内保留回滚配置目录和备份。状态归档包含机密文件。若在线或预览服务仍引用旧版目录，应继续保留该版本。
