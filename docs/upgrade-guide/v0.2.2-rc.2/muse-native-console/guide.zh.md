---
kind: upgrade-guide
description: "Muse 桌面端用按账号权限开放的工具和本机确认取代 Bot 管理台卡片与资产卡片。"
---

# 在 Muse 桌面端的会话里使用管理台

[English](guide.md) | 中文

## 变更

Muse 桌面端改用工作区里的普通会话。打开管理台页面、查榜、设置连接器凭据和查看项目图片时，不再显示 Bot 卡片。原有会话和项目文件保留在原处。历史连接器调用只显示只读标签，隐藏原参数和结果。

涉及账号权限的管理操作需要登录者本人在本机桌面会话里发起。重放的消息、定时任务和委派的任务都不能取得本人的操作权限。选题和剧本的六项有限查询仍沿用原有限制。认领、放回或改派剧本只改归属，与制作排期分开处理。桌面端继续归档原任务表、管理台项目管理和共享资产库，工作区导航和本地资产文件仍可使用。

## 迁移

1. 自定义 `muse-account` 配置中删除 `consolePagesPath`，保留 `consoleTools` 以使用管理台。桌面端不设置 `connectorTokenSave`。打开**个人空间**查看**我的电脑**和**连接器状态**。通过连接器的**设置**链接配置凭据，不要在消息里粘贴令牌。移除对 `museAccount.connectorCardSave` 的调用和对 `MuseConnectorCardResult`、`MuseConnectorCardFailure` 的依赖。单独启用的 `muse_connector_token` 只接受 `action: "save"`，已取消 `action: "card"`。
2. 如需使用 `scripts.claim`、`scripts.release` 和 `scripts.assign`，请配套升级管理台。对应操作在 `GET /console/api/muse/abilities` 和 `POST /console/api/muse/prepare` 的返回中都必须带有 `detachedClaim: true`。桌面端会隐藏不支持的操作，预备结果缺少该标记时会停止提交。保留原有排期。
3. 将 `muse_console_card` 换成查询工具 `muse_console_read` 和变更工具 `muse_console_change`。敏感操作需在本机核对。通过 `muse_script_hand_in` 提交定稿也要单次确认。提交结果不明时，先核查原记录，再决定是否重试。
4. 将 `muse_asset_card` 换成 `muse_asset_manifest`，将读取的字段从 `card_file` 改为 `manifest_file`。保留 `assets/asset-card.json` 和 `assetCard` 配置。用清单的 `version_list`、项目内相对路径和 `pick` 参数替代原先的 `/api/muse-asset/card`、`/api/muse-asset/image` 和 `/api/muse-asset/pick` 路由。只在生成新图片时调用 `muse_asset_generate`。桌面端不再向管理台上传资产卡片。
5. 用普通工具结果展示 `data_station_rank`。删除 `MuseDataToolOptions.consoleDataPage` 字段，移除 `bot.drawer.data` 和 `bot.tool.card` 两个 slot 以及原抽屉的资源注册。原先从 `@deepseek-ai/dsh-client-ui-muse-data/client` 导入的 `Read` 和 `Text` 分别改用 `PropsRuntime<'main'>['useResource']` 和自身 `PropsLocale` 的 `t` 属性。
6. 如果插件使用 `@deepseek-ai/dsh-client-ui-muse-account/client`，请移除对 `bot.background.source` 的注册。桌面端没有提供这个 slot。将用到的 `settings.museAccount` 下的 `video.*` 文案移入插件自己的语言字典。账号页仍接受既有配置中的 `videoBatchPollMs`。重新构建插件，确认打开账号页时没有请求视频批次更新。
7. 在新建的桌面会话中让 `muse_console_read` 查询 `{"do":"abilities"}`，核对当前账号可用的操作。在任务均已完成的示例项目中，只传 `project` 调用 `muse_asset_manifest`，确认能看到已有版本且没有提交新的生图任务。打开清单可能会继续跟进待处理任务，启用人像登记时还会登记人像。
