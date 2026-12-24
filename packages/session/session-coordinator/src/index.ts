/** Durable ordinary-Session routing, receipts, cancellation, and recovery. */
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { z as zod } from 'zod'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SubagentError } from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-api-workspace-controller'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-working-directory'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { JobId } from '@deepseek-ai/dsh-jobs'
import type { JobView } from '@deepseek-ai/dsh-jobs'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-tool-present/types'
import type { CoordinatedVideoTarget, CoordinatedVideoFence, CheckCoordinatedVideoOwner } from '@deepseek-ai/dsh-tool-jubian'
import type {} from '@deepseek-ai/dsh-tool-jubian/generation-binding'
import type {} from '@deepseek-ai/dsh-session-activity'
import { createUserMessage, boundContextSummary } from '@deepseek-ai/dsh-llm'
import type { MessageId, ToolCallId, UserMessage } from '@deepseek-ai/dsh-llm'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId, type Session, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import type { KvTable } from '@deepseek-ai/dsh-storage-domain'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { coordinationDomain, latest, reportTask, reservesWorker, revise, routingTask } from './ledger.ts'
import { videoAuthorizationWait, videoAuthorizationWaitIssue } from './video-authorization-wait.ts'
import { continuesUnattendedProduction, requestsUnattendedProduction } from './unattended-production.ts'
import { equivalentStep, fileVersion, invalidInput, productionOrder, stageProgress, waitingFor, workClock } from './production-queue.ts'
import { stepSchema } from './production-step.ts'
import { establishReviewBatch, personalReviewProject, reviewBatchCandidate, reviewBatchProject, shortDramaProjectDirectory } from './project-directory.ts'
import { checkWorkArrangement, readReviewDispatch, type ReviewOwnerVerdict } from './review-owner.ts'
import { completedWatchRunMatches, unattendedWatchProjection } from './watch-completion-report.ts'
import { imageAt, outlineTurns, scanSteps, stepItems } from './history-views.ts'
import { SessionQueryError } from '@deepseek-ai/dsh-session-query'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { Assignment, AssignmentStatus, CoordinationTask, CoordinationTaskId, CoordinationReport, DispatchRequest, ReconcileRequest, RoutingMode, RoutingTaskList, WorkerReport } from './types.ts'
import { ToolArgsError, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import type { ToolExecution, ToolGuardDenial } from '@deepseek-ai/dsh-tools'

/**
 * Compare two directories by identity rather than spelling. A worker created in a registered Workspace
 * stores the canonical path, which on Windows can differ from the requested one (8.3 short names, case).
 * @param left - One directory.
 * @param right - The other directory.
 * @returns Whether both name the same directory.
 */
async function sameDirectory(left: string, right: string): Promise<boolean> {
  if (left === right) return true
  // realpath returns the on-disk spelling (long names, actual case); a missing folder compares as resolved.
  const canonical = async (path: string): Promise<string> => {
    try { return await realpath(path) } catch { return resolve(path) }
  }
  return await canonical(left) === await canonical(right)
}

const reconciliationInputSchema = zod.object({
  humanId: zod.string().nullable(),
  humanSeq: zod.number().int().nonnegative().nullable(),
  humanNative: zod.boolean(),
  brief: zod.object({ id: zod.string(), taskId: zod.string(), revision: zod.number().int().positive(),
    sender: zod.string(), seq: zod.number().int().nonnegative() }).nullable(),
})
type ReconciliationInput = zod.infer<typeof reconciliationInputSchema>
const reconciliationReads = new Set(['read', 'read_image', 'glob', 'grep', 'present', 'coordinator_report'])
type ProgressRead = { readonly session: Session; readonly seq: number }
const progressBoundaries = new Set(['working-directory/change', 'jubian/video-selection', 'model/selection', 'agent-preset/selected',
  'goal/change', 'goal/wait', 'approval/asked', 'approval/decided', 'approval/policy', 'permission/preset'])

function progressInquiry(message: UserMessage): boolean {
  const [part] = message.content
  if (message.source.kind !== 'user' || 'principal' in message.source || message.content.length !== 1
    || part?.type !== 'text' || part.text.length > 160) return false
  const question = part.text.normalize('NFKC').replace(/\s+/gu, '').replace(/^不打断你?[,、]?/u, '')
    .replace(/^(?:只)?(?:提问|问一下|请问)[,:、]?/u, '').replace(/^(?:现在|目前|当前)/u, '')
  return /^(?:进度(?:如何|怎么样|到哪了?)?|(?:做|进行)?到哪(?:一步|一集)?了?|还有多久|完成了?多少集)[呢啊]?[?。!]*$/u.test(question)
}

/** Latest statuses that count toward `maxWorkers`. */
const slotStatuses: ReadonlySet<AssignmentStatus> = new Set(['reconciling', 'accepted', 'running', 'finishing', 'stopping'])
/** Attribution of `dsh-schedule` reminders, compared as text so the coordinator does not depend on that plugin. */
const scheduleSource: string = 'schedule'
/** Latest statuses that the unattended policy resolves without a human. */
/** Issue prefix of an assignment cancelled by unattended stall recovery. */
const STALLED_ISSUE = 'Stalled: '
const unattendedQuestions = 'This run is unattended: nobody answers questions here or in Main, and the forwarded owner message may be a scheduled reminder. Decide from the request and your instructions; when a required decision is still missing, call coordinator_report with outcome blocked or needs-input and the question in summary. An unresolved task resumes in its available original worker or a new worker in the same directory, or is marked for attention.'
const briefFooter = ' Before ending, call coordinator_report with this task id and revision, an honest outcome and a short summary. Use present for final files; Main forwards only native delivery receipts.\n'

function videoSelectionWarning(key: string): string {
  return `worker 暂无视频选型服务。继续免费工作，用 prepare_video 核对分镜已保存的模型及冻结预览。保留原选择 ${key}；无法核实该选择时暂挂本包付费步骤。`
}

/** Older dispatch intents may have checkpointed the generated brief before recording its warnings in the task. */
function warningsFromDispatchBrief(task: CoordinationTask, events: readonly SessionEvent[]): string[] {
  const attempt = latest(task)
  const marker = `${unattendedQuestions}\n放行提醒：\n`
  for (const event of events) {
    const messages = event.type === 'user/message' ? [event.data] : event.type === 'agent/inbox/spliced' ? event.data.inserted : []
    for (const message of messages) {
      const source = message.source, body = message.content[0]
      if (message.id !== attempt.briefId || source.kind !== 'muse-coordination' || source.form !== 'relay'
        || source.purpose !== 'assignment' || source.sender !== task.owner || source.taskId !== task.id || source.revision !== attempt.revision
        || message.content.length !== 1 || body?.type !== 'text' || !body.text.endsWith(briefFooter)) continue
      const start = body.text.lastIndexOf(marker)
      if (start < 0) continue
      let tail = body.text.slice(start + marker.length, -briefFooter.length)
      for (const known of attempt.warnings ?? []) {
        if (tail === known) return []
        if (tail.startsWith(`${known}\n`)) tail = tail.slice(known.length + 1)
      }
      const video = attempt.videoKey === null ? undefined : videoSelectionWarning(attempt.videoKey)
      if (tail === video) return [video]
      const recovered: string[] = []
      if (video && tail.endsWith(`\n${video}`)) {
        recovered.push(video)
        tail = tail.slice(0, -video.length - 1)
      }
      if (!tail.startsWith('工作区登记或加入失败（') || !tail.endsWith('）。继续本目录的免费工作；需工作区凭据的操作等待重新登记。')) return []
      return [tail, ...recovered]
    }
  }
  return []
}

const unresolvedStatuses: ReadonlySet<AssignmentStatus> = new Set(['needs-report', 'interrupted', 'blocked', 'needs-input', 'failed'])

/** Worker input and log position recorded by a reconciliation revision. */
type Reconciliation = NonNullable<Assignment['reconciliation']>

/** Unattended decision for one task's latest revision. */
type FollowUp = { readonly kind: 'none' | 'redispatch' } | { readonly kind: 'attention'; readonly reason: string }

/**
 * Find human-authored worker input consumed after an assignment's own input.
 * @param attempt - Assignment whose anchor message and forwarded deliveries belong to the task.
 * @param events - Worker Session log.
 * @returns the first later human message, or undefined when the anchor is not consumed or no human input follows it.
 */
function laterHumanInput(attempt: Assignment, events: readonly SessionEvent[]): SessionEvent | undefined {
  const anchor = events.find(event => event.type === 'user/message' && event.data.id === attempt.messageId)
  if (anchor === undefined) return undefined
  return events.find(event => event.seq > anchor.seq && event.type === 'user/message' && event.data.source.kind === 'user'
    && !attempt.forwardedIds.includes(event.data.id))
}

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Verify a working pair without publishing it or signing off.
     * @mode serial
     * @param entry - Worker paths with the assigned episode.
     * @param cwd - Selected project directory.
     * @param project - Pinned project identity.
     * @param signal - Coordinator lifetime.
     */
    'deliverables/verify-human-candidate'(entry: { episode: number; video: string; draft: string }, cwd: string,
      project: number, signal: AbortSignal): Promise<true | undefined>
    /**
     * Validate a completed worker report against the durable evidence for its current assignment.
     * @mode serial
     * @param events - Worker history already verified by the coordinator.
     * @param briefSeq - Sequence of the current assignment brief.
     * @param cwd - Directory of the current assignment.
     * @param assignment - Optional original operator inputs and active worker for product delivery checks.
     */
    'deliverables/validate-completion'(events: readonly SessionEvent[], briefSeq: number, cwd: string, assignment?: {
      intermediateStage?: true
      originalMessages(): Promise<readonly UserMessage[]>
      session: Session
      signal: AbortSignal
    }): Promise<void>
  }
  interface Context {
    /** Profile-owner task router; workers remain ordinary Sessions. */
    sessionCoordinator: SessionCoordinator
  }
}

/** Deployment choices for the optional coordination plugin. */
export interface Config {
  /** Routing-only preset id. Defaults to `main-session`. */
  readonly mainPreset?: string
  /** Preset used only for newly created workers. Defaults to `short-drama`. */
  readonly workerPreset?: string
  /** Maximum returned Session search rows or report tasks. Defaults to 30. */
  readonly searchLimit?: number
  /**
   * History-page characters, serialized task-list characters, and combined
   * serialized report content/metadata budget. Defaults to 24000.
   */
  readonly readChars?: number
  /** Maximum characters in each routing note (`instructions`, `reason`) Main writes for dispatch or reconciliation. Defaults to 120. */
  readonly noteChars?: number
  /** Maximum characters in a worker report summary. Defaults to 2000. */
  readonly summaryChars?: number
  /**
   * Maximum coordinator assignments executing at once (reconciling, accepted, running, finishing or stopping).
   * While the limit is reached, a dispatch that creates a new worker waits as `dispatching` and starts in
   * creation order when an assignment leaves those states. Dispatches to existing Sessions and reconciliations
   * start at once and count toward the limit. Defaults to 3.
   */
  readonly maxWorkers?: number
  /**
   * Run without a human. Main and assigned workers cannot call `humanTools`, Main may dispatch from a schedule
   * reminder, and a task whose latest revision ends `needs-report`, `failed`, `blocked` or `needs-input`, or
   * `interrupted` once its worker is quiescent, is re-dispatched to a fresh worker up to `redispatchLimit` times
   * and then marked for attention. Defaults to false.
   */
  readonly unattended?: boolean
  /** Consecutive automatic re-dispatches of one task before it is marked for attention; 0 marks it at once. Defaults to 1. */
  readonly redispatchLimit?: number
  /**
   * Unattended only: milliseconds a running assignment's execution tree may hold an open turn with no Session event
   * and no live job before its turn is cancelled and the task follows the interrupted re-dispatch path; 0 disables.
   * Defaults to 3600000 (60 minutes), longer than an ordinary render or generation wait.
   */
  readonly stallRecoveryMs?: number
  /** Tools that wait for a human answer, denied when `unattended` is set. Defaults to `ask_user_question` and `exit_plan_mode`. */
  readonly humanTools?: string[]
  /**
   * Absolute directory under which every assignment of a task runs in `<taskRoot>/<task id>`, created before
   * its first fresh worker starts. Dispatch then rejects another `cwd` and reuse of a Session in another
   * directory. Omitted, fresh workers use Main's directory unless Main passes `cwd`.
   */
  readonly taskRoot?: string
}

/** Validated configuration; only `taskRoot` has no default. */
type ResolvedConfig = Required<Omit<Config, 'taskRoot'>> & Pick<Config, 'taskRoot'>
type BatchBasis = NonNullable<Awaited<ReturnType<typeof establishReviewBatch>>>
type ReviewAdmission = { basis: BatchBasis; sourceSeq: number; selectionSeq: number | undefined }
type ReviewCheck = {
  basis: BatchBasis
  routeKey: string
  turnSeq: number
  attempts: number
  state: { verdict?: ReviewOwnerVerdict }
  result: Promise<ReviewOwnerVerdict>
}

/** Task router whose durable writes precede Session creation and message delivery. */
export class SessionCoordinator extends TypertRemoteService {
  static inject = [
    'agents', 'sessions', 'sessionQuery', 'sessionController', 'workspaceController', 'storageDomain', 'workspaceRegistry', 'jobs', 'typert', 'tools', 'sessionProjections',
  ]
  static Config: z<Config> = z.object({
    mainPreset: z.string().default('main-session'), workerPreset: z.string().default('short-drama'),
    searchLimit: z.natural().min(1).default(30), readChars: z.natural().min(1).default(24000),
    noteChars: z.natural().min(1).default(120), summaryChars: z.natural().min(1).default(2000),
    maxWorkers: z.natural().min(1).default(3),
    unattended: z.boolean().default(false), redispatchLimit: z.natural().default(1),
    stallRecoveryMs: z.natural().default(3_600_000),
    humanTools: z.array(z.string()).default(['ask_user_question', 'exit_plan_mode']),
    taskRoot: z.string(),
  })

  private readonly config: ResolvedConfig
  private table!: KvTable<CoordinationTaskId, CoordinationTask>
  private entry!: KvTable<'main', SessionId>
  private tail: Promise<void> = Promise.resolve()
  private readonly lifetime = new AbortController()
  private readonly observers = new Set<() => void>()
  private generation = 0
  private readonly treeWaits = new Map<Agent, Promise<void>>()
  private readonly reviewChecks = new WeakMap<Session, ReviewCheck>()
  private reconciliationInput!: ProjectionHandle<ReconciliationInput>
  private unattendedWatch!: ProjectionHandle<ReturnType<typeof unattendedWatchProjection.init>>
  /** Activity digests of executing workers, keyed by task; present only while `sessionActivity` is mounted. */
  private readonly activityWatches = new Map<CoordinationTaskId, { readonly worker: SessionId; readonly release: () => void }>()
  /** Time of each Session's latest event, used only by unattended stall recovery. */
  private readonly lastActivity = new Map<SessionId, number>()

  /**
   * @param ctx - Profile-owner Host services.
   * @param config - Validated preset ids and retrieval limits.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'sessionCoordinator', { namespace: 'sessionCoordinator' })
    this.config = config as ResolvedConfig
  }

  /** Deployment facts that change Main's routing instructions and tool list. */
  get mode(): RoutingMode {
    return { unattended: this.config.unattended, taskFolders: this.config.taskRoot !== undefined, humanTools: this.config.humanTools }
  }

