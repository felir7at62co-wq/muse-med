/**
 * Video batches: a plan of many episodes' shots with the gateway's free estimate, a background runner that submits and
 * follows every shot of a confirmed batch, the durable record under the account home, and the read model for tools and cards.
 */
import { createHash, randomBytes } from 'node:crypto'
import { lstat, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import type { MuseCallBot, MuseCallLabels } from './call-labels.ts'
import { generationRatio, MuseGenerationError, PORTRAIT_ID, portraitId, videoFailureDiagnosticSchema, type MuseGenerationClient } from './generation.ts'
import type {
  MuseGenerationJob, MuseGenerationJobId, MuseGenerationModel, MuseGenerationModelFamily, MuseGenerationReceipt, MuseGenerationRef,
  MuseGenerationRequestId,
  MusePortraitFallback, MusePortraitId, MuseVideoBatchCounts, MuseVideoBatchEdits, MuseVideoBatchEpisode, MuseVideoBatchId,
  MuseVideoProjectId, MuseVideoEpisodeId, MuseVideoShotId,
  MuseVideoBatchParams, MuseVideoBatchShot, MuseVideoBatchStop, MuseVideoBatchView, MuseVideoEstimateItem,
} from './generation-types.ts'
import type { MuseVideoBatchActivities, MuseVideoBatchActivity } from './types.ts'
import { MuseVideoWorkbench, type MuseWorkbenchPlace } from './video-workbench.ts'

/** The gateway prices at most this many estimate entries per request. */
const ESTIMATE_ITEMS = 200
/** Longest time a batch changed by an upload or a job's progress waits before it is written; submissions are written at once. */
const WRITE_DELAY_MS = 1000
/** Rows `list` and `activity` return. */
const LIST_LIMIT = 20

const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
/** A reference to a portrait: `portrait:<id>`; the gateway sends it to 剧变 as `portrait://<id>`. */
const PORTRAIT_REF = 'portrait:'
const batchIdPattern = /^vb[0-9a-f]{10}$/u
const ref = z.string().regex(token).transform(value => brandString<MuseGenerationRef>(value))
const jobId = z.string().regex(token).transform(value => brandString<MuseGenerationJobId>(value))
const fen = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const price = z.object({ unit: z.enum(['image', 'second', 'token']).optional(), yuan_per_unit: z.number().nonnegative().nullable().optional(),
  basis: z.string().optional() })
const stop = z.object({
  reason: z.enum(['failed', 'uncertain', 'over-estimate', 'stopped-by-person', 'interrupted']),
  episode: z.string().optional(), shot: z.string().optional(), job_id: jobId.optional(), text: z.string().optional(),
  kind: z.string().optional(), hint: z.string().optional(), cost_fen: fen.nullable().optional(),
  alternatives: z.array(z.object({ id: z.string(), price: price.optional(), status: z.enum(['available', 'failing', 'unknown']).optional(),
    quality: z.string().optional(), stats: z.object({ window_days: z.number(), jobs: z.number(), done: z.number(), failed: z.number(),
      enough: z.boolean(), fail_rate: z.number().optional(), content_rejected: z.number().optional(),
      avg_cost_yuan: z.number().nullable().optional() }).optional() })).optional(),
})
/** Where a generated video lands in a video project: adjacent shots of one episode, checked by the gateway before any charge. */
const clipPlace = z.object({
  project_id: z.string().regex(/^pj_[0-9a-f]{16}$/u), episode_id: z.string().regex(/^ep_[0-9a-f]{16}$/u),
  shot_ids: z.array(z.string().regex(/^sh_[0-9a-f]{16}$/u)).min(1).max(30).readonly(),
  replaces: z.string().regex(/^cl_[0-9a-f]{16}$/u).exactOptional(), ask: z.string().max(4000).exactOptional(),
})
/**
 * One video request as it was sent; its fields keep the order they were sent in. `audio` stays only on requests saved before
 * sound was left to the model, so reading such a shot back sends the same request.
 */
const sentBody = z.object({
  prompt: z.string().min(1), refs: z.array(ref).readonly().exactOptional(), first_frame: ref.exactOptional(),
  duration_sec: z.number().positive(), model: z.string().min(1),
  resolution: z.string().exactOptional(), ratio: generationRatio.exactOptional(),
  audio: z.boolean().exactOptional(), project: z.string().exactOptional(), purpose: z.literal('shot').exactOptional(),
  episode: z.number().int().min(1).max(10_000).exactOptional(), clip: clipPlace.exactOptional(),
  expected_quote_fen: fen.nullable().exactOptional(), confirm_portrait_fallback: z.literal(true).exactOptional(),
})
const shotRecord = z.object({
  shot: z.string().min(1).max(40), seq: z.number().int().positive(), prompt: z.string().min(1),
  refs: z.array(ref), files: z.array(z.string()), first_frame: ref.optional(), first_frame_file: z.string().optional(),
  duration_sec: z.number().positive(), estimate_fen: fen.nullable(), clip: clipPlace.exactOptional(),
  /** Why the shot was sent without a workbench place although its batch names a drama; such a shot is not placed again. */
  workbench: z.string().max(400).optional(),
  /** The gateway's most this shot can be charged, shared like its estimate; absent when the gateway gave no cap. */
  cap_fen: fen.nullable().optional(),
  state: z.enum(['queued', 'running', 'done', 'failed', 'uncertain']),
  /** Earlier failed attempts; the request key carries `-r<retries>` from the first retry on. */
  retries: z.number().int().nonnegative(),
  job_id: jobId.optional(),
  failure: z.object({ kind: z.string().max(64), text: z.string().max(320),
    diagnostic: videoFailureDiagnosticSchema.optional().catch(undefined) }).optional(),
  /**
   * The request last sent under the shot's current key, written to the file before it is sent. A loaded shot still `queued`
   * with it got no answer before the Host stopped and becomes uncertain; an uncertain shot without a job is read back by
   * retaining its key and generation inputs. Legacy requests gain the shot's saved confirmation price before read-back.
   */
  sent: z.object({
    key: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u).transform(value => brandString<MuseGenerationRequestId>(value)),
    body: sentBody, carded: z.boolean(),
  }).optional(),
  uploaded: z.object({ refs: z.array(ref), first_frame: ref.optional() }).optional(),
  outputs: z.array(z.object({ ref, sec: z.number().positive().optional() })).optional(),
  cost: z.object({ fen: fen.nullable(), state: z.enum(['exact', 'estimated', 'unpriced']) }).optional(),
  /** Known cost of earlier failed attempts. */
  earlier_fen: fen,
  /** Progress the supplier last reported while the shot ran, 0 to 1. */
  progress: z.number().min(0).max(1).optional(),
  /** Times of the request last sent under the shot's current key, as `MuseVideoShotTiming` describes them. */
  timing: z.object({ sent_at: z.string().optional(), accepted_at: z.string().optional(), job_started_at: z.string().optional(),
    job_finished_at: z.string().optional(), ended_at: z.string().optional() }).optional(),
})
const batchRecord = z.object({
  version: z.literal(1),
  batch_id: z.string().regex(batchIdPattern).transform(value => brandString<MuseVideoBatchId>(value)),
  revision: z.number().int().nonnegative(),
  state: z.enum(['awaiting', 'running', 'stopped', 'done', 'interrupted']),
  session_id: z.string().nullable(), cwd: z.string().nullable(), project: z.string().nullable(),
  params: z.object({ model: z.string().min(1), resolution: z.string().nullable(), ratio: generationRatio.nullable() }),
  episodes: z.array(z.object({ episode: z.string().min(1).max(20), shots: z.array(shotRecord).min(1) })).min(1),
  stop: stop.optional(),
  created_at: z.string(), started_at: z.string(), finished_at: z.string().nullable(),
  /** When the latest start or resume ran the batch; absent in batches written before it was kept. */
  run_started_at: z.string().optional(),
  /**
   * The money card of each start and resume, oldest first: when that run started, what the batch had spent before it, and the
   * estimate and cap the card showed, null when it showed none. The latest card sets the spending line. Absent before a start
   * and in batches written before cards were kept.
   */
  cards: z.array(z.object({ started_at: z.string(), before_fen: fen, estimate_fen: fen.nullable(), cap_fen: fen.nullable() })).optional(),
  /**
   * Portraits the latest estimate named whose enrolment failed. The money card of a start or resume shows them, and once it is
   * confirmed the shots that name them are sent with `confirm_portrait_fallback`.
   */
  portrait_fallback: z.array(z.object({ char_id: portraitId, fail_reason: z.string().optional(), text: z.string() })).optional(),
  /** Whether the end notice reached the confirming conversation. */
  notified: z.boolean(),
})

/** Check a planned clip place; the gateway checks that the shots exist, are adjacent and may be changed. */
function placeOf(where: string, place: MuseVideoClipPlace): z.output<typeof clipPlace> {
  const parsed = clipPlace.safeParse(place)
  if (!parsed.success) throw new MuseGenerationError('invalid-input', `${where}的 clip 要写成 {project_id, episode_id, shot_ids, replaces?, ask?}，编号来自 video_project。`)
  return parsed.data
}

/** Durable record of one batch, kept as `<batch_id>.json`; Host-internal. */
export type MuseVideoBatchRecord = z.infer<typeof batchRecord>
type ShotRecord = MuseVideoBatchRecord['episodes'][number]['shots'][number]
type EpisodeRecord = MuseVideoBatchRecord['episodes'][number]
type ShotRequest = NonNullable<ShotRecord['sent']>['body']

/** One shot as the agent planned it; references are checked here and working-folder files are uploaded when the batch starts. */
export interface MuseVideoShotPlan {
  readonly shot: string
  readonly prompt: string
  readonly refs?: readonly string[] | undefined
  readonly files?: readonly string[] | undefined
  readonly first_frame?: string | undefined
  readonly first_frame_file?: string | undefined
  readonly duration_sec?: number | undefined
  /** Video project shots this video lands on; the gateway records the clip with the job. */
  readonly clip?: MuseVideoClipPlace | undefined
}

/** Where one video lands in a video project. */
export type MuseVideoClipPlace = z.input<typeof clipPlace>

/** One episode as the agent planned it. */
export interface MuseVideoEpisodePlan {
  readonly episode: string
  readonly shots: readonly MuseVideoShotPlan[]
}

/** A new batch to plan: its identity, project label, parameters, default shot length and episodes. */
export interface MuseVideoBatchPlanInput {
  readonly batchId: MuseVideoBatchId
  readonly project: string | null
  readonly params: MuseVideoBatchParams
  /** Seconds for a shot without its own `duration_sec`; `script` requires every shot to carry its own. */
  readonly seconds: 'script' | number
  readonly episodes: readonly MuseVideoEpisodePlan[]
}

