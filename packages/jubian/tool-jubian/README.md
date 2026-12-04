---
description: "Twelve core Jubian (剧变) tools plus a project-private reference authorization tool in ordinary Muse sessions, covering production catalogs, assets, storyboards, paid generation and media."
kind: "package-bundle"
---

# @deepseek-ai/dsh-tool-jubian

English | [中文](README.zh.md)

The model catalogue accepts task_type 1 (video), 2 (images), 10 (subtitle erasure) and 20 (upscale). Image calls and batch items accept `image_model_id`, `image_platform_id`, `image_resolution` and optional exact `image_spec_id` from that catalogue; explicit model choices do not inherit a different model’s deployment pin. Upscale accepts model_id, platform_id and resolution; omitting the model selects MediaKit at 1080p, and SeedVR2 or another live model must be named. Newly listed subtitle erasers accept a live model_id and explicit erase_mode (automatic or region). These choices retain normal budget, identity and idempotency checks; catalogue availability and request preparation do not establish successful paid generation.

To use ordinary Jubian cloud enhancement explicitly, pass `upscale_provider: "jubian"`. Register a separately approved batch with `jubian_budget update_upscale_batch` using the original video task IDs and its total CNY allowance. Use `refresh_upscale_batch` to reconcile manual and automatic orders. The production ceiling is tracked separately.

Every new upscale reads the task_type 20 catalogue and binds its request and budget reservation to the same model, platform and standard. A positive `unitPrice` in `元/条` supplies a CNY reservation rounded up to cents. In `元/分钟(1系数)`, as MediaKit lists it, the price is multiplied by the selected standard's coefficient and by every started minute of the source. For `AI_MEDIA_KIT / enhance-video-generative`, the selected 720p or 1080p standard may instead carry the 30 fps per-minute price. Muse checks it against the live base rate and the [published resolution coefficient](https://docs.volcengine.com/docs/intelligent-processing/video-tool-billing?lang=zh), then reserves at the highest supported frame-rate band because the request does not specify output FPS. Missing prices, unsupported units or an unreadable coefficient still require an existing operator-approved estimate. Invalid prices and unreadable catalogues stop submission. Recorded keys do not repeat catalogue reads or paid requests.

