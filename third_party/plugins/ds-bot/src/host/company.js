// Muse: company systems, people, usage and model-request records for the Main Bot of an administrator. The account
// gateway decides who is an administrator; this module decides which turns may ask. Every read answers the person
// at this Muse: a turn that a chat app, another Bot or a schedule started gets nothing, so nobody can have the
// administrator's Bot read company data out to them.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { REPLY_KIND, SOURCE_KIND } from './constants.js'
import { viaIsIm, viaOf } from '../shared/im-platforms.js'
import { output } from './tools.js'

export const COMPANY_TOOL = 'company_status'
const VIEWS = ['systems', 'people', 'usage', 'records']
const USAGE_RANGES = ['today', '7d', 'month', 'last']
const RECORD_RANGES = ['today', '7d', '30d']
const PEOPLE_MAX = 60
const RANKED_MAX = 30
const RECORDS_MAX = 50
const RECORDS_DEFAULT = 20
const ASKING = new Set(['user', REPLY_KIND, SOURCE_KIND, 'schedule'])

const FAILURES = {
  'sign-in-required': 'The Muse sign-in on this computer is missing or expired. Ask the user to sign in under Settings → Account.',
  'administrator-required': 'The signed-in Muse account is not a company administrator, so it cannot read this view. A lead reads usage and records for their own group; people and systems need a full administrator.',
  'console-unavailable': 'The company console is not answering right now. Try again later.',
  'invalid-response': 'The company console gave an answer this Muse does not understand. Muse may need an update.',
  timeout: 'The company console took too long to answer. Try again later.',
  unavailable: 'The company console cannot be reached from this Muse right now.',
}

// A message the owner typed in Muse carries the id the Muse page gave it, a bare UUID. A chat app's message
// (`im:`), a connected IM account's (`feishu-`, `office-`, ...) and a data station notice (`station:`) carry the
// prefix of where they came from, and a message nobody typed has none, so none of them can pass for the owner.
const MUSE_PROMPT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

// Whether one asking message is the owner's own, typed in Muse: not from a chat app, not from another person
// using this Muse (`principal`), and with the Muse page's own id.
export const typedInMuse = source => source?.kind === 'user' && viaOf(source) === undefined && source.principal === undefined
  && typeof source.rpcId === 'string' && MUSE_PROMPT_ID.test(source.rpcId)

// An answer to a question card given in Muse (its page, its app or a paired phone): a chat app's answer carries the
// chat's request id, and an answer that names a `principal` is another person's.
const answeredInMuse = source => source?.kind === REPLY_KIND && source.principal === undefined && source.rpcId === undefined

// What the owner says in their Bot's own private chat: a message typed there, or an answer to a question card given
// there, which counts as typing 「好」 (owner decision 2026-12-06), whichever turn put the card.
const ownersWord = source => typedInMuse(source) || answeredInMuse(source)

const endsTurn = message => message?.role === 'assistant' && !(Array.isArray(message.content) && message.content.some(block => block?.type === 'tool-call'))

// How one message counts in `askedBy`: undefined when it asks nothing of its own, else whether `accepts` takes it. An
// answer to a question card continues the turn that asked it unless `accepts` takes the answer itself; an answer that
// names a `principal` is that person's own word.
function weigh(message, accepts) {
  const { role, source } = message ?? {}
  if (role !== 'user' || !ASKING.has(source?.kind)) return undefined
  if (source.kind === REPLY_KIND && source.principal === undefined && !accepts(source)) return undefined
  return accepts(source)
}

// Whether the turn answers messages that `accepts` takes. The turn is what follows the last assistant message
// that made no tool call, and every message in it that asks (the owner's, another Bot's, a schedule's, a chat
// app's) must be accepted: a request that came through another Bot does not become the owner's by their typing
// while it runs, because the answer still goes back to that Bot. An answer to a question card continues the turn
// that asked unless `accepts` takes it, so a turn holding only such answers is decided by the message before it.
export function askedBy(messages, accepts) {
  let start = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (endsTurn(messages[index])) {
      start = index + 1
      break
    }
  }
  let asked = false
  for (let index = start; index < messages.length; index += 1) {
    const accepted = weigh(messages[index], accepts)
    if (accepted === undefined) continue
    if (!accepted) return false
    asked = true
  }
  if (asked) return true
  for (let index = start - 1; index >= 0; index -= 1) {
    const accepted = weigh(messages[index], accepts)
    if (accepted !== undefined) return accepted
  }
  return false
}

