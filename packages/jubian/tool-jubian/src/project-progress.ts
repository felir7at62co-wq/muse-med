/** Read storyboard progress and the latest playable result from the bound Jubian project. */
import type { Context } from '@deepseek-ai/cordis'
import { JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, MEDIA_ALLOWED_ORIGINS, readProjectDetail, readSubtaskPage, SUCCESS_STATUSES, taskStatusOf } from '@deepseek-ai/dsh-jubian-api'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { productionRows } from './project-inventory.ts'
import type { JubianProjectLatestClip, JubianProjectProgress, JubianProjectProgressRequest } from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Read-only Jubian progress for the conversation's exact project. */
    jubianProjectProgress: JubianProjectProgressService
  }
}

type Row = Record<string, unknown>
type State = 'completed' | 'generating' | 'failed'
type Scope = { readonly projectId: number; readonly boards: ReadonlyMap<number, string | null> }
interface PageOptions { readonly pageSize: number; readonly pageLimit: number }
interface Options extends PageOptions {
  readonly client: JubianClient
  readonly taskLimit: number
  readonly resultLimit: number
  readonly concurrency: number
}
interface Task { readonly id: number; readonly board: number | null; readonly status: string; readonly time: number }
interface Attempt {
  readonly board: number
  readonly state: State
  readonly clip?: JubianProjectLatestClip
  readonly time: number
}
type PlayableAttempt = Attempt & { readonly clip: JubianProjectLatestClip }

const generating = new Set(['submit', 'submitted', 'queued', 'waiting', 'pending', 'running', 'processing'])
const success = new Set<string>(SUCCESS_STATUSES)
const failure = new Set<string>(FAILED_STATUSES)

function incomplete(): never { throw new JubianError('CONTRACT_CHANGED', 'Incomplete project video inventory') }

function object(value: unknown): Row {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return incomplete()
  return value as Row
}

function positive(value: unknown): number {
  const id = typeof value === 'string' && /^[1-9][0-9]*$/u.test(value) ? Number(value) : value
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) return incomplete()
  return id
}

function stateOf(status: string): State {
  if (success.has(status)) return 'completed'
  if (generating.has(status)) return 'generating'
  if (failure.has(status)) return 'failed'
  return incomplete()
}

function nativeTime(row: Row, fallback = 0): number {
  for (const field of ['finishTime', 'updateTime', 'createTime']) {
    const value = row[field]
    if (typeof value !== 'string') continue
    const source = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/u.test(value)
      ? `${value.replace(' ', 'T')}+08:00` : value
    const time = Date.parse(source)
    if (Number.isFinite(time)) return time
  }
  return fallback
}

function safePlayback(value: string | null): string | null {
  if (value === null || value.length > 16384 || !value.isWellFormed() || /[\x00-\x20\x7f\\]/u.test(value)) return null
  try {
    const url = new URL(value)
    return !url.username && !url.password && !url.hash && MEDIA_ALLOWED_ORIGINS.some(origin => origin === url.origin) ? url.href : null
  } catch (_error) { return null }
}

async function completeRows(options: PageOptions, read: (page: number) => Promise<unknown>, idOf: (row: Row) => number): Promise<Row[]> {
  const all = new Map<number, Row>()
  let total: number | undefined
  for (let page = 1; page <= options.pageLimit; page++) {
    const payload = object(await read(page))
    const rows = payload.rows ?? payload.list
    if (!Array.isArray(rows) || rows.length > options.pageSize || typeof payload.total !== 'number'
      || !Number.isSafeInteger(payload.total) || payload.total < 0 || (total !== undefined && payload.total !== total)) return incomplete()
    total = payload.total
    for (const value of rows) {
      const row = object(value)
      const id = idOf(row)
      if (all.has(id)) return incomplete()
      all.set(id, row)
    }
    if (all.size === total) return [...all.values()]
    if (rows.length === 0 || all.size > total) return incomplete()
  }
  return incomplete()
}

