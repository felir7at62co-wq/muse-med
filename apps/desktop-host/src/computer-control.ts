/** Desktop input ownership, physical-user interruption, and shell status publication. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { PhysicalInputMonitor } from './computer-input-monitor.ts'

/** Content-free status displayed by the Electron shell. */
export type ComputerControlState = 'active' | 'paused' | 'idle'

const PREFIX = 'mcp__muse-computer__'
const PAUSED = 'COMPUTER_USE_PAUSED_USER_INPUT: 检测到你正在使用鼠标或键盘，电脑操作已暂停。请在会话中回复后再继续。Do not retry, relaunch, or use shell input to bypass this pause. An in-flight action may have partially completed; inspect fresh state after the user resumes.'
const ESCAPED = 'COMPUTER_USE_ESCAPED: 用户按下了 Esc，本次电脑操作已退出，提示框已关闭。The user pressed Escape to take the desktop back. Stop computer work and report that control was released. Do not resume without a fresh user instruction.'
const ENDED = 'COMPUTER_USE_ENDED: end_session 已结束本次电脑会话，提示框已关闭。The owning session ended computer control. Stop computer work and report that control was released. Do not resume without a fresh user instruction.'
const UNAVAILABLE = 'COMPUTER_USE_OBSERVER_UNAVAILABLE: Physical input observation is unavailable. Computer input is paused; do not bypass it using another tool.'

/** Source fields read from a claimed message, widened so a plugin-declared source is readable. */
export interface ClaimedMessageSource {
  /** Producer-declared source kind. */
  readonly kind: string
  /** Bot-application sender name: the person who owns the desktop is named `You`. */
  readonly senderName?: string
}

/**
 * Whether one claimed message opens a turn a person asked for.
 *
 * Ordinary clients prompt as `user`, and an empty retry prompt is also the person's
 * own request. The Bot application delivers a person's conversation message as its
 * own `bot` relay, which names a Bot by its own name and the person `You`; a Bot
 * chat therefore releases the latch exactly like a user prompt. Every generated
 * source — a goal round, a schedule, a subagent settlement, an injected context —
 * starts a turn nobody asked for at that moment and leaves the latch in place.
 * @param source - producer-declared source of the claimed message.
 * @returns whether the message is a person's own input.
 */
export function humanTurnSource(source: ClaimedMessageSource): boolean {
  if (source.kind === 'user' || source.kind === 'retry') return true
  return source.kind === 'bot' && source.senderName === 'You'
}

/** Send shell state and require an acknowledgement before input starts.
 * @returns Publisher and async-safe listener cleanup.
 */
export function createComputerStatePublisher(): {
  publish(state: ComputerControlState): Promise<void>
  close(): void
} {
  let nextId = 0
  const pending = new Map<number, { resolve(): void; reject(error: Error): void }>()
  const receive = (message: unknown): void => {
    if (typeof message !== 'object' || message === null || !('type' in message)
      || message.type !== 'computer-use-state-ready' || !('requestId' in message)
      || typeof message.requestId !== 'number' || !('ok' in message) || typeof message.ok !== 'boolean') return
    const item = pending.get(message.requestId)
    if (message.ok) item?.resolve()
    else item?.reject(new Error('Computer-use indicator could not be displayed'))
  }
  process.on('message', receive)
  return {
    async publish(state) {
      if (!process.connected || process.send === undefined) throw new Error('Computer-use Desktop status channel is unavailable')
      const requestId = ++nextId
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await new Promise<void>((resolve, reject) => {
          pending.set(requestId, { resolve, reject })
          timer = setTimeout(() => { reject(new Error('Computer-use indicator acknowledgement timed out')) }, 5_000)
          process.send?.({ type: 'computer-use-state', requestId, state }, (error) => {
            if (error !== null) reject(error)
          })
        })
      } finally { clearTimeout(timer); pending.delete(requestId) }
    },
    close() {
      process.off('message', receive)
      for (const item of pending.values()) item.reject(new Error('Computer-use status channel closed'))
      pending.clear()
    },
  }
}

/** Install single-owner input admission and a pause latch cleared only by fresh human input.
 * @param ctx - Desktop plugin scope.
 * @param monitor - Content-free Windows physical activity observation.
 * @param publish - Shell indicator acknowledgement.
 * @returns Cleanup that releases callbacks and cancels owned pending input.
 */