// Whether the turn answers messages the owner typed in Muse. Company data and moving money take this, not a card answer.
export const askedInMuse = messages => askedBy(messages, typedInMuse)

// Whether the turn answers what the owner typed or answered on a card in Muse; only for a Bot's own private chat.
const saidInMuse = messages => askedBy(messages, ownersWord)

// A chat app's relay through DS Bot's own connections (`im:<platform>:<id>`).
const relayed = source => viaOf(source) !== undefined

// A message another app put into this Session with an id of its own (dsh-im's `feishu-…`, `office-…` and the like). A
// Muse prompt is a bare UUID and a data station's notice starts with `station:`; neither is a chat app.
const otherApp = source => typeof source?.rpcId === 'string' && !typedInMuse(source) && !relayed(source)
  && !source.rpcId.startsWith('station:')

// A data station's notice: nobody asks anything with it, and it carries no permission of its own. A turn holding one may
// read what this account may read and never change anything.
const notice = source => source?.kind === 'user' && typeof source?.rpcId === 'string' && source.rpcId.startsWith('station:')

// The chat a Bot message came from when it is not this account's own: a Bot relaying what a chat app said, or one whose
// own chat a chat app reaches. A message naming no sender Bot is judged the same way, because nothing says where it came
// from. `undefined` means the sending chat is this account's own.
const botChat = (rt, source) => {
  const sender = source?.senderSessionId
  if (typeof sender !== 'string') return 'unnamed'
  if (rt.imSharesChat?.(sender) === true || rt.imOriginOf?.(sender) !== undefined) return 'chat'
  return undefined
}

// A message from the owner's own chat app, relayed by one of DS Bot's own connections: its id is `im:<platform>:<id>` of a
// real chat platform, not a local API token's.
export const fromChatApp = source => source?.kind === 'user' && source.principal === undefined && viaIsIm(viaOf(source))

// Muse (owner decision 2026-12-07): the chat this turn answers is the owner's own private chat in a chat app. The first
// person paired with a connection is its owner (`conn.paired[0]`), and a direct chat whose person is that one is the owner
// talking. DS Bot resolves the origin only while that person is still paired and the chat still points at this Bot.
const ownerDirectChat = (rt, sessionId) => {
  const origin = typeof sessionId === 'string' ? rt.imOriginOf?.(sessionId) : undefined
  const ownerId = origin?.conn?.paired?.[0]?.id
  return ownerId !== undefined && origin.chat?.kind === 'direct' && origin.chat.personId === ownerId
}

/**
 * Whether this turn is the owner's own in a chat app: it answers the owner's private chat (`ownerDirectChat`), in a Bot's
 * own chat that is no group's and no subagent's and that no other person's chat reaches, and every asking message came from
 * the owner, typed in Muse or relayed from a chat platform. Such a turn reads what the owner may read and does what the owner's
 * own turn does, except money and cards, which take only what the owner typed or answered in Muse.
 * @param {object} rt The Bot runtime.
 * @param {string|undefined} sessionId The Session of the call.
 * @param {object[]} messages The Session's messages.
 * @returns {boolean} Whether the owner is the one asking.
 */
export function ownerInChatApp(rt, sessionId, messages) {
  if (!ownerDirectChat(rt, sessionId) || rt.groupOwners?.has(sessionId) === true) return false
  const botId = rt.selfOf?.(sessionId)
  if (botId === undefined || rt.chatOwners?.get(sessionId) === undefined || rt.imSharesChat?.(botId) === true) return false
  return askedBy(messages, source => typedInMuse(source) || fromChatApp(source))
}

// A turn a schedule started: `account` names it as such. A Bot's turn answers `elsewhere` instead, because a Bot's chat
// may be one that a chat app answers into.
const isSchedule = source => source?.kind === 'schedule'

