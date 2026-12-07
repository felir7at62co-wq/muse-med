/** `drama_prep`: read ahead one drama's original episodes in episode order, never more than a bounded window. */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FsDirEntry, FsTarget } from '@deepseek-ai/dsh-fs'
import type { SandboxExecutionPolicy } from '@deepseek-ai/dsh-sandbox'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Config } from './index.ts'
import { probeVideo } from './media.ts'
import type { PrepKey } from './prep-key.ts'
import type { PrepSource, VideoPrep } from './prep.ts'

/** Reason of an episode whose preparation stopped because the store reached its capacity. */
const PAUSED_FOR_CAPACITY = '预处理缓存已达到 prepMaxBytes 上限：已存的字幕识别保留，不删除；其余部分在 video_ocr 调用时当场识别。'

/** Video container extensions an episode file may carry; other files in the directory are not episodes. */
export const EPISODE_EXTENSIONS: ReadonlySet<string> = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.flv', '.ts'])

/** Preparation status of one registered episode. */
export interface DramaEpisodeStatus {
  /** One-based position in natural file-name order. */
  episode: number
  /** File name inside the registered directory. */
  name: string
  /** Lifecycle: outside the read-ahead window, queued, running, ready, paused because the store is full, or failed. */
  status: 'waiting' | 'queued' | 'running' | 'ready' | 'paused' | 'failed'
  /** Why the episode is paused or could not be prepared. */
  reason?: string
  /** Queued episodes only: how many queued preparations run before this one. */
  ahead?: number
  /** Queued or running episodes: seconds until the whole episode is expected to be ready, from this run's progress or recent run times. */
  estimated_wait_seconds?: number
  /** Queued or running episodes that are partly prepared: the source intervals already prepared, in time order. */
  ready_ranges?: { start_seconds: number; end_seconds: number }[]
}

/** One video-named file of the registered directory that `drama_prep` will not prepare. */
export interface DramaSkippedFile {
  /** File name inside the registered directory. */
  name: string
  /** Reason the file is not an episode this tool prepares. */
  reason: string
}

/** Read-ahead status of one registered drama directory. */
export interface DramaStatus {
  /** Display path of the registered directory. */
  directory: string
  /** Number of episode files found. */
  episode_count: number
  /** Last episode the read-ahead window reaches. */
  read_ahead_through: number
  /** Whether read-ahead stopped because the store's disk has less free space than `prepMinFreeBytes`. */
  paused_for_disk: boolean
  /** Whether read-ahead stopped because the store reached `prepMaxBytes`. */
  paused_for_capacity: boolean
  /** Episodes being prepared now. */
  running: number
  /** Episodes waiting for a run. */
  queued: number
  /** Said when episodes wait while nothing runs and the read-ahead is not paused. */
  note?: string
  /** Every episode's status, in episode order. */
  episodes: DramaEpisodeStatus[]
  /** Video-named files this directory holds that are not prepared, with the reason for each. */
  skipped: DramaSkippedFile[]
}

interface Episode {
  readonly index: number
  readonly name: string
  readonly target: FsTarget
  key?: PrepKey
  /** Probed duration, known once the episode is queued. */
  durationSeconds?: number
  reason?: string
}

interface Drama {
  readonly display: string
  readonly policy: SandboxExecutionPolicy
  readonly episodes: readonly Episode[]
  readonly skipped: readonly DramaSkippedFile[]
  /** Highest episode a caller has read. */
  read: number
  /** Highest episode handed to the scheduler. */
  queuedThrough: number
  pausedForDisk: boolean
  pausedForCapacity: boolean
}

/**
 * Registered drama directories of one plugin instance and their read-ahead windows. Episode 1 is queued first; each later
 * episode is queued once it is within `prepLookaheadEpisodes` of the highest episode a caller has read with `video_ocr`.
 */
export class DramaReadAhead {
  private readonly dramas = new Map<string, Drama>()
  private readonly episodes = new Map<string, { drama: Drama; index: number }>()
  private readonly extensions = new WeakMap<Drama, Promise<void>>()
  private readonly background = new Set<Promise<void>>()
  private readonly lifetime = new AbortController()

  /**
   * @param ctx - Filesystem, subprocess and confinement services.
   * @param config - Validated deployment settings.
   * @param prep - Store and pool the episodes are prepared in.
   */
  constructor(private readonly ctx: Context, private readonly config: Config, private readonly prep: VideoPrep) {}

