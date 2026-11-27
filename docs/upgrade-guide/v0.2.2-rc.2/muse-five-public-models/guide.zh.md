---
kind: upgrade-guide
description: "账号网关只公开一份设定好的 Muse 模型清单，全部来自它的 `jubian` 路由；其他路由和模型 id 都不再出现在桌面端列出的目录里。"
---

# Muse 只公开设定好的模型清单

[English](guide.md) | 中文

## 变更

`GET /api/desktop-models/providers` 和 `GET /v1/muse-config` 过去会列出白名单里的所有路由：官方 DeepSeek、原生 DeepSeek、火山、云映、百炼，以及带自己模型清单的剧变路由。现在 `selected` 目录策略（`MUSE_PUBLIC_MODEL_CATALOG` 的默认值）恰好列出 `MUSE_PUBLIC_MODEL_IDS` 里的条目（逗号分隔，按显示顺序，第一个是默认；每条是 `<路由>/<模型 id>`，或 `jubian` 下的裸 id），名称就是各自的 id。没设时用 `services/muse-accounts/public-model-catalog.mjs` 里的 `PUBLIC_MODEL_IDS`：`deepseek-v4.1-flash`、`deepseek-v4.1-flash-abliterated` 和 `gpt-6-astra`。写错的值会让网关启动失败。原生 DeepSeek 部分不再公开。`all` 策略不变。

不再列出的路由仍会处理请求，所以用它们保存的选择在网关上继续可用，直到目录把它们移除。桌面端只注册列出的路由，并把保存在未列出路由上的默认模型改成列表里的第一个模型。已经固定在未列出模型上的会话或 Bot，要手动换成清单里的模型。

桌面端在供应商报错后的路由间重试，需要至少两条已列出的路由。只剩一条路由时，只有该路由自己的重试。

`--append-jubian-tested` 现在只加入 `claude-opus-5-5` 和 `claude-fable-5-2`。

## 迁移

1. 在私有模型目录的 `jubian` 供应商下加入要公开的 id，上下文窗口、输出上限、能否看图和思考档位都要在服务器上实测后填写。目录里的其他路由保留。
2. 对准备好的目录运行 `public-model-catalog.mjs` 里的 `missingPublicModels(metadata)`，结果应为 `[]`。一个都没有的目录会公开空清单。
3. 部署网关后，登录取 `/api/desktop-models/providers`：只有一个供应商 `jubian`，名称为 `Muse`，公开的 id 按设定的顺序排列。
4. 通过 `/api/desktop-models/jubian/chat/completions` 给每个公开的 id 各发一次带工具调用的请求。
5. 告诉会话或 Bot 已固定在旧模型上的用户，换成清单里的模型。
