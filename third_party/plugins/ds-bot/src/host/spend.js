// Muse: when spending money needs the owner's own yes. A spend whose cost is below the owner's limit goes ahead
// without a card, in every permission mode; from the limit up it is asked on the card in the Bot's own chat,
// and that card is asked under "完全权限" too (`approval.requestMoney`). When the owner sets a window (off by
// default), what went ahead unasked within it counts toward the limit, so many small calls cannot add up to
// one big spend unseen. A cost the studio did not price counts as big. Where nobody is watching (another Bot's request, a chat app, a schedule, a
// group, a sub-task), a spend that would be asked is refused at once instead of waiting for a card nobody sees.
import { defineTool } from '@deepseek-ai/dsh-tools'
import { companyRefusal, ownerChatRefusal, whoAsked } from './company.js'
import { output } from './tools.js'
import { SPEND_LIMIT_MAX_YUAN, SPEND_WINDOW_MAX_MINUTES, spendLimits, yuanText } from '../shared/spend-limit.js'

export const SPEND_LIMIT_TOOL = 'spend_limit'
const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })

export function install(rt) {
  const { ctx } = rt
  const now = () => rt.spendNow?.() ?? Date.now()
  /** What went ahead without a question, by kind: `{ at, fen }`. */
  const unasked = { spend: [] }
  const approvalOf = () => ctx.get?.('approval')
  const changedLogin = nothing => ({ go: false, state: 'refused', reason: `登录已变更，${nothing}。请核对当前账号后重新发起。` })

  const limits = () => spendLimits(rt.state.prefs)
  const limitFen = (kind, current) => Math.round(current.limitYuan * 100)

  function counted(kind, windowMs) {
    const from = now() - windowMs
    unasked[kind] = unasked[kind].filter(entry => entry.at > from)
    return unasked[kind].reduce((sum, entry) => sum + entry.fen, 0)
  }

  /**
   * Put a question to the owner on the money card.
   * @returns `{ go: true }` for a yes, else `{ go: false, state, reason }` naming why nothing was done.
   */
  async function ask({ exec, tool, reason, nothing, why = '', fen }) {
    const away = ownerChatRefusal(rt, exec)
    if (away !== undefined) return { go: false, state: 'refused', reason: `${why}需要你本人确认，但${away}，没有人能确认，${nothing}。请在 Muse 里直接对这个 Bot 说。` }
    const approval = approvalOf()
    if (typeof approval?.requestMoney !== 'function') return { go: false, state: 'refused', reason: `这里不能弹出确认，${nothing}。` }
    const login = rt.moneyLoginSignal()
    const signal = exec.signal === undefined ? login : AbortSignal.any([login, exec.signal])
    let outcome
    // The card's sum, for the phone to show on its own line (approvals.js `amount`): fen, or null for an unpriced cost.
    const call = typeof exec.callId === 'string' && exec.callId !== '' && fen !== undefined ? exec.callId : undefined
    if (call !== undefined) rt.moneyCosts?.set(call, fen)
    try {
      outcome = await approval.requestMoney({ agent: exec.agent, callId: exec.callId, toolName: tool, reason, signal })
    } catch {
      return { go: false, state: 'refused', reason: `确认窗口暂时不可用，${nothing}。` }
    } finally {
      if (call !== undefined && login === rt.moneyLoginSignal()) rt.moneyCosts?.delete(call)
    }
    // The desktop can finish its decision just before the approval service returns it.
    if (login.aborted) return changedLogin(nothing)
    if (outcome === 'allowed-once' && !signal.aborted) return { go: true }
    return { go: false, state: 'not-confirmed', reason: outcome === 'unavailable' ? `没有能确认的窗口，${nothing}。` : `没有得到确认，${nothing}。` }
  }

  /**
   * Decide one spend.
   * @param args.kind `spend` (paid work).
   * @param args.fen the cost in fen, or undefined when it could not be worked out.
   * @param args.reason what the card shows when the spend is asked.
   * @param args.nothing the clause that says nothing was done, for a refusal.
   * @returns `{ go: true, asked }` or `{ go: false, state, reason }`.
   */
  async function confirm({ exec, kind, tool, reason, fen, nothing }) {
    const current = limits()
    const limit = limitFen(kind, current)
    const windowMs = current.windowMinutes * 60_000
    if (fen !== undefined && fen < limit && counted(kind, windowMs) + fen < limit) {
      if (windowMs > 0) unasked[kind].push({ at: now(), fen })
      return { go: true, asked: false }
    }
    const why = fen === undefined ? '这一笔的价格没有算出来，按大额处理，' : fen >= limit ? `这一笔 ${yuanText(fen / 100)} 达到了确认门槛 ${yuanText(limit / 100)}，` : `${current.windowMinutes} 分钟内已经不问就花了的钱加上这一笔，达到了确认门槛 ${yuanText(limit / 100)}，`
    const login = rt.moneyLoginSignal()
    const answer = await ask({ exec, tool, reason, nothing, why, fen: fen ?? null })
    if (login.aborted) return changedLogin(nothing)
    return answer.go ? { go: true, asked: true } : answer
  }

  /** Change the saved rule: `limitYuan` and `windowMinutes`; `null` returns one to its default. */
  async function setLimits(patch) {
    rt.state.prefs ??= {}
    const next = { ...rt.state.prefs.spend }
    for (const [key, max] of [['limitYuan', SPEND_LIMIT_MAX_YUAN], ['windowMinutes', SPEND_WINDOW_MAX_MINUTES]]) {
      if (patch?.[key] === undefined) continue
      if (patch[key] === null) delete next[key]
      else if (Number.isFinite(patch[key]) && patch[key] >= 0 && patch[key] <= max) next[key] = patch[key]
      else throw invalid(`${key} must be between 0 and ${max}`)
    }
    if (Object.keys(next).length === 0) delete rt.state.prefs.spend
    else rt.state.prefs.spend = next
    await rt.save()
    return spendLimits(rt.state.prefs)
  }
  /**
   * Say whether a spend of this cost would be asked on the money card now, without asking or counting anything.
   * @param args.fen the cost in fen, or undefined when it could not be worked out.
   * @returns `{ card, why }`: whether the owner would be asked, and why in one Chinese sentence.
   */
  function preview({ exec, kind, fen }) {
    const current = limits()
    const limit = limitFen(kind, current)
    const windowMs = current.windowMinutes * 60_000
    const threshold = yuanText(limit / 100)
    const reason = fen === undefined ? '价格没有算出来，按大额处理'
      : fen >= limit ? `这一笔 ${yuanText(fen / 100)} 达到了确认门槛 ${threshold}`
        : counted(kind, windowMs) + fen >= limit ? `${current.windowMinutes} 分钟内已经不问就花了的钱加上这一笔，达到了确认门槛 ${threshold}` : undefined
    if (reason === undefined) return { card: false, why: `低于确认门槛 ${threshold}，不问主人直接提交。` }
    const away = ownerChatRefusal(rt, exec)
    if (away !== undefined) return { card: true, why: `${reason}，要主人确认，但${away}，没有人能确认，会被拒绝。` }
    if (typeof approvalOf()?.requestMoney !== 'function') return { card: true, why: `${reason}，要主人确认，但这里不能弹出确认，会被拒绝。` }
    return { card: true, why: `${reason}，会在花钱卡上问主人。` }
  }

  rt.spend = { limits, confirm, ask, preview, setLimits }
  // The tools of other plugins that buy paid work reach the same rule through this service. `confirm` applies
  // the owner's limit; `ask` always puts the question on the money card, whatever the cost, for work the owner
  // confirms every time (a video batch), and is refused at once where nobody can answer; `preview` says beforehand
  // whether `confirm` would ask, for a price shown before anything is spent.
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('museSpend', Object.freeze({
      confirm: request => confirm({ ...request, kind: 'spend' }),
      ask: ({ exec, tool, reason, nothing }) => ask({ exec, tool, reason, nothing }),
      preview: ({ exec, fen }) => preview({ exec, kind: 'spend', fen }),
      whoAsked: exec => whoAsked(rt, exec),
    })), 'ds-bot: spending rule')
  }

  // Muse's own tools whose requests are asked under every permission mode.
  const allow = name => {
    if (typeof ctx.inject === 'function') ctx.inject(['approval'], scope => { scope.effect(() => scope.approval.allowMoneyAsks(name)) })
  }
  allow(SPEND_LIMIT_TOOL)
  rt.allowMoneyAsks = allow

  rt.companyTools.push(defineTool({
    name: SPEND_LIMIT_TOOL,
    description: 'Main Bot only. The owner\'s rule for when spending needs their own confirmation on a card in Muse: "get" reads it, "set" changes it. Spending below the limit goes ahead without a card, in every permission mode; from the limit up the owner is asked. `limit_yuan` is for paid work (the cost in yuan), `window_minutes` is how long what went ahead unasked still counts toward the limit (0, the default: each spend stands alone). Lowering a limit takes effect at once; raising one needs the owner\'s confirmation on a card.',
    parameters: {
      action: { type: 'string', required: true, enum: ['get', 'set'], description: 'What to do' },
      limit_yuan: { type: 'number', description: 'set: yuan, 0 to ask for every spend' },
      window_minutes: { type: 'number', description: `set: minutes, 0 to ${SPEND_WINDOW_MAX_MINUTES}` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const refusal = companyRefusal(rt, exec, 'the spending limit')
      if (refusal !== undefined) return refusal
      const view = current => JSON.stringify({ state: 'done', limit_yuan: current.limitYuan, window_minutes: current.windowMinutes })
      if (args.action === 'get') return view(limits())
      const before = limits()
      const patch = {}
      for (const [argument, key] of [['limit_yuan', 'limitYuan'], ['window_minutes', 'windowMinutes']]) {
        if (args[argument] !== undefined) patch[key] = args[argument]
      }
      if (Object.keys(patch).length === 0) return JSON.stringify({ state: 'refused', reason: 'Say which limit to set.' })
      const bad = Object.entries(patch).find(([key, value]) => !Number.isFinite(value) || value < 0 || value > (key === 'windowMinutes' ? SPEND_WINDOW_MAX_MINUTES : SPEND_LIMIT_MAX_YUAN))
      if (bad !== undefined) return JSON.stringify({ state: 'refused', reason: `${bad[0]} is out of range.` })
      // The limits the change would leave in force, to see what it loosens.
      const after = spendLimits({ spend: { ...rt.state.prefs?.spend, ...patch } })
      const looser = after.limitYuan > before.limitYuan || after.windowMinutes < before.windowMinutes
      if (looser) {
        const changes = [
          after.limitYuan !== before.limitYuan && `付费工作 ${yuanText(before.limitYuan)} → ${yuanText(after.limitYuan)}`,
          after.windowMinutes < before.windowMinutes && `累计窗口 ${before.windowMinutes} → ${after.windowMinutes} 分钟`,
        ].filter(Boolean)
        const lines = [`把花钱确认门槛放宽：${changes.join('，')}。`, '放宽之后，低于新门槛的花费不再问你。']
        const answer = await ask({ exec, tool: SPEND_LIMIT_TOOL, reason: lines.join('\n'), nothing: '没有改门槛' })
        if (!answer.go) return JSON.stringify({ state: answer.state, reason: answer.reason })
        if (exec.signal?.aborted) return JSON.stringify({ state: 'refused', reason: '已停止，没有改门槛。' })
      }
      return view(await setLimits(patch))
    },
  }))
}
