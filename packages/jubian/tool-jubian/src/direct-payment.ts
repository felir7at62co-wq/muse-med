/** Direct purchases bind a conversation's live quote, the local login and the Jubian payer to one approved request. */
import type { Context } from '@deepseek-ai/cordis'
import { JubianError, checkBudget, readProjectBudget } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianLedger, JubianLedgerRecord } from '@deepseek-ai/dsh-jubian'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import { readAccountFunds, readDirectPayer } from './account-funds.ts'

/** The Host supplies this evidence. Tool arguments cannot grant approval or select the payer. */
export interface DirectHost {
  readonly login: (source: string) => Promise<{ owner: string; login: string }>
  readonly previews: Map<string, string>
  readonly reference: string
  readonly confirm: (question: AskUserQuestionItem) => Promise<boolean>
  readonly signal?: AbortSignal
}

/** Direct payment evidence retained by the ledger. */
export type DirectReceipt = NonNullable<JubianLedgerRecord['direct_payment']>

/** The exact items put to the person at confirmation. */
export interface DirectItem {
  key: string
  amount: string
  label: string
  request: string
  basis: string
}

function refuse(detail: string): never {
  throw new JubianError('BUDGET_EXCEEDED', detail)
}

/** One memo of prepared quotes per live Session. No provider or Host credential is stored in the memo. */
export class DirectPayments {
  private readonly previews = new WeakMap<object, Map<string, string>>()

  constructor(private readonly ctx: Context, private readonly origin?: string) {}

  private readonly login = async (source: string) => {
    if (this.origin !== undefined && this.origin !== source) throw new JubianError('PERMISSION_DENIED', '剧变服务来源发生变化。')
    const account = this.ctx.get('museAccount')
    if (!account) throw new JubianError('AUTHENTICATION_REQUIRED', '请先登录 Muse。')
    try {
      const login = await account.loginIdentity()
      const status = await account.readLocalStatus()
      if (status.state !== 'signed-in' || !status.username.trim() || !login || login !== await account.loginIdentity()) {
        throw new JubianError('PERMISSION_DENIED', 'Muse 登录发生变化，请使用原账号核对。')
      }
      return { login, owner: stableSha256([source, status.environment ?? null, status.username]) }
    } catch (error) {
      if (error instanceof JubianError) throw error
      throw new JubianError('AUTHENTICATION_REQUIRED', '无法核实当前 Muse 登录，请使用原账号核对。')
    }
  }

  /**
   * Resolve the active account for an existing order without checking its spending power.
   * @param client - Live direct transport.
   * @returns Stable owner digest, independent of the current sign-in instance.
   */
  async payer(client: JubianClient): Promise<string> {
    return (await bindDirectOrder(client, { login: this.login, previews: new Map(), reference: '',
      confirm: () => Promise.resolve(false) })).payer
  }

  /**
   * Scope the Host's question service to this specific tool invocation.
   * @param exec - Real executor context, including the owning conversation.
   * @returns Host-only authority to request confirmation and look up that conversation's previews.
   */
  forCall(exec: ToolExecution): DirectHost {
    const agent = exec.agent
    const previews = (agent && this.previews.get(agent.session)) ?? new Map<string, string>()
    if (agent) this.previews.set(agent.session, previews)
    return { login: this.login, previews, reference: agent ? `${agent.session.id}/${exec.callId}` : '', signal: exec.signal,
      confirm: async (question) => {
        const service = this.ctx.get('userQuestions')
        if (!agent || !service || this.ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })) return false
        const { answers } = await service.ask({ questions: [question], agent, signal: exec.signal })
        const [answer] = answers
        return answers.length === 1 && answer?.id === question.id && answer.selected.length === 1
          && answer.selected[0] === '同意本次费用' && !answer.custom?.trim()
      } }
  }
}

/**
 * Bind one direct operation to an unchanged local login, Jubian credential and named payer.
 * @param client - Live credential resolver.
 * @param host - Trusted Host state for the current tool call.
 * @returns The bound operation. Rejects when the Host has no spending context.
 */
export async function bindDirectOrder(client: JubianClient, host?: DirectHost): Promise<DirectOrder> {
  if (!host) return refuse('缺少当前会话的付款身份和确认，未提交。')
  // bindOperation invokes the guard only when the bound client starts a request.
  const check = async (): Promise<void> => {
    host.signal?.throwIfAborted()
    const current = await host.login(bound.source)
    if (current.owner !== owner || current.login !== login) throw new JubianError('PERMISSION_DENIED', '已切换登录，请重新核对。')
  }
  const bound = await client.bindOperation(check)
  const { owner, login } = await host.login(bound.source)
  const payer = await readDirectPayer(bound.client, host.signal)
  await check()
  return new DirectOrder(bound.client, host, stableSha256([owner, payer.user_id]), payer.user_id, stableSha256([login, bound.identity]))
}

