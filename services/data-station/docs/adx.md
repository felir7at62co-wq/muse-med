# ADX 短剧热力榜

这条来源保留 ADX 自己的日榜、榜单日期、读取时间、完整页数、作品 ID 和原始热力值，不和其他平台的播放量或金额合并。ADX 页面上的「热力值」对应 `consumeNum`，「累计热力值」对应 `totalConsumeNum`；两者都按来源原样保存。完整榜单才会替换上次成功结果，失败只记录固定原因。新榜条数不到上次完整榜的一半（`SHRINK_FLOOR` 0.5）时，数据站不采用它，记成「疑似不全」（原因 `shrunk`，带本次条数和上次完整榜条数），管理台和数据站页面提示，上次完整榜继续显示。之后另一天的新榜条数与这次「疑似不全」的条数相差不超过 10%（至少允许差 2 条）时，认为 ADX 的榜真的变短，采用新榜；同一天重复读到、或前后两次条数对不上，仍然不采用。第一次读到的榜不比较。成员能读取榜单，管理台的凭证表单只对管理员开放。

成员用 `GET /api/adx/board` 读取最新完整日榜，追加 `?date=2026-12-15` 可查指定北京日期。历史使用 `adx_runs` 中的完整记录，同日按观察时间取最后一版，时间相同时按 `run_id` 降序取第一条。指定日只有存疑记录或没有记录时，`latest` 为 `null`，`requestedDate` 仍为指定日。`previousDate` 返回早于目标日的最近完整榜日期，无更早记录时为 `null`。`lastAttempt` 始终表示整个 ADX 来源最近一次采集结果。

题材聚合接口、覆盖和方向线索的口径见 [ADX 题材](adx-themes.zh.md)（[English](adx-themes.md)）。

## 本地验证

在能正常访问 ADX 的授权网络中，安装数据站的开发依赖，指定 Chrome 或 Chromium 的可执行文件：

```sh
cd services/data-station
python3 tools/adx/collect.py --browser /path/to/chrome
```

提示后粘贴 Cookie-Editor 导出的单行 JSON；终端不会回显。Cookie 也可以经私有标准输入传入，不能写进命令参数或日志。程序使用独立临时浏览器和网页本身的翻页操作；浏览器、页数、日期或总数不能核实时失败，不替换上次结果。结果和待上传记录位于忽略的 `.data/adx-pilot/`，目录为 0700，文件为 0600。

本地数据站可选配独立采集身份，将同一次读取写入隔离数据库：

```sh
python3 tools/adx/collect.py --browser /path/to/chrome \
  --station-url http://127.0.0.1:4317 --service-token-file /absolute/path/to/adx-token
```

数据站通过 `MUSE_DATA_ADX_TOKEN_FILE` 读取专用令牌，通过 `MUSE_DATA_ADX_KEY_FILE` 读取独立的 32 字节凭证加密密钥；两者均为绝对路径、私有文件，不能复用其他服务身份。管理员可在管理台「数据 → 设置」页的 ADX 卡片中首次提交 Cookie JSON、VPN 用户名和密码，以及 VPN 配置（`.ovpn` 文本）、CA 证书、客户端证书和客户端私钥（配置和三份 PEM 文本，四项一起填）。之后可以单独更新 Cookie、VPN 账号和密码（成对）或 VPN 配置四项，留空的旧内容继续保留。保存时按采集端同样的规则检查 VPN 配置：只收 TCP、IPv4、tun、`AES-256-CBC` 的客户端配置，拒绝脚本、插件和未知指令，三份证书必须是 PEM 文本；不通过时返回 422，不回显内容。数据站使用 AES-256-GCM 把 Cookie、账号密码、VPN 配置、证书和私钥一起加密保存，只返回保存状态；只有专用采集身份能读取解密后的凭证。证书和私钥不写成服务器上的文件。令牌或加密密钥未配置时表单不可保存。

管理台「数据 → 设置」页的 ADX 卡片只给管理员：它说明最近一次完整榜单（日期、部数、采集时间）、最近一次采集的结果（成功、读到的部数偏少待确认、失败及原因）和凭证保存时间，下方是只写不回显的凭证表单。登录过期由最近一次采集的 `login-expired` 判断：凭证在那次采集之后又保存过，就显示「已更新，等下一次采集」；Cookie-Editor 导出的过期时间不会保存，所以不做「快到期」提示。成员在数据榜的「ADX 热力」页看榜；Agent 用延迟加载的 `data_station_adx_board` 工具读同一份榜单，带榜单日期、采集时间和 `lastCollection`，采集失败时仍是最后一版完整的榜。

数据站确认接收前，采集端保留带固定 ID 的 `run-*.json`；相同记录重发不会重复入库。手动重发指定记录时继续使用相同的输出目录、站点和令牌：

```sh
python3 tools/adx/collect.py --output-dir .data/adx-pilot \
  --station-url http://127.0.0.1:4317 --service-token-file /absolute/path/to/adx-token \
  --resend .data/adx-pilot/run-REPLACE-WITH-RECORDED-ID.json
```

