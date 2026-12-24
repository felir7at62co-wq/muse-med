/**
 * Jubian tools: one plugin row any DSH preset can mount.
 *
 * The tool descriptions carry the facts a model cannot infer from the schema:
 * which methods really cost money, which one changes provider state through a
 * GET verb, and that a timeout never means "safe to retry".
 *
 * Every write method requires the caller's `idempotency_key`. The key is never
 * generated here: a generated key would let a retry after an ambiguous outcome
 * bypass the record of the first attempt, which is the only thing standing
 * between a timeout and a second charge.
 *
 * The row mounts {@link JubianToken} beside the tools. The same credential the
 * tools resolve is the one a person edits in Web Settings, so the page that
 * writes it belongs to the package that consumes it rather than to a generic
 * configuration surface that can write any reference.
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { deletionInspectionReason } from './storyboard-delete.ts'
import { resolveDeletionTaskScanOptions } from './storyboard-delete-tasks.ts'
import { STORYBOARD_WRITE_REMINDER } from './storyboard-edit.ts'
import { resolvePromptRiskReview } from './prompt-risk.ts'
import type { PromptRiskReviewConfig } from './prompt-risk.ts'
import { audioDeletionInspectionReason, resolveAudioReferenceScanOptions } from './audio-asset-delete.ts'
import { resolveAssetRegistrationScanOptions } from './asset-register.ts'
import { join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-subagent'
import type { CharacterReferenceAuthority } from '@deepseek-ai/dsh-tool-character-reference'
import type { MuseAccountService } from '@deepseek-ai/dsh-muse-account'
import { readMediaPostprocess } from './mediakit.ts'
import { captureMediaOutputRoot, MediaDownloadBatch } from './media-batch.ts'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { assertProposalExposure } from './request-exposure.ts'
import { goalProgressNote, goalReadObservationSource } from './goal-progress-note.ts'
import { goalLocalReadHandoff } from './goal-local-handoff.ts'
import { orderedCards, uniqueShot, unpositionedEpisodes } from './ordered-cards.ts'
import { collectionBoardMatch, currentInventoryCount, inventoryFactMismatch, resolveBoard, resolveCollectionMembership } from './board-intent.ts'
import { neutralVideoAssignment } from './episode-order.ts'
import { productionRows } from './project-inventory.ts'
import { ActionRecordError, ProjectSelectionRequired, actionBudget, actionState, assertCompleteEpisode,
  actionPointer, assertNamedVideoProject, assertPaidVideoIntent, contextPath, matchesTaskRecord,
  captureEpisodeContext, compoundRepairScopeFeedback, namedSeriesRequiresInventory, needsWholeEpisode, originalObject,
  confirmImplicitVideoTargets, paidVideoIntent, pendingOperator, recordActionTurn, recordVideoInstruction,
  sameVideoProjectDirectory, taskCollectionMatch, voiceInputRequired, previewPresentationRequired,
  canOfferPreview, hasCurrentPreview, hasPreviewGroup, missingActionContext, preparedVideoRecorder, VideoActionsRequired,
  NamedVideoProjectUnverified, unnumberedNamedSeries, VideoProjectRedirectMismatch,
  type ConfirmedVideoPreviews, type VideoPaymentTarget } from './video-intent.ts'
import { withinSelection } from './operator-boundary.ts'
import { VideoConditionError } from './video-conditions.ts'
import { MEDIAKIT_UPSCALE_MODEL, readProjectDetail } from '@deepseek-ai/dsh-jubian-api'
export type { SerialDeliveryEvidence } from './video-intent.ts'
import { installCoordinatedVideoFence } from './coordinated-video-control.ts'
export type { CheckCoordinatedVideoOwner, CoordinatedVideoTarget, CoordinatedVideoFence } from './coordinated-video-control.ts'
import { HarnessError, type ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { JUBIAN_TOKEN_REF, checkBudget, configuredJubianClient, JubianError, JubianLedger,
  readProjectBudget, reconcileUpscaleBatchCharges, updateEpisodeVideoBudget, updateProjectBudget, updateUpscaleBatchBudget, workspacePipelineToken } from '@deepseek-ai/dsh-jubian'
import { museVoiceCoordinator } from './voice-coordination.ts'
import { budgetApproval, budgetCents, episodeVideoBudgetQuestion, JubianBudgets, upscaleBudgetReviewInstruction } from './budget.ts'
import { readUpscaleBudgetProposal, readUpscaleCharges } from './upscale-orders.ts'
import { recordUpscaleProject, upscaleCheck, upscaleIntent } from './upscale-intent.ts'
import { assertNewNativeDispatchAllowed, reconcileFencedVideo, reconcileMixedVideoBatch, reconcileRecordedVideo, recordedBudgetEpisode, resolveGenerateMethod, resolvePreviewPath, validateProjectBinding } from './native.ts'
import { assetMethod, catalogMethod, mediaMethod, resolveImageBatchOptions, resolveStoryboardBatchOptions, storyboardMethod, videoMethod } from './methods.ts'
import type { ImageMethodOptions, MethodArgs } from './methods.ts'
import { resolveVideoSubmitPaths } from './video-submit-paths.ts'
import { manuscriptMethod, type ManuscriptArgs } from './manuscript.ts'
import { projectMethod, type ProjectArgs } from './project.ts'
import { projectShareMethod, type ProjectShareArgs } from './project-share.ts'
import { defaultProjectInventoryLimits } from './project-inventory.ts'
import { findMethod } from './find.ts'
import type { FindArgs } from './find.ts'
import { claimMethod, claimWatchArgs, claimWatchJob, resolveClaimWatchConfig } from './claim.ts'
import type { ClaimArgs, ClaimWatchArgs, ClaimWatchConfig } from './claim.ts'
import { seriesBudgetLimit } from './budget-settings.ts'
import { JubianImageRoutes, pinnedImageSelection } from './image.ts'
import { resolveImageReferenceScanOptions } from './image-continuity.ts'
import type { ImageRouteConfig } from './image.ts'
import { ASSET_CATEGORIES, resolveNaming } from './naming.ts'
import type { Naming } from './naming.ts'
import { organizeMethod } from './organize.ts'
import { modelMethod } from './model-settings.ts'
import { checkNativeEpisodeBudget, currentShotVersion, occupiedVideoCards, paymentTarget, readVideoBatchPreviews, resolveVideoBatchOptions, unusedCanvasPlaceholders, videoBatchReport, videoCatalogue } from './native.ts'
import { checkActionBudget, checkedVideoActions, videoActionArgument, VideoActionRecheck, VideoEstimateRequired,
  videoOrderContext } from './video-actions.ts'
import { increasedVideoEstimate, videoEstimate, VideoQuoteMismatch } from './video-quote.ts'
import { NO_ALTERNATE_VIDEO_SUBMISSION, videoScopeRecovery } from './video-scope-recovery.ts'
import { JubianToken } from './token.ts'
import { JubianVideoSelection, assertSavedVideoModel, readSavedVideoModel, unattendedMode } from './video-session.ts'
export { JubianVideoSelection } from './video-session.ts'
export { productionRows, readProductionLibrary, productionCard, publishProductionCard, reviewProductionVoicePeriod } from './production.ts'
export type { ProductionLibraryEntry, ProductionCardInput } from './production.ts'
export type { VideoModelOption, SessionVideoSelection } from './video-session-types.ts'
import { estimatedCostReservation, need, requireArguments, requireKey } from './write.ts'
import {
  CHARACTER_REFERENCE_PRIVATE_ENVIRONMENT,
  openCharacterReferenceQaAuthorizationStore,
} from './character-reference-qa-authorization.ts'
import { createCharacterReferenceQaBridge } from './character-reference-qa-bridge.ts'
import { authorizeProjectPrivateCharacterReference } from './character-reference-private-authorize.ts'
import type { UserQuestionService } from '@deepseek-ai/dsh-user-questions'
import type {
  CharacterReferenceQaGenerationRequest,
  CharacterReferenceQaUploadRequest,
} from './character-reference-qa-bridge.ts'
import { resolveWatchConfig, watchArgs, watchJob } from './watch.ts'
import { GenerationWatchRuntime } from './generation-watch.ts'
import { GenerationWatchOwnershipConflict, GenerationWatchStore } from './generation-watch-store.ts'
import { managedVideoReceipt } from './managed-video-receipt.ts'
import { GenerationSessionBindings, GenerationWorkspaceBusy, captureGenerationBinding, containsGenerationPath } from './generation-binding.ts'
import type { GenerationSessionBinding, GenerationWorkspaceIdentity } from './generation-binding.ts'
import { registerGenerationWatchDelivery } from './generation-watch-delivery.ts'
import { createNativeGenerationDelivery } from './generation-watch-native-delivery.ts'
import { resolveVideoSourceOptions } from './video-sources.ts'
import type { HistoricalVideoSourceEvidence } from './video-sources.ts'
import { createHistoricalVideoSourceVerifier } from './prior-video-source.ts'
import { generatedVoice } from './generated-voice.ts'
import { registerAudioAsset } from './audio-asset-register.ts'
export type { HistoricalVideoSourceIdentity } from './video-sources.ts'
export type { HistoricalVideoSourceReceipt, HistoricalVideoSourceVerifier } from './prior-video-source.ts'
import { mountVideoRecovery, resolveVideoRecovery, type VideoRecoveryConfig } from './video-recovery-config.ts'
export { JubianVideoRecovery, ApprovedSourceCancelled, ApprovedSourceCancellationError } from './video-recovery-service.ts'
import { EPISODE_UI_CONFIG_GLOBAL, EpisodeUiConfig } from './episode-ui-config.ts'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { JubianEpisodeDelivery, resolveEpisodeDelivery, type EpisodeDeliveryConfig } from './episode-delivery-service.ts'
export { JubianEpisodeDelivery } from './episode-delivery-service.ts'
export type { JubianEpisodeDeliveryOptions } from './episode-delivery-service.ts'

export { JubianToken } from './token.ts'
export { JubianImageRoutes, pinnedImageSelection } from './image.ts'
export type { ImageRouteConfig } from './image.ts'

export const name = 'tool-jubian'
export const inject = ['tools', 'credentials']

/** Where the tool row keeps its ledger and which origin it calls. */
export interface Config extends ImageRouteConfig, VideoRecoveryConfig, EpisodeDeliveryConfig {
  /** Opt in to same-Session original video proof for local dialogue repairs. Defaults to false. */
  historicalVideoSourceVerification?: boolean
  /** Browser pending-episode polling interval; integer 100..60000ms, default 1000. */
  episodePollIntervalMs?: number
  /** Rows per read-only existing-video history page; integer 1..100, default 100. */
  videoSourcePageSize?: number
  /** Maximum pages per existing-video history scan; integer 1..100, default 20. */
  videoSourcePageLimit?: number
  /** Maximum task details inspected for existing video; integer 1..100, default 50. */
  videoSourceTaskLimit?: number
  /** Maximum verified video sources returned per inspection; integer 1..100, default 20. */
  videoSourceResultLimit?: number
  /** Maximum JSON characters in one source result; integer 2048..1000000, default 12000. */
  videoSourceMaxResultChars?: number
  /** Optional literal-term findings in free edit previews and video preparation; never blocks execution. */
  promptRiskReview?: PromptRiskReviewConfig
  /** Enable conversation-owned video choices; defaults to false outside Muse. */
  sessionVideoSelection?: boolean
  /** Initial live specification for sessions without a saved video choice; never replaces an existing selection. */
  defaultVideoModel?: {
    /** Exact live catalogue model identifier. */
    modelId: string
    /** Provider channel containing the initial specification. */
    platformId: string
    /** Supported resolution of the initial specification. */
    resolution: string
  }
  /** Directory holding the write ledger; defaults to `<DSH_HOME>/jubian/ledger`. */
  ledgerRoot?: string
  /** Expose per-episode base-video budget authorization in this Host. */
  episodeVideoBudget?: boolean
  /** Repository-external append-only authorization database for explicitly scoped isolated QA reference use. */
  characterReferenceQaAuthorizationDatabasePath?: string
  /** Owner-private root that must contain the isolated QA authorization database and SQLite sidecars. */
  characterReferenceQaAuthorizationDataRoot?: string
  /** Origin override; defaults to the client's own default base URL. */
  baseUrl?: string
  /** Maximum bytes read for a local screenplay document upload; positive integer, default 33554432. */
  documentUploadMaxBytes?: number
  /** Total document-upload timeout including destination discovery; positive integer milliseconds, default 120000. */
  documentUploadTimeoutMs?: number
  /** Rows per project/share inventory page; integer 1..1000, default 100. */
  projectSharePageSize?: number
  /** Maximum pages per project/share inventory; integer 1..100, default 20. */
  projectSharePageLimit?: number
  /** Maximum selectable directory entries; integer 1..100000, default 10000. */
  projectShareMaxDirectoryItems?: number
  /** Maximum bytes in a frozen share preview; integer 1024..33554432, default 2097152. */
  projectShareMaxPreviewBytes?: number
  /** Maximum JSON characters returned for share queries; integer 2048..1000000, default 24000. */
  projectShareMaxResultChars?: number
  /** Per-call abort budget in milliseconds. */
  timeoutMs?: number
  /** Ask the Muse gateway to route eligible video post-processing jobs to MediaKit. */
  mediaKitPostprocess?: boolean
  /** Watch polling interval in milliseconds; integer 1..60000, default 15000. */
  watchPollIntervalMs?: number
  /** Watch deadline in milliseconds; integer 1..86400000, default 1800000. */
  watchTimeoutMs?: number
  /** Enforce the direct operator's project/episode scope before a new video submission. */
  requireVideoIntent?: boolean
  /** Keep native video submissions under Host observation across session idle and Host restart. */
  generationWatch?: boolean
  /** Private directory holding unfinished generation watches and completion notices. */
  generationWatchRoot?: string
  /** Pool claim watcher interval in milliseconds; integer 1000..60000, default 5000. */
  claimPollIntervalMs?: number
  /** Maximum authorized claim window in milliseconds; integer 1000..86400000, default 7200000. */
  claimMaxWindowMs?: number
  /** Maximum lead time before a claim window starts, in milliseconds; default 86400000. */
  claimMaxLeadMs?: number
  /** Pool rows per scan request; integer 1..1000, default 300. */
  claimScanPageSize?: number
  /** Maximum pages per complete pool scan; integer 1..100, default 50. */
  claimScanPageLimit?: number
  /** Maximum distinct IDs one claim job may submit; integer 1..100, default 100. */
  claimMaxItems?: number
  /**
   * Whether the workspace's own pipeline secret file may stand in for a missing
   * credential-store value; defaults to true.
   */
  workspaceSecrets?: boolean
  /**
   * How long `image_generate` waits for an active parent or a verified active
   * unselected image candidate before reporting a timeout, in milliseconds;
   * defaults to 180000, because a measured asset took one to two minutes.
   */
  imageActiveTimeoutMs?: number
  /** Delay between the readback polls above, in milliseconds; defaults to 3000. */
  imageActivePollMs?: number
  /** Maximum concurrent paid image requests in one batch; integer 1..8, default 3. */
  imageBatchConcurrency?: number
  /** Maximum image requests accepted in one batch; integer 1..100, default 12. */
  imageBatchMaxItems?: number
  /** Rows per page when resolving a character's adopted image; integer 1..1000, default 1000. */
  imageReferencePageSize?: number
  /** Maximum pages per complete adopted-image scan; integer 1..100, default 100. */
  imageReferencePageLimit?: number
  /** Rows per image-registration inventory page; integer 1..1000, default 1000. */
  assetRegistrationPageSize?: number
  /** Maximum pages per complete image-registration inventory; integer 1..100, default 100. */
  assetRegistrationPageLimit?: number
  /** Maximum concurrent storyboard PUTs after a whole-batch preflight; integer 1..8, default 3. */
  videoBatchConcurrency?: number
  /** Maximum distinct storyboard previews in one paid batch; integer 1..100, default 100. */
  videoBatchMaxItems?: number
  /** Maximum concurrent free storyboard POSTs; integer 1..8, default 4. */
  storyboardBatchConcurrency?: number
  /** Maximum prepared storyboard bodies per call; integer 1..1000, default 1000. */
  storyboardBatchMaxItems?: number
  /** Rows per deletion fallback project-task or child page; integer 1..100, default 100. */
  storyboardDeleteTaskPageSize?: number
  /** Maximum pages per complete deletion fallback project or child snapshot; integer 1..100, default 20. */
  storyboardDeleteTaskPageLimit?: number
  /** Rows per page during audio registration and card-reference inspection; integer 1..1000, default 1000. */
  audioReferencePageSize?: number
  /** Maximum pages in complete audio inventory/reference scans; integer 1..100, default 100. */
  audioReferencePageLimit?: number
  /**
   * Separator between the segments of a composed asset name; defaults to `｜`.
   * Applies only to names this row composes from an `episode` argument — a caller
   * that passes no episode keeps its own `asset_name` and `task_name` verbatim.
   */
  nameSeparator?: string
  /**
   * Episode token of an asset that serves the whole series; defaults to `全剧`.
   * A caller passes exactly this value as `episode` to place an asset outside any
   * one episode.
   */
  seriesLabel?: string
  /**
   * Where `jubian_organize` writes its index, relative to the project directory;
   * defaults to `_probe/asset-index.md`.
   */
  assetIndexPath?: string
}

/** The one sentence every write method's description carries. */
const WRITE_NOTE = '写方法必须提供 idempotency_key（批量方法在每个项目里提供）：同一请求的同一个 key 不会重复发送，重复调用会返回既有记录（replayed=true）；不同请求不能复用 key。'
  + '超时或结果未知时不要换 key 重试——先用同一个 key 再调一次。'

export { workspacePipelineToken } from '@deepseek-ai/dsh-jubian'

/** Arguments shared by more than one tool; each tool lists only what it accepts. */
const VIDEO_ESTIMATE_ARGS = {
  estimated_cost_cny: { type: 'string', description: '本包预计费用（人民币十进制字符串）。由 Agent 按项目所选模型的实时目录价格、包时长/用量或同规格已结算费用估算；不是让用户填写，也不改变每项目默认4000元额度。' },
  estimate_basis: { type: 'string', description: '本包估价依据：模型/平台、价格单位、时长/用量假设或同规格实际费用。提供估价时必填；估算不是实际结算金额。' },
} as const

const ARGS = {
  idempotency_key: { type: 'string', description: `写方法必填；读方法忽略。${WRITE_NOTE}` },
  task_type: { type: 'number', description: 'models 必填：1=视频，2=图片，10=去字幕，20=转高清。' },
  standard_id: { type: 'number', description: 'rate 必填：models 返回的模型计价行 id/standardId，不是 videoStandards 中的 videoStandardId。' },
  script_id: { type: 'number', description: '剧变项目 ID（scriptId）。erase_subtitle 与 upscale 从任务行读取它，'
    + '不必单独提供；其余方法按上面的必填说明传入。' },
  page_num: { type: 'number', description: '页码，默认 1。' },
  page_size: { type: 'number', description: '每页条数，默认 20，上限 1000。' },
  asset_id: { type: 'number', description: 'get / generated_image 必填：主体资产 ID。' },
  material_id: { type: 'number', description: 'confirm_casting 必填：生成材质 ID（不是父资产、不是任务 ID）。' },
  storyboard_id: { type: 'number', description: '分镜 ID。' },
  task_id: { type: 'number', description: 'task / subtasks 必填：视频任务 ID。' },
  asset_name: { type: 'string',
    description: '普通 image_generate 与 rename 必填：资产名；Host 托管人物库参考生图可省略，以已核验角色名为准。'
      + '给了 episode 时这里只写资产自己的名字（如 `红包`），插件按规范补齐前缀与类别段；'
      + '不给 episode 时原样发送。rename 发送的就是最终的完整名称。' },
  asset_type: { type: 'number', enum: [1, 2, 3],
    description: 'image_generate 的资产类别号：1=角色，2=场景，3=道具。'
      + '给了 asset_category 时可以不传（插件按类别推导）；两个都给时必须一致。'
      + '场景与道具必须传 2/3——一律传 1 会把它们建进控制台的角色库。' },
  prompt: { type: 'string', description: 'image_generate 必填：图片提示词。' },
  items: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    idempotency_key: { type: 'string', required: true,
      description: '本项独立的幂等键；批次顶层不使用 idempotency_key。未知结果必须用本项原 key 对账。' },
    asset_name: { type: 'string', required: true, description: '本项资产名；episode 与 asset_category 可组成规范名称。' },
    asset_type: { type: 'number', enum: [1, 2, 3], description: '1=角色，2=场景，3=道具；与 asset_category 二选一。' },
    asset_category: { type: 'string', enum: [...ASSET_CATEGORIES], description: '资产类别；给 episode 时必填。' },
    episode: { type: 'string', description: '集号或全剧；按规范组合资产名。' },
    prompt: { type: 'string', required: true, description: '本项图片提示词。' },
    image_style: { type: 'string', enum: ['live_action', 'anime', 'realistic_3d'],
      description: '本项风格：真人用 live_action，2D/3D动漫用 anime，3D 写实用 realistic_3d。省略时读提示词首行声明，再读项目设置。' },
    image_spec_id: { type: 'integer', description: '本项可选：模型 videoStandards 中的精确 id；同画幅/分辨率有多条规格时指定。' },
    image_model_id: { type: 'string', description: '本项可选的 task_type=2 实时目录精确 modelId；省略沿用已选默认生图模型。' },
    image_resolution: { type: 'string', description: '本项可选的目录分辨率，如 1K、2K、4K。' },
    image_platform_id: { type: 'string', description: '本项可选的实时通道 platformId；切换前核对授权、价格与旧任务。' },
    image_aspect_ratio: { type: 'string', enum: ['16:9', '9:16'], description: '本项图片画幅；省略时沿用批次 image_aspect_ratio。' },
    references: { type: 'array', items: { type: 'string' }, description: '本项有序参考图 HTTPS URL；角色重生成省略时继承本项目该父资产唯一已采用图片，显式 [] 表示不用参考。新建同一人物的换装或状态资产时，显式引用已认可的人脸图，不凭同名推断身份。' },
    parent_asset_id: { type: 'number', description: '可选：重生成的父资产 ID；省略则新建。' },
  } }, description: 'image_generate_batch 必填：同一 script_id 下各不相同的资产请求；每项独立 key，整批先校验后并发执行。' },
  image_style: { type: 'string', enum: ['live_action', 'anime', 'realistic_3d'],
    description: 'image_generate 的风格：真人用 live_action，2D/3D动漫用 anime，3D 写实用 realistic_3d。省略时先识别提示词首行声明（可带“项目风格：”），再读取项目风格；项目未保存风格时默认真人。与首行冲突或无法继承项目风格时不提交收费请求。image_generate_batch 仅接受每项 items.image_style。' },
  image_spec_id: { type: 'integer', description: 'image_generate 可选或 image_generate_batch 默认：所选模型 videoStandards 的精确 id，不能把模型计价行 id 当成此规格 id。' },
  image_model_id: { type: 'string', description: 'image_generate 可选或 image_generate_batch 默认：task_type=2 实时目录中的精确 modelId；显式选模型时重新匹配其通道，不套用其他模型的默认通道。' },
  image_resolution: { type: 'string', description: 'image_generate 可选或 image_generate_batch 默认：所选模型目录支持的分辨率，如 1K、2K、4K；批次每项可覆盖。' },
  image_platform_id: { type: 'string', description: 'image_generate 可选或 image_generate_batch 默认：实时目录中的指定 platformId；省略时使用设置或部署已选通道。切换前核对价格、授权和上一笔结果；超时或未知结果不能直接换通道重投。' },
  image_aspect_ratio: { type: 'string', enum: ['16:9', '9:16'],
    description: 'image_generate 可选或 image_generate_batch 默认：图片画幅；批次每项可覆盖，全部省略时保持 16:9。按所选通道的实时规格目录选择对应 videoStandardId，同画幅和分辨率重复时可用 image_spec_id 指定目录规格。' },
  references: { type: 'array', items: { type: 'string' },
    description: 'image_generate 可选：有序参考图 HTTPS URL，顺序即生成顺序。角色重生成省略时继承本项目该父资产唯一已采用图片；显式 [] 表示不用参考。新建同一人物的换装或状态资产时，显式引用已认可的人脸图，不凭同名推断身份。' },
  character_reference: { type: 'object', additionalProperties: false,
    description: '仅用于 Host 托管的人物库参考图：提供授权、项目角色、Catalog 与 SHA 身份；不接受路径、TOS key 或 URL。上传成功后，image_generate 还须带回 managed_reference_id。',
    properties: {
      authorization_id: { type: 'string', required: true },
      authorization_version: { type: 'integer', required: true },
      character_id: { type: 'string', required: true },
      catalog_asset_id: { type: 'string', required: true },
      image_sha256: { type: 'string', required: true },
      managed_reference_id: { type: 'string', description: 'upload_character_reference 返回的 Host 私有上传关联；image_generate 必填。' },
    } },
  parent_asset_id: { type: 'number', description: 'image_generate 可选：仅在用户明确要求替换现有资产时提供，此时重生成（PUT）；不给则新建候选资产（POST）。旧资产的 Active 材质不能证明本次生成成功。' },
  asset_url: { type: 'string',
    description: 'register 必填：这条新资产要引用的图片 HTTPS 地址（通常是原资产的 materialUrl）。'
      + 'register 按它新建资产，不生成新图。' },
  content_duration_ms: { type: 'number', description: 'prepare_video / generate 准备阶段可选：内容时长交叉校验，等于已保存卡时长减 1 秒后的毫秒数；不用于修改时长。' },
  model_id: { type: 'string', description: 'erase_subtitle 必填、upscale 可选：相应任务类型实时目录的精确 modelId。已知去字幕模型包括 quzimuToB（区域性）或 '
    + 'ark-erase-video-subtitle-pro（自动）。去字幕省略模型会报错；转高清省略模型时使用 MediaKit，SeedVR2 等其他模型须显式指定。' },
  task_name: { type: 'string', description: 'erase_subtitle 可选：任务名，省略时按「<源任务名>-去字幕」生成。' },
  first_result_id: { type: 'number', description: 'erase_subtitle 必填：源视频 firstResultId。' },
  parent_result_id: { type: 'number', description: 'erase_subtitle 必填：源视频 parentResultId。' },
  video_url: { type: 'string', description: 'erase_subtitle 必填：源视频 HTTPS URL。' },
  duration: { type: 'number', description: 'erase_subtitle 必填：源视频秒数。' },
  video_width: { type: 'number', description: 'erase_subtitle 必填：画面宽度。' },
  video_height: { type: 'number', description: 'erase_subtitle 必填：画面高度。' },
  subtitle_box: { type: 'object', additionalProperties: true,
    description: 'erase_subtitle 可选：{zimuLeft,zimuTop,zimuWidth,zimuHeight}。'
      + '省略时按画面尺寸推导提供方默认比例——通常不要传，工作台的预览坐标无法由调用方复现。' },
  body: { type: 'object', additionalProperties: true,
    description: 'create 与 body_path 二选一。创建字段：scriptId=当前项目远端 ID；episodeId=jubian_catalog episodes 返回的真实分集 ID（不是集号）；'
      + 'episodeCount=显示集号；scriptName=项目名；storyboardName=包名，如 EP01-P1；sortOrder=从 0 开始的包序号；isGenerate=0。'
      + '视频模型、平台、比例、分辨率和风格沿用当前项目；每包 duration 按镜头内容计算，不能照抄项目默认时长。'
      + 'modelConfig 是 JSON 字符串：包含完整包 prompt、duration（整数秒，含收束）、modelId、platformId、ratio、resolution、genType、genNum=1、'
      + 'standardId、modelGenerationTypeId、videoStandardId；模型与选择器取当前 jubian_catalog models(task_type=1)，不要抄历史 ID。'
      + '提示词必须写入 modelConfig.prompt，不能只放顶层 prompt；用到的已有素材在对应镜头的画面、动作或声音描述中内联使用 `@[素材名称](material_key)`，后续镜头再次提及时继续引用，不能只在顶部集中列出。'
      + '只引用本包实际用到的现有素材，不为补引用新增资产，不把标记插入原文对白。图片 selections 按正文图片 key 首次出现的顺序去重后各绑定一次，正文重复引用不重复绑定；音频用 audio_preview/audio_apply，不混入图片 selections。'
      + 'get 的 model_config.prompt 是保存的提示词，material_keys 来自已绑定素材；新分镜 material_keys 为空不代表提示词为空。'
      + '新建的 storyboardMaterialList 和 modelConfig.materialList 必须省略或为空，禁止自填素材身份、名称或 URL；主体素材后续用 select_assets 核验写入，音频用 audio_preview/audio_apply；新建不要复制旧记录的 id、任务列表或账号字段。创建后从响应取 ID 并 get 回读核对提示词，再继续下一批；无需用户先手工创建样本。' },
  body_path: { type: 'string',
    description: 'create 与 body 二选一：按 body 的字段说明生成并检查的本地 UTF-8 JSON 文件路径；一包一份请求体。' },
  media_url: { type: 'string', description: 'media 必填：剧变 CDN 上的媒体 URL（来自其他方法的返回值）。' },
  media_kind: { type: 'string', enum: ['image', 'video'], description: 'media 必填：要下载的是图片还是视频。' },
  output_path: { type: 'string', description: 'media 必填：期望落盘的本地绝对路径。扩展名与实际格式不一致时会修正；后续使用返回的 path。' },
  delivery_resolution: { type: 'string',
    description: 'subtasks 可选但强烈建议：本次要交付的分辨率，如 1080p。给定后每行都会得到 '
      + 'needs_upscale：低于该分辨率的结果为 true，否则为 false，无法判断时为 null。'
      + 'true 仅提示实际分辨率低于交付尺寸，不是内容不可用判定，也不构成付费义务。' },
  image_path: { type: 'string',
    description: 'upload_reference 必填：本地参考图路径（jpg/jpeg/png/webp）。' },
  project_dir: { type: 'string',
    description: 'prepare_video / generate 准备阶段必填、submit_video 可选：项目目录，必须含 project_config.json，'
      + '且其 jubian_script_id 必须等于实时 scriptId。' },
  preview_path: { type: 'string',
    description: 'submit_video / generate 提交阶段：准备结果返回的 preview_path，不要猜测或手写文件名；新 generate 不带此项时仅准备预览。' },
  video_previews: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    ...VIDEO_ESTIMATE_ARGS,
    preview_path: { type: 'string', required: true, description: '本项 prepare_video 返回的预览文件。' },
    idempotency_key: { type: 'string', required: true, description: '本项 preview 自带的 fingerprint；重放保持原 key。' },
  } }, description: 'submit_video_batch 必填：本次提交清单中同项目不同分镜的预览；先逐项预检与总预算预约，再有界并行提交。' },
  selections: { type: 'array',
    items: { type: 'object', additionalProperties: false, properties: {
      material_key: { type: 'string', required: true,
        description: '提示词里 @[名称](key) 的 key。' },
      asset_id: { type: 'number', required: true,
        description: '主体设定行的父资产 ID（materials 返回的 asset_id）。' },
    } },
    description: 'select_assets 必填：有序的 (material_key, 父 asset_id) 列表，'
      + '每个图片 key 仅传一次，顺序与正文内联引用的图片 key 首次出现顺序一致；不要求包首素材清单。已有音频参考自动保留，不传作图片 selections。' },
  episode: { type: 'string',
    description: '可选：集号（`5` 与 `05` 都规范成 `EP05`）或配置的跨集母版标记（默认「全剧」）。'
      + '给了它，资产名会按规范组合成 `EP05｜角色｜陆沉舟`，处理任务名会加上 `EP05-P3-` 这样的可排序前缀；'
      + '不给就完全按调用方原样使用 asset_name / task_name。' },
  asset_category: { type: 'string', enum: [...ASSET_CATEGORIES],
    description: '资产类别。与 episode 同时给出时决定资产名里的类别段，'
      + '并决定 image_generate 的 assetType（角色=1、场景=2、道具=3）——'
      + '场景与道具必须传对应类别，否则资产会落进控制台的角色库。' },
  package_number: { type: 'string',
    description: 'erase_subtitle / upscale 可选：本集内的包号，配合 episode 生成 `EP05-P3` 前缀。' },
  folder_name: { type: 'string', description: 'create_folder 必填：文件夹名，例如 `EP05`。' },
  parent_id: { type: 'number',
    description: 'create_folder 可选：父文件夹 ID；省略则建在该类别库的根下'
      + '（根自己的 ID 就是 root_category_type 的数字）。' },
  asset_scope_type: { type: 'number', enum: [1, 2],
    description: 'create_folder / move 必填：1=团队资产，2=个人资产。资产在哪个库就在哪个库建夹与移动。' },
  root_category_type: { type: 'number', enum: [1, 2, 3],
    description: 'create_folder / move 必填：1=角色库，2=场景库，3=道具库。'
      + 'move 只用它在本地读文件夹树做前置校验，请求体仍与前端一致（不发这个字段）。' },
  material_ids: { type: 'array', items: { type: 'number' },
    description: 'move 必填：要移动的材质行 ID（素材列表里每行的 id，不是父 asset_id）。' },
  target_folder_id: { type: 'number',
    description: 'move 必填：目标文件夹 ID；要放回库根目录就传该库的 root_category_type 数字。' },
} as const

