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
| 收尾 | `./finish.sh S`，再执行 `./finish.sh S --apply` | 审查计划后移出已发布条目、删除较早的发版备份。应用需要 `$OPS/checked.ok`。 |

[准备脚本](prepare.sh)传输 Git 归档，服务器核验校验和后开始构建。默认传输路径使用 Git 主机上临时启动的 tailnet HTTP 服务。Git 主机到服务器的链路较慢时，可用 `--relay` 经发起命令的机器转发归档，或用 `--delta=B` 从已准备的版本发送差量。服务器重建的完整目录必须与 Git 主机的清单一致。服务器在 `$OPS/stages` 记录已完成的阶段，重试时跳过这些阶段。若先前阶段的输入发生变化，先查看该阶段输出及记录，再重新执行。

准备阶段按锁文件构建工作区和插件归档，创建独立的 `muse-cloud-next` 配置，检查其链接，并与线上组合配置对比。要发布配置变更，运行准备脚本前将完整候选配置放到 `/opt/muse/cloud/staging/next/cloud.patch.yml`。脚本会输出差异。该文件不存在时沿用线上配置。线上配置有自己的 `muse-account` 一行，补丁行会替换插件的整个配置，所以发布在 `apps/desktop-host/config/desktop.cordis.patch.yml` 里给 `muse-account` 新加的设置，要在候选配置的这一行里再写一遍才会到云端：知识库这次发布要在那里加 `knowledgeTool: true`，考题写入检查要加 `knowledgeGuard: {root: /var/lib/muse-cloud/workspace/知识库, fingerprints: /var/lib/muse-console/exam-guard/fingerprints.json}`。由他人直接在线上更新的插件，用 `--carry-live=<插件>` 原样沿用线上目录，不安装本次构建的版本。这类插件的线上版本与构建不同时，准备会停止，除非本次发布沿用它，或用 `--replace-live=<插件>` 指明替换它。演练使用一次性的 home 和私有回环监听地址，在隔离环境中检查组合加载、客户端静态资源和 Bot 状态接口。线上 Bot 调度、生产账号访问和飞书投递需要单独验证。

[切换脚本](switch.sh)在临时 systemd 单元中持发布锁运行。它按准备记录核对待切换配置、下一版配置目录和生效中的服务 drop-in。线上配置目录在准备之后有变动、其中有暂存待装的插件，或 `/opt/muse/cloud/operations` 下有其他操作仍在等待（其 `activate*.sh` 旁没有 `activated.ok`、`rolled-back.ok` 或 `abandoned.ok`）时，切换会停止。停服前会再查一遍。清除这些阻挡之前，先问明该项工作的负责人。空闲检查涵盖运行器批次状态、会话、待处理收件箱或队列、终端、调度及 Bot 工作。使用 `--allow-desk-turns` 放行能识别的转写工作台轮次，或使用 `--restart-busy` 记录在途工作后直接切换前，先查看完整状态。

确认可停止后，脚本写入 `before.json`、停止服务并保存仅 root 可读的状态备份。准备阶段已在服务运行时（低优先级的 `hot-backup` 阶段）备好大部分，停服时只补备份开始之后改过的文件；没有六小时内的热备份时，停服时才做整份备份，很慢（2026-12-08 那次 16 GB 用了 4 分 41 秒）。备份不含 `file-history`（文件工具留的旧版副本，只增不改）：回滚不恢复它，回滚后它保持现状。随后将线上配置目录的用户自定义层复制到下一版本，保留准备结束后写入的模型设置。脚本再交换配置目录，安装发布 drop-in 与待切换的云端配置，等待新 PID 和新客户端就绪。若计划停用数据站 webhook，可在切换前创建 `$OPS/retire-station-events`。切换会备份生效中的 webhook drop-in 并关闭其密钥文件设置。回滚会恢复原 drop-in。停服后失败时默认自动回滚，可用 `--no-auto-rollback` 关闭。

[检查脚本](check.sh)将正在提供的 Bot 客户端与构建产物对比，将 Bot 和会话清单与 `before.json` 对比，并检查飞书是否就绪、绑定是否与保存状态一致。它核对生效版本和配置，默认观察新 PID 和重启次数五分钟，写入 `after.json` 并在通过后生成 `checked.ok`。脚本通过管道把一次性登录链接写到 Git 主机的 `~/Muse云端登录链接.txt`，文件模式为 `0600`。只读的 `--check-only` 输出当前诊断，不发送链接，也不恢复转写运行器。`--accept-feishu-additions` 在主人同意之后接受新增的飞书聊天绑定，例如发布为聊天建的 Bot：切换前已有的每一条绑定都必须不变，取自 `before.json`，早于该开关的发布则取自 `$OPS/feishu-before.json`，它由 `gate.py bindings-from-state <state.json>` 根据保存的状态生成。不带开关时绑定必须完全相同。

