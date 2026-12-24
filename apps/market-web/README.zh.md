---
description: "构建和核查已归档的 Muse 独立 Skill 市场网页。"
kind: reference
---

# Muse Skill 市场网页

[English](README.md) | 中文

## 概述

[Muse 账号网关](../../services/muse-accounts/README.zh.md#skill-market-proxy)对市场网页和 API 返回 HTTP 404。归档网页与 [Desktop 市场界面](../../packages/client/ui-muse-market/README.zh.md)共用目录、发布包详情和上传界面。下文说明归档客户端及其原有部署约定。

## 目录

- [构建与部署](#build-and-deployment)
- [发布包与账号权限](#packages-and-account-access)
- [验证](#verification)
- [开发备注](#dev-note)

-----

<a id="build-and-deployment"></a>
## 构建与部署

工作区依赖就绪后，在仓库根目录运行 `pnpm --filter @deepseek-ai/dsh-market-web run build`。Vite 将静态文件写入 `tmp/market-cloud-web/`，资源基础路径为 `/market/ui/`。构建不会改变当前网关设置。

原有部署在以下路由提供同一份 HTML。客户端根据路径和查询参数选择页面，并支持浏览器历史导航。

| 路由 | 页面 |
|---|---|
| `/market/` | 公开 Skill 发现页 |
| `/market/manage` | 当前账号的发布记录与审核 |
| `/market/manage?view=upload` | 独立 ZIP 预览与上传页 |

原有部署长期缓存 `/market/ui/assets/` 下带内容哈希的文件。HTML 与 `/market/ui/config.json` 不缓存，配置请求单独处理。客户端依赖 `/market/catalog.json`、`/market/downloads/`、`/api/market/v1/*` 和 `/api/muse.account` 各自的路由。

公开配置提供 `limits.archiveBytes`、`limits.expandedBytes`、`limits.fileCount`、`requestTimeoutMs` 和 `metadataBytes`。可选的 `limits.recordBytes` 默认为 4 MiB；可选的 `catalogLimit` 默认为 100，且不能超过 100。配置不包含凭据或私有存储路径。配置缺失或无效时，页面显示重试入口。[传输实现](src/transport.ts)定义了可接受范围。

<a id="packages-and-account-access"></a>
## 发布包与账号权限

归档客户端请求公开目录时不携带登录 Cookie。私有页面、上传、成员下载和审核操作依赖兼容的同源账号服务。账号变化会使私有结果失效，并阻止换号重试上传。

选择 ZIP 只在本地预览。预览会校验完整发布包，并使用已保存的角色；未绑定角色时，按与 Desktop 相同的规则自动匹配。确认后，将这份已准备字节上传为私有草稿。重试保留原文件、账号、团队和请求 key。提交审核和审核通过是单独的操作；上传不会自动公开发布。

客户端在下载前核验发布包的字节数、摘要和清单。对于 `/market/catalog.json` 中的条目，客户端先核验目录中登记的 ZIP 摘要，再在浏览器中把副本转换为 Muse 发布包。原始 ZIP 和目录保持不变。下载文件不会改变已安装的 Skill 或默认版本。

<a id="verification"></a>
## 验证

[适配器测试](tests/api.spec.ts)覆盖同源请求、公开配置限制、账号身份变化、归档校验、形象绑定和已核验下载。共享界面的[浏览器测试](../../packages/client/ui-muse-market/tests/browser.client.spec.tsx)覆盖目录独立失败、下滑加载、私有内容可见性和上传尝试保留。这些检查不能替代生产登录、发布或模型运行验收。

<a id="dev-note"></a>
## 开发备注

当前网页使用共享中文文案，主题入口支持浅色和深色展示。本应用不启动本地 Host，也不维护另一份安装清单。
