---
description: "按集用实测语音生成字幕，并用随附的字幕规则对照锁定剧本纠正文字，模型不写任何文字或时间。"
kind: "package-reference"
---

# @deepseek-ai/dsh-tool-episode-subtitles

[English](README.md) | 中文

## 概述

`episode_subtitles` 为选定的每集生成 SRT、第 2 版时钟回执和待核清单。它采用实测语音时间，用随附的 `subtitle_cues` 规则对照剧本纠正识别文字。模型不编写台词、对齐或偏移。默认构建复用本地转写。查询原单和申请新转写分开选择，只有本人能按报价确认新上传。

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

Desktop 在 Office 组合中挂载本插件，传入随附运行时目录以及交给 `jianying_draft` 的同一组媒体程序。Desktop 安装包随工具提供所需的字幕规则资源。本插件需要工具注册表、系统提示、Muse 账号服务和 subprocess provider。

```yaml
- id: tool-episode-subtitles
  name: '@deepseek-ai/dsh-tool-episode-subtitles'
  config:
    pythonPath: /path/to/python-with-pypinyin
```

| 字段 | 默认值 | 含义 |
|---|---|---|
| `source` | — | 随附主运行时目录；Windows 使用其旁边的 `media/python/python.exe` |
| `pythonPath` | — | 带 `pypinyin==0.55.0` 的解释器，优先于 `source`。两者必须给出其一 |
| `ffmpegPath` / `ffprobePath` | `ffmpeg` / `ffprobe` | 媒体程序 |
| `packSeconds` | `600` | 每包的目标时长上限，单位为秒，含静音。超长单镜头单独成包 |
| `gapSeconds` | `0.8` | 拼包中每个镜头之后的数字静音 |
| `maxChars` / `spaceWidth` | `14` / `0.5` | 每条字幕的有效字数；空格按 `spaceWidth` 计 |
| `maxEpisodes` / `reviewPageSize` | `100` / `20` | 每次调用的集数和每页待核条数 |
| `rulesTimeoutMs` | `300000` | 规则进程的时限 |
| `maxBatchInputs` | `10` | 一次确认最多覆盖的拼包数 |
| `uploadRetryBudgetMs` | `0` | 兼容已有配置。任何取值都不会启用自动重传 |

