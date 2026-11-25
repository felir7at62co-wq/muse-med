# 个人云端 Muse

[English](README.md) | 中文

在云服务器上为一个人提供只属于他的 Muse Web 主机，访问地址为 `https://muse.aigc-pipeline.cn/me/`。一台 Muse 主机只以一个 Muse 账号的身份运行，并把每个浏览器请求都当作主人，因此不同的人不能共用主机：每人有自己的系统用户、私有目录、配置目录和一台回环主机，运行中央的线上版本，使用本人的 Muse 登录。拥有者的 Muse 仍是 `/central/` 下的中央 Muse。

## 套件安装的内容

| 项目 | 用途 |
|---|---|
| `muse-person@<代号>.service` | 此人的主机，以 `muse-p-<代号>`（uid 61000–61999）运行在 `127.0.0.1:<端口>`，内存上限 2.5 GB、两个核，内存紧张时最先结束，只能占用自己的端口。在 `/opt`、`/srv` 和 `/var/lib` 下只能看到本人目录、发布目录、运行时和两个覆盖配置；其他用户的进程、服务配置、系统总线和日志不可见。 |
| `muse-person-fence.service` | 加载 `/etc/muse-person/fence.nft`：个人主机的进程只能访问互联网和 `muse.aigc-pipeline.cn:443`，不能访问回环服务、私有网络或 tailnet 地址。个人主机依赖此单元。 |
| `person.patch.yml` | 在中央的 `cloud.patch.yml` 之后应用：关闭飞书通道和中央的飞书聊天映射。生成的 `/opt/muse/person/people/<代号>.patch.yml` 设置回环端口。 |
| `muse-person-web.service` | `/me/` 入口：以个人模式运行在 `127.0.0.1:19596` 的 [`central-web.mjs`](../../services/muse-accounts/central-web.mjs)。它把每台主机锁定给第一个与此人认领条件相符的登录账号，并把锁定记录在 `/var/lib/muse-person-web/bindings.json`。 |
| `muse-person-backend-cookie.{service,timer}` | 每分钟刷新每台主机的私有浏览器 Cookie。 |
| `nginx.person-web.conf` | `/me/` 的 location，放在 `/central/` 的 include 旁边。 |

配置目录从发布版本全新生成，不从中央的配置目录或 home 复制任何内容。主机的环境文件只含路径。供应商密钥、飞书密钥和中央的凭据都不会进入个人主机：模型、语音、镜流和剧本工坊的调用都经账号网关，使用本人的登录。

## 为一个人开通主机

以 root 在服务器上从已审校提交的解包归档运行 `server/person.sh`。它与云端 Muse 发布共用部署锁。root 只创建 `/var/lib/muse-person/<代号>`，其中的一切都以本人用户完成，因为本人的 Bot 能在那里放置符号链接。代号用来命名主机（例如 `libaogang`）；不需要知道此人的账号 ID。

| 步骤 | 命令 | 结果 |
|---|---|---|
| 检查 | `person.sh check <代号> <端口>` | 只读的前置检查；端口在 19801–19899。 |
| 准备 | `person.sh prepare <代号> <端口> <飞书名字> [部门]` | 用户、目录、配置目录、配置、认领条件、单元，并以该用户检查组合配置。不启动任何服务。 |
| 启动 | `person.sh start <代号>` | 围栏、主机，然后在主机的沙箱里以本人用户自检：连不上回环和私有服务、占不了自己以外的端口、能解析域名并访问公开网站、`/etc` 和 `/run` 下没有能读的疑似密钥文件。之后是 Cookie 和回环上的入口。 |
| 发布 | `person.sh publish` | 把 `/me/` 加入 nginx，检查配置并重新加载，检查 `/me/` 和 `/central/`，并设置单元开机启动。 |

随后本人打开 `/me/` 并用飞书登录：第一个网关资料中飞书名字与认领条件完全一致、属于公司通讯录和所认领部门的登录，会把主机锁定给该账号。在此之前其他账号一律被拒绝，之后同名的人也进不去。本人在主机里确认一次自己的 Muse 登录。中央、账号网关和镜流都不重启。`person.sh status` 显示每台主机的锁定，`person.sh unlock <代号>` 解除锁定，下一个相符的登录会重新认领主机。同名的登录被拒绝时，入口的日志会写明该账号是不在公司通讯录还是不在所认领的部门；`person.sh claim <代号> <飞书名字> [部门]` 可以修正尚未锁定的主机的认领条件。

## 撤回

`person.sh rollback <代号>` 停止此人的主机并把他从入口移除，其目录保留。没有剩余的人时，同时从 nginx 移除 `/me/` 并停止入口和围栏。每次云端 Muse 发布后，个人主机仍需切换到新版本；在发布套件支持之前，发布后重新运行 `prepare` 并重启主机。
