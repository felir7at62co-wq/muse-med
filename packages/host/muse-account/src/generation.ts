/** Current-login transport for paid generation relayed by the Muse gateway; no supplier or storage credential reaches the Host. */
import { sendMuseAccountJson } from './account-details.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'
import { museCallLabelHeaders, type MuseCallLabels } from './call-labels.ts'
import type { MuseGenerationMediaSize } from './types.ts'
import type {
  MuseGenerationFailure, MuseGenerationJob, MuseGenerationJobId, MuseGenerationKind, MuseGenerationListQuery,
  MuseGenerationAlternative, MuseGenerationMediaLink, MuseGenerationMediaRefusal, MuseGenerationMediaType, MuseGenerationModels,
  MuseGenerationOptions, MuseGenerationPage, MuseGenerationQuota, MuseGenerationQuote,
  MuseGenerationReceipt, MuseGenerationRef, MuseGenerationRequestId, MuseGenerationRequests, MusePortrait, MusePortraitId,
  MuseMediaCapacity, MuseMediaOptions,
  MuseVideoEstimate, MuseVideoEstimateItem, MuseVideoProjectId, MuseVideoEpisodeId, MuseVideoShotId, MuseVideoClipId,
} from './generation-types.ts'

/** Gateway job IDs and storage references are short opaque tokens. */
const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
const jobId = z.string().regex(token).transform(value => brandString<MuseGenerationJobId>(value))
const requestId = z.string().regex(token).transform(value => brandString<MuseGenerationRequestId>(value))
const ref = z.string().regex(token).transform(value => brandString<MuseGenerationRef>(value))
/** The gateway's portrait ID; a video names it as `portrait:<id>`. */
export const PORTRAIT_ID = /^c_[A-Za-z0-9_-]{1,80}$/u
/** A portrait ID in the gateway's format, branded. */
export const portraitId = z.string().regex(PORTRAIT_ID).transform(value => brandString<MusePortraitId>(value))
/** Gateway aspect ratios in tool display order. Each model may accept a subset. */
export const generationRatio = z.enum(['1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9', '21:9'])
const state = z.enum(['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'])
const kind = z.enum(['image', 'video', 'upscale', 'erase'])
const mediaType = z.enum(['image', 'video'])
const positive = z.number().positive()
/** Signed storage links are HTTPS only. */
const https = z.string().max(8192).refine(value => value.startsWith('https://') && URL.canParse(value))
const fen = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable()
const text = (max: number) => z.string().max(max)
// The gateway names an output's media kind `kind`; Muse readers use `type`, as the console and cards do.
const output = z.object({ ref, kind: mediaType, w: positive.optional(), h: positive.optional(), sec: positive.optional() })
  .transform(({ kind: type, ...rest }) => ({ ...rest, type }))
const yuan = z.string().regex(/^\d{1,12}\.\d{2}$/u)
const price = z.object({ unit: z.enum(['image', 'second', 'token']).optional(), yuan_per_unit: z.number().nonnegative().nullable().optional(),
  basis: text(500).optional() })
type Health = 'available' | 'failing' | 'unknown'
/** The gateway's health readings of a model it runs. */
const isHealth = (value: string): value is Health => value === 'available' || value === 'failing' || value === 'unknown'
/** A status Muse repeats in a sentence: one short lowercase word. */
const STATUS_WORD = /^[a-z][a-z0-9_-]{0,31}$/u

/**
 * Why a model the gateway lists with a status other than a health reading cannot be used.
 * @param status - The gateway's status, such as `unavailable`.
 * @param reason - The gateway's sentence sent with that status.
 * @returns The gateway's own sentence for `unavailable`; for any other status, a sentence that names it when it is one short
 *   word and adds the gateway's sentence when there is one.
 */
function unusable(status: string, reason: string | undefined): string {
  const given = reason?.trim().slice(0, 200) ?? ''
  if (status === 'unavailable') return given === '' ? '网关把这个模型标为暂不可用，没有说原因。' : given
  const named = STATUS_WORD.test(status) ? `「${status}」` : ''
  return `网关给这个模型的状态${named}是 Muse 不认识的，先不用它；Muse 可能需要更新。${given === '' ? '' : `网关说：${given}`}`
}

// A model's quality note, the gateway's word on how its results compare with the other models', is cut at QUALITY_MAX
// characters rather than refused; its readers drop a blank one.
const QUALITY_MAX = 400
const quality = z.string().max(4096).transform(value => Array.from(value.trim()).slice(0, QUALITY_MAX).join(''))
// An alternative's status other than a health reading is read as unknown health, so the refusal keeps its other models.
// What the gateway measured for a model over its window; a summary it sends in another form is dropped, not the model.
const count = z.number().int().nonnegative()
const stats = z.object({ window_days: count, jobs: count, done: count, failed: count, enough: z.boolean(),
  fail_rate: z.number().min(0).max(1).optional(), content_rejected: count.optional(),
  avg_cost_yuan: z.number().nonnegative().nullable().optional() }).optional().catch(undefined)
