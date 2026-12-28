/**
 * Every Jubian tool method, as a plain async function over an injected client.
 *
 * Write methods run under the ledger and require the caller's `idempotency_key`:
 * a key that already has a record returns that record instead of sending a
 * second paid request, which is the only honest answer to "did that timeout
 * already charge me?".
 *
 * Read methods never touch the ledger. Three of them are worth naming here
 * because their HTTP verbs lie: `subtasks` is a POST that only reads,
 * `confirm_casting` is a GET that changes provider state, and `prepare_video`
 * writes only a local preview file while reading everything it needs.
 * `generate` routes to native preparation or submission; its historical keys
 * return only the original ledger record without querying the provider.
 */
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { downloadedMediaPath, downloadOriginal, resumeMediaDownload } from './media-download.ts'
import type { JubianClient, JubianLedger, ProjectBudget } from '@deepseek-ai/dsh-jubian'
import { centsOf, JubianError, readProjectBudget } from '@deepseek-ai/dsh-jubian'
import { authenticationMethod } from './auth.ts'
import { withEraseAttempt, type EraseAttempt, type ErasureOutcome } from './erase-attempt.ts'
import {
  MODEL_TASK_TYPES as TASKS, FAILED_STATUSES, SUCCESS_STATUSES, buildImageRequest, buildSubtitleEraseRequest,
  buildVideoUpscaleRequest, readAssetListEntries, readAssetPage, readEpisodes, readGeneratedImage,
  readImageDisplayPrice, readImageGeneration, readMaterialList, readModels, readScript, readStoryboard, readStoryboardPage, readSubtaskPage,
  readTaskList, readTaskPage, readSubtitleTaskId, readUpscaleTaskId, needsUpscale, requestedImageStyle, resolveImageModel,
  resolveProjectImageStyle,
  validateImageRequestInput, responseRecords, videoDurationRange, wireText,
  withGenerationDisabled,
} from '@deepseek-ai/dsh-jubian-api'
import { AUTOMATIC_ERASE_MODEL, MEDIAKIT_UPSCALE_MODEL, resolvePostProcessModel, SUBTITLE_ERASE_MODELS } from '@deepseek-ai/dsh-jubian-api'
import type { ImageAspectRatio, ImageModelSelection, ImageModelSelectors, ImageStyle, MediaKind,
  SubjectSelectionRequest } from '@deepseek-ai/dsh-jubian-api'
import { estimatedYuan } from './gateway-video.ts'
import { bindDirectOrder, type DirectItem, type DirectHost, type DirectOrder } from './direct-payment.ts'
import { positiveInteger, prepareVideoMethod, recoverVideoSubmission, resolveGenerateMethod, selectAssetsMethod, submitVideoBatchMethod, submitVideoMethod, validateProjectBinding } from './native.ts'
import type { VideoBatchItem, VideoBatchOptions } from './native.ts'
import { createFolderMethod, moveMethod, renameMethod } from './folders.ts'
import { composedAssetName, resolveNaming, taskPrefix } from './naming.ts'
import { ASSET_CATEGORY_TYPES } from './naming.ts'
import { requireAssetNameLength } from './naming.ts'
import type { AssetNameLimit } from './naming.ts'
import type { AssetCategory, Naming } from './naming.ts'
import { sessionLocalPath, uploadAudioReferenceMethod, uploadReferenceMethod } from './reference.ts'
import type { ReferenceUploadDeps } from './reference.ts'
import { bodyHash, estimatedCostReservation, need, recordedWriteBudget, requireKey, withProviderBilling,
  writeUnderLedger, type WriteBudgetReceipt } from './write.ts'
import { settleImageTask, settleLinkedTask, settleTaskRows, type SettledCharge } from './billing.ts'
import { storyboardEditMethod } from './storyboard-edit.ts'
import { storyboardCreateReadback } from './storyboard-create-readback.ts'
import { defaultProjectInventoryLimits, productionRows } from './project-inventory.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'
import { storyboardDeleteMethod } from './storyboard-delete.ts'
import { resolveDeletionTaskScanOptions } from './storyboard-delete-tasks.ts'
import type { DeletionTaskScanOptions } from './storyboard-delete-tasks.ts'
import { storyboardAudioMethod } from './storyboard-audio.ts'
import { getAudioAsset, listAudioAssets } from './audio-asset-read.ts'
import { audioAssetDeleteMethod, resolveAudioReferenceScanOptions } from './audio-asset-delete.ts'
import type { AudioReferenceScanOptions } from './audio-asset-delete.ts'
import { registerAudioAsset } from './audio-asset-register.ts'
import { registerImageAsset, resolveAssetRegistrationScanOptions, type AssetRegistrationScanOptions } from './asset-register.ts'
import { readUpscaleQuote } from './upscale-price.ts'
import { readSubtitleEraseQuote } from './subtitle-price.ts'
import type { VoiceCoordinator } from './voice-coordination.ts'
import type { SelectedVideoOption } from './native.ts'
import { readVideoSources, resolveVideoSourceOptions } from './video-sources.ts'
import { reconcileEpisodeDownloads, resolveEpisodeDownloadOptions, type EpisodeDownloadOptions } from './episode-downloads.ts'
import type { HistoricalVideoSourceEvidence, VideoSourceOptions } from './video-sources.ts'
import { createImageReferenceResolver, resolveImageReferenceScanOptions, unknownIdentityReference } from './image-continuity.ts'
import type { ImageReferenceResolution, ImageReferenceScanOptions } from './image-continuity.ts'
import type { CharacterReferenceQaGenerationPreparation } from './character-reference-qa-bridge.ts'
import type { CardCheck, CardReads } from './card-reads.ts'
import { publishAssetMethod, type AssetPublishItem, type AssetPublishMethodOptions } from './asset-publish.ts'
import { IMAGE_POLICY_RESTART_NOTE, allowedImageCatalogue, filterImageCatalogue, isFixedImagePriceUnit,
  type ImageCatalogueFilter, type ImageRouteIdentity } from './image.ts'

export { bodyHash, writeUnderLedger } from './write.ts'
export type { WriteOutcome } from './write.ts'

/** Arguments as the tool layer receives them, already schema-validated. */
export interface MethodArgs {
  /** Exact audio-library asset reviewed in the deletion preview. */
  checked_audio_asset_id?: number
  /** Final ordered native audio references on an existing storyboard, with optional verified audio_asset_id. */
  audio_references?: Record<string, unknown>[]
  /** Exact audio-edit preview fingerprint reviewed before applying. */
  expected_fingerprint?: string
  /** IDs the agent reviewed in the frozen deletion preview. */
  checked_storyboard_ids?: number[]
  /** Why these exact cards are within the user's authorized cleanup. */
  delete_reason?: string
  /** Explicit authorization that also covers associated generated media. */
  include_generated_media?: boolean
  /** User's authorization for the target scope. */
  authorization_basis?: string
  method: string
  /** Independently keyed, fully prepared free storyboard creations for one project. */
  storyboards?: { idempotency_key: string; body?: Record<string, unknown>; body_path?: string }[]
  /** Explicit existing-card changes for one frozen free edit batch. */
  edits?: { storyboard_id: number; changes: Record<string, unknown> }[]
  /** `jubian_model preview`: exact remote scope and partial model intent. */
  scope?: 'storyboards' | 'episodes' | 'project'
  /** Exact remote card IDs for model changes or inspected deletion. */
  storyboard_ids?: number[]
  episode_ids?: number[]
  changes?: Record<string, unknown>
  idempotency_key?: string
  /** Required catalogue category for models; optional positive task-type filter for tasks. */
  task_type?: number
  standard_id?: number
  script_id?: number
  page_num?: number
  page_size?: number
  asset_id?: number
  material_id?: number
  storyboard_id?: number
  /** Remote episode ID (from `jubian_catalog episodes`), not the episode number. */
  episode_id?: number
  /** Local folder whose `jubian_media` download receipts an episode reconciliation reads. */
  download_dir?: string
  task_id?: number
  asset_name?: string
  asset_type?: number
  /** Shared audio registration's stable character identity; supplied together with voice_period_id. */
  character_id?: string
  /** Host-managed public-library authorization; never carries a path, object key, or reference URL. */
  character_reference?: CharacterReferenceQaToolBinding
  /** Shared audio registration's explicit life period; costume changes keep this value. */
  voice_period_id?: string
  /** `jubian_asset register`: the existing image or audio URL the new asset will reference. */
  asset_url?: string
  /** `jubian_asset publish_batch`: uploaded images, each with its own key. */
  publications?: AssetPublishItem[]
  prompt?: string
  /** `image_generate_batch`: independently keyed image requests for one project. */
  items?: ImageBatchItem[]
  /** `submit_video_batch`: frozen video previews, each with its own fingerprint key. */
  video_previews?: VideoBatchItem[]
  /** Agent-computed CNY reservation for a single storyboard submission. */
  estimated_cost_cny?: string
  /** Current price and usage assumptions supporting the reservation. */
  estimate_basis?: string
  /**
   * The person's own words asking to send again: a package 剧变 refused for an insufficient balance, or, with
   * `erasure_fallback_for_key`, an erasure whose previous attempt ended without a result.
   */
  resubmit_basis?: string
  /** Optional override for the declared or saved project image style. */
  image_style?: ImageStyle
  /** Exact live image specification, used when ratio and resolution are ambiguous. */
  image_spec_id?: number
  image_model_id?: string
  image_resolution?: string
  /** One-call platform choice; omitted calls use the configured or saved route. */
  image_platform_id?: string
  /** `image_generate`: requested image ratio; omitted calls retain 16:9. */
  image_aspect_ratio?: ImageAspectRatio
  references?: string[]
  parent_asset_id?: number
  content_duration_ms?: number
  model_id?: string
  platform_id?: string
  resolution?: string
  erase_mode?: 'automatic' | 'region'
  /**
   * The previous erasure key of the same source, when the person asked to erase it again after that attempt ended
   * without a result; requires `resubmit_basis`.
   */
  erasure_fallback_for_key?: string
  /** `erase_subtitle`: require the exact live zero-price route before submission. */
  only_if_verified_free?: boolean
  task_name?: string
  first_result_id?: number
  parent_result_id?: number
  video_url?: string
  duration?: number
  video_width?: number
  video_height?: number
  subtitle_box?: { zimuLeft: number; zimuTop: number; zimuWidth: number; zimuHeight: number }
  body?: Record<string, unknown>
  /** `create`: UTF-8 JSON file containing the complete frozen request body. */
  body_path?: string
  media_url?: string
  media_kind?: MediaKind
  output_path?: string
  /** Reuse a SHA-verified local download of the exact same URL. */
  resume?: boolean
  /** The resolution the caller intends to deliver, e.g. `1080p`; drives the needs_upscale verdict. */
  delivery_resolution?: string
  /** `upload_reference`: the local image file to normalize and upload. */
  image_path?: string
  /** `upload_audio`: a measured short PCM WAV voice sample. */
  audio_path?: string
  /** Native preparation/submission, including `generate`: the directory holding `project_config.json`. */
  project_dir?: string
  /** `submit_video` or submitting `generate`: the prepared preview file to bind the submission to. */
  preview_path?: string
  /** `select_assets`: the ordered `material_key`/parent `asset_id` pairs to save. */
  selections?: SubjectSelectionRequest[]
  /**
   * Episode an asset name or a task name is prefixed with: a number (`5` or `05`) or the
   * configured series label. Omitting it leaves every name exactly as the caller wrote it.
   */
  episode?: string
  /** `image_generate`: the category segment {@link composedAssetName} writes; required with `episode`. */
  asset_category?: AssetCategory
  /** `erase_subtitle` / `upscale`: package number inside the episode, as in `EP05-P3`. */
  package_number?: string
  /** `create_folder`: the folder's name, such as `EP05`. */
  folder_name?: string
  /** `create_folder`: parent folder; the category library's root when omitted. */
  parent_id?: number
  /** `create_folder` / `move`: 1 team library, 2 personal library. */
  asset_scope_type?: number
  /** `create_folder` / `move`: 1 character, 2 scene, 3 prop — the same number as `asset_type`. */
  root_category_type?: number
  /** `move`: the material rows to move. */
  material_ids?: number[]
  /** `move`: destination folder, or the category number to move back to the library root. */
  target_folder_id?: number
}

/** Model-supplied identities the Host must re-read before a managed reference side effect. */
export interface CharacterReferenceQaToolBinding {
  authorization_id?: string
  authorization_version?: number
  character_id?: string
  catalog_asset_id?: string
  image_sha256?: string
  managed_reference_id?: string
}

/** One paid image request within a batch; the project identity belongs to the batch. */
export interface ImageBatchItem {
  idempotency_key?: string
  asset_name?: string
  asset_type?: number
  asset_category?: AssetCategory
  episode?: string
  prompt?: string
  /** This item's optional image style override. */
  image_style?: ImageStyle
  image_spec_id?: number
  image_model_id?: string
  image_resolution?: string
  image_platform_id?: string
  /** Overrides the batch's image ratio. */
  image_aspect_ratio?: ImageAspectRatio
  references?: string[]
  parent_asset_id?: number
}

/** Resolved bounds for a batch of independent paid image requests. */
export interface ImageBatchOptions {
  readonly concurrency: number
  readonly maxItems: number
}

/**
 * Resolve and validate the deployment's batch limits before accepting calls.
 * @param config - Optional concurrency and item-count limits from plugin configuration.
 * @returns Validated limits for submission and readback workers.
 */
export function resolveImageBatchOptions(config: {
  imageBatchConcurrency?: number
  imageBatchMaxItems?: number
} = {}): ImageBatchOptions {
  const concurrency = config.imageBatchConcurrency ?? 3
  const maxItems = config.imageBatchMaxItems ?? 12
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8
    || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 100) {
    throw new JubianError('INVALID_ARGUMENT', 'imageBatchConcurrency must be 1..8 and imageBatchMaxItems must be 1..100')
  }
  return { concurrency, maxItems }
}

/**
 * Resolve free storyboard batch limits before registering the tool.
 * @param config - Deployment concurrency and request-count limits.
 * @returns Validated bounds; all items are prepared before any remote write.
 */
export function resolveStoryboardBatchOptions(config: {
  storyboardBatchConcurrency?: number
  storyboardBatchMaxItems?: number
} = {}): ImageBatchOptions {
  const concurrency = config.storyboardBatchConcurrency ?? 4
  const maxItems = config.storyboardBatchMaxItems ?? 1000
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8
    || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 1000) {
    throw new JubianError('INVALID_ARGUMENT', 'storyboardBatchConcurrency must be 1..8 and storyboardBatchMaxItems must be 1..1000')
  }
  return { concurrency, maxItems }
}

/**
 * Everything the paid image path takes from outside the transport.
 *
 * `selection` pins which of several `gpt-image-2` catalogue rows this deployment
 * buys from. The readback fields bound the wait for the asset's image to exist,
 * and the clock and sleep are injectable so the timeout path is testable without
 * spending three minutes of wall clock.
 */
export interface ImageMethodOptions {
  /** Exact catalogue rows permitted by this deployment. */
  allowedStandardIds?: readonly number[]
  /** Additional exact routes with live per-image pricing permitted by this deployment. */
  allowedRoutes?: readonly ImageRouteIdentity[]
  /** Deployment image selection; explicit per-call models replace it. */
  selection?: ImageModelSelection
  /** Total budget for reaching `hsAssetStatus === 'Active'`, in milliseconds. */
  activeTimeoutMs?: number
  /** Delay between readback polls, in milliseconds. */
  pollIntervalMs?: number
  /** Clock used for the readback budget. */
  now?: () => number
  /** Sleep between readback polls. */
  sleep?: (ms: number) => Promise<void>
}

/** A partial override inherits the actual model or channel of a saved price row. */
function imageSelection(args: { image_model_id?: string; image_platform_id?: string; image_resolution?: string; image_spec_id?: number },
  configured: ImageModelSelection | undefined, catalogue: unknown, options: ImageMethodOptions | undefined): ImageModelSelection {
  let saved = configured ?? {}
  const { image_model_id: modelId, image_platform_id: platformId } = args
  const partialOverride = (modelId === undefined) !== (platformId === undefined)
  if (partialOverride && saved.standardId !== undefined && (saved.modelId === undefined || saved.platformId === undefined)
    && (platformId !== undefined || saved.platformId === undefined)) {
    const rows = readModels(imageSubmissionCatalogue(catalogue, options, saved))
    const pinned = rows.filter(row => Number(row.id ?? row.standardId) === saved.standardId)
    const [row] = pinned
    if (pinned.length !== 1 || typeof row?.modelId !== 'string' || typeof row.platformId !== 'string') {
      throw new JubianError('CONTRACT_CHANGED', 'The saved image route could not be identified; specify both image_model_id and image_platform_id')
    }
    saved = { ...saved, modelId: row.modelId, platformId: row.platformId }
  }
  const base = modelId === undefined || modelId === saved.modelId ? saved : { modelId }
  const platform = platformId === undefined || platformId === base.platformId ? base
    : { ...(base.modelId === undefined ? {} : { modelId: base.modelId }), platformId }
  return { ...platform, ...(args.image_spec_id === undefined ? {} : { videoStandardId: args.image_spec_id }),
    ...(args.image_resolution === undefined ? {} : { resolution: args.image_resolution }) }
}

