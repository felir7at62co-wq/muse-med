/**
 * Feasible pressure retention and unchanged-summary suppression identities.
 *
 * @module @deepseek-ai/dsh-compaction-basic/pressure
 */

import { createHash } from 'node:crypto'
import { toolPairingBalancedAfter } from '@deepseek-ai/dsh-compaction'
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
}

/** Extend a feasible prefix only across complete tool exchanges, never across steering or the newest unit. */
function includeOlderToolRuns(
  session: Session,
  measurement: TokenMeasurement,
  range: PressureRange,
  end: number,
  excess: number,
  protectedNodes?: ReadonlySet<SessionSeq>,
): PressureRange {
  const messages = session.deriveMessages()
  if (messages.length !== measurement.nodes.length) return range
  let cutoff = range.end
  for (const [offset, node] of measurement.nodes.slice(end + 1, -1).entries()) {
    const message = messages[end + 1 + offset]
    if (protectedNodes?.has(node.seq)) break
    if (message?.role !== 'tool' && !(message?.role === 'assistant'
      && message.content.some(block => block.type === 'tool-call'))) break
    excess -= node.tokens
    if (!toolPairingBalancedAfter(session, node.seq)) continue
    cutoff = node.seq
    if (excess <= 0) break
  }
  return { start: range.start, end: cutoff }
}

/**
 * Keep the configured tail only while fixed request content leaves room for a nonempty checkpoint.
 * Tool-pair rounding may retain more; retry with the newest indivisible unit
 * before declining a tail that still leaves no checkpoint space.
 * With an adaptive working limit, reserve the summary cap and apply the routed
 * threshold ratio to the remaining space as a soft target for tool-heavy tails.
 * @param session - current conversation surface and system-head event.
 * @param measurement - unified request and positional token prices.
 * @param spec - routed pressure threshold and configured retention budget.
 * @param meter - singleton estimator for checkpoint framing.
 * @param protectedNodes - current-step inputs whose earliest position and complete tail must remain verbatim.
 * @returns a feasible balanced range, or null when no useful replacement fits.
 */
export function selectPressureRange(
  session: Session,
  measurement: TokenMeasurement,
  spec: ResolvedCompactSpec,
  meter: TokenMeter,
  protectedNodes?: ReadonlySet<SessionSeq>,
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
  const available = spec.thresholdTokens - fixedTokens - minimumCheckpointTokens - 1
  const retainedBudget = Math.min(spec.retainTokens, available)
  if (retainedBudget < 0) return null
  const protectedStart = measurement.nodes.findIndex((node, index) => (
    !(hasSystemHead && index === 0) && protectedNodes?.has(node.seq)
  ))
  const minimumRetention = protectedStart < 0 ? 0
    : measurement.nodes.slice(protectedStart).reduce((total, node) => total + node.tokens, 0)
  for (const retention of [Math.max(retainedBudget, minimumRetention), minimumRetention]) {
    const range = selectCompactableRange(session, measurement, retention)
    if (range === null) continue
    const start = measurement.nodes.findIndex(node => node.seq === range.start)
    const end = measurement.nodes.findIndex(node => node.seq === range.end)
    const selectedTokens = measurement.nodes.slice(start, end + 1).reduce((total, node) => total + node.tokens, 0)
    if (selectedTokens <= minimumCheckpointTokens
      || measurement.totalTokens - selectedTokens + minimumCheckpointTokens >= spec.thresholdTokens) continue
    if (!spec.adaptiveBudget || spec.workingTokenLimit === undefined) return range
    const target = Math.floor(Math.max(0, available - spec.maxTokens) * spec.thresholdRatio)
    const tail = measurement.surfaceTokens - systemTokens - selectedTokens
    if (tail <= target) return range
    return includeOlderToolRuns(session, measurement, range, end, tail - target, protectedNodes)
  }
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
