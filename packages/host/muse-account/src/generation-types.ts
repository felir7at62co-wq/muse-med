/** Account-authorized generation requests, job receipts and result references relayed by the Muse gateway. */
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { MuseGenerationJobView, MuseGenerationStats, MuseImageSpec, MuseVideoModelView, MuseVideoPriceView } from './types.ts'

/** Gateway-owned generation job identity; it is never the supplier's task ID. */
export type MuseGenerationJobId = Branded<'MuseGenerationJobId'>

/** Stable submission key; the gateway answers the same key with identical content with the original receipt. */
export type MuseGenerationRequestId = Branded<'MuseGenerationRequestId'>

/** Opaque storage reference for an uploaded input or a generated output; it is never a URL. */
export type MuseGenerationRef = Branded<'MuseGenerationRef'>

/** Gateway ID (`c_…`) of a face image registered as a 剧变 portrait; a video names it as `portrait:<id>` in `refs` or `first_frame`. */
export type MusePortraitId = Branded<'MusePortraitId'>

/** Native video project identity; independent of its editable display name. */
export type MuseVideoProjectId = Branded<'MuseVideoProjectId'>

/** Native video episode identity; independent of its episode number. */
export type MuseVideoEpisodeId = Branded<'MuseVideoEpisodeId'>

/** Native video shot identity; independent of its prompt and current position. */
export type MuseVideoShotId = Branded<'MuseVideoShotId'>

/** Native video clip identity. */
export type MuseVideoClipId = Branded<'MuseVideoClipId'>

/** Originally checked video target, readable only with current project permission; absence means unknown. */
export interface MuseGenerationClipTarget {
  readonly project_id: MuseVideoProjectId
  readonly episode_id: MuseVideoEpisodeId
  readonly shot_ids: readonly MuseVideoShotId[]
}

/** Paid operations relayed by the gateway. */
export type MuseGenerationKind = 'image' | 'video' | 'upscale' | 'erase'

/** Job lifecycle; `uncertain` requires checking the original before any new submission. */
export type MuseGenerationState = 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'uncertain'

/** Sanitized facts about one video failure; null means the supplier did not provide that fact. */
export interface MuseVideoFailureDiagnostic {
  readonly code: string
  readonly stage: 'host_upload' | 'gateway_submit' | 'supplier_submit' | 'supplier_status' | 'output_storage' | 'unknown'
  readonly admission: 'not_sent' | 'refused' | 'accepted' | 'unknown'
  readonly evidence: 'host' | 'gateway_refusal' | 'transport' | 'supplier_http' | 'supplier_status' | 'gateway_storage' | 'stored_job'
  readonly http_status: number | null
  readonly provider_code: 'OutputVideoSensitiveContentDetected' | 'content_policy_violation' | 'insufficient_user_quota'
    | 'upstream_text_reply' | 'InvalidParameter' | 'InvalidParameterValue' | 'RateLimitExceeded' | null
  readonly parameter: 'duration' | 'duration_sec' | 'resolution' | 'ratio' | 'generate_audio' | 'audio' | 'prompt' | 'content' | 'refs' | 'first_frame' | null
  readonly retryable: boolean | null
  readonly retry_after_seconds: number | null
  /** Supplier-reported usage, when supplied; a null is not zero. */
  readonly supplier_usage_tokens: number | null
  readonly supplier_charge: 'recorded' | 'not_applicable' | 'unknown'
}

/** Media kind of one uploaded input or generated output. */
export type MuseGenerationMediaType = 'image' | 'video'

/** Money in fen as far as it is known; `fen` is null while the price is unknown, never 0 for unknown. */
export interface MuseGenerationCost {
  readonly fen: number | null
  /** The same amount in yuan with two decimals, as text. */
  readonly yuan?: string | null | undefined
  readonly state: 'exact' | 'estimated' | 'unpriced'
  /** How the price was worked out, for example the model and its token counts. */
  readonly basis?: string | undefined
}

