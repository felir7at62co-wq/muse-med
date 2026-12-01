/**
 * `jubianGenerationStatus`: where each submitted 剧变 video package stands, read from the generation watch records this
 * plugin keeps, for Host views such as the cut card. It reads local files only: no 剧变 request, no generation, no cost.
 *
 * @module
 */
import { realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import type { GenerationFailureCode } from '@deepseek-ai/dsh-jubian-api'
import { GenerationWatchStore, type GenerationWatchPack, type GenerationWatchRun } from './generation-watch-store.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Read-only status of submitted 剧变 video packages. */
    jubianGenerationStatus: JubianGenerationStatus
  }
}

/**
 * Where one package stands. `queued`: submitted, 剧变's task not identified yet. `generating`: task identified, no result yet.
 * `done`: the task and every child video verified; download and review still follow. `failed`: 剧变 reported failure.
 * `unconfirmed`: the record could not verify it (observation expired, an ambiguous match, or held for review); it is
 * reconciled under its original key and never resubmitted.
 */
export type GenerationPackState = 'queued' | 'generating' | 'done' | 'failed' | 'unconfirmed'

/** One submitted package as its latest watch record states it. */
export interface GenerationPackStatus {
  /** The generation idempotency key the package was submitted under. */
  readonly key: string
  /** The 剧变 storyboard the package generates, when the record or its preview name states one. */
  readonly storyboardId: number | null
  /** The 剧变 task, once identified. */
  readonly taskId: number | null
  readonly state: GenerationPackState
  /** When Muse last wrote this package's record, in milliseconds since the epoch. */
  readonly updatedAt: number
  /** For `failed`, a Chinese sentence for the user naming why 剧变 failed it; for `unconfirmed`, the record's detail. */
  readonly reason?: string
  /** For `failed`, the class 剧变's failure message was sorted into; a record without one counts as `provider_failure`. */
  readonly reasonCode?: GenerationFailureCode
}

/** Which packages to read. Name at least one filter; a package must match every filter given. */
export interface GenerationStatusQuery {
  /** Absolute project folder: packages whose prepared preview is in its `video_tasks` folder. */
  readonly projectDir?: string
  /** 剧变 storyboard IDs. */
  readonly storyboardIds?: readonly number[]
  /** Generation idempotency keys. */
  readonly keys?: readonly string[]
}

/** What a read found. */
export interface GenerationStatusRead {
  /** Matching packages, most recently updated first; a storyboard regenerated under a new key appears once per key. */
  readonly packages: readonly GenerationPackStatus[]
  /** Watch records that could not be read and were left out. */
  readonly unreadable: number
}

const PREVIEW_NAME = /^storyboard-([1-9]\d*)-[^/\\]*\.storyboard-native\.prepared\.json$/u
const KEY = /^[a-f0-9]{64}$/u
const HELD_FOR_REVIEW = 'The watch record is held for review; reconcile the original key before anything else.'

/** User-facing text per failure class; 剧变's own message is classified, never shown. */
const FAILURE_TEXT: Record<GenerationFailureCode, string> = {
  content_refused: '剧变的安全审核拒绝了这条内容；改写提示词或换参考图后再提交，不要原样重提。',
  insufficient_credits: '剧变账户额度不足；处理额度后再提交。',
  reference_limit: '参考图超过了所选模型的上限；减少参考图后再提交。',
  provider_failure: '剧变报告生成失败，没有给出可以归类的原因；先在剧变任务记录里核对，再决定是否重提。',
}

function storyboardOf(pack: GenerationWatchPack): number | null {
  if (pack.storyboardId !== undefined) return pack.storyboardId
  const id = Number(PREVIEW_NAME.exec(basename(pack.previewPath))?.[1])
  return Number.isSafeInteger(id) ? id : null
}

function stateOf(run: GenerationWatchRun, pack: GenerationWatchPack): Pick<GenerationPackStatus, 'state' | 'reason' | 'reasonCode'> {
  switch (pack.outcome?.status) {
    case 'succeeded': return { state: 'done' }
    case 'failed': {
      const reasonCode = pack.outcome.reason ?? 'provider_failure'
      return { state: 'failed', reason: FAILURE_TEXT[reasonCode], reasonCode }
    }
    case 'unverified': return { state: 'unconfirmed', reason: pack.outcome.detail }
    case undefined:
      if (run.reviewRequired === true) return { state: 'unconfirmed', reason: HELD_FOR_REVIEW }
      return { state: pack.taskId === undefined ? 'queued' : 'generating' }
  }
}

