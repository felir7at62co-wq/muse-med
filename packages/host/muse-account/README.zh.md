---
description: "登录 MUSE，使用账号授权的模型、网页搜索、云语音和桌面服务。"
kind: "package-reference"
---

# @deepseek-ai/dsh-muse-account

[English](README.md) | 中文

## 概述

用户可以在桌面版设置中登录 MUSE，无需在模型会话中输入密码。通过已配置的 Muse 网关，使用账号模型目录、可选网页搜索、云转写、意见反馈、数据站抖音下载和桌面远程访问。账号凭据保留在 Host 存储中。

## 目录

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Muse Desktop 在空白首启时先提供 MUSE 登录，再检查模型配置；选择**稍后登录**仍可从侧栏和**设置 → MUSE 账号**进入。打开页面时会刷新模型目录；点击**验证状态**可向网关确认账号身份。账号页面直接发起飞书浏览器登录，不提供用户名、密码或注册表单。同一登录会话会加载网页版模型目录，并用于模型调用和语音转写。新配置自动选择首个 Muse 模型；未配置自身凭据的旧直连默认路由会选择对应的 Muse 路由。模型设置仍可添加自定义提供方和凭据，已配置凭据的自定义默认模型会保留。退出登录只撤下 Muse 模型。官方 DeepSeek 路由和 GLM-5.3 模型在两种传输方式下都显式配置思考协议和必需的 `reasoning_content` 字段，不依赖从代理 URL 猜测上游提供方。智谱官方 GLM-5.3 请求在启用思考时，通过 `clear_thinking: false` 保留历史思考，有工具时发送 `tool_stream: true`，让工具参数可以增量返回。

每次目录刷新成功后以及 Agent 创建期间，Muse 可以把未配置自身凭据的直连选择替换为同一模型的 Muse 路由。提交时，完整的提供方、模型和显式推理选择仍须与此前观察一致；账号变化、个人在设置里保存了密钥、模型或显式推理档位不可用，或较新的选择都会阻止替换。只有进程环境变量提供的密钥（例如 `DEEPSEEK_API_KEY`）不算个人自己的密钥，会改用 Muse 路由。修复仅记录供后续步骤使用的模型选择。已经组装的请求保留捕获的路由及其正常凭据错误；重试前请刷新目录或显式选择 Muse 模型。登录账号的目录还在加载时创建的新 Agent 最多等待 5 秒，再做上述修复。内置默认路由 `deepseek-official` 上的请求，若个人没有保存密钥、又没有可替代的 Muse 路由，就不会发出：没人登录时以请先登录的提示结束，已登录时以模型列表还没加载出来的提示结束。

在提供个人详情接口的网关中，账号页面展示当前资料、分配的 Muse 分组，以及在授权登录时同步的飞书部门路径。目录权限缺失与同步不可用会明确显示。Token 用量支持今日、近七天、近三十天或全部已记录历史，提供按模型与按日汇总，以及分页请求明细。输入数量包含缓存输入，缓存与推理数量同时单独展示。请求明细中，供应商未提供的计数保持未知，不会显示为零。

Host 首先探测本人 `/api/muse/identity` 能力。有效的版本一身份选择 account-data-v1，不会请求其他协议的详情接口。无法识别的探测结果选择完整个人详情 API，其服务失败仍按失败处理。声称版本一但字段无效的身份会被拒绝，鉴权或频率限制响应也不会切换协议。可选的 `/api/muse/profile` 提供个人资料、管理员分配的 Muse 分组和账号级飞书部门路径，网关的组织同步提供时还带飞书职位和直属上级姓名；其账号 ID 与用户名必须匹配已认证身份。资料接口返回 HTTP 404 时，个人资料和 Muse 分组保持不可用；缺失不表示没有分组。Host 读取 `/api/workbench?scope=self&from=…&to=…`，核对唯一成员身份，并丢弃任务和制作内容。没有个人资料时使用其中的部门路径，个人资料中的组织信息优先。工作间接口返回 HTTP 404 时，该能力保持不可用；有效的空路径表示未分配部门。读取期间账号变化会拒绝交付原账号的结果。

账号级组织聚合超过 100 个部门时，整个组织投影标记为不可用，不展示截断后的列表，也不阻止资料、Muse 分组和用量读取。完整响应仍受 4 MiB 上限约束。

工作间的服务器中转已记录历史是独立的累计摘要，不受所选请求明细区间影响。其范围从账号创建和记录起点中较晚的北京时间日期开始，覆盖可用日志，并非自注册以来的完整供应商账单。先复用近三十天查询，再以连续、不重叠、每段至多三十天且固定最终日期的窗口读取更早历史。整个读取共用 `requestTimeoutMs` 截止时限；记录元数据变化、无效区间和后续窗口不完整都会被拒绝。缺失用量元数据或统计不可用时省略历史摘要，仍保留有效部门。可空计数保持未知，整数溢出不会生成舍入后的总数，覆盖受限状态明确保留，写入失败标记为降级。历史摘要与独立请求明细账本存在重叠，两者不能相加。

请求明细账本覆盖经网关中转的请求，采用含首尾日期的 UTC 区间，并保留可空的供应商计数和账本状态。其全区间汇总与按游标分页的请求记录分别保留；游标翻页会保留成功响应中的日期，跨 UTC 午夜也不改变区间。该账本支持今日、近七天和近三十天；全部历史翻页查询返回 `muse-account/unsupported-period`。使用 account-data-v1 时，`museAccount.details` 只返回身份、个人资料和工作间数据，不读取该账本；单独的 `museAccount.usage` Remote 用同一已保存登录和修订检查读取一页 `/api/muse/usage`，账本读取慢时既不拖慢个人资料，也不拖慢其调用方。

浏览器登录只打开已配置 Muse 源地址下精确的桌面授权或飞书入口网址，拒绝额外查询参数和片段。Host 请求 `provider=feishu`；启用飞书的网关直接跳转飞书官方授权 UI，随后用户在 MUSE 页面核对桌面端设备码并确认设备。不支持飞书的网关保留原授权网址，新网关也为未提交 provider 字段的旧客户端保留该网址。短期授权兑换成独立的桌面会话。兑换密钥仅保留在 Host 内存，不进入界面、浏览器 URL、Agent 或会话日志。Host 验证身份并写入既有的、绑定源地址的会话文件，再报告成功。发起、检查与取消按顺序执行；密码登录和退出先收取取消结果。已保存的登录复用密码登录的模型、语音与桌面远程访问服务。网关重启或兑换结果丢失时需要重新发起。使用浏览器按钮前须部署对应账号网关接口；旧认证接口继续供现有消费者使用。

账号认证并保存 session 后，即使紧接着的桌面连接或模型目录刷新失败，桌面端仍报告登录成功。读取账号状态时同样以账号控制器返回的本地状态或显式验证结果为准；刷新失败会分别记录，后台定时刷新可继续重试。模型目录返回 401 时，只撤下 Muse 路由，不删除账号 session。只有显式账号验证负责确认并清除无效 session。账号请求收到 HTTP 502、503 或 504（网关重启期间由其代理返回）时，与连接失败一样报告 `muse-account/gateway-unavailable`；操作本身不处理的其他状态报告 `muse-account/gateway-rejected`。

供应商密钥不会到达桌面端。每次 Muse 模型请求都带着已登录的 session 发往账号网关中转，由网关用只保存在服务器上的密钥调用供应商。模型目录请求不协商其他传输方式；目录响应中若带有供应商地址或凭据字段，会不经读取直接丢弃。每次目录刷新（包括启动时和未登录时）都会先删除旧版桌面端在 `session.json` 旁保存的 `model-access.json`；除文件不存在外的文件系统错误会使该次刷新失败。旧版已下载的密钥在供应商处轮换之前仍然有效。

付费网关调用带上额度账本的报表标签，它们只说明钱花在哪里：付款人始终是已登录账号。发往账号中转的对话请求发送 `x-muse-session`（Session id 的 SHA-256 十六进制），Host 的 `museCallLabels` 服务（DS Bot）说出该 Session 所属的 Bot 时，再发送 `x-muse-bot-id`（原样的 id；含 `A–Z a–z 0–9 _ . : -` 以外的字符或超过 64 个字符时用其 SHA-256 十六进制）和 `x-muse-bot-name`（百分号编码，去掉控制字符，最多 40 个字符、编码后最多 400 字节）。生成提交带同样的标签，视频批次的每个镜头另加 `x-muse-batch`。管理台读取（`muse_script_fetch`、`muse_console_read`）和剧壳读取（`drama_script_search`、`drama_script_download`）只带 `x-muse-bot-id` 和 `x-muse-bot-name`，所以管理台对照考试名单列出的阅卷 Bot 读得到名单拦下的剧本。其他路由收不到这些标签，外部贡献的同名值会被替换。转写和网页搜索请求不带标签。

模型拒绝与取消流只提供固定诊断，以及可用的错误类别、HTTP 状态和重试延迟。账号网关的额度账本拒绝保留网关自己的话：账号路由上的 HTTP 402（网关把供应商的 402 改答成 503）变成 `MUSE_QUOTA_EXHAUSTED`，原样保留网关那句写明找谁加额度的中文；这句话缺失、超过 200 个字符、不含「额度」或带控制字符时，换成一句固定中文。只有一种例外会写出模型名：账号网关回 503、并用它自己的那两句话说公司在某个模型上的额度用完了或供应商没有它的通道时，诊断从这句话里的两个模型编号（这个模型和建议换用的模型）重新拼出来；其他任何说法照旧是固定文字。请求根本没连上的 `TRANSPORT` 失败（适配器会标上 `UND_ERR_CONNECT_TIMEOUT` 这类代码）会说明连不上模型服务器并写出该代码，不再说成连接中断。对于供应商失败，Host 诊断日志只记录 provider、model、错误类别、HTTP 状态和有长度限制的供应商请求 ID；供应商错误原文、凭据、Authorization 标头、诊断请求标识和异常原因链不会进入会话日志。不属于固定类别的失败会变成 `UNKNOWN`，Host 日志随即记录一条警告，包含 provider、model、来源、错误类名和大写下划线形式的错误码。对于抛出的值，警告还附上其消息的第一行：在第一个引号之前截断，去掉 24 个及以上令牌字符组成的不透明串，最多 160 个字符，因此回复文本和工具参数不会进入日志。成功的模型内容与重放元数据保持原样。工具参数不是有效 JSON 的回复保留 `INVALID_TOOL_ARGUMENTS`；该回复中的工具都没有运行，因此路由的重试策略可以重新发送请求。内容安全拒绝保留 `CONTENT_FILTER`，不会变成暂时性重试类别；诊断用中文说明是剧变内容审核拒收，适配器的固定结尾给出时写明「第 N 张图」或「文字」，并说明重发前要改什么。请求大小被拒保留 `REQUEST_TOO_LARGE`，同样不重试；适配器结尾给出时，诊断以 MB 写明网关上限，或供应商拒收的请求大小。

Muse 账号模型在当前供应商的有界重试结束后，遇到已归类的额度、限流、服务、超时、连接或空响应故障，会在同一轮次依次尝试其他已授权且可选择的供应商，每个供应商最多选择一个模型；同一模型优先，其次同系列模型。候选须支持当前完整会话中的图片、原模型的上下文容量、显式输出上限及显式思考档位。每次切换都记录正常模型选择并在新步骤重新组装提示词和工具，失败流不会执行其中的工具调用。候选耗尽后会停止并报告错误。账号注销、用户取消、额度账本拒绝（所有模型花的是同一笔钱）、账号或供应商认证失败、内容安全拒绝、无效请求、结果不确定的准入和请求截止不会触发切换；个人配置的供应商不会被自动选用。

按需启用的 DeepSeek V4.1 Flash 统一中转只向已配置的 Muse 源发送 `x-muse-model-session`，值为 Session ID 的 SHA-256 摘要。网关为此模型选择剧变或百炼。网关无法完成请求时，Flash 统一入口、`jubian-pro` 和 `jubian-tested` 保留所选模型。

每次 Muse 模型调用生成随机 `client_request_id`。Host 诊断将其会话、提供方、模型与用途关联到可用的、长度受限的响应标识、结束原因及用量。诊断中的 Token 计数只接受非负安全整数；无效字段省略，不改动模型流中的原始数据块。适配器经过公开的请求标头准备 waterfall；仅向已配置 Muse 中转 origin 的请求携带 `x-muse-client-request-id`。诊断不记录消息正文、凭据、完整标头或异常原文；这些请求标识不增加 Session 事件，也不改写重放元数据。客户端标识对应一次准备好的调用，网关的每次 HTTP 尝试另有独立标识。

模型使用账号目录为各模型声明的默认思考档位，直到用户显式选择其他受支持的档位。准备调用时，模型默认档位会进入实际请求日志；没有思考能力的模型不会收到默认思考档位。云映的精确 `gpt-6.1-sol` 模型使用 `max_completion_tokens` 设置输出上限。

`volcengine-ark` 账号路由的 DeepSeek V4.1 Flash `260910` 与 `261017` 模型 ID 支持 `v4-1` 和 `v4.1` 两种版本分隔写法，均使用 `thinking.type`。`alibaba-bailian` 路由的精确 `deepseek-v4.1-flash-1017` 模型 ID 使用 `enable_thinking`。两者均在工具续接中保留助手的 `reasoning_content`，并遵循目录默认思考档位或显式 `off` 选择；各模型支持的档位由账号目录声明。 在 `jubian` 线路上，`deepseek-v4.1-flash` 和 `deepseek-v4.1-flash-abliterated` 把后来的系统提示作为第二条系统消息发送，提示词中途变化时缓存前缀得以保留；它们保持普通请求格式，不带思考参数，缓存命中从 `prompt_tokens_details.cached_tokens` 读取。

网关在目录里标了 `unavailable` 的模型列为 `selectable: false`，描述写着网关给的原因：不再供新的选择，也不作为换路的目标；已经用着它的会话照样能调用。模型菜单只显示账号目录公布的思考档位。云映 GPT-6.1 Sol 支持 `low`、`medium`、`high`、`xhigh` 和 `max`；Gemini 3.1 Pro 支持 `low`、`medium` 和 `high`。会话菜单保留将选择保存为个人默认值的既有行为，不改写服务器目录默认值。Gemini 在传递所选 `reasoning_effort` 时保留 `include_thoughts: true`。指定思考档位不保证供应商每一步都返回可见摘要。目录给某个模型配了一行用途说明（`description`）时，列模型时会带上它，所以 Agent 拿到的模型列表和选择器的悬停提示都会说明这个模型是干什么的；这行说明不会发给线路，没有这个字段的目录照旧列出模型。

目录刷新期间保存的模型选择优先于初始账号默认选择。刷新后的目录仍可使用；无关的设置写入错误仍会使刷新失败。

已有会话中的未配置直连路由可使用 Muse 目录中相同的精确模型。只有本次请求组装的提供方、模型和推理级别仍与当前选择一致，Host 才通过正常模型选择事件和请求头记录切换；用户较新的选择会保留。如果 Muse 不供应该模型，会话会提示用户在模型选择器选择可用的 Muse 模型。

回答评分与任务反馈弹窗通过[账号 UI](../../client/ui-muse-account/README.zh.md)提交到 Muse 意见箱。提交使用桌面保存的账号，并保留分类、本地会话及消息标识。每次提交都注明产品版本、构建版本和操作系统，维护者无需再询问用户所用版本。相关摘录的可选勾选框默认关闭；勾选后只附有限长度的可见请求和回答文字，并移除已知凭据。不发送工具参数、工具结果、思考内容、附件或完整会话日志。意见箱保存凭据经确认后表单才关闭；登录、网络和账号切换失败保留草稿。提交结果不确定时，应先查看意见箱再决定是否重试。管理员在 `/feedback` 查看全部意见，普通用户只能查看自己的意见。

