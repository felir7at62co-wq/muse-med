---
description: "面向模型的 skill（技能）目录与加载工具，供希望了解 agent（智能体）看到的内容或配置会话 skill 目录的用户与维护者阅读。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-skill

[English](README.md) | 中文

## 概述

agent 可以在会话期间发现并加载 skill。在首次请求前，如果存在模型可调用 skill 且 `skill` 工具可见，agent 会收到一份持久目录，列出可用 skill 的名称与有长度上限的路由摘要，并可用 `skill` 工具加载完整指令。用户可以用 `/name` 调用某个用户可调用的 skill，把相同的指令注入该步骤。目录变更会追加一份完整替换，其中空目录会停用旧名称；可配置 `catalogDescriptionMaxLength` 来限制每条摘要的长度。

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

技能发现、目录更新与显式技能调用均使用 Session 的当前工作目录。

与 skill 注册表一起挂载该插件，即可让 agent 拥有会话 skill 目录和 `skill` 加载工具。它需要 `ctx.agents`、`ctx.tools` 与 `ctx.skills`。

### 何时选择

当 agent 应在会话期间发现并加载 skill 时使用它。当 skill 加载由其他消费方处理或完全不需要时，请跳过——没有它，提供方与注册表仍可工作，但不会有任何东西为模型渲染目录或工具。

### 挂载与配置

与 skill 注册表和至少一个提供方一起加载该插件。下方配置项控制目录摘要长度与作用域 loader 的目录所有权。