// The task ids a schedule's message delivers, read from DSH's own framing of it: `[SCHEDULE REMINDER]` with one
// `schedule_id_json` line, or `[SCHEDULE REMINDER BATCH]` with `reminders_json`. Each dynamic field is JSON on its own
// line, so a prompt cannot write a line of its own, and the id line comes before the prompt's. Anything else under a
// schedule's source (DSH's `[SCHEDULE CHANGE]` notice, a framing this module cannot read) delivers no task: empty.
export function scheduleIdsOf(message) {
  const text = (Array.isArray(message?.content) ? message.content : [])
    .filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')
  const [head] = text.split('\n', 1)
  try {
    if (head === '[SCHEDULE REMINDER]') {
      const id = JSON.parse(/^schedule_id_json: (.*)$/m.exec(text)?.[1] ?? 'null')
      return typeof id === 'string' ? [id] : []
    }
    if (head === '[SCHEDULE REMINDER BATCH]') {
      const batch = JSON.parse(/^reminders_json: (.*)$/m.exec(text)?.[1] ?? 'null')
      if (!Array.isArray(batch) || batch.length === 0) return []
      const ids = batch.map(entry => entry?.schedule_id)
      return ids.every(id => typeof id === 'string') ? ids : []
    }
  } catch {
    // A framing that does not parse names no task.
  }
  return []
}

// Whether every schedule message of this turn delivers only tasks the person made themselves in Muse: typed in their own
// chat there or in the Settings form, or made by such a task's own turn (schedules.js records it per task). A message that
// names no task, a task nothing recorded, and one a Bot, a chat app or anyone else made or last changed are not.
const madeInMuse = (rt, messages) => {
  const delivered = asking(messages, true).filter(message => isSchedule(message.source))
  return delivered.length > 0 && delivered.every((message) => {
    const ids = scheduleIdsOf(message)
    return ids.length > 0 && ids.every(id => rt.own?.(rt.state?.scheduleMakers, id) === 'owner')
  })
}

/**
 * Which turn this is, for tools whose answer depends on who asked.
 *
 * `owner`: the person typed it here in Muse. `own-schedule`: a schedule the person made themselves in Muse, as its record
 * says, which on the owner's account may do what a card would have asked, because nobody is watching to answer it.
 * `account`: any other schedule of this account — one a Bot or a chat app made or changed, or one nothing recorded the
 * maker of — which must not change anything unasked, because a chat Bot can build one. `room`: a member's turn in this account's own
 * group, whose members are all Bots of this team and which no chat app writes into, called by lines the owner typed in
 * Muse or by the Bots alone; it may change what spends nothing, because nobody else is in the room. `chat`: a chat app's turn — DS Bot's own
 * connections, another app's messages in this Session, a data station's notice, or a Bot whose chat a chat app reaches —
 * which may read what the account may read but never change anything, because someone other than the owner is on the
 * other end. `elsewhere`: another person using this Muse (a shared view included), a session a subagent opened, a Bot
 * whose messages come from a group or whose sender this Muse cannot name, or a turn no message asked for; none of them
 * reads or changes anything. The owner's own private chat in a chat app, recognised by the connection's paired owner, is
 * `owner` too (owner decision 2026-12-07), and money and cards still take only what was typed or answered in Muse. In a Bot's own
 * private chat that no group or chat app shares, the owner's answer to a
 * question card is `owner`, whichever turn put the card; elsewhere a turn answering a question card is decided by the
 * message that asked it.
 *
 * Every asking message in the turn decides: one that came from elsewhere makes the whole turn `elsewhere`, one from a
 * chat app makes it `chat`, however the others arrived. A message that arrives after the owner's card answer counts by
 * its own source, and an answer that names a `principal` is that person's.
 * @param {object} rt The Bot runtime.
 * @param {object} exec The running tool call.
 * @returns {'owner'|'own-schedule'|'account'|'room'|'chat'|'elsewhere'} Who this turn belongs to.
 */
