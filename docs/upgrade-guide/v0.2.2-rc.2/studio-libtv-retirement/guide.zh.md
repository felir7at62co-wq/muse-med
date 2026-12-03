---
kind: upgrade-guide
description: 短剧工作台移除 LibTV API 和命令行对接。
---

# 工作台下线 LibTV

[English](guide.md) | 中文

## 变更

工作台移除 LibTV 任务、命令行和字幕后期的路由及菜单。这些路径返回 404。项目预算和价格选项移除这个渠道，并拒绝新增额度、报价和预占。历史用量、金额和已导入素材仍可查看。仅对能匹配到发送前失败记录、且没有待上传参考素材的 API 预占单独记录释放回执。结果不明的预占继续保留。

## 迁移

1. 停止请求 `/studio/api/v1/muse/` 下的 `libtv`、`libtv-cli`、`libtv-postproduction` 和 `company-cli` 路径。使用同一版本部署网关和工作台前端，从网关部署配置移除 `MUSE_COMPANY_CLI_CONFIG`。
2. 打开原项目及素材库，确认已导入素材仍能打开。核对预算和价格设置只列当前渠道。在[工作台用量页](../../../../integrations/localminidrama/cloud/README.zh.md)查看历史花费。
3. 对于已有终态的订单，在项目预算账目里用原条目核销经明确确认的最终账单。保留结果不明的条目，使用已保存的操作 ID 核对原订单与账单。
