/** Idle eviction of the Web Agents one Session Agent controller created or resumed. */

import { setImmediate as yieldTurn } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { errorChain } from '@deepseek-ai/dsh-llm'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-workspace'

/** Idle Agent eviction policy after Config defaults are applied. */
export interface AgentResidencyPolicy {
  /** Milliseconds an idle Agent stays resident after its last use; `0` evicts none for idleness. */
  readonly idleTtlMs: number
  /** Milliseconds between sweeps; positive. */
  readonly sweepIntervalMs: number
  /** Most Agents one sweep disposes for idleness; the rest wait for the next sweep. Unbounded when omitted. */
  readonly maxIdleEvictions?: number
  /** Most owned Agents kept resident; idle Agents above it are evicted least recently used first. */
  readonly maxResident?: number
}

/** One owned Agent, its disposer, and the time it was last used. */
interface ResidentAgent {
  readonly handle: AgentHandle
  lastUsed: number
}

/**
 * Holds the handles of the Agents one controller created or resumed and
 * disposes idle ones on a periodic sweep, giving the event loop a turn after each disposal. Nothing is evicted without a
 * mounted `sessionPersistence`. An Agent is evicted only while its Session has
 * at least one event (a backend may store a Session only on its first append),
 * it is the live registry entry, its status is `idle`, no turn is open, both inbox
 * lists are empty, the Subagent runtime reports no tree work, every
 * `workspace/session-activity` provider reports nothing, `pinned` is false, and
 * nothing used it during the check. Use is a `resolve`, create, claim, or an
 * `agent/status` transition. The disposal runs from the Agent's claimed idle
 * maintenance phase, as Subagent settlement does; the next resolve of the
 * Session waits for it and resumes from persistence.
 */
export class AgentResidency {
  private readonly resident = new Map<SessionId, ResidentAgent>()
  private readonly evictions = new Map<SessionId, { session: Session; settled: Promise<void> }>()
  private sweeping: Promise<void> | undefined
  private stopped = false
  private evictedCount = 0

  /**
   * @param ctx - controller context; its fiber owns the listeners and the sweep timer.
   * @param policy - idle lifetime, sweep cadence, and optional resident cap.
   * @param pinned - whether the controller has an operation in flight for a Session.
   */
  constructor(
    private readonly ctx: Context,
    private readonly policy: AgentResidencyPolicy,
    private readonly pinned: (sessionId: SessionId) => boolean,
  ) {}

  /** Follow Agent use and disposal, and start the sweep when the policy can evict. */
  install(): void {
    const ctx = this.ctx
    ctx.on('agent/disposed', ({ agent }) => {
      if (this.resident.get(agent.id)?.handle.agent === agent) this.resident.delete(agent.id)
    })
    ctx.on('agent/status', ({ agent }) => { this.touch(agent) })
    if (this.policy.idleTtlMs === 0 && this.policy.maxResident === undefined) return
    ctx.effect(() => {
      const timer = setInterval(() => { this.sweep() }, this.policy.sweepIntervalMs)
      timer.unref()
      return async () => {
        this.stopped = true
        clearInterval(timer)
        await this.sweeping
      }
    }, 'session-controller: idle Agent sweep')
  }

  /**
   * Keep the disposer of an Agent this controller created or resumed.
   * @param handle - the handle `ctx.agents.create()` or `resume()` returned.
   * @returns the handle's Agent.
   */
  adopt(handle: AgentHandle): Agent {
    const { agent } = handle
    // A handle whose Agent already left the registry gets no entry: its disposal edge has passed.
    if (this.ctx.agents.get(agent.id) === agent) this.resident.set(agent.id, { handle, lastUsed: Date.now() })
    return agent
  }

  /**
   * Record a use of an owned Agent.
   * @param agent - Agent returned to a caller or changing status; other Agents are ignored.
   */
  touch(agent: Agent): void {
    const entry = this.resident.get(agent.id)
    if (entry?.handle.agent === agent) entry.lastUsed = Date.now()
  }

  /**
   * Read the disposal in progress for a Session.
   * @param sessionId - Session whose Agent may be leaving.
   * @returns a Promise fulfilled once that Agent left the registry, or undefined when none is leaving.
   */
  settled(sessionId: SessionId): Promise<void> | undefined {
    return this.evictions.get(sessionId)?.settled
  }

