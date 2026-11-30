/** Early release of a tool's blocking wait when the user sends a message, or listed input arrives, during the call. @module */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'

/**
 * A live subscription that reports whether the user has sent a message since a tool started waiting.
 *
 * The subscription belongs to the calling tool's execution: dispose it when the wait ends, normally with `using`.
 * Disposal removes the listener and leaves `signal` in its last state.
 */
export interface UserMessageRelease extends Disposable {
  /**
   * Aborts once a user-authored message is pending at the calling agent's next step, and never aborts for an
   * execution without an agent. The abort only ends the wait: the operation being waited on keeps running, the
   * pending message stays in the inbox, and the tool returns a normal result that says the work is still running
   * and how to read it later.
   */
  readonly signal: AbortSignal
}

/**
 * Subscribe a tool's blocking wait to user messages for its calling agent.
 *
 * The wait is released when the agent's next-step inbox holds a message whose source kind is `user`, or one of
 * `alsoKinds`, checked once immediately and again after every `agent/inbox/inserted` for that agent. Other tool
 * results, completion notices, schedule reminders, Bot messages and injected context do not release it unless their
 * kind is listed. The subscription is made before the immediate check, so a message inserted between them is not
 * missed.
 *
 * FIXME: the source kind only says who authored the message: hooks, subagents and future hosts also deliver
 * current-step input, and a plugin may label its own context as `user`. The decision to stop waiting belongs
 * to the operation that delivered the input; a steer signal raised by the user-input entry points should
 * replace this check. Tracked in #5965.
 * @param ctx - Scope of the waiting tool's plugin; owns the inbox listener.
 * @param agent - Agent whose inbox releases the wait; undefined never releases.
 * @param onRelease - Runs once, synchronously, immediately before `signal` aborts, possibly inside this call, with
 *   the source kind of the message that released the wait (`user` when a user message did); it must not throw.
 * @param alsoKinds - Further message source kinds that release the wait, such as `subagent-settled` for a wait the
 *   caller's own subagents may finish during.
 * @returns The release signal and its disposer.
 */
export function releaseOnUserMessage(
  ctx: Context, agent: Agent | undefined, onRelease?: (kind: string) => void, alsoKinds: readonly string[] = [],
): UserMessageRelease {
  const controller = new AbortController()
  if (agent === undefined) return { signal: controller.signal, [Symbol.dispose]() {} }
  const kinds = new Set(['user', ...alsoKinds])
  const check = (): void => {
    if (controller.signal.aborted) return
    const pending = agent.inbox.nextStep.filter(message => kinds.has(message.source.kind))
    // A user message names the release when both are pending: it is the one the user is waiting on.
    const released = pending.find(message => message.source.kind === 'user') ?? pending[0]
    if (released === undefined) return
    onRelease?.(released.source.kind)
    controller.abort()
  }
  const unsubscribe = ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
    if (recipient === agent) check()
  })
  check()
  return { signal: controller.signal, [Symbol.dispose]: () => { unsubscribe() } }
}
