# 社区插件源码与构建

[English](README.md) | 中文

这些保留的源码快照记录 Muse 社区插件依赖。[sources.json](sources.json) 记录各公开上游仓库、版本、许可证，以及修订或恢复发行包的 SHA-256。快照保留上游源码和清单；部分文本文件将 CRLF 规范为 LF。声明的本地修改记录原始和维护后文件的哈希；构建器在应用覆盖层前验证维护后的文件字节，并将记录写入产物的 `SOURCE.json`。已安装的用户配置、凭据、用户媒体和生成的运行时均不作为构建输入。翻译检查排除保留的上游目录及经哈希检查的内嵌上游资源；Muse 自有源码与文档仍接受检查。

[owned-downloads.json](owned-downloads.json) 单独固定 Muse 红果和抖音下载 bundle 的版本。清单还包含本地[逆向工具](muse-reverse-tools/README.zh.md)和独立[番茄下载器](muse-fanqie-download/README.zh.md)及[绿泡泡下载器](muse-lvpaopao/README.zh.md)。各包 README 说明配置与验证限制；它们不改变保留的上游清单。

默认社区插件构建（`--target desktop`）包含 `ds-bot` 和 `deep-view`，跳过标有 `desktop: false` 的条目，包括 `dsh-visualize`。独立云端 Bot 构建包含这三个插件。桌面打包会另行选择依赖，独立生成的插件压缩包不会自动进入新安装包。

unknown 断言门禁通过[文件来源锁](../../scripts/retained-plugin-origins.json)核验已审阅的上游文件，不采用目录豁免。未修改的文件必须匹配固定内容哈希。维护过的文件还须匹配已登记哈希与精确原文；只有断言操作符和类型能通过未改行一对一映回原文时，才保留上游归属。新增或改动的断言行、未登记文件和自有适配器仍接受检查。七份原文样本保留固定 Visualize 源码的 [BSD-3-Clause 许可证](dsh-visualize/LICENSE)；更新 pin 时须一并审阅源哈希与原文。源文件、pin、锁、原文及许可证路径逐组件校验；即使内容哈希相同，祖先符号链接或 junction、非普通文件及超出 canonical 仓库的路径仍会被拒绝。

原有的飞书和 IM 源码排除规则独立于这套文件来源机制，保持不变。

## 构建

使用已安装依赖、且已构建当前 Host 与 Client 包的源码仓库。在仓库根目录运行：

```sh
pnpm --dir third_party/plugins/toolchain run build --out ../../../.artifacts/community-plugins
pnpm --dir third_party/plugins/toolchain run test:host
pnpm --dir third_party/plugins/toolchain run test:build
pnpm --dir third_party/plugins/toolchain run test:im
```

准备独立云端 Bot 配置时，在社区插件构建命令后加 `--target cloud-bot`。[共用选包逻辑](source-selection.mjs)先保留其他桌面源码，在末尾依次放入 `deep-view`、`dsh-visualize`（包名 `@nagi-ovo/dsh-visualize`）和 `ds-bot`，每个插件只出现一次。缺少其中任何一个插件的固定版本记录都会中止选包。[开发配置准备脚本](../../apps/desktop/scripts/development-project.ts)在指定 `composition: 'cloud-bot'` 时使用相同的顺序。Muse 自有工具仍由[独立脚本](build-downloads.mjs)打包。

单独构建一个插件时，在 `--only` 后指定 [sources.json](sources.json) 中的源码目录，如 `--only deep-view`、`--only dsh-visualize` 或 `--only ds-bot`。当前订阅插件用 `--only dsh-plugin-subscriptions`，归档订阅插件用 `--only dsh-codex-subscription`。构建器在安装工具链前拒绝未知名称、重复指定的 `--only` 或 `--target`，也拒绝同时指定这两个选项。构建器会保留已有压缩包，核对选包结果时请用 `--out` 指定一个空目录。

运行保留的 DS Bot 源码测试前，先用 `npm ci --prefix third_party/plugins/ds-bot --omit=dev --ignore-scripts --legacy-peer-deps --no-audit --no-fund` 安装其锁定的运行时依赖。测试解析器从当前已构建的仓库提供 Harness peer。

订阅构建器向 Node 传入绝对路径的 TypeScript 预加载模块时使用文件 URL，Windows 上也遵循该规则。测试入口仍使用普通文件系统路径。

