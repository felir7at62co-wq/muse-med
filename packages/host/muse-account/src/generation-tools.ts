/** Paid generation tools relayed by the Muse gateway, with the owner's spending rule and fixed failure guidance. */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, openAsBlob } from 'node:fs'
import { link as hardLink, lstat, mkdir, open, realpath, stat, unlink } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-subprocess'
import { defineTool, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { snapshotJsonValue, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { generationRatio, MuseGenerationError, type MuseGenerationClient } from './generation.ts'
import { callBotOf } from './call-labels.ts'
import { jobNotes, modelNotes, OTHER_IMAGE_MODEL, quotaNote } from './generation-notes.ts'
import { defaultImageModel } from './image-family.ts'
import { within } from './workspace-path.ts'
import type {
  MuseGenerationAlternative, MuseGenerationFailure, MuseGenerationJob, MuseGenerationJobId, MuseGenerationKind, MuseGenerationListQuery,
  MuseGenerationMediaLink, MuseGenerationMediaType, MuseGenerationQuota, MuseGenerationQuote, MuseGenerationRatio, MuseGenerationReceipt,
  MuseGenerationModelFamily, MuseGenerationRef, MuseGenerationRequestId, MuseGenerationRequests, MuseImageResolution,
} from './generation-types.ts'
import type { MuseImageSpec } from './types.ts'

/** Tools that spend money; each asks on the owner's card under every permission mode. */
export const MUSE_GENERATION_PAID_TOOLS = ['image_generate', 'video_generate', 'video_upscale', 'subtitle_erase', 'video_batch'] as const

/** Aspect ratios a generation call may name; a model may support only some of them. */
export const GENERATION_RATIOS: readonly MuseGenerationRatio[] = generationRatio.options
const STATES = ['queued', 'running', 'done', 'failed', 'canceled', 'uncertain'] as const
const KINDS = ['image', 'video', 'upscale', 'erase'] as const
const MIME: Readonly<Record<string, { kind: MuseGenerationMediaType; mime: string }>> = {
  '.png': { kind: 'image', mime: 'image/png' }, '.jpg': { kind: 'image', mime: 'image/jpeg' }, '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' }, '.mp4': { kind: 'video', mime: 'video/mp4' }, '.mov': { kind: 'video', mime: 'video/quicktime' },
}
const token = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u
/** The gateway accepts request IDs of 1–64 letters, digits, `-` and `_`; 60 leaves room for the per-item `-NN`. */
const requestBase = /^[A-Za-z0-9_-]{1,60}$/u
/** Saved-file extension by MIME type; the first extension listed for a type wins. */
const EXTENSIONS: ReadonlyMap<string, string> = new Map(Object.entries(MIME).reverse().map(([extension, type]) => [type.mime, extension]))
const TYPE_EXTENSIONS: Readonly<Record<MuseGenerationMediaType, string>> = { image: '.png', video: '.mp4' }

/** The spending rule's answer: `asked` is true when the owner confirmed on the money card. */
type SpendAnswer = { go: true; asked?: boolean } | { go: false; reason: string; state?: string }

/** The Host's spending rule (DS Bot's `museSpend` service): below the owner's limit it goes ahead unasked. */
interface SpendGate {
  confirm(request: { exec: ToolRunContext; kind: 'spend'; tool: string; reason: string; fen: number | undefined; nothing: string }): Promise<SpendAnswer>
  /** Whether `confirm` would ask at this price now, and why; absent from an older DS Bot. */
  preview?(request: { exec: ToolRunContext; fen: number | undefined }): { card: boolean; why: string }
}

/** Limits, defaults and executables chosen by the product configuration. */
export interface MuseGenerationToolOptions {
  /** Model family whose first available model an image item without a named model uses; see {@link defaultImageModel}. */
  readonly imageFamily: string
  /** How long image_generate waits for its jobs to finish before returning the ones still running; 0 returns at once. */
  readonly imageWaitMs: number
  /** Interval between job reads while image_generate or generation_job get waits. */
  readonly pollMs: number
  /** The longest generation_job get waits with wait_seconds for its jobs to end; 0 turns waiting off. */
  readonly jobWaitMs: number
  /** Most items one image call may submit. */
  readonly maxItems: number
  /** Submissions, quotes, uploads and saved downloads in flight at once for one call. */
  readonly concurrency: number
  /** Slash-separated folder inside the Session working directory that `save` writes `<job_id>/<n>.<ext>` under by default. */
  readonly directory: string
  /** Largest generated output one save downloads. */
  readonly maxDownloadBytes: number
  /** Deadline for downloading one generated output. */
  readonly downloadTimeoutMs: number
  /** FFmpeg executable that puts sound back into a saved video, resolved by the subprocess service. */
  readonly ffmpegPath: string
  /**
   * FFprobe executable that reads the length and frame rate of an upscale or erase source file and checks a sound source for an
   * audio stream, resolved by the subprocess service.
   */
  readonly ffprobePath: string
  /** Deadline for one FFprobe or FFmpeg run. */
  readonly commandTimeoutMs: number
  /** Grace period for terminating an FFprobe or FFmpeg run. */
  readonly graceMs: number
  /** Most stdout and stderr bytes kept from one FFprobe or FFmpeg run. */
  readonly maxOutputBytes: number
  /** Whether this Host's own video tools are registered; without them the tools name the 剧变 connector for video. */
  readonly videoGeneration: boolean
}

/** Save failures decided on this computer; gateway refusals keep their {@link MuseGenerationError} codes. */
type SaveCode = 'gone' | 'forbidden' | 'not-found' | 'unavailable' | 'exists' | 'file-too-large' | 'download-failed' | 'write-failed'
  | 'read-only' | 'sandbox-unavailable'

/** A fixed save failure; it carries no link, child output or path outside the working folder. */
class SaveError extends Error {
  /** @param code - Fixed save failure. */
  constructor(readonly code: SaveCode) {
    super(`Muse generation save: ${code}`)
  }
}

/** Signing refusals the gateway names for one output; other codes are not trusted. */
const SIGNING_REFUSALS: Readonly<Record<string, SaveCode>> = { gone: 'gone', forbidden: 'forbidden', not_found: 'not-found' }

const GUIDANCE: Readonly<Partial<Record<MuseGenerationFailure | SaveCode, string>>> = {
  'quota-exhausted': 'This person\'s money for paid work is used up or not enough for this call. Nothing was submitted or charged. reason, when given, says who can add money; quota_left_fen, when given, is what is left, and quota_need_fen what this call needed. Submitting again under a new request_id or with another model is refused the same way: every model is paid from the same money.',
  'upstream-unavailable': 'The supplier is unavailable; this is not the person\'s quota. Nothing was submitted.',
  uncertain: 'Acceptance is unknown, and it may already have been charged. Call again with the same request_id and identical arguments to read the original receipt; never use a new request_id for the same work. If the gateway answers the repeat the same way, find the job with generation_job list (newest first, filtered by kind and time) instead of submitting again.',
  'request-conflict': 'This request_id was already used with different arguments. If an earlier call with it may have been accepted, find that job first with generation_job list (newest first, filtered by kind and time); do not submit the same work under a new request_id, which can charge twice.',
  'sign-in-required': 'The Muse login is missing or expired. Ask the person to sign in again.',
  'invalid-response': 'Muse could not read the gateway\'s answer. Only a free request ends this way; a paid submission whose answer cannot be read is reported as uncertain instead. The gateway may be newer than this Muse: tell the person Muse may need an update, and do not guess the answer.',
  'rate-limited': 'The gateway asked to wait before the next request.',
  'mediakit-shared-capacity': 'Muse has neither queued nor charged this item. The Muse quote is for waiting. Jubian requires a matching authorized source task and a current quote.',
  'not-ready': 'Only a done job can be saved. A queued or running job can be saved after get reports it done.',
  'read-only': 'The conversation\'s file policy is read-only, so nothing was saved. Saving needs permission to change files in the working folder.',
  'sandbox-unavailable': 'Putting sound back needs the file sandbox, which is unavailable here. Nothing was saved; save without audio_from keeps the video silent.',
  'source-length-unknown': 'Neither this computer nor the gateway could read how long the source video is, so nothing was quoted, submitted or charged. Tell the person to use another video file; do not retry with the same one.',
}

/** One image channel a call could use, with the aspect ratios and per-item counts it takes and every size it offers. */
interface ImageChannel {
  readonly model: string
  readonly ratios: readonly string[]
  readonly counts: readonly number[]
  readonly specs?: readonly MuseImageSpec[] | undefined
}

/** An image quote refusal over the call's options, with what each image channel the call could use takes. */
class ImageChoicesError extends MuseGenerationError {
  /**
   * @param refusal - The gateway's `invalid-input` refusal, kept whole.
   * @param channels - The named model, or the logical model's available chain, from the gateway's model list.
   */
  constructor(refusal: MuseGenerationError, readonly channels: readonly ImageChannel[]) {
    super(refusal.code, refusal.reason, refusal.retryAfter, refusal.hint, refusal.alternatives, refusal.quota)
  }
}

const CHANNELS = ' channels lists each image channel this call could use with the ratios and counts it takes. When reason refuses the ratio, count or references, one channel must take an item\'s ratio and count together: pick a pair that one channel lists, or ask for several images at that ratio as several items of count 1. Fewer reference images also fit more channels.'

/**
 * The refusal when no model of the family can take an item: nothing is quoted or submitted, and the image models usable now
 * come with their prices, status and the ratios and counts each makes, for the agent to decide whether to use one.
 * @param image - The gateway's image models.
 * @param family - The configured model family.
 * @returns An `upstream-unavailable` error, with those models as alternatives when there are any.
 */
function noFamilyModel(image: MuseGenerationModelFamily, family: string): MuseGenerationError {
  const usable = image.models.filter(model => model.unavailable === undefined)
    .map(model => ({ id: model.id, ...(model.price === undefined ? {} : { price: model.price }),
      ...(model.status === undefined ? {} : { status: model.status }), ...(model.quality === undefined ? {} : { quality: model.quality }),
      ...(model.stats === undefined ? {} : { stats: model.stats }), ...(model.ratios === undefined ? {} : { ratios: model.ratios }),
      ...(model.counts === undefined ? {} : { counts: model.counts }), ...(model.specs === undefined ? {} : { specs: model.specs }) }))
  return new MuseGenerationError('upstream-unavailable',
    `现在没有能出这张图的 ${family} 模型：都暂不可用，或不支持这组比例、清晰度和张数。没有报价，也没有提交。`,
    undefined, undefined, usable.length === 0 ? undefined : usable)
}

/**
 * A submitting call stopped while it submitted or waited, carrying what the gateway accepted. The tool pipeline records a
 * coded error thrown after a stop as the call's result, so the receipts reach the conversation instead of a bare abort.
 */
class GenerationStopped extends HarnessError {
  /** @param result - The call's result at the stop: accepted items with their job IDs, uncertain and unsent items. */
  constructor(result: object) {
    super(`调用在提交或等待出图时被停止。已受理的项可能已经扣费：用 generation_job get 加 job_id 跟进；uncertain 里的项用同一个 request_id 原样再发读回；绝不换新的 request_id 重交。当时的结果：${JSON.stringify(result)}`,
      'MUSE_GENERATION_STOPPED')
  }
}

/** What a submitting call's top-level state means; fen is the whole call's quote and accepted_fen the accepted items' share. */
const SUBMITTED: Readonly<Record<'submitted' | 'partial' | 'uncertain' | 'failed', string>> = {
  submitted: 'Every item was accepted.',
  partial: 'Not every item was accepted; accepted_fen is the quote of the accepted ones.',
  uncertain: 'Whether the gateway accepted the items is not known; none was confirmed.',
  failed: 'No item was accepted in this call, and this call charged nothing.',
}
const REFUSED = 'Items in not_submitted were refused in this call and cost nothing in it; failures explains each code. A request_id submitted in an earlier call may still hold that earlier submission, which may have been charged: read it back with the same request_id and identical arguments, or find it with generation_job list, and never submit the same work under a new request_id. Calling again with the same request_id and identical arguments submits the refused items anew where nothing stands under their keys'
const REFUSED_WITH_ACCEPTED = ' and returns the accepted items\' original receipts without charging them again; the confirmation still shows the whole call\'s quote.'
const NOT_CONFIRMED = 'Nothing was submitted or charged. The same call can be sent again unchanged once the person agrees.'
const UNCERTAIN_ITEMS = 'Items in uncertain may have been accepted and charged: call again with the same request_id and identical arguments to read their original receipts; never resend them under a new request_id. If the gateway answers the repeat the same way, find the job with generation_job list (newest first, filtered by kind and time) instead of submitting again.'
/** Added to every image prompt: no real brands, trademarks or logos, and no readable text anywhere in the picture. */
const NO_BRAND_NO_TEXT = '\n\n画面要求：不要出现真实品牌、商标或 logo，也不要出现任何可读文字，招牌、工牌、挂绳、衣服、包装、屏幕和背景上都不要。'
/** Added instead when the person asked for words in the image: still no real brands, and only the words the prompt gives. */
const NO_BRAND = '\n\n画面要求：不要出现真实品牌、商标或 logo；画面里的文字只写提示词里给出的原文。'
/**
 * How each item of an image call without a named model got its model, in the result of the quote and of the submission.
 * @param family - The configured image model family.
 * @returns The rule {@link defaultImageModel} applies, and what to do before and after using another model.
 */
function defaultModelRule(family: string): string {
  return `平时就用 ${family}。没点名模型：每一项用网关出图通道顺序里第一个能用、支持这一项比例和张数的 ${family} 模型（就是各项的 model）；它出错时不会自动换。`
    + `${OTHER_IMAGE_MODEL}。`
}

/** How the agent checks a generated image for real brands and unasked text before it shows or uses the image. */
export const IMAGE_CHECK = 'Before showing or using an image, look at the whole image at full size (read_image on the saved file), not only its subject: signs, badges, lanyards, clothes, packaging, screens and the background. If a real brand, trademark or logo appears, or readable text the person did not ask for, tell the person what and where, and use ask_user_question to offer to make it again (image_generate with based_on, or a changed prompt) before using it.'
const FOLLOW = 'A finished item carries its result refs, the model that made it, any channel change and the cost; follow the others with generation_job get and wait_seconds, which keeps reading them until they end, instead of spacing the reads out yourself. Results are references, not files: a ref goes into refs or based_on of a later call, and generation_job save downloads it.'

/** What the agent does with the other models a refusal lists: choosing one is its call, by price, and for video by quality note. */
const OTHER_MODELS: Readonly<Record<'image' | 'video', string>> = {
  image: ' Nothing was switched to another model. alternatives lists the models usable now with their prices. Whether to call again with one of them in model is your call: when it costs more than the model that failed, ask the person first and switch only if they agree; when you use another model, tell the person in your reply which model you used and what it cost.',
  video: ' Nothing was switched to another model. Whether to call again with one of alternatives in model is your call: choose by its quality note, its stats (with enough false, too few jobs to go by), price per second and status, and say in your reply in one sentence which model you used and why.',
}

/**
 * A tool's refusal or partial failure, without response bodies, links or credentials.
 * @param error - The failure a tool call caught.
 * @param models - Which tools' models the error's alternatives are: image models are chosen by price with the person asked
 * before a dearer one, video models by quality note and price.
 * @returns The failed result with its code, the gateway's sentence, alternatives or usable image channels, and fixed guidance.
 */
export function generationFailure(error: unknown, models: 'image' | 'video' = 'image'): {
  readonly state: 'failed'
  readonly code: MuseGenerationFailure | SaveCode
  readonly reason?: string
  readonly retryAfter?: number
  readonly alternatives?: readonly MuseGenerationAlternative[]
  readonly channels?: readonly ImageChannel[]
  readonly guidance: string
  readonly media_capacity?: NonNullable<MuseGenerationError['media']>['media_capacity']
  readonly media_options?: NonNullable<MuseGenerationError['media']>['media_options']
} {
  const code = error instanceof MuseGenerationError || error instanceof SaveError ? error.code : 'unavailable'
  const gateway = error instanceof MuseGenerationError ? error : undefined
  // A model that failed is never replaced here, and an older gateway's hint is not passed on.
  const choice = gateway?.alternatives === undefined ? '' : OTHER_MODELS[models]
  return { state: 'failed' as const, code, ...(gateway?.reason === undefined ? {} : { reason: gateway.reason }),
    ...(gateway?.retryAfter === undefined ? {} : { retryAfter: gateway.retryAfter }),
    ...(gateway?.alternatives === undefined ? {} : { alternatives: gateway.alternatives }),
    ...(error instanceof ImageChoicesError ? { channels: error.channels } : {}),
    ...(gateway?.quota?.limit_fen === undefined ? {} : { quota_limit_fen: gateway.quota.limit_fen }),
    ...(gateway?.quota === undefined ? {} : { quota_left_fen: gateway.quota.left_fen }),
    ...(gateway?.quota?.need_fen === undefined ? {} : { quota_need_fen: gateway.quota.need_fen }),
    ...(gateway?.media ?? {}),
    guidance: (GUIDANCE[code] ?? 'The operation did not complete. Report this code without inventing a result.') + choice
      + (error instanceof ImageChoicesError ? CHANNELS : '') }
}

/**
 * Copy a tool result into lossless JSON.
 * @param value - The result object.
 * @returns Its JSON snapshot.
 * @throws {MuseGenerationError} `invalid-response` when the value is not lossless JSON.
 */
export function generationResult(value: object): JsonValue {
  const snapshot = snapshotJsonValue(value)
  if (snapshot === undefined) throw new MuseGenerationError('invalid-response')
  return snapshot as JsonValue
}

/** Run tasks with at most `limit` in flight, keeping input order. */
async function pool<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  const queue = items.entries()
  const worker = async () => { for (const [index, item] of queue) results[index] = await task(item, index) }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/** Resolve a path the person or agent named; anything outside the Session's working directory, or the directory itself, is refused. */
function workspacePath(cwd: string, path: string, refusal: string): string {
  const full = isAbsolute(path) ? resolve(path) : resolve(cwd, path)
  if (full === resolve(cwd) || !within(cwd, full)) throw new MuseGenerationError('invalid-input', refusal)
  return full
}

/**
 * Resolve a workspace file the person or agent named to its real path, with the real working directory and its media type;
 * files outside the Session's working directory are refused.
 */
async function workspaceReal(cwd: string | undefined, path: string, expected: MuseGenerationMediaType) {
  if (cwd === undefined) throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里使用本机文件。')
  const named = workspacePath(cwd, path, '只能使用当前工作目录里的文件。')
  // A symbolic link inside the working folder must not upload a file outside it.
  let full: string
  try { full = await realpath(named) }
  catch (_error) { throw new MuseGenerationError('invalid-input', `找不到文件 ${basename(named)}。`) }
  const root = await realpath(cwd)
  if (!within(root, full)) throw new MuseGenerationError('invalid-input', '只能使用当前工作目录里的文件。')
  const type = MIME[extname(full).toLowerCase()]
  if (type === undefined || type.kind !== expected) throw new MuseGenerationError('invalid-input', `${basename(full)} 不是支持的${expected === 'image' ? '图片' : '视频'}格式。`)
  const info = await stat(full).catch(() => undefined)
  if (info === undefined || !info.isFile()) throw new MuseGenerationError('invalid-input', `找不到文件 ${basename(full)}。`)
  return { full, root, type }
}

/** Read a workspace file the person or agent named for upload; files outside the Session's working directory are refused. */
async function workspaceFile(cwd: string | undefined, path: string, expected: MuseGenerationMediaType) {
  const { full, type } = await workspaceReal(cwd, path, expected)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(full)) hash.update(chunk as Buffer)
  return { ...type, sha256: hash.digest('hex'), body: await openAsBlob(full, { type: type.mime }) }
}