/** One canonical value, as the tool registry requires it to be losslessly JSON. */
type ToolValue = Record<string, JsonValue>

function batchFeedback(receipt: ToolValue): ToolValue {
  if (!Array.isArray(receipt.results) || (!receipt.waiting_for_voice_reference && !receipt.reconcile_required)) return receipt
  const waiting: number[] = []
  const unrecorded: number[] = []
  const results = receipt.results.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || item.put_sent !== false || typeof item.storyboard_id !== 'number') return item
    if (item.status === 'waiting_for_voice_reference') waiting.push(item.storyboard_id)
    if (item.status !== 'reconcile_required' || item.recorded !== false) return item
    unrecorded.push(item.storyboard_id)
    return { ...item, next: '本次未发。先核对项目原单、当前委托、原预览和报价，不据此拆单或补发。' }
  })
  if (!waiting.length && !unrecorded.length) return receipt
  let next = ''
  if (waiting.length) next += `分镜卡 ${waiting.join('、')} 等待声线，本次未发。按 waiting_speakers 核对角色、时期和样本；原任务中未暂停的独立项继续。`
  if (unrecorded.length) next += `分镜卡 ${unrecorded.join('、')} 本次未发，本机未见原键预约，不代表平台无单。`
  if (typeof receipt.reconcile_required === 'number' && receipt.reconcile_required > unrecorded.length) {
    next += '已有记录的待核项用 project_dir 和原键 reconcile_video 只读对账，不重投。'
  }
  const { submitted } = receipt
  if (typeof submitted === 'number' && submitted) {
    next += `已核实 ${submitted} 个任务号，用 jubian_video subtasks 逐项回读，受理不等于出片。`
  }
  return { ...receipt, results, next }
}

/** One shared output contract: a canonical JSON object rendered as pretty text. */
const OUTPUT = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args: unknown, value: Record<string, unknown>): ContentBlock[] =>
    [{ type: 'text', text: JSON.stringify(value, null, 2) }],
} as const

/** Read coverage belongs to the current response, rather than to remembered earlier pages. */
const VIDEO_PAGE_FIELDS = {
  queried_at: { type: 'string', required: true },
  page_num: { type: 'integer', required: true }, page_size: { type: 'integer', required: true },
  returned: { type: 'integer', required: true },
  total_verified: { type: 'boolean', required: true, description: '提供方返回有效数值 total；不是独立核验全部历史。' },
  complete: { type: 'boolean', required: true, description: '仅本次响应覆盖相应查询范围全部结果时为 true；末页不代表已读过前页。' },
  has_more: { required: true, oneOf: [{ type: 'boolean' }, { type: 'null' }] },
  next_page: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
} as const

/** Verified media identities and bounded coverage for extraction; never a generation decision. */
const VIDEO_SOURCES_SCHEMA = {
  type: 'object', additionalProperties: true, properties: {
    script_id: { type: 'integer', required: true }, storyboard_id: { type: 'integer', required: true },
    queried_at: { type: 'string', required: true }, complete: { type: 'boolean', required: true },
    status: { type: 'string', required: true, enum: ['available', 'pending', 'none_found', 'unknown'] },
    sources: { type: 'array', required: true, items: { type: 'object', additionalProperties: true, properties: {
      task_id: { type: 'integer', required: true }, subtask_id: { type: 'integer', required: true },
      first_result_id: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
      video_url: { type: 'string', required: true }, status: { type: 'string', required: true },
    } } },
    issues: { type: 'array', items: { type: 'string' }, required: true }, next: { type: 'string', required: true },
  },
} as const

/** Existing storyboard results retain the original key when serializer changes require reconciliation. */
type GenerationPresentation = {
  binding: GenerationSessionBinding
  submission: { method: string; video_previews: { preview_path: string; idempotency_key: string }[] }
    | { method: string; preview_path: string; idempotency_key: string } | undefined
}

const storyboardOutput = (generationBindings: WeakMap<object, GenerationPresentation>) => ({
  schema: { type: 'object', additionalProperties: true, properties: {
    can_submit_here: { type: 'boolean', description: '仅说明当前会话能否作为提交主体，不代表预算或订单已通过。returned_to_parent 仅已回传原预览指针，workspace_required 需回原工作区，均未发单。' },
    verified_free: { type: 'boolean', enum: [true], description: '本次仅免费去字幕请求已核实零价，或原 key 已有已核实的零价凭据；完成状态须另行回读。' },
    existing_video_sources: VIDEO_SOURCES_SCHEMA,
    original_idempotency_key: { type: 'string',
      description: '旧提示词格式或素材顺序已有记录时返回一个已知旧 key；outcome 属于旧 key，不代表本次精确格式已生成。保留原 preview 只读对账，不能用新 key 再付费。' },
    prompt_risk_review: { type: 'object', additionalProperties: false,
      description: '写卡预览或生成准备的字面命中提示，不拦截；逐处对照剧本核实原台词，修正自行描述后保存回读并重新准备。',
      properties: {
        mode: { type: 'string', enum: ['advisory'], required: true },
        total_matches: { type: 'integer', required: true },
        matches: { type: 'array', required: true, items: { type: 'object', additionalProperties: false,
          properties: {
            storyboard_id: { type: 'integer', required: true },
            card_name: { oneOf: [{ type: 'string' }, { type: 'null' }], required: true },
            term: { type: 'string', required: true },
            offset: { type: 'integer', required: true, description: '完整提示词中的 UTF-16 起始位置，从 0 计数。' },
            context: { type: 'string', required: true },
          } } },
        truncated: { type: 'boolean', required: true }, next: { type: 'string', required: true },
      } },
  } },
  render: OUTPUT.render,
  preserveBodyMeta: true,
  presentationMeta: (args: unknown, value: Record<string, unknown>) => {
    if (typeof value.generation_watch_id !== 'string') return undefined
    const captured = args !== null && typeof args === 'object' ? generationBindings.get(args) : undefined
    if (captured?.submission === undefined) return undefined
    const { binding, submission } = captured
    const { reasoningEffort } = binding.model
    const bindingMetadata = { ...binding, model: { provider: binding.model.provider, model: binding.model.model,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } }
    return { generationWatchId: value.generation_watch_id, binding: bindingMetadata, submission }
  },
} as const)

/** Video methods keep their existing result fields; subtask reads expose the paged rows to PTC callers. */
const VIDEO_OUTPUT = {
  schema: { type: 'object', additionalProperties: true, properties: {
    sources: VIDEO_SOURCES_SCHEMA,
    tasks: { type: 'object', additionalProperties: true, properties: {
      ...VIDEO_PAGE_FIELDS,
      scope: { type: 'object', additionalProperties: false, required: true,
        description: '本次总数与完整性对应的查询范围。task_type=null 表示不按类型筛选。', properties: {
          script_id: { type: 'integer', required: true },
          task_type: { required: true, oneOf: [{ type: 'integer' }, { type: 'null' }] },
          parent_result_id: { type: 'integer', description: '本次查找历史处理任务所用的原视频结果 ID。' },
        } },
      pages_read: { type: 'integer', description: '按原视频结果查找时实际读取的页数。' },
      project_complete: { type: 'boolean', required: true,
        description: '仅本次未按任务类型筛选且完整读到提供方项目列表时为 true；不保证提供方保留全部历史。' },
      total: { type: 'number', required: true },
      rows: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
    } },
    subtasks: { type: 'object', additionalProperties: false,
      description: 'method=subtasks 的分页对象；子结果数组位于 subtasks.rows。',
      properties: {
        ...VIDEO_PAGE_FIELDS,
        total: { type: 'number', required: true, description: '提供方报告的子结果总数；不是数组。' },
        rows: { type: 'array', required: true, description: '本页子结果；逐项核对 parent_task_id、status 和 video_url。',
          items: { type: 'object', additionalProperties: true, properties: {
            subtask_id: { type: 'number', required: true },
            parent_task_id: { required: true, oneOf: [{ type: 'number' }, { type: 'null' }],
              description: '所属父任务；下载前必须与查询的 task_id 一致。' },
            storyboard_id: { type: 'integer', description: '子结果关联的原分镜卡 ID；供应商未提供可用身份时省略。' },
            status: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }],
              description: '提供方子结果状态；保留未知值，不能仅凭 URL 判成功。' },
            video_url: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }],
              description: '当前成片 URL；本任务子结果成功且 URL 非空时才可交 jubian_media download。' },
          } } },
      } },
    guidance: { type: 'string' },
  } },
  render: OUTPUT.render,
} as const

const MEDIA_OUTPUT = {
  ...OUTPUT,
  schema: { type: 'object', additionalProperties: true, properties: {
    download_receipt_path: { type: 'string', description: '续跑下载回执的本地路径，包含精确源 URL 的 SHA-256 和保存文件的身份，不保存源 URL。' },
    source_sha256: { type: 'string', description: '续跑下载所用完整源 URL 的 SHA-256（64 位十六进制），供匹配回执。' },
  } },
} as const

/**
 * Adapt one domain method to the tool registry.
 *
 * The registry types arguments from the authored parameter spec and requires a
 * losslessly-JSON return value. Domain methods use different argument types;
 * this adapter converts the registry's JSON argument bag and provider-valued
 * result at this one seam, after the required-argument check.
 *
 * The required-argument check runs here, before dispatch, so a call missing an
 * argument its method cannot run without fails without a request, a ledger line
 * or any provider state change.
 * @param tool - Registered tool name, which keys {@link REQUIRED_ARGUMENTS}.
 * @param run - The domain method, given the argument bag its own signature declares.
 * @returns An execute function for `defineTool`.
 */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- Distinct domain types adapt unknown registry input.
function guarded<A = MethodArgs>(
  tool: string,
  run: (args: A) => Promise<Record<string, unknown>>,
): (args: unknown) => Promise<ToolValue> {
  return async (args: unknown) => {
    requireArguments(tool, args as { method?: string } & Record<string, unknown>)
    try { return await run(args as A) as ToolValue }
    catch (error) {
      if (error instanceof JubianError && error.code === 'JUBIAN_LEDGER_INTEGRITY') {
        throw new HarnessError(`${error.code}: ${error.message}`, error.code, { cause: error })
      }
      throw error
    }
  }
}

const PAID_ROUTE_STOP = '暂停受阻项的付费操作，保留已有预览与原键，用 Muse 工具只读核对原单。'
  + NO_ALTERNATE_VIDEO_SUBMISSION + '只继续未被叫停且在原范围内的免费工作。'

function requireJubianFailure(error: unknown, code?: JubianError['code']): JubianError {
  if (!(error instanceof JubianError) || code !== undefined && error.code !== code) throw error
  return error
}

function paidRouteRefusal(error: JubianError): JubianError {
  const detail = error.detail ? `${error.detail} ${PAID_ROUTE_STOP}` : PAID_ROUTE_STOP
  const refusal = new JubianError(error.code, detail, error.responseEvidence)
  if (error.code === 'INVALID_ARGUMENT' && error.detail) refusal.message = detail
  return refusal
}

/** Resolve an existing parent only for the controller's registered live child. */
function registeredVideoParent(ctx: Context, agent: Agent, owner: Awaited<ReturnType<Context['sessionController']['resolveAgent']>>) {
  const { header } = agent.session
  if (!('error' in owner) || owner.error.code !== 'session/agent-busy' || !('reason' in owner.error.details)
    || owner.error.details.reason !== 'use subagent delivery for this child session' || header.origin !== 'subagent'
    || ctx.get('agents')?.get(agent.id) !== agent || ctx.get('sessions')?.get(agent.id) !== agent.session) return undefined
  return header.parentSession
}

const workspaceRequired = { status: 'workspace_required',
  reason: '未核实主会话的原工作区、目录与模型绑定。请回到原工作区已关联的主会话，核对原单、原预览和当前授权。'
    + '不要按路径新建或补绑工作区。挂接工作区或询问进度不代表授权。' } as const
const ownerUnavailable = { status: 'unavailable',
  reason: '无法核实原生主会话或直属委托关系。保留原预览和原键，请回原主会话只读核对，不要代交。' } as const
const childPaymentRefusal = '子会话只能免费准备或核对原任务。请把已核实的原单、选片和缺项回传原主会话，不用用户复述，不代为付费。'

async function ordinarySubmissionRoute(ctx: Context, agent: Agent, paths: string[], signal: AbortSignal) {
  const controller = ctx.get('sessionController')
  if (!controller || ctx.get('agents')?.get(agent.id) !== agent || ctx.get('sessions')?.get(agent.id) !== agent.session) {
    return ownerUnavailable
  }
  const resolution = await controller.resolveAgent(agent.id)
  const child = agent.session.header.origin === 'subagent'
  const owner = child ? ctx.get('subagents')?.rootOf(agent) : agent
  if (!owner || owner.session.header.origin === 'subagent' || ctx.get('sessions')?.get(owner.id) !== owner.session
    || (child && registeredVideoParent(ctx, agent, resolution) !== owner.id)) {
    return ownerUnavailable
  }
  const direct = child ? await controller.resolveAgent(owner.id) : resolution
  if (!('agent' in direct) || direct.agent !== owner) return ownerUnavailable
  const binding = await captureGenerationBinding(ctx, owner, signal)
  if (!binding || binding.sessionId !== owner.id) return workspaceRequired
  if (!child) return
  if (!sameVideoProjectDirectory(ctx.get('workingDirectory')?.get(agent.session) ?? '', binding.workingDirectory)
    || !await containsGenerationPath(binding.workspacePath, binding.workingDirectory)
    || !(await Promise.all(paths.map(path => containsGenerationPath(binding.workingDirectory, path)))).every(Boolean)) {
    return ownerUnavailable
  }
  return { status: 'handoff_required',
    reason: '制作范围匹配，但仅原主会话可发单。用原路径和原键调用提交工具只会回传预览指针，不代为付费。' } as const
}

const QA_READ_METHODS = {
  jubian_asset: new Set(['get', 'list', 'materials', 'generated_image']),
  jubian_video: new Set(['task', 'tasks', 'subtasks', 'sources', 'unresolved']),
} as const

function videoOperationArguments(input: MethodArgs, isolatedReferenceQa: boolean): MethodArgs {
  const { character_reference: reference, ...ordinary } = input
  if (reference === undefined) return input
  const generation = input.method === 'image_generate' || input.method === 'image_generate_batch'
  if ((QA_READ_METHODS.jubian_video.has(input.method) || (generation && !isolatedReferenceQa))
    && (reference.authorization_version === 0 || reference.authorization_version === 1)
    && reference.authorization_id === '' && reference.character_id === ''
    && reference.catalog_asset_id === '' && reference.image_sha256 === '' && reference.managed_reference_id === '') {
    // Full templates also materialize the optional replacement ID as zero. Positive
    // IDs still mean an explicit PUT; a managed reference never reaches this branch.
    if (input.method === 'image_generate' && ordinary.parent_asset_id === 0) delete ordinary.parent_asset_id
    return ordinary
  }
  if (input.method === 'image_generate') return input
  throw new Error('Managed character references are supported only by image_generate.')
}

function methodArgument(args: Record<string, unknown>): string | undefined {
  const method = args['method']
  return typeof method === 'string' ? method : undefined
}

function hasManagedCharacterReference(args: Record<string, unknown>): boolean {
  const reference = args['character_reference']
  return reference !== null && typeof reference === 'object' && !Array.isArray(reference)
}

/**
 * Restrict a Host with the isolated QA authorization store to the exact reference workflow.
 * @param tool - Registered Jubian tool name.
 * @param args - Model-supplied tool arguments before method dispatch.
 */
function assertCharacterReferenceQaOperation(tool: string, args: unknown): void {
  if (tool === 'jubian_catalog' || tool === 'jubian_find') return
  const denied = 'Isolated character-reference QA allows only read operations and the exact Host-managed reference upload and generation.'
  if (args === null || typeof args !== 'object' || Array.isArray(args)) throw new Error(denied)
  const input = args as Record<string, unknown>
  const method = methodArgument(input)
  if (tool === 'jubian_budget' && method === undefined
    && input['action'] === 'read') return
  if (tool === 'jubian_asset' && method !== undefined) {
    if (QA_READ_METHODS.jubian_asset.has(method)) return
    if (method === 'upload_character_reference' && hasManagedCharacterReference(input)) return
  }
  if (tool === 'jubian_video' && method !== undefined) {
    if (QA_READ_METHODS.jubian_video.has(method)) return
    if (method === 'image_generate' && hasManagedCharacterReference(input)) return
  }
  throw new Error(denied)
}

function characterReferenceUploadRequest(args: MethodArgs): CharacterReferenceQaUploadRequest {
  const reference = need(args.character_reference, 'character_reference')
  return {
    authorizationId: need(reference.authorization_id, 'character_reference.authorization_id'),
    authorizationVersion: need(reference.authorization_version, 'character_reference.authorization_version'),
    scriptId: need(args.script_id, 'script_id'),
    characterId: need(reference.character_id, 'character_reference.character_id'),
    catalogAssetId: need(reference.catalog_asset_id, 'character_reference.catalog_asset_id'),
    imageSha256: need(reference.image_sha256, 'character_reference.image_sha256'),
    idempotencyKey: requireKey(args.idempotency_key),
  }
}

function characterReferenceGenerationRequest(args: MethodArgs): CharacterReferenceQaGenerationRequest {
  const reference = need(args.character_reference, 'character_reference')
  const upload = characterReferenceUploadRequest(args)
  return {
    ...upload,
    managedReferenceId: need(reference.managed_reference_id,
      'character_reference.managed_reference_id'),
  }
}

interface CharacterReferencePresetRegistry {
  serviceFor(
    agent: { readonly ctx: Context },
    name: 'characterReferenceAuthority',
  ): CharacterReferenceAuthority | undefined
}

function characterReferenceAuthorityFor(
  ctx: Context,
  agent: { readonly ctx: Context },
): CharacterReferenceAuthority | undefined {
  const presets: CharacterReferencePresetRegistry | undefined = ctx.get('agentPresets')
  return presets === undefined
    ? ctx.get('characterReferenceAuthority')
    : presets.serviceFor(agent, 'characterReferenceAuthority')
}

/**
 * Install the Jubian tools and their token, image-route and project-budget Remote namespaces.
 * @param ctx - Host context carrying `tools` and `credentials`.
 * @param config - Optional ledger location, origin, timeout and image-route values.
 */
