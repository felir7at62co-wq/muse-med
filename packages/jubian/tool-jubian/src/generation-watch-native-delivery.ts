/** Native Session continuation held by the original execution owners. */
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-loop'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { HarnessError, MessageId } from '@deepseek-ai/dsh-llm'
import { generationExecutionIdentity, type GenerationSessionBindings, type GenerationExecutionLease,
  type GenerationSessionBinding } from './generation-binding.ts'
import { unchangedMandate, watchToolDenial } from './generation-mandate.ts'
import { recordedSubmissionBinding } from './generation-watch-attestor.ts'
import { deliverGenerationWatchNotice } from './generation-watch-delivery.ts'
import type { GenerationNoticeDelivery, GenerationWatchDeliveryProjection } from './generation-watch-delivery.ts'
import type { GenerationWatchGroupOrigin, GenerationWatchNotice, GenerationWatchRun } from './generation-watch-store.ts'

interface HeldContinuation {
  agent: Agent
  identity: Omit<GenerationSessionBinding, 'model'>
  lease: GenerationExecutionLease
  release(): void
}

/** One effect-owned native watcher delivery operation. */
export type NativeGenerationDelivery = (sessionId: SessionId, notice: GenerationWatchNotice, signal: AbortSignal,
  groupOrigin?: GenerationWatchGroupOrigin, groupReceiptId?: string, run?: GenerationWatchRun) => Promise<GenerationNoticeDelivery>

const sourceKind = 'jubian-generation-watch'
const continuationBusyCode = 'GENERATION_WATCH_CONTINUATION_BUSY'

/** Name a continuation for a refused workspace holder: its provider tasks, or its watch when none is known. */
function continuationHolder(run: GenerationWatchRun): string {
  const tasks = run.packs.flatMap(pack => pack.taskId === undefined ? [] : [String(pack.taskId)])
  return tasks.length === 0 ? `the generation watch continuation of watch ${run.id.slice(0, 12)}`
    : `the generation watch continuation for task ${tasks.join(', ')}`
}

/**
 * Guard pending and running automatic work at actual request and tool dispatch.
 * Each Session admits one pending delivery; a cancelled caller can be replaced before acquisition settles.
 * The held binding is released when the Agent becomes idle, or at the start of a later step that claims
 * none of its notices while none remain queued, running or awaiting a resume and no delivery is still
 * before enqueueing its notice.
 * No tool of that Agent runs at a step start, so later turns, such as those woken by subagent results, run as
 * ordinary turns; a later notice acquires the binding again.
 * @param ctx - The real native Host with owned Workspace storage and Session controller.
 * @param projection - Durable notice receipt reader.
 * @param bindings - This plugin instance's shared native execution guards.
 * @returns Native delivery; missing historical proof remains pending.
 */