/**
 * Accept a result reference the agent named.
 * @param value - The reference text.
 * @returns The branded reference.
 * @throws {MuseGenerationError} `invalid-input` for text that is not a reference.
 */
export function generationRef(value: string): MuseGenerationRef {
  if (!token.test(value)) throw new MuseGenerationError('invalid-input', '参考编号格式不对。')
  return brandString<MuseGenerationRef>(value)
}

function refs(values: readonly string[] | undefined): MuseGenerationRef[] {
  return (values ?? []).map(generationRef)
}

/**
 * The episode tag recorded with a job.
 * @param value - The episode number the agent named.
 * @returns `{ episode }`, or nothing when none was named.
 * @throws {MuseGenerationError} `invalid-input` outside 1–10000.
 */
function episodeTag(value: number | undefined): { episode?: number } {
  if (value === undefined) return {}
  if (!Number.isInteger(value) || value < 1 || value > 10_000) throw new MuseGenerationError('invalid-input', 'episode 要是 1–10000 的整数。')
  return { episode: value }
}

/**
 * The project label recorded with a job: the drama title the agent named, written one way so that the gateway, which shares
 * a project's images by exact name, and the web console see one project per drama. Book-title marks 《》 and 〈〉 go,
 * full-width forms become half-width (NFKC), runs of white space become one space, ends are trimmed, and at most 100
 * characters stay. Nothing named, or nothing left, records no project; a folder name is never used in its place.
 * @param value - The project the agent named.
 * @returns `{ project }`, or nothing when there is no name.
 */
export function generationProject(value: string | undefined): { project?: string } {
  if (value === undefined) return {}
  const name = Array.from(value.normalize('NFKC').replace(/[《》〈〉]/gu, '').replace(/\s+/gu, ' ').trim()).slice(0, 100).join('')
  return name === '' ? {} : { project: name }
}

/**
 * Working-folder files uploaded for generation while this Host runs. Identical bytes are uploaded once and their
 * reference reused, so a call repeated after an uncertain result sends the same request body and reads the original receipt.
 */
export class MuseGenerationUploads {
  private readonly known = new Map<string, Promise<MuseGenerationRef>>()

  /** @param client - Current-login gateway transport. */
  constructor(private readonly client: Pick<MuseGenerationClient, 'upload'>) {}

  /**
   * Upload one file inside a working folder, or reuse the reference of the same bytes.
   * @param cwd - The working folder the file must be inside.
   * @param path - The file as the agent named it, relative to `cwd` or absolute.
   * @param kind - The media the file must be.
   * @param signal - Caller cancellation.
   * @returns The storage reference.
   */
  async upload(cwd: string | undefined, path: string, kind: MuseGenerationMediaType, signal: AbortSignal): Promise<MuseGenerationRef> {
    const file = await workspaceFile(cwd, path, kind)
    const key = `${file.sha256}:${String(file.body.size)}:${file.mime}`
    const known = this.known.get(key)
    if (known !== undefined) return await known
    const pending = this.client.upload(file, signal)
    this.known.set(key, pending)
    try { return await pending }
    catch (error) { this.known.delete(key); throw error }
  }
}

/** A request key the gateway accepts, with room for the per-item suffix. */
function requestKey(value: string | undefined): string {
  if (value === undefined || !requestBase.test(value)) {
    throw new MuseGenerationError('invalid-input', 'request_id 必须是 1–60 个字母、数字、- 或 _ 组成的稳定编号。')
  }
  return value
}

function yuan(fen: number | null): string {
  return fen === null ? '未定价' : `¥${(fen / 100).toFixed(2)}`
}

interface Planned<K extends MuseGenerationKind> {
  readonly body: MuseGenerationRequests[K]
  /** Workspace files to upload, with the field each reference fills. */
  readonly files: ReadonlyArray<{ readonly path: string; readonly field: 'refs' | 'source'; readonly kind: MuseGenerationMediaType }>
}

/** Host services a save runs FFprobe and FFmpeg through. */
interface CommandServices {
  readonly subprocess: Context['subprocess']
  readonly sandbox: Context['sandbox'] | undefined
}

/** Where and how one save runs its media commands. */
interface CommandPlace {
  readonly services: CommandServices
  readonly policy: SandboxExecutionPolicy
  /** Real path of the Session working directory, used as the child's working directory. */
  readonly cwd: string
  readonly options: MuseGenerationToolOptions
}

/** File extension for a saved output: from the signed MIME type when it is known, otherwise from the output type. */
function extensionFor(mime: string | undefined, type: MuseGenerationMediaType): string {
  const essence = mime?.split(';', 1)[0]?.trim().toLowerCase()
  return (essence === undefined ? undefined : EXTENSIONS.get(essence)) ?? TYPE_EXTENSIONS[type]
}

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

async function removeTemporary(path: string): Promise<void> {
  try { await unlink(path) }
  catch (_error) { /* The temporary file was never created or was already published and removed. */ }
}

/** Create `segments` below the real working directory one level at a time; a level resolving outside it is refused. */
async function saveFolder(root: string, segments: readonly string[]): Promise<string> {
  let current = root
  for (const segment of segments) {
    const next = join(current, segment)
    try { await mkdir(next) }
    catch (error) { if (errorCode(error) !== 'EEXIST') throw new SaveError('write-failed') }
    current = await realpath(next)
    if (!within(root, current)) throw new MuseGenerationError('invalid-input', '只能保存到当前工作目录里。')
    if (!(await stat(current)).isDirectory()) throw new SaveError('write-failed')
  }
  return current
}

/** History saves need no media commands, uploads or paid generation settings. */
export type HistorySaveOptions = Pick<MuseGenerationToolOptions, 'directory' | 'maxDownloadBytes' | 'downloadTimeoutMs' | 'concurrency'>

/**
 * Stream one signed output into a new file within the byte cap. The storage host receives no Muse cookie; the
 * signature in the link authorizes this one object, and the link never leaves this function.
 * @returns Bytes written.
 */