/** Shots a confirmation is about, with the seconds and estimate they add up to. */
export interface MuseVideoBatchPending {
  readonly episodes: ReadonlyArray<{
    readonly episode: string
    readonly shots: number
    readonly seconds: number
    readonly estimate_fen: number | null
  }>
  readonly shots: number
  readonly seconds: number
  readonly estimate_fen: number | null
  /** Shots among them that failed before and are submitted again. */
  readonly retried: number
  /** What their failed attempts are known to have cost, in fen; a cost the gateway never reported counts as 0. */
  readonly retried_earlier_fen: number
  /** Their estimate for this new attempt in fen; null when any of them is unpriced. */
  readonly retried_fen: number | null
  /**
   * Uncertain shots without a job that a resume looks up by their original keys and inputs. If the gateway
   * has no receipt the shot stays uncertain; the lookup cannot submit it.
   */
  readonly read_back: number
  /** Their earlier estimate in fen; null when any of them was unpriced. */
  readonly read_back_fen: number | null
  /**
   * The most the shots this start or resume submits or reads back can be charged in fen, which the batch then stops at: the
   * sum of the gateway's caps, or, when any shot has none, their estimate plus `capFallbackPercent` rounded up to the fen;
   * null while any of them is unpriced.
   */
  readonly cap_fen: number | null
  /** Portraits those shots name whose enrolment failed, with the first shot that names each and how many do. */
  readonly portrait_fallback: ReadonlyArray<MuseVideoPortraitFallback>
}

/** A portrait whose enrolment failed, as a money card names it: 剧变 sends its original image instead, which moderation may refuse. */
export interface MuseVideoPortraitFallback extends MusePortraitFallback {
  readonly episode: string
  readonly shot: string
  readonly shots: number
}

/**
 * The portraits a shot names in its references or first frame, each once.
 * @param shot - The shot.
 * @returns Their IDs.
 */
function portraitsOf(shot: ShotRecord): MusePortraitId[] {
  const named = [...shot.refs, ...(shot.first_frame === undefined ? [] : [shot.first_frame])]
  return [...new Set(named.filter(each => each.startsWith(PORTRAIT_REF)).map(each => each.slice(PORTRAIT_REF.length)))]
    .map(id => brandString<MusePortraitId>(id))
}

/** A batch as it would be after a start, quote or resume, priced but not saved; it is committed only if nothing changed meanwhile. */
export interface MuseVideoBatchDraft {
  readonly view: MuseVideoBatchView
  /** The shots a start or resume submits. */
  readonly pending: MuseVideoBatchPending
  /** Parameters a resume changes, as `name: before → after` lines. */
  readonly changes: readonly string[]
  /** Whether some shot names working-folder files, which need the starting conversation's working folder. */
  readonly needsFolder: boolean
  /** Host-internal record the draft commits. */
  readonly record: MuseVideoBatchRecord
  /** Revision of the saved record the draft was made from; undefined for a batch not saved before. */
  readonly base: number | undefined
}

/** The conversation that confirmed a start or resume, which receives the end notice, and its working folder. */
export interface MuseVideoBatchOrigin {
  readonly sessionId: string | undefined
  readonly cwd: string | undefined
}

/** One row of `list`: a batch without its episodes. */
export type MuseVideoBatchSummary = Omit<MuseVideoBatchView, 'episodes' | 'shots'>

/** Gateway calls, uploads, Session notices, limits and background ownership of the runner. */
export interface MuseVideoBatchOptions {
  readonly client: Pick<MuseGenerationClient, 'videoEstimate' | 'submit' | 'videoReceipt' | 'job' | 'models' | 'videoProject'>
  /** Folder holding one `<batch_id>.json` per batch. */
  readonly folder: string
  /** Most episodes in one batch. */
  readonly maxEpisodes: number
  /** Most shots in one batch. */
  readonly maxShots: number
  /** Shots of one batch submitted and not yet finished at once. */
  readonly concurrency: number
  /** Pause between two reads of a batch's in-flight jobs. */
  readonly pollMs: number
  /** Whole percent added to an estimate for the spending cap a confirmation shows, and the batch stops at, when the gateway gave no cap. */
  readonly capFallbackPercent: number
  /** How long after a batch stopped early, other than by the person, `activity` still lists it. */
  readonly stoppedShownMs: number
  /** Upload one image named relative to a working folder; identical bytes reuse their reference. */
  readonly upload: (cwd: string, path: string, signal: AbortSignal) => Promise<MuseGenerationRef>
  /** Give a notice to the confirming conversation; resolves whether it was delivered. */
  readonly notify: (sessionId: string, text: string, summary: string) => Promise<boolean>
  /** The Bot a Session belongs to, for the money ledger's report labels. */
  readonly botOf?: (sessionId: string) => MuseCallBot | undefined
  /** Run background work outside any initiating Agent. */
  readonly detach: (operation: () => Promise<void>) => Promise<void>
  readonly warn: (message: string, error: unknown) => void
}

/**
 * Make a batch identity: random, or derived from the conversation and the agent's batch key so a repeated call names the
 * same batch and its shots keep the same request keys.
 * @param sessionId - The conversation of the call, when there is one.
 * @param key - The agent's stable batch key.
 * @returns `vb` and 10 hexadecimal digits.
 */
export function videoBatchId(sessionId: string | undefined, key?: string): MuseVideoBatchId {
  const digits = key === undefined ? randomBytes(5).toString('hex')
    : createHash('sha256').update(`${sessionId ?? ''}\n${key}`).digest('hex').slice(0, 10)
  return brandString<MuseVideoBatchId>(`vb${digits}`)
}

/**
 * Accept a batch identity the agent or a card named.
 * @param value - The identity text.
 * @returns The branded identity.
 * @throws {MuseGenerationError} `invalid-input` for text that is not a batch identity.
 */
export function parseVideoBatchId(value: string): MuseVideoBatchId {
  if (!batchIdPattern.test(value)) throw new MuseGenerationError('invalid-input', 'batch_id 是 video_generate 返回的 vb 开头编号。')
  return brandString<MuseVideoBatchId>(value)
}

/** The gateway's sentence without its closing punctuation, so Muse can end it once. */
const clause = (text: string): string => text.replace(/[。．.！!？?；;，,\s]+$/u, '')

/**
 * Check video parameters against the gateway's model list: the model must be listed and usable, and resolution and ratio
 * must be among the model's own choices when the gateway names them.
 * @param models - The gateway's video models.
 * @param params - The parameters to check.
 * @returns What is wrong, in a sentence for the person, or undefined.
 */
export function videoParamsProblem(models: readonly MuseGenerationModel[], params: MuseVideoBatchParams): string | undefined {
  const model = models.find(entry => entry.id === params.model)
  const usable = models.filter(entry => entry.unavailable === undefined).map(entry => entry.id).join('、') || '没有'
  if (model === undefined) return `网关现在没有视频模型 ${params.model}。能用的：${usable}。`
  if (model.unavailable !== undefined) return `${model.id} 暂不可用：${clause(model.unavailable.reason)}。能用的：${usable}。`
  if (params.resolution !== null && model.resolutions !== undefined && !model.resolutions.includes(params.resolution)) {
    return `${model.id} 没有 ${params.resolution}，可选 ${model.resolutions.join('、')}。`
  }
  if (params.ratio !== null && model.ratios !== undefined && !model.ratios.includes(params.ratio)) {
    return `${model.id} 没有 ${params.ratio} 画幅，可选 ${model.ratios.join('、')}。`
  }
  return undefined
}

/**
 * Check a generation choice without changing it. Only a consecutive list describes a range.
 * @param model - Selected gateway model.
 * @param offered - Whole seconds the model accepts, if reported.
 * @param seconds - Chosen generation length.
 * @param source - The setting or shot to identify in a refusal.
 * @throws MuseGenerationError When the choice is unsupported or the gateway omitted the options.
 */
export function checkVideoSeconds(model: string, offered: readonly number[] | undefined, seconds: number, source: string): void {
  if (offered === undefined || offered.length === 0) {
    throw new MuseGenerationError('invalid-input', `${model} 的可选整数秒数未知。${source}为 ${seconds} 秒，暂时无法核对。`)
  }
  if (Number.isSafeInteger(seconds) && offered.includes(seconds)) return
  const values = [...new Set(offered)].sort((a, b) => a - b)
  const first = Math.min(...values), last = Math.max(...values)
  const options = first !== last && last - first + 1 === values.length ? `${first}–${last}` : values.join('、')
  throw new MuseGenerationError('invalid-input', `${model} 每镜可选 ${options} 秒（整数），${source}为 ${seconds} 秒。`)
}

/**
 * The gateway's reasons when it lists video models but none can be used, for the agent to tell the person as written.
 * @param models - The gateway's video models.
 * @returns `video_unavailable` with each distinct reason once, or nothing while a model can be used or none is listed.
 */
export function videoUnavailable(models: readonly MuseGenerationModel[]): { readonly video_unavailable?: string } {
  const closed = models.flatMap(entry => entry.unavailable === undefined ? [] : [clause(entry.unavailable.reason)])
  if (closed.length === 0 || closed.length < models.length) return {}
  return { video_unavailable: `网关现在没有能用的视频模型：${[...new Set(closed)].join('；')}。` }
}

const round = (value: number): number => Math.round(value * 1000) / 1000
const now = (): string => new Date().toISOString()
const yuan = (amount: number): string => (amount / 100).toFixed(2)
const shotsOf = (record: MuseVideoBatchRecord) => record.episodes.flatMap(episode => episode.shots.map(shot => ({ episode, shot })))
const sumOrNull = (values: ReadonlyArray<number | null>): number | null =>
  values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0)
/** What a shot has cost so far: its job's reported cost and earlier failed attempts. */
const spentOf = (shot: ShotRecord): number => (shot.cost?.fen ?? 0) + shot.earlier_fen
/** Spending the spending line counts: what the shots cost so far, with a done shot the gateway did not price counted at its estimate. */
const lineSpent = (shots: readonly ShotRecord[]): number =>
  shots.reduce((total, shot) => total + (shot.state === 'done' && shot.cost?.fen === null ? shot.estimate_fen ?? 0 : 0) + spentOf(shot), 0)

/**
 * The most some shots can be charged in fen: the sum of the gateway's caps, or, when any shot has none, their estimate plus
 * `fallbackPercent` rounded up to the fen.
 * @param shots - The shots.
 * @param fallbackPercent - Whole percent added to the estimate when the gateway gave no cap.
 * @returns The cap, or null when any shot is unpriced.
 */
function capOf(shots: readonly ShotRecord[], fallbackPercent: number): number | null {
  const estimate = sumOrNull(shots.map(shot => shot.estimate_fen))
  const caps = shots.map(shot => shot.cap_fen ?? null)
  if (estimate === null) return null
  return caps.every(cap => cap !== null) ? sumOrNull(caps) : Math.ceil(estimate * (100 + fallbackPercent) / 100)
}

/**
 * The spending line a batch stops at: the cap on the money card of its latest start or resume on top of what was spent
 * before it. A batch not started yet gets the cap a start card shows for all its shots.
 * @param record - The batch.
 * @param fallbackPercent - Whole percent added to an estimate when the gateway gave no cap.
 * @returns The card's cap and the total spending at which the batch stops, or null when the card had no cap.
 */
function lineOf(record: MuseVideoBatchRecord, fallbackPercent: number): { cap_fen: number; stop_at_fen: number } | null {
  const card = record.cards?.at(-1)
  if (card === undefined) {
    const cap = capOf(shotsOf(record).map(entry => entry.shot), fallbackPercent)
    return cap === null ? null : { cap_fen: cap, stop_at_fen: cap }
  }
  return card.cap_fen === null ? null : { cap_fen: card.cap_fen, stop_at_fen: card.before_fen + card.cap_fen }
}
/** Gateway text without any link, for a stop reason the person and the model read. */
const unlinked = (text: string): string => text.replace(/https?:\/\/\S+/gu, '…').slice(0, 320)

