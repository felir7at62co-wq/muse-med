/** Browser-safe account results; passwords and session cookies have no response field. */

import type {} from '@deepseek-ai/dsh-typert-protocol'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import type { SessionId, SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionProjectionSummaryExcluded } from '@deepseek-ai/dsh-session-projection/types'
import type { FeedbackCategory } from '@deepseek-ai/dsh-command-feedback/types'

/** Durable record ID returned by the Muse opinion inbox. */
export type MuseFeedbackId = Branded<'MuseFeedbackId'>

/** Short-lived Desktop login attempt issued by the account gateway. */
export type MuseBrowserLoginId = Branded<'MuseBrowserLoginId'>

/** Account identifier assigned by the Muse gateway. */
export type MuseAccountId = Branded<'MuseAccountId'>

/** Administrator-maintained Muse group identifier. */
export type MuseAccountGroupId = Branded<'MuseAccountGroupId'>

/** Deduplicated model request identifier in the account usage ledger. */
export type MuseAccountUsageId = Branded<'MuseAccountUsageId'>

/** Department identifier returned by Feishu organization authorization. */
export type MuseFeishuDepartmentId = Branded<'MuseFeishuDepartmentId'>

/** Time range and page for the current account's usage; omissions select 30 days and the first 50 requests. */
export interface MuseAccountDetailsRequest {
  readonly period?: 'all' | 'today' | '7d' | '30d'
  readonly offset?: number
  readonly limit?: number
  /** Opaque next-page value returned by account-data-v1 gateways. */
  readonly cursor?: string
  /** Successful account-data-v1 UTC range retained while following its cursors. */
  readonly range?: { readonly from: string; readonly to: string }
}

/** Reported token counts; input includes cached input, which is also shown separately. */
export interface MuseAccountUsageCounts {
  readonly requests: number
  readonly reportedRequests: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly totalTokens: number
  readonly cachedInputTokens: number
  readonly reasoningTokens: number
}

/** Current account profile, assigned Muse groups, and content-free model usage. */
export interface MuseAccountFullDetails {
  readonly protocol?: 'muse-account-details'
  readonly account: {
    readonly id: MuseAccountId
    readonly username: string
    readonly createdAt: string
    readonly lastLoginAt: string | null
    readonly lastActivityAt: string | null
    readonly feishuIdentities: readonly {
      readonly name: string
      readonly tenantKey: string | null
      readonly boundAt: string
      readonly lastLoginAt: string | null
      /** Omission means this identity predates organization synchronization. */
      readonly organization?: {
        readonly status: 'available' | 'permission-required' | 'unavailable'
        readonly syncedAt: string
        readonly departments: readonly {
          readonly id: MuseFeishuDepartmentId
          readonly name: string
          readonly path: string
          readonly pathIds: readonly MuseFeishuDepartmentId[]
        }[]
      }
    }[]
  }
  readonly groups: readonly { readonly id: MuseAccountGroupId; readonly name: string; readonly description: string }[]
  readonly usage: {
    readonly since: string
    readonly updatedAt: string
    readonly tracking: 'gateway-and-desktop'
    readonly summary: MuseAccountUsageCounts
    readonly byModel: readonly (MuseAccountUsageCounts & { readonly provider: string; readonly model: string })[]
    readonly byDay: readonly (MuseAccountUsageCounts & { readonly date: string })[]
    readonly pagination: { readonly offset: number; readonly limit: number; readonly total: number; readonly hasMore: boolean }
    readonly recent: readonly {
      readonly id: MuseAccountUsageId
      readonly at: string
      readonly provider: string
      readonly model: string
      readonly status: number | null
      readonly source: 'gateway-relay' | 'desktop-direct'
      readonly inputTokens: number | null
      readonly outputTokens: number | null
      readonly totalTokens: number | null
      readonly cachedInputTokens: number | null
      readonly reasoningTokens: number | null
    }[]
  }
}

/** Supplier-reported counters retained by the relay-only account-data-v1 ledger. */
export interface MuseAccountRelayTokenFields {
  readonly prompt_tokens?: number | undefined
  readonly completion_tokens?: number | undefined
  readonly total_tokens?: number | undefined
  readonly input_tokens?: number | undefined
  readonly output_tokens?: number | undefined
  readonly prompt_cache_hit_tokens?: number | undefined
  readonly prompt_cache_miss_tokens?: number | undefined
  readonly reasoning_tokens?: number | undefined
  readonly prompt_tokens_details?: {
    readonly cached_tokens?: number | undefined
    readonly audio_tokens?: number | undefined
  } | undefined
  readonly completion_tokens_details?: {
    readonly reasoning_tokens?: number | undefined
    readonly audio_tokens?: number | undefined
    readonly accepted_prediction_tokens?: number | undefined
    readonly rejected_prediction_tokens?: number | undefined
  } | undefined
  readonly input_tokens_details?: {
    readonly cached_tokens?: number | undefined
    readonly audio_tokens?: number | undefined
  } | undefined
  readonly output_tokens_details?: {
    readonly reasoning_tokens?: number | undefined
    readonly audio_tokens?: number | undefined
  } | undefined
}

/** Authenticated relay-only measurements; summaries cover the full UTC date range, items one cursor page. */
export interface MuseAccountRelayUsage {
  readonly version: 1
  readonly coverage: { readonly transport: 'relay-only'; readonly direct: 'unobserved' }
  readonly from: string
  readonly to: string
  readonly summary: {
    readonly requests: number
    readonly completedRequests: number
    readonly failedRequests: number
    readonly pendingRequests: number
    readonly unknownRequests: number
    readonly reportedUsageRequests: number
    readonly partialUsageRequests: number
    readonly unreportedUsageRequests: number
    readonly inputTokens: number | null
    readonly outputTokens: number | null
    readonly totalTokens: number | null
  }
  readonly items: readonly {
    readonly requestId: MuseAccountUsageId
    readonly startedAt: string
    readonly finishedAt: string | null
    readonly channel: 'cloud-relay' | 'desktop-relay'
    readonly route: string | null
    readonly state: 'completed' | 'failed' | 'pending' | 'unknown'
    readonly usageStatus: 'reported' | 'partial' | 'unreported'
    readonly usage: MuseAccountRelayTokenFields | null
    readonly requestedModel: string | null
    readonly forwardedModel: string | null
    readonly responseModel: string | null
    readonly upstreamStatus: number | null
    readonly clientStatus: number | null
    readonly errorKind: 'request_rejected' | 'upstream_http' | 'invalid_content_type' | 'transport' | 'cancelled' | null
  }[]
  readonly nextCursor: string | null
  readonly health: { readonly state: 'ok' | 'degraded' }
}

