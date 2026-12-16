import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { latest } from './ledger.ts'
import type { Assignment, CoordinationTask } from './types.ts'

const priority = { candidate: 0, check: 1, subtitles: 2, edit: 3, music: 3, voice: 4, cloud: 5, prepare: 6 }

/** Aggregate observed intervals, not estimates of provider computation or billing.
 * @param events - One assignment's own session events.
 * @returns Model-step wall time through the response and cumulative completed tool durations.
 */
export function workClock(events: readonly SessionEvent[]): { modelStepMs: number; toolMs: number; calls: number } {
  const starts = new Map<string, number>(), tools = new Map<string, number>()
  let modelStepMs = 0, toolMs = 0, calls = 0
  for (const event of events) {
    if (event.type === 'step/start') starts.set(`${event.data.turn}:${event.data.step}`, event.time)
    if (event.type === 'assistant/message') {
      const step = `${event.data.turn}:${event.data.step}`
      modelStepMs += Math.max(0, event.time - (starts.get(step) ?? event.time))
      starts.delete(step)
    }
    if (event.type === 'tool/call') {
      tools.set(event.data.callId, event.time)
      calls++
    }
    if (event.type === 'tool/result') {
      const key = event.data.message.toolCallId
      toolMs += Math.max(0, event.time - (tools.get(key) ?? event.time))
      tools.delete(key)
    }
  }
  return { modelStepMs, toolMs, calls }
}

function sameScope(left: Assignment, right: Assignment) {
  return left.unattendedProduction && right.unattendedProduction && left.sourceSeq === right.sourceSeq && left.cwd === right.cwd
}

/** Capture a cheap local change detector, never proof of content quality or approval.
 * @param attempt - Completed worker report with native presented files.
 * @returns A fingerprint for stable regular project files only.
 */