[收尾脚本](finish.sh)按队列条目中的首个提交 ID 判断该项是否随 `S` 发布。它保留其他服务的条目，并将标为已应用的条目移出留档。若改动通过另一提交合入或被后续条目替代，核对当前队列后按需使用 `--ship "<标题片段>"` 或 `--keep "<标题片段>"`。应用计划时会检查队列哈希、备份原队列并在 `staging/shipped/` 生成发布记录。处理完队列后，收尾脚本通过 [`server/prune-backups.py`](server/prune-backups.py) 保留最新的三份发版备份（带 `home-state.tar` 的 `$OPS/backup/`）和线上那一版的备份，删掉其余的 `backup/` 目录；`--keep-backups N` 可以改份数（主人，2026-12-05）。旁边的日志、dump 和收据都保留。回滚只读取本次发版自己的备份。

## 云端的红果下载

云端按片源清晰度下载红果剧，现在的剧是 1080p，这是主人 2026-12-05 的选择：转写只读声音，转写 Bot 按 1080×1920 的像素位置裁帧。`cloud.patch.yml` 里没有 `muse-hongguo-download` 这一行。部署补丁只改根组合，而这个插件的条目在各个 Agent 预设里，这样的一行匹配不到任何条目。

云端使用 Linux 版 SDK 播放助手，插件归档不带它。助手是 `hongguo-sdk-playback`，一个 37 MB 的 x86-64 Linux 可执行文件，SHA-256 为 `9910c5be71740e6ad1d6e9aed28b6e278dd2bf56c25f78fb539689f0878c23ef`。把它放在配置目录之外，`muse-cloud` 可读可执行，并在发布 drop-in 里用 `Environment=MUSE_SDK_PLAYBACK_BIN=<绝对路径>` 指向它。准备阶段从线上 drop-in 生成下一个 drop-in，所以这一行会一直保留。插件只通过托管的 `subprocess` 服务启动助手，不会把凭据传给它。

发布改装构建出的插件、而不是用 `--carry-live=muse-hongguo-download` 时，先确认 drop-in 指向了助手。

线上这份助手是谁、用什么源码构建的，没有记录。上游不出 Linux 版；[`build-sdk-playback-linux.sh`](../../third_party/plugins/muse-hongguo-download/scripts/build-sdk-playback-linux.sh) 用插件 `SOURCE.json` 里那个版本的上游源码重新构建，并打印上游版本、镜像摘要和 SHA-256。重建出的助手 SHA-256 和上面那个不同；它替换线上助手时，把这些值记进本节。

## 常驻设置

发布 drop-in 旁边有三个 drop-in，放的是主人给这台主机定的设置。发布从不写它们，所以重建的主机要在第一次发布前重新装上；缺了第一个时，准备和检查都会停下。

| Drop-in | 设置 | 原因 |
|---|---|---|
| `machine-ssh.conf` | `Environment=MUSE_MACHINE_SSH_HOSTS=1` | 机器探测列出这台主机的 SSH 主机别名，Bot 靠它们连到主人的 Mac（主人，2026-11-28）。 |
| `video-slots.conf` | `Environment=MUSE_VIDEO_SLOTS=12` | 转写 Bot 可以同时检查 12 个视频；不设时按主机的 CPU 线程数算。 |
| `video-prep.conf` | `Environment=MUSE_VIDEO_PREP_DIR=/opt/muse/cloud/state/video-prep` 和 `ReadWritePaths=/opt/muse/cloud/state/video-prep` | 短剧预设存放视频预处理的地方：在转写 Bot 看到之前提前识别后面几集的字幕，最多 8 GiB（`prepMaxBytes`），剩余空间不到 10 GiB 时暂停（`prepMinFreeBytes`）（主人定的）。装这个 drop-in 的那次发布之前，先为 `muse-cloud` 建好这个目录。不设时预设把它放在产品主目录下；设成空值就关掉预处理。演练改用一次性的目录。 服务单元带 `ProtectSystem=strict`，所以这个 drop-in 还要在 `ReadWritePaths` 里写上这个目录：少了它，视频审看插件写不进去、拒绝启动，所有 Bot 的会话都续不上。prepare 和 check 发现服务写不了这个目录时会停下。 |

## Bot 用的 `muse` 命令

云上 Bot 经 `/usr/local/bin/muse` 用 [`muse` 命令](../../packages/host/muse-account/README.zh.md)读管理台。[cli/install.sh](cli/install.sh) 把启动脚本 [cli/muse](cli/muse) 装到那里，并填上 [server/env.sh](server/env.sh) 里的发布用 Node；那个 Node 换了要再跑一次，`cli/install.sh --remove` 把命令去掉。发布不装也不更新它：启动脚本跑的是线上版本里的命令，版本从发布 drop-in 给的 `MUSE_CLOUD_RELEASE` 找，shell 里没有这个变量时问 systemd。`muse --version` 输出 `cloud` 加 `SOURCE_COMMIT` 的前 10 个字符。

启动脚本设了 `MUSE_CLI_TURN_ONLY=1`，所以命令只在 Muse 的一轮里回答：用 Host 给每次 Bot shell 调用的凭证，照 `muse_console_read` 同一条规则判。它从不读 `/var/lib/muse-cloud/home/muse-account/session.json` 里共用的登录，所以别人在聊天软件里发起的一轮不能借它读账号的用量。经 SSH 登上去手敲 `muse` 会被拒绝，要查东西用桌面那份。只有线上配置的 `muse-account` 那一行打开了 `consoleTools`，才有这个凭证；没开时每次调用都会被拒绝。[tests/muse-cli.test.sh](tests/muse-cli.test.sh) 用本仓库的构建检查启动脚本。