/** Verified current-account profile and organization data, independent of usage measurement coverage. */
export interface MuseAccountProfile {
  readonly version: 1
  readonly account: MuseAccountFullDetails['account']
  readonly groups: MuseAccountFullDetails['groups']
  readonly organization: {
    readonly status: 'available' | 'unavailable'
    readonly updatedAt: string | null
    readonly departments: readonly {
      readonly id: MuseFeishuDepartmentId
      readonly name: string
      readonly path: string
      readonly pathIds: readonly MuseFeishuDepartmentId[]
    }[]
    /** Feishu job title; omitted when the gateway's organization sync has none or may not read it. */
    readonly jobTitle?: string | undefined
    /** Display name of the Feishu direct manager; omitted under the same conditions. */
    readonly managerName?: string | undefined
  }
}

/** Recorded server-relay history across nonoverlapping Beijing date windows; overlaps the separate request ledger. */
export interface MuseAccountRelayHistory {
  readonly from: string
  readonly to: string
  readonly timeZone: 'Asia/Shanghai'
  readonly recordingSince: string | null
  readonly limited: boolean
  readonly health: { readonly state: 'ok' | 'degraded' }
  readonly summary: {
    readonly requests: number
    readonly reported: number
    readonly partial: number
    readonly unknown: number
    readonly inputTokens: number | null
    readonly outputTokens: number | null
    readonly totalTokens: number | null
    readonly inputTokensReports: number
    readonly outputTokensReports: number
    readonly totalTokensReports: number
  }
}

/**
 * Account-data-v1 identity, optional verified personal profile, departments and recorded history. Relay usage pages are read
 * separately as {@link MuseAccountRelayUsage}, so a slow usage read does not delay these fields.
 */
export interface MuseAccountRelayDetails {
  readonly protocol: 'account-data-v1'
  readonly account: { readonly id: MuseAccountId; readonly username: string }
  /** Omission means the gateway does not implement the personal-profile endpoint. */
  readonly profile?: MuseAccountProfile
  /** Account-level departments from the profile or the authenticated self workbench. */
  readonly organization?: MuseAccountProfile['organization']
  /** Earlier recorded metering history, without adding its overlapping totals to usage. */
  readonly history?: MuseAccountRelayHistory
  readonly availability: {
    readonly profile: 'available' | 'unavailable'
    readonly groups: 'available' | 'unavailable'
    readonly feishuOrganization: 'available' | 'unavailable'
  }
}

/** Current-account data with explicit gateway capabilities and measurement coverage. */
export type MuseAccountDetails = MuseAccountFullDetails | MuseAccountRelayDetails

/** Public approval fields; the Host retains the redemption secret privately. */
export interface MuseBrowserLoginAttempt {
  readonly id: MuseBrowserLoginId
  readonly authorizeUrl: string
  readonly code: string
  readonly expiresAt: number
  readonly pollIntervalMs: number
}

/** Browser approval state; successful identity is returned only after private local persistence. */
export type MuseBrowserLoginResult =
  | { readonly state: 'pending' | 'expired' | 'cancelled' }
  | { readonly state: 'signed-in'; readonly status: Extract<MuseAccountStatus, { readonly state: 'signed-in' }> }

/** Explicitly submitted desktop feedback; diagnostics are opt-in. */
export interface MuseFeedbackRequest {
  readonly sessionId: SessionId
  readonly target: { readonly kind: 'session' } | { readonly kind: 'message'; readonly messageId: MessageId; readonly rating: 'positive' | 'negative' }
  readonly category?: FeedbackCategory
  readonly text?: string
  readonly includeDiagnostics: boolean
  /** User-authored title; omission retains the existing feedback-dialog title. */
  readonly title?: string
  /** Explicit opinion type for model-authored feedback. */
  readonly kind?: 'bug' | 'suggestion' | 'other'
  /** Stable submission key, reused with identical content after an uncertain outcome. */
  readonly requestId?: string
}

/** Confirmed durable inbox receipt without account credentials or transcript content. */
export interface MuseFeedbackReceipt {
  readonly id: MuseFeedbackId
  readonly revision: number
  /** Whether the gateway acknowledged the stable submission key. */
  readonly deduplication?: 'available' | 'unavailable'
}

/** Current owner-verified inbox status without attachments, transcript, or account credentials. */
export interface MuseFeedbackStatus extends MuseFeedbackReceipt {
  readonly title: string
  readonly category: 'bug' | 'suggestion' | 'other'
  readonly status: 'new' | 'reviewing' | 'planned' | 'resolved' | 'closed'
  readonly reply: string
  readonly createdAt: string
  readonly updatedAt: string
}

/** Request to read the stored account or confirm it with the MUSE gateway. */
export interface MuseAccountStatusRequest {
  /** Confirm the stored cookie with the gateway when true. */
  readonly verify?: boolean
}

/** Account identity available to the Settings page and the read-only MCP tool. */
export type MuseAccountStatus =
  | {
    readonly state: 'signed-out'
    /** Present when this Host removed the saved login because the gateway no longer accepted it; a new sign-in clears it. */
    readonly expired?: true
  }
  | {
    readonly state: 'signed-in'
    readonly username: string
    readonly verified: boolean
    readonly environment?: string
    readonly workspaceLabel?: string
    /** Current gateway verification only; absent from locally cached status. */
    readonly admin?: boolean
    /** Canonical gateway administrator URL, available only with verified administrator status. */
    readonly adminUrl?: string
    /** Gateway page listing this account's connected computers; present only on a Host that connects to that list. */
    readonly computersUrl?: string
  }

/** User-entered credentials delivered only through the authenticated Remote call. */
export interface MuseAccountLoginRequest {
  readonly username: string
  readonly password: string
  /** A separate UI choice; a rejected login never creates an account unless true. */
  readonly registerIfMissing: boolean
}

/** Successful sign-in or explicitly requested first-time registration. */
export interface MuseAccountLoginResult {
  readonly outcome: 'signed-in' | 'registered'
  readonly status: Extract<MuseAccountStatus, { readonly state: 'signed-in' }>
}

/** Generation job states, as the gateway and the console report them. */
export type MuseGenerationRecordState = 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'uncertain'

/** Filters of one page of generation records from the console's copy; every one optional. */
export interface MuseGenerationRecordsRequest {
  readonly state?: MuseGenerationRecordState
  readonly kind?: string
  /** ISO 8601 with a zone, by start time. */
  readonly from?: string
  readonly to?: string
  /** The previous page's `next`, with the same filters. */
  readonly cursor?: string
  /** Text in the prompt, at most 50 characters. */
  readonly q?: string
  /** One account; empty means the signed-in account. */
  readonly who?: string
  readonly project?: string
  /** 1–50, default 20. */
  readonly limit?: number
}

