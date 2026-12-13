// Muse: the person's money in the account gateway's ledger (muse-account `museAccount.credit*`).
//
// Labels: every paid call (chat, generation) carries report labels naming the Bot it was made for; muse-account asks
// `museCallLabels` which Bot a Session belongs to. A label only says where money went: the payer is always the signed-in
// account, and a label never allows or refuses anything.
//
// The `muse_quota` tool (a Main Bot's own chat only, rt.companyTools) reads the person's money, spending summaries,
// wallets within reach and transfers, and moves money within the person's reach. Moving needs a turn the owner typed in
// Muse in that chat, which no chat app shares; whether to ask on the money card first is the Bot's own choice
// (`ask_owner`). Each transfer is sent once under a request id made from its Session and call, so a repeated call gives
// the money once, and a lost answer is read back once and never sent again here.
//
// Usage notes: before a step of a Bot's own chat, when the person's used share has moved past another of
// `quotaNoticePercents` since the last note in that chat (or fell back after money was added), one context message
// states the facts: that the money is the whole account's, how much is used and left, and what it went on by kind of
// paid call. It is a logged user message like the clock (time-context.js), so the model sees nothing the Session log
// does not hold. The money is read at most every `quotaReadMs` in the background; a step never waits for it.
import { createHash } from 'node:crypto'
import { createUserMessage, HarnessError } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { companyRefusal, ownTeamAsked, whoAsked } from './company.js'
import { output } from './tools.js'
import { yuanText } from '../shared/spend-limit.js'

export const QUOTA_TOOL = 'muse_quota'
export const QUOTA_SOURCE = 'muse-quota'
export const QUOTA_NOTICE_PERCENTS = [50, 80, 95, 100]
export const QUOTA_READ_MS = 60_000
const WALLET = /^(?:company|[dgp]:[A-Za-z0-9_.:@-]{1,80})$/u
const AMOUNT_MAX_YUAN = 1_000_000
const SUMMARY_BY = ['kind', 'model', 'bot', 'day', 'account']
const SUMMARY_ROWS_MAX = 60
const HISTORY_SCAN_MAX = 2_000
const KIND_NAMES = { chat: '聊天', image: '出图', video: '出视频', upscale: '转高清', erase: '擦字幕', asr: '转写', search: '联网搜索', embedding: '知识库向量' }

const yuanOf = fen => yuanText(Math.max(0, fen) / 100)
const json = value => JSON.stringify(value)
const changedAccount = Object.freeze({ state: 'refused', reason: 'The signed-in Muse account changed. Check the current account before trying again.' })

// The Bot a Session speaks for: its own chat or a group Session (and their earlier segments), or a background task.
function botOfSession(rt, sessionId) {
  if (typeof sessionId !== 'string' || rt.state === undefined) return undefined
  const botId = rt.selfOf(sessionId) ?? rt.taskOwners?.get(sessionId)?.botId
  const bot = botId === undefined ? undefined : rt.botOf(botId)
  return bot === undefined ? undefined : { id: String(bot.id), name: String(bot.name ?? '') }
}

/**
 * How much of the person's money is used, as the highest notice percent reached: 0 below the first, 100 when nothing
 * was ever received.
 */
export function quotaLevel(me, percents = QUOTA_NOTICE_PERCENTS) {
  if (!(me.total_fen > 0)) return 100
  const used = (me.used_fen / me.total_fen) * 100
  return percents.reduce((level, percent) => (used >= percent ? Math.max(level, percent) : level), 0)
}

/**
 * The one-line facts a Bot sees, in Chinese: that the money is the whole account's and not its own task's, the used
 * share, what is left, the total, what it went on by kind of paid call, and the lead who adds money.
 */
export function quotaLine(me) {
  const lead = me.lead_name ? `；组长 ${me.lead_name}` : ''
  if (!(me.total_fen > 0)) return `账户额度：还没有分到额度${lead}`
  const used = Math.min(100, Math.floor((me.used_fen / me.total_fen) * 100))
  const spent = (me.by_kind ?? []).filter(row => row.fen >= 1).sort((a, b) => b.fen - a.fen)
    .map(row => `${KIND_NAMES[row.kind] ?? row.kind} ${yuanOf(row.fen)}`).join('、')
  return `账户额度（所有 Bot 合用，不是你这个任务的花费）：已用 ${used}%，剩 ${yuanOf(me.left_fen)}（共 ${yuanOf(me.total_fen)}）`
    + `${spent === '' ? '' : `；累计花在${spent}`}${lead}`
}