## 发布之间保持服务在线

以 root 运行一次 [`health/install.sh`](health/install.sh)，`muse-cloud.service` 就会开机自启，并装上一个每分钟一次的定时器去跑 [`health/health.py`](health/health.py)。检查探测 tailnet 地址上的网页入口：任何 HTTP 状态都算有应答，重定向不会被跟随，Muse 忙着做 Bot 的事不算卡死。卡死指单元是 `active` 却连续五次没有应答，或单元是 `failed`。单元是 `inactive` 时不动它，因为有人停了它（发布在停与启之间，或运维手动停），正在启动或停止的单元则等待。这台机器没有探测地址时（例如 tailnet 断了）什么都不计数。单元卡死时，检查不等待地取部署锁，所以不会抢在发布前面，并且每小时最多重启一次；连续两次重启都没用之后只记录。重启先写进状态再执行，所以卡住的重启不会下一分钟重复。重启前，以 Muse 用户身份读到的在途会话编号进入记录。检查不读任何密钥，也不对外发送：`/var/log/muse-cloud-health/` 里的 `alerts.jsonl` 每行一个 JSON，事件有 `probe-failing`、`stuck`、`restarted`、`restart-failed`、`restart-skipped`、`recovered`、`gave-up`、`deploy-running`、`unit-inactive`、`address-missing` 和 `diagnostic-report`，由巡查读取并上报。`install.sh --remove` 移除定时器。

连续第二次没有应答时（每次卡住只做一次），检查用 `kill -USR2` 向卡住的 Muse 要一份 Node 诊断报告，事后能读出卡在哪；重启仍要等到第五次。报告里有 JavaScript 和原生调用栈、libuv 句柄（带地址的套接字、被监视的路径：监听口还在不在）、堆和 CPU 用量、已加载的库、资源上限和命令行。只有 `/proc/<pid>/cmdline` 里同时有 `--report-on-signal` 和 `--report-exclude-env` 才发信号：缺前者，SIGUSR2 会直接结束 Node；缺后者，报告会把所有环境变量（包括密钥）写到盘上。[`server/dropin.py`](server/dropin.py) 把这些参数写进每次发布的 drop-in，连同 `--report-signal=SIGUSR2`、`--report-exclude-network` 和 `--report-directory=/var/log/muse-cloud/node-reports`，现有 drop-in 里已有的参数保留不重复；命令行里如果带着像密钥的参数，发布就停下，因为报告会记下命令行。切换时把这个目录设为服务用户所有、权限 0700，检查只保留其中最新的五份 `report.*.json`（包括崩溃报告）。`diagnostic-report` 记录写明 pid、信号有没有发出、没发的原因。 若现有报告信号不是 SIGUSR2，准备阶段会停止。报告参数写在 Node 的选项终止符之前。切换停旧进程时，停了 30 秒还没停完，也照这个办法向旧进程要一次报告（[`server/stop-report.sh`](server/stop-report.sh)，`STOP_REPORT_AFTER_S`），停得慢时能看出是什么拖住了；报告由 Node 的事件循环写，循环一直卡到 systemd 的 SIGKILL 就写不出来。

插件日志（`ctx.logger`）也进 journal：`dropin.py` 在每次发布的 drop-in 里设 `MUSE_JOURNAL_LOG=info`（已经设了级别就保留），由此挂上 [`apps/desktop-host/src/journal-log.ts`](../../apps/desktop-host/src/journal-log.ts) 里的 journal 输出。每条消息在 stdout 上写一行，带 journald 能读的 syslog 优先级，所以 `journalctl -u muse-cloud -p warning` 只看警告和错误。写出前先遮掉像密钥的内容（服务商 key、Bearer 令牌、JWT、私钥、`key=`/`token=`/`password=` 的值、URL 里的账号密码），换行压成一行，每行最多 4000 个字符。想少一些，在 drop-in 里把 `MUSE_JOURNAL_LOG` 设成 `warn` 或 `error`。

番茄插件的 Python 也由服务单元给：会话预设挂载 `muse-fanqie-download`，从 `MUSE_FANQIE_PYTHON_PATH` 读路径；部署补丁打不到预设挂载的行，所以 `cloud.patch.yml` 改不了它。`dropin.py` 在每次发布的 drop-in 里把它设成主运行时的 Python（`/opt/muse/cloud/runtime/primary-runtime-1.3.0/dependencies/python/bin/python3`，带 PyCryptodome），已经设了路径就保留；没有它，番茄的工具都会报 `missing_runtime`。

## TOS 里的原片