function counts(shots: readonly ShotRecord[]): MuseVideoBatchCounts {
  const of = (state: ShotRecord['state']) => shots.filter(shot => shot.state === state).length
  return { shots: shots.length, seconds: round(shots.reduce((total, shot) => total + shot.duration_sec, 0)),
    done: of('done'), running: of('running'), queued: of('queued'), failed: of('failed'), uncertain: of('uncertain') }
}

function episodeRow(episode: EpisodeRecord): MuseVideoBatchEpisode {
  return { episode: episode.episode, ...counts(episode.shots), estimate_fen: sumOrNull(episode.shots.map(shot => shot.estimate_fen)),
    spent_fen: episode.shots.reduce((total, shot) => total + spentOf(shot), 0) }
}

function shotRow(shot: ShotRecord): MuseVideoBatchShot {
  return { shot: shot.shot, seq: shot.seq, state: shot.state, ...(shot.job_id === undefined ? {} : { job_id: shot.job_id }),
    ...(shot.sent === undefined ? {} : { request_id: shot.sent.key }),
    ...(shot.clip === undefined ? {} : { clip_target: { project_id: brandString<MuseVideoProjectId>(shot.clip.project_id),
      episode_id: brandString<MuseVideoEpisodeId>(shot.clip.episode_id),
      shot_ids: shot.clip.shot_ids.map(id => brandString<MuseVideoShotId>(id)) } }),
    ...(shot.failure === undefined ? {} : { failure: shot.failure }),
    seconds: shot.duration_sec,
    ...(shot.outputs === undefined ? {} : { outputs: shot.outputs.map(output => ({ ref: output.ref,
      ...(output.sec === undefined ? {} : { sec: output.sec }) })) }),
    ...(shot.cost?.fen === undefined || shot.cost.fen === null ? {} : { cost_fen: shot.cost.fen }),
    ...(shot.earlier_fen === 0 ? {} : { earlier_fen: shot.earlier_fen }),
    ...(shot.state === 'uncertain' ? { possibly_charged: true as const } : {}),
    ...(shot.progress === undefined ? {} : { progress: shot.progress }),
    ...(shot.timing === undefined ? {} : { timing: { ...shot.timing } }) }
}

/**
 * A batch without its episodes.
 * @param record - The batch.
 * @param fallbackPercent - Whole percent added to an estimate for the spending cap when the gateway gave no cap.
 */
function summary(record: MuseVideoBatchRecord, fallbackPercent: number): MuseVideoBatchSummary {
  const all = shotsOf(record).map(entry => entry.shot)
  const estimate = sumOrNull(all.map(shot => shot.estimate_fen))
  const spent = all.reduce((total, shot) => total + spentOf(shot), 0)
  const running = all.some(shot => shot.state === 'running')
  const exact = all.every(shot => shot.state !== 'done' || (shot.cost?.state === 'exact' && shot.cost.fen !== null))
  const tally = counts(all)
  const line = lineOf(record, fallbackPercent)
  return {
    batch_id: record.batch_id, state: record.state, project: record.project, params: { ...record.params },
    totals: { episodes: record.episodes.length, ...tally, possibly_charged: tally.uncertain },
    estimate: { fen: estimate, yuan: estimate === null ? null : yuan(estimate), state: estimate === null ? 'unpriced' : 'estimated',
      cap_fen: line?.cap_fen ?? null, stop_at_fen: line?.stop_at_fen ?? null, guard: line === null ? 'off-unpriced' : 'on' },
    spent: { fen: spent, yuan: yuan(spent), state: running ? 'running' : exact ? 'final' : 'partly-unpriced' },
    ...(record.stop === undefined ? {} : { stop: structuredClone(record.stop) }),
    started_at: record.started_at, run_started_at: record.run_started_at ?? record.started_at, finished_at: record.finished_at,
  }
}

/** Newest batch first; batches made at the same moment by identity. */
const newestFirst = (left: MuseVideoBatchRecord, right: MuseVideoBatchRecord): number =>
  right.created_at.localeCompare(left.created_at) || right.batch_id.localeCompare(left.batch_id)

/**
 * The state a background bubble shows a batch in, by the batch's own state, or undefined for a batch it leaves out. The
 * second argument is the earliest end, in milliseconds since the epoch, of an early stop still shown.
 */
const BUBBLE_STATES: {
  readonly [S in MuseVideoBatchRecord['state']]: (record: MuseVideoBatchRecord, shownSince: number) => MuseVideoBatchActivity['state'] | undefined
} = {
  running: () => 'running',
  interrupted: () => 'interrupted',
  stopped: (record, shownSince) => record.stop?.reason !== 'stopped-by-person' && record.finished_at !== null
    && Date.parse(record.finished_at) >= shownSince ? 'stopped' : undefined,
  awaiting: () => undefined,
  done: () => undefined,
}

/**
 * A batch as a background bubble reads it.
 * @param record - The batch.
 * @param state - Its bubble state.
 * @param bot - The Bot of its confirming conversation.
 */
function activityOf(record: MuseVideoBatchRecord, state: MuseVideoBatchActivity['state'], bot: MuseCallBot | undefined): MuseVideoBatchActivity {
  const labels = record.episodes.map(entry => entry.episode), halted = record.stop
  // A batch always has an episode, so each one-label slice holds exactly one label.
  return { batch_id: record.batch_id, state, project: record.project,
    episodes: { count: labels.length, first: labels.slice(0, 1).join(''), last: labels.slice(-1).join('') },
    totals: counts(shotsOf(record).map(entry => entry.shot)),
    ...(halted === undefined ? {} : { stop: { reason: halted.reason, ...(halted.text === undefined ? {} : { text: halted.text }) } }),
    ...(bot === undefined ? {} : { bot_id: bot.id }) }
}

/**
 * The read model of one batch record.
 * @param record - The batch.
 * @param fallbackPercent - Whole percent added to an estimate for the spending cap when the gateway gave no cap.
 * @param episode - An episode label whose shots are listed one by one.
 * @returns The view; it carries identifiers and references only.
 */
function batchView(record: MuseVideoBatchRecord, fallbackPercent: number, episode?: string): MuseVideoBatchView {
  const { totals, ...rest } = summary(record, fallbackPercent)
  const chosen = episode === undefined ? undefined : record.episodes.find(entry => entry.episode === episode)
  if (episode !== undefined && chosen === undefined) throw new MuseGenerationError('invalid-input', `这一批没有「${episode}」这一集。`)
  return { batch_id: rest.batch_id, state: rest.state, project: rest.project, params: rest.params,
    episodes: record.episodes.map(episodeRow), totals, estimate: rest.estimate, spent: rest.spent,
    ...(rest.stop === undefined ? {} : { stop: rest.stop }), started_at: rest.started_at, run_started_at: rest.run_started_at,
    finished_at: rest.finished_at, ...workbenchOf(record),
    ...(chosen === undefined ? {} : { shots: chosen.shots.map(shotRow) }) }
}

/**
 * Read a single batch without loading the runner, resuming a request or changing its stored state.
 * Old records lack an owner id. Every known job must still be readable on the current login, and at least one
 * must corroborate the batch. Keep unacknowledged shots uncertain in this projection only.
 * @param folder - Private batch directory.
 * @param id - Validated local batch id.
 * @param episode - Optional episode whose individual shots to include.
 * @param fallbackPercent - Original estimate display policy.
 * @param sessionId - Require the originating Session for tool calls. Omitted only for the owner's Host service.
 * @param job - Login-bound job lookup. Failure ends the read without a second attempt.
 * @returns Snapshot of the saved batch, without any pending actions.
 */
export async function readHistoricalBatch(folder: string, id: MuseVideoBatchId, episode: string | undefined,
  fallbackPercent: number, sessionId: string | undefined,
  job: (id: MuseGenerationJobId) => Promise<MuseGenerationJob>): Promise<MuseVideoBatchView> {
  const path = join(folder, id + '.json')
  const info = await lstat(path).catch(() => undefined)
  if (!info?.isFile() || !(await lstat(folder)).isDirectory()) throw new MuseGenerationError('not-found')
  const decoded = batchRecord.safeParse(JSON.parse(await readFile(path, 'utf8')))
  if (!decoded.success || decoded.data.batch_id !== id) throw new MuseGenerationError('invalid-response')
  const record = decoded.data
  if (sessionId !== undefined && sessionId !== record.session_id) throw new MuseGenerationError('forbidden')
  let verified = false
  for (const { shot } of shotsOf(record)) {
    if (shot.job_id !== undefined) {
      const authorized = await job(shot.job_id)
      if (authorized.job_id !== shot.job_id || authorized.kind !== 'video'
        || (shot.sent !== undefined && authorized.request_id !== undefined && authorized.request_id !== shot.sent.key)) {
        throw new MuseGenerationError('forbidden')
      }
      verified = true
    } else if (shot.sent !== undefined && shot.state === 'queued') shot.state = 'uncertain'
  }
  if (!verified) throw new MuseGenerationError('forbidden')
  const view = batchView(record, fallbackPercent, episode)
  // An unresolved submission can still cost money. The confirmed subtotal is never the final charge in that case.
  return view.totals.possibly_charged && view.spent.state === 'final'
    ? { ...view, spent: { ...view.spent, state: 'partly-unpriced' } } : view
}

/** How many shots of a batch named for a drama have a workbench place and how many were sent without one, once any was. */
function workbenchOf(record: MuseVideoBatchRecord): Pick<MuseVideoBatchView, 'workbench'> {
  const all = shotsOf(record).map(entry => entry.shot)
  const placed = all.filter(shot => shot.clip !== undefined).length, skipped = all.filter(shot => shot.workbench !== undefined)
  const reason = skipped[0]?.workbench
  return record.project === null || placed + skipped.length === 0 ? {}
    : { workbench: { placed, skipped: skipped.length, ...(reason === undefined ? {} : { reason }) } }
}

const CHINESE_DIGITS: Readonly<Record<string, number>> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}
const CHINESE_UNITS: Readonly<Record<string, number>> = { 十: 10, 百: 100, 千: 1000 }

/** A Chinese numeral from 1 to 10000, such as 十二 or 一百零三; anything else is undefined. */
function chineseNumber(text: string): number | undefined {
  if (text === '一万' || text === '万') return 10_000
  let value = 0, digit = -1
  for (const char of text) {
    const next = CHINESE_DIGITS[char]
    if (next !== undefined) {
      // Two digits in a row are only valid after 零, as in 一百零三.
      if (digit > 0) return undefined
      digit = next
      continue
    }
    const unit = CHINESE_UNITS[char]
    if (unit === undefined || digit === 0) return undefined
    value += (digit === -1 ? (unit === 10 && value === 0 ? 1 : Number.NaN) : digit) * unit
    digit = -1
  }
  if (digit > 0) value += digit
  return Number.isInteger(value) && value >= 1 ? value : undefined
}

/**
 * The episode number the gateway records, read from an episode label such as 12, 第012集 or 第十二集; nothing when the
 * label is not a number from 1 to 10000.
 * @param label - The episode label the agent planned.
 * @returns `{ episode }`, or nothing.
 */
export function episodeNumber(label: string): { episode?: number } {
  const core = label.trim().replace(/^第\s*/u, '').replace(/\s*集$/u, '')
  const number = /^\d{1,5}$/u.test(core) ? Number(core) : chineseNumber(core) ?? 0
  return number >= 1 && number <= 10_000 ? { episode: number } : {}
}