/**
 * Resolve a `video_tasks` folder through links. When it does not exist, its project folder is resolved instead; when
 * neither exists, the folder is kept as written.
 * @param path - Absolute folder.
 * @returns The folder's real path.
 */
async function realFolder(path: string): Promise<string> {
  const real = await realpath(path).catch(() => undefined)
  if (real !== undefined) return real
  return join(await realpath(dirname(path)).catch(() => dirname(path)), basename(path))
}

/**
 * Check a query before any file is read.
 * @param query - The caller's filters.
 * @throws {TypeError} When no filter is named, or one is malformed.
 */
function checkQuery(query: GenerationStatusQuery): void {
  const { projectDir, storyboardIds, keys } = query
  if (projectDir === undefined && storyboardIds === undefined && keys === undefined) {
    throw new TypeError('Name projectDir, storyboardIds or keys')
  }
  if (projectDir !== undefined && (typeof projectDir !== 'string' || !isAbsolute(projectDir))) {
    throw new TypeError('projectDir must be an absolute path')
  }
  if (storyboardIds !== undefined && !storyboardIds.every(id => Number.isSafeInteger(id) && id > 0)) {
    throw new TypeError('storyboardIds must be positive integers')
  }
  if (keys !== undefined && !keys.every(key => typeof key === 'string' && KEY.test(key))) {
    throw new TypeError('keys must be 64-character lowercase hex idempotency keys')
  }
}

/** Reads where submitted 剧变 video packages stand from this plugin's generation watch records. */
export class JubianGenerationStatus extends Service {
  private readonly store: GenerationWatchStore

  /**
   * @param ctx - The plugin context the service registers on.
   * @param options - `root`: the generation watch folder, the one the watch runtime writes.
   */
  constructor(ctx: Context, options: { readonly root: string }) {
    super(ctx, 'jubianGenerationStatus')
    this.store = new GenerationWatchStore(options.root)
  }

  /**
   * Read the latest recorded state of each matching package. Only local records are read; nothing is locked or changed,
   * and nothing is sent to 剧变. A package with no record, such as one never submitted, is not listed.
   * @param query - Which packages: a project folder, storyboard IDs, keys, or a combination.
   * @param signal - Stops the read.
   * @returns The matching packages, newest first, and how many records could not be read.
   * @throws {TypeError} When the query names no filter or a malformed one.
   */
  async read(query: GenerationStatusQuery, signal?: AbortSignal): Promise<GenerationStatusRead> {
    checkQuery(query)
    const real = new Map<string, Promise<string>>()
    const canonical = (path: string): Promise<string> => {
      let found = real.get(path)
      if (found === undefined) { found = realFolder(path); real.set(path, found) }
      return found
    }
    const folder = query.projectDir === undefined ? undefined : await canonical(join(resolve(query.projectDir), 'video_tasks'))
    signal?.throwIfAborted()
    let unreadable = 0
    const records = await this.store.listRecorded(() => { unreadable += 1 })
    signal?.throwIfAborted()
    const storyboards = query.storyboardIds === undefined ? undefined : new Set(query.storyboardIds)
    const keys = query.keys === undefined ? undefined : new Set(query.keys)
    // A key moves to a later run when an unsent batch is corrected; the latest run holds its current state.
    const latest = new Map<string, { run: GenerationWatchRun; pack: GenerationWatchPack; updatedAt: number }>()
    for (const { run, updatedAt } of records) {
      for (const pack of run.packs) {
        const prior = latest.get(pack.key)
        if (prior !== undefined && (prior.run.createdAt > run.createdAt
          || (prior.run.createdAt === run.createdAt && prior.updatedAt >= updatedAt))) continue
        latest.set(pack.key, { run, pack, updatedAt })
      }
    }
    const packages: GenerationPackStatus[] = []
    for (const { run, pack, updatedAt } of latest.values()) {
      const storyboardId = storyboardOf(pack)
      if (keys !== undefined && !keys.has(pack.key)) continue
      if (storyboards !== undefined && (storyboardId === null || !storyboards.has(storyboardId))) continue
      if (folder !== undefined && folder !== await canonical(dirname(pack.previewPath))) continue
      packages.push({ key: pack.key, storyboardId, taskId: pack.taskId ?? null, ...stateOf(run, pack), updatedAt })
    }
    packages.sort((left, right) => right.updatedAt - left.updatedAt || left.key.localeCompare(right.key))
    return { packages, unreadable }
  }
}
