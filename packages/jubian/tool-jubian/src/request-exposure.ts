/** Cumulative CNY limits for proposed and reserved video submissions. */
import { JubianError, readProjectBudget, type BudgetDecision, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { budgetCents } from './budget.ts'

function excessCents(limit: number, projectLimit: number | null, settled: number, reserved: number,
  additions: readonly (number | undefined)[]): number | undefined {
  if (projectLimit === null || !additions.length
    || ![limit, projectLimit, settled, reserved].every(amount => Number.isSafeInteger(amount) && amount >= 0)) return
  let total = settled + reserved
  for (const amount of additions) {
    if (amount === undefined || !Number.isSafeInteger(amount) || amount <= 0) return
    total += amount
  }
  return Number.isSafeInteger(total) ? total - Math.min(limit, projectLimit) : undefined
}

/**
 * Check a fresh charge inside the ledger writer lock before recording it.
 * @param limit - Original request ceiling in CNY cents.
 * @param decision - Project budget decision for the entire new charge, not one item of a batch.
 * @throws {JubianError} When the charge is not authorized or its cumulative exposure cannot fit.
 */
export function assertRequestReservation(limit: number, decision: BudgetDecision): void {
  const refusal = () => new JubianError('BUDGET_EXCEEDED',
    '项目已结算、在途和本次合计超过本次指定上限或无法核实。保留预览，未自动调整项目预算。')
  if (decision.status !== 'authorized' || decision.chargedUnit !== 'CNY') throw refusal()
  let charge: number
  try { charge = budgetCents(decision.chargedAmount ?? '') }
  catch { throw refusal() }
  const excess = excessCents(limit, decision.limitCents ?? limit, decision.settledCents, decision.reservedCents, [charge])
  if (excess === undefined || excess > 0) throw refusal()
}

/**
 * Check a proposal without reserving funds. Submission must recheck under the ledger lock.
 * @param ledger - Project ledger including outstanding reservations.
 * @param scriptId - Verified project identity.
 * @param limit - Original request ceiling in CNY cents.
 * @param estimates - Positive CNY cents for each new preview, excluding recorded keys.
 * @throws {JubianError} When either ceiling is exceeded or the full cost cannot be established.
 */
export async function assertProposalExposure(ledger: JubianLedger, scriptId: number, limit: number,
  estimates: readonly (number | undefined)[]): Promise<void> {
  const budget = await readProjectBudget(ledger, scriptId).catch(() => undefined)
  const excess = budget?.accounting_complete && budget.unit === 'CNY'
    ? excessCents(limit, budget.limit_cents, budget.settled_cents, budget.reserved_cents, estimates) : undefined
  if (excess === undefined) {
    throw new JubianError('BUDGET_EXCEEDED', '无法核实项目人民币预算、已有占账或本批完整预估。请保留预览，核对原单和计价依据，不要拆单。')
  }
  if (excess > 0) {
    const digits = String(excess).padStart(3, '0')
    throw new JubianError('BUDGET_EXCEEDED',
      '已结算、在途和本批预估合计超出项目预算与本次指定上限中较低者，差额 ' + digits.slice(0, -2) + '.' + digits.slice(-2)
      + ' 元。请保留预览，缩小本次范围，不要拆单。未自动调整项目预算。')
  }
}