/** One output of a generation record, by reference only. */
export interface MuseGenerationRecordOutput {
  readonly ref: string
  readonly type: 'image' | 'video' | 'audio'
  readonly w?: number | null | undefined
  readonly h?: number | null | undefined
  readonly sec?: number | null | undefined
  readonly thumb?: boolean | null | undefined
  readonly adopted?: boolean | null | undefined
}

/** One generation record from the console's copy. */
export interface MuseGenerationRecord extends Pick<MuseGenerationJobView, 'progress' | 'submission' | 'provider_observation'> {
  readonly id: string
  readonly kind: string
  readonly status: MuseGenerationRecordState
  readonly who?: { readonly account: string; readonly name: string } | null | undefined
  readonly project?: string | null | undefined
  /** What the job made, as the gateway tagged it: `asset`, `shot`, `poster` or `other`; null for an untagged job. */
  readonly purpose?: string | null | undefined
  /** The episode the job belongs to, where the gateway tagged one. */
  readonly episode?: number | null | undefined
  readonly model?: string | null | undefined
  readonly prompt_preview?: string | null | undefined
  readonly startedAt?: string | number | null | undefined
  readonly finishedAt?: string | number | null | undefined
  readonly cost?: {
    readonly fen: number | null
    readonly state: 'exact' | 'estimated' | 'unpriced'
    readonly records?: number | null | undefined
  } | null | undefined
  readonly outputs: readonly MuseGenerationRecordOutput[]
  readonly moreOutputs?: number | null | undefined
  readonly error?: { readonly kind: string; readonly text: string } | null | undefined
}

/** One page of generation records, the next page's cursor, and the time range read. */
export interface MuseGenerationRecords {
  readonly items: readonly MuseGenerationRecord[]
  readonly next: string | null
  readonly window?: { readonly from: string | number | null; readonly to: string | number | null } | null | undefined
}

/** One original job. Its lifecycle state takes precedence over earlier provider reports. */
export interface MuseGenerationJobView {
  readonly job_id: string
  readonly kind: string
  readonly state: MuseGenerationRecordState
  /** Fraction from 0 to 1, present only when the supplier reports progress. */
  readonly progress?: number | undefined
  /** A tracking receipt identifies a submission without confirming a provider phase. */
  readonly submission?: 'submitting' | 'tracking' | undefined
  /** Local epoch milliseconds when each provider fact last changed. */
  readonly provider_observation?: {
    readonly phase: 'queued' | 'running'
    readonly phase_recorded_at: number
    readonly progress_recorded_at?: number | undefined
  } | undefined
  /** `hint` is the gateway's suggestion after a failure, such as the logical model to use instead. */
  readonly error?: { readonly kind: string; readonly text: string; readonly hint?: string | undefined } | undefined
  readonly outputs: readonly {
    readonly ref: string
    readonly type: 'image' | 'video'
    readonly w?: number | undefined
    readonly h?: number | undefined
    readonly sec?: number | undefined
  }[]
  readonly prompt?: string | undefined
  readonly model?: string | null | undefined
  readonly project?: string | null | undefined
  readonly cost?: { readonly fen: number | null; readonly state: 'exact' | 'estimated' | 'unpriced' } | undefined
  readonly started_at?: string | null | undefined
  readonly finished_at?: string | null | undefined
}

/** Which file of an output a link is for: a small image or a video frame, or the file itself. */
export type MuseGenerationMediaSize = 'thumb' | 'full'

/** A link to one output, valid until `expires_at` (seconds), or the gateway's code and sentence where there is none. */
export type MuseGenerationMediaItem =
  | {
    readonly ref: string
    readonly url: string
    readonly expires_at: number
    readonly kind: 'image' | 'video'
    readonly mime?: string | undefined
    readonly bytes?: number | undefined
    readonly width?: number | undefined
    readonly height?: number | undefined
    readonly duration_sec?: number | undefined
  }
  | { readonly ref: string; readonly code: string; readonly reason?: string | undefined }

/** A price the gateway reports for one model. */
export interface MuseVideoPriceView {
  readonly unit?: 'image' | 'second' | 'token' | undefined
  readonly yuan_per_unit?: number | null | undefined
  readonly basis?: string | undefined
}

/**
 * What the gateway measured for one model from its own finished jobs over the last `window_days` days. The rates and the average
 * cost are present only when `enough` is true; with `enough` false the counts are too few to go by.
 */
export interface MuseGenerationStats {
  readonly window_days: number
  /** Finished jobs with a known outcome: `done` plus `failed`. */
  readonly jobs: number
  readonly done: number
  readonly failed: number
  /** Whether `jobs` reached the gateway's smallest sample for rates. */
  readonly enough: boolean
  /** Share of `jobs` that failed, 0 to 1. */
  readonly fail_rate?: number | undefined
  /** Failed jobs the supplier refused for their content. */
  readonly content_rejected?: number | undefined
  /** Average charge of a done job, null when none carried a cost. */
  readonly avg_cost_yuan?: number | null | undefined
}

/** One size an image model offers, as the gateway's model list gives it: whether it can be made now and, if not, why. */
export interface MuseImageSpec {
  readonly ratio: string
  readonly resolution: string
  /** Pixel size, such as `2048x1152`. */
  readonly size?: string | undefined
  readonly status: string
  readonly reason?: string | undefined
}

/** Video request limits supplied by the gateway; absent when an older gateway does not report them. */
export interface MuseVideoCapabilities {
  readonly prompt_max_chars: number
  readonly reference_images: {
    readonly max_count: number
    readonly upload_mime_types: readonly string[]
    readonly upload_max_bytes: number
  }
  readonly first_frame: boolean
  readonly first_frame_excludes_refs: boolean
  readonly last_frame: boolean
  readonly reference_video: boolean
  readonly reference_audio: boolean
  readonly output_count: number
  readonly audio: { readonly available: boolean; readonly can_disable: boolean; readonly default: boolean }
  readonly defaults: { readonly duration_sec: number; readonly resolution: string; readonly ratio: string }
}

/** One video model the gateway offers, with its price, its status from the latest real call, and its choices. */
export interface MuseVideoModelView {
  readonly id: string
  readonly price?: MuseVideoPriceView | undefined
  readonly status?: 'available' | 'failing' | 'unknown' | undefined
  readonly last_error_kind?: string | undefined
  readonly last_at?: string | undefined
  readonly ratios?: readonly string[] | undefined
  readonly counts?: readonly number[] | undefined
  readonly durations?: readonly number[] | undefined
  readonly resolutions?: readonly string[] | undefined
  readonly capabilities?: MuseVideoCapabilities | undefined
  /** Image models: every size offered, each with whether it can be made now and why not, as the gateway lists them. */
  readonly specs?: readonly MuseImageSpec[] | undefined
  /** The gateway's note on how this model's results compare with the other models', for choosing a model; at most 400 characters. */
  readonly quality?: string | undefined
  /** The gateway's remark for the person choosing, such as stricter review of real faces; at most 200 characters. */
  readonly note?: string | undefined
  /** What the gateway measured for this model; absent from a gateway that does not measure. */
  readonly stats?: MuseGenerationStats | undefined
  /**
   * Present on a model that must not be used: the gateway lists it with `status: "unavailable"` and this is its reason, or the
   * gateway gave a status Muse does not know and this sentence says so. Such a model has no `status`.
   */
  readonly unavailable?: { readonly reason: string } | undefined
}