const measured = (said: z.infer<typeof stats>) => said === undefined ? {} : { stats: said }
const alternative = z.object({ id: text(200), price: price.optional(), status: text(64).optional(), quality: quality.optional(), stats })
  .transform(({ status, quality: said, stats: counted, ...rest }) => ({ ...rest,
    ...(status === undefined ? {} : { status: isHealth(status) ? status : 'unknown' as const }),
    ...(said === undefined || said === '' ? {} : { quality: said }), ...measured(counted) }))
const recordedAt = z.number().int().min(0).max(8_640_000_000_000_000)

/** Both response parsers retain the same optional fields and drop unrecognized provider data. */
export const generationProgressFields = {
  progress: z.number().min(0).max(1).optional(),
  submission: z.enum(['submitting', 'tracking']).optional(),
  provider_observation: z.object({
    phase: z.enum(['queued', 'running']),
    phase_recorded_at: recordedAt,
    progress_recorded_at: recordedAt.optional(),
  }).optional(),
}

const mediaCapacity = z.object({ limit: count, occupied: count, confirmed: count, available: count, waiting: count,
  own_waiting: count, state: z.enum(['available', 'full', 'unconfirmed']), sampled_at: text(64) })
const mediaQueue = z.object({ provider_accepted: z.boolean().nullable(), earlier_waiting: count.optional() })
// The gateway sends null for a value it does not have, such as a running job's finish time or a job without a project.
// Text limits are twice the gateway's, which cuts by code point while these count UTF-16 units.
// Optional target metadata from an older or damaged gateway stays unknown without hiding the original receipt.
const clipTarget = z.object({
  project_id: z.string().regex(/^pj_[0-9a-f]{16}$/u).transform(value => brandString<MuseVideoProjectId>(value)),
  episode_id: z.string().regex(/^ep_[0-9a-f]{16}$/u).transform(value => brandString<MuseVideoEpisodeId>(value)),
  shot_ids: z.array(z.string().regex(/^sh_[0-9a-f]{16}$/u).transform(value => brandString<MuseVideoShotId>(value)))
    .min(1).max(30).refine(ids => new Set(ids).size === ids.length),
}).optional().catch(undefined)
/** Sanitized diagnostic facts published by a video gateway. */
export const videoFailureDiagnosticSchema = z.object({
  code: z.string().regex(/^VIDEO_[A-Z_]{2,40}$/u),
  stage: z.enum(['host_upload', 'gateway_submit', 'supplier_submit', 'supplier_status', 'output_storage', 'unknown']),
  admission: z.enum(['not_sent', 'refused', 'accepted', 'unknown']),
  evidence: z.enum(['host', 'gateway_refusal', 'transport', 'supplier_http', 'supplier_status', 'gateway_storage', 'stored_job']),
  http_status: z.number().int().min(100).max(599).nullable(),
  provider_code: z.enum(['OutputVideoSensitiveContentDetected', 'content_policy_violation', 'insufficient_user_quota',
    'upstream_text_reply', 'InvalidParameter', 'InvalidParameterValue', 'RateLimitExceeded']).nullable().catch(null),
  parameter: z.enum(['duration', 'duration_sec', 'resolution', 'ratio', 'generate_audio', 'audio', 'prompt', 'content', 'refs', 'first_frame']).nullable(),
  retryable: z.boolean().nullable(), retry_after_seconds: z.number().int().min(0).max(86400).nullable(),
  supplier_usage_tokens: z.number().int().nonnegative().nullable().catch(null), supplier_charge: z.enum(['recorded', 'not_applicable', 'unknown']),
})
const inputSnapshot = z.object({
  reference_ids: z.array(ref).max(9).nullable(), first_frame_known: z.boolean(), first_frame_id: ref.nullable(),
  parameters: z.object({ duration_sec: z.number().int().min(1).max(60).nullable(),
    resolution: z.enum(['480p', '720p', '1080p', '2k', '4k']).nullable(),
    ratio: generationRatio.nullable(), audio: z.boolean().nullable() }),
  clip_id: z.string().regex(/^cl_[0-9a-f]{16}$/u).transform(value => brandString<MuseVideoClipId>(value)).nullable(),
  prompt_sha256: z.string().regex(/^[0-9a-f]{64}$/u).nullable(),
  asset_versions: z.array(z.object({ version: z.number().int().positive().nullable(), ref: ref.nullable() })).max(20).nullable(),
}).optional().catch(undefined)
const job = z.object({
  job_id: jobId, request_id: requestId.optional(), kind, state,
  ...generationProgressFields,
  media_queue: mediaQueue.optional(),
  error: z.object({ kind: text(64), text: text(320), hint: text(200).optional(),
    alternatives: z.array(alternative).max(32).optional(),
    diagnostic: videoFailureDiagnosticSchema.optional().catch(undefined) }).optional(),
  outputs: z.array(output).max(64).default([]),
  prompt: text(1000).nullish(), prompt_preview: text(240).nullish(), model: text(200).nullish(), project: text(200).nullish(),
  purpose: z.enum(['asset', 'shot', 'poster', 'other']).nullish(), episode: z.number().int().min(1).max(10_000).nullish(),
  clip_target: clipTarget,
  input_snapshot: inputSnapshot,
  cost: z.object({ fen, yuan: yuan.nullable().optional(), state: z.enum(['exact', 'estimated', 'unpriced']), basis: text(1000).optional() }).optional(),
  attempts: z.array(z.object({ model: text(200), error_kind: text(64),
    possible_double_charge: z.boolean().optional() })).max(16).optional(),
  started_at: text(64).nullish(), finished_at: text(64).nullish(),
}).transform(({ prompt, prompt_preview, clip_target, ...rest }) => {
  const shown = prompt ?? prompt_preview
  return { ...rest, ...(clip_target === undefined ? {} : { clip_target }),
    ...(shown === undefined || shown === null ? {} : { prompt: shown }) }
})
const receipt = z.object({ job_id: jobId, request_id: requestId, state,
  media_capacity: mediaCapacity.optional(), media_queue: mediaQueue.optional() })
