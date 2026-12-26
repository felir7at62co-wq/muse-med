---
description: "skill（技能）提供方注册表，供选择、配置或排查来自任意来源的 skill 如何被合并、解析与加载的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-skill

[English](README.md) | 中文

## 概述

使用本包可让 agent（智能体）和用户通过一个目录访问从本地目录、嵌入式插件数据或远程服务收集的可复用任务专项指令。它会以可预测的方式裁决重名项、验证条目、在来源不可用时保留可用结果，并按需加载所选 skill 的完整指令。当组合需要多个来源或非文件系统来源的 skill 时，请挂载本包；本包自身不含 skill 内容，因此本地发现需搭配 `dsh-skill-filesystem`，模型访问需搭配 `dsh-tool-skill`。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

挂载插件即可让组合拥有一个统一的 skill 注册表。skill 来源（提供方）和消费方（面向模型的目录与 loader，或你自己的代码）都通过 `ctx.skills` 交互；注册表合并任意提供方报告的一切内容，因此一次查找就能看到所有来源的 skill。

浏览器安全的 `./name` 入口导出 `isSkillName`，与包主入口重新导出的函数使用同一实现。JSON 解析器可校验调用名称，无需加载 Cordis registry 或其 provider。

### 何时选择

当 agent 需要通过同一个接口从多个来源加载 skill，或 skill 来源并非本地文件系统时，选择 `dsh-skill`。当组合完全不需要加载 skill 时，请避免使用——插件会增加一个服务以及每次查找的发现成本。随附的本地提供方（`dsh-skill-filesystem`）和面向模型的消费方（`dsh-tool-skill`）是独立包；部署需要本地 skill 和模型访问时，请一并挂载。

### 挂载与配置

像任何 Cordis 插件一样加载即可。唯一配置项限制内存中保留的已完成提供方目录数量；其余都是提供方行为。

