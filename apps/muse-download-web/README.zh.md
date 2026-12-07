---
description: "构建管理台在 /console/download 下提供的公开 Muse 桌面端下载页。"
kind: reference
---

# Muse 下载页

[English](README.md) | 中文

## 概述

这一页只讲 Muse 的安装包：Muse 是什么、这台设备该下哪个包（「桌面端」是 Mac 和 Windows，各带自己的版本、文件名、大小和 SHA-256；「手机端」是安卓 App，电脑上看时有二维码给手机扫），没签名的包在 macOS 和 Windows 上第一次怎么打开，安卓上怎么装。发布清单里没有安卓条目时，手机端写明安卓版还没有发布，不显示空卡片或死链。首屏在本机安装包的下载按钮下面并排放「桌面端」和「手机端」两个入口，点了跳到对应那块；在手机上打开时，入口和下载区都是手机端在前。Mac 或 Windows 某一个没有条目时，它的卡片照样在，写明还没有发布或数据暂时读不到，不给下载按钮。页面自己不写版本、大小和校验值，读的是发版时写在每个更新清单旁边的那份清单，所以发了新版本，页面不用重新构建就会跟着变。

管理台在 `/console/download` 提供构建好的文件，并用 `/console/download/data.json` 回答公开对象存储里的清单。这里的任何内容都不会被 Muse 安装或运行。

## 目录

- [构建](#build)
- [数据](#data)
- [渲染与兜底](#rendering-and-fallbacks)
- [测试](#tests)

-----

<a id="build"></a>
## 构建

```sh
pnpm --filter @deepseek-ai/dsh-muse-download-web run build
```

Vite 把静态文件写入 `tmp/muse-download-web/`，资源路径前缀是 `/console/download/`。管理台从 `MUSE_CONSOLE_DOWNLOAD_ROOT` 读它的发布目录；发版时先把构建结果拷到那里，再重启管理台。这个工作区应用不发布到 npm（`files: []`、`private: true`）。

<a id="data"></a>
## 数据

`src/manifest.ts` 校验 `/console/download/data.json` 的回答：

```json
{ "releases": { "win-x64": { "schemaVersion": 1, "target": "win-x64", "version": "1.3.3", "releasedAt": "2026-11-25T10:03:26.746Z" } }, "stale": false, "readAt": "2026-11-29T00:00:00.000Z" }
```

每个平台的条目还写着 `name`、`size`、`sha256` 和 https 的 `url`。管理台用公开对象存储里的 `releases/feeds/<平台>/download.json` 拼出这份回答，那份文件由发版步骤写入；`apps/desktop/scripts/publish-muse-download-manifest.mjs` 给在这份文件出现之前发布的版本补写。对象存储读不到时，管理台回答上一次读到的内容并标 `"stale": true`；一次都没读到过时，页面照样打开，每张平台卡片写「数据暂时读不到」，带一个重试按钮。

<a id="rendering-and-fallbacks"></a>
## 渲染与兜底

- 首屏动画用 `shaders`（MIT），需要 WebGPU。它下面永远垫着一张静止渐变；没有 WebGPU、系统开了「减少动态效果」、或者分包加载失败时，留下的就是这张渐变。只有开始放动画时首屏才占满一屏；只有渐变时，首屏按内容的高度。遥测已关闭。
- 认系统看 `navigator.userAgent`、`navigator.platform` 和 `navigator.userAgentData.architecture`。Intel 芯片的 Mac 会被告知只有 Apple 芯片的包；安卓手机的主按钮下载安卓版；iPhone 和认不出的系统看到的是「复制下载页链接」，iPhone 上的标签写「还没有 iPhone 版」，手机端那块里 iPhone 卡片排第一，只写「还没有 iPhone 版」，不给下载入口。安卓手机和 iPhone 上，首屏的眉题和大标题不提桌面端。
- `src/locales.ts` 保存页面上的每一条文案，中英各一份。`document.documentElement.lang` 以 `en` 开头，或地址带 `?lang=en` 时显示英文，其余情况显示中文。
- 每张下载卡片显示版本、文件名、大小和 SHA-256；校验值可折叠展开，并带复制按钮。
- 页面是公开的：管理台不登录就回答它，并标 `noindex`。安装包和宣传视频的地址指向公开对象存储，其余文件都由管理台自己的域名提供。
- `src/promos.ts` 列出宣传视频。每张卡片先显示 `public/shots/promo-<版本>.jpg` 封面，访客按播放之前什么都不加载；按下后从公开对象存储的 `site/promo/muse-<版本>.mp4` 带声音播放，用浏览器自带的控制条。存储里取不到的视频会退回封面并写一句说明。视频从不进构建产物和 git：由 `apps/desktop/scripts/publish-muse-promo-videos.mjs` 上传（密钥只从环境变量读，有 `--dry-run`，不带 `--replace` 不覆盖，传完读回按 SHA-256 核对），管理台给下载页的策略允许播放这个存储里的媒体。

<a id="tests"></a>
## 测试

```sh
pnpm --filter @deepseek-ai/dsh-muse-download-web test
```

这个脚本用仓库根目录的 Vitest 配置，只跑 `tests/`，`tsc` 写到 `lib/types/tests/` 的编译副本不会被收进来。测试覆盖清单校验、认系统、大小和日期的格式，以及用假的 fetch 跑页面的几种数据状态。
