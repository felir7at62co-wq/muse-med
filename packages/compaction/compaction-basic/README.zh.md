---
description: "面向部署场景的自动会话压缩（compaction）：用于选择、调优或排查随 token 压力上升对较早历史进行摘要的方式。"
kind: "package-reference"
---

# @deepseek-ai/dsh-compaction-basic

[English](README.md) | 中文

## 概述

本包让长时 agent（智能体）会话在接近模型上下文上限时仍能正常工作。token 压力上升时，它会把最旧的历史压缩为摘要并保留近期消息；上下文溢出错误发生后，它会压缩并重试。你也可以通过 `/compact` 按需压缩，并选择先修剪超大工具输出。压缩使用一次额外的模型请求，并且只保留该请求返回的摘要文本。它无法缩减系统提示词、工具或会话前缀，也无法拆分单个不可分单元（例如一次超大工具调用）。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与暂缓事项](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已提供 LLM（大语言模型）、会话存储与 token 测量的组合中挂载本包，即可获得自动会话压缩。随附 `dsh` 基础配置默认启用它；需要控制压缩发生的时机时请显式挂载。

### 你会得到什么

默认设置下你会获得四种行为：会话向模型上下文上限增长时自动压缩；提供方确认上下文溢出错误后的恢复（先压缩再重试该请求）；通过 `/compact` 命令按需压缩；以及——挂载修剪器时——压缩前对超大工具输出的修剪。

### 最小可用组合

挂载会话存储、token 测量、可选修剪器、本后端，以及可选的按需命令：

```yaml
- name: '@deepseek-ai/dsh-session'
- name: '@deepseek-ai/dsh-token-meter'
- name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
- name: '@deepseek-ai/dsh-compaction-basic'
- name: '@deepseek-ai/dsh-command-compact'
```

你可以通过观察会话越过本来会溢出的位置继续工作、以及运行 `/compact` 立即压缩一次来确认成功。如果组合缺少 LLM、会话存储或 token 测量，插件会加载失败。同一个后端可以服务上下文大小不同的模型；用按模型覆盖为每条路由设置各自的阈值与保留：

```yaml
- name: '@deepseek-ai/dsh-compaction-basic'
  config:
    thresholdRatio: 0.8
    retainRatio: 0.16
    modelPolicies:
      - provider: local
        model: small-context
        thresholdRatio: 0.7
        headroomTokens: 4096
        maxTokens: 4096
        retainTokens: 2048
```

<a id="tuning-when-condensation-starts"></a>
### 调整压缩开始的时机

所有设置都可选。设上下文窗口为 `W`、生效请求输出上限为 `O`、余量为 `B`，默认触发阈值为 `floor(min(W × 0.8, W − O − B))`，其中 `B = 65,536` tokens。可选的 `workingTokenLimit` 还会把该触发阈值限制为估算压缩目标；它不改变 `W` 或 `O`。压缩失败或无法缩减请求时，仅允许在估算安全输入预算 `W − O − B` 以下继续使用保留的上下文。逐字保留的近期历史目标预算为 `W − O` 的 16%；若固定请求内容使检查点无法装入触发阈值以内，压力路径会缩小该预算。下表列出全部设置；生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-basic)还包含字段类型。

