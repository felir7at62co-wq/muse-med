// Muse: give and take back Jingliu credit (积分, 1 积分 = 1 元) as the owner of this Muse. From the owner's
// limit up (spend.js) nothing moves without the owner's own click on the approval card in Muse's chat, for
// that one person and amount, in every permission mode: `OWNER_ONLY_TOOLS` keeps chat apps and the phone from
// answering the card, and a transfer is never sent after the turn, the login or the balance changed. Each
// call has one number the studio applies at most once, and a retry after a lost answer keeps that number, so
// an answer that got lost never pays twice.
import { createHash } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { companyRefusal } from './company.js'
import { output } from './tools.js'

export const CREDIT_TOOL = 'company_credit'
const PEOPLE_MAX = 80
const AMOUNT_MAX_FEN = 100_000_000
// How long after a lost answer the studio is asked whether the transfer was applied.
const RECHECK_MS = [1_000, 3_000, 6_000]
const READ_TIMEOUT_MS = 30_000
// Statuses with which the studio refuses before moving anything (jingliu-connection `creditRefusal`).
const REFUSED = new Set([400, 401, 403, 404, 405, 409, 422])

const VERBS = { grant: '分配', revoke: '收回' }
const yuan = fen => `${(fen / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} 积分`
// A name, role or group is one line on the card: a line break or a control character in it could move the
// true amount out of the title.
const oneLine = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()
const whereOf = person => [oneLine(person.role), oneLine(person.group)].filter(Boolean).join(' · ') || '未进组'

/** Whole fen of an amount in 积分 with at most two decimals, or null. */
export function fenOf(amount) {
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null
  const fen = Math.round(amount * 100)
  return Math.abs(amount * 100 - fen) < 1e-6 && fen > 0 && fen <= AMOUNT_MAX_FEN ? fen : null
}

/** One number per tool call and what it moves: a call run again is the same transfer, and a call id a model uses twice is not mistaken for another one. */
export const transferNumber = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 48)

// A refusal whose text the model passes on.
class Refused extends Error {}

const messageOf = error => (typeof error?.code === 'string' && error.code.startsWith('JINGLIU_') && typeof error.message === 'string' ? error.message : '没有完成：镜流或确认窗口暂时不可用。')

function personOf(people, args) {
  if (args.user_id !== undefined) {
    const found = people.find(person => person.userId === args.user_id)
    if (found === undefined) throw new Refused(`你能管理的人里没有编号 ${args.user_id}。`)
    if (args.person !== undefined && found.name !== args.person.trim()) throw new Refused(`编号 ${args.user_id} 是 ${found.name}，不是 ${args.person}。`)
    return found
  }
  const name = args.person?.trim() ?? ''
  if (name === '') throw new Refused('需要写明给谁。')
  const found = people.filter(person => person.name === name)
  if (found.length === 1) return found[0]
  if (found.length === 0) throw new Refused(`你能管理的人里没有叫"${name}"的，需要完整姓名。`)
  throw new Refused(`有 ${found.length} 个人叫"${name}"：${found.map(person => `${person.userId}（${whereOf(person)}）`).join('、')}。请用 user_id 指明。`)
}

// What can be said before asking the owner; the studio decides again when the transfer arrives.
function check(credit, person, kind, fen) {
  if (person.self) throw new Refused('不能给自己分配，也不能收回自己的积分。')
  if (!person.account) throw new Refused(`${person.name} 还没有进任何小组，镜流里没有积分账户，不能收积分。先把他加进一个小组（这是单独的一步，Muse 还不能做）。`)
  if (kind === 'grant' && !person.active) throw new Refused(`${person.name} 在镜流里已不在岗。`)
  if (kind === 'revoke' && person.balanceFen < fen) throw new Refused(`${person.name} 现有 ${yuan(person.balanceFen)}，不够收回 ${yuan(fen)}。`)
  if (kind === 'grant' && !credit.unlimited && credit.availableFen < fen) throw new Refused(`你的余额 ${yuan(credit.availableFen)}，不够分配 ${yuan(fen)}。`)
}

