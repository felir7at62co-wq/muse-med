---
description: "部署并验证 Muse 网页管理台：每人用量和额度、服务器状态、剧本、数据榜、技能和意见，按角色分权限，并给 agent 一个只读接口。"
kind: "package-reference"
---

# Muse console

[English](README.md) | 中文

## Summary

Muse 管理台是单独部署的网页服务，挂在 Muse 主站的 `/console` 下。这里只看和管用量，干活还是在 Muse 客户端里。登录 Muse 的人都能打开，各自看到自己角色允许看的部分。管理台有一份自己的网关请求记录副本，页面从不去查网关的用量库。它不持有网关凭据和供应商密钥，也不保存对话内容。

## Pages

- **用量**（`/console/usage`）：今天、7 天、本月或上月。聊天不收钱、不限量，按 tokens 算（输入、输出和缓存占比）；钱只算付费生成（生图；视频、超分和擦除）。每天一张花费图、一张 tokens 图；按人、按模型排行。普通员工直接进自己的页（`/console/usage/person`）。
- **生成记录**（`/console/records`）：每次模型调用一行，写 tokens，不写钱；可筛选，可导出最多 10,000 行 CSV。像表格公式开头的单元格前面加 `'`。
- **用量管理**（`/console/quota`）：每人一个月一个生成额度（元），生图、视频、超分、擦除合在一起算，聊天不算（空着就是不限；填 0 表示一花钱就到线）；部门统一设；组长看哪些部门；待发的提醒；改动记录。
- **剧本库**（`/console/scripts`）：剧本的集数进度、字数、每分钟字数（低于 450 会标出来）、版本和下载；每一集点开就地读全文。筛选有全部、我的（自己做的或存过版本的）、定稿、转写中、改编中（还没定稿的换梗、改编、精修）、待查。做这份剧本的人、存过它版本的人、看得到做它的人的组长，以及主人和管理员，能在网页上改：「改这一集」存成下一版（每一版写着改了哪几集；存的时候剧本已经有了更新的版本，就把表单连同刚写的字再摆出来），「定稿」把它标成定稿。剧本页写着它是从哪份剧本改来的，也写着它被改成了哪几份。
- **数据榜**（`/console/data`）、**技能市场**（`/console/skills`）、**意见箱**（`/console/feedback`）：用看的人自己的登录去读数据站、市场和网关。意见详情会显示附件数量。管理员能改意见状态、回复。
- **连接器**（`/console/connectors`，`MUSE_CONSOLE_CONNECTORS` 为 true 时打开，跟会存连接器 token 的网关版本一起上）：网关管着的每个连接器一张卡（r41 起是消耗和剧壳，剧变以后加），一个只写的 token 框、「测试连接」和「删除」。token 用看的人自己的登录交给网关，管理台不存、不记、不显示。`?c=<id>` 标出桌面打开的那一张。**记录**列出网关用这些 token 调过什么，跟用量同一套规则：主人和全权管理员看所有人的，组长还看本组组员的，其他人只看自己的。
- **服务器状态**（`/console/server`）：先列出哪里不对，再分格显示服务、网关内存、出错率、上游 402/429、硬盘和 inode、中央 Muse 体检、转写产出、登录和证书到期，以及网关要读的两个文件多久没更新。只显示，不报警。
- **我的电脑**（`/console/computers`，人人有）：这个账号登录着、现在连得上的电脑，云上 Muse 排第一，每台有「进入」，点了就远程用它（网关的 `/desktop/<编号>/`）。用看的人自己的登录从网关读；这里是进入一台电脑的唯一入口，管理台别的页都不要求选电脑。

侧栏固定在窗口里，页面往下滑它不动，登录的人一直在侧栏底部；窗口矮的时候只有菜单自己滑。人名完整显示，部门路径是名字下面的小字，去掉每条路径开头都一样的「企业（根部门）」，鼠标停上去看完整路径；JSON 接口里还是完整路径。

## Roles

