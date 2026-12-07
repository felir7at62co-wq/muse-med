---
kind: upgrade-guide
description: "muse-account 的配置键 `generationImageModel` 换成了 `generationImageFamily`，不点名模型的 Muse 出图现在用一个 `gpt-image` 模型，不再用网关的 `muse-image` 渠道链。"
---

# 不点名模型的 Muse 出图用一个 gpt-image 模型

[English](guide.md) | 中文

## 变更

以前，`image_generate` 里没写 `model` 的条目发送 `generationImageModel`（默认 `muse-image`）。`muse-image` 是网关的逻辑模型：它沿一条渠道链换渠道，链的末尾不是 `gpt-image`，所以一次调用可能不问用户就换了模型。点名的出图模型渠道不可用时，任务错误的 `hint` 写的是 `muse-image`，工具结果会原样带上它。

现在 `generationImageFamily`（默认 `gpt-image`）取代 `generationImageModel`。没写 `model` 的条目会先读网关的模型列表，按网关的出图渠道顺序，用这个系列里第一个可用、最近一次调用没出错、而且支持这个条目比例和张数的模型。模型 ID 等于这个值，或以这个值加 `-` 开头，就属于这个系列。这个条目的报价、付款卡和提交都写同一个模型和它的价钱。系列里没有模型能出这个条目时，这次调用不报价也不提交，`upstream-unavailable` 结果在 `alternatives` 里列出现在能用的出图模型和价钱，供智能体用 `ask_user_question` 让用户选。

工具结果不再带任务错误的 `hint`，`generation_job` 的 `models` 也不再显示逻辑出图模型。点名 `model` 的条目和以前一样，只用这个模型。`muse-account` 插件的 `generationImageModel` 配置键已移除。

## 迁移

1. 从 `cordis.yml`、覆盖配置和 `cordis.patch.yml` 的 `muse-account` 条目中删去 `generationImageModel`。仍设置它的配置照常加载，这个键不起作用。
2. 要固定用一个模型，把 `generationImageFamily` 设成那个模型的 ID，例如 `gpt-image-2-high`；完整的模型 ID 就是只有一个模型的系列。`muse-image` 不在默认系列里：只有用户选了它，才在 `model` 里点名使用。
3. 原先读取任务错误 `hint` 的地方，改读任务的 notes，或 `upstream-unavailable` 结果里的 `alternatives`。
4. 确认迁移：用 action `models` 调用 `generation_job`，第一条 note 写明不点名模型的出图现在用哪个模型。再不写 `model`、带 `quote: true` 调用 `image_generate`，每个报价条目都写这个模型。
