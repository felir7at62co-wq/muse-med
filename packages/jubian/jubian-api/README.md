---
description: "Typed Jubian payload readers and request builders for callers that read catalog, asset, video, storyboard, image, subtitle, or upscale data and submit the matching body."
kind: "package-reference"
---

# @deepseek-ai/dsh-jubian-api

English | [中文](README.zh.md)

Video model selectors resolve from any matching live taskType=1 row; known Seedance limits remain enforced, while other models require positive whole-second durations without borrowing those limits. Explicit image selections accept any taskType=2 model and supported resolution; omitted model selection retains GPT Image 2. Catalogue dimensions may be absent or rounded for other image models. Post-processing selectors resolve exact models, platforms and output standards from taskType 10 or 20, rejecting missing or ambiguous choices.

## Summary

Manuscript readers and builders cover current tag options, bindable manuscripts, registration file metadata and manual project creation. They keep manuscript IDs separate from production project IDs and reject mismatched identities or unsupported form values before a request is sent.

`@deepseek-ai/dsh-jubian-api` validates Jubian response data and builds request bodies for catalog, asset, video, storyboard, image, subtitle, and upscale operations. It also downloads bounded media. Readers return typed values or throw `JubianError` with `CONTRACT_CHANGED` when a payload does not match. `@deepseek-ai/dsh-jubian` owns Jubian request transport and credentials; `@deepseek-ai/dsh-tool-jubian` uses these functions.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Import the library from any package that already holds a Jubian response envelope. The common path is two calls: send the request once, then hand the envelope's `data` to the reader for that endpoint.