async function download(signed: MuseGenerationMediaLink, path: string, options: HistorySaveOptions,
  caller: AbortSignal): Promise<number> {
  if (signed.bytes !== undefined && signed.bytes > options.maxDownloadBytes) throw new SaveError('file-too-large')
  const signal = AbortSignal.any([caller, AbortSignal.timeout(options.downloadTimeoutMs)])
  let response: Response
  try { response = await fetch(signed.url, { redirect: 'error', signal }) }
  catch (_error) { caller.throwIfAborted(); throw new SaveError('download-failed') }
  const body = response.body
  try {
    if (!response.ok || body === null) throw new SaveError('download-failed')
    if (Number(response.headers.get('content-length')) > options.maxDownloadBytes) throw new SaveError('file-too-large')
    const file = await open(path, 'wx').catch((_error: unknown) => { throw new SaveError('write-failed') })
    let bytes = 0
    try {
      const reader = body.getReader()
      try {
        for (;;) {
          const chunk = await reader.read().catch((_error: unknown) => { caller.throwIfAborted(); throw new SaveError('download-failed') })
          if (chunk.done) break
          bytes += chunk.value.byteLength
          if (bytes > options.maxDownloadBytes) throw new SaveError('file-too-large')
          for (let offset = 0; offset < chunk.value.byteLength;) {
            const written = await file.write(chunk.value, offset).catch((_error: unknown) => { throw new SaveError('write-failed') })
            offset += written.bytesWritten
          }
        }
      } finally {
        try { await reader.cancel() } catch (_error) { /* A failed transfer can reject cancellation after the original error. */ }
        reader.releaseLock()
      }
    } finally { await file.close() }
    if (bytes === 0 || (signed.bytes !== undefined && bytes !== signed.bytes)) throw new SaveError('download-failed')
    return bytes
  } finally {
    if (body !== null && !body.locked) {
      try { await body.cancel() } catch (_error) { /* A consumed or failed body may reject cancellation. */ }
    }
  }
}

/**
 * Run one FFprobe or FFmpeg command through the managed subprocess service, confined by the Session's file policy.
 * @returns Collected stdout after a clean exit, or undefined when the command failed or ran out of time.
 */
async function mediaCommand(place: CommandPlace, argv: readonly string[], caller: AbortSignal): Promise<string | undefined> {
  const signal = AbortSignal.any([caller, AbortSignal.timeout(place.options.commandTimeoutMs)])
  let command = argv
  if (place.policy.mode !== 'danger-full-access') {
    if (place.services.sandbox === undefined) throw new SaveError('sandbox-unavailable')
    command = (await place.services.sandbox.confine(argv, { ...place.policy, mode: place.policy.mode }, signal)).argv
  }
  const output = { maxBytes: place.options.maxOutputBytes }
  const child = place.services.subprocess.spawn({ argv: command, cwd: place.cwd, signal, graceMs: place.options.graceMs,
    stdio: { stdin: 'ignore', stdout: output, stderr: output } })
  try {
    const outcome = await child.done
    caller.throwIfAborted()
    const stdout = child.collected.stdout?.readFrom(0)
    return outcome.exitCode === 0 && outcome.signal === null && stdout !== undefined && !stdout.lossy ? stdout.text : undefined
  } finally { child.terminate(); await child.waitForExit() }
}

/** Mux the picture of `video` with the first audio stream of `audio` into `output`; audio is copied, or encoded as AAC if copying fails. */
async function restoreSound(place: CommandPlace, ffmpeg: string, video: string, audio: string, output: string,
  signal: AbortSignal): Promise<boolean> {
  for (const codec of ['copy', 'aac']) {
    const done = await mediaCommand(place, [ffmpeg, '-nostdin', '-v', 'error', '-n', '-protocol_whitelist', 'file', '-i', video,
      '-protocol_whitelist', 'file', '-i', audio, '-map', '0:v:0', '-map', '1:a:0?', '-c:v', 'copy', '-c:a', codec, '-shortest', output], signal)
    if (done !== undefined) return true
    await removeTemporary(output)
  }
  return false
}

/** The fields of FFprobe's JSON report on a video's container duration and its first video stream's frame rates. */
const probeReport = z.object({ format: z.object({ duration: z.union([z.string(), z.number()]).optional() }).optional(),
  streams: z.array(z.object({ avg_frame_rate: z.string().optional(), r_frame_rate: z.string().optional() })).optional() })

/** Highest frame rate the gateway accepts in `source_fps`. */
const MAX_SOURCE_FPS = 1000

/** A number above 0 and at most `most`, rounded to 3 decimals; undefined when it is none, or rounds to 0. */
function threeDecimals(value: number | undefined, most: number): number | undefined {
  if (value === undefined || !Number.isFinite(value) || value <= 0 || value > most) return undefined
  const rounded = Math.round(value * 1000) / 1000
  return rounded > 0 ? rounded : undefined
}

/** A frame rate FFprobe writes as a fraction, such as 30000/1001; undefined for 0/0 or other text. */
function frameRate(text: string | undefined): number | undefined {
  const match = /^(\d+)\/(\d+)$/u.exec(text ?? '')
  return match === null || Number(match[2]) === 0 ? undefined : Number(match[1]) / Number(match[2])
}

/**
 * The source fields of an upscale or erase request from one FFprobe report: the container duration and, when asked for, the
 * first video stream's average frame rate, or its base frame rate when the average gives none (0/0).
 * @param report - FFprobe's JSON output.
 * @param fps - Whether `source_fps` is wanted.
 * @returns The values FFprobe gave, rounded to 3 decimals; a value it did not give is left out.
 */
function sourceFields(report: string, fps: boolean): { source_seconds?: number; source_fps?: number } {
  let parsed: z.infer<typeof probeReport>
  try { parsed = probeReport.parse(JSON.parse(report)) }
  catch (_error) { return {} } // A report that is not FFprobe's JSON measures nothing; the gateway measures the upload itself.
  const seconds = threeDecimals(parsed.format?.duration === undefined ? undefined : Number(parsed.format.duration), Infinity)
  const stream = parsed.streams?.[0]
  const rate = fps ? threeDecimals(frameRate(stream?.avg_frame_rate), MAX_SOURCE_FPS)
    ?? threeDecimals(frameRate(stream?.r_frame_rate), MAX_SOURCE_FPS) : undefined
  return { ...(seconds === undefined ? {} : { source_seconds: seconds }), ...(rate === undefined ? {} : { source_fps: rate }) }
}

/** A job image_generate saw finish while it waited, the result row it reports for that item, and that row's notes. */
interface Settled {
  readonly job: MuseGenerationJob
  readonly result: object
  readonly notes: readonly string[]
  /** What saving into image_generate's dir did: the files, or the failure of a save that wrote nothing. */
  readonly save?: { readonly saved: readonly MuseGenerationSavedFile[] }
    | { readonly save_failed: { readonly code: string; readonly reason?: string } } | undefined
}

const UNSAVED = 'Items in unsaved had not finished within the wait, so nothing of them is in dir yet: once generation_job get shows them done, save them with generation_job save, their job_ids and the same dir. Until then they are still being made, not saved.'
const SAVED_IN_CALL = 'With dir, a finished item\'s result.saved lists the files this call wrote, with paths relative to the working folder; present shows a saved file to the person. A file with a code was not saved (exists means a file is already there, gone means the stored result expired), and save_failed carries the code of a save that wrote nothing; generation_job save with the job_id and another or the same dir retries either. Items that had not finished are saved later with generation_job save.'

/** One item of a submitting call as run() reports it: accepted with a job ID, or failed with a code and its guidance. */
interface Submitted {
  readonly index: number
  readonly job_id?: MuseGenerationJobId | undefined
  readonly code?: string | undefined
  readonly guidance?: string | undefined
}

/**
 * What an unknown price means, in the agent's words, when any item has no quote: it is not free, the owner is asked as for a
 * large amount, and the finished job may still record no price.
 */
function unpricedNote(priced: ReadonlyArray<{ fen: number | null; cap_fen?: number | null }>,
  stage: 'quote' | 'submitted'): { price_note?: string } {
  const unpriced = priced.filter(item => item.fen === null), count = unpriced.length
  if (count === 0) return {}
  const which = count === priced.length ? '这一笔' : `其中 ${count} 条`
  const cap = sum(unpriced.map(item => item.cap_fen ?? null))
  if (cap !== null) {
    return { price_note: `${which}的价格要出完按实际用量算，不是免费；网关给了上限，最多 ${yuan(cap)}，`
      + (stage === 'quote' ? '确认金额和确认门槛都按这个上限算' : '提交前已按这个上限过了花钱规则') }
  }
  const ask = stage === 'quote' ? '需要本人确认才会提交' : '提交前已经请主人确认'
  return { price_note: `${which}的价格还没定（网关没有给出报价），不是免费：按大额处理，${ask}；完成后任务里的花费也可能仍写未定价` }
}

/** The sum of some amounts in fen, or null when any is unknown. */
const sum = (values: ReadonlyArray<number | null>): number | null =>
  values.includes(null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0)

/** Whether a job may still change: queued or running at the gateway. */
const openJob = (job: Pick<MuseGenerationJob, 'state'>): boolean => job.state === 'queued' || job.state === 'running'

/** The most some quoted items can be charged: each item's cap, or its price when it has none; null when any has neither. */
function mostOf(quotes: readonly MuseGenerationQuote[]): number | null {
  return sum(quotes.map(item => item.cap_fen ?? item.fen))
}

/**
 * The money card's sentence for one call: the source length the gateway quoted by when every item has one, the price, or
 * the most it can be charged while the price waits for the actual usage, and how the gateway works it out when every item
 * shares one basis.
 * @param label - What the call makes, such as 画质提升.
 * @param quotes - Each item's quote.
 * @param total - The call's price; null when any item has none.
 * @param most - The most the call can be charged; null when an unpriced item has no cap.
 * @returns For example 「画质提升（mediakit-upscale），共 1 条，按 12.48 秒计，报价 ¥0.26。计价：……」.
 */
function cardText(label: string, quotes: readonly MuseGenerationQuote[], total: number | null, most: number | null): string {
  const models = [...new Set(quotes.flatMap(item => item.model === undefined ? [] : [item.model]))]
  const [basis, ...otherBases] = new Set(quotes.map(item => item.basis))
  const seconds = quotes.flatMap(item => item.source_seconds === undefined ? [] : [item.source_seconds])
  const length = seconds.length === 0 || seconds.length !== quotes.length ? '' : `，按 ${seconds.join('、')} 秒计`
  const price = total !== null ? `报价 ${yuan(total)}` : most !== null ? `报价未定，最多 ${yuan(most)}` : '报价 未定价'
  return `${label}${models.length === 0 ? '' : `（${models.join('、')}）`}，共 ${quotes.length} 条${length}，${price}。`
    + (basis !== undefined && otherBases.length === 0 ? `计价：${basis}。` : '')
}

/**
 * One Chinese line counting a submitting call's items: accepted and their quote, refused, uncertain, and for images what
 * finished while the call waited, with its actual cost against the quote of the same items.
 */
function tally(of: number, accepted: readonly Submitted[], acceptedFen: number | null, refused: number, uncertain: number,
  priced: ReadonlyArray<{ fen: number | null }>, finished: ReadonlyMap<number, Settled> | undefined, waitMs: number): string {
  const parts = [`共 ${of} 条`]
  if (accepted.length > 0) parts.push(`受理 ${accepted.length} 条，报价 ${yuan(acceptedFen)}`)
  if (refused > 0) parts.push(`${refused} 条这次没受理，这次没扣钱`)
  if (uncertain > 0) parts.push(`${uncertain} 条不确定是否受理`)
  if (finished !== undefined && accepted.length > 0) {
    const made = [...finished.entries()].filter(([, settled]) => settled.job.state === 'done')
    if (made.length > 0) {
      const spent = sum(made.map(([, settled]) => settled.job.cost?.fen ?? null))
      const quoted = sum(made.map(([index]) => priced[index]?.fen ?? null))
      parts.push(`出完 ${made.length} 条，花费 ${spent === null ? '有未定价的' : yuan(spent)}（这几条报价 ${yuan(quoted)}）`)
    }
    if (finished.size > made.length) parts.push(`${finished.size - made.length} 条没出结果`)
    const open = accepted.length - finished.size
    if (open > 0) parts.push(waitMs === 0 ? `${open} 条还在出` : `${open} 条等了 ${Math.round(waitMs / 1000)} 秒还在出`)
  }
  return parts.join('；')
}

/**
 * The result of one submitting call: how many items the gateway accepted and their quote, which items were refused
 * before submission and which may have been accepted, each failure's guidance once, and what the agent can do next.
 */