REA 已经读到真实榜单，但本机 REA 场景的浏览器清理回执未通过；这里的一次性验证使用同样的 Playwright 引擎单独运行，并不等同于 REA 场景完整成功。

## 服务器采集候选

`tools/adx/server/runner.py` 是 Linux 单次采集程序，适合由受控计时器调用。它要求本机数据站回环地址、专用令牌、固定 IPv4 DNS 或自动模式、审核过的 Chromium seccomp 配置和以 `sha256:` 指定的镜像 ID；VPN 配置和证书从凭证取，不需要服务器上的配置目录。容器的内存、CPU 和进程数有可调整的上限。示例镜像由 `tools/adx/server/Dockerfile` 构建；构建上下文中的 `.dockerignore` 只允许必要的程序文件进入镜像，不包含 VPN 配置、证书和 Cookie。

默认用 `MUSE_ADX_VPN_DNS` 指定隧道内 IPv4 DNS。分流环境可显式设置 `MUSE_ADX_VPN_DNS=auto`。宿主程序和采集镜像必须一起更新，构建时以 `tools/adx` 为上下文，核对新的镜像摘要。自动模式要求 OpenVPN 2.6 返回可解析的推送记录。只有在连接成功后才读取记录中的 IPv4 DNS，优先选第一条经 `tun0` 的地址。也可用 `MUSE_ADX_PUBLIC_DNS` 指定一个备用的公网 IPv4 DNS，只有经 `tun0` 才会使用。DNS 查询失败时本次停止。

没有可经隧道访问的 DNS 时，只有已核实容器保留单一 `eth0` 默认路由且没有 VPN 半默认路由，才由 Linux 宿主机调用一次 `getent` 解析固定的 ADX 榜单域名。此调用只查询地址。所有返回地址必须是公网 IPv4，浏览器身份到每个地址的路由都必须经过 `tun0`。浏览器仅使用第一条通过检查的地址，仍按原域名验证 HTTPS。自动模式不解析其他站点的域名。结束前再核对同一组地址，路由改变或 VPN 断开时拒收本次结果。容器内 `eth0` 出站规则始终只准 root 连接指定 VPN 端点。更换 DNS 模式不会解除认证暂停。