async function readTasks(client: JubianClient, projectId: number, options: PageOptions, signal: AbortSignal): Promise<Task[]> {
  const rows = await completeRows(options, async page => (await client.request({ method: 'GET', signal,
    path: `/admin/aigc/video/task/list?scriptId=${projectId}&pageNum=${page}&pageSize=${options.pageSize}&orderByColumn=createTime&orderBy=desc`,
  })).data, (row) => {
    if (positive(row.scriptId) !== projectId) return incomplete()
    return positive(row.id ?? row.taskId)
  })
  return rows.filter(row => Number(row.taskType) === 1).map(row => ({
    id: positive(row.id ?? row.taskId), board: row.storyboardId == null ? null : positive(row.storyboardId),
    status: taskStatusOf(row), time: nativeTime(row),
  })).sort((first, second) => second.time - first.time || second.id - first.id)
}

async function readAttempts(client: JubianClient, scope: Scope, task: Task, options: PageOptions, signal: AbortSignal): Promise<Attempt[]> {
  const rows = await completeRows(options, async page => (await client.request({ method: 'POST', signal,
    path: `/admin/aigc/video/task/sub/list?pageNum=${page}&pageSize=${options.pageSize}`,
    body: { aigcVideoTaskId: task.id },
  })).data, (row) => {
    if (positive(row.aigcVideoTaskId) !== task.id || positive(row.scriptId) !== scope.projectId) return incomplete()
    return positive(row.id ?? row.subTaskId)
  })
  const children = readSubtaskPage({ total: rows.length, rows }).rows
  const attempts: Attempt[] = []
  for (const [index, child] of children.entries()) {
    const board = child.storyboard_id ?? task.board
    if (board === null) continue
    if (task.board !== null && board !== task.board) return incomplete()
    if (!scope.boards.has(board)) continue
    const state = stateOf(child.status?.trim().toLowerCase() || task.status)
    const source = rows[index]
    /* v8 ignore next -- readSubtaskPage maps the same validated rows one-to-one. The index check narrows the type. */
    if (source === undefined) return incomplete()
    const time = nativeTime(source, task.time)
    const playbackUrl = state === 'completed' ? safePlayback(child.video_url) : null
    attempts.push({ board, state, time, ...(playbackUrl === null ? {} : { clip: {
      projectId: scope.projectId, storyboardId: board, taskId: task.id, subtaskId: child.subtask_id,
      name: scope.boards.get(board) ?? null, playbackUrl,
    } }) })
  }
  return attempts
}

async function readChildAttempts(client: JubianClient, scope: Scope, tasks: Task[], options: Options,
  signal: AbortSignal): Promise<Attempt[]> {
  const pending = tasks.values()
  const attempts: Attempt[] = []
  const stop = new AbortController()
  const turn = AbortSignal.any([signal, stop.signal])
  await Promise.allSettled(Array.from({ length: Math.min(tasks.length, options.concurrency) }, async () => {
    try {
      for (const task of pending) {
        turn.throwIfAborted()
        attempts.push(...await readAttempts(client, scope, task, options, turn))
      }
    } catch (error) {
      stop.abort(error)
      throw error
    }
  }))
  stop.signal.throwIfAborted()
  return attempts
}

function playableAttempts(attempts: readonly Attempt[]): PlayableAttempt[] {
  return attempts.filter((attempt): attempt is PlayableAttempt => attempt.clip !== undefined)
    .sort(newestFirst)
}

function newestFirst(first: PlayableAttempt, second: PlayableAttempt): number {
  return second.time - first.time || second.clip.subtaskId - first.clip.subtaskId || second.clip.taskId - first.clip.taskId
}

function distinctClips(playable: readonly PlayableAttempt[], limit: number): JubianProjectLatestClip[] {
  const indexed = new Set<string>()
  const clips: JubianProjectLatestClip[] = []
  for (const { clip } of playable) {
    if (indexed.has(clip.playbackUrl)) continue
    indexed.add(clip.playbackUrl)
    clips.push(clip)
    if (clips.length === limit) break
  }
  return clips
}

/** Project activity read under the same configured Jubian credential as the tools. */
export class JubianProjectProgressService extends TypertRemoteService {
  /** @param ctx - Host Remote assembly. @param options - Existing transport and bounded project reads. */
  constructor(ctx: Context, private readonly options: Options) { super(ctx, 'jubianProjectProgress') }