[`media-tos/raw_to_tos.py`](media-tos/raw_to_tos.py) 把已交付转写剧的媒体文件挪进 TOS 存储桶 `muse`，存进去的对象与本地文件大小和 MD5（ETag）一致后，删掉服务器上那份。它以 root 身份在 Jingliu 的运行环境和服务环境变量下运行，用 Jingliu 的 `app.storage.presign` 签名，从不读取或打印任何凭据或签名网址。每小时一次的 `muse-raw-to-tos.timer`（每小时第 17 分）运行 `auto`：先 `move`，再 `media`，最后 `index`。`转写生产/<剧名>-<work_id>/原片/` 里的原片在以下条件都满足时挪走：`剧本库/<剧名>` 里的 `第N集.md` 不少于 `原片/` 里的 `.mp4`，剧名不在 `转写监督/SKIP_SERIES-排除剧.md` 里，且最近两小时这部剧没有会话写入、也没有取回过任何一集。原片已挪走的剧，其余图片、音频和视频（包括它在 `补片` 和 `剧源备料` 下的副本）由 `media` 跟着挪。TOS 里已有同名对象但内容不同时，这部剧停下，什么都不删。

每部剧在 `原片-已移到TOS.json` 里记录挪走了什么（剧名、work_id、`bucket_prefix`、`moved_at`，以及每个文件的名字、key、大小、MD5、SHA-256 和 mtime），其他媒体记在 `媒体-已移到TOS.json`。每次运行都合并进已有清单：保留之前的条目和这部剧的 key 前缀，并把已挪走的集从 `missing_before_move` 中去掉；`missing_before_move` 列的是挪走之前就被删掉、从未进过 TOS 的集。`index` 不联网，只根据这些清单写出 `转写生产/原片-TOS索引.json`（权限 0644）：每部剧的文件夹、前缀、每集的 key、大小和 SHA-256，以及缺失的集。

Bot 用 `/var/lib/muse-cloud/workspace/tools/media_restore.py` 查找和取回原片，它以 `muse-cloud` 身份运行，不需要凭据：

```sh
python3 media_restore.py where <folder | work_id | title> [--episodes 1,2,5-8]
python3 media_restore.py request <drama> --episodes 48,50 --why "<reason>" [--by "<Bot name>"] [--wait 600]
python3 media_restore.py restore <drama> (--episodes 1,2,5-8 | --paths <path>... | --all) --why "<reason>" [--scope frames|media] [--hours 6] [--plan] [--wait 600]
python3 media_restore.py archive <drama> --paths frames/第3集 work/_shots --why "<reason>" [--pack] [--plan] [--wait 600]
python3 media_restore.py hold <drama> --hours 6 --why "<reason>"
python3 media_restore.py release <drama>
python3 media_restore.py status <id>
```

`where` 逐集说明它在 `原片/` 里、在 TOS 里（key 和 SHA-256）、挪走前就已删除（需从红果重新下载），还是没有记录。`request` 拒绝不在 TOS 里的集，在 `.media-restore/incoming/` 写一个请求文件，再改名移进 `.media-restore/requests/`，并打印编号；加 `--wait` 时打印每集的结果。有集失败时退出码为 1，输入不合法为 2，等待超时为 3。

`restore` 按集（`--episodes`；`frames/0049`、`frames/第49集`、`frames/49`、`frames/0049-sheets` 这几种文件夹都算第 49 集）、按路径（`--paths`）或全部（`--all`），从 `媒体-已移到TOS.json` 和 `归档-已移到TOS.json` 取回帧图或别的已归档文件；`--scope media` 连 `frames/` 以外的文件一起取，`--plan` 只数一数。`archive` 把 Bot 自己的文件挪到 TOS：只接受 `frames/`、`work/`、`transcript/` 和 `final/_旧版-*` 下的路径；符号链接、有硬链接的文件、别的属主的文件、最近两分钟写过的文件和超过 190 MB 的文件原地不动；每个文件先上传并用 HEAD 核对（`--pack` 把每个文件夹的文件打成不超过 150 MB 的 tar 对象），写好清单 `归档-已移到TOS.json`，然后才删掉没有变过的文件，并在每个文件夹里留下 `已归档到TOS.txt`。`hold` 和 `release` 设置和清除租约。`where` 还会说 TOS 里有多少帧图、已取回多少。

只要 `requests/` 不空，`muse-media-restore.path` 就触发 `muse-media-restore.service`；后者以 root 身份、在与每小时挪动相同的锁下运行 `raw_to_tos.py serve`，一直答到队列空为止，`requests/` 里不是请求的东西当场清走（非空目录移进只有 root 能读的 `.media-restore/junk/`），免得留下一个就让服务反复重启、直到 systemd 停掉它，并把每个请求都当作不可信输入。请求文件必须是不超过 16 KB 的普通文件。剧文件夹必须与 `转写生产` 下一个现有普通目录的名字完全相同，集数最多 200 个、取值 1 到 9999，原因最多 500 字。serve 从工作区根目录逐级打开每个目录，不跟随符号链接，只取回清单里记录的、属于这部剧自己的原片 key。每个文件先写进 `原片/` 里新建的临时文件，与记录的大小、MD5 和 SHA-256 核对，交给文件夹的属主、权限 0640 并恢复记录的 mtime，再改名到位；对不上就删掉临时文件。serve 不删 TOS 里的任何东西。每集的结果是 `restored`、`already_local`、`not_in_tos`、`unknown` 或 `failed` 之一，不合法的请求得到 `rejected` 和原因。结果写到 `.media-restore/done/<id>.json`，`.media-restore/restore-log.jsonl` 和这部剧的 `原片-取回记录.jsonl` 各追加一行，然后删掉请求文件；处理出错时也删掉。

