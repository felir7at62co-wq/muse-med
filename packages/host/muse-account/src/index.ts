/** Muse Desktop account service, session-authorized models, and cloud speech access. */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { RetryPolicySchema, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import type { RetryPolicyConfig } from '@deepseek-ai/dsh-llm'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { isAbsolute, join, resolve } from 'node:path'
import { callBotOf } from './call-labels.ts'
import { MuseCreditClient } from './credit.ts'
import { MuseAccountController } from './account.ts'
import { MuseBrowserLogin } from './browser-login.ts'
import { MuseAsrClient } from './asr.ts'
import { MuseVoiceSlotsClient } from './voice-slots.ts'
import { MuseModels } from './models.ts'
import { createMuseAccountGateway, museGatewayOrigin } from './gateway.ts'
import { MuseAccountService } from './service.ts'
import { MuseFeedbackClient, feedbackSecrets } from './feedback.ts'
import { mountMuseFeedbackTools } from './feedback-tools.ts'
import { MuseDesktopRemote } from './desktop-remote.ts'
import { mountMuseActivity } from './activity.ts'
import { mountMuseWebSearch } from './web-search.ts'
import { MuseMediaClient } from './media.ts'
import { MuseMediaImporter } from './media-import.ts'
import { mountMuseMediaTools } from './media-tools.ts'
import { MuseGenerationClient } from './generation.ts'
import { mountGenerationHistory } from './generation-history.ts'
import { mountMuseGenerationTools, MuseGenerationUploads } from './generation-tools.ts'
import { gatewayPortraits, mountMuseAssetManifest } from './asset-card.ts'
import { assetBatchNotifier } from './asset-batch.ts'
import { MuseVideoBatches } from './video-batch.ts'
import { mountMuseVideoProjectTools, videoProjectReader } from './video-project-tools.ts'
import { mountMuseVideoTools, tellInterruptedVideoBatches, videoBatchNotifier } from './video-tools.ts'
import { MuseDouyinStationClient } from './douyin-station.ts'
import { MuseDataStationClient } from './data-station.ts'
import { MuseAdminConsoleClient } from './admin-console.ts'
import { MuseConsoleClient } from './console.ts'
import { mountMuseConsoleTools } from './console-tools.ts'
import { mountMuseKnowledgeTool } from './knowledge-tool.ts'
import { desktopKnowledge } from './knowledge-desktop.ts'
import { KnowledgeSkillsConfig, mountMuseKnowledgeSkills } from './knowledge-skills.ts'
import { createExamTextCheck, mountKnowledgeGuard } from './knowledge-guard.ts'
import type { KnowledgeGuardConfig } from './knowledge-guard.ts'
import { mountMuseCliTurns } from './cli-turns.ts'
import { mountMuseReleaseStore } from './release-store.ts'
import { provideMuseConsoleSession } from './console-session.ts'
import { mountMuseScriptFetch } from './script-fetch.ts'
import { mountMuseScriptHandIn } from './script-hand-in.ts'
export type { ScriptFileReview, ScriptReviewEvidence, ScriptReviewGap } from './script-hand-in.ts'
import { MuseGenerationRecordsClient } from './generation-records.ts'
import { MuseAdministratorsClient } from './administrators.ts'
import { mountMuseSecretRedaction } from './secret-redaction.ts'
import { EXIT_TRACE_FOLDER, FailureTraceConfig, mountFailureTrace } from './failure-trace.ts'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { mountMuseDouyinTools } from './douyin-tools.ts'
import { mountMuseDataTools } from './data-tools.ts'
import { provideMuseHongguoTitles } from './hongguo-titles.ts'
import { mountMuseNovelTool, NOVEL_WAIT } from './novel-tools.ts'
import { MuseNexusSpend } from './nexus.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'
import { MuseConnectorClient } from './connectors.ts'
import { MuseJubianConsoleSync } from './jubian-console-sync.ts'
import { mountMuseConnectorTools } from './connector-tools.ts'
import { mountMuseShellUploadTool } from './shell-upload.ts'
import { mountMuseConnectorTokenTool } from './connector-token-tool.ts'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-client-connection'
import { bindUrlHost, normalizeBindAddress } from '@deepseek-ai/dsh-host-webserver'
import { connectorTokenMaskProjection } from '@deepseek-ai/dsh-muse-connector-token-mask'

export { MuseAccountService } from './service.ts'
export { MuseAccountController } from './account.ts'
export { MUSE_ASR_SERVICES, MuseAsrClient, MuseAsrError, parseMuseAsrCost, parseMuseAsrMetadata, parseMuseAsrServiceListing, parseMuseAsrTimeline } from './asr.ts'
export { MuseVoiceSlotsClient, MuseVoiceSlotError } from './voice-slots.ts'
export type { MuseVoiceLeaseId, MuseVoiceSlotRequest, MuseVoiceSlotsOptions } from './voice-slots.ts'
export type { MuseAsrCost, MuseAsrJob, MuseAsrSegment, MuseAsrPurpose, MuseAsrMetadata, MuseAsrServiceListing, MuseAsrServiceVersion, MuseAsrTimeline, MuseAsrQuota } from './asr.ts'
export { createMuseAccountGateway, museGatewayOrigin } from './gateway.ts'
/** Host-only origin-bound credential reader; callers own the configured origin and private session-file path. */
export { readMuseSession } from './session.ts'
/** The gateway's two sign-in cookie names, for desktop glue that hands the console login to a browser partition. */
export { isMuseSessionCookieName, type MuseSessionCookieName } from './session-cookie.ts'
export { runMuseCli } from './cli/run.ts'
export type { MuseCliLogin } from './models.ts'
export type * from './types.ts'
export { mountMuseFeedbackTools } from './feedback-tools.ts'
export type { MuseDouyinToolOptions } from './douyin-tools.ts'
export type { MuseDataToolOptions } from './data-tools.ts'
export { MuseGenerationError } from './generation.ts'
export type * from './generation-types.ts'

/** Cordis plugin name used by Loader diagnostics. */
export const name = 'muse-account'

/** Registries, Session model state and default selection used by account-authorized requests. */
export const inject = ['tools', 'llm', 'sessionProjections', 'agentDefaultModel', 'sessions']

/** Product-configured gateway and optional account storage directory. */
export interface Config {
  /** MUSE website origin serving account-authorized services. */
  readonly baseUrl: string
  /** Interval for refreshing the account model catalog, in milliseconds. */
  readonly modelRefreshMs: number
  /** Skip automatic catalog and connection refreshes and task activity reports. Desktop enables them by default. */
  readonly refreshOnDemand?: boolean
  /** Model ID prefixes excluded from the account-supplied catalog. */
  readonly excludedModelPrefixes: string[]
  /** Exact account provider/model pairs hidden from the selectable catalog. */
  readonly excludedModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID excluded only for the specified provider. */
    modelId: string
  }[]
  /**
   * Exact account provider/model pairs that read text only, whatever the gateway catalog states; image tools refuse them
   * before their first frame and failover never moves an image request to them.
   */
  readonly textOnlyModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID of that provider. */
    modelId: string
  }[]
  /** Exact provider IDs excluded from the account-supplied catalog; personal adapters are unaffected. */
  readonly excludedProviderIds: string[]
  /** Exact account provider IDs retained for saved Sessions but hidden from new model selections. */
  readonly hiddenProviderIds: string[]
  /** Exact provider/model pairs selectable within otherwise hidden account providers. */
  readonly visibleModels: {
    /** Exact provider ID in the account gateway catalog. */
    providerId: string
    /** Exact model ID selectable only for the specified provider. */
    modelId: string
  }[]
  /** Product-private account directory; omission selects the active DSH home. */
  readonly accountHome?: string
  /** Absolute path for account runtime files. Defaults to accountHome, which always owns the saved login. */
  readonly runtimeHome?: string
  /** Open the gateway's own sign-in page instead of requesting its Feishu entry. */
  readonly browserLoginViaWebsite: boolean
  /** Absolute file holding the only account id this host accepts; read at each sign-in and connection. Omission accepts any account. */
  readonly accountPinFile?: string
  /** Timeout for account gateway requests in milliseconds. */
  readonly requestTimeoutMs: number
  /** Register account-authorized search when a web service is present. Muse Desktop enables it. */
  readonly webSearch: boolean
  /** Maximum lifetime of one account-authorized web search, in milliseconds. */
  readonly searchRequestTimeoutMs: number
  /** Optional base64 image-byte budget per model request; omission keeps the adapter default. */
  readonly modelRequestImageMaxBytes?: number
  /** Maximum wait in milliseconds for the next model stream chunk, including the first. */
  readonly modelStreamIdleTimeoutMs?: number
  /** Optional provider retry policy for every account model route; omission keeps the adapter default. */
  readonly modelRetryPolicy?: RetryPolicyConfig
  /** Total time ceiling for a transcription request, including an upload and the gateway response. */
  readonly asrRequestTimeoutMs: number
  /** Time allowed without upload progress or a gateway reply, in milliseconds. */
  readonly asrUploadIdleTimeoutMs: number
  /** Maximum time for one transcription status request, in milliseconds. */
  readonly asrQueryTimeoutMs: number
  /** Maximum visible characters in each optional related request and answer excerpt. */
  readonly feedbackExcerptChars: number
  /** Register feedback submission, owner-scoped status, and attachment download tools. */
  readonly feedbackTools: boolean
  /** Register deferred company media tools using the current private Muse login. */
  readonly mediaTools: boolean
  /**
   * Register paid image, upscale and subtitle-erase tools and the job query, relayed by the gateway with the current
   * private Muse login.
   */
  readonly generationTools: boolean
  /** Explicit read-only recovery. Account serves the Host owner, workspace also enables local desktop history tools. */
  readonly generationHistory: 'off' | 'account' | 'workspace'
  /**
   * With `generationTools`, also register video batches by episode, each Bot's video settings and the batch query. Off by
   * default: video is made through the 剧变 connector, and the image tools say so.
   */
  readonly videoGeneration: boolean
  /** Deadline for one generation quote, submission, query or signing request and its complete reply. */
  readonly generationRequestTimeoutMs: number
  /** Deadline for one direct upload of a reference image or source video to company storage. */
  readonly generationUploadTimeoutMs: number
  /** Deadline for one video submission that names a portrait, which 剧变 may enrol while the gateway waits; above the gateway's own wait. */
  readonly generationPortraitSubmitTimeoutMs: number
  /** Maximum complete JSON reply accepted from the generation endpoints. */
  readonly generationMaxReplyBytes: number
  /** Largest reference image uploaded for generation; the gateway enforces its own limit too. */
  readonly generationMaxImageBytes: number
  /** Largest source video uploaded for upscale or subtitle erase; the gateway enforces its own limit too. */
  readonly generationMaxVideoBytes: number
  /**
   * Model family of the image model a call without a named model uses: the first model whose ID is this value or starts with
   * it and `-`, available now, in the gateway's image channel order. A model outside the family needs the person's choice.
   */
  readonly generationImageFamily: string
  /** How long `image_generate` waits for its jobs to finish before returning the ones still running; 0 returns at once. */
  readonly generationImageWaitMs: number
  /** Interval between job reads while `image_generate` or `generation_job` get waits. */
  readonly generationPollMs: number
  /** The longest `generation_job` get waits with `wait_seconds` for its jobs to end; 0 turns waiting off. */
  readonly generationJobWaitMs: number
  /** Most items one image call may submit. */
  readonly generationMaxItems: number
  /** Uploads, quotes, submissions and saved downloads in flight at once for one call. */
  readonly generationConcurrency: number
  /**
   * Slash-separated folder inside the initiating Session's working directory under which `generation_job` save writes
   * `<job_id>/<n>.<ext>` when the call names no `dir`.
   */
  readonly generationDirectory: string
  /** With `generationTools`, enable local `muse_asset_manifest` version selection and `muse_asset_generate`. */
  readonly assetCard: boolean
  /** How long the manifest tracks a pending image before marking it incomplete. */
  readonly assetCardFollowMs: number
  /** With `videoGeneration`, register each character image in the manifest as a 剧变 portrait through the gateway (free). */
  readonly assetCardPortraits: boolean
  /** Character images registered as portraits, or read again, at once. */
  readonly assetCardPortraitConcurrency: number
  /** How old a pending portrait's saved state may be before reading the manifest asks the gateway again, in milliseconds. */
  readonly assetCardPortraitCheckMs: number
  /**
   * Times the agent may make an asset in a batch again without another spending question; the question that
   * starts the batch names the most it can cost with these.
   */
  readonly assetRedoLimit: number
  /** Largest generated output one save downloads. */
  readonly generationMaxDownloadBytes: number
  /** Deadline for downloading one generated output. */
  readonly generationDownloadTimeoutMs: number
  /** Most episodes in one video batch. */
  readonly videoBatchMaxEpisodes: number
  /** Most shots in one video batch. */
  readonly videoBatchMaxShots: number
  /** Shots of one video batch submitted and not yet finished at once. */
  readonly videoBatchConcurrency: number
  /** Pause between two reads of a video batch's in-flight jobs, in milliseconds. */
  readonly videoBatchPollMs: number
  /** Whole percent added to a video estimate for the approved spending cap, where the batch stops, when the gateway gives no cap. */
  readonly videoCapFallbackPercent: number
  /** How long a page's background bubble still shows a video batch that stopped early, other than by the person, in milliseconds. */
  readonly videoBatchStoppedShownMs: number
  /** Deadline for a company media metadata or receipt request. */
  readonly mediaRequestTimeoutMs: number
  /** Deadline for one account-owned media stream and its consumer. */
  readonly mediaFileTimeoutMs: number
  /** Deadline for local import, including complete media decoding, and for each FFprobe or FFmpeg run of a generation save. */
  readonly mediaVerifyTimeoutMs: number
  /** Maximum complete JSON reply accepted from the company media service. */
  readonly mediaMaxReplyBytes: number
  /** Maximum bytes in one imported media file. */
  readonly mediaMaxFileBytes: number
  /** Relative destination directory inside the initiating Session workspace. */
  readonly mediaDirectory: string
  /** Node executable used only for the confined private binary-file helper. */
  readonly mediaNodePath: string
  /** FFmpeg executable used for complete local media decoding and for putting sound back into a saved generated video. */
  readonly mediaFfmpegPath: string
  /**
   * FFprobe executable used to verify local media dimensions and duration, to read the length and frame rate of an upscale or
   * subtitle-erase source file, and to find a sound source's audio stream.
   */
  readonly mediaFfprobePath: string
  /** Grace period for termination of the import helper, FFprobe, FFmpeg and their descendants. */
  readonly mediaCommandGraceMs: number
  /** Maximum complete helper report and child diagnostics, in bytes. */
  readonly mediaCommandMaxOutputBytes: number
  /** Maximum width multiplied by height accepted for imported media. */
  readonly mediaMaxPixels: number
  /** Maximum complete video duration accepted by the local importer. */
  readonly mediaMaxDurationSeconds: number
  /** Register `douyin_download`, which queues Douyin works on the data station with the current private Muse login. */
  readonly douyinDownloadTool: boolean
  /** Data-station Douyin route prefix joined to the `baseUrl` origin. */
  readonly douyinStationPath: string
  /** Deadline for one data-station request and its complete reply. */
  readonly douyinRequestTimeoutMs: number
  /** Deadline for reading one `v.douyin.com` share link's redirect. */
  readonly douyinLinkTimeoutMs: number
  /** Maximum complete JSON reply accepted from the data station. */
  readonly douyinMaxReplyBytes: number
  /** Largest `wait_seconds` one tool call may spend waiting for downloads. */
  readonly douyinMaxWaitSeconds: number
  /** Pause between record queries while a tool call waits. */
  readonly douyinPollIntervalMs: number
  /** Records requested by one query; the station serves at most 500 and queues at most its own series limit. */
  readonly douyinListLimit: number
  /**
   * Register `data_station_search` over the station's whole
   * collection, `data_station_requeue` for 立即转写 and `data_station_novel` for a fanqie or qimao book's original text, through
   * the current private Muse login.
   */
  readonly dataStation: boolean
  /** With `dataStation` enabled, offer the legacy `data_station_rank` tool and its examples by default. */
  readonly dataStationRank: boolean
  /** Data-station member route prefix for desktop Muse, joined to the `baseUrl` origin. */
  readonly dataStationPath: string
  /** Deadline for one data-station read or 立即转写 and its complete reply. */
  readonly dataRequestTimeoutMs: number
  /** Maximum complete JSON reply accepted for one ranking or 储备看板 page. */
  readonly dataMaxReplyBytes: number
  /** Works one `data_station_search` call returns per page. */
  readonly dataSearchPageSize: number
  /** Offer administrators read-only company systems, people, spend and generation records through the current private Muse login. */
  readonly adminConsole: boolean
  /** Company-console JSON route prefix joined to the `baseUrl` origin. */
  readonly adminConsolePath: string
  /** Deadline for one company-console read and its complete reply. */
  readonly adminRequestTimeoutMs: number
  /**
   * Register console reads and two-step changes under the signed-in account's permissions. Desktop requires a local
   * user turn for privileged calls and confirms sensitive changes once. Script delivery and retrieval use separate tools.
   */
  readonly consoleTools: boolean
  /**
   * Absolute folders whose files `muse_script_hand_in` also hands in, besides the calling Session's working folder; a
   * symbolic link that leads out of every allowed folder is refused. Cloud Muse lists its shared workspace and the Main
   * Bot's own; Muse Desktop lists none.
   */
  readonly scriptHandInRoots: string[]
  /**
   * Register the read-only `muse_kb` tool. The console applies this account's rights to its own turns
   * and returns only company-wide pages for other callers. Profiles control tool discovery.
   */
  readonly knowledgeTool: boolean
  /** Offer approved company Markdown skills through the native directory and loader; absent keeps the source disabled. */
  readonly knowledgeSkills?: KnowledgeSkillsConfig
  /**
   * Refuse `write`, `edit` and `apply_patch` into a knowledge base folder when the lines they add repeat a held exam
   * original or name a held exam drama, by the console's 考题 fingerprint file (knowledge-guard.ts). Off when absent.
   */
  readonly knowledgeGuard?: KnowledgeGuardConfig
  /** Offer the list of the signed-in account's generation records from the company console's copy. */
  readonly generationRecords: boolean
  /**
   * Offer the gateway's connectors (消耗, 剧壳): their connection states for account settings and the deferred
   * `drama_spend_query`, `drama_script_search`, `drama_script_download` and `drama_shell_upload` tools. Tokens stay on the gateway.
   */
  readonly connectors: boolean
  /** Deadline for one connector read and its complete reply. */
  readonly connectorRequestTimeoutMs: number
  /**
   * Credential reference of the desktop 剧变 token. When set, each new value of it is also stored in this person's 剧变
   * connector on the gateway, where the company console reads their 剧变 projects with it; clearing it leaves that copy.
   * Successful 剧变 asset and storyboard writes then ask the gateway to read that project again. Requires `connectors`.
   */
  readonly jubianConsoleTokenRef?: string
  /** Shortest time between two requests that the gateway read the same 剧变 project again. */
  readonly jubianConsoleRefreshMs: number
  /**
   * Enable the legacy `own-session` credential workflow only in a profile with a Bot owner check and `connectors`.
   * Desktop leaves this unset and uses settings or the web console for authorization.
   */
  readonly connectorTokenSave?: 'own-session'
  /** Largest complete JSON reply accepted for one connector read, such as one day of drama spend. */
  readonly connectorMaxReplyBytes: number
  /** How long a cached settled day of drama spend is used before the gateway is asked again. */
  readonly nexusSettledTtlMs: number
  /** Most days one `drama_spend_query` call asks the gateway for. */
  readonly nexusFetchDaysPerQuery: number
  /** Slash-separated folder inside the Session working directory that `drama_script_download` saves scripts under, one folder per drama. */
  readonly connectorScriptDirectory: string
  /** Largest script file one download accepts. */
  readonly connectorMaxScriptBytes: number
  /** Most script files one download saves. */
  readonly connectorMaxScriptFiles: number
  /** Deadline for downloading one script file. */
  readonly connectorDownloadTimeoutMs: number
  /** Parts of one large file that `drama_shell_upload` sends to storage at once. */
  readonly connectorUploadPartConcurrency: number
  /** Deadline of one `drama_shell_upload` PUT to storage: a whole small file or one 5 MiB part. */
  readonly connectorUploadPutTimeoutMs: number
  /** Offer administrators full-administrator grants and removals, each confirmed with the gateway's administrator password. */
  readonly administrators: boolean
  /** Replace the stored Muse sign-in token and stored keys in every tool result before it is logged or sent to a model. */
  readonly maskSignInToken: boolean
  /** Credential references whose stored values are masked too beside API-key records, provider keys and secret environment values. */
  readonly maskCredentialRefs: string[]
  /** Minimum interval between best-effort human-task activity reports for the same login. */
  readonly activityReportIntervalMs: number
  /** Maximum lifetime of one best-effort activity request, independent of model or task work. */
  readonly activityRequestTimeoutMs: number
  /** Enable the product's account-bound desktop connector; requires its three Host providers. */
  readonly remoteAccess: boolean
  /** Computer name shown in the account's computer list; omission uses the operating-system host name. */
  readonly remoteDeviceName?: string
  /** Largest acknowledged chunk forwarded over the desktop connection, in bytes. */
  readonly remoteChunkBytes: number
  /** Deadline for a handshake or chunk acknowledgement, in milliseconds. */
  readonly remoteAckTimeoutMs: number
  /** Largest delay between automatic reconnection attempts, in milliseconds; each delay is 50-100% of a cap that doubles per failure. */
  readonly remoteReconnectMaxIntervalMs: number
  /** First reconnection delay cap, in milliseconds; a computer that wakes or joins another network reconnects at once. */
  readonly remoteReconnectMinIntervalMs: number
  /** Silence from the relay, which pings every 15 seconds, after which the connection counts as dead and is replaced, in milliseconds. */
  readonly remoteDeadAfterMs: number
  /** Wait before one more attempt after a login rejection (`login-invalid`, HTTP 401 or 403), in milliseconds; others end reconnection. */
  readonly remoteRejectedRetryMs: number
  /**
   * Write a trace of the newest tool calls into the Session folder when an Agent fails, and name the last few calls in
   * the failure text the client receives. Keep exit traces under the runtime home's `exit-traces`. `false` turns all off.
   */
  readonly failureTrace: false | FailureTraceConfig
}

