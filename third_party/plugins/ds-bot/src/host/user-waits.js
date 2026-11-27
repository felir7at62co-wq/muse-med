// User answer cards conclude their turn immediately. Their wait remains separate from
// any work still running in another conversation. A reminder keeps the original card.
import { ownChatSessions } from './threads.js'

const DEFAULT_REMINDER_MS = 30 * 60_000
const WRITE_RETRY_MS = 60_000
const MAX_TIMER_MS = 2_147_483_647

/** Install the open-card status projection and reminders for the writing Host.
 * @param {object} rt The Bot runtime and its owned card state.
 */
export function install(rt) {
  const { ctx, state } = rt
  const reminderMs = rt.config.userReplyReminderMs ?? DEFAULT_REMINDER_MS
  if (!Number.isSafeInteger(reminderMs) || reminderMs <= 0 || reminderMs > MAX_TIMER_MS) {
    throw new RangeError('ds-bot userReplyReminderMs must be a positive timer interval in milliseconds')
  }

  const table = kind => kind === 'question' ? state.questions : state.views
  const kinds = ['question', 'view']
  const entry = (kind, sessionId, card) => {
    if (typeof card?.id !== 'string') return undefined
    const botId = rt.chatOwners.get(sessionId)
    if (botId === undefined) return undefined
    const dueAt = Number.isFinite(card.askedAt) ? card.askedAt + reminderMs : Infinity
    return { kind, sessionId, card, botId, dueAt }
  }
  const pending = function* () {
    for (const kind of kinds) {
      for (const [sessionId, card] of Object.entries(table(kind) ?? {})) {
        const row = entry(kind, sessionId, card)
        if (row !== undefined) yield row
      }
    }
  }
  const status = ({ kind, sessionId, card, dueAt }, now) => ({
    id: card.id, sessionId, kind, askedAt: Number.isFinite(card.askedAt) ? card.askedAt : null, overdue: dueAt <= now,
  })
  const oldest = (a, b) => (a.askedAt ?? Infinity) - (b.askedAt ?? Infinity)

  rt.userWaitsOf = (botId) => {
    const now = Date.now()
    return ownChatSessions(rt.botOf(botId)).flatMap(sessionId => kinds.flatMap(kind => {
      const row = entry(kind, sessionId, rt.own(table(kind), sessionId))
      return row === undefined ? [] : [status(row, now)]
    })).sort(oldest)
  }
  rt.userWaitsView = () => {
    const now = Date.now()
    const byBot = new Map()
    for (const row of pending()) {
      if (!byBot.has(row.botId)) byBot.set(row.botId, [])
      byBot.get(row.botId).push(status(row, now))
    }
    for (const rows of byBot.values()) rows.sort(oldest)
    return Object.fromEntries(byBot)
  }

  let timer
  let armedFor
  let retryAt = 0
  let sweep
  let disposed = false
  const canRemind = () => !disposed && rt.hasLoaded() && rt.readOnly() === undefined
  const unreminded = row => !Number.isFinite(row.card.remindedAt)
  const stillOpen = row => rt.own(table(row.kind), row.sessionId) === row.card && rt.chatOwners.get(row.sessionId) === row.botId

  async function remind() {
    await rt.refresh()
    if (!canRemind()) return
    const now = Date.now()
    const due = [...pending()].filter(row => row.dueAt <= now && unreminded(row))
    if (due.length === 0) return
    for (const { card } of due) card.remindedAt = now
    try {
      await rt.save({ required: true })
    } catch (error) {
      for (const row of due) if (stillOpen(row)) delete row.card.remindedAt
      throw error
    }
    if (!canRemind()) return
    for (const row of due) {
      if (stillOpen(row)) rt.cardShown(row.sessionId, row.kind, row.card.question ?? row.card.title, true)
    }
  }

  function arm() {
    let dueAt = Infinity
    if (canRemind() && sweep === undefined) {
      for (const row of pending()) if (unreminded(row)) dueAt = Math.min(dueAt, row.dueAt)
    }
    const wakeAt = Math.max(dueAt, retryAt)
    if (wakeAt === armedFor) return
    clearTimeout(timer)
    armedFor = wakeAt
    if (!Number.isFinite(wakeAt)) return
    timer = setTimeout(() => {
      armedFor = undefined
      sweep = remind().catch(error => {
        retryAt = Date.now() + WRITE_RETRY_MS
        rt.warn('ds-bot: could not save answer-card reminders: %s', error)
      }).finally(() => {
        sweep = undefined
        arm()
      })
    }, Math.max(0, Math.min(MAX_TIMER_MS, wakeAt - Date.now())))
    timer.unref?.()
  }

  const syncStore = rt.onStoreSync
  rt.onStoreSync = () => {
    syncStore?.()
    arm()
  }
  ctx.effect(() => {
    const off = rt.onSaved(arm)
    arm()
    return async () => {
      disposed = true
      off()
      clearTimeout(timer)
      await sweep
    }
  }, 'ds-bot: reminders for unanswered user cards')
}
