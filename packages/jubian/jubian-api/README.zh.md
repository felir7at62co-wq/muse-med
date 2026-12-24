---
description: "带类型的剧变（Jubian）载荷读取器与请求构造器：供读取目录、资产、视频、分镜、图片、字幕或转高清数据，并提交对应请求体的调用方使用。"
kind: "package-reference"
---

# @deepseek-ai/dsh-jubian-api

[English](README.md) | 中文

视频模型参数从任一匹配的实时 taskType=1 目录行解析；保留已知 Seedance 时长限制，其他模型使用正整数秒而不套用该限制。显式生图选择接受任一 taskType=2 模型及支持的分辨率，省略模型时沿用 GPT Image 2；其他生图模型的目录尺寸允许缺省或取整。后处理从 taskType 10 或 20 解析精确模型、通道与输出规格，缺失或歧义时拒绝。

## 概述

稿件读取器与请求构造器支持当前标签、可绑定稿件、登记文件信息与手动项目创建，区分稿件 ID 和制作项目 ID，并在请求发送前拒绝身份不一致或不支持的表单值。

`@deepseek-ai/dsh-jubian-api` 校验剧变响应数据，并为目录、资产、视频、分镜、图片、去字幕与转高清操作构造请求体；它也下载有大小上限的媒体文件。载荷不匹配时，读取器抛出错误码为 `CONTRACT_CHANGED` 的 `JubianError`，否则返回带类型的值。剧变请求的传输与凭据由 `@deepseek-ai/dsh-jubian` 负责；`@deepseek-ai/dsh-tool-jubian` 使用这些函数。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [已知限制与延期工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已经拿到剧变响应信封的任意包里导入本库。常见路径只有两次调用：先把请求发一次，再把信封的 `data` 交给对应端点的读取器。

项目分享读取器校验提供方可见分页、可选用户和部门树，拒绝未加载或无效的部门节点及不一致的总数。分享请求构建器保留精确项目行，并明确赋值项目、接收人与目标字段。目标代码区分漫剧视频和无限画布，不定义访问等级。这些纯函数不验证授权、分享保留语义或接收人访问；[工具包](../tool-jubian/README.zh.md#share-an-existing-project)负责预览与对账。

### 何时选择

当你要读取或提交剧变业务数据、又不想重新推导提供方的线上形状时，选择本库。它是依赖项，不是组合配置行：它不注册任何 Cordis 服务、工具、提示词片段或会话事件，因此没有任何东西会挂载它，也没有属于它的 `cordis.yml` 条目。请从自己拥有传输层的插件或测试中调用它。当模型应当通过工具调用剧变时，改用 `@deepseek-ai/dsh-tool-jubian`。

剧本池行在有值时提供 `claim_leader_id` 与 `claim_member_id`。认领工具将这些账号 ID 与当前登录用户比较，因为仅凭认领人名字无法核实归属。

`encodeVoiceSlot` 与 `readVoiceSlot` 在规范的音频资产名称后缀中保留精确的项目、人物及人生时期标识。解码后的标签表示预期声线身份，不证明说话人质量，也不表示不同录音可以互换。

`ImageRequestInput.imageStyle` 接受 `live_action`、`anime` 和 `realistic_3d`，分别向提供方发送 `modelConfig.style` 值 `0`、`1` 和 `3`。`resolveImageStyle` 识别首行开头的正向风格声明，可带精确的 `项目风格:` 或 `项目风格：` 前缀。显式选择与已识别的声明冲突时，请求在提交前失败。调用方可将项目保存的 `scriptStyle` 作为 `resolveImageStyle` 的第三个参数。未传显式选择且未识别到开头声明时才读取该设置。未设置时仍用真人写实。完整提示词逐字节保留。

图片请求设置 `skipAssetReferenceTemplate: true`，要求提供方使用调用者的构图、脸部遮罩与画风，跳过其资产参考模板。创建和编辑均保留完整提示词及有序参考图。此请求设置不代表视觉验收通过。

提供方的 `quality` 值取自选中的图片规格，不改变提示词或画风。目录质量缺失、为 null 或空字符串时保留空的提供方字段；格式错误的值在构造请求前失败。质量档位不代表视觉验收通过。

`readImageGeneration(data)` 独立读取生成图接口中的任务与结果身份、状态，不以图片 URL 是否存在替代状态。它通过 `classifyGenerationFailure(message)` 将参考图上限、内容拒绝、额度不足与其他供应商失败分类，不返回远端错误原文。`readVideoFailure(row)` 对失败视频子结果上的 `resultMsg` 使用同一分类。仅含 URL 的旧回复返回 null。`buildImageRequest` 在构造付费请求前拒绝 KU_AI 超过五张参考图的参数。

`readAssetListEntries(data)` 读取资产列表，身份字段与 `readAssetList` 相同，另带 `preview_url`（`assetUrl`）、`is_local`，以及按剧变页面同样规则得出的 `status`：先取 `hsAssetStatus`，有托管 ID 时为 `Processing`，带失败原因时为 `Failed`。`failed` 标记最后这种状态；原因原文不保存。

`readGeneratedImage(data)` 接受单个对象或仅有一行的列表。多行缺少已核实任务身份时属于歧义，不能按提供方行序选择。工具回读会核对所请求的父资产；只读的 `generated_image` 方法在多个任务并存时，仅选择任务 ID 唯一最大的记录。

读取器接收剧变响应信封的 `data` 字段，即 `JubianResponse.data`；`readStoryboardPage(data, scriptId)` 还会逐行核对请求项目。它无需生成设置即可返回当前页身份行，缺失的总数和分集归属保留为 null，并接受空页。传输层把这个字段原样返回，而赋予它类型的就是本库。

### 最小可用调用

在一次传输调用背后读取一个视频生成任务：

```ts
import { JubianClient, JubianError } from '@deepseek-ai/dsh-jubian'
import { readTaskPage } from '@deepseek-ai/dsh-jubian-api'

const token = process.env.JUBIANAI_ADMIN_TOKEN
if (!token) throw new Error('Set JUBIANAI_ADMIN_TOKEN')
const client = new JubianClient({ credential: async () => token })
const response = await client.request({ method: 'GET', path: '/admin/aigc/video/task/428322' })

try {
  const task = readTaskPage(response.data)
  console.log(task.task_id, task.status, task.real_cost)
} catch (error) {
  if (error instanceof JubianError && error.code === 'CONTRACT_CHANGED') {
    console.error('Jubian changed the payload shape this reader expects')
  }
}
```

成功就是一个完整带类型的值：`task.task_id` 是数字，`task.real_cost` 是以字符串呈现的提供方费用观测值或 `null`。失败就是一个 `JubianError`，其错误码为 `CONTRACT_CHANGED`，表示载荷没有携带读取器必需的字段。读取器从不返回部分结果，也从不给缺失的数字补一个零。`JubianError` 本身属于 `@deepseek-ai/dsh-jubian`，所有失败码都由它拥有。

视频任务费用保留十进制字符串，并将非负有限 JSON 数字转换为字符串。缺失、负数或不可读取的费用仍为 null；不会丢弃 `3.3906` 这类数字。这些提供方观测值不改变预算授权，也不自动结算本地预约金额。

### 读取结果列表

分页读取器返回 `{ total, rows }`。读取某个生成任务的全部子结果，并逐条判断它在目标分辨率下能否交付：

```ts
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { needsUpscale, readSubtaskPage } from '@deepseek-ai/dsh-jubian-api'

async function readResults(client: JubianClient) {
  const response = await client.request({ method: 'POST', path: '/admin/aigc/video/task/sub/list',
    body: { aigcVideoTaskId: 428322 } })
  const page = readSubtaskPage(response.data)

  for (const row of page.rows) {
    console.log(row.subtask_id, row.video_url, row.last_stage, needsUpscale(row, '1080p'))
  }
}
```

一个生成任务覆盖多张分镜卡时，用每条子结果的 `storyboard_id` 对应原卡。提供方未给出有效的子结果分镜卡 ID 时，读取器省略此字段。

`needsUpscale()` 把当前文件与交付目标作比较。已记录的 SeedVR2 处理会把当前文件视为 1080p，即使生成行仍保留旧标签；经过 MediaKit 等其他模型处理后，低于目标的来源行返回 `null`，因为输出分辨率只记录在提供方的转高清行上。其他情况下，低于目标返回 `true`，等于或高于目标返回 `false`，现有证据无法对任一侧排序时返回 `null`。要使用的文件是 `row.video_url`：转高清之后，提供方把生成输出保留在 `row.base_video_url`，并在 `video_url` 里报告最新的那个文件。

### 构造请求体

图片选材按各个键在已保存分镜提示词中首次出现的顺序排列。键顺序错误、缺失或多余时，构造器会指出第一个不同的位置并拒绝保存。

构造器接收调用方输入与实时目录，返回可提交的请求体。构造一次去字幕：

```ts
import { buildSubtitleEraseRequest } from '@deepseek-ai/dsh-jubian-api'

const body = buildSubtitleEraseRequest('quzimuToB', {
  scriptId: 2708, episodeId: 46734, episodeCount: 1,
  taskName: 'episode-1-erase',
  firstResultId: 979766, parentResultId: 979766,
  videoUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/media/v.mp4',
  duration: 13, videoWidth: 720, videoHeight: 1280,
})
```

构造器返回一个普通对象，不发送任何东西。用 `client.request()` 提交它，再用 `readSubtitleTaskId()` 从响应里读回任务身份。`buildSubtitleEraseRequest` 按模型固定标准标识：`quzimuToB` 用 `26`，`ark-erase-video-subtitle-pro` 用 `67`；后者是自动路线，不接受矩形框。调用方省略 `subtitleBox` 时，区域路线改为从画面尺寸推导这个矩形。

`validateImageRequestInput()` 无需读取实时模型目录，就能校验一次图片请求的项目 ID、资产名称和类别、提示词、参考图 URL，以及可选的父资产 ID。`buildImageRequest()` 在解析目录行前也使用同一套校验，因此批次调用方可以在任何计费提交前拒绝所有本地参数错误的项。

`readReferenceImage()` 从 JPEG、PNG 和 WebP 文件头读取像素尺寸与媒体类型，支持有损 VP8、无损 VP8L 和扩展 VP8X。有损 WebP 的尺寸使用 [RFC 6386](https://www.rfc-editor.org/rfc/inline-errata/rfc6386.html#section-9.1) 定义的小端字段。文件头检查由本库负责，像素解码由调用方负责。

### 解析视频设置

选择器没有匹配项时会报告第一个不匹配的字段，并列出该字段当前最多六个选项。再次准备前请核对实时目录。

`resolveVideoModel(catalogue, intent)` 保留精确的 `modelId`、显式 `platformId`、生成类型和时长，宽高比与分辨率匹配不区分大小写。目录必须恰好匹配一项；缺失或歧义会失败，而不是改选其他模型或平台。返回的选择器刷新过期标准标识，并保留 `genNum=1`。原生准备流程使用实时分镜设置；按模型生成应使用 `prepare_video`/`submit_video`。

`resolveVideoModel()` 和 `readStoryboard()` 将已保存的十进制时长字符串（含补零或首尾空白）规范为安全正整数；格式错误的字符串仍不能用于生成。`readStoryboard()` 保留原始提供方快照。`seedanceVideoVersion()` 仅将精确 ID `doubao-seedance-2-0-260128`、欢畅 `doubao-seedance-2.0` 识别为 2.0，将 `doubao-seedance-2-5-260628`、欢畅 `doubao-seedance-2.5` 识别为 2.5，其他 ID 返回 `null`。`validateVideoDuration()` 对这些 2.0 型号校验 4–15 整数秒，对这些 2.5 型号校验 4–30 整数秒；精确型号 `happywan` 接受 2–45 秒的固定整数时长，通道和规格由实时目录提供；素材校验分别允许最多三条和十条音频引用。这些已记录的限制并非模型目录返回。其他型号接受正整数秒，不借用 Seedance 上限；上限未知本身不会阻止准备或提交，但仍必须精确匹配实时目录，请求中的模型及通道 ID 不会被改写。原生预览冻结数字时长，项目、指纹与有序主体身份校验保持不变。

### 下载媒体

`downloadMedia()` 从固定白名单获取受大小限制的媒体，并返回字节和摘要。默认白名单包含剧变东南亚媒体来源 `https://jubian-drama.tos-ap-southeast-1.volces.com`。不支持的来源会在发出请求前被拒绝，传输达到时限会报告网络超时。

```ts
import { downloadMedia, type VideoSubtask } from '@deepseek-ai/dsh-jubian-api'

async function downloadVideo(row: VideoSubtask) {
  if (row.video_url === null) throw new Error('No video URL')
  const media = await downloadMedia(row.video_url, { kind: 'video', timeoutMs: 60000 })
  console.log(media.media_type, media.kind, media.sha256, media.bytes.byteLength)
}
```

该调用会拒绝 `MEDIA_ALLOWED_ORIGINS` 之外的 URL、超过对应类型上限的响应、重定向，以及自身头字节与所请求 `kind` 不符的响应体。每种拒绝都在 `JubianError` 的 detail 里说明原因：非 2xx 响应带有 HTTP 状态码，并提示重新读取任务以取得新的 `video_url`；体积、内容类型或数据流中断则指出所限字节数或实际媒体类型。提供方响应正文从不写入该 detail。字节会交回给你；写文件是你的步骤。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现细节——点击展开</summary>

本库由八个小模块组成，每个模块只有一种形状：要么读取传输层已经接受的载荷，要么用调用方已经持有的值组合出请求体。这里没有任何东西在调用之间保留状态，也没有任何东西会改动自己的输入。

### 源码地图

| 文件 | 职责 |
|---|---|
| [`src/index.ts`](src/index.ts) | 公开表面：这里导出的每个读取器、构造器与常量 |
| [`src/manuscript-index.ts`](src/manuscript-index.ts), [`src/episode-number.ts`](src/episode-number.ts) | 从提取文本的分集标题计算行范围，区分集号歧义和缺少标题 |
| [`src/catalog.ts`](src/catalog.ts) | 模型目录行、剧本身份与分集分页 |
| [`src/wire.ts`](src/wire.ts) | 接口读取器共用的提供方字段校验 |
| [`src/asset.ts`](src/asset.ts) | 资产分页与详情、主体设定材质、单张生成图 |
| [`src/video.ts`](src/video.ts) | 视频任务、子结果、阶段名与转高清判定 |
| [`src/storyboard.ts`](src/storyboard.ts) | 分镜快照与两个只改一个字段的 PUT 变换 |
| [`src/image.ts`](src/image.ts) | 目录选择器解析、图片请求体与展示单价 |
| [`src/subtitle.ts`](src/subtitle.ts) | 擦除模型与标准、推导出的擦除框、去字幕请求体 |
| [`src/upscale.ts`](src/upscale.ts) | 转高清模型身份、实时选择字段解析、转高清请求体与提交后的任务身份 |
| [`src/download.ts`](src/download.ts) | 从允许来源进行的有界媒体传输，媒体类型来自头字节 |
| — | 不发布运行时不变量配套入口；纯读取器不持有可观测的运行时状态，其代数由单元测试保障。 |

### 校验如何保持兼容

每个读取器只校验它承诺的字段，忽略其余一切。因此，提供方新增一个字段不构成错误；而读取器需要、载荷却缺少的字段才是错误。部分读取器还接受同一事实的两种已观测写法：资产 id 可能是 `id` 或 `assetId`，显示名可能是 `assetName` 或 `name`，文件可能是 `assetUrl` 或 `materialUrl`，结果身份可能是数字或数字字符串，而一个场景可能是一个对象，也可能是嵌套的结果。`readGeneratedImage()` 更进一步，同时接受同一个端点给过的两种形态：提供方今天返回的列表——每行用 `id` 给材质、用 `assetUrl` 给文件——以及早期抓包里的单体对象——字段是 `materialId` 与 `url` 或 `materialUrl`。空列表是失败，不是空引用。

当某个字段在提供方自己的数据里本就可选时，读取器把这种可选性以 `null` 延续下去，而不是编造一个默认值。提供方没有发来的费用保持 `null`；它绝不会变成 `0`。

### 视频阶段词表

`buildNativeVideoPreview()` 保留完整已存提示词，包括冻结载荷中的首尾空白、换行与空格。指纹覆盖这一完整载荷；用于提供方任务对账的提示词比较仍压平空白。已记录的裁边或压平版本仍参与对账，不允许再次付费提交。多行卡片的未提交预览参见[格式升级指南](../../../docs/upgrade-guide/v0.2.2-rc.1/native-video-exact-prompt/guide.zh.md)。

`buildNativeVideoPreview()` 保留显式的 `backupModelList`，缺失或为 null 时补为 `[]`，使冻结的模型配置包含列表字段，但不代选备用模型。非列表值在提交前被拒绝。此字段参与指纹；缺少它的未提交预览需要重新准备。已有账本记录的键仍只做对账，不再次发送付费请求。

原生任务认领从子项 `modelConfig` 读取模型选择器和提示词；该字段缺失或为 null 时读取子项直接携带的字段。直接字段 `modelVideoStandardId` 是提供方对 `videoStandardId` 的命名。两种格式都要求全部十个冻结模型字段、提示词及完整有序主体身份；证据缺失或损坏时均不允许再次付费提交。不能用当前分镜补充任务缺失的证据。

原生素材按 `materialKey` 和数字父资产 ID 关联，不依赖数组位置。缺失、多余或重复 key，以及身份、URL、类型或组内顺序冲突均拒绝。主体选源回读比较各 key 对应的字段；仅改变数组物理顺序不会要求再次保存选择。

`assertImageReferenceConsistency()` 在准备流程规范任何来源前，比较 `modelConfig.materialList` 与 `storyboardMaterialList` 中已保存的图片。key、主体身份、父资产 ID、URL 或渠道 ID 冲突时报告 `IMAGE_REFERENCE_CONFLICT`；诊断标明两份来源，并对 URL 作哈希，不暴露查询参数。历史配置列表缺失或为空不能证明此前图片版本。明确选源会同步两份列表，其无需写入判定和回读检查都要求两份一致。更换选定图片时，已有 `assetName` 和 `materialName` 名称字段也按正式记录同步，避免残留上一次引用的名称。这些检查保留引用身份，不判断视觉相似度。

`extAssetId` 和 `extGroupId` 标识图片在某个生成渠道里的登记。剧变在 `channelChecks` 下按渠道各存一份登记，一行最多给出这两个 ID；剧变网页给分镜卡绑素材时只写 `extAssetId`（常为空），从不写 `extGroupId`。所以一行只有其中一个 ID 是正常的。选源采用核实有效的主体给出的 ID，主体没给的由父资产补上；未更换的主体还会保留两份实时记录都没给的已保存 ID，更换了的主体不沿用上一张图的任何 ID。唯一的拒绝是主体和父资产对同一个 ID 给出不同的值：报出素材 key、资产、字段，以及这条素材各渠道的校验状态，不发送 PUT。原生生成保留实时资产没给的已保存 ID，实时资产给出不同值时按素材名拒绝，并把合并后的 ID 写入请求和指纹。如果历史任务缺少实际使用的渠道图片证据，保留原 key 对账。

原生主体视频准备至少需要一张已选定的图片主体。`buildNativeVideoPreview()` 对空主体或仅有音频的选择返回 `INVALID_ARGUMENT`，不生成 prepared 预览。`validateNativeVideoPreview()` 对历史空主体预览返回明确的本地参数错误；本次提交调用尚未进入账本，也尚未发出远端付费请求。现有身份校验和提交指纹规则仍然适用。

明确标记 `isUsed=0` 的记录作为未使用历史排除；待处理、状态未知或多个已使用记录仍视为歧义，不得选用。同一判断导出为 `isExplicitUnusedSubject`。

主体选源把远端已删除的父资产报告为 `PRE_PUT_ASSET_REMOVED`，即使主体列表已经排除了它的材质。已采用的有效材质缺失或不唯一时报告 `PRE_PUT_SUBJECT_UNAVAILABLE`。两种错误均发生在选源 PUT 之前；应刷新真实项目并选择有效的现有资产，不反复重试失效引用。提供方对已保存分镜（包括免费保存）也会存储 `isGenerate=1`，因此仅凭这个回读值不能判断是否已经生成视频。

原生视频任务对账比较明确的集 ID 和集号，不把缺失值转成零。`nativeEpisodeScope()` 校验 camelCase 与 snake_case 别名；`matchesNativeEpisode()` 排除能够证明属于其他集的任务，并拒绝矛盾证据。字段缺失不能证明任务属于其他集。这些失败使用 `VIDEO_TASK_EVIDENCE_INVALID`；主体、模型、提示词和音频匹配仍为必要条件。

上传的音频参考使用 `materialType=audio`、`materialUrl`、`materialKey` 和音频组独立的 `sortOrder`；无需图片父资产或确认出演。原生准备按提示词标记首次出现的顺序交错排列图片和音频，校验各类型连续的组内 `sortOrder`，并将保存字段纳入指纹。主体选源保留已有音频。视频认领要求子结果的有序 `audioMaterials[].audioUrl` 与提交参考一致；证据缺失或变化时只允许对账，不再次付费提交。`readReferenceAudio()` 测量完整 16 位 PCM WAV 字节，拒绝超过 15 秒的参考。保存的远端 `audioDuration` 存在时会校验，同一音频组所有已知时长之和不得超过15秒。通常每个角色截取实际讲话的两秒区间，背景声不改变时长预算；未知时长仍未核，须测量后才能声称总时长符合限制。被拒绝的参考以 `materialKey` 与文件名指明，包括保存的 `sortOrder` 或累计时长违反组规则的参考，且不回显 URL。

`VIDEO_TASK_TYPES` 把 `1` 映射为 `generate`、`10` 映射为 `erase_subtitle`、`20` 映射为 `upscale`；`versions` 携带结果历史。`subtitle_erased` 要求存在当前 URL，且最新类型 10 结果成功并有显式输出 URL，或存在成功的类型 10 历史条目且其 URL 等于当前 URL。只有阶段 10 不足以成立，该标记也不代表字幕视觉审核通过。`upscaled` 要求转高清次数为正或最新阶段为 20，不能仅凭 URL 变化判断。

`RESOLUTION_ORDER` 列出该提供方从 `480p` 到 `4K` 的阶梯。`resolutionRank()` 返回标签的下标，标签无法识别时返回 `-1`。交付目标无法识别或当前文件无法排序时，`needsUpscale()` 返回 `null`。`upscale_model_id` 指明已记录的处理模型：转高清是来源行的最新阶段时从 `lastModelId` 读取，提供方的转高清行（结果 `taskType` 20）本身就是该模型的行。该行的标签就是处理输出；SeedVR2 处理把来源行视为其唯一规格 1080p；其他模型处理后，低于目标的来源行不作排序。交付目标是比较，不是常量，因为生成模型可能封顶在目标之下。

### 线上形状从何而来

构造器的请求体取自产品工作台的抓包并逐字段复现：去字幕请求体带 `taskType` 10 及其按模型固定的标准，转高清请求体带 `taskType` 20 以及模型与规格选择字段，抓包时使用的是 SeedVR2。`buildVideoUpscaleRequest()` 从 `resolvePostProcessModel()` 对实时 taskType 20 目录的解析结果取得这些选择字段；`MEDIAKIT_UPSCALE_MODEL` 只给出模型与平台。图片请求体则属于另一类：它从实时目录解析 `standardId`、`platformId` 与 `videoStandardId`，而不是接受调用方传入，因为这些值是账户状态，而过期的一组会让提供方在调用方已经以为成功之后才拒绝请求。同一个 modelId 可能按平台列成多行、各自定价，因此 `resolveImageModel()`、`buildImageRequest()` 与 `readImageDisplayPrice()` 都接受一个 `ImageModelSelection`（`platformId`、`standardId`，或两者都给）；当这个选择没能把候选收敛到恰好一行时，它们会带着全部候选一起失败。

### 下载模块额外做了什么

`downloadMedia()` 把媒体 URL 当作不可信输入。它解析该 URL，拒绝携带凭证或 fragment，并要求来源出现在传入的白名单里。它不发送 `Authorization` 头，不跟随重定向，超时即中止。响应按对应类型的上限分块读取，媒体类型随后从载荷自身的头字节解出，所以存盘文件的扩展名从来不是猜测。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

当你需要这些读取器之下的传输层，或调用它们的工具时，阅读以下页面。

- [剧变传输层源码](../jubian/src/index.ts)——客户端、五个稳定失败码、凭证修复，以及这些读取器与构造器所依托的写账本。
- [剧变工具包](../tool-jubian/README.zh.md)——调用这些读取器与构造器的面向模型的工具。
- [模块图](../../../docs/module-graph.zh.md)——这些包在仓库依赖顺序中的位置。
- [新增一个包](../../../docs/cookbook/adding-a-package.zh.md#4-write-the-package-readme)——本 README 遵循的包文档约定。

-----

<a id="model-experience"></a>
## 模型体验

无，因为本包不注册任何工具、提示词片段或会话事件；这些读取器与构造器的每一种渲染用途都由 `dsh-tool-jubian` 拥有。

#### KV Cache 影响

无直接影响；渲染其输出的工具层拥有任何请求前缀变化。

## 已知限制与延期工作

<a id="known-limitations-and-deferred-work"></a>

这些约束是当前的包行为，不是任务清单。

- **项目名称不会修补分镜名称**——`readScript()` 把提供方的 `scriptName` 读成 `name`，旧载荷可回退读取 `name`；两者都不是文本时返回 `null`。`readStoryboard()` 在快照中原样保留分镜自己的 `scriptName`，即使它是 `null`；本库不会用项目数据写回分镜。
- **拒绝会点名它拒绝了什么**——读取器抛出的 `CONTRACT_CHANGED` 带上它读不了的字段名，以及它收到的载荷的脱敏结构，因此调用方无需读原始响应体，就能分清是远端字段动了还是端点错了。
- **图片选择器由调用方决定**——只有当这个选择把候选收敛到恰好一行 `gpt-image-2` 时，`resolveImageModel()` 才接受该目录。多行而未给选择时调用失败，错误里列出每个候选的 `platformId`、`standardId`、单价与单位；给了选择却匹配不到任何候选时同样失败。本库没有任何偏好某个平台或更便宜那一行的规则。
- **费用与价格字段是证据，不是结算**——`real_cost`、`estimated_cost`、`discount_cost` 与 `readImageDisplayPrice()` 承载提供方报告的内容，且 `readImageDisplayPrice()` 始终返回 `quote_verified: false`；这里没有任何东西授权花钱。
- **默认擦除矩形不裁切到画面内**——`defaultSubtitleBox()` 复现提供方实测的比例（`zimuTop` 570/1280、高 720/1280、宽为画面内缩一个像素），因此在 720x1280 的源上这个框可以越过底边；该形状取自一次被接受的请求，而不是提供方的保证。
- **`needsUpscale()` 在无法判断时回答 `null`**——交付目标无法识别、来源无法识别且没有已记录的转高清证据，或非 SeedVR2 处理后来源行低于目标时，会得到 `null` 而不是布尔值；调用方必须把它当作未回答，而不是可以交付的许可。目前没有抓到 MediaKit 子结果载荷，因此假定其转高清行与已抓到的 SeedVR2 行一样记录自身模型和输出标签。
- **媒体传输有界且只允许单一来源**——`downloadMedia()` 只接受 `MEDIA_ALLOWED_ORIGINS` 中的来源，把响应体限制在 `MEDIA_LIMITS`（图片 64 MiB，视频 512 MiB），拒绝重定向，且不写入磁盘。
- **没有保存过模型设置的分镜照样能读，只有它的计费路径会拒绝**——`modelConfig` 是一项保存下来的选择，因此一个没人配置过的分镜（刚建出来的，或占位件）不会返回其中任何一项。`readStoryboard()` 用 `9:16`、`720p` 与 `genNum=1` 顶替，把每一处顶替都报在 `model_config_defaults` 里、也报成 `model_config_notes` 里的一句，并让 `content_duration_ms` 保持 null——因为没有已保存的时长可报。`duration` 与 `modelId` 永不顶替：`withGenerationEnabled()` 交给提供方的是它自己的快照，因此一份缺少"提供方据此行动"的字段的已保存配置会被拒绝，报文带出期望的线上字段、提供方没有返回的那些、实际收到载荷的脱敏结构，以及 `jubian_model preview → apply` 这条修法。提供方确实返回了的值仍然必须可用，因此空标签、读不了的 `storyboardMaterialList` 与缺失的身份都会被点名拒绝。
- **提供方合法给 null 的字段永远不是拒绝理由**——本提供方把未设置的 `episodeCount`、`scriptName`、`remark`、`updateBy`、`updateTime` 与 `videoSubTaskList` 拼成 `null`，把未设置的 `storyboardMaterialList` 拼成 `null` 或 `[]`。这些字段一律原样带进快照，只由"为它而问"的那次读取检查，因此 `readStoryboard()` 只要求身份、生成标记与素材键，`readTaskPage()` 只要求任务身份。
- **分镜请求体从不从零拼装**——读取与免费保存保留非空宽高比/分辨率标签与 `genNum=1`。非法的已存时长保留在 `model_config` 中，附带修复说明，`content_duration_ms` 为 null；计费生成仍要求可安全表示为毫秒的正整数时长。传统 `withGenerationEnabled()` 路径保留 9:16/720p 与 4–14 秒内容时长，要求保存时长等于内容加一秒，并校验精确模型的时长能力。它不解析目录选择器；其他比例/分辨率返回可操作的 `INVALID_ARGUMENT`，指引调用方保留已存设置并使用原生准备流程。已存储的 `isGenerate=1` 不能证明生成已发生。
- **没有任何传输行为会被重试或续跑**——除媒体下载外，本包不自己发起任何请求，因此每一次重试、超时与轮询决定都属于调用方。

项目读取通过 `project_settings` 返回已保存的视频配置，包括解码后的 `globalConfig`，不代选模型、不合并独立配置。分集行将提供方的显示集号保留为 `episode_count`，它独立于 `episode_id` 和分页顺序；缺失或不可读的集号保持 null。素材选源按 key 首次出现的顺序处理，允许提示词重复引用同一资产及媒体用途；回读比较身份、名称、URL、类型、顺序与提示词，不比较服务端附加元数据。选定 key 的任意一次引用使用 `音频` 标记名称时，图片选源在 PUT 前拒绝；重复引用不能把图片 key 改成音频 key。标记名称以 音频/声线/声音/voice 开头，或其 key 属于项目音频资产时，即使素材尚未绑定也按音频处理：它不参与图片 key 比较，并出现在 `pendingAudioMarkers` 中提示先走 `audio_preview` → `audio_apply`，纯音频标记不再触发仅针对图片的 `PRE_PUT_MARKER_MISMATCH`。媒体下载也接受 HTTPS 域名 `101.aigc.jubianai.net`，沿用大小、文件头与重定向检查。

图片请求构造器默认使用 `16:9`，也接受显式 `9:16`。它从实时 `taskType=2` 目录中已选模型／平台行按画幅挑选 `videoStandardId`，而 `standardId` 仍是该计价模型行的 ID。参考图 URL 按原顺序进入 `materialList`；缺少或无效的规格在返回计费请求体之前被拒绝。这仅证明本地请求构造能力，远端是否受理 9:16 尚未验证。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者的工作上下文——点击展开</summary>

无。

</details>