/** An uncertain shot without a job whose exact request is saved, so it can be read back under its original key. */
const readable = (shot: ShotRecord): boolean => shot.state === 'uncertain' && shot.job_id === undefined && shot.sent !== undefined

function pendingOf(record: MuseVideoBatchRecord, capFallbackPercent: number): MuseVideoBatchPending {
  const episodes = record.episodes.map((episode) => {
    const queued = episode.shots.filter(shot => shot.state === 'queued')
    return { episode: episode.episode, shots: queued.length, seconds: round(queued.reduce((total, shot) => total + shot.duration_sec, 0)),
      estimate_fen: sumOrNull(queued.map(shot => shot.estimate_fen)) }
  }).filter(episode => episode.shots > 0)
  const queued = shotsOf(record).map(entry => entry.shot).filter(shot => shot.state === 'queued')
  const unread = shotsOf(record).map(entry => entry.shot).filter(readable)
  const retried = queued.filter(shot => shot.retries > 0)
  const estimate = sumOrNull(queued.map(shot => shot.estimate_fen))
  return { episodes, shots: queued.length, seconds: round(queued.reduce((total, shot) => total + shot.duration_sec, 0)),
    estimate_fen: estimate, retried: retried.length,
    retried_earlier_fen: retried.reduce((total, shot) => total + shot.earlier_fen, 0),
    retried_fen: sumOrNull(retried.map(shot => shot.estimate_fen)),
    read_back: unread.length, read_back_fen: sumOrNull(unread.map(shot => shot.estimate_fen)),
    cap_fen: capOf([...queued, ...unread], capFallbackPercent),
    portrait_fallback: (record.portrait_fallback ?? []).flatMap((fallback) => {
      const naming = shotsOf(record).filter(({ shot }) => shot.state === 'queued' && portraitsOf(shot).includes(fallback.char_id))
      const first = naming[0]
      return first === undefined ? [] : [{ ...fallback, episode: first.episode.episode, shot: first.shot.shot, shots: naming.length }]
    }) }
}

/** Split one estimate entry's price or cap over its shots in whole fen; an unknown amount leaves each shot unknown. */
function share(amount: number | null, shots: readonly ShotRecord[], field: 'estimate_fen' | 'cap_fen'): void {
  const base = amount === null ? 0 : Math.floor(amount / shots.length), extra = amount === null ? 0 : amount % shots.length
  shots.forEach((shot, index) => { shot[field] = amount === null ? null : base + (index < extra ? 1 : 0) })
}

function jobCost(job: MuseGenerationJob): NonNullable<ShotRecord['cost']> {
  return job.cost === undefined ? { fen: null, state: 'unpriced' } : { fen: job.cost.fen, state: job.cost.state }
}

/** Short fixed account of a failure that has no gateway sentence. */
function failureText(error: unknown): string {
  if (!(error instanceof MuseGenerationError)) return '出片后台出错。'
  if (error.code === 'portrait-fallback-unconfirmed') {
    return '这个镜头用到的人像入库没通过，网关没有收下这个镜头，也没扣钱；继续生成前会请对方确认这个人像改用原图。'
  }
  if (error.reason !== undefined) return unlinked(error.reason)
  const texts: Partial<Record<MuseGenerationError['code'], string>> = {
    'quota-exhausted': '生成额度用完了。', 'upstream-unavailable': '供应商暂时不可用。', 'invalid-input': '网关不接受这个镜头。',
    'sign-in-required': 'Muse 登录失效了。', uncertain: '提交后没有拿到明确回答，可能已经受理。', 'request-conflict': '这个镜头的提交编号已用于别的内容。',
    'upload-failed': '本机文件上传失败。', 'file-too-large': '本机文件太大。',
  }
  return texts[error.code] ?? `没有完成（${error.code}）。`
}

/** Facts available before a gateway receipt; unknown dispatches are never described as refusals. */
function localFailure(error: unknown, stage: 'host_upload' | 'gateway_submit', uncertain: boolean): NonNullable<ShotRecord['failure']> {
  const gateway = error instanceof MuseGenerationError ? error : undefined
  const codes: Partial<Record<MuseGenerationError['code'], string>> = {
    'quota-exhausted': 'VIDEO_GATEWAY_BALANCE_OR_QUOTA', 'rate-limited': 'VIDEO_GATEWAY_RATE_LIMIT',
    'invalid-input': 'VIDEO_GATEWAY_INVALID_PARAMETER', 'sign-in-required': 'VIDEO_GATEWAY_ACCESS',
    forbidden: 'VIDEO_GATEWAY_ACCESS', 'upload-failed': 'VIDEO_INPUT_UNAVAILABLE', 'file-too-large': 'VIDEO_INPUT_UNAVAILABLE',
  }
  const after = gateway?.retryAfter
  return { kind: gateway?.code ?? 'unknown', text: failureText(error), diagnostic: {
    code: gateway === undefined ? 'VIDEO_UNKNOWN' : codes[gateway.code] ?? 'VIDEO_UNKNOWN', stage,
    admission: uncertain ? 'unknown' : 'not_sent', evidence: uncertain ? 'transport' : stage === 'host_upload' ? 'host' : 'gateway_refusal',
    http_status: null, provider_code: null, parameter: null, retryable: null,
    retry_after_seconds: Number.isSafeInteger(after) && after !== undefined && after >= 0 && after <= 86400 ? after : null,
    supplier_usage_tokens: null, supplier_charge: uncertain ? 'unknown' : 'not_applicable',
  } }
}

/** Why a batch stopped, in the words of the notice the confirming conversation receives. */
const STOP_WORDS: Readonly<Record<NonNullable<MuseVideoBatchRecord['stop']>['reason'], string>> = {
  failed: '有镜头失败', uncertain: '有镜头结果不确定', 'over-estimate': '花费超过了已确认的上限', 'stopped-by-person': '被叫停',
  interrupted: '本机 Muse 重启时这一批还在出',
}

/** Stops told at once while shots are still in flight: the ones the conversation did not ask for. */
const TOLD_AT_ONCE: Readonly<Record<NonNullable<MuseVideoBatchRecord['stop']>['reason'], boolean>> = {
  failed: true, uncertain: true, 'over-estimate': true, 'stopped-by-person': false, interrupted: false,
}

const episodeWords = (label: string): string => /^\d+$/u.test(label) ? `第 ${label} 集` : `「${label}」`
const batchName = (record: MuseVideoBatchRecord): string => `视频批次 ${record.batch_id}${record.project === null ? '' : `（${record.project}）`}`

/**
 * Why a batch stopped, in a notice's words: the reason, the shot, the gateway's sentence and what that shot cost.
 * @param halted - The batch's stop.
 * @returns The sentence.
 */
function stopReason(halted: NonNullable<MuseVideoBatchRecord['stop']>): string {
  const where = halted.episode === undefined ? '' : `，${episodeWords(halted.episode)}${halted.shot === undefined ? '' : `「${halted.shot}」`}`
  const said = halted.text === undefined ? '' : `：${halted.text.replace(/[。.!！]+$/u, '')}`
  const charged = halted.cost_fen === undefined ? '' : halted.cost_fen === null ? '这一镜扣没扣费还不知道。'
    : halted.cost_fen === 0 ? '这一镜没有扣费。' : `这一镜扣了 ¥${yuan(halted.cost_fen)}。`
  return `原因：${STOP_WORDS[halted.reason]}${where}${said}。${charged}`
}

type OtherModel = NonNullable<NonNullable<MuseVideoBatchRecord['stop']>['alternatives']>[number]
const PRICE_UNITS: Readonly<Record<NonNullable<NonNullable<OtherModel['price']>['unit']>, string>> = { image: '张', second: '秒', token: 'token' }

/**
 * What the gateway measured for an offered model, in a few words.
 * @param stats - The gateway's measurement.
 * @returns The failure rate and job count, or that too few jobs were measured.
 */
function measuredWords(stats: NonNullable<OtherModel['stats']>): string {
  if (!stats.enough || stats.fail_rate === undefined) return `；实测：近 ${String(stats.window_days)} 天只有 ${String(stats.jobs)} 单，太少，别当真`
  return `；实测：近 ${String(stats.window_days)} 天 ${String(stats.jobs)} 单，失败 ${String(Math.round(stats.fail_rate * 1000) / 10)}%`
    + (stats.content_rejected === undefined ? '' : `，审核拒 ${String(stats.content_rejected)} 单`)
}

/**
 * One model the gateway offered with a stop, with its price, whether it is failing too, its quality note and what the gateway
 * measured for it.
 * @param model - The offered model.
 * @returns The model id followed by those in brackets.
 */
function otherModel(model: OtherModel): string {
  const perUnit = model.price?.yuan_per_unit
  const unit = model.price?.unit === undefined ? '' : `/${PRICE_UNITS[model.price.unit]}`
  const priced = perUnit === undefined || perUnit === null ? '价格未知' : `¥${perUnit}${unit}`
  return `${model.id}（${priced}${model.status === 'failing' ? '，也在出错' : ''}${model.quality === undefined ? '' : `；效果：${model.quality}`}`
    + `${model.stats === undefined ? '' : measuredWords(model.stats)}）`
}

/** Who decides on another video model after a stop, and what the reply says. */
const OTHER_MODEL_CHOICE = '换不换由你按效果说明、实测数、价钱和状态判断，不会自动换：换就把选中的 model 给 video_batch resume，并在回复里一句话说清用了哪个、为什么'

/**
 * The resume hint naming the other video models the gateway offered with a stop, with their prices and quality notes, and that
 * choosing one is the agent's call.
 * @param halted - The batch's stop, when it has one.
 * @returns The hint, or an empty string when the gateway named no other model.
 */
function otherModels(halted: MuseVideoBatchRecord['stop']): string {
  return halted?.alternatives === undefined || halted.alternatives.length === 0 ? ''
    : `；网关提到的其他模型有 ${halted.alternatives.map(otherModel).join('、')}。${OTHER_MODEL_CHOICE}`
}

/** The gateway's failure kind for a shot that the supplier's content review refused. */
const CONTENT_REJECTED = 'content_rejected'

/**
 * Guidance after the supplier's content review refused a shot; further generation requires the existing confirmation.
 * @param when - When the batch can go on, as a clause ending in a comma, or an empty string when it can go on now.
 * @returns The guidance.
 */
function reviewChoices(when: string): string {
  return `核对原单与审核原因，${when}按已有授权、预算和适用审核规则决定是否继续；不要以改词或换模型绕过审核。再次生成仍走原有确认。`
}

/**
 * The notice told at once when a running batch stops submitting while shots are still in flight: why, what is still being
 * made, and what to tell the person now. The end notice follows when those shots have ended.
 * @param record - A running batch with a stop and shots in flight.
 * @param fallbackPercent - Whole percent added to an estimate for the spending cap when the gateway gave no cap.
 * @returns The notice text and its one-line summary.
 */
