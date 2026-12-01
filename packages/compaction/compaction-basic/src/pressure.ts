/**
 * Feasible pressure retention and unchanged-summary suppression identities.
 *
 * @module @deepseek-ai/dsh-compaction-basic/pressure
 */

import { createHash } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session, SessionSeq } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement, TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { selectCompactableRange } from './region.ts'
import { frameSummary } from './summarizer.ts'
import type { ResolvedCompactSpec } from './types.ts'

/** Inclusive current surface positions selected for a pressure summary. */
export interface PressureRange {
  readonly start: SessionSeq
  readonly end: SessionSeq
  /** Set when replacing the range reduces the request but cannot bring it below the pressure threshold. */
  readonly partial?: true
}

/** Optional selection rules for working-budget recovery and capped summary input. */
export interface PressureRangeOptions {
  /** Accept the largest useful range even when no range reaches the threshold. */
  readonly bestEffort?: boolean
  /** Upper bound for the selected messages, so the summary request stays under a provider's real limit. */
  readonly maxSelectedTokens?: number
  /** Receives the selection figures when a best-effort selection finds no range. */
  readonly onNoRange?: (facts: PressureSelectionFacts) => void
}

/** Figures behind a best-effort selection that found no summarizable range. */
export interface PressureSelectionFacts {
  readonly totalTokens: number
  readonly surfaceTokens: number
  readonly fixedTokens: number
  readonly systemTokens: number
  readonly thresholdTokens: number
  readonly retainedBudget: number
  readonly protectedTailTokens: number
  readonly maxSelectedTokens: number | null
  readonly surfaceNodes: number
}

/**
 * Keep the configured tail only while fixed request content leaves room for a nonempty checkpoint.
 * Tool-pair rounding may retain more; retry with the newest indivisible unit
 * before declining a tail that still leaves no checkpoint space.
 * @param session - current conversation surface and system-head event.
 * @param measurement - unified request and positional token prices.
 * @param spec - routed pressure threshold and configured retention budget.
 * @param meter - singleton estimator for checkpoint framing.
 * @param protectedNodes - current-step inputs whose earliest position and complete tail must remain verbatim.
 * @param options - best-effort acceptance and a cap on the selected summary input.
 * @returns a feasible balanced range, a partial range under `bestEffort`, or null when no useful replacement fits.
 */
export function selectPressureRange(
  session: Session,
  measurement: TokenMeasurement,
  spec: ResolvedCompactSpec,
  meter: TokenMeter,
  protectedNodes?: ReadonlySet<SessionSeq>,
  options: PressureRangeOptions = {},
): PressureRange | null {
  const head = measurement.nodes[0]
  // Positional node seqs always refer to committed log events.
  // oxlint-disable-next-line typescript/no-deprecated
  const hasSystemHead = head !== undefined && session.eventAt(head.seq)?.type === 'system/message'
  const systemTokens = hasSystemHead ? head.tokens : 0
  const fixedTokens = Math.max(0, measurement.totalTokens - measurement.surfaceTokens) + systemTokens
  const minimumCheckpointTokens = meter.estimateMessage(createUserMessage({
    content: frameSummary([{ type: 'text', text: 'x' }]),
    source: { kind: 'user' },
  }))
  const feasibleBudget = Math.min(spec.retainTokens, spec.thresholdTokens - fixedTokens - minimumCheckpointTokens - 1)
  // Fixed content is inferred as the measured total minus the surface prices, so a provider anchor far above the
  // per-node estimates can leave no feasible tail. Best effort then keeps the configured tail and summarizes older history.
  const retainedBudget = feasibleBudget < 0 && options.bestEffort === true ? spec.retainTokens : feasibleBudget
  if (retainedBudget < 0) return null
  const protectedStart = measurement.nodes.findIndex((node, index) => (
    !(hasSystemHead && index === 0) && protectedNodes?.has(node.seq)
  ))
  const minimumRetention = protectedStart < 0 ? 0
    : measurement.nodes.slice(protectedStart).reduce((total, node) => total + node.tokens, 0)
  const selectedTokensOf = (range: PressureRange): number => {
    const start = measurement.nodes.findIndex(node => node.seq === range.start)
    const end = measurement.nodes.findIndex(node => node.seq === range.end)
    return measurement.nodes.slice(start, end + 1).reduce((total, node) => total + node.tokens, 0)
  }
  const cap = options.maxSelectedTokens
  let fallback: PressureRange | undefined
  for (const retention of [Math.max(retainedBudget, minimumRetention), minimumRetention]) {
    let range = selectCompactableRange(session, measurement, retention)
    if (range === null) continue
    let selectedTokens = selectedTokensOf(range)
    if (cap !== undefined && selectedTokens > cap) {
      // Retain more of the tail so only the older part, within the cap, is summarized.
      range = selectCompactableRange(session, measurement, measurement.surfaceTokens - systemTokens - cap)
      if (range === null) continue
      selectedTokens = selectedTokensOf(range)
    }
    if (selectedTokens <= minimumCheckpointTokens) continue
    if (measurement.totalTokens - selectedTokens + minimumCheckpointTokens < spec.thresholdTokens) return range
    fallback ??= range
  }
  if (options.bestEffort !== true) return null
  if (fallback !== undefined) return { ...fallback, partial: true }
  options.onNoRange?.({
    totalTokens: measurement.totalTokens, surfaceTokens: measurement.surfaceTokens, fixedTokens, systemTokens,
    thresholdTokens: spec.thresholdTokens, retainedBudget, protectedTailTokens: minimumRetention,
    maxSelectedTokens: cap ?? null, surfaceNodes: measurement.nodes.length,
  })
  return null
}

/**
 * Identify the request policy and exact selected messages independently of tail appends.
 * @param session - logged envelope and projected selected content.
 * @param range - inclusive selected surface range.
 * @param spec - resolved policy whose changes permit another pressure attempt.
 * @returns a digest that changes when selected content, route, or policy changes.
 */
export function pressureSelectionKey(session: Session, range: PressureRange, spec: ResolvedCompactSpec): string {
  const nodes = session.surface.nodes
  const seqs = nodes.slice(nodes.indexOf(range.start), nodes.indexOf(range.end) + 1)
  // Selected positional node seqs always refer to committed log events.
  // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
  const messages = seqs.map(seq => session.deriveEventMessage(session.eventAt(seq)!))
  // A nonempty selected range has a committed surface head.
  // oxlint-disable-next-line typescript/no-non-null-assertion, typescript/no-deprecated
  const head = session.deriveEventMessage(session.eventAt(nodes[0]!)!)
  const system = head?.role === 'system' ? head : undefined
  return createHash('sha256').update(JSON.stringify({ header: session.requestHeader(), spec, system, seqs, messages })).digest('hex')
}