/** Scalar changes to an awaiting video batch, for a new estimate; episode labels bound a range in plan order. */
export interface MuseVideoEstimateEdits {
  readonly model?: string | undefined
  readonly resolution?: string | undefined
  readonly ratio?: string | undefined
  readonly from_episode?: string | undefined
  readonly to_episode?: string | undefined
}

/** Shot counts of a video batch or episode by progress, with the seconds they add up to. */
export interface MuseVideoCountsView {
  readonly shots: number
  readonly seconds: number
  readonly done: number
  readonly running: number
  readonly queued: number
  readonly failed: number
  readonly uncertain: number
}

/** One video batch as tools and cards read it: identifiers and output references only, never a link. */
export interface MuseVideoBatchReading {
  readonly batch_id: string
  readonly state: 'awaiting' | 'running' | 'stopped' | 'done' | 'interrupted'
  readonly project: string | null
  readonly params: {
    readonly model: string
    readonly resolution: string | null
    readonly ratio: string | null
  }
  readonly episodes: readonly (MuseVideoCountsView & {
    readonly episode: string
    readonly estimate_fen: number | null
    readonly spent_fen: number
  })[]
  readonly totals: MuseVideoCountsView & { readonly episodes: number }
  readonly estimate: { readonly fen: number | null; readonly yuan: string | null; readonly state: 'estimated' | 'unpriced' }
  readonly spent: { readonly fen: number; readonly yuan: string; readonly state: 'final' | 'running' | 'partly-unpriced' }
  readonly stop?: {
    readonly reason: 'failed' | 'uncertain' | 'over-estimate' | 'stopped-by-person' | 'interrupted'
    readonly episode?: string | undefined
    readonly shot?: string | undefined
    readonly job_id?: string | undefined
    readonly text?: string | undefined
    readonly hint?: string | undefined
    readonly alternatives?: readonly {
      readonly id: string
      readonly price?: MuseVideoPriceView | undefined
      readonly status?: 'available' | 'failing' | 'unknown' | undefined
    }[] | undefined
  } | undefined
  readonly started_at: string
  readonly finished_at: string | null
  /** Present only when one episode was asked for. */
  readonly shots?: readonly {
    readonly shot: string
    readonly seq: number
    readonly state: 'queued' | 'running' | 'done' | 'failed' | 'uncertain'
    readonly job_id?: string | undefined
    readonly seconds: number
    readonly outputs?: readonly { readonly ref: string; readonly sec?: number | undefined }[] | undefined
    readonly cost_fen?: number | undefined
  }[] | undefined
}

/**
 * One video batch a Bot or group page shows in its background bubble. `running` submits or follows shots, and with a
 * `stop` it only follows its in-flight shots to their end; `interrupted` was running when the Host stopped and waits for
 * a resume or a stop; `stopped` ended early for a reason other than the person's stop.
 */
export interface MuseVideoBatchActivity {
  readonly batch_id: string
  readonly state: 'running' | 'interrupted' | 'stopped'
  readonly project: string | null
  /** Episode count and the first and last episode labels in plan order. */
  readonly episodes: { readonly count: number; readonly first: string; readonly last: string }
  readonly totals: MuseVideoCountsView
  /** Why the batch stops or stopped submitting; `text` is the gateway's or Muse's Chinese sentence, without links. */
  readonly stop?: {
    readonly reason: 'failed' | 'uncertain' | 'over-estimate' | 'stopped-by-person' | 'interrupted'
    readonly text?: string | undefined
  } | undefined
  /** The Bot whose conversation confirmed the batch, when that conversation belongs to one. */
  readonly bot_id?: string | undefined
}

