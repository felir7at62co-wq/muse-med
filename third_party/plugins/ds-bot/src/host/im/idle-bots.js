// Chat Bots nobody uses. A Bot that was made for a chat app chat (`chat.auto`) and never
// held a conversation goes away once its chat has been quiet for the connection's
// `idleBotDays`. This file only judges one Bot from facts handed to it; the runner in
// `index.js` gathers the facts, writes the log line and deletes.
//
// The rule errs towards keeping. A Bot is deleted only when every check below passes:
// anything unknown, hand-made or used keeps it. Bots that were used (a conversation, a
// part, a prompt) are never deleted here, however long they sit; `judge` reports them as
// `has-conversation` so the owner can decide about them.

export const DAY_MS = 86_400_000
// A connection that never set its own value uses this many days.
export const IDLE_BOT_DAYS = 30
// A shorter wait than a week is refused: the cleanup deletes, and a slip should not make it hasty.
export const IDLE_BOT_DAYS_MIN = 7
export const IDLE_BOT_DAYS_MAX = 365
// One pass deletes at most this many Bots, so a wrong judgement stays small.
export const IDLE_BOT_PASS_LIMIT = 10

/**
 * The days a connection waits before an unused chat Bot is deleted.
 * @param {{ idleBotDays?: unknown }} conn - stored connection.
 * @returns {number} 0 when the cleanup is off, else a whole number of days.
 */
export function idleDaysOf(conn) {
  const days = conn?.idleBotDays
  return Number.isInteger(days) && (days === 0 || (days >= IDLE_BOT_DAYS_MIN && days <= IDLE_BOT_DAYS_MAX)) ? days : IDLE_BOT_DAYS
}

/**
 * Checks and normalises a days value from the settings page or a tool.
 * @param {unknown} value - requested days.
 * @returns {number} the whole number of days, 0 meaning off.
 */
export function cleanIdleDays(value) {
  const days = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  if (!Number.isInteger(days) || (days !== 0 && (days < IDLE_BOT_DAYS_MIN || days > IDLE_BOT_DAYS_MAX))) throw new Error(`Choose 0 (never), or ${IDLE_BOT_DAYS_MIN} to ${IDLE_BOT_DAYS_MAX} days`)
  return days
}

// The instructions every chat Bot is made with (`chatBotInstructions` in index.js). The
// platform name varies with the language, and an edit by hand changes the rest.
const MADE_INSTRUCTIONS = /^You answer one .+ (?:group|private) chat; its messages come from the people in it, so reply in their language\. When the work needs the rest of the team, pass it on with message_bot and tell the chat what you passed on\.$/
// Keys a Bot made for a chat does not have, unless someone set them by hand. Its model
// and thinking level are not here: it is made with the team's default ones.
const HAND_SET = ['pinned', 'avatar', 'color', 'workDir', 'hidden', 'private']

/**
 * Judges one chat Bot.
 * @param {object} facts - what the runner read, all of it fresh when it is asked.
 * @param {object} facts.conn - the connection that owns the chat.
 * @param {object} facts.chat - the stored chat; `chat.auto` marks a Bot made for it.
 * @param {object} facts.bot - the Bot the chat is bound to.
 * @param {number} facts.now - milliseconds since the epoch.
 * @param {boolean} facts.ready - whether the connection is up right now.
 * @param {boolean} facts.main - whether the Bot is a Main Bot.
 * @param {boolean} facts.shared - whether anything else uses the Bot: the connection's own Bot, another chat, a group chat.
 * @param {boolean} facts.busy - whether a turn is running in the Bot's chat.
 * @param {Array<{ id: string }|undefined>} facts.sessions - the list row of each Session the Bot keeps, undefined where the list has none.
 * @param {number} facts.sessionCount - how many Sessions the Bot keeps, finished parts included.
 * @param {boolean} facts.parts - whether the Bot ever moved on from a part (it holds earlier ones).
 * @param {{ available: boolean, tasks: Array<{ state: string }> }} facts.schedules - the Bot's scheduled tasks, or available false.
 * @returns {{ verdict: 'delete'|'keep', reason: string, idleDays?: number, lastUsed?: number }} `keep` with a
 *   reason that starts with `excluded:` is not one of the Bots this cleanup is about.
 */
export function judge(facts) {
  const { conn, chat, bot, now } = facts
  const days = idleDaysOf(conn)
  if (days === 0) return { verdict: 'keep', reason: 'excluded:off' }
  if (chat.auto !== true || chat.target?.botId !== bot.id) return { verdict: 'keep', reason: 'excluded:not-chat-bot' }
  if (facts.main) return { verdict: 'keep', reason: 'excluded:main' }
  if (facts.shared) return { verdict: 'keep', reason: 'excluded:shared' }
  // A hand-made rename or setting means someone looked after this Bot.
  if (chat.botName === undefined || bot.name !== chat.botName) return { verdict: 'keep', reason: 'excluded:renamed' }
  if (HAND_SET.some(key => bot[key] !== undefined && bot[key] !== false)
    || (bot.capabilities ?? []).length > 0
    || typeof bot.instructions !== 'string' || !MADE_INSTRUCTIONS.test(bot.instructions)
    || (bot.createdBy ?? null) !== null) {
    return { verdict: 'keep', reason: 'excluded:customized' }
  }
  // The Session list may lack a row; that is told apart below, once the clock says the chat is quiet.
  const stamps = [bot.createdAt, chat.seenAt ?? chat.at, ...facts.sessions.filter(row => row !== undefined).map(row => row.updatedAt)]
  if (!stamps.every(Number.isFinite)) return { verdict: 'keep', reason: 'unknown-time' }
  const lastUsed = Math.max(...stamps)
  const idleDays = Math.floor((now - lastUsed) / DAY_MS)
  if (now - lastUsed < days * DAY_MS) return { verdict: 'keep', reason: 'recent', idleDays, lastUsed }
  // Earlier parts are recorded in the team's own state: the Bot held a conversation whatever the list says.
  if (facts.parts) return { verdict: 'keep', reason: 'has-conversation', idleDays, lastUsed }
  const known = facts.sessionCount > 0 && facts.sessions.length === facts.sessionCount && facts.sessions.every(row => row !== undefined)
  if (!known) return { verdict: 'keep', reason: 'unknown-session', idleDays, lastUsed }
  if (facts.sessions.some(row => row.blank !== true)) return { verdict: 'keep', reason: 'has-conversation', idleDays, lastUsed }
  if (facts.sessions.some(row => row.running === true) || facts.busy) return { verdict: 'keep', reason: 'busy', idleDays, lastUsed }
  if (!facts.schedules.available) return { verdict: 'keep', reason: 'schedule-unknown', idleDays, lastUsed }
  if (facts.schedules.tasks.some(task => task.state !== 'finished')) return { verdict: 'keep', reason: 'scheduled', idleDays, lastUsed }
  if (!facts.ready) return { verdict: 'keep', reason: 'connection-not-ready', idleDays, lastUsed }
  return { verdict: 'delete', reason: `no conversation, no message and no scheduled task for ${idleDays} days (limit ${days})`, idleDays, lastUsed }
}
