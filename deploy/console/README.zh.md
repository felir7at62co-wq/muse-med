# 发布管理台

[English](README.md) | 中文

把 `services/muse-console` 的某个提交发到云服务器上的 `muse-console.service`（`/console` 网页管理台），并能看状态、盯一阵、回退。每次发版要先有主人同意。

## 准备

在放着这个仓库的电脑上运行 [release.sh](release.sh)，要用到 `ssh` 和 `git`。服务器使用 `flock` 和 `sha256sum`。连服务器有两种方式：主连接在跑时（默认找 `~/.ssh/muse-server-control`，可用 `MUSE_RELEASE_MASTER` 改），所有命令都走它，并且不会改成直接登录；没有主连接时，设 `MUSE_RELEASE_DIRECT=1`，用你自己的 ssh 钥匙以 root 登录 `MUSE_SERVER_HOST` 里的地址（或 `~/.config/muse/server.env` 里的一行 `MUSE_SERVER_HOST=<地址>`；没有默认值，没设时脚本停下并说明怎么设），或登录 `MUSE_RELEASE_SERVER` 给出的完整目的地。

先在同一个提交上构建下载页：`pnpm --filter @deepseek-ai/dsh-muse-download-web run build`，产物在 `tmp/muse-download-web`，别处的用 `DOWNLOAD_DIR` 指定。

## 发版

| 步骤 | 命令 | 看到什么 |
|---|---|---|
| 备好 | `./release.sh stage <提交>` | `copied`、`download-copied`、`syntax-ok`、`config-ok`，最后一行是现在线上的版本。线上服务不动。校验失败时返回非零退出码。 |
| 试跑 | 自己写只读脚本，以 `muse-console` 身份在新版本目录里跑 | 用新代码读真数据，看结果对不对。不写任何东西。 |
| 切换 | `./release.sh switch <提交>` | `previous …`、`export-ran`，最后 `active=active local=401`（没登录时 401 是对的）。 |
| 盯 | `./release.sh watch 15` | 每 3 分钟一行：版本、状态、重启次数、切换后的错误行数、公网应答。重启 0、错误 0、公网 200 算干净。 |
| 回退 | `./release.sh rollback` | 回到上一次切换前的版本并重启。配置和定时器保持切换时装上的样子。 |
| 看一眼 | `./release.sh check` | 当前版本、服务状态、几个地址的应答和最近几行日志。 |

版本目录名是 `20261127-console-<提交前 10 位>`，在服务器 `/opt/muse/console/releases/` 下，`/opt/muse/console/current` 指向线上那个。切换前在 `/root/stage-console/previous` 记下旧版本，回退就用它。

暂存成功后，脚本在 `/root/stage-console/<完整提交>/` 记录完整提交和配置、服务单元的校验和。`switch` 修改线上服务前会核对目标提交的记录和文件。开始暂存配置后若校验失败，该提交需要重新暂存成功才能切换。

`switch`、`rollback` 和连接器开关要求服务处于 active 状态且本地 `/console/scripts` 返回 401，否则返回非零退出码。健康检查失败时，变更可能已经应用。重试或回退前请先检查线上状态。

和别的服务错开：数据站、云上 Muse、网关重启前后各自要盯一阵，发版前先问一声它们有没有排着的重启。

## 配置和密钥

| 设置 | 默认 | 说明 |
|---|---|---|
| `CONNECTORS` | `true` | 连接器页开关；`./release.sh connectors-on` 或 `connectors-off` 在服务器上直接改并重启。 |
| `SHELL_IMPORT_ROOT` | `/var/lib/muse-shell-import` | 剧壳导入目录。 |
| `DATA_SOCKET` | `/run/muse-data/station.sock` | 数据站的 socket。 |
| `ROLES_FILE` | 不设 | 本地 roles.json；不设时保留服务器上已装的 `/etc/muse-console/roles.json`。 |

[console.env](console.env) 只有地址、路径和开关。`stage` 按上面的设置生成配置，`switch` 安装到 `/etc/muse-console/console.env`。[20-console-v2.conf](20-console-v2.conf) 是 systemd 附加配置：先读服务原来的 `/etc/muse/console.env`，再读这一份，并给出状态目录的写权限。定时器和导出任务的单元文件在 `services/muse-console/deploy/`，按要发的提交取。

知识库经 `muse-console-knowledge-copy.timer` 到管理台。它每 10 分钟运行 `knowledge-copy.sh`，这个脚本装在版本目录之外的 `/opt/muse/console/libexec/knowledge-copy.sh`，回退时不变。`/var/lib/muse-cloud/workspace/知识库` 有新提交时，由 `muse-cloud` 把提交打成 git bundle，`muse-console` 克隆这个 bundle，再用一次改名换掉 `/var/lib/muse-console/knowledge/company`。root 和管理台都不在云上 Muse 的仓库里跑 git，不改任何 git 设置，没提交的草稿不拷。拷贝保留全部提交，所以页的 frontmatter 没写作者时，公司图显示最近一次提交的作者。[knowledge-sources.json](knowledge-sources.json) 指向这份拷贝，没写 `privacy` 的页全员可读（主人 12-04）；`switch` 把它装成 `/etc/muse-console/knowledge-sources.json`，`stage` 和配置一起检查它，`switch` 还会先拷一次，打印 `knowledge-copied` 和页数。

这个目录里没有任何钥匙、token、密码或 cookie，脚本也不经手。密钥只在服务器上：服务原来的 `/etc/muse/console.env` 和网关自己的文件。脚本不读它们，配置检查只打印 `config-ok` 或 `config-error`。