/** Validate account endpoint configuration at plugin load. */
export const Config: Schema<Pick<Config, 'baseUrl'> & Partial<Omit<Config, 'baseUrl' | 'failureTrace' | 'knowledgeSkills'>>
  & {
    readonly failureTrace?: false | Partial<FailureTraceConfig>
    readonly knowledgeSkills?: Partial<KnowledgeSkillsConfig>
  }, Config> = Schema.object({
  baseUrl: Schema.string().required(),
  modelRefreshMs: Schema.number().step(1).min(10_000).max(3_600_000).default(60_000),
  refreshOnDemand: Schema.boolean().default(false),
  excludedModelPrefixes: Schema.array(Schema.string()).default([]),
  excludedModels: Schema.array(Schema.object({
    providerId: Schema.string().pattern(/^[a-z][a-z0-9-]{0,63}$/).required(),
    modelId: Schema.string().min(1).max(200).required(),
  })).default([]),
  textOnlyModels: Schema.array(Schema.object({
    providerId: Schema.string().pattern(/^[a-z][a-z0-9-]{0,63}$/).required(),
    modelId: Schema.string().min(1).max(200).required(),
  })).default([]),
  excludedProviderIds: Schema.array(Schema.string().pattern(/^[a-z][a-z0-9-]{0,63}$/)).default([]),
  hiddenProviderIds: Schema.array(Schema.string().pattern(/^[a-z][a-z0-9-]{0,63}$/)).default([]),
  visibleModels: Schema.array(Schema.object({
    providerId: Schema.string().pattern(/^[a-z][a-z0-9-]{0,63}$/).required(),
    modelId: Schema.string().min(1).max(200).required(),
  })).default([]),
  accountHome: Schema.string(),
  runtimeHome: Schema.string(),
  browserLoginViaWebsite: Schema.boolean().default(false),
  accountPinFile: Schema.string(),
  requestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(15_000),
  webSearch: Schema.boolean().default(false),
  searchRequestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(60_000),
  modelRequestImageMaxBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER),
  modelStreamIdleTimeoutMs: Schema.number().step(1).min(1_000).max(2_147_483_647),
  modelRetryPolicy: RetryPolicySchema,
  asrRequestTimeoutMs: Schema.number().step(1).min(10_000).max(1_800_000).default(300_000),
  asrUploadIdleTimeoutMs: Schema.number().step(1).min(1_000).max(1_800_000).default(30_000),
  asrQueryTimeoutMs: Schema.number().step(1).min(1_000).max(30_000).default(10_000),
  feedbackExcerptChars: Schema.number().step(1).min(100).max(1_200).default(1_000),
  feedbackTools: Schema.boolean().default(false),
  mediaTools: Schema.boolean().default(false),
  generationTools: Schema.boolean().default(false),
  generationHistory: Schema.union([Schema.const('off'), Schema.const('account'), Schema.const('workspace')]).default('off'),
  videoGeneration: Schema.boolean().default(false),
  generationRequestTimeoutMs: Schema.number().step(1).min(1_000).max(300_000).default(60_000),
  generationUploadTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(1_800_000),
  generationPortraitSubmitTimeoutMs: Schema.number().step(1).min(60_000).max(660_000).default(240_000),
  generationMaxReplyBytes: Schema.number().step(1).min(1024).max(16_777_216).default(1_048_576),
  generationMaxImageBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(20_971_520),
  generationMaxVideoBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(2_147_483_648),
  generationImageWaitMs: Schema.number().step(1).min(0).max(600_000).default(60_000),
  generationPollMs: Schema.number().step(1).min(500).max(60_000).default(2_000),
  generationJobWaitMs: Schema.number().step(1).min(0).max(600_000).default(120_000),
  generationImageFamily: Schema.string().pattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u).default('gpt-image'),
  generationMaxItems: Schema.number().step(1).min(1).max(100).default(24),
  generationConcurrency: Schema.number().step(1).min(1).max(8).default(3),
  generationDirectory: Schema.string().pattern(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u).default('source/media/generated'),
  assetCard: Schema.boolean().default(true),
  assetCardFollowMs: Schema.number().step(1).min(60_000).max(86_400_000).default(1_800_000),
  assetCardPortraits: Schema.boolean().default(true),
  assetCardPortraitConcurrency: Schema.number().step(1).min(1).max(8).default(2),
  assetCardPortraitCheckMs: Schema.number().step(1).min(1_000).max(86_400_000).default(60_000),
  assetRedoLimit: Schema.number().step(1).min(0).max(5).default(2),
  generationMaxDownloadBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(2_147_483_648),
  generationDownloadTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(1_800_000),
  videoBatchMaxEpisodes: Schema.number().step(1).min(1).max(1_000).default(100),
  videoBatchMaxShots: Schema.number().step(1).min(1).max(5_000).default(500),
  videoBatchConcurrency: Schema.number().step(1).min(1).max(32).default(4),
  videoBatchPollMs: Schema.number().step(1).min(1_000).max(600_000).default(15_000),
  videoCapFallbackPercent: Schema.number().step(1).min(0).max(100).default(6),
  videoBatchStoppedShownMs: Schema.number().step(1).min(0).max(604_800_000).default(86_400_000),
  mediaRequestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(60_000),
  mediaFileTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(1_800_000),
  mediaVerifyTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(1_800_000),
  mediaMaxReplyBytes: Schema.number().step(1).min(1024).max(16_777_216).default(1_048_576),
  mediaMaxFileBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(536_870_912),
  mediaDirectory: Schema.string().pattern(/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/u).default('source/media/company'),
  mediaNodePath: Schema.string().min(1).default('node'),
  mediaFfmpegPath: Schema.string().min(1).default('ffmpeg'),
  mediaFfprobePath: Schema.string().min(1).default('ffprobe'),
  mediaCommandGraceMs: Schema.number().step(1).min(100).max(30_000).default(1_000),
  mediaCommandMaxOutputBytes: Schema.number().step(1).min(1024).max(1_048_576).default(65_536),
  mediaMaxPixels: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(67_108_864),
  mediaMaxDurationSeconds: Schema.number().min(1).max(86_400).default(7_200),
  douyinDownloadTool: Schema.boolean().default(false),
  douyinStationPath: Schema.string().pattern(/^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)+$/u).default('/data/api/muse-client/douyin'),
  douyinRequestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(15_000),
  douyinLinkTimeoutMs: Schema.number().step(1).min(1_000).max(60_000).default(10_000),
  douyinMaxReplyBytes: Schema.number().step(1).min(1024).max(16_777_216).default(1_048_576),
  douyinMaxWaitSeconds: Schema.number().step(1).min(0).max(600).default(60),
  douyinPollIntervalMs: Schema.number().step(1).min(1_000).max(60_000).default(5_000),
  douyinListLimit: Schema.number().step(1).min(1).max(500).default(300),
  dataStation: Schema.boolean().default(false),
  dataStationRank: Schema.boolean().default(true),
  dataStationPath: Schema.string().pattern(/^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)+$/u).default('/data/api/muse-client/data'),
  dataRequestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(20_000),
  dataMaxReplyBytes: Schema.number().step(1).min(1024).max(33_554_432).default(8_388_608),
  dataSearchPageSize: Schema.number().step(1).min(1).max(50).default(10),
  adminConsole: Schema.boolean().default(true),
  adminConsolePath: Schema.string().pattern(/^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._~-]+)+$/u).default('/console/api'),
  adminRequestTimeoutMs: Schema.number().step(1).min(1_000).max(120_000).default(30_000),
  consoleTools: Schema.boolean().default(false),
  scriptHandInRoots: Schema.array(Schema.string()).default([]),
  knowledgeTool: Schema.boolean().default(false),
  knowledgeSkills: Schema.union([KnowledgeSkillsConfig]),
  // A one-member union: a bare Schema.object defaults to {}, which would make root and fingerprints required everywhere.
  knowledgeGuard: Schema.union([Schema.object({ root: Schema.string().required(), fingerprints: Schema.string().required() })]),
  generationRecords: Schema.boolean().default(true),
  connectors: Schema.boolean().default(false),
  connectorRequestTimeoutMs: Schema.number().step(1).min(1_000).max(300_000).default(60_000),
  jubianConsoleTokenRef: Schema.string().pattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u),
  jubianConsoleRefreshMs: Schema.number().step(1).min(1_000).max(3_600_000).default(30_000),
  connectorTokenSave: Schema.const('own-session'),
  connectorMaxReplyBytes: Schema.number().step(1).min(1024).max(67_108_864).default(16_777_216),
  nexusSettledTtlMs: Schema.number().step(1).min(0).max(2_592_000_000).default(86_400_000),
  nexusFetchDaysPerQuery: Schema.number().step(1).min(1).max(92).default(31),
  connectorScriptDirectory: Schema.string().pattern(/^[^/\\.][^/\\]*(?:\/[^/\\.][^/\\]*)*$/u).default('剧本库/剧壳'),
  connectorMaxScriptBytes: Schema.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(52_428_800),
  connectorMaxScriptFiles: Schema.number().step(1).min(1).max(2000).default(300),
  connectorDownloadTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(300_000),
  connectorUploadPartConcurrency: Schema.number().step(1).min(1).max(8).default(3),
  connectorUploadPutTimeoutMs: Schema.number().step(1).min(10_000).max(3_600_000).default(600_000),
  administrators: Schema.boolean().default(true),
  maskSignInToken: Schema.boolean().default(true),
  maskCredentialRefs: Schema.array(Schema.string().pattern(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u)).default([]),
  activityReportIntervalMs: Schema.number().step(1).min(1_000).max(3_600_000).default(30_000),
  activityRequestTimeoutMs: Schema.number().step(1).min(100).max(30_000).default(5_000),
  remoteAccess: Schema.boolean().default(false),
  remoteDeviceName: Schema.string().pattern(/^(?=.*\S)[^\x00-\x1f\x7f]{1,80}$/u),
  remoteChunkBytes: Schema.number().step(1).min(1024).max(32768).default(32768),
  remoteAckTimeoutMs: Schema.number().step(1).min(1000).max(120_000).default(15_000),
  remoteReconnectMaxIntervalMs: Schema.number().step(1).min(1000).max(300_000).default(30_000),
  remoteReconnectMinIntervalMs: Schema.number().step(1).min(100).max(60_000).default(1000),
  remoteDeadAfterMs: Schema.number().step(1).min(5000).max(600_000).default(45_000),
  remoteRejectedRetryMs: Schema.number().step(1).min(10_000).max(86_400_000).default(600_000),
  failureTrace: Schema.union([Schema.const(false), FailureTraceConfig]).default(false),
})