function stopNoticeOf(record: MuseVideoBatchRecord & { stop: NonNullable<MuseVideoBatchRecord['stop']> }, fallbackPercent: number): { text: string; summary: string } {
  const { totals } = summary(record, fallbackPercent)
  const name = batchName(record)
  const others = otherModels(record.stop)
  const head = `${name}停止提交新镜头：出完 ${totals.done}/${totals.shots} 镜，还有 ${totals.running} 镜已提交、在出，出完会再发一条通知。${stopReason(record.stop)}`
  const next = record.stop.kind === CONTENT_REJECTED
    ? `下一步：现在就把原因告诉对方，不用等在出的镜头，并${reviewChoices('下一条通知说这一批停了以后，')}`
    : `下一步：现在就把原因${others === '' ? '' : '和可换的模型'}告诉对方，不用等在出的镜头。下一条通知说这一批停了以后，接着出用 video_batch resume，会再次请求确认${others}；不出了就停在这里。`
  return { text: `${head}\n${next}`, summary: `${name}停止提交` }
}

/**
 * The notice told to the confirming conversation when a batch ends, stops, or was interrupted by a Host stop: what
 * happened and why, what it cost against the estimate, the shots that may have been charged, and what can be done next.
 * @param record - A batch that is done, stopped or interrupted.
 * @param fallbackPercent - Whole percent added to an estimate for the spending cap when the gateway gave no cap.
 * @returns The notice text and its one-line summary.
 */
function noticeOf(record: MuseVideoBatchRecord, fallbackPercent: number): { text: string; summary: string } {
  const all = shotsOf(record).map(entry => entry.shot)
  const { estimate, spent, totals } = summary(record, fallbackPercent)
  const name = batchName(record)
  const { stop: halted } = record
  const why = halted === undefined ? '' : stopReason(halted)
  const head = record.state === 'done' ? `${name}出完了：${all.length} 镜全部完成。`
    : `${name}${record.state === 'interrupted' ? '中断了' : '停了'}：出完 ${totals.done}/${all.length} 镜。${why}`
  const priced = spent.state === 'partly-unpriced' ? '，有镜头未定价，没算进去' : ''
  const supplierUnknown = all.some(shot => shot.failure !== undefined && (shot.failure.diagnostic?.supplier_charge ?? 'unknown') === 'unknown')
  const money = `已花 ¥${spent.yuan}${priced}（报价 ${estimate.yuan === null ? '未定价' : `¥${estimate.yuan}`}）。${supplierUnknown ? '供应商实扣尚未核实。' : ''}`
  const flying = record.state === 'interrupted' && totals.running > 0
    ? `中断时有 ${totals.running} 镜已提交、还没拿到结果，没人在跟；video_batch resume 或 stop 都会接着跟到底，stop 不再提交新的镜头。` : ''
  const unsure = totals.possibly_charged === 0 ? ''
    : `${totals.possibly_charged} 镜结果不确定，可能已扣费；只用原编号和输入查网关收据，找不到不会新发。`
  const next = record.state === 'done'
    ? '下一步：现在就把视频交给对方，不等对方来问：video_batch get 加 episode 拿每镜的 job_id，generation_job save 存到本机，回复里给出存好的视频；需要时用 video_upscale 提升画质、subtitle_erase 擦字幕。'
    : halted?.kind === CONTENT_REJECTED
      ? `下一步：先用 video_batch get 看清楚，再把原因告诉对方，并${reviewChoices('')}`
      : `下一步：先用 video_batch get 看清楚再告诉对方。接着出用 video_batch resume，会再次请求确认${otherModels(halted)}；不出了就停在这里。`
  const state = record.state === 'done' ? '出完了' : record.state === 'interrupted' ? '中断了' : '停了'
  return { text: [head, money, flying, unsure, next].filter(line => line !== '').join('\n'), summary: `${name}${state}` }
}

/** Pending write of one batch file: the debounce timer and the chain of writes. */
interface Writer {
  timer: ReturnType<typeof setTimeout> | undefined
  chain: Promise<void>
}

/**
 * This Host's video batches: durable records under the account home, the background runner of each confirmed batch, and
 * the read model. A batch found running when the Host starts, or running when it unloads, becomes `interrupted`.
 */
export class MuseVideoBatches {
  private readonly records = new Map<string, MuseVideoBatchRecord>()
  /** Batches whose runner submits or follows shots; they become interrupted at unload. */
  private readonly live = new Map<string, MuseVideoBatchRecord>()
  /** Every runner until it settled, including one that is writing its end or telling its conversation. */
  private readonly tasks = new Set<Promise<void>>()
  private readonly writers = new Map<string, Writer>()
  /** Stops already told while their shots were in flight; a start or resume clears the stop, so its next one is told again. */
  private readonly toldStops = new WeakSet<NonNullable<MuseVideoBatchRecord['stop']>>()
  private readonly lifetime = new AbortController()
  private closed = false

  /** @param options - Gateway calls, uploads, notices, folder, limits and background ownership. */
  constructor(private readonly options: MuseVideoBatchOptions) {}

  /**
   * Read every saved batch; one that was running when the Host stopped becomes `interrupted`, and a shot whose request was
   * saved as sent without an answer becomes uncertain.
   * @returns Completion after every readable record is held and every changed one is written.
   */
  async load(): Promise<void> {
    let names: string[]
    try { names = await readdir(this.options.folder) }
    catch (_error) {
      // No batch was saved yet, or the folder cannot be read: there is nothing to take over.
      return
    }
    for (const name of names.filter(entry => /^vb[0-9a-f]{10}\.json$/u.test(entry)).sort()) {
      let record: MuseVideoBatchRecord
      try { record = batchRecord.parse(JSON.parse(await readFile(join(this.options.folder, name), 'utf8'))) }
      catch (error) { this.options.warn(`muse-account: video batch ${name} is unreadable and was left as it is`, error); continue }
      this.records.set(record.batch_id, record)
      const unanswered = shotsOf(record).filter(({ shot }) => shot.state === 'queued' && shot.sent !== undefined)
      for (const { shot } of unanswered) shot.state = 'uncertain'
      const running = record.state === 'running'
      if (running) {
        record.state = 'interrupted'
        record.stop ??= { reason: 'interrupted' }
      }
      if (running || unanswered.length > 0) await this.flush(record)
    }
  }

  /**
   * Stop polling and submitting; every running batch becomes `interrupted` and every record is written.
   * @returns Completion after the runners settled and the files were written.
   */
  async dispose(): Promise<void> {
    this.closed = true
    this.lifetime.abort()
    await Promise.allSettled([...this.tasks])
    const unwritten = new Set(this.live.values())
    for (const record of unwritten) {
      record.state = 'interrupted'
      record.stop ??= { reason: 'interrupted' }
    }
    this.live.clear()
    for (const [batchId, writer] of this.writers) {
      const record = this.records.get(batchId)
      if (writer.timer !== undefined && record !== undefined) unwritten.add(record)
    }
    await Promise.allSettled([...unwritten].map(async (record) => { await this.flush(record) }))
    await Promise.allSettled([...this.writers.values()].map(writer => writer.chain))
  }

  /**
   * Read one batch.
   * @param batchId - The batch.
   * @param episode - An episode label whose shots are listed one by one.
   * @returns The read model: identifiers and references only.
   * @throws {MuseGenerationError} `not-found` for an unknown batch, `invalid-input` for an unknown episode.
   */
  view(batchId: MuseVideoBatchId, episode?: string): MuseVideoBatchView {
    return batchView(this.find(batchId), this.options.capFallbackPercent, episode)
  }

  /**
   * This Host's batches, awaiting ones included, newest first.
   * @returns At most 20 rows without episodes.
   */
  list(): MuseVideoBatchSummary[] {
    return [...this.records.values()].sort(newestFirst).slice(0, LIST_LIMIT).map(record => summary(record, this.options.capFallbackPercent))
  }

  /**
   * The batches the given conversations confirmed, as a Bot or group page's background bubble shows them: running and
   * interrupted batches, and a batch that stopped early other than by the person until `stoppedShownMs` after it ended.
   * @param sessionIds - The page's conversations.
   * @returns At most 20 batches, newest first, and how many more match.
   */
  activity(sessionIds: ReadonlySet<string>): MuseVideoBatchActivities {
    const shownSince = Date.now() - this.options.stoppedShownMs
    const shown = [...this.records.values()].sort(newestFirst).flatMap((record) => {
      const sessionId = record.session_id ?? undefined
      if (sessionId === undefined || !sessionIds.has(sessionId)) return []
      const state = BUBBLE_STATES[record.state](record, shownSince)
      return state === undefined ? [] : [{ record, state, sessionId }]
    })
    return {
      batches: shown.slice(0, LIST_LIMIT).map(({ record, state, sessionId }) => activityOf(record, state, this.options.botOf?.(sessionId))),
      more: Math.max(0, shown.length - LIST_LIMIT),
    }
  }

  /**
   * Tell conversations about their batches that a Host stop interrupted and that they have not been told about. A batch
   * counts as told once `deliver` accepts its notice, until it is started or stopped again.
   * @param deliver - Puts one notice into a conversation that is open now; returns false when that conversation is not.
   * @returns Completion after every delivered batch is written.
   */
  async noticeInterrupted(deliver: (sessionId: string, text: string, summary: string) => boolean): Promise<void> {
    const told: MuseVideoBatchRecord[] = []
    for (const record of this.records.values()) {
      if (record.state !== 'interrupted' || record.notified || record.session_id === null || this.live.has(record.batch_id)) continue
      const notice = noticeOf(record, this.options.capFallbackPercent)
      if (!deliver(record.session_id, notice.text, notice.summary)) continue
      record.notified = true
      told.push(record)
    }
    await Promise.all(told.map(async (record) => { await this.flush(record) }))
  }


  /**
   * The gateway's video models with prices, status and choices.
   * @param signal - Caller cancellation.
   * @returns The models.
   */
  async models(signal?: AbortSignal): Promise<readonly MuseGenerationModel[]> {
    return (await this.listing(signal)).models
  }

  /**
   * The gateway's video models with its remark on their resolutions.
   * @param signal - Caller cancellation.
   * @returns The models, and `resolution_note` when the gateway sent one.
   */
  async listing(signal?: AbortSignal): Promise<MuseGenerationModelFamily> {
    return (await this.options.client.models(signal)).video
  }

  /**
   * Recompute an awaiting batch with scalar edits, without saving or asking.
   * @param batchId - The awaiting batch.
   * @param edits - Parameters and an episode range.
   * @param signal - Caller cancellation.
   * @returns The view the batch would have.
   */
  async estimate(batchId: MuseVideoBatchId, edits: MuseVideoBatchEdits, signal?: AbortSignal): Promise<MuseVideoBatchView> {
    return (await this.edit(batchId, edits, signal)).view
  }