取回会写下租约 `租约-TOS.json`（`--hours`，默认 6，最长从现在起 24 小时；之后的 `hold` 只会延长、不会缩短）。租约有效期间、这部剧里最近一次取回不到两小时、以及工作目录是这部剧的会话两小时内写过时，每小时的 `auto` 都不动这部剧；之后它发现文件 TOS 里已有（以前归档过的对象按 key 复用），不再上传，直接再次删掉本地副本，并在它取走过文件的每个文件夹里留下 `已归档到TOS.txt`。取回和归档都把两份清单当作不可信输入：路径必须在剧文件夹之内，key 必须带这部剧的 work_id，位置上已有的不同文件绝不替换。

日志在 `/var/log/muse-raw-to-tos.log` 和 `/var/log/muse-media-restore.log`。以 root 运行 [`media-tos/install.sh`](media-tos/install.sh) 会安装两个脚本、请求文件夹和各个单元，并启用定时器和路径单元。`systemctl disable --now muse-media-restore.path` 停止处理请求，`systemctl disable --now muse-raw-to-tos.timer` 停止每小时的挪动。`install.sh --remove` 移除两组单元和两个脚本，保留清单、索引和日志。

## 学习循环的转写打分

[`learning/transcript_score.py`](learning/transcript_score.py) 不调用模型，逐句比较转写和原稿。它从两边读出台词行（`说话人（括注）：台词`）；原稿的分集可能和成片不同，所以把整部剧当一条序列对齐，再切回转写的分集。一对可以是一句对一句，也可以是一句对另一边相邻的两句。原稿每句的结果是对上、有出入、缺或多；转写覆盖范围之前或之后的原稿台词不计入，除非用 `--full` 说明转写是整部。每集和合计给出台词对上率（对上的原稿台词字数占比）、说话人正确率（对上的句子里说话人名字相同的比例）和认人正确率（按全剧最常见的名字对应换算后相同的比例）。平均每集不到三句台词的原稿当作小说体，拒绝比较；带 `--episodes` 时只查原稿里这些集，所以只有部分集是剧本格式的原稿可以比这几集。`diff` 每集开头先写这一集的台词对上率和各项句数。

```sh
python3 transcript_score.py score <original> <transcription> [--episodes 1-20] [--full] [--aliases 人物表.json] [--json]
python3 transcript_score.py diff <original> <transcription> [--asr 转写生产/<drama>/transcript/raw] [--out file.md]
python3 transcript_score.py request <folder> --shell <id> [--production] [--episodes 1-20] [--full] [--by "<Bot name>"] [--wait 120]
python3 transcript_score.py status <id>
```

`score` 只打印数字，从不输出任何一边的句子、名字或词语。`diff` 把两边文字并排列出，用于原稿已经解禁的学习剧；给了 ASR 分段时，它为每句没对上的台词加上成片时间和一个猜测（转写漏写、成片删了、拍摄时加的），由审阅者回片核对。两个命令都接受一个 `第N集.md` 文件夹，或一个带 `第N集` 标题的文件。

Bot 读不到 `/var/lib/muse-shell-import` 里藏着的原稿。Bot 用 `/var/lib/muse-cloud/workspace/tools/transcript_score.py` 的 `request` 为 `剧本库/<folder>` 排队，加 `--production` 时为 `转写生产/<folder>/episodes`；它在 `.learning-score/incoming/` 写一个请求文件，再改名移进 `.learning-score/requests/`，并打印编号，加 `--wait` 时打印分数。只要 `requests/` 不空，`muse-learning-score.path` 就触发 `muse-learning-score.service`；后者以 root 身份、不联网运行 `serve`，一直答到队列空为止，`requests/` 里不是请求的东西当场清走（非空目录移进只有 root 能读的 `.learning-score/junk/`），免得留下一个就让服务反复重启、直到 systemd 停掉它，并把每个请求都当作不可信输入：请求必须是不超过 16 KB 的普通文件，编号与文件名一致，剧壳编号是数字，文件夹名不含 `/` 也不以点开头，每个目录都从根逐级打开、不跟随符号链接。每部原稿每个 UTC 日最多打四次分，够考试日两个技能版本各跑两次，这样谁都没法照着考题分数反复改转写；服务以 `serve --scores-per-day ${SCORES_PER_DAY}` 传入这个上限，用设置 `Environment=SCORES_PER_DAY=<n>` 的 drop-in 可以改。结果只有数字和原因、不含文字，写到 `.learning-score/done/<id>.json`；请求日志和当日计数放在只有 root 能读的 `/var/lib/muse-learning-score`。

日志在 `/var/log/muse-learning-score.log`。以 root 运行 [`learning/install.sh`](learning/install.sh) 会把三个脚本装到 `/opt/muse/learning-score`，把打分脚本装到工作区 tools，建好文件夹，启用路径单元和开放任务的定时器，并打印要加进 `tools/MANIFEST.md` 表格的一行。`install.sh --remove` 移除单元和脚本，保留结果、日志、计数和 `opened.json`。

