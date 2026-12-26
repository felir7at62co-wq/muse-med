/** One caller-owned Muse CLI interval, from the durable input through the settled Agent tree. */
import { createHash, randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { Context } from '@deepseek-ai/cordis'
import { foldConsumedWork, installModelSelection, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import {
  interruptedTurnClosers, SessionId, SessionPreparation, type Session, type SessionEvent, type SessionHeader, type TurnEndReason,
} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-session-projection'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import { realpathNormalize } from '@deepseek-ai/dsh-workspace'

/** A single verified identity and its allowed models, supplied only after local Session preflight. */
export interface MuseTurnAccess {
  /** Opaque identity used to bind the CLI Session. */
  readonly accountKey: string
  /** Initial selection for a new conversation. Existing conversations retain their recorded selection. */
  readonly defaultModel: ModelSelection
  /** Reject routes outside the verified catalog before persisting or dispatching them. */
  readonly allowsModel: (provider: string, model: string) => boolean
  /** Recheck the current local identity without an additional gateway call. */
  readonly isCurrent: () => Promise<boolean>
}

/** Trusted Host fields and one untrusted submission from the command parser or the terminal. */
export interface MuseTurnRequest {
  /** User message. */
  readonly task: string
  /** Omit for creation. A supplied identity always means resume exactly this CLI Session. */
  readonly sessionId?: string | undefined
  /** Existing local directory to use for file and shell policy. */
  readonly cwd: string
  /** Exact provider/model or a model on the current provider. Omission keeps the Session choice. */
  readonly model?: string | undefined
  /** Host-verified owner binding or a deferred check. Never a token or a value from command-line arguments. */
  readonly owner: string | (() => Promise<string | MuseTurnAccess>)
  /** Product-selected preset. */
  readonly preset: string
  /** Cancellation withdraws pending questions and interrupts the owned Agent tree. */
  readonly signal: AbortSignal
  /** Ordered, public CLI events. Never receives tool arguments, reasoning or error causes. */
  readonly onEvent: (event: unknown) => void
  /** Operator-facing, non-sensitive failure report. */
  readonly onDiagnostic: (message: string) => void
}

const problems = {
  MUSE_CLI_UNAVAILABLE: '会话服务或 Muse 预设不可用。请先运行 muse doctor。',
  MUSE_CLI_ACCOUNT: '无法确认 Muse 账号或模型权限。请核对登录状态和模型设置，本轮没有发给模型。',
  MUSE_CLI_SESSION: '无法接续此会话。请核对登录账号、工作区、会话 ID 和其他终端中的任务。',
  MUSE_CLI_MODEL: '无法使用所选模型。请用 muse models list 核对本机配置，并在 Muse 中确认模型权限。',
  MUSE_CLI_CREDENTIAL: '模型授权不可用。请在 Muse 核对登录状态和模型权限，任务没有自动重发。',
  MUSE_CLI_QUOTA: '模型服务报告额度不足。请在个人空间核对剩余金额和模型权限，任务没有自动重发。',
  MUSE_CLI_RATE_LIMIT: '模型服务已限流。请先核对本轮记录，任务没有自动重发。',
  MUSE_CLI_TIMEOUT: '模型响应超时。请先核对本轮记录和文件，任务没有自动重发。',
  MUSE_CLI_PERMISSION: '当前工作区权限不符合 CLI 要求。请检查沙箱和审批设置。',
  MUSE_CLI_INPUT_REQUIRED: '本轮需要用户确认，已停止。请先核对已完成的操作和文件。需要审批的部分，请本人另在 Muse 桌面端发起。',
  MUSE_CLI_CANCELLED: '本轮已停止。已执行的操作可能保留，请核对会话和文件。',
  MUSE_CLI_INCOMPLETE: '本轮未完成。请核对会话和已有文件，任务没有自动重发。',
  MUSE_CLI_UNCONFIRMED: '无法确认本轮结果或保存状态。请先核对会话和已有文件，任务没有自动重发。',
} as const
type Problem = keyof typeof problems

/** Only this class owns text safe to expose across the process boundary. */
class TurnFailure extends HarnessError {
  constructor(readonly problem: Problem, cause?: unknown) {
    super(problems[problem], problem, { cause })
  }
}

/** Translate known failure classes locally without relaying provider messages or request identifiers. */
function terminalFailure(reason: TurnEndReason | undefined): TurnFailure {
  if (reason?.kind === 'error') {
    switch (reason.error.code) {
      case 'AUTH':
      case 'INVALID_CREDENTIAL':
      case 'MISSING_CREDENTIAL':
      case 'HTTP_401':
      case 'HTTP_403':
        return new TurnFailure('MUSE_CLI_CREDENTIAL', reason.error)
      case 'QUOTA':
        return new TurnFailure('MUSE_CLI_QUOTA', reason.error)
      case 'RATE_LIMIT':
      case 'HTTP_429':
        return new TurnFailure('MUSE_CLI_RATE_LIMIT', reason.error)
      case 'TIMEOUT':
        return new TurnFailure('MUSE_CLI_TIMEOUT', reason.error)
      default:
        return new TurnFailure('MUSE_CLI_INCOMPLETE', reason.error)
    }
  }
  return new TurnFailure('MUSE_CLI_INCOMPLETE')
}

/** Validate the entire public identifier before any persistence lookup or account call. */
function sessionNonce(sessionId?: string): string {
  const nonce = sessionId === undefined ? randomUUID()
    : /^muse-cli-([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})-[a-f0-9]{24}$/u.exec(sessionId)?.[1]
  if (nonce === undefined) throw new TurnFailure('MUSE_CLI_SESSION')
  return nonce
}

/** Check the Host's owner exactly once after local preflight, without exporting account diagnostics. */
async function identity({ owner: verify, sessionId, signal }: MuseTurnRequest, nonce: string) {
  signal.throwIfAborted()
  let owner: string | MuseTurnAccess
  try {
    owner = typeof verify === 'string' ? verify : await verify()
  } catch (cause) {
    signal.throwIfAborted()
    throw new TurnFailure('MUSE_CLI_ACCOUNT', cause)
  }
  signal.throwIfAborted()
  const key = typeof owner === 'string' ? owner : owner.accountKey
  if (!key.trim()) throw new TurnFailure('MUSE_CLI_ACCOUNT')
  const binding = createHash('sha256').update(nonce).update(key).digest('hex').slice(0, 24)
  const id = SessionId(`muse-cli-${nonce}-${binding}`)
  if (sessionId !== undefined && id !== sessionId) throw new TurnFailure('MUSE_CLI_SESSION')
  return { id, access: typeof owner === 'string' ? undefined : owner }
}

function checkWorkspace(ctx: Context, sessionId: SessionId, cwd: string): void {
  const registry = ctx.workspaceRegistry
  if (registry.archivedSessionIds.includes(sessionId)
    || !registry.list().some(entry => entry.path === cwd && entry.sessionIds.includes(sessionId))) {
    throw new TurnFailure('MUSE_CLI_SESSION')
  }
}

/**
 * Check effective sandbox and approval settings independently of the configured preset name.
 * @param ctx - Host whose local policy is being inspected.
 * @param session - Check an exact Session including its directory, or the Host defaults when omitted.
 * @returns False for missing services, extra write roots, elevated policy or a mismatched directory.
 */
export function musePolicySupported(ctx: Context, session?: Session): boolean {
  const sandbox = ctx.get('sandboxPolicy')
  const approval = ctx.get('approval')
  if (!sandbox || !approval) return false
  const policy = sandbox.resolve(session ? { session } : {})
  const override = session && approval.overrideOf(session)
  return (policy.mode === 'workspace-write' || policy.mode === 'read-only')
    && (!session || policy.workspaceRoot === session.header.cwd) && !policy.additionalWritableRoots?.length
    && (override ?? approval.config.policy) === 'ask'
}

/**
 * Read the local default without enumerating providers or resolving any credentials.
 * @param ctx - Host with the default model settings service.
 * @returns The current default model and optional reasoning choice.
 */
export function museDefaultModel(ctx: Context): ModelSelection {
  const service = ctx.get('agentDefaultModel')
  if (!service) throw new TurnFailure('MUSE_CLI_UNAVAILABLE')
  return service.currentSelection()
}

function checkHeader(header: SessionHeader, id: SessionId, cwd: string, preset: string): void {
  if (header.id !== id || header.cwd !== cwd || header.origin !== undefined
    || header.parentSession !== undefined || header.isSeeded || header.agentPreset !== preset) {
    throw new TurnFailure('MUSE_CLI_SESSION')
  }
}

/** Use the native projections both on the unpublished preflight cut and under the final writer. */
function checkSession(ctx: Context, session: Session, id: SessionId, cwd: string, preset: string): void {
  checkHeader(session.header, id, cwd, preset)
  const inbox = ctx.sessionProjections.snapshot(session, ['inbox']).values.inbox
  if (ctx.agentPresets.presetForSession(session) !== preset
    || ctx.agents.turnBoundaryOf(session).openTurnStartSeq !== null
    || !inbox || inbox.activeClaim || inbox['next-turn'].length || inbox['next-step'].length) {
    throw new TurnFailure('MUSE_CLI_SESSION')
  }
  if (!musePolicySupported(ctx, session)) throw new TurnFailure('MUSE_CLI_PERMISSION')
}

/**
 * A read handle cannot detect another process's writer. Claim the native lease only for a current
 * CLI log, inspect one unpublished read and release it without appending or announcing anything.
 * A normal Agent resume may persist crash recovery, so only run it once the account matches.
 */
async function preflightResume(ctx: Context, id: SessionId, cwd: string, preset: string, signal: AbortSignal): Promise<void> {
  checkWorkspace(ctx, id, cwd)
  if (ctx.agents.get(id) || ctx.sessions.get(id)) throw new TurnFailure('MUSE_CLI_SESSION')
  const snapshot = await ctx.sessionPersistence.stat(id, { signal })
  if (!snapshot || snapshot.formatStatus !== 'current') throw new TurnFailure('MUSE_CLI_SESSION')
  checkHeader(snapshot.header, id, cwd, preset)
  const lease = await ctx.sessionPersistence.open(id, 'write', { signal })
  try {
    const { events, eventState } = await lease.read(0, undefined, { signal })
    signal.throwIfAborted()
    using prepared = SessionPreparation.create(ctx.sessions.prepare(id, {
      seed: [...events, ...interruptedTurnClosers(events)], meta: structuredClone(lease.header),
      inheritedEventCount: lease.inheritedEventCount, eventState,
    }))
    checkSession(ctx, prepared.session, id, cwd, preset)
  } finally {
    await lease.close()
  }
}

/** Re-check creation facts and effective state under the actual writer, before Agent publication. */
function checkAgent(ctx: Context, agent: Agent, id: SessionId, cwd: string, preset: string): void {
  if (agent.id !== id || agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length) {
    throw new TurnFailure('MUSE_CLI_SESSION')
  }
  checkSession(ctx, agent.session, id, cwd, preset)
}

/** Authorize both the exact saved route and any user-requested replacement. */
async function allowRoute(access: MuseTurnAccess | undefined, route: ModelSelection): Promise<void> {
  if (!access) return
  if (!await access.isCurrent()) throw new TurnFailure('MUSE_CLI_ACCOUNT')
  if (!access.allowsModel(route.provider, route.model)) throw new TurnFailure('MUSE_CLI_MODEL')
}

function selectedRoute(current: ModelSelection, requested: string): ModelSelection {
  const slash = requested.indexOf('/')
  return { provider: slash < 0 ? current.provider : requested.slice(0, slash), model: requested.slice(slash + 1) }
}

async function chooseModel(ctx: Context, agent: Agent, model: string | undefined, access?: MuseTurnAccess): Promise<ModelSelection> {
  const current = agent.model.current()
  if (!current) throw new TurnFailure('MUSE_CLI_MODEL')
  if (model === undefined) {
    await allowRoute(access, current)
    return current
  }
  const wanted = selectedRoute(current, model)
  if (!wanted.provider || !wanted.model) throw new TurnFailure('MUSE_CLI_MODEL')
  await allowRoute(access, wanted)
  await ctx.sessionController.selectModel({ sessionId: agent.id, ...wanted, saveDefault: false })
  const actual = agent.model.current()
  if (actual?.provider !== wanted.provider || actual.model !== wanted.model) throw new TurnFailure('MUSE_CLI_MODEL')
  return actual
}

/** Public event subset. A failed attempt, private thought, tool body or raw error never becomes output. */
function progress(event: SessionEvent, send: MuseTurnRequest['onEvent']): void {
  switch (event.type) {
    case 'turn/start':
    case 'turn/end':
    case 'step/start':
    case 'step/end':
      send({ type: 'status', phase: event.type.replace('/', '_'), turn: event.data.turn,
        ...'step' in event.data ? { step: event.data.step } : {} })
      break
    case 'tool/call':
      send({ type: 'tool_call', tool: event.data.name, callId: event.data.callId })
      break
    case 'tool/result':
      if (event.surfaceOp === 'append') send({ type: 'tool_result', callId: event.data.message.toolCallId,
        status: event.data.message.isError ? 'error' : 'completed' })
      break
    default:
      // Other Session facts stay private to the Host.
      break
  }
}

/** Wait for all live descendants and notice wakeups delivered while awaiting their settlement. */
async function drain(ctx: Context, agent: Agent): Promise<void> {
  const children = ctx.get('subagents')
  for (;;) {
    await agent.whenIdle()
    const seq = agent.session.seq
    if (!await children?.waitForTreeWork(agent) && agent.status === 'idle' && agent.session.seq === seq) return
  }
}

/** Own exactly one admitted user message and the ensuing interval, through the last durable closing event. */
async function drive(
  ctx: Context, agent: Agent, request: MuseTurnRequest, route: ModelSelection, access?: MuseTurnAccess,
): Promise<string> {
  const input = createUserMessage({ content: [{ type: 'text', text: request.task }], source: { kind: 'user' } })
  const delivery = { accepted: false, answer: '' }
  const work: SessionEvent[] = []
  let failure: TurnFailure | undefined
  let unsettled: TurnFailure | undefined
  const children = ctx.get('subagents')
  const owns = (subject: Agent): boolean => subject === agent
    || (subject.session.header.origin === 'subagent' && children?.rootOf(subject) === agent)
  const stop = (problem: Problem, cause?: unknown): TurnFailure => {
    if (failure) return failure
    failure = new TurnFailure(problem, cause)
    try {
      try { children?.interruptTree(agent) } finally { agent.cancel({ kind: 'user' }) }
    } catch (error) {
      failure = new TurnFailure('MUSE_CLI_UNCONFIRMED', error)
    }
    return failure
  }
  const abort = (): void => { stop('MUSE_CLI_CANCELLED') }
  const subscriptions = [
    ctx.on('agent/request-error', ({ agent: subject }, next) =>
      owns(subject) ? Promise.resolve(undefined) : next(), { prepend: true }),
    ctx.on('agent/pre-step', async ({ agent: subject, modelSelection }, next) => {
      // Late child settlement can wake an interrupted parent while the tree is still draining.
      if ((failure || request.signal.aborted) && owns(subject)) return Promise.resolve({ kind: 'reject' as const })
      if (!owns(subject)) return next()
      await allowRoute(access, modelSelection)
      if (subject !== agent) return next()
      if (!musePolicySupported(ctx, agent.session)) throw new TurnFailure('MUSE_CLI_PERMISSION')
      if (modelSelection.provider !== route.provider || modelSelection.model !== route.model) {
        throw new TurnFailure('MUSE_CLI_MODEL')
      }
      return next()
    }, { prepend: true }),
    ctx.on('approval/request', (ask, next) => {
      if (!owns(ask.agent)) return next()
      stop('MUSE_CLI_INPUT_REQUIRED')
      return Promise.resolve('cancelled' as const)
    }, { prepend: true }),
    ctx.on('user-questions/request', (ask, next) => {
      if (!ask.agent || !owns(ask.agent)) return next()
      return Promise.reject(stop('MUSE_CLI_INPUT_REQUIRED'))
    }, { prepend: true }),
    ctx.on('agent/error', ({ agent: subject, error }) => {
      // A provider error precedes its durable terminal. A failed append leaves no such terminal.
      if (subject === agent) unsettled = new TurnFailure('MUSE_CLI_UNCONFIRMED', error)
    }),
    ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      try {
        if (event.type === 'approval/asked') stop('MUSE_CLI_INPUT_REQUIRED')
        // DSH accounts for dropped inbox work and trailing empty turns. Do not retain model blocks or tool output.
        if (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'step/start'
          || event.type === 'user/message' || event.type === 'agent/inbox/claim' || event.type === 'agent/inbox/claim-filtered'
          || event.type === 'agent/inbox/spliced') work.push(event)
        if (event.type === 'user/message' && event.data.id === input.id) delivery.accepted = true
        if (event.type === 'turn/end') unsettled = undefined
        if (event.type === 'assistant/message' && event.surfaceOp === 'append' && !event.data.interrupted && !failure) {
          const text = event.data.message.content.filter(part => part.type === 'text').map(part => part.text).join('')
          if (text) {
            delivery.answer = text
            request.onEvent({ type: 'text', text })
          }
        } else progress(event, request.onEvent)
      } catch (error) {
        stop('MUSE_CLI_UNCONFIRMED', error)
      }
    }),
  ]
  request.signal.addEventListener('abort', abort, { once: true })
  try {
    request.signal.throwIfAborted()
    agent.followup(input)
    await drain(ctx, agent)
    await ctx.sessions.flush(agent.session)
    if (unsettled) throw unsettled
    if (failure) throw failure
    const { end, droppedUnrun } = foldConsumedWork(work)
    if (!delivery.accepted || droppedUnrun || end?.data.reason.kind !== 'completed') throw terminalFailure(end?.data.reason)
    return delivery.answer
  } finally {
    request.signal.removeEventListener('abort', abort)
    for (const dispose of subscriptions) dispose()
  }
}