- 主人和角色文件里的全权管理员看全部，管额度、组长和意见。只有主人改这个文件。
- 组长看用量管理页给他配的部门里的人；网关的组织视图带上 `managerAccountId` 以后，也看飞书上级关系里他下面的所有人。
- 其他人看自己的用量、生成记录和生成任务，以及共用的剧本、数据、技能和意见页。`MUSE_CONSOLE_SCRIPTS_DEPARTMENTS` 写了飞书部门（编号或名字）时，剧本库和它的接口只给这些部门及下级部门的人，加上主人和全权管理员。

每次表单提交都要带主站自己的 `Origin`、跟本人登录绑定的令牌，内容不超过 16 KB。每次改动都记下是谁改的。

## Muse interface

一个人的 Muse 或别的 agent 从 `/console/api/` 读同一份数据（JSON）：`usage`、`person`、`records`、`generations`、`quota`、`people`、`systems`、`scripts`、`script`、`connector-calls`。每次请求在 `x-muse-account-token` 里带这个人自己的账号令牌，拿到的跟他在浏览器里看到的一样。不认 cookie，带 `Origin` 的请求拒绝，每个账号每分钟最多 60 次。这个接口除了 `POST /console/api/scripts` 都不改数据。Muse 用这一个交剧本，JSON 里写：`title`；`kind`，取 transcribe、swap、adapt、refine、original 之一；可选的 `drama`（title、platform、workId）；`parent`（scriptId、version）；要给已有剧本加一版时写 `scriptId`；`scope`，取 whole 或 episodes；`bot`；`episodes`。它只新加剧本或新加一版，同时记下出处：谁、哪个组、原剧、上一份；没给 parent 时，按 `drama.workId` 推断。它不删任何东西。`scripts` 可以带 `status`（final、transcribing、adapting、checking、missing）和 `mine=1`，每一行带上它的 `state`。`script` 每次最多给 20 集，每个版本写着它改了哪几集。

`generations` 照和生成卡片对好的约定：`state`、`kind`、`from`、`to`、`cursor`、`q`、`who`、`project`、`limit`（1–50）。`who` 不传就是本人，按角色判断能不能看。超过 31 天的时间段截成 31 天，回包里的 `window` 写实际查的那段。带筛选时一次最多扫 2,000 行，所以一页没满但有 `next` 表示后面可能还有。换了筛选再用旧的 `cursor` 回 400 `cursor_mismatch`。钱没对过账之前都是 `estimated`；没定价的 `fen` 是 null。产出只给编号，链接由网关签。

## Gateway files

管理台给网关写两个小文件，都是先写临时文件再改名：

- **停用名单**（`MUSE_CONSOLE_STOP_LIST_FILE`）：本月额度用完的人，每分钟重写。`MUSE_CONSOLE_QUOTA_ENFORCED` 为 false 时名单是空的，这样提醒说「只提醒」时网关也确实不会停人；跟会拦截的网关版本一起上线时改成 true。开关打开后，文件里还有一段 `quotas`：本月设了额度的每个人（停没停都算）的额度和已用（分），网关据此告诉本人还剩多少。每一项带 `reason`，网关原样给本人看的那句话（比如「这个月的生成额度用完了，生图、生视频先停，聊天照常；找组长 X 加」；X 是本人的直属上级，前提是这位上级也是本人的组长，否则取第一位组长），另有 `kind`、`lead_name` 给客户端用。网关不认的账号不写进名单，日志里记一次 `quota_accounts_skipped`。网关用 402 `quota_exhausted` 拒绝他们的生成提交（生图、视频、超分和擦除），聊天不查这份名单；文件超过 10 分钟没更新就全部放行。
- **谁能看名单**（`MUSE_CONSOLE_VIEWERS_FILE`）：`{version, generated_at, all, sees}`，角色或组织一变就重写，平时至少每 10 分钟写一次。网关查生成任务和签媒体链接时用它；超过 60 分钟没更新就只认本人。

额度到 80%、95%、100% 的提醒，以及一个人一天没弹审批卡的花费超过 ¥4,000 时给主人的提醒，都先排在状态库里。飞书出口接上之前不会发出去。

## Data