/** Whether a catalogue row carries every identifier the selection names. */
function selectsRow(selection: ImageModelSelection, standardId: unknown, modelId: unknown, platformId: unknown): boolean {
  return (selection.standardId === undefined || Number(standardId) === selection.standardId)
    && (selection.modelId === undefined || modelId === selection.modelId)
    && (selection.platformId === undefined || platformId === selection.platformId)
}

/**
 * Refuse a selection only the deployment policy's left-out rows match, naming the config fields
 * and the restart a change needs, instead of the resolver's bare missing-row failure.
 */
function refuseExcludedSelection(filter: ImageCatalogueFilter, selection: ImageModelSelection): void {
  if (selection.standardId === undefined && selection.modelId === undefined && selection.platformId === undefined) return
  const matched = filter.excluded.filter(row => selectsRow(selection, row.standard_id, row.model_id, row.platform_id))
  // A restricted catalogue keeps only rows with their own id, so `standardId` needs no fallback here.
  if (matched.length === 0 || readModels(filter.kept).some(row =>
    selectsRow(selection, row.id, row.modelId, row.platformId))) return
  const rows = matched.map(row => [['standardId', row.standard_id], ['modelId', row.model_id], ['platformId', row.platform_id]]
    .filter(([, value]) => value !== null).map(([name, value]) => `${name}=${value}`).join(' ')
    + ` (${row.excluded_by.join(', ')}: ${row.reason})`).join(' | ')
  throw new JubianError('CONTRACT_CHANGED', `The selected image catalogue row is left out by this Muse's deployment config: ${rows}.`
    + ` Pick a permitted row from jubian_catalog models task_type=2, or add this row to the config; ${IMAGE_POLICY_RESTART_NOTE}`)
}

/** Additional routes require a channel or row choice so model-only calls keep their existing route. */
function imageSubmissionCatalogue(value: unknown, image: ImageMethodOptions | undefined,
  selection: ImageModelSelection): unknown {
  const filter = filterImageCatalogue(value, image?.allowedStandardIds, image?.allowedRoutes)
  refuseExcludedSelection(filter, selection)
  if (image?.allowedRoutes !== undefined && selection.platformId === undefined && selection.standardId === undefined) {
    const narrowed = allowedImageCatalogue(value, image.allowedStandardIds ?? [], undefined)
    const { modelId } = selection
    if (modelId !== undefined && !readModels(narrowed).some(row => row.modelId === modelId)
      && readModels(filter.kept).some(row => row.modelId === modelId)) {
      throw new JubianError('CONTRACT_CHANGED', `${modelId} is permitted only through imageAllowedRoutes;`
        + ' name image_platform_id or pin one catalogue row')
    }
    return narrowed
  }
  return filter.kept
}

/**
 * The image catalogue a read returns: the permitted rows, plus every row the deployment
 * policy left out with the config fields that left it out.
 */
function imageCatalogueRead(value: unknown, allowedImageStandards: readonly number[] | undefined,
  allowedImageRoutes: readonly ImageRouteIdentity[] | undefined): Record<string, unknown> {
  const { kept, excluded } = filterImageCatalogue(value, allowedImageStandards, allowedImageRoutes)
  if (excluded.length === 0) return { models: readModels(kept) }
  return { models: readModels(kept), excluded_models: excluded,
    excluded_note: `${excluded.length} catalogue rows are left out by this Muse's deployment config. ${IMAGE_POLICY_RESTART_NOTE}` }
}

/** The seams a method needs besides the provider transport, injectable for tests. */
export interface MethodDeps {
  /** Effective Session directory used for creation when it contains a project binding. */
  creationWorkspaceDir?: string | undefined
  /** The calling Session's working directory; relative local file arguments name files in it. */
  sessionDirectory?: string | undefined
  /** Bounded read-only discovery of existing sources on an original card. */
  videoSources?: VideoSourceOptions
  /** Estimate video preparation from the same 剧变 catalogue used to resolve its model. */
  directOnly?: boolean
  /** Call-scoped direct authorization, never taken from model arguments. */
  directHost?: DirectHost | undefined
  /** The same direct operation while a batch prepares and sends each item. */
  directOrder?: DirectOrder | undefined
  /** Bounds for the read-only per-episode download reconciliation. */
  episodeDownloads?: EpisodeDownloadOptions
  recordHistoricalVideoSources?: (rows: readonly HistoricalVideoSourceEvidence[]) => void
  /** Shared project inventory bounds for complete free-storyboard creation readback. */
  projectInventoryLimits?: { pageSize: number; pageLimit: number }
  /** Foreground cancellation for provider reads and reservation. */
  signal?: AbortSignal
  /**
   * Ends image readback polling early, normally when the user sends a message; the accepted paid request keeps
   * generating and the result reports `still_running` with its asset ID.
   */
  release?: AbortSignal
  /** Complete project inventory bounds for omitted character regeneration references. */
  imageReferenceScan?: ImageReferenceScanOptions
  /** Batch-owned resolved references, retained unchanged for the fresh paid request. */
  preparedImageReference?: ImageReferenceResolution
  /** Resolved complete task-history inspection limits before deleting storyboards. */
  deletionTaskScan?: DeletionTaskScanOptions
  /** Resolved advisory term list and result bounds for complete card prompts. */
  promptRiskReview?: PromptRiskReviewOptions
  /** Check the current conversation choice immediately before reserving new video charges. */
  assertVideoModel?: (model: Record<string, unknown>) => void
  /** Model chosen by the calling Session for selection readback. */
  selectionVideoModel?: SelectedVideoOption | undefined
  /** Host watch fence before a native paid video PUT. */
  beforeVideoSend?: (key: string) => Promise<void>
  /** Current Muse account's exclusive shared voice-registration provider. */
  voiceCoordinator?: VoiceCoordinator
  /** Resolved complete-reference inspection limits before deleting audio assets. */
  audioReferenceScan?: AudioReferenceScanOptions
  /** Resolved complete inventory limits for uploaded image registration. */
  assetRegistrationScan?: AssetRegistrationScanOptions
  /** The calling conversation's card reads; card writes are refused when the card changed since this conversation read it. */
  cardReads?: { store: CardReads; reader: string }
  /** Publication of uploaded images: review timing, inventory bounds and batch limits; names use the asset-name ceiling. */
  publish?: Omit<AssetPublishMethodOptions, 'checkName' | 'scan'>
  /** Local reference upload: transport, re-encode, clock and `ffmpeg` path. */
  reference?: ReferenceUploadDeps
  /** Paid image generation: the pinned catalogue row and the post-write readback budget. */
  image?: ImageMethodOptions
  /** One live image catalogue reused by all items after batch-wide row selection. */
  imageCatalogue?: unknown
  /** Naming choices; defaults to the convention's own defaults when omitted. */
  naming?: Naming
  /** The deployment's asset-name ceiling; absent enforces none. */
  assetNameLimit?: AssetNameLimit | undefined
  /** Resolved image batch limits. */
  imageBatch?: ImageBatchOptions
  /** Bounded paid storyboard submission after a whole-batch preflight. */
  videoBatch?: VideoBatchOptions
  /** Resolved concurrency and size limits for free storyboard creation. */
  storyboardBatch?: ImageBatchOptions
  /** Batch submission returns before asset polling so every item can start promptly. */
  deferImageReadback?: boolean
  /** Host-private one-shot authorization and reference URL for one managed Catalog image. */
  characterReferenceGeneration?: CharacterReferenceQaGenerationPreparation
}

/** Read the task's parent identity before its generated child results. */
async function taskAndSubtasks(client: JubianClient, taskId: number, order: 'provider' | 'newest') {
  const task = readTaskPage((await client.request({
    method: 'GET', path: `/admin/aigc/video/task/${taskId}` })).data)
  const page = readSubtaskPage((await client.request({ method: 'POST',
    path: order === 'newest'
      ? '/admin/aigc/video/task/sub/list?orderByColumn=createTime&orderBy=desc'
      : '/admin/aigc/video/task/sub/list', body: { aigcVideoTaskId: taskId } })).data)
  return { task, page }
}

/**
 * How one erasure task ended, from its task row and child results: a successful child or task wins, then any task or
 * child still moving, then a terminal failure; anything else, or a read that fails, is unreadable.
 * @param client - Provider transport for the two reads.
 * @param taskId - The erasure task the provider accepted.
 * @returns The outcome an erasure retry is judged by.
 */
async function erasureOutcome(client: JubianClient, taskId: number): Promise<ErasureOutcome> {
  let read: Awaited<ReturnType<typeof taskAndSubtasks>>
  try { read = await taskAndSubtasks(client, taskId, 'provider') }
  catch (_error) { return 'unreadable' } // An unread task is never taken as failed.
  const status = (value: string | null | undefined) => (value ?? '').trim().toLowerCase()
  const own = status(read.task.status)
  if ((SUCCESS_STATUSES as readonly string[]).includes(own)
    || read.page.rows.some(row => row.video_url !== null || (SUCCESS_STATUSES as readonly string[]).includes(status(row.status)))) return 'succeeded'
  if (ACTIVE_STATUSES.includes(own) || read.page.rows.some(row => ACTIVE_STATUSES.includes(status(row.status)))) return 'running'
  return (FAILED_STATUSES as readonly string[]).includes(own) ? 'failed' : 'unreadable'
}

/** Resolve the selected media version and provider identities for paid video processing. */
async function taskMediaRequest(client: JubianClient, taskId: number, fallbackScriptId: number | undefined,
  version: 'original' | 'current') {
  const { task, page } = await taskAndSubtasks(client, taskId, version === 'current' ? 'newest' : 'provider')
  const source = version === 'current'
    ? page.rows.find(row => row.video_url !== null && (row.status === null
      || (SUCCESS_STATUSES as readonly string[]).includes(row.status.trim().toLowerCase())))
    : page.rows.find(row => row.video_url !== null) ?? page.rows[0]
  if (source === undefined) throw new JubianError('CONTRACT_CHANGED')
  const sourceUrl = version === 'current' ? source.video_url : source.base_video_url ?? source.video_url
  if (sourceUrl === null || source.duration_seconds === null) throw new JubianError('CONTRACT_CHANGED')
  return { task, media: {
    scriptId: need(task.script_id ?? fallbackScriptId, 'script_id'),
    episodeId: need(task.episode_id ?? undefined),
    episodeCount: task.episode_count ?? 1,
    firstResultId: need(source.first_result_id ?? source.subtask_id),
    parentResultId: source.parent_result_id ?? source.first_result_id ?? source.subtask_id,
    duration: source.duration_seconds,
    videoUrl: sourceUrl,
  } }
}

/**
 * Model-visible explanation of the stored generation flag, used by the tool description and both creation results.
 * The provider stores `isGenerate=1` on every storyboard it holds, so a created card reads back 1 although creation sent 0.
 */
export const STORED_GENERATION_FLAG_NOTE = '剧变对每张分镜卡都存 isGenerate=1，含刚建、从未生成的卡，创建时提交的 0 读回也是 1；'
  + 'is_generate 不表示卡生成过或会被生成。用户要在剧变网页上批量生成时，提醒先核对勾选范围。'

/** Provider statuses that mean a task is still moving and a retry would race it. */
const ACTIVE_STATUSES = ['submit', 'submitted', 'pending', 'queued', 'running', 'processing']

/** Default time allowed for a generated image readback. */
const IMAGE_ACTIVE_TIMEOUT_MS = 180_000

/** Default readback poll interval. */
const IMAGE_ACTIVE_POLL_MS = 3_000

/**
 * What one `image_generate` readback concluded.
 *
 * `generated` identifies one active, unselected image candidate before its parent
 * has been confirmed. The five incomplete states are distinct facts:
 * `failed` saw a terminal asset status, `timeout` ran out of
 * budget, `still_running` stopped waiting because the user sent a message,
 * `replayed` sent nothing at all, and `unverified` could not verify
 * this generation even when its requested parent asset is known.
 */
type ImageAssetStatus = 'active' | 'generated' | 'failed' | 'timeout' | 'still_running' | 'replayed' | 'unverified'

/** Separate the paid submission from the later image readback. */
function imageGenerationStatus(outcome: string, replayed: boolean, status: ImageAssetStatus):
'submitted_pending' | 'succeeded' | 'failed' | 'reconciliation_required' {
  if (replayed || outcome !== 'accepted') return 'reconciliation_required'
  if (status === 'active' || status === 'generated') return 'succeeded'
  if (status === 'failed') return 'failed'
  return 'submitted_pending'
}

/** One post-write readback, as the tool result carries it. */
interface ImageReadback {
  status: ImageAssetStatus
  material_id: number | null
  image_url: string | null
  observed_status: string | null
  waited_ms: number
  error: string | null
  /** Provider task the generated-image row named, when the readback read one. */
  task_id: number | null
}

/** Preserve the provider's classified terminal failure without exposing its raw message. */
function failedImageReadback(generation: NonNullable<ReturnType<typeof readImageGeneration>>, waitedMs: number): ImageReadback {
  const task = generation.task_id ?? '未提供'
  const error = generation.error_code === 'reference_limit'
    ? `原生图任务${task}已失败：最多${generation.max_reference_images}张参考图。请修正引用数量。`
    : generation.error_code === 'content_refused'
      ? `原生图任务${task}已被供应商内容审核拒绝；不要原样重复提交。`
      : generation.error_code === 'insufficient_credits'
        ? `原生图任务${task}已因供应商额度不足失败；先由用户处理额度，不能自动重投。`
        : `原生图任务${task}已失败：供应商报告生成失败。原请求不可继续等待。`
  return { status: 'failed', material_id: null, image_url: null, observed_status: 'failed', waited_ms: waitedMs, error,
    task_id: generation.task_id }
}

/**
 * Report the ledger charges a task read just recorded, under one field the agent can read.
 * @param settled - Charges written by {@link settleTaskRows}.
 * @returns `{ budget_settled }`, or nothing when no charge was written.
 */
function settledField(settled: readonly SettledCharge[]): { budget_settled?: readonly SettledCharge[] } {
  return settled.length === 0 ? {} : { budget_settled: settled }
}

/**
 * Attach the task an accepted processing request created to its ledger record.
 * @param ledger - The write-path ledger.
 * @param key - The request's idempotency key.
 * @param taskId - Task ID from the acceptance response, or null when the response named none.
 */
async function linkAcceptedTask(ledger: JubianLedger, key: string | undefined, taskId: string | null): Promise<void> {
  if (taskId !== null) await ledger.linkTasks(requireKey(key), [positiveInteger(taskId)])
}

/** One readback with nothing read and one reason why. */
function unread(status: 'replayed' | 'unverified', error: string): ImageReadback {
  return { status, material_id: null, image_url: null, observed_status: null, waited_ms: 0, error, task_id: null }
}

/** How to keep a finished image locally: 剧变's image links can end in .jpg while the file is a PNG. */
const SAVE_IMAGE = '要存到本地，用 jubian_media download（media_kind=image）下载 image_url，以返回的 path 为准：'
  + '后缀按文件实际格式定，链接上的后缀可能和内容不符。'

/**
 * The one instruction that matches what the readback actually established.
 * @param readback - The readback outcome.
 * @param assetId - Accepted asset ID, when the provider returned one.
 * @returns Caller-facing guidance naming the only safe next action.
 */
function imageNext(readback: ImageReadback, assetId: number | null, requestedParentId?: number): string {
  switch (readback.status) {
    case 'active':
      return '生成图已就绪：material_id 是可用于 confirm_casting 的生成材质 ID，image_url 是这张生成图。'
        + `此时再落盘或审核，才不会拿到一个空资产。${SAVE_IMAGE}`
    case 'generated':
      return '候选图片已生成且材质 Active，父资产尚未确认出演。先查看 image_url，审核通过后用 material_id '
        + `正常 confirm_casting，再回读父资产与已采用材质；不要重新付费生图。${SAVE_IMAGE}`
    case 'failed':
      return '提供方已判为失败，不会再有本次生成图；先核对失败原因、费用与授权，'
        + '不要自动换 key 重投。同一个 key 不会再次发送。'
    case 'timeout':
      return '请求已受理并记入本地账本（outcome=accepted），供应商实际扣费仍待核对；不要换 key 重投。'
        + `只读查询新资产 ${assetId} 的 get/generated_image，核对本次任务和候选图。`
    case 'still_running':
      return '用户发来了新消息，回读已提前结束；请求已受理并记入本地账本（outcome=accepted），图片仍在生成。'
        + `先回复用户，之后只读查询新资产 ${assetId} 的 jubian_asset get/generated_image 续读；不要换 key 重投。`
    case 'replayed':
      if (requestedParentId !== undefined) return `本次是重放，没有发送请求。原请求针对现有资产 ${requestedParentId}；`
        + '只读查询该资产的 generated_image，核对本次新增任务与材质，不能把旧图当作本次结果。'
      return '本次是重放，没有发送请求；原回执没有资产 ID。只能依据原请求的精确任务/资产身份只读对账，'
        + '不能用同名历史资产认领本次结果，也不要换 key 重投。'
    case 'unverified':
      if (requestedParentId !== undefined) return `受理请求针对现有资产 ${requestedParentId}，`
        + '但尚未核实本次新任务和新材质。只读查询该资产的 generated_image；旧的 Active 材质不证明重生成功。'
        + '未确认前不要落盘、宣称出图或换 key 重投。'
      return assetId === null
        ? '受理回执没有资产 ID，生成结果尚未归属本次请求。保留原幂等键与响应摘要，'
          + '仅凭精确任务/资产身份只读对账；同名历史资产不是本次结果。无法证明归属就停止，'
          + '不要落盘或宣称本次出图，也不要换 key 重投。'
        : `尚未确认生成图：用 jubian_asset get 和 generated_image 查询 parent_asset_id=${assetId}；`
          + '确认前不要落盘，也不要换 key 重投。'
  }
}