[`learning/kb_exam_check.py`](learning/kb_exam_check.py) 报告知识库里和还没开放的考题剧有关的内容，不改任何东西。以 root 运行时，它只读管理台里没开放的考题条目（`/var/lib/muse-console/state/state.sqlite` 的 `exam_dramas`）和藏着的原稿，扫 `知识库/` 的工作区（含草稿）和昨天以来提交新加的内容，加 `--history` 时扫全部历史，找考题剧的剧名、紧挨「剧壳」或写在 `shells` 行里的剧壳编号、作品编号（红果、抖音或别的平台），以及和原稿连续 80 个折叠字符相同的段落。`--entry <id>` 只查给定的管理台条目，开放了也查。标准输出只给每个管理台条目编号的计数，可以放进晨报；细节写到只有 root 能读的 `/var/lib/muse-exam/kb-check/<date>.txt`。git 以知识库的属主身份运行。考题漏了就换题，不改 git 历史。
[`kb-guard/`](kb-guard/) 在写入时拦下 `kb_exam_check.py` 事后才报告的内容。管理台每次考题清单变化时写 `/var/lib/muse-console/exam-guard/fingerprints.json`（`MUSE_CONSOLE_EXAM_GUARD_FILE`，属组 `muse-cloud`，权限 0640）：对每个还没开放的条目，记下藏着的原稿每 12 个字一段、三个折叠字符以上的剧名、剧壳编号和作品编号加盐后的 8 字节哈希，不含原文。`muse-account` 配了 `knowledgeGuard` 时，Muse 的文件工具按它检查（[muse-account](../../packages/host/muse-account/README.zh.md)）。root 运行 `kb-guard/install.sh` 后，知识库的 `core.hooksPath` 指向 `pre-commit` 和 `commit-msg` 两个钩子，用同样的办法检查一次提交新加的行和提交说明：和原稿连续五段相同（共同的连续折叠字符达到 71 个一定拦下，不到 60 个一定放过）、剧名或编号。拦下时只说「这段内容不能写进知识库，请换个写法」；条目和命中种类以标签 `muse-kb-guard` 写进 syslog。指纹文件缺失或无效时放行并在那里记一笔，事后仍由 `kb_exam_check.py` 报告。`install.sh --check` 输出钩子设置，以及知识库属主能否读指纹文件；`install.sh --remove` 取消钩子设置并删掉 `/opt/muse/kb-guard`。知识库已有自己的钩子时，安装不做改动就停下。


[`learning/exam_open.py`](learning/exam_open.py) 在转写考试考完后开放它；每部考题剧只考一次。`muse-exam-open.timer` 每 15 分钟以 root 运行它，每一步只做一次，记在只有 root 能读的 `/var/lib/muse-exam/opened.json`。对 exam_ops 的 `state.json` 里的每张考试单，成绩只认考试单之后、按考试单命名的文件夹最早打的四次分（`SCORES_PER_EXAM`），满四次或考试单后满七天就定下（`SETTLE_DAYS`）；之后的分是练习。考务提案出的考试单带 `number`（`转写-<YYYYMMDD>-<n>`），下面的文件夹用它命名；它的剧、计划遍数（成绩认几次分）和 root 收下它的日子（开考前核查从这天查起）取自 `/var/lib/muse-exam/proposals/<number>.json`。接着做最后一查：用 `kb_exam_check` 查这条考题的全部提交，用管理台的 `exam-audit.mjs` 查考期内的工具记录，再跑 exam_ops 的开考前核查。命中就作废这次成绩，照样开放。然后由管理台的 `exam-open.mjs` 以管理台数据库属主的身份、改动人 `root:exam_ops` 标记开放，并重写网关的考试名单文件和（存在时）考题写入检查的指纹文件（`--records`、`--exam-file`、`--guard-file`）；管理台还没有这个命令时考试停在这一步，管理员拿掉的条目算作已开放。开放以后，它写 `知识库/考后/<题号>-<剧名>/`，考后材料只放这一处：`索引.md`（考了什么、哪天因为什么开的、最后一查、成绩）、整部原稿每 10 集一页（`原稿/第001-010集.md` 等，用打分时的那份剧壳导入），以及暂存的每一遍的 `第N遍/稿.md` 和 `第N遍/对照.md`（带 ASR 提示的 `diff`）。每页都带管理台列出它、把它连到记录上要用的 frontmatter，其中 `scripts` 是这条条目家族里的剧本库剧本（`exam-open.mjs --list`）；超过管理台 256 KB 单页上限的页按集的标题切开。git 以知识库属主身份提交这个文件夹，作者 `exam_ops`；`复盘.md` 和 `剧目/` 页留给学习的 Bot 写。`/var/lib/muse-exam/held/` 里的各遍原样留底，`转写监督/考后待写.md` 加一行，告诉写复盘的 Bot。学习条目在 Muse 交了这部剧的定稿、或者有人标了交卷时，在管理台里开放（`exam-open.mjs --list` 的 `open`）；下一轮写 `知识库/考后/学习-<剧名>/`：`索引.md`，以及每 10 集一页的原稿（`原稿/`）、开卷那一版的整部稿（`稿/`）和两者的对照（`对照/`，`转写生产/<剧名>-<红果编号>/transcript/raw` 里有 ASR 时带成片时间）。有人标交卷的条目没有指定哪一版，只写原稿和索引；`复盘.md` 由视频转写主编写。对照只比 `schedule.json` 的 `scriptEpisodes` 列出的集，原稿在这些集里不是剧本格式就不写对照，照样开放。技能对照（AB）取自 exam_ops 只有 root 能读的 `/var/lib/muse-exam/ab-log.jsonl`：抽在学习剧上的一轮揭开以后，这个文件夹再加 `AB-X/` 和 `AB-Y/`（暂存的每一遍的稿，和它在这一轮打分的那几集上的对照，这几集是 exam_ops 抽剧那一行按 schedule.json 的 `scriptEpisodes` 写下的；每页开头写这遍用的是哪个版本），`索引.md` 加一节「技能对照（AB）」，其中 `- 新写法是 <X|Y> 遍` 这一行写哪遍用了新写法，旁边是两遍的分数和考务的结论。考试单带了候选的周日考试，等 exam_ops 按题号记下 `outcome`，索引里加一行写哪几遍用了新写法（第 3、4 遍）；先开放的考试到那时再写一次。一轮揭开之前什么都不写；剧先开放的，揭开后再写一次。`/var/lib/muse-cloud` 以下的路径都不跟随符号链接打开。日志在 `/var/log/muse-exam-open.log`。