  /**
   * Identify the departing Session even if a replacement reuses its id.
   * @param session - instance leaving the live registry.
   * @returns whether this sweep is releasing that exact instance for later resume.
   */
  isEvicting(session: Session): boolean {
    return this.evictions.get(session.id)?.session === session
  }

  /**
   * Read and reset the number of Agents the sweeps disposed since the previous call.
   * @returns the count.
   */
  takeEvictions(): number {
    const taken = this.evictedCount
    this.evictedCount = 0
    return taken
  }

  /** Start one sweep unless the previous one is still running. */
  private sweep(): void {
    if (this.sweeping !== undefined) return
    this.sweeping = this.evictIdle().finally(() => { this.sweeping = undefined })
  }

  /** Evict expired idle Agents and, above the cap, the least recently used idle ones. */
  private async evictIdle(): Promise<void> {
    // Without persistence a disposed Session cannot be resumed.
    if (this.ctx.get('sessionPersistence') === undefined) return
    const now = Date.now()
    const { idleTtlMs, maxResident, maxIdleEvictions = Infinity } = this.policy
    let excess = maxResident === undefined ? 0 : this.resident.size - maxResident
    let evictedForIdleness = 0
    const candidates = [...this.resident.values()].sort((left, right) => left.lastUsed - right.lastUsed)
    for (const entry of candidates) {
      const expired = idleTtlMs > 0 && now - entry.lastUsed >= idleTtlMs
      if (this.stopped || (!expired && excess <= 0)) return
      // The cap counts only the evictions idleness alone asks for; the resident cap is enforced in full.
      const forced = excess > 0
      if (!forced && evictedForIdleness >= maxIdleEvictions) return
      if (await this.evict(entry)) {
        if (!forced) evictedForIdleness += 1
        this.evictedCount += 1
        excess -= 1
        // The timers and network reads of the Host wait for the main thread, and a disposal can run long.
        await yieldTurn()
      }
    }
  }

  /** @returns whether the Agent was disposed. */
  private async evict(entry: ResidentAgent): Promise<boolean> {
    const { agent } = entry.handle
    const observed = entry.lastUsed
    if (!this.quiet(entry)) return false
    let activity: readonly unknown[]
    try {
      activity = await this.ctx.waterfall('workspace/session-activity', { sessionId: agent.id }, () => Promise.resolve([]))
    } catch (error: unknown) {
      this.ctx.logger.warn(`session-controller: activity of "${agent.id}" could not be read; its Agent stays resident: ${errorChain(error)}`)
      return false
    }
    if (activity.length > 0 || this.stopped || entry.lastUsed !== observed || !this.quiet(entry)) return false
    const disposal = Promise.withResolvers<void>()
    try {
      void agent.runMaintenance(() => {
        this.resident.delete(agent.id)
        // Disposal listeners can resolve this id before dispose() returns.
        this.evictions.set(agent.id, { session: agent.session, settled: disposal.promise })
        disposal.resolve(this.disposeIdle(entry.handle))
        return Promise.resolve()
      })
    } catch (error: unknown) {
      // runMaintenance throws synchronously only when another activity owns the idle-looking Agent.
      void error
      return false
    }
    await disposal.promise
    return true
  }

  private async disposeIdle(handle: AgentHandle): Promise<void> {
    try {
      await handle.dispose()
    } catch (error: unknown) {
      this.ctx.logger.warn(`session-controller: disposing idle Agent "${handle.agent.id}" failed: ${errorChain(error)}`)
    } finally {
      this.evictions.delete(handle.agent.id)
    }
  }

  /** Whether the entry's Agent is live, idle, and holds no pending or delegated work. */
  private quiet(entry: ResidentAgent): boolean {
    const { agent } = entry.handle
    return this.resident.get(agent.id) === entry
      && this.ctx.agents.get(agent.id) === agent
      && !this.pinned(agent.id)
      && agent.session.seq > 0
      && agent.status === 'idle'
      && this.ctx.agents.turnBoundaryOf(agent.session).openTurnStartSeq === null
      && agent.inbox.nextTurn.length === 0
      && agent.inbox.nextStep.length === 0
      && this.ctx.get('subagents')?.hasTreeWork(agent) !== true
  }
}
