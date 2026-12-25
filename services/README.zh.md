---
description: "与桌面应用分开部署的 Muse 服务版本化源码。"
kind: "reference"
---

# Muse 服务

[English](README.md) | 中文

## Summary

[`muse-accounts`](muse-accounts/README.zh.md) 收录账号网关的源码与测试。桌面构建不会启动它；发布时需将其与对应版本的 runtime 和 global 包一起复制到独立的服务器发布目录。

[`muse-runtime`](muse-runtime/README.zh.md) 提供独立部署的工作间 broker 的优雅关闭入口。

[`muse-media`](muse-media/README.zh.md) 由私有 DTK 部署和账号授权网关组成，提供公司媒体服务；上游凭据留在服务器。

[`muse-host-retention`](muse-host-retention/README.zh.md) 盘点主机上的应用版本和归档日志并规划其保留期。账号数据库、员工项目、提供方凭据及媒体卷不作为清理目标。

[`data-station`](data-station/README.zh.md) 收录 `/data/` 数据站的源码：提供平台榜单、抖音搜索与下载，以及为每日爆款转写供片的储备看板。

实验项目 [`muse-ledger`](muse-ledger/README.zh.md) 收录供应商调用的只追加花费账，以及报告供应商线路被拒或没数据的监控。目前没有线上写账方往里写，桌面构建也不会启动它。

[`muse-download`](muse-download/README.zh.md) 在服务器上下载红果短剧：按剧名找到剧，全服务器经一个总闸下载，每一集只存一份，再发限时链接。桌面构建不会启动它，目前也还没有部署在跑它。