## 转写准确度回归用例

[`learning/transcript_regress.py`](learning/transcript_regress.py) 按回归用例核对转写稿，不调模型。一条用例记一处测试员在稿子里查到的准确度错误，以及怎么判断同一集重跑后是否又错；每条给出好了、又错了或要人看，附上判定依据的稿件行和测试员的证据截图。它读台词行的方式和 `transcript_score.py` 一样。`install.sh` 不装它，在稿件所在的机器上跑。

```sh
python3 transcript_regress.py check <cases.json> <root> --exam-list <exam-list.json> [--exam-list ...] --baseline
python3 transcript_regress.py check <cases.json> <root> --exam-list <exam-list.json> --name '{drama}/第{episode}集-回归-<commit>.md' [--json]
```

用例文件（`kind: transcript-regress-cases`、`version: 1`）每条有编号、剧名和红果编号、集数、写用例时依据的稿子（`baseline`，相对 `<root>`）、原片和它的 SHA-256、重跑的请求原话、原片里实际是什么、证据截图。每项检查是 `must_not` 或 `must_have`（在去掉空格的一行上找正则；带 `who` 时只算这一行说到这些人的部分，按分句开头的人名判断，所以 `大伯和大嫂…两手插在裤袋里` 两人都算，`大嫂两手插兜，大伯一手叉腰` 不算大伯）、`says`（台词里有某句字幕）、`order`（一句台词在另一句前面）、`cast_has`（某场的人物行有某人）或 `rule`（下面的通用规则没有发现问题）。正文检查看 `anchor` 那句字幕台词所在的那一场、它前后 `near` 行，或从 `between` 的一句到另一句之间的行；说明检查看提到 `window` 时间段内的时间、或符合 `line_has` 的说明行。`must_have`、`says`、`order` 找不到时按 `missing` 判，稿子里找不到定位用的台词判要人看。一条用例取各项里最重的结果。先用 `--baseline` 跑，每条都判又错了，用例才能拿来核对重跑。

稿子的说明部分是从第一个写着说明、核对、备注、依据或存疑的标题（或 `---` 行，或写着不属于正文的行）到文末，加上同目录里单独的核对单，文件名是 `<稿件文件名>-核对单*.md`；前面是正文。同目录里别的以稿件文件名开头的文件，比如旧稿 `第1集.md` 旁边的重跑稿，是另外的稿子，不算它的说明。每份核对的稿子还要过通用规则：R1，分:秒的秒数小于 60，时间段不以总秒数结尾（`01:31.5–133`），也不倒着写；R2，说明里说正文采用的引文（`正文…写「X」`）要在正文里，说明里说整集没有台词的人不能在正文里说话，句子里带秒数、时间或场次的只说那一刻，除非写明全集或整集；R3，每场说话的人都在这场的人物行；R4 列出同一目录里前面几集都没用过的名字。

用例的剧名、红果编号或考题名单（exam_ops 的 `exam-list.json`，`entries[].title/names/works`）里任何一条的名字对得上，就在读稿子之前拒绝，拒绝信息只写用例编号，所以考题剧和学习剧不会变成回归材料。用例文件引了字幕、写了原片位置，所以放在 git 之外。退出码：每条都好了是 0，有又错了或要人看是 1，用法或输入错误（含被拒的用例）是 2。

## 说话人声纹比对

[`team/voiceprint_match.py`](team/voiceprint_match.py) 给出一集里每句 ASR 听起来像哪个角色的参考声、像到什么程度。转写 Bot 定说话人时，除了看画面，还能拿声音核一遍；ASR 的说话人编号只在一个文件里算数，还常把两个相近的声音并成一组。它用 CAM++ 说话人模型（3D-Speaker，中文，16 kHz，Apache-2.0），经 sherpa-onnx 在一个 CPU 线程上跑，一集几秒钟。