const quote = z.object({ fen, yuan: yuan.nullable().optional(), basis: text(500), model: text(200).optional(),
  cap_fen: fen.optional(), cap_yuan: yuan.nullable().optional(), source_seconds: z.number().positive().optional() })
const mediaOptions = z.object({ muse: quote, jubian: z.object({ operation: z.enum(['erase_subtitle', 'upscale']),
  requires_source_task: z.literal(true), quote: z.null() }) })
const page = z.object({ items: z.array(job).max(50), next: z.string().max(4096).nullable(),
  window: z.object({ from: text(64), to: text(64) }).optional() })
const choices = z.array(z.string().max(64)).max(64)
// The gateway lists a model it does not run with `status: "unavailable"` and its `reason`. That model, and one with any other
// status that is not a health reading, stays listed with `unavailable` instead of making the whole list unreadable. A `note`
// longer than NOTE_MAX characters is cut there rather than refused, and a blank one is dropped.
const NOTE_MAX = 200
// One size an image model offers; `status` says whether it can be made now and `reason` why not.
const spec = z.object({ ratio: text(64), resolution: text(64), size: text(64).optional(), status: text(64), reason: text(400).optional() })
// Optional for older gateways; malformed limits must not be presented as usable choices.
const videoCapabilities = z.object({
  prompt_max_chars: z.number().int().min(1).max(100_000),
  reference_images: z.object({ max_count: z.number().int().min(0).max(9),
    upload_mime_types: z.array(z.string().max(64).regex(/^[a-z]+\/[a-z0-9.+-]+$/u)).min(1).max(16),
    upload_max_bytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER) }),
  first_frame: z.boolean(), first_frame_excludes_refs: z.boolean(), last_frame: z.boolean(),
  reference_video: z.boolean(), reference_audio: z.boolean(), output_count: z.number().int().min(1).max(16),
  audio: z.object({ available: z.boolean(), can_disable: z.boolean(), default: z.boolean() }),
  defaults: z.object({ duration_sec: z.number().int().positive().max(60), resolution: text(64), ratio: text(64) }),
}).refine(value => value.audio.available || !value.audio.default).optional()
const model = z.object({ id: text(200), price: price.optional(), status: text(64).optional(), reason: text(400).optional(),
  last_error_kind: text(64).optional(), last_at: text(64).optional(), ratios: choices.optional(),
  counts: z.array(z.number().int().positive()).max(16).optional(),
  durations: z.array(z.number().int().min(1).max(60)).max(60).optional(),
  resolutions: choices.optional(), specs: z.array(spec).max(128).optional(), capabilities: videoCapabilities,
  unavailable: z.object({ reason: text(200) }).optional(),
  note: z.string().max(4096).transform(value => Array.from(value.trim()).slice(0, NOTE_MAX).join('')).optional(),
  quality: quality.optional(), stats })
  .transform(({ status, reason, unavailable, note, quality: said, stats: counted, ...rest }) => {
    const noted = { ...(note === undefined || note === '' ? {} : { note }), ...(said === undefined || said === '' ? {} : { quality: said }),
      ...measured(counted) }
    if (status === undefined || isHealth(status)) {
      return { ...rest, ...noted, ...(status === undefined ? {} : { status }), ...(unavailable === undefined ? {} : { unavailable }) }
    }
    return { ...rest, ...noted, unavailable: unavailable ?? { reason: unusable(status, reason) } }
  })
// Images have a logical model that walks a channel chain; videos list exact models only.
const family = z.object({
  logical: z.object({ id: text(200), chain: z.array(text(200)).max(32), current: text(200).nullable().optional(),
    cooldown_min: z.number().nonnegative().optional() }).optional(),
  models: z.array(model).max(64),
  // Images: when the gateway last read 剧变's image catalogue, which opens the catalogue sizes in `specs`, and why it has none.
  catalog: z.object({ read_at: text(64).nullable(), reason: text(400).optional() }).optional(),
  // The gateway's remark on resolutions for this kind, such as which one is cheap and usual; cut and blank-dropped like a note.
  resolution_note: z.string().max(4096).transform(value => Array.from(value.trim()).slice(0, NOTE_MAX).join('')).optional(),
}).transform(({ resolution_note: said, ...rest }) => ({ ...rest, ...(said === undefined || said === '' ? {} : { resolution_note: said }) }))
// A gateway without spending caps sends no cap_fen; null is a cap it could not work out.
const estimate = z.object({ fen, yuan: yuan.nullable().optional(), cap_fen: fen.optional(), basis: text(500),
  items: z.array(z.object({ fen, yuan: yuan.nullable().optional(), cap_fen: fen.optional(), basis: text(500) })).max(200),
  portrait_fallback: z.array(z.object({ char_id: portraitId, fail_reason: text(1000).optional(), text: text(1000) })).max(100).optional() })