/** The video batches of a page's conversations for its background bubble, newest first. */
export interface MuseVideoBatchActivities {
  /** At most 20 batches. */
  readonly batches: readonly MuseVideoBatchActivity[]
  /** Matching batches beyond the listed ones. */
  readonly more: number
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'muse-data/sign-in-required': {}
    'muse-data/team-access-required': {}
    'muse-data/station-unavailable': {}
    'muse-data/invalid-input': {}
    'muse-data/invalid-response': {}
    'muse-data/unconfirmed': {}
    'muse-data/timeout': {}
    'muse-data/unavailable': {}
    'muse-data/not-requeueable': {}
    'muse-data/not-found': {}
    'muse-data/novel-not-offered': {}
    'muse-data/novel-refused': {}
    'muse-data/station-busy': {}
    'muse-gen/sign-in-required': { readonly reason?: string }
    'muse-gen/forbidden': { readonly reason?: string }
    'muse-gen/not-found': { readonly reason?: string }
    'muse-gen/not-ready': { readonly reason?: string }
    'muse-gen/gone': { readonly reason?: string }
    'muse-gen/cursor-mismatch': { readonly reason?: string }
    'muse-gen/not-offered': { readonly reason?: string }
    'muse-gen/quota-exhausted': { readonly reason?: string }
    'muse-gen/upstream-unavailable': { readonly reason?: string }
    'muse-gen/request-conflict': { readonly reason?: string }
    'muse-gen/rate-limited': { readonly reason?: string }
    'muse-gen/invalid-input': { readonly reason?: string }
    'muse-gen/uncertain': { readonly reason?: string }
    'muse-gen/server-not-configured': { readonly reason?: string }
    'muse-gen/invalid-response': { readonly reason?: string }
    'muse-gen/timeout': { readonly reason?: string }
    'muse-gen/unavailable': { readonly reason?: string }
    'muse-gen/upload-failed': { readonly reason?: string }
    'muse-gen/file-too-large': { readonly reason?: string }
    'muse-gen/portrait-fallback-unconfirmed': { readonly reason?: string }
    'muse-gen/source-length-unknown': { readonly reason?: string }
    'muse-gen/mediakit-shared-capacity': { readonly reason?: string }
    'muse-credit/sign-in-required': {}
    'muse-credit/not-configured': {}
    'muse-credit/rate-limited': {}
    'muse-credit/invalid-response': {}
    'muse-credit/unavailable': {}
    'muse-connector/sign-in-required': {}
    'muse-connector/not-connected': {}
    'muse-connector/expired': {}
    'muse-connector/not-configured': {}
    'muse-connector/upstream-failed': {}
    'muse-connector/rate-limited': {}
    'muse-connector/invalid-input': {}
    'muse-connector/forbidden': {}
    'muse-connector/not-found': {}
    'muse-connector/invalid-response': {}
    'muse-connector/timeout': {}
    'muse-connector/unavailable': {}
    'muse-connector/create-uncertain': {}
    'muse-connector/exam': {}
    'muse-admin/sign-in-required': {}
    'muse-admin/administrator-required': {}
    'muse-admin/console-unavailable': {}
    'muse-admin/invalid-response': {}
    'muse-admin/timeout': {}
    'muse-admin/unavailable': {}
    'muse-admin/not-configured': {}
    'muse-admin/password-incorrect': {}
    'muse-admin/password-locked': {}
    'muse-admin/confirmation-expired': {}
    'muse-admin/role-changed': {}
    'muse-admin/own-role': {}
    'muse-admin/owner-protected': {}
    'muse-admin/last-administrator': {}
    'muse-admin/company-sign-in-required': {}
    'muse-admin/account-disabled': {}
    'muse-admin/account-not-found': {}
    'muse-admin/record-unavailable': {}
    'muse-admin/rate-limited': {}
    'muse-feedback/sign-in-required': {}
    'muse-feedback/account-changed': {}
    'muse-feedback/unconfirmed': {}
    'muse-feedback/rejected': {}
    'muse-feedback/rate-limited': {}
    'muse-feedback/unavailable': {}
    'muse-feedback/invalid-input': {}
    'muse-feedback/request-conflict': {}
    'muse-feedback/not-found': {}
    'muse-account/invalid-input': {}
    'muse-account/invalid-credentials': {}
    'muse-account/rate-limited': {}
    'muse-account/registration-disabled': {}
    'muse-account/account-not-allowed': {}
    'muse-account/gateway-unavailable': {}
    'muse-account/gateway-rejected': {}
    'muse-account/unsupported-period': {}
    'muse-account/storage-failed': {}
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Local account identity changed; consumers discard private authority and reverify.
     * @mode emit
     */
    'muse-account/session-changed'(): void
    /** The account relay refused this Host's desktop connection; the account service then confirms the saved login once.
     * @mode emit
     */
    'muse-account/desktop-refused'(): void
  }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * The person saved a token in the fill-in card of one `muse_connector_token` call. The token went from the card to
     * the gateway without entering the Session; the event records the connector, what the gateway's test found and the
     * token's last four characters. The next model step receives a notice that reports it.
     */
    'muse-account/connector-card': {
      /** The `muse_connector_token` call that showed the card. */
      callId: ToolCallId
      /** `nexus` (消耗), `drama-shell` (剧壳), `jubian` (剧变账号令牌) or `jubian-billing` (剧变对账令牌). */
      connector: 'nexus' | 'drama-shell' | 'jubian' | 'jubian-billing'
      /** What the gateway's test found, or `saved-here` for a 剧变 account token kept on this computer only. */
      status: 'ready' | 'expired' | 'failed' | 'saved-here'
      /** The gateway's short Chinese reason, or why the copy of a `saved-here` token failed. */
      reason?: string
      /** The last four characters of a token of at least 12 characters. */
      tail?: string
    }
  }
}

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /**
     * Notice of tokens the person saved in connector fill-in cards; other readers keep the recorded text without this
     * plugin. `through` is the sequence number of the last `muse-account/connector-card` event it reports.
     * @persistenceAttribution
     */
    'muse-connector-card': { kind: 'muse-connector-card'; through: SessionSeq } & ContextFormed
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Connector token fill-in cards of the open Session and what saving each found. */
    museConnectorCards: SessionProjectionSummaryExcluded<MuseConnectorCardView>
  }
}

/** A data-station platform. */
export type MuseDataPlatform = 'hongguo' | 'lvpaopao' | 'douyin' | 'fanqie' | 'qimao'

/** One platform's rankings. */
export interface MuseDataBoards {
  readonly boards: readonly string[]
  readonly defaultBoard: string | null
}

/** One ranking period to read; `date` is a Beijing date and defaults to the latest collected day. */
export interface MuseDataPeriodRequest {
  readonly platform: MuseDataPlatform
  readonly board: string
  readonly period: 'day' | 'week' | 'month'
  readonly date?: string
}

/** One metric as the platform reports it; `value` is null when the platform gave none. */
export interface MuseDataMetric {
  readonly key: string
  readonly label: string
  readonly value: number | null
}

/** One work on a ranking. */
export interface MuseDataWork {
  readonly id: string
  readonly sourceId: string
  readonly platform: MuseDataPlatform
  readonly title: string | null
  readonly tags: readonly string[]
  readonly episodeCount: number | null
  readonly wordCount: number | null
  readonly metrics: readonly MuseDataMetric[]
}

/** One work as the data station last recorded it: its ranking, rank there and collection time. */
export interface MuseDataWorkDetail extends MuseDataWork {
  readonly board: string
  readonly rank: number | null
  readonly author: string | null
  readonly observedAt: string
}

/** A search of the data station's whole collection (全收录). */
export interface MuseDataWorksRequest {
  /** One platform, or every platform when absent. */
  readonly platform?: MuseDataPlatform
  /** Words matched against title, author, ID, description and tags; absent or blank lists the collection. */
  readonly q?: string
  readonly page: number
  /** Works per page, at most 100. */
  readonly limit: number
}

/** One page of the whole collection, newest observation first, with each work's description cut to 300 characters. */
export interface MuseDataWorks {
  readonly items: readonly (MuseDataWorkDetail & { readonly description: string })[]
  /** Works that match in all. */
  readonly total: number
  readonly page: number
  readonly limit: number
}

/** One ranking period: its works in ranked order; `position` is null where the platform gave no rank. */
export interface MuseDataPeriod {
  readonly platform: MuseDataPlatform
  readonly board: string
  readonly period: 'day' | 'week' | 'month'
  readonly date: string
  readonly items: readonly { readonly position: number | null; readonly work: MuseDataWork }[]
}

/** A rank category (大类): 漫剧, AI 剧 or 真人剧; only Hongguo and Douyin lists have them. */
export type MuseRankCategory = 'manju' | 'ai' | 'real'

/**
 * How the station reads a rank list: `collected` is a platform's whole collection (全部收录), `board` a collected ranking,
 * `douyin-gain` the Douyin daily-gain list (抖音日增榜) and `douyin-collected` Douyin's whole collection.
 */
export type MuseRankListKind = 'collected' | 'board' | 'douyin-gain' | 'douyin-collected'

