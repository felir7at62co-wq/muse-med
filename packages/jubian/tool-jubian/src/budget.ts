/** Live project budgets shared by model tools, project bibles and the Settings page. */
import type { Context } from '@deepseek-ai/cordis'
import { readProjectBudget, updateProjectBudget, JubianError } from '@deepseek-ai/dsh-jubian'
import type { BudgetApproval, JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { readEpisodes } from '@deepseek-ai/dsh-jubian-api'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { ProjectBudget } from '@deepseek-ai/dsh-jubian/types'
import type { Message } from '@deepseek-ai/dsh-llm'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Shared runtime project-budget reader and user-facing Settings writer. */
    jubianBudget: JubianBudgets
  }
}

/**
 * Parse an exact CNY amount without floating-point decimal rounding.
 * @param value - Yuan text with at most two decimal places.
 * @returns Nonnegative safe integer cents.
 */
export function budgetCents(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim())
  if (!match) throw new JubianError('INVALID_ARGUMENT', 'limit_cny must be a nonnegative amount with at most two decimal places')
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
  if (!Number.isSafeInteger(cents)) throw new JubianError('INVALID_ARGUMENT', 'limit_cny is too large')
  return cents
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function content(message: Message): string {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

function answerAmount(value: string): number | undefined {
  const match = /^(?:同意|批准|调整为|提高到|授权|approve\s*)?\s*[¥￥]?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|CNY|yuan)?\s*(?:[（(](?:推荐|Recommended)[）)])?$/i
    .exec(value.trim())
  return match?.[1] === undefined ? undefined : budgetCents(match[1])
}