```sh
python3 voiceprint_match.py enrol <drama workspace> <character> <episode>:<start>-<end> [...] [--note "<how the picture shows it is this character>"]
python3 voiceprint_match.py refs <drama workspace> [--remove <character>[/<clip>]] [--json]
python3 voiceprint_match.py match <drama workspace> <episode> [--json] [--short 1.5] [--close-call 0.1] [--no-match 0.35] [--min-ref 4]
```

参考声由 Bot 挑。`enrol` 从 `原片/<NNNN>.mp4` 切出这些片段，每段存成 16 kHz 的 WAV 放进 `声纹/参考声/<角色>/`，把它的声纹向量写进 `声纹/参考声.json`，并打印这一段和每个已登记角色有多像。`match` 用版本号最大的 `transcript/raw/<NNNN>-v<K>.json`，把每一句和每个角色的平均参考声比。每句给出第一名和第二名角色及各自的分数、两者的差、句长、ASR 编号、每个角色的分数，有 `episodes/第N集.md` 时还给出稿里的说话人，以及标记 `short`、`close_call`、`no_match`、`group_mixed`（这句的第一名不是同一 ASR 编号里多数句子的第一名）和 `ref_insufficient`。每个角色给出参考声的秒数和段数，不到 4 秒的标「参考声不足」。标记只做标记，不藏任何句子；各条线都是选项，并写进结果文件 `声纹/比对/第N集-<UTC 时间>.json`，稿里的「已核（声纹）」就指向这个文件。分数到多少算已核，不写在工具里，写在公司知识库里，和在那条线上量到的准确率一起写。

工具只往这部剧的 `声纹/` 里写，在里面不跟随符号链接。参考声只属于这一部剧，不跨剧共用，随工作区清理一起清；剧交了以后，WAV 和剧的其他媒体一起搬去 TOS，向量留下。退出码：0 做完；2 没东西可比或输入不对，缺原片时会写出取回它的 `media_restore.py request` 命令；3 环境没装好。

环境放在 `/opt/muse-voiceprint`（约 120 MB），和系统 Python 及其包分开。在 Mac 上，[`voiceprint/fetch.sh`](voiceprint/fetch.sh) `<kit 目录>` 下载 [`voiceprint/requirements.txt`](voiceprint/requirements.txt) 里钉死的 Linux x86_64、CPython 3.14 的包（sherpa-onnx 和 sherpa-onnx-core 2.0.3，Apache-2.0；numpy 2.5.5，BSD-3-Clause）和模型，四个文件都对照 [`voiceprint/SHA256SUMS`](voiceprint/SHA256SUMS) 核过。把 kit 和 `voiceprint/` 目录拷到服务器。在服务器上以 root 跑 [`voiceprint/install.sh`](voiceprint/install.sh) `<kit 目录>`：它再核一遍 kit，在一个新目录里用 `pip --target` 把包装进 `lib/`、把模型放进 `models/`，算一个向量当检查。检查过了才把这个目录挪成 `/opt/muse-voiceprint`，原来有的留成 `/opt/muse-voiceprint.old-<时间>`。脚本和 `team/` 里的其他脚本一样放到 `/var/lib/muse-cloud/workspace/tools/voiceprint_match.py`，并在 `tools/MANIFEST.md` 里加一行。要撤掉，删掉脚本和 `/opt/muse-voiceprint`；各部剧的 `声纹/` 目录留着。

## 回滚与清理

运行 [`./rollback.sh S --check-only`](rollback.sh) 查看回滚计划。切换后的检查失败时运行 `./rollback.sh S`。该命令恢复先前的配置目录、服务 drop-in 和云端配置，带回当前用户设置，并确认正在提供先前版本的客户端。它只解除本次发布设置的转写暂停。仅在状态受损时使用 `--restore-state`，恢复备份会覆盖切换后新增的 Bot 和会话变更。

若回滚脚本无法运行，手动操作前先查看 `$OPS/prepared.json`、`$OPS/before.json` 和回滚日志。

1. 停止 `muse-cloud.service`。若下一版已上线，先保全 `profiles/muse-cloud/cordis.patch.yml` 中当前的用户自定义层。
2. 若配置目录已经交换，移开失败版本，将 `profiles/muse-cloud.before-<S 的前 10 个字符>` 恢复为 `profiles/muse-cloud`。把保全的用户自定义层复制到恢复后的目录。
3. 确认安装的发布 drop-in 与本次准备的文件一致后再移除。恢复上一版发布 drop-in、本次保存的 webhook drop-in（若存在），以及 `$OPS/backup/cloud.patch.yml.before`。只有 `$OPS/station-events-retired.created` 表明本次发布创建了 `station-events-retired.conf`，才移除该文件。
4. 重新加载 systemd，确认 `ExecStart` 指向上一版本。启动服务，将提供的客户端与 `before.json` 中的哈希比对。
5. 仅在 `$OPS/runner-pause.json` 记录了 `"wePaused": true` 时，才将运行器 `control.json` 中的 `"paused"` 设为 `false`。批量运行器已于 2026-11-23 退役：找不到 `muse-agent-production.service` 时，记录写的是 `"retired": true`，`control.json` 保持原样。

在恢复窗口内保留回滚配置目录和备份。状态归档包含机密文件。若在线或预览服务仍引用旧版目录，应继续保留该版本。
