// Muse: settings other plugins' tools keep on the Bot that speaks in a Session, so each Bot can have its own
// defaults. Only `video` is known now: the parameters the video tools submit with until the person changes
// them. A value is a plain JSON object of at most 4 KB, saved on the Bot record (`bots[id].settings[name]`)
// with the rest of the team. A Session that belongs to no Bot (a sub-task, an archived part, a plain
// conversation) has no settings: reading gives nothing and saving is refused.

export const BOT_SETTING_NAMES = Object.freeze(['video'])
export const BOT_SETTING_MAX_BYTES = 4096

const failure = (code, message) => Object.assign(new Error(message), { code })

/** A plain JSON object copied through JSON, or a `bot/invalid` failure. */
function settingValue(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    throw failure('bot/invalid', 'A Bot setting is a plain JSON object.')
  }
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text, 'utf8') > BOT_SETTING_MAX_BYTES) throw failure('bot/invalid', `A Bot setting is at most ${BOT_SETTING_MAX_BYTES} bytes of JSON.`)
  return JSON.parse(text)
}

function knownName(name) {
  if (!BOT_SETTING_NAMES.includes(name)) throw failure('bot/invalid', `Unknown Bot setting "${String(name)}".`)
}

export function install(rt) {
  const { ctx } = rt
  // The Bot speaking now in this Session: its own chat or one of its group Sessions, not an archived part.
  const botOfSession = sessionId => (rt.isBotSession(sessionId) ? rt.botOf(rt.selfOf(sessionId)) : undefined)

  /**
   * Read one saved setting of the Bot that speaks in a Session.
   * @param sessionId the Session a tool runs in.
   * @param name the setting, `video`.
   * @returns a copy of the saved JSON value, or undefined when nothing is saved or the Session has no Bot.
   */
  async function get(sessionId, name) {
    knownName(name)
    await rt.load()
    const saved = botOfSession(sessionId)?.settings?.[name]
    return saved === undefined ? undefined : structuredClone(saved)
  }

  /**
   * Save one setting on the Bot that speaks in a Session, replacing what was saved under that name.
   * @param sessionId the Session a tool runs in.
   * @param name the setting, `video`.
   * @param value a plain JSON object of at most 4 KB.
   * @returns a copy of the saved value once the team is written.
   * @throws `bot/invalid` for an unknown name or value, `bot/not-a-bot` when no Bot speaks in the Session.
   */
  async function set(sessionId, name, value) {
    knownName(name)
    const saved = settingValue(value)
    await rt.load()
    const bot = botOfSession(sessionId)
    if (bot === undefined) throw failure('bot/not-a-bot', 'This conversation is not a Bot\'s own chat, so it has no Bot settings.')
    bot.settings = { ...(bot.settings ?? {}), [name]: saved }
    await rt.save({ required: true })
    return structuredClone(saved)
  }

  rt.botSettings = { get, set }
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('museBotSettings', Object.freeze({ get, set })), 'ds-bot: Bot settings')
  }
}