| 字段 | 默认值 | 含义 |
|---|---|---|
| `adaptiveBudget` | `false` | 使用 `thresholdRatio` 按小窗口下调余量、保留尾部、摘要输出与工作准入上限；显式策略可关闭自适应。摘要请求估算所选消息与工具定义后，还会预留 `headroomTokens`。适配器未提供上下文窗口时保留已配置的工作上限；摘要请求将适配器配置的默认输出作为保守上限，它不是已验证的提供方最大值。如果该上限导致摘要截断，可选择合适的摘要模型，或在核实提供方限制后显式关闭自适应并配置 `maxTokens`。 |
| `thresholdRatio` | `0.8` | 用于 `floor(min(W × thresholdRatio, W − O − headroomTokens))` 的窗口比例。 |
| `workingTokenLimit` | — | 正整数估算压缩目标，同时限制压力触发阈值。保留上下文的回退仍受模型容量、输出预留和余量约束。精确模型策略可继承或覆盖它。 |
| `continueCeilingTokens` | — | 正整数尽力摘要线。工作预算恢复未达到目标、且请求达到或超过该上限与估算安全输入预算中较小的一个时，即使达不到目标，也会把能选出的最大一段较早历史摘要一次。它从不让一轮停止：保留上下文在估算安全输入预算以下继续，只有达到该预算才以 `WORKING_CONTEXT_LIMIT` 停止，并写明工作上下文大小和最大的几段上下文。精确模型策略可继承或覆盖它。 |
| `recoveryRegrowthTokens` | — | 非负整数余量。一次恢复未达到目标后，同一轮后续请求不再恢复、直接继续，直到工作上下文比那次恢复后多出这么多 token；不设则每次超过目标的请求都重新恢复。精确模型策略可继承或覆盖它。 |
| `headroomTokens` | `65536` | 路由请求输出预留之外的额外压力余量；必须为非负整数。 |
| `retainRatio` | `0.16` | 以 `W − O` 的一部分表示逐字保留的近期对话目标预算；与 `retainTokens` 互斥。 |
| `retainTokens` | — | 逐字保留的近期对话绝对目标预算；与 `retainRatio` 互斥，并且必须低于已解析阈值。 |
| `summarizationProvider` | `''` | 与 `summarizationModel` 一起设置；空对使用最新已路由请求目标，再回退到 Agent 当前模型选择。 |
| `summarizationModel` | `''` | 与 `summarizationProvider` 一起设置；空对使用最新已路由请求目标，再回退到 Agent 当前模型选择。 |
| `maxTokens` | `headroomTokens`（`65536`） | 正数摘要输出上限，包含提供方计入的推理 token。显式模型上限覆盖显式全局上限；否则跟随解析后的余量。 |
| `compactionRetries` | `1` | 压力仍高于阈值时，在首次压缩后进行的额外尝试次数。 |
| `maxOverflowRetries` | `1` | 提供方确认溢出或本地工作预算拒绝后的最大恢复重试次数；`0` 禁用恢复；未改变的请求仍可在估算安全输入预算以下继续。 |
| `modelPolicies` | `[]` | 针对个别模型路由的精确 `{ provider, model, ...partialPolicy }` 覆盖。 |
| `auto` | `true` | 启用自动压缩、工作预算检查与溢出恢复；设为 `false` 则仅手动执行。 |
| `capacityReportEntries` | `3` | 工作预算容量停止时列出的最大上下文条目数（序号、估算 token、是否受保护）；`0` 不列。 |

配置错误会快速失败：未知设置、重复的按模型覆盖、无效 token 数、两种保留形式同时出现，或保留比例不小于阈值比例，都会在加载时拒绝插件。模型首次使用时，`W − O − B` 必须为正，且解析出的保留预算必须低于触发阈值。余量为零时，必须在全局或对应模型策略中显式设置正数 `maxTokens`。小窗口部署必须配置适合其容量的余量；降低 `thresholdRatio` 可以提早压缩。

### 压缩运行时会发生什么

最旧的平衡范围会被替换为一条摘要消息，近期尾部保持逐字不变；对话从摘要继续。操作会报告压缩了多少历史项以及估算释放的 token 数。如果没有任何内容可以安全压缩——例如整个对话就是一个不可分单元——则不会有任何改变，也不会向会话日志写入任何内容。如果没有模型可以撰写摘要（既未配置目标，也还没有已路由请求），压缩会失败并给出清晰错误，提示你配置摘要提供方与模型，或先路由一次请求。

启用 `adaptiveBudget` 时，内置摘要器会在摘要模型声明的窗口内预留输出空间和安全余量。如果估算的输入超出该窗口，自动压力压缩可以提交较短的完整历史前缀，逐字保留其余历史。

### 切换模型

在提供方或模型发生变化的请求写入日志前，自动压缩会按目标模型的容量、输出预留和压力策略测量现有历史。需要压缩时，使用原路由模型及其摘要设置；显式配置的摘要目标仍然优先。只有历史降到目标阈值以下，才会继续目标请求。失败会报告 `MODEL_SWITCH_COMPACTION_FAILED`，并保留原请求头；可选择更大窗口的模型，或修正报告的原因后重试。即使后续尝试失败，已经完成的裁剪或压缩仍保留在会话中。检查在下次请求准备时执行，`auto: false` 会禁用它。

即使历史很短，目标也必须有已注册的适配器、已声明的上下文容量和有效的压力预算。默认 65,536 token 的余量无法适配同等或更小的窗口；请按上例为该路由设置 `modelPolicies[].headroomTokens`。迁移方法见[升级指南](../../../docs/upgrade-guide/v0.2.1-alpha.4/model-switch-compaction/guide.zh.md)。

### 通过 /compact 按需压缩

