// Muse: company systems, people, spend and generation records for the Main Bot of an administrator. The account
// gateway decides who is an administrator; this module decides which turns may ask. Every read answers the person
// at this Muse: a turn that a chat app, another Bot or a schedule started gets nothing, so nobody can have the
// administrator's Bot read company data out to them.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { REPLY_KIND, SOURCE_KIND } from './constants.js'
import { viaOf } from '../shared/im-platforms.js'
import { output } from './tools.js'

export const COMPANY_TOOL = 'company_status'
const VIEWS = ['systems', 'people', 'spend', 'records']
const PEOPLE_MAX = 60
const RANKED_MAX = 30
const RECORDS_MAX = 50
const RECORDS_DEFAULT = 20
const CONNECTION_TIMEOUT_MS = 15_000
const ASKING = new Set(['user', REPLY_KIND, SOURCE_KIND, 'schedule'])

const FAILURES = {
  'sign-in-required': 'The Muse sign-in on this computer is missing or expired. Ask the user to sign in under Settings → Account.',
  'administrator-required': 'The signed-in Muse account is not a company administrator, so it cannot read company data.',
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

const endsTurn = message => message?.role === 'assistant' && !(Array.isArray(message.content) && message.content.some(block => block?.type === 'tool-call'))

// Whether the turn answers messages that `accepts` takes. The turn is what follows the last assistant message
// that made no tool call, and every message in it that asks (the owner's, another Bot's, a schedule's, a chat
// app's) must be accepted: a request that came through another Bot does not become the owner's by their typing
// while it runs, because the answer still goes back to that Bot. An answer to a question card continues the turn
// that asked, so a turn holding only such answers is decided by the message before it.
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
    const { role, source } = messages[index] ?? {}
    if (role !== 'user' || !ASKING.has(source?.kind) || source.kind === REPLY_KIND) continue
    if (!accepts(source)) return false
    asked = true
  }
  if (asked) return true
  for (let index = start - 1; index >= 0; index -= 1) {
    const { role, source } = messages[index] ?? {}
    if (role !== 'user' || !ASKING.has(source?.kind) || source.kind === REPLY_KIND) continue
    return accepts(source)
  }
  return false
}

// Whether the turn answers messages the owner typed in Muse.
export const askedInMuse = messages => askedBy(messages, typedInMuse)

// A name in the call that fits nobody, or more than one.
class NameError extends Error {}

// Why this call gets no company data, or undefined: a Main Bot's own chat that no other person's chat app
// shares, and a message the owner typed there in Muse.
export function companyRefusal(rt, exec, what) {
  const sessionId = exec.agent?.id
  const botId = rt.selfOf(sessionId)
  if (!rt.isMain(botId) || rt.groupOwners.has(sessionId)) return `Only a Main Bot can work with ${what}, from its own chat.`
  if (rt.imOriginOf?.(sessionId) !== undefined || !askedInMuse(exec.agent?.session?.deriveMessages?.() ?? [])) {
    return `A Main Bot works with ${what} only for a message the owner typed in this chat in Muse, and this turn came from elsewhere. Tell whoever asked to ask in Muse.`
  }
  if (rt.imSharesChat?.(botId) === true) {
    return `Chats in a chat app also answer through this Bot, so the people there could ask it about ${what}. Tell the user to give those chats a Bot of their own under Settings → IM, or to use Settings → Company.`
  }
  return undefined
}

// Why a question for the owner cannot be put in this call, or undefined: only a Bot's own chat in Muse has an
// owner at a window, and only a turn the owner typed there is one they are watching. Where nobody is, a
// question would wait unseen, so the caller refuses instead.
export function ownerChatRefusal(rt, exec) {
  const sessionId = exec.agent?.id
  if (sessionId === undefined || rt.chatOwners?.get(sessionId) === undefined || rt.groupOwners?.has(sessionId)) return '这不是 Bot 自己的对话（子任务、小组或隐藏对话）'
  if (rt.imOriginOf?.(sessionId) !== undefined || !askedInMuse(exec.agent?.session?.deriveMessages?.() ?? [])) return '这一轮不是你在 Muse 里亲手打的字（来自飞书等聊天、定时、别的 Bot 或数据站）'
  return undefined
}

