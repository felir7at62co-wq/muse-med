/** Restrict official writes to the live human request and persist its report-only decision before dispatch. */
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, realpath, rename } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { type Context, FiberState } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { OfficialProductionError } from './official-production-error.ts'

/** Private Host access to the request currently authorizing a production tool. */
export interface OfficialTurnScope {
  /**
   * Check the live execution again immediately before dispatch.
   * @param exec - Original executor-owned invocation.
   * @returns Its admitted user message ID, or undefined when missing, stale or closed.
   * Only the invocation that sealed a report-only request may still check its own ID.
   */
  current(exec: ToolExecution): string | undefined
  /**
   * Seal a confirmed report-only request before sending. This does not send the request.
   * @param exec - Original execution that asked the Host question.
   * @param ownerMessage - User message captured before asking.
   * @returns After the restriction survives a restart and its owner is still current.
   * @throws OfficialProductionError on stale authority or unverifiable storage. Do not dispatch.
   */
  finish(exec: ToolExecution, ownerMessage: string): Promise<void>
}

// Keep the admitted ID even when new input revokes write access. Pending input cannot lift a prior restriction.
const stateSchema = z.object({
  inherited: z.int().nonnegative(), owner: z.string().nullable(), seq: z.int(), eligible: z.boolean(),
})
type State = z.infer<typeof stateSchema>
type Closure = { owner: string; submitting?: ToolExecution['token'] }

function digest(id: string): string {
  return createHash('sha256').update(id).digest('hex')
}

function denied(): never {
  throw new OfficialProductionError('JUBIAN_MCP_SCOPE')
}

function unavailable(): never {
  throw new OfficialProductionError('JUBIAN_MCP_LEDGER')
}

/** Only an absent entry is negative evidence. Never follow a substituted link into another scope. */
async function directory(path: string, forbidden = 0o077): Promise<boolean> {
  const stat = await lstat(path).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  })
  if (!stat) return false
  if (!stat.isDirectory() || (process.platform !== 'win32'
    && (stat.uid !== process.geteuid?.() || (stat.mode & forbidden) !== 0))) unavailable()
  return true
}