function ambiguousBudget(text: string): boolean {
  return /不是|没(?:有)?(?:说|授权|批准|同意)|不(?:要|同意|允许|批准|提高|改|调|变)|别|拒绝|取消|撤回|禁止|维持|保持/i.test(text)
    || /do not|don't|not\s|unchanged|cancel|revoke|pause|美元|美金|欧元|日元|港币|英镑|澳元|韩元|dollars?|pounds?|\$/i.test(text)
    || /USD|EUR|JPY|HKD|GBP|AUD|CAD|NZD|KRW|CHF|SGD|USDT|BTC|ETH|tokens?/i.test(text)
    || /假如|假设|如果|例子|举例|示例|比如|例如|演示|听说|他说|她说|有人说|引用|原话|["“「]|example|hypothetic|suppose|\bif\b|quote/i.test(text)
    || /每包|每次|单次|单包|per\s+(?:task|call|package)/i.test(text)
}

/** Attribute an amount to its own budget clause, not later production instructions. */
function episodeBudgetAmount(text: string, start: number, end: number): boolean {
  const boundary = /[。！？!?；;，,\n]|\.(?=\s|$)/gu
  const prefix = text.slice(0, start), suffix = text.slice(end)
  const prior = [...prefix.matchAll(boundary)].at(-1), next = suffix.search(boundary)
  const before = prefix.slice(prior === undefined ? 0 : prior.index + prior[0].length)
  const after = next < 0 ? suffix : suffix.slice(0, next)
  const project = [...before.matchAll(/项目|工程|整剧|全剧|\bproject(?=\s|[#：:=]|\d)|\bseries\b/giu)].at(-1)?.index ?? -1
  const episode = [...before.matchAll(
    /每(?:一)?集|[本这][集批]|单集|下一集|第\s*(?:\d+|[零〇一二三四五六七八九十百千两]+)\s*集|\b(?:per|each|this|single)\s+episode\b|\bep(?:isode)?[ ._-]*\d+\b/giu,
  )].at(-1)?.index ?? -1
  const rate = /^\s*(?:(?:是|为|就是|is)\s*)?(?:元|CNY|yuan)?\s*(?:[\/／]\s*(?:集|episode\b)|每(?:一)?集|一集|per\s+episode\b)/iu
  const allocation = /^\s*(?:元|CNY|yuan)?\s*(?:用于|给|供|for)\s*(?:第?\s*(?:\d+|[零〇一二三四五六七八九十百千两]+)\s*集|episode\s*\d+\b)/iu.exec(after)
  const range = allocation !== null && /^\s*(?:[-–—~至到]|through|to)\s*(?:第|episode\s*)?\s*\d+/iu.test(after.slice(allocation[0].length))
  return episode > project || rate.test(after) || allocation !== null && !range
}

const budgetSubject = /(?:总预算|预算上限|预算|总额度|额度|(?:total\s+)?budget|ceiling|limit)\s*/

function approvedAmounts(text: string, projectTotal: boolean): number[] {
  const action = /(?:(?:调整|提高|增加|设置|设|改|定|批准|授权)(?:到|为|成)?|为|是|就是|set\s+(?:to|at)|raise\s+to|is|[=:：])?\s*/
  const amount = /[¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.万亿千百])/
  const pattern = new RegExp(budgetSubject.source + action.source + amount.source, 'gi')
  return [...text.matchAll(pattern)]
    .filter(match => !projectTotal || !episodeBudgetAmount(text, match.index, match.index + match[0].length))
    .map(match => budgetCents(match.slice(1).join('')))
}

// Tie a separate allowance to the source jobs shown to the operator. An HD-only
// approval must never change the production ceiling, even for the same amount.
function matchesBudgetScope(text: string, sourceIds?: readonly number[]): boolean {
  if (!/(?:高清|upscal(?:e|ing)|\bHD\b)/iu.test(text)) return sourceIds === undefined
  if (!sourceIds?.length) return false
  const [scope, duplicate] = text.matchAll(/(?:来源任务|原任务|source[_ ](?:task[_ ]?)?ids?)\s*[:：=]?\s*\[([\d,，、\s]+)\]/giu)
  if (!scope || duplicate) return false
  const ids = String(scope[1]).trim().split(/[\s,，、]+/u).map(Number)
  return ids.length === sourceIds.length && new Set(sourceIds).size === sourceIds.length
    && new Set(ids).size === ids.length && sourceIds.every(id => ids.includes(id))
}

/**
 * Identify a current human turn that can receive an upscale proposal.
 * @param messages - Current Session messages, excluding tool replies as authority.
 * @param scriptId - Project already bound to the Session.
 * @param cents - Proposed ceiling, which must respect any explicit ceiling in the human message.
 * @returns The human message ID; the native answer still supplies the exact permission.
 */
export function upscaleBudgetReviewInstruction(messages: readonly Message[], scriptId: number, cents: number): string | undefined {
  const latest = messages.findLast(message => message.role === 'user' && message.source.kind === 'user'
    && !('principal' in message.source))
  if (!latest) return
  const text = content(latest).normalize('NFKC')
  if (!/高清|\bupscal\w*\b/iu.test(text) || ambiguousBudget(text)
    || /暂停|先停|暂缓|等等|只(?:询|看|问|查)|仅(?:询|看|问|查)|\?|\b(?:stop|hold|wait|quote only)\b/iu.test(text)) return
  if ([...text.matchAll(/(?:项目|script[_ ]?id|project)\s*[#：:=]?\s*(\d+)/giu)].some(match => Number(match[1]) !== scriptId)) return
  const limits = [...approvedAmounts(text, false), ...[...text.matchAll(
    /(?:最多|最高|不超过|\bat most\b)\s*(\d+(?:\.\d{1,2})?)\s*(?:元|CNY|yuan)/giu,
  )].flatMap(([, amount]) => amount === undefined ? [] : [budgetCents(amount)])]
  if (limits.some(limit => cents > limit)) return
  return latest.id
}

/**
 * Find exact user budget approval in the current maintained conversation messages.
 * Assistant prose and self-reported authorization never count; a later budget answer supersedes earlier amounts.
 * Episode amounts do not authorize a project ceiling; an exact-source upscale allowance is separate.
 * @param messages - Current Session message projection, including genuine ask_user_question results.
 * @param sessionId - Session identity included in saved evidence references.
 * @param scriptId - Exact project whose total ceiling changes.
 * @param cents - Amount to match against actual human text or a matching budget-question answer.
 * @param sessionProject - True only when the real Session cwd is exactly this bound project root.
 * @param sourceIds - Exact source jobs for a separately approved upscale allowance.
 * @returns Recorded user evidence matching the exact scope and amount.
 */
export function budgetApproval(messages: readonly Message[], sessionId: string, scriptId: number, cents: number,
  sessionProject = false, sourceIds?: readonly number[]): BudgetApproval {
  const questionId = sourceIds ? `jubian-upscale-budget-${scriptId}` : `jubian-budget-${scriptId}`
  const refuse = (): never => {
    throw new JubianError('INVALID_ARGUMENT', sourceIds
      ? '未取得这组选片的明确高清额度。先核对同项目原片和原单，由 Muse 展示可核实的分包、实时报价及额度供确认。无需用户抄写内部任务号。'
      : 'No explicit user authorization to change the project total. No budget update was written. '
        + 'Keeping the existing project total needs no update or confirmation. A per-episode or per-shot budget applies only to its stated scope. '
        + 'Do not call ask_user_question again or repeat update to preserve the existing total. '
        + 'Use jubian_budget read if you need to verify the current ceiling. Update only after explicit authorization for the new project total.')
  }
  let currentProject: number | undefined = sessionProject ? scriptId : undefined
  const scopes = messages.map((message) => {
    if (message.role === 'user' && message.source.kind === 'user') {
      const named = [...new Set([...content(message).matchAll(/(?:项目|script[_ ]?id|project)\s*[#：:=]?\s*(\d+)/gi)]
        .map(match => Number(match[1])))]
      if (named.length) currentProject = named.length === 1 ? named[0] : undefined
    }
    return currentProject
  })
  for (const [index, message] of [...messages.entries()].reverse()) {
    if (message.role === 'user' && message.source.kind === 'user') {
      const text = content(message)
      if (!/(预算|额度|budget|ceiling|limit)/i.test(text)) continue
      const projects = [...new Set([...text.matchAll(/(?:项目|script[_ ]?id|project)\s*[#：:=]?\s*(\d+)/gi)]
        .map(match => Number(match[1])))]
      if (projects.length && !projects.includes(scriptId)) continue
      if (projects.length > 1) return refuse()
      if (scopes[index] !== scriptId) continue
      if (ambiguousBudget(text) || !matchesBudgetScope(text, sourceIds)) return refuse()
      const amounts = approvedAmounts(text, sourceIds === undefined)
      if (/[?？]|是否|能否|可以吗/i.test(text)
        || amounts.length !== 1 || amounts[0] !== cents) return refuse()
      return { kind: 'user-message', reference: `${sessionId}/${message.id}`, text }
    }
    if (message.role !== 'tool' || message.isError) continue
    const call = messages.slice(0, index).flatMap(item => item.role === 'assistant' ? item.content : [])
      .filter(block => block.type === 'tool-call')
      .find(block => block.id === message.toolCallId && block.name === 'ask_user_question')
    if (!call) continue
    let request: Record<string, unknown> | undefined, response: Record<string, unknown> | undefined
    try { request = record(JSON.parse(call.arguments)); response = record(JSON.parse(content(message))) }
    catch (_error) { continue }
    if (!Array.isArray(request?.questions) || !Array.isArray(response?.answers)) continue
    const question = request.questions.map(record).find(item => item?.id === questionId)
    const answer = response.answers.map(record).find(item => item?.id === questionId)
    if (!question || !answer || !Array.isArray(answer.selected)) continue
    const questionText = typeof question.question === 'string' ? question.question : ''
    const questionProjects = [...new Set([...questionText.matchAll(/(?:项目|script[_ ]?id|project)\s*[#：:=]?\s*(\d+)/gi)]
      .map(match => Number(match[1])))]
    if (questionProjects.length !== 1 || questionProjects[0] !== scriptId
      || !/(总预算|总额度|预算上限|total\s+(?:budget|ceiling)|project\s+budget)/i.test(questionText)
      || ambiguousBudget(questionText) || !matchesBudgetScope(questionText, sourceIds)) return refuse()
    if (sourceIds === undefined && [...questionText.matchAll(new RegExp(budgetSubject.source, 'gi'))]
      .some(match => episodeBudgetAmount(questionText, match.index, match.index + match[0].length))) return refuse()
    const labels = Array.isArray(question.options) ? question.options.map(record).map(option => option?.label) : []
    if (answer.selected.some(selected => typeof selected !== 'string' || !labels.includes(selected))) return refuse()
    const selected: unknown[] = answer.selected
    const values = [...selected, ...(typeof answer.custom === 'string' ? [answer.custom] : [])]
    if (values.length !== 1 || typeof values[0] !== 'string' || answerAmount(values[0]) !== cents) return refuse()
    return { kind: 'user-answer', reference: `${sessionId}/${message.id}/${questionId}`,
      text: `${String(question.question)}\n${values[0]}` }
  }
  return refuse()
}

/** Build the Host-owned approval question from the live episode catalogue.
 * @param client - Current project's authenticated Jubian transport.
 * @param scriptId - Project already bound to the current Session.
 * @param ids - Exact provider episode IDs to put to the user.
 * @param cents - Proposed base-video limit for each episode.
 * @param signal - Current tool lifetime.
 * @returns One fixed approval question for the exact displayed scope.
 */
export async function episodeVideoBudgetQuestion(client: JubianClient, scriptId: number,
  ids: readonly number[], cents: number, signal: AbortSignal): Promise<AskUserQuestionItem> {
  if (ids.length === 0 || new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    throw new Error('Episode video budgets require distinct positive provider episode IDs.')
  }
  const { data } = await client.request({
    method: 'GET', path: `/aigc/episode/list?scriptId=${String(scriptId)}&pageNum=1&pageSize=1000`, signal,
  })
  const catalogue = readEpisodes(data)
  if (record(data)?.total !== catalogue.rows.length
    || new Set(catalogue.rows.map(row => row.episode_id)).size !== catalogue.rows.length) {
    throw new Error('The project episode catalogue is incomplete or ambiguous. No budget was approved.')
  }
  const selected = catalogue.rows.filter(row => ids.includes(row.episode_id))
  if (selected.length !== ids.length || selected.some(row => row.episode_count === null)
    || new Set(selected.map(row => row.episode_count)).size !== ids.length) {
    throw new Error('Selected episode IDs do not identify distinct episodes of the bound project.')
  }
  const episodes = selected.map(row => `第${String(row.episode_count)}集（ID ${String(row.episode_id)}）`).join('、')
  const question = `批准项目 ${String(scriptId)} 的 ${episodes} 各自使用基础视频额度 ${(cents / 100).toFixed(2)} CNY 吗？`
  return { id: 'jubian-episode-video-budget', question, options: [{ label: '同意' }, { label: '拒绝' }],
    detail: '额度只限制原生基础视频报价。原项目总额度仍生效，高清沿独立的原任务授权。',
    intent: { kind: 'approval', approve: '同意', reject: '拒绝' } }
}

/** Shared project-authorization service; Remote writes represent a user's explicit Settings submission. */
export class JubianBudgets extends TypertRemoteService {
  private readonly ledger: JubianLedger

  constructor(ctx: Context, options: { ledger: JubianLedger }) {
    super(ctx, 'jubianBudget')
    this.ledger = options.ledger
  }

  /**
   * Read one actual project ceiling and ledger totals.
   * @param scriptId - Exact remote project ID.
   * @returns Current effective authorization, accounting and revision.
   */
  @Remote
  async read(scriptId: number): Promise<ProjectBudget> {
    try { return await readProjectBudget(this.ledger, scriptId) }
    catch (error) { throw new RemoteError('jubian-budget/rejected', error instanceof Error ? error.message : String(error), {}, { cause: error }) }
  }

  /**
   * Save the ceiling a user explicitly entered in Settings, then read the real authorization.
   * @param scriptId - Exact selected project ID.
   * @param limitCents - User-entered total CNY ceiling, in nonnegative integer cents.
   * @param expectedRevision - Exact revision shown when the user edited the amount.
   * @returns Saved ceiling and unchanged spend/reservations; stale edits fail before writing.
   */
  @Remote
  async update(scriptId: number, limitCents: number, expectedRevision: string): Promise<ProjectBudget> {
    try { return await updateProjectBudget(this.ledger, { script_id: scriptId, limit_cents: limitCents,
      expected_revision: expectedRevision, authorization: { kind: 'settings', reference: 'settings/jubian-budget',
        text: `Settings: project ${scriptId} total budget ${(limitCents / 100).toFixed(2)} CNY` } }) }
    catch (error) { throw new RemoteError('jubian-budget/rejected', error instanceof Error ? error.message : String(error), {}, { cause: error }) }
  }
}
