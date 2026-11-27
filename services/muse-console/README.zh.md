---
description: "使用和部署 Muse Web 管理台，查看个人用量、安排制作任务和管理运营。"
kind: "package-reference"
---

# Muse console

[English](README.md) | 中文

## Summary

点击 Muse 客户端侧栏的 **Web 后台**，或打开 Muse 网站的 `/console`，查看个人用量并进入 Bot 工作台、数据站、我的电脑和意见箱。管理员还可以排期、分派制作任务、查看组织用量和服务状态。聊天和生成在 Muse 内完成。

## Pages

- **总览**（`/console`）：从这里进入个人用量和现有 Muse 网站页面。运营管理入口只对管理员显示。
- **我的用量**（`/console/usage`）：查看当前登录账号的语言模型调用、估算花费、每日次数和模型明细。管理员打开此页也只看自己的数据。
- **任务表**（`/console/tasks`）：管理员可以按剧名和风格新建任务，指派编辑、生成和资产师，填写开工与交付日期。可搜索和筛选排期，在时间线、表格和看板间切换，也可在人手视图查看四周任务量和待分派岗位。
- **项目**（`/console/projects`）：搜索有权访问的镜流项目，按集查看已出片镜头数和项目资产。镜头已有可用视频时计入出片数。
- **剧本库**（`/console/scripts`）：搜索已发布的工坊剧本，按版本阅读和下载分集正文，也可打开关联的镜流项目。剧本权限和可用版本由工坊提供。
- **生成记录**（`/console/records`）：按北京时间整天算的今天、7 天、30 天合计；按人、按部门的花费；每次模型调用一行，含线路、结果、token 数、耗时和估算花费；可按部门、人、线路、模型、状态筛选；可导出最多 10,000 行 CSV。导出的单元格如果像表格公式开头，会在前面加 `'`。
- **花费**（`/console/spend`）：本月、上月、7 天或 30 天的估算花费、调用数、人数和未定价调用数；每天一根柱子；按部门、按人或按模型排行。
- **服务**（`/console/services`）：每个配置的服务在 systemd 里的状态、启动时间、重启次数和发布版本，以及最近 24 小时每条模型线路的调用量、失败率和平均耗时。

## Access

管理台把访问者的 `__Host-muse` 登录 Cookie 转给本机账号网关。每次页面请求用 `/api/muse/identity` 验证会话和管理员身份。需要成员名单的管理员页面还要求 `/api/workbench?scope=organization` 返回已授权的组织数据。会话缺失或过期返回 401 并给出登录链接。普通成员访问管理员页面返回 403。网关失败返回 502。

项目页和剧本库通过现有同源工作台接口读取镜流和工坊的数据。两个服务分别校验每次请求的账号与资源权限。

## Data

`export.mjs` 由网关的服务账号运行，每分钟一次。它以只读方式打开网关的 `requests.sqlite`，把同样的元数据列写进 `export.sqlite`；每次重读最近 30 分钟，让已结束的请求覆盖进行中的旧记录；另外维护一张按天、按账号、线路和模型汇总的表，用来算区间合计。数据保留 120 天。目标库用回滚日志模式、权限 0640、属组 `muse-console`，管理台只读打开。第一次运行会复制全部历史：285 万行约 3.5 分钟、760 MB。

估算花费按版本化的价目表（`MUSE_CONSOLE_PRICES_FILE`）逐线路、逐模型计算：未命中缓存的输入、命中缓存的输入、输出，单位为元/百万 token。没有对应价格的调用记为「未定价」，不按 0 算。估算不是供应商账单。

管理台用独立的 SQLite 文件保存制作排期。新建数据库的任务表为空。备份管理台状态时一起保留该文件。

## Configuration

所有变量见 `deploy/console.example.env`。`MUSE_CONSOLE_GATEWAY_ORIGIN` 必须是纯本机 HTTP 地址。`MUSE_CONSOLE_SERVICES_FILE` 列出 `{id, name, unit, release?}`；`release` 是一个符号链接，它指向的目录名就是运行中的版本。配置不合法时进程启动即退出。

将 `MUSE_CONSOLE_TASKS_DB` 设为管理台可写状态目录内的绝对路径，启用任务表。将 `MUSE_CONSOLE_PUBLIC_ORIGIN` 设为浏览器访问的 Muse 网站源，用于验证表单提交。systemd 单元会创建私有目录 `/var/lib/muse-console/tasks`。

## Deployment

1. 建系统账号和组 `muse-console`；建 `/var/lib/muse-console/export`，属主 `muse-gateway:muse-console`，权限 2750；把本目录复制到 `/opt/muse/console/` 下的一个发布目录，并让 `current` 指向它。
2. 环境变量文件放在 `/etc/muse/console.env`（由 systemd 读取）；价目表和服务清单放在 `/etc/muse-console/`，属主 `root:muse-console`，目录 0750、文件 0640；再安装 `deploy/` 里的 systemd 单元。管理台账号进不了 `/etc/muse`。
3. 先手动跑一次 `muse-console-export.service`，等第一次复制完成；再启用 `muse-console-export.timer`，启动 `muse-console.service`。
4. 把 `deploy/nginx-console.conf` 放进主站 TLS server 块、兜底 location 之前，检查配置后重载 nginx。
5. 验证 `/console/healthz` 返回 `ok`，未登录访问 `/console` 返回 401。检查普通成员可以打开自己的用量页，管理员可以打开生成记录。在启用了任务存储的开发环境中，以管理员身份打开任务表并保存一条测试任务。

回滚：删掉 nginx 里这两段 location，停掉管理台和定时任务；不碰网关。管理台收到 SIGTERM 后 10 秒内退出。

## Tests

在本目录用 Node 22.12 或更高版本运行 `node --test`。