[build.mjs](build.mjs) 按独立的[工具链锁文件](toolchain/pnpm-lock.yaml)执行冻结安装并禁用安装脚本，使用自身的工作区配置，避免自动安装由临时构建提供的四个 deep-view Host peer，再在临时目录中逐个编译和打包插件。临时目录链接当前仓库已构建的 Host 包，不使用在线用户配置。子进程检查使用临时 Harness 主目录，并排除含凭据的环境变量和继承的 `NODE_PATH`，避免包管理器启动脚本将仅存在于工作区的依赖暴露给产物验收。启动器和 preload 选项保持不变。脚本先移除链接，再删除临时目录；源码目录不会产生构建输出或 `node_modules`。桥接的上游 JavaScript 源码本就位于 `lib`。

hygiene、静态 CI 和 check-all 均运行 `pnpm run verify-community-source-review`，检查 `sources.json` 中的全部源码，包括默认构建排除的条目。[源码审核](source-review.mjs)使用临时副本，无需编译或打包插件。检查覆盖已声明的本地改动、固定版本和许可证、文件哈希及各兼容层使用的文本。审核改动后，更新失败信息指出的记录，例如红果的文件清单及其在 [hongguo-host.mjs](compatibility/hongguo-host.mjs) 中的哈希。

订阅插件的 Host 检查显式隔离缺失的可选 Codex 子任务运行时，防止 Host 回退解析在设置重载后重新引入该依赖。检查结束时释放进程内的解析钩子。

每个压缩包保留上游许可证和 Codex 声明，按需添加所内嵌 Heroicons 的许可证，并在 `SOURCE.json` 记录上游固定版本、已审核的 Host/vendor 版本及工具链锁文件摘要。[Host 版本审核](compatibility/host-runtime.mjs)拒绝未审核的 Host 或 vendor 版本。产物清单禁用生命周期脚本、固定运行时依赖，并在 peer 候选中显式允许已审核的 Host 和 vendor 预发行版本。产物移除已退役的 `dsh-invariants` 依赖。构建覆盖不修改保留的清单与源码文件。

当前审核面向 Host `0.2.2-rc.2`，保留上游版本与固定修订。默认构建使用已构建的 Host 和 Client 检查订阅 RPC 与图片流、账号传输、原生 IM 会话恢复与权限控制、公开数据工具、FFmpeg 和技能管理。桌面、云端 Bot 和单插件构建都会检查各自选中的卡片插件。模拟响应不能证明真实账号可用或在线下载服务可用。

归档的 Codex 兼容构建在 `SOURCE.json` 记录修改：子任务检查与准备仅接受已审核的 Host provider 版本，CLI 仍固定为 `0.153.4`。provider 与 Host adapter 共用 Host 安装的 pi-ai `1.3.0`；复制后的运行时与产物 peer 仅接受该精确版本。覆盖检查保留的 provider 模块和目录测试的 SHA-256。复制后的检查使用当前模型目录，并通过 GPT-5.6 Luna 验证自定义上下文；不会给已移除的离线模型虚构别名。打包后从 `app.asar.unpacked` 解析 CLI 清单和启动文件。保留的上游文件不变；源码文本不符合预期时，补丁失败，而非静默跳过。

归档的 Codex 订阅模型仅在连接了 Codex OAuth 账号时出现在模型选择器中。Muse 登录不授予订阅供应商的访问权限；断开 Codex 后，下次查询列表会隐藏其模型。其模型菜单与固定分组标题在浅色和深色模式下均使用主题的不透明底色。私有构建补丁把菜单放进 portal，用 CSS 锚点放在触发按钮上方并保持在窗口内，每次显示一个面板；输入框旁的额度详情也用同样方式跟随按钮。补丁保留模型、推理等级、速度与输出详略操作，并在 `SOURCE.json` 中记录这些配置。

桌面面板还会把运行时已注册的 MCP 工具列为只读连接。兼容覆盖不会把凭据、环境变量值或私有启动参数复制到列表中。

## 兼容性与桌面集成

`dsh-skill-mcp-panel` 固定于上游 2.3.5。它通过 Web 侧栏管理当前 profile 的技能和 MCP 服务配置。随桌面应用打包的产物移除上游 `dsh-panel` 可执行入口，并禁用自动安装全局 CLI：Desktop 只通过 `dsh` profile 启动受支持的 Node 应用。启用时不会调用 npm 或写入应用目录；隔离构建在只读目录下加载生成的面板，并确认技能和 MCP 注册仍然存在。面板网关负责配置 MCP 连接，实际 MCP 客户端仍为 `@deepseek-ai/dsh-mcp-client`。隔离构建会运行保留的模型、网关、插槽与图标检查。

