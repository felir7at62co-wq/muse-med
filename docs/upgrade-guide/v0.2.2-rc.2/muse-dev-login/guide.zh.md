---
kind: upgrade-guide
description: Muse Dev 固定使用开发站账号网关，并使用开发专用的存储目录变量。
---

# Muse Dev 网关与存储目录

[English](guide.md) | 中文

## 变更

受支持的 Muse Dev 启动器使用 Muse 开发站网关，不再使用继承的 `MUSE_BASE_URL` 或测试源站变量。隔离测试可向测试 Host 夹具注入回环源站。打包的 Muse 保留原有网关选择方式。

Muse Dev 不再继承 `MUSE_HOME`、`DSH_HOME` 或 `DSH_DESKTOP_USER_DATA_DIR` 作为存储目录。原目录里的数据不会移动或删除。

## 迁移

1. 需要单独的开发 home 或浏览器数据目录时，启动 Muse Dev 前设置 `DSH_DESKTOP_DEV_HOME` 或 `DSH_DESKTOP_DEV_USER_DATA_DIR`。选择与已安装产品的数据不同的目录。
2. 隔离本机离线网关测试时，向测试 Host 配置注入回环源站，可参考 `apps/desktop/tests/muse-dev-host.built.e2e.ts`。普通 Dev 启动器始终使用开发站网关。
3. 在开发站网页登录并确认设备码。网站决定可用登录方式；桌面客户端不接收密码。