```yaml
- name: '@deepseek-ai/dsh-skill'
- name: '@deepseek-ai/dsh-skill-filesystem'
- name: '@deepseek-ai/dsh-tool-skill'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `catalogDescriptionMaxLength` | `500` | 会话目录中渲染的规范化路由摘要最大长度；最小为 3 |
| `scopedCatalogOwner` | `false` | 让本作用域 loader 在其他 tool-skill 实例存在时拥有自己的目录，并在发现结束后复核其可见性 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-skill)是每个受支持字段的穷尽式真源。

技能的 `whenToUse` 非空且与描述不同时，路由摘要按 `When to use: <whenToUse> Description: <description>` 发布。两段文字都规范化空白；提示为空或与规范化描述相同时，只保留描述。`catalogDescriptionMaxLength` 限制整个摘要，因此过长的触发条件可以占满预算并省略描述。持久目录条目在原有 `description` 字段中记录同一摘要。

<a id="recover-a-task-skill"></a>
### 恢复当前任务技能

用 `taskSkills` 声明会替换当前阶段的技能名。原生 `skill` 工具成功加载、或用户直接输入 `/名称` 后，该会话选择对应阶段。读取辅助技能会保留当前阶段，完成或取消任务时可用 `end_task_skill` 结束。重新打开会话或压缩后，只有原提供方仍提供同一份正文，且原来的调用方式仍获允许，下一次请求才会恢复缺失的指令。`opaque` 资源说明可能标明发布版本和附件，因此还要核对完整渲染结果。本地资源目录可以迁移。`taskSkillMaxChars` 控制恢复内容的字符上限，默认 8,192。超出预算的技能显示重读提示。空列表关闭该功能，旧会话中的未标记加载和单独复制的历史都不会激活任务。`taskSkills` 写 `*` 时，模型或用户加载的每个技能都是任务技能。`taskSkillLimit` 默认 1，即加载另一个任务技能会替换当前的；设为更大的值时，这些技能同时有效并各自恢复，超出上限时释放最早加载的一个，`taskSkillMaxChars` 按每个技能分别计算。`toolSkills` 列出要求任务技能已生效才能执行的工具调用：`tools` 写精确工具名或以 `*` 结尾的前缀，`arguments` 可选，把规则限定到所列顶层参数为指定字符串之一的调用。匹配某次调用的每条规则都生效，因此一次调用可以要求多个技能。所需技能未生效时调用会被拒绝，技能被 `end_task_skill` 释放后同样如此。拒绝信息列出缺少的技能，Agent 的下一步把它们以技能调用的形式加入对话；此后它们生效，并像其他任务技能一样恢复，模型读完后以相同参数重试同一调用；与被拒调用同一步发出的调用同样被拒，拒绝信息会说明这一点。加载其余技能会挤掉的必需技能随同再次加载。已不存在、或不允许模型或用户加载的技能不会被加入；下一次拒绝给出加载它的 `skill` 调用（`name`），仅在技能目录列有该技能时使用，否则告知用户该工具无法执行。规则只对由本加载器提供 `skill` 工具的 Agent 生效。规则所指技能不是任务技能、所列参数缺少名称或非空取值、共用一个工具名的各条规则所需技能数超过 `taskSkillLimit` 时，插件加载失败；该计数不考虑 `arguments`。

会话控制器通过 `session/fork-created` 承接分叉点上生效的任务，不带入父会话之后的改动。普通新会话独立开始。Host 也可以用离开的 Agent 和接续的 Agent 发出 `task-skill/carry` 事件，延续仍在运行的会话。两者共用的加载器在接续会话下一步获准执行时，按同样的版本和权限规则逐项核对生效中的任务技能。接续会话会记录技能调用，因此还要求用户有权调用该技能。原版本不可用时，模型会收到提示，该技能不会激活。接续的 Agent 重新明确加载该技能前，依赖它的工具会报告缺失的版本，避免自动换版。用户显式输入 `/名称` 时，按当前版本加载一次，优先于同名技能的接续。使用不同加载器的 Agent 之间不会传递技能。

同名加载不能替换生效中的提供方或 `opaque` 资源版本。原版本未通过复核时，依赖它的操作会停下，其他工作可以继续。需要换版时先结束当前选择或另开任务。加载器将各项通过核验的方法元数据传给 Host，供其逐项核对仍在生效的方法及其附件。

加载器根据会话已记录的事件确定任务起点。分叉会话从继承的事件之后开始。达到预设上限时，淘汰最早加载的技能仍沿用当前任务。成功释放最后一个生效技能后，当前任务结束，下一条事件成为新任务的起点。提供方可以在查目录和读正文时[查询任务](../skill/README.zh.md#what-the-registry-gives-you)。接续步骤处理完待接续技能后，来源信息随即清除。若重启后还要沿用原版，提供方需在加载时将版本绑定到目标任务。

启用 `taskSkills` 后，模型可用 `select_skill_task` 区分同一会话里的不同项目。独立项目在首次加载技能前用 `new` 指定不同的 `task` 标签。原项目尚未命名时可用 `previous` 补标签。`list` 列出本会话的项目，`resume` 按原标签恢复已暂停的项目。各项目分别保留任务起点与技能版本，只有仍有生效技能的项目可以暂停。普通追问不用切换。

用户要求从其他会话接续时，在新会话里调用 `sources`。每页最多检查五个会话、核验五个任务，只列出同一工作区内已获授权的任务。将 `nextCursor` 作为 `cursor` 读取下一页。若目标不清楚，先请用户指明项目。加载技能前调用 `continue`，在 `task` 中传入当前页选中的短引用。选择后、换页或 Agent 关闭时引用失效。选择时会再次核对授权和任务，缺少授权、引用无效或原任务变化都会阻止接续。

### 按来源选择摘要

`catalogSourceLimits` 默认为空映射。只有完整的、允许模型调用的目录超过配置来源的正整数条目上限时，才缩短该来源；其他来源保留全部摘要。Desktop creation 仅配置 `muse-market: 12`。缩短后的目录独立于发现完整性记录 `bounded: true`，并提示模型使用仅查询元数据的 `skill_catalog` 工具发现全部允许的目录。没有实际裁剪时，既有目录文本、摘要标识和本步可用工具集合保持不变。

`catalogPageSize` 默认为 20，接受 1 至 100 的整数。`skill_catalog` 接受可选的 `query`、`limit`，以及包含 `version`、`sessionId`、`digest`、规范化 `query` 和 `offset` 的透明 `cursor`。响应包含 `entries`、`totalMatched`、`catalogComplete: true` 与可选的 `nextCursor`。条目仅提供名称、描述、来源与可选触发提示，不提供指令正文或资源路径。游标绑定一个 Session 与一次目录观察；过时或属于其他会话的游标会被拒绝，发现不完整时返回明确错误。按精确名称加载 Skill 仍执行既有调用策略。

### 模型得到什么

- **会话目录。** 当存在模型可调用 skill 且 `skill` 工具可见时，agent 会在首次请求前收到一条持久的用户角色消息，列出每个 skill 的名称与有长度上限的路由摘要；该消息告诉模型在着手任务前先用工具加载 skill，且绝不能仅凭摘要推断指令。
- **加载工具。** 模型以精确的 skill 名称调用 `skill`，并收到完整指令正文以及规范的 `<skill_content>` 块中的资源指引；该结果作为普通工具历史保留。
- **用户显式调用。** 本插件的精确 `skill` 工具可见时，直接用户输入中的 `/name` token 若指名某个用户可调用 skill，会把该 skill 的指令注入该步骤，而无需模型自行加载。
- **实时目录更新。** 后续成员关系、路由摘要或可见性变化会追加完整的替换目录；删除全部 skill 时会追加空目录，停用较早的名称。

### 可观察的成功与失败

加载列出的 skill 会返回其完整指令；无论加载来自工具还是用户的显式调用，模型看到的都是同一种规范形态。无效名称会报告 `Error: invalid skill name "<name>"`，未知名称会报告该 skill 未知或已不可用，被禁用模型调用的 skill 会报告其不可用于模型调用。如果从未发布过目录，并且发现完整且不存在模型可调用 skill，或 `skill` 工具被隐藏或遮蔽，则会整体省略目录；目录发布后，无论可见性丧失——`skill` 工具被隐藏或被同名作用域工具遮蔽——还是删除全部 skill，都会改为追加空目录来停用旧名称。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本节解释目录与调用边界如何构建；可观察行为已在[使用本包](#use-this-package)和下方模型体验章节中完整说明。

### 设计理念

本包建立在两个想法之上。第一，目录是一种持久投影，按已发布条目与完整性的 digest 而非渲染后的正文做差异比较，因此 `<system-reminder>` 包装永远不会强制重新发布，消费方也不需要重新解析 `<available_skills>` 块。第二，一条规范渲染服务两条加载路径——工具结果与用户显式注入——经由共享自 `dsh-skill` 的 `renderSkillContent`，因此无论加载由谁发起，模型看到的都是同一种 `<skill_content>` 形态。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件入口：工具注册、目录与手势 pre-step 监听器、渲染与 digest |

### 目录生命周期

在每次符合条件的 `agent/pre-step`，插件都会快照调用会话的 skill 目录，应用 `skill` 工具的精确可见性，过滤出模型可调用的 skill，并把条目 digest 与会话日志中最新可见的 `skill-catalog` 消息做比较。digest 变化时，它把包含完整替换目录的持久用户角色消息交给 `enter` 决策；空替换会显式停用较早的名称。提供方快照不完整时会保留仍可见的最后一份可用目录；没有可用目录时，这一步最多再发现 `initialCatalogRetries` 次（默认 3），第一次前等 `initialCatalogRetryDelayMs`（默认 250），之后每次加倍，因为一起启动的会话可能在别的会话读取时改动目录；仍不完整时，准备阶段会在派发模型请求前明确失败，用户下次重试会重新尝试发现。`skill_catalog` 按条件提供时，发现从工具准入前开始，并与本步准备共用重试次数。`initialCatalogRetries: 0` 会禁用重试。可见性检查针对本插件所注册的精确工具定义，因此无关的作用域内同名遮蔽项会同时移除 schema 及其指引。启用 `scopedCatalogOwner: true` 的可见活跃 loader 拥有其 skill 注册表的目录，并在发现结束后复核可见性；其他实例不会移除该目录。未显式启用时，祖先实例会把嵌套 loader 视作同名遮蔽项。该插件既可全局挂载，也可挂在单个 agent 的组合内。

### 调用边界

`/name` 手势监听器仅在本插件的精确 `skill` 定义可见时扫描已认领的用户消息：若某个以空白为界、指名工作区目录中用户可调用 skill 的 token 出现，则把同一份 `<skill_content>` 渲染作为 `user` 角色的指令上下文注入，追加在该步骤所有其他注入之后。加载后会重新检查工具可见性，使被隐藏或遮蔽的消费方无法注入陈旧指令。未知名称与用户不可调用的名称保持为普通行文。这是 `disable-model-invocation` skill 唯一的入口，目录与 `skill` 工具永不暴露这类 skill。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当包级约定不够用时阅读以下页面。它们从目录背后的注册表词汇逐步进入精确工具 schema 与设计依据。

- [skill 子系统参考](../../../docs/subsystems/skills.zh.md)——目录背后的注册表与提供方词汇。
- [skill 包](../skill/README.zh.md)——注册表与共享的 `renderSkillContent` 渲染。
- [生成工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-skill)——模型接收的精确 `skill` schema。
- [用户显式 skill 调用 Agent Note](../../../.agents/notes/archived/feature/2026-08-08-user-explicit-skill-invocation.md)——`/name` 手势设计。

-----

<a id="model-experience"></a>
## 模型体验

### 会话目录

#### 模型看到什么

如果存在模型可调用 skill，且可见的正是这个 `skill` 工具，agent 会在第一个请求之前收到下方目录模板，其中包含每个已排序 skill 的一条随数据而定的条目。该目录是一条持久的用户角色消息。后续成员关系、路由摘要或可见性的变化会使用同一个 `<available_skills>` 信封追加完整替换；删除所有 skill 时，会追加一个空信封，并明确指示不得使用旧名称。模板的结尾一句是防止双重加载的规则：用户显式的手势边界（下文的 pre-step 监听器）会把同一份 `renderSkillContent` 输出（共享自 `@deepseek-ai/dsh-skill`）内联注入，目录则告诉模型遵循该块，而不是再经工具重新加载该 skill；替换目录模板的两个分支——包括清空后的目录——都携带同一条防双重加载规则。

##### Skill 目录模板

```markdown
<system-reminder>
A skill is a reusable set of task-specific instructions. The following skills are available in this session:

