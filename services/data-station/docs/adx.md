# ADX 短剧热力榜

这条来源保留 ADX 自己的日榜、榜单日期、读取时间、完整页数、作品 ID 和原始热力值，不和其他平台的播放量或金额合并。ADX 页面上的「热力值」对应 `consumeNum`，「累计热力值」对应 `totalConsumeNum`；两者都按来源原样保存。完整榜单才会替换上次成功结果，失败只记录固定原因。成员能读取榜单，管理台的凭证表单只对管理员开放。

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

数据站通过 `MUSE_DATA_ADX_TOKEN_FILE` 读取专用令牌，通过 `MUSE_DATA_ADX_KEY_FILE` 读取独立的 32 字节凭证加密密钥；两者均为绝对路径、私有文件，不能复用其他服务身份。管理员可在管理台数据榜的设置中首次提交 Cookie JSON、VPN 用户名和密码。之后可以单独更新 Cookie，或同时更新 VPN 用户名和密码，留空的旧内容继续保留。数据站使用 AES-256-GCM 加密保存，只返回保存状态；只有专用采集身份能读取解密后的凭证。令牌或加密密钥未配置时表单不可保存。

数据站确认接收前，采集端保留带固定 ID 的 `run-*.json`；相同记录重发不会重复入库。手动重发指定记录时继续使用相同的输出目录、站点和令牌：

```sh
python3 tools/adx/collect.py --output-dir .data/adx-pilot \
  --station-url http://127.0.0.1:4317 --service-token-file /absolute/path/to/adx-token \
  --resend .data/adx-pilot/run-REPLACE-WITH-RECORDED-ID.json
```

REA 已经读到真实榜单，但本机 REA 场景的浏览器清理回执未通过；这里的一次性验证使用同样的 Playwright 引擎单独运行，并不等同于 REA 场景完整成功。

## 服务器采集候选

`tools/adx/server/runner.py` 是 Linux 单次采集程序，适合由受控计时器调用。它要求本机数据站回环地址、专用令牌、私有 VPN 配置目录、通过 VPN 的 IPv4 DNS、审核过的 Chromium seccomp 配置和以 `sha256:` 指定的镜像 ID。容器的内存、CPU 和进程数有可调整的上限。示例镜像由 `tools/adx/server/Dockerfile` 构建；构建上下文中的 `.dockerignore` 只允许必要的程序文件进入镜像，不包含 VPN 配置、证书和 Cookie。

`tools/adx/server/` 中的 systemd service、timer 和环境文件均为未安装的示例，示例计时器每天北京时间 10:30 启动一次。环境文件只包含路径和非秘密设置；令牌和 VPN 文件独立保存。采集服务需要 Docker 管理权限，必须按实际主机单独审核。Chromium 的容器沙箱配置可参考 [Playwright 的 Docker 指南](https://playwright.dev/docs/docker)；不要将官方测试镜像直接作为生产安全保证。

浏览器在本服务器的离线测试需要在 [Playwright 1.65.0 的 seccomp 配置](https://github.com/microsoft/playwright/blob/v1.65.0/utils/docker/seccomp_profile.json)上额外允许 `chroot` 系统调用，以便 Chromium 在自己的用户命名空间中建立沙箱。容器不增加 `SYS_CHROOT` 能力，浏览器以无有效能力的非 root 身份运行，仍由内核检查能力。此改动扩大了允许的系统调用范围，生产接入前应审核。原文件 SHA-256 为 `cc3e61cabda6bbc1e53e54d27ba4d55a9d3be829b6dd1a596f4a7b31b1cc7849`；用以下工具生成的配置 SHA-256 为 `35ebeac32d21df726c0c2ee54eee040f450025fe8579654a60f2cae1539c5abd`，采集端只接受该摘要：

```sh
python3 tools/adx/server/prepare_seccomp.py --source /absolute/path/to/playwright-seccomp.json \
  --output /absolute/private-directory/seccomp.json
```

当前数据站云端打包器只装数据站应用，不包含 `tools/adx`。示例 service 假设已另行将固定提交中的采集程序安装到 `/opt/muse-adx/tools/adx/`；仅升级数据站不会创建或启动采集器。

`tools/adx/server/vpn_lab.py` 是需显式运行的隔离实验：在临时 Docker 网络中生成测试证书、建立合成 VPN 和 DNS，并用合成榜单代替浏览器响应，检查 VPN 断开时结果不会被接受。它需要 Docker、`/dev/net/tun`、OpenSSL、已构建的镜像及上述 seccomp 文件；不连接真实 ADX，也不读取真实凭证。浏览器沙箱需要另行做离线启动检查，不能把这个实验当作真实 VPN 联调。

采集程序检查 Docker 为独立 bridge 网络、非特权模式和独立网络命名空间后，先安装出口规则，再将本机数据站的凭证送入容器。暂停期间只通过本机接口比较凭证是否更新，不启动 VPN 或浏览器。VPN 进程以 root 连接指定地址；浏览器以无有效 Linux 能力的独立身份、Chromium 沙箱运行，直连 VPN 地址也会被阻断。DNS 和解析后的 ADX 地址必须经过 `tun0`，否则不会启动浏览器。结束时移除临时容器；失败、风控或清理未确认时不采用榜单。ADX 风控、登录拒绝和 VPN 身份认证或配置拒绝会持久暂停后续运行；管理员在管理台更新凭证内容后，下次计划运行会解除暂停。若凭证未变、只修改 VPN 文件或网络配置，管理员处理问题后可用 `--resume` 解除暂停。暂停状态只保存以专用令牌为密钥的凭证摘要，不保存凭证本身。未成功送到数据站的固定 ID 记录在后续运行时安全重发。

VPN 目录由运行采集端的系统账号独占（0700）；配置和 `ca`、`cert`、`key` 文件必须是同目录内的普通文件（0400 或 0600），不得使用符号链接。当前只接受提供的 TCP、IPv4、tun 和 `AES-256-CBC` 客户端配置及明确允许的选项，拒绝脚本、插件和未知指令。OpenVPN 2.6 的协商列表保留 GCM，并加入原配置明确指定的 `AES-256-CBC`；不启用其他旧算法。原配置如含非 ASCII 文件名，应在受控的服务器准备目录中使用简单文件名并同步修改引用，不改变压缩配置。是否兼容真实服务端仍需联调。

运行环境尚需独立审核、镜像和 Chromium 沙箱测试、专用身份与 VPN 配置，以及在不影响现有服务的情况下验证真实 VPN、断线保护和定时任务。不要将本地测试身份或预览数据库用于生产，也不要把 Cookie、密码、证书或私钥提交到仓库。生产接入需遵循数据站的独立部署流程。
