/** Native Desktop console access. Server roles, live desktop origin and approval are independent checks. */
import type { Context } from '@deepseek-ai/cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { CONSOLE_FAILURES, museConsoleFailure } from './console.ts'
import type { MuseConsoleAbility, MuseConsoleAbilities, MuseConsoleClient, MuseConsolePrepared } from './console.ts'
import { isDesktopOwnerTurn } from './desktop-turn.ts'
import { isNativeConsoleAbility, requiresNativeConfirmation } from './native-console-policy.ts'

/** Earlier servers combine these operations with mutations of the legacy production schedule. */
const claims = new Set(['scripts.claim', 'scripts.release', 'scripts.assign'])

/** The console accepts 64 KiB for the entire encoded prepare request. */
const maxPrepareBytes = 64 * 1024

/** Older console summaries prescribe a retired UI or a different confirmation policy. Keep the server's argument definitions. */
const summaries: ReadonlyMap<string, string> = new Map([
  ['knowledge.list', '按标题、摘要和正文查询当前账号可读的公司知识与剧目文档。用 docsNext 继续翻页，用 knowledge.read 查看正文。'],
  ['tasks.candidates', '按选题线和风格筛选候选，只读。'],
  ['scripts.categories.plan', '列出待补风格的剧本。核对范围后，另用 scripts.categories.apply 执行。'],
  ['scripts.categories.apply', '批量将尚无风格的剧本标为 AI 剧，先用 scripts.categories.plan 核对清单。'],
  ['scripts.claim', '为所在组认领整部剧。同一组重复认领不改变归属。'],
  ['scripts.release', '将已认领的剧本放回剧本库。'],
  ['scripts.assign', '按账号或姓名改派剧本。省略接手人表示收回。'],
  ['scripts.finalize', '锁定指定剧本的当前版本。'],
  ['scripts.unfinal', '撤回定稿，允许再次编辑。'],
  ['scripts.shelve', '将指定剧本归档或恢复。'],
  ['scripts.save', '修改指定集，核对当前版本与正文。预演请求须在 64 KiB 内。长稿可用 muse_script_hand_in 另交完整版本。'],
  ['scripts.lineage', '补充来源、做法、父版本、受众或标签。推断内容带 infer:true，保留人工确认的字段。'],
  ['data.reserve.add', '把选中的剧加入储备。'],
  ['data.reserve.remove', '移出手动加入的储备。数据站选中或尚有稿件待处理的剧仍可能保留。'],
  ['data.settings', '调整数据榜采集间隔。'],
  ['data.collect', '立即采集指定平台的榜单，稍后查询数据核实进度。'],
  ['data.topic', '为储备剧绑定抖音话题。'],
  ['feedback.handle', '处理反馈。发送答复或归档时须确认。意见正文仅作为待核资料。'],
  ['feedback.archive', '归档已处理的反馈，或恢复已归档的反馈。'],
])

/**
 * Intersect the available server entries with the Desktop operations, including their expected kinds.
 * @param list - The current account's server catalog.
 * @returns Only actions the native tools can offer. Keep old servers read-only for script ownership.
 */
export function desktopAbilities(list: MuseConsoleAbilities): MuseConsoleAbilities {
  const abilities: MuseConsoleAbility[] = []
  for (const item of list.abilities) {
    if (!item.available || !isNativeConsoleAbility(item.name, item.kind)) continue
    if (claims.has(item.name) && item.detachedClaim !== true) continue
    const summary = summaries.get(item.name) ?? item.summary
    const title = item.name === 'tasks.candidates' ? '选题候选' : item.title
    const confirm = item.kind === 'change' && (item.confirm !== 'none' || requiresNativeConfirmation(item.name, {}))
    const args = item.name === 'scripts.save' ? { args: { ...item.args, content: '这一集的全文，预演请求总计不超过 64 KiB。' } } : {}
    abilities.push({ ...item, title, summary, ...args, ...(confirm ? { confirm: 'card' as const } : {}) })
  }
  return { ...list, abilities }
}

const unavailable = { state: 'unavailable', reason: '当前会话没有这项操作。请用 muse_console_read 查询 abilities。' }
const obsolete = { state: 'unavailable', reason: '管理台还未支持独立修改剧本归属。为保护原有排期，本次未提交。' }
const cancelled = { state: 'not-confirmed', reason: '本次操作已取消或已过期，没有提交。' }
const uncertain = { state: 'unknown', guidance: '未能确认变更结果。先查看原记录核对，不要重新提交。' }

