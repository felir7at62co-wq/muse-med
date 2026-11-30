// Automatic retries of a Bot's own-chat turn that a passing model service error stopped (feedback 09e7b1c2). A gateway
// 502, 503 or 504, a timeout and a dropped connection pass by themselves; the Bot tries again after each delay of the
// host config `autoRetryMinutes` (default 2, 5, 10 and 15 minutes; an empty list turns it off) with the same message
// the repair card's Retry sends, and stops at once on anything a retry cannot fix: a model with no route
// (`model_not_found`, 「没有可用通道」), a key or sign-in, a content policy, a bad request. A provider's Retry-After
// longer than the last delay is not waited for. The schedule is kept on the Bot, so a restart keeps it, and new input in
// the chat, a Stop or a completed turn cancels it. Only a turn the user opened, or a Retry, is tried again: a request
// from another Bot already tells its sender.

import { localTime } from './text.js'

export const AUTO_RETRY_MINUTES = [2, 5, 10, 15]
const AUTO_RETRY_MAX_TRIES = 10
const AUTO_RETRY_MAX_MINUTES = 120
// The failures that pass by themselves: a gateway that could not reach its upstream, a timeout, a dropped connection.
const PASSING_STATUS = new Set([502, 503, 504])
const PASSING_CODES = new Set(['TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED'])
// A model with no route stays without one however often it is asked.
const NO_ROUTE = /model[_\s-]?not[_\s-]?found|没有可用通道|no available channel/iu

/**
 * Whether a turn failure passes by itself, so trying the turn again later may succeed.
 * @param {{ code: string, status?: number, message?: string }} failure The turn's failure (turns.js `turnFailure`).
 * @returns {boolean} True for a 502, 503 or 504, a timeout or a dropped connection that names a route.
 */
export function passingFailure(failure) {
  if (NO_ROUTE.test(failure?.message ?? '')) return false
  if (PASSING_CODES.has(failure?.code)) return true
  if (failure?.status !== undefined) return PASSING_STATUS.has(failure.status) && (failure.code === 'SERVER' || /^HTTP_\d+$/u.test(failure.code))
  // A stream that broke off has no status.
  return failure?.code === 'SERVER'
}

export function install(rt) {
  const { ctx } = rt
  const minutes = rt.config?.autoRetryMinutes ?? AUTO_RETRY_MINUTES
  if (!Array.isArray(minutes) || minutes.length > AUTO_RETRY_MAX_TRIES
    || !minutes.every(value => Number.isFinite(value) && value > 0 && value <= AUTO_RETRY_MAX_MINUTES)) {
    throw new Error(`ds-bot: autoRetryMinutes must be a list of at most ${AUTO_RETRY_MAX_TRIES} delays, each above 0 and at most ${AUTO_RETRY_MAX_MINUTES} minutes`)
  }
  const timers = new Map()
  let disposed = false

  const clearTimer = (botId) => {
    clearTimeout(timers.get(botId))
    timers.delete(botId)
  }
  const arm = (bot) => {
    clearTimer(bot.id)
    if (disposed || bot.autoRetry === undefined) return
    const timer = setTimeout(() => {
      timers.delete(bot.id)
      void fire(bot.id).catch(error => rt.warn('ds-bot: the automatic retry of %s failed to start: %s', bot.name, error))
    }, Math.max(0, bot.autoRetry.at - Date.now()))
    timer.unref?.()
    timers.set(bot.id, timer)
  }

  async function fire(botId) {
    await rt.load()
    const bot = rt.botOf(botId)
    const plan = bot?.autoRetry
    if (bot === undefined || plan === undefined || rt.readOnly?.() !== undefined) return
    // A turn already under way in the chat, or a greeting on its way, answers the message: no try is needed.
    if (rt.live?.get(rt.chatOf(botId))?.turn !== undefined || rt.greetingOut?.(botId)) {
      cancel(botId)
      return
    }
    plan.running = true
    void rt.save().catch(() => {})
    await rt.deliver({
      toId: botId,
      role: 'continue',
      text: `Your last turn stopped on a passing model service error (${plan.code}${plan.status ? ` ${plan.status}` : ''}). This is automatic try ${plan.tries} of ${minutes.length}. Carry on: answer the user's last unanswered message, or finish the work you were doing.`,
    })
  }

  /**
   * What follows a failed turn in a Bot's own chat: `scheduled` when it is tried again later, `gave-up` when the last
   * try failed too, or undefined when the failure is not one a retry fixes or the turn is not one to retry.
   */
  function afterFailure(sessionId, failure, info) {
    const botId = rt.chatOwners?.get(sessionId)
    const bot = rt.botOf(botId)
    if (bot === undefined || rt.chatOf(botId) !== sessionId) return undefined
    const userTurn = info === undefined || info.role === 'continue'
    const done = bot.autoRetry?.tries ?? 0
    if (!userTurn || !passingFailure(failure) || minutes.length === 0) {
      if (bot.autoRetry !== undefined) cancel(botId)
      return undefined
    }
    const wait = Math.max(minutes[done] ?? 0, 0) * 60_000
    const asked = Number.isFinite(failure.retryAfterMs) ? failure.retryAfterMs : 0
    if (done >= minutes.length || asked > minutes.at(-1) * 60_000) {
      cancel(botId)
      return done > 0 ? 'gave-up' : undefined
    }
    bot.autoRetry = {
      tries: done + 1,
      at: Date.now() + Math.max(wait, asked),
      since: bot.autoRetry?.since ?? Date.now(),
      code: failure.code,
      ...(failure.status === undefined ? {} : { status: failure.status }),
    }
    void rt.save().catch(() => {})
    arm(bot)
    return 'scheduled'
  }

  function cancel(botId) {
    clearTimer(botId)
    const bot = rt.botOf(botId)
    if (bot?.autoRetry === undefined) return
    delete bot.autoRetry
    void rt.save().catch(() => {})
  }

  /** The line list_bots and the status show for a Bot waiting to try again, or undefined. */
  function lineOf(botId) {
    const plan = rt.botOf(botId)?.autoRetry
    if (plan === undefined) return undefined
    if (plan.running === true) return `trying again automatically (try ${plan.tries} of ${minutes.length})`
    return `will try again automatically at ${localTime(plan.at)} (try ${plan.tries} of ${minutes.length})`
  }

  rt.autoRetry = { afterFailure, cancel, lineOf, tries: () => minutes.length }

  ctx.effect(() => {
    // A schedule a restart left: each goes on at its time, or at once when that passed. Read once every module has
    // installed, since loading the team needs them.
    const start = setTimeout(() => void rt.load().then(() => {
      for (const bot of Object.values(rt.state?.bots ?? {})) {
        if (bot.autoRetry === undefined) continue
        // A try the restart cut off is picked up as an interrupted turn (resume.js); its end decides what follows.
        if (bot.autoRetry.running === true) cancel(bot.id)
        else arm(bot)
      }
    }).catch(error => rt.warn('ds-bot: automatic retries not picked up: %s', error)), 0)
    start.unref?.()
    return () => {
      disposed = true
      clearTimeout(start)
      for (const timer of timers.values()) clearTimeout(timer)
      timers.clear()
    }
  }, 'ds-bot: automatic retries')
}
