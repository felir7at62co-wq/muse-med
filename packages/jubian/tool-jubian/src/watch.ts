/** Process-local, read-only observation of one accepted Jubian operation. */
import { setTimeout as delay } from 'node:timers/promises'
import type { JubianClient } from '@deepseek-ai/dsh-jubian'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { stopDirectRead } from './billing.ts'
import { readTaskPage, readSubtaskPage, readVideoFailure, terminalOutcome, VIDEO_TASK_TYPES } from '@deepseek-ai/dsh-jubian-api'
import type { GenerationFailureCode, VideoSubtask, VideoTask } from '@deepseek-ai/dsh-jubian-api'
import type { JobHooks, JobOutcome } from '@deepseek-ai/dsh-jobs'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap { jubian: 'jubian' }
}

/** The accepted operation ID, never its source task ID. */
export interface WatchArgs {
  task_id: number
  stage: 'generate' | 'upscale' | 'erase_subtitle'
}

/** Validated process-local polling budgets, in milliseconds. */
export interface WatchConfig {
  watchPollIntervalMs: number
  watchTimeoutMs: number
}

/**
 * Resolve and validate polling budgets at plugin mount.
 * @param config - Optional deployment budgets.
 * @returns Bounded polling and total timeout values.
 */
export function resolveWatchConfig(config: Partial<WatchConfig>): WatchConfig {
  const resolved = { watchPollIntervalMs: config.watchPollIntervalMs ?? 15000,
    watchTimeoutMs: config.watchTimeoutMs ?? 1800000 }
  for (const [key, maximum] of [['watchPollIntervalMs', 60000], ['watchTimeoutMs', 86400000]] as const) {
    if (!Number.isSafeInteger(resolved[key]) || resolved[key] < 1 || resolved[key] > maximum) {
      throw new TypeError(`${key} must be an integer within 1..${maximum}`)
    }
  }
  return resolved
}

/**
 * How long a paid submission waits for a workspace lease another holder keeps.
 *
 * A submission that finds the Session's workspace leased can wait briefly instead
 * of failing outright: the holder is usually an automatic continuation that ends
 * on its own. The wait is bounded and never covers the lease this call takes for
 * itself, because that one lasts until the Agent is idle.
 */
export interface LeaseWaitConfig {
  /** Total wait for a busy workspace, in milliseconds; `0` disables waiting. */
  leaseWaitMs: number
  /** Delay between attempts, in milliseconds. */
  leasePollMs: number
}

/** Default total wait, and the delay between attempts. */
export const DEFAULT_LEASE_WAIT = { leaseWaitMs: 60000, leasePollMs: 2000 } as const

/**
 * Resolve the bounded workspace-lease wait from deployment configuration.
 * @param config - The tool's own configuration fields.
 * @returns The validated wait and poll interval.
 * @throws {TypeError} When either value is outside its accepted range.
 */
export function resolveLeaseWait(config: { leaseWaitMs?: number; leasePollMs?: number }): LeaseWaitConfig {
  const resolved = { leaseWaitMs: config.leaseWaitMs ?? DEFAULT_LEASE_WAIT.leaseWaitMs,
    leasePollMs: config.leasePollMs ?? DEFAULT_LEASE_WAIT.leasePollMs }
  if (!Number.isSafeInteger(resolved.leaseWaitMs) || resolved.leaseWaitMs < 0 || resolved.leaseWaitMs > 600000) {
    throw new TypeError('leaseWaitMs must be an integer within 0..600000')
  }
  if (!Number.isSafeInteger(resolved.leasePollMs) || resolved.leasePollMs < 100 || resolved.leasePollMs > 60000) {
    throw new TypeError('leasePollMs must be an integer within 100..60000')
  }
  return resolved
}

/**
 * Run one attempt, retrying only while the workspace stays leased by another holder.
 *
 * Each retry starts the attempt afresh: the previous attempt released every lease it
 * took, so a later one sees the same state a first call would. Cancellation ends the
 * wait immediately, and the returned result reports how long it waited.
 * @param attempt - One full acquisition and dispatch attempt.
 * @param config - The bounded wait and poll interval.
 * @param signal - Caller cancellation.
 * @param isBusy - Whether a failure means another holder keeps the workspace.
 * @returns The attempt's result and how many milliseconds it spent waiting on a busy workspace.
 */
export async function withLeaseWait<T>(attempt: () => Promise<T>, config: LeaseWaitConfig, signal: AbortSignal,
  isBusy: (error: unknown) => boolean): Promise<{ value: T; waitedMs: number }> {
  let waitedMs = 0
  for (;;) {
    const started = Date.now()
    try {
      return { value: await attempt(), waitedMs }
    } catch (error) {
      signal.throwIfAborted()
      if (!isBusy(error)) throw error
      waitedMs += Date.now() - started
      if (config.leaseWaitMs === 0 || waitedMs + config.leasePollMs > config.leaseWaitMs) throw error
      const polledAt = Date.now()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, config.leasePollMs)
        const cancel = () => { clearTimeout(timer); reject(signal.reason as Error) }
        signal.addEventListener('abort', cancel, { once: true })
      })
      waitedMs += Date.now() - polledAt
    }
  }
}