/** Whole fen from a yuan amount with at most two decimals, or undefined. */
function fenOf(yuan) {
  if (typeof yuan !== 'number' || !Number.isFinite(yuan) || yuan <= 0 || yuan > AMOUNT_MAX_YUAN) return undefined
  const fen = Math.round(yuan * 100)
  return Math.abs(fen - yuan * 100) < 1e-6 ? fen : undefined
}

const FAILURES = {
  'sign-in-required': 'The Muse sign-in on this computer is missing or expired. Ask the person to sign in under Settings → Account.',
  forbidden: 'The gateway refused: that money is outside what the signed-in person may read or move.',
  'not-enough': 'The wallet the money would come from does not hold that much. Nothing moved.',
  conflict: 'This request id was already used for a different transfer. Nothing moved.',
  invalid: 'The gateway did not accept the request as given. Nothing moved.',
  'rate-limited': 'Too many money requests just now. Try again in a minute.',
  'not-configured': 'The money ledger is not set up on this gateway yet.',
  'invalid-response': 'The gateway gave an answer this Muse does not understand. Muse may need an update.',
  unavailable: 'The money ledger cannot be reached from this Muse right now.',
}
const failure = error => json({ state: 'failed', code: String(error?.code ?? 'unavailable'),
  ...(typeof error?.reason === 'string' ? { reason: error.reason } : {}),
  guidance: FAILURES[error?.code] ?? FAILURES.unavailable })