/**
 * Return the only safe continuation for an isolated QA reference generation.
 * @param readback - The provider readback outcome.
 * @param assetId - Accepted asset ID, when the provider returned one.
 * @returns QA-only guidance that never promotes or reuses the generated asset.
 */
function managedCharacterReferenceNext(readback: ImageReadback, assetId: number | null,
  authorizationEnvironment: CharacterReferenceQaGenerationPreparation['authorizationEnvironment'],
  requestedParentId?: number): string {
  const restriction = authorizationEnvironment === 'isolated_qa'
    ? '隔离 QA 结果只能查看和记录：不得 confirm_casting、正式绑定、发布或跨项目复用。'
    : '项目私有一次性参考结果只供本项目审图：不得自动 confirm_casting、正式绑定、发布或跨项目复用。'
  switch (readback.status) {
    case 'active':
    case 'generated':
      return `生成图已就绪；查看 image_url 并记录人工质量结论。${SAVE_IMAGE}${restriction}`
    case 'failed':
      return `提供方已判定失败；本次一次性授权不允许重投或更换幂等键。${restriction}`
    case 'timeout':
    case 'still_running':
      return `${imageNext(readback, assetId, requestedParentId)}${restriction}`
    case 'replayed':
      return `本次是账本重放，没有发送新请求；${imageNext(readback, assetId, requestedParentId)}${restriction}`
    case 'unverified':
      return `${imageNext(readback, assetId, requestedParentId)}${restriction}`
  }
}

/**
 * Read a generated image after acceptance without confirming its casting.
 *
 * `POST /aigc/asset` is asynchronous: the response carries the new asset id, and
 * the asset has no image until the provider's own pipeline finishes. Returning at
 * acceptance would hand the caller an asset that reads back empty. A new parent
 * may have no Hosting status until casting is confirmed, even while its image
 * material is Active. In that case only one active, unselected material belonging
 * to the accepted parent qualifies. Existing parents remain unverified: an old
 * Active state or unselected candidate cannot identify the new generation.
 * @param client - Jubian transport.
 * @param assetId - The new parent identity carried by the accepted response.
 * @param options - Readback budget, poll interval, clock and sleep.
 * @param release - Ends the wait between polls early; a poll already in flight completes.
 * @returns The readback outcome; a timed-out or released readback is reported, never thrown, because the
 *   paid write was already accepted and the ledger already records it.
 */
async function awaitGeneratedImage(client: JubianClient, assetId: number,
  options: ImageMethodOptions, release?: AbortSignal): Promise<ImageReadback> {
  const now = options.now ?? ((): number => Date.now())
  const sleep = options.sleep
    ?? ((ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) }))
  const budget = options.activeTimeoutMs ?? IMAGE_ACTIVE_TIMEOUT_MS
  const interval = options.pollIntervalMs ?? IMAGE_ACTIVE_POLL_MS
  const started = now()
  let observed: string | null = null
  let lastError: string | null = null
  for (;;) {
    const asset = readAssetPage((await client.request({ method: 'GET', path: `/aigc/asset/${assetId}` })).data)
    observed = asset.status
    if (observed !== null && observed.trim().toLowerCase() === 'active') {
      try {
        const data = (await client.request({ method: 'GET',
          path: `/aigc/material/getGeneratedImageByAssetId?assetId=${assetId}` })).data
        const rows = responseRecords(data)
        const [onlyRow] = rows
        if (rows.length !== 1 || onlyRow === undefined || (onlyRow.assetId !== undefined
          && wireText(onlyRow.assetId) !== String(assetId))) {
          throw new JubianError('CONTRACT_CHANGED', 'No unique generated image for the accepted parent')
        }
        const generation = readImageGeneration(onlyRow)
        if (generation?.status === 'failed') return failedImageReadback(generation, now() - started)
        if (generation !== null && generation.status !== 'succeeded') {
          throw new JubianError('CONTRACT_CHANGED', 'Generated image task is not confirmed successful')
        }
        const image = readGeneratedImage(onlyRow)
        return { status: 'active', material_id: image.material_id, image_url: image.url,
          observed_status: observed, waited_ms: now() - started, error: null, task_id: generation?.task_id ?? null }
      } catch (error) {
        // The image row can lag the status it belongs to by one poll; any other
        // failure is a real one and is reported rather than slept over.
        if (!(error instanceof JubianError) || error.code !== 'CONTRACT_CHANGED') throw error
        lastError = error.message
      }
    } else if (observed === null) {
      try {
        const data = (await client.request({ method: 'GET',
          path: `/aigc/material/getGeneratedImageByAssetId?assetId=${assetId}` })).data
        const results = responseRecords(data).filter(row => wireText(row.assetId) === String(assetId))
        if (results.length === 1) {
          const generation = readImageGeneration(results)
          if (generation?.status === 'failed') {
            return failedImageReadback(generation, now() - started)
          }
        }
        const candidates = responseRecords(data).filter(row => wireText(row.assetId) === String(assetId)
          && wireText(row.hsAssetStatus)?.trim().toLowerCase() === 'active' && row.isUsed === 0)
        if (candidates.length !== 1) throw new JubianError('CONTRACT_CHANGED', 'No unique active unselected image candidate for the accepted parent')
        const generation = readImageGeneration(candidates[0])
        if (generation?.status === 'failed') return failedImageReadback(generation, now() - started)
        if (generation !== null && generation.status !== 'succeeded') {
          throw new JubianError('CONTRACT_CHANGED', 'Generated image task is not confirmed successful')
        }
        const image = readGeneratedImage(candidates)
        if (image.material_id === null || !image.url.startsWith('https://')) {
          throw new JubianError('CONTRACT_CHANGED', 'Generated image candidate requires a material identity and HTTPS URL')
        }
        return { status: 'generated', material_id: image.material_id, image_url: image.url,
          observed_status: null, waited_ms: now() - started, error: null, task_id: generation?.task_id ?? null }
      } catch (error) {
        if (!(error instanceof JubianError) || error.code !== 'CONTRACT_CHANGED') throw error
        lastError = error.message
      }
    } else if ((FAILED_STATUSES as readonly string[]).includes(observed.trim().toLowerCase())) {
      return { status: 'failed', material_id: null, image_url: null, observed_status: observed,
        waited_ms: now() - started, error: `资产状态为 ${observed}，不会再有生成图。`, task_id: null }
    }
    const elapsed = now() - started
    if (elapsed + interval > budget) {
      return { status: 'timeout', material_id: null, image_url: null, observed_status: observed,
        waited_ms: elapsed, task_id: null,
        error: `回读超时：在 ${budget}ms 内没有核实可用生成图`
          + `（最后观察到的状态：${observed ?? '未提供'}${lastError === null ? '' : `；生成图读取失败：${lastError}`}）。`
          + '本地已记录受理，供应商实际扣费须另行核对；不要换 key 重投。' }
    }
    if (await releasedDuring(() => sleep(interval), release)) {
      return { status: 'still_running', material_id: null, image_url: null, observed_status: observed,
        waited_ms: now() - started, error: '用户发来了新消息，回读等待已提前结束。', task_id: null }
    }
  }
}

/**
 * Wait for one poll delay unless the release signal fires first.
 * @param delay - Starts the poll delay; not called when `release` has already fired.
 * @param release - Signal that ends the wait early.
 * @returns Whether `release` ended the wait.
 */
async function releasedDuring(delay: () => Promise<void>, release: AbortSignal | undefined): Promise<boolean> {
  if (release === undefined) { await delay(); return false }
  if (release.aborted) return true
  let onAbort = (): void => {}
  const released = new Promise<true>((resolve) => { onAbort = () => { resolve(true) } })
  release.addEventListener('abort', onAbort, { once: true })
  try { return await Promise.race([delay().then(() => false), released]) }
  finally { release.removeEventListener('abort', onAbort) }
}

/** Preserve the accepted asset ID without mistaking an existing parent's old material for a new image. */
async function readbackAcceptedImage(client: JubianClient, assetId: number | null,
  options: ImageMethodOptions, requestedParentId?: number, release?: AbortSignal): Promise<ImageReadback> {
  if (requestedParentId !== undefined) {
    return unread('unverified', `重生请求针对现有资产 ${requestedParentId}；其旧的 Active 状态和旧材质不能证明本次出图。`
      + '只读查询该资产的 generated_image，核对本次新增任务及材质；不要换 key 重投。')
  }
  if (assetId === null) {
    return unread('unverified', '受理响应没有给出可回读的资产 ID，无法确认生成图；'
      + '不能按 asset_name 将同名历史资产当作本次结果。保留原幂等键与响应摘要，只读核对精确身份；'
      + '无法核实时停止，不要再次提交生图。')
  }
  try { return await awaitGeneratedImage(client, assetId, options, release) }
  catch (error) {
    return unread('unverified', `计费请求已受理，资产 ID 为 ${assetId}，但回读失败：`
      + `${error instanceof Error ? error.message : String(error)}。不要换 key 重投。`)
  }
}

/**
 * Compose the sortable prefix a processing stage puts in front of the source
 * task's own name.
 * @param args - The dispatched arguments, read for `episode` and `package_number`.
 * @param naming - Resolved naming choices, or undefined for their defaults.
 * @returns `EP05-P3-`, or an empty string when the caller named no episode.
 */
function stagePrefix(args: MethodArgs, naming: Naming | undefined): string {
  if (args.episode === undefined) return ''
  return `${taskPrefix(args.episode, args.package_number, naming ?? resolveNaming())}-`
}

/** Resolve the provider's asset category and final name without reading the account catalogue. */
function imageIdentity(args: Pick<MethodArgs, 'asset_category' | 'asset_type' | 'asset_name' | 'episode'>,
  naming: Naming, limit?: AssetNameLimit): { assetName: string; assetType: number } {
  const category = args.asset_category
  const derivedType = category === undefined ? undefined : ASSET_CATEGORY_TYPES[category]
  if (category !== undefined && derivedType === undefined) {
    throw new JubianError('INVALID_ARGUMENT', `asset_category=${category} is not supported`)
  }
  if (category !== undefined && args.asset_type !== undefined && args.asset_type !== derivedType) {
    throw new JubianError('INVALID_ARGUMENT',
      `asset_type=${args.asset_type} 与 asset_category=${category}（应为 ${derivedType}）不一致`)
  }
  const assetType = derivedType ?? need(args.asset_type, 'asset_type 或 asset_category')
  if (!Number.isSafeInteger(assetType) || ![1, 2, 3].includes(assetType)) {
    throw new JubianError('INVALID_ARGUMENT', 'asset_type 必须是 1、2 或 3')
  }
  const assetName = args.episode === undefined
    ? need(args.asset_name)
    : composedAssetName(args.episode, need(category, 'asset_category'), need(args.asset_name), naming)
  if (!assetName.trim()) throw new JubianError('INVALID_ARGUMENT', 'asset_name')
  requireAssetNameLength(assetName, limit, 'asset_name')
  return { assetName, assetType }
}

async function readProjectImageStyle(client: JubianClient, scriptId: number, signal?: AbortSignal): Promise<ImageStyle> {
  if (!Number.isSafeInteger(scriptId) || scriptId < 1) {
    throw new JubianError('INVALID_ARGUMENT', 'image generation requires a positive script_id')
  }
  const result = await client.request({ method: 'GET', path: `/aigc/script/${scriptId}`,
    ...(signal === undefined ? {} : { signal }) })
  const project = readScript(result.data)
  if (project.script_id !== scriptId) {
    throw new JubianError('CONTRACT_CHANGED', 'Project detail did not match the requested script_id; image style could not be inherited')
  }
  return resolveProjectImageStyle(project.project_settings['scriptStyle'])
}