生成的[配置目录](../../../docs/config-catalog.zh.md#deepseek-aidsh-tool-episode-subtitles)列出全部可用字段，包括与 `audio_transcribe` 共用的转写限制。

### 方法与文件

`source` 为 `local`。相对的 `project` 路径以 Session 工作区为基准。如果该集有锁定的 `episode_packages/NN/package.json` 计划，`build` 核验已审核的选片记录 `reviews/epNN-pMM.json`，再写出 `prepare` 和草稿共用的 `editing/NN-shots.json`。缺少审核、原件变化或与手填选片清单冲突时停止。

该集没有旧计划和审核记录时，可直接提供 `editing/NN-shots.json`。`episode` 填集号或两位集号字符串，`total_shots` 填 1–500 的整数，`shots` 每包一行。每行的 `shot` 与 `package` 为同一个从 1 开始的序号，填写 `video` 和 `expected_video_sha256`。独立音轨 `audio` 还需 `expected_audio_sha256`。可用 `lines` 提供台词字符串数组。媒体文件须在项目内。工具按包序实测时钟，保留手填清单。

`transcription` 仅用于 `build`。`wait_seconds` 控制查询等待，范围 0–30 秒。查原单时填 0 仍会查询一次。这个参数不能授权上传。

| `transcription` | 效果 |
|---|---|
| `local`（默认） | 复用 `transcript/shots/<audio_sha256>.json`，不访问账号。已有原单待查报 `asr_receipt`，未覆盖的镜头报 `asr_missing` |
| `inspect` | 还可查原单、取回完成结果，不新建、不补传 |
| `request` | 还可为未覆盖的镜头申请新转写。宿主核实登录，按字幕档位和含间隔静音的实测拼包时长估价。当前 Agent 通过 `userQuestions` 就本项目、账号、镜头与预计费用请求一次性确认。用户拒绝、缺少确认、登录变化、价格或拼包内容变化时均停止提交 |

`audio_transcribe` 执行器只接收本次获准的新拼包，文件位于 `transcript/packs/`，用途为 `subtitles`。每包开始和每次上传前，工具重新核对所选音频、拼包内容、登录、档位和单价。宿主在附加账号凭据时再次核对本人确认时的登录。长镜头需分段上传时，任一段失败或受理不明，后续分段和拼包均停止。已暂存的拼包找不到唯一收据或服务提示补传时，工具也不会重发。请保留原收据供核查。完成后按字词时间中点分回镜头，落在间隔或跨越边界的字词列入待核。

纠正和切条每次调用只运行一次随附的 `subtitle_rules/run.py`。每个镜头的结果缓存在 `subtitles/NN.state.json`，键由它的转写、台词、人名、规则摘要和它自己的选择构成。时钟每次调用都重新排布：超出裁剪后镜头的字幕会被截短或删除并列为 `cut_by_trim`，快于渲染器阅读上限的字幕列为 `too_fast`。只有所有镜头都到达终态时，SRT 与第 2 版回执才发布到 `editing/NN.srt`；仍在转写或被阻止的集保留原有文件。回执还记下本集台词、人名和选择的摘要，所以改了剧本后即使素材没变，草稿也会拒绝这份 SRT。该路径上已有、却没有 `episode_subtitles` 回执覆盖的 SRT（手做或手改过的）会连同其回执移到 `NN.srt.manual-<时间>`，再发布新的，结果在 `manual_srt_kept` 里写出它。

`review` 分页列出 `subtitles/NN.review.json` 中的待核项。带 `decisions` 时写入 `subtitles/NN.decisions.json`，并在不新转写的情况下重排受影响的集。选择按待核项 ID 保存，因此其他镜头修改后仍然有效，自身镜头变化后自动失效。

草稿构建方调用 `@deepseek-ai/dsh-tool-episode-subtitles/selection` 的 `localEpisodeSelection`，核对同一组选片、实测时钟和字幕输入摘要。

-----

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现细节 —— 点击展开</summary>

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 插件配置、解释器解析和 `episode_subtitles` schema |
| [`src/tool.ts`](src/tool.ts) | 参数检查、按根目录的构建锁、待核分页、选择和精简结果 |
| [`src/shots.ts`](src/shots.ts) | 分包审核、选片、时长、台词与人名 |
| [`src/local-manifest.ts`](src/local-manifest.ts) | 本机显式选片、项目文件归属和摘要 |
| [`src/approval.ts`](src/approval.ts) | 登录、网关报价、原生确认和上传前核验 |
| [`src/hash-cache.ts`](src/hash-cache.ts) | `<root>/.muse-hash-cache.json` 中按文件状态缓存的摘要和按摘要缓存的探测结果 |
| [`src/asr-pack.ts`](src/asr-pack.ts) | 纯函数的拼包规划、标点附着和按中点拆分 |
| [`src/asr.ts`](src/asr.ts) | 拼包清单、WAV 组装和执行器调用 |
| [`src/rules.ts`](src/rules.ts) | 规则摘要和受管 Python 进程 |
| [`src/clock.ts`](src/clock.ts) | 取片窗口与变速到整集时钟的映射 |
| [`src/build.ts`](src/build.ts) | 逐镜缓存键、时钟排布、待核项和发布 |
| [`src/types.ts`](src/types.ts) | 仅类型声明 |

</details>

-----

<a id="further-exploration"></a>
## 延伸阅读

- [生成的工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-episode-subtitles) —— `episode_subtitles` 的 schema 与描述原文。
- [`tool-audio-transcribe`](../tool-audio-transcribe/README.zh.md) —— 每次上传的收据、节奏与恢复。
- [`tool-episode-render`](../tool-episode-render/README.zh.md) —— 画面时钟、`prepare` 与时钟回执。
- [短剧包目录](../README.zh.md) —— 相邻的短剧工具。

-----

<a id="model-experience"></a>
## 模型体验

### `episode_subtitles` 工具 schema

#### 模型看到的内容

[工具目录](../../../docs/tool-catalog.zh.md#deepseek-aidsh-tool-episode-subtitles)列出 `episode_subtitles` 的参数。`tool:episode_subtitles` 提示段区分本地复用、查原单、上传确认和待核选择。构建结果按 `ready`、`waiting`、`needs_review` 或 `blocked` 分组。各类阻塞原因分别列出涉及的镜头，`pending_shots` 按集列出仍在转写的镜头。`waiting` 只建议用 `inspect` 查原单。待核页包含听到的文字、剧本文字和整集时钟时间。用户新消息通过 `releaseOnUserMessage` 提前结束等待。结果增加 `wait_ended`，云任务继续。

#### Token 影响

请求增加一个工具 schema 和简短的固定提示段。结果长度随集数和涉及的镜头数增长，待核页最多列出 `reviewPageSize` 项。

#### KV Cache 影响

只追加。挂载稳定时请求前缀可复用；修改描述或 schema 会使其失效。每次调用追加自己的结果。

## 已知限制与后续工作

<a id="known-limitations-and-deferred-work"></a>

- **拼包识别可能跨镜头带入上下文** —— 镜头之间的静音不会重置识别器；这对文字的影响尚未在真实剧集上测量。
- **没有重新转写选项** —— 拼包失败或状态不确定的镜头保持阻止；不提供单独重转一个镜头。
- **没有字词时间的分段保持每段一条字幕** —— 这样的字幕列为 `long_cue`，不按估算切分。
- **回滚** —— 旧版 Muse 读这些第 2 版回执时忽略其中的输入摘要。规则需要随附运行时里的 `pypinyin==0.55.0`。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作背景 —— 点击展开</summary>

规则模块 `subtitle_align.py`、`subtitle_cues.py` 与 `run.py` 随 `@deepseek-ai/dsh-drama-skills` 发布，位于 `skills/tweet-drama-draft-build/scripts/subtitle_rules`；`rules.ts` 计算与 `run.py` 相同的摘要，`packages/drama/skills/tests/fixtures/subtitle_rules_vectors.json` 中的区间向量固定了 `clock.ts` 的窗口映射。

</details>
