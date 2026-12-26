---
description: "按明确剧情段落预检、合成并核验短剧 BGM 底轨，同时让合成器与情绪匹配模型保持解耦。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-bgm-compose

[English](README.md) | 中文

## 概述

无需手写 FFmpeg 命令，即可把 Agent 已确认的单集配乐计划变成一条实测 WAV 底轨。`drama_bgm` 校验选定剧情时段、测量源曲起点与音量、交叉淡化相接曲目，并核验固定输出格式。它不选曲，也不判断音乐是否适合剧情。需要情绪候选时单独调用 `bgm_match`；其 m-a-p/MERT-v1-95M 骨干采用 CC-BY-NC-4.0，仅限非商业用途，合成器本身不依赖该模型。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [延伸阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与后续工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

把插件挂在工具注册表和 subprocess provider 之后。provider 解析并持有每个 `ffmpeg` 与 `ffprobe` 进程。

```yaml
- id: tool-bgm-compose
  name: '@deepseek-ai/dsh-tool-bgm-compose'
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `ffmpegPath` | `ffmpeg` | FFmpeg 可执行文件或 provider 可解析的命令 |
| `ffprobePath` | `ffprobe` | ffprobe 可执行文件或 provider 可解析的命令 |
| `commandTimeoutMs` | `300000` | 单条媒体命令的最长执行时间 |
| `terminationGraceMs` | `5000` | provider 终止进程的宽限时间 |
| `outputMaxBytes` | `1048576` | 每条进程输出流的最大收集字节数 |
| `minTracksPerEpisode` | `1` | 有乐集建议使用的不同曲目数 |
| `maxEpisodesPerTrack` | `2` | 一首曲子在整批中最多出现的集数 |
| `freshTracksPerEpisode` | `0` | 建议使用的、本批其它集未复用的曲目数 |
| `boundaryToleranceSeconds` | `0.05` | 切点距离镜头包边界允许的秒数 |
| `maxSourceGainDb` | `9` | 每段源曲增益上限，−120 至 +9 dB |
| `targetLufs` | 未设置 | 实际采用片段在淡入淡出前的综合响度目标，−70 至 0 LUFS |
| `maxEmotionStep` | `3` | 相接段落 V/A 绝对差之和的建议上限，0–16 |
| `minTagOverlap` | `0.2` | 相接段落规范化标签集合交并比的建议下限，0–1 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-bgm-compose)是全部可用字段的完整来源。

### 计划与方法

计划字段错误会报告 schema 路径和期望值，例如 `episodes[0].episode`。集号为字符串，`body_duration_seconds` 来自所选时间线，每段须提供 `track`、`source`、起止秒数和 `reason`。格式错误不会发布媒体或修改计划；修正指明的字段后再重试。

计划使用 `episodes[].segments[]`。选中集声明 `body_duration_seconds`、可选 `crossfade_seconds`，以及有序段落；每段包含 `track`、`source`、`start_seconds`、`end_seconds` 与非空 `reason`。段落可以冻结 `source_start_seconds` 和 `source_sha256`；`valence` 与 `arousal` 可保留候选实测值，但不会调用 `bgm_match`。

可选 `tags`、`story_context`、`dialogue_context` 和 `transition_reason` 将实选标签、情节发展、对白含义及较大音乐变化的依据保留到分析段落与合成记录。R6 提醒实测情绪距离或标签差异超出配置的相接段落。缺少元数据不能证明衔接合格；剧情转折说明依据但不清除提示。无音乐间隔不视为直接换曲。这些检查不理解对白，也不认证听感适配。

R7 提醒第 N 集与已加载批次中编号为 N−1 或 N+1 的集重复用曲，即使该曲总共只用于两集。它独立比较曲库 ID 与规范化源曲摘要；任一匹配即提示复用，即使另一项不同。摘要形式的 track_id 同时作为摘要别名；改名副本仍可比较，只有两类身份都无法形成可比较配对时才回落到解析路径。无配乐邻集不参与。优先选合适替代曲，真实连续场景或主题回扣仍可保留同曲并记录理由。R7 不阻止合成，缺少邻集计划不表示已核对无重复。

显式 `music_decision` 必须附有非空 `decision_reason`。`music` 允许单曲，以及选定段落之前、之间或之后留白。段落仍须有序、不重叠且位于正文范围内；只有相接段落交叉淡化。省略决定保留连续完整覆盖正文及原有连续混音图。`none` 必须搭配 `segments: []`：所有方法均返回 `status: no_added_music`、空 `output` 和 `report`，无实测媒体事实或许可记录。它们不读取源曲，不伪造静音 WAV，不宣称音频验证通过，也不改已有文件。

每集可声明 `intended_use` 为 `commercial`、`non_commercial` 或 `unknown`，每段可保留选定下载返回的 `track_id` 与 `license_info`。所有方法返回 `intended_use` 和逐曲 `license_records`，已分析段落同时保留规范化许可声明。[许可信息库](../bgm-license-info/README.zh.md)定义字段与缺失数据规则。音频 `source` 仍是文件路径，`license_info.source` 表示权利依据来源。商业用途冲突只提示风险，不阻止合成。`preview` 与 `compose` 为每项许可记录附上实测 `source_sha256`；`verify` 只保留计划可选的摘要声明，不读取源曲或认证使用权。

所有相对 `timeline`、`plan` 与 `output` 都以 `project` 为基准，不使用进程工作目录。跨工具传递时，把控制文件写到项目内的绝对路径，并将 `write` 返回的绝对 `path` 原样传入。结果返回规范化绝对路径。项目路径被拒绝时，错误会同时给出输入、project、resolved 路径与原因。

| 方法 | 写入 | 结果 |
|---|---|---|
| `preview` | 不写正式产物 | 包含源哈希、起点、实测音量、增益和批次集号的 JSON 计划分析，不是实际试听 |
| `compose` | 48 kHz 双声道 `pcm_s16le` WAV 及相邻 `.generation.json` | 预检事实，加上实测媒体参数与输出 SHA-256 |
| `verify` | 无 | 现有 WAV 的实测容器与音频参数；不读取原始源曲，`segments` 为空 |

三个方法都会在 `policy_findings` 中返回曲目复用与切点位置建议，不要求必须改完才能交付；无配乐计划豁免。默认允许一首，不要求新曲；部署配置的更严格数量仍只是建议。复用或段内切点符合剧情和用户偏好时可以保留。批次是计划文件所在目录里所有含 `episodes` 数组的 JSON（`episodes/segments/<集>.json`），`batch_episodes` 说明核对了哪些集。无法读取或解析的批次文件会使调用失败；能解析但没有 `episodes` 数组的文件不属于计划。R2–R4 按解析后的 `source` 路径判定曲目身份；R7 还使用稳定音频身份，`track` 仅为展示名。时间线缺少 `clips` 时返回无法核对包边界的建议。无效媒体、项目路径和输出时长仍会在发布产物前使调用失败。

Muse 的 `short-drama`、`short-drama-v2` 和 `creation` 预设使用 `targetLufs: -23`。`preview` 和 `compose` 在淡入淡出前用 FFmpeg `ebur128` 逐段测量实际采用片段的综合响度，计算增益时预留 1.5 dB 真峰值余量。若 FFmpeg 无法给出综合响度或真峰值，操作失败。未设置 `targetLufs` 时，工具以 −17.5 dB 为 `mean_volume` 目标。两种模式都受 `maxSourceGainDb` 上限约束（默认 +9 dB）。结果中的 `source_mean_db` 记录实测平均音量，`applied_gain_db` 记录实际增益。

交叉淡化以相接剧情边界为中心。每个连续音乐段开头淡入 1.5 秒，末尾 2.5 秒淡出，空白处不加音乐。工具在无覆盖发布前暂存并探测两个产物；失败清理暂存文件，保留已有目标。将生成的绝对 `output` 传给 `drama_render.bgm`，绝对 `plan` 传给 `drama_render.bgm_plan`；无音乐结果的空输出不是生成文件。

`preview` 返回 `preview_notice`，区分 JSON 检查与试听。实际原声/配乐对照请使用 `drama_render.audio_preview`，并在正式渲染中沿用同一混音配置。合成增益及有效媒体参数本身不能证明对白清晰或创作审核通过。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内幕——点击展开</summary>

计划模块持有时间校验与滤镜图计算。合成器解析项目内的控制文件和输出路径，计算每首选定源曲的哈希，使用显式源偏移或检测 1–5 秒窗口内第一个可听起音，测量实际消耗的源窗口，并编译一张 FFmpeg 滤镜图。媒体模块通过 `ctx.subprocess` 发送 argv，解析有界收集输出，探测暂存 WAV，并把 WAV 与 JSON sidecar 作为一个无覆盖批次发布。

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件配置与 `drama_bgm` schema |
| [`src/plan.ts`](src/plan.ts) | 段落覆盖、重叠时长、增益与 FFmpeg 滤镜图构造 |
| [`src/compose.ts`](src/compose.ts) | 计划读取、源曲分析、方法分发、暂存与媒体校验 |
| [`src/media.ts`](src/media.ts) | subprocess 适配、ffmpeg/ffprobe 解析与无覆盖发布 |
| [`src/types.ts`](src/types.ts) | 仅类型声明 |
| — | 不发布运行时不变式伴随包，因为本包不在调用之间保留状态。 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-bgm-compose)——`drama_bgm` 的精确 schema 与描述。
- [工具子系统参考](../../../docs/subsystems/tools.zh.md)——工具注册与规范结果。
- [Subprocess 子系统参考](../../../docs/subsystems/subprocess.zh.md)——provider 持有的命令执行与取消。
- [Drama 包地图](../README.zh.md)——相邻短剧工具。

-----

<a id="model-experience"></a>
## 模型体验

### `drama_bgm` 工具 schema

#### 模型看到什么

挂载行贡献 `drama_bgm`；生成的[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-bgm-compose)持有完整参数、结果与描述原文。描述把候选匹配、Agent 选曲、确定性合成与后续 `drama_render` 使用分开。

#### Token 影响

请求增加一份固定工具 schema。`preview` 与 `compose` 结果随选中集的段落数线性增长，因为每个已分析段落都返回来源身份、时间、实测音量、增益与选曲理由；`verify` 不返回段落分析。所有方法还为每个计划段落返回一项许可记录，因此许可信息也随计划线性增长。

#### KV Cache 影响

只追加。挂载保持稳定时，请求前缀可复用；修改本包的工具描述或 schema 会使该前缀失效。每次调用增加自己的工具结果，不改写更早消息。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **合成器不试听剧情适配**——它执行选定曲目与理由，但不能证明情绪、音乐连续性或创作审核通过。
- **起音检测不是节拍网格分析**——未给源偏移时，工具使用 1–5 秒窗口内初始静音的结束点；窗口一开始已有声音就从第 1 秒开始，整个窗口持续静音则失败；需要精确重拍的计划必须提供 `source_start_seconds`。
- **源曲不循环**——每个源文件在选定偏移之后必须完整容纳实际消耗窗口，包括交叉淡化重叠。
- **响度目标只针对源音乐片段。** 增益和峰值限制可能使较轻的音乐达不到目标。最终限幅由整集渲染器负责。
- **每次一集且使用本地文件**——控制文件和输出必须留在项目内，选定的只读源曲可以位于其它目录。
- **本工具视已发布文件为不可变**——WAV 或 sidecar 已存在时，`compose` 失败，不会覆盖。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>给维护者的工作上下文——点击展开</summary>

无。

</details>