/** The station's rank filter choices (`/rank/options`), which the drawer, the rank card and `data_station_rank` all follow. */
export interface MuseRankOptions {
  readonly categories: readonly { readonly id: MuseRankCategory; readonly label: string; readonly hint: string | null }[]
  /** Platforms in display order. */
  readonly platforms: readonly {
    readonly id: MuseDataPlatform
    readonly label: string
    /** False when the platform's works carry no category. */
    readonly categories: boolean
    readonly lists: readonly {
      /** `all` for the whole collection, `douyin-gain` for the Douyin daily-gain list, otherwise the ranking name. */
      readonly id: string
      readonly label: string
      readonly kind: MuseRankListKind
      /** The only category the list ranks; with a category chosen, only lists whose category is null or that category show. */
      readonly category: MuseRankCategory | null
    }[]
    readonly defaultList: string
  }[]
  readonly defaults: { readonly platform: MuseDataPlatform; readonly list: string }
  /** Most days one range may span. */
  readonly maxRangeDays: number
}

/**
 * One rank read by IDs. `from` and `to` are Beijing dates (`YYYY-MM-DD`), inclusive and both set or both null; null on a
 * ranking means its latest collected day, on a whole collection every collection date. `q` filters by title and tags.
 */
export interface MuseRankFilter {
  readonly platform: MuseDataPlatform
  readonly list: string
  readonly category: MuseRankCategory | null
  readonly from: string | null
  readonly to: string | null
  readonly q: string
  readonly page: number
  /** Works per page, 1–50. */
  readonly limit: number
}

/** One work of a rank read. */
export interface MuseRankItem {
  /** Rank in the list: the official rank of one day, or the station's position over a range; null on a whole collection. */
  readonly position: number | null
  /** Station work ID (`hongguo:<id>`), or `douyin-mix:<id>` for a Douyin collection that matches no Hongguo drama. */
  readonly id: string
  readonly title: string
  /** The work's category where the station states it or the filter fixed it. */
  readonly category: MuseRankCategory | null
  readonly tags: readonly string[]
  /** One value per column of the read, in column order; null where the station has none. */
  readonly values: readonly (number | null)[]
  /** One-day ranking: rank change against the previous collected day, positive moved up; null when unknown or new. */
  readonly change: number | null
  /** Range ranking: collected days the work was listed, and its mean official rank over them. */
  readonly daysOnBoard: number | null
  readonly averageRank: number | null
  /** Whole collection: when the station first collected the work (ISO). */
  readonly firstCollectedAt: string | null
  /** Douyin lists: whether the topic's views grew every recent day. */
  readonly rising: boolean | null
}

/** A column of a rank read: a platform metric key (`heat`, `collection`, …), `words`, or `gain` / `views` on Douyin lists. */
export interface MuseRankColumn {
  readonly key: string
  readonly label: string
}

/** One rank read: the filter it answers, with labels, what dates it covers and one page of works. */
export interface MuseRankView {
  readonly filter: MuseRankFilter
  readonly kind: MuseRankListKind
  readonly labels: { readonly platform: string; readonly list: string; readonly category: string | null }
  /** The `muse rank` request for this filter, which `data_station_rank` reads as its arguments. */
  readonly command: string
  /** `day` and `range` are the dates read; `all` is a whole collection over every collection date. */
  readonly period: 'day' | 'range' | 'all'
  /** The Beijing dates read, inclusive; null for `all`. */
  readonly from: string | null
  readonly to: string | null
  /** Calendar days in the dates read, and the days the station holds a reading for; null for a whole collection. */
  readonly days: number | null
  readonly covered: number | null
  readonly columns: readonly MuseRankColumn[]
  /** Works that match in all. */
  readonly total: number
  readonly items: readonly MuseRankItem[]
}

/** The presentation metadata of a `data_station_rank` result, which the rank card draws. */
export interface MuseRankCard {
  readonly kind: 'muse_rank_card'
  readonly view: MuseRankView
  /** The web console's 数据榜 page without a query; the card opens it with the filter it shows. */
  readonly consolePage: string
}

/** A transcription job's stage. */
export type MuseDataJobState = 'queued' | 'downloading' | 'transcribing' | 'checking' | 'published' | 'failed' | 'needs-attention' | 'rejected'

/** One 储备看板 page to read. */
export interface MuseDataStockRequest {
  readonly filter: 'all' | 'script' | 'active' | 'queued' | 'failed' | 'rejected'
  readonly q?: string
  readonly page: number
  readonly limit: number
}

/** One Hongguo drama on the 储备看板 with its collection, Douyin topic plays, job and script. */
export interface MuseDataStockItem {
  readonly work: {
    readonly id: string
    readonly sourceId: string
    readonly title: string | null
    readonly tags: readonly string[]
    readonly episodeCount: number | null
  }
  readonly evaluation: {
    readonly collection?: { readonly value: number } | null | undefined
    readonly douyin?: { readonly viewCount?: number | null | undefined } | null | undefined
  } | null
  readonly job: {
    readonly workId: string
    readonly state: MuseDataJobState
    readonly lane: 'manual' | 'new' | 'backlog'
    readonly requestedBy: string | null
    readonly progress: { readonly episode: number | null; readonly totalEpisodes: number | null } | null
    readonly lastError?: { readonly reason: string } | null | undefined
  } | null
  readonly script: { readonly id: string; readonly fileName: string } | null
}

/** One 储备看板 page with the board's counts. */
export interface MuseDataStock {
  readonly summary: {
    readonly stock: number
    readonly queued: number
    readonly active: number
    readonly failures: number
    readonly rejected: number
    readonly candidates: number
    /** Scripts published since Beijing midnight; absent from stations that do not count them. */
    readonly addedToday?: number | null | undefined
  }
  readonly items: readonly MuseDataStockItem[]
  readonly total: number
  readonly page: number
  readonly limit: number
}

/** The job 立即转写 queued. */
export interface MuseDataRush {
  readonly workId: string
  readonly state: MuseDataJobState
  readonly lane: 'manual' | 'new' | 'backlog'
}

/** The 绿泡泡 collector's connection state. */
export interface MuseDataCollector {
  readonly state: string
  readonly label: string
  readonly message: string
}

/** One watched company service; `since` is systemd's start time text. */
export interface MuseAdminService {
  readonly id: string
  readonly name: string
  /** `running` when healthy; otherwise the service manager's state, or `unknown` when it could not be asked. */
  readonly state: string
  readonly since: string | null
  readonly restarts: number | null
  readonly version: string | null
}

/** One model route over the last 24 hours. */
export interface MuseAdminRoute {
  readonly provider: string
  readonly requests: number
  readonly people: number
  readonly failed: number
  readonly averageMs: number | null
}

/** Company services and model routes as an administrator sees them. */
export interface MuseAdminSystems {
  readonly at: number
  readonly services: readonly MuseAdminService[]
  readonly routes: readonly MuseAdminRoute[]
}

/** One company account with its department and the leads who manage it. */
export interface MuseAdminPerson {
  readonly id: string
  readonly name: string
  /** Department path such as `制作部 / 一组`, or `—` without one. */
  readonly department: string
  readonly disabled: boolean
  /** Account ids of the leads who manage this account. */
  readonly lead: readonly string[]
}

