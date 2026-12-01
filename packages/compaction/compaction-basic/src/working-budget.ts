/**
 * Final request admission for an optional estimated working-context budget.
 * Local recovery rebuilds logged history rather than forwarding a stale request.
 * @module @deepseek-ai/dsh-compaction-basic/working-budget
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent, RequestErrorAction } from '@deepseek-ai/dsh-agent'
import type { CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import { isAgentLoopRequest, LlmError } from '@deepseek-ai/dsh-llm'
import type { StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-token-meter'
import { resolveTargetPolicy } from './config.ts'
import { assertNoActiveCompaction, CompactionCommitError } from './region.ts'
import type { ResolvedConfig } from './types.ts'

/** Local admission failure; provider-supplied copies do not authorize recovery. */
export const WORKING_CONTEXT_LIMIT = 'WORKING_CONTEXT_LIMIT'

interface WorkingRequest {
  readonly agent: Agent
  readonly step: number
  readonly previousNodes: ReadonlySet<SessionSeq>
  protectedNodes: readonly SessionSeq[]
  limit?: number
  safeInputBudget?: number
  /** Best-effort bound: the safe input budget clamped by `continueCeilingTokens`; it never stops a turn on its own. */
  continueBudget?: number
  attempts: number
  pending: boolean
  terminal: boolean
  useExistingContext: boolean
}

/** A turn's last recovery that ended above its working target and continued with retained context. */
interface MissedRecovery {
  readonly limit: number
  readonly measured: number
}

/** Size facts for a capacity stop; `largest` lists the heaviest surface entries, protected ones marked. */
interface CapacityFacts {
  readonly outcome: string
  readonly measured: number
  readonly safeInputBudget: number
  readonly largest: readonly { readonly seq: number; readonly tokens: number; readonly protected: boolean }[]
}

function capacityMessage(facts: CapacityFacts): string {
  const base = 'The request exceeds the model\'s estimated safe input budget and could not be reduced.'
  const parts = facts.largest.map(entry => `seq ${String(entry.seq)} ~${String(entry.tokens)} tokens${entry.protected ? ' (protected)' : ''}`)
  return `${base} Compaction ${facts.outcome}; working context is about ${String(facts.measured)} tokens; the model's safe input budget is ${String(facts.safeInputBudget)}.`
    + (parts.length === 0 ? '' : ` Largest context entries: ${parts.join(', ')}.`)
    + ' Existing work is retained; reduce these entries or start a new session part before continuing.'
}

/** A working-budget capacity stop that names the context's size and largest entries. */
function capacityStop(facts: CapacityFacts): LlmError {
  return LlmError.fromFailure({ message: capacityMessage(facts), code: WORKING_CONTEXT_LIMIT })
}

/** Fixed failures distinguish summary, durability and unknown capacity without exposing upstream details. */
function stopped(kind: 'summary' | 'persistence' | 'unavailable'): LlmError {
  switch (kind) {
    case 'summary':
      return LlmError.fromFailure({ message: 'Summarization is unavailable and the request exceeds the model\'s estimated safe input budget. Existing work is retained; retry when summarization is available.', code: 'COMPACTION_UNAVAILABLE' })
    case 'persistence':
      return LlmError.fromFailure({ message: 'The context checkpoint could not be saved. Existing work is retained; retry after storage is available.', code: 'COMPACTION_PERSISTENCE_FAILED' })
    case 'unavailable':
      return LlmError.fromFailure({ message: 'The model\'s safe input budget is unavailable. Existing work is retained; check the model capacity and output reservation.', code: 'CONTEXT_BUDGET_UNAVAILABLE' })
  }
}

/**
 * Compact finalized requests above their working target. Retained context may
 * continue below the calibrated model budget after output and headroom are reserved.
 * Auxiliary calls delegate unchanged. Disposal cancels and drains pending Agents;
 * already-captured conversation callbacks reject once this plugin is inactive.
 * @param ctx - compaction plugin context owning reversible listeners.
 * @param config - validated defaults and exact-target policies.
 * @param compact - pressure compaction operation with protected inputs, the effective admission limit, and whether
 * a partial summary is accepted because the request is at or above its continuation limit.
 */
