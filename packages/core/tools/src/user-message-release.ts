/** Early release of a tool's blocking wait when the user sends a message during the call. @module */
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
 * The wait is released when the agent's next-step inbox holds a message whose source kind is `user`, checked
 * once immediately and again after every `agent/inbox/inserted` for that agent. Tool results, completion
 * notices, schedule reminders, Bot messages and injected context do not release it. The subscription is made
 * before the immediate check, so a message inserted between them is not missed.
 *
 * FIXME: the source kind only says who authored the message: hooks, subagents and future hosts also deliver
 * current-step input, and a plugin may label its own context as `user`. The decision to stop waiting belongs
 * to the operation that delivered the input; a steer signal raised by the user-input entry points should
 * replace this check. Tracked in #5965.
 * @param ctx - Scope of the waiting tool's plugin; owns the inbox listener.
 * @param agent - Agent whose inbox releases the wait; undefined never releases.
 * @param onRelease - Runs once, synchronously, immediately before `signal` aborts, possibly inside this call;
 *   it must not throw.
 * @returns The release signal and its disposer.
 */
export function releaseOnUserMessage(ctx: Context, agent: Agent | undefined, onRelease?: () => void): UserMessageRelease {
  const controller = new AbortController()
  if (agent === undefined) return { signal: controller.signal, [Symbol.dispose]() {} }
  const check = (): void => {
    if (controller.signal.aborted || !agent.inbox.nextStep.some(message => message.source.kind === 'user')) return
    onRelease?.()
    controller.abort()
  }
  const unsubscribe = ctx.on('agent/inbox/inserted', ({ agent: recipient }) => {
    if (recipient === agent) check()
  })
  check()
  return { signal: controller.signal, [Symbol.dispose]: () => { unsubscribe() } }
}