启用 `feedbackTools: true` 后，`muse_feedback_submit` 从实际调用 Agent 的会话提交用户明确提出的问题或建议，`muse_feedback_status` 查询当前登录账号拥有的反馈收据。提交需提供稳定的 `requestId`、标题、类型和正文；相关可见摘录仍默认不附带。结果不确定时保留原编号及完全相同的内容。旧服务器返回的匹配收据仍可确认保存，但会报告不支持重复保护，此时不得再次提交。原编号下若反馈文字或捕获的摘录发生变化，服务器会拒绝并报告冲突。状态结果不含会话正文、附件或处理历史，并移除已知凭据。已保存反馈不代表问题已修复或新版已发布。

用户提出下载请求后，`muse_feedback_download` 根据反馈收据编号和附件索引（0–2）保存一份已有附件。意见箱按现有权限核验读取资格。工作区策略允许时，工具以生成的文件名将最多 2 MiB 保存到调用会话当前的本地工作目录。工具保留已有文件，并返回相对于该目录的路径、字节数和媒体类型。下载的附件应作为不可信的证据处理。

打开 `knowledgeTool` 时，每个 Bot 不用加载就带着 `muse_kb`：`do: "search"`、`"read"`、`"links"` 就是管理台的 `knowledge.list`、`knowledge.read`、`knowledge.links`，带本机保存的账号令牌和发起调用的 Bot 标记，跟 `muse kb` 命令读的是同一套。每页谁能读、在考的剧拦不拦，都由管理台按网页的规则判断，工具本身不带权限。本人的一轮、本人的定时任务和这个账号自己的 Bot 群（`museSpend.whoAsked`：`owner`、`own-schedule`、`account`、`room`）按账号权限读。别的一轮——聊天软件里来的、别人借用这台 Muse、别的群、子代理开的会话、DS Bot 说不清是谁的——带上 `audience=company`，只读全员都能读的页；回包没写 `audience: "company"` 就拒绝（`console-outdated`）；`links` 也拒绝，因为公司图里有人和花费。这个工具只读：Bot 写自己的页照旧是写文件。

打开 `knowledgeGuard` 时（云上 Muse 打开，Muse 桌面端不开），往 `root` 里 `write`、`edit`、`apply_patch` 新加的行如果和被拦的考题原稿相同或写了被拦的考题剧名，就被拒绝；依据是管理台在 `fingerprints` 写的考题指纹文件（[exam-guard.mjs](../../../services/muse-console/exam-guard.mjs)）。路径按符号链接解开以后判断在不在 `root` 里。只看新加的行：一页以前就写了这部剧，这次的修改没加进去，就照常通过。拒绝时只说「这段内容不能写进知识库，请换个写法」；Host 日志记一行 `exam guard held a text`，`where` 写明工具和 `root` 里的路径，另记碰到的管理台条目编号。文件一变就重读；文件不在或读不了时照常放行，Host 只警告一次。这里不查 shell 命令：知识库自己的 git 钩子（[kb-guard](../../../deploy/cloud-muse/kb-guard/kb_guard.py)）查提交的内容。

Muse Desktop 打开 `consoleTools` 时，`muse_console_read` 和 `muse_console_change` 通过管理台的 Muse 接口（`adminConsolePath` + `/muse`）以 `X-Muse-Account-Token` 带上本机保存的账号登录。这两个工具本身不带权限：管理台问账号网关这是谁，再按它自己页面的角色规则决定，所以 Agent 看到的、能改的跟它的人在网页上完全一样。`do: "abilities"` 用白话列出这个账号在管理台能做的一切，做不了的写原因；别的名字就是其中一项能力，参数放 `args`。读的工具不改任何东西；改的工具先让管理台预演（卡片文字由管理台写），经 DS Bot 的 `museSpend.ask` 在本人卡片上问（任何权限模式都问），本人点了才用一次性口令执行那一份预演，中间被别人改过就拒绝，不覆盖。聊天软件里发来的那一轮能看这个账号本来就看得见的，但什么都不改（`museSpend.whoAsked`）。改动都过这张卡：本人亲手打的字、Bot 发起的、定时任务发起的，都先问卡再执行，只有一种例外：主人账号上，记录写明是本人在 Muse 里亲手建的定时任务（在自己的对话里说的、在设置里填的、或者由这样一条定时任务建的）没人看着，照预演直接做（`own-schedule`）。DS Bot 在每条定时任务建好或被改时记下是谁做的；Bot 或聊天软件建的、改过它内容的、记录里没写的，都走卡——没人看着就点不了，等于不改。这个账号自己的 Bot 群聊（成员全是它的 Bot、没有聊天软件写进来）里，由本人在 Muse 里打的话或只由 Bot 们发起的一轮（`room`），不花钱的改动按账号权限直接做、不弹卡并写明；只有本人能批的改动在群里弹不了卡，会被拒并指向这个 Bot 自己的私聊，从群里交定稿或新一版也要到那里确认（主人 2026-11-30 决定）。别的账号的定时任务直接拒绝，连预演都不做；借这台 Muse 的别人、群组里别人发起的、子代理开的会话，以及 DS Bot 说不清是谁的一轮，什么都不改，只能读编辑们选题用的数据（`tasks.candidates`、`data.boards`、`data.reserve`、`data.douyin`，主人 2026-11-30 定）和剧本库（`scripts.list`、`scripts.read`，主人 2026-12-06 定），而且不带人：候选只说什么时候开的工，不说谁开的、对应任务表哪一行；储备里的转写任务留下做到哪、读到第几集、复核为什么不要，去掉谁要转写的、哪个转写端在做、转写端自己写的话；剧本留下它自己的信息、标签、从哪来和要读的那几集正文，去掉谁交的、谁在做、各版本、相关剧本、来源记录和标签改动记录。「谁要的」在读能力清单之前就判定，所以这种轮次看不到清单、看不到登录者的姓名和角色，也没法从哪些名字被拒猜出这个账号有什么能力：除选题数据以外，不管问什么都回同一句。只有本人能批准的那种，人不在就拒绝。经这里做的意见改动带 `x-muse-via: muse` 交给网关，处理历史里记「经 Muse」，这个头不给任何权限。每提交一笔意见改动，Host 日志里记一行 info（`event: "muse-console-change"`）：哪个能力、意见编号、`via: "muse"`、谁发起的（`owner`、`own-schedule`、`account` 或 `room`）、有没有弹卡，以及发起的会话和它的 Bot；不记回复、卡片文字和令牌。回包带管理台自己的失败码（`conflict`、`forbidden`、`not-found`、`invalid`、`rate-limited`、`sign-in-required`）和一句下一步，永远不会带登录令牌。

同一选项还提供 `museReleaseStore`，DS Bot 的转写放行在 Host 配置 `transcribeReleaseStore` 为 `service` 时用它读写：`list()` 从 `GET` `adminConsolePath` + `/releases` 按 `since` 一页页读完登录账号的全部放行记录；`append(row)` 经同一地址 `POST` 存一笔，返回管理台实际存下的那一笔，带 `seq`、`account` 和 `receivedAt`。管理台只许追加，记下每一笔是哪个账号发的、几点收到的；同一个 `id` 重发返回原来那一笔，所以重试安全，同一个 `id` 内容不同则为 `conflict`。连不上管理台时抛出客户端的失败码，DS Bot 拒绝那次放行相关的调用，本机不留待补发的记录。

同一个开关还提供 `muse_script_hand_in`：把写好的剧本经 `POST` `adminConsolePath` + `/scripts` 交进管理台的剧本库，新剧本或 `scriptId` 那本的新一版。正文从发起会话工作目录、或 `scriptHandInRoots` 列出的目录里按集的 Markdown 文件读（符号链接不能指到这些目录外面，合计最多 7 MiB），不放进工具参数。集可以逐条写（`episodes`：集号、文件、可选集名），文件按集号命名时也可以写一个 `episode_files`（`dir` 目录、带 `{n}` 的文件名 `pattern`、`from` 到 `to` 的集号范围），展开成同样的列表；两种都写会被拒，找不到的文件连同它的目录（目录也不存在时）一起写进拒绝的话。Muse Desktop 不列目录，根目录仍是工作目录：会话头里只有 `cwd`，不记会话属于哪个工作区。每本都写清从哪来：没有做法的新剧本第一版写 `source`（抖音、红果、绿泡泡视频转剧本，七猫、番茄小说转剧本，原创；剧壳、剧变的剧本走它们自己的导入），转写和小说转剧本再写数据站的 `work`（编号，平台由来源定）；在剧本库某份剧本上做的写 `method`（换梗、改编、精修，或 Muse 自己起的做法名）和 `parent`，来源由管理台从上一版沿用；给已有剧本加一版沿用那本的。缺了就在读文件之前退回，让 Muse 先问用户。另外带上做的 Bot、照实写的标签（受众、题材和自定义标签，工具说明里列了常用受众当参考），本人说了定稿，或整部写完且每一集都整文件复核过，才写 `final`。什么轮次都能交（定时任务、Bot 群、团队 Bot 的回报、子代理、聊天软件、本人一样），不弹卡，也不因为谁发起而拒绝：工具对 Agent 开放，规矩写进工具说明和稿件交付技能，由 Agent 自己判断（主人 2026-12-07 定）。新剧本的初稿和新一版记在这个账号名下、状态待查；定稿会锁住剧本（`final_locked`），只有组长、管理员或主人能撤回（`scripts.unfinal`，在网页上或他们本人在 Muse 里亲手发起的那一轮）。规矩是：交稿前每一集都先用 `continuity` 复核，之后别再改；定稿整部一起交（`scope` 不是 `episodes`）、集号从 1 起连续、每一集的复核都读过整个文件。工具不强制这些，只通过 `museScriptReview.reviewedFiles` 查每个分集文件的复核（桌面稿件工具对文件当前的字节套用「已复核」交付的同一个判断：`continuity` 复核一致、没有未解决的问题、文件和它依据的稿子之后没变；`whole` 表示复核读过整个文件，只做了跨集接缝、重复情节或一段行的复核没有）并在 `reminders` 里每件值得掂量的事写一句（没有有效复核的集和原因；定稿还有部分范围、集号有缺口或复核只读了文件一部分），由 Agent 自己掂量：先补核再交。提醒没消掉还要交的，要主编（或派活的人）看过提醒、在对话里明说可以交，写稿的自己不能替主编点头，主编自己交也要先过一遍隔离复核。提醒里还写哪几集是隔离的只读评审（`continuity`）核过的、哪几集没有（`review.isolated`、`review.without`）。带着提醒交的稿，会把提醒和 `allowedBy`（谁说可以交）一起送给管理台，管理台留在那一版上。同一轮里同样的新剧本（剧名、状态、每集的哈希）再交一次，直接回第一次的回执（`deduplicated`），不再问管理台；同一轮里另一本新剧本照交，但提醒「再交会多一本」；剧本库里已有剧本的新一版由管理台按内容自己去重。复核查询漏掉某集时，将该集号记入 `review.without`。没有这个服务时，提醒里说明复核情况无从查起。`check: true` 给同样的提醒但不交稿，不用写 `title`，写了 `episodes` 就查每个文件的复核；聊天软件那边的拒绝会说明准备好的分集文件留在工作目录里，本人到 Muse 里这个 Bot 自己的私聊交。谁能往哪本里交由管理台决定，它记下是谁交的，从不删；它的拒绝（`final_locked`、`claimed_by_other`、`claim_first`、`archived`、`claim_row_not_moved`、`parent` 或 `scriptId` 不存在、字段不对）都换成白话，超时时提示先去剧本库看一眼再决定要不要重交。打开 `knowledgeGuard` 时，交稿共用它的考题指纹检查：交稿之前，先逐个查每个集文件的全文，再把和文件一起发出的字段（剧名、原剧和它的编号、做法、Bot、各集标题、标签）拼成一段查一次；碰到了就什么都不交，草稿和定稿都一样，对模型只说「这份稿子不能交进剧本库，请换个写法。」，检查自己在日志里记碰到的是哪个文件或 `fields`。指纹文件缺了或用不了时照常交。Muse 桌面端不设 `knowledgeGuard`，什么都不查。某集文件里有写稿过程的残留（`EOF` 这类 heredoc 标记、命令行或 `python` 行、代码块标记、程序代码、工具调用文字）时，什么都不交，写出是哪几行；同一套规则以 `@deepseek-ai/dsh-muse-account/script-contamination` 导出，Office 组合的 Word 导出和交付也用它。

同一个开关还提供 `muse_console_card`：把管理台的一页作为卡片放进聊天给用户看：任务表（`/tasks`，可带 `#t<行号>`）、候选单（`/tasks?view=candidates`）、剧本库、本组在做的剧（`/scripts?who=ours`，剧本库的「我们组的」）、某个剧本（`/scripts/<id>`，可带 `?version=<n>` 和 `#e<集号>`）意见箱（可带 `?id=<编号>`）、项目列表（`/projects`）、按名字打开的某个项目的总览、工作台（`/workbench?p=<名字>`，可带 `&ep=<集号>`）、资产或资产卡页签、剧变项目和每人的剧变余额（`/projects?src=jubian`）某个剧变项目（`/jubian/project?id=<编号>`）或管理员看的服务器状态（`/server`），路径在 `baseUrl` 源站的 `consolePagesPath` 下。工具说明要求模型被问到这些页面时直接给卡，不用文字转述；`muse_console_read` 的说明也让模型在用户要看某一页时开这张卡，不把读到的数据画成表格。这个工具不读也不改任何东西，结果和展示字段只带页面地址和标题。DS Bot 在桌面端 `muse-console` 分区的 webview 里打开该页的嵌入版（`embed=card`），用户按管理台自己的规矩和登录直接操作；在从管理台同一源站打开的网页版（网关的 `/desktop/<设备>/` 转发）里是一个 iframe，用浏览器自己的登录；其他地方卡片是一个链接。本包还提供 `museConsoleSession`（`origin`、`current()`），桌面 Host 从它取已保存的登录交给桌面主进程放进那个分区；登录不会进入工具结果或对话。有三块画成数字小卡而不是整页：`usage`（本人的用量；不填 `person` 时是组长或管理员能看到的总览，走 `usage.overview` 或 `usage.person`）、`quota`（`quota.view`）和 `records`（最新的出图或出片任务，`records.list`）。这三块由工具以用户本人身份读能力，在结果和展示字段里返回 `figures`（合计、每天花费的序列，以及最多八个人、额度持有人或任务；不含提示词），并给出整页地址供卡片全屏时打开；管理台拒绝时工具报失败。

同一个开关还提供 `muse_script_fetch`：把剧本库里一本剧本的某一版存进发起会话的工作目录，给换梗、改编、精修当底子：`底子/<剧名>（剧本<编号>·第<版>版）/第N集.md`，每集一个文件，正文原样。它经管理台的 `scripts.read` 每次 20 集往后翻，第一页就定下版本，翻的过程中新存的版本不会混进来，并核对每集都到了且只到一次。能不能读和网页上一样。同一版已经在文件夹里就直接沿用；同名的其他内容留着不动，新文件夹换带编号的名字，写失败时删掉自己建的文件夹。结果是文件夹路径、集数、每集汉字数（最少、平均、最多和合计）以及以后交稿要写的 `parent`，从不包含正文。在管理台对照考试名单上的剧本不带分集：工具什么都不写，回 state `exam`，`guidance` 里是管理台那句话。

### 账号授权的网页搜索

配置 `webSearch: true` 时，Muse Desktop 选择 `muse` 搜索提供方，`web_fetch` 继续使用现有 `http` 提供方。原有 `web_search` 工具使用已保存的 Muse 会话，把每条查询及可选结果数发送到同源 `/api/web/search` 接口。官方搜索 API Key 保留在服务器，不要求本地 `DEEPSEEK_API_KEY`、模型凭据或 DeepSeek Account 登录。非 Muse profile 保留各自配置的搜索提供方。

搜索拒绝重定向，使用独立的 `searchRequestTimeoutMs` 时限，将网关 JSON 限制为 1 MiB，只返回校验过的来源 URL、标题、摘要片段或 summary 后备文本及日期。工具的来源数量上限仍有效。请求期间退出或切换账号会拒绝该结果。错误使用固定诊断，不包含原始网关响应、凭据值或传输异常，不自动重试。插件卸载会取消并等待在途搜索结束。客户端选择该提供方前，账号网关须先部署对应接口。