export function whoAsked(rt, exec) {
  const sessionId = exec.agent?.id
  // A subagent's session is not the person's turn: nothing it does is the owner's own.
  if (exec.agent?.session?.header?.origin === 'subagent') return 'elsewhere'
  // A Bot speaking for any group is a room's turn, where several people and their Bots write; this account's own chat
  // is the only one that carries the owner's own.
  const inGroup = sessionId !== undefined && rt.groupOwners?.has(sessionId) === true
  const shared = sessionId !== undefined && (rt.imSharesChat?.(sessionId) === true || rt.imOriginOf?.(sessionId) !== undefined)
  const messages = exec.agent?.session?.deriveMessages?.() ?? []
  if (inGroup && ownRoomTurn(rt, rt.groupOwners.get(sessionId)?.roomId, messages)) return 'room'
  const ownChat = sessionId !== undefined && rt.chatOwners?.get(sessionId) !== undefined
  if (!inGroup && !shared && askedBy(messages, ownChat ? ownersWord : typedInMuse)) return 'owner'
  if (!inGroup && ownerInChatApp(rt, sessionId, messages)) return 'owner'
  const sources = asking(messages)
  // Another person using this Muse, a message from no one this Muse can name, and a Bot message with no sender: none of
  // them may read or change anything, so they are decided first.
  if (sources.some(source => isElsewhere(source) || source?.kind === SOURCE_KIND && botChat(rt, source) === 'unnamed')) {
    return 'elsewhere'
  }
  // A chat app, whatever route it came by: DS Bot's own connection, another app's message, a data station's notice, or a
  // Bot whose chat it reaches. A group's turn is read-only for the same reason: whoever is in the room decides nothing.
  if (inGroup || shared || sources.some(source => relayed(source) || otherApp(source) || notice(source)
    || source?.kind === SOURCE_KIND && botChat(rt, source) === 'chat')) return 'chat'
  if (!askedBy(messages, isSchedule)) return 'elsewhere'
  return madeInMuse(rt, messages) ? 'own-schedule' : 'account'
}

/**
 * Whether the owner is the one asking in Muse itself: `whoAsked` says `owner` and the turn is not the owner's private chat in a
 * chat app. What moves money, opens a card or changes who may release takes this, not `owner` alone.
 * @param {object} rt The Bot runtime.
 * @param {object} exec The running tool call.
 * @returns {boolean} Whether the owner typed or answered a card in Muse.
 */
export const ownerInMuse = (rt, exec) => whoAsked(rt, exec) === 'owner' && !ownerDirectChat(rt, exec.agent?.id)

/**
 * Whether this turn answers only the account's own Bots and schedules, in a Main Bot's own chat: no person's message,
 * no chat app at either end, no group Session at either end, and no subagent.
 * @param {object} rt The Bot runtime.
 * @param {object} exec The running tool call.
 * @returns {boolean} Whether only the person's own Bots and schedules asked.
 */
export function ownTeamAsked(rt, exec) {
  const sessionId = exec.agent?.id
  if (exec.agent?.session?.header?.origin === 'subagent') return false
  const botId = rt.selfOf(sessionId)
  if (!rt.isMain(botId) || rt.groupOwners.has(sessionId)) return false
  if ([sessionId, botId].some(id => rt.imSharesChat?.(id) === true) || rt.imOriginOf?.(sessionId) !== undefined) return false
  return askedBy(exec.agent?.session?.deriveMessages?.() ?? [], source => isSchedule(source)
    || (source?.kind === SOURCE_KIND && source.principal === undefined && botChat(rt, source) === undefined
      && !rt.groupOwners.has(source.senderSessionId)))
}

// Whether a member's turn in a group belongs to this account's own room: every member is a Bot of this team, no chat app
// writes into the group, and every asking message is this group's own relay whose people's lines the owner typed in
// Muse, or that had none (groups.js `voicesOf`).
function ownRoomTurn(rt, roomId, messages) {
  const room = roomId === undefined ? undefined : rt.roomOf?.(roomId)
  if (room === undefined || !Array.isArray(room.members) || room.members.length === 0) return false
  if (!room.members.every(id => rt.botOf?.(id) !== undefined) || rt.imSharesRoom?.(room.id) === true) return false
  const roomSession = rt.sessionOfRoom?.(room)
  if (roomSession !== undefined && rt.imOriginOf?.(roomSession) !== undefined) return false
  const sources = asking(messages)
  return sources.length > 0 && sources.every(source => source?.kind === SOURCE_KIND && source.form === 'relay'
    && source.role === 'room' && source.roomId === room.id && (source.voices === 'owner' || source.voices === 'bots'))
}

