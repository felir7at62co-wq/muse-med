---
description: "使用和部署 Muse Web 管理台，查看个人用量、安排制作任务和管理运营。"
kind: "package-reference"
---

# Muse console

[English](README.md) | 中文

## Summary

点击 Muse 客户端侧栏的 **Web 后台**，或打开 Muse 网站的 `/console`，查看个人用量并进入 Bot 工作台、数据站、我的电脑和意见箱。管理员还可以安排制作排期、查看组织用量和服务状态。聊天和生成在 Muse 内完成。

## Pages

- **总览**（`/console`）：从这里进入个人用量和现有 Muse 网站页面。运营管理入口只对管理员显示。
- **我的用量**（`/console/usage`）：查看当前登录账号的语言模型调用、估算花费、每日次数和模型明细。管理员打开此页也只看自己的数据。
- **任务表**（`/console/tasks`）：管理员可以新建任务并填写开工与交付日期。使用本地排期时，可按剧名和风格创建任务，指派编辑、生成和资产师，搜索和筛选排期，在时间线、表格和看板间切换，并在人手视图查看四周任务量和待分派岗位。使用飞书排期时，可查看配置的表格并打开对应的飞书视图。在编辑器中填写或清除镜流项目 ID，即可更新关联。管理台在接受新的关联前核对访问权限。更换或清除关联项目会重置任务的交付状态。
- **项目**（`/console/projects`）：搜索有权访问的镜流项目，按集查看已出片镜头数和项目资产。镜头已有可用视频时计入出片数。启用任务存储后，管理员可以在项目详情标记或撤销关联任务的交付状态。项目和任务表显示同一交付状态。
- **剧本库**（`/console/scripts`）：搜索已发布的工坊剧本，按版本阅读和下载分集正文，也可打开关联的镜流项目。剧本权限和可用版本由工坊提供。启用任务存储后，管理员可以从已发布版本打开任务草稿。使用版本 1 时，选择**用 V1 建排期**。草稿带入剧名、风格和确切的剧本版本。该版本已关联当前账号有权访问的镜流项目时，草稿也会带入项目 ID。管理员保存后，任务才会加入排期。
- **生成记录**（`/console/records`）：按北京时间整天算的今天、7 天、30 天合计；按人、按部门的花费；每次模型调用一行，含线路、结果、token 数、耗时和估算花费；可按部门、人、线路、模型、状态筛选；可导出最多 10,000 行 CSV。导出的单元格如果像表格公式开头，会在前面加 `'`。
- **花费**（`/console/spend`）：本月、上月、7 天或 30 天的估算花费、调用数、人数和未定价调用数；每天一根柱子；按部门、按人或按模型排行。
- **服务**（`/console/services`）：每个配置的服务在 systemd 里的状态、启动时间、重启次数和发布版本，以及最近 24 小时每条模型线路的调用量、失败率和平均耗时。

## Access

管理台把访问者的 `__Host-muse` 登录 Cookie 转给本机账号网关。每次页面请求用 `/api/muse/identity` 验证会话和管理员身份。需要成员名单的管理员页面还要求 `/api/workbench?scope=organization` 返回已授权的组织数据。会话缺失或过期返回 401 并给出登录链接。普通成员访问管理员页面返回 403。网关失败返回 502。

项目页和剧本库通过现有同源工作台接口读取镜流和工坊的数据。两个服务分别校验每次请求的账号与资源权限。

## Data

`export.mjs` 由网关的服务账号运行，每分钟一次。它以只读方式打开网关的 `requests.sqlite`，把同样的元数据列写进 `export.sqlite`；每次重读最近 30 分钟，让已结束的请求覆盖进行中的旧记录；另外维护一张按天、按账号、线路和模型汇总的表，用来算区间合计。数据保留 120 天。目标库用回滚日志模式、权限 0640、属组 `muse-console`，管理台只读打开。第一次运行会复制全部历史：285 万行约 3.5 分钟、760 MB。

估算花费按版本化的价目表（`MUSE_CONSOLE_PRICES_FILE`）逐线路、逐模型计算：未命中缓存的输入、命中缓存的输入、输出，单位为元/百万 token。没有对应价格的调用记为「未定价」，不按 0 算。估算不是供应商账单。

使用本地排期时，管理台用独立的 SQLite 文件保存任务。新建数据库的任务表为空。备份管理台状态时一起保留该文件。打开版本 1 文件前，请参阅[制作排期数据库升级指南](../../docs/upgrade-guide/v0.2.2-rc.2/muse-console-schedule/guide.zh.md)。

## Configuration

基础环境变量见 `deploy/console.example.env`。`MUSE_CONSOLE_GATEWAY_ORIGIN` 必须是纯本机 HTTP 地址。`MUSE_CONSOLE_SERVICES_FILE` 列出 `{id, name, unit, release?}`；`release` 是一个符号链接，它指向的目录名就是运行中的版本。配置不合法时进程启动即退出。

