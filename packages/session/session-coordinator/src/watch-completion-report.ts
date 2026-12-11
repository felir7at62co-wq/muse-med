/** Bind live video watcher work to a submission made in the exact closed revision. */
import type { TurnBoundaryProjection } from '@deepseek-ai/dsh-agent'
import { MessageId, type ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { z } from 'zod'

const watchNotice = z.object({ kind: z.literal('jubian-generation-watch') })
const submittedRun = z.object({
  [TOOL_BODY_META_KEY]: z.object({
    generationWatchId: z.string(),
    submission: z.object({ method: z.enum(['submit_video', 'submit_video_batch', 'generate']) }),
  }),
})

const sequence = z.number().int().nonnegative()
const watchStateSchema = z.object({
  brief: z.object({ id: z.string(), taskId: z.string(), revision: z.number() }).nullable(),
  notices: z.array(z.string().transform(MessageId)),
  calls: z.array(z.object({ callId: z.string(), turn: z.number(), step: z.number() })),
  submissions: z.array(z.object({ runId: z.string(), seq: sequence })),
})

type WatchState = z.infer<typeof watchStateSchema>
type WatchResult = Extract<SessionEvent, { type: 'tool/result' }>['data']

function submissionRunId(result: WatchResult): string | undefined {
  if (result.message.isError === true) return
  const meta = submittedRun.safeParse(result.meta)
  return meta.success ? meta.data[TOOL_BODY_META_KEY].generationWatchId : undefined
}

function callOwnsResult(call: WatchState['calls'][number], result: WatchResult): boolean {
  return call.turn === result.turn && call.step === result.step && call.callId === result.message.toolCallId
}

/** Keep only the current brief's submission evidence and notices from the current turn. */
export const unattendedWatchProjection: ProjectionDefinition<'museUnattendedWatch', WatchState> = {
  key: 'museUnattendedWatch', stateVersion: 1, stateSchema: watchStateSchema,
  init: () => ({ brief: null, notices: [], calls: [], submissions: [] }),
  apply: (state, event) => {
    switch (event.type) {
      case 'turn/start':
      case 'turn/end':
        return state.notices.length === 0 && state.calls.length === 0 ? state : { ...state, notices: [], calls: [] }
      case 'user/message': {
        const source = event.data.source
        if (source.kind === 'muse-coordination' && source.purpose === 'assignment') {
          return { ...state, brief: { id: event.data.id, taskId: source.taskId, revision: source.revision }, calls: [], submissions: [] }
        }
        return watchNotice.safeParse(source).success ? { ...state, notices: [...state.notices, event.data.id] } : state
      }
      case 'tool/call': {
        const { name, callId, turn, step } = event.data
        return state.brief !== null && name === 'jubian_storyboard'
          ? { ...state, calls: [...state.calls, { callId, turn, step }] } : state
      }
      case 'tool/result': {
        if (!state.calls.some(call => callOwnsResult(call, event.data))) return state
        const runId = submissionRunId(event.data)
        if (runId === undefined || state.submissions.some(submission => submission.runId === runId)) return state
        return { ...state, submissions: [...state.submissions, { runId, seq: event.seq }] }
      }
      default:
        return state
    }
  },
}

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
      if (result.type !== 'tool/result' || result.seq <= briefSeq || result.seq > blockedSeq || submissionRunId(result.data) !== runId) {
        return false
      }
      return events.some(origin => origin.type === 'tool/call' && origin.seq > briefSeq && origin.seq < result.seq
        && origin.data.name === 'jubian_storyboard' && callOwnsResult(origin.data, result.data))
    })
  })
}