export async function fileVersion(attempt: Assignment): Promise<string | undefined> {
  const files = attempt.report?.files
  if (!files?.length || files.length > 64 || attempt.report?.outcome !== 'completed') return
  try {
    const root = await realpath(attempt.cwd)
    const hash = createHash('sha256')
    for (const file of files) {
      const path = resolve(attempt.cwd, file.path)
      const canonical = await realpath(path)
      const part = relative(root, canonical)
      if (!part || isAbsolute(part) || part === '..' || part.startsWith('..' + sep)) return
      // Permit only the project root's own alias (e.g. Windows short TEMP), never a redirected child.
      if (path !== canonical && path !== resolve(attempt.cwd, part)) return
      const stat = await lstat(canonical, { bigint: true })
      if (!stat.isFile() || stat.size === 0n) return
      hash.update(JSON.stringify([part, ...[stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].map(String)]))
    }
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

function dependencyState(attempt: Assignment, tasks: ReadonlyMap<string, CoordinationTask>) {
  const ready = new Map<string, Assignment>()
  const pending = [...attempt.production?.after ?? []]
  for (const link of pending) {
    const task = tasks.get(link.id)
    const upstream = task && latest(task)
    if (!upstream?.production || upstream.revision !== link.revision || !sameScope(upstream, attempt)
      || upstream.changedInputSeq !== undefined) return { id: link.id, waiting: false }
    if (ready.has(link.id)) continue
    if (upstream.status !== 'completed' || upstream.report?.outcome !== 'completed') {
      const watching = upstream.status === 'blocked' && upstream.production.watchPending === true
      return { id: link.id, waiting: watching || ['dispatching', 'accepted', 'running', 'finishing'].includes(upstream.status) }
    }
    ready.set(link.id, upstream)
    pending.push(...upstream.production.after)
  }
  return { ready }
}

/** Check only the pinned upstream branch, including indirect inputs, before starting or reusing work.
 * @param attempt - The scheduled stage.
 * @param tasks - Current task index for this Main session.
 * @returns The first invalid input, if any.
 */
export async function invalidInput(attempt: Assignment, tasks: ReadonlyMap<string, CoordinationTask>): Promise<string | null> {
  const state = dependencyState(attempt, tasks)
  if (!state.ready) return state.id
  for (const [id, upstream] of state.ready) {
    if (!upstream.production?.evidence || upstream.production.evidence !== await fileVersion(upstream)) return id
  }
  return null
}

/** Check pending work without file I/O while the queue is locked.
 * @param attempt - The queued stage.
 * @param tasks - Current owner-scoped task index.
 * @returns A pending or stale task reference, or null.
 */
export function waitingFor(attempt: Assignment, tasks: ReadonlyMap<string, CoordinationTask>): { id: string; waiting: boolean } | null {
  const state = dependencyState(attempt, tasks)
  return state.ready ? null : state
}

/** Identify a duplicate scheduling request without extending production authority.
 * @param tasks - Work owned by this Main session.
 * @param proposed - Freshly scoped production assignment.
 * @returns Existing work, or undefined if the step is new.
 */
export async function equivalentStep(tasks: CoordinationTask[], proposed: Assignment): Promise<CoordinationTask | undefined> {
  const step = proposed.production
  if (!step) return
  for (const link of step.after) {
    const task = tasks.find(item => item.id === link.id)
    if (!task || !latest(task).production || !sameScope(latest(task), proposed) || latest(task).revision !== link.revision) {
      throw new Error('前置任务不在本轮项目中或版本已改变，请读取当前任务进度。')
    }
  }
  const existing = tasks.find((task) => {
    const attempt = latest(task), prior = attempt.production
    return sameScope(attempt, proposed) && prior?.episode === step.episode && prior.stage === step.stage && prior.unit === step.unit
  })
  if (!existing) return
  const attempt = latest(existing), prior = attempt.production
  if (attempt.instructions !== proposed.instructions || attempt.videoKey !== proposed.videoKey
    || JSON.stringify(prior?.after) !== JSON.stringify(step.after) || attempt.changedInputSeq !== undefined) {
    throw new Error('同一环节已有不同指令或输入，请核对原任务和版本，不另开重复任务。')
  }
  if (attempt.status === 'completed' && (!prior?.evidence || prior.evidence !== await fileVersion(attempt)
    || await invalidInput(attempt, new Map(tasks.map(task => [task.id, task]))))) {
    throw new Error('原成果缺少有效文件记录或已变化。只续办受影响环节，不重新派发全剧。')
  }
  return existing
}

/** Prioritize ready finishing work within the same order, preserving all unrelated FIFO positions.
 * @param queue - Oldest-first assignments, already bounded by the coordinator.
 * @param now - Current wall clock for bounded starvation prevention.
 * @returns A reordered copy; after ten minutes waiting work wins by age.
 */
export function productionOrder(queue: CoordinationTask[], now: number): CoordinationTask[] {
  const groups = new Map<string, { index: number; task: CoordinationTask; rank: number }[]>()
  const result = queue.slice()
  for (const [index, task] of queue.entries()) {
    const attempt = latest(task)
    const step = attempt.production
    if (!step || !attempt.unattendedProduction) continue
    const group = JSON.stringify([task.owner, attempt.sourceSeq, attempt.cwd])
    const positions = groups.get(group) ?? []
    positions.push({ index, task, rank: now - step.queued >= 600_000 ? -1 : priority[step.stage] })
    groups.set(group, positions)
  }
  for (const positions of groups.values()) {
    const ordered = positions.slice().sort((left, right) => left.rank - right.rank)
    for (const [offset, entry] of ordered.entries()) {
      const position = positions[offset]
      assert.ok(position)
      result[position.index] = entry.task
    }
  }
  return result
}

/** Summarize current stage receipts for a single originating request, never human acceptance.
 * @param tasks - Task records owned by this Main session.
 * @param source - Stage being reported.
 * @returns Bounded counts so Main need not re-read every worker after each receipt.
 */
export function stageProgress(tasks: CoordinationTask[], source: Assignment): {
  queued: number
  active: number
  watching: number
  attention: number
  finished: number
  candidates: number
} {
  const counts = { queued: 0, active: 0, watching: 0, attention: 0, finished: 0, candidates: 0 }
  const index = new Map(tasks.map(task => [task.id, task]))
  for (const task of tasks) {
    const attempt = latest(task)
    if (!attempt.production || !sameScope(attempt, source)) continue
    if (attempt.status === 'dispatching') counts.queued++
    else if (attempt.status === 'blocked' && attempt.production.watchPending) counts.watching++
    else if (attempt.status === 'completed' && attempt.changedInputSeq === undefined && !waitingFor(attempt, index)) {
      counts.finished++
      if (attempt.production.stage === 'candidate' && attempt.production.evidence) counts.candidates++
    } else if (['accepted', 'running', 'finishing'].includes(attempt.status)) counts.active++
    else counts.attention++
  }
  return counts
}