  /**
   * Read distinct storyboard counts and verified playable clips for a project.
   * @param request - Exact provider project identifier and optional recent clip lookup.
   * @param signal - Cancellation for the requesting conversation resource.
   * @returns A browser-safe project snapshot or a typed acquisition failure.
   */
  @Remote
  async read(request: JubianProjectProgressRequest, signal: AbortSignal): Promise<JubianProjectProgress> {
    signal.throwIfAborted()
    if (!Number.isSafeInteger(request.projectId) || request.projectId < 1) {
      throw new RemoteError('gateway/bad-request', 'Jubian project ID must be a positive integer', {})
    }
    try { return await this.snapshot(request, signal) }
    catch (error) {
      signal.throwIfAborted()
      if (error instanceof JubianError) {
        if (error.code === 'AUTHENTICATION_REQUIRED') {
          throw new RemoteError('jubian-project-progress/authentication', 'Jubian login is unavailable or expired', {})
        }
        if (error.code === 'PERMISSION_DENIED') {
          throw new RemoteError('jubian-project-progress/project-unavailable', 'Jubian project is not accessible', {})
        }
      }
      throw new RemoteError('jubian-project-progress/incomplete', 'Jubian project progress is unavailable', {})
    }
  }

  private async snapshot({ projectId, includeCompletedClips }: JubianProjectProgressRequest,
    signal: AbortSignal): Promise<JubianProjectProgress> {
    const { pageSize, pageLimit, taskLimit, resultLimit } = this.options
    const client = await this.options.client.snapshotCredential()
    signal.throwIfAborted()
    const project = readProjectDetail((await client.request({ method: 'GET', path: `/aigc/script/${projectId}`, signal })).data)
    if (project.script_id !== projectId) return incomplete()
    const rows = await productionRows(client, projectId, 'storyboard', pageSize, pageLimit, signal)
    const boards = new Map(rows.map(row => [positive(row.id), typeof row.storyboardName === 'string' ? row.storyboardName : null]))
    const scope = { projectId, boards }
    const tasks = await readTasks(client, projectId, this.options, signal)
    const ambiguous = tasks.filter(task => task.board === null || (boards.has(task.board) && task.status === 'no_all_failed'))
    const bound = tasks.filter((task): task is Task & { board: number } => task.board !== null && boards.has(task.board))
    if (ambiguous.length > taskLimit) return incomplete()
    const attempts = await readChildAttempts(client, scope, ambiguous, this.options, signal)
    for (const task of bound) attempts.push({ board: task.board, state: stateOf(task.status), time: task.time })

    const states = new Map<number, Attempt>()
    for (const attempt of attempts) {
      const current = states.get(attempt.board)
      if (current === undefined || current.state !== 'completed' && (attempt.state === 'completed'
        || current.time < attempt.time || current.time === attempt.time && attempt.state === 'generating')) states.set(attempt.board, attempt)
    }
    const counts = { completed: 0, generating: 0, failed: 0 }
    for (const { state } of states.values()) counts[state]++

    const successfulTasks = bound.filter(task => success.has(task.status)).slice(0, taskLimit)
    const summary = { projectId, name: project.name, ...counts }
    if (includeCompletedClips === true) {
      const childAttempts = await readChildAttempts(client, scope, successfulTasks, this.options, signal)
      const completedClips = distinctClips(playableAttempts([...attempts, ...childAttempts]), resultLimit)
      return { ...summary, latestCompleted: completedClips[0] ?? null, completedClips }
    }

    let latest = playableAttempts(attempts)[0]
    for (const task of successfulTasks) {
      if (latest !== undefined && task.time > 0 && task.time < latest.time) break
      const candidate = playableAttempts(await readAttempts(client, scope, task, this.options, signal))[0]
      if (candidate !== undefined && (latest === undefined || newestFirst(candidate, latest) < 0)) latest = candidate
    }
    return { ...summary, latestCompleted: latest?.clip ?? null }
  }
}