/** Validate every local batch argument before any item reads the provider or writes the ledger. */
function preparedImageBatch(args: MethodArgs, naming: Naming, maxItems: number): Array<{
  item: ImageBatchItem
  key: string
  assetName: string
  assetType: number
  style: ImageStyle | undefined
}> {
  if (args.image_style !== undefined) {
    throw new JubianError('INVALID_ARGUMENT', 'image_generate_batch image_style belongs in each items entry, not at the top level')
  }
  if (!Number.isSafeInteger(args.script_id) || (args.script_id as number) <= 0) {
    throw new JubianError('INVALID_ARGUMENT', 'image_generate_batch requires a positive script_id')
  }
  if (!Array.isArray(args.items) || args.items.length < 1 || args.items.length > maxItems) {
    throw new JubianError('INVALID_ARGUMENT', `image_generate_batch items must contain 1..${maxItems} requests`)
  }
  const keys = new Set<string>()
  const targets = new Set<string>()
  const parents = new Set<number>()
  const items: readonly unknown[] = args.items
  return items.map((rawItem, index) => {
    if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}] must be an image request`)
    }
    const requested = rawItem as ImageBatchItem
    const resolution = requested.image_resolution ?? args.image_resolution
    const aspectRatio = requested.image_aspect_ratio ?? args.image_aspect_ratio
    const item: ImageBatchItem = { ...requested,
      ...(resolution === undefined ? {} : { image_resolution: resolution }),
      ...(aspectRatio === undefined ? {} : { image_aspect_ratio: aspectRatio }) }
    const key = requireKey(item.idempotency_key)
    if (key !== key.trim() || !key.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(key) || keys.has(key)) {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}].idempotency_key is blank, padded or duplicated`)
    }
    keys.add(key)
    if (typeof item.prompt !== 'string' || !item.prompt.trim()) {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}].prompt is required`)
    }
    const { assetName, assetType } = imageIdentity(item, naming)
    const target = `${assetType}:${assetName.trim()}`
    if (targets.has(target)) {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}] duplicates asset target ${assetName}`)
    }
    targets.add(target)
    if (item.parent_asset_id !== undefined) {
      if (!Number.isSafeInteger(item.parent_asset_id) || item.parent_asset_id < 1
        || parents.has(item.parent_asset_id)) {
        throw new JubianError('INVALID_ARGUMENT', `items[${index}].parent_asset_id is invalid or duplicated`)
      }
      parents.add(item.parent_asset_id)
    }
    if (item.image_platform_id !== undefined
      && (typeof item.image_platform_id !== 'string' || !item.image_platform_id.trim()
        || item.image_platform_id !== item.image_platform_id.trim()
        || !item.image_platform_id.isWellFormed() || /[\u0000-\u001f\u007f]/u.test(item.image_platform_id))) {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}].image_platform_id must name a platform`)
    }
    const style = requestedImageStyle(item.prompt, item.image_style)
    try {
      validateImageRequestInput({ scriptId: need(args.script_id), assetName, assetType,
        prompt: item.prompt,
        references: item.references === undefined ? [] : item.references,
        ...(item.image_aspect_ratio === undefined ? {} : { aspectRatio: item.image_aspect_ratio }),
        ...(item.parent_asset_id === undefined ? {} : { parentAssetId: item.parent_asset_id }) })
    } catch {
      throw new JubianError('INVALID_ARGUMENT', `items[${index}] has an invalid image request`)
    }
    return { item, key, assetName, assetType, style }
  })
}

/** One planned image's catalogue price and the amount the payment gate would reserve. */
interface ImageBatchQuoteEntry {
  readonly index: number
  readonly idempotency_key: string
  readonly asset_name: string
  readonly planned_quantity: number
  readonly unit_price: number | null
  readonly unit: string | null
  readonly amount: string | null
  readonly pricing_basis: 'catalogue_price' | 'caller_estimate' | 'unknown'
}

/**
 * Read one batch item's live catalogue price exactly as the paid call's quote does.
 *
 * A row with no per-image price stays unknown rather than zero: the amount the
 * gate will refuse to invent is the same amount this receipt must not invent.
 * @param index - Position in the caller's ordered items.
 * @param key - This item's own idempotency key.
 * @param assetName - Target asset name, so the receipt lines up with the item result.
 * @param catalogue - The permitted live catalogue rows this call may buy from.
 * @param selection - Model, channel and specification chosen for this item.
 * @param estimate - Caller's validated reservation, used only when the row states no usable per-image price.
 * @param direct - Round live per-image rates up to whole cents for direct orders.
 * @returns The row's stated unit price and unit, plus the reservation or unknown amount.
 */
function imageBatchQuoteEntry(index: number, key: string, assetName: string,
  catalogue: unknown, selection: ImageModelSelection,
  estimate: ReturnType<typeof estimatedCostReservation>, direct = false): ImageBatchQuoteEntry {
  const display = readImageDisplayPrice(catalogue, selection)
  const unitPrice = display.status === 'available' && typeof display.unit_price === 'number'
    ? display.unit_price : null
  const unit = display.status === 'available' && typeof display.unit === 'string' ? display.unit : null
  const cents = unitPrice === null ? null : centsOf(direct ? estimatedYuan(unitPrice, 1, 1) : String(unitPrice))
  const base = { index, idempotency_key: key, asset_name: assetName, planned_quantity: 1,
    unit_price: unitPrice, unit }
  if (unit === null || !isFixedImagePriceUnit(unit) || cents === null
    || !Number.isSafeInteger(cents) || cents < 1) {
    return estimate === undefined
      ? { ...base, amount: null, pricing_basis: 'unknown' }
      : { ...base, amount: estimate.amount, pricing_basis: 'caller_estimate' }
  }
  return { ...base, amount: (cents / 100).toFixed(2), pricing_basis: 'catalogue_price' }
}

/** Sum one batch's quoted items; an unknown amount makes the total unknown, never partial. */
function imageBatchQuote(entries: readonly ImageBatchQuoteEntry[], project: ProjectBudget):
Record<string, unknown> {
  let totalCents: number | null = 0
  for (const entry of entries) {
    const cents = centsOf(entry.amount)
    if (cents === null || !Number.isSafeInteger(cents)) { totalCents = null; break }
    totalCents += cents
  }
  return { scope: 'before_submission', currency: 'CNY', planned_quantity: entries.length,
    items: entries,
    total: totalCents === null ? null : (totalCents / 100).toFixed(2),
    pricing_complete: totalCents !== null, project }
}

function pageSelection(args: MethodArgs): { num: number; size: number } {
  const num = args.page_num ?? 1
  const size = args.page_size ?? 20
  if (!Number.isSafeInteger(num) || num < 1 || !Number.isSafeInteger(size) || size < 1 || size > 1000) {
    throw new JubianError('INVALID_ARGUMENT', 'page_num must be a positive integer and page_size must be 1..1000')
  }
  return { num, size }
}
function page(args: MethodArgs): string {
  const { num, size } = pageSelection(args)
  return `pageNum=${num}&pageSize=${size}`
}

async function storyboardWindow(client: JubianClient, scriptId: number, args: MethodArgs, signal?: AbortSignal) {
  const { num, size } = pageSelection(args)
  const start = (num - 1) * size, end = start + size
  if (!Number.isSafeInteger(end)) throw new JubianError('INVALID_ARGUMENT', 'page offset exceeds safe integer range')
  const read = async (width: number) => {
    const rows: ReturnType<typeof readStoryboardPage>['rows'] = []
    const seen = new Set<number>()
    let total: number | null | undefined
    for (let offset = start - start % width; offset < end; offset += width) {
      signal?.throwIfAborted()
      const result = await client.request({ method: 'GET',
        path: `/aigc/storyboard/list?scriptId=${scriptId}&pageNum=${offset / width + 1}&pageSize=${width}` })
      const current = readStoryboardPage(result.data, scriptId)
      if (total !== undefined && total !== current.total) {
        throw new JubianError('CONTRACT_CHANGED', '分镜总数变化，列表未核全；请重新读取，不要据此补建。')
      }
      total = current.total
      if (current.rows.length > width || total !== null && current.rows.length !== Math.min(width, Math.max(0, total - offset))) {
        throw new JubianError('CONTRACT_CHANGED', '分镜页长度与总数不符，不要按缺卡补建。')
      }
      for (const [index, row] of current.rows.entries()) {
        if (seen.has(row.storyboard_id)) throw new JubianError('CONTRACT_CHANGED', '分镜页重复，不要按缺卡补建。')
        seen.add(row.storyboard_id)
        if (offset + index >= start && offset + index < end) rows.push(row)
      }
      if (current.rows.length < width || total === offset + width) break
    }
    return { total: total ?? null, rows }
  }
  const initial = Math.min(size, 100)
  try { return await read(initial) }
  catch (error) {
    if (initial <= 20 || !(error instanceof JubianError) || error.code !== 'CONTRACT_CHANGED'
      || !/^response body exceeded the \d+-byte cap$/u.test(error.detail ?? '')) throw error
    return await read(20)
  }
}

/** Planning ceilings for exact catalogue IDs whose provider limits have not been verified. */
function planningMaximum(modelId: string): number | null {
  switch (modelId) {
    case 'Seedance_2.5':
    case 'dreamina-seedance-2.5': return 30
    case 'Seedance_2.6':
    case 'dreamina-seedance-2.6':
    case 'doubao-seedance-2.6': return 45
    default: return null
  }
}

/** Reserve duration_seconds for local guidance. Only the existing client validator sets enforceable bounds. */
function videoCatalogueRow(row: Record<string, unknown>): Record<string, unknown> {
  const { duration_seconds: _providerDuration, ...model } = row
  const id = model.modelId
  if (typeof id !== 'string') return model
  const range = videoDurationRange(id)
  if (range) return { ...model, duration_seconds: { ...range, source: 'client_validation' } }
  const ceiling = planningMaximum(id)
  if (ceiling === null) return model
  return { ...model, duration_seconds: { minimum: null, maximum: null, planning_maximum: ceiling, source: 'planning_only' } }
}

/**
 * Read provider catalogues with an optional deployment image-channel restriction.
 * @param client - Authenticated read transport.
 * @param args - Catalogue operation and exact identifiers.
 * @param allowedImageStandards - Permitted taskType=2 catalogue row IDs.
 * @param allowedImageRoutes - Additional exact model and platform pairs with per-image pricing.
 * @returns Requested catalogue or project information. Video rows include known client limits or a planning ceiling.
 */
export async function catalogMethod(client: JubianClient, args: MethodArgs,
  allowedImageStandards?: readonly number[], allowedImageRoutes?: readonly ImageRouteIdentity[]): Promise<Record<string, unknown>> {
  switch (args.method) {
    case 'auth': return authenticationMethod(client)
    case 'models': {
      const taskType = need(args.task_type)
      if (![TASKS.video, TASKS.image, TASKS.subtitleErasure, 20].includes(taskType)) {
        throw new JubianError('CONTRACT_CHANGED')
      }
      const result = await client.request({ method: 'GET', path: `/model/charge/getSelectList?taskType=${taskType}` })
      if (taskType === TASKS.image) return imageCatalogueRead(result.data, allowedImageStandards, allowedImageRoutes)
      const models = readModels(result.data)
      return { models: taskType === TASKS.video ? models.map(videoCatalogueRow) : models }
    }
    case 'rate': {
      const standardId = need(args.standard_id)
      const result = await client.request({ method: 'GET', path: `/model/charge/${standardId}` })
      return { rate: result.data }
    }
    case 'script': {
      const result = await client.request({ method: 'GET', path: `/aigc/script/${need(args.script_id)}` })
      return { script: readScript(result.data) }
    }
    case 'episodes': {
      const scriptId = need(args.script_id)
      const { num, size } = pageSelection(args)
      const result = await client.request({
        method: 'GET', path: `/aigc/episode/list?scriptId=${scriptId}&pageNum=${num}&pageSize=${size}` })
      const episodes = readEpisodes(result.data)
      if (episodes.rows.length === 0 && (num - 1) * size < episodes.total) {
        throw new JubianError('CONTRACT_CHANGED',
          `剧变分集列表第 ${num} 页为空（page_size=${size}，total=${episodes.total}），该页仍在总数范围内。请重读或核对该项目的分集列表。`)
      }
      return { episodes }
    }
    default:
      throw new JubianError('CONTRACT_CHANGED')
  }
}

async function cardOf(client: JubianClient, storyboardId: number): Promise<Record<string, unknown>> {
  const data: unknown = (await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}` })).data
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new JubianError('CONTRACT_CHANGED', `剧变没有读回分镜卡 ${storyboardId}`)
  return data as Record<string, unknown>
}

/**
 * The card check of the calling conversation, applied to cards the write path reads anyway.
 * @param deps - Method dependencies; without `cardReads` there is no check.
 * @returns A refusal builder for a card read just before a write, and a recorder for the card as it stands after it.
 */
function cardCheckOf(deps: MethodDeps): CardCheck | undefined {
  const reads = deps.cardReads
  if (reads === undefined) return undefined
  return {
    refusal(storyboardId, board) {
      const conflict = reads.store.changed(reads.reader, storyboardId, board)
      if (conflict === undefined) return undefined
      return { status: 'card_changed', applied: false, paid_requests: 0, storyboard_id: storyboardId, ...conflict,
        next: `这张分镜卡在你上次读取之后被${conflict.changed_by ?? '别人'}${conflict.changed_at === null ? '' : `于 ${conflict.changed_at} `}改过`
          + `（${conflict.changed_fields.join('、')}），这次没有写入。先用 get 重新读取，确认要保留哪些改动，再决定是否重新绑定或保存。` }
    },
    remember(storyboardId, board) { reads.store.remember(reads.reader, storyboardId, board) },
  }
}

/**
 * `jubian_asset` — asset and material reads, the state-changing casting
 * confirmation, the irreversible removal, the explicit-category registration
 * and the local reference upload.
 * @param client - Jubian transport.
 * @param ledger - Durable request identities for provider mutations.
 * @param args - Dispatched on `method`.
 * @param deps - Local reference upload and complete-reference scan options.
 * @returns The requested asset view, keyed by the `method` that asked for it.
 */
export async function assetMethod(client: JubianClient, ledger: JubianLedger,
  args: MethodArgs, deps: MethodDeps = {}): Promise<Record<string, unknown>> {
  switch (args.method) {
    case 'audio_get':
      return { asset: await getAudioAsset(client, positiveInteger(need(args.script_id)), positiveInteger(need(args.asset_id))) }
    case 'audio_list': {
      const { num, size } = pageSelection(args)
      return { ...await listAudioAssets(client, { script_id: positiveInteger(need(args.script_id)),
        page_num: num, page_size: size,
        ...(args.asset_name === undefined ? {} : { asset_name: args.asset_name }) }) }
    }
    case 'audio_delete_preview': case 'audio_delete_apply':
      return audioAssetDeleteMethod(client, ledger, args, deps.audioReferenceScan ?? resolveAudioReferenceScanOptions())
    case 'get': {
      const result = await client.request({ method: 'GET', path: `/aigc/asset/${need(args.asset_id)}` })
      return { asset: readAssetPage(result.data) }
    }
    case 'list': {
      const scriptId = need(args.script_id)
      const { num, size } = pageSelection(args)
      const result = await client.request({ method: 'GET', path: `/aigc/asset/list?scriptId=${scriptId}&${page(args)}` })
      const assets = readAssetListEntries(result.data)
      const evidence = videoPageEvidence(result.data, assets.total, assets.rows.length, num, size)
      const byName = new Map<string, number[]>()
      for (const row of assets.rows) if (row.name !== null) byName.set(row.name, [...byName.get(row.name) ?? [], row.asset_id])
      const sameName = [...byName].filter(([, ids]) => ids.length > 1)
        .map(([name, ids]) => ({ name, asset_ids: ids.toSorted((left, right) => right - left) }))
      return { assets: { ...assets, ...evidence, same_name: sameName },
        guidance: 'assets.rows 仅是本页。total_verified 与 complete 说明这一页是否读到了提供方报告的全部资产；'
          + '返回数量少于 total 时先读下一页，不能把本页没有的资产当作不存在。'
          + '每行带 preview_url（预览地址）、status 与 failed（剧变标为失败的版本）、is_local（本地上传）。'
          + 'same_name 列出本页重名的几条，asset_ids 按 ID 从大到小；看预览和状态区分版本，失败的版本不要选用。'
          + '名字是否合规用 jubian_organize 核对。' }
    }
    case 'materials': {
      const scriptId = need(args.script_id)
      const result = await client.request({
        method: 'GET', path: `/aigc/material/list?scriptId=${scriptId}&isUsed=1&pageNum=1&pageSize=1000` })
      const data = result.data
      const materialPage = Array.isArray(data) ? { rows: data }
        : data && typeof data === 'object' && result.envelope_layout === 'array-single'
          && !Object.hasOwn(data, 'rows') && !Object.hasOwn(data, 'list') ? { rows: [data] } : data
      const rawTotal = materialPage && typeof materialPage === 'object' && !Array.isArray(materialPage)
        ? (materialPage as Record<string, unknown>).total : undefined
      if (rawTotal !== undefined && rawTotal !== null
        && (typeof rawTotal !== 'number' || !Number.isSafeInteger(rawTotal) || rawTotal < 0)) {
        throw new JubianError('CONTRACT_CHANGED', 'Material inventory has an invalid total')
      }
      const totalSource = typeof rawTotal === 'number' ? 'provider' : 'page_count'
      return { materials: { ...readMaterialList(materialPage), total_source: totalSource },
        ...totalSource === 'page_count' ? { guidance: '供应商未提供总数；total 为本页记录数，不能作为全部素材总数。' } : {} }
    }
    case 'generated_image': {
      const assetId = need(args.asset_id)
      const requestedTask = args.task_id === undefined ? null : positiveInteger(args.task_id)
      const result = await client.request({
        method: 'GET', path: `/aigc/material/getGeneratedImageByAssetId?assetId=${assetId}` })
      const rows = responseRecords(result.data)
      const scoped = rows.filter(row => row.assetId === undefined || wireText(row.assetId) === String(assetId))
      if (scoped.length !== rows.length || scoped.length === 0) {
        throw new JubianError('CONTRACT_CHANGED', 'Generated-image response has no verified target asset')
      }
      // A task ID identifies the caller's requested attempt; its magnitude does not establish recency.
      const generationId = (value: unknown): number | null => {
        if (typeof value !== 'number' && (typeof value !== 'string' || !/^[1-9][0-9]*$/u.test(value))) return null
        const parsed = Number(value)
        return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
      }
      const matches = requestedTask === null ? scoped : scoped.filter(row => generationId(row.taskId) === requestedTask)
      const [selected] = matches
      const malformedIdentity = typeof selected?.resultStatus === 'string' && selected.resultStatus.trim() !== ''
        && [selected.taskId, selected.resultId].some(value => value !== null && value !== undefined && generationId(value) === null)
      if (matches.length !== 1 || selected === undefined || malformedIdentity) {
        const unverifiedCandidates = scoped.map((row) => {
          const rawMaterialId = row.id ?? row.materialId
          const parsedMaterialId = typeof rawMaterialId === 'number' || typeof rawMaterialId === 'string'
            ? Number(rawMaterialId) : NaN
          const rawUrl = row.assetUrl ?? row.url ?? row.materialUrl
          const resultStatus = wireText(row.resultStatus)?.trim().toLowerCase()
          const assetStatus = wireText(row.hsAssetStatus)?.trim().toLowerCase()
          const used = wireText(row.isUsed)?.trim()
          return { asset_id: row.assetId === undefined ? null : assetId,
            material_id: Number.isSafeInteger(parsedMaterialId) && parsedMaterialId > 0
              ? parsedMaterialId : null,
            url: typeof rawUrl === 'string' && rawUrl.trim() ? rawUrl : null,
            task_id: generationId(row.taskId),
            result_status: resultStatus === 'succeeded' || resultStatus === 'failed'
              ? resultStatus : ['submit', 'waiting', 'pending', 'running', 'processing'].includes(resultStatus ?? '')
                ? 'pending' : resultStatus === undefined ? null : 'unknown',
            asset_status: assetStatus === 'active' ? 'active' : assetStatus === undefined
              ? null : 'unverified',
            is_used: row.isUsed === true || used === '1' ? true
              : row.isUsed === false || used === '0' ? false : null }
        })
        return { image: null, requires_review: true, unverified_candidates: unverifiedCandidates,
          rows_observed: scoped.length,
          guidance: malformedIdentity
            ? '生成图的任务或结果编号格式异常，仅供人工核对。请核对原任务，不要自动绑定、确认出演或重新提交。'
            : '该资产的生成图无法按已知任务 ID 唯一关联；任务 ID 大小不能确定新旧。图片仅供人工审图；不能把旧图当作本次新图，不能自动绑定或确认出演。' }
      }
      const generation = readImageGeneration(selected)
      if (generation !== null && generation.status !== 'succeeded') {
        return { image: null, generation,
          guidance: generation.status === 'failed'
            ? generation.error_code === 'insufficient_credits'
              ? '原任务因供应商额度不足失败，保留任务号和回执；请用户处理额度，不要自动新建付费任务。'
              : '原任务已失败，保留原任务号与回执。修正已确认的原因后才可提交新的修订请求。'
            : '尚未确认可用图片，继续查询原资产；不要更换 key 重复付费。' }
      }
      return { image: readGeneratedImage(selected), ...generation === null ? {} : { generation } }
    }
    case 'confirm_casting': {
      requireKey(args.idempotency_key)
      const materialId = need(args.material_id)
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'confirm_casting', () => undefined,
        () => client.request({ method: 'GET', path: `/aigc/material/confirm/${materialId}` }))
      return { ...result }
    }
    case 'remove': {
      const key = requireKey(args.idempotency_key)
      const assetId = positiveInteger(need(args.asset_id))
      const scriptId = positiveInteger(need(args.script_id))
      if (await ledger.find(key) === undefined) {
        const { data } = await client.request({ method: 'GET', path: `/aigc/asset/${assetId}` })
        const inspected = readAssetPage(data)
        if (inspected.asset_type === 4) {
          throw new JubianError('INVALID_ARGUMENT', '音频删除必须先 audio_delete_preview，再 audio_delete_apply 核对身份与引用')
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)
          || inspected.asset_id !== assetId || positiveInteger((data as Record<string, unknown>).scriptId) !== scriptId
          || ![1, 2, 3].includes(inspected.asset_type ?? 0)) {
          throw new JubianError('CONTRACT_CHANGED', 'Asset removal identity, project or category mismatch')
        }
      }
      // Captured from the workbench: a DELETE with no body, and two query
      // parameters the contract does not mention. `isParent=1` scopes the removal
      // to the parent asset, which is what removing a subject-setting entry is.
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'asset_remove', () => undefined,
        () => client.request({ method: 'DELETE',
          path: `/aigc/asset/removeAsset/${assetId}?scriptId=${scriptId}&isParent=1` }))
      return { ...result,
        next: '删除不可恢复：该父资产及其媒体版本已被移除，引用它的镜头匹配与已生成视频不会因此重建。'
          + '如果只是想取消"正式选用"，那不该调用它。' }
    }
    case 'publish': case 'publish_batch': {
      const publish = deps.publish
      if (publish === undefined) throw new JubianError('INVALID_ARGUMENT', 'publish 没有配置；这个部署不能发布上传的图片')
      return await publishAssetMethod(client, ledger, { ...args, method: args.method === 'publish' ? 'publish' : 'publish_batch' }, { ...publish,
        scan: deps.assetRegistrationScan ?? resolveAssetRegistrationScanOptions(),
        checkName: (name) => { requireAssetNameLength(name, deps.assetNameLimit, 'asset_name') } })
    }
    case 'register': {
      requireKey(args.idempotency_key)
      const scriptId = need(args.script_id)
      const assetName = need(args.asset_name)
      const assetType = need(args.asset_type)
      const assetUrl = need(args.asset_url)
      if (![1, 2, 3, 4].includes(assetType)) {
        throw new JubianError('INVALID_ARGUMENT', 'asset_type 必须是 1（角色）、2（场景）、3（道具）或 4（音频）')
      }
      requireAssetNameLength(assetName, deps.assetNameLimit, 'asset_name')
      if (assetType === 4) return registerAudioAsset(client, ledger, {
        script_id: positiveInteger(scriptId), asset_name: assetName, asset_url: assetUrl, idempotency_key: args.idempotency_key,
        ...(args.character_id === undefined ? {} : { character_id: args.character_id }),
        ...(args.voice_period_id === undefined ? {} : { voice_period_id: args.voice_period_id }),
      }, deps.audioReferenceScan ?? resolveAudioReferenceScanOptions(), deps.voiceCoordinator)
      return await registerImageAsset(client, ledger, { script_id: scriptId, asset_name: assetName,
        asset_type: assetType, asset_url: assetUrl, idempotency_key: requireKey(args.idempotency_key) },
      deps.assetRegistrationScan ?? resolveAssetRegistrationScanOptions())
    }
    case 'upload_reference':
      // Free and task-free, but it does write one object into the provider's
      // bucket: the URL it returns is the only shape `gpt-image-2` accepts.
      return await uploadReferenceMethod(client, { image_path: args.image_path }, deps.reference, deps.sessionDirectory)
    case 'upload_audio':
      return await uploadAudioReferenceMethod(client, { audio_path: args.audio_path }, deps.reference, deps.sessionDirectory)
    case 'create_folder':
      return await createFolderMethod(client, ledger, args, deps)
    case 'move':
      return await moveMethod(client, ledger, args)
    case 'rename':
      return await renameMethod(client, ledger, args, deps)
    default:
      throw new JubianError('CONTRACT_CHANGED')
  }
}