挂载 `dsh-command-compact` 后，在聊天 UI 中输入 `/compact` 即可立即压缩，即使未达到压力阈值。命令会报告压缩了多少历史项以及估算节省的 token 数。当 agent 正在轮次中或压缩已在运行时，`/compact` 会报告压缩暂不可用；运行期间你发送的提示词会被接受，并在压缩结束后才开始。

### 修剪超大工具输出

在本包之前挂载 `dsh-compaction-tool-result-pruner`，即可在压缩过程中修剪超大工具结果。修剪不发起模型调用，并可能完全省去摘要：当修剪后的对话在阈值之内时，压缩会跳过摘要。修剪只在压缩触发条件满足后运行——低于压力的对话绝不会被触碰。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释后端背后的设计决策；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

该后端建立在四项承诺之上：

- **一个测量服务为每个决策定价。** 单例 `ctx.tokenMeter.measureWorkingContext()` 会在同一个已消费日志 revision 上测量最新规范已记录 envelope 与当前表层。它按匹配的提供方用量校准请求价格，保留系统内容、工具和未压缩消息的成本，同时移除选中历史对应的份额。压力、近期尾部保留、范围选择与缩减验证使用同一套节点价格。计费投影保留原有测量方式。准备完成的普通请求在 `request/context` 中记录校准后的估算，供工作预算显示使用；已记录的替换影子价仍使用与路由无关的启发式规则，使纯投影 fold 保持一致。
- **日志记录的标记对就是事务。** 所有入口点共享一个先记录标记的区域事务：验证范围与活动锁，同步追加 `compaction/start`，准备并等待摘要，重新验证，再追加 `compaction/summary` 与替换，最后恰好进行一次闭合尝试。自动调用与显式范围调用要求数字标识的开放轮次归属与整个表层稳定；`compactNow()` 会预留空闲接纳，使用 `turn: null`，允许所选 span 之外追加仅追加上下文，flush 每次已闭合尝试，并在 `finally` 中释放接纳预留。
- **摘要复用提供方的热前缀。** 逐字回放 surface 节点 0 处 `system/message` 所承载的系统提示词、上次已路由请求的工具与已遮蔽区域消息，使辅助调用成为会话的真正前缀，因此只有尾随指令与摘要输出未缓存。
- **`summarize()` 是唯一的子类钩子。** 基于模板或远程摘要器的子类可以覆盖它，同时压力、保留、被引用的源事件、缩减验证与已遮蔽 token 计量仍由 token meter 负责。

### 自动触发与溢出恢复

`agent/request` listener 等待路由 listener 选定目标，再在新 header 记入日志前检查其压力。它直接使用 `compactPressure`，因为 `compactIfNeeded` 读取的是已提交的 header；两条路径都通过 `summarize()` 生成摘要。