const portrait = z.object({ char_id: portraitId, status: z.enum(['pending', 'active', 'failed']), fail_reason: text(1000).optional(),
  checked_at: text(64).nullable() }).transform(({ char_id, status, fail_reason, checked_at }) => ({ char_id, status, checked_at,
  ...(fail_reason === undefined ? {} : { fail_reason }) }))
// upscale and erase are null while the gateway has no subtitle and upscale supplier configured.
const models = z.object({ image: family, video: family,
  upscale: z.object({ resolutions: choices.optional(), price: price.optional() }).nullable(),
  erase: z.object({ price: price.optional() }).nullable() })
const upload = z.object({
  ref, put_url: https,
  headers: z.record(z.string().max(256), z.string().max(4096)).default({}), expires_at: z.number().positive(),
})
const media = z.object({ items: z.array(z.union([
  z.object({ ref, ok: z.literal(true), url: https,
    expires_at: z.number().positive(), kind: mediaType, mime: text(128).optional(), bytes: z.number().int().positive().optional(),
    width: positive.optional(), height: positive.optional(), duration_sec: positive.optional(), thumb: z.boolean().optional() }),
  z.object({ ref, ok: z.literal(false), code: text(32), reason: text(200).optional() }),
])).max(120) })
const failure = z.object({ code: z.string().max(64).optional(), reason: z.string().max(400).optional(),
  hint: z.string().max(200).optional(), alternatives: z.array(alternative).max(32).optional(),
  media_capacity: mediaCapacity.optional(), media_options: mediaOptions.optional(),
  limit_fen: z.number().int().nonnegative().optional(), left_fen: z.number().int().nonnegative().optional(),
  need_fen: z.number().int().nonnegative().optional() })
const amount = z.number().int().nonnegative().nullish().transform(value => value ?? null)
const quotaView = z.object({ month: z.string().max(16).nullish().transform(value => value ?? null), limit_fen: amount, used_fen: amount,
  left_fen: amount, unpriced: amount, enforced: z.boolean().nullish().transform(value => value ?? null), blocked: z.boolean(),
  reason: z.string().max(400).optional().transform(value => value?.slice(0, 160)),
  as_of: z.string().max(40).nullish().transform(value => value ?? null), stale: z.boolean() })

/** Gateway refusal codes mapped to product failures; unknown codes are not trusted. */
const REFUSALS: Readonly<Record<string, MuseGenerationFailure>> = {
  quota_exhausted: 'quota-exhausted', upstream_unavailable: 'upstream-unavailable', request_conflict: 'request-conflict',
  forbidden: 'forbidden', not_found: 'not-found', not_ready: 'not-ready', gone: 'gone', invalid_request: 'invalid-input',
  gen_not_configured: 'server-not-configured', gateway_restarting: 'unavailable', cursor_mismatch: 'invalid-input',
  model_unavailable: 'invalid-input', portrait_fallback_unconfirmed: 'portrait-fallback-unconfirmed',
  source_length_unknown: 'source-length-unknown',
  mediakit_shared_capacity: 'mediakit-shared-capacity',
}

/** Fixed generation failure; the gateway's short reason is kept only for codes it owns. */
export class MuseGenerationError extends Error {
  /**
   * @param code - Safe product failure.
   * @param reason - Gateway sentence for a known refusal, at most 160 characters.
   * @param retryAfter - Optional server delay in seconds.
   * @param hint - Logical model the gateway suggests after a named image model's supplier failed.
   * @param alternatives - Other video models usable now, after a video model's supplier failed; the gateway never switches itself.
   * @param quota - What is left, with a `quota-exhausted` refusal that names it: the money ledger adds what the call
   *   needs, the console's stop list this month's quota.
   * @param media - Capacity snapshot and route options for a definite shared-capacity refusal.
   */
  constructor(readonly code: MuseGenerationFailure, readonly reason?: string, readonly retryAfter?: number, readonly hint?: string,
    readonly alternatives?: readonly MuseGenerationAlternative[],
    readonly quota?: { readonly limit_fen?: number; readonly left_fen: number; readonly need_fen?: number },
    readonly media?: { readonly media_capacity?: MuseMediaCapacity | undefined; readonly media_options?: MuseMediaOptions | undefined }) {
    super(`Muse generation: ${code}`)
  }
}

function retryAfter(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (header === null || !/^\d+$/u.test(header)) return undefined
  const seconds = Number(header)
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86_400 ? seconds : undefined
}

async function cancelBody(response: Response | undefined): Promise<void> {
  if (response?.body == null || response.bodyUsed) return
  try { await response.body.cancel() }
  catch (_error) { /* The transport may have already errored its aborted body. */ }
}

