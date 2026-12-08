// User answer cards conclude their turn immediately. Their wait remains separate from
// any work still running in another conversation. A reminder keeps the original card.
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createClock } from './text.js'
import { ownChatSessions } from './threads.js'

const DEFAULT_REMINDER_MS = 30 * 60_000
const DEFAULT_ESCALATE_MS = 2 * 3_600_000
const ESCALATE_SWEEP_MS = 5 * 60_000
const OPEN_CARD_SOURCE = 'ds-bot-open-card'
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

  const escalateMs = rt.config.userReplyEscalateMs ?? DEFAULT_ESCALATE_MS
  if (!Number.isSafeInteger(escalateMs) || escalateMs <= 0 || escalateMs > MAX_TIMER_MS) {
    throw new RangeError('ds-bot userReplyEscalateMs must be a positive timer interval in milliseconds')
  }
  const askedClock = createClock(rt.config?.timeZone)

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

  // A view card still open when a later turn starts (the hold on timed rounds has lapsed): the first step of that turn says so,
  // as a logged user message like the clock, so the Bot goes on with what does not depend on the card.
  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    await rt.load()
    const card = rt.own(state.views ?? {}, agent.id)
    if (card === undefined || card.movedOn !== true || card.noted === true || rt.chatOwners.get(agent.id) === undefined) return decision
    card.noted = true
    void rt.save().catch(() => {})
    const waited = Number.isFinite(card.askedAt) ? `（已 ${Math.max(1, Math.round((Date.now() - card.askedAt) / 60_000))} 分钟）` : ''
    const text = `你 ${askedClock(card.askedAt)} 发的卡片${typeof card.title === 'string' && card.title !== '' ? `「${card.title}」` : ''}还没有人回答${waited}，它仍开着。`
      + '不要停下来等它：不依赖它的事照常做；不需要了就用 withdraw_card 收回；用户答了，答复会带着发卡片的时间回来。'
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: OPEN_CARD_SOURCE, form: 'snapshot', sections: [{ name: OPEN_CARD_SOURCE, text }] },
      })],
    }
  })

  // Cards that wait longer than `userReplyEscalateMs` (default 2 hours) reach the Main Bot once as a notice with the facts. Nothing
  // is blocked or closed by it; a card in the Main Bot's own chat is left out, since a notice there would start the turn it waits in.
  async function escalate() {
    if (!canRemind()) return
    await rt.refresh()
    const main = rt.state?.mainBotIds?.[0]
    if (main === undefined || rt.botOf(main) === undefined) return
    const now = Date.now()
    const long = [...pending()].filter(row => row.botId !== main && Number.isFinite(row.card.askedAt) && now - row.card.askedAt >= escalateMs
      && !Number.isFinite(row.card.escalatedAt)).sort(oldest)
    if (long.length === 0) return
    for (const { card } of long) card.escalatedAt = now
    await rt.save({ required: true })
    const lines = long.slice(0, 10).map(({ kind, botId, card }) => `- ${rt.botOf(botId)?.name ?? botId}：${kind === 'view' ? '选择卡' : '问题'}「${card.title || card.question || ''}」，`
      + `${askedClock(card.askedAt)} 发出，已等 ${Math.round((now - card.askedAt) / 360_000) / 10} 小时`)
    const text = `${long.length} 张卡片等人回答超过 ${Math.round(escalateMs / 360_000) / 10} 小时（只是通知，没有东西被拦住或关闭）：\n${lines.join('\n')}\n`
      + '它们都还开着。可以问相应的 Bot 还需不需要，让它 withdraw_card，或者告诉用户。'
    await rt.deliver({ toId: main, role: 'notice', note: 'Cards waiting', text })
  }
  rt.reportLongWaits = escalate
  const escalateTimer = setInterval(() => {
    void escalate().catch(error => rt.warn('ds-bot: could not report long-waiting cards: %s', error?.message ?? error))
  }, ESCALATE_SWEEP_MS)
  escalateTimer.unref?.()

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
      clearInterval(escalateTimer)
      clearTimeout(timer)
      await sweep
    }
  }, 'ds-bot: reminders for unanswered user cards')
}