// A message another person wrote here, or one nothing names the writer of. A station notice asks nothing, so it is not
// one of them: it only makes the turn read-only, like a chat app's.
const isElsewhere = source => source?.principal !== undefined
  || source?.kind === 'user' && !typedInMuse(source) && !relayed(source) && !otherApp(source) && !notice(source)

// The messages of this turn that ask: everything from the last answer that made no tool call, except the answers to
// question cards, which belong to the message before them unless they name a `principal`. `whole` keeps each message,
// for what its content says, instead of only its source.
function asking(messages, whole = false) {
  let start = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (endsTurn(messages[index])) {
      start = index + 1
      break
    }
  }
  return messages.slice(start).filter(message => message?.role === 'user' && ASKING.has(message.source?.kind)
    && (message.source.kind !== REPLY_KIND || message.source.principal !== undefined)).map(message => (whole ? message : message.source))
}

// A name that fits nobody or more than one, or a range the view does not cover.
class CallError extends Error {}

// Why this call gets no company data, or undefined: a Main Bot's own chat that no other person's chat app
// shares, and a message the owner typed there in Muse; for a read (`reads`), also the owner's own private chat in a chat app.
export function companyRefusal(rt, exec, what, { reads = false } = {}) {
  const sessionId = exec.agent?.id
  const botId = rt.selfOf(sessionId)
  if (!rt.isMain(botId) || rt.groupOwners.has(sessionId)) return `Only a Main Bot can work with ${what}, from its own chat.`
  const messages = exec.agent?.session?.deriveMessages?.() ?? []
  // A read also answers the owner's own private chat in a chat app; money and limits (`reads` unset) never do.
  const owners = reads && ownerInChatApp(rt, sessionId, messages)
  if (!owners && (rt.imOriginOf?.(sessionId) !== undefined || !askedInMuse(messages))) {
    return `A Main Bot works with ${what} only for a message the owner typed in this chat in Muse, and this turn came from elsewhere. Tell whoever asked to ask in Muse.`
  }
  if (rt.imSharesChat?.(botId) === true) {
    return `Chats in a chat app also answer through this Bot, so the people there could ask it about ${what}. Tell the user to give those chats a Bot of their own under Settings → IM, or to use Settings → Company.`
  }
  return undefined
}

// Why a question for the owner cannot be put in this call, or undefined: only a Bot's own chat in Muse has an
// owner at a window, and only a turn the owner typed or answered a card in there is one they are watching. Where
// nobody is, a question would wait unseen, so the caller refuses instead.
export function ownerChatRefusal(rt, exec) {
  const sessionId = exec.agent?.id
  if (sessionId === undefined || rt.chatOwners?.get(sessionId) === undefined || rt.groupOwners?.has(sessionId)) return '这不是 Bot 自己的对话（子任务、小组或隐藏对话）'
  if (rt.imOriginOf?.(sessionId) !== undefined || !saidInMuse(exec.agent?.session?.deriveMessages?.() ?? [])) return '这一轮不是你在 Muse 里亲手打的字或点卡答的（来自飞书等聊天、定时、别的 Bot 或数据站）'
  return undefined
}