/** Read one complete JSON reply within the byte limit. */
async function bounded(response: Response, maxBytes: number): Promise<unknown> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new MuseGenerationError('invalid-response')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.byteLength > maxBytes) throw new MuseGenerationError('invalid-response')
  try { return JSON.parse(new TextDecoder().decode(bytes)) }
  catch (_error) { throw new MuseGenerationError('invalid-response') }
}

// History may return project data only for the exact object or filter the owner requested. A status alone is insufficient.
function matchesProjectRead(path: string, value: unknown): boolean {
  const [route, query] = path.split('?')
  const [kind, id, sub] = (route ?? '').split('/')
  if (id !== undefined) {
    if (kind === 'episodes' && sub === 'shots') {
      return z.object({ episode_id: z.literal(id), shots: z.array(z.unknown()) }).safeParse(value).success
    }
    if (kind === 'clips' && sub === 'media') return true // Host-only signed link or original Jubian task reference.
    return z.object({ id: z.literal(id) }).safeParse(value).success
  }
  if (kind === 'projects') return z.object({ projects: z.array(z.object({ id: z.string() })) }).safeParse(value).success
  if (kind !== 'clips') return false
  const params = new URLSearchParams(query)
  const shot = params.get('shot'), episode = params.get('episode'), project = params.get('project')
  const page = z.object({ clips: z.array(z.object({ id: z.string(), shots: z.array(z.string()),
    episode_id: z.string(), project_id: z.string() })) }).safeParse(value)
  return page.success && page.data.clips.every(clip => (shot === null || clip.shots.includes(shot))
    && (episode === null || clip.episode_id === episode) && (project === null || clip.project_id === project))
}

/** Submission, query and signing requests made with the current private Muse login. */
export class MuseGenerationClient {
  private readonly origin: string

  /**
   * @param options - Gateway origin, private session file and transport limits.
   * @param historyLogin - If present, restrict every request to reads under that exact login. Absent on production clients.
   */
  constructor(private readonly options: MuseGenerationOptions, private readonly historyLogin?: {
    readonly fingerprint: string
    readonly current: () => Promise<void>
  }) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /** Read and authorize the very cookie used by the request, including subsequent pages and media lookups. */
  private async login(method: string, path: string) {
    const session = await readMuseSession(this.options.sessionFile, this.origin)
    if (session === null) throw new MuseGenerationError('sign-in-required')
    if (this.historyLogin !== undefined) {
      // media only exchanges existing output references for short-lived download links.
      const allowed = method === 'GET' ? path.startsWith('/api/muse/video-projects/')
        || path === '/api/muse/gen/models' || /^\/api\/muse\/gen\/jobs(?:[/?]|$)/u.test(path)
        : method === 'POST' && path === '/api/muse/gen/media'
      if (!allowed || museSessionIdentity(session) !== this.historyLogin.fingerprint) throw new MuseGenerationError('forbidden')
      await this.historyLogin.current()
    }
    return session
  }

  /** @returns The failure, and whether the gateway named it with a code it owns. */
  private async refusal(response: Response, maxBytes: number): Promise<{ error: MuseGenerationError; named: boolean }> {
    let body: z.infer<typeof failure> = {}
    try { body = failure.parse(await bounded(response, maxBytes)) }
    catch (_error) { /* A body without the gateway's fields is an unknown refusal. */ }
    const known = body.code === undefined || body.code === 'mediakit_shared_capacity' && response.status !== 409
      ? undefined : REFUSALS[body.code]
    const reason = known === undefined || body.reason === undefined ? undefined : body.reason.slice(0, 160)
    if (response.status === 429) return { error: new MuseGenerationError('rate-limited', reason, retryAfter(response)), named: true }
    // A named model that failed comes with the logical model to use instead.
    const hintValid = body.hint !== undefined && /^[a-z][a-z0-9.-]{0,63}$/u.test(body.hint)
    const hint = known === 'upstream-unavailable' && hintValid ? body.hint : undefined
    const alternatives = known === 'upstream-unavailable' ? body.alternatives : undefined
    const quota = known === 'quota-exhausted' && body.left_fen !== undefined ? { left_fen: body.left_fen,
      ...(body.limit_fen === undefined ? {} : { limit_fen: body.limit_fen }),
      ...(body.need_fen === undefined ? {} : { need_fen: body.need_fen }) } : undefined
    if (known !== undefined) {
      const media = known === 'mediakit-shared-capacity'
        ? { ...(body.media_capacity === undefined ? {} : { media_capacity: body.media_capacity }),
          ...(body.media_options === undefined ? {} : { media_options: body.media_options }) }
        : undefined
      return { error: new MuseGenerationError(known, reason, retryAfter(response), hint, alternatives, quota, media), named: true }
    }
    const unnamed = (code: MuseGenerationFailure, after?: number) =>
      ({ error: new MuseGenerationError(code, undefined, after), named: false })
    if (response.status === 402) return unnamed('quota-exhausted')
    if (response.status === 400 || response.status === 422) return unnamed('invalid-input')
    if (response.status === 403) return unnamed('forbidden')
    if (response.status === 404 || response.status === 405) return unnamed('server-not-configured')
    return unnamed('unavailable', retryAfter(response))
  }

