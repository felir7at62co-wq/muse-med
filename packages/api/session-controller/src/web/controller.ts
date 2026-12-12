/** Web opening aggregation over one observation and a shared transforming buffer. */

import type { Context } from '@deepseek-ai/cordis'
import { remoteErrorOf } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionObservation } from '@deepseek-ai/dsh-session-query'
import type { HistoryController } from '../history/controller.ts'
import { addressId, rejectNotFound } from '../history.ts'
import { EventListener, ListenerBuffer } from '../history/listener.ts'
import { history, projections, resolveHistoryRequest, validateObservationAddress } from '../history/controller.ts'
import type { SessionFollowFrame, SessionFollowRequest } from '../types.ts'

/** Combines opening data and consumes transformed listener output from one queue. */
export class WebController {

  /**
   * @param ctx - Host context carrying Session queries and identity projections.
   * @param historyController - passive reading and listener construction.
   * @param promote - background activation requested before an opening snapshot is delivered.
   */
  constructor(
    private readonly ctx: Context,
    private readonly historyController: HistoryController,
    private readonly promote: (observation: SessionObservation) => void,
  ) {}

  /**
   * Open a history snapshot and follow uncovered history and assistant notifications.
   * @param request - Session identity, page budget, assistant output and optional activation (default false).
   * @param signal - cancellation for opening and streaming.
   * @returns an opening snapshot followed by uncovered queued increments.
   */
  async *follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    const sessionId = addressId(request.address)
    const spec = resolveHistoryRequest(request)
    using queue = new ListenerBuffer<SessionFollowFrame>(this.ctx, signal)
    using listener = new EventListener(this.ctx, sessionId, signal, queue)
    const streams = this.historyController.streamsListener
    using assistantListener = request.assistantStream === true
      ? streams.bind(sessionId, signal, queue)
      : undefined
    // Keep the read lease and first frame out of the suspended follower.
    yield await this.prepareOpening(spec, request.activate, signal, listener, assistantListener)
    yield* queue.items()
  }

  private async prepareOpening(
    spec: ReturnType<typeof resolveHistoryRequest>,
    activate: boolean | undefined,
    signal: AbortSignal,
    listener: EventListener,
    assistantListener: ReturnType<HistoryController['streamsListener']['bind']> | undefined,
  ): Promise<Extract<SessionFollowFrame, { type: 'snapshot' }>> {
    let opening: Extract<SessionFollowFrame, { type: 'snapshot' }>
    let promotion: SessionObservation | undefined
    {
      using observation = await this.historyController.usingObservation({
        sessionId: addressId(spec.address), projection: true,
      }, signal)
        .catch((error: unknown) => {
          if (remoteErrorOf(error)?.code === 'session/not-found') rejectNotFound(spec.address)
          throw error
        })
      validateObservationAddress(spec.address, observation)
      opening = {
        type: 'snapshot',
        header: { ...observation.header },
        projections: projections(observation),
        ...history(observation, spec),
      }
      listener.setCursor(opening.cursor)
      if (assistantListener !== undefined) {
        const { baseline: assistantStream, ordinal } = assistantListener.snapshot()
        opening = { ...opening, assistantStream }
        assistantListener.setOrdinalCut(ordinal)
      }
      if (activate === true && !signal.aborted
        && observation.header.origin !== 'subagent' && observation.source === 'prepared') {
        promotion = observation.retain()
      }
    }
    // Activation owns a separate lease and starts before the first frame reaches the caller.
    if (promotion !== undefined) {
      try {
        this.promote(promotion)
      } catch (error: unknown) {
        promotion[Symbol.dispose]()
        throw error
      }
    }
    return opening
  }
}