Skill / MCP 面板使用当前内置版本，不检查上游版本，也不显示插件更新提示。兼容更新接口仅返回已安装版本，不发起网络请求。技能和 MCP 管理功能保持可用。

Muse 面板及其嵌套技能提供方排除共享用户目录 `~/.agents/skills`，也不使用 `DSH_AGENTS_HOME` 指定的共享目录。为编程助手安装在其中的技能不会出现在 Muse 的管理列表或嵌套目录中。Muse 自有用户技能和明确引用的工作区技能仍然可用，共享技能文件保持不变。Host 文件系统提供方另行将发现范围限制在产品配置的根目录内。

面板识别工作区的 `.muse/skills`、`.dsh/skills` 与 `.agents/skills` 目录，导入继续使用原有全局或工作区保存位置。格式校验和文件事务成功后，新增的结果字段 `status: saved` 与 `discovery: ready | pending | unavailable` 分别表示文件已保存和当前会话的发现状态。尚未发现或无法检查时，浏览器保留对应的中英文提示，不会误报格式错误或删除已保存文件。真正的写入失败仍只回滚本批新建目标；此改动不能还原旧版本已经删除的文件。

构建脚本导入每个生成的 Host 入口。归档的 Codex 构建针对当前 DSH API 和 pi-ai 1.3.0 执行 26 项保留的上游检查，包括模型准备和已认证传输校验；上游注册上下文是测试替身，而非完整桌面 Loader。另有八项 Codex 检查加载真实 provider、Host adapter 和 CLI，通过模拟对端验证订阅 SSE 与子任务认证传输，并拒绝运行时版本偏移及错误的归档路径。FFmpeg 执行 89 项保留的检查。构建测试检查导出产物文件，并验证同一平台下两个全新临时目录生成的默认桌面插件压缩包均逐字节一致。这不代表跨平台或整个安装包逐字节一致。

归档的 Codex 构建还在缺少可选 CLI 的情况下，通过真实 Loader、Settings、本地凭据、LLM、Web、工具与子代理提供方加载产物，检查实际 Cordis 候选配置回调、账号 RPC、重启后的设置保留、卸载和零外网请求。必跑的 Client 产物检查使用当前 Cordis、React、slot 与基础组件挂载账号设置和模型选择器，执行登录命令、模型选择与卸载验证。已记录的 Session 场景覆盖真实订阅图片工具及其未登录账号的拒绝结果。

[桌面打包入口](../../apps/desktop/scripts/package-target.ts)在 S6 步骤构建两份清单中启用桌面的条目，并将压缩包放在第一方打包输入旁。[包集合准备](../../apps/desktop/scripts/prepare-package-set.ts)将[源码插件包名](../../apps/desktop/src/core-package-set.ts)选为显式根，并拒绝注册表替代。桌面开发启动同样构建并暂存其中启用桌面的条目。打包不等于启用：发布仍须通过真实桌面 Host/Client 烟测。账号登录、收费请求和真实媒体编码不在这些免密构建检查范围内。

Market 的 HTTP 界面不适用于无端口的桌面传输。归档的 Codex 构建使用可选的 connection fetch 传输，不要求 Web 服务器。FFmpeg 需要产品配置编码器路径。压缩包存在不代表功能已启用。

### 订阅供应商

默认 Desktop 源码清单选择 [dsh-plugin-subscriptions](dsh-plugin-subscriptions/README.md)，其 MIT 发行版固定于 [sources.json](sources.json)。私有构建覆盖层将保留的 Host 和 Client 入口适配到已审核的 DSH 运行时；已安装用户 profile 与凭据不作为构建输入。旧 `dsh-codex-subscription` 源码仍保留，默认 Desktop 构建不选用它。

订阅用量入口通过构建覆盖层使用每实例独立的 CSS 锚点，不再依赖已移除的 `useAnchoredPosition` 基础组件。Client 产物检查会实际挂载有账号和无账号的入口，并验证面板关闭与卸载。

