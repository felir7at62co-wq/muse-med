// -------------------------------------------------------------------------
// Small observable sources for the inject `hooks` compartment.
import { withoutMoneyInbox } from '../shared/inbox.js'

export function createSource(initial) {
  let value = initial
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set(next) {
      const resolved = typeof next === 'function' ? next(value) : next
      if (resolved === value) return
      value = resolved
      for (const listener of [...listeners]) listener()
    },
  }
}

/**
 * Withdraw the previous login's payments before the next poll can return.
 * @param roster - The team source, including the last full work snapshot and live inbox.
 * @param work - The separate live approvals source.
 */
export function clearLoginPayments(roster, work) {
  const clear = state => state?.approvals?.some(item => item.money)
    ? { ...state, approvals: state.approvals.filter(item => !item.money) } : state
  work.set(clear)
  roster.set((state) => {
    const inbox = withoutMoneyInbox(state.inbox)
    const next = clear(state.work)
    return inbox === state.inbox && next === state.work ? state : { ...state, inbox, work: next }
  })
}

export const EMPTY_ROSTER = { revision: -1, mainBotId: null, mainBotIds: [], bots: [], rooms: [], agents: [], sections: [], exchangeTurns: {}, questions: {}, views: {}, btwCards: {}, sideChats: {}, learning: {}, secrets: [], capabilities: [], capabilityStatuses: {}, phone: null, secretRequests: {}, connectorRequests: {}, mailRequests: {}, models: [], defaultModel: null, modelsKey: null, prefs: {}, byId: {}, roomsById: {}, agentsById: {}, agentOf: {}, ready: false }
// Any Main Bot holds the Main Bot powers. Muse: every Main Bot is a sidebar tile, in
// `mainBotIds` order; `mainBotId`, the first one, is where the app lands.
export const isMainOf = (roster, id) => id !== undefined && (roster.mainBotIds ?? []).includes(id)
export const mainBotsOf = roster => (roster.mainBotIds ?? []).map(id => roster.byId[id]).filter(Boolean)
export const sectionCollapsed = (section, sectionFolds) => sectionFolds?.[section.id] ?? section.collapsed

// Muse: the chat app each Bot answers in, by Bot id, from the roster's IM view: the Bot of
// an enabled IM connection and the Bot each of that connection's chats is bound to. `lark`
// is Feishu's international edition. Feishu and Lark take precedence on multi-channel Bots.
export function imLinksOf(im) {
  const links = new Map()
  for (const conn of im?.connections ?? []) {
    if (!conn.enabled) continue
    const app = conn.platform === 'feishu' && conn.settings?.domain === 'lark' ? 'lark' : conn.platform
    for (const botId of [conn.botId, ...Object.values(conn.chats ?? {}).map(chat => chat.target?.botId)]) {
      if (typeof botId !== 'string') continue
      const previous = links.get(botId)
      if (previous === undefined || (conn.platform === 'feishu' && previous !== 'feishu' && previous !== 'lark')) {
        links.set(botId, app)
      }
    }
  }
  return links
}

// A Bot's chat is a chain of Sessions ("parts"): the Bot id is its first part's id
// and `sessionId` its current one. Every part id finds the Bot; Session state
// (running, unread, turns) is read from the current part, team state from the Bot id.
export function indexRoster(value) {
  const byId = {}
  for (const bot of value.bots) {
    // Background tasks map back to their Bot so when a busy foreground moves to
    // background, the main view automatically follows the Bot's new foreground sessionId.
    const tasks = (bot.tasks ?? []).flatMap(task => [task.sessionId, ...(task.parts ?? [])])
    for (const id of [...(bot.parts ?? []), ...tasks, bot.sessionId ?? bot.id, bot.id]) byId[id] = bot
  }
  const roomsById = {}
  // A group's own Session is a chain of parts like a Bot's chat: `room.id` is its
  // first part's id and `sessionId` its current one; every part id finds the room.
  for (const room of value.rooms) {
    for (const id of [room.id, room.sessionId, ...(room.ownParts ?? [])]) roomsById[id] = room
  }
  // The DSH Agent is not a Bot: it indexes by its own id and by each Session it owns.
  const agentsById = {}
  const agentOf = {}
  for (const agent of value.agents ?? []) {
    agentsById[agent.id] = agent
    for (const sessionId of agent.sessions ?? []) agentOf[sessionId] = agent.id
  }
  return { ...value, agents: value.agents ?? [], sections: value.sections ?? [], byId, roomsById, agentsById, agentOf, ready: true }
}

// A request can reuse a call id; question and secret ids belong to separate kinds.
export const heldCardKey = (kind, requestId) => JSON.stringify([kind, requestId])

// Per Session, how many mounted cells draw or hold each card; 0 drops the entry.
export function countCards(state, sessionId, callIds, delta) {
  const own = { ...state[sessionId] }
  for (const callId of callIds) {
    const count = (own[callId] ?? 0) + delta
    if (count > 0) own[callId] = count
    else delete own[callId]
  }
  return { ...state, [sessionId]: own }
}