export function registerWorkingBudget(
  ctx: Context,
  config: ResolvedConfig,
  compact: (
    agent: Agent, signal: AbortSignal, protectedNodes: readonly SessionSeq[], effectiveLimit: number, bestEffort: boolean,
  ) => Promise<CompactionResult | null>,
): void {
  const requests = new WeakMap<AbortSignal, WorkingRequest>()
  // Keyed by the turn's phase signal, so a missed recovery is forgotten when the turn ends.
  const missedRecoveries = new WeakMap<AbortSignal, MissedRecovery>()
  const capacityFacts = (
    agent: Agent, request: WorkingRequest, outcome: string, measured: number, safeInputBudget: number,
  ): CapacityFacts => {
    const protectedSeqs = new Set(request.protectedNodes)
    const largest = [...ctx.tokenMeter.measureWorkingContext(agent.session).nodes]
      .sort((left, right) => right.tokens - left.tokens).slice(0, config.capacityReportEntries)
      .map(node => ({ seq: node.seq, tokens: node.tokens, protected: protectedSeqs.has(node.seq) }))
    return { outcome, measured, safeInputBudget, largest }
  }
  const pending = new Map<AbortSignal, Agent>()
  let active = true

  ctx.effect(function* () {
    ctx.on('agent/request', ({ agent, step, signal }, next) => {
      const previous = requests.get(signal)
      if (previous?.agent !== agent || previous.step !== step) {
        requests.set(signal, {
          agent, step, previousNodes: new Set(agent.session.surface.nodes), protectedNodes: [],
          attempts: 0, pending: false, terminal: false, useExistingContext: false,
        })
      }
      return next()
    })

    ctx.on('llm/stream', (options, next) => {
      if (!isAgentLoopRequest(options) || options.purpose !== undefined) return next()
      return (async function* (): AsyncIterable<StreamChunk> {
        const signal = options.signal
        signal?.throwIfAborted()
        const request = signal === undefined
          ? /* v8 ignore next -- marked AgentLoop requests carry their live phase signal. */ undefined
          : requests.get(signal)
        // Agent events are scoped; a sibling preset can share this LLM service.
        if (signal === undefined || request === undefined) {
          yield* next()
          return
        }
        if (!active || request.agent.session.id !== options.sessionId || request.terminal) throw stopped('unavailable')
        const policy = resolveTargetPolicy(config, options)
        const limit = policy.workingTokenLimit
        if (limit === undefined) {
          yield* next()
          return
        }
        const previousContext = request.agent.session.requestContext()
        let effectiveLimit = limit
        pending.set(signal, request.agent)
        const info = await ctx.llm.resolveModelInfo(options.provider, options.model, signal)
          .finally(() => { pending.delete(signal) })
        signal.throwIfAborted()
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposal can occur while model metadata resolves.
        if (!active) throw stopped('unavailable')
        delete request.safeInputBudget
        delete request.continueBudget
        if (info.context !== undefined) {
          const window = info.context.contextWindow
          const reserved = options.maxTokens ?? info.defaultMaxTokens ?? 0
          if (!Number.isInteger(window) || window <= 0 || !Number.isInteger(reserved) || reserved < 0) throw stopped('unavailable')
          const available = window - reserved
          if (available <= 0) throw stopped('unavailable')
          const headroom = policy.adaptiveBudget && policy.headroomTokens >= available
            ? Math.floor(available * policy.thresholdRatio)
            : policy.headroomTokens
          request.safeInputBudget = available - headroom
          if (request.safeInputBudget <= 0) throw stopped('unavailable')
          effectiveLimit = Math.min(limit, request.safeInputBudget)
          request.continueBudget = Math.min(request.safeInputBudget, policy.continueCeilingTokens ?? request.safeInputBudget)
        }
        request.limit = effectiveLimit
        const measured = ctx.tokenMeter.measureWorkingContext(request.agent.session).totalTokens
        if (previousContext?.workingTokenLimit !== effectiveLimit || previousContext.workingContextTokens !== measured) {
          request.agent.session.append('request/context', {
            ...previousContext, provider: options.provider, model: options.model,
            ...(info.context === undefined ? {} : { contextWindow: info.context.contextWindow }),
            workingTokenLimit: effectiveLimit, workingContextTokens: measured,
          })
        }
        // Only the model's safe input budget stops a turn; continueCeilingTokens selects best-effort summaries.
        const belowSafeBudget = request.safeInputBudget !== undefined && measured < request.safeInputBudget
        const missed = missedRecoveries.get(signal)
        // A recovery that already missed its target this turn is not repeated on every later step:
        // the request continues until the context grows by recoveryRegrowthTokens past that attempt.
        const withinMissedRecovery = missed !== undefined && policy.recoveryRegrowthTokens !== undefined
          && missed.limit === effectiveLimit && measured < missed.measured + policy.recoveryRegrowthTokens
        if (measured < effectiveLimit || ((request.useExistingContext || withinMissedRecovery) && belowSafeBudget)) {
          yield* next()
          return
        }
        if (request.attempts >= policy.maxOverflowRetries) {
          if (belowSafeBudget) { yield* next(); return }
          if (request.safeInputBudget === undefined) throw stopped('unavailable')
          throw capacityStop(capacityFacts(request.agent, request, 'was not attempted (recovery retries are used up)',
            measured, request.safeInputBudget))
        }
        request.protectedNodes = request.agent.session.surface.nodes.filter(seq => !request.previousNodes.has(seq))
        request.pending = true
        yield {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: {
              code: WORKING_CONTEXT_LIMIT,
              message: 'Estimated working context exceeds its configured budget; history must be compacted before sending.',
            },
          },
        }
      })()
    }, { prepend: true })

    ctx.on('agent/request-error', async ({ agent, failure, signal }, next): Promise<RequestErrorAction> => {
      const request = requests.get(signal)
      if (failure.code !== WORKING_CONTEXT_LIMIT || request?.pending !== true || request.agent !== agent) return next()
      request.pending = false
      request.attempts++
      signal.throwIfAborted()
      const header = agent.session.requestHeader()
      /* v8 ignore if -- pending recovery follows the Loop's committed request/header, which the Session never removes. */
      if (header === undefined) {
        request.terminal = true
        throw stopped('unavailable')
      }
      const policy = resolveTargetPolicy(config, header.config)
      const limit = request.limit
      if (!active || limit === undefined || request.attempts > policy.maxOverflowRetries) {
        request.terminal = true
        throw stopped('unavailable')
      }
      pending.set(signal, agent)
      try {
        let summaryFailed = false
        let outcome = 'found no history range it could summarize'
        try {
          // Partial summaries are spent only when retained context could not otherwise continue.
          const bestEffort = request.continueBudget !== undefined
            && ctx.tokenMeter.measureWorkingContext(agent.session).totalTokens >= request.continueBudget
          if (await compact(agent, signal, request.protectedNodes, limit, bestEffort) !== null) outcome = 'summarized part of the history'
        } catch (error: unknown) {
          signal.throwIfAborted()
          if (error instanceof CompactionCommitError) throw stopped('persistence')
          summaryFailed = true
          outcome = `failed: ${String(error)}`
        }
        signal.throwIfAborted()
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposal can run while compaction is awaited.
        /* v8 ignore if -- disposal aborts this pending recovery before the immediately preceding cancellation check. */ if (!active) throw stopped('unavailable')
        try { assertNoActiveCompaction(agent.session, 'working-context recovery') }
        catch (_error: unknown) { throw stopped('persistence') }
        try {
          const flushed = await ctx.sessions.flush(agent.session)
          signal.throwIfAborted()
          if (!flushed) throw stopped('persistence')
        } catch (_error: unknown) {
          signal.throwIfAborted()
          throw stopped('persistence')
        }
        signal.throwIfAborted()
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- disposal can run while persistence is awaited.
        /* v8 ignore if -- disposal aborts this pending recovery before the immediately preceding cancellation check. */ if (!active) throw stopped('unavailable')
        const measured = ctx.tokenMeter.measureWorkingContext(agent.session).totalTokens
        const context = agent.session.requestContext()
        if (context?.workingTokenLimit !== limit || context.workingContextTokens !== measured) {
          agent.session.append('request/context', {
            ...context, provider: header.config.provider, model: header.config.model,
            workingTokenLimit: limit, workingContextTokens: measured,
          })
        }
        if (measured < limit) return { kind: 'retry' }
        const facts = `compaction ${outcome}; ${String(measured)} estimated tokens, target ${String(limit)}`
        if (request.safeInputBudget !== undefined && measured < request.safeInputBudget) {
          request.useExistingContext = true
          missedRecoveries.set(signal, { limit, measured })
          const ceiling = request.continueBudget !== undefined && measured >= request.continueBudget
            ? `; above the continuation ceiling ${String(request.continueBudget)}` : ''
          ctx.logger.warn(`compaction recovery ${summaryFailed ? 'failed' : 'did not reach its target'} (${facts}${ceiling}); `
            + `continuing with retained context below the safe input budget ${String(request.safeInputBudget)}`)
          return { kind: 'retry' }
        }
        if (request.safeInputBudget === undefined) throw stopped('unavailable')
        ctx.logger.warn(`compaction recovery stopped the turn (${facts}); safe input budget ${String(request.safeInputBudget)}`)
        if (summaryFailed) throw stopped('summary')
        throw capacityStop(capacityFacts(agent, request, outcome, measured, request.safeInputBudget))
      } catch (error: unknown) {
        request.terminal = true
        signal.throwIfAborted()
        throw error
      } finally {
        pending.delete(signal)
      }
    }, { prepend: true })

    yield async () => {
      active = false
      const waits: Promise<void>[] = []
      for (const [signal, agent] of pending) {
        if (!signal.aborted) agent.cancel({ kind: 'parent' })
        waits.push(agent.whenIdle())
      }
      await Promise.allSettled(waits)
      pending.clear()
    }
  }, 'working-context: cancel and drain pending compaction')
}