Muse-owned batch packaging consumes the exported `productionRows`, `readProductionLibrary`, `productionCard` and `publishProductionCard` helpers through the same free native write paths; the model-facing workflow belongs to [tool-shot-script](../../drama/tool-shot-script/README.md#muse-batch-production). A readable legacy card may omit episode or ordering metadata; its version digest retains those fields as unset without changing the card. Image selections may explicitly be empty only after all image markers are removed from the prompt; this clears card references while retaining audio and never deletes parent assets.

## Summary

`dsh-tool-jubian` gives a DSH model twelve core tools and, in ordinary Muse sessions, a project-private reference authorization tool for the screenplay pool and Jubian production: catalogue reads, screenplay lookup, authorized pool claims, asset and storyboard edits, a read-only organization index, reference upload, paid image and video generation, subtitle erasure, upscaling, media download and background jobs. Reads are free; paid submissions and explicitly keyed writes use caller-supplied idempotency keys, and the plugin records an intent before each request and a settlement after its response. A replayed key never repeats a write; reconciliation methods may perform fresh reads.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

### Upload a screenplay and create a project

`jubian_manuscript` reads current registration options and manuscript identities, uploads an unchanged local DOC/DOCX/UTF-8 TXT object, registers Word screenplay/source files, and creates a bound manual project through `start_produce`. `jubian_project` creates or reads manual projects and looks up original operation receipts. Copyright, source files, team and project settings must be supplied explicitly. Upload, registration and project creation are separate outcomes; a project readback must confirm the exact ID and manuscript binding. `start_produce` already creates the project, so do not also call `create` for the same request. These operations do not start AI parsing or video generation.

Content-project creation checks the provider for an existing manuscript/workbench association. Within the same ledger, both creation entries share a persistent association lock: a submitted attempt blocks a different key even when its outcome is unknown. This protection does not coordinate separate ledger roots or computers.

Every upload, registration and creation uses a stable `idempotency_key` and a durable business receipt. Unknown results retain that key for `jubian_project operation`; replay never resubmits the original write. A replayed upload identifies the original file hash rather than a later local revision. `documentUploadMaxBytes` limits the local document read to 33554432 bytes by default. `documentUploadTimeoutMs` defaults to 120000 milliseconds for destination discovery and transfer; stopping the tool cancels its network requests and retains an unknown submitted upload for reconciliation. Manuscript registration accepts Word even though object upload also supports TXT. The [project-upload skill](../../drama/skills/skills/jubian-project-upload/SKILL.md) describes the account and file workflow.

<a id="share-an-existing-project"></a>
### Share an existing project

`jubian_project share_targets` reads selectable users and departments; names never substitute for exact recipient IDs. `shares` reads the provider-visible project sharing records. `share_preview` freezes the selected project, acting account, recipients, current sharing and request. After the user confirms the concrete recipients and target, `share_apply` requires that preview's ID and fingerprint, `confirm: true` and a stable `idempotency_key`. A changed account, directory identity or sharing baseline stops submission. The request chain uses one credential snapshot without storing its token in a preview or result.

Sharing target 1 means drama video and target 2 means infinite canvas; these values do not specify read or edit permissions. The tool creates no public link. Existing mixed recipient types, other targets, unreadable records and incomplete inventories stop apply. An accepted request and verified readback are separate results: report verification only when the requested recipients and preserved visible records are found. Unknown results retain their original key for `operation` and block another local key for the unresolved project attempt.

The provider-visible list is not a global access-control audit. Local locks do not serialize other computers, and the provider supplies no conditional-write guarantee. Offline fixtures validate the observed official frontend request; real-account sharing, retention of invisible grants and recipient access remain unverified until exercised on the intended account. The tool does not remove existing shares or automatically retry a submission.

`projectSharePageSize` (100, range 1–1000) and `projectSharePageLimit` (20, range 1–100) bound each project or sharing inventory. `projectShareMaxDirectoryItems` (10000, range 1–100000) bounds recipient parsing, `projectShareMaxPreviewBytes` (2097152, range 1024–33554432) bounds frozen previews, and `projectShareMaxResultChars` (24000, range 2048–1000000) bounds query results. Reached bounds cannot establish a safe submission baseline.

Mount the row in any preset that needs to read or change a Jubian production, then give the model a task; the tools state their effects in their descriptions.

### When to choose it

Choose this package when an agent must inspect or claim a screenplay from the account pool, resolve a screenplay name, organize assets, upload a reference image, save a subject selection, prepare and submit video, confirm casting, generate images, erase subtitles, upscale a clip, or download provider media. Mount it wherever the credential resolves. When the session does not use Jubian, omit the row because its schemas remain model-visible while mounted.

<a id="extract-or-reuse-existing-video"></a>
### Extract or reuse existing video

For a download inventory, use the episode's original storyboard IDs and check their existing sources. Follow child pages for a known merged task and match results using `storyboard_id` when present. Resolve a row with no card ID through the original card's sources before assigning it to a delivery slot.

Use `jubian_video sources` with the exact `script_id` and original `storyboard_id` to find existing media before extracting voices or reusing footage. This read verifies the card, task and child-result identities, follows bounded history pages, and returns successful source URLs and original task/result IDs independently of the current model or resolution. A linked card task missing from a complete project inventory is still inspected, with coverage marked incomplete because the histories disagree. Conflicting card ownership for the same task also leaves coverage incomplete; only independent task and child-result evidence can establish the source card. `available` means verified media exists, `pending` means an original task or child is still running, `none_found` means a complete inspection found no successful media, and `unknown` preserves incomplete or unreadable evidence. These findings neither authorize generation nor judge the speaker or video content.

`jubian_video` with `method: tasks` queries all task types by default. Pass an optional positive integer `task_type` to filter; `task_type: 1` retains the generation-task filter. `tasks.scope` identifies the `script_id` and selected type; its `task_type: null` means no type filter was sent. A filtered empty page does not mean the project has no tasks. Read a known original task separately with `method: task` and `task_id`, even when the project list is empty. Neither missing rows nor source lookup authorizes paid generation.

`tasks` and `subtasks` honor `page_num` and `page_size` and report query time, returned count, `total_verified`, `complete`, `has_more` and `next_page`. `total_verified` means the provider returned a valid numeric total for that query. `complete` describes this response within its query scope: a last page does not establish that earlier pages were inspected. For `tasks`, `project_complete` can be true only for an unfiltered response that includes the whole provider-reported project list; it does not establish that the provider retained all historical tasks. A missing row in a partial query does not establish that a card was never generated. `prepare_video` also returns `existing_video_sources` as advice; those observations are excluded from the saved preview and its generation fingerprint. A failed history read leaves preparation usable and marks source coverage unknown.

Source reads use `videoSourcePageSize` (100), `videoSourcePageLimit` (20), `videoSourceTaskLimit` (50), and `videoSourceResultLimit` (20), each within 1–100; `videoSourceMaxResultChars` bounds the complete result to 12000 JSON characters by default (2048–1000000). A reached limit preserves verified rows that fit, removes whole rows rather than truncating URLs, and reports incomplete coverage. Source lookup and missing voice samples do not create a paid request. New user messages receive no automatic extraction or reuse notice. Historical notices remain ordinary saved context.

Deployments can enable `historicalVideoSourceVerification` for local dialogue repairs. In the same ordinary Session, run a complete native `jubian_video sources` read for the production card and use native `jubian_media download` with `resume: true` to fetch the verified original URL into the project. The Host verifies the exact original result, native download receipt, and current file bytes. A reused local copy can retain an already proved download in the owning Session. A fresh Session must establish its own proof. Content review remains required.

Supply a managed `character_reference` only to `image_generate`. For callers that fill optional fields automatically, `task`, `tasks`, `subtasks`, `sources` and `unresolved` discard a placeholder object when all five identity strings are empty and `authorization_version` is `0` or `1`. Ordinary single and batch image generation on a production Host also ignores this empty placeholder. For a single image, a zero replacement ID alongside that placeholder means create; a positive parent asset ID still selects replacement. Requests carrying an actual managed identity retain the single-image authorization flow. A different reference on these reads is rejected before provider access.

To find an existing upscale or subtitle-removal task, pass the original video result as `parent_result_id` with `task_type=20` or `task_type=10`, respectively. The read starts at page 1 and returns only exact matches across the pages it inspected. When `complete` is false, the match count can be partial. Read the task and its children to verify the episode, result and status before reusing a file.

### Conversation video selection

Choose the current conversation's video model and resolution from its composer menu.

Muse Desktop enables `requireVideoIntent`. Free storyboard edits, asset binding and preparation stay available. New paid videos and generation retries require operator scope in the owning project conversation. A direct episode, episode interval or whole-series production command covers its matching boards until the operator changes the task. For an implicit generation request, the Host can show all addressed boards in one question. Budgets, model selections, task reminders and previous-project grants do not authorize new jobs. Reconciliation reads accepted jobs by their original keys.

Set `sessionVideoSelection: true` to add a per-conversation video-model/resolution menu and the `jubian_video_model` question tool. The menu uses the dialogue-model picker’s opaque, viewport-bounded surface: a model/resolution root drills into a single scrolling list, groups models by channel and marks the current choice. Each session prefetches the account catalogue when its composer mounts. Opening the menu refreshes it while retaining existing options; overlapping reads share one request. Only an empty catalogue shows a loading indicator inside the open menu, keeping the composer and trigger position stable. Optional `defaultVideoModel` specifies `modelId`, `platformId` and `resolution` for sessions without a saved choice; Muse configures Seedance 2.5 (`doubao-seedance-2.5`) on FZ_HUAN_CHANG at 480p. Its short model IDs retain the verified Seedance duration limits without changing catalogue identities. Reading the selection tool or preparing new generation resolves that exact default against the live catalogue and records it once. It never replaces an existing choice; an unavailable default reports an error while explicit supported selections remain available. Reading a project does not select a model or change project defaults. A confirmed choice records `jubian/video-selection` and injects an attributed context message before the next normal model step; it does not issue a model request or replace the system prompt. Dynamic context restores the latest choice after compaction or resume.

Fresh subagents with no saved choice record the parent's current video choice when they are created, using their own revision sequence. Conversation-seeded children retain the inherited selection without another event; an existing child choice is never replaced. Parent switches affect newly created children, while later child selections do not change the parent. A parent without a selection leaves the child on the normal configured-default path. These records and context injection require no catalogue read or paid request.

The selection service requires `sessionProjections` and awaits registration before publishing its readers. Host consumers read through `current(agent)` or `selectionFor(session)` without scanning history. It exposes `jubianVideoSelection`, folded from existing selection events. The composer reads saved choices through this projection without resuming the Agent or starting the legacy selection watch. A separate read-only `defaults` call returns `VideoModelDefault` (`modelId`, `platformId`, `resolution`) or `null` when no default is configured. The composer uses this initial display only after the projection confirms no saved choice; it never records an unverified catalogue identity. A recovery or catalogue error keeps the current model visible and adds a compact warning. Open the menu to retry or expand diagnostic details; successful reconnection clears the error.

Host consumers may use `registerContextReviewer` to append pure synchronous advice to the same logged context message as a committed selection. The returned disposer removes the reviewer. A reviewer error appends a retry warning without rejecting the model choice or issuing another model request. Muse's [shot-script review](../../drama/tool-shot-script/README.md#session-video-settings) uses this hook to compare the latest checked packages with a new duration ceiling; it does not modify the system prompt or platform cards.

Generation uses the conversation choice. `prepare_video` first synchronizes only its addressed existing card through a free `isGenerate=0` save and verifies the saved settings, prompt and materials. It preserves ratio and duration. A frozen preview for a different selection cannot start a new paid request. Original recorded submission keys remain available for reconciliation after a switch; submitted tasks retain their settings.

When the conversation already has a video model choice, `select_assets` reports `video_model_readback`. It compares the saved card's model, channel, catalogue ID and resolution with the conversation choice and reports the card's saved video specification ID if available. A difference appears even when the materials were already selected. Use `prepare_video` to check and synchronize the card before generation.

If a package exceeds a known model limit, the model uses `jubian_video_model duration_conflict` once for the affected batch. The user chooses between retaining the model and replanning complete packages, or selecting a model that supports the longest original package. No duration is silently shortened. Seedance 2.0 supports up to 15 seconds and Seedance 2.5 up to 30 seconds; these are ceilings rather than recommended package lengths. Other models retain an unknown limit until verified.

`imageAllowedStandardIds` admits exact live image catalogue row IDs. `imageAllowedRoutes` additionally admits exact model and platform pairs with a live per-image price and a supported 16:9 or 9:16 specification. Both apply to the image catalogue, Settings, and single and batch image submission. Muse adds Sunburst and Midjourney v8.2 on `DUO_YUAN_TAN_SUO`, Seedream 5.5 on `FANG_ZHOU`, and Qwen Image 3.0 and 3.0 Pro on `HH`. Select a new row under **Settings → 短剧 → 资产图生成通道**, or specify both `image_model_id` and `image_platform_id`. Existing requests keep their channel unless the caller or saved settings selects another. Excluded rows or unavailable aspect ratios fail preflight before a paid request, and recorded keys remain reconcilable. With both options omitted, tools retain the full catalogue.

When a character has multiple registered looks, a generic marker on a new card returns `costume_review_required` before saving. The result lists the candidate parent IDs. For the same ongoing scene, read the confirmed card and pass its `continuity_storyboard_id` with the matching parent IDs. A previously saved look on the current card is reused. Use the exact registered look in a marker for a scripted costume change. Independent packages continue while one shot awaits evidence.

### Minimal configuration

```yaml
- insert:
    - id: tool-jubian
      name: '@deepseek-ai/dsh-tool-jubian'
      # config is optional:
      # ledgerRoot: D:\somewhere\jubian-ledger   # default <DSH_HOME>/jubian/ledger
      # characterReferenceQaAuthorizationDataRoot: D:\outside-repository\character-reference-qa
      # characterReferenceQaAuthorizationDatabasePath: D:\outside-repository\character-reference-qa\authorization.sqlite
      # baseUrl: https://web.jubianai.net/prod-api
      # timeoutMs: 30000
      # workspaceSecrets: true                   # default true
      # imagePlatformId: KU_AI                   # which gpt-image-2 platform the paid image route buys from
      # imageStandardId: 66                      # or the catalogue row's own id, instead of the platform
      # imageActiveTimeoutMs: 180000             # default 180000
      # imageActivePollMs: 3000                  # default 3000
      # imageBatchConcurrency: 3                 # concurrent image requests, 1..8
      # imageBatchMaxItems: 12                   # batch size limit, 1..100
      # videoBatchConcurrency: 3                 # concurrent storyboard submissions, 1..8
      # videoBatchMaxItems: 100                  # video batch size limit, 1..100
      # nameSeparator: '｜'                      # default '｜'
      # seriesLabel: 全剧                        # default 全剧
      # assetIndexPath: _probe/asset-index.md    # default _probe/asset-index.md
```

| Field | Default | Meaning |
|---|---|---|
| `ledgerRoot` | `<DSH_HOME>/jubian/ledger` | Directory holding the write ledger; one NDJSON file per day |
| `characterReferenceQaAuthorizationDataRoot` | none; route disabled | Absolute, repository-external owner-private root trusted to contain the isolated QA authorization database and its SQLite sidecars; configure together with `characterReferenceQaAuthorizationDatabasePath` |
| `characterReferenceQaAuthorizationDatabasePath` | none; route disabled | Absolute SQLite path that must resolve strictly below `characterReferenceQaAuthorizationDataRoot`; configure both fields to enable the route, or omit both to disable it |
| `baseUrl` | the transport's own default origin | Origin override for every request |
| `timeoutMs` | the transport's own default | Per-call abort budget in milliseconds |
| `watchPollIntervalMs` | `15000` | Watch polling interval in milliseconds; integer within 1..60000 |
| `watchTimeoutMs` | `1800000` | Watch deadline in milliseconds; integer within 1..86400000 |
| `generationWatch` | `false` | Enable durable automatic observation for native video submissions in an owning Host Session |
| `generationWatchRoot` | `<DSH_HOME>/jubian/generation-watches` | Private directory for native submission checkpoints and pending notices |
| `claimPollIntervalMs` | `5000` | Pool claim polling interval in milliseconds; integer 1000..60000 |
| `claimMaxWindowMs` | `7200000` | Maximum authorized claim window in milliseconds |
| `claimMaxLeadMs` | `86400000` | Maximum lead time before a claim window starts, in milliseconds |
| `claimScanPageSize` | `300` | Rows per account pool scan request; integer 1..1000 |
| `claimScanPageLimit` | `50` | Pages per complete account pool scan; integer 1..100 |
| `claimMaxItems` | `100` | Maximum distinct screenplay IDs one job may attempt; integer 1..100 |
| `workspaceSecrets` | `true` | Whether the workspace pipeline secret file may stand in for a missing credential-store value |
| `imagePlatformId` | none | Which `platformId` of the `taskType=2` catalogue `image_generate` buys from, such as `KU_AI`; the fallback pin, used only while the short-drama settings section pins no row |
| `imageStandardId` | none | Which catalogue row (`standardId`, the row's own `id`) `image_generate` buys from; either this or `imagePlatformId` pins one row, under the same settings-page precedence |
| `imageActiveTimeoutMs` | `180000` | Maximum wait for a newly created asset's generated image; existing-asset replacement stays unverified pending exact-task readback |
| `imageActivePollMs` | `3000` | Delay between the readback polls above |
| `imageBatchConcurrency` | `3` | Maximum simultaneous image requests in one batch; integer 1..8 |
| `imageBatchMaxItems` | `12` | Maximum requests in one image batch; integer 1..100 |
| `imageReferencePageSize` | `1000` | Rows per adopted-character-image inventory page; integer 1..1000 |
| `imageReferencePageLimit` | `100` | Maximum pages per complete adopted-character-image inventory; integer 1..100 |
| `videoBatchConcurrency` | `3` | Maximum simultaneous storyboard PUTs after batch preflight; integer 1..8 |
| `videoBatchMaxItems` | `100` | Maximum distinct storyboard previews in one batch; integer 1..100 |
| `promptRiskReview` | none | Advisory exact-term review: required distinct nonempty `terms`, optional `contextChars` (default 24, range 0..200) and `maxMatches` (default 100, range 1..1000) |
| `nameSeparator` | `｜` | Separator between the segments of a name this row composes from an `episode` argument |
| `seriesLabel` | `全剧` | Episode token of an asset that serves the whole series; a caller passes exactly this value as `episode` |
| `assetIndexPath` | `_probe/asset-index.md` | Where `jubian_organize` writes its index, relative to the project directory |

A blank `nameSeparator` or `seriesLabel` fails the mount: a name composed with either could not be split back into its segments.

A newly created parent may omit `hsAssetStatus` while its generated material is already Active. Readback accepts exactly one Active HTTPS material belonging to that new parent; it does not confirm casting. A replacement of an existing parent stays unverified on submission even when that parent's old status is Active. The result carries `requested_parent_asset_id`; read `jubian_asset generated_image` for that exact asset and distinguish the newest task from old materials before claiming a new image.

When a generated-image row supplies a task status, only `succeeded` can establish a usable image. Pending or unknown status remains unconfirmed even when a URL is present; a failed task is reported without resubmitting. Older responses without task status retain their existing readback behavior.

`jubian_asset materials` preserves `materials.total` for existing callers. `total_source: provider` means the provider supplied the total; `page_count` means it supplied no total and that value counts only the returned page, not the full inventory. In the latter case the result also includes guidance stating this limitation.

Character regeneration with `parent_asset_id` and omitted `references` inherits that parent's unique adopted Active image from a complete current-project inventory. Explicit references, including `[]`, retain their meaning; new parents, scenes and props do not acquire a guessed face reference. `identity_reference` reports the source asset, material and URL, or explains that no identity reference was established. Batches resolve all references before any paid request and keep one inventory snapshot for their fresh writes. An ambiguous or incomplete inventory is not a usable reference. Reference inheritance neither confirms casting nor proves visual likeness.

The request hash still guards image replays. If the adopted image changes after the original request, an omitted-reference replay can report `CONTRACT_CHANGED` without repeating a paid request. Reconcile the original key and recorded source; do not switch keys to retry. A replay that matches reports an unknown original reference source rather than attributing the current picture to the historical request. New costume/state parents need explicit approved-face references from the agent's source record.

Native video preparation and fresh submission compare the card's saved image lists, including channel IDs, before normalization. `IMAGE_REFERENCE_CONFLICT` identifies inconsistent sources without selecting one or sending a paid request. Use the existing `select_assets` with the intended confirmed assets, verify that both saved lists agree, then prepare again. This is an identity-consistency check, not an aesthetic score or a new per-episode approval requirement.

When replacing an image that already uses channel IDs, `select_assets` writes the new image's verified `extAssetId` and `extGroupId` pair. If the live records supply no complete pair, it drops the previous image's pair and saves the replacement with ordinary image identity instead of stopping; only conflicting live IDs stop the selection. If generation was already attempted and its channel image is unconfirmed, reconcile the original submission key.

An account catalogue can list one model id once per platform at different prices; `image_generate` never picks one of those rows for you, so a catalogue with several `gpt-image-2` rows and no pinned row fails while the request body is compiled and lists every candidate with its `platformId`, `standardId`, unit price and unit.

A row is pinned in one of two places, and the settings page wins: **Settings → 短剧 → 资产图生成通道** stores the choice in the `drama` settings section and lists the live candidates with their prices, while these two config fields remain what a deployment without that page states. The pin is resolved as each paid call is made, so a page edit reaches the next call without a restart, and a page-pinned row is the whole selection — a config platform beside it is dropped rather than merged into a pin the person did not choose.

`jubian_video image_generate` may set `image_platform_id` for one call; it selects that platform's live catalogue row ahead of the saved or deployment pin. Muse's bundled deployment pins `KU_AI` when the user has not chosen a row. An authorized fallback can request `DUO_YUAN_TAN_SUO` explicitly. Check its live price and the previous paid task before switching: a timeout or unknown result is not a failed charge and must be reconciled before a new key or route is used.

Single and batch image requests reserve the per-image CNY amount from the same catalogue row used to build the request. The supported flat units are `张`, `条`, `元/张`, and `元/条`. A usage-based rate, an unsupported unit, or a missing price requires an existing operator-authorized per-request estimate. The tool refuses that item before submission if neither amount is available. A replay reports its original reservation and leaves the ledger unchanged. Reconcile suspected historical mispricing with provider receipts for the corresponding tasks.

`jubian_asset generated_image` returns `{image: {url, material_id}}` for a usable image. When several rows cannot be uniquely matched to an explicitly supplied `task_id`, it instead returns `image: null`, `requires_review: true`, and `unverified_candidates` with each row's available identity, status and URL (which may be null). The read does not select, bind or cast a candidate; an older Active/used material does not prove the newest generation. A separate `confirm_casting` call is not blocked by `requires_review`, so the caller must check identity before using it. When the endpoint supplies task state, `generation` preserves the original task/result IDs and distinguishes pending, succeeded, failed and unknown states. A failed task returns `image: null`, a classified `error_code` and any confirmed reference limit; provider messages are not copied into model input. KU_AI accepts at most five reference images. Single and batch generation validate this limit before paid writes; a batch validates every item before submitting any. Accepted writes remain charged in the ledger even when generation fails.

`image_generate` and `image_generate_batch` accept `image_aspect_ratio` as `16:9` (the default) or `9:16`. A batch uses top-level image model, platform, specification, resolution and aspect-ratio fields as defaults; each item may override them. An item that switches to a different model clears inherited platform and specification selections, and switching platforms clears an inherited specification; repeating the same selection retains it. The tool validates every item against the live catalogue before any paid request. `imageStandardId` still pins the priced model row; the matching `videoStandardId` selects the dimensions. Ordered `references` remain ordered in `materialList`. An unsupported ratio or missing specification fails before payment. Remote acceptance of 9:16 images still requires separate verification.

The generated [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-jubian) is the exhaustive source for every accepted field and its JSDoc. The row injects `tools` and `credentials`, registers the twelve core tools plus the ordinary-session project-private authorization tool, and mounts three Remote namespaces: `jubianToken` for account credentials, `jubianImage` for the account's `gpt-image-2` rows, and `jubianBudget` for the Settings page's live project ceiling and accounting. There is no per-tool enable flag and no separate page row.

### Credential

The row resolves the provider token through `ctx.credentials` on every call, so a value changed in the credential store is picked up by the next call without a restart.

| Item | Location |
|---|---|
| Reference name | `JUBIANAI_ADMIN_TOKEN`, declared by the transport package |
| Value store | `$DSH_HOME/.credentials.yaml`, read through the DSH `credentials` service |
| Environment override | `JUBIANAI_ADMIN_TOKEN` |

The credential provider resolves in this order, highest first, from [`credentials-local`](../../credentials/credentials-local/src/index.ts):

```text
inherited process environment (read-only, highest)
> $DSH_HOME/.credentials.yaml (provider-managed, writable)
> <launch directory>/.env
> $DSH_HOME/.env
```

The inherited process environment wins, so `JUBIANAI_ADMIN_TOKEN=… dsh` overrides the stored value and makes it read-only. When a changed token appears to have no effect, check that order first. The transport repairs the boundary damage a paste usually carries — leading or trailing whitespace, one `;`, one pair of quotes — and never rewrites the token itself; a value with interior whitespace fails locally and sends no request. Plaintext never enters a tool result.

When the credential store resolves to nothing, the row falls back — only then — to the pipeline's own secret file, `.agents/secrets/pipeline.env`, searched upward from the launch directory. The [shared workspace resolver](../jubian/README.md) uses a nonempty `JUBIANAI_ADMIN_TOKEN` before the legacy `JUBIANAI_TOKEN`. The file is read on every call, so an edit is picked up without a restart, and the value is never echoed. Set `workspaceSecrets: false` to make the credential store the only source.

`jubian_catalog` with `method: auth` uses the credential currently resolved by Muse for one free GET of the first own-project list row, then discards the project data. It does not mutate remote state, submit generation, write a spending ledger or retry. Success confirms access to that list, not project-specific permission or paid generation. Failures retain authentication, permission, rate-limit, network and response categories; missing, malformed and unreadable local credentials have distinct details. Update the token in Muse settings before checking again; signing in on the Jubian website does not update Muse automatically. The Settings configured state only confirms local presence, not remote acceptance.

### The token Settings page

The same credential has a page under **Settings → Jubian**. That page belongs to this package rather than to a generic configuration surface: the generic surface writes any reference a page names, while this one writes only `JUBIANAI_ADMIN_TOKEN`.

It reports whether a value is configured, which source supplies it, and whether this deployment can write it. A read-only source — the inherited process environment, for example — disables both buttons and says so. Save stores the pasted value through the Host credential service, Clear removes it, and neither answers with the value: the field is empty after a successful write, and the status line is the only evidence that a token is stored.

Both directions cross the browser/Host boundary through the generated `jubianToken` Remote namespace (`describe`, `set`, `unset`). `set` refuses an empty or whitespace-only value and names `unset` as the way to clear the reference, and a provider refusal is reported as `jubian-token/rejected` whose details carry only the reference.

### The image-route Remote namespace

The `jubianImage.routes()` read returns the permitted catalogue rows and their prices to **Settings → 短剧**. An unrestricted deployment still lists the default `gpt-image-2` model in Settings. A saved Settings choice pins the exact `standardId`, including when the row belongs to a different model. The same transport reads the catalogue during submission. Listing routes is free and keeps the token on the Host.

A catalogue it cannot read is reported as `jubian-image/catalogue-unreadable` carrying the transport's own message, and the page shows that message verbatim. Nothing is cached: every call reads the account, because a row's price and existence are account state rather than plugin state.

### The tools

`jubian_budget` and the `jubianBudget` Settings namespace share `<ledger>/authorization.json` and the paid-call accounting reader. Projects without a separate authorization inherit the live drama default, initially ¥4000; a separately authorized amount replaces that default. Chat updates require actual user budget text for the exact project or the Session's bound project, or a genuine answer to an `ask_user_question` explicitly naming that project's total budget. Assistant statements, unrelated answers, withdrawn approval and mismatched amounts cannot authorize an update. A read supplies the exact revision; updates preserve spend, reservations and estimates, and return actual saved data immediately without restarting. The [project bible skill](../../drama/skills/skills/tweet-drama-project-bible/SKILL.md) describes the missing-authorization question. The Settings writer treats the user's project-ceiling submission as authorization; this local workflow does not isolate files from a user with direct filesystem access.

The registered tools are the whole model-facing surface. This package publishes no system-prompt section, so every operational fact the model needs travels in a tool description or a schema description.

| Tool | Methods | Billing and effect |
|---|---|---|
| `jubian_budget` | `read`, `update`, `update_upscale_batch`, `refresh_upscale_batch` | Read production and upscale budgets, save a user-approved ceiling, or reconcile existing cloud orders without a paid submission |
| `jubian_catalog` | `auth`, `models`, `rate`, `script`, `episodes` | Read-only, no charge |
| `jubian_find` | `scope` (`mine`, `pool`), `mine` filters `production_type` / `share_target_type` | Read-only, no charge |
| `jubian_claim` | `inspect`, `claim` | Inspect is read-only; claim requires explicit user authorization, `canClaim=1`, and an idempotency key |
| `jubian_snatch` | `ids`, `new_claimable` | Bounded background claim job within an explicitly authorized UTC window |
| `jubian_asset` | `get`, `list`, `materials`, `generated_image` | Read-only, no charge |
| | `confirm_casting` | Changes provider state through a `GET`; needs `idempotency_key` |
| | `remove` | Deletes an inspected image parent irrecoverably; audio requires dedicated deletion methods |
| | `upload_reference` | Free and task-free; writes one object into the provider's bucket |
| | `upload_character_reference` | Isolated QA only; Host-reads one exact Catalog image and performs its one managed upload without returning a path, object key or URL |
| | `upload_audio` | Free and task-free; measures a local PCM WAV reference of at most 15 seconds, then uploads one object |
| | `register`, `audio_list`, `audio_get` | Registers uploaded media with an explicit category; audio category is 4, with project-scoped reads |
| | `audio_delete_preview`, `audio_delete_apply` | Inspects authorized audio and references, then deletes once with verified readback |
| | `create_folder`, `move`, `rename` | Reorganize the console's asset library; each needs `idempotency_key` |
| `jubian_organize` | `index` | Read-only and free; writes one local index file |
| `jubian_model` | `preview`, `apply` | Preview is read-only remotely; apply saves approved existing storyboard settings with `isGenerate=0` |
| `jubian_storyboard` | `list`, `get`, `create`, `save` | List/get are read-only; create/save are free writes that force `isGenerate=0`, including caller-supplied create bodies |
| | `edit_preview`, `edit_batch_preview`, `edit_apply` | Inspect and save existing cards in place, retaining IDs; no generation |
| | `audio_preview`, `audio_apply` | Replaces the final audio list on one original card, retaining images and generation settings |
| | `delete_preview`, `delete_apply` | Inspect exact authorized targets then delete once; pre-execute inspection hook, stale refusal and readback |
| | `select_assets` | Free and forced to `isGenerate=0`; needs `idempotency_key` |
| | `prepare_video` | Free; may synchronize the conversation model with `isGenerate=0`, then writes a local preview |
| | `generate` | Compatibility alias: new calls prepare free without a preview, submit paid with one; recorded legacy keys only read the ledger |
| | `submit_video`, `erase_subtitle` | Billable and irreversible; need `idempotency_key` |
| | `submit_video_batch` | Billable per storyboard; each `video_previews` item needs its own fingerprint key |
| `jubian_video` | `task`, `tasks`, `subtasks` | Read-only, no charge |
| | `image_generate`, `upscale` | Billable and irreversible; need `idempotency_key` |
| | `image_generate_batch` | Billable and irreversible for every item; each item needs its own `idempotency_key` |
| | `retry` | Changes provider task state; needs `idempotency_key` |
| `jubian_media` | `download` | Free and credential-free; writes one local file |
| `jubian_watch` | `task_id`, `stage` | Read-only background observation; returns a process-local job ID |

- `jubian_catalog` reads the account model catalogue for a task type (`task_type` 1 video, 2 image, 10 subtitle erasure), one pricing standard by `standard_id`, a screenplay identity by `script_id`, and its paged episodes.
- `jubian_find` locates a screenplay in the caller's canvas projects (`mine`, `GET /aigc/script/list`) or the claimable pool (`pool`, `GET /script/center/pool/list`). It normalizes whitespace and case, then matches a `name` substring against both script and manuscript names without pinyin, aliases or fuzzy matching. Omitting `name` lists only the requested starting page. Named searches continue from `page_num` until they cover `total`, encounter an empty page or reach `scan_page_limit`; `page_size` limits each request. `complete: false` means the scan has not covered the total; `truncated: true` independently means matching output rows were capped. `scanned_pages` and `returned` report requests and returned matches. `status` is a provider-defined string accepted only for `pool`; `production_type` and `share_target_type` are provider-defined integers accepted only for `mine`, forwarded as `productionType` and `shareTargetType` with no defaults. The pair `0` and `1` selects comic-drama projects. A filter used with the wrong scope is rejected. The read is free, changes no remote state, needs no idempotency key, writes no ledger and performs neither budget checks nor retries. An unrecognized response raises `CONTRACT_CHANGED` instead of becoming an empty result.
- `jubian_character_reference_authorize` is available in ordinary Muse sessions. It rechecks the exact current project, character and pending image, then asks the signed-in user to attest that they personally commissioned/generated and uploaded it and can use it for one project-private derivative. It grants neither public approval nor a paid request.
- `jubian_asset` reads one asset, a paged project asset list, the confirmed casting materials, or the generated image URL of an asset. `confirm_casting` takes the generated material id — not the parent asset and not a task id — and adopts that material for this production. `remove` issues `DELETE /aigc/asset/removeAsset/{assetId}?scriptId=<id>&isParent=1`: the parent asset and its media versions are removed, the shot matches that referenced it are not rebuilt, and already generated video is not regenerated. Cancelling a casting decision is a different operation; `remove` is not it. `upload_reference` takes a local `image_path`, verifies both edges are multiples of 16 (the rule the provider's own image pipeline needs), uploads to the destination the live frontend bundle configures, and returns the `materialUrl`/`materialType`/`sortOrder` item an asset request or `image_generate` `references` list needs. It charges nothing and creates no task, but it does write an object into the provider's bucket. The three library writes are described under "Organizing the asset library".
- `jubian_organize` builds one read-only view of a project: which episode uses which character, scene and prop, with each asset's remote identifiers and status; the naming audit; the category audit; and the folder tree of each personal-library category. It changes nothing remote and writes one local index file. It is described under "The organization index".
- `jubian_storyboard` lists project storyboard identities without requiring model settings or local project files, reads one storyboard, creates one from a complete request body the caller supplies, saves without generating, submits generation, or erases burned-in subtitles. `generate` uses the storyboard-native preview and submission flow described below; it is not a separate direct-generation path. `erase_subtitle` needs the task id, the video frame size and an explicit `model_id`: `quzimuToB` (regional — the erase rectangle defaults to the provider's own proportion of the frame, so `subtitle_box` is optional and normally omitted) or `ark-erase-video-subtitle-pro` (automatic, rejects `subtitle_box`). It has no default model, so a caller that omits `model_id` is told which argument is missing instead of having a model chosen for it. The project, episode and source identities are read from the task and its child results, so `script_id` is not required. The three storyboard-native methods are described in the section below, "The storyboard-native video channel".

Muse exposes the free `jubian_confirm_missing_voice` action for already authorized video previews if the same Session has confirmed a legacy gateway incompatibility and the original voice cannot be registered. Users may keep waiting or allow only the listed previews to be generated without the listed missing references. The decision expires when the operator input, registration evidence, or preview changes. The video tool checks the same payment scope, provider state, and budget at submission. Other shots can continue independently.

`delete_preview` requires exact `storyboard_ids`, the user's `authorization_basis` and a concrete `delete_reason`. It reads card contents and associated tasks, then freezes a project-bound preview. The pre-execute Hook requires the agent to inspect these targets and supply every `checked_storyboard_id` before `delete_apply`. Apply refuses any changed card or task, active generation, and linked generated media unless the preview explicitly includes its authorized removal. The provider's `DELETE /aigc/storyboard/{id}` endpoint is confirmed by its public storyboard page (`chunk-7652bf40.2c84d891.js`, module `917c`, September 30, 2026). Each write is logged as `storyboard_remove`; a lost or unreadable response triggers readback. The batch continues only when the original unknown claim remains valid and that exact card is confirmed absent; every remaining target is inspected again before deletion. Unverified state, a changed target or an unreadable claim stops further deletions. Replaying the same plan performs reads only; unattempted targets require a fresh inspection. Each result separates the saved provider response (`response_status`) from current deletion confirmation (`verified_readback`); replay validates the per-card ledger method, project and request hash. The linked-task read must cover its complete reported total; partial pages cannot authorize deletion. Apply accepts only the canonical prepared file for the fingerprint in this project and rejects symlinks before reading it. Remote removal is irreversible.

Generation histories retain a single returned record as a list. An empty or unparseable history response does not establish that no tasks exist: deletion inspection reads the complete project task inventory and candidate details, then requires an unchanged second inventory. Candidates without an explicit parent storyboard ID also require complete, unchanged independent child inventories with verified child, parent-task, project and storyboard identities. Complete batch children may name several cards; all children of an associated task remain in its frozen evidence. A terminal parent does not override an active or unknown child state. Explicit image-generation tasks are excluded; missing ownership, incomplete pages, changing totals or snapshots, and scan limits refuse the preview with the card and verification failure. `storyboardDeleteTaskPageSize` (default 100) and `storyboardDeleteTaskPageLimit` (default 20) are integers within 1–100 and bound each project or child inventory read. Child inventory queries use a read-only POST; this fallback never submits or deletes anything.

`create_batch` accepts one project `script_id` and a `storyboards` array of independently keyed `body` or `body_path` entries. It reads and checks every entry before any POST, then creates with `isGenerate=0` using `storyboardBatchConcurrency` (default 4, range 1–8); `storyboardBatchMaxItems` defaults to 1000, range 1–1000. Each result retains its index, name, key and ledger outcome. A partial or ambiguous result requires reconciliation with the original keys; successful entries are not recreated. Read back each created storyboard before selecting materials and preparing the whole video batch.

Before making a ledger entry or sending a request, `create` and `create_batch` check the target against the `project_config.json` in the supplied `project_dir` or the effective Session directory when it contains that file. Each body must match any supplied `script_id`. A mismatch refuses every write in the operation. Remote-only callers may supply the project ID directly in a Session without a local binding.

When writing screenplay or video-package prompts, plan packages from narrative, dialogue, performance and pacing before mapping them to the current episode's existing video cards. List and read those cards and fill them in place; their count does not determine the package count. Leave surplus empty cards unused. A new local package does not require a new remote card. Use `edit_preview` for one existing `storyboard_id`, or `edit_batch_preview` with `edits` entries containing explicit IDs and `changes`; both require the bound `script_id` and `project_dir`. Changes accept prompt, saved model settings, `name`, `episode_id` and `sort_order`. Prompt is saved inside `modelConfig`; preview and apply add missing legacy configuration in the same request field order. An explicit episode repair must name an ID in this project's live episode catalogue. Both preview methods return a short reminder in `next` to check the edit against the fixed checklist in the system prompt. The Agent checks before calling `edit_apply` with the returned `preview_path` and `idempotency_key=fingerprint`; the reminder adds no reviewer approval, token or tool step. The edit rejects stale cards, preserves identity, ordered materials and other provider fields, and sends only free `isGenerate=0` PUTs under the creation batch limits. Readback confirms the saved values and preserved materials. Changed prompt markers return `needs_reselect`: the approved text is saved and the materials are retained. An account-local ledger record blocks preparation and new submissions until `select_assets` verifies the mapping, including a renamed marker with the same key. This record applies to this ledger, not another device. An unknown result is reconciled with the original preview and key; replay sends nothing. Edit apply validates the canonical prepared path and rejects symlinks before reading the preview. Create cards only when the existing cards are insufficient or the user explicitly requests new cards.

The saved prompt is `modelConfig.prompt`, not a top-level `prompt`. Each shot uses `@[name](material_key)` inline where an existing character, scene, prop or audio asset participates in the image, action or sound, stating its purpose. Later shots repeat the reference when mentioning the asset again; a header list does not replace inline references. Keep markers outside original dialogue. Query actual names and keys and match them to the selected materials; references in another package do not carry over. Select images once in first-key-appearance order, without duplicating bindings for repeated references; audio uses its dedicated tools. Do not add unused assets or create assets to complete references. `get.material_keys` reports already bound material rows; an empty value on a new storyboard does not establish that its prompt is absent.

`jubian_storyboard list` takes `script_id` and optional `page_num`/`page_size`; it returns `storyboards.rows`, `total` (null when unavailable), and the requested page. Empty projects return an empty list. An unbound episode is exposed as `episode_id: null`; rows from another project are rejected. Continue through the reported total, or until an empty page when no total is available. Use `get` for details. Model `preview` requires saved settings or explicit `changes`; missing fields and missing episode bindings name the affected storyboard. It is not a discovery method.

For `create`, use `scriptId`, the actual `episodeId` from `jubian_catalog episodes`, display `episodeCount`, `scriptName`, `storyboardName`, zero-based `sortOrder`, and `isGenerate: 0`. Encode `modelConfig` as JSON containing the complete package prompt and current catalog selectors (`modelId`, `platformId`, `standardId`, `genType`, `modelGenerationTypeId`, `videoStandardId`, `ratio`, `resolution`, `genNum`) plus its integer-second `duration`, including the ending hold. Do not copy an existing record ID, account fields, or task list. Creation requires `storyboardMaterialList` and `modelConfig.materialList` to be absent, null, or empty arrays; JSON-encoded values are checked too. Nonempty or malformed bindings are refused before any POST, including a later item in a batch. After creation, read the returned ID and bind official project images through `select_assets`; bind audio through `audio_preview`/`audio_apply` before preparing video. Each body can be frozen under the project `video_tasks/` and supplied through `body_path`.
- `jubian_video` reads one task (including its observed cost), a project's paged video tasks, or a task's sub-results, which carry the finished `video_url`, the subtitle pixel box, the stage history, the resolution of each result and the `needs_upscale` verdict. `subtasks` carries its query in a `POST` body and still only reads. `image_generate` builds a billable asset image: `asset_name`, the asset's category, `prompt` and optional ordered `references` are required, and a supplied `parent_asset_id` regenerates that asset through `PUT` instead of creating a new one through `POST`. The write is asynchronous: for a new parent it verifies a generated material before returning `material_id` and `image_url`; for an existing parent it stays unverified until the exact new task and material are read back, never treating the old Active image as new; see "The paid image route" below. `upscale` submits one billable conversion using the live model, specification and price and takes `task_id` plus `idempotency_key`; every other identity is read from the parent task and its first child result. `retry` re-executes one terminal, uncharged failure; it reads the parent task and its children first and refuses to send anything unless the parent is terminally failed, no child holds a file or an active/succeeded state, and the task carries no real cost.
- `jubian_media` downloads one provider medium and returns its path, detected media type, byte count and SHA-256. When `output_path` has a missing or conflicting extension, it uses the decoded format. Use the returned `path`. With `resume: true`, it reuses a local file only when the receipt matches the exact URL and kind and the saved file matches its byte count and SHA-256. Otherwise it preserves existing candidates and downloads to an unused path. Both resumable outcomes return `download_receipt_path` and `source_sha256`. The latter is the SHA-256 of the full source URL as 64 hexadecimal characters. The receipt stores that digest and the saved file identity.

The free `prepare_video` result directs the Agent to the latest user request: preview-only requests end with displaying the result, even after earlier production authorization. Only a current request covering authorized generation proceeds through the fixed system-prompt checklist to `submit_video` or `submit_video_batch` with the original fingerprint. Preparation creates no generation task or charge; a budget or preview fingerprint is not submission authorization. The reminder adds no approval token or extra tool step. Existing validation, budget and idempotency checks still apply.

A legacy prompt-format or material-order match returns one known `original_idempotency_key` for read-only reconciliation. Its `outcome` describes that old key; the new exact-format request was not sent and the result does not establish that it generated a video. Missing old previews or remote tasks do not permit a new charge. Multiple recorded variants remain unresolved evidence, rather than a unique task claim.

### Account pool claims

`jubian_claim.inspect` reads one ID's account-specific `can_claim` without writing. The tool schemas validate claim methods and watcher scopes before account lookup. `jubian_claim.claim` requires an explicit user authorization statement, the same screenplay ID and caller-supplied `idempotency_key`; it reads `viewRole`, scans the complete pool and sends one POST only while that ID carries `canClaim=1`. A leader uses `/script/center/pool/claim/{id}`, a member uses `/script/center/pool/memberClaim/{id}`, and an unknown role is refused. The ledger records a bodyless claim attempt before submission. A timeout or unclear receipt is read back against the authenticated claimant ID; no second key for that screenplay sends another request from this ledger.

`jubian_snatch` starts a process-local job for an explicit UTC start/end window. `scope=ids` requires an authorized ID list; `scope=new_claimable` takes a complete pool baseline on start and considers only newly seen `canClaim=1` rows. It derives each claim key from the caller's `idempotency_prefix` and the ID, stops at the configured window or item limit, and reports individual results through `job_output`. These tools never infer authorization from a list result. The bundled [jubian-snatch skill](../../../packages/drama/skills/skills/jubian-snatch/SKILL.md) requires the agent to check the user's original instruction before any claim; a supplied summary is recorded in the tool call but is not independent proof of consent. Host restart ends the job without resuming it.

### Background operation watching

Generation notices retain their text, source metadata and message identity when the producer is absent. The archived DS Bot is not activated by this plugin. Records carrying an old group assignment require review; source metadata cannot route a notification to another recipient.

With `generationWatch` enabled, native `submit_video`, `submit_video_batch`, and the native phase of `generate` register the original preview keys before dispatch. A trusted tool-body result records the original Session, configured model and reasoning effort, working directory, and versioned Workspace membership. The tool returns `generation_watch_id`. The Host observes existing provider tasks and reconciles missing receipts with their original keys. New video PUTs share the ledger writer lock and record a durable send fence before dispatch. Only a completed initial dispatch with trusted no-send evidence permits an explicitly corrected same-key successor; the old receipt remains unchanged. Unknown outcomes never authorize resubmission.

In interactive sessions, after all packs reach a verified terminal result or the observation deadline, automatic continuation resolves the original ordinary Session and requires its captured model, directory and unarchived Workspace membership. Desktop provides exclusive successor Workspace storage; the original JSON and all existing Session and Workspace IDs are preserved. Missing historical binding, replaced membership, another live owner or changed model leaves the notice pending for review. It does not create a replacement Session or change a later user model selection. A scoped lease guards the actual model request and tool execution and cancels continuation if its owner is revoked. Submissions and background notices for the same live Session and identical binding share the execution guards. Each operation has independent cancellation; revoking an owner cancels every operation using that binding.

The original notice ID and durable inbox claim distinguish queued, claimed and completed input across restart. An input not yet admitted to a model request can resume after its original binding is reverified; an uncertain admitted request is retained without automatic replay. User cancellation and failed continuation require review. Producer unload parks only its own queued automatic input before releasing its guards; reload must reverify the original binding before restoring it. Provider completion establishes task and child-result identity, not visual, spoken-content or delivery acceptance. Continue local download, review and assembly only with the retained original keys.

An unattended worker uses the storyboard's saved model and billing channel. For a new paid request, the native executor verifies the frozen preview and key against the current provider board, model catalogue and budget. An existing intent can still be queried by its original key when the selection service is unavailable. A delegated worker with a verified parent workspace can submit without registering a new watch. On uncertain ownership, the result distinguishes original receipts from packages still pending. Temporary errors reading project state get one retry before holding new charges. The Host saves a dispatch-only checkpoint for a delegated paid send. If the primary payment journal disappears, the original video reservation still counts toward the budget. The Host queries the original key and can dispatch independent new items from the same approved batch with the remaining budget. A legacy send checkpoint without its original reservation only yields provider candidates. Free work continues while that project's missing charge is reconciled. Separate calls still count its outstanding exposure. A verified restoration releases the project for fresh submissions under its original budget. Other project budgets remain available.

When resuming an attested notice, the same workspace owner can use the session's current model and project directory if the original previews are still in scope. An interrupted delivery can issue one new read-only continuation notice per Host startup, preserving all earlier receipts. Missing provider episode or channel metadata and rotating audio signatures can produce warnings when independent identity evidence agrees. Explicit asset, URL, lifecycle or ownership contradictions remain actionable.

Ownership proof requires absolute project and preview paths and an available original ordinary Session; a subagent Session cannot supply its model. Delivery rechecks ownership after resolving the Agent and after reverifying a pending binding. Reconstructing the notice projection rejects inconsistent stored claim, settlement and inbox-splice records before continuation. Native notices without an acquired execution binding remain queued and cannot reach a model request.

Call `jubian_watch({ task_id, stage })` after submission returns the accepted **operation** task ID; do not substitute the source video task ID. `task_id` must be a positive safe integer and `stage` is `generate`, `upscale`, or `erase_subtitle`. Admission immediately returns `{ job_id, task_id, stage, status: "running" }`. Missing `jobs` fails this tool only; admission also requires an attached job controller. The watcher reads only that task and its paginated child results, without ledger writes or paid retries.

Completion requires a succeeded operation of the requested type and a complete, uniquely identified child list owned by that operation. Every child must succeed and identify an output of the requested stage; an owned generation's original file needs no downstream-stage marker. Missing IDs, unknown stages, incomplete totals, old source success, and historical upscale flags cannot establish completion. These observations remain unverified until the configured deadline fails the job. Provider failure and read failure also fail the job; none authorize another paid submission.

The existing [job tools](../../jobs/tool-jobs/README.md) deliver a completion notice by waking an idle Agent or injecting into a busy Agent. Their `maxConsecutiveWakes` policy (default 3) still applies; the watcher does not bypass it. Collect the result with `job_output`; `job_kill` aborts polling and its in-flight read, not the provider operation. Watches and job IDs belong to the current process and do not survive a restart. The returned outputs require frame/audio review and delivery-resolution checks; provider success and subtitle-stage evidence are not visual QA.

### The naming convention

The provider exposes no group, tag or episode field on an asset, so the two things a caller controls about how the console presents an asset are its name and, since this package gained the library writes, its folder. This row composes both.

```text
EP05｜道具｜红包
全剧｜角色｜陆沉舟
EP05-P3-sb12-去字幕
```

The first two are asset names; the third is a processing task's, sorted by episode and then by package. The composition is opt-in per call: a caller that passes `episode` gets it, and a caller that does not gets its own `asset_name` and `task_name` byte for byte, so every call written before this feature means exactly what it always meant.

| Argument | Where | Effect |
|---|---|---|
| `episode` | `image_generate`, `image_generate_batch`, `erase_subtitle`, `upscale`, `rename` | `5` and `05` both normalize to `EP05`; the configured `seriesLabel` marks a series-wide asset |
| `asset_category` | `image_generate`, `image_generate_batch`, `rename` | `角色`, `场景` or `道具`; supplies the name's middle segment and the provider's `assetType` |
| `package_number` | `erase_subtitle`, `upscale` | `EP05-P3-` in front of the stage's own task name |

`asset_category` is the root-cause fix for a real defect: the earlier schema offered only `asset_type` with evidence for `1`, so a pipeline that created a scene or a prop sent `1` and the console filed it under 角色. Scenes are `2` and props are `3`, the same numbers the library folders use. `image_generate` still accepts `asset_type` for callers that predate the category, and the two must agree — an asset whose name says 场景 and whose type says 角色 fails before any request.

### Organizing the asset library

Three writes reorganize what a person sees in the console. Each takes a caller-supplied `idempotency_key`, and each reads before it writes where the provider's single refusal code could not tell two failures apart.

| Method | Endpoint | Arguments | What it does |
|---|---|---|---|
| `create_folder` | `POST /aigc/assetFolder/add` | `folder_name`, `asset_scope_type`, `root_category_type`, optional `parent_id` | Creates a folder in one category library, then reads the tree back to report its `folder_id` |
| `move` | `PUT /aigc/material/move` | `material_ids`, `target_folder_id`, `asset_scope_type`, `root_category_type` | Moves material rows into a folder, or back to a library root |
| `rename` | `PUT /aigc/material/reName` | `material_id`, `asset_name`, optional `episode`/`asset_category` | Changes an asset's display name; with an episode it composes the conventional one |

`asset_scope_type` is `1` for the team library and `2` for the personal one, and `root_category_type` is `1`/`2`/`3` for 角色/场景/道具 — the same numbers as `assetType`. A folder is created under `parent_id`, or directly under the library root when none is given; the root's own identifier is the category number, which is what the console passes. Moving back out of every folder means naming that same number as `target_folder_id`.

Two refusals are decided locally, before anything is sent: a sibling folder that already carries the name reports `folder_exists` with that folder's id, and a `target_folder_id` the library does not hold reports `target_folder_missing`. The provider's own refusal of a rename or a move arrives as one of the stable failure codes below, because the transport deliberately never echoes provider text into a result.

None of the three touches an image, an id or a category. A rename changes what a person reads; it does not move an asset between the console's role, scene and prop tabs — only regenerating under the right `assetType` does that.

### The organization index

`jubian_organize` `index` answers "what does this project actually hold, per episode" without changing anything. It reads the project's paged asset list, its used subject materials, its video tasks and the folder tree of each category, and joins them with the project's own `assets_manifest.json`.

```text
GET /aigc/asset/list?scriptId=
GET /aigc/material/list?scriptId=&isUsed=1
GET /admin/aigc/video/task/list?scriptId=&taskType=1
GET /aigc/assetFolder/tree?assetScopeType=2&rootCategoryType=1|2|3
<project_dir>/assets_manifest.json
```

The asset list is paged to the end; the manifest is the episode map. A manifest row's `type` may be spelled as the convention's word in either language (`character`/`角色`, `scene`/`场景`, `prop`/`道具`) or as the provider's own category number (`1`, `2`, `3`), because both name the same three categories. A row this cannot read fails the whole call with the entry and the field named: `<path> 的第 3 条资产（酒店大堂）的 type="unknown" 不是 character/角色、scene/场景、prop/道具，或类别号 1/2/3`, or, when the field is genuinely absent, the row's own key names. The document-level failures name the structure actually read as well, so a manifest whose assets live under an unexpected key reports that key instead of claiming an asset is missing a name.

The result carries four things. The same content atomically replaces `<project_dir>/<assetIndexPath>` with owner-only permissions where supported:

- `episodes` — one entry per episode, each with `categories` (角色/场景/道具) listing the assets that episode uses, their `asset_id`, `material_id`, manifest status, remote name and remote status, plus the video tasks whose name carries that episode token.
- `series` — the assets the manifest declares with no episode number, which are the cross-episode masters. An `episodes` entry of `all`, `*` or the configured `seriesLabel` declares the same thing — the asset serves every episode rather than one — so it lands here instead of failing the read.
- `naming_violations` — every remote asset and material name that does not read as `EP{nn}｜{类别}｜{名称}` or `全剧｜{类别}｜{名称}`, with the reason. It reports; it never renames.
- `category_mismatches` — every asset whose provider `assetType` disagrees with the category its manifest row declares or its own name declares (a name segment of 场景/道具, a `scene_`/`prop_` prefix, or a 日/夜 scene slug). This is the list the 77 scenes and 21 props created under `assetType` 1 appear in.

Nothing here is automatic. A caller that wants to act on either list uses `rename`, `create_folder` and `move` — after asking the user, because these are names and positions a person is already reading.

### Scoped model settings

Use `jubian_model preview` with `project_dir`, its bound `script_id`, an explicit `scope`, and a nonempty `changes` object. `storyboards` takes exact remote `storyboard_ids`; `episodes` takes remote `episode_ids`, not displayed episode numbers; `project` means all existing storyboards, never future defaults. Changes retain unspecified intent and resolve fresh selectors from the live catalogue. Changing `modelId` without `platformId` requires one unambiguous compatible platform, rather than retaining the old platform. Preview returns every before/after setting and writes `<project_dir>/video_tasks/<fingerprint>.model-settings.prepared.json` without any remote write.

After the user approves the scope and settings, call `apply` with the same project binding, `preview_path`, and `idempotency_key` equal to `fingerprint`. It rejects edited plans, changed membership, stale targets or changed catalogue selectors before the first write, then rereads each target immediately before its `PUT`. Every body comes from that live target, changes only model settings, and forces `isGenerate=0`. Readback checks settings, prompt, asset identity/order and nonmodel values. Errors stop the remaining targets and return per-item outcomes; replay only reconciles attempted targets and never resends or resumes the plan. If the provider accepts a write but its local outcome cannot be recorded, that target remains `unknown`, remaining targets stop, and replay retains the original key without another write. Produced media and future project defaults remain unchanged.

Project and episode previews report malformed cards in `excluded_invalid` and plan only valid members. An orphan with no usable `episodeId` does not block unrelated episodes. Exact `storyboards` scope still reports that card's error; repair its explicit episode binding or duration with `edit_preview` and preview the intended model scope again. Displayed `episodeCount` is never inferred as a remote episode ID.

### The storyboard-native video channel

A manually blocked episode `video_tasks` record in the frozen preview's project `pipeline_state.json` pauses new video charges. A bound hold records the Jubian project `script_id` and `provider_episode_id` in stage metadata. The Host checks the matching episode before enrolling a new watch and checks again before reserving charges. If the saved state is unreadable or a matching hold lacks a verified episode ID, new submission waits for review. Free preparation, reconciliation of recorded keys and media downloads remain available. Upstream invalidation preserves the manual hold for the operator to clear.

When `promptRiskReview` is configured, `edit_preview`, `edit_batch_preview` and `prepare_video` return `prompt_risk_review` alongside the normal successful result. It scans the complete proposed or saved prompt, including negative lists, notes and quoted text. Each finding contains `storyboard_id`, `card_name`, `term`, a UTF-16 `offset` and Unicode-safe `context`. `total_matches` includes undisplayed findings; `truncated` reports when the shared `maxMatches` limit cuts the details. The report never changes a prompt, fingerprint, save permission or submission permission. A literal match does not establish a content violation or verify original dialogue; the Agent must compare the source, preserve original lines on first submission, and minimally change a word only after a confirmed related generation failure. Corrections require a new edit preview, verified saved readback and new video preparation. An empty finding list does not establish complete compliance. Muse supplies its term list in the Desktop Host configuration; other deployments have no implicit list.

Selection and preparation ignore rows explicitly marked `isUsed=0` as unused history. Pending, unknown or multiple used rows remain ambiguous; identity, project and URL verification still applies.

When a saved image has no valid numeric `materialAssetId`, `prepare_video` reads the active subject inventory and requires one row matching its official subject ID, image URL and project before reading that row's numeric parent asset. Missing or ambiguous mappings stop before preview or paid submission; local `asset-...` IDs are never used as numeric parent paths. Read failures name the preparation stage and available numeric remote code without exposing provider message text. Local preview validation also retains the specific violated constraint so the caller can correct its input.

Subject and video-task inventories accept a bare single-record array as one record, and the video catalogue accepts the same form. Existing identity, pagination and generation safety checks still apply.

Image `register` (`asset_type=1|2|3`) saves the complete pre-send inventory and original request hash in private, versioned receipts under `<ledgerRoot>/asset-registration-receipts/`. It confirms only a unique new asset matching the project, category, name and uploaded URL; missing parent fields require matching project inventory or material evidence. `created_asset_id` survives same-key recovery, while `new_asset_ids` is empty on replay. `verified_readback` verifies registration, not adoption as a production reference. Ambiguous, missing or changed assets remain unconfirmed and never authorize another POST. Keep the receipt directory with its ledger; legacy keys without receipts return `receipt_missing`. `assetRegistrationPageSize` (default 1000, range 1–1000) and `assetRegistrationPageLimit` (default 100, range 1–100) bound complete scans; incomplete scans refuse identity claims.

Register uploaded voices with `jubian_asset register asset_type=4`. `audio_list` and `audio_get` read project audio identities and URLs without guessing duration. Registration matches project, name and URL across complete inventories; ambiguous results cannot supply a guessed ID. Same-key reconciliation never registers again. `jubian_storyboard audio_preview` accepts the original card ID, project binding, complete prompt and final ordered `audio_references`; `[]` removes all audio. Optional `audio_asset_id` verifies project/category/URL without inventing provider material IDs. `audio_apply` requires the same original ID, reviewed fingerprint and key; it sends one `isGenerate=0` PUT, preserves images, model, duration and episode, then checks actual readback. A missing `materialName` or `audioDuration` in a storyboard audio row is accepted only when the unique same-key, same-URL audio row in `modelConfig.materialList` retains the exact requested value; contradictory values, missing evidence in both lists and image changes remain mismatches. Final production-plan publication applies the same audio readback rule. Unknown writes only reconcile under the original key. Refresh `prepare_video` after changes.

New audio references require a nonblank `fileName` or `materialName`. Preview preserves an explicit nonblank `fileName`; otherwise it copies `materialName` into `fileName` before freezing the request. The relation rows persist `fileName`; model configuration also retains the supplied `materialName`. Equal display names never merge different keys, URLs or group positions. Audio prompt labels must be nonblank and consistent for each repeated key. Report binding completion only when `status=applied` and `verified_readback=true`; `readback_mismatch` and `unknown` require original-key reconciliation without another PUT. An already-claimed legacy preview is checked against its original snapshot, without repairing missing names or changing its key. An incompatible unclaimed old preview requires a fresh reviewed preview; existing prepared files remain unchanged. Binding verification does not establish how the generated character sounds.

If a saved prompt contains an audio marker missing from the selected materials, keep its name and key and provide the matching verified project audio asset ID. An audio row in the existing model configuration also identifies a stale audio marker that may be cleared. Any key still selected as an image remains an image.

Character-aware references also supply `character_id` and, for phased voices, `voice_period_id`. Their exact asset ID and URL must match the current project character and life period; a child voice cannot substitute for an adult voice, and costume changes preserve the voice period. Deleted assets cannot be bound; phased references also require explicit active provider evidence (`delFlag=0` without a conflicting deletion field). Explicitly ambiguous deletion fields prevent saving any asset-backed audio reference; absent activity evidence also blocks phased references. Independent work may continue. A frozen preview records the selected profile and revalidates it before a new save. Production-plan publication forwards shared character and period IDs into the same verifier; it does not adopt or approve a voice. Local identity fields never reach provider material rows. References with `audio_asset_id` that resolve to a shared slot, and references matching an adopted phased profile, require explicit local identity fields; omitting fields cannot select legacy checking. Missing project-bible adoption reports a local configuration error with the required correction. Unphased legacy references and unrelated URL-only audio retain their compatibility but do not verify speaker identity. A URL without an asset ID or locally adopted profile cannot establish a remote shared identity.

Shared voice registration supplies both `character_id` and `voice_period_id`. New registrations send the display name to Jubian. The account service binds its name and uploaded URL fingerprint to the project, character and period. An existing short-named recording can be adopted only after its exact name, URL, project and asset detail match. Legacy tagged names remain readable. Complete inventories reuse existing candidates before creating anything. A new shared-slot POST requires the Host-only Muse account coordinator: acquire the slot, persist the start, then submit once under the original ledger key. Busy, unavailable or already submitted states do not send another POST. Completion verifies the actual audio asset before publishing it for collaborators; the client independently reads that asset again. `coordination_state` and `exclusive_registration` describe this coordination, while `atomic_registration=false` retains the provider limitation. Old clients and the provider UI do not participate, so duplicates remain reportable and are never deleted automatically. Submitted claims never expire into a new creation. If a completion response is lost, read the original coordination operation once and confirm its audio asset again before reporting it ready. Resolve any remaining uncertainty with the same key. Acoustic adoption still requires the actual speaker/period check. Use [shared usage queries](../../drama/tool-drama-assets/README.md#shared-project-uses) to locate current bindings before migration or cleanup.

An intentionally deleted, previously ready voice can receive a separately authorized replacement. The [gateway](../../../services/muse-accounts/README.md#shared-voice-registration) must retire the original operation and return `replaces_asset_id` matching a deleted same-slot asset in the complete local inventory before the new operation can POST. Missing, contradictory or untracked deletion evidence remains pending. Replacing a deleted voice does not reopen an uncertain original request or permit another POST with its key.

New period-aware role audio must supply both identity fields; only legacy unperiodized audio may omit them. `coordination_unavailable`, `coordination_busy` and `coordination_pending` return `submission_attempted=false`, `retry_registration=false` and the original key. Preserve the candidate and reconcile the original operation instead of retrying registration or removing its identities. This pending state affects only voice registration; an authorized initial video without that reference or other independent work can continue.

`voice_reference_pending` is separate from coordination waiting. Its `reason_code` is `asset-missing`, `asset-deleted`, `asset-liveness-unknown` or `asset-identity-changed`; retain the candidate and original key, then inspect the exact asset with `audio_get` without another registration POST. Before a POST is attempted, `submission_attempted=false`; after a POST attempt, the result retains `submission_attempted=true` and any actual `registration_created_asset_id`. This flag does not establish successful registration, and pending does not establish that no write occurred. `work_can_continue=true` applies to independent work. Contradictory project, category, asset ID or protocol data still rejects the call.

Audio deletion requires `audio_delete_preview`, an exact authorized ID and reason. It enumerates the asset's media versions and checks current project-bible voices and all project cards; incomplete or unreadable inspection refuses deletion. Remove or replace references, then preview again. `audio_delete_apply` requires `checked_audio_asset_id` and the preview fingerprint as key; it rechecks the target and references, deletes once, then independently verifies absence. Generic `remove` refuses audio. Deletion excludes local audio_apply and project-bible writers through readback. Other write tools and external console edits do not participate in those locks; avoid concurrent reference changes during deletion. Deletion does not cancel or refund historical jobs. `audioReferencePageSize` (default 1000, range 1–1000) and `audioReferencePageLimit` (default 100, range 1–100) bound complete scans.

For voice continuity, load [the voice reference skill](../../drama/skills/skills/tweet-drama-voice-continuity/SKILL.md). `jubian_asset upload_audio` accepts `audio_path`, measures the actual 16-bit PCM WAV samples, refuses files longer than 15 seconds before uploading, and returns `materialUrl`, `audioDuration`, SHA-256 and `duration_verified: true`. It creates no asset or generation task. Existing uploaded audio remains bound when `select_assets` updates image selections; audio has its own group order and no image parent ID. Native preparation freezes those references and reports saved duration separately from byte verification; unknown remote duration stays unverified. Submitted audio must reappear in ordered child `audioMaterials[].audioUrl` before a task is claimed. Repair and save the original storyboard when a reference is wrong.

`prepare_video` also returns `voice_continuity_review`: explicit dialogue without an audio reference yields `dialogue_without_voice_reference`, while a present reference yields `voice_reference_present_unverified`. It recognizes labeled dialogue and narration, a line from a referenced or declared speaker, lines named in an explicit cast list, and a quoted line under a speaker name. Speech labels and speaker names accept parenthesized performance directions. Named lines in a voice instruction section, explicit spoken cues in numbered shot descriptions, and off-screen thoughts count as speech. A labeled speech field can follow a nonempty scene or visual-text value on the same line separated by whitespace. Explicitly silent directions, action descriptions, nested scene, visual-text and negative fields, quoted prop text and empty speech placeholders do not count. A sentence boundary or an explicit speech field can end an action description; a sentence boundary alone does not end visual-text or negative fields, and negative fields cannot be ended by a speech label. Unrecognized speech still requires manual review. This free advisory does not generate, bind, or rewrite speech and does not approve submission or certify recorded audio. For a speaker repeated across packages, audition the first generated package and establish an approved reference before submitting later packages; a bound reference still needs speaker and voice audition.

Operations that verify a local project binding report `PROJECT_BINDING_INVALID` if `project_config.json` is missing, unreadable, malformed, or does not identify the intended Jubian project. The message identifies the failed check without including the file path or contents. Open the directory for the intended project and verify its `jubian_script_id` before calling the tool again.

A subject-backed video is created by the provider from a storyboard `PUT` with `isGenerate=1`; a direct task `POST` does not preserve subject identity. Production evidence isolates that difference: task `335343` came from the storyboard `PUT`, retained all seven identities, and succeeded, while `335470` came from direct `POST /admin/aigc/video/task/create`, lost `assetId`/`materialName`, and failed. That route is therefore unsupported here, and there is no method that calls it.

`generate` is a compatibility alias for this native flow. Without `preview_path`, a new call requires `storyboard_id` and a bound `project_dir`, performs the free `prepare_video` operation and returns its actual preview and fingerprint with `canonical_method: prepare_video`; it does not submit generation. Optional `content_duration_ms` is only the native cross-check against the saved duration, not an input to a separate prompt compiler. There is no universal 4–14-second, 9:16 or 720p restriction: the native live-catalogue model and specification checks apply. With `preview_path`, `generate` delegates to `submit_video`, reports `canonical_method: submit_video` and requires the preview’s original fingerprint as `idempotency_key`, retaining every budget, task, material and conversation-selection check. The conversation model and resolution remain authoritative when selection is enabled; preparation preserves the saved ratio, prompt, materials and duration.

An existing ledger key recorded as `storyboard_generate` follows a separate read-only compatibility rule: call `generate` with that original `idempotency_key`; `storyboard_id`, `content_duration_ms` and `project_dir` are not required. The result reports `canonical_method: legacy_generate_replay` and the original ledger facts, not a new remote verification, and never resends the write. An unknown or unresolved result does not authorize another key or a fresh submission.

Normally omit the optional `content_duration_ms` input to generation preparation; if supplied, it must equal `(saved card duration - 1) * 1000`. Do not directly forward a `drama_shot` report's net content duration: a short package can include extra ending hold to reach four seconds, so its net content and this cross-check differ.

The only normal order is three calls:

```text
select_assets  (isGenerate=0, free)  -> prepare_video (free, local preview) -> submit_video (one PUT, paid)
```

`select_assets` distinguishes failed task checks before and after saving from an unreadable save response. A failed initial task check means the call sent no selection PUT. After an unreadable save response or a failed final task check, keep the original save key and verify the storyboard and task inventory before continuing.

- `select_assets` saves an ordered subject selection. Each image `material_key` must appear in the prompt's own `@[name](key)` order, every selection must resolve to exactly one active subject-setting row and one non-audio parent asset in the same project, and the row's trusted `hsAssetId` is what the provider will translate into the child task's identity. Existing audio is preserved; audio markers and category-4 parents require `audio_preview`/`audio_apply`. The body is always forced to `isGenerate=0`. After the single `PUT` the row re-reads the storyboard as well as the project's task list: changed per-key identity, name, URL, type or group order is an error, while physical array reordering is accepted, and a video task that appeared across a selection-only save is reported as `billing_safety_violation` so a caller stops rather than continues. When the provider declares the inventory total, a selection audit counts repeated type-3 rows from the same project on one page as returned rows. It still rejects generation IDs that repeat and any ID that appears on more than one page.
- `prepare_video` is free. It applies the conversation-selection rules above when enabled, then checks `project_config.json` in `project_dir` against the live `scriptId`, hydrates images by material key and numeric parent ID from the live storyboard, the subject picker and the parent assets, preserves uploaded audio, ratio, prompt, material identities and duration, and resolves the chosen model/platform/resolution against exact current catalogue selectors with `genNum=1`. Without conversation selection it retains the saved model settings. Seedance 2.0 (`doubao-seedance-2-0-260128`) accepts 4–15 total seconds; Seedance 2.5 (`doubao-seedance-2-5-260628`) accepts 4–30. Total duration includes at least one second of natural ending; unsupported or ambiguous selections fail without a default substitution. It writes one preview into `<project_dir>/video_tasks/storyboard-<id>-<key12>.storyboard-native.prepared.json` through a temporary file and a rename. Any model synchronization is a verified free `isGenerate=0` save; preparation never sends a generation PUT, creates a task or charges money. Saved decimal duration strings normalize to numeric seconds before model validation; free model edits accept equivalent numeric/string provider readback without weakening frozen request or retry checks. Other exact catalogue models require positive integer seconds and retain an unknown ceiling; missing ceiling metadata alone does not block preparation or submission. Task and subject inventories require stable IDs and consistent `total` and boolean `hasMore` values before a new write. The only repeated task IDs accepted are the same-page type-3 rows described for `select_assets`. When `total` is absent, pagination continues until an empty page; the page limit leaves the inventory unverified. An endpoint that does not honor page numbers therefore requires investigation instead of silently treating its first page as complete.

- `submit_video` takes that `preview_path` and an `idempotency_key` that **must equal the preview's own fingerprint**. A recorded key is checked before rebuilding live state and only performs read-only reconciliation. For an unrecorded key, a mismatched key, invalid preview or changed live fingerprint refuses the paid PUT; rebuild an unsubmitted preview whose saved fingerprint differs from the normalized material payload. A recorded equivalent trimmed/compacted-prompt or images-then-audio key returns `reconcile_conflict` and `original_idempotency_key` instead of charging under the normalized key, including when the original file or remote task is absent; batch preflight refuses the complete batch before reserving money. It takes a complete, paged task snapshot, refuses to continue if a second read of that snapshot drifts, sends at most one `PUT /aigc/storyboard` with `isGenerate=1`, and takes a second snapshot to claim the one new task whose ordered `assetId`/`materialName`/`imageUrl` and model/prompt evidence match the preview exactly. A task row counts as a candidate for that claim — before or after the `PUT` — only when it is provably this storyboard's: the row states its `storyboardId`, its detail does, or one of its child results does. A row without confirmed storyboard ownership does not establish a match; conflicting episode evidence follows the ownership checks below.
- `submit_video_batch` accepts `video_previews: [{preview_path, idempotency_key}]` for distinct storyboards in one project. The agent must prepare and review the requested range and include every intended preview in this submission list; the tool can verify the supplied list, not detect omitted storyboards. It validates every listed preview against its live storyboard, checks existing tasks and two complete project snapshots, then reserves the whole batch estimate under one ledger writer claim before sending any PUT. A stale preview, duplicate storyboard/key, drifting or malformed task list, existing task conflict, or insufficient aggregate budget sends zero PUTs. Once all reservations exist, it sends up to `videoBatchConcurrency` independent storyboard PUTs at once and independently limits reconciliation reads to the same concurrency without occupying PUT slots. It reads each task as soon as its PUT returns, then uses a final project snapshot and each item's storyboard, ordered subject, model and prompt evidence to report ordered results. `submitted` requires intact final identity; an unknown PUT or stripped readback is `reconcile_required`, never permission to resend. If different storyboards read back the same parent task ID, the affected items become `reconcile_required` with the ID in `ambiguous_task_id`. Other verified items remain submitted, and replay applies the same check. A replay with all original keys performs read-only reconciliation. A mixed batch reconciles the recorded keys, reports each unrecorded pack with `recorded: false`, and issues no new PUT. Submit a remaining pack separately using its original preview and key when its paid submission can proceed. A competing worker reports `put_sent: false` when it reads back the original worker's task. The ledger serializes reservations and budget changes with a process queue and a cross-process writer lock; the per-key dispatch fence remains durable before a new video PUT.

Submission and reconciliation retain conflicting episode ID and number (`episodeCount`) axes until task details and complete child lists establish storyboard ownership. A confirmed other storyboard is excluded; a same-storyboard conflict or unresolved ownership is refused. Task details or child rows that explicitly name another task or project cannot establish other-storyboard ownership. An explicit same-storyboard row remains a candidate even when both episode axes differ. Missing IDs stay null and are never inferred from episode numbers. Otherwise, clearly different episodes are excluded before hydration, while missing axes remain candidates. Invalid aliases or conflicting ownership fail as `VIDEO_TASK_EVIDENCE_INVALID`, with `VIDEO_EPISODE_INVALID` or `VIDEO_EPISODE_CONFLICT` details. Episode conflict diagnostics identify the task, requested storyboard, ownership verification and both task/preview episode axes without exposing the raw task body. More than 100 retained candidates, including unresolved episode conflicts, fails with `VIDEO_TASK_SCAN_LIMIT` before detail reads. These read-only failures do not authorize resubmission; preserve the original preview and key. Full task snapshots and one-PUT ledger protection remain in force.

Conflict diagnostics use the same validated episode-ID aliases as task matching, reporting `episode_id: null` when neither alias provides an ID.

The verdicts are the contract. Task ownership checks read all declared child pages and reject inconsistent totals or repeated child IDs. `submitted` means one task was claimed with its identity intact; `subject_identity_lost` is terminal — the child kept URLs but lost an identity field, and the answer is inspection, never a second `PUT`; `reconcile_conflict` means more than one candidate or incomplete evidence, which is also never a retry signal; `reconcile_required` means the one `PUT` happened but no task is visible yet, and re-calling with the same preview and key only re-reads. A `PUT` that fails for any reason — timeout, `5xx`, connection loss — is recorded with `outcome: unknown` and `put_ambiguous: true`: no automatic retry exists, and the same key can never send a second `PUT`.

`submit_video` and each submitted batch item expose `put_error` as null or `{code, message}` from the credential-redacted transport diagnostic. Unexpected local exceptions use a generic message. `put_sent: true` means the PUT was attempted, including a business refusal or connection failure; it does not confirm task creation or charging. An ambiguous attempt retains its reservation and the same-key read-only reconciliation rule.

Because the key is the preview's fingerprint, the same preview file can cause exactly one request in its lifetime. A preview is therefore **not** interchangeable with the CLI's own prepared file: the two serializers hash different JSON text, so a preview written by one is refused as stale by the other.

### The paid image route

An accepted image write reports `generation_status: submitted_pending` when the later readback times out; it echoes the original `idempotency_key`, the provider-returned `parent_asset_id` when available, and `requested_parent_asset_id` for an explicit replacement target. `succeeded` requires a verified image from this generation, not an older Active material. `asset_status: generated` means the candidate still needs review and casting confirmation; `failed` requires a terminal provider status, `not_submitted` means a batch item was refused before a ledger intent, and `reconciliation_required` covers a replay or uncertain write. `jubian_asset generated_image` accepts an optional known `task_id`; a unique matching row identifies that task only. When multiple rows have no uniquely matching requested task, it reports review candidates without inferring recency from task ID or list order. It reports `insufficient_credits` without treating an old material as the new result. None of these states changes the paid retry rules.

`image_generate` is one paid write followed by a free readback, and which catalogue row it writes against is a deployment decision rather than a guess:

`image_generate_batch` takes one `script_id` and 1–12 `items` by default. Each item supplies its own key, name, prompt, category or type, and optional episode, references, parent asset ID and platform. The method validates every local item before any network or ledger work, refuses duplicate keys, final asset targets and parent IDs, then submits up to three paid requests concurrently by default. After all submissions return, it reads the accepted assets back with the same concurrency bound; slow image polling does not hold a submission slot. Several new assets may share one confirmed identity image URL in `references`; `parent_asset_id` instead updates the same remote asset through `PUT`, so repeated parent IDs conflict. Each item uses the same budget reservation and ledger as `image_generate`; an item error does not hide the others. Replaying either a single image request or a batch item reads the current catalogue and compares the full request body and project with the prior ledger hash; a changed asset, prompt, reference or selected model row is refused without resending. The ordered `results` include each requested identity, `status`, `outcome`, `response_sha256`, and either the image readback or a per-item error with reconciliation guidance. `status: returned` and the aggregate `returned` count mean that the call returned; `asset_status: active` or `generated` means the image is available for review. A readback failure retains the accepted `parent_asset_id` for later lookup. `not_sent` means no ledger intent exists; `accepted` with an incomplete image still needs a readback, and `unknown` must be reconciled before another paid request.

One read of the live model catalogue resolves every item's selected row before a paid request starts. If a selected platform is missing or ambiguous, the batch refuses all submissions. An item error reports the prior `record_id`, `record_script_id` and `request_sha256` when that key already has a ledger record. The error's `outcome` belongs to that record and does not confirm the newly requested asset.

```text
pin the gpt-image-2 row (short-drama settings page, else imagePlatformId / imageStandardId)
  -> POST (or PUT) /aigc/asset                          paid, accepted with the new asset id
  -> GET /aigc/asset/{id}                               free, parent status (may be empty before casting)
  -> GET /aigc/material/getGeneratedImageByAssetId      free, the material id and the image URL
```

The write returns before the asset has an image. A new parent may keep an empty Hosting status until casting is confirmed; one active unselected material with the same parent ID establishes that its candidate image is available. The result therefore reports `asset_status` instead of leaving the caller to read acceptance as a picture:

| `asset_status` | Meaning | What the caller does |
|---|---|---|
| `active` | The asset read `Active` and its generated image was read | Use `material_id` for `confirm_casting` and `image_url` as the file; only now is it safe to save or review the image |
| `generated` | One active unselected candidate belongs to the newly accepted parent, whose status is empty | Review the image, then call `confirm_casting`; the parent is not yet confirmed |
| `timeout` | The readback budget ran out without an available image | Nothing was resent; re-read with `jubian_asset` `get` or `generated_image` later, never with a new key |
| `failed` | The provider marked this generation terminally failed | Check the cause and actual charge first; a new generation needs separate authorization and a new key. Never resend the old key. |
| `replayed` | The key already had a record, so nothing was sent and nothing was read | Read the asset with `jubian_asset` |
| `unverified` | This generation is unproven even if an existing target asset is known | Read `jubian_asset generated_image` for `requested_parent_asset_id` when present; never infer success from an older material. |

A timed-out readback is reported, not thrown: the paid write was already accepted and the ledger already records it, so an exception would present a completed charge as a failed call. Every incomplete result carries `readback_error` naming what was and was not established, and `parent_asset_id`, `model_selection` (`standard_id` and `platform_id`, the row actually bought from), `observed_asset_status` and `waited_ms` either way.

### Project-private references from the user's own uploads

Ordinary Muse sessions can use a personally commissioned/generated and personally uploaded `pending_review` image for **one derivative in one current project**. After the Agent actually views the image, `jubian_character_reference_authorize` re-reads the Host-validated project, registered character, Catalog bytes and SHA-256. The Host asks the live user directly to attest to the image's origin and their right to provide it to Jubian for this project's reference generation; an Agent message, metadata claim or chat inference is not a substitute. Declining or losing the question UI creates no grant. The Host re-reads the same identity after the answer before appending an owner-private, one-shot grant under `<DSH_HOME>/jubian/character-reference-private/authorizations.sqlite`. The grant is tied to the current Session as well as the project, character, Catalog ID and SHA. It neither changes TOS metadata nor turns the image into a publicly approved asset.

Use the returned authorization ID and version with `jubian_asset upload_character_reference`, then its Host-private `managed_reference_id` with one `jubian_video image_generate`. Do not pass a path, TOS key, raw URL or `references`. An optional `episode` identifies the source context but does not change the verified project character identity. The Host gives this one-shot derivative a stable, authorization-specific candidate asset name so it cannot collide with an existing official or fallback asset named for that character. The existing project budget and paid-write idempotency ledger still apply. Unknown upload or generation outcomes require read-only reconciliation under the original key, never a replacement key. The generation result marks this scope `project_private_only: true` and `qa_only: false`; it does not make the image or derivative eligible for automatic casting, formal binding, publication, another user's use or cross-project reuse. Those actions need separate review. The grant is self-attestation, **not** authoritative public-library review.

Before claiming its upload, the Host aligns an unaligned project-private image in a temporary local copy using the existing FFmpeg path. The source TOS bytes and authorization SHA stay unchanged. The Host rechecks the owner and authorization after normalization and verifies the uploaded copy's digest. Cancellation waits for the FFmpeg child to close before temporary cleanup. Isolated QA still requires byte-preserving aligned originals.

### Isolated QA managed character references

This **separate isolated-QA route** stays disabled unless the Host mounts `characterReferenceAuthority` and configures both `characterReferenceQaAuthorizationDataRoot` and `characterReferenceQaAuthorizationDatabasePath` as absolute paths outside the repository, with the database strictly below that trusted root. Setting only one path, escaping the root or using a symbolic link fails closed; on POSIX, existing directories, database files and SQLite sidecars must already be owner-only. Its append-only, Host-private grant is versioned and binds the current project, character, role class, Catalog asset ID, original image SHA-256 and `pending_review` status exactly. The Agent supplies those identities to `jubian_asset upload_character_reference` and `jubian_video image_generate`, but no Tool can create, expand or revoke an isolated-QA grant; those operations belong to the Host operator surface. Configuring this route does not convert existing QA grants into project-private user grants.

One valid grant permits exactly one Host-managed upload and one paid image generation, each fixed to its first idempotency key. The Host re-reads the current project character and exact Catalog bytes before upload and again before consuming the generation allowance. The upload returns only a `managed_reference_id`; paths, object keys and material URLs stay Host-private, and `image_generate` injects the recorded material URL only after the same authorization version, project, character, role class, Catalog ID and SHA still match. An unknown upload or generation outcome blocks another send and must be reconciled by the Host under the same key.

`pending_review` remains non-production evidence: the generated result keeps `publish_allowed: false`, `formal_bind_allowed: false` and `cross_project_reuse_allowed: false`. The route cannot replace an existing asset or authorize casting, publishing, formal binding or reuse in another project. It never writes to the source character-library TOS; that store remains a read-only source for the exact bytes used by the managed Jubian upload.

While this authorization database is configured, the tool row fails closed on every other mutation. Catalog and project lookup, the named asset and task reads, and budget reads remain available; only the exact managed upload and its one managed `image_generate` may write. Casting confirmation, ordinary registration or upload, asset organization, storyboard/model/claim writes, batch generation, upscale, retry, and model-directed media download are rejected before provider access or local file writes.

### Writing safely: idempotency and the ledger

Paid submissions and explicit library writes require a non-empty `idempotency_key`; `image_generate_batch` requires one on each item instead of at the top level. Free native preparation derives a stable preview fingerprint returned as `idempotencyKey` for later submission. No operation invents a fresh retry key after an ambiguous outcome, because that would bypass the first attempt’s record.

Repeating a key never repeats a write. Ordinary writers return the recorded outcome with `replayed: true` without compiling a body or reading the provider. Batch images verify the current request against the recorded body hash before returning a replay; a mismatch is refused. `submit_video` and `jubian_model apply` instead perform read-only reconciliation; model configuration plans never resume their remaining targets.

The ledger lives at `<ledgerRoot>/YYYY-MM-DD.ndjson` and appends in two phases:

- before the request leaves, one `intent` line with the key, the method, an `sha256` of the request body and any quote snapshot;
- after the response is read, one `settle` line with `http_status`, `application_code`, `response_sha256` and `outcome`.

An intent line without a settle line is the unknown state a timeout leaves behind, and it is the only evidence for whether that call was charged. `outcome` is `accepted` only when HTTP is 2xx and the envelope `code` is `0` or `200`; every other case is `unknown`.

Ledger-guarded write receipts separate this submission's reservation from project totals. `budget.this_submission.reservation` has status `recorded` with `amount`, `unit` and basis `quote_or_estimate`; `not_required` identifies a nonpaid method, while `unavailable` preserves a paid historical record missing its amount or currency. `provider_billing: not_observed` states that this receipt does not establish a provider charge, including for a verified zero reservation.

`budget.project_accounting` reports the project's accepted and pending local reservations before this submission as `accepted_reservations_cents` and `pending_reservations_cents`, with `scope: project_before_submission`, `basis: local_reservations` and `unit`. It is null when no project cap was checked or on replay. A fresh write retains `budget.status: authorized`; replay reports `not_rechecked` and the original reservation without repeating authorization or substituting current project totals. Native submission/recovery and legacy generation replies use these groups; each fresh batch item reports its own reservation against the common pre-batch project totals.

Actual-cost reports use provider task-row `real_cost` observations separately. Unreported costs, including ASR fees, remain unknown rather than zero; known task-row totals do not establish an episode's complete official charge.

`erase_subtitle` reads the selected row from the live task-type-10 catalogue when no explicit estimate is supplied. For `quzimuToB`, it reserves the listed CNY/minute price using the source duration rounded up to whole minutes, then rounds CNY up to cents. Only a unique live `ark-erase-video-subtitle-pro / AI_MEDIA_KIT / 67` row with numeric price `0` and unit `元/条` authorizes a `0.00 CNY` erasure without a project allowance. The zero quote, source model standard and observation time are recorded before submission, and the original idempotency key still prevents duplicate requests. Other zero-priced routes retain a positive reservation; missing, ambiguous or unsupported prices do not establish free operation. These are conservative budget reservations, not settled bills. If catalogue access is denied for a known model, the existing trusted authorization estimate can still apply; an unquoted request without one remains refused. Callers may instead provide `estimated_cost_cny` and `estimate_basis` together as a positive CNY reservation supported by current pricing or comparable actual cost. No estimate is sent to the provider or raises the project cap, and replaying the same key sends no new request.

For free-only work, set `only_if_verified_free: true` and omit both estimate fields. The call refuses to submit unless its own live catalogue lookup confirms the exact free row, even with a funded allowance. `verified_free: true` reports verified quote evidence for a new submission or the existing key. Save the original `accepted_task_id` for readback. Replaying the same key sends no new request and returns the prior outcome. If the key lacks verified zero-quote evidence, reconcile the original attempt.

<a id="errors"></a>
### Errors

Failures use stable codes and never carry the provider's response text or a token.

`jubian_catalog episodes` reports `CONTRACT_CHANGED` when an empty episode page falls within the reported total. The error includes the page number, page size, and total.

| Code | Trigger |
|---|---|
| `AUTHENTICATION_REQUIRED` | No token, interior whitespace in the token, HTTP 401 or 403, or envelope `code` 401 or 403 |
| `PERMISSION_DENIED` | Envelope `code` 403 while HTTP is 2xx |
| `RATE_LIMITED` | HTTP 429 or envelope `code` 429 |
| `CONTRACT_CHANGED` | Non-JSON object, invalid UTF-8, byte cap exceeded, unexpected envelope shape, or a missing reader field |
| `INVALID_ARGUMENT` | A required argument is missing or a local reference image cannot be read; the message names the argument and correction |
| `NETWORK_ERROR` | Connection failure, timeout, refused redirect, or any other non-2xx status |

`upload_reference` rejects a missing or unreadable local file before any frontend or upload request. A missing-file error tells the caller to verify that the previous step created the image at `image_path`; other read failures point to the path and file permissions. Both explicitly report that no upload was attempted. The result contains package-authored guidance without the local path or raw filesystem exception.

### Submitting an asynchronous stage

`upscale` posts to `/aigc/storyboard/hdConversion` with the source identities and the selectors resolved from the live catalogue, MediaKit when no model is named; it sends no `videoResolution` field. An `unknown` record from any endpoint, including an incorrect path, remains protected by the same ledger key after a route repair. Reconcile provider tasks and charges before considering another submission; changing the path never authorizes a new key ([route evidence](../../../.agents/notes/implemented/bug-fix/2026-09-21-jubian-upscale-route.md)).

An upscale resolution such as `1080p` names the requested tier, not an exact pixel guarantee. Report the target separately from the output file's probed width and height; a successful task with different exact dimensions is not thereby a failed upscale. Neither the tier nor successful decoding establishes improved visual quality.

Erasure and upscaling are asynchronous provider tasks. `erase_subtitle` and `upscale` return as soon as the provider accepts the task, with the accepted task id; a measured upscale run took minutes to more than ten of them.

```text
submit -> receive the accepted task id -> do other work -> re-read subtasks
```

`needs_upscale` only compares actual resolution with `delivery_resolution`: `true` means below target, `false` means at or above it, and `null` means unknown. It neither declares content unusable nor creates a paid-processing obligation. SD2.5 uses the original clip by default, without automatic HD submission or waiting. No model authorizes paid processing merely through `needs_upscale=true`; call `upscale` only when the user explicitly requests or authorizes the specific HD operation, including for SD2.5. Report ordinary export dimensions separately from the real source resolution; local scaling does not restore source detail.

`upscale` reads child results in descending provider creation time and selects the first URL-bearing result that is successful or has no legacy status. It submits that result’s current `video_url`, including prior subtitle erasure, rather than its original `base_video_url`. Known unfinished and failed results are skipped; no usable result means no paid submission. Subtitle erasure retains its existing original-source selection. Existing idempotency keys continue to replay their recorded outcome.

After an authorized submission, do other work and read `subtasks` later; use the operation watcher above to verify completion rather than the initial response.

For a newly created asset, `image_generate` waits inside the call for its generated image, bounded by `imageActiveTimeoutMs`, and reports a timeout as `asset_status: timeout` instead of throwing. Replacement of an existing asset does not treat its old Active image as this result; it stays unverified until the exact new task and material are read back.

`image_generate` accepts `image_style: "live_action"` for live action, `"anime"` for 2D/3D animation, and `"realistic_3d"` for 3D realism. In `image_generate_batch`, set the field on each `items` entry that needs an explicit choice. A top-level batch value is rejected. An explicit choice must agree with a recognized leading style declaration. When omitted, the tool uses the leading declaration, then the saved Jubian project style. A project with no saved style retains the live-action default. An unsupported saved style requires a supported explicit choice or leading declaration before a billable submission.

The receipt echoes the resolved request style. Inspect the resulting image to verify its appearance, and keep the full style and material details in the prompt. Reconcile an uncertain submission with the original `idempotency_key`. A request with a changed body cannot rewrite the original record.

-----

### Original-key video recovery

`jubian_storyboard(method="reconcile_video", project_dir, idempotency_key)` reads only the original recorded submission. It verifies the project, frozen preview and request fingerprint, then distinguishes tasks that already existed before dispatch. Missing legacy metadata remains unknown; recovery neither invents a key nor sends a generation PUT or new reservation.

For a zero-filled v2 ownership index, Muse verifies the original successful tasks, accepted billing records, owners, and the full index sizes or surviving v1 keys under the writer lock. It archives the damaged bytes before restoring a proven history. A missing v2 next to a zero-filled v1, invalid JSON, or an incomplete history holds new paid submissions for reconciliation. If both indexes are missing but checkpoints survive, the original runs remain available for observation until their ownership history can be verified. When migrating older checkpoints, each possibly dispatched key with a missing reservation holds its billing project until reconciled. If the project is still unknown, the hold applies across projects.

Both background modes are opt-in and mutually exclusive. `videoRecoverySettings: true` exposes the authenticated `jubianVideoRecovery` methods `status`, `configure`, `review`, `adopt` and `deliverApprovedMp4`. `videoRecovery` instead fixes an absolute `projectDir`, absolute `ffmpegPath` and optional original `keys`; it requires the subprocess and working-directory services and adds `jubian_video_review`. A fixed review mutation requires the latest actual user message to contain exactly `approve <key> <digest>` or `reject <key> <digest>` in the configured effective project directory. Configuring both modes fails at load.

Settings mode accepts an absolute `videoRecoveryFfmpegPath`; omission uses the Host launch decoder when available. `videoRecoveryDecodeTimeoutMs` configures an independent decode deadline; omission uses the fixed deployment's `decodeTimeoutMs` or the existing watch deadline. Supplying both timeout overrides fails. Grace and collected-output limits are configurable through `videoRecoveryDecodeGraceMs` and `videoRecoveryDecodeMaxOutputBytes`; invalid present values fail before workers start. Native decoding allows only the captured MOV/MP4 file and checks video and audio separately. A passing decode is technical evidence, not visual approval.

The Jubian Settings page shows the selected project, recovery reports and explicit review, import and direct-delivery actions when Settings mode is enabled. Connection loss or a failed query retains loaded reports and disables unavailable actions; a refresh retries the query. Operation outcomes appear in the application toast after navigation leaves Settings. Closing a pending decision dialog does not cancel a Host decision already submitted. Desktop can use its authorized native folder chooser; other clients enter the absolute project path on the Host.

Reports and separate decisions live under `video_tasks/review`. Human decisions bind the current report digest; a rejection can be reopened once with a reason. Adoption captures and hashes a regular project-local derivative before decoding it. Approved direct delivery copies exact bytes into `exports/Muse-approved-<task>-<digest>.mp4` and writes a separate `.direct-delivery.json` receipt. Status verifies the actual output file. Missing output can be repaired; matching existing bytes can receive a missing receipt without inode replacement or another download; differing occupied bytes are never overwritten. Local clip capture uses the video download size limit.

Each review identifies its expected project-relative source path and captured SHA-256. Only `source.state: "verified"` confirms that the current regular file has those exact bytes; missing, changed or unreadable states retain the expected values, not a hash of the current file. Source availability does not change the immutable review digest. Reads and rejections use local files only. New approval verifies the actual source and may explicitly download the provider original without generating video. An absent provider cache does not establish its download history. An already approved export with matching actual bytes remains reusable and can repair its receipt offline after the source cache is lost.

Unload stops admission, aborts and joins admitted initialization, requests, worker reads, native processes and file operations. Completed atomic settings writes and published decisions or receipts remain committed when their response is cancelled. Atomic replacement does not promise power-loss durability. A missing saved project is reported as unavailable and can be replaced or disabled without preventing Host startup.

<a id="approved-episode-export"></a>
### Approved episode export

Settings-mode recovery also mounts the authenticated `jubianEpisodeDelivery` namespace. Its separate `episodeReadiness`, `admitEpisode`, `episodeStatus` and `episodeHistory` methods prepare, admit, observe and discover local episode tasks without adding model tools or submitting provider generation. Desktop supplies the configured renderer; another deployment without that provider reports readiness unavailable.

Readiness requires an authored `editing/NN-episode-delivery.json` for episode 1–99, unique original approved clips in contiguous shot order, the matching timeline and SRT, and an explicit mix profile with optional BGM. It measures those current inputs and preserves their project binding; it does not create a plan or approve a clip. The [plan reader](src/approved-episode-plan.ts) owns the accepted fields and validation.

Admission commits the original logical task before returning and queues the long render under the service lifetime. Repeated ordinary requests only find that task. Status on POSIX reads a complete bounded state snapshot while atomic state replacements continue, then validates its original-task and publication evidence. Windows retains strict path-identity reads and may refuse a concurrent replacement. Its output describes bytes measured at publication, not a fresh media or playback check. When the Host reports `canResume`, an explicit `admitEpisode` request with `resume: true` continues the original task. An armed previous execution requires matching drain evidence before another physical execution; an unconfirmed media range cannot be bypassed with a new UUID.

When checking an existing execution, the service repeats the strict read of `job.json` once if the file was replaced while opening. If the second read also encounters a replacement or finds the record absent, the service withholds resume permission until a later status check. The re-read still validates the project and original task identity.

The Settings subsection runs expensive readiness only after an explicit check. History discovery reads bounded local intent and state records for the selected project and episode; it reports original attempt/digest pairs, recorded states, unreadable records and truncation. The processed-entry count excludes at most one name read to detect truncation; a failed stable record read conservatively consumes its reserved byte allowance. A null recorded state retains a valid original identity without granting recovery permission. Discovery does not verify source media. Select an original entry to query its current status; the interface never chooses the newest entry automatically. Connection or response loss retains the original target, and reconnecting requires a fresh status before continuing it. A resumable published output can be repaired without a fresh source-readiness check.

Private version-one intent, state, cancellation and delivery records live under `.muse/episode-delivery/<attempt>/` in the captured project. Prepared publication metadata binds the output to its actual completed execution. Publication refuses occupied different bytes; recovery can repair a matching output's missing receipt while preserving its inode and without restoring lost source files. Invalid or contradictory records refuse recovery. These records remain separate from clip approvals and direct-copy receipts, and their technical checks do not establish creative acceptance.

`episodeDeliveryMetadataMaxBytes` bounds each editing metadata read, `episodeDeliveryRecordBytes` bounds each durable record, and `episodeDeliveryLockWaitMs` bounds contention waits. History also bounds visited entries, returned identities and aggregate metadata bytes through `episodeDeliveryHistoryScanLimit`, `episodeDeliveryHistoryResultLimit` and `episodeDeliveryHistoryMetadataMaxBytes`. The Host validates `episodePollIntervalMs` and projects it to the browser at boot; this interval controls only pending-status polling and is configurable in the tool row, with a default of 1000 ms and integer limits of 100–60000 ms. The plugin validates these fields before registering effects; the [configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-jubian) owns their defaults and limits.

<a id="episode-execution-library"></a>
### Episode execution library

The `@deepseek-ai/dsh-tool-jubian/episode-delivery` library binds one logical attempt to immutable input and approval identities, with a separate identity for every physical execution. Strict versioned records distinguish missing files from invalid content. Admission and rendering share the byte-stream digest reader while retaining their separate file-identity and mutation checks. Arming persists the execution reference before the running record or first media command. A successor cannot execute without matching prior running and drain evidence; every armed execution UUID remains occupied as the attempt advances. Callers verify current human approval before admission; recorded approval references do not authorize a new decision.

`EpisodeExecutionOwner` separates short durable admission from serial work. Repeated identical admissions share one completion. Disposal stops admission synchronously, cancels queued and running work, and awaits every admitted operation. Queue settlement alone does not certify media drain; consumers must verify guardian evidence. The library registers no model tools, Remote methods or automatic startup scan. Process ownership belongs to the [Desktop guardian](../../../apps/desktop-host/README.md#episode-execution-supervision).

Host consumers use `jubianVideoRecovery.withApprovedSources` to retain a batch of existing approved clips under one selected-project generation. Media hashing and consumer work run outside the recovery queue; `lease.commit` rechecks approvals, ledger intents, project configuration and current file versions before one short prepared publication. Its callback may only publish prepared files and small receipts; it cannot copy or hash media or invoke recovery operations. A project change or disposal closes admission and joins old consumers. An optional consumer hook records cancellation intent before the signal aborts; hook failure still aborts and joins the consumer. Before starting new work, call `lease.assertActive()` to refuse cancellation even while its journal hook is pending and the signal has not aborted. A committed publication remains committed if its caller disconnects.

Readiness can retain `lease.admission` for a later short claim through the same owner's `admitApprovedSources`. The owner rechecks metadata and captured file versions without hashing media again. Copied tokens, another recovery owner, changed files and retired project generations are refused before the claim callback runs. The token stays within its owning process and observes selection cancellation; it owns no resource or disposer and cannot serialize approval.

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

Published Client code uses `lib/client.js`; `lib/types/client` contains declarations only.

This section explains how the row is built; the observable behavior is fully covered in [Use this package](#use-this-package).

The Client TypeScript project references `dsh-jubian`, which owns the shared project-budget types used by the generated Remote declarations. That project emits these types under its own `lib/types` directory.

Host calls to `dsh-tools`, `dsh-credentials`, `dsh-jubian`, and `dsh-jubian-api` resolve through peer dependencies. The deployment supplies shared transport and error constructors and one ledger queue per resolved root; installing independent package copies must not split those same-runtime reservations. Generation continuation also retains `dsh-llm` and `dsh-workspace` as shared peers for route and workspace identities; Session-persistence type imports are development-only.

Generation checkpoints and their ownership index share one writer lock. Creation publishes a checkpoint only after its original Session, keys, previews and binding are indexed; replacement preserves those inputs, deadlines and published notice identities. Owner attestation checks durable Session events against the provider ledger and rejects revisions or ownership changed during the Host verification. Managed media checks wait for decoder shutdown before removing captured inputs and retain those inputs when shutdown cannot be confirmed.

### Design philosophy

The package is built on three decisions:

- **The description carries what the schema cannot.** Each tool description states in the model's own reading language which methods cost money, which verbs lie, and that a timeout never means "safe to retry". The registry types and validates arguments; the description carries the operational facts.
- **Paid writes need a project ceiling.** The shared ledger path refuses a paid call without either a matching `<ledger>/authorization.json` entry or the mounted drama section's automatic per-series CNY cap. A replayed key does not send again. Neither the writable file nor the settings document proves human approval; deployments needing user-owned consent must enforce it independently.
- **The transport owns the wire, the ledger owns the money question.** Credential resolution, envelope normalization, error classification, redirects and byte caps live in `dsh-jubian`. The two-phase ledger and the lazily compiled bodies live here, because this is the layer that knows which methods write.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: the `Config` interface, the ledger, client and naming construction, the credential fallback, tool registration, and the shared argument and output contracts |
| [`src/methods.ts`](src/methods.ts) | One async function per tool: method dispatch, request shaping, and the local media write |
| [`src/find.ts`](src/find.ts) | The screenplay-name lookup: the two scope paths, the shared name normalization, and the bounded scan behind the `complete` verdict |
| [`src/claim.ts`](src/claim.ts) | Account pool inspection, one-shot ledger-backed claim, and bounded background claim window |
| [`src/naming.ts`](src/naming.ts) | The episode-and-category convention: name composition, the provider's category numbering, and the two audits |
| [`src/folders.ts`](src/folders.ts) | The three asset-library writes: folder creation, the move, the rename, and the two locally decided refusals |
| [`src/organize.ts`](src/organize.ts) | The read-only organization index: the paged reads, the manifest join, the markdown rendering and the atomic local write |
| [`src/write.ts`](src/write.ts) | The two-phase `writeUnderLedger` helper, the request-body hash and the required-key check every write path shares |
| [`src/native.ts`](src/native.ts) | The storyboard-native flow: the paged dual snapshot, the single `PUT`, task claiming and the atomic preview write |
| [`src/storyboard-edit.ts`](src/storyboard-edit.ts) | Frozen existing-card edits, selection diagnostics and verified free saves |
| [`src/reference.ts`](src/reference.ts) | The local reference upload: file reading, the optional `ffmpeg` re-encode, the frontend bundle read and the signed object `PUT` |
| [`src/token.ts`](src/token.ts) | The `jubianToken` Remote namespace over the one credential reference, mounted beside the tools by `apply` |
| [`src/image.ts`](src/image.ts) | The paid image route's pin — the `drama` settings row over this row's config, resolved per call — and the read-only `jubianImage` Remote namespace that lists the rows a person may pin |
| [`src/character-reference-qa-authorization.ts`](src/character-reference-qa-authorization.ts) | Host-private append-only SQLite grants and the one-upload, one-generation state machine for isolated QA |
| [`src/character-reference-qa-bridge.ts`](src/character-reference-qa-bridge.ts) | Re-reads exact project and Catalog evidence, hides the managed material URL and injects it into the one authorized image request |
| [`src/client/mount.ts`](src/client/mount.ts) | The browser half: the generated Remote contribution's mount lifecycle, the Settings registration and the injected face |
| — | No runtime invariant companion is published because this model-facing adapter owns no independent lifecycle stream; the execution relations belong to the capability seams it calls. |

### Write path

A write method first rejects a missing key, then asks the ledger whether that key already exists. A hit returns the stored outcome without compiling a body and without a network request. A miss compiles the body — possibly by reading the provider, as the image generator does for its live selectors — takes the quote snapshot, appends the intent line, sends exactly one request, and appends the settle line. A thrown request also appends an `unknown` settle line: a provider rejection retains its observed HTTP status, application code and response digest without the response body, while a transport failure has null response fields. Neither permits an automatic resend.

### Read path

Read methods never touch the ledger. Each sends one request and passes the envelope's `data` to a reader from `dsh-jubian-api`, which returns a normalized object with named fields instead of the provider's raw shape. Unknown provider values stay visible as `null` rather than being guessed, which is why `needs_upscale` can be `null`: an unrecognized resolution label has no honest verdict.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the generated catalogues to the two packages underneath this row and the credential rules it depends on.

- [Generated tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-jubian) — the exact schema and description of the registered tools.
- [Generated configuration catalog](../../../docs/config-catalog.md#deepseek-aidsh-tool-jubian) — every accepted config field and its source declaration.
- [dsh-jubian transport source](../jubian/src/index.ts) — the client, the five stable failure codes, credential repair, and the write ledger this row builds on.
- [dsh-jubian-api](../jubian-api/README.md) — the readers and request builders behind every method.
- [dsh-credentials](../../credentials/credentials/README.md) — the reference and record seam, and the resolution order.
- [Credential records and authorization flows](../../../.agents/notes/implemented/architecture/2026-08-13-credential-records-and-authorization-flows.md) — why a token value is provider-managed.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schemas

#### What the model sees

The model sees `jubian_catalog`, `jubian_find`, `jubian_claim`, `jubian_snatch`, `jubian_asset`, `jubian_organize`, `jubian_model`, `jubian_storyboard`, `jubian_video`, `jubian_media` and `jubian_watch` as generated in the [tool catalog](../../../docs/tool-catalog.md#deepseek-aidsh-tool-jubian). Each schema is one open JSON object whose required selector is the `method` enum on dispatching tools and the call's own required argument elsewhere. The claim tools make the authorized ID or range, UTC window and user authorization basis explicit. Parameter and enum descriptions are plain Chinese text because they address the model rather than a localized UI. Numeric codes appear where the provider defines them — `task_type` (`1` video, `2` image, `10` subtitle erasure), `asset_type` and `asset_category` (`1`/`2`/`3` for 角色/场景/道具), `asset_scope_type` (`1` team, `2` personal), and `subtasks` `hd_count` / `last_task_type` / `resolution`.

#### Token effect

Fixed per request while the row is mounted: the tool definitions with their enum and argument descriptions, and no prompt section. Enabling or removing the row is the only lever on this cost.

#### KV Cache effect

Prefix-stable while the mounted tool set and the package version are unchanged; a package upgrade, a mount change, or a serialization change to any description may invalidate reuse from the first changed definition token.

### Idempotency contract in the descriptions

#### What the model sees

Paid submission and library-write descriptions state that `idempotency_key` is required (on each item of `image_generate_batch`), that repeating the same request and key sets `replayed: true` without repeating a write, and that a timeout or unknown result means re-calling with the same key rather than a new one. A different request cannot reuse that key. Free preparation returns the preview’s `idempotencyKey`; a legacy ledger read requires the original key. Catalogue and asset reads need no key.

#### Token effect

A fixed addition to each write method's description, repeated in the shared `idempotency_key` argument description; no prompt tokens.

#### KV Cache effect

Prefix-stable while the description text is unchanged. Editing these sentences is a package change, so it invalidates reuse from the first changed tool definition.

### Cost and side-effect warnings in the descriptions

#### What the model sees

The descriptions name `jubian_video` `image_generate`, `image_generate_batch` and `upscale`, `jubian_storyboard` `submit_video` and `erase_subtitle`, and `jubian_asset` `remove` as billable or irreversible, and state that `confirm_casting` changes provider state through a `GET` even though the verb suggests a read. `generate` distinguishes free preparation, paid preview submission and a read-only ledger result for an original legacy key. `jubian_video` `subtasks` states that its `POST` only reads. `jubian_video` `image_generate` additionally states that a new parent needs a verified generated image and an existing parent needs exact new-task readback rather than its old Active material, what each `asset_status` value means, that a catalogue listing several `gpt-image-2` rows fails while no row is pinned, that the pin is a person's choice on the 短剧 settings page or an `imagePlatformId`/`imageStandardId` config value, and that the Agent may choose an exact catalogue row from project needs and approved budget, asking the user only when preferences are unclear, and that the category decides `assetType` so scenes and props must not be sent as 角色. `image_generate_batch` states that each item is charged and recorded independently and that `status: returned` does not mean its image is ready. `jubian_asset` states that `create_folder`, `move` and `rename` really write, that a duplicate folder or a missing target folder is reported instead of sent, and that a batch rename or move needs the user's explicit consent first. `jubian_organize` states that it is read-only, renames and moves nothing, and still writes one local index file. `jubian_storyboard` states the whole storyboard-native order, that `select_assets` is forced to `isGenerate=0`, that `prepare_video` never generates or charges but may save free conversation-model synchronization, and that the direct task `POST` is forbidden. The async methods state that they return on acceptance and that completion is read back later from `subtasks`.

#### Token effect

Fixed description text per tool; the paid tools carry the longest descriptions in the package. No prompt tokens and no result tokens until the model calls them.

#### KV Cache effect

Prefix-stable while the mounted set and these descriptions are unchanged; a package change that rewrites them invalidates reuse from the first changed definition.

### Tool results

#### What the model sees

Every call returns one pretty-printed JSON object under its registered output schema, keyed by the method that asked for it (`asset`, `assets`, `storyboard`, `subtasks`, `task`, and so on) plus the model's guidance fields; `jubian_find` alone keys its result by the scope it scanned. Write results carry `replayed`, `outcome`, `response_sha256` and the envelope data; `erase_subtitle` and `upscale` add `accepted_task_id` and a `next` line telling the model not to wait. `image_generate` returns `parent_asset_id`, `model_selection`, `asset_status`, `material_id`, `image_url`, `observed_asset_status`, `waited_ms`, `readback_error` and a `next` line, so a model reads the image's identity from the result instead of assuming acceptance produced one. `create_folder` returns `sent`, `status`, `folder_id`, `confirmed` and a `next` line; `move` and `rename` return `sent`, `status` and a `next` line, and either of the two refusals returns `status: folder_exists` or `status: target_folder_missing` with `sent: false` and the id it looked for. `jubian_organize` returns `episodes`, `series`, `unmatched_remote_assets`, `naming_checked`, `naming_violations`, `category_mismatches`, `folders` and `index_path`, which is the same content as the file it wrote. `jubian_find` returns the `scope` and `name` it searched, `total`, `scanned_pages`, `complete`, `returned`, `truncated` and `scan_page_limit` beside `matches`, whose rows carry `script_id`, `script_name`, `manuscript_name`, `episode_count`, `status` and `script_style` — the provider's own style code, which is what tells 真人 from 漫剧 — plus `can_claim`, `claim_leader_name` and `claim_member_name` under `scope: pool`, where `script_style` is omitted because the pool rows were not measured as carrying it. `prepare_video` returns the whole preview plus its `preview_path`, and `submit_video` returns the claim verdict (`submitted`, `subject_identity_lost`, `reconcile_conflict` or `reconcile_required`) with the claimed `task_id` and a `next` line naming the only safe action. `jubian_model` returns frozen before/after settings and a fingerprint for preview, or per-target `applied`, `stale`, `unknown`, `readback_mismatch` and `not_attempted` outcomes for apply/replay. In fixed recovery mode, `jubian_video_review` also returns the captured review and current local source availability. Settings recovery actions add no model messages or tools. Each tool result stays in the conversation once it is produced. `image_generate_batch` returns `total`, `returned`, `errors` and ordered `results`. Each result has its own key, target identity and ledger outcome; `status: returned` means only that the request returned, while `asset_status: active` or `generated` confirms the generated image is available for review.  `jubian_video subtasks` returns `{ subtasks: { total, rows }, guidance }`. Iterate `subtasks.rows`; `subtasks` is the page object and `total` is the provider's total count. Each row keeps its `parent_task_id`, `status` and `video_url`. The guidance counts only this page's rows whose parent matches the requested task, whose status is `succeeded` or `completed`, and whose URL is nonempty. Running, failed, unidentified and URL-less rows do not count as downloadable; inspect each row's status before continuing a read or reporting failure. The video output schema exposes these fields in the generated PTC return type while preserving other video methods' result fields.  `jubian_storyboard get` returns the saved prompt at `storyboard.model_config.prompt` and the episode ID at `storyboard.snapshot.episodeId`. `create_batch` returns ordered item receipts in `results`; each `data` retains the provider value. A numeric `data` is the new storyboard ID, not an object with an `id` field.

#### Token effect

Retained for the rest of the session. One paged asset or subtask list can be large, so `page_size` and `delivery_resolution` are the model's own levers on result size, and `jubian_media` deliberately returns a path instead of the media itself.

#### KV Cache effect

Append-only: a new tool result is appended after the reusable request prefix and does not invalidate existing KV-cache entries.

### Failures

#### What the model sees

A failed call becomes an error tool result containing the package-authored message from `JubianError`. Required-argument validation and local reference-file reads use `INVALID_ARGUMENT`; missing arguments fail before dispatch. A missing reference file tells the model to verify that the previous step created the image at `image_path`; other read failures direct it to check the path and permissions. Both report that no upload was attempted, without exposing the local path or raw filesystem exception. Envelope-level and reader-level surprises use `CONTRACT_CHANGED`, so that code alone does not say whether a request was sent; the ledger does. Preconditions the caller cannot see in advance, such as a `content_duration_ms` that disagrees with the saved storyboard, also use `CONTRACT_CHANGED`. The provider's own response text and the token never appear in the result.

#### Token effect

Only the retained error result adds tokens; nothing was sent for a failure raised before the request.

#### KV Cache effect

Append-only; the error follows the reusable request prefix and does not invalidate existing KV-cache entries.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits mark where the package is deliberately incomplete or needs the caller's cooperation. They are current constraints, not a task backlog.

- **MediaKit post-processing** — With `mediaKitPostprocess` enabled, Muse Desktop selects a quoted Jubian Yudian route for new erasures, then a quoted Jubian Volcengine route, then the [Muse account gateway](../../../services/muse-accounts/README.md#mediakit-post-processing-pilot). Explicit Jubian models and verified-free requests use Jubian. Select `erase_provider=muse_gateway` for gateway erasure. Check a finished clip before requesting another route for residual subtitles. After a confirmed gateway rejection, use the original key and a different verified route. Eligible 720p and 1080p enhancement still prefers the gateway. For an accepted or unconfirmed MediaKit job, pass `processing_job_key` to `jubian_media status` or `download_processed`. After an upgrade, old gateway bindings identify earlier attempts on the same source. Reconcile the original key and processing job before switching. Erasure admission is serialized per original task across caller keys. A different route must reconcile the previous gateway or Jubian operation; unknown acceptance retains the original attempt. Newly recorded Jubian erasures expose the accepted operation ID on replay. A recorded Jubian fallback stays on its original ledger key on restart, including when the gateway is offline. A completed gateway erasure download binds its original project, task, source URL digest and processing key when the pre-dispatch record exists.
- **Model settings are not a remote transaction** — plan claims are serialized across ledger instances and cooperating local Host processes sharing one resolved root. Immediate rereads detect prior edits, but the provider offers no conditional PUT to exclude a write racing after that read. Errors stop the batch without rollback; preserve the ledger and reconcile before creating another plan. Project/episode lists exceeding 40 pages fail rather than apply a partial scope.
- **The local project cap is not human-owned approval** — the ledger refuses a paid call without a fitting manual or drama-settings ceiling and serializes reservations through a local cross-process writer lock, but an agent with filesystem write access can edit those documents. Older implementations without that lock and separate hosts do not participate. A teammate deployment needs independently enforced owner policy before it permits paid calls. Free library writes such as `rename`, `create_folder` and `move` still change what a person reads in the console; their description asks for consent but the row does not enforce it.
- **A category cannot be corrected without regenerating the asset** — the library writes rename and move an asset; none of them changes its `assetType`. An asset created under the wrong category keeps that category, and the index reports it under `category_mismatches` rather than offering a fix.
- **The workspace build does not regenerate the bundle the loader imports** — `pnpm run build:lib:host` emits this package's TypeScript into `lib/types/`, but a deployment that loads the package from a working copy keeps running the previous `lib/index.js` until `pnpm exec tsdown --config packages/jubian/tool-jubian/tsdown.config.ts` rewrites it and the host restarts. Restarting alone changes nothing, and TypeScript-only edits look applied while the running host still executes the old bundle.
- **`move` and `rename` take a material id, not a parent asset id** — the console's own rename and move are `PUT /aigc/material/reName` and `PUT /aigc/material/move`, whose `id`/`ids` are the material row's identifier, the `material_id` `jubian_asset` `materials` returns. Passing a parent `asset_id` there reaches the provider as an unknown row, which comes back as one of the stable failure codes rather than as a distinguishable "no such material".
- **The organization index reads the personal library's folders only** — the tree read runs with `assetScopeType=2`, the scope the console opens on. Folders created in the team library are not in the index; `create_folder` and `move` still take an explicit `asset_scope_type` and work in either.
- **A manifest row with an unrecognized `type` fails the whole index** — the manifest is the episode map, so one unreadable row stops the call rather than producing an index that silently omits an asset. The failure names the entry, the field it read and the spellings it accepts, which keeps a clean file from being reported as a row missing `name` or `type`.
- **A rejected read reports the envelope, not the field** — a payload the readers in `@deepseek-ai/dsh-jubian-api` cannot map, like any tolerated envelope layout that still holds an unreadable payload, fails as `CONTRACT_CHANGED`. The transport's own rejection carries a redacted description of the body; a reader's rejection does not, so the way to see what the remote actually sent is the `DSH_JUBIAN_DEBUG_DUMP` file: it records one redacted JSONL line per response, with the envelope layout, status, hash and payload of each call. See [the transport's own page](../jubian/README.md#dumping-responses-on-purpose).
- **The paid image route buys from a row the deployment pins** — the account catalogue can list `gpt-image-2` once per platform at its own price, and the plugin has no rule for choosing between them: with several rows and no pinned row, the call fails while the body is compiled and names every candidate. That is deliberate — a default would spend real money on a platform nobody selected — but it means a new account with a second `gpt-image-2` row turns `image_generate` into a configuration error until somebody pins a row, either on the 短剧 settings page or, in a deployment without that page, in this row's `imagePlatformId`/`imageStandardId`.
- **The picker's rows are live account state, and the stored pin is not** — `jubianImage.routes()` reads the catalogue on every call, while the `drama` section stores whatever row id was chosen. A row that disappears from the catalogue is still stored, and the next paid call fails naming the survivors rather than falling back to one; that is the same failure a wrong pin would produce, and it is the only honest one.
- **A timed-out image readback is an answer, not a failure** — `image_generate` reports `asset_status: timeout` rather than throwing, because the paid write was already accepted and the ledger already records it. Only newly created parents with an accepted provider identity enter this poll; a missing identity or an existing parent's older image stays unverified. The caller still has to re-read the asset; the package cannot know whether a slow provider or a failed generation is behind the deadline.
- **`upload_reference` needs a local `ffmpeg` for a non-conforming image** — the provider's image pipeline requires both edges to be multiples of 16, Node ships no image codec, and this package adds no runtime dependency, so an already-aligned file is uploaded byte for byte while any other file is re-encoded by an external `ffmpeg` resolved from `DSH_JUBIAN_FFMPEG`, `FFMPEG_PATH`, `MUSE_FFMPEG_EXECUTABLE` or `PATH`, in that order. With no `ffmpeg` available the call returns `alignment_required` with the exact target size and uploads nothing at all; it never sends a non-conforming file.
- **A prepared preview is bound to this package's serializer** — the fingerprint hashes this plugin's canonical JSON, so a preview written by the pipeline's Python client and one written here are not interchangeable; each is refused as stale by the other.
- **The MediaKit coefficient is read from an unlabelled catalogue field** — the live catalogue prices MediaKit in `元/分钟(1系数)` and states no coefficient field. Its standards carry `height` 4 for 1080p and 2 for 720p with `width` 0, and the reservation reads that value as the coefficient. No settled MediaKit charge has been compared with it; a regular MediaKit standard without `width` 0 and a positive integer `height` leaves the upscale unquoted. Generative MediaKit reservations are estimates. The provider receipt determines the settled cost.
- **`retry` is gated but not charged-aware** — it reads the parent task and its children before sending anything and refuses a task that has a result file, an active or succeeded child, or a recorded real cost. It cannot see a charge the provider has not written onto the task yet, so a retry after a fresh failure is still the caller's judgement.
- **The endpoint set is transcribed from captured traffic** — every path, query parameter, and request shape lives in `dsh-jubian-api` as captured evidence, not as a published contract. A provider change surfaces as `CONTRACT_CHANGED` or as a field that reads back `null`; verifying a new path needs a fresh capture, so no method here can be treated as schema-versioned. The object-storage signature is the one exception: it is reproduced from the SDK inside the live bundle and verified against the real bucket.
- **An ambiguous outcome is resolved by the ledger, not by the package** — after a timeout the row records `outcome: unknown` and throws. Only the caller can decide whether to re-read with the same key, and nothing reconciles an intent line without a settle line automatically. `submit_video` is the strictest case: it records the ambiguous `PUT`, returns reconciliation guidance, and will not send a second `PUT` for that key under any circumstance.
- **`jubian_media` writes to a local path chosen by the caller** — `output_path` is resolved, its extension is corrected to the downloaded format, and the resulting path is created as needed. The default download overwrites an existing file at that path. Its origin allowlist deliberately excludes the alternate mirror origin that some payload fields return.
- **The provider's `taskExecute` and `terminate` endpoints are not implemented** — the pipeline's own client never calls them, so adding them here would be transcription without evidence. `terminate` remains the obvious gap if a runaway task ever needs stopping.
- **No system-prompt section is registered** — a deployment cannot adjust the model's guidance for these tools without changing the package, and a provider that renames a method leaves the descriptions stale until the package is edited.

Video submission accepts an agent-calculated `estimated_cost_cny` and `estimate_basis` per preview, based on the project model’s current catalogue price and usage or comparable settled costs. Estimates reserve budget and are not settled bills. Batch submission reserves the sum before any PUT. An unknown duration ceiling does not block positive integer durations or authorize changing the selected conversation model.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and undecided directions. It is explicitly non-authoritative — shipped behavior, limits, and rationale live in the sections above.

#### Future: a pre-flight cost estimate for paid writes

`jubian_catalog` `rate` already reads one pricing standard, and `image_generate` snapshots the displayed unit price into its intent line, but no method returns a full estimate for a batch before it is submitted, and the descriptions name no such step. A caller that wants one composes it from catalogue reads today.

#### Future: a reconciliation read over the ledger

Nothing reads the ledger back. A command that lists intent lines without a settle line would answer "what is still unknown" without a hand-written scan of `<ledgerRoot>/YYYY-MM-DD.ndjson`, but no such surface exists yet.

</details>
