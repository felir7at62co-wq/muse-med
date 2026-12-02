---
kind: upgrade-guide
description: 短剧工作台移除 LibTV API 和命令行对接。
---

# 工作台下线 LibTV

[English](guide.md) | 中文

## 变更

工作台移除 LibTV 任务、命令行和字幕后期的路由及菜单。这些路径返回 404。项目预算和价格选项也会移除这个渠道，并拒绝新的额度授权、报价、预占或核销。历史用量、金额和已导入素材仍可查看。

## 迁移

1. 停止请求 `/studio/api/v1/muse/` 下的 `libtv`、`libtv-cli`、`libtv-postproduction` 和 `company-cli` 路径。使用同一版本部署网关和工作台前端，从网关部署配置移除 `MUSE_COMPANY_CLI_CONFIG`。
2. 打开原项目及素材库，确认已导入素材仍能打开。核对预算和价格设置只列当前渠道。在[工作台用量页](../../../../integrations/localminidrama/cloud/README.zh.md)查看历史花费。