覆盖层还给 `/fast` 指令加上菜单名「速度」和仪表盘图标；它的说明，以及当前模型没有快速档时的提示，都不再提供应商名。Client 产物检查会用中英文读取这一行，并确认卸载后它被移除。

桌面构建里，订阅插件的图片和视频工具无论加载顺序都注册为 `dsh_subscriptions_image_generate` 和 `dsh_subscriptions_video_generate`。`image_generate` 和 `video_generate` 归 Muse 账号插件。参见[工具名迁移指南](../../docs/upgrade-guide/v0.2.2-rc.2/muse-subscription-tool-names/guide.zh.md)。

订阅运行产物仅导出 JavaScript，不发布 TypeScript 声明文件。保留的上游 TypeScript 源码保持不变。归档恢复构建保留旧 Codex native-CLI 子代理路径；替换插件使用普通 DSH 子代理。旧画板、PSD、标注与增强偏好不直接迁移。

[订阅迁移指南](../../docs/upgrade-guide/v0.2.2-rc.1/muse-subscriptions/guide.zh.md)说明账号存储、保留的会话历史，以及旧增强预览与标注数据。导入失败会持久记录 `manual-login-required`，要求用户主动登录；标记无法保存时，状态明确提示重启后可能重试自动导入。新供应商注册、图片附件、真实账号访问和成功推理分别验收；只有压缩包不能证明这些结果。

### Muse 远程桌面与飞书

`@wenbin_wb/dsh-bridge` 保留上游 2.12.1 版本及 [sources.json](sources.json) 中的固定修订，并保留 MIT 署名。[规范化记录](dsh-bridge/MUSE_SOURCE_NORMALIZATION.json)记录了 21 个规范化尾部空白或文件末尾换行的文本文件的上游与本地 SHA-256。[审核后的覆盖](compatibility/bridge-desktop.mjs)固定该记录，在打包前检查每个规范化文件及保留模块，并将记录写入 `SOURCE.json`。其桌面产物仅保留账号隧道模块，不包含旧飞书 Host、Client、网关、会话桥、文件工具和 SDK。根入口明确报错并引导 IM 使用者改用 `@xmanrui/dsh-im`；`./client` 不再提供，`./remote` 继续提供账号绑定的桌面访问。默认 bundle 挂载规范名称的原生 IM 提供方。产物还排除上游应用 bin、局域网代理、独立隧道服务端、Cloudflare、自更新和上游密码/二维码认证。

远程 provider 复用 `CustomTunnelClient` 的连接建立和原生 WebSocket 升级处理。Muse 适配器直接流式转发原生字节，不积累完整数据帧，包含 Host Ping 和浏览器 Pong；同时提供账号/设备认证、流式 HTTP 上传与下载、逐块确认、取消、按配置间隔持续重连和等待完成的关闭。本地传输测试覆盖二进制上传、Range 响应、不完整原生数据帧、`/api/remote.mux` 心跳往返、取消及凭证拒绝。握手在安装 UUID 之外增加电脑名称和操作系统。云端 relay 验证账号，把每个浏览器标签页路由到其选择的安装，并保持其他电脑连接；桌面仅转发至自身回环 Host。这是一条私有出站连接，不创建公共隧道域名。

`@xmanrui/dsh-im` 提供原生 IM机器人设置、飞书实时过程卡和通道管理。[sources.json](sources.json) 固定其 MIT 源码。[IM 适配层](compatibility/im-desktop.mjs) 在私有暂存区构建上游 Host 和 Client，并在根入口放置 Muse 导入器。空 bundle patch 避免建立第二个 Host 连接。旧 PGZXB 源码以 `desktop: false` 保留，不再激活。账号远程访问继续使用桥接包独立的 `./remote` 提供方。Muse Desktop 产品补丁停用 `feishu-channel` 和 `feishu`。原生 IM 提供方保留在安装包中，不启动，也不显示其设置页。DS Bot 单独管理自己的 IM 连接。嵌入的飞书设置页以单列显示状态错误与诊断，管理接口提示使用 Muse 名称。

