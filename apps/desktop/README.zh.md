# Muse 桌面端

[English](README.md) | 中文

## 概述

Desktop 在原生应用中运行 Harness 工作区。本参考文档说明应用行为、开发与集成；打包、Windows 签名和发布指南分别维护构建与发布操作。

Desktop 使用固定版本的[红果开源下载引擎](../../third_party/plugins/muse-hongguo-download/README.zh.md)。旧 v1/v2 下载后端选择已退役，已有媒体和收据保留在磁盘。

## 目录

- [应用概览](#application-overview)
- [终端命令](#terminal-command)
  - [Muse CLI](#muse-cli)
- [关闭窗口与退出](#closing-the-window-and-quitting)
- [关键技术决策](#key-technical-decisions)
- [内置命令运行时](#bundled-command-runtime)
- [安装归属](#installation-ownership)
- [故障恢复与诊断](docs/diagnostics/README.zh.md)
- [开发](#develop)
- [打包](#package)
- [Windows 安装界面](#windows-installer-interface)
- [更新](#updates)
- [底层开发覆盖项](#low-level-development-overrides)
- [已知限制](#known-limitations)
- [开发备注](#dev-note)

<a id="application-overview"></a>

## 应用概览

Desktop 在显示欢迎页或工作区窗口前，从 Host 启动设置响应读取有效的应用主题。可选主题设置缺失或无效时使用系统外观；无效值会记录日志。Windows 工作区底色保持不透明，并跟随有效的浅色／深色主题及运行中的变化；自定义配色使用内置浅色／深色底色近似。

macOS 工作区窗口使用透明背景，左侧栏下方是系统的 `popover` 磨砂材质。窗口隐藏或最小化时，当前主题的纯色背景会暂时替代磨砂材质。

Electron 在 `userData/desktop/locale-cache` 缓存最近确认的界面语言，使启动恢复弹窗在 Host 设置尚不可用时也能使用该语言。缓存缺失、无效或不可读时回退到系统语言；缓存写入失败不阻断启动。Host 成功启动或界面语言变更时会刷新缓存；在此之前，变更后的系统语言可能与缓存语言不同。

Muse 不向上游 harness 收集端发送任何遥测。Host 覆盖层禁用[产品埋点](../../packages/client/product-analytics/README.zh.md)的 `product-analytics` 与 `desktop-product-telemetry` 两行，Electron 因此读到采集策略为关闭，不上报任何事件，安装更新时同样如此。覆盖层还禁用 `session-telemetry-otel`：它会在点赞或点踩后上传会话日志的开头部分；这类反馈只留在本地会话日志中。Muse 意见经 `muse-account` 送到 Muse 账号的意见箱。

桌面应用是完整 dsh Web 应用外的一层 Electron 壳。Electron RunAsNode 子进程启动共享 profile runner，Electron 立即从 `dsh-app://app/` 加载打包内的 Web 入口。共享加载页等待 Host 启动注入，然后在同一文档中启动客户端。Electron 将应用 HTTP 请求转发给已认证的 Web Host，转发时丢弃描述 Node fetch 连接而非资源本身的响应头（`transfer-encoding`、`connection`、`keep-alive`），并把插件 bundle 响应标记为 `no-store`，因为其每次启动都变化的 revision 只会在 Chromium 磁盘缓存中累积；WebSocket 流连接到该 Host，仅为归属的应用窗口附加凭据。Node IPC 承载启动注入、就绪与关闭。muse-med 只绑定 `127.0.0.1`，由系统分配端口，避免占用官方 DSH 应用的端口。共享 profile runner 提供设置和插件管理服务；生成的产品覆盖层保留产品预设、内置技能及飞书开关。共享包通过运行时解析，不创建指向 ASAR 内部的目录链接。

原生欢迎页和 RPC 请求只使用当前 Host 握手返回的 cookie，拒绝重定向和其他源，不读取 Chromium 的 cookie 存储。账号状态流从归属 Host 的传输层获取捕获的 cookie。启动时保留属于其他本地 Host 的 cookie。

桌面壳显示 **Muse**。Windows 快捷方式和可执行文件图标、macOS 安装包与“关于”使用保留原白蜘蛛的圆角黑底图标；Windows 应用窗口和托盘使用独立的透明底黑蜘蛛。Windows 可执行文件为 `muse-med.exe`；打包和上传校验统一使用发布文件名 `muse-med-${version}-${os}-${arch}.${ext}`。muse-med 使用自己的应用标识和更新源。已打包 muse-med 的会话、设置、凭据和插件使用 `~/.muse`；当旧的 `~/.muse-med` 目录存在而 `~/.muse` 不存在时，它继续读取旧目录，因此改用新 home 的版本不会让已安装副本的数据落空；`MUSE_MED_HOME` 可显式覆盖该位置，继承的 `DSH_HOME` 或 `MUSE_HOME` 都不会选中它，因为它们可能指向共享的 harness home。开发模式保留启动器管理的独立 home。

Muse 产品版本由 [`muse-product.json`](muse-product.json) 声明。Electron、安装包文件名和更新版本比较使用该版本或其带编号的测试构建。内置 DSH 包保留独立的 `0.2.1-alpha.1` 版本。“关于”只显示 Muse 产品版本和源码提交；崩溃报告仍保留 DSH 版本及源码提交。产品版本变化不会改变应用 ID、数据目录或更新缓存身份。

依赖校验也会检查与 Node 内置模块同名的 npm 包，包括 `buffer`，并要求链接的 Host 包解析到该发行版拥有的同一个包实例。

视频预览使用鉴权 `/api/video` 和 `/api/session-video` 流。Electron 转发字节范围与响应流，不复制完整视频。未经内容编码且状态为 200 或 206 的 GET/HEAD 响应保留合法的 `Content-Length`，供原生媒体跳转使用；编码响应与其他路由沿用普通解码响应头策略。关闭预览会取消其流，不停止 Agent 工作。

Desktop 在 `resources/runtime/primary-runtime/dependencies/pnpm` 中携带一份 pnpm 分发包，不含其他目标平台的原生包。构建时的生产依赖安装、安装版 `dsh` CLI、Creator 和 Web 插件管理器通过 Electron Node 模式执行其中的 `bin/pnpm.mjs`；包操作不要求 PATH 上存在 pnpm。私有 Node 启动器环境仅用于包操作。agent（智能体）的工作区依赖将同一份完整 primary-runtime 复制到 Harness 主目录，并使用其中的独立 Node 执行 pnpm。

Platform 内嵌文档使用持久化 WebContentsView 分区，分区名由 Platform 来源和稳定账号 ID 的哈希决定。localStorage 中的页面偏好（包括已关闭的通知）在关闭视图和重启应用后保留；不同账号和来源使用独立存储。账号 ID 来自 Host 最近一次成功的资料读取；尚无该 ID 时，文档在一次性分区中打开，该分区不跨次保留偏好。打开持久分区会先清理 Cookie、文件系统、IndexedDB、Cache Storage、HTTP 与着色器缓存、Service Worker 及 HTTP 认证状态；一次性分区则清理其全部存储。关闭视图会销毁文档、移除请求拦截器并安排相同的清理，因此异常退出遗留的认证会在下一个文档加载前被清除。下次打开和应用退出都会等待该清理完成，更新安装也会在安装器接管退出前等待。清理失败会使该次打开失败，并在后续清理成功前阻止同一账号打开；其他账号不受影响。退出登录会销毁文档，但保留账号偏好供下次登录使用。同一凭证下账号 ID 迟到时，已以一次性分区打开的文档保持挂载；下次打开使用账号分区。[存储决策](../../.agents/notes/implemented/architecture/2026-09-22-platform-browser-storage.zh.md)说明保留策略。Host 通过私有 Node IPC 发送账号凭证；账号 RPC 和 Harness 渲染进程不接收 token。Platform preload 在页面脚本执行前通过一次同步 IPC 读取主进程中已准备的凭证。它暴露 displayMode、同步的 getAuthToken() 和 getLocale() getter，以及返回取消订阅函数的 onLocaleChange(listener)。两个 getter 都只读取 preload 内存，不再调用 IPC。bootstrap 包含 Desktop 已解析的语言（`zh_CN` 或 `en_US`）；Settings 语言变更会更新 preload 缓存并通知已打开的 Platform 文档，无需重载。Platform 在首屏渲染前应用该语言，且不将其持久化为浏览器偏好。主进程处理器仅校验调用来源并读取内存，不等待 Host、磁盘或网络。可信页面初始化失败时保留内嵌模式，由 getter 抛错，避免回退到浏览器凭证。只有受控 Platform 页面中、位于所配置签发来源的主 frame 能完成初始化。退登、凭证替换、Host 关闭及视图关闭都会销毁文档。跨来源文档导航被阻止。请求新窗口的 HTTPS 链接在系统浏览器中打开，不携带内嵌会话或 token；其他协议及带 URL 凭证的链接被拒绝。原生视图占据 Account 功能返回栏下方的视口。

Desktop Host 的 Platform API 请求与更新策略请求用相同的 Platform 客户端请求头标识已安装客户端：平台、客户端版本、语言、以秒为单位的时区偏移，以及有意保持为空的 bundle id。账号操作按调用逐次传入调用界面的身份；账号 provider 管理[仅 API 使用的请求头配置](../../packages/credentials/deepseek-account/README.zh.md#use-this-package)。更新策略额外上报架构、更新通道和内置运行时版本。 原生账号状态解析器接受 `no-response` 登录失败，并在供 UI 使用的安全投影中保留该错误码。

账号凭据被服务端判定失效后，未配置官方 API key 时返回 Welcome；有可用 API key 时保持工作区打开。主动退出登录遵循相同规则。Welcome 和工作区均显示本地化的登录失效提示。

桌面麦克风访问仅允许主 `dsh-app://app` 页面发起的音频请求。macOS 使用系统麦克风授权、随包用途说明，以及主应用与 Helper 签名中的 `com.apple.security.device.audio-input` 权限。

按 F12（多媒体功能键键盘上为 Fn+F12）、macOS 的 Command+Option+I 或 Windows 的 Ctrl+Shift+I，可切换当前获得焦点的应用页面的 DevTools，打包版本同样支持。应用菜单在隐藏和退出命令之前的独立分组中显示本地化的“开发者工具”命令。Windows 在标题栏的应用弹出菜单中显示开关，通过隐藏的原生应用菜单注册快捷键；macOS 和 Linux 的应用菜单保留隐藏的 F12 快捷键别名。更新遮罩和打包版本的内嵌浏览器禁用 DevTools。

Muse 会在同一轮次中[自动续写达到输出上限的回答](../../packages/core/agent-output-continuation/README.zh.md)。模型输出设置限制单次请求；有进展的续写默认没有次数上限。模型只做了隐藏推理、既没有可见回复也没有工具调用就停止时，Muse 会在同一轮次中再次请求，最多两次，而不是什么都不显示就结束轮次。取消和提供方错误仍正常显示。

新建任务提供**短剧模式**。其他内置预设继续注册，用于恢复历史 Session，不能用于新建任务。

Desktop 在新建和升级的配置中加载[独立 Skill 学习](../../third_party/plugins/muse-skill-evolution/README.zh.md)。合格任务结束并达到配置的空闲时间后，无工具权限的复盘可以写入自有 Markdown Skill，并通过已登录账号向 Muse 意见箱投递有限的产品建议。`autoSubmitFeedback` 控制自动投递，意见有独立的每日限额和保存的收据，不会直接创建或合并 PR。`cordis.patch.yml` 中的用户覆盖继续生效，包括停用插件或反馈。关闭窗口后 Host 继续运行；退出 Muse 后停止学习，直到下次运行。

<a id="terminal-command"></a>

## 终端命令

应用菜单中的**管理 dsh 命令…**位于**检查更新…**下方，显示当前命令，并提供安装、修复和移除操作。命令复用 Desktop 已安装的运行时和普通 [dsh CLI](../cli/README.zh.md)，Desktop 应用关闭后也可以使用。安装后打开新终端，运行 `dsh --version`。

macOS 安装会创建 `/usr/local/bin/dsh`；目录权限需要时，系统会请求管理员认证，不会修改 shell 启动文件。Windows 管理对话框将命令注册到当前用户的 PATH。切换已有命令前会要求确认；修复当前已选中的 Desktop 命令不会重复要求切换确认。macOS 链接会保留并恢复被替换的启动器；Windows 会保留其他 PATH 条目，包括注册前就已存在的条目。若其他命令的 PATH 优先级更高，对话框会显示其位置。移动应用后，macOS 使用“修复”，Windows 从新位置使用“安装”。“移除”不会改动无关安装。

命令注册是安装 Desktop 后的可选操作。卸载 Desktop 前，请通过**管理 dsh 命令… → 移除**删除其 CLI 注册；应用卸载程序不会移除该注册。更新或卸载 Desktop 前请结束 CLI 命令。CLI 运行时版本随已安装的 Desktop 版本变化。Desktop 插件命令与运行时限制见[内置命令运行时](#bundled-command-runtime)。

打包后的 Muse 每次启动都会维护产品主目录下的 `bin/muse`（Windows 上为 `bin\muse.cmd`）。启动脚本用本次安装的 Electron 以 Node 模式运行 `dsh --profile muse --`，设置 `MUSE_VERSION` 和 `MUSE_PRODUCT_HOME`，并让 `MUSE_SESSION_FILE` 默认指向该目录中保存的登录记录。Desktop 把启动脚本所在目录放在 Host 的 PATH 最前面，供终端标签和 Agent 的 shell 使用。启动时会覆盖对脚本的手动修改，写入失败也不影响 Muse 启动。

别的终端要用 `muse`，就用应用菜单里**管理 dsh 命令…**下面的**管理 muse 命令…**，对话框和确认步骤都一样。macOS 上它把 `/usr/local/bin/muse` 链到产品主目录里的启动脚本，归属记录和 dsh 的分开放；Windows 上它把启动脚本所在的文件夹注册到当前用户的 PATH，用自己的归属键。启动脚本下次启动就跟上更新和移动，所以移动应用后不用“修复”。卸载 Desktop 前请用**管理 muse 命令… → 移除**；卸载程序不动这个注册，也不动产品主目录。

<a id="muse-cli"></a>

### Muse CLI

在普通终端中，用 `muse --help` 查看命令，用 `muse help queries` 查看 `rank`、`script`、`tasks`、`usage` 等[管理台查询](../../packages/host/muse-account/README.zh.md#muse-command)。在 Agent 的 shell 中，`muse` 只接受当前轮次获准的管理台命令。

从源码运行前，先构建 Host，准备与源码匹配的[桌面开发项目](#develop)。在仓库根目录用 `pnpm --silent muse` 代替 `muse`。需要隔离时，将 `MUSE_PRODUCT_HOME` 指向独立目录。未指定时，源码命令使用 `MUSE_HOME` 或 `~/.muse`。可以先运行两项本机检查。

```sh
pnpm --silent muse doctor --json
pnpm --silent muse test replay --json
```

`doctor` 报告缺少的服务和工具、当前预设、权限和本机配置。用 `muse tools list`、`muse skills list`、`muse models list` 和 `muse mcp list` 分别查看清单。这些检查不核验登录是否有效、账号可用模型、公司技能目录或 MCP 连接。

`test replay` 在临时工作区使用模拟模型。通过时，结果中 `ok: true`，`checks` 下四项均为 `true`。已安装的 `write` 工具创建文件，Muse 逐字节核对文件内容，恢复同一 Session，再用 `read` 读回文件。退出时 Muse 清理临时工作区。

实际对话可能产生费用。请在 Muse 内登录，或在没有登录记录时，通过产品主目录下的 `cli/profiles/muse/cordis.patch.yml` 配置模型。CLI 将自己的 Session 单独保存在 `cli/` 下。使用已保存的登录记录时，CLI 在发送任务前核验账号和可用模型。验证失败即停止任务。若 `MUSE_SESSION_FILE` 指向预期的 `muse-account/session.json` 以外的路径，对话不会启动。

| 任务 | 命令 |
| --- | --- |
| 在当前目录对话，或指定已有工作区 | `muse` 或 `muse --cwd <目录>` |
| 用同一账号在原工作区继续 CLI 会话 | `muse resume <ID>` |
| 执行一次任务，输出一个 JSON 结果 | `muse run "任务" --json` 或 `muse -p "任务" --output-format json` |
| 从标准输入接收下一条任务，逐行输出 JSON 事件 | `muse run - --session-id <ID> --output-format stream-json` |

首次提交后，用 `/status` 查看会话 ID。用 `/new`、`/resume <ID>` 或 `/model <模型>` 选择下一次发送使用的会话或模型。按 Ctrl+C 停止当前轮次，输入 `/exit` 退出。遇到需要批准或向用户提问的操作时，本轮会停止。再次提交前，请核对已有文件和工具执行结果。

脚本可用 `-p` 或 `--print` 代替 `run`。任务文本上限为 1 MiB。将返回的 `sessionId` 传给 `--session` 或 `--session-id` 即可续聊。管理台查询中的 `--session` 则用于指定登录文件。输出选项只能指定一个。`--output-format` 支持 `text`、`json` 和 `stream-json`，后两者也可以分别写成 `--json` 和 `--jsonl`。请检查退出状态，以及结果或最后一条 JSONL 事件（`type: "final"`）中的 `ok`。成功的 JSON 结果包含 `text`，`tools` 列出调用过的工具名称和执行状态。

<a id="closing-the-window-and-quitting"></a>

## 关闭窗口与退出

关闭主窗口（macOS 的关闭按钮和 ⌘W；Windows 的 ×、Alt+F4 和任务栏"关闭窗口"）会隐藏窗口；Windows 首次隐藏前需要确认。页面和 Host 继续运行，任务不受影响，下次显示时仍是原来的文档，会话、草稿和滚动位置都保留；macOS 全屏窗口先退出全屏再隐藏。macOS 通过 Dock 图标、再次启动或 `dsh://open` 找回窗口，Windows 通过托盘找回。最小化行为不变。进入工作区前关闭欢迎窗口，Windows 上走退出流程，macOS 上应用留在 Dock 中且没有窗口。

Windows 在整个运行期间常驻托盘图标。悬停提示为产品名，单击显示并聚焦窗口，右键菜单提供壳语言下的"打开 Muse"和"退出 Muse"。首次隐藏前复用更新弹窗，显示“正在运行的任务不会中断，可在系统托盘中重新打开窗口”和“确认”按钮。确认后隐藏窗口，并在 Electron userData 下写入 `background-close-confirmed`；Esc、关闭弹窗或加载失败均保持主窗口可见，不记录确认。重复关闭请求会聚焦已有壳弹窗。覆盖更新保留标记，卸载删除标记。旧的 `background-notice-shown` 标记不会跳过此确认。关闭窗口不发送系统通知。托盘位图是 `resources/tray-windows.ico`，由 `pnpm run render:tray-icon` 从 `renderer/window-icon.png` 按 16、20、24、32、40、48、64 像素分别渲染，打包为 `resources/tray.ico`。macOS 不提供菜单栏图标。

所有普通退出入口——⌘Q、应用菜单、Dock 菜单、Windows 托盘和标题栏"应用程序"菜单，以及关闭强制更新窗口或欢迎窗口引起的退出——都先向 Host 查询退出会中断什么。Host 通过私有 IPC 通道回答两项事实：与更新重启检查同一口径的运行中任务（运行中的 agent，包括子代理和等待审批的回合、排队消息、运行中或停止中的后台任务），以及本次运行中已加载会话里由 `workspace/session-activity` 的 `schedule` family 报告的已挂定时器的提醒。两项都没有时直接退出，不弹框。否则弹出一个没有父窗口的原生消息框——隐藏的窗口保持隐藏——标题为**退出 Muse？**，正文为三种本地化说明之一：正在运行的任务将会中断、应用关闭期间定时任务不会运行，或两者兼有。"退出"是默认按钮，Esc 等同"取消"；macOS 上"取消"在"退出"左侧，Windows 上"退出"在"取消"左侧，Windows 任务对话框显示应用图标且不跟随应用主题、始终为浅色。Host 尚未就绪或已失败时不可能有任务在跑，直接退出。查询失败或 Host 超过两秒截止时间未答复，按运行中任务处理。弹框打开期间，再次请求退出只会并入同一弹框而不叠加新弹框（macOS 上还会把它提到前面；Electron 不暴露 Windows 任务对话框的句柄）；任务开始或结束不会改变文案；点"退出"不再重新查询即停止应用；点"取消"不发生任何变化。取消由关闭欢迎窗口引起的退出时，欢迎窗口会重新显示。

Windows 更新确认说明 Muse 会暂时关闭，安装器显示进度窗口，安装成功后自动重新打开。更新器通过可见安装器执行这次已授权的安装；只有要求自动重新打开的更新跳过手动完成页，启动应用失败时恢复完成页供重试。旧版更新器即使传入静默参数，自动重启更新仍显示安装进度；其他静默安装保持原行为。若前置运行库要求重启 Windows，完成页会显示该要求并禁用应用启动，用户应先重启系统。强制更新使用同一提示，macOS 使用对应平台的安装说明。

以下情况跳过确认：安装更新的重启已确认过任务中断、致命错误恢复对话框中的退出或重启、开发版"重启应用与 Host"命令，以及操作系统关机、重启或注销：Windows 在确定性的会话结束消息上设置该状态；macOS 在关机通知上设置，而其他应用仍可能取消这次关机，因此主窗口下一次获得焦点或显示时会清除它。安装器接管退出时会取消尚未结束的普通退出决策；晚到的查询结果和弹框答复不会再次打开确认框或重复清理。窗口隐藏期间完成的用户主动发起的更新下载，把"安装并重启"确认推迟到窗口再次显示时；强制更新流程沿用其任务栏和 Dock 提醒。Windows 安装程序和卸载程序在应用仍在运行时提示用户先在系统托盘中退出。Desktop 默认开启 Host 定时任务服务；提醒只在已加载的会话中触发，未加载的会话既不计入，也要等到打开后才会继续。

<a id="key-technical-decisions"></a>

## 关键技术决策

[render-tray-icon.ts](scripts/render-tray-icon.ts) 为 `resources/muse-app-source.png` 添加圆角遮罩，生成 `renderer/icon.png` 与 Windows 可执行文件使用的 `renderer/icon.ico`，保留原图案。它还将高分辨率的[透明 Muse 蜘蛛](../web/public/muse-med-logo-white.webp)转为 `renderer/window-icon.png` 与 Windows 托盘 ICO，使用黑色轮廓且无底板。Windows 主窗口、插件窗口、欢迎窗口和策略登录窗口明确选用该透明 PNG 作为任务栏图标，独立于可执行文件和快捷方式图标。任一源图变化后运行 `pnpm run render:tray-icon`。安装、欢迎和启动界面共用 [muse-mark.svg](renderer/assets/muse-mark.svg) 的点阵。修改首页点阵后运行 `node apps/desktop/scripts/render-muse-mark.mjs` 更新图案。Windows 准备阶段通过 [render-brand-assets.ps1](scripts/render-brand-assets.ps1) 在构建目录中生成明暗主题安装图与卸载图。

快捷键覆盖保存在 `app.getPath('userData')/keybindings.json`，与 `DSH_HOME` 分离。主进程校验并串行保存修改后才发布已接受键位。读取失败保留上次接受的键位并阻止编辑，包括全部恢复；不可读和未来版本的文件保持不变。开发时可通过 `DSH_DESKTOP_DEV_USER_DATA_DIR` 选择独立位置，启动器会输出解析后的路径。格式和冲突语义见[快捷键服务](../../packages/client/shortcuts/README.zh.md)。

macOS“文件”菜单显示已接受的单键绑定（包括方向键），并通过 Client 页面 owner 路由“关闭页面或窗口”。Windows 和 macOS 在主文档、内嵌 frame 和浏览器 guest 输入之前拦截所有已接受的完整绑定，包括编辑和终端输入。录制和输入法组合状态仍受保护。更新蒙层从创建到最后一个蒙层关闭期间阻挡父窗口及其浏览器 guest 的产品快捷键和编辑按键递送。每次打开或关闭蒙层都会作废待完成的组合键状态。主进程通过显式的创建能力和输入状态读取能力，让更新对话框与快捷键输入共享同一个蒙层管理实例。双键组合会将首键的初次按下事件交给页面，且不拦截其松开事件；完整组合及其重复事件会被消费。渲染进程将可配置绑定的分发交给原生适配器。双键组合不注册原生菜单快捷键。已接受的命令通过可信 preload 转发一次。Linux 通过 DOM 分发主文档快捷键，并将已接受的内嵌 frame 绑定转发给 Client 解析器。关闭最后一个窗口后 macOS 保留应用生命周期；Windows 退出桌面实例并停止其任务。[关窗决策](../../.agents/notes/implemented/architecture/2026-09-21-desktop-page-close-shortcuts.zh.md)记录了这一生命周期选择。

macOS PNG 使用圆角底板，供传统 ICNS 打包使用，包含最高 1024 像素的表示。它是扁平图标，并非 Icon Composer 文档。Apple 的[应用图标指南](https://developer.apple.com/design/human-interface-guidelines/app-icons)要求向 Icon Composer 提供未遮罩的图层；这些输入需要在 macOS 上单独导出，不能复用已做圆角的 ICNS 图案。发布前须在支持的 macOS 版本中验收 Finder 和 Dock 的显示效果。

<a id="bundled-workspace-dependencies"></a>

### 内置工作区依赖

electron-builder 只把清单中的 `dependencies` 复制进 `app.asar/node_modules`，因此 Electron 主进程 bundle `lib/main.js` 内联其工作区 devDependencies，裸导入只剩 `electron`、Node 内置模块与这些 `dependencies`；沙箱 preload 只能留下 `electron`、`events`、`timers` 与 `url`，即其 `require` polyfill 能解析的模块。主进程 bundle 从被内联包的 `lib/` 产物解析它们，所以根 `build:lib:host` 在并发的工作区 tsdown 阶段之后才为 `apps/desktop` 打 bundle，并由 [`desktop-bundle-imports`](scripts/desktop-bundle-imports.mjs) 让任何静态、动态或 `require()` 导入无法在打包应用内解析的 Desktop bundle 直接失败。没有这项检查时，rolldown 无法解析的导入会作为外部说明符进入产物，并在启动时以 `ERR_MODULE_NOT_FOUND` 失败。[已归档的bundle 顺序决策](../../.agents/notes/archived/process/2026-09-22-desktop-main-bundle-after-workspace-tsdown.md)记录了备选方案。

Windows 签名打包按 PE 文件内容扫描第一方运行时和应用生产依赖，包括没有常规扩展名的文件。最终扫描覆盖整个解包应用。目录链接、格式错误的 `MZ` 文件以及非 PE 的 `.exe`、`.dll` 或 `.pyd` 文件会使打包停止；以 `MZ` 开头的数据文件也会被拒绝，除非包含有效 PE 头。它保留有效的上游签名，并在记录运行时哈希或执行冒烟检查前为未签名代码补签。公钥验签每个进程处理最多 32 个文件，同时最多运行四个进程；硬件令牌签名仍串行执行，每个新签名必须匹配配置的证书且带时间戳。硬件签名或验签失败会停止本轮执行；独立的时间戳请求遵循[有界重试规则](windows-signing/README.zh.md#windows-ev-signing)。electron-builder 只有在验签和逐字节比对通过后，才保留复制后运行时可执行文件的签名。写入发布完成记录前，必须通过最终 PE 签名检查，以及使用全新缓存的 ASAR 载荷和 Host 冒烟检查。开发、仅准备和未签名构建不使用硬件令牌，可能被 Windows 代码完整性策略阻止；任何构建模式都不会关闭该策略。冒烟检查通过不代表兼容所有企业策略。

Desktop 携带独立的 Python、Node.js 和 pnpm 分发包。Python 包含 numpy、pandas、python-docx、python-pptx、openpyxl、Pillow、lxml、XlsxWriter 及其完整依赖。`load_workspace_dependencies` 工具首次使用时，将该产物离线安装到 `$DSH_HOME/dsh-runtimes/dsh-primary-runtime`（通常为 `~/.dsh/dsh-runtimes/dsh-primary-runtime`），并返回解释器、pnpm 脚本和库目录的绝对路径，以及记录内置分发包名称与版本的 `pythonDistributions`。版本报告不包含用户自行安装的包。Office 任务默认使用这些库，用户或工作区指令指定其他环境时遵循其要求。pnpm 脚本通过返回的 Node 可执行文件运行。打包时按照共享运行时锁校验目标平台的 pnpm 可执行文件，并将其打入安装包供离线使用。返回的 Node 库目录为随包交付的库预留，不是 pnpm 的全局安装目录。

Host 在加载创作预设前验证内置主运行时，并为随包发布的[抖音下载组合包](../../third_party/plugins/muse-douyin-download/README.zh.md)导出其 Python 绝对入口；没有预设加载该组合包。下载插件的 Python 文件放在 ASAR 外；打包时先用内置解释器执行下载器帮助命令，再启动 Host。Windows 和 macOS 均使用内置 ffmpeg 和 ffprobe。Mac 构建按架构编译哈希锁定的 FFmpeg、x264、libass、FreeType、HarfBuzz 和 FriBidi 源码，静态链接这些外部库并启用 GPL；nonfree、version3 和外部依赖自动发现仍禁用。x264 网络获取失败时可以使用锁中声明的 GitHub 镜像；两条入口都必须匹配同一提交、归档大小和 SHA-256，其他失败仍报错。CoreText 提供系统字体发现，PNG 核查使用 macOS 系统 zlib。准备和复用拒绝 Apple 系统库以外的动态依赖，要求 `/usr/lib/libz.1.dylib`，并验证 H264/AAC 编码、可见的 SRT/ASS 字幕像素、PNG 缩放、源时间戳和完整 PNG 解码。缓存身份包含源码锁、依赖构建配方和目标配置；复用时核对两个可执行文件的哈希、保留的全部依赖源码和许可声明，以及保留的构建配方。可执行文件随附对应源码归档、构建脚本和许可声明。CMake 仅为构建机器所需。[Mac 制作检查](scripts/smoke-macos-creation.py)另用指定的中文字体执行生产 Python 渲染器，完整解码产物、核对字幕时间与像素，并读回可编辑草稿的媒体和轨道；它不打开剪映，也不验证原生导出。原生提供者下载仅在播放器地址出现在已验证目标响应中时优先选择该地址；其他渲染器地址不能授权下载。

Desktop Main 与 Host 使用私有协议 9，在 Host 就绪消息及运行时描述中核对。浏览器服务版本 4 提供 `data(agent, selection, signal)`，并要求 `download(agent, url, signal, maxDownloadBytes, nativeTimeoutMs)`。内置插件在 IPC 前拒绝版本 2 和 3；应用与插件必须配套更新。数据观察读取确切作品的有界详情 GET 响应或当前公开页的初始数据；Creator 观察仅读取正常本人作品列表 GET 响应。它返回带精度及不可用原因的公开计数、独立评论分页；响应正文、认证字段、媒体地址与作者标识留在私有进程内。缺失的公开播放量与零占位值均标为不可用。Creator 结果要求字符串作品 ID、同一位置的修改权限和统计中的作品 ID 一致。未核验的归属和不可用评论分页返回明确诊断。可见会话的数据观察及等待模式下载在会话切换、导航、取消或 Host 关闭时等待未完成的读取结束。后台下载使用 Main 持有的隔离 guest，不受聊天及侧栏切换影响；归属结束或取消会撤销 guest 并等待清理。浏览器服务版本 4 通过 supportsBackgroundDownload 声明可选的下载第六参数能力，见[任务升级指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-download-tasks/guide.zh.md)。数据观察与下载不能同时占用浏览器通道。配套应用及插件的安装见[升级指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-douyin-internal-browser/guide.zh.md)。

开源红果下载提供者使用内置 FFmpeg 和 FFprobe，不调用旧 Java/Python 签名器或 v2 授权。ByteVC2 下载使用独立的 `runtime/bytevc2` Librempeg 辅助程序。开发启动器与发布打包通过[准备程序](scripts/prepare-bytevc2-runtime.ts)和[资源锁文件](scripts/bytevc2-runtime.lock.json)准备来自[红果 9.0 官方发行版](https://github.com/jackotom/hongguo-drama/releases/tag/v9.0)的目标平台可执行文件、完整对应源码与原始许可，并校验锁定的哈希。三个目标共用的源码归档包含锁定的 Librempeg 和 x264 源码、macOS VideoToolbox 补丁及各目标的构建步骤。Windows x64 和 macOS arm64 安装包 CI 会按目标平台及资源锁文件摘要从 Actions 缓存恢复上游原始归档和对应源码。工作流或资源锁变化后，默认分支的构建通过验收才会写入缓存，每次打包仍重新核对输入。准备程序按上游发行版本缓存下载，在原生平台检查 ByteVC2 解码器和 H264 编码器。Host 通过 `MUSE_HONGGUO_BYTEVC2_PATH` 接收其绝对路径。开发启动器将 `DSH_DESKTOP_BYTEVC2_RUNTIME_DIR` 指向当前源码目录的 `.desktop-build/targets/<target>/bytevc2/v9.0/`，该目录独立于打包时重建的运行时目录。选择 primary-runtime 覆盖目录时，不在覆盖目录旁写入资源。持久化开发启动器保留该解码器目录，供 Dock 与 Finder 冷启动使用。打包版本始终使用内置资源。番茄通过 `MUSE_FANQIE_PYTHON_PATH` 使用主 Python 里的 PyCryptodome。当前安装包排除已退役的 `runtime/hongguo` Java、原程序、独立 Python 及其对应源码归档。显式使用旧运行时的载体仍可用[准备程序](scripts/prepare-hongguo-runtime.ts)；已有用户视频与设备文件不删除。

Desktop 从 ASAR 内技能包的 assets 读取 [Office 技能](../../packages/skill/skill-office/README.zh.md)，其 Python 创作使用上述内置库。Office 资源缺失或无效、Office profile 行无法加载时，都不会阻止 Host 启动。

该产物随 Desktop 版本发布。`runtime.json` 记录 Desktop 版本、目标平台、顶层解释器和包管理器版本及 Python 分发包版本表，以及所选目标的锁定产物输入与组装格式的摘要。分发包名称按 PEP 503 归一化；名称归一化后重复时，清单会被拒绝。旧 `components` 清单通过归一化继续可读，并保留其原有库版本一致性校验。匹配的安装会被复用；依赖或压缩包变化后，即使 Desktop 版本不变，也会在完整暂存副本完成后替换目录。不含摘要的旧清单会在下次安装时被替换。用户自行添加的 Python 包仅在产物身份一致时保留。目录替换失败时保留之前的安装；解释器仍在运行时，Windows 可能拒绝替换。

Desktop 私有的 `runtime/bin` 目录仅添加到包安装进程，不进入 PTC 和 agent shell 从 Host 继承的 PATH。该工具不修改 PATH、环境变量或用户包管理器配置。pnpm 的全局包、命令入口和 store 保留自身默认值及用户设置，包括环境不支持全局安装时的原生错误。不提供独立依赖更新器。[第一方 Runtime 决策](../../.agents/notes/implemented/feature/2026-09-14-desktop-primary-runtime.zh.md)记录这些选择。

Node 准备内置解释器和 Python 库，无需系统 Python 或 pip。[下载锁](../../scripts/primary-runtime/lock.json)固定解释器压缩包、Python 分发包版本及目标平台 wheel 的 URL 和哈希；共享构建器从根开发依赖中解析 pnpm 固定版本。测试检查根 package-manager 版本和 Desktop 固定版本保持一致。每个目标的 wheel 文件名必须与分发包版本一致。所选目标、wheel 记录及分发包映射内部的键顺序，以及 wheel 条目顺序都会影响产物身份，编辑时须保留；锁文件顶层键的顺序不影响该身份。库 wheel 解压到 site-packages，各 wheel 的 `.data/scripts` 目录保留辅助文件，不生成命令行包装器。其他安装方案会被拒绝。macOS 只对版本化 Python 可执行文件签名一次，在外部资源及安装副本中保留[两个解释器别名](../../packages/skill/tool-workspace-dependencies/README.zh.md)。POSIX 本机目标检查要求解释器别名为相对链接。所有本机目标检查验证命令名、子进程执行及包含 pip 的 venv，并在清理暂存目录后以及 macOS 签名后验证锁定 wheel 的集合与版本，允许解释器自带的 pip，并检查 Python 版本、Office 文档读写和依赖完整性，不写入字节码。独立 Node 可执行文件获得 V8 所需的 JIT 权限；x64 目标还获得 `com.apple.security.cs.allow-unsigned-executable-memory`，允许可执行代码页，包括在 Rosetta 下运行时。ARM64 Node 和 Office 辅助程序保留仅 JIT 权限。跨目标执行和签名安装需要对应的发布主机。`dev:desktop` 和 `start:desktop` 都会在启动 Electron 前准备 `.desktop-build/targets/<target>/runtime/primary-runtime`；首次准备可能需要下载锁定的依赖。准备未完成时，启动命令不能报告成功退出。

Desktop/SDK 共享运行时构建器在复制或签名产物前，裁剪 NumPy 和 pandas 下名为 `tests` 的目录，并移除各分发包 `RECORD` 中对应的记录。它保留 `numpy.testing`、`pandas.testing`、`pandas._testing`、原生扩展和许可证。完整上游测试套件不可用；本机检查验证保留的 testing API、测试目录已移除，以及清单所列文件存在。

| 决策 | 原因 | 直接结果 |
|---|---|---|
| 发布身份 | 桌面壳 API、Web 客户端、后端与插件依赖图作为一个组合完成验证。 | Muse 拥有独立产品版本；打包校验内置 DSH 的精确版本，并记录两者。DSH 升级随重新验收的产品版本一同发布。 |
| 运行时 | Electron 与系统 Node 安装具有不同的 ABI 和生命周期要求。 | Desktop 使用应用自带 Electron 可执行文件的 Node 模式启动 Host 和配套 CLI。包操作使用内置 pnpm；primary-runtime 载荷为工作区依赖提供固定版本的独立 Node。Node 许可证与该可执行文件一同保留在 `runtime/primary-runtime/dependencies/node/LICENSE`。 |
| 包来源 | 即使离线，启动时安装核心依赖也会增加开销。 | `app.asar/dsh` 携带完整生产依赖树；profile 只安装外部插件。 |
| 状态归属 | 共享可执行依赖图会让 CLI（命令行界面）与 Desktop 相互改变 dsh、Cordis、插件或原生模块版本，而两个桌面进程还可能争用同一个 profile。 | Electron 在访问任何 profile 前获取进程生命周期单实例锁，并独占 `$DSH_HOME/profiles/desktop` 及其包管理器状态。已打包产品在访问 profile 前设定自己的 `$DSH_HOME`，不导入 CLI 数据。可执行包、插件激活、锁文件和 `node_modules` 仍由 Desktop 独占管理。 |
| 通信 | 监听 Web 服务会引入端口归属、认证、CORS 与暴露风险；Electron 与上游 Node.js 之间也需要明确的跨进程协议。 | 已认证的 Host 监听系统分配的回环端口。Electron 通过 HTTP 转发 `dsh-app://` 请求，WebSocket 流连接同一个 Host。Node IPC 承载就绪通知、归属的原生视图所需凭据，以及生命周期控制。 |
| 插件变更 | 包安装和 Host 启动可能失败。 | Host 使用共享插件管理器；失败的操作保留已修改文件供修复，不自动回滚。 |
| 更新 | 桌面壳与 dsh 独立更新会重新产生版本分裂，而桌面壳未变化的数据块不应强制完整传输。 | Electron 壳、匹配的 dsh 运行时、Node.js 与 pnpm 组成一个已签名更新单元。平台更新产物可以复用未变化的数据块，但运行时版本选择绝不脱离 Desktop 发布。 |

[薄壳决策](../../.agents/notes/implemented/architecture/2026-09-10-desktop-web-wrapper.zh.md)负责共享 Web 行为与 Desktop 适配。[Electron 打包与更新决策](../../.agents/notes/implemented/architecture/2026-08-25-electron-desktop-packaging-and-updates.zh.md)负责发布身份、签名及更新验收。


<a id="bundled-command-runtime"></a>

## 内置命令运行时

安装后的 `resources/runtime/cli/bin/dsh` shell 脚本（Windows 为 `dsh.cmd`）使用 Desktop 的 Electron 可执行文件（Windows 为 `muse-med.exe`）和内置 pnpm 运行普通 CLI 分派入口。Desktop 关闭时也可使用，并保留 Electron 运行时限制。普通 profile、配置和插件命令与 npm dsh 使用相同实现；该命令不会打开 Desktop。

管理 Desktop 插件前，先启动一次 Desktop 以初始化其 profile，完全退出应用，再运行 `dsh plugin --profile desktop add <package>`、`list` 或 `remove <package>`。重新打开 Desktop 后使用更改。包操作保留共享的 profile 写锁和兼容性检查。内置命令拒绝未初始化的 Desktop profile，不会在其位置创建普通 CLI profile。

更新或卸载 Desktop 前请结束 CLI 命令；安装程序不与运行中的命令协调。CLI 不提供 Office 创作 skill 的资源路径。Desktop 现有 Office 设置与 Web 附件转换保留各自的资源配置。`prepare:runtime` 复制启动脚本，无需编译原生 CLI 启动器。

<a id="installation-ownership"></a>

## 安装归属

Electron 拥有 `$DSH_HOME/profiles/desktop`。其 `dependencies` 包含 pnpm 安装的包；`dsh.profile.bundles` 包含内置 bundle，后接已启用插件。签名应用从 `resources/app.asar/dsh` 提供 dsh、私有 Desktop Host 及其生产依赖。打包应用选择 runtime profile 解析，不创建包链接；开发 profile 使用文件系统链接。宿主与插件在同一个 Electron Node 模式进程中执行；Desktop 不启用 `--preserve-symlinks`。CLI 不能启动此 profile。Desktop 内置命令可在应用退出后管理其插件；npm 安装的 dsh 不能修改它。

Desktop Host 为所有桌面会话只组合一次短剧设置和剧变工具；未保存预算的剧变 `script_id` 不设上限，由 Agent 看到估算与实际费用后自行判断；聊天或设置保存项目额度后，通过共同的授权读取器即时生效。宿主加载维护的短剧技能包，保留七个产品预设定义用于历史会话恢复。编辑模式将获授权的小说或视频整理成可追溯的来源大纲，提供不同换梗方向及可调整的集数与篇幅建议，再写完并审校用户选定的剧本。分集使用[剧情与情绪指南](../desktop-host/skills/muse-episode-design/references/episode-workflow.md)选择剧情边界、增强人物交锋并连接集尾钩子；篇幅目标由用户调整。视频转写须先校订为分场剧本，再尝试写入当前账号的私有知识库；成功项读回核对，失败项保留项目文件并标明。写正文前，Agent 阅读本次来源剧本或小说，也可检索并打开获授权的知识页参考写法；参考页不可用不阻止创作。编辑反馈保存在项目版本中，只有已授权且校订的修订稿才写入知识库。MUSE 登录提供按账号隔离的知识库和云端语音服务；随包 MCP 按 ID 检索并阅读获授权的来源和 Wiki 页面。开头读取工具接受获授权的 `viral-script` 来源和当前账号的私有剧本。账号绑定的 `audio_transcribe` 工具向除极简模式外的桌面预设开放；Muse 云端模型沿用同一登录；自定义提供方凭据在模型设置中单独配置。四个原生编码预设通过只读薄适配器复用；其他自带及个人预设仍被排除。Windows 打包准备构建哈希锁定的 Python、文档与媒体依赖及 FFmpeg 运行时；完整安装包及干净机器检查通过前，发布仍未验收。公开分发二进制还须完成媒体描述文件记录的对应源码审核。

用户尚未保存其他通道时，Muse 的资产图默认使用 KU_AI。Agent 先检查整批提示词、参考图、身份、对账证据及预计费用，再让剧变并行提交生图；每项保留独立幂等键、预算判定、回读及视觉审核。Agent 核对实时价格后，可在已授权范围内为单次调用选择 DUO_YUAN_TAN_SUO 作为备用通道；收费任务仍在处理或结果未知时，必须先对账，再换通道或 key。随包的技能与 MCP 面板出现在 Web 侧栏，管理当前 profile 的配置。根 Agent 完成一轮任务或调用 ask_user_question 时，受信任的主应用文档直接合成两声短提示音，不再调用操作系统的蜂鸣接口。新提示替换旧提示；文档更换会取消播放，不补播错过的提示。提示仅发送给主应用文档及其查询和哈希路由，其他随包文档不接收。IPC 发送和音频错误会写入日志，不打断 Host 任务；系统静音及输出设置仍然生效。短剧任务完成时逐集交付已核验的成片和对应的剪映可编辑草稿。

当没有 Muse 窗口获得焦点时，根 Agent 的一个轮次完成后还会请求无声的原生通知，主窗口隐藏或最小化时同样适用。前台完成任务和提问提示不弹通知。点击通知会返回 Muse，但不切换到其他会话；通知不会自动唤起窗口。只保留最新一条通知。回到前台、更换所属文档、销毁窗口、渲染进程失败、Host 停止或更换以及应用退出都会清理通知；不回放历史或错过的事件。通知使用当前壳语言，不包含任务内容。Windows 使用安装包的应用 ID；操作系统支持、通知权限和勿扰模式可能抑制横幅。操作系统拒绝通知时，例如 macOS 没给通知权限，Muse 只提示一次**系统通知没打开**，说明去系统通知设置里打开 Muse；在 macOS 和 Windows 上还带一个打开该设置的按钮。Muse 在后台时被拒，提示会等到某个 Muse 窗口获得焦点再出现。提示出现后在 Electron userData 下写入 `notification-help-shown`，之后的拒绝和以后的运行都不再提示；更新保留该标记，卸载会删除它。

主应用文档可以通过 `window.dshDesktop.notifications` 为各会话请求无声通知。`notify({ sessionId, title, body })` 接收已本地化的文字，标题最多 120 个字符，正文最多 400 个字符。新通知会替换同一会话的旧通知。系统显示通知、通知在系统回应前被撤回，或系统 5 秒内未回应时，返回 `shown`。系统拒绝时返回 `refused`，并触发同一个仅显示一次的**系统通知没打开**提示。请求无效、系统不支持通知或 Desktop 正在退出时，返回 `unsupported`。该 Promise 不会被拒绝。点击通知会将 Muse 切回前台，并把会话 ID 传给文档的 `onOpenSession` 监听者。`onOpenSession(listener)` 返回取消订阅的函数。任一 Muse 窗口获得焦点或应用退出时，会清除所有会话通知。

本地启动页提供启动状态与恢复。插件清单、安装、启用及包诊断使用共享 Host [插件管理器](../../packages/boot/plugin-manager/README.zh.md)，不再并行运行另一套原生包写入器。应用渲染进程不能直接访问文件系统、shell 或任意 pnpm 参数。

应用 preload 只向 `dsh-app://app` 文档暴露启动就绪、致命启动失败上报、原生目录选择、用于 composer 路径引用的 `__DSH_HOST_PATHS__` 桥接和租约范围内的 Browser 桥接。产品页面还获得含 `productName: muse-med` 的 Desktop 标记、更新展示数据和打开原生确认的操作，不能选择安装产物或授权安装。Muse 产品标记使设置仅显示 MUSE 账号入口，隐藏 DeepSeek 账号与余额入口。插件管理使用 Web 应用经过认证的 HTTP API；独立插件窗口是唯一额外的管理文档。Electron 在 `dsh-app://shell/` 本地提供该窗口文档、更新弹窗文档和资源，不依赖 Host 就绪。任何渲染进程都不会获得文件系统访问、原始 Electron IPC、shell 或任意 pnpm 参数。

文件拖放桥接接受所属主应用主框架传入的任意文件字节或 Session 资源地址。Host 通过组合的文件系统授权读取、确认本地映射并返回私有内容摘要；主进程检查内容与统一解析的导出名后借用源文件。原生起拖核对准备时的设备、inode、大小、修改时间和变更时间，不再读取整份字节。借用文件不会被删除。改名、转换、远程或 Blob 内容使用私有临时副本。MIME 数据补全名称，不限制文件类型；`.jpeg` 等兼容后缀保持不变。临时准备、部分写入及保留的导出共享 64 MiB；指针移开释放未使用文件，已交给系统的副本在 60 秒后过期。空间耗尽时显示通用重试提示，容量回收后可重试。调用方取消及退出会中止 Host 读取和主进程验证、打断图标等待并释放未使用文件。退出等待写入和释放，重试失败的删除，但不等待图标服务。更新准备在停止 Host 前尝试清理；清理失败只记录日志，不阻断安装或退出。安装失败后恢复桥接。异步系统文件图标避免主进程解码原图。

只有主应用窗口启用 `<webview>`。guest 挂载必须匹配主进程签发的租约和分区；guest 保持 sandbox、context isolation 和 Web security，不启用 Node integration 或 guest preload。Browser IPC 监听只为应用文档创建。当前登录 Cookie 写入成功后，Muse 控制台卡片才能预留 guest。切换账号、退出登录或 Cookie 更新失败时，控制台分区暂停网络请求，直至成功写入当前登录 Cookie。重新打开卡片会重试写入。[Sidebar Browser](../../packages/client/ui-sidebar-browser/README.zh.md) 说明存储分组和 guest 限制；Host 鉴权仍独立于 URL 过滤而必需。

`dsh-app://shell/` 无需联系 Host 即可提供打包的更新文档、脚本和样式。静态请求保留 GET/HEAD、路径范围和 MIME 处理；每个更新文档继续使用隔离 preload 和所属窗口的 IPC 校验。

产品 UI 保留 Web 操作，包括通过共享认证 HTTP 路由执行的“打开方式…”。Desktop 使用 Web 的自动目录选择机制，并以审核后的 Muse 产品 bundle 列表初始化新 profile。

升级文案完整展示版本号（包括预发布后缀），不额外添加 v 或 V。无可用更新时，弹窗标题显示检查结果，正文显示当前版本。

Electron 根据应用语言选择类型化的八种[内置 Client 语言](../../packages/client/locale/README.zh.md)的 shell 文案，并回退到英文。macOS 应用包通过 `CFBundleLocalizations` 声明支持全部八种语言，让 macOS 根据用户的首选语言匹配初始应用语言。主界面仍优先使用已保存的 Client UI 语言偏好。Windows NSIS 安装器在 `installer/locales/` 下按语言保存独立 JSON 资源；打包从这些文件生成 NSIS 文案和安装器语言清单。全部内置语言资源的键、格式占位符和命令示例必须一致，`pnpm run check:i18n` 负责检查。原生安装器测试逐个构建并验证配置中的语言。账户平台页面和引导插图对中文以外的语言使用英文。在 Windows 上，主文档的语言会更新桌面菜单、恢复与更新提示。仓库 Client UI i18n 检查覆盖桌面端源码。

Windows 和 macOS 会在原生全屏切换及每次页面加载后向渲染器同步全屏状态，让浮层调整顶栏避让距离。

Windows 使用 40 DIP 顶栏，保留原生窗口按钮，颜色随应用调色板同步。侧栏开关旁的本地化“应用”和“编辑”入口打开原生弹出菜单。仅当应用框架发布 shell overlay 席位后才挂载菜单，启动加载期间不显示。“应用”提供检查更新、管理 dsh 命令、管理 muse 命令和退出；“编辑”向当前编辑器发送对应按键，提供撤销、重做、剪切、复制、粘贴、删除和全选，不受自定义快捷键绑定影响。插件管理使用主应用的“插件”页面。按 Alt 不会出现额外的原生菜单行。其他平台保留原生菜单。可编辑区域保留快捷键和不带快捷键标注的右键菜单；命令可用状态由 Chromium 提供，选中的只读文本提供“复制”命令。

macOS 上自定义菜单保留 Electron 的标准 Window 菜单及应用隐藏命令，包括 Minimize（⌘M）和 Hide（⌘H）。其 Edit 菜单复制 Electron 的默认菜单，把 Paste and Match Style 绑定到 ⇧⌘V，并保留 Electron 默认的 ⌥⇧⌘V 作为隐藏别名；Substitutions 和 Speech 标题取自桌面端语言包，其余条目保留 Electron 的英文标签。Linux 保留应用菜单和 Edit 菜单。

### 短剧资源与限制

维护中的短剧技能 tarball 不含小红书技能。工作流通过 core 的 `style_references` 导入与检查操作接受用户提供的参考图，并保留继续制作前的审核和用户确认。这些是技能层面的要求，不是新增的收费工具授权机制。Windows 和 macOS 媒体准备锁定 OFL 许可的朱雀仿宋 v0.212 预览版，供直出对白字幕默认使用；水印仍用思源黑体，竖屏产品输出使用随包字体和已确认的视觉配置（以 480×854 为参考画布，字号 46px、黑色描边 1.25px，字幕中心距顶比例 0.736747073，约为 74%），不再继承旧项目或时间线的字幕样式覆盖。朱雀目前是预览版，交付前需查看实际字形。剪映可编辑文字使用独立字体选择；若剪映无法使用该字体，草稿与直出默认效果可能不同。macOS 打包源码和模拟测试不等于真实 Mac 安装及渲染验收。源码构建或安装包文件本身不能证明干净安装后的字体选择，仍需分别验证安装版 Host 和真实渲染画面。

本地媒体准备覆盖 Python 文档与媒体依赖及 FFmpeg；默认负载不含本地 ASR 模型或 Whisper 依赖。默认云端转写需要登录 MUSE、网关已启用服务且服务器有提供方额度；桌面版没有用户 ASR 或 TOS 凭据设置页。自定义模型生成须单独配置提供方凭据。公开 BGM 匹配与下载需要联网；可选的 MERT 索引与单曲分析不属于默认离线媒体运行时，且仍受非商业许可限制。随包的剧变抢本技能使用产品内剧变凭据设置；认领前需要用户明确授权目标；定时抢本还需指定开始与结束时间，token 不得写入提示词、日志或源码。

### 运行时与插件激活

[社区源码构建器](../../third_party/plugins/README.zh.md)提供必需的本地 tarball 根包。缺少输入会停止打包准备，不回退到 registry 二进制。内置 profile bundle 包括 FFmpeg 工具、技能/MCP 面板、`@wenbin_wb/dsh-bridge`、`@xmanrui/dsh-im` 和红果数据工具。新建和升级后的桌面配置都先加载 `deep-view`，再加载 `ds-bot`。用户在 `bot` 配置项中明确停用 Bot 的选择和其他自装插件都会保留。桌面安装包不包含 Visualize、可选视频工作区和技能市场界面，升级时会从内置列表移除这几项。启动时在 profile 清单中替换旧飞书 bundle，保留其依赖记录、凭证设置、会话日志、聊天映射及无关插件的顺序。每次重写前都会单独备份。Host 负责[旧配置项名称迁移](../desktop-host/README.zh.md)。启动时先备份 profile 清单，再从内置列表移除已退役的 Ponytail bundle。个人组合条目按[升级步骤](../../docs/upgrade-guide/v0.2.1-alpha.1/desktop-ponytail-removal/guide.zh.md)处理。

保留的 CI 包记录绑定同一来源树中 `muse-product.json` 的 Muse 产品版本与独立的 DSH Core 版本。发布验证这两个原始版本；缺少已验证 Core 身份的旧记录会被拒绝，须从已验证来源恢复证据或重新构建。

桌面版同时提供普通会话和 [Muse Bot](../../third_party/plugins/README.zh.md#muse-bot)，两者默认都使用 `short-drama-v2`。独立云端构建使用自己的插件顺序。

桌面端从列表中移除旧版 `muse-bot` 组合包，停用它的激活配置项。内置的 `ds-bot` 继续使用原主目录。迁移会保留 Bot 依赖、数据和会话文件。改写清单或旧 Bot 配置前，桌面端会在 profile 目录内的原文件旁逐字节保存私有副本。两种备份分别为 `package.json.<UTCstamp>-<UUID>.bak` 和 `cordis.patch.yml.bot-retired-<UUID>.bak`。如果没有看到 Bot 侧栏，请检查 profile 或主目录的补丁是否停用了 `bot`。

共享 [Web 插件管理器](../../packages/client/ui-plugin-manager/README.zh.md)负责包操作和清单。Muse 产品隐藏插件管理导航，不再挂载独立原生插件窗口或第二套包写入器。

除极简模式外，各预设提供 `hongguo_search`、`hongguo_detail`、`hongguo_rankings` 和 `hongguo_collections`，无需登录、key 或初始配置。工具检索红果公开数据，分别保留收藏、点赞、热度、来源链接及未完整覆盖的情况。搜索覆盖首屏窗口，榜单覆盖所选公开榜单；工具不下载视频。源码构建器保留恢复的原发行包，在各预设自己的工具作用域启用 provider 前核对源码清单。

Desktop 产品补丁停用 `feishu-channel` 和 `feishu`，因此原生 IM 提供方和飞书设置页不挂载。已保存的机器人、凭据和聊天绑定保留在磁盘上。Muse 账号仍可使用独立的远程访问提供方。使用原生 IM 的 profile 可查阅 [IM 迁移指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-im-channel/guide.zh.md)，了解凭据导入、工作区绑定和已有文件的处理方式。启用 DS Bot 后，可在**设置 → IM** 管理它的连接。重新连接已有账号的步骤见 [IM 机器人说明](../../docs/upgrade-guide/v0.2.2-rc.2/muse-im-robot-off/guide.zh.md)。

桥接的独立 `./remote` provider 为 Muse 账号访问提供私有出站桌面连接。账号认证与设备绑定选择该账号自己的 Host；本地 HTTP 转发与原生 `/api/remote.mux` WebSocket 帧保留应用既有路由。审核后的产物不启动局域网代理、公共 Cloudflare 隧道或上游独立服务端。复用模块与已测传输行为见[源码与兼容性审核](../../third_party/plugins/README.zh.md)。

产品加载随包短剧与 Muse 技能、自身 `$DSH_HOME/skills`、显式配置目录，以及当前项目的 `.muse/skills`、`.dsh/skills` 和 `.agents/skills`；共享用户技能源仍默认排除，显式插件技能注册仍然可用。Windows 用户将自定义技能放在 `%USERPROFILE%\.muse\skills\<skill-name>\SKILL.md`；`MUSE_MED_HOME` 可指定其他产品 home。Host 在启动时创建 skills 目录。开发模式使用下文说明的独立 home。短剧、编辑、标准、PTC 和创造模式提供技能工具。短剧技能从 ASAR 解包，Host 向外部 Python 提供真实的 `app.asar.unpacked` 路径。 创造模式专属的组合编写技能也从 ASAR 解包，供该模式的文件系统技能提供方读取。Windows 启动将 `runtime/media/python` 和 `runtime/media/ffmpeg/bin` 放到子进程搜索路径前部。[媒体准备器](scripts/prepare-media-runtime.ts)在发布输出前检查锁定输入、依赖导入、编码、字幕烧录、草稿媒体探测及 Word 读写验证；复用时验证完整文件清单并重跑这些检查。构建机器上的验证不能替代无开发工具机器上的安装验证。安装器附带微软官方 VC++ 前置运行库，检查已装版本并在安装前请求授权；拒绝或失败会阻止成功完成和自动启动。再分发需要发行者具有适用的微软许可，不能仅依据运行库终端许可。

`jianying_draft` 通过受管 Python 调用打包的 pyJianYingDraft 0.3.1，生成一集可编辑草稿，无需 PowerShell。macOS 使用主 Python 运行时及其锁定的 MediaInfo 库；Windows 使用独立的媒体运行时。本机运行时准备会验证 MediaInfo 加载和可编辑草稿保存后的读回。先读取 `tweet-drama-draft-build` 和 `drama_draft_dir`，再传 JSON 请求与已保存的编辑器根目录。工具只保留指定集的素材，拒绝已有草稿名称，保存后读回 JSON 一致才返回路径。编辑器打开和跨版本兼容仍需分别验收；此工具不解密已有工程，也不调用原生导出。

标准、PTC、创造、编辑和短剧模式包含请求时间信息与预设作用域内的提醒工具。启用可选的 Host 定时任务服务后，这些 Agent 可以创建、查看、修改和删除自己会话的提醒；新建及 fork 的子代理不能使用这些工具。极简模式不包含这两项能力。

共享的 Muse 技能 `audio-transcribe`、`transcript-to-novel`、`transcript-to-script`、`novel-to-script`、`trope-adaptation`、`media-link-import` 和 `jubian-snatch` 可由短剧、编辑、标准、PTC 和创造模式通过技能工具加载；极简模式不提供技能加载器。编辑模式在剧本工作流程之外提供标准模式的全部工具，包括剧变剧本池和视频工具。仅有这些工具可用不会自动开始视频制作。`audio_transcribe` 在标准、PTC、创造、编辑和短剧预设中注册，极简模式不提供此工具。语音技能默认使用当前 MUSE 账号进行云端转写：FFmpeg 从获授权的本地媒体提取音轨，工具先将任务收据保存在 `transcript/jobs/`，完成后把带时间戳的 TXT、JSON 和 SRT 写入 `transcript/raw/`。独立离线 ASR 需要明确授权，并单独准备 Python 环境和模型。转写改编项目将来源链接及获授权复制或下载的媒体放在 `source/`，校订转写放在 `transcript/reviewed/`（剧本正文不显示来源时间码，原始转写与 QA 记录保留时间码供校对），来源和改编大纲放在 `outline/`，版本化产物放在 `draft/`、`final/`、`qa/`；已有资源库只读引用。`media-link-import` 将获授权、无需登录的公开 HTTPS 音视频直链经体积、时长和文件头检查后保存到 `source/media/`，同时保存来源授权记录；记录仍为 pending 时须先复核再转写。每次 TLS 连接都固定到已验证的公网 IP，项目路径中已有的符号链接或 junction 会被拒绝；其他进程主动并发替换目录不在保证范围内。它不解析抖音或微信分享页、不使用登录态，也不解密媒体流，这类页面使用对应的共享平台技能获取原件。Windows 随包提供媒体 Python；其他系统需可用的 Python 3.12+，macOS 安装包的该流程尚未实测。抢本技能检查可领剧本池，只对用户授权的单本或指定时段内的目标发起认领。编辑模式在写正文前提示阅读本次校订的来源剧本；这项阅读不作为阻止开写的检查。

[FFmpeg 源码构建流程](scripts/ffmpeg-source-build/README.zh.md)为离线发行生成二进制与对应源码配对。两个 CI job 均须通过后才能替换开发验证用的 FFmpeg 输入，对应源码归档必须与桌面版本一同发布；提交构建不等于产物通过验收。

签名资源中的 `resources/app.asar/dsh/desktop-runtime.json` 绑定内置 DSH 版本、内置 Node 版本、平台、架构、共享包版本和最终文件清单。启动读取元数据，并检查共享包记录。发布 schema、内置 DSH 版本、目标兼容性和文件完整性在打包时验证。只有出现打包校验与实际 Host 诊断无法充分解释的具体安装故障，才重新引入启动时的发布信息比较。首次启动不会把核心包复制到 profile 存储或通过 pnpm 安装核心包。

1. 主窗口在 profile 准备或 Host 启动前显示本地加载页。新的保留 profile 写入经审核的 Muse bundle 列表，其他文件保持原样。
2. 启动时验证内置运行时，只迁移已识别的产品 bundle 列表。每次修改 manifest 都会在原目录单独备份。停用旧版 `muse-bot` 配置项前，Desktop 会将 profile 补丁原样备份为私有副本。Bot 依赖、插件数据和会话日志完整保留。
3. Desktop 清理过时的共享包链接投影。Host 通过共享 app-boot 和 plugin-manager 准备并验证已安装依赖、执行已批准的包操作并报告失败。失败的操作保留文件供修复；Desktop 不另设包事务或自动回滚。

[Web 插件 UI](../../packages/client/ui-plugin-manager/README.zh.md)负责管理界面。Desktop profile 初始化和恢复保留已安装插件文件。

主窗口创建、主文档加载、preload、渲染器、Web 初始化或 Host 的致命故障，每个应用进程只打开一次原生恢复弹窗。它显示首个错误的有界末尾内容，注明截断，并提供退出、重启、停用第三方插件后重启，以及报告存在时的显示崩溃报告。启动失败保留加载页，运行中失败保留当前页面。预期关闭、取消导航和普通请求失败不触发恢复。包操作错误留在共享 Web 管理器。包含 `listen EADDRINUSE` 的监听失败改为提示退出其他 Muse 实例，只提供退出和重启。

原生弹窗详情最多包含 1,200 个 UTF-16 代码单元和八行诊断，若已写入下述崩溃报告则附上其路径。Host 错误诊断仅保留 stderr 输出的最后 64 Ki 个字符。更早的输出会被丢弃，避免长期运行的 Host 使壳的诊断缓冲区无限增长。

首个致命弹窗打开前，Electron 会向平台日志目录（`app.getPath('logs')`）写入一份崩溃报告，最多等待写入一秒；写入缓慢或失败时弹窗不带路径。文件 `crash-<UTC 时间>-<source>.log` 记录来源（`host` 为 Host 退出、`web-boot` 为渲染进程启动失败、`renderer` 为渲染进程或文档失败、`main` 为壳自身错误）、后端是否已就绪、应用与运行时版本、包含可枚举属性与 cause 链的错误（截至 256 KiB）、Host 在退出前通过 IPC 报告启动失败时自己的 inspect 错误（最多 64 KiB），以及主窗口最近的 error 级 console 输出（最多 64 KiB）。因此 Host 退出报告包含保留的 stderr 尾部，其中可能含有插件输出。关闭过程中的致命失败只写报告、不弹窗。平台支持时文件仅所有者可读；启动时保留最新十份报告并删除更早的，不触碰目录中的其他文件。

恢复操作等待 Host 关闭后才修改插件启用状态。原生恢复操作在 profile 事务锁内调用共享 app-boot 恢复函数。它禁用第三方 bundle，并将 profile 的 `cordis.patch.yml` 重命名为 `cordis.patch.yml.bak-<timestamp>`（重名时追加序号），无需解析；下次启动创建空 patch。已安装包和已有备份保留。home 级 patch 不变。Electron 控制台记录备份路径（或原文件不存在）以及 home 级 patch 未修改。profile 数据无效、重命名失败或写入失败会作为恢复操作错误报告；已完成的修改保留，Desktop 不会假装恢复成功后重启。Desktop 不提供 profile 重置操作或应急 HTML 文档。

### Host 环境

macOS 和 Linux 从图形界面启动的程序只继承会话管理器提供的环境，不包含 shell 启动文件导出的变量。第一个 Host 启动之前，Desktop 以 `<shell> -ilc` 运行一次账户的登录 shell（取自用户数据库，不看 `$SHELL`），读取定界符之间的 `env -0` 输出，使 `~/.zprofile` 和 `~/.zshrc`（或该 shell 的对应文件）对 Host、agent shell、终端和 profile 配置生效。读取与 profile 准备并行进行。读取进程没有终端输入，并设置 `DISABLE_AUTO_UPDATE=true`、`ZSH_TMUX_AUTOSTARTED=true` 和 `ZSH_TMUX_AUTOSTART=false`，避免 oh-my-zsh 和 tmux 插件阻塞。shell 的值覆盖继承的值，但 `PWD`、`OLDPWD`、`SHLVL`、`_`、上述读取变量以及启动方自有的 `MUSE_HOME`、`DSH_*` 和 `ELECTRON_*` 除外；Desktop 在读取之前已按 `DSH_HOME` 等变量解析路径，因此 Host 保持相同的值。读取在结束定界符出现时完成，因此启动文件启动的后台进程可以继续运行，其输出被丢弃。候选 shell 无法启动、以非零状态退出、没有输出定界内容或超过 `DSH_DESKTOP_LOGIN_SHELL_TIMEOUT_MS`（1000 到 2147483647 的整数毫秒，默认 `10000`；超时会结束其进程组）时，Desktop 记录一条警告，并依次尝试 `/bin/zsh`、`/bin/bash` 和 `/bin/sh`；全部失败时 Host 使用继承的环境。读取命令使用 POSIX 语法，因此 csh、tcsh 或 nushell 等账户 shell 会失败，Host 改为获得第一个系统 shell 的启动文件所设置的环境。读取期间退出 Desktop 会结束正在运行的读取进程组。每个应用进程只读取一次，因此修改 shell 启动文件后需要退出并重新打开 Desktop。Windows 从图形界面启动的程序已经从注册表继承用户和系统环境变量，因此 Windows 跳过这一步。

<a id="develop"></a>

## 开发

Muse Dev 使用 `https://dev.muse.aigc-pipeline.cn` 作为账号网关，不受继承的网关、测试源站变量或登录 shell 值影响。LaunchServices 冷启动使用同一网关。隔离测试直接向测试 Host 注入回环源站；普通开发启动器不接受回环地址。打包的 Muse 保留原有网关选择方式。

开发环境应用菜单提供“刷新页面”（macOS 为 Cmd+R，其他平台为 Ctrl+R）和“重启应用与 Host”。重启会等待 Host 关闭，再重新启动 Electron 和新的 Host；这两项操作都不会重新构建源码。

`dev:desktop` 会构建当前 Host、客户端 bundle、Web 前端和 Electron 壳，通过源码构建器构建七个保留的社区插件和七个自有插件，再将其已校验 tarball、冻结的运行依赖及已构建的 CLI 包和私有 Desktop Host 包连同其 workspace 依赖投影为一次性桌面 npm 项目，然后直接启动 Electron；这条路径不下载安装包内的 Node.js，也不从 npm 解析 dsh：

```sh
pnpm run dev:desktop
```

社区插件之间的依赖必须匹配同批已校验 tarball 的版本。所有归档和依赖版本均在替换一次性项目之前检查。

开发 Harness 状态默认写入 `apps/desktop/.desktop-build/development/home`，一次性 npm 项目位于 `apps/desktop/.desktop-build/development/project`，Electron 浏览器数据则位于 `apps/desktop/.desktop-build/development/electron-user-data`。使用 `DSH_DESKTOP_DEV_HOME` 或 `DSH_DESKTOP_DEV_USER_DATA_DIR` 选择独立的开发目录；继承的 `MUSE_HOME`、`DSH_HOME` 和 `DSH_DESKTOP_USER_DATA_DIR` 不再选择这些位置。启动器和未打包主进程拒绝与已安装 Muse 数据重叠的目录，包括软链接别名。macOS 启动的 `Muse Dev.app` 使用隔离的 bundle 标识，并在应用元数据中记录 Muse 产品版本。Renderer DevTools 默认自动打开，Main、Renderer 和 dsh Host 调试端口依次为 9229、9222 和 9230。`DSH_DESKTOP_MAIN_INSPECT_PORT`、`DSH_DESKTOP_RENDERER_DEBUG_PORT` 与 `DSH_DESKTOP_HOST_INSPECT_PORT` 可以替换这些端口，`DSH_DESKTOP_OPEN_DEVTOOLS=0` 则保持 Renderer 调试窗口关闭。

与另一个 Muse 实例并行测试时，使用 `DSH_DESKTOP_DEV_REGISTER_PROTOCOL=0 pnpm run start:desktop`。它禁止开发实例注册系统 `dsh://` 协议，并从生成的 macOS 开发应用中移除该 scheme；持久化启动脚本在冷启动时保留这一选择。该变量仅接受 `0` 或 `1`，默认为 `1`。打包应用忽略此变量，继续按原有方式注册协议。

`DSH_DESKTOP_USER_PATCH_FILE` 显式选择一个已有普通文件，在开发 profile 重建后、Electron 启动前复制为其中的 `cordis.patch.yml`。启动器按字节复制，不过滤或记录内容，也不修改源文件；所选 patch 需兼容当前 bundle。POSIX 上项目目录权限为 `0700`，复制后的 patch 为 `0600`。源文件链接、项目目录链接以及非普通文件的目标均被拒绝。

`DSH_DESKTOP_PRIMARY_RUNTIME_DIR` 可以为本地开发选择已准备的 primary runtime。启动器会将其解析为绝对路径，检查平台和架构，并在启动前执行现有运行时自检。无效路径直接失败，不下载替代环境。该运行时必须保留匹配的相邻资源目录；未设置覆盖时，开发启动仍准备完整的锁定运行环境。

显式构建完成后，`start:desktop` 会重新生成一次性项目，并跳过构建直接启动已有产物：

```sh
pnpm run start:desktop
```

桌面包准备过程按安装包目标的操作系统和架构筛选可选原生包。Windows 的包集合不包含 macOS Computer Use tarball，即使输入包是在 macOS 上打包的。

Web 侧的对应命令是 `pnpm run dev:web` 与 `pnpm run start:web`，见[开发指南](../../docs/development.zh.md)。Workspace 开发使用 Electron RunAsNode 运行当前 CLI 与私有 Desktop Host 包，插件管理和恢复使用一次性开发项目；打包应用使用 `$DSH_HOME/profiles/desktop`。Host 在开发与打包构建中都使用 runtime 模块解析，不创建官方包的 fallback 链接；开发者安装的包（包括链接）保留原生优先级。需要验证 Electron RunAsNode、内置 pnpm、内置 dsh 资源、插件安装和修复时，应运行未封装安装器的应用目录。

[原生输入与渲染进程键盘测试](tests/keyboard.spec.ts)直接纳入仓库 Client 类型检查。它只导入不依赖 Cordis 的 Desktop 输入、持久化、IPC、浏览器 guest 和蒙层模块。共享的插件清单、目录和后端状态类型声明于 [ipc-types.ts](src/ipc-types.ts)，因此 IPC 消费者无需导入 Host 实现。

安装工作区依赖不会自动运行锁定版本 Electron 提供的独立二进制安装程序。直接运行 [Windows 控制台信号测试](tests/windows-cli-signals.spec.ts)前，在仓库根目录执行 `pnpm --filter @deepseek-ai/dsh-desktop exec install-electron`，准备锁定版本的 Electron 二进制。通过代理下载时，为该安装进程启用 `ELECTRON_GET_USE_PROXY=1`。Windows 覆盖率检查要求安装成功后，才启动带覆盖率插桩的单元测试集。

### 启动引导

Muse 在 Host 就绪后打开工作区。空白首启时，Web 客户端先提供 MUSE 账号登录，再检查是否有可用的模型提供方。登录成功后加载网关的共享模型目录，并授权模型调用、知识库和云端语音服务，无需填写供应商 API Key。服务器部署时准备[指定的官方 DeepSeek 和云映模型目录](../../services/muse-accounts/README.zh.md)，统一供应商密钥由服务器保管。桌面端显示账号供应的全部模型，不设置产品模型前缀过滤；自定义提供方和 Codex 仍可使用。Bot 工作区保留普通会话的默认预设。选择“稍后登录”或“稍后配置”后，仍可从侧栏进入对应设置。没有可用模型时，提示弹窗可直接打开模型设置；已有可用凭据则自动完成检查。

冷启动时，独立的 `dsh-app://shell/boot.html` 视图播放 [Muse Bot 启动动画](renderer/boot.js)。七个 Bot 代表从改编到交付的七个制作阶段。每完成一个启动步骤，对应的 Bot 就会亮起。Muse 小蜘蛛悬在第一个未完成的步骤上方。若该步骤持续八秒没有变化，启动页会显示等待提示。

工作区打开后，[预加载脚本](src/preload-boot-tile.ts)找到主 Bot 的头像位置，小蜘蛛随即飞向头像。若用户已停用 Bot，小蜘蛛可落到普通会话首页的问候图案上。没有可见落点或系统开启了“减少动态效果”时，启动页原地淡出。若启动失败或显示欢迎窗口，启动页会关闭。

侧栏主账号入口打开 MUSE 账号设置。Muse 不显示 DeepSeek Platform 的账号与余额入口、旧插画首启弹窗或原生 DeepSeek 凭据欢迎窗。DeepSeek 退出登录或会话失效不会隐藏工作区。原生 DeepSeek 的预置模型目录默认为空。用户仍可在模型设置中添加自己的原生 DeepSeek 模型和 API Key 引用；这些模型配置会持久保存并在重启后恢复。

主界面使用已保存的 `locale.preference`，否则取系统首个支持的语言，最后回退到英语；在设置中切换语言会更新桌面壳文案和菜单。`dsh://open` 仅将应用窗口置前，不传递凭据。

<a id="package"></a>

## 打包

<a id="release-versions"></a>

### 发布版本

每次 Desktop 打包前，第一步都要与当前用户确认完整版本号。检查所选部署环境、Muse 产品版本、内置 DSH 版本、保留的发布记录和已发布对象，再提出准确版本供用户确认。用户确认前不得启动打包；仅选择部署环境不代表用户已认可版本号。

从 `muse-product.json` 读取产品基础版本，单独记录内置 DSH 版本。production Desktop 使用产品的精确版本，包括其中的 `alpha`、`beta` 或 `rc` 标识。test 发布保留完整的预发布基础版本并追加 `.YYYYMMDD.index`；稳定基础版本则追加 `-test.YYYYMMDD.index`。上传校验要求完成记录中的产品构建和内置 DSH 版本都与当前来源相符。

| Muse 产品基础版本 | production Desktop | test Desktop 示例 |
|---|---|---|
| `1.0.0-alpha.1` | `1.0.0-alpha.1` | `1.0.0-alpha.1.20260930.1` |
| `1.0.0` | `1.0.0` | `1.0.0.20260930.1` |
| `1.0.0-rc.1` | `1.0.0-rc.1` | `1.0.0-rc.1.20260930.1` |
| `1.0.0` | `1.0.0` | `1.0.0-test.20260930.1` |

日期使用实际创建时的 Asia/Shanghai 日期。每个基础版本、每天的序号从 1 开始，检查保留的发布记录与已发布对象后递增；绝不复用已发布版本。test 分发不发布对应的无后缀基础版本。

把确认后的版本通过 `--build-version` 传给打包命令，该值同时决定产物文件名、更新 feed 与上传校验。`muse-product.json` 保留产品基础版本，包清单保留 DSH 版本：

```sh
pnpm --dir apps/desktop run package:win:x64 --build-version 1.0.0.20260930.1
```

`--build-version auto` 会给出当天的下一个序号：读取目标 bucket 中已发布的对象，未配置 bucket 或列举未能在期限内完成时回退到本目标的本地输出目录。上传前请确认它打印的版本号；run script 会自行透传 `--`，打包入口两种写法都接受。

production 发布使用产品版本本身，不传 `--build-version`。其上传成功后会把打包所用 commit 打成 `desktop-v<版本>` 标签；来自有改动工作区的构建不打标签，打标签失败也只打印手工命令，不会让已完成的上传变成失败。test 与本地构建有意不留标签，而所有产物的清单都记录 `dshBuildCommit` 与 `dshBuildDirty`，直接分发的构建同样可溯源。

打包后的 `app-update.yml` 记录产品版本派生的通道：Muse `1.0.0` 使用 `latest.yml`，beta 版本使用 `beta.yml`。COS 上传元数据使用相同文件名，macOS 增加 `-mac`。正式版 `1.0.0` 高于 `1.0.0-beta.1` 和所有先前的 `0.1.7-rc.8` 构建。客户端保持自动降级关闭，只接受更高的元数据版本。纠正为较低版本时需要手动安装。

Muse 安装包将 TOS 首选源和 GitHub 备用源封装在 `muse-update-sources.json` 中。检查更新优先访问北京公开存储桶 `https://muse.tos-cn-beijing.volces.com/releases/feeds/<target>/`。更新目录或下载不可用时可以切换到 GitHub；只有已确认的版本、载荷大小和 SHA-512 都一致，下载才会继续。用户重试时重新从首选源开始，并重新验证已确认的载荷身份；首选源不可用时可以使用身份一致的备用源。要下载版本、大小或 SHA-512 不同的载荷，必须重新检查并确认；下载完成的元数据也必须匹配，才会允许安装。重新检查更新失败时会清除先前的目标。校验、磁盘和安装准备错误仍然报告失败。正式版本通过 GitHub 的正式 Latest 发布查找更新；预发布版本保留由自身版本选择的发现通道。辅助运行时发布必须排除在 Latest 之外。Muse 正式发布 Apple Silicon Mac 和 Windows x64 安装包，两个源使用相同的载荷元数据。没有该来源记录的旧包继续使用其已封装的 feed。

未签名 CI 允许不使用发布者凭据的 ad-hoc 封装，在打包检查后将安装器、更新载荷、blockmap 和通道文件记录在 `unsigned-build.json` 中。未签名构建在目标独立的 `unsigned-artifacts/` 目录中保留发布文件名，使记录、原生验收和发布计划选择同一组精确文件。手动触发接受 `target=win-x64`、`mac-arm64` 或 `all`；拉取请求保留双平台检查。[`publish-muse-tos.mjs`](scripts/publish-muse-tos.mjs) 要求真实产品版本、完整源码提交和已完成目标目录。不写 `--targets` 时要求双平台；`--targets win-x64` 只发布 Windows 二进制与更新 feed，Mac feed 保持不变。`--dry-run` 仅核对记录和本地哈希，不上传；公开下载字节通过核验后才更新通道。正式版本还会在每个平台的更新清单之后写入 `download.json`：公开下载页提供的安装包（Mac 用 DMG，Windows 用 EXE），连同版本、大小和 SHA-256。[`publish-muse-download-manifest.mjs`](scripts/publish-muse-download-manifest.mjs) 给这份文件出现之前发布的版本补写：下载当前清单指向的安装包，用清单里的 SHA-512 核对，只在还没有这份文件时写入（`--replace` 覆盖，`--dry-run` 不上传）。拉取请求运行的安装包产物保留 1 天，Windows 安装界面证据保留 3 天；手动触发的运行两者均保留 7 天，因此需在一周内下载用于 TOS 发布的候选版本。

Windows CI 为构建工具选择 Node 26.13.0，并要求 Undici 8.6 或更新版本，以避开 [HTTP 解析器暂停时崩溃](https://github.com/nodejs/undici/issues/5360)；目标运行时按各自的发布锁准备。CI 仅对锁定的私有仓库下载使用鉴权，并将 Windows FFmpeg 放入媒体准备缓存；正常准备流程仍校验大小和 SHA-256。 安装验收通过 `--previous-release-cache` 使用鉴权预热的基线缓存，仍须匹配原安装包与清单的哈希。Windows 手动构建可设置 `export_candidate_to_tos`，绕过 Actions 产物存储。限定对象、有效两小时的 `MUSE_CI_TOS_CANDIDATE_UPLOAD` Secret 仅提供两个 PUT URL 和 AES-256-GCM 密钥。导出器排除图片，拒绝含已知环境秘密、上传凭据或常见密钥格式的文本证据，然后加密精确候选与验收文本；不写更新 feed，日志不含 URL 或密钥。构建前会检查网络连通性。每次 PUT 使用上传凭据剩余有效期；待传元数据先于密文写入，因此仅有元数据不代表传输完成。发布者须独立审阅、核验完整解密构建，再正式推广。

候选下载验收使用当前更新器，分别注入已安装版本 1.2.2、1.2.5 和 1.2.6 的身份，不执行这些旧版本的更新器二进制。旧客户端若卡在任务检查阶段，仍需正常退出 Muse 后直接安装已校验的最新安装包；发布新 feed 无法修复安装前正在执行的旧代码。

打包、上传以及手动 macOS 签名检查使用 `apps/desktop/.env.windows` 或 `.env.macos`，由目标平台选择。复制对应的 [Windows 模板](.env.windows.example) 或 [macOS 模板](.env.macos.example)，填写本机配置；Git 忽略这两个本地文件，安装产物也不包含它们。发布字段只从目标文件读取，不回退到系统或 shell 中的同名变量；`PATH`、代理和构建工具环境仍保留。发布版本是命令参数而非发布字段，上传从打包写下的完成记录中读取它。文件使用 UTF-8，支持 BOM；相对证书、SignTool、Apple API Key 和钥匙串路径以 `apps/desktop` 为基准，变量值不做 shell 展开，包含 `#` 或空格的密码需要引号。CI 同样在运行前生成目标文件。

每条打包命令在构建与下载前检查应用 ID、更新地址和该模式需要的签名配置，随后探测本次运行要用的外部工具：归档读取工具，以及 Windows 目标的安装器编译器。macOS 检查身份、Team ID、一套完整公证凭据、`CSC_LINK` 指定的可读本地 p12 文件、显式配置的 `CSC_KEY_PASSWORD`，以及引用的 API Key 和钥匙串文件；Windows 检查公开代码签名证书、SignTool 文件、容器名称和 PIN 格式。仅准备 Windows 资源或显式未签名打包不要求签名凭据。配置检查不验证 PIN 是否正确、Token 是否登录、钥匙串是否解锁或 Apple 是否接受凭据；实际签名与公证负责这些检查。`--build-version auto` 会访问目标 bucket，`--check` 下同样如此。单独运行相同检查：

```sh
pnpm --dir apps/desktop run check:package
```

无需提前执行 `prepare:desktop`：

```sh
pnpm run package:desktop
```

发布自动化使用固定目标命令，确保运行时准备、dsh 准备与 electron-builder 接收相同的平台和架构：

```sh
pnpm run package:desktop:mac:arm64
pnpm run package:desktop:mac:x64
pnpm run package:desktop:win:x64
```

macOS arm64 命令要求 Apple Silicon。macOS x64 命令可以在 Intel macOS 或带 Rosetta 的 Apple Silicon 上运行。Windows x64 命令要求 Windows x64。Linux 不是受支持的 Desktop 发布目标。

每个目标都在 `apps/desktop/.desktop-build/targets/<target>/` 下持有自己的打包输入、已准备运行时、包集合、dsh 依赖树、pnpm 准备状态、未打包应用、更新元数据和最终产物。Electron 归档缓存继续由 `.desktop-build/downloads` 共享，因为每个归档文件名都包含版本、平台和架构，并且在解包前经过验证。目标构建绝不读取其他目标的可变准备状态。

Mac unsigned CI 从 Muse v1.2.0 已发布、经大小和 SHA-256 锁定的源码归档[预热媒体原始源码](scripts/prewarm_macos_media_sources.py)。它按当前媒体与字幕锁逐一验证原件，填充两个 FFmpeg 缓存位置，并拒绝不安全的归档成员或被修改的现有缓存。它不导入旧构建配方或可执行文件；正常打包继续执行当前准备流程和 smoke 检查。[工作流](../../.github/workflows/muse-desktop.yml)在获取资源前测试此程序，并随打包诊断保留源码缓存收据。

### 失败后从断点续跑

打包读取工作树，所以打出的字节必须能归因到某一个提交。`pnpm --dir apps/desktop exec tsx scripts/package-target.ts --list-steps` 会打印流水线的十三个步骤（S1–S13）以及每一步产出哪些路径；一次运行在 `git status --porcelain` 除 `.pi-glla/` 之外不为空时拒绝启动，在每一步之前重新读取 HEAD 并在其变化时停下，还会打印它复用的每个产物及其时间与 SHA-256 摘要。

被复用产物若早于 HEAD 的提交时间，会被拒绝而不是仅警告：在提交之前写出的 tarball 不可能包含该提交的修复，而把它打进安装包曾经发出过一个承诺了改动却并未携带该改动的安装器。拒绝信息会点名该产物、它的写入时间和提交时间。

失败可以从出错的那一步续跑，不必从 S1 重建。失败步骤的消息会点名该步骤，`--from <S#>` 从该步跑到结尾并复用更早步骤的产物，`--only <S#>` 只跑单独一步。续跑要求被跳过步骤的每个产物都存在且晚于 HEAD 的提交时间，因此无法证明这一点的运行会在开始前停下：

```sh
pnpm run package:desktop:win:x64:unsigned -- --from S7
pnpm run package:desktop:win:x64:unsigned -- --only S12
```

`release:pack` 步骤只重打发生变化的部分。发布和 Desktop 包集合读取器使用维护中的 Node tar 解析器验证完整 npm 归档，包括 UTF-8 PAX 文件名，并要求唯一的普通文件 `package/package.json`；损坏、重复或不安全的成员会直接失败，不依赖主机 tar 的语言环境。每个成员的 tarball 都记录在它旁边的 `release-pack-<family>.json` 中，其中含有对 `pnpm pack` 读取的文件、包管理器，以及它依赖的每个同族包输入摘要一起算出的内容摘要，因此由新内容打出的依赖会使其消费方失效，即使消费方自己的文件没有移动。判定读取的是字节而不是时间戳；记录中的输入未覆盖其打包载荷的成员每次运行都会重打，而不会被复用。

### 运行时文件筛选

私有生产安装项目以内容寻址文件名携带仓库已审阅的依赖补丁，补丁变化会使锁文件配置失效。此生产子集允许构建期补丁未被使用。复制运行时模块前，打包流程要求实际 PI-AI completion 实现与工作区已审阅的补丁依赖逐字节一致；缺少 Token 用量保护时停止打包。记录最终 unsigned build 时，再次比较 ASAR 内实际模块的字节。

Desktop 在本地打包工作区包，并通过目标捆绑的 Node 和 pnpm 安装外部依赖。[Desktop 文件策略](scripts/runtime-file-policy.ts)随后在签名和完整性封装前过滤不可变的 `resources/app.asar/dsh/node_modules` 副本。它排除 `.gitkeep` 空目录标记、TypeScript 声明、已识别的 JavaScript/CSS/TypeScript source map、TypeScript 构建缓存、Domino 测试目录、选定的原生编译器输出和其他平台的 node-pty 预构建文件。它保留运行时 JavaScript、原生模块及其 DLL/EXE 辅助文件、WASM、未知资源、许可证和 notices。依赖清单在完整性封装前经过 electron-builder 的元数据清理，确保归档保持已记录的字节。该策略不修改 npm tarball、捆绑的包管理器或用户安装的插件文件。

[Office 转换提供方](../../packages/document/office-kit/README.zh.md)携带目标已声明的原生引擎；kit 未声明匹配原生目标时携带 WASM 引擎。准备阶段在打包前拒绝缺少目标引擎的情况。完整 Office 依赖（CLI、JavaScript 库和选定引擎的可执行文件、数据、许可证及 notices）解包到 `resources/app.asar.unpacked/dsh/node_modules/` 下。Desktop Host 将引擎清单解析到这些物理目录，并向加载的技能提供独立 Node 和解包后 CLI 的绝对路径。Node 位于 `resources/runtime/primary-runtime/dependencies/node/bin/`；CLI 位于解包后的 `@deepseek-ai/libreoffice-kit/lib/cli.js`。macOS 上的原生辅助程序获得 [LibreOffice UNO 桥](https://github.com/LibreOffice/core/blob/master/sysui/desktop/macosx/hardened_runtime.xcent.in)所需的 JIT entitlement。

[Host 冒烟检查](scripts/smoke-runtime.ts) 在隔离 home 中启动，等待 credentials Service 就绪但不提供凭据，并先挂载完整产品预设再转换输入，因此同时检查该预设的工具和随包技能。检查会对每个预设挂载和释放两次，包括隐藏且仅供恢复的 `bot-coordinator`。它会核对该预设的通用工具，并确认各预设的普通会话都没有 Bot 团队工具。账号和知识库工具保留完整授权定义，初始时延迟加载；记录到会话中的 `tool_context` 加载与收起调用会核对模型可见定义的原始描述，并还原初始工具集，不请求模型或账号 API。检查将产品 home 与带仓库标记的工作区分开，验证三类项目技能源及其优先级，并拒绝发现共享用户技能源。创作预设转发自定义和项目技能，同时排除未审核的运行时贡献。它要求统一的短剧编导身份、Word 交付指导及本地记忆工具，并检查已退役的编辑模式别名解析到短剧模式。启用的专业技能和镜头脚本技能必须能通过作用域内 registry 从打包路径读取非空正文；对白精修与分集设计还必须随包携带对应方法文档。已退役的 Host 技能保持停用。准备阶段必须读到 Agent 释放后的完成记录，不能仅凭 Host 就绪判定成功；启动 60 秒后仍未就绪即失败。运行时根清单提供预设发现所用的完整 CLI、Desktop Host 和源码插件依赖图。失败报告在 inspect 生成的 cause 详情之外保留原始完整栈，避免共享栈帧被折叠。

打包应用运行编译后的 JavaScript 和预生成的 Typert 元数据，不编译 TypeScript 插件。打包要求包含转写技能、五类默认写作技能（剧本精修、小说转剧本、对白打磨、分集设计和剧本格式）与独立 Word 导出辅助程序；其他已退役的 Host 技能仍被排除。源码级调试导航和编辑器声明仍可从开发包中获取。[复制规则测试](tests/runtime-file-policy.spec.ts)覆盖排除项和保留资源；[产物 smoke](tests/fixtures/runtime-payload-smoke.mjs) 在 Host smoke 和最终清单验证之前，使用内置 Node 执行。产物 smoke 解析搜索工具使用的 ripgrep 可执行文件，并验证文本搜索和文件枚举。本地红果检查加载内置开源引擎，并核对 FFmpeg 与 FFprobe 版本，不访问视频平台。它等待所有托管子进程退出并删除私有主目录，不访问视频平台。Windows 签名构建在依赖签名后运行这些检查；其他构建在 `prepare:dsh` 中运行。 经过验证的包集合选中 Codex provider 时，[Codex 检查](scripts/verify-codex-runtime.ts)要求源码固定的 provider、CLI 及声明的目标平台包全部位于产物内部，再使用内置 Node 在隔离主目录中执行 `--version`。已选中 provider 的可选下载缺失或可执行文件版本不符都会使准备失败。不含 Codex 的包集合不要求其源码清单或运行时。冻结的生产安装阶段为 pnpm 的完整 tarball 响应体设置有界的 30 分钟 `fetch-timeout`。锁文件元数据解析保留 pnpm 的默认截止时间和重试。构建者可将 `DSH_DESKTOP_FETCH_TIMEOUT_MS` 设为不超过 2,147,483,647 的正整数毫秒数；其他继承的 npm 配置仍被排除。[Host smoke](scripts/smoke-runtime.ts) 使用捆绑的 Python 创建 DOCX、XLSX 和 PPTX 输入，通过真实 Office 提供方逐一转换并检查 PDF 输出。每个组装后的应用（包括目录包和 Windows 未签名构建）都会针对 ASAR 重复产物和 Host 检查。归档完整性检查将归档内完整描述符与准备结果比对，并核对归档和解包目录中的文件内容与清单、归档内文件记录的执行标志，以及解包文件的物理权限。转换失败会在写入发布记录前终止打包；macOS DMG/ZIP 构建在公证前执行这些检查。

手动触发还会在一次性原生 runner 中验收本轮真实安装包，以及从按哈希锁定的官方 Muse 1.2.5 安装包进行升级。经验证的发布清单按原生 target 选择构建，并要求原版本、源码身份、安装包大小和 SHA-256 一致。Windows 在同一个私有安装目录运行原始 EXE，并在全新安装和升级用例之间执行真实卸载程序；macOS 将只读 DMG 复制到私有应用路径后替换该副本。两个平台都比对新安装的每个文件、重复运行打包后的 Host smoke，并逐字节核对私有 Muse 与 Electron 数据目录中的会话和设置哨兵文件。独立的[候选更新检查](scripts/muse-candidate-update-acceptance.ts)默认以 1.2.5 为起点，在发布前通过生产更新器下载并验证本轮安装包；Windows 还执行本地更新对话框验收。这些检查不代表旧客户端已经自动重启进入新版界面，也不代表已在界面恢复会话。

[Muse 打包工作流](../../.github/workflows/muse-desktop.yml)接受 `verify_fanqie_live` 和 `fanqie_book_id`（默认 `7654065336026663998`）；直接执行安装验收时，通过 `MUSE_FANQIE_LIVE_REQUIRED=1`、`MUSE_FANQIE_LIVE_BOOK_ID`、`MUSE_FANQIE_LIVE_TITLE` 和 `MUSE_FANQIE_LIVE_AUTHOR` 启用同一检查。此显式启用的测试在原生 Windows 或 macOS 目标上使用已安装的 Python 与番茄引擎，验证书名及作者、当前已发布章节数、严格 UTF-8 TXT 中的书名、逐章收据和 SHA-256；未启用时不请求番茄真实来源。

Windows 发布验收还需在 Desktop 构建后手动运行[目录和替换检查](scripts/smoke-windows.ps1)。将 `$Makensis`、`$SevenZip` 和 `$PluginDir` 分别设为锁定版本构建器的 NSIS 编译器、7-Zip 可执行文件和 x86-unicode NSIS 插件目录；通过 `-FrameLibrary` 传入已准备好的 `window-frame.dll`，即可同时覆盖原生解压路径及其失败报告。从仓库根目录运行以下命令。它验证 目录替换与回滚和两种文件占用替换方式；不属于单元测试通道。

```powershell
pwsh -NoProfile -File apps/desktop/scripts/smoke-windows.ps1 -Makensis $Makensis -SevenZip $SevenZip -PluginDir $PluginDir -FrameLibrary apps/desktop/.desktop-build/targets/win-x64/installer-ui/window-frame.dll
```

Windows 安装器在启动时和选定目标目录后检查应用是否正在运行，通过检查后才将新版本解压到安装目录旁边。通过同卷目录改名替换前，安装器会再次检查。运行中的应用会阻止安装；更新启动允许等待应用退出，最长十秒。注册位置按去掉尾部分隔符的规范化完整路径比较。同路径升级将完整旧目录保留为 `.old-*`，包括工作区和自定义技能；原路径不会自动恢复，备份也不会自动删除。`%LOCALAPPDATA%\Muse-Upgrade-Reports` 中的报告在改名前记录计划路径，并单独记录完成状态。手动升级显示备份位置；自动更新无需确认即可继续，由下次应用窗口显示备份提醒。推广后的失败保留两棵目录，之前的失败尝试恢复旧目录。强制结束安装器或断电可能留下 `.new-*` 或 `.old-*` 目录。注册位置不同或无法识别时，升级会在调用旧卸载器前停止。

解压失败时，安装器会把 7-Zip 的结果和完整错误输出写入更新缓存目录 `%LOCALAPPDATA%\<按包名派生>-updater\installer-logs\extract-failure-<时间戳>.log`（当前为 `@deepseek-aidsh-desktop-updater`），并在弹窗中显示首条错误行和 **复制错误信息** 按钮；静默安装只写入报告。未签名的 Windows 构建（`DSH_DESKTOP_UNSIGNED=1`）将 `muse-med-<版本>-win-x64.exe` 写入该 target 的 `unsigned-artifacts/` 目录而非发布目录，因此未签名构建不会被误当作发布产物。

<a id="upload-updates"></a>

<a id="windows-ev-signing"></a>

<a id="desktop-runtime-preparation"></a>

<a id="runtime-file-selection"></a>

<a id="unsigned-windows-test-installer"></a>

<a id="local-macos-dmg-without-release-signing"></a>

<a id="local-official-bundles-from-a-loopback-registry"></a>

构建与发布操作请使用独立指南。共享 Windows runner 存在已接受的凭据和设备隔离限制；签名或执行分支代码前必须阅读。

- [Desktop 打包](packaging/README.zh.md)：本地与 Actions 构建、版本、部署配置、产物、日志和验收。
- [Windows 签名与 runner 运维](windows-signing/README.zh.md)：机器部署、已接受的隔离风险、签名凭据、Token 失败与缓存维护。
- [Desktop 发布](publishing/README.zh.md)：上传凭据、发布标识、固定下载、更新清单和上传恢复。

<a id="windows-uninstall-rules"></a>

<a id="windows-installer-interface"></a>

所有目标（包括未签名目标）的打包记录使用 Muse GitHub Releases 更新源，因此打包不需要更新域名。`DSH_DESKTOP_AUTO_UPDATE_ENV` 同时选择打包写入的 URL 与后续 COS 上传环境，可取 `test` 或 `production`；缺省为 `test`。测试打包通过 `DOWNLOAD_TEST_ORIGIN` 提供 HTTPS origin；生产使用 `https://download.deepseek.com`。上传通过 `DOWNLOAD_TEST_COS_BUCKET` 或 `DOWNLOAD_PROD_COS_BUCKET` 提供所选 bucket。生产清单位于 `dsh-desk/feeds/<target>/`，安装包位于 `dsh-desk/bin/<target>/`。测试发布必须配置 `DOWNLOAD_TEST_RELEASE_ID`：32 位小写十六进制字符，分别插入路径 `dsh-desk/<release-id>/feeds/<target>/` 和 `dsh-desk/<release-id>/bin/<target>/`。YAML 引用、稳定通道别名和 blockmap 都位于该发布目录内。目标为 `mac-arm64`、`mac-x64` 和 `win-x64`。

Windows 更新确认重启后，独立进程显示可拖动的状态提示，直到安装阶段结束。安装器不等待提示窗；提示窗无法启动或失去响应时，安装和重新启动仍会继续。新版应用窗口出现前仍可能有一段空白。可选的 DPI API 在运行时解析，不可用时采用 96 DPI 布局。

Windows 安装程序使用原生 NSIS 页面，提供亮暗配色、系统阴影、可编辑的安装目录，以及默认勾选立即启动的完成页。安装仅面向当前用户。点击安装或按 Enter 均校验当前路径；路径规范化后仍拒绝磁盘根目录，包括带重复末尾分隔符的写法。新安装位置必须为空，非空位置必须是已登记的安装目录。受影响安装路径中的程序运行时显示系统提示，并保持应用运行；其他目录中的同名应用不阻止安装。静默更新最多等待受影响应用退出十秒，若仍在运行则以退出码 2 结束。

主题在启动时跟随 Windows；可用 `/THEME=light`、`/THEME=dark` 和 `/THEME=auto` 显式选择配色。窗口在品牌控件准备完成后显示。欢迎页首次出现时，安装窗口会一次性移到普通窗口前方；若焦点在其他窗口，任务栏按钮会闪烁提示，但安装窗口不会始终置顶。进度读取锁定版本的 7-Zip 解压器百分比；目录替换、注册和清理仍使用有界估算。加权百分比不代表剩余时间。NSIS 报告成功后，进度条用 600 毫秒补满并短暂显示 100%，再显示完成页；切换目标时长为 750 毫秒。完成页保留窗口位置。点击完成后，安装程序先隐藏窗口，再启动已安装的可执行文件；启动失败会恢复页面以供重试。目录替换和失败恢复遵循[安装检查](packaging/README.zh.md#runtime-file-selection)。首次启动的配置档案准备仍属于独立的 Desktop 操作。

Windows 打包使用 Visual C++ Build Tools 和 Windows SDK 编译 x86 Win32/GDI+ 辅助库；签名构建通过已配置的 Windows 签名器对该库签名。进度页在其生命周期内保留一个不透明像素缓冲，只绘制一次静态图像，并通过 GDI 复制重绘的像素。准备钩子在所有平台上均由 electron-builder 继续负责收集生产依赖。

```sh
node --input-type=module -e "import { randomBytes } from 'node:crypto'; console.log(randomBytes(16).toString('hex'))"
```

通过完整下载链接分发每个测试批次。已安装的测试客户端保留当前批次的清单地址，不会自动发现新 ID。格式校验无法判断随机性，请使用生成器的输出。随机路径降低被猜中的概率，不限制持有链接者访问；撤下批次需要删除其 COS 对象并清除对应 CDN 目录缓存。

在目标 `.env` 中配置更新地址与所选 COS bucket、SecretId、SecretKey，再打包并上传同一个目标：

```sh
pnpm run package:desktop:mac:arm64
pnpm run upload:mac:arm64
```

内测打包在目标 `.env` 中显式设置 `DSH_DESKTOP_AUTO_UPDATE_ENV=test` 和 `DOWNLOAD_TEST_ORIGIN=https://download-test.deepseek.com`；上传使用 `DOWNLOAD_TEST_COS_BUCKET=bj-toc-download-test-1320056602` 及独立测试凭据。两个部署都使用按 Muse 产品版本推导的通道；部署选择不改变该通道。

早期内测包使用 `test` 部署。仅为生产发布显式选择 `production`；更换上传凭据不会改变已有包的目标部署。打包不需要 COS 凭据，禁用 electron-builder 发布，并从子进程环境中剔除 COS 凭据；只有签名和公证成功后才写入完成记录。上传在读取凭据前校验该记录、部署、目标、共享版本、文件名、大小与 SHA-512。安装包与 blockmap 先于 YAML 上传；历史对象保留。每个 release 只发布一个通道文件，即其版本派生出的那个：nightly 版本为 `nightly.yml` 或 `nightly-mac.yml`，稳定版为 `latest.yml` 或 `latest-mac.yml`。发布的 YAML 使用绝对二进制 URL。上传器不设置 Cache-Control，包括 COS SDK 本会添加的空头：缓存策略归部署基础设施所有，feed 不缓存，二进制缓存可单独配置。按目标串行发布，并在发布资格确认前验证公开产物与 feed 内容。

GitHub 备用源使用 `https://github.com/felir7at62co-wq/muse-med` 上的 GitHub Releases。每个已发布 release 都需要语义化版本 tag、安装包、blockmap 和通道 YAML；provider 的 feed 不包含 draft release。`verify:update-feed` 使用真实 provider 校验安装包哈希和元数据资产。COS 上传器记录另一份必需的 GitHub 发布计划，但不会发布 GitHub release。

`muse-product.json` 启用 `legacyRcDiscovery`。已安装的 rc 客户端只选择 rc tag，因此产品版本 `<version>` 的发布包含正式版 `v<version>` 以及仅用于发现的预发布入口 `v<version>-rc.muse-stable`。两者包含完全相同的二进制，以及声明该版本的相同 `rc.yml` 和 `latest.yml` 元数据；macOS 使用相应的 `-mac` 名称。COS 计划包含相同的 feed 别名。真实更新器测试验证发现和版本接受，不下载或安装。线上资产和已有 profile 的安装升级仍须经过发布验收。

macOS 配置使用必填发布环境，不会接受钥匙串中最先发现的证书。空值、格式错误的 Team ID、包含 electron-builder 不支持的 `Developer ID Application:` 前缀的签名身份，以及不完整的公证凭据都会被拒绝。macOS 打包要求已配置的身份及其私钥可用。运行时准备会把该身份、安全时间戳与 hardened runtime 应用到每个内嵌 Mach-O 文件；应用签名完成后，深度严格检查会拒绝其他叶证书 Authority 或 Team ID，验证通过才生成发布产物。macOS 固定目标安装包命令为已签名应用创建独立副本，并发执行两条产物流。一路先公证 App 并钉票，再生成 ZIP 及其更新元数据。另一路把已签名 App 副本封装进签名 DMG，再公证 DMG、钉票并验证；其中的 App 不单独附加票据。只有两路均成功结束，产物才会移入最终目录并写入发布完成记录。仅生成目录的命令同样需要公证凭据，并等待 Apple 公证和 App 钉票完成。[并行公证决策](../../.agents/notes/implemented/process/2026-09-09-parallel-macos-notarization.zh.md)负责副本隔离与容器票据语义。私钥可以来自登录钥匙串或 electron-builder 的标准 `CSC_LINK` 输入；环境中的 `CSC_NAME` 与证书发现顺序都不能选择发布所有者。公证凭据也可以使用 electron-builder 支持的完整 Apple ID 或钥匙串 profile 方式。手动执行 `pnpm --dir apps/desktop run verify:mac-signature -- <path-to-app>` 重复应用检查时，也必须提供两个 macOS 身份变量。

macOS 签名遍历真实文件，不跟随 Framework 的软链接别名。PAK 资源保留全部随附语言，由外层 Framework 或应用签名记录完整性，不逐个签名。[发布策略](../../.agents/notes/implemented/architecture/2026-08-25-electron-desktop-packaging-and-updates.zh.md)负责依赖补丁和验证要求。

macOS 运行时准备将已验证的单架构 Mach-O 签名缓存在 `.desktop-build/targets/<target>/signature-cache`。缓存键包含输入字节与权限、签名探针实际使用的叶证书、签名标识、entitlement 字节、macOS 版本，以及签名工具与策略。复用不取决于 Git 提交：未提交的字节变更会使对应文件失效。每次命中都验证缓存字节、严格签名、证书、标识、entitlements、安全时间戳和 hardened runtime，再替换未被并发修改的输入。通用二进制每次重新签名。运行时完整性与 smoke 检查、App 签名和 Apple 公证仍会执行。缓存要求受信任的本地构建存储。缓存损坏或不安全链接会令构建失败；停止打包后删除对应缓存目录再重试。成功的签名阶段会将完整缓存条目的内容总量裁剪至一 GiB；中断留下的临时条目需手动清理。并发淘汰可能使读取方安全失败。日志记录命中、未命中及未缓存数量。

Mac 打包命令通过 `DESKTOP_PACKAGING_RECORD` 输出 `apps/desktop/.desktop-build/packaging-runs/` 下的唯一目录。读取本地配置后，每次运行保留 `run.json`（发布版本、产品版本、Git 提交、工作区是否有改动、目标及 Node 版本）、`events.jsonl`（带时间戳的阶段、耗时、并行输出归属及代理恢复状态）、脱敏后的子进程 `stdout.log` / `stderr.log`，以及 `result.json`（整体结果、阶段结果和产物目录）。事件还记录打包并发数及各代理是否配置。失败和后续打包不会清除日志；没有自动删除流程。缺少 `result.json` 表示完成状态未经确认。已知凭据值会被遮盖；不记录环境变量全集或 notarytool 认证参数。运行时准备分别记录包暂存、安装、依赖树复制、签名、清单生成、smoke 检查、描述文件校验和清理。嵌套阶段的耗时存在重叠，不能直接相加。

App 和 DMG 公证分别记录 submission ID，以及独立的 `notarytool:upload:*` 和 `notarytool:wait:*` 耗时。上传使用 `submit --no-wait`，包含认证、本地校验、传输和服务端受理，并非纯传输时间。等待从该命令返回后开始，包含轮询及剩余的 Apple 处理时间；Apple 可能在上传提交命令返回前已开始处理。日志保留 Apple 状态与诊断信息，包括拒绝结果；签名检查、接受状态校验和 stapling 仍由 `@electron/notarize` 负责。仅生成目录的打包命令也使用同一条可计时的 App 公证路径。各子进程输出仍实时显示在终端，阶段失败及嵌套错误保留在事件日志中。两个平台均记录父进程打包失败，并在终端显示脱敏诊断，包括代理恢复操作指引。仅检查配置的 `check:package` 命令不创建运行日志。

Mac 打包从 `.env.macos` 读取三个调优字段：

| 设置 | 默认值 | 作用范围 |
|---|---|---|
| `DSH_DESKTOP_MACOS_PACK_CONCURRENCY` | `4` | 第一方与 vendor workspace tarball 的打包 worker 数；必须是正整数。 |
| `DSH_DESKTOP_MACOS_DOWNLOAD_PROXY` | 空 | Electron、运行时资源、pnpm 安装及 builder 下载使用的 HTTP/HTTPS 代理 origin。 |
| `DSH_DESKTOP_MACOS_NOTARIZATION_PROXY` | 空 | 通过临时系统代理设置供 Apple 工具使用的 HTTP 代理 origin。 |

两个代理字段互相独立，拒绝 URL 中的凭证、路径、查询参数和片段。空值沿用继承的网络设置。显式下载代理会替换子进程的代理变量，仅绕过本地主机；它不修改系统设置。Windows 与独立 `release:pack` 保持现有并发默认值。公司代理地址仅写入 Git 忽略的本地文件；具体地址参见内部文档。

Apple 工具使用 macOS 当前活动网络服务的 HTTP/HTTPS 代理。配置公证代理后，打包会检查代理可达性、保存该服务的设置，在两条产物任务期间启用代理，并在两条任务均结束后恢复原设置。对于原本关闭、服务器为空且端口为零的代理，恢复时仅关闭代理；临时服务器和端口可能保留，但不生效。仅生成目录的打包会在签名目录构建完成后的 App 公证期间启用代理。这会临时影响其他应用，并要求修改系统代理的权限；必须先禁用 PAC、自动发现、SOCKS 及需要认证的代理配置。打包和恢复在读取恢复记录或修改代理前获取同一个用户级 POSIX 文件锁；进程退出会释放锁的持有权，锁文件保留。该锁在首次使用时才加载 `@deepseek-ai/node-addon-system/flock`，而不是在脚本启动时加载，因此 `check:package` 和打包入口在未构建 `native/system` 的 checkout 上也能加载；加锁时若宿主 addon 二进制或入口的 JavaScript 缺失，加载器会先运行 `pnpm run build:native-system` 和 `pnpm --dir native/system run build:ts` 再加锁，因此恢复命令在这样的 checkout 上同样可用。这会阻止不同 checkout 的代理事务重叠；其他用户及网络设置工具不得同时修改这些设置。SIGINT/SIGTERM 会等待活动任务结束后恢复。强制终止或恢复失败后，先停止残留公证进程，再运行 `pnpm --dir apps/desktop run restore:mac-proxy`；保存的记录会保留到恢复成功。配置检查仅验证 URL 语法，不修改系统设置或连接代理。

<a id="unsigned-installers"></a>

### 未签名安装包

muse-med 使用自己的更新源，不接入 DSH 的强制更新服务。在 `.env.windows` 设置 `DSH_DESKTOP_MANDATORY_UPDATE_CONFIG=false`，明确省略策略元数据并关闭策略请求；更新检查、下载和安装仍然启用。未作此显式选择时，缺失或无效的策略配置仍会使打包失败。

Windows 安装器支持英语和简体中文，默认使用专属的 `muse-med` 安装目录；不要直接安装到盘根目录。在 Windows x64 上，使用完整的未签名打包命令进行本地安装测试：

```sh
pnpm run package:desktop:win:x64:unsigned
```

该命令要求设置 `DSH_DESKTOP_APP_ID` 并具备常规构建依赖，包括编译原生模块所需的 Python 和 Visual C++ 构建工具。Python 不在 `PATH` 中时，将 `PYTHON` 设置为其可执行文件路径。命令将安装包写入 `.desktop-build/targets/win-x64/unsigned-artifacts/`，记录 GitHub Releases 更新源且不含 publisher name，清除签名凭据，且不生成发布完成记录。它不需要 EV 凭据或更新源地址。签名打包和上传命令仍遵循正式发布要求。

macOS 支持同一个显式 `--unsigned` 标志：`pnpm run package:desktop:mac:arm64 -- --unsigned` 或 `pnpm run package:desktop:mac:x64 -- --unsigned`。使用 UTF-8 的 `.env.macos`，包含 `DSH_DESKTOP_APP_ID=cn.muse.med` 和 `DSH_DESKTOP_MANDATORY_UPDATE_CONFIG=false`。这类构建省略 Developer ID 签名、钥匙串导入和 Apple 公证，但会对完整应用进行 ad-hoc 签名，打包成功前必须通过 `codesign --verify --deep --strict`。DMG/ZIP 及 GitHub 更新元数据写到该目标的 `unsigned-artifacts/`，仍验证组装后的运行时。macOS 打包为签名和未签名构建准备从源码编译且架构匹配的 FFmpeg/ffprobe 载荷。未签名产物没有签名发布完成记录，须通过 GitHub Releases 或 Muse TOS 镜像显式发布；COS 上传命令仍要求签名记录。用户需要在 Windows 允许未验证的发布者，或在 macOS 首次尝试打开后到“隐私与安全性”批准 Muse。

ad-hoc macOS 构建包含封装在签名内、绑定版本的手动更新标记。更新沿用配置的主源和备用源，选择完全匹配架构的 DMG，验证 SHA-512 和大小，再以只读方式挂载，验证应用标识、发布版本、可执行文件架构及完整代码签名，不执行其中的应用。用户另行确认后，更新器复验文件字节，沿用既有任务停止保护，打开已校验的 DMG 并退出 Muse。请将 Muse 拖入“应用程序”并替换原应用，复制完成后重新打开；账号数据、会话和设置保存在应用之外。稍后更新会保留运行任务，校验或安装包打开失败仍保留重试与 Host 恢复。这一路径不会自动替换应用，也不会把 ad-hoc 签名当成发布者身份认证。Developer ID 构建继续使用 Squirrel 的原生签名验证。[升级指南](../../docs/upgrade-guide/v0.2.1-alpha.1/desktop-manual-mac-update/guide.zh.md)说明了早期未封装签名安装包的迁移方式。

macOS 原生打包任务在组装候选安装包之前，使用私有 DMG 检查生产校验器。检查要求应用标识和版本准确匹配、资源完整且可执行文件架构正确；失败会停止打包，不自动重试。

### Windows 安装界面

Windows 安装器将视频资源保留在主压缩载荷中。独立的预压缩文件收集已禁用，因为该遍历会跳过 `node_modules`，包括 `ending_effect.mp4` 等解包技能资源。

Windows 安装程序使用原生 NSIS 页面，提供亮暗配色、系统阴影、可编辑的安装目录，以及默认勾选立即启动的完成页。安装仅面向当前用户。点击安装或按 Enter 均校验当前路径；新安装位置必须为空，非空位置必须是已登记的安装目录。规范化重复或末尾分隔符后，校验仍拒绝磁盘根目录和受保护的系统目录。受影响安装路径中的程序运行时显示系统提示，并保持应用运行；其他目录中的同名应用不阻止安装。静默更新最多等待受影响应用退出十秒，若仍在运行则以退出码 2 结束。

主题在启动时跟随 Windows；可用 `/THEME=light`、`/THEME=dark` 和 `/THEME=auto` 显式选择配色。窗口在品牌控件准备完成后显示。欢迎页首次出现时，安装窗口会一次性移到普通窗口前方；若焦点在其他窗口，任务栏按钮会闪烁提示，但安装窗口不会始终置顶。进度读取锁定版本的 7-Zip 解压器百分比；目录替换、注册和清理仍使用有界估算。加权百分比不代表剩余时间。NSIS 报告成功后，进度条用 600 毫秒补满并短暂显示 100%，再显示完成页；切换目标时长为 750 毫秒。完成页保留窗口位置。点击完成后，安装程序先隐藏窗口，再启动已安装的可执行文件；启动失败时，关闭错误提示后完成页保持可见，可再次尝试启动。目录替换和失败恢复遵循上文描述的安装流程。首次启动的配置档案准备仍属于独立的 Desktop 操作。

Windows 打包使用 Visual C++ Build Tools 和 Windows SDK 编译 x86 Win32/GDI+ 辅助库；签名构建通过已配置的 Windows 签名器对该库签名。准备钩子在所有平台上均由 electron-builder 继续负责收集生产依赖。

在有交互式桌面的 Windows x64 上，从仓库根目录运行 `pnpm --dir apps/desktop run test:installer`，可将小型原生测试载荷接入正式安装配置并执行验证。每次运行使用独立产品身份，依次验证仅英文和仅中文的安装器变体，并根据实际显示的欢迎页按钮选择测试文案。两个变体均安装到私有目录并在测试后卸载；截图和结果保留在 `.desktop-build/installer-tests/` 下。检查包含末尾带分隔符的已登记路径升级、磁盘根目录拒绝、需要重启时拒绝启动，以及自动重新打开后的失败清理。夹具只准备经哈希锁定的 Microsoft x64 运行库安装程序，记录准备前后的 64 位注册表版本；准备要求重启 Windows 时会停止测试。每种语言的私有 NSIS 包含文件与页面回调会一同准备，再由安装器构建读取。私有包含文件提供确定性的重启场景，正式安装器没有测试开关。可选的 `--signed` 标志使用下文的 Windows EV 配置，在嵌入前对测试程序和辅助库签名；它不会启用更新源。

私有页面副本记录 Finish 回调进入、启动方式和结果，以及外层页面离开调用的返回。测试先验证正常勾选启动，再验证文件缺失后的重试；发送 Enter 前等待失败的页面离开调用实际返回。Finish 仍要求托管和原生观察均在十秒内确认退出。测试将经过审查的诊断源码只编译一次，在私有输出目录生成唯一 DLL；独立观察进程加载该确切文件，DLL 及源码／程序集哈希保留在测试产物中。失败收据结合实际令牌提升状态、私有应用启动标记，以及观察进程采集的安装器自身窗口和支持 COM 的数值线程等待链。观察进程在查询等待链前记录部分证据；超过五秒时测试会终止观察进程并等待其退出。不采集进程内存、环境变量或命令行。Windows CI 负责执行这些原生检查。

Windows 卸载程序会随应用一起删除 Electron 用户数据目录（`%APPDATA%` 下按包作用域嵌套的浏览器存储与缓存）、`%APPDATA%` 下的产品目录，以及 `%LOCALAPPDATA%` 下的更新下载缓存，随后移除 `%APPDATA%` 之下普通且已空的作用域目录。Harness 主目录（`~/.dsh` 或 `DSH_HOME`：会话、设置、凭据、插件）不会被触碰；以 Windows 环境变量发布的 `DSH_HOME` 还会保护所有与其重叠的目标。静默卸载删除相同的数据；以 `--updated` 或 `/KEEP_APP_DATA` 启动的卸载程序保留数据，electron-builder 在原地更新和从其他目录替换旧安装时正是这样启动它。删除通过原生辅助程序执行：它拒绝受保护的 Windows 目录以及与安装目录或主目录重叠的路径，要求固定的本地驱动器，链接的根目录或祖先目录原样保留，遇到重解析点只解除链接而不进入目标，清除只读属性，并在遇到被占用文件后继续删除其余兄弟项；残余不会中止卸载，也不会提示。安装时在 Windows 卸载注册项上记录 `InstallLocation` 作为标准的清单元数据；在 Windows 11 上，开始菜单右键菜单中的“卸载”对所有 Win32 应用都会打开已安装应用列表，只有 MSIX 包能从那里直接卸载。卸载程序声明 DPI 感知，中文使用微软雅黑 UI。此行为仅适用于 Windows。

使用 `node apps/desktop/scripts/test-windows-installer.mjs --uninstall-only --compile-only` 以每次运行唯一的带作用域包名编译独立的中英文夹具。省略 `--compile-only` 可对预置数据运行原生删除器回归，以及交互、静默、`--updated`、`/KEEP_APP_DATA` 和 `DSH_HOME` 位于 Electron 数据内的检查。编译本身不能证明已安装卸载行为。

### Windows EV 签名

运行时签名在当前 Windows 账户的各 worktree 间共享完整的已签名文件。`.env.windows` 中的 `DSH_DESKTOP_WINDOWS_SIGNATURE_CACHE_DIR` 指定固定本地磁盘上的绝对目录；默认值为 `%USERPROFILE%\.dsh-desktop-signing\signature-cache\v1`。缓存目录必须属于当前账户，访问权限不得向其他普通账户开放；带链接的路径会被拒绝。缓存项标识原始字节、公钥证书和签名工具链。每次恢复都检查摘要、Windows 信任状态、时间戳和证书，再替换未签名文件；缓存项无效会停止打包，不回退到硬件签名。不会仅因缓存较旧而重新签名。缓存信任同账户运行的程序，不防御管理员。[运行时签名缓存决策](../../.agents/notes/implemented/process/2026-09-17-windows-runtime-signature-cache.zh.md)定义验收要求和设计限制。

预检、主要运行时签名、应用运行时签名和产物生成分别持有账户级签名阶段锁，直到受监督的子进程结束。其他构建进入这些阶段前等待；编译和准备步骤不持锁。运行时签名进程自行持锁，因此仅终止外层打包进程不会释放仍在访问缓存的阶段锁。迁移及维护获取同一把锁；旧版或外部签名命令不参与排队，应另行避免并发。阶段等待不计入预检期限。关闭阶段句柄会释放普通竞争锁，不删除独立的硬件尝试互锁；遗留硬件失败仍需操作人员恢复。

缓存命中的复制、摘要和逐文件信任检查使用 `.env.windows` 中的 `DSH_DESKTOP_WINDOWS_SIGNATURE_CACHE_CONCURRENCY` 个工作任务（默认 `4`，整数 `1`–`8`）。所有恢复及后置验签完成后，未命中项才进入串行硬件签名。恢复或验签失败会停止派发新任务，并在释放阶段锁前等待在途工作结束；硬件签名、运行时 smoke 检查和最终完整性校验仍须执行。

每个运行时阶段向标准输出及打包日志写入 `SIGNATURE_CACHE_SUMMARY`，包含实际目录、策略标识、命中及未命中数、新发布及保留项数、签名请求数、省去的签名请求数和验证失败数。计时区分签名、恢复文件和新签名文件的信任验证及恢复；恢复耗时包含其信任检查和暂存清理。这些统计不包含预检、最终产物签名及外层运行时验签。阶段锁事件单独记录等待时间。 并发计时累加逐文件工作耗时，不代表阶段墙钟时间。

使用 `pnpm --dir apps/desktop run cache:windows-signatures --usage` 查看结构完整的缓存项字节数和数量，或用 `--from <absolute-old-cache>` 导入显式指定、属于同账户的旧缓存。迁移不修改源目录，跳过暂存名称，拒绝损坏项，并保留已有有效项，即使它们的时间戳字节不同。`--clear` 在阶段锁保护下显式删除完整缓存项；不执行自动容量淘汰。`--directory <absolute-cache>` 指定维护目标目录，无需加载发布凭据。不完整暂存项保持原状并单独计数；仅在所有构建停止后检查它们。这些命令绝不清除硬件失败证据。默认存储位于 AppData 之外，避免 MSIX 启动器虚拟化将账户缓存拆开；被重定向的覆盖目录会明确失败。

Windows 签名构建在编译或准备依赖前执行受监督的签名预检。静态配置、证书有效期、审计存储、编译器可用性及遗留签名锁的检查不访问 Token。本地 .NET Framework C# 编译器生成一个专用小探针，由正式签名器仅签名一次，随后必须验出配置的证书和时间戳才能继续构建。探针绝不执行。预检的整体 60 秒期限包含时间戳尝试；超时、硬件签名报错或验签失败都会停止本轮流程，不再次调用硬件。成功只证明当前签名路径可用，不证明 PIN 已独立认证：SafeNet 可能复用登录状态。不要为了验证 PIN 而注销或重复认证。`--check`、仅准备和 `--unsigned` 模式不执行此硬件预检；未签名产物仍不能发布上传。自动回归测试使用假签名器，真实硬件由发布操作人员单独验收。

Windows NSIS 上传要求安装包旁存在生成的非空 `.exe.blockmap`。blockmap 先于通道 YAML 上传；NSIS 安装包元数据不要求另一种 web-installer 格式使用的内嵌 `blockMapSize`。文件清单测试使用固定版本构建器的 blockmap 生成器，而不是手工编造内嵌映射字段。

签名 Windows 配置从同一份公开证书的 `CN`、`O` 和 `C` 属性生成 updater 的 `publisherName`。每个属性都必须存在、非空且只有一个值。这些身份属性允许证书续期，无需固定叶证书指纹。已安装应用的 `app-update.yml` 保存预期发布者，下载的清单不能选择该身份。未签名测试构建省略 updater 配置。真实文件验证及其限制见[签名验收记录](tests/README.zh.md)。

本项目使用的 SafeNet Token 出现 `SignTool Error: No private key is available.` 时，说明 PIN（密码）错误。立即停止所有签名尝试，等待用户处理 PIN 后再继续。PIN 输错达到五次会锁定 Token。遇到该错误后，不得重试打包或签名探针。签名器串行执行 Token 操作，首次失败后拒绝所有排队任务。

Windows 打包命令通过 `DESKTOP_PACKAGING_RECORD` 输出 `.desktop-build/packaging-runs/` 下的唯一目录。每次运行保留 `run.json`、带时间戳的 `events.jsonl`、脱敏后的 `stdout.log` 和 `stderr.log`，以及 `result.json`。签名失败还会写入 `fatal.json` 并通过 stderr 通知父进程；监督程序立即请求终止当前阶段的进程树并等待退出。失败阶段不能启动后续阶段或生成发布完成记录。日志写入失败也会停止运行。终止错误仍按失败处理，需要操作者检查；缺少最终记录表示尚未确认完成。

硬件签名必须属于受监督的打包运行。调用命令解释器前，签名器原子获取 `%USERPROFILE%/.dsh-desktop-signing/attempt.json` 并记录本次尝试。只有签名成功且配置证书的主签名通过验证后才释放该文件；随后完成时间戳，不再访问硬件。失败、中断、已有锁定文件或审计存储不可用都会阻止再次访问硬件，包括同一 Windows 账户下的另一个签名器实例、进程或代码检出目录。没有定时恢复或自动重试。管理员必须检查保留的证据及令牌状态，再明确授权恢复锁定状态；登录令牌或替换 PIN 文件不会清除它。记录区分签名意图、命令解释器 PID 和完成结果，不计量 CSP／令牌内部的认证次数。不记录命令参数、PIN 或凭据环境。其他 Windows 账户及无关签名程序不在此锁定机制的保护范围内。

Windows 打包将 7-Zip 过滤器固定为 `BCJ`，以兼容内置的 NSIS 解码器。这样可以保留 x64 安装包中由依赖携带的 ARM64 二进制文件；自动 ARM64 过滤会生成该解码器无法解压的条目。

NSIS 在安装阶段清理临时解压目录，完成后才显示完成页或自动启动应用。已安装的生产依赖保持为普通文件；启动时不会再次解压。安装仍会写入完整的应用目录树。

在 `.env.windows` 中填写 `DSH_DESKTOP_WINDOWS_CER_FILE`（公开 EV 叶证书）、`DSH_DESKTOP_WINDOWS_SIGNTOOL`（SafeNet 兼容的 SignTool）、`DSH_DESKTOP_WINDOWS_KEY_CONTAINER`（匹配的私钥容器）和 `DSH_DESKTOP_WINDOWS_TOKEN_PIN`（Token Password）。私钥仍保留在 USB Token；不要把证书或本地凭据文件提交到 Git。

```sh
pnpm run package:desktop:win:x64
```

打包前插入并解锁 Token。electron-builder 钩子把每个产物交给采用 CRLF 的 `scripts/windows-sign.cmd`；该 CMD 只调用一次已配置的 SignTool，并指定 `/f`、SafeNet `/kc "[{{PIN}}]=容器"`、`/csp "eToken Base Cryptographic Provider"`和 SHA-256 文件摘要，不请求时间戳。随后钩子在隔离副本上完成 DigiCert SHA-256 RFC 3161 时间戳，不传递签名凭据。钩子不会改用 electron-builder 内置的 SignTool，也不会重试失败的签名请求。SignTool、证书、容器、PIN、Token 或签名不可用时，Windows 发布打包会失败，不会生成未签名产物。

时间戳处理仅对正常退出但返回失败或警告的时间戳命令重试，最多尝试三次，间隔为一秒和两秒。每次均从同一份已验证的主签名开始。启动错误、终止状态不确定或验签失败会立即停止。SignTool 使用短的私有路径；发布时先把已验证字节复制到目标卷，再原子替换。最终必须通过 Windows 信任、证书、时间戳和规范化全文件相等检查。尝试耗尽后停止打包并保留证据，不再次调用硬件。参见[签名完成决策](../../.agents/notes/implemented/process/2026-09-17-windows-signature-completion.zh.md)。

PIN 不能包含 `]`、引号或换行，因为这些字符用于分隔 SafeNet `/kc` 值或对应的 CMD 参数。CMD 会禁用延迟展开，因此包含 `!` 的 PIN 可以原样到达 SafeNet。打包流程不会把任何 `DSH_DESKTOP_WINDOWS_*` 字段传给构建与 运行时准备子进程；它只向签名预检、独立的第一方运行时签名阶段与 electron-builder 提供四个配置输入，在其他字段已经清理的环境中只向签名 CMD 提供经过校验的签名字段，在 SignTool 启动前清除这些字段，并遮盖 SignTool 诊断。SafeNet 仍要求 PIN 出现在 SignTool 进程命令行中。本地 `.env.windows` 明文保存 PIN，应限制文件访问权限；CI 使用临时文件并在任务结束后删除。不要提交或分享文件内容，也不要把凭据写入日志。配置检查不会消耗 Token 的 PIN 尝试次数；签名仍在首次失败后停止整批任务。

使用对应的 `:dir` 命令可以生成可直接运行的应用目录，而不是安装包，例如：

```sh
pnpm run package:desktop:dir
pnpm run package:desktop:mac:arm64:dir
```

需要检查或诊断为宿主目标准备的资源而不调用 electron-builder 时，可以让同一流水线在准备完成后停止：

```sh
pnpm run prepare:desktop
```

这条诊断命令是另一种停止位置，并非两条命令构建流程的前半段。之后执行 `package:desktop*` 时仍会重新完成正式构建与准备，避免使用陈旧的 dsh 包、运行时文件或 dsh 内容。

每条打包命令都会构建仓库，打包以 dsh 和私有 Desktop Host 为根的第一方生产依赖闭包，并准备目标专用的 Electron 分发包与 pnpm CLI。包集合准备会按[必需资源清单](src/core-package-set.ts)，检查 Host 归档中已启用的专业技能，以及 drama-skills 归档中的两个镜头脚本技能；停用的技能文件不能满足启用资源的要求。`prepare:dsh` 在构建时安装一次生产依赖图，准备物化包供 electron-builder 归档到 `app.asar/dsh`，移除包管理器元数据，并生成包含共享包版本和最终文件哈希的 `desktop-runtime.json`。在 macOS 上，它先签名并验证原生文件，再生成清单；electron-builder 不对已签名的此目录重复进行嵌套签名。资源映射明确包含默认根目录过滤器会忽略的 `dsh/node_modules`；准备完成的运行时清单在原生签名后检查。原生可执行文件及库解包到 ASAR 旁；Python、独立 Node 和 pnpm 保留在外部 runtime 资源中。Windows 打包逐项检查准备好的 PE，确认其 ASAR 条目已标记为解包，且磁盘副本字节一致；未签名构建也执行此检查。Builder glob 规则用单字符通配符匹配 PE 文件名中的花括号，因此同目录中名称匹配的文件也可能被解包。准备好的运行时 smoke 沿用已验证的目标描述符，不使用构建宿主的架构。普通 Node 校验 ASAR 原始字节；归档内的 Host smoke 在打包后的 Electron 可执行文件下运行，以支持对 ASAR 内 profile 的验证。签名安装包、公证、已安装应用升级和各目标原生模块的验收需要发布环境。

macOS 打包在组装 App 时、代码签名前写入 `Contents/Resources/app-update.yml`，供并行 ZIP 与 DMG 路线使用的目录构建也执行此操作。内嵌配置使用所选的 GitHub 或 generic Nightly 更新源；GitHub 字段指定 owner、仓库和频道。签名钩子验证准确的更新源和 updater 缓存目录。写入发布完成记录前，流程会再次检查两条路线的副本和最终移入的 App；配置缺失或不匹配会阻止移入产物，因而也会阻止上传。

未压缩产物包含 Electron、物化后的 dsh 生产依赖树、pnpm，以及壳应用。安装包大小与文件系统占用不同；发布验收需要测量两者，以及 profile 插件存储和首次启动耗时。此布局用更多应用内文件换取消除用户机器上的核心包安装过程。

<a id="updates"></a>

## 更新

在 macOS 上，安装准备先等待产品窗口退出全屏，再请求确认或停止 Host。五秒内未收到切换完成事件时，显示本地化重试提示并保留 Host 运行；窗口关闭则取消准备。Windows 的全屏状态保持不变。

更新页使用冷白色卡片、浅灰状态面板与圆角蓝色下载进度条；校验和安装阶段显示状态，不补造百分比。打包后的更新器使用按产品版本推导的 GitHub Releases 通道。

打包会把 GitHub Releases 更新源写入包内的 `app-update.yml`：`provider: github` 加本产品的 owner、仓库与更新频道。只有该文件存在时更新器才会检查更新，因此所有目标都会检查，两个平台的未签名构建也一样。ad-hoc macOS 构建采用上文的已校验 DMG 手动安装流程，带发布者签名的 macOS 构建仍使用 Squirrel。Windows 未签名包不记录 `publisherName`，electron-updater 随后会接受下载到的安装包而不校验 Authenticode 签名；频道元数据里的 SHA-512 仍能拒绝损坏的下载，但没有任何环节确认发布者是谁。`upload:*` 命令仍为 `DSH_DESKTOP_AUTO_UPDATE_ENV` 选择的部署写入频道元数据。当频道元数据带有 `blockMapSize` 时，NSIS 差分包与 macOS ZIP 目标让 electron-updater 可以复用未变化的数据块；这里构建的 NSIS 辅助安装包把 block map 写到 `.exe.blockmap` 侧车文件，该模式不返回 `blockMapSize`，因此客户端会完整下载安装包而不用差分补丁。签名且供手动安装的 DMG 经过公证，但不生成 blockmap，因为它不是 macOS updater 的载荷。签名发布包含运行时与桌面壳。macOS 签名与公证凭据使用 electron-builder 的标准环境变量；Windows EV 签名使用上文所述的公开证书、已验证 SignTool、SafeNet 容器和 runner PIN。必填 Desktop 发布环境选择构建所验证的应用身份与平台签名身份。

macOS 在安装准备阶段等待产品主窗口退出全屏，再显示重启确认。取消确认后窗口保持普通模式；原生切换期间销毁窗口会在任务停止前取消安装。如果 macOS 未在五秒内报告切换完成，安装准备会报错且不停止 Host；本地化错误提示要求退出全屏后重试。安装失败后的恢复使用普通窗口。

普通更新弹窗使用产品窗口内、隔离的壳静态源 WebContentsView，检查结果加载不会抬升独立的原生窗口。工作区 Host 尚未就绪时，该文档仍可使用。视图挂载期间拦截产品键盘输入，关闭时释放监听和视图。Windows 顶栏位于视图覆盖范围外，其中的原生及产品 Web 控件仍可操作。点击顶栏可切换侧栏、创建或复用空 Session，并改变底层页面。“关于”或 CLI 命令管理等应用菜单操作可替换并取消当前普通提示，但不代表批准安装，也不会清除强更策略。视图挂载期间仍阻断产品键盘快捷键和编辑按键转发。

普通更新弹窗、Windows 首次关闭提示和强更文档共用随壳打包的 UI design token。各文档在显示卡片前通过 `prefers-color-scheme` 解析 Electron 的应用主题，配色变化时同步暗色主题属性。欢迎页与更新文档复用同一初始化脚本。明确选择浅色／暗色及跟随系统共用此路径，隔离文档保持透明背景，仅暗色模式以基于 token 的 1 CSS px 内描边区分卡片，不改变尺寸；浅色模式不描边。

桌面设置可以选择已安装应用的更新通道。使用 `latest` 的 Muse 清单在界面显示为稳定版，并保留 `latest` 更新源；封存的旧版本发现通道会继续使用，直到用户明确切换。切换先等待当前检查与下载结束，撤销其待处理目标，并使此前的下载或重启确认失效。打包应用在启动后异步检查产品更新通道。常规轮询以十分钟为基础间隔，每次独立采样 ±20% 的随机抖动。每次检查失败将基础延迟翻倍，上限为一小时；成功后重置。随机延迟不超过该上限，并从全部复用调用结算后开始计时。本地化的“检查更新…”菜单项（Windows 可从顶栏的“应用”菜单进入）立即执行，并复用正在进行的检查。回到前台和系统恢复时遵守相同的单调时钟截止时间。新收到的强更策略也会立即请求检查更新清单。自动检查从不弹窗或下载安装包。自动重新检查失败时，会静默撤回此前显示的失效版本提示；用户可以手动重新检查。手动检查显示正在检查、失败或包含已安装版本号的无更新反馈。常规更新弹窗原位渐入渐出；连续弹窗替换卡片内容并重置其滚动位置，保留黑色半透明蒙层，不模糊父页面。

`DSH_DESKTOP_UPDATE_CHECK_INTERVAL_MS` 配置常规基础间隔，`DSH_DESKTOP_UPDATE_CHECK_MAX_BACKOFF_MS` 配置上限；两者均接受 1000 至 2147483647 的整数毫秒数，且上限不能小于间隔。省略上限时取一小时与间隔中的较大值。`DSH_DESKTOP_UPDATE_CHECK_JITTER` 配置 0 至 1 的抖动比例，默认 `0.2`；最终延迟至少一秒，且不超过上限。这些配置不改变强更策略轮询，也不授权下载重试。

左下角账户行显示本地化的更新可用状态、加载图标与下载百分比、验证、就绪状态，或带可访问提示的持久红色重试操作。嵌入 Web 界面的文案跟随应用内当前语言；原生弹窗使用 Desktop 壳语言。侧栏收起时，顶部展开按钮显示圆点。连接状态优先展示。选择可用版本即开始下载。准备成功后自动打开壳拥有的重启确认；关闭后保留就绪状态，不重复弹窗。选择就绪入口可再次打开确认。运行中的 agent、排队输入，以及运行中或停止中的后台任务都会在该确认中触发中断警告。仅有 API 请求不会触发警告。用户批准后，Host 锁定新请求，请求取消已接收的 HTTP 操作和 Remote socket 流，等待其处理结束后再检查任务，包括已接收写操作创建的工作。锁定时仍打开的进程内 Remote 流会阻止安装，直到流关闭。等待超过控制请求截止时间时，拒绝安装并解除准入锁。任务状态未知、未获中断授权的新任务，或未成功完成正常收尾，都会阻止安装。常规退出先按"关闭窗口与退出"一节所述询问可中断的工作，再在停止 Host 前隐藏产品窗口，在收尾期间忽略新的聚焦请求，且从不安装更新。下次启动通过已有的启动与恢复流程校准版本绑定的运行时。

若任务收尾失败但已确认 Host 退出，安装会被拒绝，壳会在允许再次确认重启前恢复当前版本的 Host。Host 正常停止后的安装器启动失败使用同一恢复路径。替代 Host 启动并完成认证后，壳重新加载原有应用地址，让 Web 页面获取当前端口、Cookie 和启动注入数据；页面加载失败时打开原生致命故障恢复弹窗。未确认进程退出时，绝不允许启动替代 Host。已下载目标保留以供重试。已知强更策略在恢复过程中继续阻塞；Host 恢复失败打开原生致命故障恢复弹窗。

已确认 Host 退出但任务未成功收尾时，常规与强更弹窗均展示本地化恢复提示。两种语言都根据类型化的准备失败原因选择提示，翻译文案变化不会改变失败分类。“查看技术详情”默认折叠，仅展示退出状态、信号、关闭确认和截止时间事实，不展示插件 stderr。展开详情既不重试，也不授权安装。

<a id="local-desktop-settings"></a>

### 本地桌面设置

[壳层配置决策](../../.agents/notes/implemented/architecture/2026-10-08-desktop-shell-configuration.zh.md)说明独立于 Host 的配置归属，以及评估现有设置迁移的标准。

Electron 主进程在启动时读取一次 `app.getPath('userData')/desktop/settings.json`，独立于 Host 和 Cordis 配置。打包应用默认路径为 Windows 的 `%APPDATA%\@deepseek-ai\dsh-desktop\desktop\settings.json` 和 macOS 的 `~/Library/Application Support/@deepseek-ai/dsh-desktop/desktop/settings.json`。开发模式使用启动器打印的 `userData` 路径。`DSH_HOME` 不改变此文件的位置。

首次启动（包括升级后首次启动）时，Desktop 会在文件缺失时创建以下内容：

```json
{
  "updates": {
    "allowTestAuthPopupWindow": false
  },
  "network": {
    "useSystemResolver": false
  }
}
```

启动读取不会覆盖已有文件；缺少 `updates` 对象或该字段时均按 `false` 处理。将字段设为 `true` 后完全退出并重启应用，即可允许测试鉴权弹窗。改回 `false` 并重启即可再次禁止。创建、读取或校验失败时使用默认值 `false`，不阻止启动。Desktop 尝试在 Electron 控制台记录包含文件路径的警告；日志不可用也不阻止启动。修正文件并重启后才会应用显式设置。未知字段会保留。安装更新保留此用户数据文件；Windows 卸载按[卸载规则](#windows-uninstall-rules)删除它。

对于代理返回假 IP 地址的网络，Muse Desktop 可在“设置→通用”中选择系统 DNS 兼容选项。该选项以原子方式保存 `network.useSystemResolver`，完全退出 Muse 并重启后生效。它使整个 Muse Electron 进程优先使用系统解析器，不修改系统代理设置，并保留下载时对私有和保留地址的检查。DNS over HTTPS 和其他网络设置仍可能影响解析结果。关闭选项并重启后恢复 Electron 默认解析器。设置文件无法读取、JSON 损坏或文档结构无效时，界面不会覆盖该文件。保存失败后无法读回结果时，界面显示状态未知，并在重试成功读取设置前禁止再次修改。

在桌面版**设置 → 通用设置 → 更新渠道**中，**正式版**选择 `stable`，**开发版**选择 `nightly`。发布者独立于版本后缀为各渠道选择版本；正式版渠道也可以提供 alpha 或 RC 版本。主进程在同一文件中保存 `updates.channel`，并通过 IPC 立即应用选择，不依赖 Host 设置服务。省略 channel 时使用打包注入的包内默认值。外部编辑和删除仅在下次启动读取，不运行文件监听器。鉴权弹窗设置仍须重启生效。UI 写入保留最新有效文件中的其他字段；外部编辑器不能与 UI 保存同时写入。

UI 切换期间，选择器显示待应用选项和加载指示；失败时恢复实际运行渠道，并显示简短 toast。普通保存失败不会阻止使用当前渠道及旧更新目标。启动配置无效或无法撤销旧更新安装资格会暂停更新操作；没有强更策略阻塞时，主应用仍可使用。启动配置错误会显示持续十秒、可查看详情的非阻塞提示。更新入口独立于下载进度保留暂停原因；打开后可查看恢复指引、配置路径并在系统文件管理器中定位文件。修正文件后，可在错误详情中选择**重新读取配置**或重启；显式重读只应用更新配置，不改写文件。重读按钮至少显示半秒加载指示，期间不接受重复点击；文件仍无效时继续暂停更新。在设置中选择有效渠道也可恢复无效渠道；JSON 损坏须先修复文件。已知强更阻塞继续生效；强更页面的配置异常入口可打开同一文件定位和重读对话框。渠道切换成功后立即重新检查强更策略；如旧渠道的检查仍在进行，则等待其完成后检查新渠道。切换成功时先收尾检查、下载并撤销安装资格，再检查新渠道；两个渠道版本号相同也遵循该规则。切换不降级，也不自动安装。安装准备期间拒绝 UI 切换；调用 `quitAndInstall()` 交接后，编辑文件不能取消本次安装。

共享设置存储区分文件缺失、读取失败、JSON 损坏、文档结构无效和单项字段无效。鉴权开关与渠道字段分别通过 Zod 校验；鉴权开关无效不会使有效渠道失效，反之亦然。读取不创建文件；启动初始化是显式操作，并与保存共用写锁。保存保留未知字段和无关的无效字段。写入诊断区分未写入、完成情况不确定，以及写入已提交但释放锁失败；最后一种情况不表示文件已回滚。

撤销安装资格后，旧文件删除失败不阻止渠道切换。失败时间、操作、路径及文件系统错误会刷新写入 Electron 日志目录的 `update-cleanup.jsonl`；日志本身无法写入时回退到标准错误输出。后续下载失败独立报告，不归因于之前的清理警告。有结构化文件系统错误时，区分空间不足、无法写入和文件占用；错误弹窗详情保留当次错误码及已提供的文件路径。没有结构化依据时保留通用下载失败提示。

已打包应用还会在启动时清理 electron-updater 的下载缓存。运行版本不低于待安装目标，或可选的更新日志记录了旧版本的安装器交接时，删除待安装目标以及所有不高于运行版本的下载包。运行版本所需的差量下载副本、安装器日志及名称中不带版本的条目保留。更新的待安装目标和无法读取的缓存保持不动；删除失败写入 `update-cleanup.jsonl`，且绝不延迟启动。

更新适配层兼容性和平台版本记录见 [Electron updater 兼容性](tests/updates/electron-updater/README.zh.md)。

<a id="mandatory-update-policy"></a>

### 强制更新策略

打包读取 `.env.windows` 或 `.env.macos`：`DSH_DESKTOP_AUTO_UPDATE_ENV=test`（默认值）选择 `DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN`；`production` 选择 `DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN`。模板将两个源站留空；在 Git 忽略的目标 dotenv 文件中填写所选部署的源站。本地 macOS 未签名构建省略此策略，不读取这两个文件。其他模式在准备产物或签名前必须配置所选源站，包括 Windows 未签名和仅准备构建；未选环境的源站可不填。这些配置不会回退到父进程环境或另一部署环境。打包将选定策略与应用 ID 写入元数据；打包应用忽略运行时覆盖。

`DSH_DESKTOP_MANDATORY_UPDATE_CONFIG` JSON 提供测试登录源站，以及可选的轮询和下载页面选项；打包拒绝其中的 `origin` 和 `authentication`。页面白名单默认只包含所选服务源站；需要其他已批准下载页面源站时应显式配置。测试包选择 `feishu-test`，且必须在 `DSH_DESKTOP_MANDATORY_UPDATE_CONFIG` 中配置 `allowedAuthOrigins`；正式包选择 `anonymous`，并拒绝该字段。每个登录源站必须是没有凭据、路径、查询或片段的 HTTPS origin。登录窗口仅允许文档导航到所选策略源站和这些已配置源站。策略请求拒绝重定向；仅测试鉴权携带网关 Cookie。未打包开发模式则从此变量读取完整策略 JSON，并要求 `DSH_DESKTOP_APP_ID`；缺少 JSON 会禁用开发模式策略查询，仅匿名开发允许 HTTP `127.0.0.1`。用户发起常规检查时会并发触发策略检查，但不会等待或展示策略失败。只有已确认的强更决定可以关闭常规弹窗。测试环境鉴权会等待当前常规弹窗结束，取消或失败不会丢弃 updater 结果。

| 解析后的策略字段 | 含义与默认值 |
|---|---|
| `origin` | 必填 HTTPS API 源站，不含凭据、路径、查询或片段；请求使用 `/api/v0/check_client_update` |
| `allowedPageOrigins` | 非空的精确 HTTPS 源站数组；打包时默认只包含所选 API 源站；不隐含子域名或其他端口 |
| `authentication` | 打包时测试环境选择 `feishu-test`，正式环境选择 `anonymous`；未打包开发模式默认为 `anonymous` |
| `allowedAuthOrigins` | 测试鉴权必填的非空 HTTPS 登录文档源站数组；正式环境禁止配置 |
| `intervalMs` | 轮询间隔；默认 `600000` |
| `timeoutMs` | 请求截止时间；默认 `15000` |
| `maxBackoffMs` | 含抖动的失败请求最大间隔；默认 `3600000`，不小于 `intervalMs` |
| `jitter` | 随机增加的间隔比例；默认 `0.2`，范围为 `0` 至 `1` |

时长必须是 1000 至 2147483647 毫秒的整数。启动与定时轮询独立于业务请求；前台／恢复检查遵守下次到期时间，手动检查绕过该时间并复用在途请求。客户端发送已安装平台、架构、`DSH_CLIENT_PRODUCT_VERSION` 中的 Muse 产品版本、内置 dsh 版本、当前语言与 UTC 偏移、空 bundle ID 和固定 Nightly。`DSH_CLIENT_VERSION` 独立标识运行时元数据和诊断中的 Core。不使用业务登录凭据或安装 ID。

启用 `feishu-test` 时，包含 `error.code: "UNAUTHENTICATED"` 的 HTTP 401 JSON 响应仅在本地 `updates.allowTestAuthPopupWindow` 为 `true` 时提供登录入口。该字段默认为 `false`，禁止启动、手动检查更新、强更刷新以及延迟或重复失败触发的整个鉴权弹窗流程。测试网关 Cookie 仅在当前进程有效。启动时关闭弹窗后，需要鉴权的网关无法在本次进程中提供新的强更决策；需开启设置、重启并登录后才能获取。策略请求仍需网关鉴权，鉴权失败不会解除已知强更阻塞。常规更新和产品账号鉴权保持独立。正式环境始终使用原有匿名策略请求，不受此设置影响。

允许弹窗时，用户主动检查和打包应用首次启动检查会提供登录入口，不等待本地后端就绪。本地化说明指出这是测试版、需要飞书鉴权，且登录不会下载或安装更新。确认后先关闭说明，再打开配置源站根路径的沙箱窗口，不使用响应中的登录 URL。并发检查复用整个确认／登录流程，并聚焦已有窗口。在测试环境登录窗口按 F12 可打开独立的 DevTools 进行排查。取消后，定时或前台检查不会反复弹窗；用户可手动重试。

登录和策略请求共用内存 Session，与产品窗口及 updater 隔离；应用重启后需要重新登录。关闭窗口取消登录，导航失败提供本地化重试提示。返回服务后重新查询策略；重定向、Cookie 或 HTTP 422 都不是有效策略决定。取消、登录过期及无效响应均保留已知强更阻塞。固定登录结果写入进程诊断及可选更新日志；登录控制器不记录 Cookie、OAuth 参数或远程错误原文。真实 Harness 网关/API 联调及 macOS 登录验收仍未完成。

扁平化的 `40005` 打开壳拥有的模态窗口，并拒绝后续插件修改，不停止现有 Host 任务。服务端标题与详情是可选纯文本，缺失时使用客户端兜底文案；缺少下载地址或地址未获批准时隐藏外部页面操作，不解除阻塞。macOS 强更蒙层使用原生窗口内、隔离的壳静态源 WebContentsView，原位渐入渐出，在更新状态切换时保留蒙层并拦截产品键盘输入。加载或更新视图不会显示或激活独立原生窗口；回到已获焦点的父窗口时聚焦视图。关闭原生父窗口遵循[常规关窗行为](#closing-the-window-and-quitting)。视图加载失败保留策略与输入阻断，不改写父窗口标题。仅当所属窗口可见且有焦点时显示原生恢复提示，包含策略说明与可用目标版本。打开下载页面使用现有来源校验后的策略 URL，缺少获准地址时不显示该按钮；退出走正常应用退出确认。不提供取消按钮，非操作性关闭保留阻断并重新显示恢复提示。隐藏窗口、策略解除、加载成功或释放控制器会撤销提示，过期响应无效。此恢复覆盖独立视图，不包含 Windows 内嵌 frame。Windows 由隔离的应用 preload 在主窗口内挂载 shell 来源的 frame，以蒙层和弹窗覆盖 40 DIP 顶栏下方的内容区域。它阻止背景页面输入，不创建额外的原生窗口；移动和最大化只作用于主窗口。顶栏菜单保留鼠标和键盘操作，顶栏中的 Web 控件仍可触达。共享 DOM 只约束展示，不构成安全边界：产品脚本可以隐藏蒙层，但不能借此清除主进程策略或授权安装。更新操作与状态通过隔离 preload 和壳 frame 之间的私有 MessageChannel 传递。父窗口保持启用，原生移动、缩放、最小化、最大化和关闭控件仍可操作。退出应用会完成清理，不会解除更新要求；Esc 不会关闭覆盖层。批准安装后，安装器接管的退出流程会在 Electron 关闭窗口前释放模态窗口。下载、含准备步骤的文件校验、任务检查和安装确认共用同一弹窗。只有第二次用户批准才允许任务收尾和安装；稍后更新保留阻塞与安装包。仅存在受影响任务时，重启文案才提示正在停止任务。策略不跨应用重启持久化，策略响应也不作废或替换 updater 产物。

失败时在同一弹窗内保留阻塞、本地化重试提示和折叠诊断。白名单下载页面操作只在恢复状态出现，不与正常下载或安装并列。请求打开浏览器后立即提供复制替代入口，即使系统请求尚未返回；请求成功不证明网页已打开。复制失败时展示完整、只读的地址供手动复制。浏览器与剪贴板结果不覆盖 updater 错误。只有新的有效无需强更响应才解除阻塞；阻塞期间仍可使用顶部菜单检查。

已处于强更阻断状态时，选择“检查更新”会聚焦现有界面。手动检查完成时若强更策略已生效，也会恢复、显示并聚焦所属窗口，即使用户已切换应用、最小化或隐藏窗口。此显式置前行为独立于视图承载方式保留；普通检查结果路径不发起该请求。聚焦界面不代表批准下载、安装或停止任务。异步强更结果置前路径尚未单独完成后台／全屏人工验证。

后台强更安装确认请求 Windows 任务栏提醒或 macOS 信息级 Dock 弹跳，并在每轮就绪时尝试一次无声通知，不还原窗口或抢焦点。点击通知只返回当前确认界面。回到前台、安装、策略解除和退出时清理提醒。系统权限和专注模式可能抑制通知；仍需完成 Windows 与 macOS 安装包通知验收。

### 本地 updater 验证

常规更新 HTTP 请求具有逐连接的无活动截止时间：`60000` 毫秒内未收到响应头或后续响应字节会使操作失败。`DSH_DESKTOP_UPDATE_HTTP_IDLE_TIMEOUT_MS` 接受 `1000` 至 `2147483647` 的整数进行调整；活跃下载没有总时长限制。下载失败保留重试提示，并要求用户再次操作。

在已安装工作区依赖的 Windows 上，从仓库根目录运行：

```sh
pnpm run build
node apps/desktop/node_modules/pnpm/bin/pnpm.mjs --dir apps/desktop run test:updates:local
```

此命令构建 Desktop 壳，让其协调器通过真实 Electron HTTP 请求和 `NsisUpdater` 访问私有回环服务器。它验证用户授权的完整下载、SHA-512 拒绝、显式重试、并发请求合并、清单替换，以及显示 Windows 安装进度并自动重新打开的安装交接。它还打开使用沙箱预加载的真实强更页面，检查按钮操作、浏览器失败与复制反馈、暂缓安装、关闭／Esc 拦截、纯文本内容、策略请求停滞和策略解除。成功时打印 `LOCAL_UPDATER_RESULT` 并以零退出码结束；功能失败时返回非零退出码。每次调用独占随机端口和临时用户数据／缓存目录，关闭监听器、等待 Electron 退出，并移除临时文件。报告和可用截图保存在唯一的 `.desktop-build/qualification/local-updater-*` 目录中。截图失败单独记录，绝不当作视觉验收通过。不需要 COS 或签名凭据。

下载内容是不可执行的测试字节，安装调用仅记录而不执行。测试替换浏览器打开与剪贴板写入，避免外部导航和剪贴板修改。它不启动完整产品工作区，不验证真实安装器或重启，不验证发布者签名，也不覆盖差分更新或 macOS。停滞的策略请求、清单请求和负载传输会执行真实截止时间及恢复。真实常规弹窗验证隔离预加载、卡片尺寸、未施加模糊的父页面、取消、任务警告选项与显式安装批准；账户行组件测试另行提供证据。[本地验证决策](../../.agents/notes/implemented/testing/2026-09-10-desktop-local-updater-qualification.zh.md)和[验证记录](tests/README.zh.md)保留这些限制；生产发布要求保持不变。

原生原始文件操作仅接受可信应用页面。完成后向该页面返回目标路径；显示位置复用现有 Host 路径打开 API，不提供独立 reveal IPC，也不保留已保存文件历史。下载使用 Chromium URL 下载和原生保存对话框 API；`DSH_DESKTOP_FILE_DOWNLOAD_TIMEOUT_MS` 限定 Chromium 创建下载前的启动期限（300000 毫秒），不限制原生保存对话框的停留时间。仅剪贴板使用的远程图片读取不携带凭据，逐次校验重定向，拒绝应用 Host 及其回环别名，在主框架导航时终止，并使用 `DSH_DESKTOP_IMAGE_READ_TIMEOUT_MS`（30000 毫秒）与 `DSH_DESKTOP_IMAGE_READ_MAX_BYTES`（67108864 字节）。图片复制在转换为 PNG 后使用渲染进程的 Clipboard API。其他可达的 HTTP(S) 目标遵循部署侧网络隔离。[文件操作](../../packages/client/ui-file-actions/README.zh.md) 定义保存和剪贴板行为。

<a id="low-level-development-overrides"></a>

## 底层开发覆盖项

未打包的 Electron 进程使用应用目录下的 `.desktop-build/development/project` 作为开发项目。`DSH_DESKTOP_PNPM_ENTRY` 和 `DSH_DESKTOP_DSH_DIR` 是带应用路径默认值的可选覆盖项。每次未打包启动都必须设置 `DSH_DESKTOP_PRIMARY_RUNTIME_DIR`：开发启动器（`dev:desktop`、`start:desktop` 及工作区更新验证运行器）会把它设置为自己已准备目标的 primary-runtime 目录；缺少该变量的启动会以致命启动对话框失败。启动器必须设置它，因为壳无法从 `process.arch` 推导该目录：构建目标将 Windows 固定为 x64，而宿主可能是 arm64。打包应用会忽略这些变量，从 `process.resourcesPath` 解析签名资源，并使用受管 Desktop profile。

<a id="known-limitations"></a>

## 已知限制

- MUSE 知识库和云端语音依赖已启用的网关接口及服务器管理的 ASR 额度。服务不可用时会报错；桌面版没有用户 ASR 凭据设置页，也不会自动回退到离线识别。

- 发布签名、公证、更新托管和跨上一版本的已安装产物验证需要生产发布环境。
- 依赖包含 lifecycle script 的桌面插件，只有其包名进入桌面项目经过评审的 `allowBuilds` 策略后才能安装。私有生产安装明确禁用精确版本 `tos-crc64-js@0.0.1` 的构建脚本，因为其发布包已包含编译好的 JavaScript 运行时。它还跳过精确版本 `@whiskeysockets/baileys@7.0.0-rc14` 的 preinstall：该脚本只检查 Node ≥20，桌面版固定的 Node 运行时已满足要求，且包内带有编译好的 JavaScript。其他 TOS CRC 和 Baileys 版本仍须重新评审。开发和用户 profile 保留既有插件构建策略；生产安装的决定不会授予插件执行脚本的权限。
- 独立产品不迁移现有 DSH 会话或凭据，用户在产品内配置自己的账号。显式把 `MUSE_MED_HOME` 指向已有 DSH home 会退出数据隔离，这不构成数据迁移。
- 在 Electron win32-arm64 宿主上，未打包启动现在可以成功，但载荷仍为 x64：`packages/skill/tool-workspace-dependencies/src/index.ts` 的架构校验会把载荷记录的架构与宿主 `process.arch` 比较，因此 `load_workspace_dependencies` 工具仍可能拒绝 primary runtime。

<a id="dev-note"></a>

## 开发备注

上线前 CDN 与容量决策见[桌面更新提案](../../.agents/notes/proposed/feature/2026-09-08-desktop-update-policy-and-installation.zh.md#cdn-and-capacity-qualification)。

共享技能 `wechat-shortdrama-harvest` 通过用户已登录的 Windows 微信获取小程序及受支持的视频号资源，随包提供 Python 辅助脚本、OpenCV 和 SciPy。配置与私有采集状态保存在项目内本次任务的 `SHORTDRAMA_WORK` 目录，转写前核对判集结果，不覆盖内容不同的已有视频。平台兼容性和可访问集数可能不同，须报告缺集。自动采集会先归档候选文件，再进行最终核对，文件数量不能单独证明全集完整。

小说与视频改编、续写、修订和审校均加载共享 `screenplay-format` 技能及其[叙述规范](../desktop-host/skills/screenplay-format/references/narrative-layers.md)。规范区分现实场景、闪回、角色 OS、旁述与作者评述，并在分段写作和合稿中保留时间层与人物知情范围。这些是需要依据原文复核的模型指令，不自动保证叙事准确。剧本正文不带来源时间码；集数与篇幅沿用大纲阶段可修改的约定。

内置 `muse-llm-wiki` 技能沿用当前 Muse 登录，支持浏览目录、全文检索、读取原始资料，以及沿链接页和引用查找依据。经审核的笔记和剧本在私人或明确绑定的项目范围内保留不可变原文；Muse 主模型使用原文区间引用和版本检查写入派生页。共享资料需要管理员授权。工具与访问规则见 [Muse LLM Wiki](../../services/muse-accounts/README.zh.md#muse-llm-wiki)。

桌面 Office 组合提供 `screenplay_export_docx`：按给定顺序用内置 python-docx 将 Markdown 合成新的 Word 文件，默认各集连排（`episode_layout: page_per_episode` 或选项 `docxEpisodeLayout` 可让之后每集另起一页）、设置中文字体并核对段落正文。支持标题与加粗，其他 Markdown 语法原样保留，不覆盖已有文件。编辑模式保留 Markdown，按 `office-docx` 检查 Word 排版后交付 DOCX。

用户提供抖音作品链接并要求作品数据时，短剧预设指导 Agent 搜索 `muse_media_data`；工具调用仍由模型决定。抖音视频只通过账号包的 [`douyin_download`](../../packages/host/muse-account/README.zh.md#data-station-douyin-downloads) 工具下载：它在数据站排队单个作品或整部合集，返回存储地址而非本地文件。没有预设加载带 `douyin_data` 和 `douyin_download_task` 工具的本地下载器，`muse_media_download` 也拒绝抖音链接。旧 `douyin-download` 技能已禁用。
