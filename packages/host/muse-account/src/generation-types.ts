/** Account-authorized generation requests, job receipts and result references relayed by the Muse gateway. */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** Gateway-owned generation job identity; it is never the supplier's task ID. */
export type MuseGenerationJobId = Branded<'MuseGenerationJobId'>

/** Stable submission key; the gateway answers the same key with identical content with the original receipt. */
export type MuseGenerationRequestId = Branded<'MuseGenerationRequestId'>

/** Opaque storage reference for an uploaded input or a generated output; it is never a URL. */
export type MuseGenerationRef = Branded<'MuseGenerationRef'>

/** Paid operations relayed by the gateway. */
export type MuseGenerationKind = 'image' | 'video' | 'upscale' | 'erase'

/** Job lifecycle; `uncertain` means the gateway could not confirm whether the supplier accepted the job. */
export type MuseGenerationState = 'queued' | 'running' | 'done' | 'failed' | 'canceled' | 'uncertain'

/** Media kind of one uploaded input or generated output. */
export type MuseGenerationMediaType = 'image' | 'video'

/** Money in fen as far as it is known; `fen` is null while the price is unknown, never 0 for unknown. */
export interface MuseGenerationCost {
  readonly fen: number | null
  readonly state: 'exact' | 'estimated' | 'unpriced'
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
export interface MuseGenerationJob {
  readonly job_id: MuseGenerationJobId
  readonly request_id?: MuseGenerationRequestId | undefined
  readonly kind: MuseGenerationKind
  readonly state: MuseGenerationState
  /** Fraction from 0 to 1, present only when the supplier reports progress. */
  readonly progress?: number | undefined
  readonly error?: { readonly kind: string; readonly text: string } | undefined
  readonly outputs: readonly MuseGenerationOutput[]
  /** Stored head of the prompt (one job) or its preview (list rows). */
  readonly prompt?: string | undefined
  readonly model?: string | undefined
  readonly project?: string | undefined
  readonly cost?: MuseGenerationCost | undefined
  readonly started_at?: string | undefined
  readonly finished_at?: string | undefined
}

/** Submission acknowledgement; a receipt for a reused key is the original job. */
export interface MuseGenerationReceipt {
  readonly job_id: MuseGenerationJobId
  readonly request_id: MuseGenerationRequestId
  readonly state: MuseGenerationState
}

/** Price the gateway expects for one submission. */
export interface MuseGenerationQuote {
  readonly fen: number | null
  readonly basis: string
}

/** Aspect ratios a generation request may name; suppliers may support a subset. */
export type MuseGenerationRatio = '1:1' | '2:3' | '3:2' | '3:4' | '4:3' | '7:10' | '9:16' | '16:9' | '21:9'

/** Normalized rectangle with each value in 0..1, measured from the top-left corner. */
export interface MuseGenerationRegion {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

/** Inputs shared by every submission. */
interface MuseGenerationCommon {
  /** Project folder label recorded with the job; the gateway does not verify it. */
  readonly project?: string
  readonly model?: string
}

/** One image prompt; `count` asks for several images from the same prompt. */
export interface MuseImageRequest extends MuseGenerationCommon {
  readonly prompt: string
  readonly refs?: readonly MuseGenerationRef[]
  readonly ratio?: MuseGenerationRatio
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
  readonly audio?: boolean
  readonly based_on?: MuseGenerationRef
}

/** Video upscale of one stored source. */
export interface MuseUpscaleRequest extends MuseGenerationCommon {
  readonly source: MuseGenerationRef
  readonly resolution?: string
}

/** Burned-in subtitle removal from one stored source; omission of `region` asks the supplier to find the text. */
export interface MuseEraseRequest extends MuseGenerationCommon {
  readonly source: MuseGenerationRef
  readonly region?: MuseGenerationRegion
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
}

/** Bounded failures without response bodies, signed links or credentials. */
export type MuseGenerationFailure =
  | 'sign-in-required' | 'quota-exhausted' | 'upstream-unavailable' | 'request-conflict' | 'rate-limited' | 'invalid-input'
  | 'forbidden' | 'not-found' | 'not-ready' | 'gone' | 'uncertain' | 'server-not-configured' | 'invalid-response'
  | 'unavailable' | 'upload-failed' | 'file-too-large'

/** Origin-bound private session and explicit transport limits supplied by the product. */
export interface MuseGenerationOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Deadline for one JSON request and its complete reply. */
  readonly requestTimeoutMs: number
  /** Deadline for one direct storage upload. */
  readonly uploadTimeoutMs: number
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
}