当 `auto: true` 时，串行 `agent/pre-step` listener 会在请求派生前检查压力：它通过 `ctx.tokenMeter` 为最新持久路由请求 envelope 定价，当压力越过路由模型的阈值时，先剪枝，再在保留已定价近期尾部的同时摘要最旧的平衡范围。每个选定范围都从第一个不是 `system/message` 的 surface 节点开始，因此位于 surface 节点 0 的系统提示词永不会被遮蔽；由历史内提示词更新追加的后续 `system/message` 是普通历史，范围可以遮蔽它，agent loop（智能体循环）的投影随后会在二者文本不同时用当前提示词替换节点 0（[决策规则](../../core/agent-loop/README.zh.md#understand-the-implementation)）。`agent/request-error` listener 响应提供方确认的 `CONTEXT_WINDOW_EXCEEDED`：它绕过常规阈值与保留策略，尝试一次最大平衡头部缩减，并且只在表层替换 generation 前进后才授权重试。取消全程保持最终决定权。

压力策略从拥有持久路由的适配器解析容量。容量缺失、输出预留与余量耗尽窗口，或保留预算不小于阈值时，手动压力路径会抛出目标特定配置错误。`agent/pre-step` listener 会对该精确目标警告一次，并继续本轮；提供方确认溢出后的恢复仍然可用。模型切换检查则以 `MODEL_SWITCH_COMPACTION_FAILED` 拒绝请求，容量或适配器查找失败时亦如此。

配置 `workingTokenLimit` 时，`llm/stream` listener 会在已接受输入、系统提示词与工具定义提交后，检查完整的普通 agent-loop 请求。超过工作目标的请求在调用提供方之前进入本地恢复。恢复会把当前步骤新增的表层节点保留为受保护尾部，原样保留新用户输入、运行时上下文与工具更新文本，同时压缩更早的平衡历史。声明了 `purpose` 的辅助调用不受此会话预算限制；`auto: false` 禁用该检查。未配置工作策略的实例直接委派，不改变其他作用域实例记录的准入元数据。

工作预算恢复要求压缩标记对已闭合，并且 `ctx.sessions.flush()` 返回 `true`，即使压缩后上下文没有变化也必须确认。替换后可在工作目标以下继续；摘要失败或未达到目标时，可在校准后的安全输入预算以下保留完整上下文继续。缺少模型容量时不允许这种回退。缺少落盘确认、事务提交失败、flush 失败、取消或压力超过安全预算时，恢复会停止。插件释放会取消仍在等待的 Agent 并等待其空闲；已捕获的会话回调会在插件停用后拒绝准入。这一本地拒绝与提供方确认的上下文溢出分开处理。profile 兼容与回退参见[迁移指南](../../../docs/upgrade-guide/v0.2.1-alpha.1/muse-working-context-budget/guide.zh.md)。

自动步骤检查以较早的压力阈值为目标。工作预算拒绝请求后的恢复则以有效准入上限为目标，其中仍计入模型容量、输出预留和安全余量。因此，受保护尾部可以高于提前压缩阈值或工作目标，只要重建后的请求低于安全输入预算；校准计量和持久化检查仍然生效。

压力选区先从阈值中扣除校准后的工具定义和系统首节点，再为保留尾部和检查点包装分配预算。若工具配对边界扩大后的尾部超过剩余空间，则只保留最新不可分单元；若仍放不下有用的检查点，则每种请求策略仅警告一次，不调用摘要模型。失败选区的投影消息和请求策略不变时会抑制重复摘要，但最终准入仍可进行一次有界恢复尝试。成功替换后，压力路径也会跳过仅包含该检查点的选区。当原始历史进入选区时，追加内容才有资格再次压缩；路由请求信封或解析策略变化也允许再次尝试。这些保护仅保存在活动后端中，不抑制取消、手动压缩、目标模型准入重试或提供方确认溢出后的恢复。

### 摘要机制

直接 `ctx.llm.stream()` 调用使用已配置的提供方／模型对与上限，回退到最新已记录请求目标，然后再回退到 Agent 当前模型选择，而不运行仅用于 agent loop 的 `agent/request` 扩展点。该调用将 surface 节点 0 处派生的 `system/message` 作为 `messages` 的首项回放，后接已遮蔽区域消息（包括位于其 surface 位置的被遮蔽历史内 `system/message`），并提供 header 的有效工具供路由特定投影使用。所选适配器必须解析回放消息中的图片引用或明确拒绝它们。调用将压缩指令作为最后一条 user 消息追加，在投影允许时保留提供方的热前缀 cache。空内容系统头节点不贡献消息，但仍处于压缩范围之外。最终指令是冻结的 `RequestUserInput`，不含持久身份或来源；回放历史和持久化检查点仍然使用持久消息。调用将 `GenerateOptions.purpose` 设为 `compaction`；只有返回文本进入检查点，推理与工具调用都会被排除。图片输出会以 `UNSUPPORTED_CONTENT` 失败，而不是消失。替换 user 消息用 `<compacted-summary>` 标签框定摘要；原始摘要保留在 `compaction/summary` 事件上。 调用还携带 `Session.toolHistory()`，供运行时投影延迟和保留定义；若前缀缺少更新消息，则使用有效声明且不发送 developer 更新。

终止 `error` 结束原因的错误码若列在摘要路由 normal 模式的 `retryPolicy` 中，会按该策略的重试次数、指数退避和抖动重新发送相同请求。不超过 `maxDelayMs` 的有效提供方延迟替代本地退避；更长的延迟会停止重试。取消会中断等待。`always` 策略、`aborted` 或 `max-tokens` 结束、流中间件抛出的失败，以及尝试期间被撤下的路由都不会再次尝试。只有成功调用的输出和用量进入 `compaction/summary`；每次重试记为 Host 日志警告，用尽后报告最后一次失败。此重试不依赖 `dsh-llm-retry`。

### 区域事务

摘要请求失败后，后端先检查取消和选区稳定性，再触发同步的 `compaction/summary-error`。恢复监听器必须先记录持久的输入变更，才能请求重试。后端重新派生所选消息，更新 token 价格及判断摘要是否缩短输入的基准。图片省略插件负责选图；后续摘要失败或取消后，已经记录的省略仍然有效。

事务验证表层范围与持久锁，追加 `compaction/start`，通过钩子生成摘要，重新验证稳定性（自动调用要求整个表层、手动调用只要求所选范围），拒绝不缩小源内容的摘要，追加 `compaction/summary` 与替换 `user/message`，并恰好进行一次 `compaction/end` 尝试。活动的未匹配 start 是持久锁：位于较新 `session/end-seed` 之前的未匹配标记是先前生命周期留下的陈旧证据，不会阻塞；位于该边界之后的标记报告 `busy`。闭合失败会有意留下阻塞性的未匹配标记。完成清理与持久化后，取消仍具有最终决定权。

### 配置解析

`resolveConfig` 验证并分离默认值，`resolveTargetPolicy` 合并精确的提供方／模型覆盖，`resolveCompactSpec` 要求显式传入适配器容量与路由请求的输出预留，以解析触发阈值和保留预算。显式指定的信封 `maxTokens` 用于预留；来自适配器默认值的上限则在下一次请求前采用当前适配器默认值，默认值已移除时回退到零。没有适配器默认值标记的 header 保留已记录上限。策略解析绝不咨询模型发现（`listModels()`）；只有持久路由的容量才重要。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：`BasicCompactionEngine`、自动 listener、入口点分发 |
| [`src/region.ts`](src/region.ts) | 保留选择与共享的先记录标记压缩事务 |
| [`src/pressure.ts`](src/pressure.ts) | 可行尾部保留预算与不变选区身份 |
| [`src/working-budget.ts`](src/working-budget.ts) | 最终会话请求检查与确认落盘后的有界恢复 |
| [`src/summarizer.ts`](src/summarizer.ts) | 默认 `ctx.llm.stream()` 摘要、检查点框定、安全摘要投影 |
| [`src/config.ts`](src/config.ts) | 加载时验证与路由模型策略解析 |
| [`src/types.ts`](src/types.ts) | `BasicCompactionConfig` 与已解析策略词汇 |

包根入口的类型声明将 `compaction` 添加到 `LlmRequestPurposeMap`。直接构造压缩请求的调用方使用 `import type {} from '@deepseek-ai/dsh-compaction-basic'`，使 `GenerateOptions.purpose` 包含该键。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面；它们从共享 seam 逐步进入可选配套工具与决策证据。

- [压缩 seam](../compaction/README.zh.md)——本后端实现的压缩约定。
- [压缩子系统参考](../../../docs/subsystems/compaction.zh.md)——压缩词汇、结果与服务行为。
- [工具结果修剪器](../compaction-tool-result-pruner/README.zh.md)——先修剪超大工具输出的可选配套工具。
- [人类 /compact 命令](../command-compact/README.zh.md)——无需等待压力的按需压缩。
- [Token meter](../../llm/token-meter/README.zh.md)——决定何时压缩的测量服务。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-compaction-basic)——每个受支持配置字段及其源声明。