/**
 * Validate model-authored operation identity before job admission.
 * @param args - Tool input.
 * @returns The validated operation identity.
 */
export function watchArgs(args: WatchArgs): WatchArgs {
  if (!Number.isSafeInteger(args.task_id) || args.task_id < 1
    || !['generate', 'upscale', 'erase_subtitle'].includes(args.stage)) {
    throw new TypeError('jubian_watch requires a positive safe-integer operation task_id and generate, upscale, or erase_subtitle stage')
  }
  return args
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined
}

/** Inspect result fields only after readSubtaskPage validates every child and version object. */
function currentOutput(row: VideoSubtask, raw: Record<string, unknown>, stage: WatchArgs['stage']): boolean {
  if (!row.video_url || (row.last_task_type !== null && row.last_stage !== stage)) return false
  if (stage === 'generate' && row.last_task_type === null && row.video_url === row.base_video_url) return true
  const results = raw.resultList
  const current = Array.isArray(results) ? results[0] as Record<string, unknown> | undefined : undefined
  if (row.last_stage === stage && current?.lastResultStatus !== undefined) {
    return typeof current.lastResultStatus === 'string'
      && terminalOutcome(current.lastResultStatus) === 'succeeded'
      && current.lastTosVideoUrl === row.video_url
  }
  return Array.isArray(results) && results.some((value) => {
    const version = value as Record<string, unknown>
    return typeof version.taskType === 'number'
      && VIDEO_TASK_TYPES[version.taskType] === stage
      && (version.tosVideoUrl ?? version.originalVideoUrl) === row.video_url
      && typeof version.resultStatus === 'string' && terminalOutcome(version.resultStatus) === 'succeeded'
  })
}

/** A terminal observation of an exact provider task and its current outputs. */
export type WatchObservation =
  | { status: 'failed'; detail: string; reason: GenerationFailureCode }
  | { status: 'succeeded'; outputs: (Pick<VideoSubtask, 'subtask_id' | 'first_result_id' | 'parent_result_id' | 'resolution'> & { video_url: string })[] }

/**
 * Classify a failed task from its first failed child with the same parent ID on one read-only page.
 * @param client - Credential-aware provider transport.
 * @param taskId - The failed operation.
 * @param signal - Cancellation for the provider read.
 * @returns The child's failure class, or `provider_failure` when no failed child can be read.
 */
async function failedChildReason(client: JubianClient, taskId: number, signal: AbortSignal): Promise<GenerationFailureCode> {
  let page: Record<string, unknown> | undefined
  try {
    page = record((await client.request({ method: 'POST', path: '/admin/aigc/video/task/sub/list?pageNum=1&pageSize=1000',
      body: { aigcVideoTaskId: taskId }, signal })).data)
  } catch (error) {
    // The task is already known to have failed; an unreadable child page only leaves its class unknown.
    if (signal.aborted) throw error
    return 'provider_failure'
  }
  const rows: unknown[] = Array.isArray(page?.rows) ? page.rows : []
  const failed = rows.find((row) => {
    const value = record(row)
    const parent = value?.aigcVideoTaskId
    return (parent === taskId || parent === String(taskId))
      && typeof value?.taskStatus === 'string' && terminalOutcome(value.taskStatus) === 'failed'
  })
  return failed === undefined ? 'provider_failure' : readVideoFailure(failed)
}

/**
 * Read a task and its complete child list without modifying provider state.
 * @param client - Credential-aware provider transport.
 * @param args - The accepted task and expected operation stage.
 * @param signal - Cancellation for provider reads.
 * @param onTask - Optional local bookkeeping for the verified task row, such as settling its actual charge;
 *   an explicit account refusal stops the watch.
 * @returns Verified terminal evidence, or undefined while the result is unresolved.
 */