function submission(outcomes: readonly Submitted[], priced: ReadonlyArray<{ fen: number | null }>, total: number | null,
  carded: boolean, finished: ReadonlyMap<number, Settled> | undefined, waitMs: number, images: boolean, dir?: string): object {
  const accepted = outcomes.filter(item => item.job_id !== undefined)
  // With dir, an accepted item that had not ended within the wait has nothing in dir yet.
  const unsaved = dir === undefined ? [] : accepted.flatMap(item => finished?.has(item.index - 1) === true ? [] : [item.index])
  const uncertain = outcomes.flatMap(item => item.code === 'uncertain' ? [item.index] : [])
  const refused = outcomes.flatMap(item => item.job_id === undefined && item.code !== 'uncertain' ? [item.index] : [])
  const acceptedFen = sum(accepted.map(item => priced[item.index - 1]?.fen ?? null))
  // Each distinct failure is explained once; the items keep their code, the gateway's sentence and any alternatives.
  const failures = new Map<string, string>()
  // A note on several finished items, such as one channel change, is given once in shared_notes with their item numbers.
  const noted = noteSharing(outcomes.map((_item, index) => finished?.get(index)?.notes ?? []))
  const jobs = outcomes.map(({ guidance, ...item }, index) => {
    if (item.code !== undefined && guidance !== undefined && !failures.has(item.code)) failures.set(item.code, guidance)
    const settled = finished?.get(index), notes = noted.own[index] ?? []
    return settled === undefined ? item
      : { ...item, result: { ...settled.result, ...settled.save, ...(notes.length === 0 ? {} : { notes }) } }
  })
  const state = accepted.length === outcomes.length ? 'submitted' : accepted.length > 0 ? 'partial'
    : uncertain.length === 0 ? 'failed' : refused.length === 0 ? 'uncertain' : 'partial'
  const saving = dir !== undefined || [...finished?.values() ?? []].some(settled => settled.save !== undefined)
  const guidance = [SUBMITTED[state],
    refused.length === 0 || failures.has('mediakit-shared-capacity') ? '' : REFUSED + (accepted.length === 0 ? '.' : REFUSED_WITH_ACCEPTED),
    uncertain.length === 0 ? '' : UNCERTAIN_ITEMS, accepted.length === 0 ? '' : FOLLOW, saving ? SAVED_IN_CALL : '',
    unsaved.length === 0 ? '' : UNSAVED,
    images && accepted.length > 0 ? IMAGE_CHECK : '']
  return { state, summary: tally(outcomes.length, accepted, acceptedFen, refused.length, uncertain.length, priced, finished, waitMs),
    ...(accepted.length === 0 && uncertain.length === 0 ? {} : unpricedNote(priced, 'submitted')),
    accepted: accepted.length, of: outcomes.length, fen: total, accepted_fen: acceptedFen, carded,
    ...(refused.length === 0 ? {} : { not_submitted: refused }), ...(uncertain.length === 0 ? {} : { uncertain }),
    ...(unsaved.length === 0 ? {} : { unsaved }), jobs, ...(noted.shared.length === 0 ? {} : { shared_notes: noted.shared }),
    ...(failures.size === 0 ? {} : { failures: Object.fromEntries(failures) }),
    guidance: guidance.filter(text => text !== '').join(' ') }
}

/** What a save did to a video's sound put back from `audio_from`. */
export type MuseGenerationSavedSound = 'restored' | 'source-has-no-audio' | 'failed'

/** A downloaded output after its last step: the file to publish and what happened to its sound. */
interface Finished {
  readonly published: string
  readonly audio?: MuseGenerationSavedSound | undefined
}

/**
 * Download a done job's outputs into `folder` as `<stem>.<ext>` (`<stem>-<n>.<ext>` for several outputs; `<n>.<ext>` without a
 * stem). Each output is written to a temporary file in the same folder and hard-linked to its name only when complete, so an
 * existing file is never replaced. An output that cannot be saved is reported with its code; a stop rejects.
 * @param client - Gateway transport that signs the output links.
 * @param options - Byte cap, deadline and concurrency of the downloads.
 * @param root - Real folder the returned paths are relative to; `folder` lies inside it.
 * @param folder - Real folder the files go into.
 * @param job - The done job.
 * @param stem - File name stem, or the output number when absent.
 * @param signal - Stops the downloads; an output a stop interrupts is reported as unavailable.
 * @param caller - The stop that rejects instead: the call this save belongs to.
 * @param finish - Last step on each downloaded file, such as putting sound back; the download is published as it is when absent.
 * @param current - Recheck access before downloading and publishing history. Absent on the original generation path.
 * @returns Each output's saved file or failure code, in output order.
 */
async function publishOutputs(client: Pick<MuseGenerationClient, 'media'>, options: HistorySaveOptions, root: string, folder: string,
  job: MuseGenerationJob, stem: string | undefined, signal: AbortSignal, caller: AbortSignal,
  finish: (downloaded: string, muxed: string) => Promise<Finished> = downloaded => Promise.resolve({ published: downloaded }),
  current?: () => Promise<void>,
): Promise<SavedFile[]> {
  const links = await client.media(job.outputs.map(output => output.ref), signal)
  return await pool(job.outputs, options.concurrency, async (output, index): Promise<SavedFile> => {
    const signed = links[index]
    try {
      if (signed === undefined) throw new SaveError('unavailable')
      if (!('url' in signed)) throw new SaveError(SIGNING_REFUSALS[signed.code] ?? 'unavailable')
      if (current !== undefined) {
        if (signed.kind !== output.type) throw new SaveError('unavailable')
        await current()
      }
      const own = stem === undefined ? `${index + 1}` : job.outputs.length === 1 ? stem : `${stem}-${index + 1}`
      const name = `${own}${extensionFor(signed.mime, output.type)}`
      const final = join(folder, name)
      if (await lstat(final).then(() => true, (_error: unknown) => false)) throw new SaveError('exists')
      const nonce = randomUUID(), downloaded = join(folder, `.${name}.${nonce}.part`), muxed = join(folder, `.${nonce}.${name}`)
      try {
        let bytes = await download(signed, downloaded, options, signal)
        const done = await finish(downloaded, muxed)
        if (done.published !== downloaded) bytes = (await stat(done.published)).size
        if (current !== undefined) {
          await current()
          signal.throwIfAborted()
        }
        try { await hardLink(done.published, final) }
        catch (error) { throw new SaveError(errorCode(error) === 'EEXIST' ? 'exists' : 'write-failed') }
        return { index: index + 1, ref: output.ref, path: relative(root, final), bytes,
          ...(done.audio === undefined ? {} : { audio: done.audio }) }
      } finally { await Promise.all([removeTemporary(downloaded), removeTemporary(muxed)]) }
    } catch (error) {
      caller.throwIfAborted()
      return { index: index + 1, ref: output.ref, code: error instanceof SaveError ? error.code : 'unavailable' }
    }
  })
}

/**
 * Recover the original output bytes of a verified historical job under the current Session's file policy.
 * @param ctx - Host with the Session file policy. An absent policy does not grant file access.
 * @param exec - Requesting Session and its cancellation signal.
 * @param client - Login-bound media reader.
 * @param options - Output directory and limits.
 * @param job - The exact job just read with this login.
 * @param dir - Optional directory beneath the workspace, otherwise the configured directory.
 * @param current - Recheck the login before publishing each complete file.
 * @returns Per-output results. No existing file is replaced.
 */
export async function saveHistoryJob(ctx: Context, exec: ToolRunContext, client: Pick<MuseGenerationClient, 'media'>,
  options: HistorySaveOptions, job: MuseGenerationJob, dir: string | undefined,
  current: () => Promise<void>): Promise<MuseGenerationSaved> {
  const session = exec.agent?.session, cwd = session?.header.cwd
  const policy = ctx.get('sandboxPolicy')
  if (session === undefined || !cwd || policy === undefined || policy.resolve({ session }).mode === 'read-only') {
    throw new MuseGenerationError('forbidden')
  }
  if (!token.test(job.job_id) || job.state !== 'done' || job.outputs.length === 0) throw new MuseGenerationError('not-ready')
  const target = resolve(cwd, dir ?? options.directory)
  if (!within(cwd, target)) throw new MuseGenerationError('invalid-input')
  const root = await realpath(cwd)
  await current()
  const folder = await saveFolder(root, [...relative(cwd, target).split(sep).filter(Boolean), job.job_id.replaceAll(':', '_')])
  const files = await publishOutputs(client, options, root, folder, job, undefined, exec.signal, exec.signal, undefined, current)
  const saved = files.filter(file => 'path' in file).length
  return { state: saved === 0 ? 'failed' : saved === files.length ? 'saved' : 'partial', job_id: job.job_id, files }
}

/** Saved file of one output: its path relative to the working directory, its size and what happened to its sound. */
export interface MuseGenerationSavedOutput {
  readonly index: number
  readonly ref: MuseGenerationRef
  readonly path: string
  readonly bytes: number
  readonly audio?: MuseGenerationSavedSound | undefined
}

/** One output that was not saved, with the code it failed with. */
export interface MuseGenerationUnsavedOutput {
  readonly index: number
  readonly ref: MuseGenerationRef
  readonly code: SaveCode
}

/** What became of one output of a saved job. */
export type MuseGenerationSavedFile = MuseGenerationSavedOutput | MuseGenerationUnsavedOutput
type SavedFile = MuseGenerationSavedFile

/** One save: a done job, the folder in the working directory, and optionally the folders and file stem it is saved under. */
export interface MuseGenerationSaveRequest {
  readonly job_id: string
  /** Folder in the working directory; the configured default when absent. */
  readonly dir?: string | undefined
  /** Video in the working directory whose sound goes into the job's single saved video. */
  readonly audio_from?: string | undefined
  /** Folder names below `dir` in place of `<job_id>`, one path segment each. */
  readonly folder?: readonly string[] | undefined
  /** File name stem in place of the output number; several outputs get `-<n>` appended. */
  readonly stem?: string | undefined
}

/** What one save wrote: each output's path relative to the working directory, or the code it failed with. */
export interface MuseGenerationSaved {
  readonly state: 'saved' | 'partial' | 'failed'
  readonly job_id: MuseGenerationJobId
  readonly files: readonly MuseGenerationSavedFile[]
}

/** Saves a done job into the calling conversation's working directory; it throws when the job, folder or file policy refuses. */
export type MuseGenerationSaver = (exec: ToolRunContext, request: MuseGenerationSaveRequest) => Promise<MuseGenerationSaved>

/** One image prompt: its references (result refs or working-folder files), aspect ratio, count, model and what it is for. */
export interface MuseImageItem {
  readonly prompt: string
  /** This item's model; absent, the request's model, then the default family's first model that takes the item. */
  readonly model?: string | undefined
  readonly refs?: readonly string[] | undefined
  readonly files?: readonly string[] | undefined
  readonly ratio?: MuseGenerationRatio | undefined
  /** Size class; the gateway makes 1K when an item names none. */
  readonly resolution?: MuseImageResolution | undefined
  readonly count?: number | undefined
  readonly purpose?: 'asset' | 'shot' | 'poster' | 'other' | undefined
  readonly episode?: number | undefined
  readonly based_on?: string | undefined
  /** Whether the person asked for readable words in this image; the prompt then asks only for no real brands or logos. */
  readonly allow_text?: boolean | undefined
}

/** One submitted image item: its request key and quote, and the job it became or the code it failed with. */
export interface MuseImageSubmittedItem {
  readonly index: number
  readonly request_id: MuseGenerationRequestId
  readonly fen: number | null
  readonly job_id?: MuseGenerationJobId | undefined
  readonly code?: string | undefined
  readonly reason?: string | undefined
}

/** What one image submission did: the spending rule's refusal, or each item's outcome with the model-facing result. */
export type MuseImageSubmission =
  | { readonly state: 'not-confirmed'; readonly reason: string }
  | { readonly state: 'submitted'; readonly items: readonly MuseImageSubmittedItem[]; readonly result: JsonValue }

/** The prompts of one image request, with the model and the drama title recorded with the jobs. */
export interface MuseImageRequest {
  readonly model?: string | undefined
  readonly project?: string | undefined
  readonly items: readonly MuseImageItem[]
}

/** One item of an approved batch as it is sent outside any tool call. */
export interface MuseImageSend {
  readonly request_id: string
  readonly project?: string | undefined
  /** Whether the owner answered a money card for the batch. */
  readonly carded: boolean
  /** The conversation that asked for the batch, which the charge is recorded with. */
  readonly sessionId?: string | undefined
}

/** Image generation as `image_generate` does it, for another tool of this Host that keeps its own record of the images. */
export interface MuseImageGeneration {
  /** Quote each item, in order; null where the gateway gives no price. Nothing is submitted or charged. */
  quote(exec: ToolRunContext, request: MuseImageRequest): Promise<Array<number | null>>
  /**
   * Quote, ask the owner's spending rule once for the whole request, then submit each item under `request_id`-n; it does not
   * wait. With `approved`, the rule was already asked through {@link approve} and is not asked again.
   */
  submit(exec: ToolRunContext,
    request: MuseImageRequest & {
      readonly label: string
      readonly request_id: string
      readonly approved?: { readonly carded: boolean } | undefined
    }): Promise<MuseImageSubmission>
  /** Ask the owner's spending rule about a whole batch, for the most it can cost in fen, before any of it is submitted. */
  approve(exec: ToolRunContext, reason: string, fen: number | null): Promise<{ readonly carded: boolean } | { readonly refused: string }>
  /**
   * Submit one item of a batch the spending rule already approved, with its reference files read from below `root`.
   * @throws MuseGenerationError as a submission does, when the gateway refuses it.
   */
  send(root: string, item: MuseImageItem, request: MuseImageSend,
    signal: AbortSignal): Promise<{ readonly job_id: MuseGenerationJobId; readonly fen: number | null }>
  /** Read one job. */
  job(id: MuseGenerationJobId, signal: AbortSignal): Promise<MuseGenerationJob>
  /**
   * Save a done job's outputs into the folders `segments` below the real folder `root`, named after `stem`; paths in the answer are
   * relative to `root`. It runs under the unload guard of these tools, outside any tool call.
   */
  saveInto(root: string, segments: readonly string[], job: MuseGenerationJob, stem: string,
    signal: AbortSignal): Promise<MuseGenerationSavedFile[]>
  /** Most items one submission may carry. */
  readonly maxItems: number
}