/** One operation under a pinned transport. Approval is never reused for another request. */
export class DirectOrder {
  constructor(readonly client: JubianClient, private readonly host: DirectHost, readonly payer: string,
    private readonly userId: number, private readonly login: string) {}

  private readonly reservations = new Map<string, JubianLedgerRecord>()

  /**
   * Reject a changed catalogue after the person answers, before any reservation.
   * @param taskType - Provider catalogue to reload.
   * @param snapshot - The original unfiltered model list.
   */
  async checkCatalogue(taskType: number, snapshot: unknown): Promise<void> {
    const current = await this.client.request({ method: 'GET', path: `/model/charge/getSelectList?taskType=${taskType}` })
    if (!Array.isArray(snapshot) || stableSha256(snapshot) !== stableSha256(current.data)) refuse('剧变目录已变动，请核实新报价。')
  }

  /**
   * Reserve every image with the full batch price under the same lock as the budget check.
   * @param ledger - Project ledger.
   * @param scriptId - Project shared by all images.
   * @param items - Fixed-price image requests with their exact payload hashes.
   * @param catalogue - Model list used to prepare the batch.
   * @param taskType - Provider catalogue identifier.
   */
  async reserveImages(ledger: JubianLedger, scriptId: number, items: DirectItem[], catalogue: unknown, taskType: number): Promise<void> {
    const approval = await this.authorize(ledger, scriptId, items)
    await this.checkCatalogue(taskType, catalogue)
    const records = await ledger.beginManyChecked(items.map(item => item.key), async () => {
      await approval.check()
      const total = items.reduce((sum, item) => sum + Math.round(Number(item.amount) * 100), 0)
      const decision = await checkBudget({ ledger, method: 'image_generate', scriptId,
        quote: { amount: (total / 100).toFixed(2), unit: 'CNY' } })
      if (decision.status === 'refused') refuse(decision.reason)
      return items.map(item => ({ method: 'image_generate' as const, scriptId, requestSha256: item.request,
        idempotencyKey: item.key, quotedAmount: item.amount, quoteUnit: 'CNY', directPayment: approval.receipt }))
    })
    for (const record of records) this.reservations.set(record.idempotency_key, record)
  }

  /**
   * Consume one fresh reservation from this operation. Replayed calls have no such capability.
   * @param record - The pending intent as read back from disk.
   * @returns True for one worker in this batch only.
   */
  claimImage(record: JubianLedgerRecord): boolean {
    const reserved = this.reservations.get(record.idempotency_key)
    if (!reserved || !this.reservations.delete(record.idempotency_key)) return false
    if (reserved.record_id !== record.record_id || record.outcome !== null
      || reserved.direct_payment?.approval !== record.direct_payment?.approval
      || reserved.request_sha256 !== record.request_sha256 || reserved.quoted_amount !== record.quoted_amount) {
      refuse('预留记录已变化，请按原单核对。')
    }
    return true
  }

  /**
   * Record a verified free subtitle operation so replay can still match its owner.
   * @param key - Validated request key.
   * @param request - Hash of the exact submitted operation.
   * @returns Owner and evidence identifying a zero-priced operation, never a spending authorization.
   */
  async freeErase(key: string, request: string): Promise<DirectReceipt> {
    const current = await readDirectPayer(this.client, this.host.signal)
    if (current.user_id !== this.userId) return refuse('付款账号已改变，未提交。')
    return { payer: this.payer, approval: stableSha256(['free-erase', this.payer, key, request]) }
  }

  private stamp(path: string, quote: Record<string, unknown>): string {
    return stableSha256([this.payer, this.login, path, quote])
  }

  /**
   * Remember what this login was shown, without changing the provider's idempotency key.
   * @param key - Prepared request fingerprint.
   * @param path - Canonical local preview path.
   * @param quote - Account-specific catalogue estimate.
   */
  remember(key: string, path: string, quote: Record<string, unknown>): void {
    this.host.previews.set(key, this.stamp(path, quote))
  }