/** Company accounts as an administrator sees them. */
export interface MuseAdminPeople {
  readonly at: number
  /** When the Feishu organization copy was last refreshed, in epoch milliseconds, or null before the first copy. */
  readonly organizationAt: number | null
  readonly members: readonly MuseAdminPerson[]
}

/** Usage to read. */
export interface MuseAdminUsageRequest {
  readonly range: 'today' | '7d' | 'month' | 'last'
}

/** Chat token totals of one person, with what their paid generation cost in fen (分). */
export interface MuseAdminUsagePerson {
  readonly account: string
  readonly name: string
  readonly department: string
  /** Input plus output tokens of chat requests. */
  readonly tokens: number
  readonly calls: number
  readonly split: { readonly image: number; readonly video: number }
  readonly totalFen: number
  readonly images: number
  readonly videos: number
  /** Generation jobs without a known price, counted and not priced. */
  readonly unpriced: number
}

/** One chat model's tokens, or one generation model's cost in fen (分). */
export type MuseAdminUsageModel =
  | { readonly kind: 'language'; readonly provider: string; readonly model: string; readonly tokens: number; readonly count: number }
  | {
    readonly kind: 'image' | 'video'
    readonly provider: string
    readonly model: string
    readonly fen: number
    readonly count: number
    readonly unit: string
    readonly unpriced: number
  }

/** Chat is counted in tokens and not priced; paid image and video generation is counted in fen (分). */
export interface MuseAdminUsage extends MuseAdminUsageRequest {
  readonly at: number
  readonly exportedAt: number | null
  /** Whom the figures cover: the owner and full administrators see everyone, a lead sees themself and their members. */
  readonly scope: { readonly role: 'owner' | 'admin' | 'lead'; readonly everyone: boolean }
  readonly totals: {
    readonly tokens: { readonly input: number; readonly output: number; readonly cacheRead: number }
    readonly chatCalls: number
    readonly imageFen: number
    readonly videoFen: number
    readonly images: number
    readonly videos: number
    readonly unpriced: number
    readonly totalFen: number
  }
  /** One entry per day: chat tokens and generation fen. */
  readonly series: readonly { readonly dayStart: number; readonly tokens: number; readonly image: number; readonly video: number }[]
  readonly people: readonly MuseAdminUsagePerson[]
  readonly models: readonly MuseAdminUsageModel[]
  /** Whether the console holds generation records; without them generation cost reads as zero. */
  readonly mediaConnected: boolean
  /**
   * The gateway money ledger's settled spend over the range by service (`chat`, `image`, `video` and the other ledger kinds),
   * in fen; `error` is the console's sentence when it could not read the ledger. Absent where the console keeps no ledger.
   */
  readonly ledger?: {
    readonly error: string | null
    readonly services: readonly { readonly key: string; readonly fen: number }[]
  } | undefined
}

/** One page of model-request records to read. */
export interface MuseAdminRecordsRequest {
  readonly range: 'today' | '7d' | '30d'
  readonly limit: number
  readonly account?: string
  readonly department?: string
  readonly provider?: string
  readonly model?: string
  readonly status?: 'failed' | 'completed' | 'active' | 'interrupted'
  /** Cursor of the previous page. */
  readonly before?: string
}

/** One model request without its prompt or result. */
export interface MuseAdminRecord {
  readonly id: string
  readonly startedAt: number
  readonly name: string
  readonly department: string
  readonly provider: string
  readonly model: string
  readonly state: string | null
  readonly httpStatus: number | null
  readonly inputTokens: number | null
  readonly cacheReadTokens: number | null
  readonly outputTokens: number | null
  readonly durationMs: number | null
}

/** One page of model-request records, newest first. */
export interface MuseAdminRecords {
  readonly at: number
  readonly exportedAt: number | null
  readonly range: 'today' | '7d' | '30d'
  readonly rows: readonly MuseAdminRecord[]
  readonly next: string | null
}

/** Enabled full administrators, and whether this gateway can grant or remove the role. */
export interface MuseAdministrators {
  /** Account id of the signed-in administrator, who cannot change their own role. */
  readonly self: string
  /** Account id of the company owner, who keeps the role; null when the gateway has none configured. */
  readonly ownerId: string | null
  /** True only when the gateway has the owner account and the administrator password configured. */
  readonly available: boolean
  readonly administrators: readonly { readonly id: string; readonly name: string }[]
}

/** One full administrator role change, checked against the role the page showed. */
export interface MuseAdministratorChangeRequest {
  readonly id: string
  /** The role the account should have: true grants full administration, false removes it. */
  readonly admin: boolean
  /** The role the page showed; a different current role refuses the change. */
  readonly expected: boolean
}

/** A one-time, two-minute confirmation and the account it names. */
export interface MuseAdministratorConfirmation {
  readonly confirmation: string
  readonly expiresAt: number
  readonly to: boolean
  readonly account: {
    readonly id: string
    readonly name: string
    readonly admin: boolean
    readonly disabled: boolean
    /** ISO time the account was created. */
    readonly createdAt: string
    readonly lastLoginAt: string | null
    /** Feishu department paths; empty when the organization is unavailable. */
    readonly departments: readonly string[]
  }
}

/** The prepared confirmation and the administrator password, sent once and kept nowhere. */
export interface MuseAdministratorConfirmRequest {
  readonly confirmation: string
  readonly password: string
}

/** An account's role after a confirmed change. */
export interface MuseAdministratorChange {
  readonly id: string
  readonly admin: boolean
}

/** The gateway's connectors for this person, as Settings → Connectors shows them. */
export interface MuseConnectorStates {
  readonly connectors: ReadonlyArray<{
    /** `nexus` (消耗), `drama-shell` (剧壳), `jubian` (剧变账号令牌) or, for the owner only, `jubian-billing` (剧变对账令牌). */
    readonly id: 'nexus' | 'drama-shell' | 'jubian' | 'jubian-billing'
    /** `none` no token saved, `ready` working, `expired` the upstream refused it, `failed` the last test failed. */
    readonly state: 'none' | 'ready' | 'expired' | 'failed'
    /** The web console page where this person saves the token. */
    readonly page: string
    /** The gateway's short Chinese reason for `failed`. */
    readonly reason?: string
  }>
}

/**
 * The latest copy of the desktop 剧变 token to this person's 剧变 connector on the gateway, for the 剧变 Settings card.
 * `idle`: no copy since this Host started, or the gateway already held a token at the sign-in a copy waited for;
 * `signed-out`: the token was saved while signed out and is copied at the next sign-in if the gateway holds none;
 * `saved`: the gateway tested and stored it, `connector` being what its test found; `failed`: it was not stored, with the
 * connector failure code and the gateway's short Chinese reason when it gave one. `lastUseFailed` is set when the latest
 * 剧变 tool call on this computer was refused for the saved login (`at`, milliseconds since the epoch); a later call that
 * works, or a new token, clears it.
 */