/** What the generation tools give the other tools of this Host. */
export interface MuseGenerationTools {
  readonly save: MuseGenerationSaver
  readonly images: MuseImageGeneration
}

/** Where video is made while this Host's own video tools are off, in the agent's words. */
const VIDEO_ELSEWHERE = '这里不出视频；出视频用剧变连接器的视频工具（jubian_video 等，用用户自己的剧变账号），工具报未连接时请用户到 设置 → 连接 → 连接器 → 剧变 里连接'

const SAVED = 'Paths are relative to the working folder; present shows a saved file to the person. A file with a code was not saved: gone means the stored result expired, exists means a file is already there (save to another dir), and other codes can be retried. A job with a code was not saved at all: not-ready means it has not finished. audio source-has-no-audio or failed means that saved video is silent.'

/** A short job row keeps the lifecycle state, recorded progress, model, labels, result refs, cost and error. */
function compactJob(job: MuseGenerationJob) {
  const prompt = job.prompt === undefined ? '' : Array.from(job.prompt).slice(0, 40).join('')
  const present = <T>(value: T | null | undefined): value is T => value !== null && value !== undefined
  return { job_id: job.job_id, kind: job.kind, state: job.state, ...(present(job.model) ? { model: job.model } : {}),
    ...(job.request_id === undefined ? {} : { request_id: job.request_id }),
    ...(job.progress === undefined ? {} : { progress: job.progress }),
    ...(job.submission === undefined ? {} : { submission: job.submission }),
    ...(job.provider_observation === undefined ? {} : { provider_observation: job.provider_observation }),
    ...(job.media_queue === undefined ? {} : { media_queue: job.media_queue }),
    ...(present(job.project) ? { project: job.project } : {}), ...(present(job.episode) ? { episode: job.episode } : {}),
    ...(job.clip_target === undefined ? {} : { clip_target: job.clip_target }),
    ...(job.input_snapshot === undefined ? {} : { input_snapshot: job.input_snapshot }),
    ...(prompt === '' ? {} : { prompt }), ...(job.outputs.length === 0 ? {} : { refs: job.outputs.map(output => output.ref) }),
    ...(job.cost === undefined ? {} : { cost_fen: job.cost.fen, ...(job.cost.state === 'exact' ? {} : { cost_state: job.cost.state }) }),
    ...(job.error === undefined ? {} : { error: { kind: job.error.kind, text: job.error.text,
      ...(job.error.diagnostic === undefined ? {} : { diagnostic: job.error.diagnostic }) } }),
    ...(present(job.finished_at) ? { finished_at: job.finished_at } : {}) }
}

/**
 * Remove older hints that suggest switching channels.
 * @param job - Authorized job.
 * @returns Existing receipt with no implicit retry hint.
 */
export function shownJob(job: MuseGenerationJob): MuseGenerationJob {
  if (job.error === undefined) return job
  const { hint: _hint, ...error } = job.error
  return { ...job, error }
}

/** One Chinese line counting jobs by state; a job that could not be read counts apart. */
function jobTally(rows: ReadonlyArray<{ readonly state?: string; readonly code?: string }>): string {
  const groups: ReadonlyArray<readonly [string, (row: { readonly state?: string; readonly code?: string }) => boolean]> = [
    ['完成', row => row.state === 'done'], ['还在出', row => row.state === 'queued' || row.state === 'running'],
    ['失败', row => row.state === 'failed' || row.state === 'canceled'], ['不确定', row => row.state === 'uncertain'],
    ['读不到', row => row.code !== undefined]]
  const counts = groups.map(([label, test]) => `${label} ${rows.filter(test).length}`).filter(part => !part.endsWith(' 0'))
  return `${rows.length} 个任务：${counts.join('，')}`
}

/**
 * Notes that two or more rows share, given once with their 1-based row numbers, and each row's own remaining notes.
 * @param notes - Each row's notes, in row order.
 */
function noteSharing(notes: ReadonlyArray<readonly string[]>): { shared: Array<{ note: string; rows: number[] }>; own: string[][] } {
  const where = new Map<string, number[]>()
  notes.forEach((list, index) => { for (const note of new Set(list)) where.set(note, [...(where.get(note) ?? []), index + 1]) })
  const shared = [...where].filter(([, at]) => at.length > 1).map(([note, rows]) => ({ note, rows }))
  const common = new Set(shared.map(entry => entry.note))
  return { shared, own: notes.map(list => list.filter(note => !common.has(note))) }
}

/** Rows with their own notes attached, and the shared notes once. */
function withNotes(rows: readonly object[], notes: ReadonlyArray<readonly string[]>) {
  const { shared, own } = noteSharing(notes)
  const items = rows.map((row, index) => { const mine = own[index] ?? []; return mine.length === 0 ? row : { ...row, notes: mine } })
  return { items, ...(shared.length === 0 ? {} : { shared_notes: shared }) }
}

/**
 * Register the image, upscale and subtitle-erase tools and the job query with its save action on the current scope, and
 * name every paid generation tool, video batches included, to the money card.
 * @param ctx - Tool scope; `museSpend`, `approval`, `subprocess`, `sandboxPolicy` and `sandbox` are read when a call needs them.
 * @param client - Current-login gateway transport.
 * @param uploads - The Host's working-folder uploads, shared with video batches.
 * @param options - Item, concurrency, download and media-command limits and the default save folder.
 * @returns The save the video tools use for whole batches, guarded like the tools' own saves.
 */