async function checkHome(home: string): Promise<void> {
  if (!isAbsolute(home) || !await directory(home, 0o022)) unavailable()
  const physical = await realpath(home)
  if (physical !== home && !(process.platform === 'darwin' && /^\/(?:tmp|var)\//u.test(home) && physical === '/private' + home)) unavailable()
}

async function flush(path: string): Promise<void> {
  if (process.platform === 'win32') return
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { await handle.sync() } finally { await handle.close() }
}

/** The private stop marker contains only hashed directory names. It carries no arguments or receipts. */
async function seal(home: string, session: string, owner: string): Promise<void> {
  await checkHome(home)
  const root = join(home, 'jubian-official-report')
  const scope = join(root, digest(session))
  await mkdir(root, { mode: 0o700 }).catch((error: unknown) => {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
  })
  if (!await directory(root) || await directory(scope + '.' + digest(owner))) unavailable()
  // A second Host cannot replace this Session's active decision.
  await mkdir(scope, { mode: 0o700 })
  await mkdir(join(scope, digest(owner)), { mode: 0o700 })
  for (const path of [scope, root, home]) await flush(path)
}

/** A replayed ID cannot prove that a new human prompt ended this restriction. Archive it only on a live admission. */
async function sealed(home: string, session: string, owner: string | null, current: () => boolean): Promise<boolean> {
  const root = join(home, 'jubian-official-report')
  const scope = join(root, digest(session))
  if (!await directory(root) || !await directory(scope)) return false
  if (owner === null) return true
  const entries = await readdir(scope)
  const previous = entries[0]
  if (entries.length !== 1 || !previous || !/^[0-9a-f]{64}$/u.test(previous)
    || !await directory(join(scope, previous))) unavailable()
  if (previous === digest(owner)) return true
  await checkHome(resolve(home))
  if (!current()) return true
  await rename(scope, scope + '.' + previous)
  await flush(root)
  return false
}

/**
 * Register an optional Session projection, an executor guard and a check at tool dispatch.
 * @param ctx - Official tool lifetime. Reads remain available without the projection in a fresh Session.
 * @param home - Existing absolute Host home, shared with the official ledger.
 * @returns Synchronous authority checks and an awaited report-only seal. Missing services disable writes.
 */
export function registerOfficialScope(ctx: Context, home: string): OfficialTurnScope {
  const desktop = process.env.MUSE_DESKTOP_HOST === '1'
  const closed = new WeakMap<Session, Closure>()
  // One active Session owns its writer. A restored Session or a reloaded plugin always checks the sidecar anew.
  const checked = new WeakMap<Session, { owner: string | null; stopped: Promise<boolean> }>()
  const running = new WeakMap<ToolExecution, { token: ToolExecution['token']; input: State }>()
  // Injected and tool-deferred context can carry a user role. It cannot replace an ordinary inbox receipt.
  const received = new WeakMap<Session, string>()
  ctx.on('agent/inbox/inserted', ({ agent, message, contextOrigin }) => {
    if (message.source.kind !== 'user') return
    if (contextOrigin === undefined) received.set(agent.session, message.id)
    else received.delete(agent.session)
  }, { global: true })
  ctx.on('agent/inbox/discarded', ({ agent, message }) => {
    if (received.get(agent.session) === message.id) received.delete(agent.session)
  }, { global: true })
  let projection: ProjectionHandle<State> | undefined
  ctx.inject(['sessionProjections', 'agents', 'sessions'], async (scope) => {
    const handle = await scope.sessionProjections.register({
      key: 'jubianOfficialTurn', stateSchema, stateVersion: 1,
      init: (_header, inherited) => ({ inherited, owner: null, seq: -1, eligible: false }),
      apply(state, event) {
        if (event.seq < state.inherited) return state
        if (event.type === 'user/message' && event.data.source.kind === 'user') {
          return { ...state, owner: event.data.id, seq: event.seq, eligible: true }
        }
        if (state.eligible && (event.type === 'turn/start'
          || (event.type === 'turn/end' && event.data.reason.kind !== 'completed')
          || (event.type === 'agent/inbox/spliced' && event.data.inserted.some(item => item.source.kind === 'user')))) {
          return { ...state, eligible: false }
        }
        return state
      },
    })
    scope.fiber.assertActive()
    projection = handle
    return () => { if (projection === handle) projection = undefined }
  })

  const input = (agent: Agent) => {
    if (ctx.fiber.state !== FiberState.ACTIVE || !projection || ctx.get('agents')?.get(agent.id) !== agent
      || ctx.get('sessions')?.get(agent.id) !== agent.session) return undefined
    const state = projection.stateOf(agent.session)
    if (!state.eligible || !state.owner || state.seq < agent.session.firstLiveSeq
      || state.owner !== received.get(agent.session) || agent.session.header.origin === 'subagent'
      || agent.inbox.nextStep.some(item => item.source.kind === 'user')
      || agent.inbox.nextTurn.some(item => item.source.kind === 'user')) return undefined
    const controller = ctx.get('sessionController')
    if (controller ? !controller.isDesktopOwnerTurn(agent) : desktop) return undefined
    return state
  }
  const blocked = (agent: Agent) => {
    const prior = closed.get(agent.session)
    if (prior === undefined) return false
    const owner = input(agent)?.owner
    return !owner || prior.owner === owner
  }
  ctx.effect(() => ctx.tools.guard(({ agent }) => {
    if (!agent || !blocked(agent)) return
    const error = new OfficialProductionError('JUBIAN_MCP_SCOPE')
    return { reason: error.message, info: { name: error.name, code: error.code } }
  }), 'tool-jubian: restrict tools after a report-only submission')

  // Pair with the synchronous guard for cold Sessions and calls prepared before the decision.
  ctx.on('tools/execute', async (exec, next) => {
    const { agent } = exec
    if (!agent) return next()
    const state = input(agent)
    const owner = state?.owner ?? null
    let check = checked.get(agent.session)
    if (!check || check.owner !== owner) {
      check = { owner, stopped: sealed(home, agent.id, owner, () => input(agent) === state) }
      checked.set(agent.session, check)
    }
    let stopped: boolean
    try { stopped = await check.stopped }
    catch { return unavailable() }
    if (input(agent) !== state || blocked(agent)) denied()
    if (stopped) {
      if (owner !== null) closed.set(agent.session, { owner })
      denied()
    }
    if (owner !== null) closed.delete(agent.session)
    if (state) running.set(exec, { token: exec.token, input: state })
    try { return await next() } finally { running.delete(exec) }
  }, { prepend: true })

  const current = (exec: ToolExecution): string | undefined => {
    const { agent } = exec
    const call = running.get(exec)
    if (!agent || !call || call.token !== exec.token || exec.signal.aborted || !isAbsolute(home)) return undefined
    const state = input(agent)
    if (!state?.owner || call.input !== state) return undefined
    const prior = closed.get(agent.session)
    if (prior?.owner === state.owner && prior.submitting !== exec.token) return undefined
    return state.owner
  }

  return {
    current,
    async finish(exec, ownerMessage) {
      const { agent } = exec
      if (!agent || current(exec) !== ownerMessage || blocked(agent)) denied()
      const decision: Closure = { owner: ownerMessage }
      closed.set(agent.session, decision)
      checked.delete(agent.session)
      try {
        // Preserve the message used to locate this stop even if the Host dies before tool/result.
        const sessions = ctx.get('sessions')
        if (!sessions || (!await sessions.flush(agent.session) && ctx.get('sessionPersistence'))) unavailable()
        await seal(resolve(home), agent.id, ownerMessage)
      } catch { return unavailable() }
      decision.submitting = exec.token
      if (current(exec) !== ownerMessage) denied()
    },
  }
}