/** One generated file, identified only by its reference. */
export interface MuseGenerationOutput {
  readonly ref: MuseGenerationRef
  readonly type: MuseGenerationMediaType
  readonly w?: number | undefined
  readonly h?: number | undefined
  /** Duration in seconds for video. */
  readonly sec?: number | undefined
}

/** Account-owned job as reported by the gateway. */
export interface MuseGenerationJob extends Pick<MuseGenerationJobView, 'progress' | 'submission' | 'provider_observation'> {
  /** MediaKit provider acceptance and the count of earlier items still in the live queue. */
  readonly media_queue?: MuseMediaQueue | undefined
  readonly job_id: MuseGenerationJobId
  readonly request_id?: MuseGenerationRequestId | undefined
  readonly kind: MuseGenerationKind
  readonly state: MuseGenerationState
  /** `hint` names the logical image model after a named image model's supplier failed; `alternatives` lists other video models. */
  readonly error?: {
    readonly kind: string
    readonly text: string
    readonly diagnostic?: MuseVideoFailureDiagnostic | undefined
    readonly hint?: string | undefined
    readonly alternatives?: readonly MuseGenerationAlternative[] | undefined
  } | undefined
  readonly outputs: readonly MuseGenerationOutput[]
  /** Stored head of the prompt (one job) or its preview (list rows). */
  readonly prompt?: string | undefined
  readonly model?: string | null | undefined
  readonly project?: string | null | undefined
  readonly purpose?: MuseGenerationPurpose | null | undefined
  readonly episode?: number | null | undefined
  /** Checked target IDs, not a registered clip or proof that a video was made. */
  readonly clip_target?: MuseGenerationClipTarget | undefined
  /** Original request facts recorded for this account; null fields were not verified. */
  readonly input_snapshot?: {
    readonly reference_ids: readonly MuseGenerationRef[] | null
    readonly first_frame_known: boolean
    readonly first_frame_id: MuseGenerationRef | null
    readonly parameters: {
      readonly duration_sec: number | null
      readonly resolution: string | null
      readonly ratio: string | null
      readonly audio: boolean | null
    }
    readonly clip_id: MuseVideoClipId | null
    readonly prompt_sha256: string | null
    readonly asset_versions: ReadonlyArray<{ readonly version: number | null; readonly ref: MuseGenerationRef | null }> | null
  } | undefined
  readonly cost?: MuseGenerationCost | undefined
  /** Channels tried before the one that produced the result. */
  /** `possible_double_charge` marks an attempt whose supplier may have charged although it gave no result. */
  readonly attempts?: ReadonlyArray<{
    readonly model: string
    readonly error_kind: string
    readonly possible_double_charge?: boolean | undefined
  }> | undefined
  readonly started_at?: string | null | undefined
  readonly finished_at?: string | null | undefined
}

/** Submission acknowledgement; a receipt for a reused key is the original job. */
export interface MuseGenerationReceipt {
  /** The authenticated caller's MediaKit capacity snapshot on receipt. */
  readonly media_capacity?: MuseMediaCapacity | undefined
  /** Present for MediaKit tasks while their queue and provider state are observable. */
  readonly media_queue?: MuseMediaQueue | undefined
  readonly job_id: MuseGenerationJobId
  readonly request_id: MuseGenerationRequestId
  readonly state: MuseGenerationState
}

/** Price the gateway expects for one submission. */
export interface MuseGenerationQuote {
  readonly fen: number | null
  readonly yuan?: string | null | undefined
  readonly basis: string
  /** The model the gateway will try first. */
  readonly model?: string | undefined
  /**
   * The most the item can be charged, equal to `fen` when that is known; absent from a gateway without caps, null when it
   * could not work one out.
   */
  readonly cap_fen?: number | null | undefined
  /** `cap_fen` in yuan with two decimals, as text. */
  readonly cap_yuan?: string | null | undefined
  /** The source video's length in seconds that the gateway quoted an upscale or erase by; the charge follows the supplier's output. */
  readonly source_seconds?: number | undefined
}