export type MuseJubianConsoleSave = (
  | { readonly state: 'idle' }
  | { readonly state: 'signed-out' }
  | { readonly state: 'saved'; readonly connector: 'ready' | 'expired' | 'failed'; readonly reason?: string }
  | { readonly state: 'failed'; readonly code: string; readonly reason?: string }
) & { readonly lastUseFailed?: { readonly at: number } }

/** One connector token fill-in card as the conversation shows it; it never holds the token. */
export interface MuseConnectorCard {
  /** `nexus` (消耗), `drama-shell` (剧壳), `jubian` (剧变账号令牌) or `jubian-billing` (剧变对账令牌). */
  readonly connector: 'nexus' | 'drama-shell' | 'jubian' | 'jubian-billing'
  /**
   * `open` waits for the person to fill it in. After a save, `ready`, `expired` or `failed` is what the gateway's test
   * found, and `saved-here` is a 剧变 account token kept on this computer whose copy to the gateway has not succeeded.
   */
  readonly status: 'open' | 'ready' | 'expired' | 'failed' | 'saved-here'
  /** The gateway's short Chinese reason for `expired` or `failed`, or why the copy of a `saved-here` token failed. */
  readonly reason?: string | undefined
  /** The last four characters of a token of at least 12 characters. */
  readonly tail?: string | undefined
}

/** The fill-in cards of one Session, by the id of the `muse_connector_token` call that showed each. */
export interface MuseConnectorCardView {
  readonly cards: Readonly<Record<string, MuseConnectorCard>>
}

/**
 * Why a token from a fill-in card was not saved. `unknown-card`: the Session shows no such card; `not-owner`: another
 * person using this Muse through desktop access sent the save, which would use the signed-in person's login; `invalid-token` and
 * `invalid-user`: the input was refused before any request; `owner-only`: only the owner may save a 剧变对账令牌;
 * `local-store-failed`: this computer's credential store failed; `sign-in-required`: this computer is not signed in to
 * Muse; `rate-limited`: too many saves in a minute; `not-configured`: the gateway does not offer this connector;
 * `uncertain`: the gateway's answer was lost or unreadable, so the token may be saved; `unavailable`: any other failure.
 */
export type MuseConnectorCardFailure =
  | 'unknown-card' | 'not-owner' | 'invalid-token' | 'invalid-user' | 'owner-only' | 'local-store-failed' | 'sign-in-required'
  | 'rate-limited' | 'not-configured' | 'uncertain' | 'unavailable'

/** What saving a token from a fill-in card did: the card as it now reads, or why nothing was saved. */
export type MuseConnectorCardResult =
  | { readonly status: 'saved'; readonly card: MuseConnectorCard }
  | { readonly status: 'not-saved'; readonly code: MuseConnectorCardFailure; readonly reason?: string | undefined }

/** The signed-in person's money in fen, from the account gateway's money ledger (`GET /api/muse/credit/me`). */
export interface MuseCreditMe {
  /** `off` keeps no ledger, `record` charges without refusing, `enforce` also refuses paid calls when nothing is left. */
  readonly mode: 'off' | 'record' | 'enforce'
  /** Everything the person has received. */
  readonly total_fen: number
  /** Spent, plus what calls still running hold. */
  readonly used_fen: number
  readonly left_fen: number
  /** The group lead who adds money, when the person has a lead other than themself. */
  readonly lead_name: string | null
  readonly admin: boolean
  /** The person's group wallet (`g:<lead>`), when they have a group. */
  readonly group: string | null
  /** The person's department wallet (`d:<department>`), when known. */
  readonly dept: string | null
  readonly dept_name: string | null
  /** Spending by kind of call: `chat`, `image`, `video`, `upscale`, `erase`, `asr` or `search`. */
  readonly by_kind: readonly { readonly kind: string; readonly calls: number; readonly fen: number }[]
  /** Spent in the last 7 days. */
  readonly week_fen: number
  /** Days the rest lasts at the last 7 days' pace; null without spending. */
  readonly days_left: number | null
}

/** Spending totals within the viewer's reach (`GET /api/muse/credit/summary`); `from` and `to` are ms. */
export interface MuseCreditSummary {
  readonly by: 'kind' | 'model' | 'bot' | 'day' | 'account'
  readonly from: number
  readonly to: number
  readonly rows: readonly {
    readonly key: string | number | null
    /** The person's name, for rows by account. */
    readonly name?: string | undefined
    readonly calls: number
    readonly fen: number
    readonly held_fen?: number | undefined
    /** Whether part of the row is an estimate rather than measured usage. */
    readonly estimated?: boolean | number | undefined
  }[]
}

/** The range `creditSpent` sums, in ms since the epoch. */
export interface MuseCreditSpentRequest {
  readonly from: number
  readonly to: number
}

/** What the signed-in account spent over a range on every device, from the ledger's summary by kind. */
export interface MuseCreditSpent {
  /** Settled spend of every kind, chat included, in fen. */
  readonly fen: number
  /** The part of `fen` spent on chat. */
  readonly chatFen: number
  /** The range the ledger counted, in ms. */
  readonly from: number
  readonly to: number
}

/** One wallet after a transfer; `left_fen` is null for a wallet without a limit. */
export interface MuseCreditWallet {
  readonly id: string
  readonly received_fen: number
  readonly given_fen: number
  readonly spent_fen: number
  readonly held_fen: number
  readonly left_fen: number | null
}

/** The wallets within the viewer's reach (`GET /api/muse/credit/wallets`); people's wallets carry the person's name. */
export interface MuseCreditWallets {
  readonly mode: MuseCreditMe['mode']
  readonly items: readonly (MuseCreditWallet & { readonly name?: string | undefined })[]
}

/** What one transfer booked; `repeated` when its request id had already booked it. */
export interface MuseCreditTransferResult {
  readonly repeated: boolean
  readonly legs: readonly { readonly from: string; readonly to: string; readonly fen: number }[]
  readonly from?: MuseCreditWallet | undefined
  readonly to?: MuseCreditWallet | undefined
}

/** The newest transfers into or out of one wallet, newest first. */
export interface MuseCreditTransfers {
  readonly wallet: string
  readonly items: readonly {
    /** `tx:<actor>:<request id>`; a transfer made through Muse ends with the request id it was sent with. */
    readonly request_key: string
    readonly from: string
    readonly to: string
    readonly fen: number
    /** Who moved it, by name, or 系统. */
    readonly actor: string | null
    /** `console`, `muse`, or the gateway's own bookings. */
    readonly via: string
    readonly reason: string | null
    readonly at: number
  }[]
}