const beijing = ms => (Number.isFinite(ms) ? new Date(ms).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }) : null)
const same = (value, wanted) => String(value ?? '').toLocaleLowerCase() === wanted
const holds = (value, wanted) => String(value ?? '').toLocaleLowerCase().includes(wanted)
const failureOf = error => FAILURES[String(error?.code ?? '').replace(/^muse-admin\//u, '')] ?? FAILURES.unavailable

// One account or department by its exact name, else the only one whose name holds the words.
function pick(list, words, nameOf, kind) {
  const wanted = words.trim().toLocaleLowerCase()
  const exact = list.filter(item => same(nameOf(item), wanted))
  const found = exact.length > 0 ? exact : list.filter(item => holds(nameOf(item), wanted))
  if (found.length === 1) return found[0]
  if (found.length === 0) throw new NameError(`No ${kind} is named "${words}".`)
  throw new NameError(`"${words}" fits ${found.length} ${kind === 'person' ? 'people' : 'departments'}: ${found.slice(0, 10).map(nameOf).join(', ')}. Use one exact name.`)
}

async function jingliu(ctx) {
  const service = ctx.get?.('jingliuConnection')
  if (typeof service?.balance !== 'function') return undefined
  try {
    const value = await service.balance(AbortSignal.timeout(CONNECTION_TIMEOUT_MS))
    return { name: '镜流', reachable: true, credit: value.unlimited ? 'unlimited' : value.available }
  } catch {
    return { name: '镜流', reachable: false, note: 'This Muse cannot read Jingliu as the signed-in account: not authorized there, or not answering.' }
  }
}

async function read(ctx, company, args) {
  switch (args.view) {
    case 'systems': {
      const [value, connection] = await Promise.all([company.adminSystems(), jingliu(ctx)])
      return { view: 'systems', services: value.services, routesLast24h: value.routes, ...(connection === undefined ? {} : { thisMuse: [connection] }), recordsCopiedAt: beijing(value.exportedAt) }
    }
    case 'people': {
      const value = await company.adminPeople()
      const words = args.query?.trim().toLocaleLowerCase() ?? ''
      const found = value.members.filter(member => (words === '' || holds(member.name, words) || holds(member.department, words))
        && (args.online !== true || member.devices.length > 0))
      return { view: 'people', total: value.total, online: value.online, matched: found.length,
        people: found.slice(0, PEOPLE_MAX).map(({ id: _id, ...member }) => member),
        ...(found.length > PEOPLE_MAX ? { note: `Only the first ${PEOPLE_MAX} are listed; narrow it with query.` } : {}) }
    }
    case 'spend': {
      const value = await company.adminSpend({ range: args.range === 'today' ? '7d' : args.range ?? 'month', group: args.group ?? 'department' })
      return { view: 'spend', range: value.range, group: value.group, estimated: true, totals: value.totals,
        days: value.days.map(day => ({ date: beijing(day.dayStart)?.slice(0, 10), requests: day.requests, yuan: day.yuan })),
        ranking: value.ranking.slice(0, RANKED_MAX).map(({ key: _key, ...row }) => row), ranked: value.ranked, recordsCopiedAt: beijing(value.exportedAt) }
    }
    default: {
      const directory = args.person !== undefined || args.department !== undefined ? await company.adminPeople() : undefined
      const person = args.person === undefined ? undefined : pick(directory.members, args.person, member => member.name, 'person')
      const department = args.department === undefined ? undefined : pick(directory.departments, args.department, item => item.name, 'department')
      const value = await company.adminRecords({
        range: args.range === '7d' || args.range === '30d' ? args.range : 'today',
        limit: Math.min(Math.max(Number.isInteger(args.limit) ? args.limit : RECORDS_DEFAULT, 1), RECORDS_MAX),
        ...(person === undefined ? {} : { account: person.id }), ...(department === undefined ? {} : { department: department.id }),
        ...(args.model === undefined ? {} : { model: args.model }), ...(args.status === undefined ? {} : { status: args.status }),
        ...(args.before === undefined ? {} : { before: args.before }),
      })
      return { view: 'records', range: value.range, estimated: true, next: value.next, recordsCopiedAt: beijing(value.exportedAt),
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
    description: 'Main Bot only. Read the company as its signed-in Muse administrator. "systems": every company service (account gateway, Jingliu, Script Workshop, data station, cloud Muse and others) with its state, start time and release, each model route over the last 24 hours, and whether this Muse reaches Jingliu. "people": accounts with department, role, connected computers and Bot state. "spend": estimated spend by department, person or model. "records": model requests with who, model, result, tokens, time and estimated cost, without prompts. It changes nothing. Company data is for the person at this Muse: do not pass it to other Bots, group chats or chat apps.',
    parameters: {
      view: { type: 'string', required: true, enum: VIEWS, description: 'What to read' },
      query: { type: 'string', description: 'people: words in a name or department' },
      online: { type: 'boolean', description: 'people: only those with a connected computer' },
      range: { type: 'string', enum: ['today', '7d', '30d', 'month', 'last'], description: 'records: today (default), 7d or 30d. spend: month (default), last (month), 7d or 30d' },
      group: { type: 'string', enum: ['department', 'person', 'model'], description: 'spend: what to rank; department by default' },
      person: { type: 'string', description: 'records: one person by name' },
      department: { type: 'string', description: 'records: one department by name' },
      model: { type: 'string', description: 'records: one exact model id' },
      status: { type: 'string', enum: ['failed', 'completed', 'active', 'interrupted'], description: 'records: one result' },
      limit: { type: 'integer', description: `records: 1 to ${RECORDS_MAX}, ${RECORDS_DEFAULT} by default` },
      before: { type: 'string', description: 'records: "next" of the previous page' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const refusal = companyRefusal(rt, exec, 'company data')
      if (refusal !== undefined) return refusal
      const service = company()
      if (service === undefined) return FAILURES.unavailable
      try {
        return JSON.stringify(await read(ctx, service, args))
      } catch (error) {
        return error instanceof NameError ? error.message : failureOf(error)
      }
    },
  })]
}