export async function apply(ctx: Context, config: Config = {}): Promise<void> {
  if (config.mediaKitPostprocess !== undefined && typeof config.mediaKitPostprocess !== 'boolean') {
    throw new TypeError('mediaKitPostprocess must be a boolean')
  }
  const mediaKit = () => config.mediaKitPostprocess === true ? ctx.get('museAccount') : undefined
  if (config.historicalVideoSourceVerification !== undefined && typeof config.historicalVideoSourceVerification !== 'boolean') {
    throw new TypeError('historicalVideoSourceVerification must be a boolean')
  }
  const historicalVideoSourceVerification = config.historicalVideoSourceVerification === true
  const mediaDownloads = historicalVideoSourceVerification ? undefined : new MediaDownloadBatch()
  const verifiedVoices = historicalVideoSourceVerification && /^[1-9]\d*$/u.test(process.env.MUSE_GENERATED_VOICE_PROJECT_ID ?? '')
  const historicalVideoSources = new WeakMap<object, readonly HistoricalVideoSourceEvidence[]>()
  if (historicalVideoSourceVerification) ctx.inject(['sessionProjections'], async (scope) => {
    const verify = await createHistoricalVideoSourceVerifier(scope)
    scope.fiber.assertActive()
    scope.effect(() => scope.provide('jubianHistoricalVideoSource', verify))
  })
  const proposedVideoTurns = new WeakMap<Agent['session'], string>()
  const proposedUpscaleBudgetTurns = new WeakMap<Agent['session'], string>()
  const boardChecks = new WeakMap<Agent['session'], Map<string, number>>()
  const retakeTurns = new WeakMap<Agent['session'], string>()
  const intentHandles = new Set<ProjectionHandle<ReturnType<typeof paidVideoIntent.stateSchema.parse>>>()
  const operatorIntent = () => intentHandles.values().next().value
  const upscaleHandles = new Set<ProjectionHandle<ReturnType<typeof upscaleIntent.stateSchema.parse>>>()
  const assignments = new WeakMap<Agent['session'], { owner: Agent; instruction: string; task: string; neutral: boolean }>()
  if (config.requireVideoIntent) ctx.inject(['sessionProjections'], async (scope) => {
    const handle = await scope.sessionProjections.register(paidVideoIntent)
    const upscale = await scope.sessionProjections.register(upscaleIntent)
    await installCoordinatedVideoFence(scope)
    scope.fiber.assertActive()
    scope.on('subagent/assigned', (info) => {
      const child = scope.get('agents')?.get(info.id)
      const owner = scope.get('agents')?.get(info.parentSessionId)
      if (!child || !owner || info.promptParts !== 1 || owner.session.header.origin === 'subagent') return
      const state = actionState(handle.stateOf(owner.session))
      const assigned = !state.grant && !state.interrupted && state.board?.mode === 'execute'
        && state.board.source === state.messageId && state.grantId === state.messageId
      if (!state.messageId || pendingOperator(owner) || !assigned && (state.grant?.kind !== 'episodes' || state.grant.serialDelivery)) return
      assignments.set(child.session, { owner, instruction: state.messageId, task: info.messageId, neutral: false })
    })
    scope.on('session/event', (session, event) => {
      if (event.type === 'working-directory/change') {
        const current = handle.stateOf(session)
        recordVideoInstruction(ledger.root, session.id, current)
        recordActionTurn(ledger.root, session.id, current)
        return
      }
      if (event.type !== 'user/message' || event.data.source.kind !== 'user') return
      const current = actionState(handle.stateOf(session))
      if (!('principal' in event.data.source)) {
        recordUpscaleProject(ledger.root, session.id, upscale.stateOf(session), event.data.id, current)
      }
      const assignment = assignments.get(session)
      if (assignment) {
        const prompt = event.data.content[0]
        if (event.data.id === assignment.task && prompt?.type === 'text' && neutralVideoAssignment(prompt.text)) {
          assignment.neutral = true
        } else assignments.delete(session)
      }
      if (current.messageId !== event.data.id) return
      recordVideoInstruction(ledger.root, session.id, current)
      recordActionTurn(ledger.root, session.id, current)
      const [request, other] = event.data.content
      const instruction = !('principal' in event.data.source) && session.header.origin !== 'subagent'
        && !other && request?.type === 'text' ? request.text : undefined
      captureEpisodeContext(ledger.root, session.id, current,
        scope.get('workspaceRegistry')?.list().map(workspace => workspace.path), instruction)
    })
    scope.effect(() => {
      intentHandles.add(handle)
      upscaleHandles.add(upscale)
      return () => {
        intentHandles.delete(handle)
        upscaleHandles.delete(upscale)
      }
    })
  })
  type CheckedPlan = Awaited<ReturnType<typeof checkedVideoActions>>
  const projectTitleReader = (signal: AbortSignal) => {
    const projectTitles = new Map<number, Promise<string | undefined>>()
    return (scriptId: number) => {
      const title = projectTitles.get(scriptId) ?? (async () => {
        try {
          const result = await client.request({ method: 'GET', path: `/aigc/script/${scriptId}`, signal })
          const project = readProjectDetail(result.data)
          return project.script_id === scriptId ? project.name ?? undefined : undefined
        } catch {
          signal.throwIfAborted()
          return undefined
        }
      })()
      projectTitles.set(scriptId, title)
      return title
    }
  }
  const resolveTargets = (agent: Agent | undefined, signal: AbortSignal, plan?: CheckedPlan,
    readProjectTitle = projectTitleReader(signal)) => {
    const snapshot = agent && operatorIntent()?.stateOf(agent.session)
    const state = plan && snapshot ? actionState(snapshot, plan.match) : snapshot
    const grant = state?.grant
    const sequence = state?.conditions?.order && plan?.selected.map(({ preview, preview_path }) =>
      ({ id: preview.storyboardId, episode: paymentTarget(preview_path, preview).episode }))
    const placeholders = plan?.match?.placeholders && new Set(plan.match.placeholders.map(card => card.id))
    const inventory = new Map<number, Promise<Record<string, unknown>[]>>()
    if (plan?.rows) inventory.set(plan.actions.script_id, Promise.resolve(plan.rows))
    const boardRows = (scriptId: number) => {
      const rows = inventory.get(scriptId) ?? productionRows(client, scriptId, 'storyboard',
        videoSources.pageSize, videoSources.pageLimit, signal)
      inventory.set(scriptId, rows)
      return rows
    }
    const inspected = new Map<string, Promise<boolean>>()
    const previewGroups = new Map<string, Promise<boolean>>()
    let groupReservation: VideoPaymentTarget['reservation']
    let counted: Map<number, number> | undefined
    return async (target: VideoPaymentTarget): Promise<VideoPaymentTarget> => {
      const subject = plan && target.storyboardId && plan.actions.target_refs?.[plan.actions.include.indexOf(target.storyboardId)]
      const row = subject && state?.boundary?.source === state?.messageId
        ? state?.boundary?.slices[subject - 1] : undefined
      const shot = row?.unit === 'shot' ? row.include : typeof state?.clarify === 'object' && state.clarify.shot
      if (plan && state?.messageId) {
        const selected = plan.selected.find(card => card.idempotency_key === target.key
          && card.preview.storyboardId === target.storyboardId && card.preview.scriptId === target.scriptId)
        if (!selected || plan.actions.target_refs && row?.episode !== target.episode) {
          throw new JubianError('INVALID_ARGUMENT', '当前预览不属于已核实操作。保留原键，重新核对。')
        }
        if (grant?.kind === 'episodes' && (grant.actionOnly || grant.missingOnly)
          && (!agent || !await hasCurrentPreview(ledger.root, agent.id, target, plan.object && state.messageId))) {
          throw new JubianError('INVALID_ARGUMENT', '没有当前会话同卡同版的原生预览回执。先查原单，无单再免费准备该卡。')
        }
        const referenced = state.boundaryPreviewGroup
        if (target.reservation !== groupReservation) {
          if (target.reservation) groupReservation = target.reservation
          if (referenced) inventory.delete(target.scriptId)
          previewGroups.clear()
          inspected.clear()
        }
        const boundaryMatch = !plan.match && referenced && agent && await resolveProductionBoard({ source: state.messageId,
          mode: 'execute', terms: { missing: false, project: target.scriptId, priorRound: referenced.round }, originalPreviewGroup: true,
          ...(referenced.choice ? { choice: referenced.choice } : {}),
          ...(referenced.directPreviewGroup ? { directPreviewGroup: true } : {}),
          ...(referenced.reviewPaths ? { reviewPaths: referenced.reviewPaths } : {}),
          objects: { counts: Array.isArray(referenced.selection) ? referenced.selection : [],
            points: referenced.slices.flatMap(slice => [
              { unit: 'episode' as const, values: [slice.episode], negative: false,
                ...(slice.unit === 'episode' ? { whole: true as const } : {}) },
              ...(slice.unit !== 'episode' && slice.include.length ? [{ unit: slice.unit, values: slice.include, negative: false }] : []),
              ...(slice.exclude.length ? [{ unit: slice.unit, values: slice.exclude, negative: true }] : []),
            ]) } }, agent.id, target.scriptId, await boardRows(target.scriptId), signal)
        if (referenced && !plan.match && (!boundaryMatch || !target.storyboardId
          || !boundaryMatch.receiptCards?.includes(target.storyboardId))) {
          throw new JubianError('INVALID_ARGUMENT', '原预览组无法与当前完整卡清单及原键对应。先免费核对原单和整组原件，不拆批。')
        }
        const match = plan.match ?? (boundaryMatch || undefined)
        if (match?.receiptCards || match?.reviewPaths) {
          const prepared = boundaryMatch && referenced.selection === 'prepared'
            ? { slices: referenced.slices, targets: plan.selected.map(item => item.preview.storyboardId) } : undefined
          const verified = previewGroups.get(target.projectDir) ?? (async () => hasPreviewGroup(ledger.root, match, target.projectDir, {
            rows: await boardRows(target.scriptId),
            current: (member) => {
              const current = inspected.get(member.key) ?? currentShotVersion(client, member, plan.checkQuote)
              inspected.set(member.key, current)
              return current
            },
            ...(prepared ? { prepared } : {}),
          }))()
          previewGroups.set(target.projectDir, verified)
          if (!await verified) throw new JubianError('INVALID_ARGUMENT',
            match.reviewPaths ? previewPresentationRequired
              : '指定数量的预览缺少同轮、同项目的有效回执。请核对原单和整组选卡，不能拆批或更换预览键试投。')
        }
        const ordered = state.conditions?.order?.kind === 'board'
        if ((state.boundary?.choiceRound || plan.match || plan.object || ordered) && row) {
          const collection = plan.match?.collection
          const member = collection?.find(group => group.episode === row.episode)
          const cards = collection ? undefined : orderedCards(await boardRows(target.scriptId), target.scriptId, row.episode,
            plan.match || plan.object || ordered ? target.providerEpisodeId ?? null : undefined, placeholders)
          const covered = collection
            ? !!member && member.episodeId === target.providerEpisodeId && !!target.storyboardId
              && member.labels[target.storyboardId] === selected.preview.payload.storyboardName
            : target.storyboardId !== undefined && cards?.includes(target.storyboardId)
          if (!covered) {
            throw new JubianError('INVALID_ARGUMENT', '无法将上轮选择对应到本集唯一在用卡。请先核对本项目的卡片与版本。')
          }
          const matches = inspected.get(selected.idempotency_key)
            ?? currentShotVersion(client, target, plan.checkQuote, plan.object?.inspected)
          inspected.set(selected.idempotency_key, matches)
          if (!await matches) throw new JubianError('INVALID_ARGUMENT', '选择后分镜已变化。先查原单和当前版本，不能按旧预览重发。')
          if (ordered && cards) target = { ...target, orderedCards: cards }
        }
        if (grant?.kind === 'prepared' && grant.presented && !await currentShotVersion(client, target)) {
          throw new JubianError('INVALID_ARGUMENT', previewPresentationRequired)
        }
        if (state.boundary?.inventoryCount) {
          if (!counted) {
            const rows = await boardRows(target.scriptId)
            const owners = new Map<number, number>()
            for (const { episode } of state.boundary.slices) {
              const cards = orderedCards(rows, target.scriptId, episode)
              if (!cards) throw new JubianError('INVALID_ARGUMENT', '无法核实指定集的完整卡数。请先回读本集清单，核对集归属和采用版本。')
              for (const id of cards) owners.set(id, episode)
            }
            counted = owners
          }
          if (counted.size !== state.boundary.inventoryCount || counted.get(selected.preview.storyboardId) !== target.episode) {
            throw new JubianError('INVALID_ARGUMENT', '当前卡片清单与指定集或总数不符。请核对完整清单，不要拆批或重新下单。')
          }
        }
        if (state.boundary?.selectedModel || unnumberedNamedSeries(state)) {
          const choice = agent && ctx.get('jubianVideoSelection')?.selectionFor(agent.session)
          if (!choice || choice.modelId !== target.model?.modelId || choice.resolution !== target.model.resolution) {
            throw new JubianError('INVALID_ARGUMENT', '请核对会话所选模型与预览规格。先查原单，无单才按当前选择免费重建预览。')
          }
        }
        const scriptId = target.scriptId
        target = {
          ...target,
          checkedAction: {
            source: state.messageId,
            operation: plan.actions.operation,
            match: plan.match,
            ...(plan.object ? { object: plan.object } : {}),
            ...(state.trialOrigin && plan.rows ? { trial: { ledger, rows: plan.rows,
              current: (prior: VideoPaymentTarget) => currentShotVersion(client, prior) } } : {}),
            ...(sequence ? { sequence } : {}),
          },
          readProjectTitle: () => readProjectTitle(scriptId),
        }
      }
      if (plan && shot && target.shotLabel === undefined && grant?.kind === 'episodes' && (row || target.episode === grant.first)) {
        const marker = uniqueShot(await boardRows(target.scriptId), target, shot)
        if (!marker) throw new JubianError('INVALID_ARGUMENT',
          '镜号与分包是不同编号。请核对本集清单、镜头结构和采用版本；仍有多张匹配时只澄清目标卡，不要改用包号试投。')
        target = { ...target, shotLabel: marker, singleShot: target.shotMarkers?.length === 1 }
      }
      const candidate = target.shotLabel ?? target.pack
      if (agent && shot && target.key && grant?.kind === 'episodes' && !grant.currentEpisodeCap && (row || grant.first === target.episode)
        && candidate && shot.includes(candidate) && target.shotMarkers?.includes(candidate) && target.retryId === undefined) {
        if (!await hasCurrentPreview(ledger.root, agent.id, target)) {
          throw new JubianError('INVALID_ARGUMENT', '缺少该卡的当前预览回执，请先查原单，无单再免费准备这张卡，不能按镜号猜包号。')
        }
        signal.throwIfAborted()
        const matches = inspected.get(target.key) ?? currentShotVersion(client, target)
        inspected.set(target.key, matches)
        if (!await matches) throw new JubianError('INVALID_ARGUMENT', '分镜卡版本已更新，请先回读当前卡与原单，不得按旧预览重拍。')
        return { ...target, shotProof: target.singleShot ? 'single' : 'candidate' }
      }
      if (grant?.kind !== 'episodes' || !target.episode || !row && (grant.first !== grant.last || target.episode !== grant.first)
        || !grant.ordinal && !grant.currentEpisodeCap && !(grant.maxCents && state && needsWholeEpisode(state))
          && row?.unit !== 'ordinal' && row?.unit !== 'position') return target
      const cards = orderedCards(await boardRows(target.scriptId), target.scriptId, target.episode,
        grant.currentEpisodeCap ? target.providerEpisodeId ?? null : undefined, placeholders)
      if (!cards) throw new JubianError('INVALID_ARGUMENT', '无法确认第' + String(target.episode)
        + '集卡片的唯一顺序。请先回读本集列表，核对项目、集归属、卡名、排序和采用版本。不要按包号猜。')
      if (row?.unit === 'position' && row.include.length > cards.length) {
        throw new JubianError('INVALID_ARGUMENT', '当前集卡数不足以对应指定位置。请先核对本集清单和顺序。')
      }
      if (row?.unit === 'position' && (row.include.includes(2) || row.exclude.includes(2)) && cards.length % 2 === 0) {
        throw new JubianError('INVALID_ARGUMENT', '当前集有两个居中的分镜卡。请先核对顺序，只澄清中间要用的那一张。')
      }
      return { ...target, orderedCards: cards }
    }
  }
  const videoIntentFor = (signal: AbortSignal, agent?: Agent, confirmed?: ConfirmedVideoPreviews,
    chooseProject?: (labels: string[]) => Promise<string | undefined>, plan?: CheckedPlan) => {
    if (!config.requireVideoIntent) return
    const message = agent && operatorIntent()?.stateOf(agent.session).messageId
    const resolve = resolveTargets(agent, signal, plan)
    let checkedReservation: VideoPaymentTarget['reservation']
    return async (target: VideoPaymentTarget) => {
      try {
        const verified = await resolve(target)
        const latest = agent && operatorIntent()?.stateOf(agent.session)
        if (plan && agent && latest && latest.messageId === message && target.reservation && target.reservation !== checkedReservation) {
          const scope = actionBudget(actionState(latest, plan.match), ledger.root, agent.id)
          if (scope) await checkActionBudget(ledger, scope, plan, target.reservation)
          checkedReservation = target.reservation
        }
        if (agent && operatorIntent()?.stateOf(agent.session).messageId !== message) {
          throw new JubianError('INVALID_ARGUMENT', '制作指令已更新，请按最新范围重新核对原单和原预览。')
        }
        return await assertPaidVideoIntent(ctx, operatorIntent(), agent, verified, ledger.root, confirmed, true, signal, chooseProject)
      } catch (error) {
        throw paidRouteRefusal(requireJubianFailure(error, 'INVALID_ARGUMENT'))
      }
    }
  }
  const generationBindings = new WeakMap<object, GenerationPresentation>()
  const generationSessionBindings = new GenerationSessionBindings(ctx)
  ctx.provide('jubianGenerationSessionBindings', generationSessionBindings)
  const episodeUi = EpisodeUiConfig.parse({ episodePollIntervalMs: config.episodePollIntervalMs })
  if (config.sessionVideoSelection !== undefined && typeof config.sessionVideoSelection !== 'boolean') {
    throw new Error('sessionVideoSelection must be a boolean')
  }
  const initialVideo: unknown = config.defaultVideoModel
  if (initialVideo !== undefined && (config.sessionVideoSelection !== true
    || initialVideo === null || typeof initialVideo !== 'object' || Array.isArray(initialVideo)
    || !('modelId' in initialVideo) || !('platformId' in initialVideo) || !('resolution' in initialVideo)
    || [initialVideo.modelId, initialVideo.platformId, initialVideo.resolution]
      .some(value => typeof value !== 'string' || value.trim() === ''))) {
    throw new Error('defaultVideoModel requires sessionVideoSelection and nonempty modelId, platformId and resolution')
  }
  if (config.imageAllowedStandardIds !== undefined && (!Array.isArray(config.imageAllowedStandardIds)
    || config.imageAllowedStandardIds.length === 0 || config.imageAllowedStandardIds.some(id => !Number.isSafeInteger(id) || id < 1)
    || new Set(config.imageAllowedStandardIds).size !== config.imageAllowedStandardIds.length)) {
    throw new Error('imageAllowedStandardIds must contain distinct positive catalogue row IDs')
  }
  const allowedRoutes = config.imageAllowedRoutes
  if (allowedRoutes !== undefined && (!Array.isArray(allowedRoutes) || allowedRoutes.length === 0
    || allowedRoutes.some((route: unknown) => route === null || typeof route !== 'object' || Array.isArray(route)
      || !('modelId' in route) || !('platformId' in route)
      || [route.modelId, route.platformId].some(id => typeof id !== 'string' || !id || id !== id.trim()))
    || new Set(allowedRoutes.map(route => JSON.stringify([route.modelId, route.platformId]))).size !== allowedRoutes.length)) {
    throw new Error('imageAllowedRoutes must contain distinct modelId and platformId pairs')
  }
  const documentUploadOptions = { maxBytes: config.documentUploadMaxBytes ?? 32 * 1024 * 1024,
    timeoutMs: config.documentUploadTimeoutMs ?? 120000 }
  if (!Number.isSafeInteger(documentUploadOptions.maxBytes) || documentUploadOptions.maxBytes < 1) {
    throw new Error('documentUploadMaxBytes must be a positive safe integer')
  }
  if (!Number.isSafeInteger(documentUploadOptions.timeoutMs) || documentUploadOptions.timeoutMs < 1
    || documentUploadOptions.timeoutMs > 2147483647) {
    throw new Error('documentUploadTimeoutMs must be a positive integer within 1..2147483647')
  }
  const watchConfig = resolveWatchConfig(config)
  const projectShare = {
    pageSize: config.projectSharePageSize ?? defaultProjectInventoryLimits.pageSize,
    pageLimit: config.projectSharePageLimit ?? defaultProjectInventoryLimits.pageLimit,
    maxDirectoryItems: config.projectShareMaxDirectoryItems ?? 10000,
    maxPreviewBytes: config.projectShareMaxPreviewBytes ?? 2097152,
    maxResultChars: config.projectShareMaxResultChars ?? 24000,
  }
  for (const [field, lower, upper] of [
    ['pageSize', 1, 1000], ['pageLimit', 1, 100], ['maxDirectoryItems', 1, 100000],
    ['maxPreviewBytes', 1024, 33554432], ['maxResultChars', 2048, 1000000],
  ] as const) {
    if (!Number.isSafeInteger(projectShare[field]) || projectShare[field] < lower || projectShare[field] > upper) {
      throw new Error(`projectShare.${field} must be an integer within ${lower}..${upper}`)
    }
  }
  const recovery = resolveVideoRecovery(config, watchConfig.watchTimeoutMs, process.env.DSH_FFMPEG_PATH)
  const episodeDelivery = resolveEpisodeDelivery(config)
  const claimConfig: ClaimWatchConfig = resolveClaimWatchConfig(config)
  const imageBatch = resolveImageBatchOptions(config)
  const imageReferenceScan = resolveImageReferenceScanOptions(config)
  const videoBatch = resolveVideoBatchOptions(config)
  const storyboardBatch = resolveStoryboardBatchOptions(config)
  const deletionTaskScan = resolveDeletionTaskScanOptions(config)
  const promptRiskReview = resolvePromptRiskReview(config.promptRiskReview)
  const audioReferenceScan = resolveAudioReferenceScanOptions(config)
  const assetRegistrationScan = resolveAssetRegistrationScanOptions(config)
  const videoSources = resolveVideoSourceOptions(config)
  ctx.plugin(JubianToken)
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  // Resolved once, here, so a blank separator or series label fails the mount
  // rather than composing a name no reader can split.
  const naming: Naming = resolveNaming(
    { ...(config.nameSeparator === undefined ? {} : { separator: config.nameSeparator }),
      ...(config.seriesLabel === undefined ? {} : { seriesLabel: config.seriesLabel }) })
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: EPISODE_UI_CONFIG_GLOBAL, value: episodeUi })
  })
  const watchStore = new GenerationWatchStore(config.generationWatchRoot ?? join(home, 'jubian', 'generation-watches'),
    () => ledger.records())
  const ledger: JubianLedger = new JubianLedger({ root: config.ledgerRoot ?? join(home, 'jubian', 'ledger'),
    defaultLimitCents: () => seriesBudgetLimit(ctx),
    unpricedVideoKeys: (scriptId, records) => watchStore.unpricedVideoKeys(scriptId, records, async (key, previewPath) => {
      try {
        const [item] = await readVideoBatchPreviews([{ preview_path: previewPath, idempotency_key: key }], 1)
        return (item as NonNullable<typeof item>).preview.scriptId
      } catch { return undefined }
    }) })
  const orderContext = videoOrderContext(join(ledger.root, 'video-order-context'))
  if (config.requireVideoIntent) ctx.on('credentials/reference-updated', (ref) => {
    if (ref === JUBIAN_TOKEN_REF) {
      void orderContext.invalidate().catch(() => { ctx.logger.warn('Unable to persist the video order context change') })
    }
  })
  const resolveProductionBoard = async (board: Parameters<typeof resolveBoard>[0], owner: string, script: number,
    rows: Parameters<typeof resolveBoard>[3], signal: AbortSignal) => {
    const match = resolveBoard(board, owner, script, rows)
    if (!match?.placeholders) return match
    try {
      if (await unusedCanvasPlaceholders(client, ledger, script, match.placeholders, signal, videoBatch.concurrency)) return match
    } catch (error) {
      signal.throwIfAborted()
      requireJubianFailure(error)
    }
  }
  const qaCharacterReferenceStore = await openCharacterReferenceQaAuthorizationStore({
    ...(config.characterReferenceQaAuthorizationDataRoot === undefined
      ? {} : { dataRoot: config.characterReferenceQaAuthorizationDataRoot }),
    ...(config.characterReferenceQaAuthorizationDatabasePath === undefined
      ? {} : { databasePath: config.characterReferenceQaAuthorizationDatabasePath }),
  })
  let privateCharacterReferenceStorePromise: ReturnType<typeof openCharacterReferenceQaAuthorizationStore> | undefined
  const privateCharacterReferenceStore = async () => {
    privateCharacterReferenceStorePromise ??= openCharacterReferenceQaAuthorizationStore({
      dataRoot: join(home, 'jubian', 'character-reference-private'),
      databasePath: join(home, 'jubian', 'character-reference-private', 'authorizations.sqlite'),
      environment: CHARACTER_REFERENCE_PRIVATE_ENVIRONMENT,
    })
    const store = await privateCharacterReferenceStorePromise
    if (store === undefined) throw new Error('Project-private character-reference ledger is unavailable.')
    return store
  }
  const projectPrivateOwnerIdentity = async (session: { readonly id: string }): Promise<string> => {
    const account: MuseAccountService | undefined = ctx.get('museAccount')
    if (account === undefined) throw new Error('Project-private reference use requires a signed-in Muse account.')
    const status = await account.status({ verify: true })
    if (status.state !== 'signed-in' || !status.verified || !status.username.trim()) {
      throw new Error('Project-private reference use requires a verified, signed-in Muse account.')
    }
    return JSON.stringify([status.username.trim().toLocaleLowerCase('en-US'), session.id])
  }
  ctx.effect(() => async () => {
    qaCharacterReferenceStore?.close()
    if (privateCharacterReferenceStorePromise !== undefined) {
      // Failed initialization owns no open database; successful initialization must close before disposal settles.
      const store = await privateCharacterReferenceStorePromise.catch(() => undefined)
      store?.close()
    }
  })
  const characterReferenceBridge = async (agent: { readonly ctx: Context }) => {
    const authority = characterReferenceAuthorityFor(ctx, agent)
    if (authority === undefined) {
      throw new Error('Managed character-reference use is not configured in this Host.')
    }
    const store = qaCharacterReferenceStore ?? await privateCharacterReferenceStore()
    return createCharacterReferenceQaBridge({ authority, store, client,
      ...(qaCharacterReferenceStore === undefined ? { ownerIdentity: projectPrivateOwnerIdentity } : {}) })
  }
  const registerJubianTool = (definition: ToolDefinition): (() => void) => {
    if (qaCharacterReferenceStore === undefined) return ctx.tools.register(definition)
    return ctx.tools.register({
      ...definition,
      execute: async (args, exec) => {
        assertCharacterReferenceQaOperation(definition.name, args)
        return await definition.execute(args, exec)
      },
    })
  }
  ctx.plugin(JubianBudgets, { ledger })
  ctx.effect(() => registerJubianTool(defineTool({
    name: 'jubian_budget',
    description: 'Read the production ceiling, separately authorized upscale batches, spend, reservations and revision. An update requires explicit user authorization for that exact ceiling and scope. refresh_upscale_batch reads provider orders for an existing batch without changing its allowance. No paid submissions.',
    parameters: {
      action: { type: 'string', required: true, enum: ['read', 'update', 'update_upscale_batch', 'refresh_upscale_batch',
        ...(config.episodeVideoBudget === true ? ['update_episode_video' as const] : [])] },
      script_id: { type: 'integer', required: true, description: 'Exact Jubian project ID.' },
      project_dir: { type: 'string', description: 'Update requires the existing absolute project directory bound to this script_id.' },
      limit_cny: { type: 'string', description: config.episodeVideoBudget === true
        ? 'For update_episode_video, the CNY ceiling for each selected episode. For update, the CNY ceiling for the whole project. For update_upscale_batch, the CNY ceiling for that batch. Use up to two decimals.'
        : 'Update only: user-approved total budget in yuan, at most two decimal places; this is not an increment.' },
      expected_revision: { type: 'string', description: 'Update only: exact revision returned by read. Stale writes do not change the authorization.' },
      batch_id: { type: 'string', description: 'Stable project-local identifier for update_upscale_batch.' },
      source_task_ids: { type: 'array', items: { type: 'integer' }, description: 'Original video task IDs resolved from selected sources. Muse shows the verified episodes, packages, quote and ceiling when confirmation is needed.' },
      ...(config.episodeVideoBudget === true ? { episode_ids: { type: 'array' as const, items: { type: 'integer' as const },
        description: 'update_episode_video only: Exact Jubian episode IDs. The stated CNY ceiling applies separately to each episode. The Host asks the user to confirm.' } } : {}),
    },
    output: { schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: async (args, exec) => {
      if (args.action === 'read') return { ...await readProjectBudget(ledger, args.script_id) }
      if (args.action === 'refresh_upscale_batch') {
        const budget = await readProjectBudget(ledger, args.script_id)
        const batch = budget.upscale_batches?.find(row => row.batch_id === args.batch_id)
        if (!batch) throw new Error('Select an existing project upscale batch to refresh.')
        const charges = await readUpscaleCharges(client, args.script_id, batch.source_task_ids, exec.signal)
        return { ...await reconcileUpscaleBatchCharges(ledger, { script_id: args.script_id, batch_id: batch.batch_id, charges }) }
      }
      if (!exec.agent || !args.project_dir || !args.limit_cny || !args.expected_revision) {
        throw new Error('Budget update requires a live agent, project_dir, approved limit_cny and expected_revision.')
      }
      const binding = await validateProjectBinding(args.project_dir, args.script_id)
      const cents = budgetCents(args.limit_cny)
      const cwd = exec.agent.session.header.cwd
      const sessionProject = cwd !== undefined && (process.platform === 'win32'
        ? resolve(cwd).toLowerCase() === binding.project_root.toLowerCase() : resolve(cwd) === binding.project_root)
      if (args.action === 'update_episode_video') {
        const episodeIds = args.episode_ids
        const approvalError = 'Episode video budgeting needs the original bound Muse session and a live human approval.'
        if (config.episodeVideoBudget !== true || !sessionProject || !episodeIds) throw new Error(approvalError)
        const before = await readProjectBudget(ledger, args.script_id)
        const revisionError = 'Budget revision changed; read it again before requesting approval.'
        if (episodeIds.every(id => before.episode_video_limits_cents?.[String(id)] === cents)) {
          await episodeVideoBudgetQuestion(client, args.script_id, episodeIds, cents, exec.signal)
          const rebound = await validateProjectBinding(args.project_dir, args.script_id)
          const latest = await readProjectBudget(ledger, args.script_id)
          exec.signal.throwIfAborted()
          if (latest.revision !== before.revision) throw new Error(revisionError)
          const currentIntent = operatorIntent()?.stateOf(exec.agent.session)
          const currentDirectory = ctx.get('workingDirectory')?.get(exec.agent.session) ?? cwd
          if (!sameVideoProjectDirectory(rebound.project_root, binding.project_root)
            || !sameVideoProjectDirectory(currentDirectory, binding.project_root)
            || pendingOperator(exec.agent) || currentIntent?.interrupted || currentIntent?.scopeNote?.kind === 'paused') {
            throw new Error('The bound project or current session changed. Read the existing episode allowance in the original session.')
          }
          return { ...latest, status: 'unchanged', budget_updated: false }
        }
        if (before.revision !== args.expected_revision) throw new Error(revisionError)
        const questions = ctx.get('userQuestions')
        if (!questions || ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })) throw new Error(approvalError)
        const question = await episodeVideoBudgetQuestion(client, args.script_id, episodeIds, cents, exec.signal)
        if ((await readProjectBudget(ledger, args.script_id)).revision !== before.revision) throw new Error(revisionError)
        const answer = await questions.ask({ questions: [question], agent: exec.agent, signal: exec.signal })
        if (answer.answers.length !== 1 || answer.answers[0]?.id !== question.id
          || answer.answers[0].selected.length !== 1 || answer.answers[0].selected[0] !== '同意' || answer.answers[0].custom !== undefined) {
          throw new Error('Episode video budget was not approved.')
        }
        exec.signal.throwIfAborted()
        await validateProjectBinding(args.project_dir, args.script_id)
        return { ...await updateEpisodeVideoBudget(ledger, { script_id: args.script_id, episode_ids: episodeIds,
          limit_cents: cents, expected_revision: args.expected_revision, authorization: {
            kind: 'user-answer', reference: exec.agent.session.id + '/' + exec.callId, text: question.question,
          } }, recordedBudgetEpisode(binding.project_root, exec.signal), exec.signal) }
      }
      const messages = exec.agent.session.deriveMessages()
      if (args.action === 'update_upscale_batch') {
        const sourceIds = args.source_task_ids
        if (!args.batch_id || !sourceIds?.length) throw new Error('An upscale allowance requires a batch_id and original source_task_ids.')
        const { agent } = exec
        if (agent.session.header.origin === 'subagent' && !unattendedMode(ctx)) {
          return { status: 'handoff_required', submitted: false, budget_updated: false,
            next: '请把已有选片和原单证据回传原主会话。在主会话核对最新意图、选片和高清额度。子会话的建议不代替用户决定，无需用户复述。' }
        }
        let authorization: ReturnType<typeof budgetApproval>
        let charges: Awaited<ReturnType<typeof readUpscaleCharges>> | undefined
        try {
          authorization = budgetApproval(messages, agent.session.id, args.script_id, cents, sessionProject, sourceIds)
        } catch (error) {
          const refusal = requireJubianFailure(error, 'INVALID_ARGUMENT')
          const questions = ctx.get('userQuestions')
          const instruction = upscaleBudgetReviewInstruction(messages, args.script_id, cents)
          const current = () => !pendingOperator(agent)
            && sameVideoProjectDirectory(ctx.get('workingDirectory')?.get(agent.session) ?? cwd ?? '', binding.project_root)
            && upscaleBudgetReviewInstruction(agent.session.deriveMessages(), args.script_id, cents) === instruction
            && operatorIntent()?.stateOf(agent.session).scopeNote?.kind !== 'paused'
          if (!sessionProject || agent.session.header.origin === 'subagent' || !instruction || !current() || !questions
            || ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })) throw refusal
          const before = await readProjectBudget(ledger, args.script_id)
          if (before.upscale_batches?.some(batch => batch.batch_id === args.batch_id && budgetCents(batch.limit_cny) === cents
            && batch.source_task_ids.length === sourceIds.length && batch.source_task_ids.every(id => sourceIds.includes(id)))) {
            return { ...before }
          }
          if (proposedUpscaleBudgetTurns.get(agent.session) === instruction) {
            throw new JubianError('INVALID_ARGUMENT', '这次高清额度已展示过确认。保留原选片和原单，不重复询问或登记。')
          }
          if (before.revision !== args.expected_revision) throw new Error('高清额度版本已变化，先只读核对原选片和预算。')
          const proposal = await readUpscaleBudgetProposal(client, args.script_id, sourceIds, exec.signal)
          if (proposal.status === 'existing_order') {
            return { status: 'existing_order', submitted: false, budget_updated: false,
              orders: proposal.charges.map(charge => ({ ...charge })),
              next: '这组选片已有高清原单。先核对原单状态，只为另行明确选定的未处理分包核对额度。' }
          }
          const quoted = proposal.sources.reduce((sum, source) => sum + budgetCents(source.quote_cny), 0)
          if (!Number.isSafeInteger(quoted) || quoted > cents) {
            throw new JubianError('BUDGET_EXCEEDED', '本批高清实时报价超过拟定额度，未登记、未下单。保留原选片，核对费用，不自动加额。')
          }
          exec.signal.throwIfAborted()
          if (!current() || proposedUpscaleBudgetTurns.get(agent.session) === instruction) {
            throw new JubianError('INVALID_ARGUMENT', '用户指令已变更或已有本轮确认。未登记高清额度。')
          }
          proposedUpscaleBudgetTurns.set(agent.session, instruction)
          const scope = proposal.sources.map(source => `第${source.episode}集第${source.pack}包（${source.quote_cny} 元）`).join('、')
          const question = { id: 'jubian-hd-selection', header: '确认高清专项额度',
            question: `项目 ${args.script_id} 的剧变云端 1080p 选片：${scope}。合计预估 ${(quoted / 100).toFixed(2)} 元，额度上限 ${(cents / 100).toFixed(2)} 元。`,
            detail: '同意后只登记这组选片的额度，不下单。',
            options: [{ label: '同意这组选片和额度' }, { label: '保留，不登记' }],
            intent: { kind: 'approval', approve: '同意这组选片和额度', reject: '保留，不登记' } } satisfies AskUserQuestionItem
          const answer = await questions.ask({ questions: [question], agent, signal: exec.signal })
          if (answer.answers.length !== 1 || answer.answers[0]?.id !== question.id
            || answer.answers[0].selected.length !== 1 || answer.answers[0].selected[0] !== question.intent.approve
            || answer.answers[0].custom !== undefined) {
            throw new JubianError('INVALID_ARGUMENT', '未批准这组选片的高清额度。保留现状，无需再确认，本次未下单。')
          }
          const final = await readUpscaleBudgetProposal(client, args.script_id, sourceIds, exec.signal)
          const rebound = await validateProjectBinding(args.project_dir, args.script_id)
          exec.signal.throwIfAborted()
          if (!current() || rebound.project_root !== binding.project_root || JSON.stringify(final) !== JSON.stringify(proposal)) {
            throw new JubianError('INVALID_ARGUMENT', '确认后选片、原单、报价或会话发生变化，未登记高清额度，也未下单。')
          }
          authorization = { kind: 'user-answer' as const, reference: agent.session.id + '/' + exec.callId, text: question.question }
          charges = []
        }
        exec.signal.throwIfAborted()
        charges ??= await readUpscaleCharges(client, args.script_id, sourceIds, exec.signal)
        return { ...await updateUpscaleBatchBudget(ledger, { script_id: args.script_id, batch_id: args.batch_id,
          source_task_ids: sourceIds, limit_cny: args.limit_cny, charges,
          expected_revision: args.expected_revision, authorization }) }
      }
      const authorization = budgetApproval(messages, exec.agent.session.id, args.script_id, cents, sessionProject)
      exec.signal.throwIfAborted()
      return { ...await updateProjectBudget(ledger, { script_id: args.script_id, limit_cents: cents,
        expected_revision: args.expected_revision, authorization }) }
    },
  })))
  const storedCredential = async () => (await ctx.credentials.resolve(credentialRef(JUBIAN_TOKEN_REF)))?.value ?? ''
  const client = configuredJubianClient(storedCredential, config, process.cwd())
  if (config.requireVideoIntent) ctx.effect(() => ctx.provide('goalReadObservationSource',
    (agent: Agent, events: readonly SessionEvent[]) => {
      if (unattendedMode(ctx) || client.isHistoryReadOnly() || ctx.get('agents')?.get(agent.id) !== agent) return
      const state = operatorIntent()?.stateOf(agent.session)
      if (state?.cwd && ctx.get('workingDirectory')?.get(agent.session) === state.cwd) {
        return goalReadObservationSource(agent, events, state)
      }
    }))
  if (config.requireVideoIntent) ctx.effect(() => ctx.provide('goalReadProgressNote',
    async (agent: Agent, ownerInput: string, after: readonly SessionEvent[], signal: AbortSignal) => {
      if (unattendedMode(ctx) || client.isHistoryReadOnly() || ctx.get('agents')?.get(agent.id) !== agent) return
      const note = await goalProgressNote(agent, ownerInput, after, () => operatorIntent()?.stateOf(agent.session), ledger, signal)
      if (ctx.get('agents')?.get(agent.id) === agent) return note
    }))
  if (config.requireVideoIntent) ctx.effect(() => ctx.provide('goalLocalReadHandoff',
    async (agent: Agent, ownerInput: string, after: readonly SessionEvent[], signal: AbortSignal, recovery?: 'goal-resume') => {
      const directory = ctx.get('workingDirectory')
      const cwd = directory?.get(agent.session)
      if (!cwd) return
      const scope = () => {
        if (signal.aborted || ctx.get('agents')?.get(agent.id) !== agent || directory?.get(agent.session) !== cwd
          || unattendedMode(ctx) || client.isHistoryReadOnly()) return
        const state = operatorIntent()?.stateOf(agent.session)
        if (state?.cwd === cwd) return state
      }
      const selection = recovery ? ctx.get('jubianVideoSelection')?.current(agent) : undefined
      if (recovery && (!selection || after.some(event => event.type === 'jubian/video-selection'))) return
      return goalLocalReadHandoff(agent, ownerInput, after, scope, ledger, signal, selection ?? undefined)
    }))
  await mountVideoRecovery(ctx, recovery, { ledger,
    settingsPath: join(home, 'jubian', 'video-recovery.json'),
    clientForProject: directory => configuredJubianClient(storedCredential, config, directory),
    intervalMs: watchConfig.watchPollIntervalMs })
  if (recovery.settings) await ctx.plugin(JubianEpisodeDelivery, episodeDelivery).await()
  let generationWatch: GenerationWatchRuntime | undefined
  if (config.generationWatch !== undefined && typeof config.generationWatch !== 'boolean') {
    throw new TypeError('generationWatch must be a boolean')
  }
  if (config.generationWatch) ctx.inject(['agents', 'agentLoop', 'tools', 'sessionProjections', 'sessionController', 'sessions', 'sessionPersistence'], async (scope) => {
    const projection = await registerGenerationWatchDelivery(scope)
    const deliver = createNativeGenerationDelivery(scope, projection, generationSessionBindings)
    scope.provide('jubianNativeWatchRunForNotice', deliver.activeRun)
    scope.provide('jubianManagedVideoReceipt', managedVideoReceipt(scope.sessionPersistence, generationSessionBindings, watchStore, ledger))
    scope.effect(() => {
      const watch = new GenerationWatchRuntime({ ...watchConfig, client, ledger,
        store: watchStore,
        deliver,
        withoutInitiator: operation => scope.agents.withoutInitiator(operation),
        warn: (message, error) => { scope.logger.warn(message, error) },
      })
      generationWatch = watch
      watch.start()
      return async () => {
        generationWatch = undefined
        await watch.close()
      }
    })
  })
  const readJubianCredential = () => client.readOfficialCredential()
  const voiceCoordinator = museVoiceCoordinator(ctx, async () => {
    const stored = await storedCredential()
    return stored.trim() || config.workspaceSecrets === false ? stored : await workspacePipelineToken(process.cwd())
  })
  // The rows a Settings page may pick between. It shares the transport above, so
  // the token that authorizes the read stays in this process.
  const imageCataloguePolicy = {
    ...(config.imageAllowedStandardIds === undefined ? {} : { allowedStandardIds: config.imageAllowedStandardIds }),
    ...(allowedRoutes === undefined ? {} : { allowedRoutes }),
  }
  ctx.plugin(JubianImageRoutes, { client, ...imageCataloguePolicy })
  ctx.plugin(JubianVideoSelection, { client, ledger, enabled: config.sessionVideoSelection ?? false,
    ...(config.requireVideoIntent ? { readOrderContext: orderContext.read } : {}),
    ...(config.defaultVideoModel === undefined ? {} : { defaultModel: config.defaultVideoModel }) })
  if (config.sessionVideoSelection) {
    ctx.effect(() => registerJubianTool(defineTool({
      name: 'jubian_video_model',
      description: '读取或请用户选择本会话的视频模型与分辨率。选择后追加上下文，不修改项目默认值。卡片配置不一致时按会话选择同步；切换后视频包超出时长上限时，汇总本批受影响卡并用 duration_conflict 询问保留模型重新拆包或更换可容纳原包的模型，不截断对白。读取时可初始化部署默认值，已有选择优先；选择问题未获回答时不切换模型，不提交计费生成。',
      parameters: { method: { type: 'string', enum: ['read', 'choose', 'duration_conflict'], required: true },
        reason: { type: 'string', description: 'choose/duration_conflict 必填：向用户解释选择或超限影响。' },
        duration_seconds: { type: 'number', description: '本批需保留的最长视频包秒数，用于筛选已知可容纳它的模型。' } },
      output: OUTPUT,
      execute: async (args, exec) => {
        if (!exec.agent) throw new Error('Video model selection requires a conversation')
        const service = ctx.get('jubianVideoSelection')
        if (!service) throw new Error('Video model selection unavailable')
        if (args.method === 'read') return { selection: await service.initialize(exec.agent), models: await service.catalogue() }
        if (!args.reason) throw new Error('Explain the model choice to the user')
        return await service.ask(exec.agent, { method: args.method, reason: args.reason,
          ...(args.duration_seconds === undefined ? {} : { duration_seconds: args.duration_seconds }) }, exec.signal)
      },
    })))
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === 'jubian_storyboard') {
      const reason = deletionInspectionReason(exec.arguments)
      if (reason) return { kind: 'deny' as const, reason }
    }
    if (exec.name === 'jubian_asset') {
      const reason = audioDeletionInspectionReason(exec.arguments)
      if (reason) return { kind: 'deny' as const, reason }
    }
    return await next()
  })
  // Which row the paid image route buys from, and how long its readback may take:
  // deployment-varying values, so they live in config and in the settings document
  // rather than in a constant. Both are read per call, because the settings page
  // can repin the route while this row stays loaded; an unpinned catalogue leaves
  // `resolveImageModel` to accept it only while it offers exactly one
  // `gpt-image-2` row.
  const image = (): ImageMethodOptions => ({
    selection: pinnedImageSelection(ctx, config),
    ...imageCataloguePolicy,
    ...(config.imageActiveTimeoutMs === undefined ? {} : { activeTimeoutMs: config.imageActiveTimeoutMs }),
    ...(config.imageActivePollMs === undefined ? {} : { pollIntervalMs: config.imageActivePollMs }),
  })

  ctx.effect(() => registerJubianTool(defineTool({
    name: 'jubian_manuscript',
    description: '剧变项目制作接入：上传 Word/TXT 对象、登记已有 Word 稿件、由已登记稿件创建手动制作项目。options/get/file/bindable 读取所需表单选项和精确稿件身份。上传对象不等于登记稿件；稿件 ID 不等于制作项目 ID。版权、来源和团队按实际信息填写。上传、登记、创建均需原 idempotency_key，结果未知时用 jubian_project.operation 查询原回执，不换 key 重发；受理与回读核实分别报告。',
    parameters: {
      method: { type: 'string', required: true,
        enum: ['options', 'bindable', 'get', 'file', 'upload_document', 'register', 'start_produce'] },
      manuscript_id: { type: 'integer', description: '已存在的稿件 ID，用于 get/file/start_produce；与项目 script_id 不同。' },
      name: { type: 'string', description: 'bindable 的名称检索。' },
      page_num: ARGS.page_num, page_size: ARGS.page_size,
      owner: { type: 'string', enum: ['produce', 'editor'], description: 'register 必填：选择账号实际使用的生产侧或编辑侧已有稿件入口。' },
      document_path: { type: 'string', description: 'upload_document 必填，同时提供 idempotency_key：本地 DOC/DOCX/UTF-8 TXT 绝对路径；返回 URL、object_key 和文件哈希。稿件登记只接受 Word。' },
      metadata: { type: 'object', additionalProperties: false,
        description: 'register 的真实稿件信息。先 options 读取当前标签。两份 Word 分别是剧本稿和原文文件，不自动将同一文件冒充原文。',
        properties: {
          scriptName: { type: 'string', required: true },
          scriptFormat: { type: 'integer', required: true, enum: [1, 2, 3, 4] },
          creationType: { type: 'integer', required: true, description: '当前 creationType 标签 ID。' },
          sourceScriptName: { type: 'string', description: '迭代/换梗所依据的原本名称。' },
          producerType: { type: 'integer', required: true, enum: [1, 2], description: '真实制作团队，当前选项见 options。' },
          episodeCount: { type: 'integer', required: true },
          genreTagIds: { type: 'array', required: true, items: { type: 'integer' } },
          eraTagId: { type: 'integer', required: true }, audienceTagId: { type: 'integer', required: true },
          hasCopyright: { type: 'string', required: true, enum: ['0', '1'], description: '用户实际提供的版权声明；不因上传就推断有版权。' },
          copyrightOwner: { type: 'string' }, assignLeaderId: { type: 'integer' },
          manuscriptFile: { type: 'object', required: true, additionalProperties: false,
            properties: { name: { type: 'string', required: true }, url: { type: 'string', required: true },
              objectKey: { type: 'string', required: true } } },
          originalFile: { type: 'object', required: true, additionalProperties: false,
            properties: { name: { type: 'string', required: true }, url: { type: 'string', required: true },
              objectKey: { type: 'string', required: true } } },
        } },
      project: { type: 'object', additionalProperties: false, description: 'start_produce 的手动项目表单；内外 manuscriptId 必须一致。',
        properties: { scriptName: { type: 'string', required: true }, createType: { type: 'integer', required: true, enum: [1] },
          productionType: { type: 'integer', required: true, enum: [0, 1] }, produceType: { type: 'integer', required: true, enum: [1] },
          manuscriptId: { type: 'integer', required: true }, scriptStyle: { type: 'integer' },
          episodeCount: { type: 'integer' }, storyboardCountPerEpisode: { type: 'integer' },
          globalConfig: { type: 'object', additionalProperties: true } } },
      idempotency_key: ARGS.idempotency_key,
    },
    output: OUTPUT,
    execute: (args, exec) => guarded<ManuscriptArgs>('jubian_manuscript', input =>
      manuscriptMethod(client, ledger, input, { ...documentUploadOptions, signal: exec.signal }))(args),
  })))

  ctx.effect(() => registerJubianTool(defineTool({
    name: 'jubian_project',
    description: '创建、查询与分享剧变项目。create 创建手动项目；get 读取项目身份及稿件绑定；operation 用原 key 查询原业务回执。share_targets 查询真实用户/部门，shares 查询提供方可见分享，share_preview 冻结具体接收人与保留对象，share_apply 在用户确认后提交原预览并回读。分享不创建公开链接；目标类型不是读写权限；复杂/不完整既有分享停止提交。内容项目绑定真实 manuscript_id；start_produce 本身创建绑定项目，不重复 create。所有写入保留原 key，未知不换 key 重发；创建不自动解析或生成。',
    parameters: {
      method: { type: 'string', required: true, enum: ['operation', 'get', 'create', 'share_targets', 'shares', 'share_preview', 'share_apply'] },
      script_id: ARGS.script_id,
      manuscript_id: { type: 'integer', description: '内容项目绑定的剧变稿件 ID；与项目 script_id 不同。' },
      script_name: { type: 'string', description: 'create 使用的项目名称。' },
      production_type: { type: 'integer', enum: [0, 1], description: 'create 必填：0=分镜工作台，1=画布工作台。' },
      produce_type: { type: 'integer', enum: [1, 2], description: 'create 必填：1=剧本内容（必填 manuscript_id），2=前贴素材；按用户实际用途选择。' },
      script_style: { type: 'integer', description: '分镜工作台 create 必填：使用剧变的风格代码。' },
      episode_count: { type: 'integer', description: '分镜工作台 create 必填：项目集数。' },
      storyboard_count_per_episode: { type: 'integer', description: '分镜工作台 create 必填：每集初始分镜数。' },
      global_config: { type: 'object', additionalProperties: true, description: '已选择的项目设置；保留真实目录中的模型参数，不自动发起生成。' },
      share_type: { type: 'integer', enum: [1, 2], description: '分享接收人类型：1=部门，2=用户；每次预览只选一类。' },
      share_target_type: { type: 'integer', enum: [1, 2], description: '分享项目目标：1=漫剧视频，2=无限画布；不是只读或编辑权限。' },
      user_ids: { type: 'array', items: { type: 'integer' }, description: '从 share_targets 取得并由用户选定的接收人 ID，不按姓名猜测。' },
      department_id: { type: 'integer', description: '从 share_targets 取得的单个明确部门 ID；不得猜全员部门。' },
      query: { type: 'string', description: 'share_targets 的用户或部门名称筛选；同名保留各自 ID。' },
      preview_id: { type: 'string', description: 'share_preview 返回的原预览 ID。' },
      preview_fingerprint: { type: 'string', description: 'share_preview 返回的原预览指纹，不自行构造。' },
      confirm: { type: 'boolean', description: 'share_apply 必须在用户确认具体项目、接收人与分享范围后设为 true。' },
      idempotency_key: ARGS.idempotency_key,
    },
    output: OUTPUT,
    execute: (args, exec) => guarded<ProjectArgs | ProjectShareArgs>('jubian_project', (input) => {
      switch (input.method) {
        case 'share_targets': case 'shares': case 'share_preview': case 'share_apply':
          return projectShareMethod(client, ledger, input, projectShare, exec.signal)
        default: return projectMethod(client, ledger, input)
      }
    })(args),
  })))

  registerJubianTool(defineTool({
    name: 'jubian_catalog',
    description: '剧变（Jubian）目录与项目只读查询：当前登录连通性、账户视频/生图/去字幕/转高清模型目录与报价、剧本、分集。全部只读，不产生费用。登录后先用 auth 验证 Muse 实际使用的凭据；网页登录不自动更新 Muse 中保存的 Token。401 表示认证被拒，403 仅说明无权访问，网络或响应格式错误均不证明登录过期；不要反复要求重登或自动重试生成。',
    parameters: {
      method: { type: 'string', required: true, enum: ['auth', 'models', 'rate', 'script', 'episodes'],
        description: 'auth=免费单次读取本人项目列表并丢弃内容，只核对当前 Muse 凭据可读，不验证指定项目权限或付费生成；models=账户模型目录；rate=单个计价标准；script=剧本身份；episodes=分集列表。' },
      task_type: ARGS.task_type, standard_id: ARGS.standard_id, script_id: ARGS.script_id,
      page_num: ARGS.page_num, page_size: ARGS.page_size,
    },
    output: OUTPUT,
    execute: guarded('jubian_catalog', args => catalogMethod(client, args, imageCataloguePolicy.allowedStandardIds,
      imageCataloguePolicy.allowedRoutes)),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_find',
    description: '按名称查询剧变（Jubian）剧本。只读免费，不改远端状态、不写账本、不检查预算、不重试，无需 idempotency_key。'
      + '按名称查询时从 page_num 连续翻页，直到覆盖 total、遇到空页或达到 scan_page_limit。'
      + 'complete=false 表示未覆盖 total，不能当作没有更多结果；scanned_pages 为实际请求页数，returned 为返回的匹配数。'
      + 'truncated=true 表示匹配列表被输出上限截断，扫描本身可能完整。'
      + '匹配行含 script_id、script_name、manuscript_name、episode_count、status；'
      + 'mine 另有 script_style，pool 另有 can_claim、claim_leader_name、claim_member_name，不含 script_style。'
      + '响应无法识别时抛出 CONTRACT_CHANGED，不按空结果处理。',
    parameters: {
      scope: { type: 'string', required: true, enum: ['mine', 'pool'],
        description: 'mine=自己名下的画布项目；pool=可认领的剧本池。' },
      name: { type: 'string',
        description: '名称子串，同时匹配 scriptName 与 manuscriptName；去首尾空白、合并连续空白、忽略大小写。'
          + '不支持拼音、别名或模糊匹配，空白字符串被拒绝；省略时只列起始页。' },
      page_num: { type: 'number',
        description: '起始页，默认 1，必须为正整数；complete 按此起点核算到 total。' },
      page_size: { type: 'number',
        description: '每次请求条数，默认 20，整数范围 1..1000；不限制整次扫描的页数。' },
      status: { type: 'string',
        description: '仅 pool：提供方状态过滤值，原样转发，不解释或校验状态名（如 returned、claimed、pending_leader_claim）；mine 拒绝此参数。' },
      production_type: { type: 'number',
        description: '仅 mine：整数编码，原样转发为 productionType，不解释业务取值，无默认值；漫剧项目传 0。pool 拒绝此参数。' },
      share_target_type: { type: 'number',
        description: '仅 mine：整数编码，原样转发为 shareTargetType，不解释业务取值，无默认值；漫剧项目传 1。pool 拒绝此参数。' },
    },
    output: OUTPUT,
    execute: guarded<FindArgs>('jubian_find', args => findMethod(client, args)),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_claim',
    description: '剧变剧本池单本操作：inspect 只读；claim 会真实认领，必须有用户对该 ID 的明确授权与当前账号 canClaim=1。'
      + '按 viewRole 选择认领端点；写前记账。未知结果只读对账，不换 key 重投。',
    parameters: {
      method: { type: 'string', required: true, enum: ['inspect', 'claim'],
        description: 'inspect=只读查看该 ID 对当前账号是否可领；claim=经用户明确授权后认领一次。' },
      script_id: { type: 'integer', required: true, description: '用户明确授权查看或认领的剧本池 ID。' },
      idempotency_key: { type: 'string', description: 'claim 必填；复核同一笔时保持原 key。inspect 不需要。' },
      authorization_basis: { type: 'string',
        description: 'claim 必填：简述用户原话中对这个 ID 的明确认领授权；不能由查询结果或代理自己推定。inspect 不需要。' },
    },
    output: OUTPUT,
    execute: guarded<ClaimArgs>('jubian_claim', args => claimMethod(client, ledger, args, claimConfig)),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_snatch',
    description: '剧变剧本池有界后台认领。只有用户明确授权目标范围和 UTC 时间窗口才启动；'
      + '每本仅在当前账号 canClaim=1 时尝试一次。返回 job_id，用 job_output 查看；'
      + 'job_kill 只停后续尝试，已提交认领不会撤销，进程重启不恢复。未知结果先只读对账，不换 key 重投。',
    parameters: {
      scope: { type: 'string', required: true, enum: ['ids', 'new_claimable'],
        description: 'ids=仅指定 ID；new_claimable=与作业启动时完整池子基线比较，只取新增且 canClaim=1 的剧本。两种范围均需用户明确授权。' },
      script_ids: { type: 'array', items: { type: 'integer' },
        description: 'scope=ids 必填：用户授权的正整数 ID 列表，不能重复；new_claimable 时必须省略。' },
      start_at: { type: 'string', required: true, description: '开始时间，UTC ISO 格式，例如 2026-09-28T12:00:00.000Z。' },
      end_at: { type: 'string', required: true, description: '结束时间，UTC ISO 格式；必须晚于开始且在部署窗口上限内。' },
      idempotency_prefix: { type: 'string', required: true,
        description: '本次授权窗口唯一非空前缀；每本的 ledger key 是 <前缀>/<script_id>。恢复核对时复用原前缀。' },
      authorization_basis: { type: 'string', required: true,
        description: '简述用户原话中对本次目标范围和时间窗口的明确授权；不能把查询结果当成授权。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true }, render: OUTPUT.render,
    },
    execute: (args: ClaimWatchArgs, exec) => {
      const input = claimWatchArgs(args, claimConfig)
      const jobs = ctx.get('jobs')
      if (!jobs) throw new Error('jubian_snatch requires a jobs provider and job controller')
      if (!exec.agent) throw new Error('jubian_snatch requires an owning Agent for completion delivery')
      const job_id = jobs.start({ kind: 'jubianClaim', owner: exec.agent.id,
        label: `Jubian pool claim ${input.scope} until ${input.end_at}`,
        run: () => claimWatchJob(client, ledger, input, claimConfig) })
      return Promise.resolve({ job_id, scope: input.scope, status: 'running' as const,
        start_at: input.start_at, end_at: input.end_at })
    },
  }))

  if (qaCharacterReferenceStore === undefined) ctx.effect(() => ctx.tools.register(defineTool({
    name: 'jubian_character_reference_authorize',
    description: '仅当你本人委托生成并亲自上传一张 pending_review 人物图时使用。Host 重读当前项目、角色和图片 SHA，直接向当前 Muse 用户询问来源及一次项目内参考生图权利；Agent 的回答或提示词不构成授权。批准后返回一次性授权 ID；不批准发布、正式绑定、他人或跨项目复用。随后用 jubian_asset.upload_character_reference 托管上传，生图仍受项目预算与幂等账本限制。',
    parameters: {
      script_id: { type: 'integer', required: true, description: '当前 Host 项目的剧变 ID。' },
      character_id: { type: 'string', required: true, description: '当前项目登记的精确角色 ID。' },
      catalog_asset_id: { type: 'string', required: true, description: '已检索并看图的精确 Catalog ID。' },
      image_sha256: { type: 'string', required: true, description: '看图工具返回的完整原图 SHA-256。' },
    },
    output: OUTPUT,
    execute: async (args, exec) => {
      const agent = exec.agent
      if (!agent) throw new Error('Project-private reference authorization requires a live Muse Agent.')
      const authority = characterReferenceAuthorityFor(ctx, agent)
      const questions: UserQuestionService | undefined = ctx.get('userQuestions')
      if (authority === undefined || questions === undefined) {
        throw new Error('Project-private authorization requires current-project authority and a live user-question UI.')
      }
      return await authorizeProjectPrivateCharacterReference({
        authority,
        store: await privateCharacterReferenceStore(),
        questions: { ask: async request => await questions.ask({
          questions: request.questions,
          agent,
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        }) },
        agent,
        ownerId: await projectPrivateOwnerIdentity(agent.session),
        verifyOwner: async () => await projectPrivateOwnerIdentity(agent.session),
        request: {
          scriptId: args.script_id,
          characterId: args.character_id,
          catalogAssetId: args.catalog_asset_id,
          imageSha256: args.image_sha256,
        },
        signal: exec.signal,
      })
    },
  })))

  registerJubianTool(defineTool({
    name: 'jubian_asset',
    description: '剧变（Jubian）主体设定与资产的查询、确认出演与删除。get/list/materials/generated_image 只读。'
      + '只读结果字段：get=asset；list=assets.rows；materials=materials.rows；generated_image=image.url/material_id；多条结果无已知 task_id 时返回候选待核。'
      + '生成任务未就绪或失败时 image=null，generation.status 区分 pending/failed/unknown，并保留原 task_id/result_id；'
      + 'error_code=reference_limit 时先减少参考图，content_refused 时不要原样重复提交，insufficient_credits 时请用户处理剧变生图通道额度；未知或等待中只续读原任务。'
      + '**confirm_casting 有副作用**：它用 GET 动词改变了远端状态，会使该材质被本次制作采用。'
      + '它同样需要 idempotency_key，且不要重试。'
      + '**remove 会不可恢复地删除一个父资产**（`DELETE /aigc/asset/removeAsset/{id}`，带 scriptId 与 isParent=1）：'
      + '资产与其媒体版本会被移除，引用它的镜头匹配与已生成视频不会因此重建。'
      + '**如果只是想取消"正式选用"，不要用 remove** —— 那是一个不同的动作。'
      + '**create_folder / move / rename 会改变控制台里的组织方式**（都在 `/aigc/*` 上真实写入）：'
      + 'create_folder 建一个类别库里的文件夹，同名同级已存在时直接报告、不发请求；'
      + 'move 把材质行移进文件夹，目标文件夹不在该库里时同样只报告；'
      + 'rename 改资产的显示名称。三者都需要 idempotency_key，都不改图片、不改 id、不换类别。'
      + '**批量改名或搬家前必须先取得用户明确同意**：这些是用户已经在控制台里看到的名字和位置。'
      + '**upload_character_reference 是受控人物库上传**：普通 Muse 用户先调用 jubian_character_reference_authorize，在界面确认本人上传与本项目生图权利；Host 再重读当前项目角色与 Catalog 原图，核对一次性授权和 SHA 后上传；'
      + '它不接受 Agent 路径、TOS key 或 URL，返回的 managed_reference_id 只可用于同一授权的一次 image_generate；'
      + 'pending_review 图及其衍生结果不得自动 confirm_casting、正式绑定、发布或跨项目复用。'
      + '**upload_reference 免费**：把本地参考图（jpg/jpeg/png/webp）按剧变前端自身的上传配置送到它的对象存储，'
      + '返回 HTTPS material_url —— gpt-image-2 的参考图只接受 URL。两条边必须是 16 的倍数：已合规的文件原样上传，'
      + '不合规时调用本机 ffmpeg 重编码（可用 DSH_JUBIAN_FFMPEG/FFMPEG_PATH 指定二进制）；'
      + '本机找不到 ffmpeg 时返回 alignment_required 并给出应有的尺寸，绝不上传不合规的图片。'
      + 'upload_audio 上传已裁好的 PCM WAV 声音参考，按真实样本验证不超过15秒；通常保留同角色2秒清晰独白。'
      + '返回 audio materialUrl 和实测时长，不创建父资产或生成任务。'
      + 'register 支持 asset_type=4，把已上传音频登记到当前剧本音频类别；audio_list/audio_get 核对真实身份和地址，缺失时长不冒充实测。'
      + '音频删除用 audio_delete_preview 核对身份和全部当前角色/分镜引用；audio_delete_apply 需要 checked_audio_asset_id 和 fingerprint，仍被引用时拒绝。'
      + '删除音频不可恢复，不取消生成任务或退费。加载 tweet-drama-voice-continuity 技能制作和复用声线样本。' + WRITE_NOTE,
    parameters: {
      method: { type: 'string', required: true,
        enum: ['get', 'list', 'materials', 'generated_image', 'confirm_casting', 'register', 'remove', 'upload_reference', 'upload_character_reference', 'upload_audio',
          'create_folder', 'move', 'rename', 'audio_list', 'audio_get', 'audio_delete_preview', 'audio_delete_apply',
          ...verifiedVoices ? ['register_generated_voice'] : []],
        description: 'get=单个资产（含 is_local/status）；list=项目资产分页；materials=主体设定材质；'
          + 'generated_image=该资产的生成图 URL；confirm_casting=确认出演（有副作用）；'
          + 'register=按指定类别登记已有图片或音频（有副作用、不生成）；'
          + 'remove=删除已检查的图片父资产，拒绝音频（不可恢复）；upload_reference=上传本地参考图并取回 material_url（免费）；'
          + 'upload_character_reference=按 Host 授权上传精确人物库原图，不回传 URL；upload_audio=上传短 PCM WAV 声音参考（免费）；'
          + 'create_folder=在某个类别库里建文件夹；move=把资产移动进文件夹；rename=给资产改名；'
          + 'audio_list/audio_get=只读当前剧本音频资产；audio_delete_preview=检查音频删除目标与引用；audio_delete_apply=删除已检查且无当前引用的音频资产（不可恢复）。' },
      script_id: ARGS.script_id, asset_id: ARGS.asset_id, material_id: ARGS.material_id,
      task_id: { type: 'number', description: 'generated_image 可选：已知的原生图任务 ID；只匹配该任务，不能根据 ID 大小推断最新。' },
      page_num: ARGS.page_num, page_size: ARGS.page_size, idempotency_key: ARGS.idempotency_key,
      image_path: ARGS.image_path,
      character_reference: ARGS.character_reference,
      audio_path: { type: 'string', description: 'upload_audio 必填：已裁剪的 PCM WAV 文件，最长15秒；默认用角色首次清晰独白的2秒样本。' },
      ...verifiedVoices ? { generated_voice: { type: 'object' as const, additionalProperties: true,
        description: 'register_generated_voice 只登记本项目新生成的单人清晰对白，免费。提供 script_id、project_dir、task_id、character_id、voice_period_id；'
          + '此对象填 episode_id、storyboard_id、subtask_id、first_result_id、original_key（取样单）、source_path（原回片下载路径）、start_ms（起点，取两秒）。'
          + '先核对 sources 和下载回执，不传音频、地址或自编编号。只暂停依赖该声线的镜头。' } } : {},
      folder_name: ARGS.folder_name, parent_id: ARGS.parent_id,
      asset_scope_type: ARGS.asset_scope_type, root_category_type: ARGS.root_category_type,
      material_ids: ARGS.material_ids, target_folder_id: ARGS.target_folder_id,
      asset_name: ARGS.asset_name, episode: ARGS.episode, asset_category: ARGS.asset_category,
      asset_type: { type: 'number', enum: [1, 2, 3, 4], description: 'register 必填：1=角色，2=场景，3=道具，4=音频；音频使用 upload_audio 返回的地址。' },
      asset_url: { type: 'string', description: 'register 必填：已有图片或音频 HTTPS 地址；只登记，不生成新媒体。' },
      character_id: { type: 'string', description: 'register 新分期角色音频必须提供稳定角色 ID，并同时提供 voice_period_id；仅未分期旧音频可省略两者。完整音频库已有同角色/时期条目时复用，不重复登记。' },
      voice_period_id: { type: 'string', description: 'register 新分期角色音频必须提供明确人生时期 ID，如 child/adult；与 character_id 组成共享声线位置。仅未分期旧音频可省略两者，自动登记标签不能手写进 asset_name。' },
      project_dir: ARGS.project_dir, preview_path: ARGS.preview_path,
      checked_audio_asset_id: { type: 'integer', description: 'audio_delete_apply 必填：已核对预览名称、URL、引用和用户删除范围的精确音频资产 ID。' },
      delete_reason: { type: 'string', description: 'audio_delete_preview 必填：删除该音频的具体原因。' },
      authorization_basis: { type: 'string', description: 'audio_delete_preview 必填：用户对该音频删除范围的授权。' },
    },
    output: OUTPUT,
    execute: async (args, exec) => await guarded('jubian_asset', async (input) => {
      if (input.method === 'register_generated_voice') {
        const verify = ctx.get('jubianHistoricalVideoSource')
        if (!verifiedVoices || !verify || !exec.agent) throw new Error('当前项目无可核验的新回片来源，未登记声线。')
        const agent = exec.agent
        const questions: UserQuestionService | undefined = ctx.get('userQuestions')
        const review = questions && agent.session.header.origin !== 'subagent' && !client.isHistoryReadOnly()
          && !unattendedMode(ctx) && !ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })
          ? { owner: async () => await projectPrivateOwnerIdentity(agent.session),
            ask: async (items: Parameters<UserQuestionService['ask']>[0]['questions']) =>
              await questions.ask({ questions: items, agent, signal: exec.signal }) } : undefined
        const voice = await generatedVoice(input, { client, ledger, session: agent.session, signal: exec.signal, verify, review })
        return await registerAudioAsset(client, ledger, voice, audioReferenceScan, voiceCoordinator)
      }
      if (input.method === 'upload_character_reference') {
        if (!exec.agent) throw new Error('Managed character-reference upload requires the current Agent Session.')
        const bridge = await characterReferenceBridge(exec.agent)
        return await bridge.upload(exec.agent.session, characterReferenceUploadRequest(input), exec.signal)
      }
      return await assetMethod(client, ledger, input, { naming, audioReferenceScan, assetRegistrationScan, voiceCoordinator })
    })(args),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_organize',
    description: '只读、免费的资产组织视图：把剧变项目按「集数 → 类别」列出'
      + '（每集用到哪些角色/场景/道具，各自的 asset_id、material_id 与状态），'
      + '并做两份审计——不符合 `EP{两位集数}｜{类别}｜{名称}` 规范的远端名称，'
      + '以及 assetType 与自身名字或清单声明不一致的资产（历史遗留的类别错放）。'
      + '同时读出个人资产库里每个类别的文件夹树。'
      + '**它只读：不重命名、不移动、不改动任何远端资产**，结果同时写一份本地索引文件。'
      + '要改，用 jubian_asset 的 create_folder / move / rename，且批量操作前先取得用户同意。',
    parameters: {
      method: { type: 'string', required: true, enum: ['index'],
        description: 'index=按集数与类别输出组织视图，并写本地索引文件。' },
      script_id: { ...ARGS.script_id, required: true }, project_dir: { ...ARGS.project_dir, required: true },
    },
    output: OUTPUT,
    execute: guarded('jubian_organize', args => organizeMethod(client, args, {
      naming,
      ...(config.assetIndexPath === undefined ? {} : { indexPath: config.assetIndexPath }),
    })),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_model',
    description: '免费配置现有分镜的视频模型与分辨率。preview 只读实时目录和分镜，按明确范围写本地冻结计划，'
      + '返回每项 before/after 与 fingerprint；不 PUT、不生成。scope=storyboards 使用远端 storyboard_ids，'
      + 'episodes 使用远端 episode_ids（不是集号），project 仅包含当前项目已有分镜。'
      + '仅查询分镜用 jubian_storyboard list/get；preview 用于修改设置预览，不用它探测空项目，也不更换项目绑定来排错。'
      + 'apply 必须先取得用户对范围和配置的同意，使用 preview_path 与 idempotency_key=fingerprint。'
      + '写前校验全部目标、成员和目录，每项再即时回读；只改 modelConfig 模型字段，所有 PUT 强制 isGenerate=0，'
      + '保留提示词、资产身份和顺序、非模型设置，回读核验。未提供的设置保留，不会默认切换模型；'
      + '更换模型未指定 platformId 时要求目录唯一匹配，否则拒绝。项目未来默认值和已生成媒体不变。'
      + '错误或超时立即停止剩余项并逐项报告；同一计划不会重发或续写，先回读对账，不要换 key 盲目重试。',
    parameters: {
      method: { type: 'string', required: true, enum: ['preview', 'apply'],
        description: 'preview=只读预览并落冻结计划；apply=应用用户批准的计划（免费，不生成）。' },
      project_dir: { type: 'string', required: true, description: '含 project_config.json 的项目目录。' },
      script_id: { type: 'number', required: true, description: '必须与 project_config.json 及所有目标一致的远端项目 ID。' },
      scope: { type: 'string', enum: ['storyboards', 'episodes', 'project'], description: 'preview 必填：已有分镜的明确范围。' },
      storyboard_ids: { type: 'array', items: { type: 'number' }, description: 'storyboards 范围必填：精确远端分镜 ID，不能重复。' },
      episode_ids: { type: 'array', items: { type: 'number' }, description: 'episodes 范围必填：精确远端 episodeId，不是显示集号。' },
      changes: { type: 'object', additionalProperties: false, description: 'preview 必填：至少一项。未指定字段保留，目录中不支持或不唯一时拒绝。',
        properties: {
          modelId: { type: 'string', description: '账户视频目录中的精确模型 ID，不接受别名或默认替换。' },
          platformId: { type: 'string', description: '明确指定的平台；换模型时省略则要求唯一匹配。' },
          ratio: { type: 'string', description: '目录支持的比例，例如 9:16。' },
          resolution: { type: 'string', description: '目录支持的分辨率，例如 720p、1080p。' },
          genType: { type: 'number', description: '目录支持的生成类型。' },
          duration: { type: 'number', description: '当前所选模型的正整数秒数：已知 SD2.0 为4–15秒，SD2.5 为4–30秒；其他目录模型按其能力选时长，不套用 Seedance 上限。按每包内容确定，不必填满上限。未提供时保留各分镜已存时长；未保存时长的分镜必须按该包内容补齐，不能为探测随意填数。' },
          genNum: { type: 'number', description: '目录支持的生成数量。' },
        } },
      preview_path: { type: 'string', description: 'apply 必填：preview 返回的冻结计划路径。' },
      idempotency_key: { type: 'string', description: 'apply 必填：必须等于计划 fingerprint；同计划永不重发。' },
    },
    output: OUTPUT,
    execute: guarded('jubian_model', args => modelMethod(client, ledger, args)),
  }))

  let episodeInventoryActive = false
  registerJubianTool(defineTool({
    name: 'jubian_storyboard',
    description: '剧变（Jubian）分镜查询、原位修改与提交。list/get/create/save/edit 免费（写入强制 isGenerate=0）。'
      + '返回字段：get 的已存提示词在 storyboard.model_config.prompt，分集 ID 在 storyboard.snapshot.episodeId；'
      + 'create_batch 顶层必填 script_id 和 storyboards。以本人当前选定项目为准，读全 jubian_catalog episodes 对齐集号与分集 ID，分页查全原卡，只建确认缺少或明确要求新增的卡。'
      + 'create_batch 的逐项回执在 results，data 保留供应商原值，数字 data 即新卡 ID，不要假定 data.id 存在。'
      + '写镜头脚本或视频包提示词，先按剧情、对白、表演与节奏确定内容分包，再 list/get 当前项目和分集的已有视频卡并原位填写。'
      + '用户已给定提示词并要求原样或只替换资产占位时，仅机械替换已核实的占位，保留其余文字、格式、时态、服装和台词；按原参考图映射绑定，不追加人物或用途描述，不因正文提到姓名扩绑未出演的人。'
      + '已有卡数量不决定包数，多余空卡保留不用，不为填满空卡拆包；已有卡不足或用户明确要求新增时，才 create/create_batch。'
      + '单卡用 edit_preview，多卡用 edit_batch_preview 查看 before/after，再 edit_apply；保持分镜 ID，不因本地新建视频包、秒数或提示词变化重复建卡。'
      + STORYBOARD_WRITE_REMINDER + '单卡与批量预览均返回此提醒，由 Agent 自主检查后保存。'
      + '配置词表时，写卡预览与 prepare_video 的 prompt_risk_review 返回命中词、卡号和上下文，仅提示、不拦截。'
      + '命中须对照剧本来源区分原台词与自行描述；修正后重新预览、保存并核对真实回读，生成前重新 prepare_video。'
      + '支持修复 episode_id、duration 与提示词；修改素材标记后 needs_reselect，重新 select_assets 再准备视频。'
      + 'delete_preview 只读检查精确目标，delete_apply 不可恢复地删除已检查的卡；删除 Hook 要求核对项目、内容与生成记录是否在用户授权范围。'
      + 'list 查当前项目分镜；已知远端分集 ID（非集号）优先用 episode_ids，全项目可分页。空列表正常，无需模型设置、本地文件或样本。'
      + '**submit_video 及 generate 的提交阶段会真实计费且不可撤销；erase_subtitle 按实时目录计价**。'
      + 'generate 是原生生成通道的兼容入口：新调用不带 preview_path 时按 prepare_video 免费准备，'
      + '必须给 storyboard_id 与 project_dir；用户最新请求若为只预览或先看，到此展示结果，不沿用此前制作授权付费提交。'
      + '本次请求包含已授权生成时，核对预览后再带 preview_path、预览 idempotencyKey 原值作为 idempotency_key，以及估价提交，等同 submit_video。'
      + '旧 storyboard_generate key 只读返回原账本结果，不重新准备、不重投；unknown 不代表失败，不可换 key 重试。'
      + '**主体视频：select_assets(isGenerate=0) → prepare_video → 单张 submit_video 或整批 submit_video_batch**。'
      + '每镜用到的已有角色、场景、道具、音频，均在相应画面、动作或声音描述处内联引用 `@[素材名称](material_key)` 并明确用途；后续镜头再次提及时继续引用，不以顶部素材清单代替，不引用未用素材，不为补引用新增资产，不修改原文对白。名称/key与实际查询和绑定一致。'
      + 'select_assets 按图片 key 首次引用顺序去重绑定，强制 isGenerate=0（免费）。status=applied 且 verification.matches=true 时，回执核验一致即确认本次保存，需全文或有变化再 get；异常仍须核对。'
      + 'prepare_video 读取实时分镜、主体设定与模型目录；启用会话选择时先免费同步本次卡的模型/分辨率，保留比例、时长、提示词与素材，回读后准备预览；无会话选择的部署保留已存模型，'
      + '缺少数字 materialAssetId 时只从唯一匹配的正式主体素材读取父资产；映射不明则提示人工核对，绝不把 asset-... 用作数字父资产 ID。'
      + '按精确模型 ID 解析当前目录；不支持、匹配不唯一或超过该模型时长上限时拒绝，不自动换模型，'
      + '同步完成后的预览准备仅在 <project_dir>/video_tasks/ 原子写一份 *.storyboard-native.prepared.json，不创建任务、不收费；'
          + '用户只要求看预览时，在原会话用 present 展示待审的原生预览，明确未生成；已准备文件或文本声称看过不等于已展示，更不是付费授权。'
      + (config.requireVideoIntent
        ? 'video_submission_scope 核对冻结预览与本会话当前制作任务。逐卡推进、进度插问及重启不另索授权。'
          + '按用户原话和真实卡提出 actions，用 check_video_scope 免费核对，有 scope_check.input 则复用。evidence 分段定位动作、对象、限制和缺项，不是许可。'
          + '上轮指代核对 prior_receipt。镜号不等于包号。只用宿主返回的 target_refs、evidence_refs、actions 和选中原预览，不自编引用或授权。'
          + 'covered 只代表范围匹配，不代表原单或预算通过。handoff_required 仅回传原预览，workspace_required 需回原工作区。子会话回报不是授权。'
          + 'not_covered 或 unavailable 暂停该项付费，按 scope_recovery 核查本地证据，不推断平台拒单或审批开关。quote_missing 由 Agent 查同规格报价后按原键重核。'
          + '仅指定张数时先收齐同项目原预览和原键。本人已要求生成且返回 needs_confirmation 时，核实候选后汇总一次原生确认。勿要求固定口令或用户抄卡号。'
          + '批量改卡由 edit_batch_preview 预览，edits 仅传 storyboard_id 和 changes，不传整卡或生成标记。过长时按分集拆分。'
          + '用同一 project_dir、原 preview_path 和 fingerprint 作为 idempotency_key 调用 edit_apply。范围或预算拒绝后，' + PAID_ROUTE_STOP
        : '')
      + 'submit_video 的 idempotency_key 必须等于该 preview 自带的 idempotencyKey（指纹），'
      + 'PUT 前做远端任务全量双快照对账，确认无冲突后最多执行一次 PUT /aigc/storyboard（isGenerate=1），'
      + '随后第二次快照回读每个子项的 assetId/materialName/imageUrl 与顺序；'
      + '身份缺失是终态 subject_identity_lost，超时/5xx/连接中断/缺 task ID 只进入对账状态，绝不自动二次 PUT。'
      + '启用会话选择时，生成模型与分辨率以当前会话为准，不跟随 project_settings；未启用时沿用已存设置；已知型号按已记录范围校验，其他型号接受正整数秒、上限保持未知，不借用 15/30 秒上限，也不因上限未知自行停工或换模型。'
      + 'Agent 按 models 当前价格与用量提供每包 estimated_cost_cny 和 estimate_basis，在项目默认预算内分配，不让用户手填单次估价。'
      + '同项目、已获授权且就绪的独立分镜优先用 submit_video_batch，不逐镜等待或重复询问；单镜或试做不扩范围。'
      + '整批预检预览与总预算，通过后有界并行。按 results 逐卡核对 put_sent、task_id，声线等待只影响依赖项。已接收或结果不明只按原键对账，不重投。'
      + '**禁止 direct POST /admin/aigc/video/task/create**，以免丢失主体身份。'
      + (config.mediaKitPostprocess === true
        ? '**erase_subtitle 必填 task_id 与画面尺寸**（script_id 从任务行读取）：新镜头省略 model_id，依次选剧变羽点、剧变火山、Muse 网关火山。'
          + '区域擦除、要求免费或传入人工估价时须指定 model_id。受理中或状态不明时继续查原单。明确失败或验片仍有旧字才换渠道，网关用 jubian_media 查询。'
          + '源身份从父任务与子结果读，擦除矩形按提供方的默认比例从画面尺寸推导，不需要也不应该由调用方画框。'
        : '**erase_subtitle 必填 task_id、model_id 与画面尺寸**（script_id 从任务行读取）：'
          + '源身份从父任务与子结果读，擦除矩形按提供方的默认比例从画面尺寸推导，'
          + '不需要也不应该由调用方画框。model_id 没有默认值，'
          + '省略会在发任何请求之前报 INVALID_ARGUMENT，不会静默替你挑一个模型。')
      + '实时目录唯一匹配火山 ark-erase-video-subtitle-pro / AI_MEDIA_KIT / 67 / 0 元/条时，按 0.00 CNY 记账且不占项目额度，仍按原 key 防重；其他零价不推断为免费。'
      + '只允许免费时须传 only_if_verified_free=true，省略估算字段；本次核价不通过就不提交。'
      + '它与转高清一样是异步的，提交后不要干等——先做别的，之后用 subtasks 回读判断。',
    parameters: {
      method: { type: 'string', required: true,
        enum: ['list', 'get', 'create', 'create_batch', 'save', 'edit_preview', 'edit_batch_preview', 'edit_apply', 'generate', 'select_assets', 'prepare_video', 'submit_video',
          'submit_video_batch', ...(config.requireVideoIntent ? ['check_video_scope'] : []),
          'reconcile_video', 'erase_subtitle', 'delete_preview', 'delete_apply', 'audio_preview', 'audio_apply'],
        description: 'list=按 episode_ids 或分页读已有分镜；get=读分镜（含 model_config 与素材键）；create=按 body 字段说明新建；create_batch=整批预检后并行免费创建分镜；'
          + 'save=仅将现卡存为不生成，不写新提示词；edit_preview/edit_batch_preview=原位修改单卡/多卡预览并提醒写入前检查；edit_apply=应用预览（免费）；generate=兼容入口，无预览仅准备、有预览按原 key 提交（计费）；'
          + 'select_assets=写入选定资产（免费，强制 isGenerate=0）；'
          + 'prepare_video=免费同步本会话模型后准备并落 preview；submit_video=按 preview 提交一次（计费、异步）；'
          + 'submit_video_batch=整包预检后并行提交多个独立分镜（逐项计费、异步）；'
          + (config.requireVideoIntent
            ? 'check_video_scope=只读核对当前会话的制作范围，传原 preview_path 和 idempotency_key 或 video_previews 列表；'
              + '若返回 actions_missing，优先用 scope_recheck.actions，否则按当前任务核对项目和卡片。沿用原键与逐卡报价，只读重核一次；'
              + '当前明确限定批量补缺时，预检可能把 generate 收窄为 fill_missing；只使用返回的 actions 与 selection。'
              + '若返回 fill_missing_required，用原预览、原键和报价改用 fill_missing 只读重核一次。两者都不找用户重授权。' : '')
          + 'reconcile_video=按project_dir和原idempotency_key只读恢复已有意图，缺证据保持unknown，绝不新建key或重发生成PUT；'
          + 'delete_preview=检查删除目标；delete_apply=按检查结果删除卡（不可恢复）；'
          + 'erase_subtitle=去字幕（按实时目录计价、异步）；audio_preview=预览原卡音频引用替换；audio_apply=应用并真实回读（免费，不新建、不生成）；'
          + '只有 status=applied 且 verified_readback=true 才可报告音频绑定完成，accepted 不代表完成。' },
      storyboard_id: ARGS.storyboard_id, content_duration_ms: ARGS.content_duration_ms,
      page_num: ARGS.page_num, page_size: ARGS.page_size,
      episode_ids: { type: 'array', items: { type: 'integer' },
        description: '仅 list：1 至 20 个本项目的真实分集 ID，不是显示集号；不混传分页。仅 complete=true 表示本次逐集清单核全。' },
      task_id: ARGS.task_id, script_id: ARGS.script_id,
      model_id: config.mediaKitPostprocess === true ? { ...ARGS.model_id,
        description: 'erase_subtitle 普通自动擦除可省略。区域擦除、要求免费或传入人工估价时，填写实时目录精确 modelId。' }
        : ARGS.model_id, task_name: ARGS.task_name,
      platform_id: { type: 'string', description: '去字幕可选：task_type=10 目录的精确 platformId。' },
      ...(config.mediaKitPostprocess === true ? { erase_provider: { type: 'string' as const, enum: ['muse_gateway'],
        description: '明确选择 Muse 网关火山去字幕，省略剧变模型、区域与估价。' } } : {}),
      erase_mode: { type: 'string', enum: ['automatic', 'region'], description: '新列出的去字幕模型须显式选自动或区域擦除；已知模型省略时沿用原路由。' },
      only_if_verified_free: { type: 'boolean', description: '仅用于去字幕。为 true 时禁止估算，提交前必须核实本次实时目录精确匹配已知免费路线；无证明时不发送，即使项目仍有预算。' },
      episode: ARGS.episode, package_number: ARGS.package_number,
      video_width: ARGS.video_width, video_height: ARGS.video_height, subtitle_box: ARGS.subtitle_box,
      storyboards: { type: 'array', description: 'create_batch 顶层必填 script_id 和 storyboards。仅已有视频卡不足或用户明确要求新增时使用。先检查全部提示词和 body，再整批传入。每项独立固定 idempotency_key，body 与 body_path 二选一。文件用核实的绝对路径。逐项核对 scriptId 与顶层一致、episodeId 对应目标集，其他字段见 body。默认最多 1000 项，并发 4 项提交，无需等待逐项完成。',
        items: { type: 'object', additionalProperties: false, properties: {
          idempotency_key: { type: 'string', required: true, description: '本项固定重放键；不得重复。' },
          body: ARGS.body, body_path: ARGS.body_path,
        } } },
      body: ARGS.body, body_path: ARGS.body_path,
      idempotency_key: { ...ARGS.idempotency_key,
        description: config.requireVideoIntent
          ? 'generate 无预览可省略。写入须同请求同键，不同请求勿复用。check_video_scope 和提交沿用 submission_ref.idempotency_key，批量逐项提供。结果不明用原键 reconcile_video。'
          : `generate 不带预览时可省略；提交须原样使用预览返回的 idempotencyKey（指纹），旧操作对账使用原 key。${WRITE_NOTE}` },
      prompt: { type: 'string', description: 'audio_preview 修改时提供完整提示词；只核对原卡声线时省略或照原样传入。'
        + '保留原图片标记及顺序；音频标签不能为空，同一 key 的重复标签须一致，首次出现顺序与 audio_references 一致。' },
      audio_references: { type: 'array', description: 'audio_preview 必填：最终完整、有序的音频引用列表；每项须有非空 fileName 或 materialName；[] 明确移除全部声音引用，保留原图片。', items: {
        type: 'object', additionalProperties: false, properties: {
          materialType: { type: 'string', enum: ['audio'], required: true },
          materialKey: { type: 'string', required: true }, materialUrl: { type: 'string', required: true },
          fileName: { type: 'string', description: '音频保存与回读使用的名称；缺失或空白时从非空 materialName 补齐。' },
          materialName: { type: 'string', description: '可选显示名；保留在模型配置中，音频关系表使用 fileName。' },
          sortOrder: { type: 'integer', required: true, description: '从 1 开始的音频组内连续顺序。' },
          audioDuration: { type: 'number', description: '实测秒数，大于0且不超过15；未知时省略，不按文件名猜测。' },
          audio_asset_id: { type: 'integer', description: '已登记的真实音频资产 ID；工具复验同项目、类别4与URL，字段不伪造图片父资产 ID。' },
          character_id: { type: 'string', description: '可选本地稳定角色 ID；提供后须与当前项目该角色声线的资产 ID、URL 精确一致，不发送给视频提供方。' },
          voice_period_id: { type: 'string', description: '同角色的明确时期，须同时提供 character_id。'
            + '原卡已绑定且只核对原声时可省略：工具从两列现有引用和正式样本回读唯一时期，不会返回应用键。不能按名字猜，不让用户手填内部 ID。' },
        },
      } },
      expected_fingerprint: { type: 'string', description: 'audio_apply 必填：已检查的 audio_preview fingerprint；idempotency_key 必须相同。' },
      compact_preview: { type: 'boolean', description: '改卡预览默认完整；长提示词可选去重，见同卡 after.prompt。' },
      changes: { type: 'object', additionalProperties: false, description: 'edit_preview 必填：仅修改提供的字段，其余原样保留；duration 是所选模型实际请求的整数秒。', properties: {
        prompt: { type: 'string', description: '新的完整包提示词；已有素材按所在镜头内联引用，不以顶部素材清单代替；素材标记或首次出现顺序改变后须重新选源。' },
        duration: { type: 'integer', description: '正整数秒；SD2.0 为4–15秒，SD2.5 为4–30秒，其他目录模型按各自能力与镜头内容确定。' },
        modelId: { type: 'string' }, platformId: { type: 'string' }, ratio: { type: 'string' }, resolution: { type: 'string' },
        genType: { type: 'integer' }, genNum: { type: 'integer' }, name: { type: 'string' },
        episode_id: { type: 'integer', description: '项目内的远端分集 ID；先读 episodes，不是集号。' },
        sort_order: { type: 'integer' },
      } },
      edits: { type: 'array', description: 'edit_batch_preview 必填：全部改动检查后一次传入；每项 storyboard_id 与 changes，分镜 ID 不重复。',
        items: { type: 'object', additionalProperties: false, properties: {
          storyboard_id: { type: 'integer', required: true }, changes: { type: 'object', required: true, additionalProperties: true },
        } } },
      storyboard_ids: { type: 'array', items: { type: 'integer' }, description: 'delete_preview 必填：精确远端分镜 ID，不能重复；只能是用户授权清理的范围。' },
      checked_storyboard_ids: { type: 'array', items: { type: 'integer' }, description: 'delete_apply 必填：逐张核对 preview 内容后的完整目标 ID 列表；idempotency_key 使用 fingerprint。' },
      delete_reason: { type: 'string', description: 'delete_preview 必填：具体删除原因，如这些 ID 是已被正式包替代的测试卡。' },
      authorization_basis: { type: 'string', description: 'delete_preview 必填：用户对本次精确范围的删除授权；不明确时 ask_user。' },
      include_generated_media: { type: 'boolean', description: 'delete_preview 可选，默认 false；只有用户明确授权删除关联生成媒体时为 true，运行中的任务仍不能删除。' },
      selections: ARGS.selections,
      continuity_storyboard_id: { type: 'number',
        description: 'select_assets 可选。剧本明确延续同一场或同一通话时，传同项目已核造型的前卡 ID（可跨集），沿用该角色原选资产。独立场景按本镜要求选；明确换装时在素材标记写完整造型名。' },
      project_dir: { ...ARGS.project_dir,
        description: 'audio_preview / audio_apply 必填；prepare_video / generate 准备阶段必填、submit_video 可选：项目目录须含 project_config.json，且 jubian_script_id 必须等于实时 scriptId。' },
      preview_path: { ...ARGS.preview_path,
        description: 'audio_apply 必填：audio_preview 返回的 preview_path；submit_video / generate 提交阶段使用 prepare_video 返回的路径。原样传入，不猜测或手写文件名；新 generate 不带此项时仅准备预览。' },
      video_previews: ARGS.video_previews,
      ...(config.requireVideoIntent ? { actions: videoActionArgument } : {}),
      ...VIDEO_ESTIMATE_ARGS,
    },
    output: storyboardOutput(generationBindings),
    execute: async (args, exec) => {
      const scopedInventory = args.episode_ids !== undefined
      if (scopedInventory && args.method !== 'list') {
        throw new JubianError('INVALID_ARGUMENT', 'episode_ids 仅用于 list。')
      }
      const dispatchInput = async (original: MethodArgs & Record<string, unknown>): Promise<Record<string, unknown>> => {
        const warnings = new Set<string>()
        const historyReadOnly = client.isHistoryReadOnly()
        const agent = exec.agent
        const method = original.method === 'generate' ? await resolveGenerateMethod(ledger, original) : original.method
        const ordinary = !unattendedMode(ctx)
        const submitting = method === 'submit_video' || method === 'submit_video_batch'
        const intent = operatorIntent()
        const snapshot = agent && intent?.stateOf(agent.session)
        let projected = original.actions && snapshot ? actionState(snapshot) : snapshot
        const evidence = projected?.evidence?.source === projected?.messageId ? projected?.evidence : undefined
        const activeInstruction = () => !!agent && !!projected?.messageId && !pendingOperator(agent)
          && intent?.stateOf(agent.session).messageId === projected.messageId
        const ensureCurrent = () => {
          if (!activeInstruction()) throw new JubianError('INVALID_ARGUMENT', '操作核对期间用户指令已更新，先处理新消息。')
        }
        const recoveryEvidence = () => {
          ensureCurrent()
          return { state: projected, evidence }
        }
        const ordinaryChild = ordinary && (submitting || method === 'erase_subtitle' || method === 'check_video_scope')
          && agent?.session.header.origin === 'subagent'
        if (ordinaryChild && method === 'erase_subtitle' && original.only_if_verified_free !== true) {
          throw new JubianError('INVALID_ARGUMENT', childPaymentRefusal)
        }
        const returnOnly = ordinaryChild && submitting
        let previewOwner: GenerationWorkspaceIdentity | undefined
        if (ordinary && submitting && !ordinaryChild && config.generationWatch && !historyReadOnly) {
          if (!agent) throw new JubianError('INVALID_ARGUMENT', ownerUnavailable.reason)
          const authority = ctx.get('generationWorkspaceAuthority')
          if (authority && agent.session.requestHeader()) {
            previewOwner = await authority.capture(agent.session.id, exec.signal)
            if (!previewOwner) {
              return { status: workspaceRequired.status, put_sent: false, can_submit_here: false, next: workspaceRequired.reason }
            }
          }
        }
        let previewDirectory: string | undefined
        const assertPreviewMembership = (binding: GenerationSessionBinding) => {
          if (previewOwner && (binding.authorityId !== previewOwner.authorityId || binding.workspaceId !== previewOwner.workspaceId
            || binding.membershipEpoch !== previewOwner.membershipEpoch || binding.sessionId !== previewOwner.sessionId
            || (previewDirectory !== undefined && binding.workingDirectory !== previewDirectory))) {
            throw new Error('Video preview workspace membership changed before submission')
          }
        }
        let input = historyReadOnly || method === 'legacy_replay' ? original : await resolveVideoSubmitPaths(original, async () => {
          const authority = ctx.get('generationWorkspaceAuthority')
          if (!authority) {
            if (config.generationWatch || !agent || agent.session.header.origin === 'subagent') return undefined
            const directory = ctx.get('workingDirectory')?.get(agent.session) ?? agent.session.header.cwd
            return directory ? { sessionDirectory: directory } : undefined
          }
          if (agent) {
            if (!previewOwner) previewOwner = await authority.capture(agent.session.id, exec.signal)
            if (previewOwner) {
              previewDirectory = ctx.get('workingDirectory')?.get(agent.session) ?? previewOwner.workspacePath
              return { workspacePath: previewOwner.workspacePath, workingDirectory: previewDirectory }
            }
          }
          if (config.generationWatch && agent?.session.header.origin === 'subagent' && unattendedMode(ctx)) {
            const controller = ctx.get('sessionController')
            const parentId = controller && registeredVideoParent(ctx, agent, await controller.resolveAgent(agent.id))
            const parent = parentId && await controller.resolveAgent(parentId)
            const binding = parent && 'agent' in parent && await captureGenerationBinding(ctx, parent.agent, exec.signal)
            if (binding && ctx.get('workingDirectory')?.get(agent.session) === binding.workingDirectory
              && await containsGenerationPath(binding.workspacePath, binding.workingDirectory)) {
              previewOwner = binding
              return binding.workingDirectory
            }
          }
          throw new Error('Relative video previews require a Session with its original owned workspace')
        })
        let actionPlan: CheckedPlan | undefined
        const checkedContext = original.actions === undefined ? undefined : await orderContext.read()
        let staleProposal: VideoActionRecheck | undefined
        const inProject = (target: VideoPaymentTarget) => {
          if ((submitting || method === 'check_video_scope') && input.script_id !== undefined && input.script_id !== target.scriptId) {
            throw new JubianError('INVALID_ARGUMENT', '顶层 script_id 与原预览不符。先按原键查单，核对原委托、项目和清单。'
              + '仅工具参数填错时由 Agent 纠正，保留原预览、原键和报价重新免费核对，无需用户重填或再确认。')
          }
          return target
        }
        const readProjectTitle = projectTitleReader(exec.signal)
        const board = projected?.board?.mode === 'execute' && projected.board.source === projected.messageId
          && !projected.interrupted && !projected.grant && !ordinaryChild ? projected.board : undefined
        const object = (snapshot?.conditions?.include && (board || snapshot.boundary) || snapshot?.boundary?.exclusion)
          && ordinary && !ordinaryChild
          && !historyReadOnly && agent && agent.session.header.origin !== 'subagent' && activeInstruction()
          ? await originalObject(client, ledger.root, agent.id, snapshot, { ...videoSources, concurrency: videoBatch.concurrency },
            exec.signal, submitting ? 'submit' : method === 'check_video_scope' ? 'check' : 'prepare') : undefined
        const withObjectFacts = (recovery: ReturnType<typeof videoScopeRecovery>) => {
          if (!object || recovery.reason !== 'object_filter_unverified' || !activeInstruction()) return recovery
          const next = object.facts.status === 'retry_read'
            ? '原集版本已留存。只读步骤未完成，恢复后按原提案、原预览和原键免费重试 check_video_scope，不提交、不改卡。'
            : object.facts.status === 'changed' || object.facts.status === 'no_original'
              ? '无法核实同版完整原集。保留原预览、原键并查原单和原始清单，不用当前卡替换原卡，不要求重发委托。'
              : recovery.next + ' 对照原卡 get 的场景、角色、原描述与 jubian_asset.materials 的采用版本。'
                + '仅纠正提案时按原卡原键重新免费核对；不得改卡补证或把素材绑定当作实际入镜、发声证明。'
          return { ...recovery, object_evidence: object.facts, next }
        }
        const boundaryMissing = projected?.boundary && projected.boundary.source === projected.messageId && projected.boundary.missing
        const missingOnly = board?.terms.missing || boundaryMissing
        const inventoryInput = board?.inventoryInput && !boundaryMissing
        const proposedAction = original.actions
        const needsFill = method === 'check_video_scope' && proposedAction && typeof proposedAction === 'object'
          && 'operation' in proposedAction && proposedAction.operation === 'generate'
        const narrowNamedInventory = needsFill && !!board && !!projected && !historyReadOnly && activeInstruction()
          && namedSeriesRequiresInventory(projected)
        const reconcileInventory = needsFill && (inventoryInput || narrowNamedInventory
          || board?.skipOccupied && board.terms.missing && !historyReadOnly && activeInstruction())
        if (missingOnly && !ordinaryChild && needsFill && !reconcileInventory) {
          if (!board?.terms.title || !board.terms.project) {
            throw new JubianError('INVALID_ARGUMENT', '本次只补缺。保留原预览、原键和逐卡报价，用 check_video_scope 的 actions.operation=fill_missing 核对真实卡 ID。'
              + '会查原单并只保留缺项，无需用户重说。')
          }
          const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'fill_missing_required' })
          return { put_sent: false, status: 'needs_inventory', required_fields: ['actions.operation'],
            scope_recovery, next: scope_recovery.next }
        }
        if (!proposedAction && (submitting || method === 'check_video_scope') && (board || missingOnly && !ordinaryChild)) {
          const previews = input.video_previews ?? [input]
          const required_fields = ['actions']
          if (previews.some(item => !item.estimated_cost_cny?.trim())) required_fields.push('estimated_cost_cny')
          if (previews.some(item => !item.estimate_basis?.trim())) required_fields.push('estimate_basis')
          const next = (inventoryInput ? '本次按当前分镜清单核对。' : '')
            + '工具调用缺少 actions。Agent 按原制作指令核对项目、实际分镜 ID、包含及排除项，保留原预览、原键和已有逐卡报价。'
            + '按原键只读查单。缺报价时由 Agent 按原卡核实费用，再用 check_video_scope 附 actions 核对选择。'
            + (missingOnly ? '为防重复下单，本次用 actions.operation=fill_missing 只读核对可执行部分，原制作要求照旧。' : '')
            + '已受理、在途或状态不明的分镜只查原单，不重购。无需用户重发制作指令。'
            + NO_ALTERNATE_VIDEO_SUBMISSION
          const result = { put_sent: false, status: 'needs_inventory', required_fields }
          if (submitting && board?.reviewPaths) throw new JubianError('INVALID_ARGUMENT', next)
          if (method !== 'check_video_scope') return { ...result, next }
          const recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'actions_missing' })
          const scope_recovery = recovery.reason === 'actions_missing' ? { ...recovery, unresolved: required_fields, next } : recovery
          const recoverBoard = async () => {
            if (!ordinary || ordinaryChild || historyReadOnly || !agent || !intent || !projected?.human || !projected.cwd
              || !projected.messageId || projected.menuOwner !== agent.id || projected.grantId !== projected.messageId
              || projected.interrupted || projected.pausedBudget || projected.clarify || projected.conditions || projected.scopeNote
              || projected.stoppedOrder || projected.previewApproval || projected.projectRedirect || projected.trialOrigin
              || board?.reviewPaths || board?.choice || board?.priceLink || board?.skipOccupied || !activeInstruction()
              || input.video_previews && (input.preview_path || input.idempotency_key)) return
            const terms = board?.terms ?? projected.boundary
            if (!terms || terms.priorRound || terms.choiceRound || terms.title || terms.batchCeiling || terms.episodeCeiling) return
            const items = input.video_previews ?? [{
              preview_path: need(input.preview_path), idempotency_key: requireKey(input.idempotency_key),
              estimated_cost_cny: input.estimated_cost_cny, estimate_basis: input.estimate_basis }]
            const cards = await readVideoBatchPreviews(items, videoBatch.maxItems, 'dispatch')
            const first = need(cards[0])
            const script = first.preview.scriptId
            if (terms.project && terms.project !== script || projected.projectId !== null && projected.projectId !== script) return
            const record = await readFile(actionPointer(ledger.root, agent.id), 'utf8')
            if (!matchesTaskRecord(record, agent.id, projected)
              || await readFile(contextPath(ledger.root, agent.id, projected.messageId), 'utf8') !== JSON.stringify(String(script))) return
            const targets = cards.map(({ preview_path, preview }, index) =>
              inProject(paymentTarget(preview_path, preview, need(items[index]).preview_path)))
            for (const target of targets) {
              if (!sameVideoProjectDirectory(projected.cwd, target.projectDir) || !target.key || !target.storyboardId
                || !target.episode || projected.excluded.includes(target.episode) || await ledger.find(target.key)
                || !await hasCurrentPreview(ledger.root, agent.id, target)) return
            }
            if (config.generationWatch
              && await ordinarySubmissionRoute(ctx, agent, cards.map(card => card.preview_path), exec.signal)) return
            const rows = await productionRows(client, script, 'storyboard',
              videoSources.pageSize, videoSources.pageLimit, exec.signal)
            const collection = board?.nonpositionalCollection && resolveCollectionMembership(board, script, rows)
            const match = board && (collection ? collectionBoardMatch(board, agent.id, script, collection)
              : await resolveProductionBoard(board, agent.id, script, rows, exec.signal))
            const scope = board ? match?.boundary : projected.boundary
            if (!scope || scope.source !== projected.messageId || match?.receiptCards || match?.otherReviews) return
            const include = cards.map(card => card.preview.storyboardId)
            if (match && (match.completeInput || match.collection || board.inventoryInput)) {
              const inventory = match.inventory.flat()
              if (inventory.length !== include.length || !inventory.every(id => include.includes(id))) {
                return { scope_read: { tool: 'jubian_storyboard', input: { method: 'list', script_id: script } } }
              }
            }
            for (const [index, card] of cards.entries()) {
              const target = need(targets[index])
              const group = match?.inventory.find(ids => ids.includes(card.preview.storyboardId))
              const slice = scope.slices.find(part => part.episode === target.episode)
              if (!slice || match && !group || slice.unit === 'shot'
                || !withinSelection(slice, group ? { ...target, orderedCards: group } : target)
                || scope.modelId && scope.modelId !== target.model?.modelId.toLowerCase()
                || scope.resolution && scope.resolution !== target.model?.resolution.toLowerCase()
                || !rows.some(row => Number(row.id) === target.storyboardId && row.storyboardName === card.preview.payload.storyboardName
                  && Number(row.episodeId) === target.providerEpisodeId)) return
            }
            const video_previews = []
            const missing_estimates = []
            let catalogue: Promise<unknown> | undefined
            for (const [index, card] of cards.entries()) {
              const target = need(targets[index])
              const { preview_path, idempotency_key, estimated_cost_cny, estimate_basis } = need(items[index])
              if (estimatedCostReservation(card)) {
                video_previews.push({ preview_path, idempotency_key, estimated_cost_cny, estimate_basis })
                continue
              }
              const quote = videoEstimate(card.preview, await (catalogue ??= videoCatalogue(client)), target.episode)
              if (!quote) {
                missing_estimates.push(card.preview.storyboardId)
                video_previews.push({ preview_path, idempotency_key })
                continue
              }
              video_previews.push({ preview_path, idempotency_key, estimated_cost_cny: (quote.cents / 100).toFixed(2),
                estimate_basis: `目录标准 ${quote.standardId}/${quote.videoStandardId}，${quote.price}${quote.unit}，${quote.seconds}秒` })
            }
            const actions = { operation: missingOnly || match?.collection ? 'fill_missing' : 'generate', script_id: script, include }
            if (missing_estimates.length) return {
              scope_proposal: { actions, video_previews, missing_estimates, required_fields: ['estimated_cost_cny', 'estimate_basis'] },
              scope_read: { tool: 'jubian_catalog', input: { method: 'models', task_type: 1 }, already_read: true, repeat: false },
            }
            return { scope_recheck: { method: 'check_video_scope', actions, video_previews } }
          }
          const suggestion = recovery.reason === 'actions_missing' && await recoverBoard().catch(() => { exec.signal.throwIfAborted() })
          if (!suggestion || !activeInstruction() || !agent || intent?.stateOf(agent.session) !== projected) {
            return { ...result, scope_recovery, next: scope_recovery.next }
          }
          const guidance = 'scope_recheck' in suggestion
            ? '本次未发单。将 scope_recheck 原样用于 check_video_scope 免费重核一次，按原键查单，不能直接提交。'
            : 'scope_proposal' in suggestion
              ? '本次未发单。已按当前分镜清单核对原卡。目录已查，无法直接估价，不重复查询。按 scope_proposal.missing_estimates 中的卡号对应 actions.include 的顺序，'
                + '仅用同一预览已有的可信逐卡估价及依据补齐 video_previews，再带候选 actions 免费调用 check_video_scope 一次。'
                + '未核实只读，保留原键，不猜价、不让用户填价、不能提交。'
              : '本次未发单。按 scope_read.tool 和 scope_read.input 免费核对缺项。证据不足时保留原键，不猜测或提交。'
          const instruction = guidance + NO_ALTERNATE_VIDEO_SUBMISSION
          return { ...result, ...suggestion, scope_recovery: { ...scope_recovery, next: instruction }, next: instruction }
        }
        if (original.actions !== undefined) {
          if (!agent || !projected?.messageId || !activeInstruction() || historyReadOnly
            || !submitting && method !== 'check_video_scope' || input.video_previews && (input.preview_path || input.idempotency_key)
            || submitting && (method === 'submit_video_batch') !== !!input.video_previews) {
            throw new JubianError('INVALID_ARGUMENT', '请在有效的原任务内核对操作。只提供一组原预览清单或一对原路径与原键。')
          }
          const items = input.video_previews ?? [{ preview_path: need(input.preview_path, 'preview_path'),
            idempotency_key: requireKey(input.idempotency_key), estimated_cost_cny: input.estimated_cost_cny,
            estimate_basis: input.estimate_basis }]
          const cards = await readVideoBatchPreviews(items, videoBatch.maxItems, 'dispatch')
          const origin: [string, string] = [agent.id, projected.messageId]
          const script = cards[0]?.preview.scriptId
          if (board && script && unnumberedNamedSeries(projected) && agent.session.header.origin !== 'subagent') {
            const first = need(cards[0])
            const target = paymentTarget(first.preview_path, first.preview, need(items[0]).preview_path)
            try {
              await assertNamedVideoProject(ledger.root, agent.id, projected, { ...target,
                readProjectTitle: () => readProjectTitle(script) })
              ensureCurrent()
            } catch (error) {
              if (submitting || !(error instanceof NamedVideoProjectUnverified)) throw error
              const scope_feedback = { kind: 'project_unverified', grants_approval: false }
              const rejected = cards.map(item => ({ storyboard_id: item.preview.storyboardId, idempotency_key: item.idempotency_key,
                status: 'not_covered', reason: error.detail, scope_feedback }))
              const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), items: rejected })
              return { items: rejected, put_sent: false, scope_recovery, next: scope_recovery.next }
            }
          }
          const collectionTarget = board?.nonpositionalCollection && agent.session.header.origin !== 'subagent' && cards[0]
            ? paymentTarget(cards[0].preview_path, cards[0].preview) : undefined
          const existingCollection = board && currentInventoryCount(board) !== undefined
          const pinned = !existingCollection && collectionTarget
            ? await taskCollectionMatch(ledger.root, agent.id, projected, collectionTarget, exec.signal) : undefined
          const scoped = object && object.facts.script_id === script ? object : undefined
          const rows = !pinned && (board || scoped?.id) && script && agent.session.header.origin !== 'subagent'
            && (projected.projectId === null || projected.projectId === script) && cards.every(item => item.preview.scriptId === script)
            ? scoped?.inventory ?? await productionRows(client, script, 'storyboard',
              videoSources.pageSize, videoSources.pageLimit, exec.signal)
            : undefined
          const existingMatch = existingCollection && collectionTarget && rows && activeInstruction()
            ? await taskCollectionMatch(ledger.root, agent.id, projected, collectionTarget, exec.signal, rows, !submitting, ledger)
            : undefined
          const ordered = !existingMatch && rows && script && board
            ? await resolveProductionBoard(board, agent.id, script, rows, exec.signal) : undefined
          const match = pinned ?? existingMatch ?? ordered ?? (!existingCollection && collectionTarget && rows && !submitting
            && activeInstruction()
            ? await taskCollectionMatch(ledger.root, agent.id, projected, collectionTarget, exec.signal, rows)
            : undefined)
          const outside = match && (narrowNamedInventory || match.collection) && proposedAction && typeof proposedAction === 'object'
            && 'include' in proposedAction && Array.isArray(proposedAction.include)
            && proposedAction.include.some((id: unknown) => typeof id !== 'number' || !match.inventory.some(group => group.includes(id)))
          if (board && (!match || outside)) {
            const reason = '本次选择与真实项目、卡序、数量或排除项无法一一核对。先查当前清单和原单，保留预览，不要换键或扩大范围。'
            if (submitting) throw new JubianError('INVALID_ARGUMENT', reason)
            if (rows && activeInstruction() && inventoryFactMismatch(board, rows)) {
              const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'inventory_count_unverified' })
              return { items: cards.map(item => ({ storyboard_id: item.preview.storyboardId, idempotency_key: item.idempotency_key,
                status: 'not_covered', reason: '原委托所报卡数与当前完整清单尚不能核对一致。' })),
              put_sent: false, scope_recovery, next: scope_recovery.next }
            }
            const conditions = projected.conditions
            if (!match && rows && activeInstruction() && conditions && (conditions.include || conditions.exclude || conditions.order)) {
              const error = new VideoConditionError(conditions.include || conditions.exclude ? 'object_filter_unverified' : 'sequence_unverified')
              const items = cards.map(item => ({ storyboard_id: item.preview.storyboardId, idempotency_key: item.idempotency_key,
                status: 'not_covered', reason: error.detail, scope_feedback: { kind: error.reason, grants_approval: false } }))
              const scope_recovery = withObjectFacts(videoScopeRecovery({ ...recoveryEvidence(), items }))
              return { items, put_sent: false, scope_recovery, next: scope_recovery.next }
            }
            const collectionScopeUnknown = () => {
              if (match || !rows || !script || !projected?.human || !projected.cwd || projected.interrupted || !activeInstruction()
                || projected.grantId !== board.source || projected.messageId !== board.source
                || board.choice || board.partialEpisode || board.checkQuantity || board.completePrefix || board.numberedInventory
                || board.objects.counts.length || board.terms.priorRound || board.terms.choiceRound
                || board.objects.points.some(point => point.unit !== 'episode' || point.edge || !point.negative && !point.whole)) return false
              const directory = projected.cwd
              const eligible = new Set(board.objects.points.filter(point => !point.negative).flatMap(point => point.values))
              for (const point of board.objects.points) if (point.negative) for (const episode of point.values) eligible.delete(episode)
              for (const episode of projected.excluded) eligible.delete(episode)
              try {
                const { episodes } = unpositionedEpisodes(rows, script)
                if ([...eligible].some(episode => !episodes[episode])) return false
                return cards.length > 0 && cards.every(({ preview, preview_path }) => {
                  const target = paymentTarget(preview_path, preview)
                  const group = target.episode && episodes[target.episode]
                  return !!group && target.episode !== null && eligible.has(target.episode)
                    && sameVideoProjectDirectory(directory, target.projectDir)
                    && target.providerEpisodeId === group.episodeId
                    && group.labels[preview.storyboardId] === preview.payload.storyboardName
                })
              } catch { return false }
            }
            if (collectionScopeUnknown()) {
              const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'collection_scope_unverified' })
              const collectionReason = '已核实卡片归属，尚缺可用的非位置制作范围证据。'
              return { items: cards.map(item => ({ storyboard_id: item.preview.storyboardId, idempotency_key: item.idempotency_key,
                status: 'not_covered', reason: collectionReason })), put_sent: false, scope_recovery, next: scope_recovery.next }
            }
            const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'inventory_unverified' })
            return { items: cards.map(item => ({ storyboard_id: item.preview.storyboardId, idempotency_key: item.idempotency_key,
              status: 'not_covered', reason })), put_sent: false, scope_recovery, next: scope_recovery.next }
          }
          const [candidate, extra] = cards
          const reference = rows && candidate && !extra ? scoped?.proof(rows, candidate.preview) : undefined
          const actions = reconcileInventory || match?.collection && needsFill ? { ...proposedAction, operation: 'fill_missing' } : proposedAction
          const inspectProposal = (proposal: unknown) => checkedVideoActions(proposal, cards, origin, submitting,
            selected => occupiedVideoCards(client, ledger, selected, exec.signal, videoBatch.concurrency),
            snapshot?.boundary?.source === origin[1] ? snapshot.boundary : undefined, evidence, match, checkedContext, reference)
          try {
            actionPlan = await inspectProposal(actions)
          } catch (error) {
            if (method !== 'check_video_scope') throw error
            if (error instanceof VideoQuoteMismatch) return { status: 'unavailable', reason: 'quote_unverified',
              put_sent: false, next: error.detail }
            if (error instanceof VideoActionRecheck && activeInstruction() && !ordinaryChild && !board
              && projected.human && !projected.interrupted && !projected.pausedBudget && !projected.clarify) {
              staleProposal = error
              actionPlan = await inspectProposal(error.recheck)
            } else {
              if (!(error instanceof VideoEstimateRequired)) throw error
              const scope_recovery = videoScopeRecovery({ ...recoveryEvidence(), issue: 'quote_missing' })
              if (scope_recovery.reason !== 'quote_missing') throw new JubianError('INVALID_ARGUMENT', scope_recovery.next)
              return { status: 'unavailable', put_sent: false, required_fields: ['estimated_cost_cny', 'estimate_basis'],
                scope_recovery, next: scope_recovery.next }
            }
          }
          if (match || actionPlan.object) {
            projected = actionState(projected, match)
            actionPlan.rows = rows
          }
          if (match || actionPlan.object || projected.grant?.kind === 'prepared' && projected.grant.presented) {
            const expires = boardChecks.get(agent.session)?.get(actionPlan.actions.checked_ref)
            if (submitting && (!expires || expires <= Date.now())) throw new JubianError('INVALID_ARGUMENT',
              '本会话的清单核对已失效。请按原键先查单，免费重新核对 check_video_scope，保留原始报价。')
          }
          if ((missingOnly || match?.collection) && actionPlan.actions.operation !== 'fill_missing') {
            throw new JubianError('INVALID_ARGUMENT', '用户限定只补缺，不能改为普通生成。先按原键查单。')
          }
          if (!actionPlan.selected.length) return { items: [], put_sent: false, status: 'reconcile_required',
            next: '这些卡已有原单或在途记录。只读对账，不能当成缺项重发。' }
          const ceiling = actionBudget(projected, ledger.root, agent.id)
          if (ceiling && !submitting) await checkActionBudget(ledger, ceiling, actionPlan)
          ensureCurrent()
          if (input.video_previews) {
            const selected = new Set(actionPlan.selected.map(item => item.idempotency_key))
            input = { ...input, video_previews: input.video_previews.filter(item => selected.has(item.idempotency_key)) }
          }
        }
        const current = projected
        if (!returnOnly && !historyReadOnly && (config.generationWatch || config.sessionVideoSelection) && input.method === 'submit_video_batch') {
          const recovered = await reconcileMixedVideoBatch(client, ledger, input.video_previews, videoBatch, exec.signal, warnings)
          if (recovered) return { ...recovered, ...warnings.size ? { warnings: [...warnings] } : {} }
        }
        if (!returnOnly && !historyReadOnly && config.sessionVideoSelection && ['prepare_video', 'generate', 'submit_video', 'submit_video_batch'].includes(input.method)) {
          if (!exec.agent) throw new Error('Video generation requires a conversation-owned model selection')
          const service = ctx.get('jubianVideoSelection')
          if (service) await service.reconcile(exec.agent, input, warnings)
          else {
            if (method === 'prepare_video') {
              if (!unattendedMode(ctx)) throw new Error('Video model selection unavailable')
              assertSavedVideoModel(await readSavedVideoModel(client, input.storyboard_id), warnings)
            }
            // Recorded submits take the native read-only path. Only a new reservation invokes assertVideoModel below.
          }
        }
        let confirmed: ConfirmedVideoPreviews | undefined
        const questions = ctx.get('userQuestions')
        const chooseProject = current?.grant && agent && !historyReadOnly && agent.session.header.origin !== 'subagent'
          && questions && !unattendedMode(ctx) && !ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })
          ? async (labels: string[]) => {
            const answer = await questions.ask({ agent, signal: exec.signal, questions: [{ id: 'jubian-production-project',
              question: '请确认本次付费生成的项目，将关联此工作区，仅按原指令的集数或分镜提交。不确定时仅保留预览。',
              options: ['仅保留预览', ...labels].map(label => ({ label })) }] })
            return answer.answers[0]?.selected.length === 1 ? answer.answers[0].selected[0] : undefined
          } : undefined
        const shot = typeof current?.clarify === 'object' && current.clarify.shot
        const estimatesByProject = new Map<number, Promise<number | undefined>>()
        const previewEstimate = async (scriptId: number, item: Parameters<typeof estimatedCostReservation>[0]) => {
          const quoted = estimatedCostReservation(item)
          if (quoted) return budgetCents(quoted.amount)
          const estimate = estimatesByProject.get(scriptId) ?? checkBudget({ ledger, scriptId, method: 'storyboard_native_submit' })
            .then(result => result.status === 'authorized' && result.chargedUnit === 'CNY'
              ? budgetCents(need(result.chargedAmount, 'estimated_cost_cny')) : undefined)
          estimatesByProject.set(scriptId, estimate)
          return await estimate
        }
        const propose = current?.clarify && (!current.grant || shot) && agent && !historyReadOnly
          && agent.session.header.origin !== 'subagent' && proposedVideoTurns.get(agent.session) !== current.messageId
          && !!ctx.get('userQuestions') && !ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })
        const checkedTargets = new Map<string, VideoPaymentTarget>()
        const missingActionTargets = new Map<string, VideoPaymentTarget>()
        const projectCeilings = new Map<number, number>()
        const relayOwner = () => {
          if (!ordinaryChild || !intent || !current || current.grant || current.clarify || current.interrupted) return
          const assignment = assignments.get(agent.session)
          if (!assignment?.neutral || assignment.task !== current.messageId || pendingOperator(agent)) return
          const { owner, instruction } = assignment
          if (ctx.get('agents')?.get(owner.id) === owner && owner.id === agent.session.header.parentSession
            && intent.stateOf(owner.session).messageId === instruction && !pendingOperator(owner)) return owner
        }
        let ownedPreparedDirectory: string | undefined
        const inspectScopes = async (items: NonNullable<MethodArgs['video_previews']>, preparing = false) => {
          const frozen = await readVideoBatchPreviews(items, videoBatch.maxItems, returnOnly ? 'dispatch' : undefined)
          const inspectOwner = ordinary && (config.generationWatch || ordinaryChild)
          const route = !agent || !inspectOwner ? undefined : !generationWatch || historyReadOnly ? ownerUnavailable
            : await ordinarySubmissionRoute(ctx, agent, frozen.map(pack => pack.preview_path), exec.signal)
          const relay = route?.status === 'handoff_required' ? relayOwner() : undefined
          const parent = relay && intent?.stateOf(relay.session)
          let inspection = actionPlan
          if (relay && parent?.board?.mode === 'execute' && parent.messageId === parent.board.source
            && !parent.interrupted && !parent.grant && actionPlan) {
            const { operation, script_id, include } = actionPlan.actions
            const sameProject = parent.projectId === null || parent.projectId === script_id
            const rows = sameProject && (!parent.board.terms.missing || operation === 'fill_missing')
              ? await productionRows(client, script_id, 'storyboard', videoSources.pageSize, videoSources.pageLimit, exec.signal)
              : undefined
            const match = rows && await resolveProductionBoard(parent.board, relay.id, script_id, rows, exec.signal)
            if (match && relay === relayOwner()) {
              inspection = await checkedVideoActions({ operation, script_id, include }, actionPlan.selected,
                [relay.id, parent.messageId], false,
                selected => occupiedVideoCards(client, ledger, selected, exec.signal, videoBatch.concurrency), undefined, undefined, match)
              inspection.rows = rows
              const ceiling = actionBudget(actionState(parent, match), ledger.root, relay.id)
              if (ceiling) await checkActionBudget(ledger, ceiling, inspection)
            }
          }
          const resolve = resolveTargets(relay ?? agent, exec.signal, inspection, readProjectTitle)
          let catalogue: Promise<unknown> | undefined
          return await Promise.all(frozen.map(async (pack, index) => {
            let target = inProject(paymentTarget(pack.preview_path, pack.preview, need(items[index], 'video_previews').preview_path))
            if (preparing && !route) ownedPreparedDirectory = target.projectDir
            const identity = { idempotency_key: pack.idempotency_key, script_id: target.scriptId,
              storyboard_id: pack.preview.storyboardId, episode: target.episode,
              ...(agent && evidence?.prior_round && input.method === 'check_video_scope'
                ? { prior_receipt: await hasCurrentPreview(ledger.root, agent.id, target, evidence.prior_round) } : {}),
              ...(inspectOwner ? { can_submit_here: false } : {}),
              ...(shot ? { shot_scope: { requested: shot, pack: target.pack, preview_markers: target.shotMarkers ?? [] } } : {}) }
            if (!intent || !agent) return { ...identity, status: 'unavailable',
              reason: '当前宿主或调用方没有可核对的会话制作授权。' }
            try {
              target = await resolve(target)
              const ceiling = await assertPaidVideoIntent(ctx, intent, relay ?? agent, target, ledger.root, undefined, false, exec.signal,
                undefined, cents => projectCeilings.set(target.scriptId, Math.min(cents, projectCeilings.get(target.scriptId) ?? cents)))
              if (input.method === 'check_video_scope' && !route && !historyReadOnly && !inspection?.checkQuote) {
                const change = await increasedVideoEstimate(ledger.root, pack.idempotency_key, pack.estimated_cost_cny, async () => {
                  if (await ledger.find(pack.idempotency_key)) return null
                  return videoEstimate(pack.preview, await (catalogue ??= videoCatalogue(client)), target.episode)
                })
                if (change) return { ...identity, status: 'unavailable', ...change }
              }
              checkedTargets.set(pack.idempotency_key, target)
              if (route?.status === 'handoff_required') {
                if (relay && relay !== relayOwner()) return { ...identity, ...ownerUnavailable, scope_status: 'not_covered' }
                const filename = `storyboard-${pack.preview.storyboardId}-${pack.idempotency_key.slice(0, 12)}.storyboard-native.prepared.json`
                if (pack.preview_path !== join(target.projectDir, 'video_tasks', filename)) {
                  return { ...identity, ...ownerUnavailable, scope_status: 'covered' }
                }
                return { ...identity, ...route, scope_status: 'covered', preview_path: pack.preview_path }
              }
              if (route) return { ...identity, ...route, scope_status: 'covered' }
              return { ...identity, status: 'covered', ...(inspectOwner ? { can_submit_here: true } : {}),
                ...(ceiling === undefined ? {} : { requested_episode_video_ceiling_cny: (ceiling / 100).toFixed(2) }) }
            } catch (failure) {
              const error = requireJubianFailure(failure)
              if (preparing && error instanceof VideoActionsRequired && !route) missingActionTargets.set(pack.idempotency_key, target)
              if (error instanceof VideoActionsRequired && input.method === 'check_video_scope' && original.actions === undefined
                && !ordinaryChild && !historyReadOnly) {
                if (route?.status === 'workspace_required') return { ...identity, status: 'not_covered', reason: route.reason,
                  scope_feedback: { kind: 'project_unverified', grants_approval: false } }
                if (!route) missingActionTargets.set(pack.idempotency_key, target)
              }
              if (error.code === 'BUDGET_EXCEEDED') {
                return { ...identity, status: 'unavailable', reason: error.detail }
              }
              if (error.code === 'INVALID_ARGUMENT') {
                if (error instanceof ActionRecordError || error instanceof VideoConditionError) {
                  return { ...identity, status: 'not_covered', reason: error.detail,
                    scope_feedback: { kind: error.reason, grants_approval: false } }
                }
                if (error instanceof VideoProjectRedirectMismatch || error instanceof NamedVideoProjectUnverified) {
                  return { ...identity, status: 'not_covered', reason: error.detail,
                    scope_feedback: { kind: 'project_unverified', grants_approval: false } }
                }
                if (error.detail === voiceInputRequired) {
                  return { ...identity, status: 'unavailable', scope_status: 'covered', reason: voiceInputRequired }
                }
                if (error.detail === previewPresentationRequired) {
                  return { ...identity, status: 'not_covered', reason: error.detail,
                    scope_feedback: { kind: 'preview_presentation_unverified', grants_approval: false } }
                }
                if (route && (propose || chooseProject && error instanceof ProjectSelectionRequired)) {
                  return { ...identity, ...route, scope_status: 'not_covered' }
                }
                if (chooseProject && error instanceof ProjectSelectionRequired) {
                  return { ...identity, status: 'needs_confirmation', confirmation_kind: 'project' as const, reason: error.detail }
                }
                if (propose && shot) {
                  if (canOfferPreview(current, target)) return { ...identity, status: 'needs_confirmation',
                    confirmation_kind: 'paid_previews' as const,
                    reason: '已核实当前卡含指定镜头，但提交会生成整张卡。先按原键查单，无单才用该预览进行一次整卡确认。' }
                  return { ...identity, status: 'not_covered',
                    reason: `${error.detail} 先按原键查单，回读本集卡片与镜头结构。按 shot_scope 核对，不能把镜号当成包号。`
                      + '只对匹配的当前卡免费核对预览；仍不唯一时仅澄清对应卡，不要要求用户照抄指令。' }
                }
                if (propose && typeof current.clarify === 'object' && (current.clarify.pack || current.clarify.filtered?.manifest)
                  && canOfferPreview(current, target)) {
                  return { ...identity, status: 'needs_confirmation', confirmation_kind: 'paid_previews' as const, reason: error.detail }
                }
                if (propose && !current.clarifyCount && canOfferPreview(current, target)) {
                  if (typeof current.clarify === 'object' && current.clarify.filtered) {
                    return { ...identity, status: 'needs_confirmation',
                      confirmation_kind: 'paid_previews' as const,
                      reason: '已识别按条件筛选的生成请求，尚未付费。先核对原任务、同名卡版本和素材，收齐用户指定各集的候选原预览，附每卡预估费用和依据，用 submit_video_batch 一次展示整批清单。不要拆批试投或改为整集授权。' }
                  }
                  return { ...identity, status: 'needs_confirmation',
                    confirmation_kind: 'paid_previews' as const,
                    reason: '本地尚缺原生清单确认。只有确实要求生成时，才用 submit_video_batch 一次展示已核实的原预览与报价；拒绝或未答复即停止。' }
                }
                const pendingEpisode = evidence?.pending_episode
                const continuation = current && !ordinaryChild && !relay && activeInstruction() && pendingEpisode
                  && evidence.source === current.messageId && pendingEpisode === target.episode
                  && (!current.projectId || current.projectId === target.scriptId)
                  && current.cwd && sameVideoProjectDirectory(current.cwd, target.projectDir)
                  ? { kind: 'continuation_needs_reconciliation', episode: pendingEpisode, grants_approval: false,
                    next: '保留该集的当前卡片与原预览，先按原键查原单。核对最新模型、分辨率和完整清单。'
                      + '已有单继续查结果，只有确需新付费且现有授权不足时，才汇总受影响卡片确认一次。' } : undefined
                const feedback = continuation ?? compoundRepairScopeFeedback(ctx, intent, agent, target)
                return { ...identity, status: 'not_covered', reason: error.detail,
                  ...(feedback === undefined ? {} : { scope_feedback: feedback }) }
              }
              return { ...identity, status: 'unavailable', reason: '读取本地制作授权证据失败。请保留原预览并重查。' }
            }
          }))
        }
        const selection = async (items: NonNullable<MethodArgs['video_previews']>) => {
          const grant = current?.grant
          if (!agent || !intent || !current || current.clarify && !shot || grant?.kind !== 'episodes'
            || !grant.pack || grant.first !== grant.last || items.length < 2) return
          const requested = typeof grant.pack === 'number' ? [grant.pack] : grant.pack.only
          if (!requested) return
          const frozen = await readVideoBatchPreviews(items, videoBatch.maxItems, 'dispatch')
          const targets = frozen.map((pack, index) => inProject(paymentTarget(pack.preview_path, pack.preview,
            need(items[index], 'video_previews').preview_path)))
          if (targets.some(target => target.episode !== grant.first)) return
          const resolve = resolveTargets(agent, exec.signal, actionPlan)
          const inventory = grant.ordinal ? (await resolve(need(targets[0], 'scope'))).orderedCards : undefined
          const keys = new Set<string>()
          for (const unit of requested) {
            const matches = targets.filter(target => inventory ? inventory[unit - 1] === target.storyboardId
              : shot ? target.shotMarkers?.includes(unit) && (target.shotLabel ?? target.pack) === unit : target.pack === unit)
            const target = matches[0]
            if (matches.length !== 1 || !target?.key) {
              throw new JubianError('INVALID_ARGUMENT', '指定的包缺失或有多个候选版本，请回读采用卡和原订单，保留预览。')
            }
            keys.add(target.key)
            const verified = await resolve(target)
            if (!shot || !canOfferPreview(current, verified)) {
              await assertPaidVideoIntent(ctx, intent, agent, verified, ledger.root, undefined, false, exec.signal)
            }
          }
          if (intent.stateOf(agent.session).messageId !== current.messageId) {
            throw new JubianError('INVALID_ARGUMENT', '用户指令已更新，请重新核对当前范围。')
          }
          return items.filter(item => keys.has(item.idempotency_key))
        }
        const requestedPack = current?.grant?.kind === 'episodes' && current.grant.pack
        if (!historyReadOnly && requestedPack && typeof requestedPack === 'object' && requestedPack.only
          && (method === 'submit_video' || method === 'submit_video_batch')) {
          const keys = method === 'submit_video' ? [requireKey(input.idempotency_key)]
            : need(input.video_previews, 'video_previews').map(item => item.idempotency_key)
          if (keys.length < requestedPack.only.length && !(await Promise.all(keys.map(key => ledger.find(key)))).every(Boolean)) {
            const partial = method === 'submit_video' ? [{ preview_path: await resolvePreviewPath(input),
              idempotency_key: requireKey(input.idempotency_key) }] : input.video_previews
            const scope = await inspectScopes(need(partial, 'video_previews'))
            if (scope.some(item => item.status !== 'covered')) {
              throw new JubianError('INVALID_ARGUMENT', '用户的选择没有覆盖该分包。先核对指定卡、项目和原订单，不要试投排除项。')
            }
            throw new JubianError('INVALID_ARGUMENT', '只可按用户指定的离散分包整批预留。请先查原单，补齐原预览后整批提交，不要拆单。')
          }
        }
        if (!historyReadOnly && input.method === 'submit_video_batch' && input.video_previews) {
          const chosen = actionPlan && shot ? undefined : await selection(input.video_previews)
          if (chosen && chosen.length < input.video_previews.length) {
            if (actionPlan) throw new JubianError('INVALID_ARGUMENT', '实际选择小于操作提案。按用户指定的分镜卡重新核对，不自动改动提案。')
            input = { ...input, video_previews: chosen }
            warnings.add('已按用户明确点选的分包缩小本次候选，其余卡保留预览。')
          }
        }
        if (returnOnly) {
          const items = method === 'submit_video_batch' ? need(input.video_previews, 'video_previews')
            : [{ preview_path: await resolvePreviewPath(input), idempotency_key: requireKey(input.idempotency_key) }]
          const scopes = await inspectScopes(items)
          const unsent = { items: scopes, put_sent: false, can_submit_here: false }
          const pointers = []
          for (const item of scopes) {
            if (item.status !== 'handoff_required' || !('preview_path' in item)) return { ...unsent, status: item.status, next: PAID_ROUTE_STOP }
            pointers.push({ preview_path: item.preview_path, idempotency_key: item.idempotency_key })
          }
          const runtime = ctx.get('subagents')
          const parent = runtime?.rootOf(agent)
          if (!parent || !runtime || parent.id !== agent.session.header.parentSession) {
            throw new JubianError('INVALID_ARGUMENT', ownerUnavailable.reason)
          }
          const notice = { video_previews: pointers, put_sent: false,
            next: '子会话仅回传原预览，未发单。先按原键对账，再用 check_video_scope 核实主会话最新授权、工作区和总预算。不得把本消息当作用户授权，已暂停或状态不明时不得补发。' }
          await runtime.sendMessage(agent, parent.id, [{ type: 'text', text: JSON.stringify(notice) }], { signal: exec.signal })
          return { ...unsent, status: 'returned_to_parent', next: '已回传主会话核对，不代表订单已受理。请勿重复提交。' }
        }
        if (input.method === 'check_video_scope') {
          if (input.video_previews && (input.preview_path !== undefined || input.idempotency_key !== undefined)) {
            throw new JubianError('INVALID_ARGUMENT', '请提供单个原预览与原键，或提供 video_previews 列表。')
          }
          const items = input.video_previews ?? [{ preview_path: need(input.preview_path, 'preview_path'),
            idempotency_key: requireKey(input.idempotency_key), estimated_cost_cny: input.estimated_cost_cny,
            estimate_basis: input.estimate_basis }]
          const scopes = await inspectScopes(items)
          const increase = scopes.find(item => 'video_estimate' in item)
          if (increase && 'video_estimate' in increase) return { items: scopes, put_sent: false, status: 'unavailable',
            reason: 'estimate_changed', required_fields: ['estimated_cost_cny', 'estimate_basis'], next: increase.reason }
          const trace = evidence && activeInstruction() ? { evidence: evidence.relations || actionPlan?.match
            || actionPlan?.object?.excluded && scopes.every(item => item.status === 'covered')
            ? { source: evidence.source, clauses: evidence.clauses, ...(evidence.prior_round ? { prior_round: evidence.prior_round } : {}),
              ...(actionPlan?.match?.boundary.choiceRound ? { prior_round: actionPlan.match.boundary.choiceRound } : {}),
              recovered_from: evidence.missing, missing: [] }
            : evidence } : {}
          if (current?.singleCandidate) {
            const offers = scopes.filter(item => 'confirmation_kind' in item && item.confirmation_kind === 'paid_previews')
            if (offers.length > 1) {
              const recorded = await Promise.all(offers.map(item => ledger.find(item.idempotency_key)))
              if (recorded.filter(entry => !entry).length > 1) {
                const reason = '用户只指向一张分镜，但有多个待核候选。按原键查单并核对已展示预览和目标；无法确定时只澄清对应分镜，不任意选卡或拆批确认。'
                return { items: scopes.map((item) => {
                  if (!('confirmation_kind' in item) || item.confirmation_kind !== 'paid_previews') return item
                  const { confirmation_kind: _confirmationKind, ...identity } = item
                  return { ...identity, status: 'not_covered', reason }
                }), put_sent: false, ...trace, next: reason + NO_ALTERNATE_VIDEO_SUBMISSION }
              }
            }
          }
          const covered = scopes.filter(item => item.status === 'covered')
          const recovery = (issue?: Parameters<typeof videoScopeRecovery>[0]['issue']) => {
            const live = activeInstruction()
            const scope_recovery = withObjectFacts(videoScopeRecovery({ state: live ? current : undefined,
              evidence: live ? trace.evidence : undefined, items: scopes, issue,
              confirmationOffered: !!agent && live && proposedVideoTurns.get(agent.session) === current?.messageId }))
            return { scope_recovery, next: scope_recovery.next }
          }
          const diagnoseActions = async () => {
            if (!agent || !current || !activeInstruction() || missingActionTargets.size !== items.length
              || scopes.some(item => item.status !== 'not_covered' || 'scope_feedback' in item || item.prior_receipt === false)) return
            const first = need(missingActionTargets.get(need(items[0]).idempotency_key))
            const context = await missingActionContext(ledger.root, agent.id, current, first)
            if (!context) return
            const { scope, limit } = context
            const prices: (number | undefined)[] = []
            const include: number[] = []
            const exclude: number[] = []
            for (const item of items) {
              const target = need(missingActionTargets.get(item.idempotency_key))
              if (!target.providerEpisodeId || target.episode === null) return
              const row = scope.slices.find(part => part.episode === target.episode)
              if (!row || current.excluded.includes(target.episode)) continue
              if (row.unit === 'pack' && target.pack === undefined) return
              if (!withinSelection(row, target)) {
                if (row.unit === 'pack' && target.pack && row.exclude.includes(target.pack) && target.storyboardId) {
                  exclude.push(target.storyboardId)
                }
                continue
              }
              if (scope.modelId && scope.modelId !== target.model?.modelId.toLowerCase()
                || scope.resolution && scope.resolution !== target.model?.resolution.toLowerCase()) return 'configuration_unverified' as const
              if (await ledger.find(item.idempotency_key)) return
              if (!await hasCurrentPreview(ledger.root, agent.id, target) || !await currentShotVersion(client, target)) {
                return 'preview_version_unverified' as const
              }
              const priced = item.estimated_cost_cny !== undefined && item.estimate_basis?.trim()
              const price = priced ? estimatedCostReservation(item) : undefined
              prices.push(price ? budgetCents(price.amount) : undefined)
              if (target.storyboardId) include.push(target.storyboardId)
            }
            if (!prices.length || !activeInstruction()) return
            if (prices.some(price => price === undefined)) return 'actions_and_quote_missing' as const
            try { await assertProposalExposure(ledger, first.scriptId, limit, prices) }
            catch (error) {
              if (!(error instanceof JubianError) || error.code !== 'BUDGET_EXCEEDED') throw error
              return 'budget_unverified' as const
            }
            if (!ordinary || current.conditions || current.scopeNote || current.stoppedOrder || current.previewApproval
              || !intent || intent.stateOf(agent.session) !== current
              || !include.length || include.length + exclude.length !== items.length) {
              return 'actions_missing' as const
            }
            return { method: 'check_video_scope', actions: { operation: 'generate', script_id: first.scriptId, include, exclude } } as const
          }
          const diagnosis = await diagnoseActions().catch(() => undefined)
          const actionIssue = typeof diagnosis === 'object' ? 'actions_missing' : diagnosis
          if (actionIssue && activeInstruction()) {
            const report = recovery(actionIssue)
            const reason = report.scope_recovery.reason
            const required = reason === 'actions_missing' || actionIssue === 'actions_and_quote_missing' && reason === 'quote_missing'
            return { items: scopes, put_sent: false, ...trace, ...report,
              ...(reason === 'actions_missing' && typeof diagnosis === 'object' ? { scope_recheck: diagnosis } : {}),
              ...(required ? { required_fields: report.scope_recovery.unresolved } : {}) }
          }
          const grant = current?.grant
          for (const [scriptId, limit] of projectCeilings) {
            const estimates = []
            for (const item of items) {
              if (checkedTargets.get(item.idempotency_key)?.scriptId !== scriptId || await ledger.find(item.idempotency_key)) continue
              estimates.push(await previewEstimate(scriptId, item))
            }
            if (!estimates.length) continue
            try { await assertProposalExposure(ledger, scriptId, limit, estimates) }
            catch (error) {
              const failure = requireJubianFailure(error)
              const missing = estimates.some(estimate => estimate === undefined)
              return { items: scopes.map(item => item.script_id === scriptId && checkedTargets.has(item.idempotency_key)
                ? { ...item, status: 'unavailable', reason: failure.detail, ...('scope_status' in item ? { scope_status: 'not_covered' } : {}) }
                : item), put_sent: false,
              ...(missing ? { required_fields: ['estimated_cost_cny', 'estimate_basis'], ...recovery('quote_missing') } : { next: PAID_ROUTE_STOP }) }
            }
          }
          if (grant?.kind === 'episodes' && (grant.maxCents || grant.currentEpisodeCap) && covered.length) {
            const keys = new Set(covered.map(item => item.idempotency_key))
            const target = need(checkedTargets.get(need(covered[0]).idempotency_key))
            const estimates = []
            for (const item of items) {
              if (!keys.has(item.idempotency_key) || await ledger.find(item.idempotency_key)) continue
              const card = need(checkedTargets.get(item.idempotency_key))
              estimates.push({ card, cents: await previewEstimate(card.scriptId, item) })
            }
            if (estimates.length) {
              try {
                const limit = grant.maxCents ?? Number.MAX_SAFE_INTEGER
                if ((projectCeilings.get(target.scriptId) ?? Infinity) > limit) {
                  await assertProposalExposure(ledger, target.scriptId, limit, estimates.map(item => item.cents))
                }
                if (grant.currentEpisodeCap) {
                  if (current && needsWholeEpisode(current)) assertCompleteEpisode(target, covered.map(item => item.storyboard_id))
                  await checkNativeEpisodeBudget(ledger, target.scriptId, target.projectDir, estimates.map(({ card, cents }) => ({
                    episodeId: need(card.providerEpisodeId), requestedLimit: grant.episodeBudgetCents,
                    amount: (need(cents) / 100).toFixed(2), unit: 'CNY',
                  })), exec.signal)
                }
              } catch (error) {
                const failure = requireJubianFailure(error)
                const missing = estimates.some(item => item.cents === undefined)
                const fallback = missing ? { required_fields: ['estimated_cost_cny', 'estimate_basis'], ...recovery('quote_missing') }
                  : { next: PAID_ROUTE_STOP }
                return { items: scopes.map(item => item.status === 'covered'
                  ? { ...item, status: 'unavailable', reason: failure.detail } : item), put_sent: false, ...fallback }
              }
            }
          }
          if (staleProposal) {
            const card = actionPlan?.selected[0]
            const target = card && checkedTargets.get(card.idempotency_key)
            if (!agent || !card || !target || covered.length !== 1 || !activeInstruction()
              || await ledger.find(card.idempotency_key) || !await hasCurrentPreview(ledger.root, agent.id, target)
              || !await currentShotVersion(client, target)
              || (await occupiedVideoCards(client, ledger, [card], exec.signal, videoBatch.concurrency)).size) throw staleProposal
            ensureCurrent()
            throw new JubianError('INVALID_ARGUMENT', String(staleProposal.detail)
              + ' 本次未通过。仅替换原预检的 actions，原路径、原键、报价和依据不变，只读重查一次，不提交。'
              + '\nscope_recheck=' + JSON.stringify({ method, actions: staleProposal.recheck }))
          }
          if (actionPlan && activeInstruction() && scopes.every(item => item.status === 'covered'
            || item.status === 'needs_confirmation' || item.status === 'handoff_required' && 'scope_status' in item && item.scope_status === 'covered')) {
            await orderContext.assertCurrent(checkedContext)
            ensureCurrent()
            if ((actionPlan.match || actionPlan.object || current?.grant?.kind === 'prepared' && current.grant.presented) && agent) {
              if (covered.length !== scopes.length) return { items: scopes, put_sent: false, ...trace }
              const checks = boardChecks.get(agent.session) ?? new Map<string, number>()
              for (const [ref, expiry] of checks) if (expiry <= Date.now() || checks.size >= 128) checks.delete(ref)
              checks.set(actionPlan.actions.checked_ref, Date.now() + 15 * 60_000)
              boardChecks.set(agent.session, checks)
            }
            return { items: scopes, put_sent: false, ...trace, actions: actionPlan.actions,
              selection: { idempotency_keys: scopes.map(item => item.idempotency_key) },
              ...(scopes.some(item => item.status === 'needs_confirmation') ? recovery()
                : { next: (narrowNamedInventory || actionPlan.match?.collection ? '已按用户限制只读核对原单，回执只包含确认无原单的缺项。' : '')
                  + '只按 selection 内的原键、原预览和原报价继续，带回 actions。子会话仅回传；状态不明先查单。' }) }
          }
          if (grant?.kind === 'episodes' && typeof grant.pack === 'number' && grant.first === grant.last
            && covered.length === 1 && scopes.length > 1 && !scopes.some(item => item.status === 'unavailable')
            && agent && intent?.stateOf(agent.session).messageId === current?.messageId) {
            return { items: scopes, put_sent: false, selection: { episode: grant.first,
              ...(grant.ordinal ? { storyboard_ordinal: grant.pack } : shot ? { shot: grant.pack } : { pack: grant.pack }),
              idempotency_keys: covered.map(item => item.idempotency_key) },
            next: '核对目标卡版本和原单，仅按 selection 内的原键继续，其他卡保留预览。' }
          }
          if (trace.evidence && scopes.some(item => item.status === 'not_covered')) {
            const missing = scopes.some(item => 'scope_feedback' in item && item.scope_feedback.kind === 'object_filter_unverified')
              ? ['object_limit'] : trace.evidence.missing.length ? trace.evidence.missing : ['card_or_receipt']
            return { items: scopes, put_sent: false, evidence: { ...trace.evidence, missing }, ...recovery() }
          }
          return { items: scopes, put_sent: false, ...trace,
            ...(scopes.some(item => item.status === 'not_covered' || item.status === 'unavailable' || item.status === 'needs_confirmation'
              || item.status === 'workspace_required') ? recovery() : {}) }
        }
        if (propose) {
          const method = input.method === 'generate' ? await resolveGenerateMethod(ledger, input) : input.method
          if (method === 'submit_video' || method === 'submit_video_batch') {
            const items = method === 'submit_video_batch' ? input.video_previews :
              [{ preview_path: await resolvePreviewPath(input), idempotency_key: requireKey(input.idempotency_key),
                estimated_cost_cny: input.estimated_cost_cny, estimate_basis: input.estimate_basis }]
            const filter = typeof current.clarify === 'object' && current.clarify.filtered
            const frozen = await readVideoBatchPreviews(items, videoBatch.maxItems, filter
              ? { client, signal: exec.signal, filter, concurrency: videoBatch.concurrency } : 'dispatch')
            const targets = []
            const verify = resolveTargets(agent, exec.signal, actionPlan)
            for (const pack of frozen) {
              if (await ledger.find(pack.idempotency_key)) continue
              const target = await verify(inProject(paymentTarget(pack.preview_path, pack.preview)))
              const cents = await previewEstimate(target.scriptId, pack)
              if (cents !== undefined) target.estimatedCents = cents
              targets.push(target)
            }
            if (intent?.stateOf(agent.session).messageId === current.messageId) {
              confirmed = await confirmImplicitVideoTargets(ctx, intent, agent, targets, exec.signal,
                ledger.root, proposedVideoTurns, ledger)
            }
          }
        }
        if (actionPlan) ensureCurrent()
        const authorize = videoIntentFor(exec.signal, agent, confirmed, chooseProject, actionPlan)
        const assertVideoIntent = authorize && (async (target: VideoPaymentTarget) => {
          if (actionPlan) await orderContext.assertCurrent(checkedContext)
          const limit = await authorize(inProject(target))
          if (actionPlan) {
            await orderContext.assertCurrent(checkedContext)
            ensureCurrent()
          }
          return limit
        })
        if (assertVideoIntent && actionPlan?.checkQuote) Object.assign(assertVideoIntent, { checkQuote: actionPlan.checkQuote })
        if (assertVideoIntent && chooseProject && current?.messageId && questions && agent && intent
          && !missingOnly && actionPlan?.actions.operation !== 'fill_missing') {
          const message = current.messageId
          Object.assign(assertVideoIntent, {
            async reviewRetake(target: VideoPaymentTarget, previous: string[], amount: string) {
              if (retakeTurns.get(agent.session) === message || intent.stateOf(agent.session).messageId !== message) return false
              retakeTurns.set(agent.session, message)
              const label = '仅本次重新生成此卡（计费）'
              const expires = Date.now() + 300_000
              const answer = await questions.ask({ agent, signal: exec.signal, questions: [{ id: 'jubian-review-retake',
                question: '项目 ' + String(target.scriptId) + ' 分镜卡 ' + String(target.storyboardId) + ' 已有成功回片（原任务/结果：'
                  + previous.join('、') + '）。新预览 ' + String(target.key).slice(0, 12) + ' 与原单不同，重新生成预计另付 '
                  + amount + ' 元。确需这次返工吗？',
                options: [{ label: '保留原结果，不重新付费' }, { label }] }] })
              return !exec.signal.aborted && Date.now() < expires && intent.stateOf(agent.session).messageId === message
                && answer.answers[0]?.selected.length === 1 && answer.answers[0].selected[0] === label
            },
          })
        }
        const service = config.sessionVideoSelection ? ctx.get('jubianVideoSelection') : undefined
        const assertVideoModel = !config.sessionVideoSelection || !agent ? undefined : (model: Record<string, unknown>) => {
          if (service) service.assertCurrent(agent, model, warnings)
          else if (unattendedMode(ctx)) assertSavedVideoModel(model, warnings)
          else throw new Error('Video model selection unavailable')
        }
        const selectionVideoModel = args.method === 'select_assets' && agent
          ? service?.selectionFor(agent.session) ?? undefined
          : undefined
        let dispatchSignal = exec.signal
        const creationWorkspaceDir = input.method === 'create' || input.method === 'create_batch'
          ? agent && ctx.get('workingDirectory')?.get(agent.session)
          : undefined
        const dispatch = async (beforeVideoSend?: (key: string) => Promise<void>) => {
          const result = await storyboardMethod(client, ledger, input, {
            naming, videoBatch: projected?.conditions?.order ? { ...videoBatch, concurrency: 1 } : videoBatch,
            storyboardBatch, deletionTaskScan, videoSources, signal: dispatchSignal, creationWorkspaceDir, warnings,
            onVideoPrepared: preparedVideoRecorder(ctx, intent, agent, ledger.root, warnings),
            postprocess: mediaKit(), defaultErasureRouting: config.mediaKitPostprocess === true, readJubianCredential,
            projectInventoryLimits: projectShare, historicalVideoSourceVerification,
            ...(beforeVideoSend === undefined ? {} : { beforeVideoSend }),
            ...(promptRiskReview ? { promptRiskReview } : {}),
            ...(assertVideoModel ? { assertVideoModel } : {}),
            ...(assertVideoIntent ? { assertVideoIntent } : {}),
            ...(selectionVideoModel ? { selectionVideoModel } : {}),
          })
          // Only this Host's successful watch enrollment may issue these identities.
          const { generation_watch_id: _watchId, generation_watch_group_exchange_id: _groupId, ...safe } = result
          if (config.requireVideoIntent && (input.method === 'prepare_video' || result.canonical_method === 'prepare_video')) {
            const pair = typeof safe.preview_path === 'string' && safe.preview_path.trim()
              && typeof safe.idempotencyKey === 'string' && safe.idempotencyKey.trim()
              ? { preview_path: safe.preview_path, idempotency_key: safe.idempotencyKey } : undefined
            const [scope] = pair ? await inspectScopes([pair], true).catch(() => []) : []
            const inspected = scope ?? { status: 'unavailable', reason: '无法核实刚保存的预览，保留原卡，不推断授权。' }
            safe.video_submission_scope = inspected
            const needsActions = pair && (missingActionTargets.has(pair.idempotency_key)
              || object && object.id === safe.storyboardId && scope && 'scope_feedback' in scope
                && scope.scope_feedback.kind === 'object_filter_unverified')
            const currentPreparation = !historyReadOnly && agent?.session.header.origin !== 'subagent'
              && current?.human && activeInstruction() && !current.interrupted && !current.scopeNote && !current.clarify
              && !current.pausedBudget && !current.previewRequest
            const currentReceipt = pair && scope && scope.idempotency_key === pair.idempotency_key
              && scope.storyboard_id === safe.storyboardId && scope.script_id === safe.scriptId && currentPreparation
            const checkable = currentReceipt && (scope.status === 'covered' || scope.status === 'not_covered' && needsActions)
            if (inspected.status === 'not_covered' || inspected.status === 'unavailable') {
              const recovery = withObjectFacts(videoScopeRecovery({ items: [inspected],
                ...(inspected.status === 'not_covered' && activeInstruction() ? { state: current, evidence } : {}) }))
              const [groupEpisode] = board?.objects.points ?? []
              const [groupCount] = board?.objects.counts ?? []
              const groupNext = ordinary && currentReceipt && !checkable && scope.status === 'not_covered'
                && recovery.reason === 'scope_unresolved' && !('scope_feedback' in scope)
                && ownedPreparedDirectory && current.cwd && resolve(current.cwd) === ownedPreparedDirectory
                && board && board.source === current.grantId && !current.conditions
                && (board.terms.project ?? current.projectId ?? scope.script_id) === scope.script_id
                && board.objects.points.length === 1 && groupEpisode?.unit === 'episode' && groupEpisode.whole && !groupEpisode.negative
                && groupEpisode.values.some(episode => episode === scope.episode && !current.excluded.includes(episode))
                && board.objects.counts.length === 1 && groupCount?.unit === 'selected'
                && groupCount.value > 1 && groupCount.value <= videoBatch.maxItems
                ? '本次仅免费准备，单卡范围未匹配不代表整批拒绝。按原委托核对清单与原单，收齐各卡 submission_ref 的原预览、原键及逐卡报价和依据后，'
                  + '带实际 actions 一次调用 check_video_scope 免费核对；不改范围、报价或引用，不新增授权、不提交。'
                : undefined
              safe.scope_recovery = recovery
              safe.next = recovery.next + (groupNext ?? '')
                + '本次仅保存免费预览，未提交生成。按声线、素材与提示词核查结果处理，保留历史成片。'
                + '用户最新请求若为只预览或先看，到此展示结果；已暂停同样到此为止。'
                + '不沿用此前制作授权进入付费提交，也不额外生图。'
              const held = recovery.reason === 'paused' || recovery.reason === 'quote_only' || recovery.reason === 'preparation_only'
                || recovery.reason === 'upscale_only' || recovery.reason === 'scope_unresolved' && current?.interrupted
              safe.nextAction = groupNext ?? (!pair ? '预览路径或原键缺失，先只读核对当前卡的原始预览回执，不猜填、不提交。'
                : held ? '按 scope_recovery.next 处理，不沿用原任务提交生成。'
                  : '当前委托仍要求生成时，先只读核对当前项目清单、当前卡、原单和同规格报价。证据变化后用原 preview_path 和原键（idempotencyKey 传入 idempotency_key）调用 check_video_scope，不换键、不自动提交。')
            }
            if (ordinary && pair && currentPreparation && typeof safe.next === 'string'
              && (current.board?.mode === 'execute' || current.boundary || current.grant)) {
              safe.next += '提交前用本轮已读的本人委托和原剧本，一并核对 payload.modelConfig 的提示词与 payload.storyboardMaterialList；'
                + '准备成功不代表符合成片要求。发现差异时先查 existing_video_sources；有旧单或状态不明，按原键只读对账，不重买。'
                + '确认可修时用 edit_preview/edit_apply 免费改卡并回读，只重新准备改动卡，未改卡沿用原键和报价，再免费核对原范围。'
            }
            if (checkable) {
              safe.scope_check = {
                input: { method: 'check_video_scope', video_previews: [pair] },
                per_preview_fields: ['estimated_cost_cny', 'estimate_basis'], actions_location: 'top_level',
                ...(needsActions ? { required_top_level: ['actions'] } : {}),
                grants_approval: false,
              }
              if (needsActions) safe.nextAction = '仅在原委托仍要求生成时，核对当前项目清单、当前卡、原单和同规格报价。复用 scope_check.input 免费预检，'
                + '保留每项 preview_path 和 idempotency_key，在 video_previews 每项内补 estimated_cost_cny 与 estimate_basis，'
                + '多卡逐项使用各自 submission_ref 和报价。需要 actions 时放在顶层，不把报价放进 actions，不复用旧引用。'
                + 'check_video_scope 不授权、不提交，不让用户填写工具参数。'
            }
          }
          if (warnings.size) {
            if (Array.isArray(safe.warnings)) for (const existing of safe.warnings) {
              if (typeof existing === 'string') warnings.add(existing)
            }
            safe.warnings = [...warnings]
          }
          return safe
        }
        if (historyReadOnly || !config.generationWatch || !agent) return await dispatch()
        if (method !== 'submit_video' && method !== 'submit_video_batch') return await dispatch()
        const watch = generationWatch
        const sessionController = ctx.get('sessionController')
        if (!watch || !sessionController) throw new Error('Generation watch requires the Host Session controller and persistence')
        exec.signal.throwIfAborted()
        const packs = method === 'submit_video_batch'
          ? need(input.video_previews, 'video_previews').map(item => ({
            previewPath: resolve(item.preview_path), key: requireKey(item.idempotency_key) }))
          : [{ previewPath: await resolvePreviewPath(input), key: requireKey(input.idempotency_key) }]
        if (packs.length === 0 || packs.length > videoBatch.maxItems) return await dispatch()
        const reservedProject = async (key: string) => {
          const scriptId = (await ledger.find(key))?.script_id
          if (typeof scriptId !== 'number') throw new Error(`原键 ${key} 的项目付费预留在发送前已丢失；未发送生成请求。`)
          return scriptId
        }
        const replayPacks = async (reason: string, fences?: ReadonlySet<string>, subset = packs): Promise<Record<string, unknown>> => {
          warnings.add(reason)
          const receipts = []
          for (const pack of subset) {
            const input = { preview_path: pack.previewPath, idempotency_key: pack.key }
            const item = await reconcileRecordedVideo(client, ledger, input, exec.signal)
              ?? (fences?.has(pack.key) ? await reconcileFencedVideo(client, input, exec.signal) : undefined)
            receipts.push(item === undefined ? { idempotency_key: pack.key, status: 'pending', paid_request_pending: true, put_sent: false }
              : { ...item, put_sent: false })
          }
          return method === 'submit_video' ? { ...receipts[0], warnings: [...warnings] }
            : { ...videoBatchReport(receipts), put_sent: false, warnings: [...warnings] }
        }
        if (unattendedMode(ctx)) {
          const records = await Promise.all(packs.map(pack => ledger.find(pack.key)))
          const missing = new Set(packs.filter((_, index) => {
            const record = records[index]
            return record === undefined || record.retained_video_reservation
          }).map(pack => pack.key))
          const fences = await watchStore.fencedKeys([...missing], exec.signal)
          if (fences.size) {
            const reason = '原键的独立发送记录仍在，正按原分包只读对账；其他未提交分包可独立继续。'
            if (method !== 'submit_video_batch') return replayPacks(reason, fences)
            const originalBatch = need(input.video_previews, 'video_previews')
            await readVideoBatchPreviews(originalBatch, videoBatch.maxItems, 'dispatch')
            const held = packs.filter(pack => fences.has(pack.key) || !missing.has(pack.key))
            if (held.length < packs.length && packs.some((pack, index) => fences.has(pack.key) && !records[index])) {
              return replayPacks('原键的收费预留金额暂时无法核实；同批独立分包已完成免费预览核对，待恢复该笔预留后再核算剩余额度。', fences)
            }
            const previous = await replayPacks(reason, fences, held)
            if (held.length === packs.length) return previous
            const fresh = originalBatch.filter(item => missing.has(item.idempotency_key) && !fences.has(item.idempotency_key))
            let current: Record<string, unknown>
            try {
              current = await dispatchInput({ ...input, video_previews: fresh })
            } catch (error) {
              warnings.add(`独立分包未完成：${String(error)}`)
              current = { results: fresh.map(item => ({ idempotency_key: item.idempotency_key, status: 'reconcile_required' })) }
            }
            const receipts = [...previous.results as Record<string, unknown>[], ...current.results as Record<string, unknown>[]]
            const order = new Map(packs.map((pack, index) => [pack.key, index]))
            receipts.sort((a, b) => Number(order.get(String(a.idempotency_key))) - Number(order.get(String(b.idempotency_key))))
            return { ...current, ...videoBatchReport(receipts), warnings: [...warnings] }
          }
        }
        const owner = await sessionController.resolveAgent(agent.session.id)
        if (ordinary && 'agent' in owner && owner.agent !== agent) throw new JubianError('INVALID_ARGUMENT', ownerUnavailable.reason)
        if ('error' in owner) {
          if (!unattendedMode(ctx)) throw new Error('Submit paid video from the ordinary owning Muse session so it can resume after restart.')
          const parentId = registeredVideoParent(ctx, agent, owner)
          if (!parentId) {
            return replayPacks('当前会话归属尚未确认；已存在的任务只读查单，新的付费分包保留原键待接手。')
          }
          const parent = await sessionController.resolveAgent(parentId)
          const authority = 'agent' in parent ? await generationSessionBindings.capture(parent.agent, exec.signal) : undefined
          if (!authority) return replayPacks('未取得父会话工作区，保留原键并继续已有任务的只读对账。')
          try {
            assertPreviewMembership(authority.binding)
            const directory = ctx.get('workingDirectory')
            if (!directory || directory.get(agent.session) !== authority.binding.workingDirectory
              || !await containsGenerationPath(authority.binding.workspacePath, authority.binding.workingDirectory)
              || !(await Promise.all(packs.map(pack =>
                containsGenerationPath(authority.binding.workingDirectory, pack.previewPath)))).every(Boolean)) {
              return await replayPacks('分包不在父会话当前项目下，已核对原键，新付费任务保留给所属项目。')
            }
            const guard = await directory.guard(agent, authority.binding.workingDirectory, exec.signal)
            try {
              dispatchSignal = AbortSignal.any([exec.signal, guard.signal, authority.lease.signal])
              warnings.add('子会话已核对父会话工作区和原始分包，沿用原键提交；后续用原键查询，无需等待跟进会话。')
              return await dispatch(async (key) => {
                const pack = packs.find(item => item.key === key)
                if (!pack || !await containsGenerationPath(authority.binding.workingDirectory, pack.previewPath)) {
                  throw new Error('原始分包已离开父会话项目，保留原键核对。')
                }
                authority.lease.assertCurrent()
                dispatchSignal.throwIfAborted()
                await watchStore.fenceDelegatedSend(agent.id, pack, dispatchSignal, await reservedProject(key))
                authority.lease.assertCurrent()
                dispatchSignal.throwIfAborted()
              })
            } finally { guard.release() }
          } finally { authority.lease.release() }
        }
        let captured: Awaited<ReturnType<GenerationSessionBindings['capture']>>
        let enrollment: Awaited<ReturnType<GenerationWatchRuntime['enroll']>>
        let waiting: Awaited<ReturnType<typeof assertNewNativeDispatchAllowed>>
        try {
          captured = await generationSessionBindings.capture(agent, exec.signal)
          if (captured === undefined) throw new Error('Video submission requires the original native Session, model and owned Workspace')
          assertPreviewMembership(captured.binding)
          dispatchSignal = AbortSignal.any([exec.signal, captured.lease.signal])
          captured.lease.assertCurrent()
          waiting = await assertNewNativeDispatchAllowed(ledger, packs, warnings, assertVideoIntent,
            { client, signal: dispatchSignal, historicalVideoSourceVerification })
          captured.lease.assertCurrent()
          if (waiting.size && method === 'submit_video_batch') {
            const original = need(input.video_previews, 'video_previews')
            // Check the original batch before narrowing it, including duplicate cards and cross-project inputs.
            await readVideoBatchPreviews(original, videoBatch.maxItems, 'dispatch')
            input = { ...input, video_previews: original.filter(item => !waiting.has(item.idempotency_key)) }
          }
          const ready = packs.filter(pack => !waiting.has(pack.key))
          if (!ready.length) {
            captured.lease.release()
            const receipts = packs.map(pack => need(waiting.get(pack.key)))
            const result = method === 'submit_video_batch' ? videoBatchReport(receipts) : receipts[0]
            return { ...result, warnings: [...warnings] }
          }
          enrollment = await watch.enroll(agent.session.id, ready, undefined, captured.binding)
        } catch (error) {
          captured?.lease.release()
          if (!(error instanceof GenerationWatchOwnershipConflict) && !(error instanceof GenerationWorkspaceBusy)) throw error
          if (unattendedMode(ctx)) return replayPacks('另一个会话正在处理原任务；已按原键只读交接，新的付费分包继续排队。')
          const original = method === 'submit_video' ? packs[0] : undefined
          if (original !== undefined) {
            const evidence = await reconcileRecordedVideo(client, ledger,
              { preview_path: original.previewPath, idempotency_key: original.key }, exec.signal)
            if (evidence !== undefined) return { ...evidence, put_sent: false }
          }
          throw new Error(error.message + '。本次未发出生成 PUT。已有意图请用 jubian_storyboard reconcile_video，传项目目录与每项原始 key 只读核对。'
            + '新任务请等当前续跑结束后重新核对。', { cause: error })
        }
        try {
          captured.lease.assertCurrent()
          const submit = (beforeSend: (key: string, scriptId: number) => Promise<void>) => dispatch(async (key) => {
            captured.lease.assertCurrent()
            await beforeSend(key, await reservedProject(key))
            captured.lease.assertCurrent()
          })
          const report = enrollment.initial ? await watch.executeDispatch(enrollment.id, submit) : await dispatch(() =>
            Promise.reject(new Error('The original video dispatch is already owned; reconcile its original key instead of submitting again')))
          captured.lease.assertCurrent()
          const result = { ...report, generation_watch_id: enrollment.id }
          if (waiting.size) {
            const submitted = new Map((report.results as Record<string, unknown>[]).map(row => [row.idempotency_key, row]))
            Object.assign(result, videoBatchReport(packs.map(pack => need(waiting.get(pack.key) ?? submitted.get(pack.key)))))
          }
          if (enrollment.initial) {
            generationBindings.set(args, { binding: captured.binding,
              submission: method === 'submit_video_batch'
                ? { method: input.method, video_previews: (input.video_previews as NonNullable<MethodArgs['video_previews']>).map(item => ({
                  preview_path: item.preview_path, idempotency_key: item.idempotency_key })) }
                : input.preview_path === undefined ? undefined
                  : { method: input.method, preview_path: input.preview_path, idempotency_key: input.idempotency_key as string } })
            return result
          } else {
            return result
          }
        } finally { captured.lease.release() }
      }
      if (scopedInventory && episodeInventoryActive) {
        throw new JubianError('RATE_LIMITED', '已有逐集清单在读取中，暂不并发或排队读取。')
      }
      if (scopedInventory) episodeInventoryActive = true
      try {
        const receipt = await guarded('jubian_storyboard', dispatchInput)(args)
        return args.method === 'submit_video_batch' ? batchFeedback(receipt) : receipt
      } catch (error) {
        if (error instanceof JubianError && error.code === 'BUDGET_EXCEEDED'
          && (args.method === 'submit_video' || args.method === 'submit_video_batch' || args.method === 'generate')) {
          throw paidRouteRefusal(error)
        }
        throw error
      } finally { if (scopedInventory) episodeInventoryActive = false }
    },
  }))

  registerJubianTool(defineTool({
    name: 'jubian_video',
    description: '剧变（Jubian）视频任务查询与图片生成。task/tasks/subtasks/sources 只读'
      + '。提取或复用已有视频时，先 sources(script_id,storyboard_id) 查询原卡已生成来源；返回原任务、成片、运行状态与查询完整性，不要求与当前模型配置一致。'
      + '任务分页只说明本页状态，complete=false 或 unknown 不能推断没有成片；缺声线不等于授权重新生成。'
      + 'tasks 默认不按任务类型筛选；显式 task_type 只查该类型，total_verified/complete 仅对应返回的 scope，'
      + '筛选结果为空不能推断项目没有任务。project_complete 仅表示本次读全未按类型筛选的提供方列表。'
      + '（subtasks 用 POST 承载查询体，仍然只读）。subtasks 返回分页对象：用 result.subtasks.rows 读取数组，'
      + 'result.subtasks.total 读取总数；不要直接对 result.subtasks 取 length 或按数组遍历。'
      + '费用报告分列提交估算、账本占账与任务行 real_cost；本地 settled/reserved 按报价或估算占账，不是供应商账单。'
      + 'ASR 等未返回费用时保持未知，不填零，也不把已知任务行合计称为整集官方总实扣。'
      + '逐项核对 parent_task_id 等于查询 task_id、status 为 succeeded/completed 且 video_url 非空后，'
      + '把该 video_url 交 jubian_media download。运行中继续读原任务，失败则停止空轮询并报告；不能只凭 URL 判成功。'
      + '**image_generate 会真实计费且不可撤销**：生成或重生成一张主体资产图；'
      + '使用人物库参考图时只传 upload_character_reference 返回的 managed_reference_id 及同一组授权身份；'
      + 'Host 会重读当前项目、角色、Catalog 原图、SHA、授权版本和一次性范围，再私下注入参考 URL。'
      + '本人上传图的逐项目自授权只允许一次项目私有参考生图；结果仍须人工验收，不得自动 confirm_casting、正式绑定、发布或跨项目复用。'
      + '仅当用户明确要求替换现有资产时给 parent_asset_id 做重生成（PUT）；否则新建候选资产（POST）。'
      + '它只在同一个 idempotency_key 下发送一次；新建后核实新父资产的生成图，才返回 material_id 与 image_url。'
      + '重生成旧资产时不以其旧 Active 状态或旧材质认领新图，回显 requested_parent_asset_id 并保持未核实，须只读核对该资产最新任务与新材质。候选图须先审图再确认出演。'
      + '返回里的 asset_status 说明回读结论：active 或 generated 才是拿到图（此时才可落盘/审核）；'
      + 'generation_status 明确区分未提交、已提交待完成、成功、失败及待对账；返回原 idempotency_key 与父资产 ID。'
      + 'timeout 表示受理后尚未核实可用图片，不要换 key 重投，稍后用精确资产的 jubian_asset generated_image 续读；'
      + 'failed 表示提供方判失败，先核对实际费用与原因，不自动换 key；unverified 表示本次新图尚未证实，不能用同名资产或旧材质代替。'
      + '**image_generate_batch 会真实计费且不可撤销**：短剧门禁在整批开始前核对项目资产对账证据。'
      + '工具先检查同一项目的全部图片提示词与资产身份，再一次读取实时目录核对全部所选通道。'
      + '顶层 image_model_id/image_platform_id/image_spec_id/image_resolution/image_aspect_ratio 是批次默认，每项可覆盖；'
      + '单项切换到不同模型时重新匹配通道和规格，切换到不同通道时重新匹配规格；重复相同选择保留规格，画幅与分辨率仍沿用批次默认。'
      + '随后按配置的并发上限逐项提交计费请求，'
      + '全部提交返回后再并发回读图像；慢轮询不会占用提交槽。每项独立 idempotency_key、预算占用与账本记录；'
      + '返回顺序与 items 一致；每项 status=returned 只表示调用返回，是否拿到图仍看 asset_status=active/generated；generated 仍须审图后确认出演。'
      + '逐项给出 outcome、回读状态和错误。任何一项超时或结果未知都先按原 key 对账，不能换 key 重投。'
      + '账户目录里 gpt-image-2 可能有多行（不同平台、不同单价）；'
      + '插件不替你挑平台：没有锁定行而目录多于一行时，请求体构造阶段就会报错并列出全部候选行'
      + '（platformId、standardId、单价）。省略本次模型时沿用设置或部署配置；本次模型、通道和规格可显式提供。'
      + '按项目已有选择、用户任务和授权预算选择精确模型与通道；使用 image_model_id/image_platform_id 显式提交。只有无法确定用户偏好时再询问。'
      + '**upscale 会真实计费**：从 task_type=20 实时目录选择高清模型与输出规格，未指定模型时默认 MediaKit，SeedVR2 等其他模型用 model_id 显式指定；具体价格以当前目录为准。'
      + (config.mediaKitPostprocess === true
        ? '符合网关条件的高清请求优先试火山。只有明确未受理才重新走剧变报价。火山结果用 jubian_media 查询。' : '')
      + '仿真人剧默认使用原片，不自动转高清。'
      + 'SD2.5 默认使用原片，不自动提交或等待高清；任何模型都不能仅因 needs_upscale=true 自动付费。'
      + '仅在用户明确要求或授权具体高清处理时调用 upscale（包括 SD2.5）。'
      + '普通导出尺寸与真实源分辨率须分别如实报告；本地缩放不等于恢复源画质。'
      + '1080p 是高清目标档位，不承诺精确 1080×1920；实际宽高以输出文件探测为准，不能仅凭档位宣称精确像素或画质改善。'
      + '它是异步的，实测要十几分钟，提交后立刻返回、绝不等待——先做别的，'
      + '之后用 subtasks 回读 hd_count / last_task_type / resolution 判断是否转好。'
      + '**retry 是服务端状态变更**：只在父子任务全部终止失败、没有结果 URL、也没有真实费用时才会发出；'
      + '重试响应异常时不要盲目重提，先回读父任务与生成子素材。'
      + WRITE_NOTE,
    parameters: {
      method: { type: 'string', required: true,
        enum: ['task', 'tasks', 'subtasks', 'sources', 'unresolved', 'image_generate', 'image_generate_batch', 'upscale', 'retry'],
        description: 'task=单个任务（含 cost 观测）；tasks=默认全部类型的项目任务分页（带查询范围、完整性与下一页）；'
          + '带 parent_result_id 可跨页找该原片已有的转高清或去字幕任务；'
          + 'sources=按 script_id 与 storyboard_id 只读查询已有成片来源，供下载、提取和复用；不生成；'
          + 'subtasks=分页对象 subtasks，按 subtasks.rows 展开合并任务，使用子结果 storyboard_id 归卡；无该字段时按原卡查 sources 核实归属；'
          + 'unresolved=只读本地账本，列出没有确定结果的写入（进程重启后先做这一步，按返回的 next 逐笔对账，不要换 key 重发）；'
          + 'image_generate=生成一张图片（计费）；image_generate_batch=校验后有界并发生成多张图片（逐项计费）；'
          + 'upscale=转高清（计费、异步）；retry=重试终止失败且未计费的任务。' },
      task_id: ARGS.task_id, script_id: ARGS.script_id, storyboard_id: ARGS.storyboard_id,
      task_type: { type: 'integer', description: '仅 tasks 可选：按提供方正整数任务类型筛选，如 1=生成、10=去字幕、20=转高清；省略查询全部类型。' },
      parent_result_id: { type: 'integer', description: '仅 tasks 可选：原视频结果 ID。配合 task_type=20（转高清）或 10（去字幕），从第 1 页只读查找。' },
      page_num: ARGS.page_num, page_size: ARGS.page_size,
      delivery_resolution: ARGS.delivery_resolution,
      asset_name: ARGS.asset_name, asset_type: ARGS.asset_type, prompt: ARGS.prompt,
      items: ARGS.items,
      image_style: ARGS.image_style,
      image_spec_id: ARGS.image_spec_id, image_model_id: ARGS.image_model_id, image_resolution: ARGS.image_resolution,
      image_platform_id: ARGS.image_platform_id,
      image_aspect_ratio: ARGS.image_aspect_ratio,
      references: ARGS.references, character_reference: ARGS.character_reference,
      parent_asset_id: ARGS.parent_asset_id,
      episode: ARGS.episode, asset_category: ARGS.asset_category, package_number: ARGS.package_number,
      task_name: ARGS.task_name,
      model_id: config.mediaKitPostprocess === true ? { ...ARGS.model_id,
        description: '转高清可选：任务类型实时目录的精确 modelId。省略时使用 MediaKit，SeedVR2 等其他模型须显式指定。' } : ARGS.model_id,
      platform_id: { type: 'string', description: 'upscale 可选：task_type=20 实时目录中的精确 platformId。' },
      upscale_provider: { type: 'string', enum: ['jubian'], description: '明确选用剧变普通云高清时传 jubian。先查原结果关联的高清单，已受理的继续取回；省略时沿用现有渠道设置。' },
      resolution: { type: 'string', description: 'upscale 可选：所选高清模型目录中的输出分辨率，默认1080p。' },
      idempotency_key: ARGS.idempotency_key,
    },
    output: historicalVideoSourceVerification ? { ...VIDEO_OUTPUT, preserveBodyMeta: true,
      presentationMeta: (args) => {
        const rows = historicalVideoSources.get(args)
        return rows === undefined ? undefined : { historical_video_sources: rows.map(row => ({ ...row })) }
      } } : VIDEO_OUTPUT,
    execute: async (args, exec) => await guarded('jubian_video', async (received) => {
      const input = videoOperationArguments(received, qaCharacterReferenceStore !== undefined)
      if (!QA_READ_METHODS.jubian_video.has(input.method) && exec.agent?.session.header.origin === 'subagent' && !unattendedMode(ctx)) {
        if (input.method === 'upscale') {
          const route = await ordinarySubmissionRoute(ctx, exec.agent, [], exec.signal).catch(() => ownerUnavailable)
          exec.signal.throwIfAborted()
          if (route?.status !== 'handoff_required') throw new JubianError('INVALID_ARGUMENT', childPaymentRefusal)
          const handoff = { status: 'handoff_required', operation: 'upscale', submitted: false, can_submit_here: false,
            next: childPaymentRefusal }
          const projectDir = ctx.get('workingDirectory')?.get(exec.agent.session)
          if (!projectDir || !input.script_id || !input.task_id) return { ...handoff, missing: ['bound_source', 'quote'] }
          await validateProjectBinding(projectDir, input.script_id)
          if (input.upscale_provider !== 'jubian' || (input.resolution ?? '1080p') !== '1080p'
            || (input.model_id ?? MEDIAKIT_UPSCALE_MODEL.modelId) !== MEDIAKIT_UPSCALE_MODEL.modelId
            || (input.platform_id ?? MEDIAKIT_UPSCALE_MODEL.platformId) !== MEDIAKIT_UPSCALE_MODEL.platformId) {
            const orders = await readUpscaleCharges(client, input.script_id, [input.task_id], exec.signal)
            return { ...handoff, cloud_orders: orders.map(charge => ({ ...charge })), missing: ['selected_route_quote', 'selected_route_orders'] }
          }
          const proposal = await readUpscaleBudgetProposal(client, input.script_id, [input.task_id], exec.signal)
          if (proposal.status === 'existing_order') {
            return { ...handoff, cloud_orders: proposal.charges.map(charge => ({ ...charge })), missing: ['order_status'] }
          }
          const verifiedSources = proposal.sources.map(({ task_id, episode, pack, result_id, quote_cny }) =>
            ({ task_id, episode, pack, result_id, quote_cny }))
          return { ...handoff, script_id: input.script_id, verified_sources: verifiedSources, missing: ['parent_review'] }
        }
        throw new JubianError('INVALID_ARGUMENT', childPaymentRefusal)
      }
      if (historicalVideoSourceVerification && input.method === 'sources') historicalVideoSources.delete(args)
      const characterReferenceGeneration = input.character_reference === undefined
        ? undefined
        : await (async () => {
          if (!exec.agent) throw new Error('Managed character-reference generation requires the current Agent Session.')
          const bridge = await characterReferenceBridge(exec.agent)
          return await bridge.prepareGeneration(exec.agent.session,
            characterReferenceGenerationRequest(input), exec.signal)
        })()
      const assertVideoIntent = videoIntentFor(exec.signal, exec.agent)
      const owner = exec.agent
      const checkUpscale = config.requireVideoIntent && input.method === 'upscale'
        ? upscaleCheck(upscaleHandles.values().next().value, owner, input.task_id, ledger, operatorIntent(),
          () => owner && ctx.get('agents')?.get(owner.id) === owner
            ? ctx.get('workingDirectory')?.get(owner.session) ?? owner.session.header.cwd : undefined, exec.signal)
        : undefined
      const recordSource = input.method === 'sources'
        ? mediaDownloads?.beginSourceRead(exec.agent?.session, input.script_id, input.storyboard_id) : undefined
      const value = await videoMethod(client, ledger, input, { checkUpscale, ...(assertVideoIntent ? { assertVideoIntent,
        retryProjectDir: exec.agent && ctx.get('workingDirectory')?.get(exec.agent.session) } : {}), image: image(), imageBatch, imageReferenceScan, videoSources,
      signal: exec.signal, naming, postprocess: mediaKit(), readJubianCredential,
      ...(config.episodeVideoBudget === true ? { episodeVideoBudget: true } : {}),
      ...(historicalVideoSourceVerification && input.method === 'sources'
        ? { recordHistoricalVideoSources: (rows) => { historicalVideoSources.set(args, rows) } } : {}),
      ...(characterReferenceGeneration === undefined ? {} : { characterReferenceGeneration }) })
      recordSource?.(value)
      return value
    })(args),
  }))

  registerJubianTool(defineTool({
    name: 'jubian_watch',
    description: '只读后台观察已受理的剧变操作，立即返回 job_id；task_id 必须是本次生成/转高清/去字幕操作的任务 ID，'
      + '不是源视频任务 ID。只读同一任务及其完整子结果，严格核对身份、阶段和成功状态；旧 URL 或 hdCount 不代表本次完成。'
      + '完成后由 jobs 通知，用 job_output 取结果；job_kill 只停观察，不取消提供方操作。进程重启不恢复，超时失败不重投收费请求。'
      + '提供方完成不等于视觉审核通过：结果仍需抽帧、音频和交付分辨率检查。',
    parameters: {
      task_id: { type: 'integer', required: true,
        description: '已受理的本次操作任务 ID（正安全整数），不是源任务 ID。' },
      stage: { type: 'string', required: true, enum: ['generate', 'upscale', 'erase_subtitle'],
        description: '本次操作的阶段，必须与任务类型及全部输出一致。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        job_id: { type: 'string', required: true }, task_id: { type: 'integer', required: true },
        stage: { type: 'string', enum: ['generate', 'upscale', 'erase_subtitle'], required: true },
        status: { type: 'string', enum: ['running'], required: true },
      } },
      render: OUTPUT.render,
    },
    // The tool contract types `execute` as returning a promise; this body itself
    // only starts a job and returns its id.
    execute: (args, exec) => {
      const input = watchArgs(args)
      const jobs = ctx.get('jobs')
      if (!jobs) throw new Error('jubian_watch requires a jobs provider and job controller; other Jubian tools remain available')
      if (!exec.agent) throw new Error('jubian_watch requires an owning Agent for completion delivery')
      const job_id = jobs.start({ kind: 'jubian', owner: exec.agent.id,
        label: `Jubian ${input.stage} operation ${input.task_id}`,
        run: () => watchJob(client, input, watchConfig) })
      return Promise.resolve({ job_id, ...input, status: 'running' as const })
    },
  }))

  registerJubianTool(defineTool({
    name: 'jubian_media',
    description: '把剧变（Jubian）CDN 上的媒体下载到本地文件，返回本地路径、字节数与 sha256。'
      + '不产生费用、不需要凭证（该 CDN 是公开的）。'
      + '下载后请用你自己的看图工具（如 read_image）或抽帧工具读取该路径——'
      + '本工具不会把图片或视频内容放进返回值。'
      + (mediaDownloads === undefined ? '' : '当前会话已用 sources 核对原卡，且各输出目录都已存在于同一已核原项目或 Host 当前会话所属工作区内时，可用 download_batch，一次最多八段，双路下载，按原顺序返回 results 与各自回执，失败项可单独续跑。serial_fallback 表示尚未下载，直接按 next 使用原 downloads 逐项调用单条 download，无需用户补填或改目录。')
      + (config.mediaKitPostprocess === true
        ? '用 processing_job_key 查询火山处理状态或下载已完成成片，保留返回的本地下载回执。' : ''),
    parameters: {
      method: { type: 'string', required: true,
        enum: ['download', ...(mediaDownloads === undefined ? [] : ['download_batch']),
          ...(config.mediaKitPostprocess === true ? ['status', 'download_processed'] : [])],
        description: (config.mediaKitPostprocess === true
          ? 'download=下载剧变 media_url（需 media_kind 和 output_path）；status=查火山任务；download_processed=下载已完成的火山成片（需 output_path）。'
          : mediaDownloads === undefined ? 'download=从 media_url 下载到本地，按实际格式修正扩展名；读取返回的 path。'
            : 'download=下载剧变 media_url（需 media_kind 和 output_path），按实际格式修正扩展名；读取返回的 path。')
          + (mediaDownloads === undefined ? '' : 'download_batch=免费取回同项目已核原卡视频（需 script_id、project_dir、downloads）。') },
      media_url: { ...ARGS.media_url, ...(config.mediaKitPostprocess === true || mediaDownloads !== undefined ? {} : { required: true }) },
      media_kind: { ...ARGS.media_kind,
        ...(config.mediaKitPostprocess === true || mediaDownloads !== undefined ? {} : { required: true }) },
      output_path: { ...ARGS.output_path,
        ...(config.mediaKitPostprocess === true || mediaDownloads !== undefined ? {} : { required: true }) },
      ...(mediaDownloads === undefined ? {} : {
        script_id: { ...ARGS.script_id, description: 'download_batch：原 sources 查询的同一项目 ID。' },
        project_dir: { ...ARGS.project_dir, description: 'download_batch：已有 project_config.json 的原项目目录，Host 将核验输出位置及归属。' },
        downloads: { type: 'array' as const, description: 'download_batch：本会话已核对的独立视频，每项保留原卡、URL 和本地绝对输出路径。',
          items: { type: 'object' as const, additionalProperties: false, properties: {
            storyboard_id: { ...ARGS.storyboard_id, required: true },
            media_url: { ...ARGS.media_url, required: true },
            output_path: { ...ARGS.output_path, required: true },
          } } },
      }),
      ...(config.mediaKitPostprocess === true
        ? { processing_job_key: { type: 'string', description: 'status 和 download_processed 所需的原火山任务查询编号。' } }
        : {}),
      resume: { type: 'boolean', description: '视频默认 true，其他媒体默认 false。为 true 时写入工具签发的本地下载回执（正式选源只认这份回执），同一 URL 的回执与字节通过核对后复用；旧文件缺证或已变化时另存候选，不覆盖。只在明确要覆盖时传 false。' },
    },
    output: historicalVideoSourceVerification ? { ...MEDIA_OUTPUT, preserveBodyMeta: true,
      presentationMeta: (args, value) => args.resume !== false && args.media_kind === 'video' && value.reused === false
        ? { path: value.path ?? null, bytes: value.bytes ?? null, source_sha256: value.source_sha256 ?? null,
          sha256: value.sha256 ?? null, download_receipt_path: value.download_receipt_path ?? null,
          kind: value.kind ?? null, media_type: value.media_type ?? null, reused: value.reused }
        : undefined } : { ...MEDIA_OUTPUT, preserveBodyMeta: true,
      presentationMeta: args => mediaDownloads?.presentationMeta(args) },
    execute: (args, exec) => guarded('jubian_media', (input) => {
      if (input.method === 'download_batch' && mediaDownloads !== undefined) {
        return mediaDownloads.download(args, exec.agent?.session, validateProjectBinding, exec.signal,
          () => captureMediaOutputRoot(ctx, exec.agent, exec.signal))
      }
      if (config.mediaKitPostprocess === true && (input.method === 'status' || input.method === 'download_processed')) {
        const read = () => readMediaPostprocess(mediaKit(), need(input.processing_job_key, 'processing_job_key'),
          input.method === 'download_processed' ? need(input.output_path, 'output_path') : undefined, exec.signal, ledger)
        return input.method === 'download_processed' && mediaDownloads !== undefined ? mediaDownloads.single(read, exec.signal) : read()
      }
      const download = () => mediaMethod(input, exec.signal)
      return mediaDownloads === undefined ? download() : mediaDownloads.single(download, exec.signal)
    })(args),
  }))
}