  /**
   * Plan and price a new batch, or a new plan for an awaiting batch with the same identity.
   * @param input - Identity, project, parameters, default shot length and episodes.
   * @param signal - Caller cancellation.
   * @returns The priced draft.
   * @throws {MuseGenerationError} `invalid-input` for a plan outside the limits or the model's choices, or an identity already started.
   */
  async plan(input: MuseVideoBatchPlanInput, signal?: AbortSignal): Promise<MuseVideoBatchDraft> {
    const existing = this.records.get(input.batchId)
    if (existing !== undefined && existing.state !== 'awaiting') {
      throw new MuseGenerationError('invalid-input', `这个 batch_key 已经开过批次 ${existing.batch_id}（${existing.state}）：用 video_batch get 看进度，或 video_batch resume 接着出。`)
    }
    const { episodes } = input
    if (episodes.length === 0 || episodes.length > this.options.maxEpisodes) {
      throw new MuseGenerationError('invalid-input', `一批要有 1–${this.options.maxEpisodes} 集。`)
    }
    const total = episodes.reduce((sum, episode) => sum + episode.shots.length, 0)
    if (total > this.options.maxShots) throw new MuseGenerationError('invalid-input', `一批最多 ${this.options.maxShots} 个镜头，这次有 ${total} 个。`)
    const labels = new Set<string>()
    let seq = 0
    const planned: EpisodeRecord[] = episodes.map((episode) => {
      if (episode.episode.trim() === '' || episode.episode.length > 20) throw new MuseGenerationError('invalid-input', '集名要有，最多 20 个字。')
      if (labels.has(episode.episode)) throw new MuseGenerationError('invalid-input', `「${episode.episode}」出现了两次，集名要各不相同。`)
      labels.add(episode.episode)
      if (episode.shots.length === 0) throw new MuseGenerationError('invalid-input', `「${episode.episode}」没有镜头。`)
      return { episode: episode.episode, shots: episode.shots.map(shot => this.shotRecord(episode.episode, shot, ++seq, input.seconds)) }
    })
    const now = new Date().toISOString()
    const record: MuseVideoBatchRecord = { version: 1, batch_id: input.batchId, revision: existing?.revision ?? 0, state: 'awaiting',
      session_id: null, cwd: null, project: input.project, params: { ...input.params }, episodes: planned, created_at: now,
      started_at: now, finished_at: null, notified: false }
    await this.checkParams(record, signal)
    await this.price(record, () => true, signal)
    return this.draft(record, existing?.revision, [])
  }

  /**
   * Apply scalar edits to an awaiting batch and price it again, without saving.
   * @param batchId - The awaiting batch.
   * @param edits - Parameters and an episode range in plan order.
   * @param signal - Caller cancellation.
   * @returns The priced draft.
   */
  async edit(batchId: MuseVideoBatchId, edits: MuseVideoBatchEdits, signal?: AbortSignal): Promise<MuseVideoBatchDraft> {
    const saved = this.find(batchId)
    if (saved.state !== 'awaiting') {
      throw new MuseGenerationError('invalid-input', `批次 ${batchId} 已经开始过（${saved.state}），不能再开一次；接着出用 video_batch resume。`)
    }
    const record = structuredClone(saved)
    record.params = this.edited(record.params, edits)
    const index = (label: string | undefined, fallback: number) => {
      if (label === undefined) return fallback
      const found = record.episodes.findIndex(episode => episode.episode === label)
      if (found < 0) throw new MuseGenerationError('invalid-input', `这一批没有「${label}」这一集。`)
      return found
    }
    const from = index(edits.from_episode, 0), to = index(edits.to_episode, record.episodes.length - 1)
    if (from > to) throw new MuseGenerationError('invalid-input', `「${edits.from_episode ?? ''}」在「${edits.to_episode ?? ''}」后面。`)
    record.episodes = record.episodes.slice(from, to + 1)
    await this.checkParams(record, signal)
    await this.price(record, () => true, signal)
    return this.draft(record, saved.revision, [])
  }

  /**
   * Plan the rest of a stopped or interrupted batch: shots never submitted keep their keys, shots that definitely failed get
   * a new key, uncertain shots keep their saved request and key for the runner to read back, and shots still in flight are
   * followed. Shots to be submitted are priced again; uncertain ones are not among them.
   * @param batchId - The stopped or interrupted batch.
   * @param edits - Parameters for the remaining shots.
   * @param signal - Caller cancellation.
   * @returns The priced draft with what changed.
   */
  async replan(batchId: MuseVideoBatchId, edits: MuseVideoBatchEdits, signal?: AbortSignal): Promise<MuseVideoBatchDraft> {
    const saved = this.find(batchId)
    if (saved.state === 'awaiting') throw new MuseGenerationError('invalid-input', `批次 ${batchId} 还没开始，用 video_generate batch_id 开始。`)
    if (saved.state === 'running') throw new MuseGenerationError('invalid-input', `批次 ${batchId} 还在出，不用接着出。`)
    if (saved.state === 'done') throw new MuseGenerationError('invalid-input', `批次 ${batchId} 已经全部出完。`)
    if (edits.from_episode !== undefined || edits.to_episode !== undefined) {
      throw new MuseGenerationError('invalid-input', 'resume 接着出剩下的全部镜头，不能选集。')
    }
    const record = structuredClone(saved)
    record.params = this.edited(record.params, edits)
    for (const { shot } of shotsOf(record)) {
      if (shot.state !== 'failed') continue
      if ((shot.job_id !== undefined || shot.sent !== undefined) && (shot.failure?.diagnostic === undefined || shot.failure.diagnostic.admission === 'unknown'
        || shot.failure.diagnostic.stage === 'output_storage')) {
        throw new MuseGenerationError('uncertain', `镜头「${shot.shot}」的原单 ${shot.job_id ?? shot.sent?.key ?? '编号未知'} 需要先核对，不能自动重出。`)
      }
      shot.earlier_fen = spentOf(shot)
      shot.retries += 1
      shot.state = 'queued'
      delete shot.job_id
      delete shot.sent
      delete shot.cost
      delete shot.failure
      delete shot.outputs
      delete shot.progress
      delete shot.timing
    }
    const shown = (value: string | null) => value ?? '默认'
    const names: ReadonlyArray<[keyof MuseVideoBatchParams, string]> = [['model', '模型'], ['resolution', '清晰度'], ['ratio', '画幅']]
    const changes = names.filter(([key]) => record.params[key] !== saved.params[key])
      .map(([key, name]) => `${name} ${shown(saved.params[key])} → ${shown(record.params[key])}`)
    if (changes.length > 0 || shotsOf(record).some(({ shot }) => shot.state === 'queued')) await this.checkParams(record, signal)
    await this.price(record, shot => shot.state === 'queued', signal)
    return this.draft(record, saved.revision, changes)
  }

  /**
   * Save a draft as an awaiting batch; nothing is asked, uploaded or submitted.
   * @param draft - A draft from `plan`.
   * @returns The saved batch's view.
   */
  async quote(draft: MuseVideoBatchDraft): Promise<MuseVideoBatchView> {
    const record = this.commit(draft)
    await this.flush(record)
    return batchView(record, this.options.capFallbackPercent)
  }

  /**
   * Recheck unsent shots after confirmation, then save and run the batch.
   * @param draft - A draft from `plan`, `edit` or `replan` the person confirmed.
   * @param origin - The confirming conversation and its working folder.
   * @param signal - Cancellation while checking the current model.
   * @returns The batch's view at its start.
   */
  async start(draft: MuseVideoBatchDraft, origin: MuseVideoBatchOrigin, signal?: AbortSignal): Promise<MuseVideoBatchView> {
    if (draft.needsFolder && draft.record.cwd === null && origin.cwd === undefined) {
      throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里使用本机文件。')
    }
    if (draft.pending.shots > 0) await this.checkParams(draft.record, signal)
    signal?.throwIfAborted()
    const record = this.commit(draft)
    const now = new Date().toISOString()
    if (draft.base === undefined || draft.record.state === 'awaiting') record.started_at = now
    record.run_started_at = now
    record.state = 'running'
    record.session_id = origin.sessionId ?? record.session_id
    record.cwd ??= origin.cwd ?? null
    record.finished_at = null
    record.notified = false
    record.cards = [...record.cards ?? [], { started_at: now, before_fen: lineSpent(shotsOf(record).map(entry => entry.shot)),
      estimate_fen: draft.pending.estimate_fen, cap_fen: draft.pending.cap_fen }]
    delete record.stop
    await this.flush(record)
    this.launch(record, true)
    return batchView(record, this.options.capFallbackPercent)
  }

  /**
   * Stop a batch. An awaiting batch is dropped; a running one stops submitting while its in-flight shots are followed to
   * their end; an interrupted one has its in-flight shots followed and submits nothing, not even a read-back of an uncertain shot.
   * @param batchId - The batch.
   * @returns `dropped`, or the batch's view.
   */
  async stop(batchId: MuseVideoBatchId): Promise<'dropped' | MuseVideoBatchView> {
    const record = this.find(batchId)
    if (record.state === 'awaiting') {
      this.records.delete(batchId)
      const writer = this.writers.get(batchId)
      if (writer !== undefined) { clearTimeout(writer.timer); await writer.chain }
      this.writers.delete(batchId)
      try { await unlink(this.file(batchId)) }
      catch (_error) { /* An awaiting batch whose file is already gone is dropped all the same. */ }
      return 'dropped'
    }
    if (record.state === 'running' || record.state === 'interrupted') {
      record.revision += 1
      if (record.stop?.reason === 'interrupted') delete record.stop
      this.halt(record, { reason: 'stopped-by-person' })
      const follow = record.state === 'interrupted'
      if (follow) {
        record.state = 'running'
        record.notified = false
      }
      await this.flush(record)
      // A stop sends nothing new: in-flight shots are followed, uncertain shots are left for a confirmed resume to read back.
      if (follow) this.launch(record, false)
    }
    return batchView(record, this.options.capFallbackPercent)
  }

  private find(batchId: MuseVideoBatchId): MuseVideoBatchRecord {
    const record = this.records.get(batchId)
    if (record === undefined) throw new MuseGenerationError('not-found', `没有批次 ${batchId}。`)
    return record
  }

  private file(batchId: string): string {
    return join(this.options.folder, `${batchId}.json`)
  }

  private shotRecord(episode: string, plan: MuseVideoShotPlan, seq: number, seconds: 'script' | number): ShotRecord {
    const where = `「${episode}」的「${plan.shot}」`
    if (plan.shot.trim() === '' || plan.shot.length > 40) throw new MuseGenerationError('invalid-input', `「${episode}」有镜头名为空或超过 40 个字。`)
    if (plan.prompt.trim() === '') throw new MuseGenerationError('invalid-input', `${where}没有提示词。`)
    if (plan.first_frame !== undefined && plan.first_frame_file !== undefined) {
      throw new MuseGenerationError('invalid-input', `${where}的首帧只能给编号或文件其中一个。`)
    }
    const duration = plan.duration_sec ?? (seconds === 'script' ? undefined : seconds)
    if (duration === undefined) {
      throw new MuseGenerationError('invalid-input', `${where}没有时长。video_settings get 列出每个模型可选的整数秒数，可填 duration_sec 或设置固定秒数。`)
    }
    const reference = (value: string) => {
      if (!token.test(value)) throw new MuseGenerationError('invalid-input', `${where}的参考编号格式不对。`)
      if (value.startsWith(PORTRAIT_REF) && !PORTRAIT_ID.test(value.slice(PORTRAIT_REF.length))) {
        throw new MuseGenerationError('invalid-input', `${where}的人像要写成 portrait:c_…，编号来自 muse_asset_manifest。`)
      }
      return brandString<MuseGenerationRef>(value)
    }
    return { shot: plan.shot, seq, prompt: plan.prompt, refs: (plan.refs ?? []).map(reference), files: [...(plan.files ?? [])],
      ...(plan.first_frame === undefined ? {} : { first_frame: reference(plan.first_frame) }),
      ...(plan.first_frame_file === undefined ? {} : { first_frame_file: plan.first_frame_file }),
      duration_sec: duration, estimate_fen: null, ...(plan.clip === undefined ? {} : { clip: placeOf(where, plan.clip) }),
      state: 'queued', retries: 0, earlier_fen: 0 }
  }