  /** One same-origin JSON request with the login cookie and the call's ledger label headers; redirects are answered, not followed. */
  private async send(method: string, path: string, body: object | undefined, cookie: string, signal: AbortSignal,
    labels: Readonly<Record<string, string>> = {}): Promise<Response> {
    return await sendMuseAccountJson(this.options.fetcher ?? fetch, new URL(path, this.origin),
      { method, signal, cookie, origin: this.origin, body, headers: labels })
  }

  /**
   * Send one authenticated JSON request.
   * @param paid - A paid submission: every transport or server failure after sending, a conflict over its key, and a reply
   * that cannot be read leave acceptance unknown.
   */
  private async request<T>(method: 'GET' | 'POST', path: string, body: object | undefined, schema: z.ZodType<T>,
    signal: AbortSignal | undefined, paid = false, labels: Readonly<Record<string, string>> = {},
    timeoutMs = this.options.requestTimeoutMs): Promise<T> {
    signal?.throwIfAborted()
    const session = await this.login(method, path)
    signal?.throwIfAborted()
    const ceiling = AbortSignal.timeout(timeoutMs)
    const requestSignal = AbortSignal.any([ceiling, ...(signal === undefined ? [] : [signal])])
    let response: Response | undefined
    try {
      try {
        response = await this.send(method, path, body, session.cookie, requestSignal, labels)
      } catch (_error) {
        signal?.throwIfAborted()
        throw new MuseGenerationError(paid ? 'uncertain' : 'unavailable')
      }
      if (response.status === 303 || response.status === 401) throw new MuseGenerationError('sign-in-required')
      if (!response.ok) {
        const refused = await this.refusal(response, this.options.maxReplyBytes)
        // Only a refusal the gateway names, or a client error, proves a paid submission was not accepted.
        if (paid && !refused.named && response.status >= 500) throw new MuseGenerationError('uncertain')
        // A conflict means the key already holds a submission, which may be an earlier one that was accepted and charged.
        if (paid && refused.error.code === 'request-conflict') throw new MuseGenerationError('uncertain', refused.error.reason)
        throw refused.error
      }
      let reply: unknown
      try { reply = await bounded(response, this.options.maxReplyBytes) }
      catch (error) {
        // The gateway answered 2xx, so a paid submission may have been accepted although its receipt cannot be read.
        if (!paid) throw error
        signal?.throwIfAborted()
        throw new MuseGenerationError('uncertain')
      }
      const parsed = schema.safeParse(reply)
      if (!parsed.success) throw new MuseGenerationError(paid ? 'uncertain' : 'invalid-response')
      return parsed.data
    } catch (error) {
      signal?.throwIfAborted()
      if (ceiling.aborted) throw new MuseGenerationError(paid ? 'uncertain' : 'unavailable')
      throw error
    } finally {
      await cancelBody(response)
    }
  }

  /**
   * Call one video project route (`/api/muse/video-projects/<path>`) with the current login. Answers that are JSON come back
   * with their status, refusals included, so a caller keeps the gateway's `reason` and, on a stale write, the `current` object.
   * @param method - HTTP method.
   * @param path - Route below `/api/muse/video-projects/`, with any query string.
   * @param body - JSON body for writes.
   * @param signal - Caller cancellation.
   * @returns Status and parsed JSON body.
   * @throws {MuseGenerationError} `sign-in-required` without a login, `unavailable` when the gateway cannot be reached or answers
   *   without JSON, `invalid-response` for a reply over the byte limit.
   */
  async videoProject(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body: object | undefined,
    signal?: AbortSignal): Promise<{ readonly status: number; readonly body: unknown }> {
    if (!/^[a-z]+(?:\/[A-Za-z0-9_]+){0,2}(?:\?[A-Za-z0-9_=&%.-]*)?$/u.test(path)) throw new MuseGenerationError('invalid-input')
    signal?.throwIfAborted()
    const session = await this.login(method, '/api/muse/video-projects/' + path)
    signal?.throwIfAborted()
    const requestSignal = AbortSignal.any([AbortSignal.timeout(this.options.requestTimeoutMs), ...(signal === undefined ? [] : [signal])])
    let response: Response | undefined
    try {
      try {
        response = await this.send(method, '/api/muse/video-projects/' + path, body, session.cookie, requestSignal)
      } catch (_error) {
        signal?.throwIfAborted()
        throw new MuseGenerationError('unavailable')
      }
      if (response.status === 303 || response.status === 401) throw new MuseGenerationError('sign-in-required')
      let reply: unknown
      try { reply = await bounded(response, this.options.maxReplyBytes) }
      catch (error) {
        if (response.ok) throw error
        throw new MuseGenerationError('unavailable')
      }
      if (this.historyLogin && response.ok && !matchesProjectRead(path, reply)) throw new MuseGenerationError('invalid-response')
      return { status: response.status, body: reply }
    } finally {
      await cancelBody(response)
    }
  }