function question(credit, person, kind, fen, doubt) {
  const after = person.balanceFen + (kind === 'grant' ? fen : -fen)
  const source = kind === 'grant'
    ? credit.unlimited ? '管理员分配，不扣你的积分，记为未审批' : `从你的余额扣，你还剩 ${yuan(credit.availableFen - fen)}`
    : credit.unlimited ? '收回后不进任何人的账户' : '收回到你的余额'
  return [
    `${kind === 'grant' ? '给' : '从'} ${oneLine(person.name)}（${whereOf(person)}，编号 ${person.userId}）${VERBS[kind]} ${yuan(fen)}`,
    `余额 ${yuan(person.balanceFen)} → ${yuan(after)}`,
    source,
    ...(doubt === undefined ? [] : [`注意：之前 ${VERBS[doubt.kind]} ${yuan(doubt.fen)} 的那一笔结果未知，现在还查不到到账`]),
  ].join('。\n')
}

export function install(rt) {
  const { ctx } = rt
  rt.allowMoneyAsks(CREDIT_TOOL)
  // Transfers whose answer was lost, per person: the next question about that person says so.
  const doubts = new Map()
  const reading = signal => AbortSignal.any([AbortSignal.timeout(READ_TIMEOUT_MS), ...(signal === undefined ? [] : [signal])])
  const pause = ms => new Promise(resolve => setTimeout(resolve, rt.creditRecheckMs ?? ms))
  const refusalOf = exec => companyRefusal(rt, exec, 'credit')

  // Whether a number was applied, asked a few times: the request may still be on its way.
  async function settle(desk, number) {
    for (const ms of RECHECK_MS) {
      await pause(ms)
      try {
        const found = await desk.find(number, reading())
        if (found !== null) return found
      } catch { /* Not answering; the next round or the owner checks. */ }
    }
    return null
  }

  const done = (person, kind, transfer, note, state = 'done') => JSON.stringify({
    state, action: kind, person: person.name, user_id: transfer.userId, amount: yuan(transfer.amountFen), balance: yuan(transfer.availableFen), ...(note === undefined ? {} : { note }),
  })

  async function move(desk, args, exec) {
    const kind = args.action
    const fen = fenOf(args.amount)
    if (fen === null) throw new Refused('amount 是积分数，大于 0，最多两位小数，单次不超过 1,000,000。')
    const sessionId = exec.agent.session?.id ?? exec.agent.id
    if (exec.callId === undefined || exec.callId === null) throw new Refused('这次调用没有编号，没有分配。')
    const credit = await desk.read(reading(exec.signal))
    const person = personOf(credit.people, args)
    // The same transfer asked again after a lost answer keeps the number of the first try, so a late first
    // request and the retry are one transfer to the studio.
    const doubt = doubts.get(person.userId)
    const retry = doubt !== undefined && doubt.kind === kind && doubt.fen === fen
    const number = retry ? doubt.number : transferNumber(sessionId, exec.callId, kind, person.userId, fen)
    const earlier = await desk.find(number, reading(exec.signal))
    if (earlier !== null) {
      if (retry) doubts.delete(person.userId)
      return done(person, kind, earlier, retry
        ? '之前那一笔已经到账，这次没有再动积分。'
        : '同一个调用编号的这一笔之前已经完成过，这次没有再动积分。要再来一笔，请重新发起。', 'already-done')
    }
    check(credit, person, kind, fen)

    if (doubt !== undefined && !retry && await desk.find(doubt.number, reading(exec.signal)) !== null) {
      doubts.delete(person.userId)
      return JSON.stringify({ state: 'stopped', reason: `之前给 ${person.name} ${VERBS[doubt.kind]} ${yuan(doubt.fen)} 的那一笔已经到账，这次没有再动。现在余额 ${yuan(person.balanceFen)}。` })
    }

    // Asked from the owner's limit up, in every permission mode; below it the transfer goes ahead (spend.js).
    const gate = await rt.spend.confirm({
      exec, kind: 'credit', tool: CREDIT_TOOL, fen, nothing: '没有动积分', reason: question(credit, person, kind, fen, doubt),
    })
    if (!gate.go) return JSON.stringify({ state: gate.state, reason: gate.reason })
    // What was confirmed must still hold when the transfer goes out.
    if (exec.signal?.aborted || refusalOf(exec) !== undefined || !await desk.unchanged()) throw new Refused('确认之后会话或登录变了，没有动积分。')
    const fresh = await desk.read(reading(exec.signal))
    const now = fresh.people.find(entry => entry.userId === person.userId)
    if (now === undefined || now.name !== person.name || now.balanceFen !== person.balanceFen || now.account !== person.account || fresh.unlimited !== credit.unlimited) {
      throw new Refused(`确认期间 ${person.name} 的账户变了，没有动积分。`)
    }
    if (exec.signal?.aborted) throw new Refused('已停止，没有动积分。')

    try {
      const transfer = await desk.send({ requestId: number, kind, userId: person.userId, amountFen: fen })
      doubts.delete(person.userId)
      return done(person, kind, transfer)
    } catch (error) {
      if (REFUSED.has(error?.status)) return JSON.stringify({ state: 'refused', reason: `${String(error.message)}（没有动积分）` })
      const transfer = await settle(desk, number)
      if (transfer !== null) {
        doubts.delete(person.userId)
        return done(person, kind, transfer)
      }
      doubts.set(person.userId, { number, kind, fen })
      return JSON.stringify({ state: 'unknown', reason: `没有收到镜流的结果，不知道 ${VERBS[kind]} ${yuan(fen)} 有没有成功。没有自动重试。请过一会儿用 list 看 ${person.name} 的余额（确认前是 ${yuan(person.balanceFen)}）。` })
    }
  }

  async function list(desk, args, exec) {
    const credit = await desk.read(reading(exec.signal))
    const words = args.person?.trim().toLocaleLowerCase() ?? ''
    const found = credit.people.filter(person => words === '' || `${person.name} ${person.role} ${person.group}`.toLocaleLowerCase().includes(words))
    return JSON.stringify({
      my_role: credit.role, my_balance: credit.unlimited ? '不限' : yuan(credit.availableFen),
      charging: credit.enforced === null ? '未知' : credit.enforced ? '开' : '关（余额为 0 也能生成）', matched: found.length,
      people: found.slice(0, PEOPLE_MAX).map(person => ({ name: person.name, user_id: person.userId, role: person.role || '未进组', ...(person.group === '' ? {} : { group: person.group }),
        balance: yuan(person.balanceFen), ...(person.account ? {} : { account: '没有积分账户' }), ...(person.active ? {} : { active: false }), ...(person.self ? { me: true } : {}) })),
      ...(found.length > PEOPLE_MAX ? { note: `只列出前 ${PEOPLE_MAX} 人。` } : {}),
    })
  }

  rt.companyTools.push(defineTool({
    name: CREDIT_TOOL,
    description: 'Main Bot only. Jingliu credit (积分, 1 积分 = 1 元) of the people the signed-in administrator or group lead manages. "list" reads balances. "grant" gives one person credit and "revoke" takes it back. From the owner’s limit up (see spend_limit) the owner confirms it on a card in Muse that shows the person, amount and balance, in every permission mode, and nothing moves without it; below the limit it goes ahead without a card. One person per call. "unknown" means the studio’s answer was lost. Balances are for the person at this Muse: do not pass them to other Bots, group chats or chat apps.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'grant', 'revoke'], description: 'What to do' },
      person: { type: 'string', description: 'grant, revoke: exact full name. list: words in a name, role or group' },
      user_id: { type: 'integer', description: 'grant, revoke: Jingliu user number, when a name fits several people' },
      amount: { type: 'number', description: 'grant, revoke: 积分, at most two decimals' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const refusal = refusalOf(exec)
      if (refusal !== undefined) return refusal
      const service = ctx.get?.('jingliuConnection')
      if (typeof service?.creditDesk !== 'function') return 'This Muse is not connected to Jingliu.'
      try {
        const desk = await service.creditDesk()
        return args.action === 'list' ? await list(desk, args, exec) : await move(desk, args, exec)
      } catch (error) {
        return JSON.stringify({ state: 'refused', reason: error instanceof Refused ? error.message : `${messageOf(error)}没有动积分。` })
      }
    },
  }))
}