  private edited(params: MuseVideoBatchParams, edits: MuseVideoBatchEdits): MuseVideoBatchParams {
    return { model: edits.model ?? params.model, resolution: edits.resolution === undefined ? params.resolution : edits.resolution,
      ratio: edits.ratio ?? params.ratio }
  }

  /** Check the parameters and the length of every shot to be submitted against the gateway's model list. */
  private async checkParams(record: MuseVideoBatchRecord, signal: AbortSignal | undefined): Promise<void> {
    const models = await this.models(signal)
    const problem = videoParamsProblem(models, record.params)
    if (problem !== undefined) throw new MuseGenerationError('invalid-input', problem)
    const { model } = record.params
    const selected = models.find(entry => entry.id === model)
    const offered = selected?.durations
    for (const { episode, shot } of shotsOf(record)) {
      if (shot.state !== 'queued') continue
      const where = `「${episode.episode}」的「${shot.shot}」`
      checkVideoSeconds(model, offered, shot.duration_sec, where)
      const caps = selected?.capabilities
      const knownRefs = [...shot.refs, ...(shot.uploaded?.refs ?? [])]
      const referenceCount = shot.refs.length + (shot.uploaded?.refs.length ?? shot.files.length)
      if (new Set(knownRefs).size !== knownRefs.length) {
        throw new MuseGenerationError('invalid-input', `${where}的参考图不能重复。`)
      }
      if (caps !== undefined && referenceCount > caps.reference_images.max_count) {
        throw new MuseGenerationError('invalid-input', `${where}的参考图最多 ${caps.reference_images.max_count} 张。`)
      }
      if (caps?.first_frame_excludes_refs === true && referenceCount > 0
        && (shot.first_frame !== undefined || shot.first_frame_file !== undefined || shot.uploaded?.first_frame !== undefined)) {
        throw new MuseGenerationError('invalid-input', `${where}不能同时使用首帧和参考图。`)
      }
    }
  }

  /**
   * Price the chosen shots with the gateway's free estimate, grouped per episode by length and the portraits they name, and keep
   * the portraits whose enrolment failed.
   */
  private async price(record: MuseVideoBatchRecord, include: (shot: ShotRecord) => boolean,
    signal: AbortSignal | undefined): Promise<void> {
    const { params } = record
    const groups: Array<{ readonly shots: ShotRecord[]; readonly item: MuseVideoEstimateItem }> = []
    for (const episode of record.episodes) {
      const byKind = new Map<string, { readonly duration: number; readonly portraits: MusePortraitId[]; readonly shots: ShotRecord[] }>()
      for (const shot of episode.shots.filter(include)) {
        const portraits = portraitsOf(shot).sort()
        const key = `${String(shot.duration_sec)}\0${portraits.join(',')}`
        const group = byKind.get(key) ?? { duration: shot.duration_sec, portraits, shots: [] }
        group.shots.push(shot)
        byKind.set(key, group)
      }
      for (const { duration, portraits, shots } of byKind.values()) {
        groups.push({ shots, item: { model: params.model, ...(params.resolution === null ? {} : { resolution: params.resolution }),
          ...(params.ratio === null ? {} : { ratio: params.ratio }), duration_sec: duration, shots: shots.length,
          ...(portraits.length === 0 ? {} : { portraits }) } })
      }
    }
    const fallback = new Map<string, MusePortraitFallback>()
    for (let start = 0; start < groups.length; start += ESTIMATE_ITEMS) {
      const chunk = groups.slice(start, start + ESTIMATE_ITEMS)
      const answer = await this.options.client.videoEstimate(chunk.map(group => group.item), signal)
      if (answer.items.length !== chunk.length) throw new MuseGenerationError('invalid-response')
      chunk.forEach((group, index) => {
        const item = answer.items[index]
        share(item?.fen ?? null, group.shots, 'estimate_fen')
        if (item?.cap_fen === undefined) for (const shot of group.shots) delete shot.cap_fen
        else share(item.cap_fen, group.shots, 'cap_fen')
      })
      for (const entry of answer.portrait_fallback ?? []) fallback.set(entry.char_id, entry)
    }
    if (fallback.size === 0) delete record.portrait_fallback
    else record.portrait_fallback = [...fallback.values()]
  }

  private draft(record: MuseVideoBatchRecord, base: number | undefined, changes: readonly string[]): MuseVideoBatchDraft {
    return { view: batchView(record, this.options.capFallbackPercent), pending: pendingOf(record, this.options.capFallbackPercent), changes,
      record, base,
      needsFolder: shotsOf(record).some(({ shot }) => shot.state === 'queued' && shot.uploaded === undefined
        && (shot.files.length > 0 || shot.first_frame_file !== undefined)) }
  }

  /** Take a draft as the saved record, unless the saved batch changed or appeared since the draft was made. */
  private commit(draft: MuseVideoBatchDraft): MuseVideoBatchRecord {
    if (this.closed) throw new MuseGenerationError('unavailable')
    const current = this.records.get(draft.record.batch_id)
    if (current?.revision !== draft.base || (current !== undefined && current.state !== draft.record.state)) {
      throw new MuseGenerationError('invalid-input', `批次 ${draft.record.batch_id} 在确认期间变了，没有提交；重新看一下再确认。`)
    }
    const record = structuredClone(draft.record)
    record.revision = (current?.revision ?? 0) + 1
    this.records.set(record.batch_id, record)
    return record
  }

  /** Record the first reason a batch stops submitting; later reasons are not kept. */
  private halt(record: MuseVideoBatchRecord, reason: MuseVideoBatchStop): void {
    if (record.stop === undefined) {
      const { text, alternatives, ...where } = reason
      record.stop = { ...where, ...(text === undefined ? {} : { text: unlinked(text) }),
        ...(alternatives === undefined ? {} : { alternatives: structuredClone([...alternatives]) }) }
    }
    this.touch(record)
  }

  /** @param readBack - Read back uncertain shots first; only a confirmed start or resume does, never a stop. */
  private launch(record: MuseVideoBatchRecord, readBack: boolean): void {
    this.live.set(record.batch_id, record)
    const task = this.options.detach(async () => { await this.drive(record, readBack) })
      .catch((error: unknown) => { this.options.warn(`muse-account: the runner of video batch ${record.batch_id} failed`, error) })
    this.tasks.add(task)
    void task.finally(() => { this.tasks.delete(task) })
  }

  /**
   * Read back uncertain submissions, upload, submit in plan order within the concurrency, follow in-flight jobs, and end the
   * batch when nothing is in flight.
   */
  private async drive(record: MuseVideoBatchRecord, readBack: boolean): Promise<void> {
    const signal = this.lifetime.signal
    const workbench = new MuseVideoWorkbench(async (method, path, body, callSignal) =>
      await this.options.client.videoProject(method, path, body, callSignal))
    try {
      if (readBack) await this.readBack(record, signal)
      await this.uploadFiles(record, signal)
      for (;;) {
        await this.fill(record, signal, workbench)
        if (!shotsOf(record).some(({ shot }) => shot.state === 'running')) break
        await this.tellStop(record)
        await sleep(this.options.pollMs, undefined, { signal })
        await this.follow(record, signal)
      }
    } catch (error) {
      if (signal.aborted) return
      this.options.warn(`muse-account: video batch ${record.batch_id} stopped after an unexpected failure`, error)
      this.halt(record, { reason: 'failed', text: failureText(error) })
    }
    await this.finish(record)
  }

  /** The money ledger's report labels for one batch's shots: the batch, and the conversation that confirmed it with its Bot. */
  private labels(record: MuseVideoBatchRecord): MuseCallLabels {
    const sessionId = record.session_id ?? undefined
    return { batch: record.batch_id, sessionId, bot: sessionId === undefined ? undefined : this.options.botOf?.(sessionId) }
  }

  /**
   * Read each uncertain shot without a job under its original key and generation inputs, adding the saved confirmation price
   * to legacy requests before dispatch. The gateway answers an
   * accepted request with its original receipt without admitting a missing job. A conflict, any other refusal or another unclear
   * answer leaves it uncertain until the batch runs again.
   */
  private async readBack(record: MuseVideoBatchRecord, signal: AbortSignal): Promise<void> {
    for (const { shot } of shotsOf(record)) {
      const { sent } = shot
      if (shot.state !== 'uncertain' || shot.job_id !== undefined || sent === undefined) continue
      if (sent.body.expected_quote_fen === undefined) {
        sent.body.expected_quote_fen = shot.estimate_fen
        await this.flush(record)
      }
      let receipt: MuseGenerationReceipt
      try { receipt = await this.options.client.videoReceipt(sent.key, sent.body, sent.carded, signal, this.labels(record)) }
      catch (_error) {
        // The shot stays uncertain and may have been charged; it is never sent under another key or with another request.
        signal.throwIfAborted()
        continue
      }
      shot.state = 'running'
      shot.job_id = receipt.job_id
      shot.timing = { ...shot.timing, accepted_at: now() }
      await this.flush(record)
    }
  }