export function mountMuseGenerationTools(ctx: Context,
  client: Pick<MuseGenerationClient, 'quote' | 'submit' | 'job' | 'list' | 'media' | 'models' | 'quota' | 'mediaCapacity'>, uploads: MuseGenerationUploads,
  options: MuseGenerationToolOptions): MuseGenerationTools {
  // Unload aborts active saves and waits until their downloads and child processes have settled.
  const stop = new AbortController()
  const saving = new Set<Promise<undefined>>()
  ctx.effect(() => async () => { stop.abort(); await Promise.allSettled([...saving]) }, 'muse-account: settle generation saves')

  /** Apply the owner's spending rule. Without it, require explicit one-time payment approval for this call. */
  async function spend(exec: ToolRunContext, reason: string, fen: number | null): Promise<{ carded: boolean } | { refused: string }> {
    const gate = ctx.get('museSpend') as SpendGate | undefined
    if (gate !== undefined) {
      const answer = await gate.confirm({ exec, kind: 'spend', tool: exec.name, reason, fen: fen ?? undefined, nothing: '没有提交' })
      return answer.go ? { carded: answer.asked === true } : { refused: answer.reason }
    }
    const approval = ctx.get('approval')
    const allowed = approval !== undefined && exec.agent !== undefined && await approval.requestMoney({
      agent: exec.agent, callId: exec.callId, toolName: exec.name, reason, signal: exec.signal }) === 'allowed-once'
    return allowed ? { carded: true } : { refused: '这次生成没有得到确认，没有提交。' }
  }

  /** This month's quota, or nothing when the gateway cannot say. */
  async function readQuota(signal: AbortSignal): Promise<MuseGenerationQuota | undefined> {
    try { return await client.quota(signal) }
    catch (_error) {
      // The quota only adds a line; prices and models stay useful without it, and a submission still meets the gateway's own check.
      signal.throwIfAborted()
      return undefined
    }
  }

  /** What is left of this month's quota, and after a price, when the gateway stops at the quota now. */
  function quotaAfter(quota: MuseGenerationQuota | undefined, fen: number | null): object {
    if (quota === undefined || quota.left_fen === null || quota.enforced !== true || quota.stale) return {}
    const after = fen === null ? null : quota.left_fen - fen
    return { quota: { left_fen: quota.left_fen, after_fen: after,
      ...(after !== null && after < 0 ? { note: `报价超过本月剩余额度（约 ¥${(quota.left_fen / 100).toFixed(2)}），提交会被拒` } : {}) } }
  }

  /**
   * Whether submitting at this price would ask the owner now, as the spending rule sees it; nothing when it cannot say. The
   * reason starts with 「如果提交：」 because the spending rule words it as if the call were being submitted.
   */
  function cardPreview(exec: ToolRunContext, fen: number | null): { will_ask_card?: boolean; card_reason?: string } {
    const gate = ctx.get('museSpend') as SpendGate | undefined
    if (gate === undefined) return { will_ask_card: true, card_reason: '如果提交：这里没有主人的花钱规则，每次付费都要确认。' }
    if (gate.preview === undefined) return {}
    const preview = gate.preview({ exec, fen: fen ?? undefined })
    return { will_ask_card: preview.card, card_reason: `如果提交：${preview.why}` }
  }

  /** Upload the local files of each item into its request body; uploads cost nothing and let the gateway price by the real input. */
  async function bodiesOf<K extends MuseGenerationKind>(exec: ToolRunContext,
    planned: readonly Planned<K>[]): Promise<MuseGenerationRequests[K][]> {
    return await pool(planned, options.concurrency, async (item) => {
      let body = item.body
      for (const file of item.files) {
        const ref = await uploads.upload(exec.agent?.session.header.cwd, file.path, file.kind, exec.signal)
        body = file.field === 'refs'
          ? { ...body, refs: [...((body as { refs?: readonly MuseGenerationRef[] }).refs ?? []), ref] }
          : { ...body, [file.field]: ref }
      }
      return body
    })
  }

  /**
   * Attach the image channels a body could use to its `invalid-input` quote refusal, read from the gateway's model list.
   * @param refusal - What the quote threw.
   * @param model - The body's model; the logical model stands for its available chain.
   * @param family - Reads the image models once per call; undefined when the list cannot be read.
   * @returns An {@link ImageChoicesError}, or the refusal unchanged when it is another failure or no channel is listed.
   */
  async function withImageChannels(refusal: unknown, model: string | undefined,
    family: () => Promise<MuseGenerationModelFamily | undefined>): Promise<unknown> {
    if (!(refusal instanceof MuseGenerationError) || refusal.code !== 'invalid-input') return refusal
    const image = await family()
    if (image === undefined) return refusal
    const logical = image.logical
    const ids = logical !== undefined && model === logical.id ? logical.chain : [model]
    const channels = ids.flatMap((id) => {
      const entry = image.models.find(item => item.id === id)
      return entry === undefined || entry.unavailable !== undefined || entry.ratios === undefined || entry.counts === undefined ? []
        : [{ model: entry.id, ratios: entry.ratios, counts: entry.counts, ...(entry.specs === undefined ? {} : { specs: entry.specs }) }]
    })
    return channels.length === 0 ? refusal : new ImageChoicesError(refusal, channels)
  }

  /** Quote each body; nothing is submitted or charged. */
  async function priceAll<K extends MuseGenerationKind>(exec: ToolRunContext, operation: K, bodies: readonly MuseGenerationRequests[K][]) {
    let listed: Promise<MuseGenerationModelFamily | undefined> | undefined
    // A failed model read leaves the quote refusal as the gateway gave it.
    const family = async () => await (listed ??= client.models(exec.signal).then(all => all.image, () => undefined))
    const quotes: MuseGenerationQuote[] = await pool(bodies, options.concurrency, async (body) => {
      try { return await client.quote(operation, body, exec.signal) }
      catch (error) { throw operation === 'image' ? await withImageChannels(error, body.model, family) : error }
    })
    const total = quotes.some(item => item.fen === null) ? null : quotes.reduce((sum, item) => sum + (item.fen ?? 0), 0)
    const priced = quotes.map((item, index) => ({ index: index + 1, fen: item.fen, ...(item.yuan == null ? {} : { yuan: item.yuan }),
      ...(item.cap_fen === undefined ? {} : { cap_fen: item.cap_fen }),
      ...(item.source_seconds === undefined ? {} : { source_seconds: item.source_seconds }),
      basis: item.basis, ...(item.model === undefined ? {} : { model: item.model }) }))
    return { quotes, total, most: mostOf(quotes), priced }
  }

  /**
   * Upload, quote, confirm once for the whole call, then submit each item under its own key.
   * @returns The spending rule's refusal, or each item's outcome with the quotes and whether the owner answered a card.
   */
  async function submitPlanned<K extends MuseGenerationKind>(exec: ToolRunContext, operation: K, label: string,
    requestId: string | undefined, planned: readonly Planned<K>[],
    { approved, waitForMuse }: { approved?: { readonly carded: boolean } | undefined; waitForMuse?: boolean } = {}) {
    if (planned.length === 0 || planned.length > options.maxItems) throw new MuseGenerationError('invalid-input', `一次最多 ${options.maxItems} 条。`)
    const base = requestKey(requestId)
    const bodies = await bodiesOf(exec, planned)
    const { quotes, total, most, priced } = await priceAll(exec, operation, bodies)
    const decision = approved ?? await spend(exec, cardText(label, quotes, total, most), total ?? most)
    if ('refused' in decision) return { refused: decision.refused }
    exec.signal.throwIfAborted()
    // Read live: a stop can come during any await below.
    const stopped = (): boolean => exec.signal.aborted
    const outcomes = await pool(bodies, options.concurrency, async (body, index) => {
      const key = brandString<MuseGenerationRequestId>(planned.length === 1 ? base : `${base}-${index + 1}`)
      // After a stop nothing more is sent; an item whose request was under way may have been accepted.
      if (stopped()) return { index: index + 1, request_id: key, ...generationFailure(new MuseGenerationError('unavailable', '停止后没有提交')) }
      try {
        const offerJubian = !waitForMuse && (operation === 'erase' || operation === 'upscale')
        const receipt: MuseGenerationReceipt = await client.submit(operation, key, body, decision.carded, exec.signal,
          { sessionId: exec.agent?.id, bot: callBotOf(ctx, exec.agent?.id), ...(offerJubian ? { offerJubian } : {}) })
        const { index: _index, ...quoted } = priced[index] ?? { index }
        return { index: index + 1, ...receipt, quoted }
      } catch (error) {
        return { index: index + 1, request_id: key, ...generationFailure(stopped() ? new MuseGenerationError('uncertain') : error) }
      }
    })
    return { outcomes, priced, total, carded: decision.carded }
  }

  /**
   * Upload local files, quote, confirm once for the whole call, then submit each item under its own key; images are waited for,
   * and with `dir` each one done within the wait is saved there. `modelRule`, given when the call named no model, says in the
   * quote and the submission result how each item's model was chosen.
   */
  async function run<K extends MuseGenerationKind>(exec: ToolRunContext, operation: K, label: string, requestId: string | undefined,
    planned: readonly Planned<K>[], quoteOnly: boolean,
    { dir, modelRule, waitForMuse = false }: {
      dir?: string | undefined
      modelRule?: string | undefined
      waitForMuse?: boolean
    }): Promise<JsonValue> {
    const rule = modelRule === undefined ? {} : { model_rule: modelRule }
    if (quoteOnly) {
      if (planned.length === 0 || planned.length > options.maxItems) throw new MuseGenerationError('invalid-input', `一次最多 ${options.maxItems} 条。`)
      const { total, most, priced } = await priceAll(exec, operation, await bodiesOf(exec, planned))
      return generationResult({ state: 'quote', submitted: false, fen: total, yuan: total === null ? null : (total / 100).toFixed(2),
        ...(total === null && most !== null ? { cap_fen: most } : {}), items: priced, ...rule,
        ...unpricedNote(priced, 'quote'), ...cardPreview(exec, total ?? most), ...quotaAfter(await readQuota(exec.signal), total) })
    }
    const submitted = await submitPlanned(exec, operation, label, requestId, planned, { waitForMuse })
    if ('refused' in submitted) return generationResult({ state: 'not-confirmed', reason: submitted.refused, guidance: NOT_CONFIRMED })
    const { outcomes, priced, total, carded } = submitted
    const stopped = (): boolean => exec.signal.aborted
    let finished: Map<number, Settled> | undefined
    if (operation === 'image' && !stopped()) {
      try { finished = await settle(exec, outcomes, priced) }
      catch (error) { if (!stopped()) throw error }
    }
    if (finished !== undefined && dir !== undefined && !stopped()) finished = await saveFinished(exec, finished, dir)
    const result = { ...submission(outcomes, priced, total, carded, finished, options.imageWaitMs, operation === 'image', dir), ...rule }
    // A stop must not lose the receipts of items the gateway accepted and charged; the tool pipeline records a coded error.
    if (stopped()) throw new GenerationStopped(result)
    return generationResult(result)
  }

  /**
   * Wait up to `imageWaitMs` for submitted image jobs to finish, reading each with the gateway; a job still queued or running
   * at the deadline is left for generation_job get. A failed read is tried again at the next interval.
   * @returns Finished results by item index: state, the model that made it, outputs, cost and notes.
   */
  async function settle(exec: ToolRunContext, outcomes: ReadonlyArray<{ readonly index: number; readonly job_id?: MuseGenerationJobId }>,
    priced: ReadonlyArray<{ readonly fen: number | null }>): Promise<Map<number, Settled>> {
    const finished = new Map<number, Settled>()
    const open = new Map(outcomes.flatMap((item, index) => item.job_id === undefined ? [] : [[index, item.job_id] as const]))
    const deadline = Date.now() + options.imageWaitMs
    while (open.size > 0 && Date.now() < deadline) {
      await sleep(options.pollMs, undefined, { signal: exec.signal })
      for (const [index, id] of [...open]) {
        let job: MuseGenerationJob
        try { job = await client.job(id, exec.signal) }
        catch (_error) { exec.signal.throwIfAborted(); continue }
        if (job.state === 'queued' || job.state === 'running') continue
        open.delete(index)
        const notes = jobNotes(job, options.imageFamily, priced[index]?.fen), shown = shownJob(job)
        finished.set(index, { job, notes, result: { state: job.state,
          ...(job.model === undefined || job.model === null ? {} : { model: job.model }), outputs: job.outputs,
          ...(job.cost === undefined ? {} : { cost: job.cost }), ...(shown.error === undefined ? {} : { error: shown.error }) } })
      }
    }
    return finished
  }

  /**
   * Download a done job's outputs into `<dir>/<job_id>/<n>.<ext>` inside the working directory, or into `<dir>/<folder…>/<stem>.<ext>`
   * (`<stem>-<n>.<ext>` for several outputs) when the caller names them. Each output is written to a temporary file in the same
   * folder and hard-linked to its name only when complete, so an existing file is never replaced.
   */
  async function saveJob(exec: ToolRunContext, args: MuseGenerationSaveRequest): Promise<MuseGenerationSaved> {
    if (!token.test(args.job_id)) throw new MuseGenerationError('invalid-input', 'save 需要 job_id。')
    const segment = (name: string) => name !== '' && name !== '.' && name !== '..' && !/[\\/\0]/u.test(name)
    if (!(args.folder ?? []).every(segment) || (args.stem !== undefined && !segment(args.stem))) {
      throw new MuseGenerationError('invalid-input', '保存的文件夹名和文件名不能含路径。')
    }
    const agent = exec.agent, cwd = agent?.session.header.cwd
    if (agent === undefined || cwd === undefined) throw new MuseGenerationError('invalid-input', '需要在一个有工作目录的对话里保存文件。')
    const target = resolve(cwd, args.dir ?? options.directory)
    if (!within(cwd, target)) throw new MuseGenerationError('invalid-input', '只能保存到当前工作目录里。')
    const source = args.audio_from === undefined ? undefined : workspacePath(cwd, args.audio_from, '只能使用当前工作目录里的文件。')
    const subprocess = ctx.get('subprocess'), sandboxPolicy = ctx.get('sandboxPolicy')
    if (subprocess === undefined || sandboxPolicy === undefined) throw new SaveError('unavailable')
    const services: CommandServices = { subprocess, sandbox: ctx.get('sandbox') }
    // The Host writes these files itself, so the Session's file policy is checked here; FFmpeg runs confined by it.
    const policy = sandboxPolicy.resolve({ session: agent.session })
    if (policy.mode === 'read-only') throw new SaveError('read-only')
    if (source !== undefined && policy.mode !== 'danger-full-access' && services.sandbox === undefined) {
      throw new SaveError('sandbox-unavailable')
    }
    const root = await realpath(cwd).catch((_error: unknown) => { throw new MuseGenerationError('invalid-input', '工作目录不存在。') })
    let audio: string | undefined
    if (source !== undefined) {
      const real = await realpath(source).catch((_error: unknown) => undefined)
      if (real === undefined || !within(root, real) || !(await stat(real)).isFile()) {
        throw new MuseGenerationError('invalid-input', `找不到工作目录里的文件 ${basename(source)}。`)
      }
      audio = real
    }
    const signal = AbortSignal.any([exec.signal, stop.signal])
    const job = await client.job(brandString<MuseGenerationJobId>(args.job_id), signal)
    if (job.state !== 'done') throw new MuseGenerationError('not-ready', `任务状态是 ${job.state}。`)
    if (audio !== undefined && (job.outputs.length !== 1 || job.outputs[0]?.type !== 'video')) {
      throw new MuseGenerationError('invalid-input', 'audio_from 只能用于只有一个视频结果的任务。')
    }
    const place: CommandPlace = { services, policy, cwd: root, options }
    let sound: { ffmpeg: string; audio: string } | 'source-has-no-audio' | undefined
    if (audio !== undefined) {
      const ffprobe = await subprocess.resolveExecutable(options.ffprobePath, undefined, signal)
      const streams = await mediaCommand(place, [ffprobe, '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a',
        '-show_entries', 'stream=index', '-of', 'csv=p=0', audio], signal)
      if (streams === undefined) throw new MuseGenerationError('invalid-input', `${basename(audio)} 不是能读取的视频。`)
      sound = streams.trim() === '' ? 'source-has-no-audio'
        : { ffmpeg: await subprocess.resolveExecutable(options.ffmpegPath, undefined, signal), audio }
    }
    // Windows file names cannot hold ':', which a job ID may contain.
    const segments = relative(cwd, target).split(sep).filter(segment => segment !== '')
    const folder = await saveFolder(root, [...segments, ...(args.folder ?? [args.job_id.replaceAll(':', '_')])])
    const finish = typeof sound === 'object'
      ? async (downloaded: string, muxed: string): Promise<Finished> => {
        const restored = await restoreSound(place, sound.ffmpeg, downloaded, sound.audio, muxed, signal)
        return restored ? { published: muxed, audio: 'restored' } : { published: downloaded, audio: 'failed' }
      }
      : (downloaded: string): Promise<Finished> => Promise.resolve({ published: downloaded,
        ...(sound === 'source-has-no-audio' ? { audio: sound } : {}) })
    const files = await publishOutputs(client, options, root, folder, job, args.stem, signal, exec.signal, finish)
    const saved = files.filter(file => 'path' in file).length
    return { state: saved === 0 ? 'failed' : saved === files.length ? 'saved' : 'partial', job_id: job.job_id, files }
  }

  /**
   * Save each done job image_generate saw finish into `dir`, as generation_job save does. A save that fails is reported on its
   * item and leaves the generation as it is; after a stop the items are returned without what their saves did.
   * @returns The finished results, each done one with what its save did.
   */
  async function saveFinished(exec: ToolRunContext, finished: ReadonlyMap<number, Settled>, dir: string): Promise<Map<number, Settled>> {
    const saved = await pool([...finished], options.concurrency, async ([index, settled]): Promise<[number, Settled]> => {
      if (settled.job.state !== 'done') return [index, settled]
      try { return [index, { ...settled, save: { saved: (await guarded(saveJob(exec, { job_id: settled.job.job_id, dir }))).files } }] }
      catch (error) {
        if (exec.signal.aborted) return [index, settled]
        const { code, reason } = generationFailure(error)
        return [index, { ...settled, save: { save_failed: { code, ...(reason === undefined ? {} : { reason }) } } }]
      }
    })
    return new Map(saved)
  }

  /** Run one save under the unload guard, which aborts it and waits for it to settle. */
  async function guarded<T>(operation: Promise<T>): Promise<T> {
    const settled = operation.then(() => undefined, () => undefined)
    saving.add(settled)
    try { return await operation } finally { saving.delete(settled) }
  }

  /** Save several done jobs one after another; a job that cannot be saved is reported with its code and does not stop the rest. */
  async function saveJobs(exec: ToolRunContext, ids: readonly string[], dir: string | undefined): Promise<JsonValue> {
    const jobs: Array<MuseGenerationSaved | { job_id: string; state: 'failed'; code: string; reason?: string }> = []
    for (const id of ids) {
      try { jobs.push(await saveJob(exec, { job_id: id, ...(dir === undefined ? {} : { dir }) })) }
      catch (error) {
        exec.signal.throwIfAborted()
        const { code, reason } = generationFailure(error)
        jobs.push({ job_id: id, state: 'failed', code, ...(reason === undefined ? {} : { reason }) })
      }
    }
    const files = jobs.flatMap(job => 'files' in job ? job.files : [])
    const written = files.filter(file => 'path' in file).length
    const whole = jobs.filter(job => job.state === 'saved').length
    return generationResult({ state: whole === jobs.length ? 'saved' : written === 0 ? 'failed' : 'partial',
      summary: `${jobs.length} 个任务：${whole} 个全部存好，共 ${written} 个文件${whole === jobs.length ? '' : `；${jobs.length - whole} 个没存全`}`,
      jobs, guidance: SAVED })
  }

  const project = { type: 'string', description: 'Drama title recorded with the job, written the same way every time for one drama; people on the same project see each other\'s results by it. Omission records no project.' } as const
  const requestId = { type: 'string', description: 'Stable submission key of 1–60 letters, digits, - or _. Required unless quote is true. Reuse it with identical arguments after an uncertain result; batch items get -1, -2 … appended.' } as const
  const quote = { type: 'boolean', description: 'Return the price only; nothing is submitted or charged. Named files are still uploaded so the price can use them. The result also says whether submitting would require confirmation, and what this month\'s quota would have left.' } as const
  const model = { type: 'string', description: 'Exact model ID. generation_job models lists the models with prices and status. Omission uses the default for this operation.' } as const
  const ratio = { type: 'string', enum: [...GENERATION_RATIOS], description: 'Aspect ratio; a model may support only some ratios.' } as const
  const outputSpec = { schema: { type: 'json' }, render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value) }] } as const
  // The two video jobs name their source and tag the job the same way.
  const videoSource = {
    source: { type: 'string', description: 'Result ref of the video.' },
    file: { type: 'string', description: 'Video file in the working folder.' },
    wait_for_muse: { type: 'boolean', description: 'Queue in Muse even when its shared MediaKit slots are full.' },
  } as const
  const videoJobTags = {
    purpose: { type: 'string', enum: ['asset', 'shot', 'poster', 'other'], description: 'What the video is for, recorded with the job.' },
    episode: { type: 'integer', description: 'Episode number 1–10000, recorded with the job.' },
  } as const

  /**
   * The purpose, episode and project a job is recorded with, as its request carries them.
   * @param args - the tool arguments naming them.
   * @returns the fields that are present.
   */
  function jobTags(args: {
    readonly purpose?: 'asset' | 'shot' | 'poster' | 'other' | undefined
    readonly episode?: number | undefined
    readonly project?: string | undefined
  }) {
    return {
      ...(args.purpose === undefined ? {} : { purpose: args.purpose }), ...episodeTag(args.episode), ...generationProject(args.project),
    }
  }
  const videoCall = (args: { readonly source?: string | undefined; readonly file?: string | undefined }) =>
    ({ card: 'generic', title: args.source ?? args.file ?? 'video', kind: 'execute' }) as const

  /**
   * Submit one paid tool call: a stop or cancellation propagates, any other failure becomes the tool's failure result.
   * @param signal - the call's cancellation.
   * @param submit - the submission.
   * @returns the submission's result or the failure result.
   */
  async function submitOrFail(signal: AbortSignal, submit: () => Promise<JsonValue>): Promise<JsonValue> {
    try {
      return await submit()
    } catch (error) {
      if (error instanceof GenerationStopped) throw error
      signal.throwIfAborted()
      return generationResult(generationFailure(error))
    }
  }

  /** One image item as the gateway takes it, with the working-folder files that become its references. */
  function imagePlanned(item: MuseImageItem, model: string | undefined, project: string | undefined): Planned<'image'> {
    if (item.count !== undefined && (!Number.isInteger(item.count) || item.count < 1 || item.count > 4)) throw new MuseGenerationError('invalid-input', 'count 只能是 1–4。')
    const named = item.model ?? model
    return { body: { prompt: item.prompt + (item.allow_text === true ? NO_BRAND : NO_BRAND_NO_TEXT),
      ...(item.refs === undefined ? {} : { refs: refs(item.refs) }),
      ...(item.ratio === undefined ? {} : { ratio: item.ratio }), ...(item.resolution === undefined ? {} : { resolution: item.resolution }),
      ...(item.count === undefined ? {} : { count: item.count }),
      ...(item.based_on === undefined ? {} : { based_on: generationRef(item.based_on) }),
      ...(item.purpose === undefined ? {} : { purpose: item.purpose }), ...episodeTag(item.episode),
      ...(named === undefined ? {} : { model: named }), ...generationProject(project) },
    files: (item.files ?? []).map(path => ({ path, field: 'refs' as const, kind: 'image' as const })) }
  }

  /**
   * The items of one image request as the gateway takes them, each naming its model: the item's, else the request's. For the
   * items naming none, one read of the gateway's model list gives each its {@link defaultImageModel}, so the quote, the money
   * card and the submission agree.
   * @param signal - Cancels the model list read.
   * @param request - The request's items, its named model if any, and its drama title.
   * @returns The planned items.
   * @throws MuseGenerationError `upstream-unavailable` when no model of the family can take an item; nothing is quoted then.
   */
  async function imagePlans(signal: AbortSignal, request: MuseImageRequest): Promise<Planned<'image'>[]> {
    const planned = request.items.map(item => imagePlanned(item, request.model, request.project))
    if (planned.every(plan => plan.body.model !== undefined)) return planned
    const { image } = await client.models(signal)
    return planned.map((plan) => {
      if (plan.body.model !== undefined) return plan
      const chosen = defaultImageModel(image, options.imageFamily, plan.body)
      if (chosen === undefined) throw noFamilyModel(image, options.imageFamily)
      return { ...plan, body: { ...plan.body, model: chosen.id } }
    })
  }

  const images: MuseImageGeneration = {
    quote: async (exec, request) => {
      const planned = await imagePlans(exec.signal, request)
      if (planned.length === 0 || planned.length > options.maxItems) throw new MuseGenerationError('invalid-input', `一次最多 ${options.maxItems} 条。`)
      return (await priceAll(exec, 'image', await bodiesOf(exec, planned))).priced.map(item => item.fen)
    },
    submit: async (exec, request) => {
      const planned = await imagePlans(exec.signal, request)
      const submitted = await submitPlanned(exec, 'image', request.label, request.request_id, planned, { approved: request.approved })
      if ('refused' in submitted) return { state: 'not-confirmed', reason: submitted.refused }
      const items = submitted.outcomes.map(outcome => ({ index: outcome.index, request_id: outcome.request_id,
        fen: submitted.priced[outcome.index - 1]?.fen ?? null,
        ...('job_id' in outcome ? { job_id: outcome.job_id } : { code: outcome.code, ...(outcome.reason === undefined ? {} : { reason: outcome.reason }) }) }))
      return { state: 'submitted', items, result: generationResult(submission(submitted.outcomes, submitted.priced, submitted.total, submitted.carded,
        undefined, 0, false)) }
    },
    approve: async (exec, reason, fen) => await spend(exec, reason, fen),
    send: async (root, item, request, signal) => await guarded((async () => {
      const both = AbortSignal.any([signal, stop.signal])
      const [plan] = await imagePlans(both, { items: [item], project: request.project })
      if (plan === undefined) throw new MuseGenerationError('invalid-input')
      const added: MuseGenerationRef[] = []
      for (const file of plan.files) added.push(await uploads.upload(root, file.path, file.kind, both))
      const body = added.length === 0 ? plan.body : { ...plan.body, refs: [...(plan.body.refs ?? []), ...added] }
      const quoted = await client.quote('image', body, both)
      const receipt = await client.submit('image', brandString<MuseGenerationRequestId>(request.request_id), body, request.carded, both,
        { sessionId: request.sessionId === undefined ? undefined : SessionId(request.sessionId), bot: callBotOf(ctx, request.sessionId) })
      return { job_id: receipt.job_id, fen: quoted.fen }
    })()),
    job: async (id, signal) => await client.job(id, signal),
    saveInto: async (root, segments, job, stem, signal) => await guarded((async () => {
      const both = AbortSignal.any([signal, stop.signal])
      return await publishOutputs(client, options, root, await saveFolder(root, segments), job, stem, both, both)
    })()),
    maxItems: options.maxItems,
  }

  ctx.tools.register(defineTool({
    name: 'image_generate', deferLoading: true,
    description: `Generate images through the company gateway, charged to the signed-in person. Each item is one prompt with its own references and aspect ratio; count asks for several images from that prompt. Each prompt is sent with a line asking for no real brands, trademarks or logos and no readable text; allow_text keeps only the brand part. References are result refs from earlier jobs or image files in the working folder. Use ${options.imageFamily} normally: without model, each item uses the first available ${options.imageFamily} model in the gateway's channel order, and the quote names it with its price; a named model is used exactly, and a model that fails is never switched for another. Each model lists in generation_job models the ratios it makes and, in specs, every ratio at each resolution (1K, 2K, 4K) with whether it can be made now and why not: make the ratio and resolution you need directly with a model whose spec is available, rather than making another ratio and cropping. When no ${options.imageFamily} model can take an item, nothing is quoted or submitted. Using another model is your call: generation_job models lists every model with its price; before one that costs more, ask the person and switch only if they agree, and after using another model, tell the person in your reply which model you used and what it cost. Returns one job per item with the quoted model and price, after waiting a short while for the jobs: a finished item carries its result refs, the model that actually made it, any channel change and the cost; generation_job reads the rest. quote:true prices the call without spending.${options.videoGeneration ? '' : ' Video is not made here: the 剧变 connector\'s video tools (jubian_video and the rest, with the person\'s own 剧变 account) make video.'}`,
    parameters: {
      request_id: requestId, quote, model, project,
      items: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
        prompt: { type: 'string', required: true },
        refs: { type: 'array', items: { type: 'string' }, description: 'Result refs used as references.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Image files in the working folder used as references.' },
        ratio, resolution: { type: 'string', enum: ['1K', '2K', '4K'], description: 'Image size class, 1K when omitted. One image channel must offer this ratio at this resolution; each model\'s specs in generation_job models lists them.' },
        count: { type: 'integer', description: 'Images from this prompt, 1–4. One image channel must take this count together with the ratio; generation_job models lists the ratios and counts of each model.' },
        purpose: { type: 'string', enum: ['asset', 'shot', 'poster', 'other'], description: 'What the image is for, recorded with the job.' },
        episode: { type: 'integer', description: 'Episode number 1–10000, recorded with the job.' },
        based_on: { type: 'string', description: 'Result ref of the earlier image this one revises.' },
        allow_text: { type: 'boolean', description: 'true only when the person asked for readable words in this image, such as a sign or a title, written out in the prompt.' },
      } } },
      dir: { type: 'string', description: 'Folder in the working folder. Each image done within the wait is saved there in this call, as generation_job save does (<dir>/<job_id>/1.<ext> …), so it needs no separate save. Without dir nothing is saved.' },
    },
    output: outputSpec,
    presentCall: args => ({ card: 'generic', title: `${args.items.length} image prompt(s)`, kind: 'execute' }),
    async execute(args, exec) {
      return submitOrFail(exec.signal, async () => {
        const planned = await imagePlans(exec.signal, { items: args.items, model: args.model, project: args.project })
        return run(exec, 'image', '生图', args.request_id, planned, args.quote === true,
          { dir: args.dir, modelRule: args.model === undefined ? defaultModelRule(options.imageFamily) : undefined })
      })
    },
  }))

  const source = (value: { source?: string; file?: string }) => {
    if (value.source !== undefined && value.file === undefined) return { files: [], ref: generationRef(value.source) }
    if (value.source === undefined && value.file !== undefined) {
      return { files: [{ path: value.file, field: 'source' as const, kind: 'video' as const }], ref: undefined }
    }
    throw new MuseGenerationError('invalid-input', '要给 source（结果编号）或 file（工作目录里的视频）其中一个。')
  }
  // Fills the type of a body whose source is a workspace file; run() replaces it with the uploaded reference before any quote.
  const placeholder = brandString<MuseGenerationRef>('pending-upload')

  /**
   * Read the length of a working-folder video, and for an upscale its frame rate, with FFprobe confined by the Session's file
   * policy, for the gateway to price the upload by. A file FFprobe cannot read in time, or a Host without FFprobe or a sandbox
   * for it, sends neither field and the gateway measures the upload itself.
   * @param exec - The calling tool run; its agent's working folder holds the file.
   * @param path - The file as the agent named it.
   * @param fps - Whether to read the frame rate too.
   * @returns The source fields to send with the quote and the submission.
   * @throws {MuseGenerationError} `invalid-input` for a file the upload would refuse: outside the working folder, missing or
   *   not a supported video.
   */
  async function sourceLength(exec: ToolRunContext, path: string, fps: boolean): Promise<{ source_seconds?: number; source_fps?: number }> {
    const agent = exec.agent
    const { full, root } = await workspaceReal(agent?.session.header.cwd, path, 'video')
    const subprocess = ctx.get('subprocess'), sandboxPolicy = ctx.get('sandboxPolicy')
    if (agent === undefined || subprocess === undefined || sandboxPolicy === undefined) return {}
    const place: CommandPlace = { services: { subprocess, sandbox: ctx.get('sandbox') },
      policy: sandboxPolicy.resolve({ session: agent.session }), cwd: root, options }
    const probe = async () => await mediaCommand(place, [await subprocess.resolveExecutable(options.ffprobePath, undefined, exec.signal),
      '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
      '-show_entries', 'format=duration:stream=avg_frame_rate,r_frame_rate', '-of', 'json', full], exec.signal)
    let report: string | undefined
    try { report = await probe() }
    catch (_error) {
      // FFprobe missing, or no sandbox to confine it: the gateway measures the upload itself.
      exec.signal.throwIfAborted()
      return {}
    }
    return report === undefined ? {} : sourceFields(report, fps)
  }

  ctx.tools.register(defineTool({
    name: 'video_upscale', deferLoading: true,
    description: 'Upscale one video through the company gateway with the Muse login, charged to the signed-in person; it needs no 剧变 connection or token. The source is a result ref or a video file in the working folder. The quote follows the source\'s length, which Muse measures on this computer first for a working-folder file, and source_seconds on the quote is the length it used; the charge follows the supplier\'s actual output, usually the same length. The upscaled video normally keeps the source\'s sound: check the saved file before saying it has none, and if it has none, generation_job save with audio_from puts the original sound back. quote:true prices it without spending.',
    parameters: { request_id: requestId, quote, project, ...videoSource,
      resolution: { type: 'string', description: 'Target resolution, for example 1080p.' }, ...videoJobTags },
    output: outputSpec,
    presentCall: videoCall,
    async execute(args, exec) {
      return submitOrFail(exec.signal, async () => {
        const input = source(args)
        const length = args.file === undefined ? {} : await sourceLength(exec, args.file, true)
        return run(exec, 'upscale', '画质提升', args.request_id, [{ files: input.files, body: { source: input.ref ?? placeholder,
          ...(args.resolution === undefined ? {} : { resolution: args.resolution }), ...length, ...jobTags(args) } }], args.quote === true,
        { waitForMuse: args.wait_for_muse === true })
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'subtitle_erase', deferLoading: true,
    description: 'Remove burned-in subtitles from one video through the company gateway with the Muse login, charged to the signed-in person; it needs no 剧变 connection or token. The source is a result ref or a video file in the working folder. The quote follows the source\'s length, which Muse measures on this computer first for a working-folder file, and source_seconds on the quote is the length it used; the charge follows the supplier\'s actual output, usually the same length. region (x, y, w, h from 0 to 1, top-left origin) limits erasing to the subtitle area; without it the supplier finds the text. quote:true prices it without spending.',
    parameters: { request_id: requestId, quote, project, ...videoSource,
      region: { type: 'object', additionalProperties: false, properties: {
        x: { type: 'number', required: true }, y: { type: 'number', required: true }, w: { type: 'number', required: true }, h: { type: 'number', required: true },
      } }, ...videoJobTags },
    output: outputSpec,
    presentCall: videoCall,
    async execute(args, exec) {
      return submitOrFail(exec.signal, async () => {
        const input = source(args)
        const region = args.region
        if (region !== undefined && ![region.x, region.y, region.w, region.h].every(value => value >= 0 && value <= 1)
          || region !== undefined && (region.w === 0 || region.h === 0 || region.x + region.w > 1 || region.y + region.h > 1)) {
          throw new MuseGenerationError('invalid-input', 'region 要在画面以内，数值 0–1。')
        }
        const length = args.file === undefined ? {} : await sourceLength(exec, args.file, false)
        return run(exec, 'erase', '字幕擦除', args.request_id, [{ files: input.files, body: { source: input.ref ?? placeholder,
          ...(region === undefined ? {} : { region }), ...length, ...jobTags(args) } }], args.quote === true,
        { waitForMuse: args.wait_for_muse === true })
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'generation_job', deferLoading: true,
    description: `Read generation jobs and models, check shared MediaKit slots with capacity, and save results. get reads one job_id (with wait_seconds it keeps reading until the job ends, which is how to follow an upscale, an erase or an image still running): state, progress when the supplier reports it, error, result refs, stored prompt head, clip_target (checked project_id, episode_id and shot_ids when currently readable; absence means unknown, never infer these from the title or prompt), the original model, authorized input_snapshot (null fields mean unknown and asset versions may be incomplete), sanitized error.diagnostic, channels tried, and the gateway cost with its basis; diagnostic.supplier_usage_tokens is provider-reported usage when known and diagnostic.supplier_charge independently says whether the supplier charge is verified; with job_ids it reads up to ${options.maxItems} jobs as short rows (state, model, result refs, cost, error) with a one-line count; a failed job's error may carry alternatives (other models with their prices, quality notes and stats, for you to choose from); when an image model's channel was unavailable, the notes say when to ask the person before using another model; and an attempt marked possible_double_charge may have been charged without a result. models lists each operation's models with prices, last known status, the ratios each makes, its quality note (how its results compare with the other models') and stats (what the gateway measured from its own finished jobs over the last 30 days; with enough false there are too few jobs to go by), notes which ${options.imageFamily} model an image without model uses now, and gives this month's generation quota (left, limit, used) when the gateway reports it. list pages one person's jobs by time (yourself unless who names someone you may read), filtered by state, kind, time, project or prompt text; a page may hold fewer rows than limit while next continues; rows are short unless full is true, and a note that applies to several rows is given once in shared_notes with their row numbers. save downloads a done job's results into <dir>/<job_id>/1.<ext>, 2.<ext> … in the working folder (dir defaults to ${options.directory}) and never replaces an existing file; job_ids saves up to ${options.maxItems} jobs in one call; audio_from puts the sound of a video in the working folder into the job's single saved video, such as the source of an upscale that came back silent. Nothing here submits or spends.`,
    parameters: {
      action: { type: 'string', enum: ['get', 'list', 'save', 'models', 'capacity'], required: true },
      job_id: { type: 'string', description: 'One job for get or save.' },
      job_ids: { type: 'array', items: { type: 'string' }, description: `Up to ${options.maxItems} jobs for get or save instead of job_id, such as every job of one image_generate call.` },
      wait_seconds: { type: 'number', description: `get: wait up to this many seconds (at most ${String(options.jobWaitMs / 1000)}) for the jobs to end, reading them every ${String(options.pollMs / 1000)} s, and return as soon as none is queued or running.` },
      full: { type: 'boolean', description: 'list: return every field of each row instead of the short row.' },
      dir: { type: 'string', description: `Folder in the working folder that save writes under; default ${options.directory}.` },
      audio_from: { type: 'string', description: 'Video file in the working folder whose sound save puts into the saved video.' },
      state: { type: 'string', enum: [...STATES] }, kind: { type: 'string', enum: [...KINDS] },
      from: { type: 'string', description: 'ISO 8601 start time with time zone.' }, to: { type: 'string', description: 'ISO 8601 end time with time zone.' },
      cursor: { type: 'string', description: 'next from the previous page, unchanged.' },
      q: { type: 'string', description: 'Text to find in prompts, at most 50 characters.' },
      who: { type: 'string', description: 'Account ID to read; omission reads your own.' },
      project: { type: 'string' }, limit: { type: 'integer', description: 'Rows per page, 1–50, default 20.' },
    },
    output: outputSpec,
    presentCall: args => args.action === 'save'
      ? { card: 'generic', title: `Save ${args.job_id ?? `${args.job_ids?.length ?? 0} jobs`}`, kind: 'edit' }
      : { card: 'generic', title: args.job_id ?? 'jobs', kind: 'read' },
    async execute(args, exec) {
      try {
        if (args.action === 'save') {
          if (args.job_ids !== undefined) {
            if (args.job_id !== undefined || args.audio_from !== undefined) throw new MuseGenerationError('invalid-input', 'job_ids 不能和 job_id、audio_from 一起用。')
            return await guarded(saveJobs(exec, jobIds(args.job_ids), args.dir))
          }
          if (args.job_id === undefined) throw new MuseGenerationError('invalid-input', 'save 需要 job_id 或 job_ids。')
          const saved = await guarded(saveJob(exec, { job_id: args.job_id, ...(args.dir === undefined ? {} : { dir: args.dir }),
            ...(args.audio_from === undefined ? {} : { audio_from: args.audio_from }) }))
          return generationResult({ ...saved, guidance: SAVED })
        }
        if (args.action === 'capacity') return generationResult({ state: 'ok', media_capacity: await client.mediaCapacity(exec.signal) })
        if (args.action === 'models') {
          const listed = await client.models(exec.signal), quota = await readQuota(exec.signal)
          // The gateway's logical image model changes channels without asking, so only exact models are shown; a note names the default.
          const shown = { ...listed, image: { models: listed.image.models,
            ...(listed.image.catalog === undefined ? {} : { catalog: listed.image.catalog }) } }
          // While this Host makes no video, the gateway's video models are left out and the note names where video is made.
          const { video: _video, ...others } = shown
          const models = options.videoGeneration ? listed : { ...listed, video: { models: [] } }
          // Without a quota or before quotas are enforced the gateway has no quota information, so nothing is shown.
          const line = quota === undefined ? undefined : quotaNote(quota)
          const notes = [...modelNotes(models, options.imageFamily), ...(options.videoGeneration ? [] : [VIDEO_ELSEWHERE]),
            ...(line === undefined ? [] : [line])]
          return generationResult({ state: 'ok', notes,
            ...(options.videoGeneration ? shown : others), ...(quota === undefined || line === undefined ? {} : { quota }) })
        }
        if (args.action === 'get') {
          const deadline = Date.now() + waitMs(args.wait_seconds)
          if (args.job_ids !== undefined) {
            if (args.job_id !== undefined) throw new MuseGenerationError('invalid-input', 'job_ids 不能和 job_id 一起用。')
            const ids = jobIds(args.job_ids)
            const read = await readUntil(deadline, exec.signal, async () => await pool(ids, options.concurrency, async (id) => {
              try {
                const job = await client.job(brandString<MuseGenerationJobId>(id), exec.signal)
                return { row: compactJob(job), notes: jobNotes(job, options.imageFamily), open: openJob(job) }
              } catch (error) {
                exec.signal.throwIfAborted()
                return { row: { job_id: id, code: generationFailure(error).code }, notes: [], open: false }
              }
            }), entries => entries.some(entry => entry.open))
            const { items, ...shared } = withNotes(read.map(entry => entry.row), read.map(entry => entry.notes))
            return generationResult({ state: 'ok', summary: jobTally(read.map(entry => entry.row)), jobs: items, ...shared })
          }
          if (args.job_id === undefined || !token.test(args.job_id)) throw new MuseGenerationError('invalid-input', 'get 需要 job_id 或 job_ids。')
          const id = brandString<MuseGenerationJobId>(args.job_id)
          const job = await readUntil(deadline, exec.signal, async () => await client.job(id, exec.signal), openJob)
          const notes = jobNotes(job, options.imageFamily)
          return generationResult({ state: 'ok', ...(notes.length === 0 ? {} : { notes }), job: shownJob(job) })
        }
        if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 50)) throw new MuseGenerationError('invalid-input', 'limit 只能是 1–50。')
        if (args.q !== undefined && args.q.length > 50) throw new MuseGenerationError('invalid-input', 'q 最多 50 个字。')
        const query: MuseGenerationListQuery = { ...(args.state === undefined ? {} : { state: args.state }),
          ...(args.kind === undefined ? {} : { kind: args.kind }),
          ...(args.from === undefined ? {} : { from: args.from }), ...(args.to === undefined ? {} : { to: args.to }),
          ...(args.cursor === undefined ? {} : { cursor: args.cursor }), ...(args.q === undefined ? {} : { q: args.q }),
          ...(args.who === undefined ? {} : { who: args.who }), ...generationProject(args.project),
          ...(args.limit === undefined ? {} : { limit: args.limit }) }
        const page = await client.list(query, exec.signal)
        const rows = page.items.map(row => args.full === true ? shownJob(row) : compactJob(row))
        const { items, ...shared } = withNotes(rows, page.items.map(row => jobNotes(row, options.imageFamily)))
        return generationResult({ state: 'ok', ...page, items, ...shared })
      } catch (error) { exec.signal.throwIfAborted(); return generationResult(generationFailure(error)) }
    },
  }))

  /**
   * How long generation_job get may wait: wait_seconds in milliseconds, at most `jobWaitMs`.
   * @param seconds - wait_seconds as the agent gave it; omitted reads once.
   * @returns Milliseconds to wait; 0 reads once.
   */
  function waitMs(seconds: number | undefined): number {
    if (seconds === undefined) return 0
    if (!Number.isFinite(seconds) || seconds < 0) throw new MuseGenerationError('invalid-input', 'wait_seconds 要是 0 或更大的秒数。')
    return Math.min(seconds * 1000, options.jobWaitMs)
  }

  /**
   * Read again every `pollMs` while the last read still has open work and the next read falls before the deadline.
   * @param deadline - Time in milliseconds after which nothing is read again.
   * @param signal - Caller cancellation; a stop ends the wait.
   * @param read - One read of the jobs.
   * @param open - Whether a read still has a job queued or running.
   * @returns The last read.
   */
  async function readUntil<T>(deadline: number, signal: AbortSignal, read: () => Promise<T>, open: (value: T) => boolean): Promise<T> {
    let value = await read()
    while (open(value) && Date.now() + options.pollMs <= deadline) {
      await sleep(options.pollMs, undefined, { signal })
      value = await read()
    }
    return value
  }

  /** Up to `maxItems` distinct job IDs the agent named. */
  function jobIds(values: readonly string[]): string[] {
    const ids = [...new Set(values)]
    if (ids.length === 0 || ids.length > options.maxItems) throw new MuseGenerationError('invalid-input', `job_ids 要有 1–${options.maxItems} 个。`)
    if (!ids.every(id => token.test(id))) throw new MuseGenerationError('invalid-input', 'job_ids 里有格式不对的编号。')
    return ids
  }

  // This plugin owns the paid tools, so it names them as the ones whose spending is asked under every permission mode.
  ctx.inject(['approval'], (scope) => {
    const approval = scope.get('approval')
    if (approval === undefined) return
    for (const name of MUSE_GENERATION_PAID_TOOLS) {
      scope.effect(() => approval.allowMoneyAsks(name), `muse-account: ${name} asks spending under every policy`)
    }
  })
  return { save: async (exec, request) => await guarded(saveJob(exec, request)), images }
}