`export.mjs` 以网关用户身份由每分钟一次的定时器运行。它从网关的 `requests.sqlite` 复印请求元数据，每次重读最近 30 分钟，保留按天汇总表和 120 天数据。加 `--gen-source` 时也按 `updated_at` 复印网关的生成任务，往前多读 2 分钟，按任务编号覆盖；加 `--calls-source` 时用同样的办法按 `at` 复印网关的连接器调用记录。加 `--spend-source` 时复印网关按剧算的累计消耗，网关取了新数，这边就整张换新。每 10 分钟，每份剧本按原剧从这份里取消耗。生成任务用网关自己算的价，没定价的单独计数，不算成 0。聊天请求只留 tokens，价格表不再用来显示任何东西。

组织副本（名字、部门、上级关系）在管理员使用管理台时最多每 5 分钟从网关刷新一次，存在 `MUSE_CONSOLE_ORGANIZATION_FILE`。剧本每 10 分钟从 `MUSE_CONSOLE_SCRIPTS_ROOT/<剧名>/`（`第N集.md`，集数补不补到三位都行；加上 `说明.json`，没有时读云上 Muse 写的 `README.md`；格式见 `scripts.mjs`）同步进状态库，内容变了才多一个版本。上次同步以后在管理台里改过的集，文件夹再变时保留管理台里的字；在网页上点过「定稿」的，不管文件夹的说明写什么都还是定稿。只有 `README.md` 的剧是交付副本，算定稿。设了 `MUSE_CONSOLE_SHELL_IMPORT_ROOT` 时，网关写的剧壳导入文件夹也这样同步：每个文件夹是一份正版剧本，按 `说明.json` 里的 `shellId` 认（字段见 `parseShellInfo`），每集文件最多 2 MB。剧本库里正版排在前面；同一部剧的转写剧本（去掉书名号、标点、空白后同名，或者作品编号相同）不再单独列出，在正版剧本页上作为「转写版」列出。`workshop-import.mjs` 从旧剧本工坊两张剧本表导出的 NDJSON 一次导入定稿剧本，任何校验码对不上就不写。

服务器状态读只读巡查窗的 socket：打开页面时读总览（缓存 30 秒）；每小时的日志计数由后台每 10 分钟收一次，一个服务一个服务地读。

## Configuration

`deploy/console.example.env` 列出所有变量。必填：端口、网关地址（本机明文 HTTP）、主站公开地址、复印库、状态库、组织副本文件、价格表、服务清单和角色文件（`deploy/roles.example.json`）。可选，各自打开一页或一项后台工作：停用名单、谁能看名单、巡查窗 socket、剧本库目录、数据站地址（填主站公开地址，由 nginx 加数据站的钥匙）、市场目录地址，以及网关开始按停用名单拦截后设 `MUSE_CONSOLE_QUOTA_ENFORCED=true`。配置不对，进程启动时就停下。

## Deployment

1. 建 `/var/lib/muse-console/state`（0700，`muse-console`），以及 `/var/lib/muse-console/quota`、`/var/lib/muse-console/access`（2750，`muse-console:muse-gateway`，setgid 让新文件保持网关的组）。原来的复印目录不动。
2. 装新的环境文件、`/etc/muse-console/` 下的角色文件（0640 `root:muse-console`）和更新后的 unit。管理台要能读剧本库目录和巡查窗 socket（socket 的组设成 `muse-console`）。云上 Muse 的工作区只给它自己读，所以由 `muse-console-scripts-copy.timer` 每 5 分钟把交付的剧本复制到 `/var/lib/muse-console/scripts`（组 `muse-console`，管理台只读），`MUSE_CONSOLE_SCRIPTS_ROOT` 指向那里。改意见、看技能待审由网关自己的管理员标记决定，所以三位全权管理员在网关里也要是管理员。数据站走主站读时，要确认 nginx 只给数据站自己认可的已登录请求加钥匙，匿名访问 `/data/` 的人拿不到。
3. 重启 `muse-console.service`，网关不动。检查 `/console/healthz`、匿名访问回 401、员工能看自己的页、管理员能看用量、用量管理和服务器状态页，两个给网关的文件都出现了。

回退：换回上一个发布和环境文件。状态库留着，旧版本不会用它。

## Tests

在本目录用 Node 22.12 或更高版本运行 `node --test`。