  private async uploadFiles(record: MuseVideoBatchRecord, signal: AbortSignal): Promise<void> {
    const waiting = shotsOf(record).filter(({ shot }) => shot.state === 'queued' && shot.uploaded === undefined
      && (shot.files.length > 0 || shot.first_frame_file !== undefined))
    const queue = waiting.values()
    const worker = async () => {
      for (const { episode, shot } of queue) {
        if (record.stop !== undefined) return
        try {
          const cwd = record.cwd
          if (cwd === null) throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里使用本机文件。')
          const refs: MuseGenerationRef[] = []
          for (const path of shot.files) refs.push(await this.options.upload(cwd, path, signal))
          const first = shot.first_frame_file === undefined ? undefined : await this.options.upload(cwd, shot.first_frame_file, signal)
          shot.uploaded = { refs, ...(first === undefined ? {} : { first_frame: first }) }
          this.touch(record)
        } catch (error) {
          signal.throwIfAborted()
          shot.state = 'failed'
          shot.failure = localFailure(error, 'host_upload', false)
          this.halt(record, { reason: 'failed', episode: episode.episode, shot: shot.shot, text: failureText(error) })
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.options.concurrency, waiting.length) }, worker))
  }

  /** Submit queued shots in plan order until the concurrency is full, the batch stops or nothing is queued. */
  private async fill(record: MuseVideoBatchRecord, signal: AbortSignal, workbench: MuseVideoWorkbench): Promise<void> {
    while (record.stop === undefined) {
      const all = shotsOf(record)
      if (all.filter(({ shot }) => shot.state === 'running').length >= this.options.concurrency) return
      const next = all.find(({ shot }) => shot.state === 'queued')
      if (next === undefined) return
      await this.submit(record, next.episode, next.shot, signal, workbench)
    }
  }

  /**
   * Submit one queued shot; its request is written to the file before it is sent and its answer as soon as it arrives. A shot
   * of a batch named for a drama is first placed on the drama's workbench unless it has a place or was sent without one.
   */
  private async submit(record: MuseVideoBatchRecord, episode: EpisodeRecord, shot: ShotRecord, signal: AbortSignal,
    workbench: MuseVideoWorkbench): Promise<void> {
    if (record.project !== null && shot.clip === undefined && shot.workbench === undefined) {
      const placing = await workbench.place({ project: record.project, episode: episodeNumber(episode.episode).episode,
        seconds: shot.duration_sec, prompt: shot.prompt, params: record.params, earlier: this.earlierPlace(record, episode, shot) }, signal)
      if ('place' in placing) shot.clip = { ...placing.place, shot_ids: [...placing.place.shot_ids] }
      else shot.workbench = placing.skipped
    }
    const { params } = record
    const refs = [...shot.refs, ...(shot.uploaded?.refs ?? [])]
    const first = shot.first_frame ?? shot.uploaded?.first_frame
    const body: ShotRequest = { prompt: shot.prompt, ...(refs.length === 0 ? {} : { refs }),
      ...(first === undefined ? {} : { first_frame: first }), duration_sec: shot.duration_sec, model: params.model,
      ...(params.resolution === null ? {} : { resolution: params.resolution }), ...(params.ratio === null ? {} : { ratio: params.ratio }),
      ...(record.project === null ? {} : { project: record.project }),
      purpose: 'shot', ...episodeNumber(episode.episode), ...(shot.clip === undefined ? {} : { clip: shot.clip }),
      expected_quote_fen: shot.estimate_fen,
      ...(portraitsOf(shot).some(id => (record.portrait_fallback ?? []).some(entry => entry.char_id === id))
        ? { confirm_portrait_fallback: true as const } : {}) }
    const key = brandString<MuseGenerationRequestId>(`${record.batch_id}-${shot.seq}${shot.retries === 0 ? '' : `-r${shot.retries}`}`)
    signal.throwIfAborted()
    shot.sent = { key, body, carded: true }
    shot.timing = { sent_at: now() }
    await this.flush(record)
    try {
      const receipt = await this.options.client.submit('video', key, body, true, signal, this.labels(record))
      shot.state = 'running'
      shot.job_id = receipt.job_id
      shot.timing.accepted_at = now()
    } catch (error) {
      signal.throwIfAborted()
      const uncertain = !(error instanceof MuseGenerationError) || error.code === 'uncertain'
      shot.state = uncertain ? 'uncertain' : 'failed'
      shot.failure = localFailure(error, 'gateway_submit', uncertain)
      const gateway = error instanceof MuseGenerationError ? error : undefined
      this.halt(record, { reason: uncertain ? 'uncertain' : 'failed', episode: episode.episode, shot: shot.shot, text: failureText(error),
        ...(gateway?.hint === undefined ? {} : { hint: gateway.hint }),
        ...(gateway?.alternatives === undefined ? {} : { alternatives: gateway.alternatives }) })
    }
    await this.flush(record)
  }

  /** The workbench shot of the newest batch shot of this drama, episode label and shot label that was placed on one shot. */
  private earlierPlace(record: MuseVideoBatchRecord, episode: EpisodeRecord, shot: ShotRecord): MuseWorkbenchPlace | undefined {
    for (const other of [...this.records.values()].sort(newestFirst)) {
      if (other.project !== record.project) continue
      const same = other.episodes.find(each => each.episode === episode.episode)?.shots
        .find(each => each !== shot && each.shot === shot.shot && each.clip?.shot_ids.length === 1)
      const [only] = same?.clip?.shot_ids ?? []
      if (same?.clip !== undefined && only !== undefined) {
        return { project_id: same.clip.project_id, episode_id: same.clip.episode_id, shot_ids: [only] }
      }
    }
    return undefined
  }

  /** Read every in-flight job once; a read that fails is tried again at the next poll. */
  private async follow(record: MuseVideoBatchRecord, signal: AbortSignal): Promise<void> {
    for (const { episode, shot } of shotsOf(record)) {
      if (shot.state !== 'running' || shot.job_id === undefined) continue
      let job: MuseGenerationJob
      try { job = await this.options.client.job(shot.job_id, signal) }
      catch (_error) { signal.throwIfAborted(); continue }
      const where = { episode: episode.episode, shot: shot.shot, job_id: shot.job_id }
      if (job.state === 'queued' || job.state === 'running') {
        if (job.progress !== undefined && job.progress !== shot.progress) { shot.progress = job.progress; this.touch(record) }
        continue
      }
      delete shot.progress
      shot.timing = { ...shot.timing,
        ...(job.started_at === undefined || job.started_at === null ? {} : { job_started_at: job.started_at }),
        ...(job.finished_at === undefined || job.finished_at === null ? {} : { job_finished_at: job.finished_at }), ended_at: now() }
      switch (job.state) {
        case 'done':
          shot.state = 'done'
          shot.outputs = job.outputs.map(output => ({ ref: output.ref, ...(output.sec === undefined ? {} : { sec: output.sec }) }))
          shot.cost = jobCost(job)
          break
        case 'failed': case 'canceled':
          shot.state = 'failed'
          shot.cost = jobCost(job)
          shot.failure = { kind: job.error?.kind ?? 'unknown', text: unlinked(job.error?.text ?? (job.state === 'canceled' ? '任务被取消了。' : '任务失败了。')),
            ...(job.error?.diagnostic === undefined ? {} : { diagnostic: job.error.diagnostic }) }
          // Only an exact cost is told as charged; an estimate is held for a possible charge and stays unknown here.
          this.halt(record, { reason: 'failed', ...where, cost_fen: shot.cost.state === 'exact' && job.error?.diagnostic?.supplier_charge !== 'unknown'
            && job.error?.diagnostic !== undefined ? shot.cost.fen : null,
          ...(job.error === undefined ? {} : { kind: job.error.kind }), text: unlinked(job.error?.text ?? (job.state === 'canceled' ? '任务被取消了。' : '任务失败了。')),
          ...(job.error?.hint === undefined ? {} : { hint: job.error.hint }),
          ...(job.error?.alternatives === undefined ? {} : { alternatives: job.error.alternatives }) })
          break
        case 'uncertain':
          shot.state = 'uncertain'
          shot.cost = jobCost(job)
          shot.failure = { kind: job.error?.kind ?? 'unknown', text: unlinked(job.error?.text ?? '原单结果未知。'),
            ...(job.error?.diagnostic === undefined ? {} : { diagnostic: job.error.diagnostic }) }
          this.halt(record, { reason: 'uncertain', ...where, text: unlinked(job.error?.text ?? '网关不确定供应商是否受理了这个镜头。') })
          break
      }
      this.touch(record)
    }
    this.checkOverrun(record)
  }

  /**
   * Stop when what was spent since the latest start or resume plus the estimate of what is in flight passes the cap its money
   * card showed.
   */
  private checkOverrun(record: MuseVideoBatchRecord): void {
    const line = lineOf(record, this.options.capFallbackPercent)
    if (line === null) return
    const all = shotsOf(record).map(entry => entry.shot)
    const spent = lineSpent(all)
    const flying = all.reduce((total, shot) => total + (shot.state === 'running' ? shot.estimate_fen ?? 0 : 0), 0)
    if (spent + flying <= line.stop_at_fen) return
    // The done shots' actual prices against their own estimates, carried to the whole batch.
    const estimate = sumOrNull(all.map(shot => shot.estimate_fen))
    const priced = all.filter(shot => shot.state === 'done' && shot.cost?.state === 'exact' && shot.cost.fen !== null && shot.estimate_fen !== null)
    const actual = priced.reduce((total, shot) => total + (shot.cost?.fen ?? 0), 0)
    const planned = priced.reduce((total, shot) => total + (shot.estimate_fen ?? 0), 0)
    const projected = planned === 0 || estimate === null ? '' : `按已出镜头的实际价推算，整批约 ¥${yuan(Math.round(estimate * actual / planned))}。`
    const left = all.filter(shot => shot.state === 'queued').length
    const held = flying === 0 ? '' : `，加上在出镜头冻结中的 ¥${yuan(flying)}`
    this.halt(record, { reason: 'over-estimate',
      text: `这次确认后已花 ¥${yuan(spent - (line.stop_at_fen - line.cap_fen))}${held}，超过了 ¥${yuan(line.cap_fen)}。${projected}`
        + (left === 0 ? '' : `还有 ${left} 镜没提交。`) })
  }

  /**
   * Tell the confirming conversation once, without waiting for the shots still in flight, that the batch stopped submitting
   * for a failed or uncertain shot or the spending line. A stop the conversation asked for is told only at the end.
   */
  private async tellStop(record: MuseVideoBatchRecord): Promise<void> {
    const { stop } = record
    if (stop === undefined || !TOLD_AT_ONCE[stop.reason] || record.session_id === null || this.toldStops.has(stop)) return
    this.toldStops.add(stop)
    const notice = stopNoticeOf({ ...record, stop }, this.options.capFallbackPercent)
    try { await this.options.notify(record.session_id, notice.text, notice.summary) }
    catch (error) { this.options.warn(`muse-account: the stop of video batch ${record.batch_id} could not be told to its conversation`, error) }
  }

  /** End a batch with nothing in flight, write it, and tell the confirming conversation once. */
  private async finish(record: MuseVideoBatchRecord): Promise<void> {
    if (this.lifetime.signal.aborted) return
    const all = shotsOf(record)
    record.state = all.every(({ shot }) => shot.state === 'done') ? 'done' : 'stopped'
    if (record.state === 'stopped' && record.stop === undefined) {
      const uncertain = all.find(({ shot }) => shot.state === 'uncertain')
      record.stop = { reason: 'uncertain', ...(uncertain === undefined ? {} : { episode: uncertain.episode.episode, shot: uncertain.shot.shot }) }
    }
    record.finished_at = new Date().toISOString()
    this.live.delete(record.batch_id)
    await this.flush(record)
    if (record.notified || record.session_id === null) return
    const notice = noticeOf(record, this.options.capFallbackPercent)
    try {
      record.notified = await this.options.notify(record.session_id, notice.text, notice.summary)
    } catch (error) {
      this.options.warn(`muse-account: the end of video batch ${record.batch_id} could not be told to its conversation`, error)
    }
    if (record.notified) await this.flush(record)
  }

  /** Write a changed batch within the debounce delay. */
  private touch(record: MuseVideoBatchRecord): void {
    const writer = this.writerOf(record.batch_id)
    if (this.closed || writer.timer !== undefined) return
    writer.timer = setTimeout(() => {
      writer.timer = undefined
      void this.write(record)
    }, WRITE_DELAY_MS)
    writer.timer.unref()
  }

  /** Write a batch now, after any write already under way. */
  private async flush(record: MuseVideoBatchRecord): Promise<void> {
    const writer = this.writerOf(record.batch_id)
    clearTimeout(writer.timer)
    writer.timer = undefined
    await this.write(record)
  }

  private writerOf(batchId: string): Writer {
    let writer = this.writers.get(batchId)
    if (writer === undefined) {
      writer = { timer: undefined, chain: Promise.resolve() }
      this.writers.set(batchId, writer)
    }
    return writer
  }

  private async write(record: MuseVideoBatchRecord): Promise<void> {
    const writer = this.writerOf(record.batch_id)
    const run = writer.chain.then(async () => {
      if (this.records.get(record.batch_id) !== record) return
      await writeFileAtomic(this.file(record.batch_id), `${JSON.stringify(record)}\n`, { mode: 0o600, dirMode: 0o700 })
    })
    writer.chain = run.catch((error: unknown) => { this.options.warn(`muse-account: video batch ${record.batch_id} was not written`, error) })
    await writer.chain
  }
}