```yaml
- name: '@deepseek-ai/dsh-skill'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `collectCacheMaxEntries` | `128` | 内存中保留的已完成 cwd/提供方目录数 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-skill)是每个受支持字段的穷尽式真源。

<a id="what-the-registry-gives-you"></a>
### 注册表提供什么

- **合并后的单一目录。** 消费方查询工作区的当前目录，即可收到来自所有提供方的全部胜出 skill 摘要，并按名称排序——无需自行做提供方特有的排序或去重。
- **按需加载。** 注册表请求胜出候选项的完整指令，返回前核对名称、提供方和来源。
- **嵌入式 skill。** 插件可用 `ctx.skills.register(...)` 注册内存中的 skill；注册表会补入默认调用策略与 `runtime` 提供方标签。同层同名运行时注册采用先到先得，并记录警告。
- **提供方注册。** 提供方用 `ctx.skills.registerProvider(...)` 贡献目录；注册是同步的，返回的 disposer（资源释放）会移除该提供方。`runtime` 是保留的提供方名称。
- **按任务读取。** 提供方可以用 `ctx.bail(agentCarrier(agent), 'skills/task-boundary', { scope: agent, id: agent.id })` 向当前 Agent 可见的[技能加载器](../tool-skill/README.zh.md#recover-a-task-skill)查询本次读取属于哪个任务。没有返回值时，提供方无法据此确定任务。传入 `provider` 可查该提供方在当前任务中已选的技能名和加载器的激活上限。每次读取仍需校验权限。

预设通过 `ctx.skills.register(...)` 注册内置指引时，可以同时设置 `source: 'bundled'` 和 `bundledFallback: true`。这份技能的 rank 为 600。即使同名技能来自上层作用域，只要 rank 数值更小，就优先使用它。rank 相同时，较近的作用域优先。后备技能仍属于原预设，保留原来的运行时提供方标识。

每个 skill 上的调用策略决定哪些接口可以展示并加载它：`modelInvocable` 用于面向模型的工具与目录，`userInvocable` 用于面向用户的命令。注册表保留全部四种组合，因此一次发现结果可以同时服务两个接口，而不会混淆各自的目录。

| 策略 | 模型 | 用户 |
|---|---|---|
| `{ modelInvocable: true, userInvocable: true }` | 包含 | 包含 |
| `{ modelInvocable: true, userInvocable: false }` | 包含 | 排除 |
| `{ modelInvocable: false, userInvocable: true }` | 排除 | 包含 |
| `{ modelInvocable: false, userInvocable: false }` | 排除 | 排除 |

### 可观察的成功与失败

任意提供方报告的 skill 都会出现在合并目录中，按其精确 kebab-case 名称加载即可返回正文；无效名称返回无结果而非抛错。发现失败的提供方会被记录并跳过，观测被标记为不完整，因此消费方可区分发现失败与已确认的缺失；显式的不完整观测仍会贡献其候选项。格式错误的候选项会快速失败——注册表在缓存或返回任何内容之前，会先验证名称、描述、调用布尔值与提供方归属。

Skill 摘要保留胜出提供方可选的指令文件 `path`，供提供文件预览的发现消费者使用。列举仍不读取 skill 正文；面向模型的目录继续仅选择其负责的路由字段。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释注册表如何合并、缓存并失效提供方目录；可观察行为已在[使用本包](#use-this-package)中完整说明。

### 设计理念

本包建立在一个分离之上：注册表负责合并、胜出解析与验证，提供方负责 skill 来自哪里。提供方是借用的同进程对象，其 `list()` 返回候选项、`get()` 加载正文；注册表除验证语义字段外，从不检查 skill 内容。

宿主配置和仓库插件注册在全局层。预设通过常驻组合挂载的插件注册在该预设所在层。读取时，注册表合并全局层与当前作用域链。同名技能默认取最近一层的版本，只有显式标记为后备的内置技能才跨层比较 rank。同层内依次按 rank、提供方注册顺序和提供方内部顺序选择。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口、`SkillRegistry` 服务、候选项与定义验证、共享的面向模型渲染 |

### 目录收集

注册表按层收集运行时技能和各提供方的候选项，依次等待并隔离发现失败。候选项经验证后在层内去重，跨层合并，摘要按名称排序。完整目录按工作目录、作用域链和可见层修订号缓存，最多保存 `collectCacheMaxEntries` 份。发现期间作用域链或可见层发生变化时重试一次。再次变化则省略要求实时复核的候选项，返回不完整结果且不缓存。

提供方可以实现 `validateCache(options, candidates)`，复用目录前按当前身份复核整批原始候选项。返回 `true` 复用目录，返回 `false` 重新发现，抛错则停止本次查找。未提供此方法时按注册表的失效通知刷新。

### 加载与陈旧

注册表在选择或命中缓存后再次检查取消。发现、缓存校验和加载均保留原始中止原因，包括非 Error 值。加载的名称、提供方或来源不符会使目录失效。如果提供方要求实时校验，加载期间作用域链或可见层改变也会丢弃正文。注册表每次向提供方请求正文，不缓存定义。

### 失效

注册表没有 TTL。注册或释放提供方或运行时 skill，以及调用活动提供方的 `invalidate()`，都会推进对应层的修订号、清除已完成目录的缓存，并发出不带过滤条件的 `skills/change` 事件。消费方用各自的查找选项重新获取。`invalidate()` 仅当接收它的那条精确注册仍处于活动状态时才生效，因此延迟回调无法干扰同名替代提供方。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从共享的 skill 词汇逐步进入随附提供方、面向模型的消费方与设计依据。

- [skill 子系统参考](../../../docs/subsystems/skills.zh.md)——注册表、提供方约定与本地发现优先级。
- [skill-filesystem 包](../skill-filesystem/README.zh.md)——从磁盘发现 skill 的随附本地提供方。
- [tool-skill 包](../tool-skill/README.zh.md)——渲染会话目录与 `skill` 工具的消费方。
- [生成配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-skill)——每个配置字段及其源声明。
- [历史skill 调用策略 Agent Note](../../../.agents/notes/archived/feature/2026-07-28-skill-invocation-policy.md)——模型与用户调用控制的依据。

-----

<a id="model-experience"></a>
## 模型体验

通过 `dsh-tool-skill` 间接影响模型；该包将提供方摘要渲染到持久的初始目录或替换目录消息中，并将加载的指令正文渲染到已保留的工具结果中。

#### KV Cache 影响

不直接影响提示词。指定的消费方负责持久初始目录，以及失效后的仅追加式目录替换。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明注册表何时不合适，或何时需要特别的运维注意。它们是当前包约束，不是任务积压。

- **失效由提供方驱动**——注册表没有 TTL，无法推断任意远程来源是否已发生变化；每个可变提供方都必须保留其注册作用域内的 `invalidate()` 能力，并由自身的观测机制调用它。
- **提供方依次查询**——一个缓慢的提供方会延迟其后注册的所有提供方；取消会停止调用方的等待，但无法终止不响应取消的提供方持续运行的工作。
- **不保留不完整观测**——被拒绝的提供方会被省略，显式提供的候选项也仅在当前查找中可用；注册表既不负责最后一份可用目录，也不负责逐提供方诊断。
- **被遮蔽的定义**——注册表会记录同层内优先级较低的重名项。跨层合并时不记录，接口只返回选中的定义。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

本开发备注是维护者的工作上下文，明确不具权威性——已交付的行为与限制以上文和代码为准。一个开放问题是：注册表是否应保留最后一份可用目录或逐提供方诊断，还是由消费方拥有该状态；「不保留不完整观测」限制记录了当前答案。

</details>