export function createNativeGenerationDelivery(ctx: Context, projection: GenerationWatchDeliveryProjection,
  bindings: GenerationSessionBindings): NativeGenerationDelivery {
  const held = new Map<SessionId, HeldContinuation>()
  const pending = new Map<SessionId, { token: symbol; signal: AbortSignal }>()
  const notices = new Map<SessionId, { agent: Agent; ids: Set<string> }>()
  const automatic = new Map<string, GenerationWatchRun>()
  // A notice queued during a human turn must not change the permissions of that turn.
  const consumed = (agent: Agent) => projection.stateOf(agent.session).running.map(id => automatic.get(id))
  const inFlight = new Set<Promise<GenerationNoticeDelivery>>()
  // Notices whose delivery holds a binding and has not returned; one not yet enqueued keeps the binding.
  const delivering = new Map<SessionId, Set<string>>()
  const enqueuing = (agent: Agent) => {
    const ids = delivering.get(agent.session.id)
    if (ids === undefined) return false
    const state = projection.stateOf(agent.session).notices
    return [...ids].some(id => state[id] === undefined)
  }
  const lifetime = new AbortController()
  let closing = false
  const isClosing = () => closing || ctx.fiber.state === FiberState.UNLOADING || ctx.fiber.state === FiberState.DISPOSED
  const assertOpen = () => {
    if (isClosing()) throw new Error('GENERATION_WATCH_BINDING_CHANGED: automatic continuation producer unloaded')
  }
  const forgetFinished = (agent: Agent) => {
    const owned = notices.get(agent.id)
    if (owned === undefined) return
    const state = projection.stateOf(agent.session)
    for (const id of owned.ids) {
      const pending = agent.inbox.nextTurn.some(message => message.id === id) || agent.inbox.nextStep.some(message => message.id === id)
      if (!pending && state.notices[id] !== 'queued' && state.notices[id] !== 'running' && state.notices[id] !== 'guard-rejected') {
        owned.ids.delete(id)
        automatic.delete(id)
      }
    }
    if (owned.ids.size === 0) notices.delete(agent.id)
  }
  const park = (agent: Agent, ids: Set<string>) => {
    for (const id of ids) {
      if (agent.inbox.remove(MessageId(id))) agent.session.append('jubian/generation-notice-parked', { id })
    }
  }
  let teardownError: AggregateError | undefined
  ctx.effect(function* () {
    yield () => { if (teardownError !== undefined) throw teardownError }
    yield ctx.on('agent/pre-step', async ({ agent, messages }, next) => {
      let current = held.get(agent.session.id)
      if (current?.agent === agent && !isClosing() && !enqueuing(agent)
        && !messages.some(message => message.source.kind === sourceKind)) {
        forgetFinished(agent)
        // Only a remaining notice still needs this binding; this step and later ones run as ordinary work.
        if (!notices.has(agent.session.id)) { current.release(); current = undefined }
      }
      if (current === undefined) {
        if (messages.some(message => message.source.kind === sourceKind)) {
          throw new Error('GENERATION_WATCH_BINDING_CHANGED: original native execution binding is not held')
        }
        return next()
      }
      assertOpen()
      current.lease.assertCurrent()
      const result = await next()
      assertOpen()
      current.lease.assertCurrent()
      return result
    }, { prepend: true })
    yield ctx.on('agent/request', async ({ agent }, next) => {
      const current = held.get(agent.session.id)
      if (current !== undefined) { assertOpen(); current.lease.assertCurrent() }
      const result = await next()
      if (current !== undefined) { assertOpen(); current.lease.assertCurrent() }
      return result
    }, { prepend: true })
    yield ctx.on('llm/stream', async function* (options, next) {
      const current = options.sessionId === undefined ? undefined : held.get(options.sessionId)
      if (current === undefined) { yield* next(); return }
      assertOpen()
      current.lease.assertCurrent()
      for await (const chunk of next()) {
        assertOpen()
        current.lease.assertCurrent()
        yield chunk
      }
    }, { prepend: true })
    yield ctx.tools.guard((exec) => {
      const { agent } = exec
      if (!agent) return undefined
      const current = held.get(agent.session.id)
      if (current === undefined) return consumed(agent).length ? 'GENERATION_WATCH_BINDING_CHANGED: continuation released' : undefined
      try {
        assertOpen()
        current.lease.assertCurrent()
        return watchToolDenial(consumed(agent), projection.stateOf(agent.session).owner, exec.name, exec.arguments)
      }
      catch (error) { return `GENERATION_WATCH_BINDING_CHANGED: ${String(error)}` }
    })
    yield ctx.on('tools/execute', async (exec, next) => {
      const current = exec.agent === undefined ? undefined : held.get(exec.agent.session.id)
      if (current === undefined) return next()
      assertOpen()
      current.lease.assertCurrent()
      const original = exec.signal
      exec.signal = AbortSignal.any([original, current.lease.signal])
      try {
        const { agent } = exec
        if (agent) {
          const runs = consumed(agent)
          if (exec.name === 'jubian_media' || exec.name === 'drama_render') {
            for (const run of runs) {
              const args: unknown = exec.arguments
              const path = exec.name === 'jubian_media' && args && typeof args === 'object' && 'output_path' in args
                && typeof args.output_path === 'string' ? args.output_path : undefined
              if (!run || !await unchangedMandate(run, exec.signal, path)) {
                throw new HarnessError('交付清单或分包依据已变化。请保留原单并报告缺口。', 'GENERATION_WATCH_SCOPE')
              }
            }
          }
          const deny = watchToolDenial(runs, projection.stateOf(agent.session).owner, exec.name, exec.arguments)
          if (deny) throw new HarnessError(deny, 'GENERATION_WATCH_SCOPE')
        }
        current.lease.assertCurrent()
        return await next()
      } finally { exec.signal = original }
    }, { prepend: true })
    yield ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && !closing) { held.get(agent.session.id)?.release(); forgetFinished(agent) }
    })
    yield ctx.effect(() => async () => {
      closing = true
      const retained = [...held.values()]
      const running = retained.filter(current => current.agent.status === 'running')
      const failures: unknown[] = []
      for (const owned of notices.values()) {
        try { park(owned.agent, owned.ids) } catch (error) { failures.push(error) }
      }
      lifetime.abort(new Error('Automatic continuation producer unloaded'))
      for (const current of running) current.agent.cancel({ kind: 'hook', reason: 'Automatic continuation producer unloaded' }, { keepInbox: true })
      await Promise.allSettled([...inFlight])
      try {
        const settled = await Promise.allSettled(running.map(current => current.agent.whenIdle()))
        /* v8 ignore next -- whenIdle() rejects only if the driver promise rejects, and the driver
        swallows every failure in its own catch, so no settled entry is rejected. */
        for (const result of settled) if (result.status === 'rejected') failures.push(result.reason)
        for (const owned of notices.values()) {
          try {
            park(owned.agent, owned.ids)
            if (!await ctx.sessions.flush(owned.agent.session)) throw new Error('Automatic continuation parking did not persist')
          } catch (error) { failures.push(error) }
        }
      } finally {
        for (const current of retained) current.release()
        notices.clear()
        automatic.clear()
      }
      if (failures.length > 0) teardownError = new AggregateError(failures, 'Automatic continuation parking failed')
    })
  }, 'generation.nativeDelivery')

  const deliver: NativeGenerationDelivery = async (sessionId, notice, signal, groupOrigin, groupReceiptId, run) => {
    signal.throwIfAborted()
    if (isClosing()) return 'pending'
    if (run?.binding === undefined || run.sessionId !== sessionId || groupOrigin !== undefined || groupReceiptId !== undefined) return 'needs-review'
    if (ctx.get('agentLoop')?.config.durableInboxClaims !== true) return 'pending'
    const resolved = await ctx.sessionController.resolveAgent(sessionId)
    if ('error' in resolved) throw resolved.error
    signal.throwIfAborted()
    assertOpen()
    const { agent } = resolved
    const prior = projection.stateOf(agent.session).notices[notice.id]
    if (prior === 'settled' || prior === 'unknown' || prior === 'interrupted' || prior === 'needs-review') {
      if (!await ctx.sessions.flush(agent.session)) throw new Error('Generation notice settlement did not persist')
      return prior
    }
    const binding = run.binding
    if (!await ctx.sessions.flush(agent.session)) throw new Error('Original video submission did not persist')
    const before = await ctx.sessionPersistence.stat(sessionId)
    if (before === undefined) return 'pending'
    const handle = await ctx.sessionPersistence.open(sessionId, 'read')
    try {
      const { events } = await handle.read()
      if (run.packs.some(pack => !isDeepStrictEqual(binding, recordedSubmissionBinding(events, handle.inheritedEventCount,
        { runId: run.id, sessionId, key: pack.key, previewPath: pack.previewPath })))) return 'pending'
      const after = await ctx.sessionPersistence.stat(sessionId)
      if (after === undefined || after.revision !== before.revision) return 'pending'
    } finally { await handle.close() }
    signal.throwIfAborted()
    assertOpen()
    const identity = generationExecutionIdentity(binding)
    let current = held.get(sessionId)
    if (current?.lease.signal.aborted) current = undefined
    if (current !== undefined && (current.agent !== agent || !isDeepStrictEqual(current.identity, identity))) return 'pending'
    if (current === undefined) {
      const acquiring = pending.get(sessionId)
      if (acquiring !== undefined && !acquiring.signal.aborted) {
        // Another claimant already holds this Session; its own completion releases it.
        throw new HarnessError('This Session is still finishing an automatic continuation, so the generation request was not sent and nothing was charged. '
          + 'Retry this same request with the same idempotency key once that continuation ends (reconcile with jubian_storyboard reconcile_video if a previous attempt was already recorded).',
        continuationBusyCode)
      }
      const token = Symbol()
      pending.set(sessionId, { token, signal })
      try {
        const lease = await bindings.acquire(agent, binding, signal, continuationHolder(run))
        if (lease === undefined) return 'pending'
        try {
          signal.throwIfAborted()
          assertOpen()
          lease.assertCurrent()
        } catch (error) {
          lease.release()
          throw error
        }
        let active = true
        const cancel = () => { if (active && !isClosing()) agent.cancel({ kind: 'hook', reason: 'Original generation binding was revoked' }, { keepInbox: true }) }
        const release = () => {
          if (!active) return
          active = false
          if (held.get(sessionId)?.lease === lease) held.delete(sessionId)
          lease.signal.removeEventListener('abort', cancel)
          lease.release()
        }
        current = { agent, identity, lease, release }
        held.set(sessionId, current)
        lease.signal.addEventListener('abort', cancel, { once: true })
        /* v8 ignore if -- no await runs between the held.set above and this check, so the lease signal
        cannot change here; an aborted lease already threw inside acquire. */
        if (lease.signal.aborted) cancel()
      } finally {
        if (pending.get(sessionId)?.token === token) pending.delete(sessionId)
      }
    }
    let owned = notices.get(sessionId)
    if (owned === undefined) { owned = { agent, ids: new Set() }; notices.set(sessionId, owned) }
    owned.ids.add(notice.id)
    automatic.set(notice.id, run)
    const bindingStillHeld = () => { assertOpen(); current.lease.assertCurrent(); return Promise.resolve(true) }
    const inFlightNotices = delivering.get(sessionId) ?? new Set<string>()
    inFlightNotices.add(notice.id)
    delivering.set(sessionId, inFlightNotices)
    try {
      assertOpen()
      current.lease.assertCurrent()
      return await deliverGenerationWatchNotice(ctx, sessionId, notice, signal, undefined, undefined,
        bindingStillHeld, projection, bindingStillHeld)
    } catch (error) {
      current.release()
      throw error
    } finally {
      inFlightNotices.delete(notice.id)
      if (inFlightNotices.size === 0 && delivering.get(sessionId) === inFlightNotices) delivering.delete(sessionId)
      if (!closing && agent.status === 'idle') forgetFinished(agent)
    }
  }
  return (sessionId, notice, signal, groupOrigin, groupReceiptId, run) => {
    const operation = deliver(sessionId, notice, AbortSignal.any([signal, lifetime.signal]), groupOrigin, groupReceiptId, run)
    inFlight.add(operation)
    void operation.finally(() => inFlight.delete(operation))
      .catch((_error: unknown) => { /* The caller receives the operation failure. */ })
    return operation
  }
}