账号网关额度账本回的 402，读起来是账本自己的话时（`error_code: quota_exhausted`、最多 200 个字符、含「额度」）按网关原话失败，否则用一句固定中文失败；不会重试。

### 公司媒体

启用 `mediaTools: true` 后，`muse_media_data`、`muse_media_download`、`muse_media_task`、`muse_media_import` 四个延迟加载工具使用当前私密 Muse 登录。`muse_media_download` 只保存 TikTok 和 Bilibili 作品；平台为抖音，或 URL、分享文本中含抖音域名时，在读取登录前以 `douyin-unsupported` 失败，结果引导模型改用 `douyin_download`。桌面默认启用，员工无需填写上游 API Key。匹配的[公司媒体网关](../../../services/muse-media/gateway/README.zh.md)检查公司成员身份、任务归属与按账号限流。权限拒绝不会删除 Muse 登录。每次调用捕获当前登录修订，账号变化后拒绝交付；卸载会取消并等待网络请求和本地辅助进程结束。

云端提交必须携带稳定 `requestId`；结果不确定时查询原任务，不得换编号重新提交。`cloud_saved` 仅表示云端完整保存。`partial` 只公开逐项接受的文件，导入其中一个文件后整个任务仍为部分完成。导入原样使用云端清单中的文件名，包括允许的空格和括号，不做重命名。清单与导入共用同一文件名规则：以 ASCII 字母或数字开头，长度最多 128 个字符，仅含字母、数字、点、下划线、连字符、空格和括号，不含 `..` 或路径分隔符。导入要求发起会话有本机工作区，拒绝只读策略和覆盖已有文件，工作区写入辅助进程通过已配置的操作系统沙箱执行。完整字节数、SHA-256、FFprobe 元数据和 FFmpeg 完整解码通过后才发布文件。元数据和解码通过已配置的受管子进程服务执行，采用相同工作区策略并限制输出。接收辅助进程在私有控制管道上收到这些校验事实后才接受提交。`local_ready` 仅代表一个校验过的图片或视频，同时保留源任务状态和文件覆盖信息；图片不代表视频成功。使用现有 `present` 工具展示返回路径，生成文件卡并进入视频清单。私有辅助进程以内联代码打包，没有公开可执行入口，也不接收账号凭据。

<a id="paid-generation"></a>
### 付费生成

启用 `generationTools: true` 后，八个工具以延迟加载方式注册，使用当前私密 Muse 登录调用网关的 `/api/muse/gen/*` 路由：付费的 `image_generate`、`video_upscale`、`subtitle_erase`、`video_generate` 和 `video_batch`；管理每个 Bot 视频参数的 `video_settings`；读取任务、保存结果的 `generation_job`；以及读写网关视频项目（`/api/muse/video-projects/*`）、不花钱的 `video_project`。供应商和存储凭据只在网关；网关把每个任务记到登录者名下，本人额度用完时以 `quota-exhausted` 拒绝。供应商不可用报告为 `upstream-unavailable`，不算作本人额度。桌面默认启用。该设置要求 `subprocess` 和 `sandboxPolicy` 提供者。

一次生图、画质提升或字幕擦除调用先通过网关签名的存储地址上传指定的工作目录文件，再向网关逐项询价，然后把整次调用的价格交给 Host 的 `museSpend` 规则（DS Bot）判断一次：低于主人门槛直接进行，达到门槛或价格未知时在主人的花钱卡上询问。某项没有价格、但网关给了上限（`cap_fen`，最多扣多少；例如网关量不出源视频时长的画质提升或字幕擦除）时，交给规则的是整次调用最多扣的钱，而不是价格。花钱卡上的那句话写明做什么、模型、条数、各项都有时网关报价用的源视频时长（「按 X 秒计」）和报价，没有报价时写「报价未定，最多 ¥…」；各项计价依据相同时，后面接上网关的计价依据。询价的每一项带 `cap_fen`，画质提升和字幕擦除还带网关报价用的 `source_seconds`（实际扣钱按供应商的输出）；没有价格的 `quote: true` 结果在有上限时带整次调用的 `cap_fen`。五个付费工具通过 `approval.allowMoneyAsks` 登记，在任何权限模式下都会出卡。没有 `museSpend` 时，每次付费调用走普通审批。`quote: true` 的结果带 `submitted: false`，以及来自 `museSpend.preview` 的 `will_ask_card` 和 `card_reason`，说明按这个价格提交此刻会不会询问以及原因（价格未知时总会询问）；原因以「如果提交：」开头，因为花钱规则是按已提交的口吻写的；网关按额度拦截时，还带 `quota`：本月剩余 `left_fen`、按这个价格提交后剩下的 `after_fen`，报价超过剩余额度时附一句说明；价格未知的报价或提交（例如现在的字幕擦除）带 `price_note`，说明价格还没定、不是免费、按大额处理，完成后任务里的花费也可能仍未定价；没有价格的每一项都有上限时，改为说明价格按实际用量算、最多到这个上限，花钱卡和门槛都按上限算；主人没有确认的调用返回 `not-confirmed`，说明没有提交、没有扣费，同一个调用可以原样再发。随后每一项以 `<request_id>-<n>` 提交（只有一项时沿用 `request_id`，它由 1–60 个字母、数字、`-` 或 `_` 组成），并带上 `carded` 标记，供网关记录每日未弹卡花费提醒。提交发出后遇到传输失败、超时、网关未点名的 5xx、读不出或解析不了的 2xx 回复，或 409 `request_conflict`，一律报告为 `uncertain` 而非失败，因为这个编号下可能已有受理并扣费的提交；网关点名的其他拒绝（例如 `gateway_restarting`）表示这次没有收下。工具提示模型用同一编号和相同参数重试，网关会返回原回执。提交类调用报告 `of` 项中有 `accepted` 项被受理，以及 `accepted_fen`，即整次报价 `fen` 中已受理那几项的部分；`not_submitted` 列出这次调用里网关拒绝的项，它们在这次调用里没有扣费；这个编号在更早的调用里用过的话，那次提交可能还在、也可能已扣费，所以指引说用同一个编号读回或用 `generation_job list` 找，绝不换新编号重交；`uncertain` 列出可能已被受理的项；`failures` 对每种失败代码只解释一次。`summary` 用一行中文说明同样的内容；生图还会写明等待期间完成了哪些，以及它们的实际花费和同几项的报价。调用状态为 `submitted`、`partial`、`uncertain` 或 `failed`，只有 `failed` 表示没有任何一项被受理或扣费；同一次 Host 运行中，内容相同的工作目录文件只上传一次并复用其编号，重试的请求体因此保持一致。遇到 `request-conflict` 时，提示模型先用 `generation_job list` 找到先前的任务，不要换编号重交。在提交或等待出图时被停止的调用以带代码的错误 `MUSE_GENERATION_STOPPED` 结束，工具管线在停止后会保留它，里面带着当时的回执：已受理项和它们的任务编号、正在提交的项（记为不确定）和没发出的项。工作目录文件按跟随链接后的真实路径判断，只有在工作目录内才会读取；`video_upscale` 和 `subtitle_erase` 不接收模型参数。结果是产出编号；签名的上传和下载地址不进入工具结果、日志或模型。`generation_job` 读取单个任务，或一次以短行读取最多 `generationMaxItems` 个任务（状态、模型、结果编号、花费、错误）并附一行计数，或用标量筛选分页读取某人的任务，除非 `full` 为真，否则也返回短行；多行共有的提示只在 `shared_notes` 里写一次并注明行号，`image_generate` 的结果也是这样。get 带 `wait_seconds` 时，每隔 `generationPollMs` 重读一次该任务或所列任务，直到没有排队或运行中的任务，或等待时间用完（最长 `generationJobWaitMs`），所以画质提升或字幕擦除完成后一个间隔内就能取到。保存接收一个 `job_id` 或最多 `generationMaxItems` 个 `job_ids`，逐个保存，存不了的任务附上代码。

画质提升或字幕擦除用工作目录里的文件时，先用 FFprobe（`mediaFfprobePath`，受会话文件策略限制，时限 `mediaVerifyTimeoutMs`）读这个文件的容器时长；画质提升还读第一个视频流的帧率：取平均帧率，平均帧率是 0/0 时取基础帧率。两者保留 3 位小数，作为 `source_seconds` 和 `source_fps` 随询价和提交一起发出，网关就按这里读到的时长报价（实际扣钱按供应商的输出，通常一样长），重发同一个调用时请求体也不变。源是结果编号，或者 FFprobe 读不出这个文件时，两个字段都不带，由网关自己量上传的文件。两边都量不出时，网关以 `source_length_unknown` 拒绝，工具报告为带网关原话的 `source-length-unknown`：没有询价、没有提交、没有扣费，指引让模型请对方换个文件，不要重试。