  /**
   * Compare the supplied reservation with both a free preview and the current live quote.
   * @param item - Immutable request and its caller-supplied amount and explanation.
   * @param path - Canonical local preview path.
   * @param quote - Recomputed live estimate.
   */
  match(item: DirectItem, path: string, quote: Record<string, unknown>): void {
    if (!item.amount || !item.basis || item.amount !== quote.yuan || item.basis !== quote.basis
      || this.host.previews.get(item.key) !== this.stamp(path, quote)) {
      refuse('剧变预览、付款身份、金额或计价依据不一致。请在当前会话重新准备并核实本次报价。')
    }
  }

  /**
   * Ask once for exactly these requests, then check the actual account and budget again.
   * @param ledger - Original project ledger.
   * @param scriptId - Provider-confirmed project.
   * @param items - All requests in this purchase, in order.
   * @param prior - The exact original record of a provider-refused package.
   * @returns Evidence for the intent and a revision check to run inside the ledger lock.
   */
  async authorize(ledger: JubianLedger, scriptId: number, items: readonly DirectItem[], prior?: JubianLedgerRecord): Promise<{
    receipt: DirectReceipt
    check: () => Promise<undefined>
  }> {
    const resend = prior !== undefined
    const item = items[0]
    const credit = prior?.outcome === 'unknown' && prior.refusal === 'insufficient_balance'
      && prior.method === 'storyboard_native_submit' && prior.script_id === scriptId && items.length === 1 && item
      && prior.direct_payment?.payer === this.payer && prior.idempotency_key === item.key
      && prior.request_sha256 === item.request && prior.quoted_amount === item.amount && prior.quote_unit === 'CNY'
      && !prior.task_ids?.length ? Math.round(Number(item.amount) * 100) : 0
    if (!Number.isSafeInteger(scriptId) || scriptId <= 0) return refuse('本次项目不明。')
    const cents = items.reduce((sum, item) => {
      const parts = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(item.amount)
      if (!parts || !item.basis || !item.key || !item.request) return refuse('缺少有效的本次剧变价格，未提交。')
      const price = Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0'))
      if (!Number.isSafeInteger(price) || price <= 0) return refuse('本次价格无效，未提交。')
      return sum + price
    }, 0)
    if (!Number.isSafeInteger(cents) || !items.length || !this.host.reference) return refuse('缺少本次有效报价或会话，未提交。')
    const budget = await readProjectBudget(ledger, scriptId)
    if (budget.unit !== 'CNY' || !budget.accounting_complete || budget.source === 'unconfigured'
      || budget.remaining_cents !== null && cents > budget.remaining_cents + credit) return refuse('项目额度不足或历史记录未核清，未提交。')
    const approval = stableSha256([this.host.reference, this.payer, scriptId, budget.revision, items, resend])
    const question: AskUserQuestionItem = {
      id: `jubian-order-${approval.slice(0, 16)}`, header: '剧变费用',
      question: `用剧变账号 ${this.userId} 为项目 ${scriptId} ${resend ? '重新' : ''}提交 ${items.length} 项，预估共 ¥${(cents / 100).toFixed(2)}？`,
      detail: items.map(item => `${item.label} · ¥${item.amount} · ${item.basis}`).join('\n')
        + '\n只授权本次所列项目，实际扣费按原任务核对。不会修改项目预算。',
      options: [{ label: '同意本次费用' }, { label: '不同意' }],
    }
    this.host.signal?.throwIfAborted()
    if (!await this.host.confirm(question)) return refuse('未获本次费用确认，未提交。')
    this.host.signal?.throwIfAborted()
    const funds = await readAccountFunds(this.client, undefined, this.host.signal, true)
    if (funds.jubian_account.status !== 'read' || funds.jubian_account.user_id !== this.userId
      || funds.jubian.status !== 'read' || funds.jubian.available_cny < cents / 100) {
      return refuse('付款账号变化、余额不足或无法核实，未提交。')
    }
    return { receipt: { payer: this.payer, approval }, check: async () => {
      this.host.signal?.throwIfAborted()
      if ((await readProjectBudget(ledger, scriptId)).revision !== budget.revision) return refuse('授权期间项目预算已变动，未提交。')
      const pending = await ledger.unresolved(scriptId)
      if (items.some(item => pending.some(record => record.idempotency_key !== item.key
        && record.request_sha256 === item.request))) return refuse('同一请求受理结果待核，请先按原单对账。')
      const current = await readDirectPayer(this.client, this.host.signal)
      if (current.user_id !== this.userId) return refuse('付款账号已改变，未提交。')
    } }
  }
}