  /**
   * Register one drama directory, or return the status of an unchanged registration, and extend its read-ahead.
   * @param directory - Resolved directory the caller named.
   * @param files - Admitted episodes in natural name order.
   * @param skipped - Video-named files that were not admitted, with the reason for each.
   * @param policy - Execution policy the episodes are read under.
   * @param signal - Cancels this call's probing and hashing; queued runs continue.
   * @returns Current status of every episode.
   */
  async register(directory: FsTarget, files: readonly { name: string; target: FsTarget }[],
    skipped: readonly DramaSkippedFile[], policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<DramaStatus> {
    const previous = this.dramas.get(directory.targetKey)
    const unchanged = previous !== undefined && previous.episodes.length === files.length
      && previous.episodes.every((episode, index) => episode.target.targetKey === files[index]?.target.targetKey)
      && previous.skipped.length === skipped.length
      && previous.skipped.every((file, index) => {
        const other = skipped.at(index)
        return other !== undefined && file.name === other.name && file.reason === other.reason
      })
    const drama = unchanged ? previous : { display: directory.displayPath, policy, read: 0, queuedThrough: 0,
      pausedForDisk: false, pausedForCapacity: false, skipped,
      episodes: files.map((file, index) => ({ index: index + 1, name: file.name, target: file.target })) }
    if (!unchanged) {
      for (const episode of previous?.episodes ?? []) this.episodes.delete(episode.target.targetKey)
      this.dramas.set(directory.targetKey, drama)
      for (const episode of drama.episodes) this.episodes.set(episode.target.targetKey, { drama, index: episode.index })
    }
    await this.extend(drama, signal)
    return await this.status(drama)
  }

  /**
   * Record that a caller read one file, moving the read-ahead window of the drama it belongs to.
   * @param target - Source a caller is reading.
   */
  touch(target: FsTarget): void {
    const found = this.episodes.get(target.targetKey)
    if (found === undefined || found.index <= found.drama.read) return
    found.drama.read = found.index
    const work = this.extend(found.drama, this.lifetime.signal).catch((error: unknown) => {
      if (!this.lifetime.signal.aborted) this.ctx.logger.warn(`video preprocessing read-ahead failed: ${String(error)}`)
    }).finally(() => { this.background.delete(work) })
    this.background.add(work)
  }

  /** Stop extending read-ahead windows and await steps in progress. */
  async dispose(): Promise<void> {
    this.lifetime.abort(new Error('Video preprocessing disposed'))
    await Promise.all([...this.background])
  }

  private async extend(drama: Drama, signal: AbortSignal): Promise<void> {
    // An OCR read and a status refresh can both advance this window. Admit one episode at a
    // time for this drama so a faster probe cannot put a later episode ahead in the queue.
    const prior = this.extensions.get(drama) ?? Promise.resolve()
    const active = prior.then(() => this.extendWindow(drama, AbortSignal.any([signal, this.lifetime.signal])))
    const tail = active.catch(() => undefined)
    this.extensions.set(drama, tail)
    try {
      await active
    } finally {
      if (this.extensions.get(drama) === tail) this.extensions.delete(drama)
    }
  }

  private async extendWindow(drama: Drama, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    const through = Math.min(drama.episodes.length, Math.max(1, drama.read) + this.config.prepLookaheadEpisodes)
    if (drama.queuedThrough >= through) return
    drama.pausedForDisk = await this.prep.freeBytes() < this.config.prepMinFreeBytes
    drama.pausedForCapacity = !await this.prep.hasRoom()
    if (drama.pausedForDisk || drama.pausedForCapacity) return
    for (let index = drama.queuedThrough + 1; index <= through; index += 1) {
      const episode = drama.episodes[index - 1] as Episode
      try {
        const source = await this.inspect(episode.target, drama.policy, signal)
        const key = await this.prep.key(source, signal)
        signal.throwIfAborted()
        episode.durationSeconds = source.metadata.duration_seconds
        episode.key = key
        this.prep.request(key, source, index)
      } catch (error) {
        // Removal stops the window here; any other failure is this episode's own and the next one is still queued.
        signal.throwIfAborted()
        episode.reason = error instanceof Error ? error.message : String(error)
      }
      drama.queuedThrough = index
    }
  }

  private async inspect(target: FsTarget, policy: SandboxExecutionPolicy, signal: AbortSignal): Promise<PrepSource> {
    const info = await this.ctx.fs.stat(target, signal)
    if (info?.type !== 'file' || info.size === undefined || info.size > this.config.maxSourceBytes) {
      throw new Error('the episode is not a regular file within maxSourceBytes')
    }
    // A path replaced by a pipe or another blocking special file after the listing fails here, within this deadline.
    const metadata = await probeVideo(this.ctx, this.config.ffprobePath, this.ctx.fs.processPath(target), policy, signal,
      { timeoutMs: this.config.commandTimeoutMs, graceMs: this.config.graceMs }, 'video')
    if (metadata.duration_seconds > this.config.maxDurationSeconds || metadata.width * metadata.height > this.config.maxSourcePixels) {
      throw new Error('the episode exceeds the deployment duration or image area limits')
    }
    return { target, info, metadata, policy }
  }

  private async status(drama: Drama): Promise<DramaStatus> {
    const episodes = await Promise.all(drama.episodes.map(async (episode): Promise<DramaEpisodeStatus> => {
      const state = episode.key === undefined ? undefined : this.prep.state(episode.key)
      const status: DramaEpisodeStatus['status'] = episode.reason !== undefined ? 'failed' : state?.status ?? 'waiting'
      const reason = status === 'paused' ? PAUSED_FOR_CAPACITY : episode.reason ?? state?.error
      const base = { episode: episode.index, name: episode.name, status,
        ...(status === 'failed' || status === 'paused') && reason !== undefined ? { reason } : {} }
      if ((status !== 'queued' && status !== 'running') || episode.key === undefined || episode.durationSeconds === undefined) return base
      const progress = await this.prep.progress(episode.key, episode.durationSeconds)
      return { ...base, ...status === 'queued' ? { ahead: this.prep.ahead(episode.key) } : {},
        estimated_wait_seconds: progress.estimated_wait_seconds,
        ...progress.ready_ranges.length > 0 ? { ready_ranges: progress.ready_ranges } : {} }
    }))
    const running = episodes.filter(episode => episode.status === 'running').length
    const queued = episodes.filter(episode => episode.status === 'queued').length
    const note = readAheadNote(running, queued, drama.pausedForDisk || drama.pausedForCapacity)
    return { directory: drama.display, episode_count: drama.episodes.length, read_ahead_through: drama.queuedThrough,
      paused_for_disk: drama.pausedForDisk, paused_for_capacity: drama.pausedForCapacity, running, queued,
      ...note === undefined ? {} : { note }, episodes, skipped: [...drama.skipped] }
  }
}

/**
 * Tell a caller what a read-ahead that has episodes waiting and none running means: it is either starting or stuck, and
 * either way the preparation is no reason to wait for an episode that `video_ocr` can read now.
 * @param running - Episodes being prepared now.
 * @param queued - Episodes waiting for a run.
 * @param paused - Whether the read-ahead is paused for disk or capacity, which says so itself.
 * @returns The note, or undefined when nothing needs saying.
 */
export function readAheadNote(running: number, queued: number, paused: boolean): string | undefined {
  if (queued === 0 || running > 0 || paused) return undefined
  return `有 ${queued} 集在排队，但现在没有任何一集在处理：预处理正在启动，或者卡住了。过一会儿再查；仍然没有变化就不要等它，需要哪一集就用 video_ocr 当场识别。`
}

const statusSchema = { type: 'object', additionalProperties: false, properties: {
  directory: { type: 'string', required: true },
  episode_count: { type: 'integer', required: true },
  read_ahead_through: { type: 'integer', required: true },
  paused_for_disk: { type: 'boolean', required: true },
  paused_for_capacity: { type: 'boolean', required: true },
  running: { type: 'integer', required: true },
  queued: { type: 'integer', required: true },
  note: { type: 'string' },
  episodes: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    episode: { type: 'integer', required: true }, name: { type: 'string', required: true },
    status: { type: 'string', enum: ['waiting', 'queued', 'running', 'ready', 'paused', 'failed'], required: true },
    reason: { type: 'string' },
    ahead: { type: 'integer' },
    estimated_wait_seconds: { type: 'number' },
    ready_ranges: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      start_seconds: { type: 'number', required: true }, end_seconds: { type: 'number', required: true },
    } } },
  } } },
  skipped: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
    name: { type: 'string', required: true }, reason: { type: 'string', required: true },
  } } },
} } as const