/** Coverage for the requested page and filters; an inferred total cannot establish absence. */
function videoPageEvidence(data: unknown, total: number, returned: number, num: number, size: number) {
  const reported = data !== null && typeof data === 'object' && !Array.isArray(data) && 'total' in data
    && typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0
  const actualSize = data !== null && typeof data === 'object' && !Array.isArray(data) && 'pageSize' in data
    && typeof data.pageSize === 'number' && Number.isSafeInteger(data.pageSize) && data.pageSize >= 1
    && returned <= data.pageSize ? data.pageSize : null
  const hasMore = !reported ? null : num === 1 ? returned < total
    : actualSize === null ? null : (num - 1) * actualSize + returned < total
  return { queried_at: new Date().toISOString(), page_num: num, page_size: size, returned,
    total_verified: reported, complete: reported && num === 1 && returned === total,
    has_more: hasMore, next_page: hasMore === true || (hasMore === null && returned > 0) ? num + 1 : null }
}

/**
 * `jubian_video` — video task reads, the paid image generation and the upscale.
 * @param client - Jubian transport.
 * @param ledger - Write-path ledger, used by every state-changing method here.
 * @param args - Dispatched on `method`.
 * @param deps - History scan bounds, cancellation, and operation-specific dependencies.
 * @returns The requested video view, keyed by the `method` that asked for it.
 */