/** Aspect ratios a generation request may name; suppliers may support a subset. */
export type MuseGenerationRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '9:16' | '16:9' | '21:9'

/** Image size classes a request may name; the gateway makes 1K when a request names none. */
export type MuseImageResolution = '1K' | '2K' | '4K'

/** Normalized rectangle with each value in 0..1, measured from the top-left corner. */
export interface MuseGenerationRegion {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** Inputs shared by every submission. */
/** What a generated result is for, recorded with the job so the console can tell asset images from shots and posters. */
export type MuseGenerationPurpose = 'asset' | 'shot' | 'poster' | 'other'

/** Inputs shared by every submission. Every field is part of the request a key is bound to. */
interface MuseGenerationCommon {
  /** Drama title recorded with the job; the gateway does not verify it. */
  readonly project?: string
  readonly model?: string
  readonly purpose?: MuseGenerationPurpose
  /** Episode number, 1–10000. */
  readonly episode?: number
}

/** One image prompt; `count` asks for several images from the same prompt. */
export interface MuseImageRequest extends MuseGenerationCommon {
  readonly prompt: string
  readonly refs?: readonly MuseGenerationRef[]
  readonly ratio?: MuseGenerationRatio
  readonly resolution?: MuseImageResolution
  readonly count?: number
  /** Earlier output this request revises. */
  readonly based_on?: MuseGenerationRef
}

/** One video clip. */
export interface MuseVideoRequest extends MuseGenerationCommon {
  readonly prompt: string
  readonly refs?: readonly MuseGenerationRef[]
  readonly first_frame?: MuseGenerationRef
  readonly ratio?: MuseGenerationRatio
  readonly duration_sec?: number
  readonly resolution?: string
  /**
   * Sound as a batch shot's earlier request carried it, present only when that request is sent again unchanged to read an
   * uncertain shot back; new requests leave sound to the model, which makes it with the picture.
   */
  readonly audio?: boolean
  readonly based_on?: MuseGenerationRef
  /** Confirmed quote for submission, including an unpriced `null`; ignored when quoting or recovering an accepted request. */
  readonly expected_quote_fen?: number | null
  /**
   * The person confirmed on the money card that the failed portraits this clip names fall back to their original images; without
   * it such a submission is refused with `portrait-fallback-unconfirmed`. Like `expected_quote_fen`, it is not part of the request
   * a key is bound to.
   */
  readonly confirm_portrait_fallback?: true
}

/** Video upscale of one stored source. */
export interface MuseUpscaleRequest extends MuseGenerationCommon {
  readonly source: MuseGenerationRef
  readonly resolution?: string
  /** Length in seconds of the uploaded source file as read on this computer, at most 3 decimals; absent when not read. */
  readonly source_seconds?: number
  /** Frame rate of the uploaded source file's first video stream as read on this computer, at most 3 decimals; absent when not read. */
  readonly source_fps?: number
}

/** Burned-in subtitle removal from one stored source; omission of `region` asks the supplier to find the text. */
export interface MuseEraseRequest extends MuseGenerationCommon {
  readonly source: MuseGenerationRef
  readonly region?: MuseGenerationRegion
  /** Length in seconds of the uploaded source file as read on this computer, at most 3 decimals; absent when not read. */
  readonly source_seconds?: number
}

/** Request body by operation. */
export interface MuseGenerationRequests {
  readonly image: MuseImageRequest
  readonly video: MuseVideoRequest
  readonly upscale: MuseUpscaleRequest
  readonly erase: MuseEraseRequest
}

/** Filters for the caller's own job list; the gateway decides whether `who` may be read. */
export interface MuseGenerationListQuery {
  readonly state?: MuseGenerationState
  readonly kind?: MuseGenerationKind
  readonly from?: string
  readonly to?: string
  readonly cursor?: string
  readonly q?: string
  readonly who?: string
  readonly project?: string
  readonly limit?: number
}

/** One list page; a page may hold fewer rows than asked while `next` continues the search. */
export interface MuseGenerationPage {
  readonly items: readonly MuseGenerationJob[]
  readonly next: string | null
  /** The time range the gateway actually searched. */
  readonly window?: { readonly from: string; readonly to: string } | undefined
}

/** How a model is priced; `yuan_per_unit` is null while the price is unknown. */
export type MuseGenerationPrice = MuseVideoPriceView

/** One exact model the person may name, with its options and its status from the latest real call. */
export type MuseGenerationModel = MuseVideoModelView

/** Exact models of one kind; images also have a logical model that walks its channel chain. */
export interface MuseGenerationModelFamily {
  readonly logical?: {
    readonly id: string
    readonly chain: readonly string[]
    /** The channel that last succeeded; the chain starts there. */
    readonly current?: string | null | undefined
    readonly cooldown_min?: number | undefined
  } | undefined
  readonly models: readonly MuseGenerationModel[]
  /**
   * Images only: when the gateway last read 剧变's image catalogue, which opens the catalogue sizes in each model's `specs`,
   * and why it has no reading when it has none.
   */
  readonly catalog?: { readonly read_at: string | null; readonly reason?: string | undefined } | undefined
  /** The gateway's remark on this kind's resolutions, such as which one is cheap and usual; at most 200 characters. */
  readonly resolution_note?: string | undefined
}

/** Another model usable now, offered after the named video model's supplier failed. */
export interface MuseGenerationAlternative {
  readonly id: string
  readonly price?: MuseGenerationPrice | undefined
  readonly status?: 'available' | 'failing' | 'unknown' | undefined
  /** The gateway's note on how this model's results compare with the other models', at most 400 characters. */
  readonly quality?: string | undefined
  /** What the gateway measured for this model. */
  readonly stats?: MuseGenerationStats | undefined
  /** Aspect ratios this image model makes, as the gateway's model list gives them. */
  readonly ratios?: readonly string[] | undefined
  /** Images per prompt this image model makes, as the gateway's model list gives them. */
  readonly counts?: readonly number[] | undefined
  /** Every size this image model offers, available or not, as the gateway's model list gives them. */
  readonly specs?: readonly MuseImageSpec[] | undefined
}

/** One batch entry for a video price estimate. */
export interface MuseVideoEstimateItem {
  readonly model: string
  readonly resolution?: string
  readonly ratio?: MuseGenerationRatio
  readonly duration_sec: number
  readonly shots: number
  /** Portraits the entry's clips name, each once and at most the model's reference image count. */
  readonly portraits?: readonly MusePortraitId[]
}

/** Total and per-item video price; null where a price cannot be worked out. */
export interface MuseVideoEstimate {
  readonly fen: number | null
  readonly yuan?: string | null | undefined
  /** The most the whole estimate can be charged, in fen; absent from a gateway without caps, null when it could not tell. */
  readonly cap_fen?: number | null | undefined
  readonly basis: string
  readonly items: ReadonlyArray<{
    readonly fen: number | null
    readonly yuan?: string | null | undefined
    readonly cap_fen?: number | null | undefined
    readonly basis: string
  }>
  /** Portraits the entries name whose enrolment failed, each once; absent when there are none. */
  readonly portrait_fallback?: readonly MusePortraitFallback[] | undefined
}

/** Where a portrait's enrolment stands: `pending` until 剧变 enrols it during the first video that names it, then `active` or `failed`. */
export type MusePortraitStatus = 'pending' | 'active' | 'failed'

/** One portrait as the gateway reports it. */
export interface MusePortrait {
  readonly char_id: MusePortraitId
  readonly status: MusePortraitStatus
  /** 剧变's reason, given with `failed`. */
  readonly fail_reason?: string | undefined
  /** When the gateway last read the state from 剧变, ISO 8601; null before its first read. */
  readonly checked_at: string | null
}

/**
 * A portrait whose enrolment failed, named before a video uses it: 剧变 then sends the original image, which moderation may
 * refuse at no charge.
 */
export interface MusePortraitFallback {
  readonly char_id: MusePortraitId
  readonly fail_reason?: string | undefined
  /** The gateway's sentence for the money card. */
  readonly text: string
}

/**
 * A Bot's saved default video settings, used where a call names no model or resolution; `resolution` absent is the model's
 * default. `seconds: 'script'` takes each shot's own length from its shot script; a number gives every shot without its own
 * length that many seconds.
 */
export interface MuseVideoSettings {
  readonly model: string
  readonly resolution?: string | undefined
  readonly ratio?: MuseGenerationRatio | undefined
  readonly seconds: 'script' | number
  /** ISO 8601 time of the last save. */
  readonly saved_at: string
}

/**
 * What was picked for a Bot's video settings, through `video_settings` set, a card or the Bot's details. Fields left out keep
 * their saved value where the model offers it; a saved fixed length outside the model's lengths returns to `script`.
 */
export interface MuseVideoSettingsChoice {
  readonly model: string
  readonly resolution?: string | undefined
  readonly ratio?: string | undefined
  readonly seconds?: 'script' | number | undefined
}

/** Host-owned identity of one video batch: `vb` and 10 lowercase hexadecimal digits. */
export type MuseVideoBatchId = Branded<'MuseVideoBatchId'>

/** Batch lifecycle; `awaiting` is a quoted plan nobody confirmed yet, `interrupted` a running batch the Host stopped. */
export type MuseVideoBatchState = 'awaiting' | 'running' | 'stopped' | 'done' | 'interrupted'

/** One shot's progress; `queued` is not submitted yet and `uncertain` may have been accepted. */
export type MuseVideoShotState = 'queued' | 'running' | 'done' | 'failed' | 'uncertain'

/** Why a batch stopped submitting. */
export type MuseVideoBatchStopReason = 'failed' | 'uncertain' | 'over-estimate' | 'stopped-by-person' | 'interrupted'

/** Parameters every shot of a batch is submitted with; null leaves the choice to the model. */
export interface MuseVideoBatchParams {
  readonly model: string
  readonly resolution: string | null
  readonly ratio: MuseGenerationRatio | null
}

/** Why and where a batch stopped, with the gateway's own sentence and the models it offers instead. */
export interface MuseVideoBatchStop {
  readonly reason: MuseVideoBatchStopReason
  readonly episode?: string | undefined
  readonly shot?: string | undefined
  readonly job_id?: MuseGenerationJobId | undefined
  /** For a failed job, the gateway's failure kind, such as `content_rejected` when the supplier's content review refused the shot. */
  readonly kind?: string | undefined
  readonly text?: string | undefined
  readonly hint?: string | undefined
  readonly alternatives?: readonly MuseGenerationAlternative[] | undefined
  /** For a failed shot, what it cost in fen as the gateway reported it: 0 when nothing was charged, null when unknown. */
  readonly cost_fen?: number | null | undefined
}

/** Shot counts by progress, with the seconds they add up to. */
export interface MuseVideoBatchCounts {
  readonly shots: number
  readonly seconds: number
  readonly done: number
  readonly running: number
  readonly queued: number
  readonly failed: number
  readonly uncertain: number
}

/** One episode of a batch; `estimate_fen` is null while any of its shots cannot be priced. */
export interface MuseVideoBatchEpisode extends MuseVideoBatchCounts {
  readonly episode: string
  readonly estimate_fen: number | null
  readonly spent_fen: number
}

/** One shot of an episode, identified by its label and its place in the batch. */
export interface MuseVideoBatchShot {
  readonly shot: string
  readonly seq: number
  readonly state: MuseVideoShotState
  readonly job_id?: MuseGenerationJobId | undefined
  readonly request_id?: MuseGenerationRequestId | undefined
  readonly clip_target?: MuseGenerationClipTarget | undefined
  readonly failure?: {
    readonly kind: string
    readonly text: string
    readonly diagnostic?: MuseVideoFailureDiagnostic | undefined
  } | undefined
  readonly seconds: number
  readonly outputs?: ReadonlyArray<{ readonly ref: MuseGenerationRef; readonly sec?: number | undefined }> | undefined
  /** Actual cost when the gateway reported one. */
  readonly cost_fen?: number | undefined
  /** Known cost of this shot's earlier failed attempts, present when it is above 0. */
  readonly earlier_fen?: number | undefined
  /** Set on every uncertain shot: the gateway may have accepted and charged it although its result is not known. */
  readonly possibly_charged?: true | undefined
  /** Progress the supplier last reported while the shot runs, 0 to 1; present only when it reported one. */
  readonly progress?: number | undefined
  /** Times of the shot's latest request, present once it was sent. */
  readonly timing?: MuseVideoShotTiming | undefined
}

/**
 * Times of a shot's latest request, ISO 8601. From `sent_at` to `accepted_at` this Host waits for the gateway's receipt; from
 * `job_started_at` to `job_finished_at` the gateway and its supplier make the clip, as the gateway reported; from
 * `job_finished_at` to `ended_at` this Host has not yet read the end, at most one poll interval. A shot sent before these times
 * were kept has only the ones recorded since.
 */
export interface MuseVideoShotTiming {
  readonly sent_at?: string | undefined
  readonly accepted_at?: string | undefined
  readonly job_started_at?: string | undefined
  readonly job_finished_at?: string | undefined
  readonly ended_at?: string | undefined
}

/** A batch's estimate and the spending line it stops at. */
export interface MuseVideoBatchEstimate {
  readonly fen: number | null
  readonly yuan: string | null
  readonly state: 'estimated' | 'unpriced'
  /**
   * The spending cap (花费上限) on the money card of the latest start or resume; before a start, the cap a start card shows.
   * Null when that card had no cap.
   */
  readonly cap_fen?: number | null | undefined
  /**
   * Spending, counting the estimate of shots in flight, past which the batch stops: what was spent before the latest start
   * or resume plus `cap_fen`. Null when `cap_fen` is.
   */
  readonly stop_at_fen?: number | null | undefined
  /** `off-unpriced` when the money card had no cap, so spending never stops the batch. */
  readonly guard?: 'on' | 'off-unpriced' | undefined
}

/**
 * Read model of one batch for tools and cards: identifiers and references only, never a link.
 * `spent.state` is `final` once nothing is in flight and every done shot is exactly priced.
 * `totals.possibly_charged` counts the uncertain shots, each of which may already have been charged.
 */
export interface MuseVideoBatchView {
  readonly batch_id: MuseVideoBatchId
  readonly state: MuseVideoBatchState
  readonly project: string | null
  readonly params: MuseVideoBatchParams
  readonly episodes: readonly MuseVideoBatchEpisode[]
  readonly totals: MuseVideoBatchCounts & { readonly episodes: number; readonly possibly_charged: number }
  readonly estimate: MuseVideoBatchEstimate
  readonly spent: { readonly fen: number; readonly yuan: string; readonly state: 'final' | 'running' | 'partly-unpriced' }
  readonly stop?: MuseVideoBatchStop | undefined
  readonly started_at: string
  /** When the latest start or resume ran the batch; `started_at` for a batch written before this was kept. */
  readonly run_started_at: string
  readonly finished_at: string | null
  /**
   * For a batch named for a drama, once a shot was placed or sent without a place: how many shots have a place on the
   * drama's workbench, how many were sent without one, and the first reason.
   */
  readonly workbench?: { readonly placed: number; readonly skipped: number; readonly reason?: string } | undefined
  /** Present only when one episode was asked for. */
  readonly shots?: readonly MuseVideoBatchShot[] | undefined
}

/** Scalar changes for starting, resuming or recomputing a batch; episode labels bound a range in plan order. */
export interface MuseVideoBatchEdits {
  readonly model?: string | undefined
  readonly resolution?: string | undefined
  readonly ratio?: MuseGenerationRatio | undefined
  readonly from_episode?: string | undefined
  readonly to_episode?: string | undefined
}

/** The signed-in person's generation quota this month, as the gateway's stop list last reported it. */
export interface MuseGenerationQuota {
  readonly month: string | null
  /** Null when no quota is set for this person or no stop list is loaded. */
  readonly limit_fen: number | null
  readonly used_fen: number | null
  readonly left_fen: number | null
  /** Calls without a price this month; `used_fen` does not count them. */
  readonly unpriced: number | null
  /**
   * Whether the console enforces quotas now; false means no quota information to show and nothing is stopped for it, and
   * null means the gateway does not say.
   */
  readonly enforced: boolean | null
  readonly blocked: boolean
  readonly reason?: string | undefined
  readonly as_of: string | null
  /** The stop list is older than the gateway accepts; nobody is stopped meanwhile. */
  readonly stale: boolean
}

/** Models each operation offers. */
export interface MuseGenerationModels {
  readonly image: MuseGenerationModelFamily
  readonly video: MuseGenerationModelFamily
  /** Null while the gateway has no upscale supplier configured. */
  readonly upscale: { readonly resolutions?: readonly string[] | undefined; readonly price?: MuseGenerationPrice | undefined } | null
  /** Null while the gateway has no subtitle-erase supplier configured. */
  readonly erase: { readonly price?: MuseGenerationPrice | undefined } | null
}

/** Observed MediaKit occupancy and queue sizes with the sample time. */
export interface MuseMediaCapacity {
  readonly limit: number
  readonly occupied: number
  readonly confirmed: number
  readonly available: number
  readonly waiting: number
  readonly own_waiting: number
  readonly state: 'available' | 'full' | 'unconfirmed'
  readonly sampled_at: string
}

/** State of a specific MediaKit task visible to the caller. */
export interface MuseMediaQueue {
  readonly provider_accepted: boolean | null
  readonly earlier_waiting?: number | undefined
}

/** Prices and eligibility recorded in a shared-capacity choice. */
export interface MuseMediaOptions {
  readonly muse: MuseGenerationQuote
  readonly jubian: {
    readonly operation: 'erase_subtitle' | 'upscale'
    readonly requires_source_task: true
    readonly quote: null
  }
}

/** Bounded failures without response bodies, signed links or credentials. */
export type MuseGenerationFailure =
  | 'sign-in-required' | 'quota-exhausted' | 'upstream-unavailable' | 'request-conflict' | 'rate-limited' | 'invalid-input'
  | 'forbidden' | 'not-found' | 'not-ready' | 'gone' | 'uncertain' | 'server-not-configured' | 'invalid-response'
  | 'unavailable' | 'upload-failed' | 'file-too-large' | 'portrait-fallback-unconfirmed' | 'source-length-unknown'
  | 'mediakit-shared-capacity'

/** Origin-bound private session and explicit transport limits supplied by the product. */
export interface MuseGenerationOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Deadline for one JSON request and its complete reply. */
  readonly requestTimeoutMs: number
  /** Deadline for one direct storage upload. */
  readonly uploadTimeoutMs: number
  /** Deadline for one video submission that names a portrait, which 剧变 may enrol while the gateway waits. */
  readonly portraitSubmitTimeoutMs: number
  /** Maximum complete JSON reply accepted from the gateway. */
  readonly maxReplyBytes: number
  /** Largest image the gateway accepts for upload. */
  readonly maxImageBytes: number
  /** Largest video the gateway accepts for upload. */
  readonly maxVideoBytes: number
  readonly fetcher?: typeof fetch
}

/** Short-lived signed link for one stored file; Host-internal, never returned to a model. */
export interface MuseGenerationMediaLink {
  readonly ref: MuseGenerationRef
  readonly url: string
  readonly expires_at: number
  readonly kind: MuseGenerationMediaType
  readonly mime?: string
  readonly bytes?: number
  readonly width?: number
  readonly height?: number
  readonly duration_sec?: number
  /** False when a reduced picture was asked but storage returned the full file. */
  readonly thumb?: boolean
}

/** An output the gateway gives no link for: its code, and its sentence for the reader where it gave one. */
export interface MuseGenerationMediaRefusal {
  readonly ref: MuseGenerationRef
  readonly code: string
  readonly reason?: string
}