export function installComputerControl(
  ctx: Context,
  monitor: PhysicalInputMonitor,
  publish: (state: ComputerControlState) => Promise<void>,
): () => void {
  let owner: Agent | undefined
  let epoch = 0
  let escapeEpoch = monitor.sample().escapeEpoch
  let dismissed = false
  let indicatorReady: Promise<void> | undefined
  let paused: string | undefined
  const pauseReason = (): string | undefined => paused
  let inFlight: AbortController | undefined
  let disposed = false
  const ownsInput = (agent: Agent | undefined): boolean => !disposed && agent !== undefined && owner === agent
  const affected = (exec: ToolExecution): boolean => exec.name.startsWith(PREFIX) && exec.name !== PREFIX + 'end_session'
  const show = (state: ComputerControlState): void => {
    void publish(state).catch((_error: unknown) => {
      if (state === 'active') pause(UNAVAILABLE)
    })
  }
  const pause = (reason: string): void => {
    if (paused !== undefined || disposed) return
    paused = reason
    inFlight?.abort(new Error(reason))
    show('paused')
  }
  /**
   * Release the takeover, closing the indicator while the cause remains the reason
   * every later computer call reports.
   * @param reason - text naming the event that ended control.
   */
  const end = (reason: string): void => {
    if (disposed) return
    dismissed = true
    paused ??= reason
    inFlight?.abort(new Error(paused))
    show('idle')
  }
  const observe = (): void => {
    if (disposed) return
    const current = monitor.sample()
    if (current.escapeEpoch !== escapeEpoch) {
      escapeEpoch = current.escapeEpoch
      if (owner !== undefined || paused !== undefined) end(ESCAPED)
    }
    if (owner === undefined || dismissed) return
    if (!current.available) pause(UNAVAILABLE)
    else if (current.epoch !== epoch) pause(PAUSED)
  }
  const unsubscribe = monitor.subscribe(observe)
  const heartbeat = setInterval(observe, 100)
  heartbeat.unref()
  ctx.on('agent/inbox/claimed', ({ message }) => {
    // A generated follow-up, subagent dispatch, goal round, or elapsed timeout cannot
    // resume input; a turn a person started can, whichever client delivered it.
    if (!humanTurnSource(message.source)) return
    paused = undefined
    dismissed = false
    escapeEpoch = monitor.sample().escapeEpoch
    show(owner === undefined ? 'idle' : 'active')
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (agent !== owner || status !== 'idle') return
    owner = undefined
    show(paused === undefined || dismissed ? 'idle' : 'paused')
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (agent !== owner) return
    inFlight?.abort(new Error('Computer-use agent disposed'))
    owner = undefined
    show(paused === undefined || dismissed ? 'idle' : 'paused')
  })
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name === PREFIX + 'end_session' && owner !== undefined && owner !== exec.agent) {
      return { kind: 'deny', reason: 'COMPUTER_USE_BUSY: Only the owning Agent can release this desktop session.' }
    }
    if (!affected(exec)) return next()
    if (disposed) return { kind: 'deny', reason: UNAVAILABLE }
    observe()
    if (paused !== undefined) return { kind: 'deny', reason: paused }
    const current = monitor.sample()
    if (!current.available) return { kind: 'deny', reason: UNAVAILABLE }
    if (current.idleMs < 500) {
      pause(PAUSED)
      return { kind: 'deny', reason: PAUSED }
    }
    if (exec.agent === undefined) return { kind: 'deny', reason: 'Computer input requires a live Muse Agent session.' }
    if (owner !== undefined && owner !== exec.agent) {
      return { kind: 'deny', reason: 'COMPUTER_USE_BUSY: Another Muse Agent owns this desktop. Wait for it to finish; do not run competing input.' }
    }
    if (owner === undefined) {
      owner = exec.agent
      epoch = current.epoch
      indicatorReady = publish('active').catch((_error: unknown) => { pause(UNAVAILABLE) })
    }
    await indicatorReady
    if (!ownsInput(exec.agent)) return { kind: 'deny', reason: UNAVAILABLE }
    observe()
    const reason = pauseReason()
    if (reason !== undefined) return { kind: 'deny', reason }
    return next()
  })
  ctx.on('tools/execute', async (exec, next) => {
    if (exec.name === PREFIX + 'end_session') end(ENDED)
    if (!affected(exec)) return next()
    if (!ownsInput(exec.agent)) throw new Error(UNAVAILABLE)
    observe()
    if (paused !== undefined) throw new Error(paused)
    if (inFlight !== undefined) throw new Error('COMPUTER_USE_BUSY: A computer action is still settling.')
    const controller = new AbortController()
    const original = exec.signal
    inFlight = controller
    exec.signal = AbortSignal.any([original, controller.signal])
    try { return await next() }
    finally { exec.signal = original; if (inFlight === controller) inFlight = undefined }
  })
  ctx.on('tools/post-execute', async (exec, _result, next) => {
    if (affected(exec) && paused !== undefined) {
      return { kind: 'block', feedback: [{ type: 'text', text: paused }] }
    }
    return next()
  })
  return () => {
    disposed = true
    clearInterval(heartbeat)
    unsubscribe()
    inFlight?.abort(new Error('Computer-use control closed'))
    owner = undefined
    show('idle')
  }
}