export async function videoMethod(client: JubianClient, ledger: JubianLedger,
  args: MethodArgs, deps: MethodDeps = {}): Promise<Record<string, unknown>> {
  const direct = deps.directOnly || ledger.directPayer
  if (direct && args.method === 'retry') {
    throw new JubianError('BUDGET_EXCEEDED', '原任务重试没有可核实的本次报价，未重新提交。请按原任务核对。')
  }
  const order = deps.directOrder ?? (direct && ['image_generate', 'image_generate_batch', 'upscale'].includes(args.method)
    ? await bindDirectOrder(client, deps.directHost) : undefined)
  if (order) client = order.client
  switch (args.method) {
    case 'unresolved': {
      // Local only, no network: what a restart must reconcile before anything else
      // is sent. An open record is an intent that never settled or a provider answer
      // that was not success, and neither may be resolved by sending again.
      const pending = await ledger.unresolved(args.script_id)
      const payer = await ledger.directPayer?.()
      const records = pending.filter(record => record.direct_payment?.payer === payer)
      return {
        unresolved: records.map(record => ({
          record_id: record.record_id,
          idempotency_key: record.idempotency_key,
          method: record.method,
          script_id: record.script_id,
          at: record.at,
          outcome: record.outcome ?? 'unsettled',
        })),
        next: pending.length > 0 && records.length === 0
          ? '存在无法核实归属的记录，请使用原账号核对，不要重新提交。'
          : records.length === 0
            ? '账本里没有未完成的写入：没有需要重新对账的收费调用。'
            : `有 ${String(records.length)} 笔写入没有确定结果。对账方式按 method 区分：`
            + 'storyboard_native_submit 用同一个 idempotency_key 再调一次 submit_video（只重新对账，不会再发 PUT）；'
            + 'storyboard_generate 用原 idempotency_key 调用 generate 只读回放原账本，并核对原任务记录；'
            + 'image_generate 用 jubian_asset list/get 回读资产；'
            + 'erase_subtitle 与 video_upscale 用 jubian_video subtasks 回读该任务。'
            + '**任何情况下都不要换 key 重发**：没有远端证据就保持未知。',
      }
    }
    case 'task': {
      const result = await client.request({ method: 'GET', path: `/admin/aigc/video/task/${need(args.task_id)}` })
      const task = readTaskPage(result.data)
      if (direct && (task.task_id !== args.task_id || args.script_id !== undefined && task.script_id !== args.script_id)) {
        throw new JubianError('CONTRACT_CHANGED', '任务或项目与原单不一致。')
      }
      return { task, ...settledField(await settleTaskRows(ledger, [task])) }
    }
    case 'sources':
      return { sources: await readVideoSources(client, { script_id: need(args.script_id),
        storyboard_id: need(args.storyboard_id) }, deps.videoSources ?? resolveVideoSourceOptions(), deps.signal,
      deps.recordHistoricalVideoSources) }
    case 'episode_downloads':
      return { episode_downloads: await reconcileEpisodeDownloads(client, { script_id: need(args.script_id),
        episode_id: need(args.episode_id, 'episode_id'), download_dir: need(args.download_dir, 'download_dir') },
      deps.videoSources ?? resolveVideoSourceOptions(), deps.episodeDownloads ?? resolveEpisodeDownloadOptions(), deps.signal) }
    case 'tasks': {
      const scriptId = need(args.script_id)
      const { num, size } = pageSelection(args)
      const taskType = args.task_type
      if (taskType !== undefined && (!Number.isSafeInteger(taskType) || taskType < 1)) {
        throw new JubianError('INVALID_ARGUMENT', 'task_type must be a positive integer when filtering tasks')
      }
      const readPage = async (page: number) => {
        const result = await client.request({
          method: 'GET', path: `/admin/aigc/video/task/list?scriptId=${scriptId}`
            + (taskType === undefined ? '' : `&taskType=${taskType}`) + `&pageNum=${page}&pageSize=${size}`,
          ...(deps.signal === undefined ? {} : { signal: deps.signal }) })
        const tasks = readTaskList(result.data)
        return { tasks, evidence: videoPageEvidence(result.data, tasks.total, tasks.rows.length, page, size) }
      }
      const scope = { script_id: scriptId, task_type: taskType ?? null }
      const parentResultId = args.parent_result_id
      if (parentResultId !== undefined) {
        if (!Number.isSafeInteger(parentResultId) || parentResultId < 1 || num !== 1
          || (taskType !== 10 && taskType !== 20)) {
          throw new JubianError('INVALID_ARGUMENT', 'parent_result_id requires a positive original result ID, task_type 10 or 20, and page 1')
        }
        const { pageLimit, resultLimit } = deps.videoSources ?? resolveVideoSourceOptions()
        const rows: ReturnType<typeof readTaskList>['rows'] = []
        const seen = new Set<number>()
        let remoteTotal: number | undefined
        let complete = false
        let parentIdsKnown = true
        let pagesRead = 0
        for (let page = 1; page <= pageLimit; page++) {
          deps.signal?.throwIfAborted()
          const { tasks, evidence } = await readPage(page)
          pagesRead++
          const ids = tasks.rows.map(row => row.task_id)
          if (ids.length > size || new Set(ids).size !== ids.length || ids.some(id => seen.has(id))
            || tasks.rows.some(row => row.script_id !== scriptId || row.task_type !== taskType)
            || (remoteTotal !== undefined && remoteTotal !== tasks.total)) break
          for (const id of ids) seen.add(id)
          const matches = tasks.rows.filter(row => row.parent_result_id === parentResultId)
          const remaining = resultLimit - rows.length
          rows.push(...matches.slice(0, remaining))
          if (matches.length > remaining || !evidence.total_verified) break
          parentIdsKnown &&= tasks.rows.every(row => row.parent_result_id !== null)
          remoteTotal = tasks.total
          if (seen.size === remoteTotal) { complete = parentIdsKnown; break }
          if (seen.size > remoteTotal || ids.length === 0) break
        }
        return {
          tasks: { scope: { ...scope, parent_result_id: parentResultId }, rows, total: rows.length,
            returned: rows.length, queried_at: new Date().toISOString(), page_num: 1, page_size: size,
            pages_read: pagesRead, total_verified: complete, complete, has_more: complete ? false : null,
            next_page: null, project_complete: false },
          ...settledField(await settleTaskRows(ledger, rows)),
          guidance: '只列出与该原视频结果精确匹配的历史处理任务。用 task 和 subtasks 回读所属集、原结果、任务状态与输出。'
            + 'complete=false 时，尚不能确定有无其他匹配任务。查询不发单。',
        }
      }
      const { tasks, evidence } = await readPage(num)
      const consistent = tasks.rows.length <= size && new Set(tasks.rows.map(row => row.task_id)).size === tasks.rows.length
        && tasks.rows.every(row => row.script_id === scriptId && (taskType === undefined || row.task_type === taskType))
      const complete = evidence.complete && consistent
      return { tasks: { ...tasks, ...evidence, scope, complete, project_complete: taskType === undefined && complete },
        ...settledField(await settleTaskRows(ledger, tasks.rows)),
        guidance: (consistent ? '' : '本页任务清单可能不完整，请检查重复编号、项目归属、类型筛选和分页大小。')
          + 'tasks.rows 仅是本页；scope.task_type=null 表示没有按任务类型筛选。'
          + 'total_verified 和 complete 仅说明 scope 范围内的提供方列表；按类型筛选时 project_complete 恒为 false，'
          + '该类型为空不能说明项目没有任务。未按类型筛选且本次完整，也仅覆盖提供方本次返回的项目列表，不保证保留全部历史；已知任务 ID 仍须单独回读。'
          + '未读完所有页前，不能把未找到某集或某卡当作从未生成。'
          + '提取现有视频请用 sources(script_id,storyboard_id) 查询原卡来源；已有任务继续按原 task_id 回读。' }
    }
    case 'subtasks': {
      const taskId = need(args.task_id)
      // A POST that only reads: the query body carries the parent task id.
      const { num, size } = pageSelection(args)
      const result = await client.request({ method: 'POST',
        path: `/admin/aigc/video/task/sub/list?pageNum=${num}&pageSize=${size}`,
        body: { aigcVideoTaskId: taskId }, ...(deps.signal === undefined ? {} : { signal: deps.signal }) })
      const page = readSubtaskPage(result.data)
      const downloadable = page.rows.filter(row => row.parent_task_id === taskId && row.video_url !== null
        && (SUCCESS_STATUSES as readonly string[]).includes((row.status ?? '').trim().toLowerCase())).length
      // Resolution comparison is a hint, not authorization for paid processing.
      const target = args.delivery_resolution
      // Upscale and erasure submissions point here for progress, so this read also settles their actual charge.
      const settled = await settleLinkedTask(client, ledger, taskId, deps.signal)
      return {
        subtasks: { ...page, ...videoPageEvidence(result.data, page.total, page.rows.length, num, size),
          rows: page.rows.map(row => ({ ...row,
            needs_upscale: target === undefined ? null : needsUpscale(row, target),
            delivery_resolution: target ?? null })) },
        ...settledField(settled),
        guidance: `子结果数组位于 subtasks.rows，subtasks.total 是总数；本页有 ${downloadable} 项属于本任务、已成功且带 video_url 的结果。`
          + '逐项核对 parent_task_id、status 和 video_url 后，用 jubian_media download 下载成功项。'
          + '其他项以各自 status 为准：运行中继续读原任务，失败停止等待并报告；不要把分页对象当数组，也不要仅凭 URL 判成功。'
          + (target === undefined
            ? '未指定 delivery_resolution：无法判断哪些结果低于交付分辨率。'
            : `交付分辨率 ${target}。`)
          + 'needs_upscale=true 仅提示实际分辨率低于交付尺寸，不是内容不可用判定，也不构成付费义务。'
          + 'needs_upscale 只是提示，不会自动提交或付费。'
          + '要不要转高清、要不要先问用户，由你按成片用途和价钱判断。'
          + '普通导出尺寸与真实源分辨率须分别如实报告；本地缩放不等于恢复源画质。'
          + '1080p 是高清目标档位，不承诺精确 1080×1920；实际宽高以输出文件探测为准，不能仅凭档位宣称精确像素或画质改善。'
          + '已授权提交的去字幕与转高清都是异步任务，提交后先做别的，稍后再查。',
      }
    }
    case 'image_generate_batch': {
      deps.signal?.throwIfAborted()
      const limits = deps.imageBatch ?? resolveImageBatchOptions()
      const requests = preparedImageBatch(args, deps.naming ?? resolveNaming(), limits.maxItems)
      // Validate the batch-wide estimate after local item checks and before any
      // provider read; every unpriced item reserves this same amount.
      const estimate = estimatedCostReservation(args)
      const resolveReferences = createImageReferenceResolver(client,
        deps.imageReferenceScan ?? resolveImageReferenceScanOptions(), deps.signal)
      const scriptId = need(args.script_id)
      let projectStyle: ImageStyle | undefined
      const prepared: Array<(typeof requests)[number] & { style: ImageStyle; reference: ImageReferenceResolution }> = []
      for (const request of requests) {
        const style = request.style ?? (projectStyle ??= await readProjectImageStyle(client, scriptId, deps.signal))
        const reference = await resolveReferences({ scriptId, assetType: request.assetType,
          ...(request.item.parent_asset_id === undefined ? {} : { parentAssetId: request.item.parent_asset_id }),
          ...(request.item.references === undefined ? {} : { references: request.item.references }) })
        prepared.push({ ...request, style, reference })
      }
      const catalogueRows = (await client.request({
        method: 'GET', path: `/model/charge/getSelectList?taskType=${TASKS.image}` })).data
      const image = { ...deps.image, selection: imageSelection(args, deps.image?.selection, catalogueRows, deps.image) }
      const quoteEntries: ImageBatchQuoteEntry[] = []
      const fresh: DirectItem[] = []
      for (const [index, { item, key, assetName, assetType, style, reference }] of prepared.entries()) {
        const selection = imageSelection(item, image.selection, catalogueRows, image)
        const submissionCatalogue = imageSubmissionCatalogue(catalogueRows, image, selection)
        const entry = imageBatchQuoteEntry(index, key, assetName, submissionCatalogue, selection,
          order ? undefined : estimate, !!order)
        quoteEntries.push(entry)
        const payload = buildImageRequest({ scriptId, assetName,
          assetType, prompt: need(item.prompt), imageStyle: style,
          references: reference.references,
          ...(item.image_aspect_ratio === undefined ? {} : { aspectRatio: item.image_aspect_ratio }),
          ...(item.parent_asset_id === undefined ? {} : { parentAssetId: item.parent_asset_id }) },
        submissionCatalogue, selection)
        const existing = await ledger.find(key)
        if (order && existing) await ledger.assertPayer(existing, order.payer)
        if (order && !existing) fresh.push({ key, request: bodyHash(payload), label: `生图 ${assetName}`,
          amount: entry.amount ?? '', basis: `剧变目录 ${entry.unit_price} ${entry.unit}` })
        if (existing !== undefined && (existing.method !== 'image_generate' || existing.script_id !== args.script_id
          || existing.request_sha256 !== bodyHash(payload))) {
          throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different image request; image batch preflight refused every fresh item before reservation or payment. Reconcile the original key and its adopted reference before preparing another request')
        }
      }
      // Snapshot the batch's quotation before any reservation, so the caller sees
      // the same accounting the first paid item is checked against.
      const quote = imageBatchQuote(quoteEntries, await readProjectBudget(ledger, scriptId))
      if (order && fresh.length > 0) {
        client.assertHistoryWritable()
        if (fresh.length !== prepared.length) throw new JubianError('CONTRACT_CHANGED', '部分已记录，请先按原单核对整批。')
        await order.reserveImages(ledger, scriptId, fresh, catalogueRows, TASKS.image)
      }
      const results: Record<string, unknown>[] = Array.from({ length: prepared.length }, () => ({}))
      let nextIndex = 0
      const worker = async (): Promise<void> => {
        for (;;) {
          const index = nextIndex++
          if (index >= prepared.length) return
          const current = prepared[index] as (typeof prepared)[number]
          const { item, key, assetName, assetType } = current
          const identity = { index, idempotency_key: key, asset_name: assetName,
            asset_type: assetType, requested_parent_asset_id: item.parent_asset_id ?? null }
          try {
            const result = await videoMethod(client, ledger, {
              ...item, method: 'image_generate', script_id: scriptId, image_style: current.style,
              ...(args.estimated_cost_cny === undefined ? {} : { estimated_cost_cny: args.estimated_cost_cny }),
              ...(args.estimate_basis === undefined ? {} : { estimate_basis: args.estimate_basis }),
            }, { ...deps, image, directOrder: order, imageCatalogue: catalogueRows, deferImageReadback: true,
              preparedImageReference: current.reference })
            results[index] = { ...identity, status: 'returned', ...result }
          } catch (error) {
            let record: Awaited<ReturnType<JubianLedger['find']>>
            let ledgerError: string | null = null
            try { record = await ledger.find(key) } catch (readError) {
              ledgerError = readError instanceof Error ? readError.message : String(readError)
            }
            const ownRecord = record?.method === 'image_generate' ? record : undefined
            results[index] = { ...identity, status: 'error',
              outcome: ledgerError === null && ownRecord === undefined ? 'not_sent' : ownRecord?.outcome ?? 'unknown',
              generation_status: ledgerError === null && ownRecord === undefined
                ? 'not_submitted' : 'reconciliation_required',
              response_sha256: ownRecord?.response_sha256 ?? null,
              record_id: ownRecord?.record_id ?? null,
              record_script_id: ownRecord?.script_id ?? null,
              request_sha256: ownRecord?.request_sha256 ?? null,
              error: error instanceof Error ? error.message : String(error),
              next: ownRecord === undefined && ledgerError === null
                ? '本项未发出计费请求；修正参数或授权后保留同一个 idempotency_key 再调用。'
                : '这项可能已受理或计费；先用同一个 key 查账本并用 jubian_asset list/get 对账，不要换 key 重投。',
              ...(ledgerError === null ? {} : { ledger_error: ledgerError }) }
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(limits.concurrency, prepared.length) }, () => worker()))
      let nextReadback = 0
      const readbackWorker = async (): Promise<void> => {
        for (;;) {
          const index = nextReadback++
          if (index >= results.length) return
          const result = results[index] as Record<string, unknown>
          if (result['status'] !== 'returned' || result['outcome'] !== 'accepted'
            || result['replayed'] !== false) continue
          const assetId = typeof result['parent_asset_id'] === 'number' ? result['parent_asset_id'] : null
          const { item, key } = prepared[index] as (typeof prepared)[number]
          const requestedParentId = item.parent_asset_id
          const readback = await readbackAcceptedImage(client, assetId, deps.image ?? {}, requestedParentId, deps.release)
          const budget = readback.task_id === null ? result['budget'] : withProviderBilling(
            result['budget'] as WriteBudgetReceipt, await settleImageTask(client, ledger, key, readback.task_id, scriptId))
          results[index] = { ...result, budget, asset_status: readback.status,
            generation_status: imageGenerationStatus('accepted', false, readback.status),
            material_id: readback.material_id,
            image_url: readback.image_url, observed_asset_status: readback.observed_status,
            waited_ms: readback.waited_ms, readback_error: readback.error,
            next: imageNext(readback, assetId, requestedParentId) }
        }
      }
      await Promise.all(Array.from({ length: Math.min(limits.concurrency, prepared.length) }, () => readbackWorker()))
      const errors = results.filter(result => result['status'] === 'error').length
      return { script_id: args.script_id, total: results.length, returned: results.length - errors,
        errors, results, quote,
        next: errors === 0
          ? '逐项审核 active/generated 图像并确认出演；failed、timeout、still_running、unverified 与 replayed 项先按各项 next 处理。'
          : '逐项读取 outcome 与 next；unknown 或 accepted 但未拿到图时先对账，不能换 key 重投。' }
    }
    case 'image_generate': {
      requireKey(args.idempotency_key)
      deps.signal?.throwIfAborted()
      // Validate the caller's pricing basis before any read, so a malformed
      // estimate costs no provider request and no ledger line.
      const estimate = estimatedCostReservation(args)
      const managedReference = deps.characterReferenceGeneration
      if (args.character_reference !== undefined && managedReference === undefined) {
        throw new JubianError('INVALID_ARGUMENT', 'Managed character-reference authorization is unavailable')
      }
      if (managedReference !== undefined) {
        if (args.references !== undefined && args.references.length > 0) {
          throw new JubianError('INVALID_ARGUMENT', 'Managed character-reference generation does not accept caller URLs')
        }
        if (args.character_reference?.authorization_id !== managedReference.authorizationId
          || args.character_reference.authorization_version !== managedReference.authorizationVersion
          || need(args.script_id) !== managedReference.scriptId
          || args.character_reference.character_id !== managedReference.characterId
          || args.character_reference.catalog_asset_id !== managedReference.catalogAssetId
          || args.character_reference.image_sha256 !== managedReference.imageSha256
          || args.character_reference.managed_reference_id !== managedReference.managedReferenceId) {
          throw new JubianError('INVALID_ARGUMENT', 'Managed character-reference identity conflicts with Host evidence')
        }
        if (args.parent_asset_id !== undefined) {
          throw new JubianError('INVALID_ARGUMENT', 'Managed character-reference generation cannot replace an existing asset')
        }
      }
      // An episode locates the source scene, but a managed reference always creates
      // the current character's asset. Trust the Host identity over a caller-supplied
      // display name, and do not prefix that character name with EPxx.
      const imageArgs = { ...args }
      if (managedReference !== undefined) {
        delete imageArgs.episode
        imageArgs.asset_name = managedReference.characterName
      }
      const { assetName: characterAssetName, assetType } = imageIdentity(imageArgs, deps.naming ?? resolveNaming(),
        deps.assetNameLimit)
      if (managedReference !== undefined && assetType !== 1) {
        throw new JubianError('INVALID_ARGUMENT', 'Managed character-reference target must be the current project character')
      }
      // Provider asset names must be unique within a project. Keep the Host-checked
      // character identity, but name this one-shot derivative independently of any
      // existing official or fallback asset for the same character.
      const assetName = managedReference === undefined ? characterAssetName
        : `${characterAssetName}-参考候选-${managedReference.authorizationId.slice(0, 8)}`
      const prompt = need(args.prompt)
      const scriptId = need(args.script_id)
      let imageStyle = requestedImageStyle(prompt, args.image_style)
      const resolveReferences = createImageReferenceResolver(client,
        deps.imageReferenceScan ?? resolveImageReferenceScanOptions(), deps.signal)
      let resolvedReference: Promise<ImageReferenceResolution> | undefined
      const reference = () => resolvedReference ??= Promise.resolve(deps.preparedImageReference ?? resolveReferences({
        scriptId, assetType,
        ...(args.parent_asset_id === undefined ? {} : { parentAssetId: args.parent_asset_id }),
        ...(args.references === undefined ? {} : { references: args.references }),
      }))
      // Use the same permitted catalogue rows to build the request and reserve its cost.
      let catalogueRows: unknown
      let rawCatalogue: unknown
      let selection: ImageModelSelection
      let selectors: ImageModelSelectors | undefined
      let result: Awaited<ReturnType<typeof writeUnderLedger>>
      try {
        result = await writeUnderLedger(client, ledger, args.idempotency_key, 'image_generate',
          async () => {
            const style = imageStyle ??= await readProjectImageStyle(client, scriptId, deps.signal)
            const rows = deps.imageCatalogue !== undefined ? deps.imageCatalogue : (await client.request({
              method: 'GET', path: `/model/charge/getSelectList?taskType=${TASKS.image}` })).data
            rawCatalogue = rows
            selection = imageSelection(args, deps.image?.selection, rows, deps.image)
            catalogueRows = imageSubmissionCatalogue(rows, deps.image, selection)
            selectors = resolveImageModel(catalogueRows, selection, args.image_aspect_ratio)
            return buildImageRequest({ scriptId, assetName,
              assetType, prompt, imageStyle: style,
              references: managedReference === undefined ? (await reference()).references : [managedReference.materialUri],
              ...(args.image_aspect_ratio === undefined ? {} : { aspectRatio: args.image_aspect_ratio }),
              ...(args.parent_asset_id === undefined ? {} : { parentAssetId: args.parent_asset_id }) }, catalogueRows, selection)
          },
          body => client.request({ method: args.parent_asset_id === undefined ? 'POST' : 'PUT',
            path: '/aigc/asset', body: need(body) }),
          () => {
            const price = readImageDisplayPrice(catalogueRows, selection)
            const observedAt = new Date().toISOString()
            if (order) {
              const amount = price.status === 'available' && typeof price.unit_price === 'number' && isFixedImagePriceUnit(price.unit)
                ? estimatedYuan(price.unit_price, 1, 1) : undefined
              if (!amount) throw new JubianError('BUDGET_EXCEEDED', '未核实剧变按张单价，未提交。')
              return { amount, unit: 'CNY', observedAt }
            }
            const cents = price.status === 'available' && isFixedImagePriceUnit(price.unit)
              ? centsOf(String(price.unit_price)) : null
            if (cents !== null && Number.isSafeInteger(cents) && cents >= 1) {
              // The live per-image price always wins over a caller estimate.
              return { amount: String(price.unit_price), unit: 'CNY', observedAt }
            }
            // No per-image price: reserve the caller's stated estimate, exactly as
            // video submission does, so an unpriced catalogue row is still covered.
            return estimate === undefined ? { observedAt } : { ...estimate, observedAt }
          }, { scriptId, verifyReplayBody: true, directOrder: order, directLabel: `生图 ${assetName}`,
            checkCatalogue: () => order?.checkCatalogue(TASKS.image, rawCatalogue),
            beforeReserve: async () => {
              deps.signal?.throwIfAborted()
              await managedReference?.beforeReserve()
              deps.signal?.throwIfAborted()
            },
            ...(managedReference?.preDispatchRecovery === undefined ? {} : {
              preDispatchRecovery: managedReference.preDispatchRecovery,
            }) })
      } catch (error) {
        if (managedReference !== undefined) {
          try {
            managedReference.settleUnknown()
          } catch (_settlementError) {
            // The original paid-request or authorization settlement failure remains authoritative.
          }
        }
        if (error instanceof JubianError && error.code === 'CONTRACT_CHANGED' && /different image request/u.test(error.message)
          && args.parent_asset_id !== undefined && assetType === 1 && args.references === undefined) {
          throw new JubianError('CONTRACT_CHANGED', 'Idempotency key belongs to a different image request; the adopted character reference or other inputs may have changed. No repeat paid request was sent; reconcile the original key before preparing another request')
        }
        throw error
      }
      if (managedReference !== undefined) {
        const receipt = { outcome: result.outcome, response_sha256: result.response_sha256 }
        if (result.replayed) {
          await managedReference.reconcileRecorded(result.outcome, receipt)
        } else if (result.outcome === 'accepted') {
          managedReference.settleAccepted(receipt)
        } else {
          managedReference.settleUnknown(receipt)
        }
      }
      const model = selectors as ImageModelSelectors
      const assetId = result.outcome !== 'accepted' || result.data === null || result.data === undefined
        || !Number.isSafeInteger(Number(result.data))
        ? null : Number(result.data)
      const readback = result.replayed
        ? unread('replayed', '这个 idempotency_key 已有记录：本次没有发送请求，也没有回读资产。'
          + (args.parent_asset_id !== undefined
            ? `原请求针对现有资产 ${args.parent_asset_id}；只读核对该资产新增任务和材质，不能用旧图冒充。`
            : '原回执没有资产 ID；不能把同名历史资产认作本次结果，只能只读核对原请求的精确身份。'))
        : result.outcome === 'accepted'
          ? deps.deferImageReadback
            ? unread('unverified', '批次已受理，正在逐项回读资产状态。')
            : await readbackAcceptedImage(client, assetId, deps.image ?? {}, args.parent_asset_id, deps.release)
          : unread('unverified', '受理结果不是 accepted，无法确认资产是否真的创建；'
            + '仅凭原请求的精确身份只读对账，不能用同名历史资产认领，也不要换 key 重投。')
      const budget = readback.task_id === null ? result.budget : withProviderBilling(result.budget,
        await settleImageTask(client, ledger, requireKey(args.idempotency_key), readback.task_id, scriptId))
      return { replayed: result.replayed, outcome: result.outcome,
        ...(managedReference === undefined ? {} : { character_reference: {
          authorization_id: managedReference.authorizationId,
          authorization_version: managedReference.authorizationVersion,
          managed_reference_id: managedReference.managedReferenceId,
          script_id: managedReference.scriptId,
          character_id: managedReference.characterId,
          role_class: managedReference.roleClass,
          catalog_asset_id: managedReference.catalogAssetId,
          image_sha256: managedReference.imageSha256,
          catalog_status: 'pending_review',
          qa_only: managedReference.authorizationEnvironment === 'isolated_qa',
          project_private_only: managedReference.authorizationEnvironment === 'project_private',
          publish_allowed: false,
          formal_bind_allowed: false,
          cross_project_reuse_allowed: false,
        } }),
        generation_status: imageGenerationStatus(result.outcome, result.replayed, readback.status),
        idempotency_key: args.idempotency_key, response_sha256: result.response_sha256,
        budget,
        identity_reference: result.replayed ? unknownIdentityReference() : managedReference === undefined
          ? (await reference()).identity_reference
          : { status: 'explicit', asset_id: null, material_id: null, url: null,
            reason: '使用 Host 托管并授权的当前角色参考图；生成结果仍须审图后确认出演。' },
        parent_asset_id: assetId,
        ...(args.parent_asset_id === undefined ? {} : { requested_parent_asset_id: args.parent_asset_id }),
        image_style: imageStyle,
        resolution: model.resolution,
        // Which catalogue row was actually bought from, echoed so a price can never
        // be attributed to the wrong platform.
        model_selection: { standard_id: model.standardId, platform_id: model.platformId },
        asset_status: readback.status, material_id: readback.material_id, image_url: readback.image_url,
        observed_asset_status: readback.observed_status, waited_ms: readback.waited_ms,
        readback_error: readback.error,
        next: managedReference === undefined
          ? imageNext(readback, assetId, args.parent_asset_id)
          : managedCharacterReferenceNext(readback, assetId,
            managedReference.authorizationEnvironment, args.parent_asset_id) }
    }
    case 'upscale': {
      requireKey(args.idempotency_key)
      const taskId = need(args.task_id)
      let projectId: number | undefined
      let rawCatalogue: unknown
      let quote: ReturnType<typeof readUpscaleQuote> & { standardId: number; observedAt: string } | undefined
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'video_upscale',
        async () => {
          // The upscale body needs identities the provider splits across two
          // reads: the parent task carries the episode, the child result carries
          // the source identities and duration.
          const { task, media } = await taskMediaRequest(client, taskId, args.script_id, 'current')
          projectId = media.scriptId
          const catalogue = (await client.request({ method: 'GET',
            path: '/model/charge/getSelectList?taskType=20' })).data
          rawCatalogue = catalogue
          const platformId = args.platform_id ?? (args.model_id === undefined ? MEDIAKIT_UPSCALE_MODEL.platformId : undefined)
          const selected = resolvePostProcessModel(catalogue, {
            modelId: args.model_id ?? MEDIAKIT_UPSCALE_MODEL.modelId,
            ...(platformId === undefined ? {} : { platformId }),
            resolution: args.resolution ?? '1080p',
          })
          quote = { ...readUpscaleQuote(catalogue, selected, media.duration), standardId: selected.standardId,
            observedAt: new Date().toISOString() }
          return buildVideoUpscaleRequest({
            ...media,
            taskName: args.task_name
              ?? `${stagePrefix(args, deps.naming)}${task.task_name ?? `task-${taskId}`}-高清转换`,
          }, selected)
        },
        sent => client.request({ method: 'POST', path: '/aigc/storyboard/hdConversion', body: need(sent) }),
        () => ({ ...quote, scriptId: projectId as number }), { directOrder: order, directLabel: `任务 ${taskId} 高清转换`,
          checkCatalogue: () => order?.checkCatalogue(20, rawCatalogue) })
      // Upscaling is asynchronous and was measured taking minutes, so this
      // returns the submission rather than waiting for the result.
      const acceptedTaskId = readUpscaleTaskId({ data: result.data })
      await linkAcceptedTask(ledger, args.idempotency_key, acceptedTaskId)
      return { ...result, accepted_task_id: acceptedTaskId,
        next: '转高清是异步任务，会持续数分钟到十几分钟。不要在这里等待——先做别的，'
          + '之后再用 subtasks 回读该任务的 hd_count / last_task_type / resolution 判断是否转好。'
          + '目标档位不承诺精确像素；交付报告区分目标与文件实际宽高，不因尺寸非精确 1080×1920 就将成功任务记为失败。' }
    }
    case 'retry': {
      requireKey(args.idempotency_key)
      const taskId = need(args.task_id)
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'video_task_retry',
        async () => {
          // The retry service can change a child result's state before it answers
          // (`NoClassDefFoundError` after a successful re-submit), so the gate is
          // read first and from complete evidence: a retry is only sent for a
          // fully terminal failure that produced no file and no real cost.
          const { task, page } = await taskAndSubtasks(client, taskId, 'provider')
          const status = (task.status ?? '').trim().toLowerCase()
          const terminalFailure = (FAILED_STATUSES as readonly string[]).includes(status)
          const settledChild = page.rows.some(row => row.video_url !== null
            || [...SUCCESS_STATUSES, ...ACTIVE_STATUSES].includes((row.status ?? '').trim().toLowerCase()))
          const charged = task.real_cost !== null && task.real_cost !== '0' && task.real_cost !== '0.0'
          if (task.task_id !== taskId || !terminalFailure || settledChild || charged) throw new JubianError('CONTRACT_CHANGED')
          return undefined
        },
        () => client.request({ method: 'POST', path: `/admin/aigc/video/task/retry/${taskId}` }))
      return { ...result,
        next: '重试是服务端状态变更：只在父子任务都已终止失败、没有结果 URL、也没有真实费用时才会发出。'
          + '重试响应异常时不要盲目重提——先回读父任务与生成子素材：子素材已有成功 URL 就按成功处理，'
          + '子素材仍在活动就继续等待，不删除、不创建替代任务。' }
    }
    default:
      throw new JubianError('CONTRACT_CHANGED')
  }
}