自定义桌面构建如需使用原生飞书，请启用 `feishu-channel` 并保持旧的 `feishu` 设置条目停用。将 `feishu-channel.config.deliveryHttp` 设为 `false` 可关闭主动投递的 HTTP 路由，同时保留飞书连接与回复。要把原生 IM 的聊天转给 DS Bot，请配置 [Bot 的飞书绑定](ds-bot/README.md#use-dsh-im-for-im)。

导入器通过 Host 凭据服务迁移已启用的旧凭证；只有真实已授权消息证明旧聊天对应的发送者后才导入私聊绑定。原文件和完整旧消息认领记录保留。只有原生 `dsh-im` 接收飞书消息和卡片回调，旧数据迁移不参与这些事件的授权。消息和卡片操作使用原生 IM 设置中保存的访问策略，不再叠加旧群名单或私聊名单限制。群消息仍须精确 @ 当前机器人，已登记的主人保留原生特权访问。已有原生 IM 机器人不会被覆盖。没有旧凭证时仍可使用原生 IM 设置。未绑定 Bot 时，普通 Muse 会话处理收到的消息。现有聊天键、Session ID、模型选择、工作区绑定，以及持久化的消息认领和话题回复记录继续使用。详见[迁移指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-im-channel/guide.zh.md)。

获准发送消息的成员无需命令权限，即可回答自己发起任务的提问，包括自定义答案。其他用户会收到明确提示，不能代答该问题。管理按钮仍要求命令权限。群访问策略设为开放只允许消息接入，不改变 Agent 的工具权限或沙箱设置。

同一飞书机器人的私聊和群聊都使用其 IM 设置中选择的工作区。各聊天共享该目录的文件和素材，但分别保存 Session 历史。启动时会清除单个聊天的工作区覆盖，并解除 Session 工作目录与机器人工作区不同的绑定；目录匹配的绑定保留原 Session ID。后续对话命令不能重新建立私有目录覆盖，也不能绑定其他聊天当前使用的 Session。选择其他机器人工作区后，其所有聊天的后续工作都使用新目录。旧 Session 日志与文件留在原位置，适配层不会搬迁。

Muse 包装层和原生飞书插件显式声明 `sessions`、`sessionPersistence` 依赖，使工作区校验可以读取活跃或已持久化的 Session 头部信息。隔离 IM 检查以离线平台传输验证迁移、真实 Loader 和 Agent API、群提及、控制归属及原 Session 历史恢复。服务访问受限的 Cordis 插件通过真实 Host gateway 新建私聊和群聊 Session，验证两者使用同一所选工作区且历史独立；缺少依赖的反例会在请求模型前拒绝未声明的 Session 访问。构建检查比较两份完整 tarball，核对原生 Client 和许可证，并确认保留的上游文件未被改动。这些检查不认证真实机器人，也不能证明租户权限已配置。

### 普通会话卡片

桌面默认配置常驻原生 `ask_user_question`，无需通过 Tool Search 查找。内置的 [Deep View](deep-view/README.md) 插件提供 `show_view`，用于展示表格、图表、选项和表单。交互回答通过所属会话返回。源码记录保留公开 fork 和上游修订。独立构建使用当前运行时检查 Host 和浏览器入口。

[私有 Host 覆盖](compatibility/deep-view-host.mjs)将 Deep View 适配到已审阅 Host 的 Agent Registry API。只有 Registry 中确切的活跃根 Agent 可以创建交互卡片；回答投递前还会确认解析出的 Agent 对应请求中的 Session。暂存清单保留原有 DSH engine 范围，并显式接受已审阅的 Host 版本；原生兼容检查无需豁免。覆盖层已审阅的输入摘要必须与维护中的源码清单一致。构建使用真实 Agent Registry 和 AgentLoop、隔离数据且不请求外部模型来验证这些检查；保留的上游文件及源码哈希保持不变。

独立的 [Skill 进化插件](muse-skill-evolution/README.zh.md)复盘新完成的工具任务，创建自有技能并保留提案及回退版本。原生持久化复盘会话使用任务所选模型。其 README 说明复盘限制、正常模型用量及文件权限。

云端 Bot 包含 [Visualize](dsh-visualize/README.md)，可通过 `visualize` 展示交互式 HTML 卡片及独立页面。默认桌面安装包不包含该插件。若自定义配置在桌面应用中加载该插件，页面会在对话内展开，因为桌面应用禁止 Blob 弹窗。Web 可另开标签页。卡片按钮可以填入所属会话的输入框，由用户发送草稿；已有草稿和附件会保留。卡片更新限制在所属 Session 内。操作系统主目录下的存储路径使用可跨平台解析的 `~/` 别名。Windows 原子保存仅对 `EPERM` 或 `EBUSY` 重命名错误重试，最多尝试五次，耗尽次数后保留原始错误。若文件提交后保存中断，错误回执分别说明片段和图片清单的状态；再次修改前应读取回执路径，不盲目重复旧替换。

### Muse Bot

桌面和独立云端 Bot 配置都包含 DS Bot 工作区。[桌面兼容层](compatibility/muse-bot-desktop.mjs)只接受已评审的版本和 Muse 的组合补丁，排除上游的网页搜索组件、`bin/` 诊断脚本和 `@deepseek-ai/dsh-web` 对等依赖。[`MUSE_SOURCE.json`](ds-bot/MUSE_SOURCE.json) 列出 Muse 改动的文件及原因。

桌面端将历史资产卡和剪辑卡显示为只读摘要，列出项目文件夹名和已记录的集号。客户端不调用旧版接口、不请求媒体，也不加载编辑器。在仍支持这两类卡片的 Host 上，若相应接口不存在，卡片也会转为只读摘要。资产选择未确认时，须重新读取已保存的结果才能引用图片。

移除 IM 连接时，DS Bot 先保存移除结果，再停止适配器、清理本地状态和凭据。保存失败时，原连接和凭据都保留。保存成功后即使清理失败，连接也不会恢复。可在**设置 → IM** 中选择**重试**继续清理。DS Bot 会保留其他 IM 连接仍在使用的密钥，以及移除连接后更新过的密钥。

停止主会话时，同时中断关联工作，无需等待子任务确认取消。查看运行中的分段时，聚焦停止按钮后按回车或用鼠标点击都能停止，在输入框按回车不会追加消息。工具调用出错、整轮失败或取消都会打断定时任务的连续空转计数。

Muse 付款请求仅限登录本人答复。退出或重新登录会撤回待付卡、清除收件箱中的金额并使已排队的答复失效。刷新同一次登录不会撤卡，普通提问继续保留。配对设备和远程客户端看不到付款卡，收件箱计数也不包含付款项。

仓库中的 `client.js` 由 Muse 的 `src/client` 生成，供链接源码的环境使用。打包时会在临时目录重新生成。`pnpm run verify-plugin-clients` 属于 hygiene、静态 CI 和 check-all 聚合检查，它在链接工具链依赖的全新副本中，分别重新生成 ds-bot 的 `client.js`、`office.js`、生成的更新说明和 deep-view 的 `client.js`，仓库中的文件不一致时失败；此时用同一套依赖在该插件中运行 `npm run build` 并提交结果。`pnpm --dir third_party/plugins/toolchain run test:bot` 检查兼容层和打包结果。Bot 数据位于 Harness 主目录的 `bot` 目录；此前 Muse Bot 留在 `muse-bot` 中的数据保持原样，不做迁移。

通过客户端 ID 元数据文档登录的连接器出示的是上游的 `https://dsbot.app/oauth/client.json`，因此授权页显示 DS Bot。[`muse-oauth-client.json`](compatibility/muse-oauth-client.json) 是 Muse 自己的文档。将它原样部署到其 `client_id` 地址后，在[组合补丁](ds-bot/cordis.patch.yml)和桌面兼容层的 Bot 行中把 `oauthClientDocument` 设为该地址。此后新的登录使用它；此前已登录的连接器继续用登录时的文档刷新。

### 红果公开数据

`muse-hongguo-search` 保留恢复的 0.1.0 MIT 源码、[恢复记录](muse-hongguo-search/RECOVERY.md)及不可变的原发行包。原开发提交未恢复；`sources.json` 固定已核实的原包 SHA-256。[Host 覆盖](compatibility/hongguo-host.mjs)核验已审查的文件清单，记录本地指标处理改动，增加经过测试的精确 tools peer，并关闭全局启用。标准、PTC、创造、短剧和编辑预设各自在自己的作用域启用四个工具；极简模式不提供红果工具。

搜索、详情、榜单与收藏筛选读取官方公开数据页，不需要 key 或 Cookie，也无需用户初始配置。榜单卡片的身份经过核验后，即使展示指标缺失也会保留。每次观察分别保留收藏、点赞、热度及字段缺失原因；结果分别报告分页覆盖和指标覆盖。搜索覆盖首屏窗口，榜单覆盖所选公开榜单，不能冒充全平台片库。网站请求保持串行、限速、缓存并支持取消；访问限制明确报错。插件不下载视频。离线回归及真实 Host 注册、规范结果、提示词发现、输入拒绝、取消和卸载检查随打包运行。`test:hongguo` 检查两个全新目录生成的压缩包一致；实站可用性另行只读检查。

### 七猫公开数据

Muse 自有的[七猫插件](muse-qimao-data/README.zh.md)使用 `parse5` 读取公开元数据，不执行网页脚本。作用域内工具提供已核验的榜单窗口、带筛选的书库分页、这些结果范围内的有限搜索及书籍详情；缺失指标保留未知。安装包保留 MIT 参考代码署名，通过自有源码清单进入 Desktop，无需从注册表替换包或全局启用工具。

### 选材快照与报告

Muse 自有的[选材研究插件](muse-source-research/README.zh.md)调用经过审查的元数据 client，将完整结果保存为工作区内不可变的版本化文件。比较保留缺失值、原始观察时间、采集范围及指标名称。报告标明输入快照和覆盖情况；旧文件明确标为导入证据。

作品映射提案将两端来源引用和证据哈希绑定到人审。确认、拒绝和待核实的决定保留版本历史。报告可以引用这些决定，不据此推断全平台不存在改编或续作。

### Muse 本地工具

在仓库根目录通过独立[构建脚本](build-downloads.mjs)打包自有下载 bundle：

```sh
node third_party/plugins/build-downloads.mjs --out .artifacts/download-plugins
```

标准、PTC、创造、短剧和编辑预设在各自的智能体作用域内启用 `hongguo_download_info`、`hongguo_download`、`reverse_skill`、`reverse_analyze`、`fanqie_download_info` 和 `fanqie_download`；极简预设不提供这些工具。桌面预设均不加载 `muse-douyin-download`；桌面只通过 [Muse 账号包](../../packages/host/muse-account/README.zh.md#data-station-douyin-downloads)的数据站 `douyin_download` 工具下载抖音视频。工具以发起调用的会话工作区为输出位置。通过 `dsh plugin --profile headless add <tarball>` 安装压缩包会在该 profile 启用对应 bundle 补丁；构建新的桌面发行版则通过预设组合内置它们。

下载 bundle 打包支持 npm 与 pnpm 的生命周期入口；生命周期入口为原生程序时，解析已安装 pnpm 的 JavaScript bin 或 Corepack 启动器，并通过包管理器环境禁用生命周期脚本。Node 打包器不会将原生 pnpm 程序当成 JavaScript；桌面进程编排可以不经过 shell 直接运行该程序。`node --test third_party/plugins/download-pack.test.mjs` 使用已安装的 JavaScript 启动器和 pnpm 的实际生命周期入口分别验证所有自有压缩包，检查凭证文件排除规则，并保持源码清单不变。Node tar 解析器按精确 Unicode 路径读取归档成员。逆向与番茄压缩包必须包含 `SOURCE.json` 声明的文件，且 SHA-256 完全一致；npm 排除的上游 `.gitignore` 元数据除外。

红果默认使用用户提供源码的原接口，并接受多部系列 ID。操作者必须按包内文档配置原始 `config.json`、`devices.json` 和可用的签名服务。缺少原源配置会明确失败，公开试看集不代表全集可用。抖音接受用户指定的视频链接列表，对每个下载运行 FFmpeg 验证，并报告被拦截或部分完成的批次。视频列表本身不代表已覆盖整部剧；平台登录或验证在 Muse 内置浏览器面板中完成，不使用外部 profile 或 Cookie 文件导入。

抖音下载任务归属到 Session，在 runner 重启后保留。[插件参考](muse-douyin-download/README.zh.md)说明回执核对、显式恢复及未完成状态；[升级指南](../../docs/upgrade-guide/v0.2.1-alpha.1/muse-download-tasks/guide.zh.md)说明自定义组合及配套 Desktop 协议要求。

绿泡泡整剧 job 保留已有逐集 manifest 和原始对账 key。[插件参考](muse-lvpaopao/README.zh.md)区分本地进度与来源可用性；取得新的播放信息仍需要符合要求且已登录的微信运行环境。

## 许可证

再分发前请阅读各自保留的上游许可证和声明。构建保留 Codex PSD 编解码器声明，并包含内嵌 Heroicons 的完整许可证。运行时依赖在打包后的依赖图中保留各自许可证。Muse Med 不宣称这些项目由本团队创作或得到其背书。