/** Call ownership of `drama_prep`; it never decodes in the call, so it holds no media slot. */
export interface DramaPrepRuntime {
  track<T>(exec: ToolExecution, operation: (signal: AbortSignal) => Promise<T>): Promise<T>
}

/**
 * Register `drama_prep` for one plugin instance's read-ahead.
 * @param ctx - Tool, filesystem and policy services.
 * @param config - Validated deployment settings.
 * @param runtime - Call ownership for cancellation and plugin removal.
 * @param dramas - Read-ahead registry receiving the directory.
 */
export function applyDramaPrep(ctx: Context, config: Config, runtime: DramaPrepRuntime, dramas: DramaReadAhead): void {
  const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'drama_prep',
    description: '把一部剧的原片目录交给后台预先处理字幕识别，供转写 Bot 的 video_ocr 直接取用；不调用模型、不花钱。'
      + `只列这一层目录里的视频文件（不进子目录），按文件名里的集号排序：第 1 集先做，其余按集号排在 Bot 前面，最多比 Bot 正在看的集多 ${config.prepLookaheadEpisodes} 集。`
      + '派剧给转写 Bot 时调用一次；再次调用同一目录只返回每集的处理进度。'
      + 'paused_for_disk 或 paused_for_capacity 为 true 表示预取已暂停，已准备好的字幕照常可用，其余部分由 video_ocr 当场识别。'
      + 'running 和 queued 是正在处理和排队的集数；排队的集写出前面还有几个（ahead）和预计要等多久（estimated_wait_seconds），处理到一半的集写出已处理的时间段（ready_ranges）；'
      + 'queued 有数而 running 为 0 时 note 会说明，这时不要干等预处理。',
    parameters: {
      directory: { type: 'string', required: true,
        description: '这部剧的原片目录（不限工作区）；只列这一层，不递归，只认普通文件，不跟软链接。' },
    },
    output: { schema: statusSchema, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: 'drama_prep', kind: 'read', locations: [{ path: args.directory }] }),
    isConcurrencySafe: () => true,
    execute: (args, exec) => runtime.track(exec, async (signal) => {
      const policy = exec.agent === undefined ? ctx.sandboxPolicy.resolve({}) : ctx.sandboxPolicy.resolve({ session: exec.agent.session })
      const directory = await ctx.fs.resolve(args.directory, { cwd: policy.workspaceRoot, signal })
      if ((await ctx.fs.stat(directory, signal))?.type !== 'directory') throw Error('drama_prep 需要一个已存在的原片目录')
      const named = (await ctx.fs.listDir(directory, signal)).filter(entry => EPISODE_EXTENSIONS.has(extension(entry.name)))
      if (named.length === 0) throw Error('drama_prep 在这个目录里没有找到视频文件；只列这一层，不进子目录')
      const { files, skipped } = await admitted(ctx, directory, named, natural,
        { maxBytes: config.prepDramaMaxBytes, totalBytes: config.prepDramaTotalBytes }, signal)
      return await dramas.register(directory, files, skipped, policy, signal)
    }),
  })), 'video-inspect: drama preparation')
}