/** Reject existing card IDs and unverified material bindings before creation. */
/**
 * Refuse new cards whose name is already used in their episode, so a batch never adds a second card of the same name.
 * Items whose key already has a ledger record, or whose record cannot be read, are left to the ledger write.
 * @param client - Authenticated transport for the read-only inventory.
 * @param ledger - Ledger that tells replays from new sends.
 * @param scriptId - Project the batch writes to.
 * @param items - Validated batch items.
 * @param limits - Inventory page bounds.
 * @param signal - Cancellation for the inventory read.
 * @throws {JubianError} `INVALID_ARGUMENT` naming each clash and the next free `-P` number where the name has one.
 */
async function refuseNameClashes(client: JubianClient, ledger: JubianLedger, scriptId: number,
  items: readonly { key: string; body: Record<string, unknown> }[], limits: { pageSize: number; pageLimit: number },
  signal: AbortSignal | undefined): Promise<void> {
  const fresh: (typeof items)[number][] = []
  for (const item of items) {
    let recorded: boolean
    try { recorded = await ledger.find(item.key) !== undefined } catch (error) {
      // An unreadable ledger fails this item on its own write below, which reports `error`; no clash check is needed for it.
      void error
      continue
    }
    if (!recorded) fresh.push(item)
  }
  if (!fresh.length) return
  const boards = await productionRows(client, scriptId, 'storyboard', limits.pageSize, limits.pageLimit, signal)
  const clashes = fresh.flatMap((item) => {
    const episode = Number(item.body.episodeId), name = String(item.body.storyboardName)
    const names = boards.filter(row => Number(row.episodeId) === episode).map(row => String(row.storyboardName))
    if (!names.includes(name)) return []
    const numbered = /-P\d+$/u.exec(name)
    if (numbered === null) return [`episode ${episode} 「${name}」`]
    const prefix = name.slice(0, numbered.index + 2), used = [...names, ...fresh.map(other => String(other.body.storyboardName))]
      .map(other => other.startsWith(prefix) ? Number(other.slice(prefix.length)) : 0).filter(Number.isSafeInteger)
    return [`episode ${episode} 「${name}」 (next free: ${prefix}${Math.max(0, ...used) + 1})`]
  })
  if (clashes.length) {
    throw new JubianError('INVALID_ARGUMENT', `Storyboard name already used in its episode: ${clashes.join(', ')}; `
      + 'choose an unused name, or edit the existing card with edit_preview → edit_apply')
  }
}

function assertNewStoryboard(body: Record<string, unknown>): void {
  for (const field of ['id', 'storyboardId']) {
    if (body[field] !== undefined && body[field] !== null && body[field] !== '' && body[field] !== 0) {
      throw new JubianError('INVALID_ARGUMENT', 'Existing card IDs cannot be created again; use edit_preview → edit_apply')
    }
  }
  let config: unknown = body.modelConfig
  if (typeof config === 'string') {
    try { config = JSON.parse(config) }
    catch { throw new JubianError('INVALID_ARGUMENT', 'Invalid modelConfig JSON') }
  }
  const modelMaterials = config && typeof config === 'object' && !Array.isArray(config)
    ? (config as Record<string, unknown>).materialList : undefined
  for (const raw of [body.storyboardMaterialList, modelMaterials]) {
    let materials: unknown = raw
    if (typeof materials === 'string') {
      try { materials = JSON.parse(materials) }
      catch { throw new JubianError('INVALID_ARGUMENT', 'Invalid storyboard material list JSON') }
    }
    if (materials === undefined || materials === null) continue
    if (!Array.isArray(materials) || materials.length > 0) {
      throw new JubianError('INVALID_ARGUMENT',
        'UNVERIFIED_STORYBOARD_MATERIALS: create the card with empty material lists, read back its ID, '
        + 'then use select_assets with official project asset IDs; bind audio with audio_preview → audio_apply; no POST sent')
    }
  }
}