<available_skills>
- `<name>`: <normalized-and-capped-routing-summary>
</available_skills>

If the user names a skill, or the task clearly matches a skill's description, call the `skill` tool with the exact skill name before taking task actions. Load all applicable skills, then follow their full instructions. This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded.
A user may also invoke a skill directly; its <skill_content> block then appears in this conversation. Follow it, and do not call the `skill` tool again for that skill.
</system-reminder>
```

#### Token 影响

重复输入成本随 skill 数量和 `catalogDescriptionMaxLength` 增长；当发现完整且列表为空，或工具被隐藏或遮蔽时，不会发送初始目录 token。每次已发布条目变化都会添加一条保留的替换消息；发现不完整时不添加目录 token。恢复出的不完整目录仍可读取，并在发现完整后被替换。

#### KV Cache 影响

初始持久目录追加在现有可重用前缀之后。动态变更作为该目录之后的仅追加历史，因此较早的可重用 token 保持不变，每条新追加的目录和后续轮次都会形成新的后缀。新建或恢复的实例如果 digest 发生变化，可能会从新追加的目录位置起影响缓存重用。

### 工具 schema

#### 模型看到什么

模型会看到生成的 [`skill` schema](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-skill)。

#### Token 影响

工具可见时，每次请求都有固定的 schema token 开销。

#### KV Cache 影响

工具定义和可见性不变时，前缀稳定。遮蔽、限制或插件生命周期变更可能从该 schema 起使重用失效。

### 工具结果

#### 模型看到什么

成功调用使用下方结果模板，以及提供方管理的资源指引、目录资源指引、URL 资源指引或不透明资源指引。

##### Skill 结果模板

```markdown
<skill_content name="<escaped-name>">
<skill_resources>
<resource-guidance>
</skill_resources>