/** Deployment bounds on one listed directory's episode files; zero disables a bound. */
interface DramaSizeLimits {
  /** Largest admitted episode file, in bytes. */
  maxBytes: number
  /** Largest combined size of admitted episodes, in bytes. */
  totalBytes: number
}

/**
 * Split a listing of video-named entries into the files this tool prepares and the ones it skips. Only a regular file
 * whose listed path is not itself a symbolic link counts: a link, FIFO, device or socket could redirect or block
 * decoding, and the filesystem reports those as another type. Per-file and combined sizes are bounded before probing.
 * A skipped file is listed with its reason; only the directory limitations make the whole call fail.
 * @param ctx - Filesystem service the listing belongs to.
 * @param directory - Resolved directory that was listed.
 * @param entries - Listed entries carrying a video extension, in natural name order.
 * @param natural - Collator ordering episode names.
 * @param limits - Deployment bounds on episode size.
 * @param signal - Cancels the link checks.
 * @returns Admitted episodes in natural name order, and every skipped video-named file with its reason.
 */
async function admitted(ctx: Context, directory: FsTarget, entries: readonly FsDirEntry[], natural: Intl.Collator,
  limits: DramaSizeLimits, signal: AbortSignal): Promise<{ files: { name: string; target: FsTarget }[]; skipped: DramaSkippedFile[] }> {
  const files: { name: string; target: FsTarget }[] = [], skipped: DramaSkippedFile[] = []
  let total = 0
  for (const entry of entries) {
    signal.throwIfAborted()
    if (entry.type !== 'file') { skipped.push({ name: entry.name, reason: '不是普通文件' }); continue }
    // Re-checked without following a link: the path may have been replaced since the listing reported it as a file.
    const path = await ctx.fs.lstat(join(directory.displayPath, entry.name), {}, signal)
    if (path?.type !== 'file') {
      skipped.push({ name: entry.name, reason: path?.type === 'symlink' ? '是软链接，不是普通文件' : '不是普通文件' })
      continue
    }
    const size = entry.size ?? 0
    if (limits.maxBytes > 0 && size > limits.maxBytes) {
      skipped.push({ name: entry.name, reason: `超过单集上限 prepDramaMaxBytes（${limits.maxBytes} 字节）` })
      continue
    }
    if (limits.totalBytes > 0 && total + size > limits.totalBytes) {
      skipped.push({ name: entry.name, reason: '超过整个目录的上限 prepDramaTotalBytes' })
      continue
    }
    total += size
    files.push({ name: entry.name, target: entry.target })
  }
  return { files: files.sort((left, right) => natural.compare(left.name, right.name)), skipped }
}

/** Lower-case extension of a file name, including its dot. */
function extension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}