/**
 * Mount the Host account service with account-authorized models, speech and feedback.
 * @param ctx - Product Host context.
 * @param config - Gateway origin and optional product-home storage directory.
 * @returns Completion after the account service has activated.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const baseUrl = museGatewayOrigin(config.baseUrl)
  if (config.generationHistory !== 'off' && (config.generationTools || config.videoGeneration || config.jubianConsoleTokenRef !== undefined)) {
    throw new Error('muse-account: generationHistory cannot enable generation or connector synchronization')
  }
  const accountHome = config.accountHome ?? dshHomePath('muse-account')
  if (!isAbsolute(accountHome)) throw new Error('muse-account: accountHome must be absolute')
  const runtimeHome = config.runtimeHome ?? accountHome
  if (!isAbsolute(runtimeHome)) throw new Error('muse-account: runtimeHome must be absolute')
  if (config.accountPinFile !== undefined && !isAbsolute(config.accountPinFile)) throw new Error('muse-account: accountPinFile must be absolute')
  if (config.jubianConsoleTokenRef !== undefined && !config.connectors) throw new Error('muse-account: jubianConsoleTokenRef requires connectors')
  if (config.scriptHandInRoots.some(root => !isAbsolute(root))) throw new Error('muse-account: scriptHandInRoots must be absolute paths')
  if (config.connectorTokenSave !== undefined && !config.connectors) throw new Error('muse-account: connectorTokenSave requires connectors')
  const needsConsole = config.consoleTools || config.knowledgeTool || config.knowledgeSkills !== undefined
  // Capture the startup identity before mounting consumers. Never put a cookie or its fingerprint
  // in a Cordis notification. A missing or unreadable file cannot prove continuity.
  const observe = async () => {
    const session = await readMuseSession(join(accountHome, 'session.json'), baseUrl).catch(() => null)
    return session === null ? undefined : { username: session.username, fingerprint: museSessionIdentity(session) }
  }
  const initial = needsConsole ? await observe() : undefined
  // Registered whatever the configuration, so a Session that hid a token replays wherever this plugin loads.
  ctx.sessions.registerMessageProjection(connectorTokenMaskProjection)
  let secrets: (() => Promise<readonly string[]>) | undefined
  if (config.maskSignInToken) {
    secrets = mountMuseSecretRedaction(ctx, {
      sessionFile: join(accountHome, 'session.json'),
      keys: async () => {
        const credentials = ctx.get('credentials')
        const named = credentials === undefined
          ? []
          : await Promise.all(config.maskCredentialRefs.map(async ref => (await credentials.resolve(credentialRef(ref)))?.value))
        return [...await feedbackSecrets(ctx), ...named.filter(value => value !== undefined)]
      },
    })
  }
  if (config.failureTrace !== false) {
    await mountFailureTrace(ctx, config.failureTrace, { exitFolder: join(runtimeHome, EXIT_TRACE_FOLDER),
      ...secrets === undefined ? {} : { secrets } })
  }
  // Cross-field and unknown-key errors otherwise surface only in the background catalog refresh.
  if (config.modelRetryPolicy !== undefined) resolveRetryPolicy(config.modelRetryPolicy, 'muse-account: modelRetryPolicy')
  // The gateway lists an account's connected computers here; only a Host that connects to that list links to it.
  const computersPage = config.remoteAccess ? { computersUrl: new URL('/computers', baseUrl).href } : {}
  const gateway = createMuseAccountGateway(baseUrl, config.requestTimeoutMs)
  const controller = new MuseAccountController({
    baseUrl,
    sessionFile: join(accountHome, 'session.json'),
    gateway,
    ...(config.accountPinFile === undefined ? {} : { accountPinFile: config.accountPinFile }),
    ...computersPage,
  })
  if (!config.refreshOnDemand) {
    mountMuseActivity(ctx, { baseUrl, sessionFile: join(accountHome, 'session.json'),
      reportIntervalMs: config.activityReportIntervalMs, requestTimeoutMs: config.activityRequestTimeoutMs })
  }
  if (config.webSearch) {
    mountMuseWebSearch(ctx, { baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.searchRequestTimeoutMs })
  }
  if (config.mediaTools) {
    if (ctx.get('fs') === undefined || ctx.get('subprocess') === undefined || ctx.get('sandboxPolicy') === undefined) {
      throw Error('muse-account: mediaTools requires fs, subprocess and sandboxPolicy providers')
    }
    const mediaDependencies = ['fs', 'subprocess', 'sandboxPolicy', 'tools']
    if (ctx.get('sandbox') !== undefined) mediaDependencies.push('sandbox')
    await ctx.inject(mediaDependencies, (scope) => {
      const media = new MuseMediaClient({ baseUrl, sessionFile: join(accountHome, 'session.json'),
        requestTimeoutMs: config.mediaRequestTimeoutMs, fileTimeoutMs: config.mediaFileTimeoutMs,
        maxReplyBytes: config.mediaMaxReplyBytes, maxFileBytes: config.mediaMaxFileBytes })
      const importer = new MuseMediaImporter(scope, media, { directory: config.mediaDirectory, nodePath: config.mediaNodePath,
        ffmpegPath: config.mediaFfmpegPath, ffprobePath: config.mediaFfprobePath, timeoutMs: config.mediaVerifyTimeoutMs,
        graceMs: config.mediaCommandGraceMs, maxBytes: config.mediaMaxFileBytes, maxOutputBytes: config.mediaCommandMaxOutputBytes,
        maxPixels: config.mediaMaxPixels, maxDurationSeconds: config.mediaMaxDurationSeconds })
      scope.effect(() => async () => { await importer.dispose(); await media.dispose() }, 'muse-account: settle company media')
      mountMuseMediaTools(scope, media, importer)
    }).await()
  }
  const generationAccount = { baseUrl, sessionFile: join(accountHome, 'session.json'),
    requestTimeoutMs: config.generationRequestTimeoutMs, uploadTimeoutMs: config.generationUploadTimeoutMs,
    portraitSubmitTimeoutMs: config.generationPortraitSubmitTimeoutMs, maxReplyBytes: config.generationMaxReplyBytes,
    maxImageBytes: config.generationMaxImageBytes, maxVideoBytes: config.generationMaxVideoBytes }
  const history = config.generationHistory === 'off' ? undefined : await mountGenerationHistory(ctx, config.generationHistory, {
    ...(config.accountPinFile === undefined ? {} : { pin: { file: config.accountPinFile, gateway } }),
    account: generationAccount, folder: join(runtimeHome, 'generation', 'batches'), capFallbackPercent: config.videoCapFallbackPercent,
    assets: config.assetCard, save: { directory: config.generationDirectory, maxDownloadBytes: config.generationMaxDownloadBytes,
      downloadTimeoutMs: config.generationDownloadTimeoutMs, concurrency: config.generationConcurrency },
  })
  let generation: MuseGenerationClient | undefined
  let videoBatches: MuseVideoBatches | undefined
  if (config.generationTools) {
    // Saving results checks the Session's file policy, and putting sound back runs FFmpeg through the subprocess service.
    if (ctx.get('subprocess') === undefined || ctx.get('sandboxPolicy') === undefined) {
      throw Error('muse-account: generationTools requires subprocess and sandboxPolicy providers')
    }
    const client = new MuseGenerationClient(generationAccount)
    generation = client
    const uploads = new MuseGenerationUploads(client)
    // Batches run in the background of this plugin scope; a batch still running when it unloads becomes interrupted.
    const batches = config.videoGeneration ? new MuseVideoBatches({ client, folder: join(runtimeHome, 'generation', 'batches'),
      maxEpisodes: config.videoBatchMaxEpisodes, maxShots: config.videoBatchMaxShots, concurrency: config.videoBatchConcurrency,
      pollMs: config.videoBatchPollMs, capFallbackPercent: config.videoCapFallbackPercent,
      stoppedShownMs: config.videoBatchStoppedShownMs,
      upload: async (cwd, path, signal) => await uploads.upload(cwd, path, 'image', signal),
      notify: videoBatchNotifier(ctx),
      botOf: sessionId => callBotOf(ctx, sessionId),
      detach: async (operation) => {
        const agents = ctx.get('agents')
        await (agents === undefined ? operation() : agents.withoutInitiator(operation))
      },
      warn: (message, error) => { ctx.logger.warn(message, error) } }) : undefined
    if (batches !== undefined) {
      await batches.load()
      videoBatches = batches
      ctx.effect(() => async () => { await batches.dispose() }, 'muse-account: interrupt video batches')
      await tellInterruptedVideoBatches(ctx, batches)
    }
    const generationDependencies = ['subprocess', 'sandboxPolicy', 'tools']
    if (ctx.get('sandbox') !== undefined) generationDependencies.push('sandbox')
    try {
      await ctx.inject(generationDependencies, (scope) => {
        const generated = mountMuseGenerationTools(scope, client, uploads, { imageFamily: config.generationImageFamily,
          imageWaitMs: config.generationImageWaitMs, pollMs: config.generationPollMs, jobWaitMs: config.generationJobWaitMs,
          maxItems: config.generationMaxItems, concurrency: config.generationConcurrency,
          directory: config.generationDirectory, maxDownloadBytes: config.generationMaxDownloadBytes,
          downloadTimeoutMs: config.generationDownloadTimeoutMs, ffmpegPath: config.mediaFfmpegPath, ffprobePath: config.mediaFfprobePath,
          commandTimeoutMs: config.mediaVerifyTimeoutMs, graceMs: config.mediaCommandGraceMs,
          maxOutputBytes: config.mediaCommandMaxOutputBytes, videoGeneration: batches !== undefined })
        if (batches !== undefined) {
          mountMuseVideoTools(scope, batches, { maxEpisodes: config.videoBatchMaxEpisodes, maxShots: config.videoBatchMaxShots },
            generated.save)
        }
        // Reading video projects and recording 剧变 clips cost nothing.
        mountMuseVideoProjectTools(scope, client)
        scope.effect(() => scope.provide('museVideoProjects', videoProjectReader(client)), 'muse-account: video project reader')
        if (config.assetCard) {
          mountMuseAssetManifest(scope, generated.images, {
            batches: { redos: config.assetRedoLimit, notify: assetBatchNotifier(ctx) },
            pollMs: config.generationPollMs, followMs: config.assetCardFollowMs,
            ...(config.assetCardPortraits && batches !== undefined ? { portraits: { service: gatewayPortraits(client, uploads),
              concurrency: config.assetCardPortraitConcurrency, checkMs: config.assetCardPortraitCheckMs } } : {}),
          })
        }
      }).await()
    } catch (error) {
      // Another plugin can own a tool name such as image_generate; sign-in, models and speech must not depend on these tools.
      ctx.logger.warn('Muse generation tools are unavailable in this Host; account sign-in and models are unaffected.', error)
    }
  }
  if (config.douyinDownloadTool) {
    const station = new MuseDouyinStationClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), path: config.douyinStationPath,
      requestTimeoutMs: config.douyinRequestTimeoutMs, linkTimeoutMs: config.douyinLinkTimeoutMs,
      maxReplyBytes: config.douyinMaxReplyBytes, listLimit: config.douyinListLimit })
    ctx.effect(() => () => station.dispose(), 'muse-account: settle data-station Douyin requests')
    mountMuseDouyinTools(ctx, station, { maxWaitSeconds: config.douyinMaxWaitSeconds, pollIntervalMs: config.douyinPollIntervalMs })
  }
  const asr = new MuseAsrClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.asrRequestTimeoutMs,
    uploadIdleTimeoutMs: config.asrUploadIdleTimeoutMs, queryTimeoutMs: config.asrQueryTimeoutMs })
  const models = new MuseModels(ctx, { baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.requestTimeoutMs,
    preserveAccountHome: config.runtimeHome !== undefined,
    ...(config.refreshOnDemand && resolve(runtimeHome) !== resolve(accountHome)
      ? { cli: { gateway, pinFile: config.accountPinFile } } : {}),
    excludedModelPrefixes: config.excludedModelPrefixes, excludedModels: config.excludedModels, textOnlyModels: config.textOnlyModels,
    excludedProviderIds: config.excludedProviderIds, hiddenProviderIds: config.hiddenProviderIds,
    visibleModels: config.visibleModels,
    ...(config.modelRequestImageMaxBytes === undefined ? {} : { modelRequestImageMaxBytes: config.modelRequestImageMaxBytes }),
    ...(config.modelStreamIdleTimeoutMs === undefined ? {} : { modelStreamIdleTimeoutMs: config.modelStreamIdleTimeoutMs }),
    ...(config.modelRetryPolicy === undefined ? {} : { modelRetryPolicy: config.modelRetryPolicy }) })
  let remote: MuseDesktopRemote | undefined
  if (config.remoteAccess) {
    const bridge = ctx.get('museDesktopBridge')
    const connection = ctx.get('connection')
    const webServer = ctx.get('webServer')
    if (bridge === undefined || connection === undefined || webServer === undefined) {
      throw Error('muse-account: remoteAccess requires museDesktopBridge, connection and webServer providers')
    }
    remote = new MuseDesktopRemote({
      baseUrl, sessionFile: join(accountHome, 'session.json'), deviceFile: join(runtimeHome, 'desktop-device.json'), bridge,
      chunkBytes: config.remoteChunkBytes, ackTimeoutMs: config.remoteAckTimeoutMs,
      reconnectMaxIntervalMs: config.remoteReconnectMaxIntervalMs,
      reconnectMinIntervalMs: config.remoteReconnectMinIntervalMs,
      deadAfterMs: config.remoteDeadAfterMs,
      rejectedRetryMs: config.remoteRejectedRetryMs,
      ...(config.remoteDeviceName === undefined ? {} : { deviceName: config.remoteDeviceName }),
      admit: session => controller.admits(session),
      localAuthorization: async () => {
        const port = webServer.port
        if (port === undefined) throw Error('muse-account: local Host is not listening')
        // Connect where the Host listens: loopback on a desktop, a private network address on a cloud host.
        if (webServer.protocol !== 'http:') throw Error('muse-account: remoteAccess requires a plain HTTP local Host')
        const urlHost = bindUrlHost(webServer.host)
        if (urlHost === undefined) throw Error('muse-account: the local Host address cannot be named in a URL')
        const bootstrap = connection.authenticatedUrl(`http://${urlHost}:${port}`)
        const response = await fetch(bootstrap, { redirect: 'manual', signal: AbortSignal.timeout(config.requestTimeoutMs) })
        const cookie = response.headers.getSetCookie().map(header => header.split(';', 1)[0]).join('; ')
        await response.body?.cancel()
        if (response.status >= 400 || cookie.length === 0) throw Error('muse-account: local Host authorization failed')
        return { host: normalizeBindAddress(webServer.host), port, cookie }
      },
      onState: (state) => {
        if (state !== 'rejected') return
        ctx.logger.warn('Muse desktop connection was rejected; verify your account and connected computer.')
        ctx.emit('muse-account/desktop-refused')
      },
    })
    const owned = remote
    ctx.effect(() => () => owned.dispose(), 'muse-account: desktop connection')
  }
  ctx.effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let closed = false
    const refresh = async (): Promise<void> => {
      try { await models.refresh() } catch (_error) { ctx.logger.warn('Muse model catalog is unavailable; open account settings to retry.') }
      try { await remote?.refresh() } catch (_error) { ctx.logger.warn('Muse desktop connection is unavailable; open account settings to retry.') }
      if (!closed) { timer = setTimeout(() => { void refresh() }, config.modelRefreshMs); timer.unref() }
    }
    if (!config.refreshOnDemand) void refresh()
    return async () => { closed = true; clearTimeout(timer); await models.dispose() }
  })
  const feedback = new MuseFeedbackClient({ baseUrl, sessionFile: join(accountHome, 'session.json'),
    requestTimeoutMs: config.requestTimeoutMs, excerptChars: config.feedbackExcerptChars,
    readMessages: request => ctx.sessions.get(request.sessionId)?.deriveMessages(),
    secrets: () => feedbackSecrets(ctx) })
  if (config.feedbackTools) mountMuseFeedbackTools(ctx, feedback,
    { timeoutMs: config.requestTimeoutMs, graceMs: config.mediaCommandGraceMs })
  const voiceSlots = new MuseVoiceSlotsClient({ baseUrl, sessionFile: join(accountHome, 'session.json'),
    requestTimeoutMs: config.requestTimeoutMs })
  const browserLogin = new MuseBrowserLogin({ baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.requestTimeoutMs,
    viaWebsite: config.browserLoginViaWebsite,
    ...(config.accountPinFile === undefined ? {} : { accountPinFile: config.accountPinFile }), ...computersPage })
  ctx.effect(() => () => browserLogin.dispose(), 'muse-account: browser login')
  let data: MuseDataStationClient | undefined
  if (config.dataStation) {
    const station = new MuseDataStationClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), path: config.dataStationPath,
      requestTimeoutMs: config.dataRequestTimeoutMs, maxReplyBytes: config.dataMaxReplyBytes })
    ctx.effect(() => () => { station.dispose() }, 'muse-account: stop data-station reads')
    mountMuseDataTools(ctx, station, {
      pageSize: config.dataSearchPageSize, now: () => new Date(), dataStationRank: config.dataStationRank,
    })
    mountMuseNovelTool(ctx, station, NOVEL_WAIT)
    provideMuseHongguoTitles(ctx, station, config.dataSearchPageSize)
    data = station
  }
  let admin: MuseAdminConsoleClient | undefined
  if (config.adminConsole) {
    const company = new MuseAdminConsoleClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), path: config.adminConsolePath,
      requestTimeoutMs: config.adminRequestTimeoutMs })
    ctx.effect(() => () => { company.dispose() }, 'muse-account: stop company-console reads')
    admin = company
  }
  // One read of the 考题 fingerprint file for every path that checks what a Bot writes or sends.
  const examCheck = config.knowledgeGuard === undefined ? undefined : createExamTextCheck(ctx, config.knowledgeGuard.fingerprints)
  let revokeDesktop: (() => void) | undefined
  if (needsConsole) {
    const console_ = new MuseConsoleClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), consolePath: config.adminConsolePath,
      requestTimeoutMs: config.adminRequestTimeoutMs })
    revokeDesktop = () => {
      console_.loginChanged()
      const sessions = ctx.get('sessionController')
      if (typeof sessions?.revokeDesktopTurns === 'function') sessions.revokeDesktopTurns()
    }
    ctx.effect(() => () => { console_.dispose() }, 'muse-account: stop console ability calls')
    if (config.consoleTools) {
      mountMuseConsoleTools(ctx, console_, !config.dataStation || config.dataStationRank)
      mountMuseCliTurns(ctx, console_, { directory: join(runtimeHome, 'cli') })
      mountMuseScriptHandIn(ctx, console_, { roots: config.scriptHandInRoots, examCheck })
      mountMuseScriptFetch(ctx, console_)
      mountMuseReleaseStore(ctx, console_)
      provideMuseConsoleSession(ctx, baseUrl, join(accountHome, 'session.json'))
    }
    const company = config.knowledgeSkills?.desktopMcp ? desktopKnowledge(ctx, console_) : undefined
    if (config.knowledgeTool) mountMuseKnowledgeTool(ctx, console_, company)
    if (config.knowledgeSkills !== undefined) {
      const settings = config.knowledgeSkills
      await ctx.inject(['skills', 'agents'], (scope) => { mountMuseKnowledgeSkills(scope, console_, settings, company) })
    }
  }
  if (config.knowledgeGuard !== undefined && examCheck !== undefined) mountKnowledgeGuard(ctx, config.knowledgeGuard.root, examCheck)
  let generationRecords: Pick<MuseGenerationRecordsClient, 'records'> | undefined
  if (config.generationRecords) {
    const reads = new MuseGenerationRecordsClient({ baseUrl, sessionFile: join(accountHome, 'session.json'),
      consolePath: config.adminConsolePath, requestTimeoutMs: config.adminRequestTimeoutMs })
    ctx.effect(() => () => { reads.dispose() }, 'muse-account: stop generation reads')
    generationRecords = history === undefined ? reads : history.guardRecords(reads)
  }
  let connectors: MuseConnectorClient | undefined
  let jubianConsole: MuseJubianConsoleSync | undefined
  if (config.connectors) {
    const client = new MuseConnectorClient({ baseUrl, sessionFile: join(accountHome, 'session.json'),
      requestTimeoutMs: config.connectorRequestTimeoutMs, maxReplyBytes: config.connectorMaxReplyBytes })
    ctx.effect(() => () => { client.dispose() }, 'muse-account: stop connector reads')
    const sessionFile = join(accountHome, 'session.json')
    const spend = new MuseNexusSpend(client, { directory: join(runtimeHome, 'connectors', 'nexus'), settledTtlMs: config.nexusSettledTtlMs,
      fetchDaysPerQuery: config.nexusFetchDaysPerQuery,
      account: async () => { const session = await readMuseSession(sessionFile, baseUrl); return session === null ? null : `${baseUrl}\n${session.username}` } })
    // A sign-in, sign-out or switch of account drops every cached day, so the next person starts empty.
    ctx.on('muse-account/session-changed', () => { spend.clear().catch((error: unknown) => { ctx.logger.warn('Muse drama spend cache could not be cleared', error) }) })
    const tokenInChat = config.connectorTokenSave !== undefined
    mountMuseConnectorTools(ctx, spend, client, {
      scriptDirectory: config.connectorScriptDirectory, maxScriptBytes: config.connectorMaxScriptBytes,
      maxScriptFiles: config.connectorMaxScriptFiles, downloadTimeoutMs: config.connectorDownloadTimeoutMs, tokenInChat })
    mountMuseShellUploadTool(ctx, client,
      { partConcurrency: config.connectorUploadPartConcurrency, putTimeoutMs: config.connectorUploadPutTimeoutMs, tokenInChat })
    connectors = client
    if (config.jubianConsoleTokenRef !== undefined) {
      jubianConsole = new MuseJubianConsoleSync(ctx, client,
        { tokenRef: config.jubianConsoleTokenRef, refreshIntervalMs: config.jubianConsoleRefreshMs,
          now: () => performance.now(), wall: () => Date.now() })
    }
    if (config.connectorTokenSave === 'own-session') {
      const tokenRef = config.jubianConsoleTokenRef
      await mountMuseConnectorTokenTool(ctx, { client,
        ...jubianConsole === undefined || tokenRef === undefined ? {} : { jubian: { tokenRef, copy: jubianConsole } } })
    }
  }
  let administrators: MuseAdministratorsClient | undefined
  if (config.administrators) {
    const roles = new MuseAdministratorsClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.adminRequestTimeoutMs })
    ctx.effect(() => () => { roles.dispose() }, 'muse-account: stop administrator changes')
    administrators = roles
  }
  const credit = new MuseCreditClient({ baseUrl, sessionFile: join(accountHome, 'session.json'), requestTimeoutMs: config.requestTimeoutMs })
  ctx.effect(() => () => { credit.dispose() }, 'muse-account: stop money ledger calls')
  const service = ctx.plugin(MuseAccountService, { controller, loginIdentity: () => controller.loginIdentity(),
    ...(revokeDesktop === undefined ? {} : { desktopLogin: { initial, observe, revoke: revokeDesktop } }),
    browserLogin, asr, models, feedback, voiceSlots, credit,
    ...(remote === undefined ? {} : { remote }), ...(data === undefined ? {} : { data }), ...(admin === undefined ? {} : { admin }),
    ...(administrators === undefined ? {} : { administrators }), ...(generationRecords === undefined ? {} : { generationRecords }),
    ...(history === undefined ? {} : { generation: history.generation, videoBatchHistory: history.videoBatchHistory }),
    ...(generation === undefined ? {} : { generation }), ...(videoBatches === undefined ? {} : { videoBatches }),
    ...(connectors === undefined ? {} : { connectors }), ...(jubianConsole === undefined ? {} : { jubianConsole }) })
  await service.await()
}
