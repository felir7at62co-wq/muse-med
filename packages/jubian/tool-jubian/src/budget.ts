/** Live project budgets shared by model tools, project bibles and the Settings page. */
import type { Context } from '@deepseek-ai/cordis'
import { readProjectBudget, updateProjectBudget, JubianError } from '@deepseek-ai/dsh-jubian'
import type { BudgetApproval, JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { ProjectBudget } from '@deepseek-ai/dsh-jubian/types'
import type { Message } from '@deepseek-ai/dsh-llm'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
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

function content(message: Message): string {
  return message.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
}

function ambiguousBudget(text: string): boolean {
  return /不是|没(?:有)?(?:说|授权|批准|同意)|不(?:要|同意|允许|批准|提高|改|调|变)|别|拒绝|取消|撤回|禁止|维持|保持/i.test(text)
    || /do not|don't|not\s|unchanged|cancel|revoke|pause|美元|美金|欧元|日元|港币|英镑|澳元|韩元|dollars?|pounds?|\$/i.test(text)
    || /USD|EUR|JPY|HKD|GBP|AUD|CAD|NZD|KRW|CHF|SGD|USDT|BTC|ETH|tokens?/i.test(text)
    || /假如|假设|如果|例子|举例|示例|比如|例如|演示|听说|他说|她说|有人说|引用|原话|["“「]|example|hypothetic|suppose|\bif\b|quote/i.test(text)
    || /每包|每次|单次|单包|per\s+(?:task|call|package)/i.test(text)
}

function approvedAmounts(text: string): number[] {
  const subject = /(?:总预算|预算上限|预算|总额度|额度|(?:total\s+)?budget|ceiling|limit)\s*/
  const action = /(?:(?:调整|提高|增加|设置|设|改|定|批准|授权)(?:到|为|成)?|为|是|就是|set\s+(?:to|at)|raise\s+to|is|[=:：])?\s*/
  const amount = /[¥￥]?\s*(\d+(?:\.\d{1,2})?)(?![\d.万亿千百])/
  const pattern = new RegExp(subject.source + action.source + amount.source, 'gi')
  return [...text.matchAll(pattern)].map(match => budgetCents(match.slice(1).join('')))
}

/**
 * Find the user's own typed approval of this exact project ceiling in the current conversation.
 * Only real user messages count: assistant prose, tool results and cards the model drafted never do.
 * The latest budget message about this project decides; when it is ambiguous, names another amount or
 * asks a question, there is no typed approval and the tool asks its own card instead.
 * @param messages - Current Session message projection.
 * @param sessionId - Session identity included in saved evidence references.
 * @param scriptId - Exact project whose total ceiling changes.
 * @param cents - Amount the user's own text must state.
 * @param sessionProject - True only when the real Session cwd is exactly this bound project root.
 * @returns Recorded user evidence, or undefined when the user has not typed a clear approval of this amount.
 */
export function typedBudgetApproval(messages: readonly Message[], sessionId: string, scriptId: number, cents: number,
  sessionProject = false): BudgetApproval | undefined {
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
    if (message.role !== 'user' || message.source.kind !== 'user') continue
    const text = content(message)
    if (!/(预算|额度|budget|ceiling|limit)/i.test(text)) continue
    const projects = [...new Set([...text.matchAll(/(?:项目|script[_ ]?id|project)\s*[#：:=]?\s*(\d+)/gi)]
      .map(match => Number(match[1])))]
    if (projects.length && !projects.includes(scriptId)) continue
    if (projects.length > 1) return undefined
    if (scopes[index] !== scriptId) continue
    if (ambiguousBudget(text)) return undefined
    const amounts = approvedAmounts(text)
    if (/[?？]|是否|能否|可以吗/i.test(text) || amounts.length !== 1 || amounts[0] !== cents) return undefined
    return { kind: 'user-message', reference: `${sessionId}/${message.id}`, text }
  }
  return undefined
}

/** Label of the only option that approves the tool's own budget card. */
export const BUDGET_APPROVE = '同意'
/** Label of the option that leaves the project budget unchanged. */
export const BUDGET_DECLINE = '不同意'

const yuan = (cents: number): string => (cents / 100).toFixed(2)

/**
 * The fixed card the tool itself puts to the user before saving a new project ceiling.
 * Its wording comes from the live budget, never from the model, so what the user approves is exactly what is saved.
 * @param scriptId - Exact project.
 * @param cents - Proposed total ceiling.
 * @param before - The project's budget, read just before asking.
 * @returns One single-choice question.
 */
export function budgetQuestion(scriptId: number, cents: number, before: ProjectBudget): AskUserQuestionItem {
  const current = before.limit_cents !== null ? `现在总预算 ¥${yuan(before.limit_cents)}`
    : before.source === 'uncapped' ? '现在没有设总预算上限' : '现在还没有授权总预算'
  return {
    id: `jubian-budget-${scriptId}`,
    header: '项目预算',
    question: `把剧变项目 ${scriptId} 的总预算设为 ¥${yuan(cents)}？`,
    detail: `${current}，已结算 ¥${yuan(before.settled_cents)}，在途 ¥${yuan(before.reserved_cents)}。`
      + '同意后立即生效，和设置页「短剧 → 项目实际预算」是同一份记录。只改上限，不退款，也不清空已有花费。',
    options: [
      { label: BUDGET_APPROVE, description: `总预算改为 ¥${yuan(cents)}。` },
      { label: BUDGET_DECLINE, description: '预算不变。' },
    ],
  }
}

/**
 * Read the user's answer to the tool's own budget card.
 * @param question - The card that was asked.
 * @param answer - The answer the question service returned.
 * @param reference - Where the evidence lives: Session, tool call and question.
 * @returns Recorded user evidence for the write.
 * @throws {Error} When the user did not choose exactly the approving option; the budget stays unchanged.
 */
export function budgetCardApproval(question: AskUserQuestionItem, answer: AskUserQuestionAnswer, reference: string): BudgetApproval {
  const reply = answer.answers.find(item => item.id === question.id)
  const custom = reply?.custom?.trim()
  if (reply?.selected.length === 1 && reply.selected[0] === BUDGET_APPROVE && !custom) {
    return { kind: 'user-answer', reference, text: `${question.question}\n${BUDGET_APPROVE}` }
  }
  throw new Error(`用户没有同意：${question.question.replace(/？$/u, '')}。预算没有改。`
    + (custom ? `用户回复「${custom}」：按这句话办；要改成别的金额，就用那个金额再调一次 update，工具会再发一张确认卡。`
      : '不要换个说法再问；在现有预算内继续，或等用户自己提出新的总额度。'))
}

/**
 * Ask the tool's own card for one exact project ceiling, after checking it can be saved as asked.
 * @param input - Ledger, project, proposed ceiling, the revision the caller read, the evidence reference and the card asker.
 * @returns Recorded user evidence, or undefined when that exact ceiling is already saved and nothing needs asking.
 * @throws {JubianError} When the budget changed since it was read, the ceiling is below spend, or no card can be shown.
 * @throws {Error} When the user does not approve.
 */
export async function askBudgetCard(input: {
  readonly ledger: JubianLedger
  readonly scriptId: number
  readonly cents: number
  readonly expectedRevision: string
  readonly reference: string
  readonly ask: ((question: AskUserQuestionItem) => Promise<AskUserQuestionAnswer>) | undefined
}): Promise<BudgetApproval | undefined> {
  const before = await readProjectBudget(input.ledger, input.scriptId)
  if (before.revision !== input.expectedRevision) {
    throw new JubianError('INVALID_ARGUMENT', 'Budget revision changed; read it again before asking the user.')
  }
  if (before.source === 'project' && before.limit_cents === input.cents) return undefined
  const spent = before.settled_cents + before.reserved_cents
  if (input.cents < spent) {
    throw new JubianError('INVALID_ARGUMENT', `¥${yuan(input.cents)} 低于项目 ${input.scriptId} 已结算加在途的 ¥${yuan(spent)}，不能这样保存，没有询问用户。`)
  }
  if (input.ask === undefined) {
    throw new JubianError('INVALID_ARGUMENT', `这里发不了确认卡，项目 ${input.scriptId} 的总预算没有改。`
      + `请用户在设置页「短剧 → 项目实际预算」里填写，或在对话里直接写「项目 ${input.scriptId} 总预算调整为 ${yuan(input.cents)} 元」。`)
  }
  const question = budgetQuestion(input.scriptId, input.cents, before)
  return budgetCardApproval(question, await input.ask(question), `${input.reference}/${question.id}`)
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