  /**
   * Ask the price of one submission without spending.
   * @param operation - Paid operation.
   * @param body - The submission content; uploaded references may be omitted.
   * @param signal - Caller cancellation.
   * @returns Price in fen, or null when the gateway cannot price it.
   */
  async quote<K extends MuseGenerationKind>(operation: K, body: MuseGenerationRequests[K],
    signal?: AbortSignal): Promise<MuseGenerationQuote> {
    const quotedBody = operation === 'video' ? { ...body, expected_quote_fen: undefined } : body
    return await this.request('POST', `/api/muse/gen/${operation}/quote`, quotedBody, quote, signal)
  }

  /**
   * Make one billable submission under a stable key.
   * @param operation - Paid operation.
   * @param key - Stable request ID; the same key with identical content returns the original receipt.
   * @param body - The submission content.
   * @param carded - The owner confirmed this spend on the money card.
   * @param signal - Caller cancellation.
   * @param labels - The Session, Bot and batch used by the ledger, and the optional pre-submission MediaKit capacity choice.
   * @returns The gateway receipt.
   * @throws {MuseGenerationError} `uncertain` when acceptance cannot be confirmed; use `videoReceipt` for a video read-back.
   *   `portrait-fallback-unconfirmed` when a clip names a portrait whose enrolment failed without `confirm_portrait_fallback`.
   */
  async submit<K extends MuseGenerationKind>(operation: K, key: MuseGenerationRequestId, body: MuseGenerationRequests[K], carded: boolean,
    signal?: AbortSignal, labels: MuseCallLabels & { readonly offerJubian?: boolean } = {}): Promise<MuseGenerationReceipt> {
    const offer = labels.offerJubian === true && (operation === 'erase' || operation === 'upscale') ? '?capacity=offer' : ''
    // 剧变 enrols a portrait during the first video that names it, so the gateway may take longer to answer that submission.
    const video = operation === 'video' ? body as MuseGenerationRequests['video'] : undefined
    const named = [...(video?.refs ?? []), ...(video?.first_frame === undefined ? [] : [video.first_frame])]
    const portrait = named.some(each => each.startsWith('portrait:'))
    return await this.request('POST', `/api/muse/gen/${operation}${offer}`, { request_id: key, ...body, carded }, receipt, signal, true,
      museCallLabelHeaders(labels), portrait ? this.options.portraitSubmitTimeoutMs : this.options.requestTimeoutMs)
  }

  /**
   * Read an existing video receipt under its original key and inputs without admitting a missing job.
   * @param key - Original request ID.
   * @param body - Original generation inputs.
   * @param carded - Whether the original request was confirmed.
   * @param signal - Caller cancellation.
   * @param labels - Original accounting labels.
   * @returns The existing receipt; a missing receipt is a refusal.
   */
  async videoReceipt(key: MuseGenerationRequestId, body: MuseGenerationRequests['video'], carded: boolean,
    signal?: AbortSignal, labels: MuseCallLabels = {}): Promise<MuseGenerationReceipt> {
    return await this.request('POST', '/api/muse/gen/video', { request_id: key, ...body, carded, receipt_only: true }, receipt, signal, false,
      museCallLabelHeaders(labels))
  }

  /**
   * Read shared MediaKit occupancy and the current caller's waiting count.
   * @param signal - Caller cancellation.
   * @returns A read-only capacity snapshot.
   */
  async mediaCapacity(signal?: AbortSignal): Promise<MuseMediaCapacity> {
    return await this.request('GET', '/api/muse/gen/media-capacity', undefined, mediaCapacity, signal)
  }

  /**
   * Read one job; this never starts supplier work.
   * @param id - Gateway job ID.
   * @param signal - Caller cancellation.
   * @returns The job with its stored prompt head.
   */
  async job(id: MuseGenerationJobId, signal?: AbortSignal): Promise<MuseGenerationJob> {
    return await this.request('GET', `/api/muse/gen/jobs/${encodeURIComponent(id)}`, undefined, job, signal)
  }

  /**
   * Page through one person's jobs by time; the gateway enforces who may be read.
   * @param query - Filters and continuation cursor.
   * @param signal - Caller cancellation.
   * @returns Rows with prompt previews and the next cursor.
   */
  async list(query: MuseGenerationListQuery, signal?: AbortSignal): Promise<MuseGenerationPage> {
    const params = new URLSearchParams()
    for (const [name, value] of Object.entries(query)) if (value !== undefined) params.set(name, String(value))
    const suffix = params.size === 0 ? '' : `?${params.toString()}`
    return await this.request('GET', `/api/muse/gen/jobs${suffix}`, undefined, page, signal)
  }

  /**
   * Read the models each operation offers: the default logical model and its channel order, each exact model's price,
   * options and last known status.
   * @param signal - Caller cancellation.
   * @returns Per-operation model lists.
   */
  async models(signal?: AbortSignal): Promise<MuseGenerationModels> {
    return await this.request('GET', '/api/muse/gen/models', undefined, models, signal)
  }

