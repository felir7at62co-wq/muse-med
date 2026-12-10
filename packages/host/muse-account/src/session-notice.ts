/**
 * Delivery of a batch notice to the conversation that asked for the batch.
 *
 * @module
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import { SessionId, type UserMessage } from '@deepseek-ai/dsh-session'

/**
 * Build the delivery of a batch notice: it steers the conversation, opening it through the session controller when it is not
 * open. An idle conversation starts a turn with the notice, so the agent tells the person without waiting for their next
 * message; a running turn reads it at its next step.
 * @param ctx - Plugin scope; `agents` and `sessionController` are read when a notice is sent.
 * @param notice - Builds the logged message from the notice text and its summary.
 * @returns The delivery, resolving whether the conversation received the notice.
 */
export function sessionNotifier(ctx: Context, notice: (text: string, summary: string) => UserMessage):
(sessionId: string, text: string, summary: string) => Promise<boolean> {
  return async (sessionId, text, summary) => {
    const id = SessionId(sessionId)
    let agent = ctx.get('agents')?.get(id)
    if (agent === undefined) {
      const resolved = await ctx.get('sessionController')?.resolveAgent(id)
      if (resolved === undefined || 'error' in resolved) return false
      agent = resolved.agent
    }
    agent.steer(notice(text, summary))
    return true
  }
}