模型由智能体选择，平时就用 `generationImageFamily`。`image_generate` 不传 `model` 时，每一项点名 `generationImageFamily`（`gpt-image`；模型 ID 等于它，或以它加 `-` 开头）里的一个模型：按网关的出图渠道顺序，取模型列表里第一个可用、并支持该项比例和张数的模型，不论它最近一次是否出错。报价、付款卡和提交都写同一个模型和它的价格；这种调用的报价和提交结果还带 `model_rule`，用一行中文写明这条选模型的规则、出错不会自动换，以及换不换别的模型由智能体判断：比原来贵就先问对方，换了在回复里写明用的模型和价钱。不做任何裁图：每个模型列出它能出的比例，工具说明让智能体挑能直接出所需比例的模型。这个系列没有模型能出某一项时，不报价也不提交：`upstream-unavailable` 结果在 `alternatives` 里列出现在能用的生图模型和价格、效果说明与实测数，指引给出同样的规则。点名的生图模型照名使用，也不会自己换模型：渠道出错时，结果保留网关的原话，旧网关指向逻辑模型的 `hint` 不再转给智能体，任务提示给出同样的规则。视频没有逻辑模型，也从不自动换模型；用户如何选择见[视频批次](#video-batches)。每个生图、画质提升或字幕擦除提交项带上它的报价（`yuan`、`basis`、先尝试的模型）；`generation_job` 的 get 报告实际出结果的模型、此前尝试过的渠道和实际花费，`models` 列出各操作的模型、价格、最近状态、比例、效果说明 `quality` 和实测数 `stats`。`stats` 是网关从自己最近 `window_days` 天已结束的任务里量出来的：`jobs`、`done`、`failed`，样本够了才另给 `fail_rate`、`content_rejected` 和 `avg_cost_yuan`；`enough: false` 表示单数太少，别当真，工具说明也这样写。格式不对的实测数丢掉，模型照列。失败任务的 `alternatives` 带同样的 `quality` 和 `stats`。生图、画质提升和字幕擦除的请求可以带 `purpose`（`asset`、`shot`、`poster`、`other`）和 `episode`（1–10000）；视频批次发送 `purpose: 'shot'`，集名能读成 1–10000 的数字时（`12`、`第012集`、`第十二集`、`一百零三`）同时发送集数。两者都属于编号绑定的请求内容，读取任务时会返回。`project` 是智能体给的剧名，发送前统一写法（去掉书名号、NFKC 全角转半角、连续空格合并、去掉首尾空格、最多 100 字），因为网关按名字逐字比较来共享同一项目的结果；没给就不记项目，也不拿文件夹名代替。结果用简短中文提示告诉智能体：网关换过出图渠道时，读取任务（以及 `image_generate` 已完成的项）会写明实际出结果的模型、被替换的模型和原因（余额不足、渠道报错、超时并可能重复扣费、网络中断等），说明之后不点名模型的出图会用这个系列里第一个可用的模型，以及如何点名模型或读取 `models`；没有出结果的任务会列出试过的每个渠道和可能已扣费的尝试，失败或取消的任务会说明用原 `request_id` 只能读回这条记录，重出需要新编号；每次读取任务也用一行写明花费（任务排队、运行或状态不明时，估算金额写作「冻结中」；任务结束后写作「按估算结算」），`image_generate` 已完成的项还会和该项报价比较；`models` 写明不点名模型的出图现在用哪个模型和这个系列的顺序，不列网关的逻辑出图模型，并写明最近出错的模型，以及网关列出但不运行的模型和原因；`model_unavailable` 拒绝保留网关的原话。出图项的比例和张数必须由同一个渠道同时支持，所以网关以 `invalid-input` 拒绝出图报价时，结果还带 `channels`：点名的模型，或逻辑模型链上每个可用模型，以及 `models` 为它列出的比例和张数（读不到模型列表时不带）。`models` 还会通过网关的 `GET /api/muse/gen/quota` 带上本月额度（剩余、上限、已用、没定价的调用次数、网关此刻是否按额度拦截）并用一行说明，只在设了额度且管理台按额度拦截时才带；管理台算花费比网关晚一两分钟，所以金额写作「约」；网关点明金额的 `quota-exhausted` 拒绝会带上 `quota_left_fen`，管理台停用名单另给 `quota_limit_fen`，额度账本另给 `quota_need_fen`（这一单需要的钱），`reason` 是网关写明找谁加钱的那句话；网关还没有这个接口时不带额度。`image_generate` 最多等待 `generationImageWaitMs`，把已完成的任务连同结果编号、模型、花费和提示一起返回。带 `dir` 时，它还像 `generation_job` save 一样把等待期间完成的每一项存进 `<dir>/<job_id>/`，并在该项的 `saved` 里列出文件，智能体不必再调用一次；一项保存什么都没写下时，生成结果照常保留，并用 `save_failed` 报出代码。每条出图提示词后面都会加一行中文要求：不要出现真实品牌、商标或 logo，招牌、工牌、挂绳、衣服、包装、屏幕和背景上也不要任何可读文字；用户要字的项设 `allow_text: true`，保留品牌这一条，并要求文字只写提示词里给出的原文。有受理的出图结果会提醒智能体：展示或使用前把每张原图整张看一遍，发现真实品牌或没要求的字，就告诉用户并给一个重出的选项。

`generation_job` 的 `action: save` 把 `done` 任务的全部产出下载到发起会话工作目录内的 `<dir>/<job_id>/<n>.<ext>`，任务编号中的 `:` 写成 `_`。`dir` 默认取 `generationDirectory`，解析后（包括经过符号链接）必须仍在工作目录内。其他任务状态以 `not-ready` 失败；会话文件策略为只读时，在请求网关之前以 `read-only` 失败。Host 通过 `/api/muse/gen/media` 签发链接，再以不带 Muse cookie、不跟随重定向的方式流式下载每个产出，受 `generationMaxDownloadBytes` 和 `generationDownloadTimeoutMs` 限制；扩展名取签名的 MIME 类型，否则取产出类型。每个产出先写入同一目录的临时文件，完整后才硬链接到正式文件名，因此不会覆盖已有文件，该项以 `exists` 失败。签名拒绝（`gone`、`forbidden`、`not-found`）和下载失败逐项报告，只有一个文件都没保存时整次调用才失败。结果列出相对工作目录的路径，供现有 `present` 工具使用，且不含任何链接。卸载会中止进行中的保存并删除其临时文件。

`audio_from` 指定工作目录里的一个视频，把它的声音配回只有一个视频产出的任务，例如回来时没有声音的 `video_upscale` 结果；画质提升后的视频一般保留原声。先用 FFprobe（`mediaFfprobePath`）检查声源是否有音频流，再用 FFmpeg（`mediaFfmpegPath`）以 `-shortest` 合并下载的画面和声源的第一条音频流：音频先直接复制，复制失败才编码为 AAC。两者都经托管子进程服务运行，受会话文件策略约束，并受 `mediaVerifyTimeoutMs`、`mediaCommandGraceMs` 和 `mediaCommandMaxOutputBytes` 限制；`workspace-write` 下没有沙箱提供者时以 `sandbox-unavailable` 失败。声源没有声音时保留无声视频，报告 `audio: source-has-no-audio`；两次合并都失败时保存无声视频并标记 `audio: failed`。

<a id="asset-card"></a>
### Asset card

开启 `generationTools` 且 `assetCard`（默认开启）时，再注册两个延迟加载工具，在聊天里画出资产卡：一部剧要用的所有图片放在一张卡上，按角色、场景、道具、海报分组。`muse_asset_card` 接收智能体从剧本里读出的资产（类别、名字、提示词，可选比例、项目内的参考图，以及剧情要读字时的 `allow_text`，不再传时保留原设置），保存在 `<project>/assets/asset-card.json`，`<project>` 是会话工作目录里的一个文件夹（不指定时就是工作目录本身）；再次调用时，同名同类别或带上之前结果里的 `id` 会修改那个资产并保留它的各版，`remove` 按 id 移除。新增或改过的资产会用与 `image_generate` 相同的网关报价免费询价，所以卡上在花钱前就显示价格。`muse_asset_generate` 为指定的每个资产各出一个新版本，不指定时为所有还没出、或上次失败的资产出图：先询价，把整次调用的价格交给 `museSpend` 规则一次（低于主人的门槛不问，达到门槛在花钱卡上问），每项以 `<request_id>-<n>` 提交，不等出图就返回；正在出图的资产会跳过，用同一个 `request_id` 重发会把原回执读回到同一个版本。该工具已登记到 `approval.allowMoneyAsks`。它的结果和 `image_generate` 的一样，提醒智能体逐张检查存下的图。之后 Host 每隔 `generationPollMs` 跟进一次每个已提交的任务，最长 `assetCardFollowMs`，把出好的图按与 `generation_job` 保存相同的临时文件加硬链接步骤存为 `<project>/assets/<角色|场景|道具|海报>/<name>-v<n>.<ext>`，记下实际花费，并把第一个出好的版本设为正在用的版本；失败的任务，或跟进时间用完时仍在运行的任务，记为失败的版本并写明原因。DS Bot 里的卡片通过 `GET /api/muse-asset/card` 读取，通过 `GET /api/muse-asset/image` 显示已保存的图片（只限项目 `assets` 文件夹里的文件），通过 `POST /api/muse-asset/pick` 记录用户选定的版本；每个路由都带对话的 `sessionId`，并在该会话的工作目录里解析项目。从卡片发起出图会向对话发送一条点名 `muse_asset_generate`、带上资产 id 和新 `request_id` 的消息，所以每次花钱都经过一次有记录的工具调用。

`tool-jubian` 提供 `jubianAssetSync`、且项目的 `project_config.json` 写了剧变项目（`jubian_script_id`）时，每个角色、场景和道具正在用的版本一变就存进那个项目的剧变素材库：第一个出好的版本，或用户选定的版本。Host 先把已保存的图片作为参考图上传（免费），再经 `jubianAssetSync.publish` 按资产类型 1、2、3 发布，名字是 `全剧｜<类别>｜<名字>`（名字里已有 `｜` 就照用），key 由项目、资产、版本、上传地址和父资产算出。第一次发布前，版本会保存名称、类别、上传地址、发布 key 和父资产。即使资产改名或另一版已进入剧变，重试仍沿用首次请求。第一个发布的版本建出剧变资产；同一资产后来的版本成为这个剧变资产的版本，重做人物脸参考图就需要这样。修改类别会按原类别保留已有回执。选回已经发布的版本，包括切回原类别时，Host 会确认该素材出演并回读剧变正在使用的版本。每次选版的免费确认有独立保存的 key，重试沿用。该版本记下 `jubian`，包括状态（`syncing`，剧变审核期间 `status` 为 `hosting`；分镜卡和出视频能用时为 `done`；带原因的 `failed`，包括过了 `followMs` 还没审核完；或 `no-project`）、上传地址、资产 ID、这一版的 `material_id` 和 `hs_asset_id`，确认剧变正在使用所选版本后，`muse_asset_card` 才返回 `jubian_asset_id`。重启时还在 `syncing` 的发布或选版会在读取卡片时继续。无法还原首次请求、也缺少精确素材编号的旧回执保留待核状态。海报留在本机，因为剧变没有海报类型。发布失败时保留上传地址，用户再次选定该版本时用同一个 key 重试。开启 `consoleTools` 时，卡片的每次变化还会以用户本人的登录、每个 `generationPollMs` 一次 `POST /console/api/asset-cards` 的方式送到网页管理台：剧名（没有剧名时用文件夹名），每个资产的类别、名字、画面比例、正在用的版本和报价，以及每个版本的状态、花费、结果编号、原因和剧变状态。提示词、文件路径和任务 ID 留在本机，发送失败只记一条警告。

开启 `videoGeneration` 且 `assetCardPortraits`（默认开启）时，资产卡出的每张角色图一保存好，就用它的结果编号经网关 `POST /api/muse/gen/portraits` 在剧变登记成人像；登记免费，同一张图得到同一个人像。通过 `GET /api/muse-asset/card` 或 `muse_asset_card` 读卡、以及选定版本时，还没有人像的角色会登记正在用的那一版，有人像以前做的卡也这样补上。没有结果编号的版本先上传，同时最多 `assetCardPortraitConcurrency` 个登记或查询。版本记下 `portrait`，含 `char_id`、`status` 和 `checked_at`，`failed` 时还有剧变给的 `fail_reason`：剧变在第一条用到它的视频里入库，此前是 `pending`，之后是 `active`，或者 `failed`，之后用到它的视频改用原图。读卡时，保存的状态比 `assetCardPortraitCheckMs` 旧的 `pending` 人像会再经 `GET /api/muse/gen/portraits/<char_id>` 查一次。`muse_asset_card` 会等各角色正在用的那一版登记完，返回 `portrait`（`portrait:<char_id>`）、`portrait_status` 和 `portrait_fail_reason`，有没登记上的就加一条备注写明几个，下次读卡再试。DS Bot 的卡片从卡片路由读 `portrait`，给每张角色图加小标。Host 登记人像时不带视频项目，所以只有登录的这个人能在视频里用它们。

<a id="video-batches"></a>
### 视频批次

视频工具只在 `videoGeneration: true` 时注册，Muse 桌面打开它：出视频走网关，记在登录的人账上，剧变连接器（`tool-jubian`）用用户自己的剧变账号照常可用。网关的模型列表写明哪些视频模型开着：关着的模型标 `status: "unavailable"` 并带 `reason`，Muse 带着这个原因列出它，估价和扣钱之前就拒绝。列出的模型全都关着时，`video_settings` 的 get 和因模型停下的 `video_generate` 加上 `video_unavailable`，写明网关给的原因。Muse 不认识的模型状态也让那个模型关着，并用一句话说出这个状态，列表其余部分照常可读。不开时，`image_generate` 和 `generation_job` 的 models 说明出视频走剧变连接器，并且不列网关的视频模型。本节以下内容只在打开时适用。

每个 Bot 的视频参数起初为空。`video_settings` 的 get 返回该 Bot 已存的设置（未设置时为 null），以及网关的视频模型和各模型的效果说明 `quality`（和其他模型相比效果如何，截到 400 个字，空的不带）、价格、状态、清晰度、画幅与时长，网关写给选模型的 `note`（比如对真人形象审核较严，截到 200 个字）和各模型的 `stats`；模型列表旁边的 `resolution_note` 是网关对清晰度的说明，比如哪档便宜、常用。`needs-model` 和 `model-unusable` 停下时列出同样的内容。set 保存一个模型（必填）以及 `resolution`、`ratio` 和 `seconds`；`seconds` 为 `script`（每镜时长取镜头脚本，默认）或固定秒数。没给的字段在模型提供时保留已存值，超出模型时长范围的已存固定秒数改回 `script`，保存前按模型的选项核对。智能体保存用户的选择或自己按效果说明、实测数、价格和状态选的模型，并在回复里说清用了哪个、为什么。设置通过 DS Bot 的 `museBotSettings` 服务存在 Bot 记录上。没有 Bot 发言的对话或没有 DS Bot 的 Host 以 `not-a-bot` 拒绝；模型和清晰度仍可在每次调用时直接传入。卡片或 Bot 详情通过仅限 Host 的 `MuseAccountService.saveVideoSettings(sessionId, choice)` 同样保存用户的选择：`sessionId` 是该 Bot 的一个会话，`choice` 是 `{ model, resolution?, ratio?, seconds? }`；网关不提供的选择和不属于任何 Bot 的会话都以 `muse-gen/invalid-input` 拒绝并给出写给用户的原话，没有 DS Bot 时以 `muse-gen/unavailable` 失败。`videoModels` 给出每个关着的模型的 `unavailable.reason`；仅限 Host 的 `videoModelListing()` 给出同样的模型并带上 `resolution_note`，供同时显示两者的卡片用。声音由模型自己决定：工具和设置都不问声音，请求也不带，模型和画面一起生成声音。

`video_generate` 接收 `episodes`，每集包含带名称的镜头：提示词、结果编号、工作目录图片、首帧、`duration_sec`，以及可选的 `clip` `{project_id, episode_id, shot_ids, replaces?, ask?}`，指明这段视频落到视频项目里的哪几个镜头；网关在扣钱之前查这个位置，并在建任务的同一步记下片子和它的溯源。一批最多 `videoBatchMaxEpisodes` 集、`videoBatchMaxShots` 个镜头；单个片段就是一集一镜。Bot 已存的设置生效，`model`、`resolution` 和 `ratio` 只覆盖本批。模型和清晰度由智能体按各模型的效果说明、价格和状态选，用了已存设置以外的就在回复里说清用了哪个、为什么；模型照名使用，从不自动换。既没有已存模型也没有点名模型时，不询价，结果为带模型列表的 `needs-model`；网关现在不接受的模型或清晰度让调用以 `model-unusable` 停下，带网关的原话、该模型和带效果说明与价格的模型列表，不会改用别的。网关带 `alternatives` 的拒绝说明换不换由智能体判断。每个镜头的 `refs` 放每个出镜人物在 `muse_asset_card` 的人像（就是该人物的资产图：左边面部特写、右边全身三视图，已在剧变入库）和场景图；工具说明多模态参考已经管首尾，所以 `first_frame`、`first_frame_file` 一般不用，也不传上一镜的尾帧。没有自身时长的镜头取已存的固定秒数；设置为 `script` 时调用被拒绝，并点出该镜头。计划通过网关免费的 `/api/muse/gen/video/estimate` 询价，按集、按时长分组，每次请求最多 200 项；价格未知时该集和总价都标为未定价。`quote: true` 把计划保存为 `awaiting` 批次并返回其视图，不询问、不上传、不提交。`batch_id` 开始一个待确认批次，可带 `model`、`resolution`、`ratio`、`from_episode` 和 `to_episode`；已开始的批次不能再开始。`batch_key` 由对话和该键推出批次编号，重复调用指向同一批次。结果编号写成 `portrait:<char_id>` 放在 `refs` 或 `first_frame` 里，就是引用 `muse_asset_card` 给的人像：编号按网关的格式核对，原样发出，询价时镜头还按引用的人像分组，把这些编号列在每项的 `portraits` 里。

每次开始都通过 `museSpend.ask` 在花钱卡上询问一次，不论价格，免费批次也问。卡片列出项目、集数范围、镜头数、总时长、参数、预估价、花费上限和最多 30 行分集明细。花费上限是免费预估里网关逐项给出的 `cap_fen` 之和；有任一项没有时，按预估价加 `videoCapFallbackPercent`，向上进到分。resume 的卡片对要重新提交的镜头用同样的方法报价和计算上限，上限也包括要查回的结果不确定的镜头。无人能回答时 `ask` 立即拒绝，与 DS Bot 的花钱规则一致；没有 DS Bot 时走普通审批。拒绝时返回 `not-confirmed`，不保存任何内容；指引说明没有提交、没有扣费，以及留下了什么：新计划不留批次，用 `batch_id` 开始时保留待确认批次，resume 时批次保持原样。确认后的批次立即返回带视图的 `started`，在后台运行。询价结果的 `portrait_fallback` 列出入库没通过的人像时，卡片给其中最多五个各写一行：第一个用到它的镜头、用到它的镜头数和网关的那句话，其余合成一行，这些行占用分集明细的位置；确认后，用到这些人像的镜头提交时带上 `confirm_portrait_fallback: true`。

每张新视频请求都用 `expected_quote_fen` 带上该镜头已确认的报价，零价和未定价的 `null` 也保留。等待批准时网关价格变化，镜头会在冻结额度前被拒绝，下一次尝试须重新确认。保存的请求保留该字段，回读时沿用原编号和原内容；旧请求没有该字段时，仍原样回读。视频询价不发送该字段，出图渠道回退继续沿用原有报价规则。

运行器先通过共享上传缓存，从确认对话的工作目录上传本批的工作目录图片。随后按计划顺序以 `<batch_id>-<seq>` 和 `carded: true` 提交镜头，同时在出的镜头不超过 `videoBatchConcurrency`，每隔 `videoBatchPollMs` 读取在出的任务。任务失败、取消或不确定，提交被拒或不确定，上传失败，或最近一次开始或 resume 以来的花费加上在出镜头的预估超过那张付款卡上的花费上限，都会停止后续提交。视图里的 `estimate.cap_fen` 就是这个上限，`estimate.stop_at_fen` 是它允许的总花费（确认前已花的加上上限），卡上没有上限时 `estimate.guard` 为 `off-unpriced`，花费不会让批次停下，确认卡和开始的结果都会说明。超支停下时写明确认以来的花费和上限、按已完成镜头的实际价推算的整批花费和还没提交的镜头数；镜头失败停下时，`stop.cost_fen` 带上这一镜的花费。已提交的镜头跟到结束，已完成的镜头保留。限流的提交等待后用同一编号重发。引用人像的提交最多等 `generationPortraitSubmitTimeoutMs`，因为剧变可能在这期间给人像入库。镜头因为引用的人像在出卡以后入库没通过而被拒（`portrait_fallback_unconfirmed`）时没有扣钱，批次按镜头失败停下；resume 重新询价，在付款卡上写明这个人像。每次提交前，请求连同编号和 `carded` 先写入批次文件，拿到回执或不确定的结果后立即再写一次。没有任务编号的不确定镜头，包括请求已写入但 Host 停止前没有得到回答的镜头，在经确认的开始或 resume 运行批次时回读，用户停止批次时从不回读：写下的请求原样重发、沿用原编号，网关对已受理的请求返回原回执，此后该镜头与其他镜头一样被跟进；冲突或其他拒绝让它保持不确定。如果网关当初没有收到第一次请求，回读就是这个镜头唯一的一次提交，所以 resume 的确认会列出这些镜头及其原先的估价。没有在出的镜头时批次为 `done` 或 `stopped`，并向确认对话发送一条来源为 `muse-video-batch` 的中文通知：发生了什么、为什么，已花费和预估，把不确定的镜头计为可能已扣费，以及接下来能做什么；`done` 通知让 Bot 立即保存镜头并交给用户。凡是写出网关提到的其他模型的通知，都附上价格和效果说明，并说明换不换由智能体判断：选中的 `model` 交给 `video_batch` 的 resume，回复里说清用了哪个、为什么。供应商内容审核拒绝镜头时（网关的失败类型为 `content_rejected`，记在 `stop.kind`），通知改为给智能体两条路，由它选并在回复里说明：改好的提示词连同还没出的镜头另起一批，或从 `video_settings` 的 get 里按效果说明、价格和说明挑别的模型交给 `video_batch` 的 resume；两样都要在付款卡上再确认一次。镜头失败、结果不确定或花费超过保护线让批次停止提交时，如果还有其他镜头在出，会立即单独发一条通知，写明原因、仍在出的镜头和网关提到的其他模型；用户自己叫停的只在结束时通知。通知以引导消息送达：空闲的对话以它开启新一轮，Bot 不等用户下一条消息就会告诉用户；正在进行的一轮在下一步读到它。通知与其他上下文一样记入日志，开始批次的结果会说明通知何时到来。

`video_batch` 的 get 返回读取模型，带 `run_started_at`（最近一次开始或 resume 的时间）；指定 `episode` 时附带每个镜头的任务编号、结果编号、花费、供应商报告的 `progress`，以及 `timing`：本机的 `sent_at` 和 `accepted_at`、网关的 `job_started_at` 和 `job_finished_at`，以及本机读到结束的 `ended_at`，据此区分本机和上游各花的时间；每个不确定的镜头带 `possibly_charged: true`，`totals.possibly_charged` 统计其数量，结果的指引说明它们可能已经扣费、只会回读而不会重交。工具结果里，镜头全部完成或一个都没开始的集分别写进 `done_episodes` 和 `waiting_episodes`，不再逐集一行；get 带 `all_episodes` 时列出每一行，报价结果为了给用户看也列出每一行。list 返回本 Host 最新的 20 个批次，包括待确认批次，停下时提到的其他模型只写编号。save 通过生图工具的保存功能，把所有已完成镜头（或某一 `episode` 的镜头）下载到 `<dir>/<剧名>/<集>/<镜>.<ext>`（纯数字的集名写成 `第N集`，纯数字的镜名补足三位，文件系统不接受的字符换成 `_`），跳过没出完的镜头，已存在的文件算作之前存过，并报告每集的文件夹。stop 停止提交、丢弃待确认批次，或跟进中断批次的在出镜头并回读其不确定的镜头，不提交其他镜头。resume 再询问一次，然后以原编号提交从未提交的镜头、以 `-r<n>` 提交失败的镜头，确认时说明这些失败的尝试花了多少、这次重出预计花多少，每个镜头的 `earlier_fen` 保留之前的花费；不确定的镜头只会回读，从不换编号，确认时列出它们以及第一次请求没送到时要花的钱。`model`、`resolution` 和 `ratio` 改变剩余镜头的参数，确认卡列出这些改动。声音交给模型之前保存的批次会去掉其中的声音选择，只有不确定镜头保存的请求原样回读。视图只含编号和结果编号，从不含链接。导出的 `MuseVideoBatches` 为卡片提供 `view`、`estimate` 和 `models`。

每个批次以原子写入保存为 `<accountHome>/generation/batches/<batch_id>.json`：每次提交前后立即写入，任务进度等其他变化在一秒内写入。文件里的 `cards` 按时间先后记下每次开始和 resume 的付款卡：那一轮的开始时间、在那之前已花的钱，以及卡上的预估价和花费上限，所以只看文件就能把花费和每次确认的上限对上。Host 启动时发现仍在运行的批次，或插件卸载时仍在运行的批次，都标为 `interrupted`，可以接着出。它的确认对话会收到一条同样的通知，写明中断时在出的镜头：对话下次打开时送达，已经打开的对话立即送达。

`video_project` 读写网页管理台工作台和剪辑卡共用的项目、集、按顺序的镜头和片子：get、list、create、update、delete、choose（让一条出好的片子成为某个镜头用的那一条）和 media（我们的片子给签名链接，剧变的片子给任务号）。每次调用对应网关的一条路由，网关怎么回就原样交回，拒绝也一样，带着 `reason`；`rev` 过时时带着 `current`。新建、修改或删除镜头后，结果的 `guidance` 说明工作目录里的文件没有改，让智能体不再问用户，直接把工作目录里镜头脚本文件（例如 `episode_packages/<集>/shot_script.txt`）里的同一镜头改成一致；改不了就写明哪个文件、哪个镜头还是旧的。我们自己出的片子由 `video_generate` 记下；在剧变出的片子用 create kind clip 带上任务号记下。 同一个登录还提供 `museVideoProjects` 服务（读项目、分集和片子链接），剪辑卡给连到视频项目的项目文件夹用它。

用 `list shot` 带 `episode_id` 按顺序读长集，每页最多 8 镜。下一页传回包里的 `next_cursor`。读取期间这集发生修改，网关若回 `stale`，就从不带游标的第一页重读。桌面剪辑会自动读完各页。

<a id="data-station-douyin-downloads"></a>
### 数据站抖音下载

启用 `douyinDownloadTool: true` 后，延迟加载的 `douyin_download` 是唯一的抖音视频下载工具。它把当前 Muse 会话令牌放在 `X-Muse-Account-Token` 中，发送到 `baseUrl` 源站上 `douyinStationPath` 处的数据站；公网 `/data/` 代理会清空 `Authorization`，数据站拒绝带 `Origin` 的请求。请求不带 cookie、`Origin` 或请求人姓名，拒绝重定向，用 `douyinMaxReplyBytes` 限制完整 JSON 响应，并拒绝回显令牌的响应。数据站向 Muse 网关核对令牌，只放行成员名单中的账号，并把核对出的成员记为请求人。

启用 `dataStation: true` 后，`museAccount` 远程方法 `dataBoards`、`dataPeriod`、`dataStock`、`dataRush`、`dataCollector` 为详情抽屉的数据页签提供数据站榜单、储备看板、立即转写和绿泡泡采集端状态，`dataWork` 为剧本页签的原作卡片读取单部作品的记录，`dataWorks` 为数据页签和 `data_station_search` 工具搜索数据站的全收录，`dataRankOptions` 和 `dataRank` 为数据页签和数据榜卡片提供数据榜；它们用同一个账号令牌读取 `baseUrl` 源站上 `dataStationPath` 下的接口，不带 cookie 和 `Origin`。数据站以令牌对应的成员身份处理每个请求，所以立即转写记录的是该成员。看板的计数在数据站报告时包含北京时间当天零点后的成稿数；Bot 的转写活卡片读同一个看板。响应受 `dataMaxReplyBytes` 限制并逐项校验，回显令牌的响应会被拒绝，失败统一报告为固定的 `muse-data/<code>` 远程错误。`dataRankOptions` 返回数据站的数据榜筛选选项（大类、按顺序排的平台和各自的榜单、默认值、最长起止天数）；`dataRank` 按 id 收一组筛选（平台、榜单、大类、可选的北京日期、关键词、每页最多 50 部），先对照这些选项检查，再按榜单的类型读对应接口：全部收录按热度读（`/works`，抖音读 `/douyin-collection`），采集的榜单读 `/boards/period`，抖音日增榜读 `/douyin-topic/board`；两个榜单接口一次给全，在这里按关键词筛并分页。每次读取返回一份视图：筛选和它的显示名、这组筛选的 `muse rank` 写法、读的日期、覆盖的自然日数和有采集的天数、列，以及一页作品。延迟加载的 `data_station_rank` 工具读同一份视图：按数据站的显示名或 id 对平台、榜单和大类，`MM-DD` 读作不晚于今天的最近那天，只给 `from` 就到今天，对不上的参数回复能选的选项；结果是紧凑 JSON，含筛选摘要、这组筛选的 `muse rank` 写法和每部作品一行；展示元数据（`kind: 'muse_rank_card'`）带着视图和管理台数据榜页的地址（`baseUrl` 源站上的 `consolePagesPath` + `/data`）给数据榜卡片；聊天应用的群消息里看不到卡片，工具说明要求这时在回答里用 Markdown 表列出前 10 部；调用完成后的文字展示是前 10 名的 Markdown 表。同一设置还注册延迟加载的 `data_station_search` 工具：按剧名、作者、编号、简介和标签在单个或全部平台的全收录里搜索，每页 `dataSearchPageSize` 部，最近采到的在前，返回每部作品的数据站编号、集数或字数、平台指标、最近所在榜单和简介前 300 字；失败返回固定代码和处理提示。一次搜索只读一次，受 `dataRequestTimeoutMs` 限制，所以可以和别的工具调用同时跑，比如同一步里的各平台搜索。延迟加载的 `data_station_douyin_curve` 工具读一部剧的抖音话题每日播放量，来自数据站每天北京时间早上的读数：按 `days`（默认 14，最多 90）返回每天的播放量和比前一天多的播放量；数据站没读到的那天不列出，也不补数；最近 3 天每天都在涨时 `rising` 为 true。曲线为空时说明是还没找到话题还是没读到；数据站还没开放这条路由时照实说明。延迟加载的 `data_station_douyin_clips` 工具读一部剧的抖音切片和热评，来自数据站为候选和储备剧收集的记录：每条切片的链接、标题、作者昵称、发布时间、认出是这部剧的规则（`topic`、`series` 或 `title`）、最新点赞、评论、分享、收藏数，以及比最近 `readings`（默认 6，最多 30）次读数里最早一次多了多少赞；点赞最多的 `comments`（默认 30，最多 100）条热评的文字、点赞数和时间，不含评论人；以及这部剧存下的观众摘要，之后又有新评论时 `stale` 为 true。给了 `audience_summary` 就先以成员身份存下这段摘要再读。回读失败时返回已确认保存的 `saved_audience`。点赞增长需要两个不同时刻的读数。工具说明指向 `douyin_download` 下切片视频，视频存到 TOS，不留在本机。同一设置还注册延迟加载的 `data_station_novel` 工具：给出番茄或七猫的数据站编号，它把数据站最新的已校验原小说 TXT 存进会话工作区的 `原著/<书名>/<书名>.txt`，存之前按数据站公布的大小和 SHA-256 核对下载的字节。数据站没有版本或 `refresh` 为 true 时，它以成员身份让数据站开始下载，最多跟 30 秒，没下完就报告已下章数，由模型再调用一次。它从不覆盖文件：同样的正文直接沿用，同一本书的另一份正文换带编号的文件名。路径上的文件夹是符号链接时拒绝。存好后和数据站网页一样把这一版放进成员的原小说书架。TXT 旁边写一份 `目录.json`：书名、作者、数据站编号，以及每章的章号、标题、字数和在 TXT 里的起止行号。有数据站给的章节标题时按标题精确定位；没有时用前后都是空行的「第十二章」这类标题行，找不全已发布的章数就不写目录。正文从不进入工具结果。

启用 `adminConsole` 后，`museAccount` 远程方法 `adminSystems`、`adminPeople`、`adminUsage`、`adminRecords` 从 `adminConsolePath` 的公司管理台读取公司服务、账号、用量和模型请求元数据。用量取自请求记录：对话按 token 计，付费的图片和视频生成按分计。对话也花钱，但钱记在管理台的账本里，`adminUsage` 不读账本。请求把当前 Muse 会话令牌放在 `X-Muse-Account-Token` 中；该账号是否为管理员由账号网关判定，其他账号得到 `muse-admin/administrator-required`。这些方法不做任何修改，也不返回提示词、结果或凭据。

启用 `administrators` 后，`museAccount` 远程方法 `adminAdministrators`、`adminPrepareRole`、`adminConfirmRole` 通过账号网关的 `/api/muse/administrators` 列出已启用的全权管理员，并给予或收回全权管理员。它们把当前 Muse 会话令牌作为 Bearer 凭据发送。一次修改分两步：`adminPrepareRole` 指明账号、新角色和页面显示时的角色，返回两分钟内有效的一次性确认单，附账号名称、创建时间和飞书部门；`adminConfirmRole` 携带该确认单和网关管理员口令，Host 不记录也不保存口令。任何一次确认尝试都会用掉确认单。网关拒绝：修改调用者自己的角色、修改已配置的主人账号、修改后没有已启用的管理员、给没有公司飞书登录的账号授予，以及未配置主人账号或管理员口令时的任何修改。来自他人 Peer 的调用得到 `muse-admin/administrator-required`；网关的拒绝以固定的 `muse-admin/*` 代码返回。

启用 `generationRecords` 后，`museAccount` 远程方法 `generationJobs` 从公司管理台 `adminConsolePath` + `/generations` 读一页已登录账号的图片和视频生成记录，令牌放在 `X-Muse-Account-Token` 中；它原样转交筛选参数 `state`、`kind`、`from`、`to`、`cursor`、`q`、`who`、`project`、`limit`，该账号能看谁的记录由管理台判定。启用 `generationTools` 后，`generationJob` 读一个任务的实时状态，`generationMedia` 要 1–120 个产出的链接（`size` 为 `thumb` 或 `full`），每个链接只对一个文件有效，最长一小时；两者都经过与工具相同的网关客户端。记录行只带产出编号，不带链接，另带网关打的 `purpose`（`asset`、`shot`、`poster` 或 `other`）和 `episode` 标签，没打标签的任务为 null；链接只出现在 `generationMedia` 的回答里，从不保存。来自他人 Peer 的调用得到 `muse-gen/forbidden`，产品没有提供的读取得到 `muse-gen/not-offered`；其他失败以固定的 `muse-gen/*` 代码返回，服务器给了中文短句时放在 `reason` 中。启用 `generationTools` 后，`videoModels` 列出网关的视频模型及其价格、状态和可选项，`videoEstimate` 按标量改动（模型、清晰度、画幅、声音、集数范围）给一个待确认的视频批次重新估价，不保存也不询问，`videoBatch` 按集读一个批次（指定一集时带该集的镜头和产出编号）。`videoBatchActivity` 读给定对话确认过的批次，供 Bot 或群详情页的后台气泡用：在出和被中断的批次，以及不是因为本人叫停而提前停下的批次，后者在停下后 `videoBatchStoppedShownMs` 之内还会返回。它最多返回 20 个，新的在前，每个带集数范围、镜头计数、停下的原因和对话所属的 Bot，并说明还有多少个没列出。`videoBatchStop` 替本人停下一个批次，效果和 `video_batch` stop 一样，批次结束时会告诉对话。这些方法读的都是和工具同一份视频批次，失败同样是 `muse-gen/*` 代码。

启用 `connectors` 后，`museAccount` 远程方法 `connectorStates` 报告这个人在网关上的连接器：消耗（`nexus`，nexus 后台的剧目投放消耗）和剧壳（`drama-shell`，剧变的剧壳资源库），状态是 `none`、`ready`、`expired` 或 `failed`，每个带上存 token 的管理台网页（`/console/connectors?c=<id>`）；设置 → 连接器显示它们并打开那个网页。每个人的 token 在那个网页上存，由网关加密保管，网关代调上游时带上它并记下每一次调用；这个包带 Muse 登录（会话 cookie 加主站 `Origin`，跟生成一样），只在下面的剧变复制里发送连接器 token，从不记录或返回它。同一个开关注册四个延迟加载的工具。`drama_spend_query` 用网关的逐日回答（`/api/muse/connectors/nexus/day`）拼出最长 92 个北京日的时间段，每次最多向网关要 `nexusFetchDaysPerQuery` 天，昨天以前的已结算日存在账号目录里、按当前登录的账号分文件夹（登录、退出或换账号时清空），存 `nexusSettledTtlMs`，之后再取到的不一样时把旧的挪到一边，遇到第一个拒绝就停；它报告各渠道、两组渠道和受众（微信系是下沉熟龄男女，巨量是全年龄段）、各剧目类型的合计，每天一条（今天标盘中），排好的剧，没读到的日子和原因，以及跟 nexus 汇总的核对。`drama_script_search` 按剧名在剧壳里找剧。`drama_script_download` 把一部剧的剧本文件（只下剧本）存到工作区的 `connectorScriptDirectory/<剧名>/`，不覆盖已有文件，受 `connectorMaxScriptFiles`、`connectorMaxScriptBytes` 和 `connectorDownloadTimeoutMs` 限制；签名链接只在工具里用。在管理台对照考试名单上的剧，搜索结果带 `exam`，下载不给文件，回 state `exam`，`guidance` 里是网关那句话。上游回 401 时网关把连接器标成已过期，工具回复请用户到 设置 → 连接器 重新连接。`drama_shell_upload` 把工作区里一个文件夹中做好的剧上传到剧壳：按路径给文件分类（成片的集数从文件名里取，清晰度、版本号和日期不会当成集数，认不出集数的成片不传；`.docx`/`.doc` 和名字带「剧本」的 `.txt` 是剧本；`.srt` 或名字带「字幕」的 `.txt` 是字幕；名字里或所在文件夹带「海报」「主角」的图；名字带「高光」的视频是高光），`dry_run` 只列计划，卡片上会有的提醒也一并列出。否则在任何权限模式下都先在确认卡上问主人一次，写明剧壳里的这部剧——已有的剧是编号、剧名、所属组和集数，新建的是剧名、集数和类型，用这个人自己的剧壳账号建，所属组由剧壳定——以及要传的每个文件和它的类型、集号。然后按一个请求号建剧，请求号在调用发出之前就写进 `.剧壳上传.json`，所以中途停下、超时、没有回答或者文件夹只读时都不会建出第二部剧：剧壳没给结果的请求会停住，直到主人用 `drama_id` 指明剧壳里已有的那部，或者用 `new_drama` 要求另建。本人通过网关建的剧，不管剧壳报的 `can_manage` 是什么都能往里传文件。每个文件直接传到剧壳给的签名存储地址：不超过 5 MiB 的一次 PUT，更大的按 5 MiB 分片，一次 `connectorUploadPartConcurrency` 片，每次 PUT 不超过 `connectorUploadPutTimeoutMs`。只有剧壳列出同名同 md5 的文件、或者记录里那个 md5 相同的文件编号还在时，才算已经传过，所以大小没变但内容改过的文件会重传；传到别的剧的文件，这部也照传。分片或完成被拒时会 abort，并且先等已经发出的分片；没有收到回答的写操作报 `uncertain`，不报失败。网关按人限频时等一分钟，连接过期就停下，从不删除、改名或改动剧壳里的任何东西。

再设了 `jubianConsoleTokenRef` 时，这个凭据引用每存一个新值（就是设置 → 剧变里存的剧变令牌），也存进这个人在网关上的剧变连接器（`PUT /api/muse/connectors/jubian/token`），管理台用它读这个人的剧变项目。网关先拿令牌去剧变试一次，回它存下的连接器状态。一次只存一份，每份发的是那次改动存下的值；回包或失败原因里带了令牌的，当作没回、也不留原因。清空引用不动网关那份，要删请到管理台 → 连接器。因为没登录而没存成的，下次登录时如果网关那边还没有剧变令牌就再存，重启后就不再存。`museAccount` 远程方法 `jubianConsoleSave` 先等已经开始的存完，再报最近一次：`idle`、`signed-out`、`saved`（带网关试令牌得到的连接器状态）或 `failed`（带失败代码和网关的原因）；它从不返回令牌，设置里的剧变卡片显示它。`jubian_asset` 的 `register`、`publish`、`publish_batch`、`rename`、`remove`、`audio_delete_apply`，或 `jubian_storyboard` 的 `create`、`create_batch`、`save`、`edit_apply`、`select_assets`、`audio_apply`、`delete_apply`、`generate`、`submit_video`、`submit_video_batch` 成功、参数里有 `script_id` 时，宿主请网关把这个项目再读一遍（`POST /api/muse/connectors/jubian/refresh`），同一个项目每 `jubianConsoleRefreshMs` 最多一次，不等也不重试；请求失败就记一条带失败代码的警告。

`action: download` 按 URL、分享文本或 `aweme_id` 排队一个作品，或按 `mix_id`、`douyin.com/collection/<编号>` 链接排队一个合集的全部剧集。`v.douyin.com` 分享短链在 `douyinLinkTimeoutMs` 内读取一次重定向解析，不读取正文，也不携带任何账号凭据。`action: query` 只读取已有记录、不提交；`action: quota` 报告可用状态以及数据站网页与 Muse 共用的每日额度。`wait_seconds` 取 0 至 `douyinMaxWaitSeconds`，按 `douyinPollIntervalMs` 轮询记录，直到每个作品为 `done` 或 `failed`；取消会结束等待。一次查询最多请求 `douyinListLimit` 条记录。结果列出每个作品的状态，完成时附公开存储地址；私有模式的记录会读取签名地址与 `expiresAt`。这些地址不是本地文件。数据站不会重复下载已排队或已保存的作品，再次提交失败的作品会重新排队。固定代码报告登录、成员名单、每日额度、数据站可用性、账号变化、提交未确认、超时与取消，不包含数据站响应文本。每次请求都会复核调用开始时捕获的登录修订。

### 共享声线登记

`MuseAccountService.requestVoiceSlot` 仅供 Host 使用，沿当前私密 Muse 会话调用[共享登记协调器](../../../services/muse-accounts/README.zh.md#shared-voice-registration)。剧变 token 仅通过私密请求头发送，响应后核对账号修订，拒绝重定向，将严格 UTF-8 协调响应限制为 16 KiB，且不自动重试。该方法不是 Remote 接口，也不是模型可见的凭据读取器。未配置服务时拒绝新的协调登记，已有音频复用和其他制作工作仍可继续。

<a id="host-credential-reads"></a>
### Host 凭据读取

`MuseAccountService.loginIdentity()` 为按登录保存状态的 Host 端消费者提供私有本地标识：由网关 origin、已保存 cookie 和会话修订计算的哈希，已保存会话被替换时随之变化。它不发起网络请求，不是 Remote 接口，未保存会话时拒绝。[主会话](../../session/session-coordinator/README.zh.md)用它区分当前登录账号保留的对话。

包主入口导出的 `readMuseSession(file, baseUrl)` 读取显式指定的私有会话文件，并核对配置中的规范化网关 origin。文件不存在或会话属于其他 origin 时返回 null；存储数据格式错误时明确拒绝。Host 集成可复用该读取器，无需挂载账号的模型 provider。返回的 cookie 属于 Host 私有数据，不得进入 Remote 结果、模型消息或发往其他 origin 的请求。[`muse-market/cloud`](../muse-market/README.zh.md#account-bound-cloud) 通过独立的 `sessionFile` 配置使用该读取器。

启用 `maskSignInToken` 后，Host 会在每个工具结果被记录、显示或发送给模型之前，把保存的登录令牌和保存的密钥替换成 `[redacted secret]`。保存的密钥指：API-key 凭据记录的值、模型供应商密钥、名称表明是令牌、密钥、密码或 cookie 的环境变量值，以及 `maskCredentialRefs` 列出的引用；只遮长度不少于 16 个字符的值，凭据有任何变化后会重新读取这份清单。它遮掉单独出现的令牌和 `__Host-muse=` cookie 里的令牌、其他长度不少于 16 个字符的 Muse 网关 cookie 值，以及这个 Host 本次运行中保存过的旧令牌，每次调用后都会读取会话文件。遮挡分两次。`tools/execute` 包装层在任何 `tools/post-execute` 监听器运行之前，遮掉规范值、失败结果的文字和消息以及附带的上下文；工具自己渲染遮过的值，所以输出上限、spill 文件、程序化调用方、内容和展示元数据看到的都是遮过的文字。随后以 `prepend` 挂载的 `tools/post-execute` 监听器，就地遮掉其他监听器放进结果的内容，保留它们的替换。不经工具结果到达智能体的输出不会被遮：Muse 的预设把后台任务插件的 `inlineOutputBytes` 设为 0，所以已结束任务的输出只能通过 `job_output` 读取。读取本身不会被阻止：见[已知限制](#known-limitations-and-deferred-work)。

本地登录、登出和浏览器登录完成后会发送普通 `muse-account/session-changed`；观察到账号状态变化时也会发送。该通知不携带凭据或身份 payload。消费者撤销缓存的私有能力，并重新查询真实当前身份；外部会话文件替换由账号绑定的传输在每次请求时校验。

### 额度账本

账号服务用已保存的登录读取账号网关的额度账本（`/api/muse/credit/*`）。Remote 方法 `credit` 返回已登录者的总额、已用（含运行中调用占着的钱）和剩余（单位：分）、账本模式、负责加钱的组长、按调用类别的花费、最近 7 天花费，以及按这个速度剩余还能用几天；DS Bot 用它画账号用量条。Remote 方法 `creditSpent` 按毫秒范围汇总已登录账号在账本里按类别的花费，返回所有设备已结算的分数（含聊天）和其中聊天的部分；DS Bot 的用量页把它显示在这台电脑的 Token 旁边，调用失败时不显示。只在 Host 内可用的 `creditSummary`、`creditWallets`、`creditTransfers` 和 `creditTransfer` 读取此人权限范围内的汇总、钱包和转账，并以「经 Muse 办理」（`via: "muse"`）记账转钱；它们不是 Remote 方法，所以只有核对过是谁要求的 Host 代码才能转钱。网关把每次读取和转账限制在此人的权限范围内。Host 在确认前读取 `loginIdentity()`，发起转账及查询回执时都用这个标识核对已保存的登录。如果登录已变更，请求在发出前即被拒绝。转账按调用方的请求编号只发送一次。请求发出后，取消、连接中断、无法确认的服务器失败或回执无法读取，均把入账状态记为 `uncertain`。网关明确拒绝时，客户端保留其中文 `reason`。

### 云转写

云转写响应只保留校验过的供应商额度类别和可选的 `recovery.retry_after` 等待秒数。lifetime 额度耗尽时，先恢复原应用额度，再查询既有任务；这些字段或 HTTP 429 都不授权新建付费任务。Host 解析云转写错误 JSON 前将响应正文限制为 4 MiB。只有 Muse 网关明确确认原任务不存在时，HTTP 404 才允许恢复原任务。代理或存储故障时，提交状态仍未确认，保留原收据。

带 `error_code: quota_exhausted` 的 402 是额度账本在上传和扣费之前的拒绝，以 `quota_exhausted` 失败；加钱之前重新提交也会同样被拒。

原生导入器完成校验和发布后，账号传输使用准确的文件占用和摘要，发送一次有时限、按账号归属验证的导入确认。普通读取、解码失败及不完整传输不发送确认。确认失败或丢失时不重试，云端继续使用较长保留期，不使已验证的本地文件失效。没有占用字段的旧服务器仍可使用。本地提交前切换账号和取消操作仍会拒绝交付；确认阶段不能回滚已经提交的本地文件。

<a id="failure-traces"></a>
### 失败记录

启用 `failureTrace` 后，Agent 失败（例如上游返回 400）时会留下该 Session 最近几次工具调用的记录。Host 把每个 Session 的 `tool/call` 和 `tool/result` 折叠进一个仅 Host 可见的 projection，保留最近 `calls` 条：工具名、调用 id、不超过 `argumentChars` 个字符的参数摘要、结果文本块的字符数、结果是否失败，以及调用和结果的时间。摘要把顶层参数写成 `name=value`，去掉名称表明是凭据的参数值，去掉 bearer token、`sk-` 密钥、网关 cookie 和 32 个字符以上的不透明串，并在词边界截断；启用 `maskSignInToken` 时，写文件前还会遮掉保存的登录令牌和保存的密钥。每次 `agent/error` 时，Host 在 Session 文件夹里、JSONL 日志旁写入 `failure-traces/<失败时间>-t<轮次>s<步>.json`，内容是 Session id、失败时间、轮次、步、错误名称、代码、HTTP 状态和供应商请求 id，以及这些调用；失败消息、请求正文、消息文本和工具结果从不写入。每次写入后，Host 删除该 Session 超出最近 `maxFiles` 个的记录和早于 `maxAgeDays` 天的记录。`api-session/error` 发给客户端的失败文字多一行 `Last tool calls (UTC): read 08:00:01, bash 08:00:05 (failed), web_fetch 08:00:09 (no result)`，列出最近 `summaryCalls` 次调用，没有调用时为 `Last tool calls: none`；Session 日志、`turn/end` 原因和所有模型请求都不变。

Host 自己报不出来的退出，例如系统因内存把它结束、收到信号或 JavaScript 致命错误，会留下退出记录。`exitSampleMs` 大于零时，Host 每 `exitSampleMs` 毫秒在账号目录里重写一次 `exit-traces/running-p<进程 id>.json`：每个 Session 中还没有结果的工具调用（参数摘要和遮盖方式与上文相同），以及使用中的 JavaScript 堆和其上限、堆外内存及其中的缓冲区（解码出的图片也在其中）、常驻内存和本进程可用内存。正常关闭会删掉这个文件；进程还能察觉的非零退出码会连同退出码重写它。下次启动时，Host 把已不在运行的进程留下的运行文件转成 `exit-traces/<最后读数时间>-exit-p<进程 id>.json`，记一条警告，写明那个时间、已知的退出码、正在运行的工具、内存和记录文件；仍在运行的进程的运行文件不动。JavaScript 致命错误（例如堆用尽）还会写出不含环境变量和网络接口的 Node 诊断报告 `exit-traces/fatal-p<进程 id>.json`，退出记录会写明它。Host 保留最近 `maxFiles` 份退出记录，保留 `maxAgeDays` 天，没有被保留记录引用的致命错误报告会删掉。诊断报告设置属于整个进程，所以每个进程只由一个 Host 挂载失败记录；卸载时恢复原来的设置并删掉运行文件。

<a id="muse-command"></a>
### `muse` 命令

`src/cli/bin.ts` 是 `muse`：管理台的客户端命令，不是 Harness 应用；Muse 的启动脚本用 Muse 自带的 Node 运行它，并设置 `MUSE_VERSION`。它用这台电脑上保存的登录（`--session`、`$MUSE_SESSION_FILE`，或 `~/.muse/muse-account/session.json`）读管理台的 Muse 接口，所以管理台照它网页上的角色规则判断。第一版只读：`muse rank`（及 `options`、`douyin`、`reserve`）、`muse scripts`、`muse script <编号>`、`muse tasks`（及 `candidates`、`history`）、`muse usage [人名]` 或 `--team`，以及 `muse abilities`、调任一项读能力的 `muse do <能力名> 键=值 …`、`muse whoami`、`muse help` 和 `muse --version`。命令名有中文别名（`muse 数据榜`），参数值中英都认（`红果` 或 `hongguo`）。每次先读这个账号的能力清单，发出前就拒绝：管理台没有或这个账号不能用的能力、任何改动能力，以及管理台的 `data.boards` 还没列出的 `muse rank` 起止日期、大类、搜索或翻页。

在终端里出不带颜色的表，金额换成元，时间按北京时间。加 `--json` 或输出不是终端时，出一个 JSON 对象：`{ok, do, at, args, moneyUnit, result, next}`，`result` 是管理台的回答原样；失败是 `{ok: false, code, reason, guidance}`。退出码：0 成功，1 管理台拒绝，2 命令写错了、什么都没发，3 连不上、超时或被限速，4 没登录，5 改动没被确认。登录令牌从不出现在输出里：管理台客户端拒收含令牌的回答，每种失败都是固定的话。在 Muse 或云上 Bot 的一轮里，命令不读保存的登录。开了管理台工具、又有 shell 环境登记表时，为某个代理发起的每一次模型 shell 调用都带上两个变量：`DSH_MUSE_TURN` 是给这一次调用新发的凭证，`DSH_MUSE_SOCKET` 是 Host 的本机口子（放在只有这个系统用户进得去的目录里，Windows 上是猜不到名字的管道）。命令到那里去问 Host，Host 照 `muse_console_read` 同一套轮次规则读（`museSpend.whoAsked`）：不是这个账号发起的一轮只能读选题数据和剧本库，看不到里面的人，也不知道登录的是谁。这次调用的结果记下来时凭证就失效，所以调用留下的后台任务用不了它。有 `DSH_SESSION_ID` 却没有凭证的 Harness shell 什么都不读，直接拒绝。启动脚本设了 `MUSE_CLI_TURN_ONLY=1` 的那份（比如云上 Bot 的 `muse`，见[云端发布](../../../deploy/cloud-muse/README.zh.md)）只认这个凭证，任何登录文件都不读，`--session` 和 `MUSE_SESSION_FILE` 指的也不读。除非命令把它们打印出来，这两个变量都不会进模型请求。

### Minimal configuration

桌面 Host 从 [`desktop.cordis.patch.yml`](../../../apps/desktop-host/config/desktop.cordis.patch.yml) 装载此配置行：

```yaml
- name: '@deepseek-ai/dsh-muse-account'
  config:
    baseUrl: https://muse.aigc-pipeline.cn
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `baseUrl` | 必填 | HTTPS 网关源地址；本机回环网关可使用 HTTP。 |
| `excludedModelPrefixes` | `[]` | 账号供应模型需要排除的模型名称前缀，忽略大小写；比较前会移除可选的提供方路径。不影响自定义提供方。 |
| `excludedModels` | `[]` | 从账号目录排除的精确 `{ providerId, modelId }` 组合；不影响其他提供方的同 ID 模型或个人适配器。 |
| `textOnlyModels` | `[]` | 不论网关目录怎么写，都按只收文字登记的精确 `{ providerId, modelId }` 组合：看图的工具在第一帧之前就拒绝它们，备用线路切换也不会把带图请求转给它们。Muse 桌面列出了剧变的 `deepseek-v4.1-flash-abliterated`：目录写它收图片，实际一收图片就拒绝。 |
| `excludedProviderIds` | `[]` | 从目录排除的精确账号提供方 ID，须符合网关的小写标识语法；不影响个人适配器。 |
| `hiddenProviderIds` | `[]` | 保持注册且可解析、但从模型选择器和新选定的账号默认模型中隐藏的精确账号提供方 ID，`visibleModels` 指定的模型除外。已保存的默认模型、Session 或 Bot 若指向被隐藏提供方上的模型，仍保留该模型及其路线；客户端只列出模型 ID，所有账号路线统一以中性显示名 `Muse` 注册。ID 须符合网关的小写标识语法；不影响个人适配器。 |
| `visibleModels` | `[]` | 隐藏的账号提供方中仍可选择的精确 `{ providerId, modelId }` 组合。已排除的提供方和模型仍被排除；不影响其他提供方和个人适配器。 |
| `modelRefreshMs` | 60,000 | 模型目录刷新间隔毫秒数，可设为 10,000 至 3,600,000。网关对目录请求回 401 后，同一份已保存登录不再发目录请求，直到重新登录换掉它。 |
| `accountHome` | 当前 DSH 主目录 | 存放本产品账号会话文件的绝对目录。 |
| `accountPinFile` | 未设置 | 可选，文件的绝对路径，内容为本主机唯一接受的账号 ID（16 位小写十六进制）。其他账号的密码登录和飞书登录以 `account-not-allowed` 拒绝；桌面连接建立前先向网关确认已保存登录的账号，属于其他账号的登录会被删除。文件缺失或格式不对时一律拒绝。每次登录和连接都重新读取该文件。 |
| `requestTimeoutMs` | 15,000 | 账号网关请求的超时毫秒数，可设为 1,000 至 120,000。 |
| `webSearch` | `false` | web 服务存在时注册 `muse` 搜索提供方；Muse Desktop 启用此项。 |
| `searchRequestTimeoutMs` | 60,000 | 独立的账号授权搜索超时毫秒数，可设为 1,000 至 120,000。 |
| `modelRequestImageMaxBytes` | 适配器默认值（`20 MiB`） | 每次模型请求累计 base64 图片字节上限，可设为正安全整数。挂载 `compaction-image-offload` 后记录最早图片的卸载并重试，来源附件仍可读取；不限制正文输出。 |
| `modelRetryPolicy` | 适配器默认值（normal，重试 5 次，0.5–10 秒） | 每条账号模型路由的可选提供方 `retryPolicy`，加载时校验。`dsh-llm-retry` 将其用于失败的步骤，`compaction-basic` 将其用于摘要请求。 |
| `feedbackTools` | `false` | 注册反馈提交、本人收据查询与附件下载。Muse 桌面启用这些工具。 |
| `generationTools` | `false` | 注册延迟加载的 `image_generate`、`video_upscale`、`subtitle_erase` 和 `generation_job`；需要 `subprocess` 和 `sandboxPolicy`。桌面默认启用。 |
| `videoGeneration` | `false` | 在 `generationTools` 之外再注册 `video_settings`、`video_generate` 和 `video_batch` 并运行视频批次；桌面打开它。 |
| `generationRequestTimeoutMs` | 60,000 | 询价、提交、查询和签名请求时限，范围 1,000–300,000 毫秒。 |
| `generationUploadTimeoutMs` | 1,800,000 | 直传存储的上传时限，范围 10,000–3,600,000 毫秒。 |
| `generationPortraitSubmitTimeoutMs` | 240,000 | 引用人像的视频提交时限，范围 60,000–660,000 毫秒；要大于网关给人像提交的等待时间。 |
| `generationMaxReplyBytes` | 1,048,576 | 接受的生成接口 JSON 回复上限，范围 1,024–16,777,216 字节。 |
| `generationMaxImageBytes` | 20,971,520 | 上传参考图的大小上限。 |
| `generationMaxVideoBytes` | 2,147,483,648 | 画质提升或字幕擦除上传源视频的大小上限。 |
| `generationImageFamily` | `gpt-image` | 生图调用未指定模型时，用这个模型系列里第一个可用的模型。 |
| `generationImageWaitMs` | 60,000 | `image_generate` 等待任务完成的时长，范围 0–600,000 毫秒；0 表示立即返回。 |
| `generationJobWaitMs` | 120,000 | `generation_job` 的 get 带 `wait_seconds` 时最长等待的时长，范围 0–600,000 毫秒。 |
| `generationPollMs` | 2,000 | 等待期间读取任务的间隔，范围 500–60,000 毫秒。 |
| `assetCard` | `true` | 开启 `generationTools` 时，注册资产卡工具 `muse_asset_card`、`muse_asset_generate` 及其路由。 |
| `assetCardFollowMs` | 1,800,000 | 资产卡跟进一张已提交图片的最长时间，超过后显示为没出成，范围 60,000–86,400,000 毫秒。 |
| `assetCardPortraits` | `true` | 开启 `videoGeneration` 时，把资产卡的每张角色图在剧变登记成人像。 |
| `assetCardPortraitConcurrency` | 2 | 同时进行的人像登记或查询数，范围 1–8。 |
| `assetCardPortraitCheckMs` | 60,000 | `pending` 人像保存的状态旧到多久时，读卡会再问网关，范围 1,000–86,400,000 毫秒。 |
| `generationMaxItems` | 24 | 一次生图调用最多提交的条数，范围 1–100。 |
| `generationConcurrency` | 3 | 单次调用同时进行的上传、询价、提交和保存下载数，范围 1–8。 |
| `generationDirectory` | `source/media/generated` | 会话工作目录内的默认保存目录，以斜杠分隔的路径段仅含字母、数字、下划线或连字符。 |
| `generationMaxDownloadBytes` | 2,147,483,648 | 一次保存下载单个产出的大小上限，正安全整数。 |
| `generationDownloadTimeoutMs` | 1,800,000 | 保存时下载单个产出的时限，范围 10,000–3,600,000 毫秒。 |
| `videoBatchMaxEpisodes` | 100 | 一个视频批次最多的集数，范围 1–1,000。 |
| `videoBatchMaxShots` | 500 | 一个视频批次最多的镜头数，范围 1–5,000。 |
| `videoBatchConcurrency` | 4 | 一个视频批次同时在出的镜头数，范围 1–32。 |
| `videoBatchPollMs` | 15,000 | 两次读取视频批次在出任务之间的间隔，范围 1,000–600,000 毫秒。 |
| `videoCapFallbackPercent` | 6 | 网关没有给出花费上限时，付款卡在视频预估价上加的整数百分比，批次也停在这个上限，范围 0–100。 |
| `videoBatchStoppedShownMs` | 86,400,000 | 视频批次不是因为本人叫停而提前停下后，`videoBatchActivity` 还返回它多久，范围 0–604,800,000 毫秒。 |
| `mediaTools` | `false` | 注册四个延迟加载的公司媒体工具；桌面默认启用。 |
| `mediaRequestTimeoutMs` | 60,000 | 元数据与收据请求时限，范围 1,000–120,000 毫秒。 |
| `mediaFileTimeoutMs` | 1,800,000 | 文件传输及消费全过程时限，范围 10,000–3,600,000 毫秒。 |
| `mediaVerifyTimeoutMs` | 1,800,000 | 本地辅助进程与完整解码时限，范围 10,000–3,600,000 毫秒。 |
| `mediaMaxReplyBytes` | 1,048,576 | 完整 JSON 响应字节上限，范围 1 KiB–16 MiB。 |
| `mediaMaxFileBytes` | 536,870,912 | 单个导入文件字节上限，正安全整数。 |
| `mediaDirectory` | `source/media/company` | 相对目标目录，路径段仅含字母、数字、下划线或连字符。 |
| `mediaNodePath` | `node` | 私有辅助进程的 Node 可执行文件；桌面使用当前宿主可执行文件。 |
| `mediaFfmpegPath` | `ffmpeg` | 完整解码可执行文件；桌面使用 `DSH_FFMPEG_PATH`。 |
| `mediaFfprobePath` | `ffprobe` | 元数据检查可执行文件；桌面使用 `DSH_FFPROBE_PATH`。 |
| `mediaCommandGraceMs` | 1,000 | 进程终止宽限，范围 100–30,000 毫秒。 |
| `mediaCommandMaxOutputBytes` | 65,536 | 完整辅助进程报告与诊断上限，范围 1 KiB–1 MiB。 |
| `mediaMaxPixels` | 67,108,864 | 导入媒体宽乘高上限，正安全整数。 |
| `mediaMaxDurationSeconds` | 7,200 | 视频时长上限，范围 1–86,400 秒。 |
| `douyinDownloadTool` | `false` | 注册延迟加载的数据站 `douyin_download` 工具；桌面默认启用。 |
| `douyinStationPath` | `/data/api/muse-client/douyin` | 拼接到 `baseUrl` 源站的绝对路由前缀；以斜杠分隔的路径段仅含字母、数字、`.`、`_`、`~` 或 `-`，不得含 `.` 或 `..` 路径段，也不得以斜杠结尾。 |
| `douyinRequestTimeoutMs` | 15,000 | 单次数据站请求及完整响应时限，范围 1,000–120,000 毫秒。 |
| `douyinLinkTimeoutMs` | 10,000 | 单次分享短链重定向读取时限，范围 1,000–60,000 毫秒。 |
| `douyinMaxReplyBytes` | 1,048,576 | 数据站完整 JSON 响应上限，范围 1 KiB–16 MiB。 |
| `douyinMaxWaitSeconds` | 60 | `wait_seconds` 上限，范围 0–600。 |
| `douyinPollIntervalMs` | 5,000 | 等待期间两次记录查询的间隔，范围 1,000–60,000 毫秒。 |
| `douyinListLimit` | 300 | 一次查询请求的记录数，范围 1–500；数据站单页最多 500 条。 |
| `dataStation` | `false` | 提供数据页签的数据站远程方法并注册 `data_station_rank`、`data_station_search`、`data_station_requeue`（立即转写）、`data_station_douyin_curve`、`data_station_douyin_clips` 和 `data_station_novel`；桌面默认启用。 |
| `dataStationPath` | `/data/api/muse-client/data` | 拼接到 `baseUrl` 源站的成员路由前缀，路径段规则与 `douyinStationPath` 相同。 |
| `dataRequestTimeoutMs` | 20,000 | 一次数据站读取或立即转写及其完整响应的时限，范围 1,000–120,000 毫秒。 |
| `dataMaxReplyBytes` | 8,388,608 | 一个榜单或储备看板完整 JSON 响应的上限，范围 1 KiB–32 MiB。 |
| `dataSearchPageSize` | 10 | 一次 `data_station_search` 返回的作品数，范围 1–50。 |
| `adminConsole` | `true` | 提供管理员的只读公司远程方法。 |
| `knowledgeTool` | `false` | 让每个 Bot 不用加载就带着 `muse_kb`：用管理台的知识库读取，账号自己的一轮按账号权限，别的一轮只给全员可读的页。 |
| `knowledgeGuard` | 无 | 拒收往知识库里写、和被拦考题原稿相同或写了被拦考题剧名的文件工具写入：`root`（知识库文件夹）和 `fingerprints`（管理台的 `MUSE_CONSOLE_EXAM_GUARD_FILE`），都是绝对路径。 |
| `consoleTools` | `false` | 提供 `muse_console_read` 和 `muse_console_change`：管理台的能力清单，以及要在卡片上由本人确认的两步改动；还有 `muse_script_hand_in`，把剧本交进剧本库（定稿或加一版要本人在卡片上确认，新剧本的初稿不弹卡）；以及 `muse_script_fetch`，把剧本库里一本剧本的某一版存进工作区。 |
| `scriptHandInRoots` | `[]` | 除会话工作目录外，`muse_script_hand_in` 还能交这些绝对路径目录里的文件；符号链接指到这些目录外面的不收，写相对路径在加载时报错。云上 Muse 列共用工作区和主 Bot 自己的工作区。 |
| `adminConsolePath` | `/console/api` | 拼接到 `baseUrl` 源站的管理台 JSON 路由前缀，路径段规则与 `douyinStationPath` 相同。 |
| `consolePagesPath` | `/console` | `baseUrl` 源站上管理台页面的绝对路径，`muse_console_card` 打开其中的页面；数据榜卡片打开其中的 `/data` 页。 |
| `adminRequestTimeoutMs` | 30,000 | 一次管理台读取及其完整响应的时限，范围 1,000–120,000 毫秒；也限制每次管理员修改请求。 |
| `administrators` | `true` | 提供全权管理员的授予和收回，每次都用网关管理员口令确认。 |
| `generationRecords` | `true` | 提供 `generationJobs`：从管理台副本读已登录账号的生成记录，时限为 `adminRequestTimeoutMs`。 |
| `connectors` | `false` | 通过 `connectorStates` 报告网关连接器，并注册 `drama_spend_query`、`drama_script_search`、`drama_script_download` 和 `drama_shell_upload`；桌面启用。 |
| `connectorRequestTimeoutMs` | 60000 | 一次连接器读取及其完整回复的时限。 |
| `connectorMaxReplyBytes` | 16777216 | 一次连接器读取（比如一天的剧目消耗）接受的最大完整 JSON 回复。 |
| `nexusSettledTtlMs` | 86400000 | 缓存的已结算日剧目消耗用多久后再问网关。 |
| `nexusFetchDaysPerQuery` | 31 | 一次 `drama_spend_query` 最多向网关要几天，范围 1–92。 |
| `connectorScriptDirectory` | `剧本库/剧壳` | 剧本存到工作区里的哪个文件夹（斜杠分隔），每部剧一个子文件夹。 |
| `connectorMaxScriptBytes` | 52428800 | 一次下载接受的最大剧本文件。 |
| `connectorMaxScriptFiles` | 300 | 一次下载最多存几个剧本文件。 |
| `connectorDownloadTimeoutMs` | 300000 | 下载一个剧本文件的时限。 |
| `connectorUploadPartConcurrency` | 3 | `drama_shell_upload` 一个大文件同时传的分片数。 |
| `connectorUploadPutTimeoutMs` | 600000 | `drama_shell_upload` 一次 PUT 的时限：一个小文件或一个 5 MiB 分片。 |
| `jubianConsoleTokenRef` | 不设 | 要存进网关剧变连接器的桌面剧变令牌的凭据引用，设了也会在剧变写入后请网关刷新项目；需要 `connectors`。桌面设为 `JUBIANAI_ADMIN_TOKEN`。 |
| `jubianConsoleRefreshMs` | 30000 | 两次请网关重读同一个剧变项目之间最短隔多久。 |
| `maskSignInToken` | `true` | 在每个工具结果被记录或发送给模型之前，替换保存的 Muse 登录令牌。 |
| `maskSignInToken` | `true` | 在每个工具结果被记录或发送给模型之前，替换保存的 Muse 登录令牌和保存的密钥。 |
| `maskCredentialRefs` | `[]` | 其保存值也要遮掉的凭据引用。为某个产品功能保存的引用，由挂载该功能的 profile 在这里列出。 |
| `feedbackExcerptChars` | 1,000 | 每条可选相关请求或回答摘录的可见字数，可设为 100 至 1,200。 |
| `activityReportIntervalMs` | 30,000 | 同一登录两次使用情况上报的最短间隔，范围 1,000–3,600,000 毫秒。 |
| `activityRequestTimeoutMs` | 5,000 | 尽力上报使用情况的请求时限，范围 100–30,000 毫秒。 |
| `asrRequestTimeoutMs` | 300,000 | 一次上传和读取网关响应的总时限，可设为 10,000 至 1,800,000 毫秒。 |
| `asrUploadIdleTimeoutMs` | 30,000 | 上传期间，网络传输未读取新的音频字节或收到回复的超时毫秒数，可设为 1,000 至 1,800,000；仍受总时限约束。 |
| `asrQueryTimeoutMs` | 10,000 | 单次状态查询及读取响应的时限，可设为 1,000 至 30,000 毫秒，且不得超过总时限。 |
| `remoteAccess` | `false` | 启用账号绑定的桌面连接；Muse 桌面默认启用。需要桥接、Connection 和 Web server 提供者。 |
| `remoteDeviceName` | 未设置 | 账号电脑列表里显示的电脑名称，1 至 80 个字符，不含控制字符；未设置时使用操作系统主机名。Muse 桌面端通过 `MUSE_DESKTOP_DEVICE_NAME` 设为电脑名称。开发版缩短名称时为「开发版」和源码目录名留出空间。 |
| `remoteChunkBytes` | 32,768 | 需确认的数据段大小，可设为 1,024 至 32,768 字节。 |
| `remoteAckTimeoutMs` | 15,000 | 握手和数据确认超时，可设为 1,000 至 120,000 毫秒。 |
| `remoteReconnectMaxIntervalMs` | 60,000 | 网络断开后的最大重连间隔，可设为 1,000 至 300,000 毫秒。 |
| `failureTrace` | `false` | [失败记录](#failure-traces)；设为对象即启用：`calls`（20，1 至 200）、`summaryCalls`（5，0 表示不加那一行，不超过 `calls`）、`argumentChars`（160，20 至 2,000）、`maxFiles`（20，1 至 1,000）、`maxAgeDays`（14，1 至 3,650）和 `exitSampleMs`（5,000，0 表示不留退出记录，最大 600,000）。Muse 桌面设为 20 次调用、5 次摘要、20 个文件、14 天，并每 5 秒记一次退出记录。 |

[配置目录](../../../docs/config-catalog.zh.md)由插件 schema 生成。装载本插件前需挂载 `tools`、`llm`、`sessionProjections`、`agentDefaultModel` 和 `sessions`；桌面 Host 组合已提供这些必需服务。本包已包含在桌面 Host 配置中，不是独立应用启动入口。

### Desktop access from the website

启用远程访问时，登录或恢复已保存的账号会主动连接网关。在网页版登录同一账号，即可使用桌面端的会话、文件和进度。离线时，网页版显示 **您的电脑上的 Muse 未启动** 并检查恢复连接，不会启动替代的云端 Agent。每台安装发送持久 UUID、电脑名称和操作系统。同一账号可同时连接多台电脑；网页版选择其中一台，并让每个标签页绑定该电脑。切换入口在新标签页打开电脑列表。会话与文件保留在各自安装中。

连接器在 Web server 监听的地址上用现有 Host 启动授权换取私有 Host cookie：桌面端是回环地址，云端主机是它的私网地址。该 cookie 与 Muse 会话都只放在 HTTP 请求头。切换账号会等待旧连接关闭。退出先断开连接再联系网关；失败时，该已保存会话修订保持暂停，直到重新登录。关闭浏览器数据流只移除观察者，不取消 Agent 工作，也不重试已提交请求。账号撤权与会话过期会关闭访问。被拒绝的连接不再重试：控制消息 `rejected`、关闭码 1008、升级请求返回 HTTP 401 或 403 都会停止重连；HTTP 429、5xx 等其他握手失败照常退避重连。被拒绝后 Host 验证一次已保存的登录。网关不再接受的登录会被删除，账号状态在重新登录或退出前读作已退出并带 `expired: true`；网关仍接受的登录保持保存，连接保持停止，直到下次登录或重启。

根会话的一轮中，已提交的用户输入会尽力向 `/api/muse.activity` 发送 `task-start` 标记，供管理员统计使用情况。目标自动续轮、子代理、历史记录和模型目录刷新不会上报。请求不含任务标识、标题、路径、消息或客户端时间戳，由网关记录服务器时间。Host 捕获并复核已保存的登录版本，使用 `activityReportIntervalMs` 限制同一登录的上报频率，以 `activityRequestTimeoutMs` 限定请求时长。重叠的根会话轮次合并处理，同时最多有一次未完成的账户读取和一次未完成的网络请求。上报不延迟任务、不重试失败写入，也不持久化发送队列，因此离线使用可能未被记录。插件卸载会取消并等待尚未结束的上报。

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>实现细节 — 点击展开</summary>

通过身份验证的 `museAccount` Remote 命名空间把[设置界面](../../client/ui-muse-account/README.zh.md)调用送至 Host 账号控制器。控制器向已配置的网关提交凭据、确认返回的身份，并把绑定网关源地址的 cookie 原子写入产品主目录。Remote 响应只包含固定错误类别和账号身份，不包含密码或 cookie。

未注入传输实现时，账号网关的每次请求都读取当前的全局 fetch；显式注入的传输实现在客户端存续期间保持不变。

只有当前网关返回严格的 `admin: true` 与精确的 `/admin` 路径时，已验证账号状态才提供管理员入口。Host 将该路径转换为已配置源地址下的网址，丢弃其他管理员目标。本地缓存状态从不提供管理员入口，登录持久化只在既有会话字段旁保留用户名、环境与工作区标签。

已认证的 `museAccount.details` Remote 携带保存的 cookie 读取 `/api/muse.account/details`，校验最多 4 MiB 的响应，并丢弃私有字段和未知字段。完成前登录 revision 发生变化会拒绝结果。网关验证账号归属，调用方不能选择其他账号。Muse 的直连与租约模型路由使用准备路由时捕获的登录和既有请求 UUID，向 `/api/muse.account/usage` 发送一次不含正文的结束收据。中转请求由网关记录，桌面不会重复上报。直连收据只包含路由标识、状态与校验后的计数，不包含消息、会话标识或供应商凭据。收据工作不延迟或重试模型输出，Host 销毁时取消并等待在途上报结束。

已认证的 `museAccount.feedback` Remote 接收经 Typert 验证的标识和评分，核对实际反馈目标，捕获绑定源地址的账号 revision，并在准备文字后重新核对。它携带捕获的 cookie 和 Origin 请求头，向同源 `/api/muse.feedback` 发送一次 JSON POST，不跟随重定向，不重试结果未知的写入。保存凭据必须匹配账号名及实际提交的标题、正文和分类。提交期间切换账号会报告账号变化结果，应查看原账号意见箱。Muse 桌面关闭上游会话日志发送插件。输入 Host 命令 `/feedback <text>` 仍只记录本地意见。

仅 Host 使用的 `MuseAsrClient` 为 `audio_transcribe` 工具读取同一账号会话。提交携带收据可选的 `X-Muse-Asr-Purpose`（`subtitles` 或 `screenplay`）；查询使用按账号隔离的既有任务 ID。省略用途保留旧路由。客户端校验可选用途、实际服务版本、已受理排队状态、固定错误类别、受限提供方诊断和恢复指示。未知元数据保持缺失，不能由用途推断旧任务的版本。分句与字词时间戳保留秒数，拒绝无效时间范围。桌面不暴露提供方密钥、资源选择器或 TOS 凭据。未登录、网关不可用或服务器未配置 ASR 都明确报错。服务器部署与任务限额见 [`services/muse-accounts`](../../../services/muse-accounts/README.zh.md)。

Host 转写调用同时接受调用方取消信号与请求超时。取消会终止上传和响应读取，保留调用方的取消原因，并等待传输或未读取响应体清理完成后结束。取消不会撤销网关已受理的任务。

转写拒绝区分队列容量、上传繁忙、账号请求频率、提供方服务限制、账号日额度和幂等冲突。客户端保留校验后的 `Retry-After` 秒数，以及安全的诊断类别、操作、HTTP 状态和数字提供方码；丢弃响应正文、签名 URL、账号及资源身份和凭据。一次 HTTP 调用内不重试提交；由持有收据的工具控制明确恢复。

本包不发布运行时不变量伴随插件，因为账号控制器与模型注册表拥有可观察的账号和路由状态。

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [MCP 客户端](../../mcp/mcp-client/README.zh.md) — 带服务端名称的工具命名与生命周期。
- [桌面应用组合](../../../apps/desktop/README.zh.md) — 已交付的应用配置。
- [移除内置知识库](../../../docs/upgrade-guide/v0.2.1-alpha.1/muse-account-kb-removal/guide.zh.md) — 已移除工具与自定义 MCP 配置。

-----

<a id="model-experience"></a>
## Model Experience

### Request context and condition

#### What the model sees

模型请求使用选定的账号提供方与模型。可选账号搜索通过原有 `web_search` 工具返回校验过的来源。启用 `douyinDownloadTool` 时，延迟加载的 [`douyin_download`](../../../docs/tool-catalog.zh.md#deepseek-aidsh-muse-account) schema 以中文描述数据站抖音下载；结果包含作品状态、公开存储地址和固定失败代码。启用 `dataStation` 时，延迟加载的 `data_station_rank` schema 以中文描述数据榜；结果是最多 50 部作品的紧凑 JSON，带筛选摘要和一句 `muse rank` 写法，数据榜卡片的视图不进模型看到的文字。延迟加载的 `data_station_search` schema 以中文描述全收录搜索；一页结果是最多 `dataSearchPageSize` 部作品的紧凑 JSON。延迟加载的 `data_station_douyin_curve` schema 以中文描述抖音每日曲线；结果是最多 90 天的紧凑 JSON，每天一个日期、播放量和日增。延迟加载的 `data_station_novel` schema 以中文描述取原小说；结果是工作区路径、章数和字数、范围、来源地址和下一步，从不包含正文。本包不提供账号状态或知识库工具 schema。密码和 cookie 不进入工具参数及结果。模型图片预算超出时，已组合的图片卸载执行器会记录最早图片的占位文字；模型仍可重新读取原附件。启用 `connectors` 时，延迟加载的 `drama_spend_query`、`drama_script_search` 和 `drama_script_download` 用中文描述剧目消耗查询和剧壳剧本的搜索与下载，写明渠道和受众；结果是紧凑 JSON，`notes` 里写明时间段、取数时间、盘中和没读到的日子以及下一步，从不包含连接器 token 或签名链接。在做对照考试的剧回 state `exam`，`guidance` 里是一句中文。延迟加载的 `drama_shell_upload` 用中文描述剧壳上传；结果列出计划，或剧壳编号、传了、跳过和没传上的文件以及下一步，从不包含签名地址。

#### Token effect

打开 `knowledgeTool` 时，`muse_kb` 的 schema（约 300 个词元）不延迟加载，每次模型请求都带着，结果按普通工具历史进上下文。Muse 桌面启用 `feedbackTools` 时，模型请求包含提交和查询工具 schema，附件下载 schema 通过工具发现按需加载。反馈结果进入正常工具历史。反馈和媒体工具均关闭时，本包不增加工具 schema 或系统提示词文本。启用 `mediaTools` 注册四个延迟加载 schema，由发现机制控制请求准入，接受的结果进入正常工具历史。启用 `generationTools` 注册四个延迟加载 schema，加上 `videoGeneration` 时七个；每次调用只返回逐项任务编号和产出编号，保存返回相对路径和逐项代码，`generation_job` 列表每页最多 50 个短行，提示词开头最多 40 字，多行共有的提示只写一次。视频批次结果默认只逐行列出进行中或有问题的集，每集约 140 字节，其他集只写名字；完整视图 100 集不超过 16 KB；每次批次运行结束或中断，向对话注入一条通知。启用 `douyinDownloadTool` 注册一个延迟加载 schema；整部合集的结果列出每个返回剧集及其地址，因此最多 `douyinListLimit` 个作品条目进入工具历史。可选账号搜索沿用原有网页工具 schema，并将返回的来源追加到会话。失败记录不增加 schema、提示词文本或消息；摘要行只进入客户端的失败文字。开启 `generationTools` 和 `assetCard` 时，工具发现还可加载两个延迟 schema（`muse_asset_card`、`muse_asset_generate`），结果是卡片的精简 JSON 摘要。 打开 `knowledgeGuard` 时，被拒的 `write`、`edit` 或 `apply_patch` 只返回一句工具错误「这段内容不能写进知识库，请换个写法」（约 15 个词元），工具本身不运行；这项不加 schema，也不加提示词。

#### KV Cache effect

账号设置与状态保留为 Host 和 Client 数据。官方账号的 `deepseek-flash` 与 `deepseek-v4.1-flash-261017` 路由按会话顺序保留变化后的系统文本，使此前的请求前缀保持不变。其他账号路由沿用各自声明的提示词行为；工具新增仍取决于各路由的工具历史支持。模型选择仍决定可复用哪个提供方的缓存。

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

以下限制适用于内置桌面账号流程。

- **同一系统用户的文件访问** — 保存的 cookie 不在模型会话中，但以同一系统用户身份运行的智能体进程，仍可能通过文件工具读取会话文件。设置页和 Remote 路由不提供完整隔离；更强的隔离需要系统凭据库、独立账号或更严格的沙箱读取权限。`maskSignInToken` 让这样读到的令牌不进入工具结果，但智能体在输出前编码或变换过的令牌认不出来，它自己的命令也仍然可以带着令牌发请求。
- **依赖网关** — 账号授权的模型、网页搜索和语音需要已部署的匹配网关服务。只发布源码不会启用这些能力。
- **用量覆盖范围** — 账号历史中可能仍有旧版客户端上报的直连计数，这些是客户端上报，并非供应商账单。接入统计前的历史调用不会重建。
- **已保存的生成结果** — `generation_job` 保存会把产出写入工作目录，但不会导入素材库，也不像公司媒体导入那样写来源回执；卡片通过网关签名链接预览产出。Host 在检查会话文件策略后用自身的文件系统调用写入保存的文件，而不是像公司媒体导入那样通过受限辅助进程写入，因此保存只支持 Host 本地文件系统上的工作目录；FFprobe 和 FFmpeg 在受限环境中运行。
- **视频批次记录** — 批次文件留在运行它的 Host 的账号目录下，从不清理；待确认批次一直保留，直到 `video_batch stop` 丢弃。结束通知在空闲对话中等到下一轮才被读到。回读被网关拒绝时，镜头保持不确定，直到批次再次运行；网关从未收到的已写入请求在回读时成为该镜头的提交。任务以 `uncertain` 结束的镜头不会被批次再次读取，可用 `generation_job` 读取该任务。
- **失败行的显示** — 最近调用这一行随 `api-session/error` 送出，Web 客户端把它存为 Session 快照的 `lastAgentError`；聊天界面的失败卡片取自日志里的 `turn/end`，目前还不显示这段文字。只有 Session 存储为每个 Session 保留文件夹时（JSONL 后端）才写记录文件，删除 Session 文件夹时记录随之删除。
- **依赖数据站** — `douyin_download` 需要数据站在 `douyinStationPath` 下的账号令牌路由及其成员名单。缺少时每个操作都报告 `unavailable` 或 `team-access-required`，不会改用本地下载器。
- **资产卡跟进** — Host 在内存里跟进已提交的资产图片；重启后在读取卡片或调用卡片工具时恢复跟进。正在用的版本只记在项目的卡片文件里，不同步到剧变项目资产。卡片没有音频类：Muse 没有配音或配乐合成能力来生成它。
- **知识库写入检查的范围** — `knowledgeGuard` 只查 Host 的文件工具；shell 命令写的内容到提交时才查，写了不提交的页留在磁盘上，要等 root 每晚的核对找出来。Bot 读得到指纹文件，能拿已经猜到的剧名或编号去对；这样做会留在它的工具调用里。
- **`muse` 第一版** — 桌面和云上发版还没装上这条命令；还没有「/」菜单卡片；管理台日志里也还没有 `x-muse-via: cli` 标记。`muse rank` 的 `--category`、起止日期、`--q` 和翻页要等数据榜改版；`muse tasks` 只能用 `--mine` 筛。常驻 bash 工具（`dsh-tool-bash-persistent`）不设任何受管变量，在那里跑的命令分不出自己在一轮里，会像人的终端一样读保存的登录。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文 — 点击展开</summary>

无。

</details>