export function install(rt) {
  const { ctx, config = {} } = rt
  const percents = config.quotaNoticePercents ?? QUOTA_NOTICE_PERCENTS
  if (!Array.isArray(percents) || percents.length > 10 || !percents.every(value => Number.isInteger(value) && value > 0 && value <= 100)) {
    throw new Error('ds-bot: quotaNoticePercents must be a list of at most 10 whole percents from 1 to 100')
  }
  const readMs = config.quotaReadMs ?? QUOTA_READ_MS
  if (!Number.isSafeInteger(readMs) || readMs < 5_000) throw new Error('ds-bot: quotaReadMs must be a whole number of milliseconds, at least 5000')

  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('museCallLabels', Object.freeze({
      bot: sessionId => botOfSession(rt, sessionId),
    })), 'ds-bot: money ledger labels')
  }

  const account = () => {
    const service = ctx.get?.('museAccount')
    return typeof service?.credit === 'function' && typeof service?.creditTransfer === 'function' ? service : undefined
  }

  // A step can use the last balance only while the login that read it still applies.
  let login = new AbortController()
  rt.moneyLoginSignal = () => login.signal
  let latest
  let readAt = 0
  let revision = 0
  let reading
  let disposed = false
  const background = new Set()
  async function readCredit(service, signIn) {
    const read = ++revision
    try {
      const me = await service.credit()
      if (signIn.aborted) return undefined
      if (read === revision) latest = me
      return me
    } catch (error) {
      if (read === revision && error?.code === 'muse-credit/sign-in-required') latest = undefined
      throw error
    } finally {
      if (!signIn.aborted && read === revision) readAt = Date.now()
    }
  }
  const refresh = () => {
    if (reading !== undefined || disposed) return
    const service = account()
    if (service === undefined) return
    const request = readCredit(service, login.signal)
    reading = request
    background.add(request)
    const settled = () => {
      background.delete(request)
      if (reading === request) reading = undefined
    }
    void request.then(settled, settled)
  }
  ctx.on('muse-account/session-changed', () => {
    const previous = login
    login = new AbortController()
    latest = undefined
    readAt = 0
    reading = undefined
    rt.cancelMoneyApprovals()
    previous.abort()
  })
  const current = () => {
    if (Date.now() - readAt >= readMs) refresh()
    return latest
  }
  rt.quota = { current, refresh, line: quotaLine }
  ctx.effect(() => async () => {
    disposed = true
    latest = undefined
    login.abort()
    await Promise.allSettled(background)
  }, 'ds-bot: money reads')

  // The level each chat last saw, read back from its log once per process.
  const seen = new Map()
  const lastLevel = async (sessionId, signal) => {
    if (seen.has(sessionId)) return seen.get(sessionId)
    let level
    let scanned = 0
    for await (const event of rt.eventsBackwards(sessionId, signal, Infinity)) {
      if (event.type === 'user/message' && event.data?.source?.kind === QUOTA_SOURCE && Number.isInteger(event.data.source.level)) {
        level = event.data.source.level
        break
      }
      if (++scanned >= HISTORY_SCAN_MAX) break
    }
    seen.set(sessionId, level)
    return level
  }

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    await rt.load()
    const sessionId = agent.id
    // A Bot's own chat only: a group or a chat a chat app shares never hears the person's money.
    if (rt.chatOwners?.get(sessionId) === undefined || rt.groupOwners?.has(sessionId)
      || rt.imSharesChat?.(sessionId) === true || rt.imOriginOf?.(sessionId) !== undefined) return decision
    const signIn = login.signal
    const me = current()
    if (me === undefined || me.mode === 'off' || signal.aborted) return decision
    const level = quotaLevel(me, percents)
    const before = await lastLevel(sessionId, signal)
    if (signIn.aborted || signal.aborted || level === before || (before === undefined && level === 0)) return decision
    seen.set(sessionId, level)
    const text = quotaLine(me)
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: QUOTA_SOURCE, form: 'snapshot', level, sections: [{ name: QUOTA_SOURCE, text }] },
      })],
    }
  })
  rt.onBotDelete?.((botId) => { seen.delete(rt.chatOf?.(botId)) })

  // Muse's own requests are asked under every permission mode.
  rt.allowMoneyAsks?.(QUOTA_TOOL)

  rt.companyTools.push(defineTool({
    name: QUOTA_TOOL,
    description: 'Main Bot only. The signed-in person\'s money (额度) in the Muse account ledger, which pays every paid call: chat, images, video, upscale, subtitle erase, transcription and web search. Amounts are yuan. '
      + 'They are the whole account\'s figures, shared by every Bot, not what your own task or one project has spent: one paid call\'s cost is in that tool\'s own result (audio_transcribe reports it as `cost.yuan`), and "summary" by bot splits spending per Bot. '
      + '"me": total, used (with what running calls hold), left, the group lead who adds money, spending by kind, the last 7 days and how many days the rest lasts at that pace. '
      + '"summary": spending totals grouped by kind, model, bot, day or account, for `who`: me (default), an account id, group:<lead account>, dept:<department id> or all; the gateway answers only within the person\'s reach (a lead sees their group, a department head the department, administrators everyone). '
      + '"wallets": the wallets the person may move money between, with ids (company, d:<department>, g:<lead>, p:<account>), names and what each has left. '
      + '"transfers": the newest transfers into or out of one wallet. '
      + '"transfer": move `yuan` from one wallet to another within the person\'s reach; it is booked as done through Muse and named in the person\'s records. Only for a message the owner typed in this chat. With `ask_owner` the owner confirms it on a money card first. State "unknown" means the answer was lost: check "transfers" of the from wallet before anything else and never send it again unchecked. '
      + 'In a turn another of the person\'s Bots started, only "me" and the person\'s own "summary" are read. '
      + 'Money data is for the person at this Muse: do not pass it to other Bots, group chats or chat apps.',
    parameters: {
      action: { type: 'string', required: true, enum: ['me', 'summary', 'wallets', 'transfers', 'transfer'], description: 'What to do' },
      by: { type: 'string', enum: SUMMARY_BY, description: 'summary: how to group; kind by default' },
      who: { type: 'string', description: 'summary: me (default), an account id, group:<lead>, dept:<id> or all' },
      days: { type: 'integer', description: 'summary: the last 1 to 400 days; 31 by default' },
      wallet: { type: 'string', description: 'transfers: wallet id; the person\'s own by default' },
      from: { type: 'string', description: 'transfer: wallet id the money comes from' },
      to: { type: 'string', description: 'transfer: wallet id the money goes to' },
      yuan: { type: 'number', description: 'transfer: amount in yuan, at most two decimals' },
      reason: { type: 'string', description: 'transfer: why, shown in the records (at most 200 characters)' },
      ask_owner: { type: 'boolean', description: 'transfer: put it on the owner\'s money card first and move only after a yes' },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const service = account()
      if (service === undefined) return failure({ code: 'not-configured' })
      const who = whoAsked(rt, exec)
      const signIn = login.signal
      const signal = exec.signal === undefined ? signIn : AbortSignal.any([signIn, exec.signal])
      if (args.action !== 'transfer') {
        const mine = who === 'owner' || who === 'own-schedule' || who === 'account'
        // A Bot reporting back during a scheduled round starts a turn of its own, which reads the person's own figures.
        const ownFigures = args.action === 'me' || (args.action === 'summary' && [undefined, '', 'me'].includes(args.who))
        if (!mine && !(ownFigures && ownTeamAsked(rt, exec))) {
          return json({ state: 'refused', reason: 'Money is read for the person\'s own turns and schedules in this chat; a turn another of their Bots started reads only "me" and their own "summary". A chat app, a group or another person reads none.' })
        }
        try {
          const result = await read(service, args, signal, signIn)
          return json(signIn.aborted ? changedAccount : result)
        } catch (error) { return signIn.aborted ? json(changedAccount) : failure(error) }
      }
      const refusal = companyRefusal(rt, exec, 'money')
      if (refusal !== undefined || who !== 'owner') {
        return json({ state: 'refused', reason: refusal ?? 'Money moves only for a message the owner typed in this chat in Muse.' })
      }
      return await move(service, args, exec, signal, signIn)
    },
  }))

  async function read(service, args, signal, signIn) {
    if (args.action === 'me') {
      const me = await readCredit(service, signIn)
      if (me === undefined) return changedAccount
      return { state: 'done', line: quotaLine(me), mode: me.mode, total_yuan: me.total_fen / 100, used_yuan: me.used_fen / 100,
        left_yuan: me.left_fen / 100, lead_name: me.lead_name, group_wallet: me.group, dept_wallet: me.dept, dept_name: me.dept_name,
        by_kind: me.by_kind.map(row => ({ kind: row.kind, calls: row.calls, yuan: row.fen / 100 })),
        week_yuan: me.week_fen / 100, days_left: me.days_left }
    }
    if (args.action === 'summary') {
      const by = SUMMARY_BY.includes(args.by) ? args.by : 'kind'
      const days = Number.isInteger(args.days) && args.days >= 1 && args.days <= 400 ? args.days : 31
      const to = Date.now() + 1
      const answer = await service.creditSummary({ by, who: typeof args.who === 'string' && args.who !== '' ? args.who : 'me', from: to - days * 86_400_000, to }, signal)
      const rows = answer.rows.slice(0, SUMMARY_ROWS_MAX).map(row => ({ key: row.key, ...(row.name ? { name: row.name } : {}), calls: row.calls,
        yuan: row.fen / 100, ...(row.estimated ? { estimated: true } : {}) }))
      return { state: 'done', by, days, rows, ...(answer.rows.length > rows.length ? { more_rows: answer.rows.length - rows.length } : {}) }
    }
    if (args.action === 'wallets') {
      const answer = await service.creditWallets(signal)
      return { state: 'done', mode: answer.mode, wallets: answer.items.map(item => ({ id: item.id, ...(item.name ? { name: item.name } : {}),
        left_yuan: item.left_fen === null ? null : item.left_fen / 100, spent_yuan: item.spent_fen / 100, received_yuan: item.received_fen / 100 })) }
    }
    if (args.action === 'transfers') {
      if (args.wallet !== undefined && !WALLET.test(String(args.wallet))) return { state: 'refused', reason: 'wallet is company, d:<id>, g:<lead> or p:<account>.' }
      const answer = await service.creditTransfers(args.wallet, signal)
      return { state: 'done', wallet: answer.wallet, transfers: answer.items.map(item => ({ from: item.from, to: item.to, yuan: item.fen / 100,
        by: item.actor, via: item.via, reason: item.reason, at: new Date(item.at).toISOString(), request_id: item.request_key.split(':').at(-1) })) }
    }
    return { state: 'refused', reason: 'Unknown action.' }
  }

  async function move(service, args, exec, signal, signIn) {
    const from = String(args.from ?? '')
    const to = String(args.to ?? '')
    const fen = fenOf(args.yuan)
    if (!WALLET.test(from) || !WALLET.test(to)) return json({ state: 'refused', reason: 'from and to are wallet ids: company, d:<id>, g:<lead> or p:<account>. Read them with action wallets.' })
    if (from === to) return json({ state: 'refused', reason: 'from and to are the same wallet.' })
    if (fen === undefined) return json({ state: 'refused', reason: `yuan is a positive amount up to ${AMOUNT_MAX_YUAN} with at most two decimals.` })
    const reason = typeof args.reason === 'string' && args.reason.trim() !== '' ? args.reason.trim().slice(0, 200) : undefined
    // One request id per call: the same call sent again gives the money once; another call is another transfer.
    const requestId = `mq-${createHash('sha256').update(`${exec.agent?.id ?? ''}\n${exec.callId ?? ''}`).digest('hex').slice(0, 40)}`
    let expectedLogin
    try { expectedLogin = await service.loginIdentity() }
    catch (error) {
      if (signIn.aborted) return json(changedAccount)
      return failure({ code: error?.code === 'invalid-credentials' ? 'sign-in-required' : 'unavailable' })
    }
    if (args.ask_owner === true && !signal.aborted) {
      const card = [`把 ${yuanOf(fen)} 从 ${from} 转到 ${to}`, reason ? `原因：${reason}` : undefined].filter(Boolean).join('\n')
      const answer = await rt.spend?.ask?.({ exec, tool: QUOTA_TOOL, reason: card, nothing: '没有转钱' })
      if (answer?.go !== true) return json({ state: answer?.state ?? 'refused', reason: answer?.reason ?? '这里不能弹出确认，没有转钱。' })
    }
    if (signIn.aborted) return json(changedAccount)
    if (signal.aborted) return json({ state: 'refused', reason: '已停止，没有转钱。' })
    const details = { request_id: requestId, yuan: fen / 100, from, to }
    let receipt
    try {
      const done = await service.creditTransfer({ requestId, expectedLogin, from, to, fen, ...(reason === undefined ? {} : { reason }) }, signal)
      receipt = { state: 'done', ...details, repeated: done.repeated,
        ...(done.from ? { from_left_yuan: done.from.left_fen === null ? null : done.from.left_fen / 100 } : {}),
        ...(done.to ? { to_left_yuan: done.to.left_fen === null ? null : done.to.left_fen / 100 } : {}) }
    } catch (error) {
      if (error?.code !== 'uncertain') return signIn.aborted || error?.code === 'login-changed' ? json(changedAccount) : failure(error)
      receipt = await recoverTransfer(service, signal, details, expectedLogin)
    }
    // A normal return would become a bare ABORTED result and hide the receipt.
    if (exec.signal?.aborted) {
      const message = receipt.state === 'done' ? 'The transfer was booked before the turn stopped.'
        : 'The turn stopped after sending the transfer. Its outcome is still unknown.'
      throw new HarnessError(`${message} ${json(receipt)}`, 'MUSE_CREDIT_TRANSFER_STOPPED')
    }
    return json(receipt)
  }

  async function recoverTransfer(service, signal, details, expectedLogin) {
    const { from, request_id: requestId } = details
    let answer
    if (!signal.aborted) {
      try { answer = await service.creditTransfers(from, signal, expectedLogin) }
      catch (_error) { /* A failed receipt read leaves booking unknown. */ }
    }
    if (!signal.aborted && answer?.items.some(item => item.request_key.endsWith(`:${requestId}`))) {
      return { state: 'done', ...details, note: 'The answer was lost, and the transfers show it was booked.' }
    }
    return { state: 'unknown', ...details,
      guidance: `The gateway may have booked it. Do not send it again. Check "transfers" of ${from} in the original account for request_id ${requestId}. If there is no matching entry, tell the owner the outcome is still unknown.` }
  }
}
