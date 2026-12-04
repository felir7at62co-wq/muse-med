/** Bind live video watcher work to a submission made in the exact closed revision. */
import type { TurnBoundaryProjection } from '@deepseek-ai/dsh-agent'
import type { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'

const watchNotice = z.object({ kind: z.literal('jubian-generation-watch') })
const submittedRun = z.object({
  [TOOL_BODY_META_KEY]: z.object({
    generationWatchId: z.string(),
    submission: z.object({ method: z.enum(['submit_video', 'submit_video_batch', 'generate']) }),
  }),
})

/**
 * Check that the open native watcher turn is returning results for a real submission in the same assignment.
 * @param events - Current validated Session history.
 * @param briefSeq - First sequence belonging to the assignment.
 * @param blockedSeq - Last observed sequence in the assignment's prior blocked report.
 * @param boundary - Host projection of the currently open turn.
 * @param callId - Native invocation id of the current report call.
 * @param activeRunId - Original watch run owned by this exact current Agent and notice lease.
 * @returns True only for the current report of a watch enrolled before this assignment was closed.
 */
export function completedWatchRunMatches(
  events: readonly SessionEvent[],
  briefSeq: number,
  blockedSeq: number | undefined,
  boundary: TurnBoundaryProjection,
  callId: ToolCallId | undefined,
  activeRunId: (noticeId: MessageId) => string | undefined,
): boolean {
  const start = boundary.openTurnStartSeq
  if (start === null || callId === undefined) return false
  const call = events.find(event => event.type === 'tool/call' && event.seq > start && event.data.turn === boundary.lastTurn
    && event.data.name === 'coordinator_report' && event.data.callId === callId)
  return call !== undefined && activeWatchRunMatches(events, briefSeq, blockedSeq, boundary, activeRunId, call.seq)
}

/**
 * Match a currently leased watcher to its original submission in the already-blocked assignment.
 * @param events - Current validated Session history.
 * @param briefSeq - First sequence belonging to the assignment.
 * @param blockedSeq - Last observed sequence in the assignment's prior blocked report.
 * @param boundary - Host projection of the currently open turn.
 * @param activeRunId - Original watch run owned by this exact current Agent and notice lease.
 * @param beforeSeq - Optional exclusive limit for notices consumed before a specific tool call.
 * @returns True only while this open turn owns a watch enrolled before this assignment was closed.
 */
export function activeWatchRunMatches(
  events: readonly SessionEvent[],
  briefSeq: number,
  blockedSeq: number | undefined,
  boundary: TurnBoundaryProjection,
  activeRunId: (noticeId: MessageId) => string | undefined,
  beforeSeq = Number.POSITIVE_INFINITY,
): boolean {
  const start = boundary.openTurnStartSeq
  if (blockedSeq === undefined || start === null || start <= blockedSeq) return false
  return events.some((event) => {
    if (event.type !== 'user/message' || event.seq <= start || event.seq >= beforeSeq || !watchNotice.safeParse(event.data.source).success) {
      return false
    }
    const runId = activeRunId(event.data.id)
    if (runId === undefined) return false
    return events.some((result) => {
      if (result.type !== 'tool/result' || result.seq <= briefSeq || result.seq > blockedSeq || result.data.message.isError === true) {
        return false
      }
      const meta = submittedRun.safeParse(result.data.meta)
      if (!meta.success || meta.data[TOOL_BODY_META_KEY].generationWatchId !== runId) return false
      return events.some(origin => origin.type === 'tool/call' && origin.seq > briefSeq && origin.seq < result.seq
        && origin.data.name === 'jubian_storyboard' && origin.data.turn === result.data.turn && origin.data.step === result.data.step
        && origin.data.callId === result.data.message.toolCallId)
    })
  })
}
