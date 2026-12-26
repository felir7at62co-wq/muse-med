/** Bottom-status phases derived from Session interactions and the loaded timeline. */
import type { ConversationTimelineSnapshot } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ToolCallBlock } from '../contract/snapshot.ts'
import { isRunningTool } from '../contract/chat-nodes.ts'

/** Presentation of a user decision, an admitted request, or visible Turn activity. */
export type RunningPhase = 'preparing' | 'waiting' | 'reasoning' | 'responding' | 'working' | 'approval' | 'question'

/**
 * Check the live tool tree for a separate dispatched operation beside the pending call.
 * A parent waiting for its own child and a partial argument stream are not separate work.
 * @param calls - Active roots or the current call's nested dispatches.
 * @param callId - Pending call identity. Without one no independent dispatch can be established.
 * @returns true only for an identified wait with a distinct, unsettled sibling.
 */
export function hasParallelCall(calls: readonly ToolCallBlock[], callId: string | undefined): boolean {
  if (callId === undefined) return false
  const visit = (siblings: readonly ToolCallBlock[]): 'absent' | 'waiting' | 'parallel' => {
    let waiting = false
    let other = false
    for (const call of siblings) {
      if (!isRunningTool(call) || call.phase !== 'start') continue
      const state = call.callId === callId ? 'waiting' : visit(call.subCalls)
      if (state === 'parallel') return state
      if (state === 'waiting') waiting = true
      else other = true
    }
    return waiting ? other ? 'parallel' : 'waiting' : 'absent'
  }
  return visit(calls) === 'parallel'
}

/**
 * Distinguish initial preparation from an admitted request awaiting content.
 * A Step start does not establish provider queueing or network request timing.
 * @param timeline - Current Chat timeline, including Step-scoped Assistant data.
 * @param pendingKind - The current composer's interaction kind, if present. Other kinds leave the timeline in control.
 * @returns a presentation phase; incomplete evidence retains the general activity label.
 */
export function runningPhase(timeline: ConversationTimelineSnapshot, pendingKind?: string): RunningPhase {
  if (pendingKind === 'approval' || pendingKind === 'plan-review') return 'approval'
  if (pendingKind === 'question') return 'question'
  const turnNumber = timeline.turnOrder.at(-1)
  const turn = turnNumber === undefined ? undefined : timeline.turns.get(turnNumber)
  if (turn?.status !== 'open') return 'working'
  const step = turn.steps.at(-1)
  if (step === undefined) return turn.start === undefined ? 'working' : 'preparing'
  if (step.status !== 'open' || step.start === undefined) return 'working'
  const assistant = step.data.get('assistant-step')
  if (assistant?.status !== 'running') return 'working'
  const block = assistant.blocks.findLast(candidate =>
    candidate.kind === 'text' || candidate.kind === 'reasoning' ? candidate.text.trim() !== '' : true)
  if (block === undefined) return 'waiting'
  return block.kind === 'text' ? 'responding' : block.kind === 'reasoning' ? 'reasoning' : 'working'
}