  /**
   * Read the signed-in person's generation quota for this month.
   * @param signal - Caller cancellation.
   * @returns The quota, or undefined from a gateway that has no quota route yet.
   */
  async quota(signal?: AbortSignal): Promise<MuseGenerationQuota | undefined> {
    try { return await this.request('GET', '/api/muse/gen/quota', undefined, quotaView, signal) }
    catch (error) {
      if (error instanceof MuseGenerationError && (error.code === 'not-found' || error.code === 'server-not-configured')) return undefined
      throw error
    }
  }

  /**
   * Price a batch of video shots without recording or spending, for multi-episode totals.
   * @param items - Up to 200 entries of model, options, seconds per shot and shot count.
   * @param signal - Caller cancellation.
   * @returns The total and per-item prices; an item that cannot be priced makes it and the total null.
   */
  async videoEstimate(items: readonly MuseVideoEstimateItem[], signal?: AbortSignal): Promise<MuseVideoEstimate> {
    if (items.length === 0 || items.length > 200) throw new MuseGenerationError('invalid-input')
    return await this.request('POST', '/api/muse/gen/video/estimate', { items }, estimate, signal)
  }

  /**
   * Register one stored face image as a portrait with 剧变 through the gateway. It is free, and the same image returns the same ID.
   * @param image - An uploaded or generated png, jpeg or webp image the caller may reference.
   * @param signal - Caller cancellation.
   * @returns The portrait, `pending` until a video first names it.
   */
  async enrolPortrait(image: MuseGenerationRef, signal?: AbortSignal): Promise<MusePortrait> {
    return await this.request('POST', '/api/muse/gen/portraits', { ref: image }, portrait, signal)
  }

  /**
   * Read where a portrait's enrolment stands; the gateway reads 剧变 again when its stored state is old.
   * @param id - A portrait of the caller or of a video project the caller is a member of.
   * @param signal - Caller cancellation.
   * @returns The portrait.
   */
  async portrait(id: MusePortraitId, signal?: AbortSignal): Promise<MusePortrait> {
    return await this.request('GET', `/api/muse/gen/portraits/${encodeURIComponent(id)}`, undefined, portrait, signal)
  }

  /**
   * Store one local file for use as a generation input. The signed upload URL stays inside this method.
   * @param file - The bytes, their media type, MIME type and SHA-256 digest.
   * @param signal - Caller cancellation.
   * @returns The storage reference to name in a request.
   */
  async upload(file: { readonly kind: MuseGenerationMediaType; readonly mime: string; readonly sha256: string; readonly body: Blob },
    signal?: AbortSignal): Promise<MuseGenerationRef> {
    const limit = file.kind === 'image' ? this.options.maxImageBytes : this.options.maxVideoBytes
    if (file.body.size > limit) throw new MuseGenerationError('file-too-large')
    const signed = await this.request('POST', '/api/muse/gen/upload',
      { kind: file.kind, mime: file.mime, bytes: file.body.size, sha256: file.sha256 }, upload, signal)
    const ceiling = AbortSignal.timeout(this.options.uploadTimeoutMs)
    let response: Response | undefined
    try {
      // The storage host receives no Muse cookie; the signature in the URL authorizes this one object.
      response = await (this.options.fetcher ?? fetch)(signed.put_url, {
        method: 'PUT', redirect: 'error', body: file.body, headers: signed.headers,
        signal: AbortSignal.any([ceiling, ...(signal === undefined ? [] : [signal])]),
      })
    } catch (_error) {
      signal?.throwIfAborted()
      throw new MuseGenerationError('upload-failed')
    } finally {
      await cancelBody(response)
    }
    if (!response.ok) throw new MuseGenerationError('upload-failed')
    return signed.ref
  }

  /**
   * Sign short-lived links for stored outputs the caller may read. Host-internal: links never reach a model or a log.
   * @param refs - Output references, at most 120.
   * @param signal - Caller cancellation.
   * @param size - `thumb` asks storage for a reduced picture; a link with `thumb: false` is the full file.
   * @returns One entry per reference, in order: a link, or a failure code with the gateway's sentence where it gave one.
   */
  async media(refs: readonly MuseGenerationRef[], signal?: AbortSignal,
    size: MuseGenerationMediaSize = 'full'): Promise<Array<MuseGenerationMediaLink | MuseGenerationMediaRefusal>> {
    if (refs.length === 0) return []
    if (refs.length > 120) throw new MuseGenerationError('invalid-input')
    const signed = await this.request('POST', '/api/muse/gen/media', { refs, size }, media, signal)
    if (signed.items.length !== refs.length || signed.items.some((item, index) => item.ref !== refs[index])) {
      throw new MuseGenerationError('invalid-response')
    }
    return signed.items.map(item => item.ok
      ? { ref: item.ref, url: item.url, expires_at: item.expires_at, kind: item.kind,
        ...(item.mime === undefined ? {} : { mime: item.mime }), ...(item.bytes === undefined ? {} : { bytes: item.bytes }),
        ...(item.width === undefined ? {} : { width: item.width }), ...(item.height === undefined ? {} : { height: item.height }),
        ...(item.duration_sec === undefined ? {} : { duration_sec: item.duration_sec }),
        ...(item.thumb === undefined ? {} : { thumb: item.thumb }) }
      : { ref: item.ref, code: item.code, ...(item.reason === undefined ? {} : { reason: item.reason }) })
  }
}