-----

<a id="model-experience"></a>
## 模型体验

### 会话历史

#### 模型看到的内容

成功步骤越过阈值后，如果已加载可选修剪器，超大工具结果会先被改写。如果仍需摘要，下一个请求会收到下方检查点前导、一个空行、`<compacted-summary>`、根据数据生成的摘要以及 `</compacted-summary>`。溢出恢复会根据使表层前进的任何替换重建立即重试。检查点会替换已选较早范围，后面跟随已保留的近期单元。

##### 会话检查点前导

```markdown
This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.
```

#### Token 影响

不依赖模型的剪枝可以完全避免辅助调用；否则它会在摘要替换较早范围之前缩减该调用的 transcript（文本记录）。替换会缩减未来输入历史，而非追加第二份副本。摘要会保留到后续压缩将其替换，但不可分的非工具单元仍可能超出预算。

#### KV Cache 影响

它是替换，而非仅追加。每个检查点都会使从第一个已替换历史 token 起的复用失效；该范围之前未更改的请求前缀仍可复用。

### 辅助摘要器请求

#### 模型看到的内容

摘要模型接收系统提示词与已遮蔽区域的历史，其中工具声明和 developer 更新按其路由投影，后面跟随一条最终 user 消息，即下方压缩指令。会话模型绝不会看到该私有请求或其推理；只有返回文本会被存储。

##### 压缩指令（最终 user 消息）