  protected async [Service.init](): Promise<void> {
    if (this.config.mainPreset === this.config.workerPreset) throw new Error('Coordinator and worker presets must differ')
    if (this.config.taskRoot !== undefined && !isAbsolute(this.config.taskRoot)) throw new Error('Coordinator taskRoot must be an absolute directory')
    const domain = await this.ctx.storageDomain.open(coordinationDomain)
    this.table = domain.table('tasks')
    this.entry = domain.table('entry')
    this.ctx.effect(() => async () => {
      this.lifetime.abort()
      this.changed()
      await this.tail
      await domain.close()
    })
    this.reconciliationInput = await this.ctx.sessionProjections.register({
      key: 'museCoordinationInput', stateVersion: 3, stateSchema: reconciliationInputSchema,
      init: () => ({ humanId: null, humanSeq: null, humanNative: false, brief: null }),
      apply: (state, event) => {
        if (event.type !== 'user/message') return state
        if (event.data.source.kind === 'user') {
          return { ...state, humanId: event.data.id, humanSeq: event.seq, humanNative: !('principal' in event.data.source) }
        }
        const source = event.data.source
        return source.kind === 'muse-coordination' && source.form === 'relay' && source.purpose === 'assignment'
          ? { ...state, brief: { id: event.data.id, taskId: source.taskId, revision: source.revision,
            sender: source.sender, seq: event.seq } } : state
      },
    })
    this.unattendedWatch = await this.ctx.sessionProjections.register(unattendedWatchProjection)
    this.ctx.effect(() => this.ctx.tools.guard(exec => this.reconciliationGuard(exec) ?? this.unattendedGuard(exec)))
    this.ctx.effect(() => this.ctx.sessionController.registerBlankReuseFilter(
      (id, preset) => id !== this.entry.get('main') || preset === this.config.mainPreset,
    ), 'coordination: reserve Main Session identity')
    this.ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle') this.background(async () => {
        await this.settleRelated(agent)
        if (this.config.unattended) await this.startNext()
      })
    })
    this.ctx.on('session/event', (session, event) => {
      this.lastActivity.set(session.id, Date.now())
      if (event.type === 'user/message' && event.data.source.kind === 'muse-coordination'
        && event.data.source.purpose === 'assignment') {
        const source = event.data.source
        this.background(async () => {
          const task = this.table.get(source.taskId)
          if (task === undefined || latest(task).revision !== source.revision || latest(task).sessionId !== session.id) return
          if (['accepted', 'dispatching', 'reconciling'].includes(latest(task).status)) await this.save(revise(task, { status: 'running' }))
        })
      }
      if (event.type === 'user/message' && event.data.source.kind === 'user') {
        const input = event.data
        const affected = [...this.table.entries()].flatMap(([id, task]) => {
          const attempt = latest(task)
          return attempt.sessionId === session.id && reservesWorker(attempt) && attempt.status !== 'stopping'
            && attempt.messageId !== input.id && !attempt.forwardedIds.includes(input.id)
            && event.seq > (attempt.reconciliation?.throughSeq ?? -1)
            ? [{ id, owner: task.owner, revision: attempt.revision }] : []
        })
        this.background(async () => {
          for (const captured of affected) {
            const task = this.owned(captured.owner, captured.id)
            const attempt = latest(task)
            if (attempt.revision !== captured.revision || attempt.status === 'stopping' || attempt.status === 'stopped') continue
            const log = await this.ctx.sessionQuery.readSession(session.id)
            const anchor = log.events.find(item => item.type === 'user/message' && item.data.id === attempt.messageId)
            if (anchor === undefined || event.seq <= anchor.seq) continue
            if (progressInquiry(input) && this.ordinaryProgress(task, session, anchor, log.events) !== undefined) continue
            await this.publish(revise(task, { status: 'interrupted', report: null, changedInputSeq: event.seq,
              issue: 'Worker received a later direct human request; the new work was not stopped. Wait for the next receipt before calling coordinator_reconcile.' }))
          }
        })
      }
    })
    this.ctx.effect(() => this.ctx.jobs.events.subscribe({ owners: 'all' }, (event) => {
      if (event.type === 'settled' && event.job.owner !== undefined) this.background(() => this.settleAllWorkers())
    }), 'coordination: owned Job settlement')
    this.ctx.on('subagent/end', () => { this.background(() => this.settleAllWorkers()) })
    // A replaced activity service holds none of the previous watches.
    this.ctx.on('internal/service', (name) => {
      if (name !== 'sessionActivity') return
      for (const watch of this.activityWatches.values()) watch.release()
      this.activityWatches.clear()
      this.syncActivity()
    })
    if (this.config.unattended && this.config.stallRecoveryMs > 0) {
      const every = Math.min(60_000, Math.max(50, Math.floor(this.config.stallRecoveryMs / 4)))
      this.ctx.effect(() => {
        const timer = setInterval(() => { this.background(() => this.recoverStalls()) }, every)
        return () => { clearInterval(timer) }
      }, 'coordination: unattended stall recovery')
    }
    this.background(() => this.recover())
  }

  /**
   * Unattended only: find running assignments whose execution tree holds an open turn without any Session event or
   * live job for `stallRecoveryMs`. A live job, such as a generation watch, counts as progress and restarts the quiet period.
   */
  private async recoverStalls(): Promise<void> {
    const now = Date.now()
    for (const [, task] of this.table.entries()) {
      const attempt = latest(task)
      if (attempt.status !== 'running') continue
      const worker = this.ctx.agents.get(attempt.sessionId)
      if (worker === undefined) continue
      // A tree still running after this long with an idle root is recovered too: settlement never resolved it.
      const members = this.executionTree(worker)
      let descendants: SessionId[]
      try { descendants = await this.descendantIds(worker) }
      catch { continue }
      if ([...members.map(member => member.id), ...descendants].some(id => this.liveJobs(id).length > 0)) {
        this.lastActivity.set(worker.id, now)
        continue
      }
      // The assignment message is recorded before the status becomes running, so the worker always has a time.
      const quietMs = now - Math.max(...members.map(member => this.lastActivity.get(member.id))
        .filter((at): at is number => at !== undefined))
      if (quietMs >= this.config.stallRecoveryMs) await this.cancelStalled(task, worker, quietMs)
    }
  }

  /**
   * Cancel one stalled worker turn after recording why; settlement then re-dispatches it like any interrupted task.
   * Runs inside the serial background queue of `recoverStalls`, so it must not queue another serial operation.
   */
  private async cancelStalled(task: CoordinationTask, worker: Agent, quietMs: number): Promise<void> {
    const attempt = latest(task)
    // Assignment inputs leave the inbox first, so the cancelled worker cannot resume this task beside its successor.
    for (const message of [attempt.briefId, ...attempt.forwardedIds]) worker.inbox.remove(message)
    await this.publish(revise(task, { status: 'interrupted', report: null,
      issue: `${STALLED_ISSUE}${String(Math.floor(quietMs / 60_000))} min with no Session event or live job; the turn was cancelled for an automatic re-dispatch.` }))
    worker.cancel({ kind: 'hook', reason: 'Unattended stall recovery' }, { keepInbox: true })
    this.ctx.get('subagents')?.interruptTree(worker)
  }

  /**
   * Observe the retained Main Session identity without creating a Session.
   * @param signal - Client cancellation; plugin unload also closes the stream.
   * @returns the initial identity and subsequent changes.
   */
  @Remote({ mode: 'stream' })
  async *watchMain(signal: AbortSignal): AsyncIterable<SessionId | null> {
    yield* this.observe(signal, () => this.entry.get('main') ?? null)
  }

  /**
   * Open the profile's durable Main Session from its dedicated navigation entry.
   * @returns the retained routing Session, initially created in the native default Workspace.
   */
  @Remote
  openMain(): Promise<SessionId> {
    return this.serial(async () => {
      const saved = this.entry.get('main')
      const id = saved ?? SessionId(`session-${randomUUID()}`)
      const exists = (await this.ctx.sessionQuery.listSessions(this.lifetime.signal)).some(row => row.header.id === id)
      if (!exists) {
        const initial = await this.ctx.workspaceController.initializeDefault(this.lifetime.signal)
        if (initial === undefined) throw new Error('The default Workspace is unavailable; restore it before opening Main Session')
        if (saved === undefined) {
          await this.entry.put('main', id)
          this.changed()
        }
        const result = await this.ctx.sessionController.create({
          sessionId: id, workspaceId: initial.workspace.workspaceId, agentPreset: this.config.mainPreset,
        })
        if (result.sessionId !== id) throw new Error('Main Session creation returned another identity')
      }
      if (this.ctx.workspaceRegistry.archivedSessionIds.includes(id)) await this.ctx.workspaceRegistry.unarchiveSession(id)
      const result = await this.ctx.sessionController.resolveAgent(id)
      if ('error' in result) throw result.error
      return id
    })
  }

  /**
   * Assert the exact live caller holds the configured routing role.
   * @param agent - Actual tool subject, never an argument-supplied identity.
   */
  async requireMain(agent: Agent): Promise<void> {
    if (this.ctx.agents.get(agent.id) !== agent || this.presetOf(agent) !== this.config.mainPreset) {
      throw new ToolContextUnavailableError('Only a live main-session Agent can route work')
    }
    const history = await this.ctx.sessionQuery.readSession(agent.id)
    const input = history.events.findLast(event => this.dispatchSource(event))
    if (input?.type !== 'user/message') throw new ToolContextUnavailableError('An owner request is required before coordinating work')
    if ('principal' in input.data.source) {
      throw new ToolContextUnavailableError('Cross-session coordination requires the local profile owner')
    }
  }

  /**
   * Search the local profile owner's ordinary Sessions without activating them.
   * @param main - Exact routing Agent.
   * @param query - Literal title or content text; empty lists recent Sessions.
   * @returns bounded candidates with titles, excerpts, workspace, busy and archive facts.
   */
  async search(main: Agent, query: string): Promise<string> {
    await this.requireMain(main)
    const page = query.trim() === '' ? null : await this.ctx.sessionQuery.searchSessions({ query, limit: this.config.searchLimit }, { signal: this.lifetime.signal })
    const rows = page === null ? await this.ctx.sessionQuery.listSessions(this.lifetime.signal) : page.items
    const visible = rows.filter(row => row.header.id !== main.id && row.header.origin !== 'subagent'
      && row.header.agentPreset !== this.config.mainPreset)
    const candidates = []
    const activity = this.ctx.get('sessionActivity')
    for (const row of visible.slice(0, this.config.searchLimit)) {
      const header = row.header
      const title = (await this.ctx.sessionQuery.readTitle(header.id))?.title ?? ''
      candidates.push({ sessionId: header.id, title, cwd: header.cwd ?? null,
        preset: header.agentPreset ?? null, busy: this.busy(header.id),
        ...activity === undefined ? {} : { status: await activity.describe(header.id) },
        archived: this.ctx.workspaceRegistry.archivedSessionIds.includes(header.id),
        excerpt: 'bestMatch' in row ? row.bestMatch.snippet : null })
    }
    return JSON.stringify({ sessions: candidates, limit: this.config.searchLimit,
      guidance: 'Check a candidate summary before reuse. Archived Sessions are reference-only. Busy Sessions require a fresh worker.' })
  }

  /**
   * Read exact recent input and response excerpts before choosing full history pages.
   * @param main - Actual routing Agent.
   * @param sessionId - Local profile-owner Session.
   * @returns latest input and response with event positions and explicit truncation flags.
   */
  async summary(main: Agent, sessionId: SessionId): Promise<string> {
    await this.requireMain(main)
    const snapshot = await this.ctx.sessionQuery.readSurface(sessionId)
    const input = snapshot.events.findLast(event => event.type === 'user/message'
      && (event.data.source.kind === 'user' || event.data.source.kind === 'muse-coordination'))
    const response = snapshot.events.findLast(event => event.type === 'assistant/message')
    const excerpts = [input, response].flatMap((event) => {
      if (event?.type !== 'user/message' && event?.type !== 'assistant/message') return []
      const content = event.type === 'user/message' ? event.data.content : event.data.message.content
      const text = content.filter(block => block.type === 'text').map(block => block.text).join('\n')
      const limit = Math.floor(this.config.readChars / 2)
      return [{ seq: event.seq, type: event.type, text: text.slice(0, limit), truncated: text.length > limit }]
    })
    return JSON.stringify({ session: snapshot.session, title: (await this.ctx.sessionQuery.readTitle(sessionId))?.title ?? '',
      excerpts, guidance: 'These are truncated source excerpts, not complete requirements; dispatch forwards the human messages verbatim.' })
  }

  /**
   * Read a bounded, cursor-addressed history page for routing and source retrieval.
   * @param main - Exact routing Agent.
   * @param sessionId - Ordinary Session in the same local owner profile.
   * @param fromSeq - Inclusive raw-event position, zero for the first page.
   * @returns JSON events and an explicit next position; no history is activated.
   */
  async read(main: Agent, sessionId: SessionId, fromSeq: number): Promise<string> {
    await this.requireMain(main)
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 0) throw new Error('History cursor must be a nonnegative integer')
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    if (snapshot.session.origin === 'subagent') throw new Error('Read the ordinary parent Session instead')
    const events = []
    let chars = 0
    let nextSeq: number | null = null
    for (const event of snapshot.events) {
      if (event.seq < fromSeq) continue
      const text = JSON.stringify(event)
      if (chars + text.length > this.config.readChars && events.length > 0) { nextSeq = event.seq; break }
      events.push(event)
      chars += text.length
    }
    return JSON.stringify({ session: snapshot.session, events, nextSeq, complete: nextSeq === null })
  }

  /**
   * List every turn of a Session or subagent in one line each; the newest turns are kept within `readChars`.
   * @param main - Exact routing Agent.
   * @param sessionId - Session or subagent in the same local owner profile.
   * @returns JSON turn outlines, oldest first, with the count of earlier turns left out.
   */
  async outline(main: Agent, sessionId: SessionId): Promise<string> {
    await this.requireMain(main)
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    const turns = outlineTurns(snapshot.events)
    const kept = []
    let chars = 0
    for (const turn of turns.toReversed()) {
      const length = JSON.stringify(turn).length
      if (chars + length > this.config.readChars && kept.length > 0) break
      kept.push(turn)
      chars += length
    }
    return JSON.stringify({ session: snapshot.session, turns: kept.toReversed(), omittedEarlier: turns.length - kept.length,
      guidance: 'Read one turn with view=steps and from_seq set to its startSeq.' })
  }

  /**
   * Page compact task inputs, replies, tool calls, results and turn boundaries of a Session or subagent.
   * @param main - Exact routing Agent.
   * @param sessionId - Session or subagent in the same local owner profile.
   * @param fromSeq - Inclusive first sequence, such as a turn's `startSeq`.
   * @returns JSON step items within `readChars` and the next position, or null when complete.
   */
  async steps(main: Agent, sessionId: SessionId, fromSeq: number): Promise<string> {
    await this.requireMain(main)
    if (!Number.isSafeInteger(fromSeq) || fromSeq < 0) throw new Error('History cursor must be a nonnegative integer')
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    const items = []
    let chars = 0
    let nextSeq: number | null = null
    for (const item of stepItems(snapshot.events, fromSeq)) {
      const length = JSON.stringify(item).length
      if (chars + length > this.config.readChars && items.length > 0) { nextSeq = item.seq; break }
      items.push(item)
      chars += length
    }
    return JSON.stringify({ session: snapshot.session, items, nextSeq, complete: nextSeq === null })
  }

  /**
   * Find events of one Session that match a query: full-text search when the deployment has an index,
   * otherwise a case-insensitive scan of the Session's step items.
   * @param main - Exact routing Agent.
   * @param sessionId - Session or subagent in the same local owner profile.
   * @param query - Full-text query, or plain text for the scan.
   * @returns JSON hits with sequence, event or step type and snippet, at most `searchLimit` within `readChars`.
   */
  async searchEvents(main: Agent, sessionId: SessionId, query: string): Promise<string> {
    await this.requireMain(main)
    if (query.trim() === '') throw new ToolArgsError(['view=search requires a nonempty query'])
    const request = { sessionId, query, limit: this.config.searchLimit }
    let found: { session: SessionHeader; items: readonly { seq: number; type: string; snippet: string }[]; more: boolean }
    try {
      const page = await this.ctx.sessionQuery.searchEvents(request, { signal: this.lifetime.signal })
      found = { session: page.session, items: page.items, more: page.nextCursor !== undefined }
    } catch (error) {
      if (!(error instanceof SessionQueryError) || error.code !== 'SESSION_QUERY_SEARCH_DISABLED') throw error
      const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
      const items = scanSteps(snapshot.events, query, this.config.searchLimit + 1)
      found = { session: snapshot.session, items: items.slice(0, this.config.searchLimit), more: items.length > this.config.searchLimit }
    }
    const hits = []
    let chars = 0
    for (const hit of found.items) {
      const row = { seq: hit.seq, type: hit.type, snippet: hit.snippet }
      const length = JSON.stringify(row).length
      if (chars + length > this.config.readChars && hits.length > 0) break
      hits.push(row)
      chars += length
    }
    return JSON.stringify({ session: found.session, hits, more: hits.length < found.items.length || found.more,
      guidance: 'Read around a hit with view=steps and from_seq at or before its seq.' })
  }

  /**
   * List one Session's background jobs, or read one job's output without consuming the Session's own unread output.
   * @param main - Exact routing Agent.
   * @param sessionId - Owner Session of the jobs.
   * @param jobId - Job to read; omitted lists the Session's jobs.
   * @param from - Byte offset to read from; omitted reads the last `readChars` bytes.
   * @returns JSON job rows, or one job row with its output text, resume offset and loss flag.
   */
  async jobs(main: Agent, sessionId: SessionId, jobId?: string, from?: number): Promise<string> {
    await this.requireMain(main)
    const row = (job: JobView) => ({ id: job.id, kind: job.kind, label: job.label.replace(/\s+/g, ' ').slice(0, 120), status: job.status,
      ...job.progress === undefined ? {} : { progress: job.progress }, ...job.detail === undefined ? {} : { detail: job.detail },
      startedAt: job.startedAt, ...job.finishedAt === undefined ? {} : { finishedAt: job.finishedAt }, outputBytes: job.output.total })
    if (jobId === undefined) {
      const jobs = this.ctx.jobs.list(sessionId).map(row)
      const kept = []
      let chars = 0
      for (const job of jobs.toReversed()) {
        const length = JSON.stringify(job).length
        if (chars + length > this.config.readChars && kept.length > 0) break
        kept.push(job)
        chars += length
      }
      return JSON.stringify({ sessionId, jobs: kept.toReversed(), omittedEarlier: jobs.length - kept.length })
    }
    if (from !== undefined && (!Number.isSafeInteger(from) || from < 0)) throw new ToolArgsError(['from must be a nonnegative integer'])
    const id = JobId(jobId)
    const view = this.ctx.jobs.get(id, sessionId)
    const read = this.ctx.jobs.readAt(id, from ?? Math.max(view.output.earliest, view.output.total - this.config.readChars), sessionId)
    const text = read.chunks.map(chunk => chunk.text).join('')
    return JSON.stringify({ job: row(view), text: text.length > this.config.readChars ? text.slice(-this.config.readChars) : text,
      next: read.next, lossy: read.lossy || text.length > this.config.readChars })
  }

  /**
   * Read the current settings with secrets redacted.
   * @param main - Exact routing Agent.
   * @param namespace - Namespace to read; omitted reads every namespace that fits `readChars`.
   * @returns JSON effective values per namespace, or the namespace names when all values do not fit.
   */
  async settings(main: Agent, namespace?: string): Promise<string> {
    await this.requireMain(main)
    const settings = this.ctx.get('settings')
    if (settings === undefined) throw new Error('Settings are not available in this deployment')
    const all = settings.describe({ redactSecrets: true }).map(item => ({ namespace: String(item.ns), value: item.value }))
    if (namespace === undefined) {
      const text = JSON.stringify({ namespaces: all })
      return text.length <= this.config.readChars ? text
        : JSON.stringify({ names: all.map(item => item.namespace), guidance: 'Pass namespace to read one namespace.' })
    }
    const selected = all.find(item => item.namespace === namespace)
    if (selected === undefined) throw new ToolArgsError([`Unknown settings namespace ${namespace}`])
    const text = JSON.stringify(selected.value)
    return text.length <= this.config.readChars ? JSON.stringify(selected)
      : JSON.stringify({ namespace, value: text.slice(0, this.config.readChars), truncated: true })
  }

  /**
   * Return one image a Session or subagent's model received, for Main to view.
   * @param main - Exact routing Agent.
   * @param sessionId - Session or subagent in the same local owner profile.
   * @param seq - Sequence of the `user/message` or `tool/result` event holding the image.
   * @param index - Zero-based position among that event's images.
   * @returns A caption and the stored image reference.
   */
  async image(main: Agent, sessionId: SessionId, seq: number, index: number): Promise<{ text: string; attachment: ImageAttachmentRef }> {
    await this.requireMain(main)
    const snapshot = await this.ctx.sessionQuery.readSession(sessionId)
    const block = imageAt(snapshot.events, seq, index)
    if (block === undefined) throw new ToolArgsError([`Event ${seq} of Session ${sessionId} has no image ${index}`])
    return { text: `Image ${index} of event ${seq} in Session ${sessionId}.`, attachment: block.attachment }
  }

  /**
   * Record and deliver one new goal or an explicit revision, reusing an identical key.
   * A new key whose `instructions` or `reason` exceeds `noteChars` fails before any intent is recorded.
   * A fresh worker is created only when `maxWorkers` permits and no older fresh-worker dispatch is waiting;
   * otherwise the recorded intent waits as `dispatching` and starts automatically. With `taskRoot`, every
   * revision runs in the task's folder; another `cwd` or a reused Session in another directory fails before
   * any intent is recorded. The request source is Main's latest human message, or schedule reminder when unattended.
   * @param main - Exact routing Agent.
   * @param request - Agent-selected existing or fresh ordinary worker and bounded routing notes.
   * @returns authoritative task; `dispatching` for a waiting fresh worker; acceptance is not execution completion.
   */
  async dispatch(main: Agent, request: DispatchRequest): Promise<CoordinationTask> {
    await this.requireMain(main)
    const exec = readReviewDispatch(request, main)
    const admission = exec && await this.reviewAdmission(main, request, exec)
    return this.serial(async () => {
      if ([request.key, request.title, request.instructions, request.reason].some(value => value.trim() === '')) throw new Error('Dispatch key, title, instructions and reason must be nonempty')
      if ((request.taskId === undefined) !== (request.expectedRevision === undefined)) throw new Error('Continuations require both task id and expected revision')
      const requestHash = createHash('sha256').update(JSON.stringify({
        key: request.key, title: request.title, instructions: request.instructions, reason: request.reason,
        humanReviewEpisode: request.humanReviewEpisode,
        ...request.production ? { production: stepSchema.parse(request.production) } : {},
        sessionId: request.sessionId ?? null, cwd: request.cwd ?? null, taskId: request.taskId ?? null,
        expectedRevision: request.expectedRevision ?? null,
      })).digest('hex')
      const existing = [...this.table.entries()].flatMap(([, task]) => task.attempts
        .filter(attempt => task.owner === main.id && attempt.key === request.key).map(attempt => ({ task, attempt }))).at(0)
      if (existing !== undefined) {
        if (existing.attempt.requestHash !== requestHash) throw new Error('Dispatch key already names different work')
        const current = latest(existing.task)
        if (current.humanReview && current.status === 'completed') return this.currentCandidate(existing.task)
        if (current.status !== 'dispatching' || ((current.createSession || current.queuedForWorker) && !await this.startsNow(existing.task))) return existing.task
        return this.deliver(existing.task)
      }
      this.requireNotes(request)
      const mainLog = await this.ctx.sessionQuery.readSession(main.id)
      const previous = request.taskId === undefined ? undefined : this.owned(main.id, request.taskId)
      if (previous !== undefined && latest(previous).revision !== request.expectedRevision) throw new Error('Task revision changed; read tasks again')
      if (previous !== undefined && (reservesWorker(latest(previous)) || latest(previous).status === 'dispatching')) throw new Error('Stop or settle the current assignment before revising it')
      const previousAssignment = previous === undefined ? undefined : latest(previous)
      const episode = request.humanReviewEpisode ?? previousAssignment?.humanReview?.episode
      const source = episode === undefined ? mainLog.events.findLast(event => this.dispatchSource(event))
        : this.reviewSource(mainLog.events)
      if (source?.type !== 'user/message') throw new Error('A human request is required before dispatch')
      const id = previous?.id ?? brandString<CoordinationTaskId>(`task-${randomUUID()}`)
      const folder = this.taskFolder(id)
      if (folder !== undefined && request.cwd !== undefined && !await sameDirectory(request.cwd, folder)) {
        throw new ToolArgsError(['Each task works in its own folder; omit cwd'])
      }
      const targetHeader = request.sessionId === undefined ? undefined
        : await this.requireReusable(request.sessionId, main.id, 'Target is busy; create a fresh Session instead', this.config.unattended)
      const archived = request.sessionId !== undefined && this.ctx.workspaceRegistry.archivedSessionIds.includes(request.sessionId)
      if (folder !== undefined && targetHeader !== undefined
        && (targetHeader.cwd === undefined || !await sameDirectory(targetHeader.cwd, folder))) {
        throw new ToolArgsError(['Each task works in its own folder; reuse only a worker of this task, or omit session_id'])
      }
      const sourceCwd = this.inputDirectory(mainLog.session.cwd ?? null, mainLog.events, source.seq)
      let discovered: string | undefined
      if (folder === undefined && request.cwd === undefined && this.config.workerPreset === 'short-drama' && sourceCwd !== null) {
        discovered = await shortDramaProjectDirectory(sourceCwd, source.data, previousAssignment?.cwd)
        if (discovered !== undefined && previousAssignment !== undefined
          && !await sameDirectory(discovered, previousAssignment.cwd)
          && !await sameDirectory(sourceCwd, previousAssignment.cwd)) {
          throw new ToolArgsError(['本次要求对应另一个项目目录。请继续原项目，或为新项目派发新的任务。'])
        }
      }
      const wrongWorkerDirectory = discovered !== undefined && targetHeader !== undefined
        && (targetHeader.cwd === undefined || !await sameDirectory(discovered, targetHeader.cwd))
      const createSession = request.sessionId === undefined || archived || wrongWorkerDirectory
      const target = createSession ? SessionId(`session-${randomUUID()}`) : request.sessionId
      const cwd = discovered ?? targetHeader?.cwd ?? folder ?? request.cwd ?? previousAssignment?.cwd ?? sourceCwd ?? undefined
      if (targetHeader !== undefined && request.cwd !== undefined
        && (targetHeader.cwd === undefined || !await sameDirectory(request.cwd, targetHeader.cwd))) {
        throw new Error('Existing worker directory cannot be changed by dispatch')
      }
      if (cwd === undefined) throw new Error('A worker requires an explicit working directory')
      if (!this.config.unattended && this.workerReserved(target)) {
        throw new Error('Worker already has an unsettled task; create a fresh Session')
      }
      const video = mainLog.events.findLast(event => event.type === 'jubian/video-selection')
      const mainVideoKey = video?.type === 'jubian/video-selection' ? video.data.selection.key : null
      const sameProject = previousAssignment !== undefined && await sameDirectory(previousAssignment.cwd, cwd)
      const videoKey = sameProject
        && (video === undefined || video.seq <= previousAssignment.sourceSeq || mainVideoKey === previousAssignment.videoKey)
        ? await this.retainedVideoKey(previousAssignment) ?? mainVideoKey : mainVideoKey
      const unattendedProduction = requestsUnattendedProduction(source.data)
        || (sameProject && previousAssignment.unattendedProduction === true && continuesUnattendedProduction(source.data))
      if (request.production && (process.env.MUSE_UNATTENDED_QUEUE !== '1' || !unattendedProduction || this.config.taskRoot)) {
        throw new ToolArgsError(['工序排队只用于已启用调度的明确无人值守制作，且必须共用项目目录。普通任务请按原方式派发。'])
      }
      let humanReview: Assignment['humanReview']
      let reviewBasis: Assignment['reviewBasis']
      if (episode !== undefined) {
        const tasks = this.list(main.id)
        const admitted = tasks.map(latest).find(attempt => attempt.sourceSeq === source.seq && attempt.reviewBasis && attempt.humanReview)
        if (admitted && (admitted.videoKey !== videoKey || !await sameDirectory(admitted.cwd, cwd))) {
          throw new ToolArgsError(['不能改变已启动批次的项目或终审方式。'])
        }
        const currentAdmission = admission?.sourceSeq === source.seq && admission.selectionSeq === this.reviewSelectionSeq(mainLog.events)
          && !exec?.signal.aborted && !this.lifetime.signal.aborted ? admission.basis : undefined
        const batch = sourceCwd && (discovered !== undefined || await sameDirectory(sourceCwd, cwd))
          ? await this.reviewBatch(cwd, source.data, admitted, currentAdmission) : undefined
        if (!batch || !Number.isSafeInteger(episode) || episode < batch.firstEpisode || episode > batch.lastEpisode
          || request.production || this.config.taskRoot || request.sessionId || this.config.workerPreset !== 'short-drama'
          || this.pendingReviewChange(main)
          || previousAssignment && (!sameProject || previousAssignment.humanReview?.project !== batch.project
            || previousAssignment.humanReview.episode !== episode || previousAssignment.status !== 'blocked')) {
          throw new ToolArgsError(['只可为当前项目明确由本人终审的新多集制作排候选；单集、复刻、先看再做和已有普通任务按原流程处理。'])
        }
        const { project, ...basis } = batch
        for (const item of tasks) {
          if (item.id === previous?.id) continue
          const active = latest(item)
          if (active.sourceSeq === source.seq && (!active.humanReview || active.humanReview.project !== project
            || !await sameDirectory(active.cwd, cwd))) throw new ToolArgsError(['不能改变已启动批次的项目或终审方式。'])
          if (active.humanReview?.project === project && active.humanReview.episode === episode) {
            if (!await sameDirectory(active.cwd, cwd)) throw new ToolArgsError(['同项目已有其他目录的任务，请核对原任务。'])
            return active.status === 'completed' ? this.currentCandidate(item) : item
          }
          if ((active.production?.episode === episode || !active.humanReview && !active.production && reservesWorker(active))
            && await sameDirectory(active.cwd, cwd)) {
            throw new ToolArgsError(['已有同集工序或范围未明的在途任务，先核对原任务。'])
          }
        }
        humanReview = { project, episode }
        reviewBasis = basis
      }
      if (!humanReview && this.list(main.id).some(item => latest(item).humanReview && latest(item).sourceSeq === source.seq)) {
        throw new ToolArgsError(['本批已有人工终审任务。核对在途任务，按原范围派独立集，勿改成普通整批重复派发。'])
      }
      const priorStep = previousAssignment?.production
      if (priorStep && request.production && (priorStep.episode !== request.production.episode
        || priorStep.unit !== request.production.unit || priorStep.stage !== request.production.stage || !sameProject)) {
        throw new ToolArgsError(['续办时保留原项目、集号和工序，其他任务应单独派发。'])
      }
      const messageId = createUserMessage({ content: [], source: { kind: 'user' } }).id
      let task: CoordinationTask = {
        id, owner: main.id,
        title: previous?.title ?? request.title, createdAt: previous?.createdAt ?? Date.now(),
        attempts: [...previous?.attempts ?? [], {
          revision: (previous === undefined ? 0 : latest(previous).revision) + 1,
          key: request.key, requestHash, instructions: request.instructions, reason: request.reason, sourceSeq: source.seq,
          ...humanReview ? { humanReview } : {},
          ...reviewBasis ? { reviewBasis } : {},
          ...(unattendedProduction ? { unattendedProduction: true as const } : {}),
          ...request.production ? { production: { ...stepSchema.parse(request.production), queued: Date.now() } } : {},
          messageId, forwardedIds: [], briefId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
          noticeId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
          sessionId: target, createSession, cwd, sourceCwd, videoKey,
          ...((this.config.unattended || request.production) && !createSession ? { queuedForWorker: true } : {}),
          ...(archived ? { warnings: ['指定的执行会话已归档，已在该任务原目录创建替代会话。'] } : {}),
          status: 'dispatching', report: null, issue: null, notifiedStatus: null,
        }],
      }
      if (request.production) {
        const same = await equivalentStep(this.list(main.id).filter(item => item.id !== task.id), latest(task))
        if (same) return same
      }
      task = revise(task, { forwardedIds: await this.forwardedIdentities(task, messageId) })
      await this.save(task)
      if ((createSession || latest(task).queuedForWorker) && !await this.startsNow(task)) {
        this.background(() => this.startNext())
        return task
      }
      try { return await this.deliver(task) }
      catch (error) {
        await this.save(revise(this.owned(task.owner, task.id), { status: 'interrupted', issue: String(error) }))
        throw error
      }
    })
  }

  /**
   * Ask the original quiescent worker to verify existing results without replaying human business commands.
   * The coordinator records the worker's current log position; a supplied `expectedWorkerSeq` must equal it.
   * A new key whose `instructions` or `reason` exceeds `noteChars` fails before any intent is recorded.
   * @param main - Exact live owner Main Agent.
   * @param request - Idempotent recovery request with the expected task revision and bounded routing notes.
   * @returns retained successor assignment; an uncertain delivery remains interrupted.
   */
  async reconcile(main: Agent, request: ReconcileRequest): Promise<CoordinationTask> {
    await this.requireMain(main)
    return this.serial(async () => {
      if ([request.key, request.instructions, request.reason].some(value => value.trim() === '')
        || (request.expectedWorkerSeq !== undefined && (!Number.isSafeInteger(request.expectedWorkerSeq) || request.expectedWorkerSeq < 0))
        || !Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) {
        throw new ToolArgsError(['Reconciliation needs a nonempty key, instructions, reason, and valid expected revisions'])
      }
      const requestHash = createHash('sha256').update(JSON.stringify({ kind: 'reconcile', key: request.key,
        taskId: request.taskId, expectedRevision: request.expectedRevision, expectedWorkerSeq: request.expectedWorkerSeq ?? null,
        instructions: request.instructions, reason: request.reason })).digest('hex')
      const existing = this.list(main.id).find(task => task.attempts.some(attempt => attempt.key === request.key))
      if (existing !== undefined) {
        if (existing.attempts.find(attempt => attempt.key === request.key)?.requestHash !== requestHash) {
          throw new ToolArgsError(['Request key already names different work'])
        }
        const pending = latest(existing)
        return pending.status === 'reconciling' && pending.reconciliation !== undefined
          ? this.deliverReconciliation(existing, pending.reconciliation) : existing
      }
      this.requireNotes(request)
      const previous = this.owned(main.id, request.taskId)
      const attempt = latest(previous)
      if (attempt.revision !== request.expectedRevision) throw new ToolArgsError(['Task revision changed; read tasks again'])
      if (!['needs-report', 'interrupted'].includes(attempt.status)) {
        throw new ToolArgsError(['Only needs-report or interrupted assignments can be reconciled'])
      }
      await this.requireReusable(attempt.sessionId, main.id, 'Worker is still busy; wait for the next receipt and do not dispatch this work again')
      const resolved = await this.ctx.sessionController.resolveAgent(attempt.sessionId)
      if ('error' in resolved) throw resolved.error
      await this.ctx.sessions.flush(resolved.agent.session)
      const log = await this.ctx.sessionQuery.readSession(attempt.sessionId)
      const throughSeq = log.events.at(-1)?.seq
      if (throughSeq === undefined) throw new ToolContextUnavailableError('Worker history is unavailable')
      if (request.expectedWorkerSeq !== undefined && throughSeq !== request.expectedWorkerSeq) {
        throw new ToolArgsError(['Worker history advanced past expected_worker_seq; retry without it once the worker is idle'])
      }
      const human = log.events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
      if (human?.type !== 'user/message' || human.data.source.kind !== 'user' || 'principal' in human.data.source) {
        throw new ToolContextUnavailableError('Reconciliation requires a retained local owner input in the original worker')
      }
      const ownerSeq = main.session.seq
      const source = (await this.ctx.sessionQuery.readSession(main.id)).events.findLast(event => this.dispatchSource(event))
      if (source === undefined) throw new ToolContextUnavailableError('A retained Main owner request is required')
      const reconciliation = { throughSeq, humanSeq: human.seq, humanMessageId: human.data.id }
      const worker = resolved.agent
      const watch = this.unattendedWatch.stateOf(worker.session)
      const submission = watch.submissions.length === 1 ? watch.submissions[0] : undefined
      let receipt: string | undefined
      if (!this.config.unattended && !attempt.unattendedProduction && !attempt.reconciliation && !attempt.production
        && !attempt.humanReview && !attempt.redispatch && worker.session.header.origin !== 'subagent'
        && watch.brief?.id === attempt.briefId && watch.brief.taskId === previous.id && watch.brief.revision === attempt.revision
        && watch.submissions.length) {
        const unchanged = () => main.session.seq === ownerSeq && worker.session.seq - 1 === throughSeq
          && this.ctx.agents.get(main.id) === main && this.ctx.agents.get(worker.id) === worker
          && ![main, worker].some(agent => [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message => message.source.kind === 'user'))
        let status = 'unverified'
        if (submission && submission.seq > human.seq && source.seq === attempt.sourceSeq
          && human.data.id === attempt.messageId && attempt.forwardedIds.at(-1) === human.data.id && unchanged()) {
          const read = this.ctx.get('jubianManagedVideoReceipt')
          const result = await read?.(worker, { owner: main.id, taskId: previous.id, revision: attempt.revision,
            briefId: attempt.briefId, cwd: attempt.cwd, runId: submission.runId, ...reconciliation }).catch(() => undefined)
          if (unchanged() && (result === 'accepted' || result === 'succeeded' || result === 'failed')) status = result
        }
        const next = status === 'succeeded' ? '托管记录已见成功结果，未证明本地交付。仅核对已有文件，缺失时报告原任务待取回。'
          : status === 'accepted' ? '已受理，尚无终态证据。保留原单等已有托管通知，不另轮询。'
            : status === 'failed' ? '托管记录显示失败，仅报告原任务失败。'
              : '原单状态待核。交回原主会话核对派工、最新停改及原记录，不能推断未受理。'
        receipt = `托管快照（${status}）。${next}这不是实时查单。遵守最新暂停和变更，不重投、不下载、不要求用户找单号或重述授权。缺交付文件时按 blocked 汇报。`
      }
      let task: CoordinationTask = { ...previous, attempts: [...previous.attempts, {
        revision: attempt.revision + 1, key: request.key, requestHash, instructions: request.instructions, reason: request.reason,
        sourceSeq: source.seq, messageId: human.data.id, forwardedIds: [],
        briefId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
        noticeId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
        humanReview: attempt.humanReview,
        ...source.seq === attempt.sourceSeq && attempt.reviewBasis ? { reviewBasis: attempt.reviewBasis } : {},
        sessionId: attempt.sessionId, createSession: false, cwd: attempt.cwd, sourceCwd: main.session.header.cwd ?? null,
        videoKey: attempt.videoKey, status: 'reconciling', report: null, issue: null, notifiedStatus: null, reconciliation,
        ...(receipt ? { warnings: [receipt] } : {}),
      }] }
      await this.humanInputs(task)
      await this.save(task)
      try { task = await this.deliverReconciliation(task, reconciliation) }
      catch (error) {
        await this.save(revise(task, { status: 'interrupted', issue: String(error) }))
        throw error
      }
      return task
    })
  }

  /**
   * List the local owner's task records without activating their Agents. This Remote surface requires global owner access.
   * @param sessionId - Main Session whose assignments to read.
   * @returns current and previous revisions, including exact worker and artifact references.
   */
  @Remote
  list(sessionId: SessionId): CoordinationTask[] {
    return [...this.table.entries()].map(([, task]) => task).filter(task => task.owner === sessionId)
  }

  /**
   * Capture an owner-verified report without accepting model-authored status or files.
   * @param main - Actual live Main Agent with a local owner request.
   * @param taskIds - Exact owned goals; omission or an empty list selects unsettled goals first, then recent ones.
   * @returns Complete task facts bounded by searchLimit and the combined readChars model-result/metadata budget.
   */
  async displayReport(main: Agent, taskIds: readonly CoordinationTaskId[] = []): Promise<CoordinationReport> {
    await this.requireMain(main)
    if (taskIds.length > this.config.searchLimit) throw new ToolArgsError(['task_ids exceeds the configured report limit'])
    if (new Set(taskIds).size !== taskIds.length) throw new ToolArgsError(['task_ids must be unique'])
    const selected = taskIds.length === 0 ? this.routingOrder(main.id) : taskIds.map(id => this.owned(main.id, id))
    let report: CoordinationReport = { version: 1, owner: main.id, total: selected.length, truncated: selected.length > 0, tasks: [] }
    const fits = (value: CoordinationReport): boolean => JSON.stringify(value).length
      + JSON.stringify({ museCoordinationReport: value }).length <= this.config.readChars
    if (!fits(report)) throw new ToolArgsError(['The empty report exceeds the configured readChars budget'])
    for (const task of selected.slice(0, this.config.searchLimit)) {
      const next = { ...report, tasks: [...report.tasks, reportTask(task)], truncated: report.tasks.length + 1 < selected.length }
      if (!fits(next)) {
        if (report.tasks.length === 0) throw new ToolArgsError(['The task report exceeds the configured readChars budget'])
        break
      }
      report = next
    }
    return report
  }

  /**
   * List Main's tasks for routing, unsettled first and then newest, one latest-revision row each.
   * Rows count presented files instead of listing them; a row that does not fit the remaining `readChars` budget is omitted.
   * @param main - Actual live Main Agent with a local owner request.
   * @returns at most `searchLimit` rows whose serialized list fits `readChars`, with the owned task total and an omission flag.
   */
  async tasks(main: Agent): Promise<RoutingTaskList> {
    await this.requireMain(main)
    const selected = this.routingOrder(main.id)
    const byId = new Map(selected.map(task => [task.id, task]))
    let list: RoutingTaskList = { tasks: [], total: selected.length, truncated: selected.length > this.config.searchLimit }
    if (JSON.stringify(list).length > this.config.readChars) throw new ToolArgsError(['The empty task list exceeds the configured readChars budget'])
    for (const task of selected.slice(0, this.config.searchLimit)) {
      const attempt = latest(task)
      const pending = attempt.production && (attempt.status === 'dispatching' || attempt.status === 'completed') && waitingFor(attempt, byId)
      const next = { ...list, tasks: [...list.tasks, { ...routingTask(task), ...pending ? { waitingFor: pending.id } : {} }] }
      list = JSON.stringify(next).length <= this.config.readChars ? next : { ...list, truncated: true }
    }
    return list
  }

  private routingOrder(owner: SessionId): CoordinationTask[] {
    return this.list(owner).sort((a, b) =>
      Number(reservesWorker(latest(b))) - Number(reservesWorker(latest(a))) || b.createdAt - a.createdAt)
  }

  /**
   * Observe complete owner-only task snapshots; no model polling or wake loop.
   * @param sessionId - Main Session selecting the task directory.
   * @param signal - Client cancellation; plugin unload also closes the stream.
   * @returns initial and changed task sets.
   */
  @Remote({ mode: 'stream' })
  async *watch(sessionId: SessionId, signal: AbortSignal): AsyncIterable<CoordinationTask[]> {
    yield* this.observe(signal, () => this.list(sessionId))
  }

  /**
   * Yield a fresh read now and after every coordinator state change, until the client or plugin unload aborts.
   * @param signal - Client cancellation.
   * @param read - Reads the current value.
   * @returns the initial value and one value per observed generation.
   */
  private async *observe<T>(signal: AbortSignal, read: () => T): AsyncGenerator<T> {
    const combined = AbortSignal.any([signal, this.lifetime.signal])
    while (!combined.aborted) {
      const generation = this.generation
      yield read()
      if (generation !== this.generation) continue
      await new Promise<void>((resolve) => {
        const wake = (): void => { this.observers.delete(wake); combined.removeEventListener('abort', wake); resolve() }
        this.observers.add(wake)
        combined.addEventListener('abort', wake, { once: true })
        if (combined.aborted || generation !== this.generation) wake()
      })
    }
  }

  /**
   * Request one task's cancellation, retaining stopping until its Agent and jobs settle.
   * This owner-only Remote operation never cancels an unrelated worker assignment: a busy worker that consumed
   * a later human-authored message keeps running and the task becomes interrupted. Runtime continuations of the
   * assignment, such as subagent settlement messages, are cancelled with it.
   * @param sessionId - Owning Main Session.
   * @param taskId - Exact owned goal.
   * @param revision - Assignment revision shown to the user.
   * @returns durable stopping or stopped receipt.
   */
  @Remote
  stop(sessionId: SessionId, taskId: CoordinationTaskId, revision: number): Promise<CoordinationTask> {
    return this.serial(async () => {
      let task = this.owned(sessionId, taskId)
      const attempt = latest(task)
      if (attempt.revision !== revision) throw new Error('Task revision changed; read tasks again')
      if (attempt.status === 'dispatching' && attempt.queuedForWorker) {
        await this.publish(revise(task, { status: 'stopped', queuedForWorker: false }))
        return this.owned(sessionId, taskId)
      }
      if (!reservesWorker(attempt)) return task
      task = revise(task, { status: 'stopping', issue: null })
      await this.save(task)
      const exists = (await this.ctx.sessionQuery.listSessions(this.lifetime.signal)).some(row => row.header.id === attempt.sessionId)
      if (!exists) {
        await this.publish(revise(task, { status: 'stopped' }))
        return this.owned(sessionId, taskId)
      }
      const resolved = await this.ctx.sessionController.resolveAgent(attempt.sessionId)
      if ('error' in resolved) throw resolved.error
      const worker = resolved.agent
      for (const id of [attempt.briefId, ...attempt.forwardedIds]) worker.inbox.remove(id)
      const log = await this.ctx.sessionQuery.readSession(worker.id)
      if (this.busy(worker.id) && laterHumanInput(attempt, log.events) !== undefined) {
        return this.save(revise(task, { status: 'interrupted', issue: 'Worker is processing a later direct human request; it was not cancelled' }))
      }
      const descendants = await this.descendantIds(worker)
      worker.cancel({ kind: 'user' }, { keepInbox: true })
      const subagents = this.ctx.get('subagents')
      subagents?.interruptTree(worker)
      for (const id of [worker.id, ...descendants]) {
        for (const job of this.liveJobs(id)) this.ctx.jobs.kill(job.id, id, 'Main Session stopped this task')
      }
      await this.ctx.sessions.flush(worker.session)
      await this.settleWorker(worker)
      return this.owned(sessionId, task.id)
    })
  }

  /**
   * Accept a report only from the exact worker that consumed this revision's input.
   * @param worker - Actual live reporting tool subject.
   * @param taskId - Goal named in its assignment.
   * @param revision - Consumed revision.
   * @param outcome - Explicit business result, not inferred from idle.
   * @param summary - Worker account supported by its native tool log, at most
   * `summaryChars` characters; for `needs-input`, the question for the user.
   * @param candidate - Optional working pair for an assigned human review.
   * @param callId - Host-recorded tool invocation for a report from a generation watcher.
   * @returns task in finishing state; completion is published after quiescence.
   */
  report(worker: Agent, taskId: CoordinationTaskId, revision: number, outcome: WorkerReport['outcome'], summary: string,
    callId?: ToolCallId, candidate?: WorkerReport['candidate']): Promise<CoordinationTask> {
    return this.serial(async () => {
      if (this.ctx.agents.get(worker.id) !== worker) throw new ToolContextUnavailableError('Report requires the current live worker instance')
      if (summary.length > this.config.summaryChars) {
        throw new ToolArgsError([`summary exceeds ${this.config.summaryChars} characters; keep it short and put long content in presented files`])
      }
      const task = this.table.get(taskId)
      const noCurrentAssignment = () => new ToolArgsError(['No current assignment belongs to this worker'])
      if (task === undefined || latest(task).sessionId !== worker.id || latest(task).revision !== revision) throw noCurrentAssignment()
      const attempt = latest(task)
      const watchReport = attempt.status === 'blocked' && attempt.unattendedProduction === true
        && outcome === 'completed' && attempt.report?.outcome === 'blocked'
      if (!watchReport && (!reservesWorker(attempt) || attempt.status === 'stopping')) throw noCurrentAssignment()
      const events = (await this.ctx.sessionQuery.readSession(worker.id)).events
      const input = events.find(event => event.type === 'user/message' && event.data.id === latest(task).messageId)
      if (input === undefined) throw new ToolArgsError(['Assignment input has not been consumed'])
      const brief = events.find(event => event.type === 'user/message' && event.data.id === latest(task).briefId
        && event.data.source.kind === 'muse-coordination' && event.data.source.purpose === 'assignment'
        && event.data.source.taskId === task.id && event.data.source.revision === revision)
      if (brief === undefined) throw new ToolArgsError(['The current revision coordination brief has not been consumed'])
      if (laterHumanInput(attempt, events) !== undefined && this.ordinaryProgress(task, worker.session, input, events) === undefined) {
        throw new ToolArgsError(['Worker input changed; inspect and reconcile this task from Main before reporting it'])
      }
      const assertWatchReport = () => {
        if (!watchReport) return
        const boundary = this.ctx.agents.turnBoundaryOf(worker.session)
        const lookup = this.ctx.get('jubianNativeWatchRunForNotice')
        const latestInput = this.reconciliationInput.stateOf(worker.session)
        if (lookup === undefined || this.workerReserved(worker.id, task.id)
          || latestInput.brief?.id !== attempt.briefId || latestInput.humanId !== attempt.messageId
          || !completedWatchRunMatches(events, brief.seq, attempt.report.throughSeq, boundary, callId, id => lookup(worker, id))) {
          throw noCurrentAssignment()
        }
      }
      assertWatchReport()
      if (candidate && !attempt.humanReview) throw new ToolArgsError(['本任务不是人工终审候选，请按原交付规则报告。'])
      if (attempt.humanReview && outcome === 'completed') {
        const review = attempt.humanReview
        let verified = false
        let issue = '版本未核实。先核对同集来源记录、当前字幕音轨与同版草稿，仅补缺项，不重购或用旧版覆盖。'
        if (candidate?.video && candidate.draft && !events.some(event => event.seq > input.seq && event.type === 'deliverables/presented')) {
          try {
            verified = await this.ctx.serial('deliverables/verify-human-candidate', { ...candidate, episode: review.episode },
              attempt.cwd, review.project, this.lifetime.signal) === true
          } catch (error) {
            this.lifetime.signal.throwIfAborted()
            if (error instanceof Error && error.name === 'CandidateEvidenceError') issue = error.message
          }
        }
        if (!verified) outcome = 'blocked'
        summary = (verified ? '同集工作成片和草稿已核实，待本人终审，未归档。'
          : !candidate?.video || !candidate.draft ? '缺少工作成片或草稿路径。沿用本集已有文件，补齐两个路径，不重渲。'
            : issue).slice(0, this.config.summaryChars)
      } else if (outcome === 'completed') await this.ctx.serial('deliverables/validate-completion', events, brief.seq, latest(task).cwd, {
        ...attempt.unattendedProduction && attempt.production && attempt.production.stage !== 'candidate'
          ? { intermediateStage: true as const } : {},
        originalMessages: async () => (await this.humanInputs(task)).map(source => source.message),
        session: worker.session,
        signal: this.lifetime.signal,
      })
      const files = events.flatMap(event => event.seq > input.seq && event.type === 'deliverables/presented' ? event.data.files : [])
      await this.ctx.sessions.flush(worker.session)
      assertWatchReport()
      const watch = attempt.production && outcome === 'blocked' && this.unattendedWatch.stateOf(worker.session)
      return this.save(revise(task, { status: 'finishing', issue: null, report: {
        ...candidate && outcome === 'completed' ? { candidate } : {},
        outcome, summary, files, throughSeq: events.reduce((_seq, event) => event.seq, input.seq),
      }, ...attempt.production ? { production: { ...attempt.production,
        ...workClock(events.filter(event => event.seq > brief.seq)),
        watchPending: !!watch && watch.brief?.id === attempt.briefId && watch.submissions.length > 0,
        ...watchReport && attempt.production.ended !== undefined ? {
          cloudWaitMs: Math.max(0, Date.now() - attempt.production.ended),
        } : {},
      } } : {} }))
    })
  }

  private presetOf(agent: Agent): string | undefined {
    const registry = this.ctx.get('agentPresets')
    return registry === undefined ? agent.session.header.agentPreset : registry.composedPreset(agent.ctx)
  }

  private ordinaryProgress(
    task: CoordinationTask, session: Session, input: SessionEvent, events: readonly SessionEvent[],
  ): ProgressRead | undefined {
    const attempt = latest(task)
    const worker = this.ctx.agents.get(attempt.sessionId)
    if (this.config.unattended || attempt.unattendedProduction || attempt.production || attempt.humanReview
      || attempt.reconciliation || attempt.redispatch || attempt.attention || attempt.changedInputSeq !== undefined
      || !['accepted', 'running', 'finishing', 'needs-report'].includes(attempt.status) || task.title.startsWith('【只读审片】')
      || worker?.session !== session || worker.id === task.owner || session.header.origin === 'subagent' || session.header.cwd !== attempt.cwd
      || this.presetOf(worker) !== this.config.workerPreset || this.ctx.workspaceRegistry.archivedSessionIds.includes(worker.id)
      || input.type !== 'user/message' || input.data.source.kind !== 'user' || 'principal' in input.data.source
      || input.data.id !== attempt.messageId || attempt.forwardedIds.at(-1) !== attempt.messageId) return
    const { brief, humanSeq, humanId } = this.reconciliationInput.stateOf(session)
    if (brief?.id !== attempt.briefId || brief.taskId !== task.id || brief.revision !== attempt.revision || humanSeq === null
      || humanSeq <= input.seq || session.seq - 1 !== events.at(-1)?.seq
      || this.unattendedWatch.stateOf(session).submissions.length) return
    if (!events.some(event => event.seq < input.seq && event.type === 'user/message' && event.data.id === brief.id
      && event.data.source.kind === 'muse-coordination' && event.data.source.form === 'relay' && event.data.source.purpose === 'assignment'
      && event.data.source.sender === task.owner && event.data.source.taskId === task.id && event.data.source.revision === attempt.revision)
      || !events.some(event => event.seq === humanSeq && event.type === 'user/message' && event.data.id === humanId)) return
    if (events.some(event => event.seq > input.seq && (progressBoundaries.has(event.type)
      || event.type === 'user/message' && (event.data.source.kind === scheduleSource
        || event.data.source.kind === 'user' && !progressInquiry(event.data))))) return
    return { session, seq: session.seq }
  }

  /** The current native owner message for a personal-review batch, ignoring progress inquiries. */
  private reviewSource(events: readonly SessionEvent[]): SessionEvent | undefined {
    const source = events.findLast(event => event.type === 'user/message' && this.dispatchSource(event) && !progressInquiry(event.data))
    if (source?.type === 'user/message' && source.data.source.kind === 'user' && !('principal' in source.data.source)
      && !events.some(event => event.seq > source.seq && event.type === 'working-directory/change')) return source
  }

  private pendingReviewChange(main: Agent): boolean {
    return [...main.inbox.nextTurn, ...main.inbox.nextStep].some(message => message.source.kind === scheduleSource
      || message.source.kind === 'user' && ('principal' in message.source || !progressInquiry(message)))
  }

  private reviewSelectionSeq(events: readonly SessionEvent[]): number | undefined {
    return events.findLast(event => event.type === 'jubian/video-selection' || event.type === 'model/selection')?.seq
  }

  private async reviewAdmission(
    main: Agent, request: DispatchRequest, exec: NonNullable<ReturnType<typeof readReviewDispatch>>,
  ): Promise<ReviewAdmission | undefined> {
    const episode = request.humanReviewEpisode
    if (main.status !== 'running' || episode === undefined
      || !Number.isSafeInteger(episode) || request.taskId || request.sessionId || request.production || this.config.unattended
      || this.config.taskRoot || this.config.workerPreset !== 'short-drama' || exec.signal.aborted || this.pendingReviewChange(main)) return
    const { events, session } = await this.ctx.sessionQuery.readSession(main.id)
    const source = this.reviewSource(events)
    const turn = events.findLast(event => event.type === 'assistant/message' || event.type === 'turn/start' || event.type === 'turn/end')
    if (source?.type !== 'user/message' || turn?.type !== 'assistant/message' || turn.seq <= source.seq
      || !turn.data.message.content.some(block => block.type === 'tool-call' && block.id === exec.rootCallId
        && block.name === 'coordinator_dispatch')) return
    if (this.list(main.id).some(task => task.attempts.some(item => item.key === request.key)
      || latest(task).sourceSeq === source.seq && latest(task).reviewBasis)) return
    const directory = this.inputDirectory(session.cwd ?? null, events, source.seq)
    if (!directory || request.cwd && !await sameDirectory(directory, request.cwd)) return
    const cwd = request.cwd ?? await shortDramaProjectDirectory(directory, source.data) ?? directory
    const candidate = await reviewBatchCandidate(cwd, source.data)
    if (!candidate || episode < candidate.basis.firstEpisode || episode > candidate.basis.lastEpisode) return
    const { wording, basis } = candidate
    const selectionSeq = this.reviewSelectionSeq(events)
    if (wording.kind === 'ambiguous') {
      const llm = this.ctx.get('llm')
      if (!llm || this.pendingReviewChange(main)) return
      const { provider, model } = turn.data.message.source
      const routeKey = JSON.stringify([provider, model, selectionSeq])
      let check = this.reviewChecks.get(main.session)
      if (check?.basis.sourceId !== basis.sourceId) check = undefined
      if (check && (check.basis.project !== basis.project || check.basis.projectDir !== basis.projectDir)) return
      const retry = check?.state.verdict === 'unavailable' || check?.state.verdict === 'verified' && check.routeKey !== routeKey
      if (!check || retry && turn.seq > check.turnSeq && check.attempts < 2) {
        const signal = AbortSignal.any([exec.signal, this.lifetime.signal, AbortSignal.timeout(12000)])
        if (signal.aborted) return
        const state: ReviewCheck['state'] = {}
        const result = checkWorkArrangement(llm, { provider, model, sessionId: main.id }, wording, signal).then((verdict) => {
          state.verdict = verdict
          return verdict
        })
        check = { basis, routeKey, state, result, attempts: (check?.attempts ?? 0) + 1, turnSeq: turn.seq }
        this.reviewChecks.set(main.session, check)
      }
      if (check.routeKey !== routeKey || await check.result !== 'verified') return
    }
    return { basis, sourceSeq: source.seq, selectionSeq }
  }

  private async reviewBatch(cwd: string, source: UserMessage, admitted: Assignment | undefined, prepared: BatchBasis | undefined) {
    if (!admitted) {
      if (prepared?.sourceId !== source.id) return establishReviewBatch(cwd, source)
      const current = await personalReviewProject(cwd)
      if (current?.id === prepared.project && current.path === prepared.projectDir) return prepared
      return
    }
    const { reviewBasis, humanReview } = admitted
    if (reviewBasis?.sourceId !== source.id || !humanReview) return
    const binding = await personalReviewProject(cwd)
    if (binding?.id !== humanReview.project || binding.path !== reviewBasis.projectDir) return
    return { ...reviewBasis, project: humanReview.project }
  }

  private async queuedReview(task: CoordinationTask, humanReview: NonNullable<Assignment['humanReview']>): Promise<(() => boolean) | undefined> {
    const { sourceSeq, reviewBasis, cwd, videoKey } = latest(task)
    const history = await this.ctx.sessionQuery.readSession(task.owner)
    const source = this.reviewSource(history.events)
    if (source?.type !== 'user/message' || source.seq !== sourceSeq) return
    const video = history.events.findLast(event => event.seq > sourceSeq && event.type === 'jubian/video-selection')
    if (video?.type === 'jubian/video-selection' && video.data.selection.key !== videoKey) return
    if (reviewBasis) {
      if (source.data.id !== reviewBasis.sourceId) return
      const binding = await personalReviewProject(cwd)
      if (binding?.id !== humanReview.project || binding.path !== reviewBasis.projectDir) return
    } else if (await reviewBatchProject(cwd, source.data, humanReview.episode) !== humanReview.project) return
    const through = history.events.at(-1)?.seq
    return () => {
      if (this.ctx.workspaceRegistry.archivedSessionIds.includes(task.owner)) return false
      const main = this.ctx.agents.get(task.owner)
      return !main || main.session.seq - 1 === through && !this.pendingReviewChange(main)
    }
  }

  private dispatchSource(event: SessionEvent): boolean {
    return event.type === 'user/message'
      && (event.data.source.kind === 'user' || (this.config.unattended && event.data.source.kind === scheduleSource))
  }

  private queuedProgress(task: CoordinationTask, events: readonly SessionEvent[]): (() => boolean) | undefined {
    const attempt = latest(task)
    const main = this.ctx.agents.get(task.owner)
    const worker = this.ctx.agents.get(attempt.sessionId)
    const recent = events.findLast(event => this.dispatchSource(event))
    const original = events.findLast(event => event.type === 'user/message' && this.dispatchSource(event) && !progressInquiry(event.data))
    if (attempt.status !== 'dispatching' || !attempt.queuedForWorker || attempt.createSession || !attempt.unattendedProduction
      || attempt.production?.stage !== 'check' || attempt.production.started !== undefined || attempt.sourceCwd !== attempt.cwd
      || attempt.redispatch || attempt.attention || attempt.changedInputSeq !== undefined || !main || !worker
      || this.presetOf(main) !== this.config.mainPreset || this.presetOf(worker) !== this.config.workerPreset
      || worker.session.header.cwd !== attempt.cwd || this.reconciliationInput.stateOf(worker.session).humanId !== null
      || main.session.seq - 1 !== events.at(-1)?.seq || events.some(event => event.seq > attempt.sourceSeq
        && (progressBoundaries.has(event.type) || event.type === 'user/message' && event.data.source.kind === scheduleSource))
      || recent?.type !== 'user/message' || !progressInquiry(recent.data)
      || original?.type !== 'user/message' || original.seq !== attempt.sourceSeq || !requestsUnattendedProduction(original.data)) return
    const mainSeq = main.session.seq
    const workerSeq = worker.session.seq
    return () => main.session.seq === mainSeq && worker.session.seq === workerSeq
      && [main, worker].every(agent => this.ctx.agents.get(agent.id) === agent && agent.session.header.origin !== 'subagent'
        && !this.ctx.workspaceRegistry.archivedSessionIds.includes(agent.id)
        && ![...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(input => input.source.kind === 'user' || input.source.kind === scheduleSource))
  }

  private taskFolder(id: CoordinationTaskId): string | undefined {
    return this.config.taskRoot === undefined ? undefined : join(this.config.taskRoot, id)
  }

  private owned(owner: SessionId, id: CoordinationTaskId): CoordinationTask {
    const task = this.table.get(id)
    if (task === undefined || task.owner !== owner) throw new ToolArgsError(['Task does not belong to this Main Session'])
    return task
  }

  private liveJobs(owner: SessionId) {
    return this.ctx.jobs.list(owner).filter(job => job.owner === owner && ['running', 'stopping'].includes(job.status))
  }

  private executionTree(root: Agent): Agent[] {
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) return [root]
    return this.ctx.agents.list().filter((candidate) => {
      if (candidate === root) return true
      try { return subagents.rootOf(candidate) === root }
      catch (error) {
        if (error instanceof SubagentError && error.code === 'UNAUTHORIZED') return false
        throw error
      }
    })
  }

  private async descendantIds(root: Agent): Promise<SessionId[]> {
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined) return []
    const descendants = await subagents.listDescendants(root.id, this.lifetime.signal)
    if (descendants.some(entry => entry.kind === 'diagnostic')) throw new Error('Execution subtree is unavailable; inspect before completing or reusing it')
    return descendants.map(entry => entry.id)
  }

  private treeBusy(worker: Agent): boolean {
    return this.executionTree(worker).some(member => member.status !== 'idle' || this.liveJobs(member.id).length > 0)
      || (this.ctx.get('subagents')?.hasTreeWork(worker) ?? false)
  }

  private followTree(worker: Agent): void {
    const subagents = this.ctx.get('subagents')
    if (subagents === undefined || this.treeWaits.has(worker) || !subagents.hasTreeWork(worker)) return
    const waiting = this.optional(subagents.waitForTreeWork(worker)).then((result) => {
      this.treeWaits.delete(worker)
      if (result.kind === 'value') this.background(() => this.settleWorker(worker))
    }, (error: unknown) => {
      this.treeWaits.delete(worker)
      this.background(async () => {
        for (const [, task] of this.table.entries()) {
          if (latest(task).sessionId === worker.id && reservesWorker(latest(task))) {
            await this.publish(revise(task, { status: 'interrupted', issue: `Execution subtree settlement failed: ${String(error)}` }))
          }
        }
      })
    })
    this.treeWaits.set(worker, waiting)
  }

  private async settleAllWorkers(): Promise<void> {
    for (const [, task] of this.table.entries()) {
      if (!reservesWorker(latest(task))) continue
      const worker = this.ctx.agents.get(latest(task).sessionId)
      if (worker !== undefined) await this.settleWorker(worker)
    }
    if (this.config.unattended) await this.startNext()
  }

  private busy(sessionId: SessionId): boolean {
    const agent = this.ctx.agents.get(sessionId)
    const members = agent === undefined ? [] : this.executionTree(agent)
    return (agent !== undefined && (this.ctx.get('subagents')?.hasTreeWork(agent) ?? false))
      || members.some(member => member.status === 'running' || member.inbox.nextTurn.length > 0 || member.inbox.nextStep.length > 0
      || this.liveJobs(member.id).length > 0) || this.liveJobs(sessionId).length > 0
  }

  private async settleRelated(agent: Agent): Promise<void> {
    const seen = new Set<Agent>()
    for (const [, task] of this.table.entries()) {
      if (!reservesWorker(latest(task))) continue
      const worker = this.ctx.agents.get(latest(task).sessionId)
      if (worker === undefined || seen.has(worker)) continue
      seen.add(worker)
      if (this.executionTree(worker).includes(agent)) await this.settleWorker(worker)
    }
  }

  /** @param busyMessage - Caller-specific next step reported when the Session or its execution tree is busy. */
  private async requireReusable(id: SessionId, mainId: SessionId, busyMessage: string, allowWaiting = false) {
    const snapshot = await this.ctx.sessionQuery.readSession(id)
    const selected = snapshot.events.findLast(event => event.type === 'agent-preset/selected')
    const preset = selected?.type === 'agent-preset/selected' ? selected.data.agentPreset : snapshot.session.agentPreset
    if (id === mainId || preset === this.config.mainPreset || snapshot.session.origin === 'subagent'
      || (!allowWaiting && this.ctx.workspaceRegistry.archivedSessionIds.includes(id))) throw new ToolArgsError(['Target is not an available ordinary execution Session'])
    if (!allowWaiting && !(await this.quiescent(id))) throw new ToolArgsError([busyMessage])
    return snapshot.session
  }

  /**
   * Whether a Session's execution tree has no running turn, pending input or live job, including jobs of
   * runtime descendants that are no longer live.
   * @throws when its subagent descendants cannot be listed.
   */
  private async quiescent(id: SessionId): Promise<boolean> {
    const worker = this.ctx.agents.get(id)
    return !this.busy(id) && (worker === undefined || !(await this.descendantIds(worker)).some(child => this.liveJobs(child).length > 0))
  }

  /** Bind every original requirement to a delivery identity before it can be sent. */
  private async forwardedIdentities(task: CoordinationTask, last: MessageId): Promise<MessageId[]> {
    const originals = await this.humanInputs(task)
    return originals.map((_message, index) => index === originals.length - 1 ? last : createUserMessage({ content: [], source: { kind: 'user' } }).id)
  }

  private async humanInputs(task: CoordinationTask): Promise<{
    message: UserMessage
    sessionId: SessionId
    seq: number
    cwd: string | null
  }[]> {
    const owner = await this.ctx.sessionQuery.readSession(task.owner)
    const result: { message: UserMessage; sessionId: SessionId; seq: number; cwd: string | null }[] = []
    for (const [index, attempt] of task.attempts.entries()) {
      // An automatic re-dispatch repeats its predecessors' inputs and adds none.
      if (attempt.redispatch !== undefined) continue
      const source = owner.events.find(event => event.seq === attempt.sourceSeq)
      if (source?.type !== 'user/message' || (source.data.source.kind !== 'user' && source.data.source.kind !== scheduleSource)
        || 'principal' in source.data.source) {
        throw new ToolContextUnavailableError('Original verified Main human request is unavailable')
      }
      result.push({ message: source.data, sessionId: task.owner, seq: source.seq,
        cwd: this.inputDirectory(owner.session.cwd ?? attempt.sourceCwd, owner.events, source.seq) })
      const reconciliation = attempt.reconciliation
      if (reconciliation === undefined) continue
      const previous = task.attempts[index - 1]
      if (previous === undefined || previous.sessionId !== attempt.sessionId) throw new ToolContextUnavailableError('Reconciled worker history has no matching predecessor')
      const worker = await this.ctx.sessionQuery.readSession(attempt.sessionId)
      const start = worker.events.find(event => event.type === 'user/message' && event.data.id === previous.messageId)
      const end = worker.events.find(event => event.type === 'user/message' && event.seq === reconciliation.humanSeq
        && event.data.id === reconciliation.humanMessageId && event.data.source.kind === 'user')
      if (start === undefined || end === undefined || end.seq > reconciliation.throughSeq) {
        throw new ToolContextUnavailableError('Original reconciled worker human input is unavailable')
      }
      for (const event of worker.events) {
        if (event.type === 'user/message' && event.data.source.kind === 'user'
          && event.seq > start.seq && event.seq <= reconciliation.humanSeq) {
          if ('principal' in event.data.source) throw new ToolContextUnavailableError('Cross-owner worker input cannot be reconciled into a local owner task')
          result.push({ message: event.data, sessionId: attempt.sessionId, seq: event.seq,
            cwd: this.inputDirectory(worker.session.cwd ?? attempt.cwd, worker.events, event.seq) })
        }
      }
    }
    return result
  }

  private inputDirectory(initial: string | null, events: readonly SessionEvent[], throughSeq: number): string | null {
    let directory = initial
    for (const event of events) {
      if (event.seq > throughSeq) break
      if (event.type === 'working-directory/change') directory = event.data.cwd
    }
    return directory
  }

  private requireNotes(request: { readonly instructions: string; readonly reason: string }): void {
    if ([request.instructions, request.reason].some(value => value.length > this.config.noteChars)) {
      throw new ToolArgsError([`instructions and reason are routing notes of at most ${this.config.noteChars} characters each; the human messages are already forwarded verbatim`])
    }
  }

  private reconciliationGuard(exec: Readonly<ToolExecution>): ToolGuardDenial | undefined {
    const worker = exec.agent
    if (worker === undefined || reconciliationReads.has(exec.name)) return undefined
    const state = this.reconciliationInput.stateOf(worker.session)
    for (const [, task] of this.table.entries()) {
      const attempt = latest(task)
      if (attempt.sessionId !== worker.id || attempt.reconciliation === undefined || !reservesWorker(attempt)
        || state.humanId !== attempt.messageId || state.brief?.id !== attempt.briefId
        || state.brief.taskId !== task.id || state.brief.revision !== attempt.revision) continue
      const error = new ToolContextUnavailableError('Task reconciliation permits only local file reads, existing-file presentation, and coordinator_report. Report missing work to Main; do not repeat business actions.')
      return { reason: error.message, info: { name: error.name, code: error.code } }
    }
    return undefined
  }

  /**
   * Recognize the current explicitly unattended assignment or its actively leased original watcher.
   * @param agent - The live Host tool execution owner, including a child of the assigned worker.
   * @returns Whether this task still owns the original request and the current work.
   */
  isUnattendedProduction(agent: Agent): boolean {
    const root = this.executionRoot(agent)
    return this.ctx.agents.get(root.id) === root && this.hasUnattendedProductionAssignment(root, true)
  }

  /**
   * Fence a fresh video payment to the current ordinary worker assignment and its owner's changes.
   * @param agent - Current native execution subject.
   * @param target - Provider-verified project and episode.
   * @param checkOwner - The video tool's live restriction check for the durable owner and source sequence.
   * @returns Independent input or the exact active assignment, with unsafe changes blocked.
   */
  async videoPaymentFence(
    agent: Agent, target: CoordinatedVideoTarget, checkOwner: CheckCoordinatedVideoOwner,
  ): Promise<CoordinatedVideoFence> {
    const blocked = (reason: string): CoordinatedVideoFence => ({ kind: 'blocked', reason })
    const worker = this.executionRoot(agent)
    const state = this.reconciliationInput.stateOf(worker.session)
    const brief = state.brief
    if (!brief) {
      if ([...this.table.entries()].some(([, task]) => latest(task).sessionId === worker.id && reservesWorker(latest(task)))) {
        return blocked('无法核实当前制作会话已消费的原派工。')
      }
      return { kind: 'direct' }
    }
    const task = this.table.get(brandString<CoordinationTaskId>(brief.taskId))
    if (!task || task.owner !== brief.sender) return blocked('无法核实原派工及主会话身份。')
    const attempt = latest(task)
    if (state.humanNative && state.humanId && state.humanSeq !== null && state.humanSeq > brief.seq
      && !task.attempts.some(item => item.sessionId === worker.id && item.forwardedIds.some(id => id === state.humanId))) {
      return { kind: 'direct', sourceId: state.humanId }
    }
    if (this.config.unattended || attempt.production) return { kind: 'managed' }
    const active = () => {
      const current = this.table.get(task.id)
      const currentAttempt = current && latest(current)
      const input = this.reconciliationInput.stateOf(worker.session)
      return currentAttempt !== undefined && this.ctx.agents.get(worker.id) === worker
        && currentAttempt.sessionId === worker.id && currentAttempt.revision === brief.revision
        && currentAttempt.sourceSeq === attempt.sourceSeq && currentAttempt.briefId === brief.id
        && currentAttempt.messageId === attempt.messageId && input.brief?.id === brief.id
        && input.humanNative && input.humanId === attempt.messageId
        && currentAttempt.forwardedIds.at(-1) === attempt.messageId
        && !currentAttempt.queuedForWorker && !currentAttempt.reconciliation && !currentAttempt.attention
        && ['dispatching', 'accepted', 'running'].includes(currentAttempt.status)
        && !this.ctx.workspaceRegistry.archivedSessionIds.includes(worker.id)
    }
    if (!active()) return blocked('原派工已停止、变更或无法核实，不能发新视频订单。')
    if (attempt.humanReview && (attempt.humanReview.project !== target.scriptId
      || attempt.humanReview.episode !== target.episode || !await sameDirectory(attempt.cwd, target.projectDir))) {
      return blocked('本制作会话只负责已分派的原项目及集号，其他集保留原预览与原任务。')
    }
    const ownerCurrent = await checkOwner(task.owner, attempt.sourceSeq)
    if (!ownerCurrent || !active() || this.lifetime.signal.aborted || this.ctx.workspaceRegistry.archivedSessionIds.includes(task.owner)) {
      return blocked('原主会话的最新停改、分工或费用限制已影响本次制作，按其最新指令核对原单及任务，暂不新增付费。')
    }
    return { kind: 'assigned', identity: JSON.stringify([task.owner, task.id, attempt.revision, brief.id, attempt.messageId]) }
  }

  /**
   * Recognize the first model step of a leased production assignment before the Agent logs its claimed inputs.
   * @param agent - Live execution Agent about to enter a model step.
   * @param messages - Original messages claimed by the Host for this step.
   * @returns Whether the step claims the exact current assignment and its owner input.
   */
  isUnattendedProductionStep(agent: Agent, messages: readonly UserMessage[]): boolean {
    if (this.ctx.agents.get(agent.id) !== agent) return false
    const human = messages.findLast(message => message.source.kind === 'user')
    if (human === undefined || 'principal' in human.source) return false
    return [...this.table.entries()].some(([, task]) => {
      const attempt = latest(task)
      if (attempt.sessionId !== agent.id || attempt.unattendedProduction !== true || !reservesWorker(attempt)
        || attempt.messageId !== human.id) return false
      return messages.some(({ id, source }) => id === attempt.briefId
        && source.kind === 'muse-coordination' && source.form === 'relay' && source.purpose === 'assignment'
        && source.sender === task.owner && source.taskId === task.id && source.revision === attempt.revision)
    })
  }

  private executionRoot(agent: Agent): Agent {
    let root = agent
    const subagents = agent.session.header.origin === 'subagent' ? this.ctx.get('subagents') : undefined
    try { if (subagents !== undefined) root = subagents.rootOf(agent) }
    catch (error) {
      // A delegated Agent whose runtime owner is gone belongs to no assigned tree; it is checked as its own root.
      if (!(error instanceof SubagentError && error.code === 'UNAUTHORIZED')) throw error
    }
    return root
  }

  private hasUnattendedProductionAssignment(root: Agent, includeWatch = false): boolean {
    const state = this.reconciliationInput.stateOf(root.session)
    return [...this.table.entries()].some(([, task]) => {
      const attempt = latest(task)
      if (attempt.sessionId !== root.id || attempt.unattendedProduction !== true
        || state.humanId !== attempt.messageId || state.brief?.id !== attempt.briefId) return false
      return reservesWorker(attempt) || (includeWatch && this.matchesUnattendedWatch(root, task, attempt))
    })
  }

  private matchesUnattendedWatch(worker: Agent, task: CoordinationTask, attempt: Assignment): boolean {
    if (attempt.status !== 'blocked' || attempt.report?.outcome !== 'blocked' || this.workerReserved(worker.id, task.id)) return false
    const lookup = this.ctx.get('jubianNativeWatchRunForNotice')
    if (lookup === undefined) return false
    const { openTurnStartSeq } = this.ctx.agents.turnBoundaryOf(worker.session)
    const blockedSeq = attempt.report.throughSeq
    if (openTurnStartSeq === null || openTurnStartSeq <= blockedSeq) return false
    const { brief, notices, submissions } = this.unattendedWatch.stateOf(worker.session)
    if (brief?.id !== attempt.briefId || brief.taskId !== task.id || brief.revision !== attempt.revision) return false
    return notices.some((id) => {
      const runId = lookup(worker, id)
      return submissions.some(submission => submission.runId === runId && submission.seq <= blockedSeq)
    })
  }

  /** Deny `humanTools` to every member of an assigned worker's execution tree while unattended; the Main role denies its own. */
  private unattendedGuard(exec: Readonly<ToolExecution>): ToolGuardDenial | undefined {
    const agent = exec.agent
    if (agent === undefined || !this.config.humanTools.includes(exec.name)) return undefined
    const root = this.executionRoot(agent)
    const assigned = this.config.unattended
      ? [...this.table.entries()].some(([, task]) => latest(task).sessionId === root.id && reservesWorker(latest(task)))
      : this.hasUnattendedProductionAssignment(root)
    if (!assigned) return undefined
    const error = new ToolContextUnavailableError('This run is unattended and nobody answers questions. Decide from the request, or call coordinator_report with outcome blocked or needs-input and the question in summary.')
    return { reason: error.message, info: { name: error.name, code: error.code } }
  }

  /** @param reconciliation - The latest revision's recorded worker input and log position. */
  private async deliverReconciliation(task: CoordinationTask, reconciliation: Reconciliation): Promise<CoordinationTask> {
    const attempt = latest(task)
    const resolved = await this.ctx.sessionController.resolveAgent(attempt.sessionId)
    if ('error' in resolved) throw resolved.error
    const worker = resolved.agent
    const log = await this.ctx.sessionQuery.readSession(worker.id)
    const pending = [...worker.inbox.nextTurn, ...worker.inbox.nextStep].some(message => message.id === attempt.briefId)
    const consumed = log.events.some(event => event.type === 'user/message' && event.data.id === attempt.briefId)
    const received = pending || consumed || log.events.some(event => event.type === 'agent/inbox/spliced'
      && event.data.inserted.some(message => message.id === attempt.briefId))
    if (received) {
      if (this.reconciliationInput.stateOf(worker.session).humanId !== reconciliation.humanMessageId) {
        if (pending) worker.inbox.remove(attempt.briefId)
        await this.ctx.sessions.flush(worker.session)
        const interrupted = revise(task, { status: 'interrupted', report: null,
          issue: 'Worker human input changed after the retained reconciliation. Its old pending brief was removed without waking it; unrelated work was preserved.' })
        await this.publish(interrupted)
        return interrupted
      }
      if (pending) worker.wakePending?.(attempt.briefId)
      return this.save(revise(task, { status: consumed ? 'running' : pending ? 'accepted' : 'interrupted',
        issue: pending || consumed ? null : 'A durable reconciliation receipt exists but is not pending or consumed; nothing was resent.' }))
    }
    const descendants = await this.descendantIds(worker)
    const current = await this.ctx.sessionQuery.readSession(worker.id)
    if (current.events.at(-1)?.seq !== reconciliation.throughSeq || worker.session.seq - 1 !== reconciliation.throughSeq
      || this.busy(worker.id) || this.treeBusy(worker)
      || descendants.some(id => this.liveJobs(id).length > 0)) {
      throw new ToolArgsError(['Worker changed or became busy after reconciliation intent was saved; inspect it before continuing'])
    }
    const anchor = current.events.findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
    if (anchor?.type !== 'user/message' || anchor.data.id !== reconciliation.humanMessageId || anchor.seq !== reconciliation.humanSeq) {
      throw new ToolArgsError(['Worker human input changed; read its history again'])
    }
    worker.followup({ ...createUserMessage({
      source: { kind: 'muse-coordination', form: 'relay', purpose: 'assignment', sender: task.owner, taskId: task.id, revision: attempt.revision },
      content: [{ type: 'text', text: `Main Session reconciliation ${task.id}, revision ${attempt.revision}.\nGoal: ${task.title}\nReason: ${attempt.reason}\nInspection note: ${attempt.instructions}\nVerified existing human input: message ${reconciliation.humanMessageId}, seq ${reconciliation.humanSeq}; history recorded through seq ${reconciliation.throughSeq}. The human message remains in this original Session and is not being resent.\n${attempt.warnings?.[0] ? attempt.warnings[0] + '\n' : ''}Only inspect the existing work and report its actual state. Do not repeat downloads, generation, writing or any other business action. Do not broaden the human request. Judge whether human messages after the original assignment belong to this goal; work for an unrelated request is not this task's delivery. Missing work must be reported as blocked or needs-input; Main routes any further work. Use present only to declare already existing final files, then call coordinator_report with this exact task id and revision. Completion is not human acceptance.\n` }],
    }), id: attempt.briefId })
    await this.ctx.sessions.flush(worker.session)
    return this.save(revise(task, { status: 'accepted', issue: null }))
  }

  /**
   * Find or register the Workspace that owns a worker directory.
   * Paid generation and restart recovery accept only Workspace members, and a member's cwd must equal its
   * Workspace path, so a worker in a task or project folder needs that folder registered. Registration is
   * idempotent per canonical path; a folder that cannot be registered keeps the previous cwd-only creation.
   * @param cwd - The worker directory.
   * @returns The owning Workspace, or undefined when the folder cannot be registered.
   */
  private async workerWorkspace(cwd: string) {
    const existing = this.ctx.workspaceRegistry.list().find(candidate => candidate.path === cwd)
    if (existing !== undefined) return existing
    try { return await this.ctx.workspaceRegistry.create(cwd) } catch { return undefined }
  }

  private async attachWorkerWorkspace(worker: Agent, cwd: string): Promise<void> {
    const registry = this.ctx.workspaceRegistry
    const workspace = registry.list().find(candidate => candidate.path === cwd) ?? await registry.create(cwd)
    if (workspace.sessionIds.includes(worker.id)) return
    await workspace.attachSession(worker.id)
  }

  /**
   * Register the folder of an existing worker that no Workspace owns, so it can submit paid generation.
   * @param worker - The live worker Agent.
   */
  private async ensureWorkerWorkspace(worker: Agent): Promise<void> {
    if (this.ctx.workspaceRegistry.list().some(candidate => candidate.sessionIds.includes(worker.id))) return
    const cwd = worker.session.header.cwd
    if (cwd === undefined) return
    try { await this.attachWorkerWorkspace(worker, cwd) } catch { /* keep the cwd-only worker */ }
  }

  private async deliver(task: CoordinationTask): Promise<CoordinationTask> {
    let attempt = latest(task)
    let progressCurrent: (() => boolean) | undefined
    let review: { current: () => boolean; humanReview: NonNullable<Assignment['humanReview']> } | undefined
    const changed = '主会话指令已变更，保留已有进度，不执行旧队列。'
    const blocked = async (issue: string) => {
      await this.publish(revise(task, { status: 'blocked', issue, queuedForWorker: false }))
      return this.owned(task.owner, task.id)
    }
    const reviewChanged = '主会话指令或项目已改变，暂停旧批次。'
    const humanReview = attempt.humanReview
    if (humanReview) {
      const current = await this.queuedReview(task, humanReview)
      if (!current?.()) return blocked(reviewChanged)
      review = { current, humanReview }
    }
    if (attempt.production) {
      if (process.env.MUSE_UNATTENDED_QUEUE !== '1') return blocked('无人值守调度未启用。')
      const tasks = new Map(this.list(task.owner).map(item => [item.id, item]))
      const invalid = await invalidInput(attempt, tasks)
      if (invalid) return blocked('前置任务或文件不可用，仅暂停依赖工序：' + invalid)
      const history = await this.ctx.sessionQuery.readSession(task.owner)
      if (history.events.findLast(event => this.dispatchSource(event))?.seq !== attempt.sourceSeq) {
        progressCurrent = this.queuedProgress(task, history.events)
        if (!progressCurrent?.()) return blocked(changed)
      }
      task = await this.save(revise(task, { production: { ...attempt.production, started: attempt.production.started ?? Date.now() } }))
      attempt = latest(task)
    }
    if (attempt.queuedForWorker) {
      const header = await this.requireReusable(attempt.sessionId, task.owner, 'Worker has become busy', true)
      const predecessor = task.attempts.at(-2)
      if (attempt.redispatch && predecessor?.sessionId === attempt.sessionId) {
        const later = laterHumanInput(predecessor, (await this.ctx.sessionQuery.readSession(attempt.sessionId)).events)
        if (later) {
          const issue = 'The retained worker received new human input while waiting. Inspect it before continuing this task.'
          await this.publish(revise(task, { status: 'interrupted', queuedForWorker: false,
            changedInputSeq: later.seq, issue, attention: { reason: issue, at: Date.now() } }))
          return this.owned(task.owner, task.id)
        }
      }
      if (progressCurrent && [...this.table.entries()].some(([key, assigned]) => {
        const watched = latest(assigned)
        return key !== task.id && watched.sessionId === attempt.sessionId && watched.status === 'blocked'
          && watched.unattendedProduction === true && watched.production?.watchPending === true
      })) return blocked(changed)
      if (this.ctx.workspaceRegistry.archivedSessionIds.includes(attempt.sessionId) || header.cwd !== attempt.cwd) {
        if (progressCurrent) return blocked(changed)
        task = await this.save(revise(task, { sessionId: SessionId(`session-${randomUUID()}`), createSession: true, queuedForWorker: false,
          warnings: [...attempt.warnings ?? [], '排队期间原工作区或会话状态发生变化，改在任务原目录派发。'],
          briefId: createUserMessage({ content: [], source: { kind: 'user' } }).id,
          forwardedIds: await this.forwardedIdentities(task, attempt.messageId) }))
      } else {
        if (this.workerReserved(attempt.sessionId, task.id) || !await this.quiescent(attempt.sessionId)) return task
        task = await this.save(revise(task, { queuedForWorker: false }))
      }
      attempt = latest(task)
    }
    let worker = this.ctx.agents.get(attempt.sessionId)
    if (worker === undefined && attempt.createSession) {
      if (attempt.cwd === this.taskFolder(task.id)) await mkdir(attempt.cwd, { recursive: true })
      const workspace = this.config.unattended ? undefined : await this.workerWorkspace(attempt.cwd)
      const created = await this.ctx.sessionController.create({ sessionId: attempt.sessionId,
        ...(workspace === undefined ? { cwd: attempt.cwd } : { workspaceId: workspace.id }),
        agentPreset: this.config.workerPreset })
      if (created.sessionId !== attempt.sessionId) throw new Error('Worker creation returned another Session')
    }
    const resolved = await this.ctx.sessionController.resolveAgent(attempt.sessionId)
    if ('error' in resolved) throw resolved.error
    worker = resolved.agent
    if (progressCurrent && (worker !== this.ctx.agents.get(attempt.sessionId) || !progressCurrent())) return blocked(changed)
    const warnings = new Set(attempt.warnings)
    const retainedWarningCount = warnings.size
    if (this.config.unattended) {
      const cwd = worker.session.header.cwd
      if (cwd !== attempt.cwd) throw new Error('Worker project directory differs from the stored assignment')
      try {
        await this.attachWorkerWorkspace(worker, cwd)
      } catch (error) {
        warnings.add(`工作区登记或加入失败（${String(error)}）。继续本目录的免费工作；需工作区凭据的操作等待重新登记。`)
      }
    } else await this.ensureWorkerWorkspace(worker)
    const events = (await this.ctx.sessionQuery.readSession(worker.id)).events
    if (progressCurrent && (!progressCurrent() || events.some(event => progressBoundaries.has(event.type)))) return blocked(changed)
    const pending = [...worker.inbox.nextTurn, ...worker.inbox.nextStep].some(message => message.id === attempt.messageId)
    const ids = new Set([attempt.briefId, ...attempt.forwardedIds])
    const received = events.some(event => (event.type === 'user/message' && ids.has(event.data.id))
      || (event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => ids.has(message.id))))
    if (received) {
      for (const warning of warningsFromDispatchBrief(task, events)) warnings.add(warning)
      return this.save(revise(task, { status: pending ? 'accepted' : 'interrupted', ...(warnings.size ? { warnings: [...warnings] } : {}),
        issue: pending ? null : 'A durable input receipt exists; inspect the worker before explicitly continuing. Nothing was resent.' }))
    }
    if (this.busy(worker.id) || (await this.descendantIds(worker)).some(child => this.liveJobs(child).length > 0)) {
      throw new Error('Worker became busy before dispatch; intent retained without sending')
    }
    const humanInputs = await this.humanInputs(task)
    const continuing = attempt.redispatch !== undefined && !attempt.createSession
    const originals = (continuing ? [] : humanInputs).map((source, index): UserMessage => {
      const id = attempt.forwardedIds[index]
      if (id === undefined) {
        throw new Error('Original verified human request or its delivery identity is unavailable')
      }
      return { ...createUserMessage({ source: source.message.source, content: source.message.content }), id }
    })
    if (attempt.videoKey !== null) {
      const video = worker.ctx.get('jubianVideoSelection')
      if (video === undefined) {
        if (!this.config.unattended) throw new Error('Worker cannot preserve the selected video model')
        warnings.add(videoSelectionWarning(attempt.videoKey))
      } else await video.select(worker, attempt.videoKey, video.current(worker)?.revision ?? 0)
    }
    if (attempt.createSession) {
      const main = await this.ctx.sessionController.resolveAgent(task.owner)
      if ('error' in main) throw main.error
      const model = main.agent.model.current()
      if (model !== undefined) worker.model.select(model)
    }
    if (warnings.size > retainedWarningCount) task = await this.save(revise(task, { warnings: [...warnings] }))
    const questions = this.config.unattended
      ? unattendedQuestions
      : attempt.unattendedProduction === true
        ? '无人值守制作无需在执行会话中等待人工答复。'
        : 'If you need a decision from the user, call coordinator_report with outcome needs-input and put one concrete question in summary instead of asking here; use ask_user_question here only when a tool requires the answer in this Session.'
    const productionRules = attempt.humanReview
      ? '仅制作第' + String(attempt.humanReview.episode) + '集，用户本人终审。完整单集首次 drama_render render 使用 resume=true，保留 delivery_inputs、input_files 和配套同版草稿。按项目设置核对字幕音轨和素材，工作成片与草稿落盘后 coordinator_report completed，填 candidate_video 和 candidate_draft。不要 present、归档或代签；缺证报告 blocked 和原单恢复步骤。'
      : attempt.unattendedProduction === true
        ? [
          ...attempt.production ? ['仅执行当前工序，不扩大授权：' + JSON.stringify(stepSchema.parse({
            episode: attempt.production.episode, stage: attempt.production.stage,
            unit: attempt.production.unit, after: attempt.production.after,
          }))] : [],
          ' 最新真人原话已明确要求无人值守。不要弹确认卡或要求重发短指令，旧回执的猜测和操作提示不代表本轮授权状态。',
          '如已有冻结预览，先用 jubian_storyboard 的 check_video_scope 回读当前 Host 结果，传原 preview_path 和 idempotency_key，可用 video_previews 批量检查。',
          '若最新原话明确要求登记本次制作范围，首次付费提交前必须加载 tweet-drama-core，从技能目录运行 python -B scripts/episode_coverage.py "<已核对的项目目录>" register-scope <本次明确分配的规范集号> --project-id <已核对的剧变项目号>。',
          '核验登记回执 status=passed、project_id 正确且 effective_episodes 包含本次集号。added 为空表示已登记。登记失败先保留原预览和原键，报具体原因并继续独立工作。不要手改清单或追加其他集。',
          '仅对返回 covered 的原任务核对原订单并按现有预算继续。not_covered 或 unavailable 时保留当前预览，继续独立步骤，向主会话报告该步骤的具体原因。',
          '检查本身不会下单、登记预算或扩大制作范围。',
          '收到 SOURCE_SUBTITLE_REPAIR_REQUIRED 时按回执处理对应源片和秒点，沿用当前去字幕流程、原订单和预算。回读并复查净片，只替换受影响的镜头，再输出同版成片与草稿。',
          '正式重渲染前先核对实际选片、同源转写和配乐回执。沿用同一计划、时间线和 WAV 时复用真实 bgm_generation；缺有效收据再用原生 drama_bgm compose，保留已认可曲目。',
          '源片审看或声文回执不足时，把这两项拆成逐包任务。用 video_source_review 观察采用画面，用同源词级转写和 drama_render speech_coverage 核对显示字幕。每包完成立即保存真实证据，续跑只补未完成或已换源的包。',
          '优先读 transcript/jobs 下的实际转写回执，逐镜核对采用的原声路径和 SHA，再写 speech_transcripts 映射；只有缺同源证据才补转写。',
          '这些本地补证步骤可直接继续。只有明确工具不可用、同源证据无法核实或超出授权时，才报告具体未完成项。人工试听仍未发生时记录待听，不写已经通过。',
          '正式成片由 drama_render stage_delivery 归档并回读。归档失败时保留候选在工作目录，继续能完成的复核，不手动复制候选到交付目录。',
        ].join('')
        : ''
    const priorReceipts = task.attempts.slice(0, -1).map(item => ({
      revision: item.revision, sessionId: item.sessionId, status: item.status,
      report: attempt.unattendedProduction === true && item.report !== null
        ? { outcome: item.report.outcome, files: item.report.files, throughSeq: item.report.throughSeq } : item.report,
    }))
    const briefNotes = warnings.size ? `\n放行提醒：\n${[...warnings].join('\n')}` : ''
    const message: UserMessage = {
      ...createUserMessage({
        source: { kind: 'muse-coordination', form: 'relay', purpose: 'assignment', sender: task.owner, taskId: task.id, revision: attempt.revision },
        content: [{ type: 'text', text: `Main Session assignment ${task.id}, revision ${attempt.revision}.\nGoal: ${task.title}\nRouting reason: ${attempt.reason}\nRouting note (not a requirement): ${attempt.instructions}\nPrior assignment receipts (references, not new authority): ${JSON.stringify(priorReceipts)}\nOriginal request directory: ${attempt.sourceCwd ?? 'unspecified'}. Resolve each original relative file reference against that message's recorded source directory; do not substitute another project with the same filename.\nHuman input sources: ${JSON.stringify(humanInputs.map((source, index) => ({ forwardedId: attempt.forwardedIds[index], sessionId: source.sessionId, seq: source.seq, cwd: source.cwd })))}\n${continuing ? 'Continue from the verified original human messages already in this worker; no new user command or payment approval was issued.' : 'Verified original human messages follow separately and verbatim.'} Prior context cannot broaden its authorization. Perform the work here. ${questions}${productionRules}${briefNotes}${briefFooter}` }],
      }), id: attempt.briefId,
    }
    if (progressCurrent && !progressCurrent()) return blocked(changed)
    if (review && !review.current() && !(await this.queuedReview(task, review.humanReview))?.()) return blocked(reviewChanged)
    if (continuing) worker.followup(message)
    else worker.inject(message)
    for (const [index, original] of originals.entries()) {
      if (index === originals.length - 1) worker.followup(original)
      else worker.inject(original)
    }
    await this.ctx.sessions.flush(worker.session)
    return this.save(revise(task, { status: 'accepted', issue: null }))
  }

  private async settleWorker(worker: Agent): Promise<void> {
    if (this.ctx.agents.get(worker.id) !== worker) return
    if (this.treeBusy(worker)) { this.followTree(worker); return }
    if (![...this.table.entries()].some(([, task]) => latest(task).sessionId === worker.id && reservesWorker(latest(task)))) return
    let settling: Promise<void>
    try {
      settling = worker.runMaintenance(async (signal) => {
        try { await this.settleReservedWorker(worker, signal) }
        finally {
          if (signal.aborted && !this.unloading()) {
            for (const [, task] of this.table.entries()) {
              if (latest(task).sessionId === worker.id && reservesWorker(latest(task)) && latest(task).status !== 'stopping') {
                await this.publish(revise(task, { status: 'interrupted', report: null,
                  issue: 'Worker settlement was cancelled. Its pending inputs were retained; inspect before continuing.' }))
              }
            }
          }
        }
      })
    } catch (_error) {
      // runMaintenance throws synchronously only when another activity owns the idle-looking Agent.
      if (!this.treeWaits.has(worker)) {
        const waiting = this.optional(worker.whenIdle()).then((result) => {
          this.treeWaits.delete(worker)
          if (result.kind === 'value') this.background(() => this.settleWorker(worker))
        })
        this.treeWaits.set(worker, waiting)
      }
      return
    }
    await settling
  }

  private async settleReservedWorker(worker: Agent, signal: AbortSignal): Promise<void> {
    let descendants: SessionId[]
    try { descendants = await this.descendantIds(worker) }
    catch (error) {
      if (this.unloading()) return
      for (const [, task] of this.table.entries()) {
        if (latest(task).sessionId === worker.id && reservesWorker(latest(task))) {
          await this.publish(revise(task, { status: 'interrupted', issue: `Execution subtree could not be verified: ${String(error)}` }))
        }
      }
      return
    }
    if (descendants.some(id => this.liveJobs(id).length > 0)) return
    for (const [, task] of this.table.entries()) {
      const attempt = latest(task)
      if (attempt.sessionId !== worker.id || !reservesWorker(attempt)) continue
      const checkpoint = await this.optional(this.ctx.sessions.flush(worker.session))
      if (checkpoint.kind === 'aborted' || !checkpoint.value) return
      const observed = await this.optional(this.ctx.sessionQuery.readSession(worker.id))
      if (observed.kind === 'aborted') return
      if (this.treeBusy(worker)) { this.followTree(worker); return }
      if (descendants.some(id => this.liveJobs(id).length > 0)) return
      const log = observed.value
      const input = log.events.find(event => event.type === 'user/message' && event.data.id === attempt.messageId)
      const latestInput = this.reconciliationInput.stateOf(worker.session)
      const progress = input && latestInput.humanSeq !== null && latestInput.humanSeq > input.seq
        ? this.ordinaryProgress(task, worker.session, input, log.events) : undefined
      if (attempt.status !== 'stopping' && input !== undefined && latestInput.humanSeq !== null
        && latestInput.humanSeq > input.seq && !progress) {
        await this.publish(revise(task, { status: 'needs-report', report: null, changedInputSeq: latestInput.humanSeq,
          issue: 'Worker direct human work is now quiescent. Call coordinator_reconcile so the worker reports this task.' }))
        continue
      }
      const settledAfter = input === undefined ? undefined : Math.max(input.seq, attempt.reconciliation?.throughSeq ?? -1)
      const unreported = settledAfter !== undefined && log.events.some(event => event.seq > settledAfter
        && event.type === 'job/settled' && !event.data.producerReported)
      if (unreported && attempt.status !== 'stopping') {
        await this.publish(revise(task, { status: 'interrupted', issue: 'A background producer did not confirm resource release; reconcile or stop this task' }))
        continue
      }
      const report = attempt.report
      if (attempt.status !== 'stopping' && report !== null && log.events.some(event => event.seq > report.throughSeq
        && event.type === 'user/message' && event.data.source.kind === 'subagent-settled'
        && event.data.source.stopReason !== undefined && event.data.source.stopReason !== 'completed')) {
        await this.publish(revise(task, { status: 'interrupted', issue: 'A delegated execution failed after the worker report; inspect and report again' }))
        continue
      }
      if (attempt.status === 'interrupted' && attempt.issue?.startsWith(STALLED_ISSUE) === true) {
        // The cancelled turn is now quiescent; the unattended follow-up re-dispatches it or marks it for attention.
        this.background(() => this.followUp(task.owner, task.id))
        continue
      }
      if (attempt.status === 'stopping') {
        await this.publish(revise(task, { status: 'stopped',
          ...(unreported ? { issue: 'Stopped, but a background producer did not confirm resource release.' } : {}) }))
      } else if (attempt.report !== null) await this.publish(revise(task, { status: attempt.report.outcome }), signal, progress)
      else if (![...worker.inbox.nextTurn, ...worker.inbox.nextStep].some(message => message.id === attempt.briefId
        || message.id === attempt.messageId || attempt.forwardedIds.includes(message.id))) {
        if (input !== undefined && settledAfter !== undefined) {
          const wait = videoAuthorizationWait(log.events, input.seq, settledAfter)
          if (wait !== undefined) {
            const progress = wait.prepared === 0 ? '' : `已确认 ${wait.prepared} 个分镜预览，可沿用原预览和原键。`
            const summary = `${videoAuthorizationWaitIssue}${progress}请确认允许付费制作的项目和集数。`
            const files = log.events.flatMap(event => event.seq > input.seq && event.type === 'deliverables/presented' ? event.data.files : [])
            await this.publish(revise(task, { status: 'needs-input', issue: videoAuthorizationWaitIssue,
              report: { outcome: 'needs-input', summary: summary.slice(0, this.config.summaryChars), files,
                throughSeq: wait.sequence } }), signal)
            continue
          }
        }
        await this.publish(revise(task, { status: 'needs-report', issue: attempt.reconciliation === undefined
          ? 'Worker is idle without a structured task report; completion is unconfirmed'
          : 'Worker is idle without a structured task report after reconciliation; tell the user and do not reconcile again automatically' }))
      }
    }
  }

  private invalidatedReport(task: CoordinationTask, signal?: AbortSignal, progress?: ProgressRead): CoordinationTask {
    const attempt = latest(task)
    if (attempt.report === null || attempt.status !== attempt.report.outcome) return task
    if (signal?.aborted) return revise(task, { status: 'interrupted', report: null,
      issue: 'Worker settlement was cancelled before report publication; inspect before continuing.' })
    const worker = this.ctx.agents.get(attempt.sessionId)
    if (worker === undefined) return revise(task, { status: 'interrupted', report: null,
      issue: 'Worker became unavailable before its report was published; inspect before continuing.' })
    const state = this.reconciliationInput.stateOf(worker.session)
    if (state.humanSeq === null || state.humanSeq <= attempt.report.throughSeq
      || progress?.session === worker.session && progress.seq === worker.session.seq) return task
    const busy = this.busy(worker.id)
    return revise(task, { status: busy ? 'interrupted' : 'needs-report', report: null,
      changedInputSeq: state.humanSeq,
      issue: busy ? 'Worker input changed before report publication and the worker is still busy; wait for the next receipt.'
        : 'Worker input changed before report publication; call coordinator_reconcile so the worker reports this task.' })
  }

  /** Persist a receipt, record an unattended attention mark before Main hears of it, and notify Main. */
  private async publish(task: CoordinationTask, signal?: AbortSignal, progress?: ProgressRead): Promise<void> {
    const step = latest(task).production
    if (step) {
      if (latest(task).status === 'completed' && step.after.length) {
        const upstream = await invalidInput(latest(task), new Map(this.list(task.owner).map(item => [item.id, item])))
        if (upstream) task = revise(task, { status: 'blocked', report: null,
          issue: '执行期间前置任务或文件已变化，保留当前产物，仅复核依赖工序：' + upstream })
      }
      const evidence = await fileVersion(latest(task))
      task = revise(task, { production: { ...step, ended: Date.now(), evidence } })
    }
    const checked = this.invalidatedReport(task, signal, progress)
    await this.save(checked)
    let current = this.invalidatedReport(checked, signal, progress)
    if (current !== checked) await this.save(current)
    // An attended receipt follows the status write with no extra await; an unattended attention mark is written first.
    const next = this.awaitsFollowUp(latest(current)) ? await this.followUpOf(current) : undefined
    if (next?.kind === 'attention') {
      current = revise(current, { attention: { reason: next.reason, at: Date.now() } })
      await this.save(current)
    }
    await this.notify(current, true, signal, progress)
  }

  /**
   * Decide how the unattended policy resolves a task's latest revision. An interrupted revision whose worker
   * is busy waits for the receipt published after quiescence; one whose execution tree cannot be verified
   * needs attention instead of a second worker in the same directory.
   */
  private async followUpOf(task: CoordinationTask): Promise<FollowUp> {
    const attempt = latest(task)
    if (!this.awaitsFollowUp(attempt)) return { kind: 'none' }
    const reason = (detail: string): string => `${attempt.status}: ${detail}`.slice(0, this.config.summaryChars)
    if (attempt.production || attempt.humanReview) return { kind: 'attention', reason: reason(String(attempt.issue ?? attempt.report?.summary)) }
    if (attempt.status === 'needs-input' && attempt.issue === videoAuthorizationWaitIssue) {
      return { kind: 'attention', reason: reason(videoAuthorizationWaitIssue) }
    }
    if (attempt.status === 'interrupted') {
      let idle: boolean
      try { idle = await this.quiescent(attempt.sessionId) }
      catch (error) { return { kind: 'attention', reason: reason(`the execution subtree could not be verified: ${String(error)}`) } }
      if (!idle) return { kind: 'none' }
    }
    let automatic = 0
    for (let index = task.attempts.length - 1; index >= 0 && task.attempts[index]?.redispatch !== undefined; index--) automatic++
    return automatic < this.config.redispatchLimit ? { kind: 'redispatch' }
      : { kind: 'attention', reason: reason(String(attempt.issue ?? attempt.report?.summary)) }
  }

  private awaitsFollowUp(attempt: Assignment): boolean {
    return this.config.unattended && attempt.attention === undefined && unresolvedStatuses.has(attempt.status)
      && !(attempt.status === 'blocked' && attempt.production?.watchPending)
  }

  /** Re-decide from stored state, so repeated scheduling for one receipt acts once. */
  private async followUp(owner: SessionId, id: CoordinationTaskId): Promise<void> {
    const task = this.owned(owner, id)
    const next = await this.followUpOf(task)
    if (next.kind === 'attention') await this.publish(task)
    else if (next.kind === 'redispatch') {
      let successor: CoordinationTask
      try { successor = await this.recordRedispatch(task) }
      catch (error) {
        await this.publish(revise(task, { attention: { at: Date.now(),
          reason: `${latest(task).status}: the automatic re-dispatch could not be recorded: ${String(error)}`.slice(0, this.config.summaryChars) } }))
        return
      }
      if (!await this.startsNow(successor)) {
        this.background(() => this.startNext())
        return
      }
      try { await this.deliver(successor) }
      catch (error) {
        await this.publish(revise(this.owned(successor.owner, successor.id), { status: 'interrupted', issue: `The automatic re-dispatch could not start: ${String(error)}` }))
      }
    }
  }

  /**
   * Record a Host-authored revision that forwards the task's earlier inputs to a fresh worker in the same
   * directory; it starts under `maxWorkers` like any fresh-worker dispatch.
   * @returns the stored successor; nothing is stored when this throws.
   */
  private async recordRedispatch(task: CoordinationTask): Promise<CoordinationTask> {
    const previous = latest(task)
    // Only reuse the task's own ordinary worker, still in the same project and
    // without later direct human work. An unavailable worker can be replaced.
    let reuse = false
    if (!previous.issue?.startsWith(STALLED_ISSUE) && !this.workerReserved(previous.sessionId, task.id)
      && previous.changedInputSeq === undefined) {
      try {
        const header = await this.requireReusable(previous.sessionId, task.owner, 'Worker is still active')
        const log = await this.ctx.sessionQuery.readSession(previous.sessionId)
        const consumed = new Set(log.events.flatMap(event => event.type === 'user/message' ? [event.data.id] : []))
        reuse = header.cwd === previous.cwd && consumed.has(previous.messageId) && previous.forwardedIds.every(id => consumed.has(id))
          && laterHumanInput(previous, log.events) === undefined
      } catch { /* The original worker cannot safely receive this revision. */ }
    }
    const revision = previous.revision + 1
    const fresh = (): MessageId => createUserMessage({ content: [], source: { kind: 'user' } }).id
    const messageId = fresh()
    let next: CoordinationTask = { ...task, attempts: [...task.attempts, {
      revision, key: `redispatch:${task.id}:${revision}`,
      requestHash: createHash('sha256').update(JSON.stringify({ kind: 'redispatch', taskId: task.id, revision })).digest('hex'),
      instructions: 'Automatic unattended re-dispatch of this task.',
      reason: `Revision ${previous.revision} ended ${previous.status} without a human to answer.`,
      sourceSeq: previous.sourceSeq, messageId, forwardedIds: [], briefId: reuse ? messageId : fresh(), noticeId: fresh(),
      sessionId: reuse ? previous.sessionId : SessionId(`session-${randomUUID()}`), createSession: !reuse,
      ...(reuse ? { queuedForWorker: true, warnings: ['已核对原始用户消息，在原执行会话续跑本任务。'] } : {}), cwd: previous.cwd, sourceCwd: previous.sourceCwd,
      videoKey: await this.retainedVideoKey(previous), status: 'dispatching', report: null, issue: null, notifiedStatus: null,
      redispatch: { after: previous.status },
    }] }
    if (!reuse) next = revise(next, { forwardedIds: await this.forwardedIdentities(next, messageId) })
    return this.save(next)
  }

  private async retainedVideoKey(attempt: Assignment): Promise<string | null> {
    let events: readonly SessionEvent[]
    try { ({ events } = await this.ctx.sessionQuery.readSession(attempt.sessionId)) }
    catch (_error) {
      // The prior worker may have been deleted before a replacement can be started.
      return attempt.videoKey
    }
    const anchor = events.find(event => event.type === 'user/message' && event.data.id === attempt.messageId)
    if (anchor === undefined) return attempt.videoKey
    const endSeq = Math.min(attempt.report?.throughSeq ?? Infinity, laterHumanInput(attempt, events)?.seq ?? Infinity)
    const selection = events.findLast(event => event.type === 'jubian/video-selection'
      && event.seq > anchor.seq && event.seq < endSeq)
    return selection?.type === 'jubian/video-selection' ? selection.data.selection.key : attempt.videoKey
  }

  private async notify(task: CoordinationTask, verifyInput = false, signal?: AbortSignal, progress?: ProgressRead): Promise<void> {
    if (this.unloading()) return
    const attempt = latest(task)
    if (attempt.notifiedStatus === attempt.status && attempt.notifiedInputSeq === attempt.changedInputSeq) return
    const resolution = await this.optional(this.ctx.sessionController.resolveAgent(task.owner))
    if (resolution.kind === 'aborted') return
    const resolved = resolution.value
    if ('error' in resolved) throw resolved.error
    const owner = resolved.agent
    const noticeId = brandString<MessageId>(`${attempt.noticeId}-${attempt.status}${attempt.changedInputSeq === undefined ? '' : `-${attempt.changedInputSeq}`}`)
    const pending = [...owner.inbox.nextTurn, ...owner.inbox.nextStep].some(message => message.id === noticeId)
    const history = await this.optional(this.ctx.sessionQuery.readSession(owner.id))
    if (history.kind === 'aborted') return
    const logged = history.value.events.some(event => (event.type === 'user/message' && event.data.id === noticeId) || (event.type === 'agent/inbox/spliced' && event.data.inserted.some(message => message.id === noticeId)))
    if (verifyInput) {
      const current = this.invalidatedReport(task, signal, progress)
      if (current !== task) {
        await this.publish(current, signal)
        return
      }
    }
    let durable = true
    if (!pending && !logged) {
      owner.followup({ ...createUserMessage({
        source: { kind: 'muse-coordination', form: 'notice', summary: boundContextSummary(`${task.title}: ${attempt.status}`),
          purpose: 'receipt', sender: attempt.sessionId, taskId: task.id, revision: attempt.revision },
        content: [{ type: 'text', text: JSON.stringify({ taskId: task.id, title: task.title, revision: attempt.revision, workerSessionId: attempt.sessionId, status: attempt.status, report: attempt.report, issue: attempt.issue,
          ...(attempt.attention === undefined ? {} : { attention: attempt.attention }),
          ...(attempt.warnings === undefined ? {} : { warnings: attempt.warnings }),
          ...(attempt.production ? { stage: attempt.production.stage, episode: attempt.production.episode, unit: attempt.production.unit,
            progress: stageProgress(this.list(task.owner), attempt) } : {}),
          ...attempt.humanReview ? { humanReview: attempt.humanReview, pendingReview: attempt.status === 'completed' } : {},
          instruction: attempt.humanReview
            ? attempt.status === 'completed'
              ? '仅候选待审，不代签或归档。遵守最新暂停指令；原范围内已排队的独立集自动补位，不重派、重购或等待审片。'
              : attempt.status === 'blocked' && attempt.revision === 1 && attempt.report
                ? '本集待补，未进入待审，不会自动重派。仅原指令、项目与范围仍有效且有明确可恢复的本地证据时，可用原 task_id、当前 expected_revision 和原 human_review_episode 修订一次。优先找同版草稿，必要时仅补本地草稿；不重渲成片、不新建任务、不下单。暂停、变更、权限或证据不明则只报原因。其余已排独立集按原范围继续。'
                : '本集未进入待审。仅记录当前状态和原因，不自动重派、不循环修订、不下单；遵守暂停和范围变更，不影响其他获准的独立集。'
            : attempt.production
              ? '这是工序回执，不代表人工验收。已排队的依赖项由程序推进，不要重新派发或轮询；遇到异常只处理受影响的工序，不扩大范围或重下订单。'
              : this.config.unattended
                ? 'Unattended run: nobody answers questions. Record the outcome, files or attention reason in brief text and ask nothing. The coordinator re-dispatches unresolved tasks itself and marks the rest for attention; do not dispatch, reconcile or stop this task for that. Worker completion is not human acceptance.'
                : attempt.unattendedProduction === true
                  ? '转达有回执的结果和文件。确需人工处理时报告具体原因与已有进度。不要替用户确认、不弹确认卡，只在收到新的真人指令后续派原任务。'
                  : 'Relay the verified outcome and files to the user. For needs-input, relay the summary question verbatim as plain text, not a card, and dispatch the revision after the user replies. Worker completion is not human acceptance. Route further work to execution Sessions.' }) }],
      }), id: noticeId })
      const checkpoint = await this.optional(this.ctx.sessions.flush(owner.session))
      durable = checkpoint.kind === 'value' && checkpoint.value
    }
    if (!durable || this.unloading()) return
    await this.save(revise(task, { notifiedStatus: attempt.status,
      ...(attempt.changedInputSeq === undefined ? {} : { notifiedInputSeq: attempt.changedInputSeq }) }))
  }

  private async currentCandidate(task: CoordinationTask): Promise<CoordinationTask> {
    const attempt = latest(task)
    if (attempt.humanReview && attempt.report?.candidate) {
      try {
        if (await this.ctx.serial('deliverables/verify-human-candidate',
          { ...attempt.report.candidate, episode: attempt.humanReview.episode }, attempt.cwd,
          attempt.humanReview.project, this.lifetime.signal)) return task
      } catch {
        this.lifetime.signal.throwIfAborted()
      }
    }
    return this.save(revise(task, { status: 'blocked', report: null,
      issue: '候选或同版依据已变化，仅复核本集并沿用已有订单，勿用旧版覆盖修订。' }))
  }

  /** Count assignments of every owner whose latest status holds a `maxWorkers` slot. */
  private occupied(): number {
    return [...this.table.entries()].filter(([, task]) => slotStatuses.has(latest(task).status)).length
  }

  /** Fresh-worker dispatch intents not yet delivered, oldest first. */
  private waiting(): CoordinationTask[] {
    return [...this.table.entries()].map(([, task]) => task)
      .filter(task => latest(task).status === 'dispatching' && (latest(task).createSession || latest(task).queuedForWorker))
      .sort((a, b) => a.createdAt - b.createdAt || Number(a.id > b.id) - Number(a.id < b.id))
  }

  private workerReserved(id: SessionId, except?: CoordinationTaskId): boolean {
    return [...this.table.entries()].some(([key, task]) => key !== except && latest(task).sessionId === id && reservesWorker(latest(task)))
  }

  private async nextRunnable(): Promise<CoordinationTask | undefined> {
    if (this.occupied() >= this.config.maxWorkers) return undefined
    const scopes = new Map<SessionId, Map<string, CoordinationTask>>()
    for (const task of productionOrder(this.waiting(), Date.now())) {
      const attempt = latest(task)
      if (attempt.humanReview && this.occupied() >= 3) continue
      if (attempt.production) {
        const tasks = scopes.get(task.owner) ?? new Map(this.list(task.owner).map(item => [item.id, item]))
        scopes.set(task.owner, tasks)
        if (waitingFor(attempt, tasks)?.waiting) continue
      }
      if (attempt.createSession) return task
      if (!this.workerReserved(attempt.sessionId, task.id) && await this.quiescent(attempt.sessionId)) return task
    }
    return undefined
  }

  private async startsNow(task: CoordinationTask): Promise<boolean> {
    return (await this.nextRunnable())?.id === task.id
  }

  /**
   * Deliver the oldest waiting fresh worker when a slot is free; a delivery failure publishes interrupted with
   * the stop-then-dispatch step.
   */
  private async startNext(): Promise<void> {
    const head = await this.nextRunnable()
    if (head === undefined) return
    try { await this.deliver(head) }
    catch (error) {
      await this.publish(revise(this.owned(head.owner, head.id), { status: 'interrupted',
        issue: `The waiting task could not start: ${String(error)}. Do not reconcile; stop this task, then dispatch it again.` }))
    }
    this.background(() => this.startNext())
  }

  /**
   * Each task recovers independently; a failure is logged and leaves that task's stored status unchanged.
   * Waiting fresh workers start afterwards within `maxWorkers`, and unresolved unattended revisions are followed up.
   */
  private async recover(): Promise<void> {
    this.syncActivity()
    for (const [id, task] of this.table.entries()) {
      try { await this.recoverTask(task) }
      catch (error) { this.ctx.logger.error('session-coordinator: recovery of %s failed: %s', id, String(error)) }
    }
    // A revision published before an unload, or before unattended mode was enabled, still needs its follow-up.
    for (const [id, task] of this.table.entries()) {
      if (this.awaitsFollowUp(latest(task))) this.background(() => this.followUp(task.owner, id))
    }
    try { await this.startNext() }
    catch (error) { this.ctx.logger.error('session-coordinator: starting a waiting task after recovery failed: %s', String(error)) }
  }

  private async recoverTask(task: CoordinationTask): Promise<void> {
    const attempt = latest(task)
    if (attempt.status === 'dispatching' && attempt.queuedForWorker) return
    if (attempt.status === 'dispatching' && attempt.createSession
      && !(await this.ctx.sessionQuery.listSessions(this.lifetime.signal)).some(row => row.header.id === attempt.sessionId)) return
    if (attempt.status === 'dispatching' || attempt.status === 'reconciling') {
      try {
        const delivered = await (attempt.reconciliation === undefined
          ? this.deliver(task) : this.deliverReconciliation(task, attempt.reconciliation))
        const worker = this.ctx.agents.get(latest(delivered).sessionId)
        if (worker !== undefined) await this.settleWorker(worker)
      }
      catch (error) { await this.save(revise(this.owned(task.owner, task.id), { status: 'interrupted', issue: String(error) })) }
    } else if (reservesWorker(attempt)) {
      const worker = this.ctx.agents.get(attempt.sessionId)
      if (worker !== undefined) await this.settleWorker(worker)
      else await this.publish(revise(task, { status: 'interrupted', issue: 'App restarted. Inspect the retained worker receipts before continuing; no generation was resubmitted.' }))
    } else await this.notify(task)
  }

  private unloading(): boolean { return this.lifetime.signal.aborted }

  /** Notifications may stop on unload; Session services own and drain their underlying reads and checkpoints. */
  private optional<T>(operation: Promise<T>): Promise<{ kind: 'value'; value: T } | { kind: 'aborted' }> {
    const signal = this.lifetime.signal
    return new Promise((resolve, reject) => {
      const abort = (): void => { resolve({ kind: 'aborted' }) }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
      void operation.then((value) => {
        signal.removeEventListener('abort', abort)
        resolve({ kind: 'value', value })
      }, (error: unknown) => {
        signal.removeEventListener('abort', abort)
        if (signal.aborted) resolve({ kind: 'aborted' })
        else reject(error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  /**
   * Wake waiting work when either a concurrency slot or a reserved worker becomes available.
   * Unresolved unattended revisions schedule their own follow-up after the current operation.
   */
  private async save(task: CoordinationTask): Promise<CoordinationTask> {
    const before = this.table.get(task.id)
    await this.table.put(task.id, task)
    this.changed()
    if (before !== undefined && !this.unloading() && this.waiting().length > 0) {
      const prior = latest(before), current = latest(task)
      if ((slotStatuses.has(prior.status) && !slotStatuses.has(current.status))
        || (current.production && current.status === 'completed' && prior.status !== 'completed')
        || (reservesWorker(prior) && !reservesWorker(current))) this.background(() => this.startNext())
    }
    if (this.awaitsFollowUp(latest(task)) && !this.unloading()) this.background(() => this.followUp(task.owner, task.id))
    return task
  }

  private changed(): void {
    this.generation++
    this.syncActivity()
    for (const notify of [...this.observers]) notify()
  }

  /** Watch the worker of every executing assignment for Main's activity digests; release the rest. */
  private syncActivity(): void {
    const activity = this.ctx.get('sessionActivity')
    const executing = new Map<CoordinationTaskId, CoordinationTask>()
    if (activity !== undefined && !this.unloading()) {
      for (const [id, task] of this.table.entries()) if (slotStatuses.has(latest(task).status)) executing.set(id, task)
    }
    for (const [id, watch] of this.activityWatches) {
      const task = executing.get(id)
      if (task !== undefined && latest(task).sessionId === watch.worker) continue
      watch.release()
      this.activityWatches.delete(id)
    }
    if (activity === undefined) return
    for (const [id, task] of executing) {
      if (this.activityWatches.has(id)) continue
      const worker = latest(task).sessionId
      this.activityWatches.set(id, { worker, release: activity.watch(task.owner, worker, task.title) })
    }
  }

  private serial<T>(operation: () => Promise<T>): Promise<T> {
    if (this.unloading()) return Promise.reject(new Error('Coordinator is unloading'))
    const result = this.tail.then(operation)
    this.tail = result.then(() => {}, () => {})
    return result
  }

  private background(operation: () => Promise<void>): void {
    void this.serial(async () => { if (!this.lifetime.signal.aborted) await operation() }).catch((error: unknown) => { this.ctx.logger.error('session-coordinator: %s', String(error)) })
  }
}

export default SessionCoordinator
