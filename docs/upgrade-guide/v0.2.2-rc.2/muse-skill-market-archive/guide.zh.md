---
kind: upgrade-guide
description: "桌面版与账号网关移除技能市场页面，保留已安装的技能及会话绑定。"
---

# Muse 技能市场归档

[English](guide.md) | 中文

## 变更

此前可从 Muse Desktop 的设置打开技能市场。桌面端不再注册 `muse-market` 和 `muse-market-creator` 面板、相应的导航入口、上传和审核操作，以及 `muse-market-cloud` 服务。旧补丁即使用其他 ID 注册这些插件，也无法重新打开市场。

桌面端保留本地技能包、默认启用的版本和各会话记录的版本。归档入口不会改动云端发布记录或个人技能目录。原生技能目录仍提供公司方法。

独立旧站、账号服务内嵌的市场页面和专用目录服务配置已移出产品。账号网关对 `/market` 和市场 API 继续返回 404。账号资料和公司技能目录仍可使用。自定义 Web 配置仍可加载可选客户端插件。

## 迁移

1. 保留 Harness 主目录中的 `muse-market` 目录和会话日志，无需重新安装。
2. 如果桌面集成会打开 `muse-market` 或 `muse-market-creator` 面板，或调用 `museMarketCloud`，请停用这些调用。保留本地的 `muse-market` 和 `muse-market-activation` 插件条目。
3. 确认设置中已没有技能市场链接。重新打开已启用相关技能的会话，确认它从本地安装包加载原先记录的版本。
4. 移除 `apps/market-web` 构建步骤和对 `services/muse-accounts/market-profile` 的引用，保留目录数据。独立经营的目录服务需自行提供配置和兼容网关。
5. 自定义 Web 集成使用插件的 `./client` 入口，移除对 `src/client/browser.tsx`、`MarketBrowserUpload.tsx` 和 `market-browser-actions.ts` 的直接导入。移除 `MarketLayout.carrier`、`MarketGuide.web`、`MarketPublications.downloadLabel` 和市场的旧键 `browser*`、`guideWeb*`、`webUpload*`、`selectedFile`。确认插件仅打开一次，已安装的版本仍可加载。