const beijing = ms => (Number.isFinite(ms) ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }) : null)
const same = (value, wanted) => String(value ?? '').toLocaleLowerCase() === wanted
const holds = (value, wanted) => String(value ?? '').toLocaleLowerCase().includes(wanted)
const failureOf = error => FAILURES[String(error?.code ?? '').replace(/^muse-admin\//u, '')] ?? FAILURES.unavailable

// One account by its exact name, else the only one whose name holds the words.
function pickPerson(members, words) {
  const wanted = words.trim().toLocaleLowerCase()
  const exact = members.filter(member => same(member.name, wanted))
  const found = exact.length > 0 ? exact : members.filter(member => holds(member.name, wanted))
  if (found.length === 1) return found[0]
  if (found.length === 0) throw new CallError(`No person is named "${words}".`)
  throw new CallError(`"${words}" fits ${found.length} people: ${found.slice(0, 10).map(member => member.name).join(', ')}. Use one exact name.`)
}

const yuan = fen => Math.round(fen) / 100
const chatTokens = tokens => tokens.input + tokens.output

// One department's chat tokens and generation cost, summed over its people.
function byDepartment(people) {
  const departments = new Map()
  for (const row of people) {
    const entry = departments.get(row.department) ?? { department: row.department, people: 0, tokens: 0, calls: 0, generationFen: 0, images: 0, videos: 0, unpricedJobs: 0 }
    entry.people += 1
    entry.tokens += row.tokens
    entry.calls += row.calls
    entry.generationFen += row.totalFen
    entry.images += row.images
    entry.videos += row.videos
    entry.unpricedJobs += row.unpriced
    departments.set(row.department, entry)
  }
  return [...departments.values()].sort((a, b) => b.generationFen - a.generationFen || b.tokens - a.tokens)
    .map(({ generationFen, ...entry }) => ({ ...entry, generationYuan: yuan(generationFen) }))
}

// Muse: the money the gateway's ledger settled over the range, chat included, when the console answers with it and could
// read it; without it there is no figure that prices chat.
function spendOf(ledger) {
  if (!ledger || ledger.error !== null) return undefined
  const fenOf = rows => rows.reduce((sum, row) => sum + row.fen, 0)
  return { yuan: yuan(fenOf(ledger.services)), chatYuan: yuan(fenOf(ledger.services.filter(row => row.key === 'chat'))) }
}

// Chat is counted in tokens; `spend` carries the ledger's money with chat priced in, `generation` only image and video jobs.
function usageView(value, group) {
  const ranked = group === 'person'
    ? value.people.map(row => ({ name: row.name, department: row.department, tokens: row.tokens, calls: row.calls,
      generationYuan: yuan(row.totalFen), images: row.images, videos: row.videos, unpricedJobs: row.unpriced }))
    : group === 'model'
      ? value.models.map(row => (row.kind === 'language'
        ? { kind: 'chat', provider: row.provider, model: row.model, tokens: row.tokens, requests: row.count }
        : { kind: row.kind, provider: row.provider, model: row.model, yuan: yuan(row.fen), count: row.count, unit: row.unit, unpricedJobs: row.unpriced }))
      : byDepartment(value.people)
  const { tokens } = value.totals
  const spend = spendOf(value.ledger)
  return {
    view: 'usage', range: value.range, group,
    // Whom the console counted: a lead's answer covers them and their members, not the whole company.
    scope: value.scope,
    ...(value.scope.everyone ? {} : { coverageNote: 'These figures cover only the people you lead and yourself, not the whole company. Say whose usage they are when you report them.' }),
    // Cache reads are part of the input tokens, so `tokens` (input plus output) already counts them.
    chat: { tokens: chatTokens(tokens), inputTokens: tokens.input, outputTokens: tokens.output, cachedInputTokens: tokens.cacheRead, requests: value.totals.chatCalls },
    ...(spend === undefined ? {} : { spend }),
    generation: { yuan: yuan(value.totals.totalFen), imageYuan: yuan(value.totals.imageFen), videoYuan: yuan(value.totals.videoFen),
      images: value.totals.images, videos: value.totals.videos, unpricedJobs: value.totals.unpriced,
      ...(value.mediaConnected ? {} : { note: 'The console has no generation records yet, so generation cost reads as zero.' }) },
    days: value.series.map(day => ({ date: beijing(day.dayStart)?.slice(0, 10), chatTokens: day.tokens, generationYuan: yuan(day.image + day.video) })),
    ranking: ranked.slice(0, RANKED_MAX), ranked: ranked.length, recordsCopiedAt: beijing(value.exportedAt),
  }
}

async function read(company, args) {
  switch (args.view) {
    case 'systems': {
      const value = await company.adminSystems()
      return { view: 'systems', services: value.services, routesLast24h: value.routes }
    }
    case 'people': {
      const value = await company.adminPeople()
      const names = new Map(value.members.map(member => [member.id, member.name]))
      const words = args.query?.trim().toLocaleLowerCase() ?? ''
      const found = value.members.filter(member => words === '' || holds(member.name, words) || holds(member.department, words))
      return { view: 'people', total: value.members.length, matched: found.length,
        people: found.slice(0, PEOPLE_MAX).map(member => ({ name: member.name, department: member.department, disabled: member.disabled,
          leads: member.lead.map(id => names.get(id) ?? id) })),
        ...(found.length > PEOPLE_MAX ? { note: `Only the first ${PEOPLE_MAX} are listed; narrow it with query.` } : {}),
        organizationCopiedAt: beijing(value.organizationAt) }
    }
    case 'usage': {
      const range = args.range ?? 'month'
      if (!USAGE_RANGES.includes(range)) throw new CallError(`usage covers ${USAGE_RANGES.join(', ')}; ${range} is for records.`)
      return usageView(await company.adminUsage({ range }), args.group ?? 'department')
    }
    default: {
      const range = args.range ?? 'today'
      if (!RECORD_RANGES.includes(range)) throw new CallError(`records cover ${RECORD_RANGES.join(', ')}; ${range} is for usage.`)
      const person = args.person === undefined ? undefined : pickPerson((await company.adminPeople()).members, args.person)
      const value = await company.adminRecords({
        range, limit: Math.min(Math.max(Number.isInteger(args.limit) ? args.limit : RECORDS_DEFAULT, 1), RECORDS_MAX),
        ...(person === undefined ? {} : { account: person.id }),
        ...(args.model === undefined ? {} : { model: args.model }), ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.before === undefined ? {} : { before: args.before }),
      })
      return { view: 'records', range: value.range, next: value.next, recordsCopiedAt: beijing(value.exportedAt),
        records: value.rows.map(({ id: _id, startedAt, durationMs, ...row }) => ({ at: beijing(startedAt), seconds: durationMs === null ? null : Math.round(durationMs / 100) / 10, ...row })) }
    }
  }
}

export function install(rt) {
  const { ctx } = rt
  const company = () => {
    const service = ctx.get?.('museAccount')
    return typeof service?.adminSystems === 'function' ? service : undefined
  }
  rt.companyOffered = () => company() !== undefined
  // Not in rt.teamTools: tools.js adds it to a Main Bot's own chat only.
  rt.companyTools = [defineTool({
    name: COMPANY_TOOL,
    description: 'Main Bot only. Read the company console as its signed-in Muse account. "systems": every company service (account gateway, data station, cloud Muse and others) with its state, start time and release, and each model route over the last 24 hours. "people": accounts with their department, whether they are disabled, and their leads. "usage": chat counted in tokens, paid image and video generation in yuan, and, when the money ledger answers, `spend`: the money settled over the range with chat priced in, ranked by department, person or model, over the people the signed-in account may see: the owner and full administrators cover the whole company, a lead covers themself and their members, and `scope` in the answer says which, with a `coverageNote` to repeat when it is not everyone. "records": model requests with who, model, result, tokens and time, without prompts, by the same rule. It changes nothing. Company data is for the person at this Muse: do not pass it to other Bots, group chats or chat apps.',
    parameters: {
      view: { type: 'string', required: true, enum: VIEWS, description: 'What to read' },
      query: { type: 'string', description: 'people: words in a name or department' },
      range: { type: 'string', enum: ['today', '7d', '30d', 'month', 'last'], description: 'usage: month (default), last (month), 7d or today. records: today (default), 7d or 30d' },
      group: { type: 'string', enum: ['department', 'person', 'model'], description: 'usage: what to rank; department by default' },
      person: { type: 'string', description: 'records: one person by name' },
      model: { type: 'string', description: 'records: one exact model id' },
      status: { type: 'string', enum: ['failed', 'completed', 'active', 'interrupted'], description: 'records: one result' },
      limit: { type: 'integer', description: `records: 1 to ${RECORDS_MAX}, ${RECORDS_DEFAULT} by default` },
      before: { type: 'string', description: 'records: "next" of the previous page' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const refusal = companyRefusal(rt, exec, 'company data', { reads: true })
      if (refusal !== undefined) return refusal
      const service = company()
      if (service === undefined) return FAILURES.unavailable
      try {
        return JSON.stringify(await read(service, args))
      } catch (error) {
        return error instanceof CallError ? error.message : failureOf(error)
      }
    },
  })]
}