/** Prefer an explicit target. A generic session directory may have no project binding. */
async function storyboardCreationDirectory(explicit: string | undefined, workspace: string | undefined): Promise<string | undefined> {
  if (explicit !== undefined || workspace === undefined) return explicit
  try {
    await lstat(resolve(workspace, 'project_config.json'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
  return workspace
}

/** What a replayed erasure key tells the agent: the first submission's task, and how a failed one is tried again. */
const ERASE_REPLAYED = ' 这是同一个 key 第一次提交的回放，没有新建任务。先用 jubian_video subtasks 回读那个任务：'
  + '它在剧变那边失败了，用户又明确要求重试时，用一个新的 idempotency_key 重新提交，erasure_fallback_for_key 填这个 key、resubmit_basis 填用户要求重交的原话（免费通道照样带 only_if_verified_free），不自动重试；'
  + '还在跑或结果不明时只回读，不重交。这段视频的去字幕历史用 jubian_video tasks（task_type=10、parent_result_id=原视频结果 ID）查，'
  + '能用的去字幕模型和价钱用 jubian_catalog models（task_type=10）看。'

/**
 * `jubian_storyboard` — storyboard reads, the free saves, the paid generation,
 * the erasure and the storyboard-native video channel.
 *
 * `save` preserves the provider snapshot with generation disabled. `generate`
 * prepares a native preview or submits that preview under its own fingerprint;
 * keys from the former direct-generation path only replay the original ledger.
 * `get` reports a provider-stated absent card as `status: 'absent'`, and an
 * optional `script_id` the card does not belong to as `status: 'project_mismatch'`.
 * @param client - Jubian transport.
 * @param ledger - Write-path ledger.
 * @param args - Dispatched on `method`.
 * @param deps - Optional seams; the naming convention drives the `erase_subtitle` task name.
 * @returns The requested storyboard view, keyed by the `method` that asked for it.
 */
export async function storyboardMethod(client: JubianClient, ledger: JubianLedger,
  args: MethodArgs, deps: MethodDeps = {}): Promise<Record<string, unknown>> {
  if (args.only_if_verified_free !== undefined
    && (args.method !== 'erase_subtitle' || typeof args.only_if_verified_free !== 'boolean')) {
    throw new JubianError('INVALID_ARGUMENT', 'only_if_verified_free must be a boolean for erase_subtitle')
  }
  const direct = deps.directOnly || ledger.directPayer
  const submitting = ['submit_video', 'submit_video_batch', 'erase_subtitle'].includes(args.method)
    || args.method === 'generate' && (args.preview_path !== undefined || args.idempotency_key !== undefined)
  const order = direct && (submitting || deps.directHost && ['prepare_video', 'generate', 'reconcile_video'].includes(args.method))
    ? await bindDirectOrder(client, deps.directHost) : undefined
  if (order) client = order.client
  const storyboardId = (): number => need(args.storyboard_id)
  switch (args.method) {
    case 'audio_preview': case 'audio_apply':
      return storyboardAudioMethod(client, ledger, args)
    case 'delete_preview':
    case 'delete_apply':
      return storyboardDeleteMethod(client, ledger, args, deps.storyboardBatch ?? resolveStoryboardBatchOptions(),
        deps.deletionTaskScan ?? resolveDeletionTaskScanOptions(), deps.projectInventoryLimits ?? defaultProjectInventoryLimits)
    case 'edit_preview':
    case 'edit_batch_preview':
    case 'edit_apply':
      return storyboardEditMethod(client, ledger, args, deps.storyboardBatch ?? resolveStoryboardBatchOptions(), deps.promptRiskReview)
    case 'create_batch': {
      const limits = deps.storyboardBatch ?? resolveStoryboardBatchOptions()
      const scriptId = positiveInteger(need(args.script_id, 'script_id'))
      const projectDir = await storyboardCreationDirectory(args.project_dir, deps.creationWorkspaceDir)
      if (projectDir !== undefined) await validateProjectBinding(projectDir, scriptId)
      const items = need(args.storyboards, 'storyboards')
      if (!items.length || items.length > limits.maxItems) {
        throw new JubianError('INVALID_ARGUMENT', `storyboards must contain 1..${limits.maxItems} items`)
      }
      const prepared: { key: string; body: Record<string, unknown> }[] = []
      const keys = new Set<string>()
      const targets = new Set<string>()
      for (const [index, item] of items.entries()) {
        const key = requireKey(item.idempotency_key)
        if (keys.has(key)) throw new JubianError('INVALID_ARGUMENT', 'Duplicate storyboard idempotency_key')
        keys.add(key)
        if ((item.body === undefined) === (item.body_path === undefined)) {
          throw new JubianError('INVALID_ARGUMENT', `storyboards[${index}] requires exactly one body or body_path`)
        }
        const raw: unknown = item.body_path === undefined ? structuredClone(item.body)
          : JSON.parse(await readFile(sessionLocalPath(`storyboards[${index}].body_path`, item.body_path, deps.sessionDirectory,
            'nothing was created'), 'utf8'))
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new JubianError('INVALID_ARGUMENT', 'Invalid storyboard body')
        const body = raw as Record<string, unknown>
        assertNewStoryboard(body)
        if (positiveInteger(body.scriptId) !== scriptId) throw new JubianError('INVALID_ARGUMENT', 'Storyboard belongs to another project')
        const episode = positiveInteger(body.episodeId)
        if (typeof body.storyboardName !== 'string' || !body.storyboardName.trim()
          || typeof body.sortOrder !== 'number' || !Number.isSafeInteger(body.sortOrder) || body.sortOrder < 0) {
          throw new JubianError('INVALID_ARGUMENT', 'Storyboard requires storyboardName and nonnegative integer sortOrder')
        }
        const target = `${episode}:${body.storyboardName}`
        if (targets.has(target)) throw new JubianError('INVALID_ARGUMENT', 'Duplicate storyboard name within episode')
        targets.add(target)
        const model: unknown = typeof body.modelConfig === 'string' ? JSON.parse(body.modelConfig) : body.modelConfig
        if (!model || typeof model !== 'object' || Array.isArray(model)
          || typeof (model as Record<string, unknown>).prompt !== 'string'
          || !String((model as Record<string, unknown>).prompt).trim()) {
          throw new JubianError('INVALID_ARGUMENT', `storyboards[${index}] requires modelConfig.prompt; a top-level prompt is not saved`)
        }
        prepared.push({ key, body: { ...body, isGenerate: 0 } })
      }
      await refuseNameClashes(client, ledger, scriptId, prepared, deps.projectInventoryLimits ?? defaultProjectInventoryLimits, deps.signal)
      const results: Record<string, unknown>[] = Array.from({ length: prepared.length }, () => ({}))
      // Numbers are taken in item order before the workers start, so record ids do not depend on which item's reads finish first.
      const recordNumbers = ledger.reserveRecordNumbers(prepared.length)
      const runBatch = async (operation: (item: (typeof prepared)[number], index: number) => Promise<void>) => {
        let cursor = 0
        const worker = async (): Promise<void> => {
          for (;;) {
            const index = cursor++, item = prepared[index]
            if (item === undefined) return
            await operation(item, index)
          }
        }
        await Promise.all(Array.from({ length: Math.min(limits.concurrency, prepared.length) }, () => worker()))
      }
      await runBatch(async (item, index) => {
        const identity = { index, idempotency_key: item.key, script_id: scriptId,
          episode_id: Number(item.body.episodeId), storyboard_name: item.body.storyboardName, sort_order: item.body.sortOrder }
        try {
          const result = await writeUnderLedger(client, ledger, item.key, 'storyboard_create', () => item.body,
            body => client.request({ method: 'POST', path: '/aigc/storyboard', body: need(body) }),
            undefined, { scriptId, verifyReplayBody: true, recordNumber: need(recordNumbers[index]) })
          const id = result.data
          results[index] = { ...identity, status: 'returned', ...result,
            ...(result.outcome === 'accepted' && typeof id === 'number' && Number.isSafeInteger(id) && id > 0
              ? { storyboard_id: id } : {}) }
        } catch (error) {
          let record: Awaited<ReturnType<JubianLedger['find']>>
          let ledgerError: string | null = null
          try { record = await ledger.find(item.key) } catch (readError) {
            ledgerError = readError instanceof Error ? readError.message : String(readError)
          }
          // Only this write's own intent proves a send; a missing or unreadable record cannot.
          const ownRecord = record?.method === 'storyboard_create' ? record : undefined
          results[index] = { ...identity, status: 'error',
            outcome: ledgerError === null && ownRecord === undefined ? 'not_sent' : ownRecord?.outcome ?? 'unknown',
            record_id: ownRecord?.record_id ?? null, response_sha256: ownRecord?.response_sha256 ?? null,
            error: error instanceof Error ? error.message : 'Storyboard creation failed',
            ...(ledgerError === null ? {} : { ledger_error: ledgerError }) }
        }
      })
      const readback = storyboardCreateReadback(client, ledger, scriptId,
        deps.projectInventoryLimits ?? defaultProjectInventoryLimits, deps.signal)
      await runBatch(async (item, index) => {
        const result = need(results[index])
        if (result.storyboard_id !== undefined) return
        const reconciliation = await readback(item.key, item.body)
        result.reconciliation = reconciliation
        if (reconciliation.status === 'verified_matching_card') result.storyboard_id = reconciliation.storyboard_id
      })
      const errors = results.filter(row => row.status === 'error').length
      const verifiedExisting = results.filter(row => (row.reconciliation as { status: string } | undefined)?.status === 'verified_matching_card').length
      const needsReconciliation = results.filter(row => row.storyboard_id === undefined).length
      return { script_id: scriptId, total: results.length, returned: results.length - errors, errors,
        verified_existing: verifiedExisting, reconcile_required: needsReconciliation, results,
        next: '整批创建免费，不生成。供应商直接返回的卡 ID 请用 get 核对；reconciliation.status=verified_matching_card 指已核对项目、分集及卡片内容的既有卡。'
          + '以 reconcile_required 识别待对账项，保留原 key 和 body，已有匹配卡可以复用，状态未知不换 key 重建。'
          + 'outcome=not_sent 表示账本没有本项发送记录，修正原因后可用原 key 重提；'
          + 'outcome=unknown 表示可能已发送，按 reconcile_required 只读对账，不换 key 重建。' + STORED_GENERATION_FLAG_NOTE }
    }

    case 'list': {
      const scriptId = positiveInteger(need(args.script_id, 'script_id'))
      return { storyboards: await storyboardWindow(client, scriptId, args, deps.signal), page_num: args.page_num ?? 1,
        page_size: args.page_size ?? 20,
        next: '按 total 与分页读取当前项目；total 未返回时继续到空页。先按内容确定视频包，不按空卡数量分包，多余空卡保留不用。'
          + '再按分集选择已有视频卡，get 读取详情，'
          + '再 edit_preview/edit_batch_preview → edit_apply 原位填写；仅已有卡不足或用户明确要求新增时 create/create_batch。空项目无需模型配置或手工样本。' }
    }
    case 'get': {
      const requestedId = storyboardId()
      const expectedScript = args.script_id === undefined ? undefined : positiveInteger(args.script_id)
      const result = await client.request({ method: 'GET', path: `/aigc/storyboard/${requestedId}` })
      // The provider states an absent card with its own successful data:null; nothing else is absence.
      if (result.data === null) {
        return { storyboard: null, storyboard_id: requestedId, status: 'absent',
          next: '剧变没有这张分镜卡。先按当前 script_id 用 list 核对 ID；不存在的 ID 不能修改、删除或准备生成，也不要换项目重试。' }
      }
      const storyboard = readStoryboard(result.data, requestedId)
      // A card from another project is not handed back as if it belonged to the requested one.
      if (expectedScript !== undefined && storyboard.script_id !== expectedScript) {
        return { storyboard: null, storyboard_id: requestedId, status: 'project_mismatch',
          script_id: expectedScript, actual_script_id: storyboard.script_id,
          next: `该分镜卡属于剧变项目 ${storyboard.script_id}，不是请求的 ${expectedScript}；不要用另一项目的卡修改、删除或准备生成。` }
      }
      // `readStoryboard` accepted the answer, so it is the card's object.
      deps.cardReads?.store.remember(deps.cardReads.reader, requestedId, result.data as Record<string, unknown>)
      return { storyboard }
    }
    case 'create': {
      requireKey(args.idempotency_key)
      if (args.body !== undefined && args.body_path !== undefined) throw new JubianError('INVALID_ARGUMENT')
      let body = args.body
      if (args.body_path !== undefined) {
        const bodyFile = sessionLocalPath('body_path', args.body_path, deps.sessionDirectory, 'nothing was created')
        let parsed: unknown
        try { parsed = JSON.parse(await readFile(bodyFile, 'utf8')) }
        catch { throw new JubianError('INVALID_ARGUMENT') }
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new JubianError('INVALID_ARGUMENT')
        body = parsed as Record<string, unknown>
      }
      const request = need(body)
      assertNewStoryboard(request)
      const projectDir = await storyboardCreationDirectory(args.project_dir, deps.creationWorkspaceDir)
      if (args.script_id !== undefined || projectDir !== undefined) {
        const scriptId = positiveInteger(need(request.scriptId, 'body.scriptId'))
        if (args.script_id !== undefined && positiveInteger(args.script_id) !== scriptId) {
          throw new JubianError('INVALID_ARGUMENT', 'Storyboard belongs to another project')
        }
        if (projectDir !== undefined) await validateProjectBinding(projectDir, scriptId)
      }
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'storyboard_create', () => ({ ...request, isGenerate: 0 }),
        sent => client.request({ method: 'POST', path: '/aigc/storyboard', body: need(sent) }))
      return { ...result, next: STORED_GENERATION_FLAG_NOTE }
    }
    case 'save': {
      requireKey(args.idempotency_key)
      // With a card check the card is read once, checked, and saved from that same read.
      const check = cardCheckOf(deps), checked = check === undefined ? undefined : await cardOf(client, storyboardId())
      const refusal = checked === undefined ? undefined : check?.refusal(storyboardId(), checked)
      if (refusal !== undefined) return refusal
      const result = await writeUnderLedger(client, ledger, args.idempotency_key, 'storyboard_save',
        () => undefined,
        async () => {
          const current = checked ?? (await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId()}` })).data
          return client.request({ method: 'PUT', path: '/aigc/storyboard',
            body: withGenerationDisabled(current) })
        })
      // A save changes only isGenerate, which the check does not compare.
      if (checked !== undefined) check?.remember(storyboardId(), checked)
      return { ...result, next: STORED_GENERATION_FLAG_NOTE }
    }
    case 'generate': {
      const method = await resolveGenerateMethod(ledger, args)
      if (method === 'legacy_replay') {
        const record = await ledger.find(requireKey(args.idempotency_key))
        if (record?.method !== 'storyboard_generate') throw new JubianError('CONTRACT_CHANGED')
        await ledger.assertPayer(record, order?.payer)
        return { canonical_method: 'legacy_generate_replay', replayed: true,
          outcome: record.outcome ?? 'unknown', response_sha256: record.response_sha256, data: null,
          budget: recordedWriteBudget(record),
          next: '这是原 storyboard_generate 操作的账本回放，未查询或修改当前分镜，未发起生成。'
            + 'accepted 仅表示原请求已被接受，不代表任务或视频成功；unknown 需按原操作核对任务记录，'
            + '不得换 key 重发。先核对原任务结果；未完成对账前不要重新准备并提交同一包。' }
      }
      if (method === 'prepare_video') {
        const storyboard_id = need(args.storyboard_id, 'storyboard_id')
        const project_dir = need(args.project_dir, 'project_dir')
        return { ...await prepareVideoMethod(client, ledger, { script_id: args.script_id, storyboard_id, project_dir,
          content_duration_ms: args.content_duration_ms }, deps.promptRiskReview, deps.videoSources, deps.signal, deps.directOnly, order),
        canonical_method: method }
      }
      requireKey(args.idempotency_key)
      return { ...await submitVideoMethod(client, ledger, { script_id: args.script_id, preview_path: args.preview_path,
        project_dir: args.project_dir, storyboard_id: args.storyboard_id,
        idempotency_key: args.idempotency_key, estimated_cost_cny: args.estimated_cost_cny,
        estimate_basis: args.estimate_basis, resubmit_basis: args.resubmit_basis },
      deps.assertVideoModel, false, deps.signal, deps.beforeVideoSend, order),
      canonical_method: method }
    }
    case 'select_assets': {
      requireKey(args.idempotency_key)
      return await selectAssetsMethod(client, ledger, { storyboard_id: args.storyboard_id,
        selections: args.selections, idempotency_key: args.idempotency_key }, deps.selectionVideoModel, cardCheckOf(deps))
    }
    case 'prepare_video':
      // Free and read-only on the provider: the only write is the local preview.
      return await prepareVideoMethod(client, ledger, { script_id: args.script_id, storyboard_id: args.storyboard_id,
        project_dir: args.project_dir, content_duration_ms: args.content_duration_ms },
      deps.promptRiskReview, deps.videoSources, deps.signal, deps.directOnly, order)
    case 'submit_video': {
      requireKey(args.idempotency_key)
      return await submitVideoMethod(client, ledger, { script_id: args.script_id, preview_path: args.preview_path,
        project_dir: args.project_dir, storyboard_id: args.storyboard_id,
        idempotency_key: args.idempotency_key, estimated_cost_cny: args.estimated_cost_cny,
        estimate_basis: args.estimate_basis, resubmit_basis: args.resubmit_basis },
      deps.assertVideoModel, false, deps.signal, deps.beforeVideoSend, order)
    }
    case 'submit_video_batch':
      return { ...await submitVideoBatchMethod(client, ledger, { script_id: args.script_id,
        project_dir: args.project_dir, items: args.video_previews },
      deps.videoBatch, deps.assertVideoModel, deps.beforeVideoSend, order) }
    case 'reconcile_video':
      return await recoverVideoSubmission(client, ledger, need(args.project_dir, 'project_dir'),
        requireKey(args.idempotency_key), deps.signal) ?? { status: 'reconcile_required', task_id: null }
    case 'erase_subtitle': {
      const key = requireKey(args.idempotency_key)
      const originalKey = args.erasure_fallback_for_key === undefined ? undefined : requireKey(args.erasure_fallback_for_key)
      if (originalKey !== undefined && !args.resubmit_basis?.trim()) {
        throw new JubianError('INVALID_ARGUMENT', 'erasure_fallback_for_key needs resubmit_basis: the person\'s own words asking to erase this video again')
      }
      const taskId = need(args.task_id)
      const onlyIfVerifiedFree = args.only_if_verified_free === true
      const hasCallerEstimate = args.estimated_cost_cny !== undefined || args.estimate_basis !== undefined
      if (onlyIfVerifiedFree && hasCallerEstimate) {
        throw new JubianError('INVALID_ARGUMENT', 'only_if_verified_free requires omitting estimated_cost_cny and estimate_basis')
      }
      const freePriceRequired = 'only_if_verified_free requires a unique live 0.00 CNY erasure quote on the verified route; no erasure was submitted'
      // Read from the task row by the body below; the quote thunk passes it to the
      // budget gate, which cannot ask for a project the caller never states.
      let projectId: number | undefined
      let estimate: ReturnType<typeof estimatedCostReservation>
      let rawCatalogue: unknown
      let catalogueQuote: ReturnType<typeof readSubtitleEraseQuote> | undefined
      const priorKey = await ledger.find(key)
      if (priorKey === undefined) client.assertHistoryWritable()
      const source = priorKey === undefined ? await taskMediaRequest(client, taskId, args.script_id, 'original') : undefined
      let platform: string | undefined
      const submit = async (attempt?: EraseAttempt) => await writeUnderLedger(client, ledger, key, 'erase_subtitle',
        async () => {
          // Identities come from the provider, split across two reads. The
          // rectangle is derived from the source frame rather than drawn by the
          // caller: the workbench scales its preview canvas into video
          // coordinates in a way no caller can reproduce.
          const { task, media } = need(source, 'original source')
          projectId = media.scriptId
          const modelId = need(args.model_id, 'model_id')
          const knownModel = SUBTITLE_ERASE_MODELS.some(id => id === modelId)
          const needsCatalogue = !!order || !knownModel || args.platform_id !== undefined || !hasCallerEstimate
          let selected: ReturnType<typeof resolvePostProcessModel> | undefined
          try {
            let catalogue: unknown
            if (needsCatalogue) {
              try { catalogue = (await client.request({ method: 'GET',
                path: '/model/charge/getSelectList?taskType=10' })).data }
              catch (error) {
                // A known route can retain its older operator-approved estimate when
                // catalogue access is denied. Unknown routes still need live selectors.
                if (order || onlyIfVerifiedFree || !knownModel || args.platform_id !== undefined || !(error instanceof JubianError)
                  || (error.code !== 'PERMISSION_DENIED' && error.code !== 'AUTHENTICATION_REQUIRED')) throw error
              }
            }
            if (catalogue !== undefined) {
              selected = resolvePostProcessModel(catalogue, { modelId,
                ...(args.platform_id === undefined ? {} : { platformId: args.platform_id }),
              })
              rawCatalogue = catalogue
              if ((order || !hasCallerEstimate) && knownModel) catalogueQuote = readSubtitleEraseQuote(catalogue, selected, media.duration)
            }
          } catch (error) {
            if (onlyIfVerifiedFree && error instanceof JubianError) {
              const code = error.code === 'CONTRACT_CHANGED' ? 'BUDGET_EXCEEDED' : error.code
              throw new JubianError(code, freePriceRequired, error.responseEvidence)
            }
            throw error
          }
          if (onlyIfVerifiedFree && catalogueQuote?.verifiedFreeSubtitleErase !== true) {
            throw new JubianError('BUDGET_EXCEEDED', freePriceRequired)
          }
          const request = buildSubtitleEraseRequest(modelId, {
            ...media,
            taskName: args.task_name
              ?? `${stagePrefix(args, deps.naming)}${task.task_name ?? `task-${taskId}`}-去字幕`,
            videoWidth: need(args.video_width),
            videoHeight: need(args.video_height),
            ...(args.subtitle_box === undefined ? {} : { subtitleBox: args.subtitle_box }),
          }, selected, args.erase_mode)
          if (typeof request.platformId !== 'string') throw new JubianError('CONTRACT_CHANGED', 'Unable to identify the erasure channel')
          platform = request.platformId
          return request
        },
        sent => client.request({ method: 'POST', path: '/aigc/storyboard/subtitleEraser', body: need(sent) }),
        () => {
          estimate = estimatedCostReservation(args)
          return { ...(catalogueQuote ?? (order ? undefined : estimate)), scriptId: projectId as number,
            ...catalogueQuote?.verifiedFreeSubtitleErase === true
              ? { standardId: 67, observedAt: new Date().toISOString() } : {} }
        }, { directOrder: order, directLabel: `任务 ${taskId} 去字幕`, checkCatalogue: () => order?.checkCatalogue(10, rawCatalogue),
          ...(attempt === undefined ? {} : { beforeReserve: () => attempt.reserve(need(platform)) }) })
        .catch(async (error: unknown) => {
          const evidence = error instanceof JubianError ? error.responseEvidence : undefined
          if (attempt !== undefined && evidence?.definitiveRejection === 'subtitle_erase_missing_position'
            && evidence.responseSha256 !== null) await attempt.rememberRejection(evidence.responseSha256)
          throw error
        })
      // How the previous attempt's tasks ended is read before any lock, since a terminal state does not change.
      const previous = source === undefined || originalKey === undefined ? undefined
        : new Map(await Promise.all(((await ledger.find(originalKey))?.task_ids ?? [])
          .map(async id => [id, await erasureOutcome(client, id)] as const)))
      const result = source === undefined ? await submit() : await withEraseAttempt(ledger, {
        projectId: source.media.scriptId, taskId, originalResultId: source.media.firstResultId,
      }, { key, originalKey }, previous, submit, deps.signal)
      if (onlyIfVerifiedFree && result.replayed) {
        const prior = await ledger.find(key)
        if (prior?.quoted_amount !== '0.00' || prior.quote_unit !== 'CNY'
          || prior.quote_standard_id !== 67 || !prior.quote_observed_at
          || args.model_id !== AUTOMATIC_ERASE_MODEL
          || (args.platform_id !== undefined && args.platform_id !== 'AI_MEDIA_KIT')
          || (args.script_id !== undefined && prior.script_id !== args.script_id)) {
          throw new JubianError('CONTRACT_CHANGED', 'The recorded erasure key has no matching verified free quote; reconcile the original attempt')
        }
      }
      const recordedTasks = result.replayed ? (await ledger.find(key))?.task_ids : undefined
      const acceptedTaskId = recordedTasks?.length === 1 ? String(recordedTasks[0])
        : readSubtitleTaskId({ code: 200, data: result.data })
      await linkAcceptedTask(ledger, key, acceptedTaskId)
      return { ...result, accepted_task_id: acceptedTaskId,
        ...(onlyIfVerifiedFree ? { verified_free: true } : {}),
        next: '去字幕是异步任务。不要在这里等待——先做别的，之后用 subtasks 回读；只有 subtitle_erased=true 且 video_url 有值才表示当前文件已有成功的去字幕记录。'
          + (result.replayed ? ERASE_REPLAYED : '')
          + (!result.replayed && estimate !== undefined
            ? ` 本次按调用方声明的估算 ${estimate.amount} CNY 预留，不是供应商报价或实际结算金额；依据为本次 estimate_basis，实际费用仍待供应商结算。` : '')
          + (!result.replayed && catalogueQuote !== undefined
            ? ` 本次按 ${catalogueQuote.basis} 预留 ${catalogueQuote.amount} CNY。` : '') }
    }
    default:
      throw new JubianError('CONTRACT_CHANGED')
  }
}

/**
 * `jubian_media` — download provider media bytes to a local file for inspection.
 *
 * The bytes never enter a tool result: a result carrying tens of megabytes of
 * base64 would poison every later request's context. This method writes the file
 * and returns its path, size and digest, and a caller then reads that path with
 * its own image or frame-extraction tool. A conflicting extension is replaced
 * with the decoded format's extension, so the returned path is authoritative.
 *
 * The write goes through Node's filesystem rather than the harness `fs` service,
 * which exposes only `writeText` and has no binary write. Jubian's CDN needs no
 * credential, so this sends none.
 * @param args - `media_url`, `media_kind` and `output_path` are required.
 * @param signal - Caller cancellation for the transfer or local verification.
 * @param sessionDirectory - The calling Session's working directory, which a relative output_path names a file in.
 * @returns The verified local file metadata and, for resumable downloads, its receipt path.
 * @throws {JubianError} `INVALID_ARGUMENT` for a relative output_path when the call has no Session working directory.
 */
export async function mediaMethod(args: MethodArgs, signal?: AbortSignal, sessionDirectory?: string): Promise<Record<string, unknown>> {
  const kind = need(args.media_kind)
  const source = need(args.media_url)
  const requested = sessionLocalPath('output_path', need(args.output_path), sessionDirectory, 'nothing was downloaded')
  // Videos keep a tool-issued download receipt by default: formal source review accepts only that evidence,
  // and an agent cannot reconstruct it afterwards. Explicit resume:false keeps the plain overwrite path.
  if (args.resume ?? kind === 'video') return await resumeMediaDownload(source, kind, requested, signal)
  const downloaded = await downloadOriginal(source, kind, signal)
  const target = downloadedMediaPath(requested, downloaded.media_type)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, downloaded.bytes)
  return { path: target, kind: downloaded.kind, media_type: downloaded.media_type,
    bytes: downloaded.bytes.byteLength, sha256: downloaded.sha256 }
}