Project-sharing readers validate provider-visible pages, selectable users and the department tree. Lazy or invalid department nodes and inconsistent totals are refused. Sharing builders preserve the exact project row while assigning the explicit project, recipient and target fields. Target codes distinguish drama video from infinite canvas; they do not define access levels. These pure helpers do not establish authorization, sharing retention semantics or recipient access; the [tool package](../tool-jubian/README.md#share-an-existing-project) owns previews and reconciliation.

### When to choose it

Choose this library when you read or submit Jubian business data and you do not want to re-derive the provider's wire shape. It is a dependency, not a composition row: it registers no Cordis service, tool, prompt section, or session event, so nothing mounts it and no `cordis.yml` entry exists for it. Reach for it from a plugin or a test that owns the transport itself. Reach for `@deepseek-ai/dsh-tool-jubian` instead when a model should call Jubian through tools.

`encodeVoiceSlot` and `readVoiceSlot` retain exact project, character and life-period metadata in a canonical audio asset name suffix. A decoded tag identifies the intended voice, not speaker quality or interchangeable recordings.

Pool rows expose `claim_leader_id` and `claim_member_id` when available. The claim tool checks these account IDs against the authenticated user because claimant names cannot verify ownership.

`ImageRequestInput.imageStyle` accepts `live_action`, `anime`, and `realistic_3d`. The provider receives `modelConfig.style` as `0`, `1`, and `3`, respectively. `resolveImageStyle` recognizes a positive style declaration at the start of the first line, optionally after the exact `项目风格:` or `项目风格：` prefix. An explicit choice that conflicts with a recognized declaration fails before submission. A caller may supply the saved `scriptStyle` as the third argument to `resolveImageStyle`. That setting is consulted only when the caller supplies neither a choice nor a recognized declaration. Missing settings retain live action. The request preserves the complete prompt byte for byte.

Image requests set `skipAssetReferenceTemplate: true` so the provider is asked to use the caller's composition, face masks and art direction instead of its asset reference template. The prompt and ordered reference images remain unchanged for creates and edits. This request setting does not establish visual acceptance.

The selected image specification supplies the provider's `quality` value without changing the prompt or art direction. A missing, null or empty catalogue quality retains the empty provider field; malformed values fail before request construction. A quality selection does not establish visual acceptance.

`readImageGeneration(data)` reads the generated-image endpoint's task/result identity and state independently of image availability. It classifies reference-limit, content-refusal, insufficient-credit and other provider failures through `classifyGenerationFailure(message)` without returning remote error text. `readVideoFailure(row)` applies the same classes to the `resultMsg` on a failed video child result. URL-only legacy replies return null. `buildImageRequest` refuses more than five reference images on KU_AI before a billable request is constructed.

`readAssetListEntries(data)` reads the asset list with the same identity fields as `readAssetList` plus `preview_url` (`assetUrl`), `is_local`, and `status` derived as 剧变's page derives it: `hsAssetStatus`, else `Processing` while a hosting ID exists, else `Failed` when the row carries a failure reason. `failed` marks that last state; the reason text is not kept.

`readGeneratedImage(data)` accepts one object or a one-row list. A multi-row list is ambiguous without a verified task identity and is rejected instead of selecting provider order. The tool readback checks the requested parent; its read-only `generated_image` method selects a unique highest task ID when several attempts exist.

Readers take the `data` field of a Jubian response envelope, through `JubianResponse.data`; `readStoryboardPage(data, scriptId)` additionally checks each row against the requested project. It returns bounded identity rows without requiring generation settings, preserves missing totals and episode bindings as null, and accepts empty pages. The transport returns that field untouched, and this library is what gives it a type.

### Smallest working call

Read one video generation task behind a transport call:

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

Success is a fully typed value: `task.task_id` is a number, and `task.real_cost` is the provider's observed cost rendered as text or `null`. Failure is one `JubianError` whose code is `CONTRACT_CHANGED`, which means the payload did not carry a field the reader requires. The reader never returns a partial value and never substitutes a zero for a missing number. `JubianError` itself belongs to `@deepseek-ai/dsh-jubian`, which owns every failure code.

Video task costs preserve decimal strings and convert nonnegative finite JSON numbers to strings. Missing, negative or unreadable costs remain null; a number such as `3.3906` is not discarded. These provider observations do not change budget authorization or settle local reservations automatically.

### Reading a list of results

Page readers return `{ total, rows }`. Read every child result of a generation task and ask whether each one is deliverable at the target resolution:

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

Use each child's `storyboard_id` to match it to the original card when a generation task covers several cards. The reader omits the field when the provider supplies no valid child card ID.

`needsUpscale()` compares the current file against the delivery target. A recorded SeedVR2 pass counts the current file as 1080p even when the generation row keeps its old label; after another model's pass, such as MediaKit, a source row below the target returns `null` because its output resolution is recorded only on the provider's upscale row. Otherwise the function returns `true` below the target, `false` at or above it, and `null` when the available evidence cannot rank either side. Use `row.video_url` as the file to use: after an upscale the provider keeps the generation output in `row.base_video_url` and reports the newest file in `video_url`.

### Building a request body

Image selections follow the order in which their keys first appear in the saved storyboard prompt. If a key is out of order, missing or extra, the builder reports the first differing position and refuses the save.

Builders accept caller input and the live catalogue, and return the body to submit. Build a subtitle erasure:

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

A builder returns a plain object and sends nothing. Submit it with `client.request()`, and read the task identity back out of the response with `readSubtitleTaskId()`. `buildSubtitleEraseRequest` pins the standard identifiers per model: `26` for `quzimuToB` and `67` for `ark-erase-video-subtitle-pro`, which is the automatic route and takes no rectangle. When a caller omits `subtitleBox`, the regional route derives the rectangle from the frame size instead.

`validateImageRequestInput()` checks one image request's project ID, asset name and type, prompt, reference URLs and optional parent asset ID without reading the live model catalogue. `buildImageRequest()` applies the same checks before resolving its catalogue row, so a batch caller can reject every malformed local item before any paid submission.

`readReferenceImage()` reads pixel dimensions and media type from JPEG, PNG, and WebP headers, including lossy VP8, lossless VP8L, and extended VP8X. Lossy WebP dimensions use the little-endian fields defined by [RFC 6386](https://www.rfc-editor.org/rfc/inline-errata/rfc6386.html#section-9.1). Header inspection leaves pixel decoding to the caller.

### Resolving video settings

An unsupported selector reports the first unmatched field and up to six current options for it. Check the current catalogue before preparing again.

`resolveVideoModel(catalogue, intent)` preserves the exact `modelId`, explicit `platformId`, generation type and duration, and matches ratio and resolution case-insensitively. Exactly one catalogue match must remain; missing or ambiguous choices fail rather than selecting another model or platform. The returned selectors refresh stale standard identifiers and retain `genNum=1`. Native preparation uses the live storyboard intent; use `prepare_video`/`submit_video` for model-driven generation.

`resolveVideoModel()` and `readStoryboard()` normalize saved decimal duration strings, including padded digits, into safe positive integers; malformed strings remain invalid for generation. `readStoryboard()` preserves the original provider snapshot. `seedanceVideoVersion()` recognizes the exact `doubao-seedance-2-0-260128` and Huan Chang `doubao-seedance-2.0` ids as 2.0, and `doubao-seedance-2-5-260628` and Huan Chang `doubao-seedance-2.5` as 2.5; every other id returns `null`. `validateVideoDuration()` enforces 4–15 integer seconds for those 2.0 ids and 4–30 for those 2.5 ids. The exact `happywan` model accepts 2–45 fixed integer seconds. The live catalogue provides its channel and available specifications. Material validation allows up to three audio references for 2.0 and ten for 2.5. These recorded limits are not supplied by the catalogue. Other model ids accept positive integer seconds without borrowing a Seedance limit; an unknown ceiling alone does not prevent preparation or submission. Exact catalogue selection is still required, and request model and platform ids are never rewritten. Native previews freeze numeric durations and retain project, fingerprint and ordered-identity validation.

### Downloading media

`downloadMedia()` fetches one bounded payload from a fixed allowlist and returns the bytes with their digest. The default list includes the Jubian Southeast Asia media origin `https://jubian-drama.tos-ap-southeast-1.volces.com`. An unsupported origin is rejected before the request, and a transfer deadline is reported as a network timeout.

```ts
import { downloadMedia, type VideoSubtask } from '@deepseek-ai/dsh-jubian-api'

async function downloadVideo(row: VideoSubtask) {
  if (row.video_url === null) throw new Error('No video URL')
  const media = await downloadMedia(row.video_url, { kind: 'video', timeoutMs: 60000 })
  console.log(media.media_type, media.kind, media.sha256, media.bytes.byteLength)
}
```

The call rejects a URL outside `MEDIA_ALLOWED_ORIGINS`, a response larger than the ceiling for its kind, a redirect, and a body whose own header bytes do not match the requested `kind`. Each rejection names its cause in a package-authored `JubianError` detail: a non-2xx answer carries the HTTP status and the instruction to re-read the task for a fresh `video_url`, while a size, content-type, or broken-stream failure names the limit or the media type it found. Provider response text is never copied into that detail. The bytes come back to you; writing the file is your step.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The library is eight small modules with one shape each: they read a payload the transport already accepted, or they compose a body from values a caller already owns. Nothing here holds state between calls, and nothing here mutates its input.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | The public surface: every reader, builder, and constant exported here |
| [`src/manuscript-index.ts`](src/manuscript-index.ts), [`src/episode-number.ts`](src/episode-number.ts) | Extracted text line ranges for numbered episode headings, with ambiguous or missing headings reported separately |
| [`src/catalog.ts`](src/catalog.ts) | Model catalogue rows, screenplay identity, and episode pages |
| [`src/wire.ts`](src/wire.ts) | Shared provider-field validation for endpoint readers |
| [`src/asset.ts`](src/asset.ts) | Asset pages and details, subject materials, one generated image |
| [`src/video.ts`](src/video.ts) | Video tasks, child results, the stage names, the upscale verdict |
| [`src/storyboard.ts`](src/storyboard.ts) | Storyboard snapshots and the two one-field PUT transformations |
| [`src/image.ts`](src/image.ts) | Catalogue selector resolution, the image body, the display price |
| [`src/subtitle.ts`](src/subtitle.ts) | Erasure models and standards, the derived box, the erasure body |
| [`src/upscale.ts`](src/upscale.ts) | Upscale model identities, live selector resolution, the upscale body and the submitted task identity |
| [`src/download.ts`](src/download.ts) | Bounded media transfer from the allowed origins, header-typed |
| — | No runtime invariant companion is published; pure readers hold no live state, so unit tests pin their algebra. |

### How validation stays compatible

Each reader validates the fields it promises and ignores everything else. A field the provider adds is therefore not an error, and a field the reader needs but the payload omits is. Some readers also accept two observed spellings of the same fact: the asset id arrives as `id` or `assetId`, the display name as `assetName` or `name`, the file as `assetUrl` or `materialUrl`, a result identity arrives as a number or as a numeric string, and a scenario may arrive as one object or as a nested result. `readGeneratedImage()` goes one step further and accepts both forms the same endpoint has answered with: the list the provider sends today, whose rows carry the material as `id` and the file as `assetUrl`, and the single object earlier captures showed, whose fields were `materialId` and `url` or `materialUrl`. An empty list is a failure, not an empty reference.

Where a field is optional in the provider's own data, the reader carries that optionality forward as `null` rather than inventing a default. A cost the provider did not send stays `null`; it never becomes `0`.

### The video stage vocabulary

`buildNativeVideoPreview()` preserves the exact saved prompt, including outer whitespace, line breaks and spacing in the frozen payload. Fingerprinting covers that exact payload; prompt comparisons used to reconcile provider tasks still collapse whitespace. Recorded trimmed or compacted requests remain reconciliation candidates and do not permit another paid submission. See the [formatting upgrade guide](../../../docs/upgrade-guide/v0.2.2-rc.1/native-video-exact-prompt/guide.md) for unsubmitted previews from multiline cards.

`buildNativeVideoPreview()` preserves an explicit `backupModelList` and supplies `[]` when it is missing or null, so the frozen model configuration carries the provider's list field without choosing an alternate model. A non-list value is rejected before submission. This field participates in the fingerprint; rebuild an unsubmitted preview prepared without it. Recorded keys still reconcile without another paid request.

Native claims read model selectors and prompt from the child's `modelConfig`, or directly from the child when that field is absent or null. Direct `modelVideoStandardId` is the provider's spelling of `videoStandardId`. Both formats require all ten frozen model fields, the prompt and the complete ordered subject identity; incomplete or malformed evidence never permits another paid submission. The live storyboard cannot supply missing task evidence.

Native materials are matched by `materialKey` and numeric parent asset ID rather than array position. Missing, extra or duplicate keys and conflicting identity, URL, type or group order are refused. Subject-selection readback compares the fields belonging to each key; a physical reorder alone does not require another selection write.

`assertImageReferenceConsistency()` compares saved images in `modelConfig.materialList` and `storyboardMaterialList` before preparation normalizes either source. Conflicting keys, subject identities, parent IDs, URLs or channel IDs produce `IMAGE_REFERENCE_CONFLICT`; diagnostics identify both sources and hash URLs rather than exposing their query strings. Missing or empty historical config lists do not establish an earlier image version. Explicit subject selection synchronizes both lists, and its no-op and readback checks require both to agree. Replacing a selected image also refreshes any saved `assetName` and `materialName` aliases from the official row, so they cannot retain the previous reference name. These checks preserve reference identity, not visual likeness.

`extAssetId` and `extGroupId` identify an image's registration in a generation channel. 剧变 keeps one registration per channel under `channelChecks` and states at most these two IDs on a row; its own web page binds a card material with `extAssetId` alone, often empty, and never sends `extGroupId`. A row stating one ID without the other is therefore valid. Selection takes the IDs the verified active subject states and fills an ID it leaves out from its parent asset; an unchanged subject also keeps saved IDs neither live record states, and a replaced subject keeps none of the previous image's. The one refusal is a subject and parent stating the same ID with different values: it names the material key, the asset, the field and the material's channels with their check status, and sends no PUT. Native generation keeps saved IDs the live asset does not state, refuses with the material's name when the live asset states a different value, and includes the combined IDs in the request and fingerprint. If an earlier task lacks evidence of the channel image it used, keep the original key for reconciliation.

Native subject-video preparation requires at least one selected image subject. `buildNativeVideoPreview()` rejects an empty or audio-only selection with `INVALID_ARGUMENT` instead of producing a prepared preview. `validateNativeVideoPreview()` rejects historical empty-subject previews with a local parameter diagnostic; that submission call has not entered the ledger or sent a remote paid request. Existing identity checks and submission fingerprints still apply.

Rows explicitly marked `isUsed=0` are excluded as unused history. Pending, unknown or multiple used rows remain ambiguous and cannot be selected. The same predicate is exported as `isExplicitUnusedSubject`.

Subject selection reports a remotely removed parent as `PRE_PUT_ASSET_REMOVED`, including when the picker has already excluded its material. A missing or ambiguous active confirmed material is `PRE_PUT_SUBJECT_UNAVAILABLE`. Both diagnostics precede any selection PUT; refresh the live project and choose a valid existing asset instead of retrying the same invalid reference. The provider stores `isGenerate=1` on saved storyboards, including free saves, so this read-back flag alone does not establish that generation occurred.

Native task reconciliation compares explicit episode IDs and numbers without converting absent values to zero. `nativeEpisodeScope()` validates camelCase and snake_case aliases; `matchesNativeEpisode()` excludes proven different episodes and refuses contradictory evidence. Missing axes do not prove another episode. These failures use `VIDEO_TASK_EVIDENCE_INVALID`; subject, model, prompt and audio matching remain required.

Uploaded audio references use `materialType=audio`, `materialUrl`, `materialKey`, and a separate audio-group `sortOrder`; they do not require an image parent asset or a casting approval. Native preparation interleaves images and audio in first-seen prompt-marker order, validates each type’s consecutive group `sortOrder`, and fingerprints the saved fields. Subject selection preserves existing audio. Video claims require the ordered child `audioMaterials[].audioUrl` to match the submitted references; absent or changed evidence requires reconciliation, never another paid submission. `readReferenceAudio()` measures complete 16-bit PCM WAV bytes and rejects references longer than 15 seconds. Saved remote `audioDuration` is checked when present, and known durations across the complete audio group must sum to at most 15 seconds. Normally use a two-second speech interval per character; background sound does not change this time budget. Absent durations remain unverified and must be measured before claiming the total is within budget. A rejected reference is named by its `materialKey` and file name, including the reference whose saved `sortOrder` or cumulative duration breaks the group rule, and never by its URL.

`VIDEO_TASK_TYPES` maps `1` to `generate`, `10` to `erase_subtitle`, and `20` to `upscale`; `versions` carries the result history. `subtitle_erased` requires a current URL and either a successful latest type-10 result with an explicit output URL or a successful type-10 history entry whose URL equals the current URL. Stage 10 alone is insufficient, and this flag does not imply visual subtitle review. `upscaled` requires a positive upscale count or latest stage 20, not merely a changed URL.

`RESOLUTION_ORDER` lists this provider's ladder from `480p` to `4K`. `resolutionRank()` returns a label's index or `-1` when the label is unrecognised. `needsUpscale()` returns `null` for an unrecognised target or an unrankable current file. `upscale_model_id` names the recorded pass: a source row reads it from `lastModelId` while the upscale is its newest stage, and the provider's upscale row (result `taskType` 20) is that model's own row. That row's label is the pass output; a SeedVR2 pass ranks a source row at 1080p, its only standard; any other pass leaves a source row below the target unranked. A delivery target is a comparison, not a constant, because a generation model can top out below it.

### Where the wire shapes come from

The builder bodies are captured from the product workbench and reproduced field for field: the erasure body with `taskType` 10 and its per-model standard, and the upscale body with `taskType` 20 and the model and standard selectors, captured with SeedVR2. `buildVideoUpscaleRequest()` takes those selectors from `resolvePostProcessModel()` over the live taskType 20 catalogue; `MEDIAKIT_UPSCALE_MODEL` names only the model and platform. The image body is different in kind: it resolves `standardId`, `platformId`, and `videoStandardId` from the live catalogue instead of accepting them, because those values are account state and a stale pair produces a request the provider rejects after the caller already believes it succeeded. One model id can be listed once per platform at its own price, so `resolveImageModel()`, `buildImageRequest()` and `readImageDisplayPrice()` all take an `ImageModelSelection` (`platformId`, `standardId`, or both) and fail with every candidate named when that selection does not leave exactly one row.

### What the download module adds

`downloadMedia()` treats the media URL as untrusted input. It parses the URL, rejects a credential or a fragment, and requires the origin to appear in the allowlist it was given. It sends no `Authorization` header, follows no redirect, and aborts after a timeout. The response is read in bounded chunks against the ceiling for the requested kind, and the media type is then decoded from the payload's own header bytes, so a saved file's extension is never a guess.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when you need the transport under these readers or the tool that calls them.

- [Jubian transport source](../jubian/src/index.ts) — the client, the five stable failure codes, credential repair, and the write-path ledger that these readers and builders sit above.
- [Jubian tools package](../tool-jubian/README.md) — the model-facing tools that call these readers and builders.
- [Module graph](../../../docs/module-graph.md) — where these packages sit in the repository dependency order.
- [Adding a package](../../../docs/cookbook/adding-a-package.md#4-write-the-package-readme) — the package contract this README follows.

-----

<a id="model-experience"></a>
## Model Experience

None, as this package registers no tool, prompt section, or session event; `dsh-tool-jubian` owns every rendered use of these readers and builders.

#### KV Cache effect

No direct invalidation; the tool layer that renders their output owns any request-prefix change.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

These constraints are current package behavior, not a task backlog.

- **A project title does not repair a storyboard title** — `readScript()` reads the provider's `scriptName` into `name`, falling back to `name` for older payloads; if neither is text, it returns `null`. `readStoryboard()` preserves the storyboard's raw `scriptName` in its snapshot, even when that field is `null`; the library never writes it from project data.
- **A rejection names what it refused** — a reader throws `CONTRACT_CHANGED` carrying the field it could not read and the redacted structure of the payload it received, so a caller can tell a moved remote field from a wrong endpoint without reading the raw body.
- **The image selectors are the caller's choice** — `resolveImageModel()` accepts a catalogue only when the selection leaves exactly one `gpt-image-2` row. With several rows and no selection the call fails and the message lists each candidate's `platformId`, `standardId`, unit price and unit; with a selection that matches none it fails the same way. This library has no rule for preferring one platform or the cheaper row.
- **Cost and price fields are evidence, not a settlement** — `real_cost`, `estimated_cost`, `discount_cost`, and `readImageDisplayPrice()` carry what the provider reported, and `readImageDisplayPrice()` always returns `quote_verified: false`; nothing here authorizes spending.
- **The default erasure rectangle is not clamped to the frame** — `defaultSubtitleBox()` reproduces the provider's observed proportions (`zimuTop` 570/1280, height 720/1280, width one pixel inside the frame), so the box can reach past the bottom edge on a 720x1280 source; that shape was captured from an accepted request, not guaranteed by the provider.
- **`needsUpscale()` answers `null` when it cannot know** — an unrecognised delivery target, an unrecognised source without recorded upscale evidence, or a source row below the target after a non-SeedVR2 pass produces `null` instead of a boolean; a caller must treat that as unanswered rather than as permission to deliver. No MediaKit subtask payload has been captured, so its upscale row is assumed to record its own model and output label as the captured SeedVR2 row does.
- **Media transfer is bounded and single-origin** — `downloadMedia()` accepts only the origins in `MEDIA_ALLOWED_ORIGINS`, caps a body at `MEDIA_LIMITS` (64 MiB for an image, 512 MiB for a video), refuses redirects, and writes nothing to disk.
- **A storyboard with no saved model settings still reads; only its paid path refuses** — `modelConfig` is a saved choice, so a board nobody has configured (a freshly created one, or a placeholder) returns none of it. `readStoryboard()` substitutes `9:16`, `720p` and `genNum=1`, reports every substitution in `model_config_defaults` and as a sentence in `model_config_notes`, and leaves `content_duration_ms` null because no saved duration exists. `duration` and `modelId` are never substituted: `withGenerationEnabled()` hands the provider its own snapshot, so a saved configuration missing a field the provider acts on is refused with the expected wire fields, the ones the provider did not return, the redacted structure of the payload it received and the `jubian_model preview → apply` repair. A value the provider did send must still be usable, so a blank label, a malformed `storyboardMaterialList` or a missing identity is refused by name.
- **A field the provider legally leaves null is never a refusal reason** — this provider spells an unset `episodeCount`, `scriptName`, `remark`, `updateBy`, `updateTime` and `videoSubTaskList` as `null`, and an unset `storyboardMaterialList` as `null` or `[]`. Each one is carried through the snapshot and checked only by the read that answers for it, so `readStoryboard()` requires an identity, a generation flag and the material keys, and `readTaskPage()` requires only the task identity.
- **A storyboard body is never composed from scratch** — reads and free saves preserve nonempty ratio/resolution labels and `genNum=1`. A malformed saved duration remains visible in `model_config` with a repair note and null `content_duration_ms`; paid generation still requires a positive integer duration representable safely in milliseconds. The legacy `withGenerationEnabled()` path retains 9:16/720p and 4–14 seconds of content, requires saved duration to equal content plus one second, and validates the exact model's duration capability. It does not resolve catalogue selectors; other ratios/resolutions return an actionable `INVALID_ARGUMENT` directing callers to native preparation without changing the saved settings. Stored `isGenerate=1` is not evidence that generation occurred.
- **No transport behavior is retried or resumed** — this package performs no request of its own except the media download, so every retry, timeout, and polling decision belongs to the caller.

Project reads expose saved video settings, including decoded `globalConfig`, in `project_settings` without choosing a replacement model or merging separate configurations. Episode rows preserve the provider's display number as `episode_count` independently of `episode_id` and page order; missing or unreadable numbers remain null. Subject selection uses material keys in first-occurrence order, permits repeated prompt references to the same asset and media purpose, and compares saved identity, name, URL, type, order, and prompt independently of provider metadata. An `音频` marker name at any occurrence of a selected key refuses image selection before a PUT; repeated references cannot change an image key into an audio key. A marker whose display name starts with 音频/声线/声音/voice, or whose key belongs to the project's audio assets, is treated as audio even before its material is bound: it stays out of the image key comparison and is returned in `pendingAudioMarkers` for `audio_preview` → `audio_apply`, so a purely audio marker no longer raises the image-only `PRE_PUT_MARKER_MISMATCH`. Media downloads also accept HTTPS origin `101.aigc.jubianai.net` with the same size, header, and redirect checks.

The image request builder defaults to `16:9` and accepts an explicit `9:16` aspect ratio. It selects `videoStandardId` by ratio from the chosen model/platform row of the live `taskType=2` catalogue, while `standardId` remains that priced catalogue row's id. It preserves reference URL order in `materialList` and rejects missing or invalid specifications before returning a paid request body. This is local request construction; remote acceptance of 9:16 has not been verified.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
