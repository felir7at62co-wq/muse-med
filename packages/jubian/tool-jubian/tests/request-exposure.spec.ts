import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { authorizationPathFor, checkBudget, JubianLedger, readProjectBudget } from '@deepseek-ai/dsh-jubian'
import type { BudgetDecision, JubianLedgerBegin } from '@deepseek-ai/dsh-jubian'
import { assertProposalExposure, assertRequestReservation } from '../src/request-exposure.ts'

const scriptId = 110
const refusal = { name: 'JubianError', code: 'BUDGET_EXCEEDED' }
const refusedWith = (detail: unknown) => ({ ...refusal, detail })
const decision: BudgetDecision = {
  status: 'authorized', reason: '', settledCents: 80, reservedCents: 120, chargedUnit: 'CNY', chargedAmount: '1.00',
}

async function temporaryLedger(defaultLimit?: number) {
  const root = await mkdtemp(join(tmpdir(), 'jubian-request-exposure-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  return new JubianLedger({ root, defaultLimitCents: () => defaultLimit })
}

function intent(key: string, amount: string): JubianLedgerBegin {
  return { method: 'storyboard_native_submit', scriptId, idempotencyKey: key,
    requestSha256: createHash('sha256').update(key).digest('hex'), quotedAmount: amount, quoteUnit: 'CNY' }
}

it('admits exact cumulative limits and rejects a whole batch one cent over either limit', () => {
  assertRequestReservation(300, decision)
  assertRequestReservation(400, { ...decision, limitCents: 300 })
  for (const limit of [299, -1, 299.5, Infinity]) {
    expect(() => { assertRequestReservation(limit, decision) }).toThrow(expect.objectContaining(refusal))
  }
  expect(() => { assertRequestReservation(500, { ...decision, limitCents: 299 }) }).toThrow(expect.objectContaining(refusal))
})

const invalidDecisions: Partial<BudgetDecision>[] = [
  { status: 'refused' }, { chargedUnit: 'USD' }, { chargedUnit: undefined }, { chargedAmount: undefined },
  { chargedAmount: '-0.01' }, { chargedAmount: '0' }, { chargedAmount: '1.001' }, { chargedAmount: 'unknown' },
  { settledCents: -1 }, { reservedCents: -1 }, { reservedCents: 0.5 }, { settledCents: NaN },
  { settledCents: Number.MAX_SAFE_INTEGER },
]

it.each(invalidDecisions)('refuses invalid reservation evidence %j without changing the original error', (override) => {
  expect(() => { assertRequestReservation(300, { ...decision, ...override }) }).toThrow(expect.objectContaining({
    ...refusal, detail: '项目已结算、在途和本次合计超过本次指定上限或无法核实。保留预览，未自动调整项目预算。',
  }))
})

it('counts accepted and outstanding charges across split reservations and a reopened ledger', async () => {
  const ledger = await temporaryLedger()
  await writeFile(authorizationPathFor(ledger.root), JSON.stringify({
    version: 1, projects: { [scriptId]: { limit: '8.00', unit: 'CNY' } },
  }), { flag: 'wx' })
  await ledger.begin(intent('accepted', '0.80'))
  await ledger.settle('accepted', { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null })
  await ledger.begin(intent('pending', '1.20'))
  await ledger.begin({ ...intent('unrelated', '5.00'), scriptId: scriptId + 1 })
  const before = await readProjectBudget(ledger, scriptId)
  expect(before).toMatchObject({ settled_cents: 80, reserved_cents: 120, limit_cents: 800 })
  await assertProposalExposure(ledger, scriptId, 300, [60, 40])
  await expect(assertProposalExposure(ledger, scriptId, 300, [60, 41])).rejects
    .toMatchObject(refusedWith(expect.stringContaining('差额 0.01 元')))
  expect(await readProjectBudget(ledger, scriptId)).toEqual(before)

  const reserve = async (store: JubianLedger, key: string, amount: string) => store.beginChecked(key, async () => {
    const request = intent(key, amount)
    const budget = await checkBudget({ ledger: store, method: request.method, scriptId, quote: { amount, unit: 'CNY' } })
    assertRequestReservation(300, budget)
    return request
  })
  await reserve(ledger, 'first', '0.60')
  await ledger.settle('first', { outcome: 'unknown', httpStatus: null, applicationCode: null, responseSha256: null })
  const reopened = new JubianLedger({ root: ledger.root })
  await expect(reserve(reopened, 'over', '0.41')).rejects.toMatchObject(refusal)
  expect(await reopened.find('over')).toBeUndefined()
  await reserve(reopened, 'second', '0.40')
  expect((await reserve(reopened, 'first', '0.60')).replayed).toBe(true)
  expect(await readProjectBudget(reopened, scriptId)).toMatchObject({
    settled_cents: 80, reserved_cents: 220, limit_cents: 800, revision: before.revision,
  })
})

it('rejects an entire previously affordable batch if another writer reserves one cent before the claim', async () => {
  const ledger = await temporaryLedger(1000)
  await ledger.begin(intent('earlier', '2.00'))
  await assertProposalExposure(ledger, scriptId, 300, [60, 40])
  await new JubianLedger({ root: ledger.root }).begin(intent('concurrent', '0.01'))
  const batch = [intent('left', '0.60'), intent('right', '0.40')]
  await expect(ledger.beginManyChecked(batch.map(item => item.idempotencyKey), async () => {
    const aggregate = await checkBudget({ ledger, scriptId, method: 'storyboard_native_submit',
      quote: { amount: '1.00', unit: 'CNY' } })
    expect(aggregate).toMatchObject({ status: 'authorized', reservedCents: 201 })
    assertRequestReservation(300, aggregate)
    return batch
  })).rejects.toMatchObject(refusal)
  expect((await ledger.records()).map(record => record.idempotency_key).sort()).toEqual(['concurrent', 'earlier'])
})

it('uses the lower project cap without silently writing an authorization', async () => {
  const ledger = await temporaryLedger(250)
  await assertProposalExposure(ledger, scriptId, 500, [50, 200])
  await expect(assertProposalExposure(ledger, scriptId, 500, [100, 275])).rejects
    .toMatchObject(refusedWith(expect.stringContaining('差额 1.25 元')))
  expect(await readProjectBudget(ledger, scriptId)).toMatchObject({ source: 'default', limit_cents: 250 })
  expect(await ledger.records()).toEqual([])
})

it('refuses missing, mixed, invalid or unsafe costs without inventing a shortfall', async () => {
  const ledger = await temporaryLedger(500)
  for (const estimates of [[], [undefined], [1, undefined], [0], [-1], [1.5], [NaN], [Number.MAX_SAFE_INTEGER, 1]]) {
    await expect(assertProposalExposure(ledger, scriptId, 300, estimates)).rejects
      .toMatchObject(refusedWith(expect.not.stringContaining('差额')))
  }
  await ledger.begin({ ...intent('foreign', '0.01'), quoteUnit: 'USD' })
  await expect(assertProposalExposure(ledger, scriptId, 300, [10])).rejects.toMatchObject(refusal)
})

it('fails closed for absent, non-CNY or unreadable project authorization', async () => {
  const ledger = await temporaryLedger()
  const check = () => assertProposalExposure(ledger, scriptId, 300, [10])
  await expect(check()).rejects.toMatchObject(refusal)
  const file = authorizationPathFor(ledger.root)
  await writeFile(file, JSON.stringify({ version: 1, projects: { [scriptId]: { limit: '10', unit: 'USD' } } }), { flag: 'wx' })
  await expect(check()).rejects.toMatchObject(refusal)
  await writeFile(file, '{')
  await expect(check()).rejects.toMatchObject(refusedWith(expect.not.stringContaining(ledger.root)))
})