```markdown
You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.

Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.

## Primary Request and Intent
- [the user's original and evolving goals; quote verbatim where the exact wording matters]

## Key Technical Concepts
- [technologies, frameworks, patterns, and conventions in play]

## Files and Code
- [exact path: why it matters, key changes or snippets]

## Errors and Fixes
- [error: how it was resolved, plus any related user feedback]

## Pending Jobs
- [every requested item not yet completed or verified; delegated items with exact scope, owner, identifiers, progress, pending replies, output locations, and completion checks]

## Current Work
- [precisely what was in progress at this checkpoint]

## Next Step
- [the single next action toward the unfinished objective, incorporating the latest steering, or "(none)" only when nothing remains]

## Critical Context
- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]

Rules:
- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.
- Capture user feedback and explicit instructions faithfully, especially corrections.
- Preserve the full unfinished objective across status questions and corrections unless the user explicitly cancels or replaces it. Distinguish requested scope, assigned scope, reported progress, and verified completion; a finished turn, idle agent, or partial reply does not establish task completion.
- Preserve the existing todo and active goal state when present, including unfinished items and the next continuation. Treat current files, tool results, and durable session state as evidence to check before repeating work; do not invent completion or perform pending work in this summary.
- Do NOT mention this summarization request or that the context was compacted.
- Output only the checkpoint text: do not call any tool or take any other action.
- If the conversation already contains a <compacted-summary> block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.
```

#### Token 影响

这是一次独立模型调用：输入是已回放会话前缀加固定指令，输出受 `maxTokens` 限制。收敛重试可能多次支付这项成本，瞬时失败重试会重新发送相同输入。

#### KV Cache 影响

已回放系统提示词、工具与已遮蔽区域消息与会话最后一个已路由请求逐字匹配，因此提供方的热前缀 cache 可复用至尾随指令之前；只有该指令与摘要输出未缓存。将摘要器路由到不同提供方／模型，或压缩非头部范围，都会放弃该复用。

## 已知限制与暂缓事项

<a id="known-limitations-and-deferred-work"></a>


这些限制说明自动压缩何时不合适，或何时需要特别注意；它们是当前包约束。

- **计量准确度取决于固定启发式规则**——可复用提供方用量缺失时，会回退到字符数加结构开销，而非精确的 token 化；只有在适配器声明了请求图片定价的路由上，图片出现处才携带提供方精确的视觉 token。工作上限限制的是此估算值，并非提供方计算的精确输入 token 数。
- **溢出分类由适配器维护**——提供方措辞可能改变；两个 DeepSeek 适配器将可识别的上下文限制失败规范化为 `CONTEXT_WINDOW_EXCEEDED`。
- **部分不可分单元与仅 envelope 溢出仍不在表层压缩范围内**——恢复无法缩减系统／工具／前缀、拆分不可分的非工具节点，或修复不可剪枝剩余部分仍超出窗口的工具单元。可选 pruner 可以缩减原本不可分工具对内的文本型工具结果主体。
- **`compactRegion` 要求存在未结束的轮次**——在完全关闭的会话上手动调用会抛出异常（「no open turn」），而不是执行压缩。
- **摘要失败会保留最新持久表层**——步前压力检查会记录警告并继续；模型切换压力检查会拒绝目标请求。两种失败都会保留已完成的剪枝与之前的检查点。因达到 `maxTokens` 而发生的摘要截断（隐藏推理 token 可能会耗尽该额度）遵循同一规则。这些处理在摘要路由的瞬时重试用尽后才生效；这些重试只记为 Host 日志警告，不是 Session 事件。
- **跨模型图片定价可能拒绝有效摘要**——切换时按目标定价选择范围，但按已提交路由验证缩减。不同的图片价格可能使摘要未通过缩减验证，即使它能降低目标压力。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性；已交付行为以上文、包代码与所链接的 Agent Note 为准。

- **默认比例，尚未决定**——`thresholdRatio: 0.8` 与 `retainRatio: 0.16` 是固定默认值；存在通过 `modelPolicies` 进行的按模型调优，但没有基于语料的理想值指引记录。
- **tokenizer 精确测量，暂缓**——token meter 每 token 四字符的启发式对 CJK 文本与 JSON Schema 定价偏低；精确 token 化仍是测量服务的开放方向。
- **规范错误之外的提供方溢出恢复，尚未决定**——提供方侧恢复仅针对 `CONTEXT_WINDOW_EXCEEDED` 触发；其他提供方侧上下文失败不参与分类。本地工作预算拒绝使用独立恢复路径。

</details>