export async function observeWatchTask(client: JubianClient, args: WatchArgs, signal: AbortSignal,
  onTask?: (task: VideoTask) => Promise<unknown>): Promise<WatchObservation | undefined> {
  const response = await client.request({ method: 'GET', path: `/admin/aigc/video/task/${args.task_id}`, signal })
  const task = readTaskPage(response.data)
  if (task.task_id !== args.task_id || task.task_type === null || VIDEO_TASK_TYPES[task.task_type] !== args.stage) return
  if (onTask !== undefined) {
    try { await onTask(task) } catch (error) {
      signal.throwIfAborted()
      if (stopDirectRead(error)) throw error
      // Local bookkeeping errors leave the provider observation authoritative.
      void error
    }
  }
  const status = terminalOutcome(task.status ?? '')
  if (status === 'failed') {
    const reason = await failedChildReason(client, args.task_id, signal)
    return { status: 'failed', detail: `provider operation ${task.status} (${reason})`, reason }
  }
  if (status !== 'succeeded') return
  const rows: (VideoSubtask & { video_url: string })[] = []
  const seen = new Set<number>()
  let total: number | undefined
  for (let pageNum = 1; ; pageNum++) {
    signal.throwIfAborted()
    const response = await client.request({ method: 'POST',
      path: `/admin/aigc/video/task/sub/list?pageNum=${pageNum}&pageSize=1000`,
      body: { aigcVideoTaskId: args.task_id }, signal })
    const raw = record(response.data)
    const reportedTotal = raw?.total
    if (typeof reportedTotal !== 'number' || !Number.isSafeInteger(reportedTotal) || reportedTotal < 1) return
    const page = readSubtaskPage(response.data)
    const listed = (raw as Record<string, unknown>).rows as Record<string, unknown>[]
    if (total !== undefined && page.total !== total) return
    total = page.total
    if (!page.rows.length || rows.length + page.rows.length > total) return
    for (const [index, row] of page.rows.entries()) {
      if (row.parent_task_id !== args.task_id || seen.has(row.subtask_id)) return
      seen.add(row.subtask_id)
      if (terminalOutcome(row.status ?? '') === 'failed') {
        const reason = readVideoFailure(listed[index])
        return { status: 'failed', detail: `provider child ${row.subtask_id} ${row.status} (${reason})`, reason }
      }
      if (!row.video_url || terminalOutcome(row.status ?? '') !== 'succeeded'
        || !currentOutput(row, listed[index] as Record<string, unknown>, args.stage)) return
      rows.push({ ...row, video_url: row.video_url })
    }
    if (rows.length === total) break
  }
  return { status: 'succeeded', outputs: rows.map(row => ({ subtask_id: row.subtask_id,
    video_url: row.video_url, first_result_id: row.first_result_id, parent_result_id: row.parent_result_id,
    resolution: row.resolution })) }
}

function watchOutcome(args: WatchArgs, observation: WatchObservation): JobOutcome {
  if (observation.status === 'failed') return { status: 'failed', detail: observation.detail }
  return { status: 'completed', detail: `${args.stage} operation verified; review required`, result: JSON.stringify({
    ...args, ...observation,
    next: 'Review every output with frame/audio inspection and verify delivery resolution. Provider completion is not visual QA; subtitle removal still needs visual review. Do not repeat paid operations automatically.',
  }, null, 2) }
}

/**
 * Read one existing task without submitting another operation.
 * @param client - Credential-aware provider read transport.
 * @param args - Existing operation identity and expected processing stage.
 * @param signal - Cancellation forwarded to every provider read.
 * @param onTask - Optional local bookkeeping for the verified task row.
 * @returns Verified completion, terminal failure, or undefined while results remain unverified.
 */
export async function observe(client: JubianClient, args: WatchArgs, signal: AbortSignal,
  onTask?: (task: VideoTask) => Promise<unknown>): Promise<JobOutcome | undefined> {
  const observation = await observeWatchTask(client, args, signal, onTask)
  return observation === undefined ? undefined : watchOutcome(args, observation)
}

/**
 * Start abortable polling; the caller must admit this work through jobs.start.
 * @param client - Existing credential-aware read transport.
 * @param args - Validated accepted operation identity.
 * @param config - Resolved polling budgets.
 * @param onTask - Optional local bookkeeping for each verified task row read, such as settling its actual charge.
 * @returns Synchronous idempotent cancellation and settlement after timer/request cleanup.
 */
export function watchJob(client: JubianClient, args: WatchArgs, config: WatchConfig,
  onTask?: (task: VideoTask) => Promise<unknown>): JobHooks {
  const controller = new AbortController()
  const timeout = new Error('timeout: operation completion unverified')
  const timer = setTimeout(() => { controller.abort(timeout) }, config.watchTimeoutMs)
  const done = (async (): Promise<JobOutcome> => {
    try {
      for (;;) {
        controller.signal.throwIfAborted()
        try {
          const observation = await observeWatchTask(client, args, controller.signal, onTask)
          controller.signal.throwIfAborted()
          if (observation) return watchOutcome(args, observation)
        } catch (error) {
          controller.signal.throwIfAborted()
          // Missing provider identity is unverified, never successful completion.
          if (!(error instanceof JubianError) || error.code !== 'CONTRACT_CHANGED') throw error
        }
        await delay(config.watchPollIntervalMs, undefined, { signal: controller.signal })
      }
    } catch (error) {
      if (controller.signal.aborted) return controller.signal.reason === timeout
        ? { status: 'failed', detail: timeout.message }
        : { status: 'killed', detail: 'watch cancelled; provider operation unchanged' }
      return { status: 'failed', detail: error instanceof JubianError ? error.code : 'watch read failed' }
    } finally { clearTimeout(timer) }
  })()
  return { cancel: () => { controller.abort() }, done }
}