/**
 * Run one task against an already started, private Muse CLI profile. Never retries or grants approval.
 * @param ctx - Host isolated from Desktop with a launcher-owned identity check.
 * @param request - Explicit task, optional exact Session/model and public event consumers.
 * @returns Zero after a saved completion, 130 after user cancellation, otherwise one.
 */
export async function runMuseTurn(ctx: Context, request: MuseTurnRequest): Promise<number> {
  let stage: Problem = 'MUSE_CLI_UNAVAILABLE'
  let published: SessionId | undefined
  try {
    const { signal, preset } = request
    signal.throwIfAborted()
    if (!request.task.trim() || !preset.trim() || !ctx.get('sessionPersistence') || !ctx.get('sessionTitle')
      || !ctx.get('sessionProjections') || !ctx.get('sessionController') || !ctx.get('agentDefaultModel')
      || !ctx.get('agents') || !ctx.get('sessions') || !ctx.get('workspaceRegistry')
      || !ctx.get('approval') || !ctx.get('sandboxPolicy')) throw new TurnFailure(stage)
    const nonce = sessionNonce(request.sessionId)
    if (!musePolicySupported(ctx)) throw new TurnFailure('MUSE_CLI_PERMISSION')
    const resolved = await ctx.agentPresets.resolveForCreation(preset)
    if (resolved.id !== preset || resolved.broken !== undefined) throw new TurnFailure(stage)
    signal.throwIfAborted()
    stage = 'MUSE_CLI_SESSION'
    const cwd = await realpathNormalize(request.cwd)
    if (!(await stat(cwd)).isDirectory()) throw new TurnFailure(stage)
    signal.throwIfAborted()
    const fresh = request.sessionId === undefined
    if (!fresh) await preflightResume(ctx, SessionId(request.sessionId), cwd, preset, signal)
    const { id, access } = await identity(request, nonce)
    signal.throwIfAborted()
    // A successful login check can refresh the Host's default provider and model.
    const agentOptions = access?.defaultModel ?? museDefaultModel(ctx)
    if (fresh) {
      stage = 'MUSE_CLI_MODEL'
      await allowRoute(access, request.model === undefined ? agentOptions : selectedRoute(agentOptions, request.model))
      stage = 'MUSE_CLI_SESSION'
    }
    if (ctx.agents.get(id) || ctx.sessions.get(id)) throw new TurnFailure(stage)
    const workspace = fresh ? await ctx.workspaceRegistry.create(cwd) : undefined
    const setup = async (scope: Context, agent: Agent): Promise<void> => {
      if (!fresh) checkWorkspace(ctx, id, cwd)
      checkAgent(ctx, agent, id, cwd, preset)
      installModelSelection(scope)
      await ctx.agentPresets.mount(scope, preset)
    }
    const handle = fresh
      ? await ctx.agents.create({ sessionId: id, signal, meta: { cwd, agentPreset: preset }, agentOptions, setup })
      : await ctx.agents.resume({ resumeSessionId: id, signal, agentOptions, setup })
    let text: string
    try {
      const { agent } = handle
      signal.throwIfAborted()
      if (ctx.agentPresets.composedPreset(agent.ctx) !== preset) throw new TurnFailure('MUSE_CLI_UNAVAILABLE')
      if (workspace) {
        await workspace.attachSession(id)
        ctx.sessionTitle.rename(agent.session, 'Muse CLI')
      }
      stage = 'MUSE_CLI_MODEL'
      const route = await chooseModel(ctx, agent, request.model, access)
      checkWorkspace(ctx, id, cwd)
      checkAgent(ctx, agent, id, cwd, preset)
      signal.throwIfAborted()
      stage = 'MUSE_CLI_UNCONFIRMED'
      published = id
      request.onEvent({ type: 'session', sessionId: id, cwd, preset, provider: route.provider, model: route.model })
      text = await drive(ctx, agent, request, route, access)
    } finally {
      await handle.dispose()
    }
    request.onEvent({ type: 'final', sessionId: id, text, reason: { kind: 'completed' } })
    return 0
  } catch (cause) {
    const problem = cause instanceof TurnFailure ? cause.problem : request.signal.aborted ? 'MUSE_CLI_CANCELLED' : stage
    const error = { code: problem, message: problems[problem] }
    request.onDiagnostic(error.message)
    request.onEvent({ type: 'error', ...error })
    request.onEvent({ type: 'final', ...published ? { sessionId: published } : {},
      reason: { kind: 'error', error }, text: '' })
    return problem === 'MUSE_CLI_CANCELLED' ? 130 : 1
  }
}