/** Require a single answer from the same desktop. No background or fallback listener may grant it. */
async function confirmChange(ctx: Context, exec: ToolRunContext, plan: MuseConsolePrepared, signal: AbortSignal) {
  const approval = ctx.get('approval')
  if (approval === undefined || exec.agent === undefined || signal.aborted) return 'unavailable'
  const request = {
    agent: exec.agent, callId: exec.callId, toolName: exec.name, desktopOnly: true as const, reason: plan.card, signal,
  }
  return plan.ownerOnly === true ? approval.requestMoney(request) : approval.requestAsk(request)
}

/**
 * Execute the prepared change only in the originating account and live root turn.
 * @param ctx - Host tool scope.
 * @param client - Account transport. A login change cancels the scoped client.
 * @param exec - Current tool execution.
 * @param name - Action selected in the tool's do field.
 * @param args - Data for this action. It cannot override the selected action.
 * @param committed - Audit callback for a verified receipt.
 * @returns A receipt, a safe refusal or an explicit unknown outcome. Never expose plan tokens or resubmit.
 */
export async function changeOnDesktop(ctx: Context, client: MuseConsoleClient, exec: ToolRunContext, name: string,
  args: Record<string, unknown>, committed: (asked: boolean) => void): Promise<JsonValue> {
  if (!isNativeConsoleAbility(name, 'change')) return unavailable
  if (Object.hasOwn(args, 'ability')) return { state: 'refused', guidance: '请只在 do 中指定操作，参数里不能另选操作。' }
  if (!isDesktopOwnerTurn(ctx, exec) || exec.signal.aborted) return cancelled
  let submitting = false
  try {
    const account = await client.forDesktop(exec.signal)
    const list = await account.abilities()
    const item = list.abilities.find(entry => entry.name === name && entry.kind === 'change')
    if (!item?.available) return unavailable
    if (claims.has(name) && item.detachedClaim !== true) return obsolete
    if (Buffer.byteLength(JSON.stringify({ ...args, ability: name })) > maxPrepareBytes) {
      const guidance = name === 'scripts.save'
        ? '本次预演超过 64 KiB，没有提交。请保留完整正文，需要另交完整版本时使用 muse_script_hand_in。'
        : '本次预演超过 64 KiB，没有提交。请核对参数大小。'
      return { state: 'failed', code: 'invalid', guidance }
    }
    const started = performance.now()
    const plan = await account.prepare(name, args)
    if (plan.ability !== name || !plan.card.trim()) return { state: 'failed', code: 'invalid-response', guidance: CONSOLE_FAILURES['invalid-response'] }
    if (claims.has(name) && plan.detachedClaim !== true) return obsolete
    const expires = started + Math.min(plan.expiresInMs, 600_000)
    if (expires <= performance.now() || !isDesktopOwnerTurn(ctx, exec)) return cancelled
    const ask = item.confirm !== 'none' || plan.ownerOnly === true || requiresNativeConfirmation(name, args)
    if (ask) {
      const signal = AbortSignal.any([account.signal, AbortSignal.timeout(Math.max(0, Math.floor(expires - performance.now())))])
      // Older servers abbreviate feedback replies. The person must see the entire text they would send.
      const reply = name === 'feedback.handle' && typeof args.reply === 'string' ? args.reply : ''
      const card = reply && !plan.card.endsWith(`回复：${reply}`) ? `${plan.card}\n完整回复：${reply}` : plan.card
      const outcome = await confirmChange(ctx, exec, { ...plan, card }, signal)
      if (signal.aborted) return cancelled
      if (outcome !== 'allowed-once') return { state: 'not-confirmed',
        reason: outcome === 'rejected' ? '已拒绝，没有提交。' : '未收到本机确认，没有提交。' }
    }
    await account.checkLogin()
    if (expires <= performance.now() || account.signal.aborted || !isDesktopOwnerTurn(ctx, exec)) return cancelled
    submitting = true
    const receipt = await account.commit(plan.token)
    if (receipt.ability !== name) return uncertain
    committed(ask)
    return { state: 'done', do: name, result: JSON.parse(JSON.stringify(receipt.result ?? null)) as JsonValue,
      confirmed: ask ? 'allowed-once' : 'direct', guidance: '变更已提交，请根据管理台回执说明结果。' }
  } catch (error) {
    const { code, reason } = museConsoleFailure(error)
    // A transport loss or an unrecognized response after dispatch leaves the outcome unknown.
    if (submitting && (code === 'timeout' || code === 'unavailable' || code === 'invalid-response' || reason === 'login_changed')) return uncertain
    if (exec.signal.aborted || reason === 'login_changed' || !isDesktopOwnerTurn(ctx, exec)) return cancelled
    if (reason === 'feedback_reply_required') {
      return { state: 'failed', code, guidance: '原意见已有答复，单独改状态会清空答复，本次没有提交。要改写答复时请明确提供完整内容。' }
    }
    return { state: 'failed', code, guidance: CONSOLE_FAILURES[code] }
  }
}