`tools/adx/server/` 中的 systemd service、timer 和环境文件均为未安装的示例，示例计时器每天北京时间 10:30 启动一次，再随机延后最多 30 分钟（`RandomizedDelaySec=1800`），不在每天同一秒访问 ADX。环境文件只包含路径和非秘密设置；令牌和 VPN 文件独立保存。采集服务需要 Docker 管理权限，必须按实际主机单独审核。Chromium 的容器沙箱配置可参考 [Playwright 的 Docker 指南](https://playwright.dev/docs/docker)；不要将官方测试镜像直接作为生产安全保证。

浏览器在本服务器的离线测试需要在 [Playwright 1.65.0 的 seccomp 配置](https://github.com/microsoft/playwright/blob/v1.65.0/utils/docker/seccomp_profile.json)上额外允许 `chroot` 系统调用，以便 Chromium 在自己的用户命名空间中建立沙箱。容器不增加 `SYS_CHROOT` 能力，浏览器以无有效能力的非 root 身份运行，仍由内核检查能力。此改动扩大了允许的系统调用范围，生产接入前应审核。

审核结果（12-07，只读审核）：这条规则不能再收窄。`chroot` 只有一个路径指针参数，seccomp 不能按路径放行，也不能按「谁在自己的用户命名空间里」放行；Docker 的 `includes.caps` 条件看的是容器创建时的能力，这个容器不加 `SYS_CHROOT`，条件永远不成立，所以只能无条件放行。放宽后的实际影响受内核的能力检查限制：容器里 root（只有 `NET_ADMIN`）和浏览器身份（无任何有效能力）在容器自己的用户命名空间里没有 `CAP_SYS_CHROOT`，`chroot` 照样返回「不允许」；只有 Chromium 为自己的沙箱新建的子用户命名空间里才有这个能力，作用范围是这个子命名空间自己的根目录。收紧做在别处：采集程序现在核对容器确实带 `no-new-privileges`、自定义 seccomp（不是 `unconfined`）、只读根文件系统、只加了 `NET_ADMIN` 且丢掉全部其他能力；浏览器身份还要核对 `CapEff` 为 0、`NoNewPrivs` 为 1、`Seccomp` 为 2（过滤模式）；派生脚本有测试，证明生成的配置相对固定摘要的基线只多这一条 `chroot` 规则。原文件 SHA-256 为 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`；用以下工具生成的配置 SHA-256 为 `35ebeac32d21df726c0c2ee54eee040f450025fe8579654a60f2cae1539c5abd`，采集端只接受该摘要：

```sh
python3 tools/adx/server/prepare_seccomp.py --source /absolute/path/to/playwright-seccomp.json \
  --output /absolute/private-directory/seccomp.json
```

当前数据站云端打包器只装数据站应用，不包含 `tools/adx`。示例 service 假设已另行将固定提交中的采集程序安装到 `/opt/muse-adx/tools/adx/`；仅升级数据站不会创建或启动采集器。

`tools/adx/server/vpn_lab.py` 是需显式运行的隔离实验：在临时 Docker 网络中生成测试证书、建立合成 VPN 和 DNS，并用合成榜单代替浏览器响应，检查 VPN 断开时结果不会被接受。它需要 Docker、`/dev/net/tun`、OpenSSL、已构建的镜像及上述 seccomp 文件；不连接真实 ADX，也不读取真实凭证。浏览器沙箱需要另行做离线启动检查，不能把这个实验当作真实 VPN 联调。

采集程序先从本机数据站取到凭证（含 VPN 配置和证书），在自己的内存里按同样的规则检查并读出 VPN 地址；检查 Docker 为独立 bridge 网络、非特权模式、独立网络命名空间、`no-new-privileges`、自定义 seccomp 和只读根文件系统后，先安装出口规则，再把 VPN 账号密码、配置和三份证书经标准输入送入容器，由容器写进它自己的内存盘 `/run/adx-private/vpn`（0700，随容器一起删除），不经过宿主机磁盘。暂停期间只通过本机接口比较凭证是否更新，不启动 VPN 或浏览器。VPN 进程以 root 连接指定地址；浏览器以无有效 Linux 能力的独立身份、Chromium 沙箱运行，直连 VPN 地址也会被阻断。容器对外的 DNS 查询和 ADX 连接必须经过 `tun0`，否则不会启动浏览器。结束时移除临时容器；失败、风控或清理未确认时不采用榜单。ADX 风控、登录拒绝和 VPN 身份认证或配置拒绝会持久暂停后续运行；管理员在管理台更新凭证内容后，下次计划运行会解除暂停。若凭证未变、只修改 VPN 文件或网络配置，管理员处理问题后可用 `--resume` 解除暂停。暂停状态只保存以专用令牌为密钥的凭证摘要，不保存凭证本身。未成功送到数据站的固定 ID 记录在后续运行时安全重发。

VPN 配置只接受提供的 TCP、IPv4、tun 和 `AES-256-CBC` 客户端配置及明确允许的选项，拒绝脚本、插件和未知指令，`ca`、`cert`、`key` 三个文件名必须是互不相同的简单文件名且不能叫 `client.ovpn`，三份内容都必须是 PEM 文本且不超过 16 KiB。OpenVPN 2.6 的协商列表保留 GCM，并加入原配置明确指定的 `AES-256-CBC`；不启用其他旧算法。原配置如含非 ASCII 文件名，应先改成简单文件名并同步修改引用，不改变压缩配置。是否兼容真实服务端仍需联调。

运行环境尚需独立审核、镜像和 Chromium 沙箱测试、专用身份与 VPN 配置，以及在不影响现有服务的情况下验证真实 VPN、断线保护和定时任务。不要将本地测试身份或预览数据库用于生产，也不要把 Cookie、密码、证书或私钥提交到仓库。生产接入需遵循数据站的独立部署流程。

## 采集状态和健康检查

采集程序每次运行结束都在 `/var/lib/muse-adx/status.json`（0600）写一条记录：时间、结果（`updated`、`failed`、`suspect`、`paused`）、原因码、读到的榜单日期和条数、数据站的收录结果、上次成功交付的榜单、还没送到数据站的记录数。数据站判为「疑似不全」时本次退出码为 1，`systemctl status` 会显示失败。

`tools/adx/server/health.py --output-dir /var/lib/muse-adx` 只读这个文件，打印一行并以 0 或 1 退出：榜单日期距今超过 2 天（可用 `--max-board-age-days` 改）、采集超过 36 小时没有运行、最近一次失败或疑似不全、采集已暂停、有记录没送到数据站，任何一项都报「需要处理」并写明原因和该做什么；加 `--json` 给日报用。这一行进每天的对外动作日报，那里也是榜单距今超过 2 天的提醒出口；它不发消息，也不改任何东西。

## 上线顺序

凭证不经过聊天，也不手工放到服务器上。

1. 数据站和管理台带着代码发布，不装采集器，不配令牌和密钥（页面显示「采集端尚未配置」）。发版前按上面「后续升级与恢复」做一次一致性备份。
2. 配置专用令牌和 32 字节密钥（私有文件），管理员在管理台「数据 → 设置」页的 ADX 卡片里自己填 Cookie、VPN 账号密码、VPN 配置和三份证书。
3. 安装采集程序和镜像，计时器不启用；在服务器上手工运行一次 `runner.py`（用已保存的凭证）；运行前后各跑一次 `tools/adx/server/host_check.py --unit <服务单元>…`（只读，打印路由、DNS、iptables、监听端口、网络接口的摘要和各单元状态），两份输出 `diff` 应当没有差别。
4. 启用计时器，头一周每天看 `health.py` 的一行。