将 `MUSE_CONSOLE_TASKS_DB` 设为管理台可写状态目录内的绝对路径，启用任务表。将 `MUSE_CONSOLE_PUBLIC_ORIGIN` 设为浏览器访问的 Muse 网站源。管理台使用它验证提交，并通过当前 Muse 会话核对工坊剧本版本和镜流项目权限。systemd 单元会创建私有目录 `/var/lib/muse-console/tasks`。

### 飞书排期

将 `MUSE_CONSOLE_FEISHU_SCHEDULE_CONFIG` 设为私有 JSON 文件的绝对路径，文件包含 `viewUrl`、`appConfigFile` 和 `mapping`。可选 `refreshMs` 默认为 30,000 毫秒，接受 5,000 到 300,000 的整数。`viewUrl` 必须是明确指定数据表和视图的飞书多维表格 HTTPS 链接，格式为 `https://<tenant>.feishu.cn/base/<base token>?table=<table ID>&view=<view ID>`。`appConfigFile` 指向另一份私有 JSON 文件，使用绝对路径，填写企业自建应用的 `appId` 和 `appSecret`。如果填写 `appType`，值须为 `"custom"`。应用需要读取视图和字段、查询视图记录、按 ID 读取表记录以及写入表记录的权限。POSIX 系统上，两份文件仅允许属主访问。

用飞书字段元数据里的固定字段 ID 和数字类型配置各个映射键，格式为包含 `id` 和 `type` 的对象。写入单选字段的文本须与现有选项名称一致。

| 映射键 | 飞书字段类型 | 要求 |
|---|---|---|
| `project` | 文本（1） | 必填，剧名 |
| `style` | 文本（1）或单选（3） | 可选，制作风格 |
| `delivered` | 复选框（7）或单选（3） | 必填，交付状态。使用单选时，将 `deliveredOption` 设为表示已交付的已有选项 ID。空值及其他已有选项均按未交付读取。将 `pendingOption` 设为不同的已有选项 ID，或设为 `null` 以便在撤销交付时清空该字段。 |
| `jingliuProjectId` | 文本（1）或超链接（15） | 可选，项目关联。超链接指向配置的 Muse 项目页，并通过 `project` 查询参数指定项目。 |
| `workshopScriptId`、`workshopVersion` | 文本（1）或数字（2） | 可选，用正整数记录确切的工坊剧本和版本 |
| `kickoff`、`deadline` | 日期（5） | 可选，按北京时间填写 |
| `board`、`copyright` | 文本（1）或单选（3） | 可选，排期字段 |
| `notes` | 文本（1） | 可选，备注 |
| `editorId`、`generationId`、`assetId` | 单人员字段（11） | 可选，岗位人员。在飞书里修改分派。 |

飞书模式按飞书返回的顺序显示指定视图的可见列和记录。滚动表格可查看所有字段与记录，表头和首列保持可见。页面可见时自动刷新并保留表格的滚动位置，编辑器打开时暂停。点**刷新**可重新读取视图。首次读取失败会显示错误。刷新失败时标明已显示的记录可能过时，直至读取成功。新建任务或更新交付状态时，管理台核对当前 Muse 管理员和关联项目的访问权限，写入飞书并回读记录。交付操作更新映射的交付字段。新任务是否出现在视图中，取决于视图的筛选条件。

飞书模式也需要 `MUSE_CONSOLE_TASKS_DB`。管理台用独立的 `${MUSE_CONSOLE_TASKS_DB}.feishu.sqlite` 文件保存创建回执，重试可以返回原记录。风格、项目 ID、剧本 ID 或版本未配置飞书字段时，管理台也会按飞书记录 ID 将对应值保存在该文件中。备份管理台状态时一并保留该文件。关闭飞书模式时使用独立的本地 SQLite 排期。

## Deployment

1. 建系统账号和组 `muse-console`；建 `/var/lib/muse-console/export`，属主 `muse-gateway:muse-console`，权限 2750；把本目录复制到 `/opt/muse/console/` 下的一个发布目录，并让 `current` 指向它。
2. 环境变量文件放在 `/etc/muse/console.env`（由 systemd 读取）；价目表和服务清单放在 `/etc/muse-console/`，属主 `root:muse-console`，目录 0750、文件 0640；再安装 `deploy/` 里的 systemd 单元。管理台账号进不了 `/etc/muse`。
3. 先手动跑一次 `muse-console-export.service`，等第一次复制完成；再启用 `muse-console-export.timer`，启动 `muse-console.service`。
4. 把 `deploy/nginx-console.conf` 放进主站 TLS server 块、兜底 location 之前，检查配置后重载 nginx。
5. 验证 `/console/healthz` 返回 `ok`，未登录访问 `/console` 返回 401。检查普通成员可以打开自己的用量页，管理员可以打开生成记录。在启用了任务存储的开发环境中，以管理员身份打开任务表并保存一条测试任务。

回滚：删掉 nginx 里这两段 location，停掉管理台和定时任务；不碰网关。管理台收到 SIGTERM 后 10 秒内退出。

## Tests

在本目录用 Node 22.12 或更高版本运行 `node --test`。