<skill_instructions>
<provider-owned-instruction-body>
</skill_instructions>
</skill_content>
```

##### 提供方管理的资源指引

```markdown
Resources for this skill are managed by provider "<provider>".
Load referenced resources only as needed.
```

##### 目录资源指引

```markdown
Base directory for this skill: <path>
Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.
```

##### URL 资源指引

```markdown
Base URL for this skill: <url>
Resolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.
```

##### 不透明资源指引

```markdown
Resources for this skill: <description>
Load referenced resources only as needed.
```

#### Token 影响

已加载指令是取决于数据的工具结果 token，并在后续步骤中重新发送，直到压缩；不会制作重复的 `agent.inject()` 副本。

#### KV Cache 影响

仅追加；新可见内容位于可重用请求前缀之后，不会使现有 KV Cache 条目失效。

### 工具错误

#### 模型看到什么

默认情况下，无效或陈旧选择会返回 `Error: invalid skill name "<name>"`、`Error: skill "<name>" is unknown or no longer available` 或 `Error: skill "<name>" is not available for model invocation`。技能不可用时，提供方可通过 `skills/load-problem` 给出可安全展示的原因。提供方抛出的查找文本取决于数据，并套用同一个 `Error: <message>` 包装层。

#### Token 影响

只有失败调用会添加这些已保留 token。

#### KV Cache 影响

仅追加；新可见内容位于可重用请求前缀之后，不会使现有 KV Cache 条目失效。

### 用户显式调用注入

#### 模型看到什么

已认领用户消息中任意位置、以空白为界、指名工作区目录中某个用户可调用 skill 的 `/name` token，会把该 skill 的完整 `<skill_content>` 渲染（与上文结果模板完全相同的形态）作为 `user` 角色的指令上下文注入，追加在该步骤所有其他注入之后——背景在前，模型要着手处理的材料在最后。本插件的精确 `skill` 工具须在整个加载期间保持可见；被隐藏或被同名工具遮蔽时不贡献调用指令。只扫描直接的用户输入，检查在已加载定义上进行，未知名称和用户不可调用的名称保持为普通行文。这是 `disable-model-invocation` skill 唯一的入口，目录和 `skill` 工具永不暴露这类 skill；目录的结尾一句会告诉模型遵循注入块，而不是重新加载它。

#### Token 影响

每次手势会把一份渲染后的 skill 正文作为注入上下文加进该轮次——尺寸与同一 skill 的工具结果相同，该成本会随用户请求必然产生，而非由模型自行决定。同一步骤内对同一 skill 的重复手势只注入一次。

#### KV Cache 影响

仅追加；注入落在该步骤的消息批次中、可重用请求前缀之后，不会使现有 KV Cache 条目失效。

### 元数据目录查询

#### 模型看到什么

受来源上限约束的目录明确标记为已选择摘要，并且只有其所属加载器提供 `skill_catalog`。完整元数据分页包含全部允许的匹配项，包括被摘要选择省略的名称；普通 `skill` 调用仍会先检查调用权限，再加载正文。发现不完整时拒绝目录查询；过期、跨会话和无效游标返回结构化 `SkillCatalogError` 错误码。

#### Token 影响

初始选择摘要减少配置来源的目录 token。每次查询增加保留的元数据工具结果 token；只有另外一次被允许的加载才会添加指令正文。

#### KV Cache 影响

选择不变时保留目录前缀；选择变化时追加替换目录。目录结果作为普通工具历史追加。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>


这些限制说明目录或加载器何时不合适。它们是当前包约束，不是任务积压。

- **目录省略来源和提供方元数据**——名称和有长度上限的路由摘要不标识提供方或资源位置。
- **已加载指令正文没有大小上限**——提供方可返回足以占用大量下一步上下文的 skill；只有目录路由摘要会被截断。
- **资源是指引，而非附件**——工具报告基础目录/URL/不透明提示，但既不列举也不为模型获取引用文件。
- **加载是一次性文本**——远程提供方缓慢或 skill 正文很大时，不提供部分内容、流式输出或缓存内容句柄。
- **目录替换采用全量列表**——一个名称或路由摘要发生变化，就会追加所有可见摘要；这样能显式停用陈旧名称，但 token 成本与目录大小成正比。
- **正文不做版本化**——仅修改正文不会改变目录 digest，也不会通知模型；后续工具调用会读取提供方的当前内容，而先前工具结果仍是历史事实。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
