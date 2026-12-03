import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { checkBudget, readProjectBudget, reconcileUpscaleBatchCharges, updateUpscaleBatchBudget } from '../src/budget.ts'
import { JubianLedger } from '../src/ledger.ts'
import { checkUpscale, mergeCharges, parseUpscaleBatches, upscaleBalance } from '../src/upscale-budget.ts'
import type { JubianLedgerRecord } from '../src/ledger.ts'
import type { UpscaleCharge } from '../src/upscale-budget.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const script_id = 7241, batch_id = 'EP04-P2-P7'
const authorization = { kind: 'user-answer' as const, reference: 'episode/approval', text: '第4集P2至P7普通云端转高清合计9元' }
const source_task_ids = [1101719, 1101720, 1101723, 1101722, 1101725, 1101724]
const charges: UpscaleCharge[] = [
  { source_task_id: 1101719, order_id: '1107272', actual_cny: '0.225' },
  { source_task_id: 1101720, order_id: '1107592', actual_cny: '0.225' },
  { source_task_id: 1101723, order_id: '1107687', actual_cny: null, reserved_cny: '2' },
]
const scope = { script_id, batch_id, source_task_ids, limit_cny: '9', authorization }

async function bench() {
  const root = await mkdtemp(join(tmpdir(), 'jubian-hd-scope-'))
  roots.push(root)
  return new JubianLedger({ root, defaultLimitCents: () => 10000 })
}

it('retains a default-only production ceiling, independent real-order receipts, reservations and authorization evidence across restart', async () => {
  const ledger = await bench()
  await ledger.begin({ idempotencyKey: 'older-production', method: 'image_generate', scriptId: script_id,
    requestSha256: 'sha256:old', quotedAmount: '95.36', quoteUnit: 'CNY' })
  await ledger.settle('older-production', { outcome: 'accepted', responseSha256: null, httpStatus: 200, applicationCode: 200 })
  const first = await readProjectBudget(ledger, script_id)
  const registered = await updateUpscaleBatchBudget(ledger, { ...scope, charges, expected_revision: first.revision })
  expect(registered).toMatchObject({ limit_cents: 10000, source: 'default', settled_cents: 9536, remaining_cents: 464,
    upscale_batches: [{ actual_cny: '0.45', reserved_cny: '2.00', remaining_cny: '6.55', accounting_complete: true }] })
  const savedAuthorization: unknown = JSON.parse(await readFile(join(ledger.root, 'authorization.json'), 'utf8'))
  expect(savedAuthorization).toMatchObject({ projects: {}, upscale_batches: { '7241': { [batch_id]: { authorization_history: [authorization] } } } })
  const restarted = new JubianLedger({ root: ledger.root, defaultLimitCents: () => 10000 })
  expect(await readProjectBudget(restarted, script_id)).toEqual(registered)
  const check = (source: number, amount: string) => checkBudget({ ledger: restarted, scriptId: script_id,
    method: 'video_upscale', upscaleSourceTaskId: source, quote: { amount, unit: 'CNY' } })
  expect(await check(1101723, '2')).toMatchObject({ status: 'refused' })
  expect(await check(1101721, '1')).toMatchObject({ status: 'refused' })
  expect(await check(1101722, '6.550001')).toMatchObject({ status: 'refused' })
  expect(await check(1101722, '6.55')).toMatchObject({ status: 'authorized', upscaleBatchId: batch_id })
  expect(await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: script_id, quote: { amount: '4.65', unit: 'CNY' } }))
    .toMatchObject({ status: 'refused' })
  expect(await readProjectBudget(ledger, 7315)).not.toHaveProperty('upscale_batches')
  const cash = { source_task_id: 1101723, order_id: '1107687', actual_cny: '0.25' }
  await reconcileUpscaleBatchCharges(ledger, { script_id, batch_id, charges: [cash] })
  const replay = await reconcileUpscaleBatchCharges(ledger, { script_id, batch_id, charges })
  expect(replay).toMatchObject({ remaining_cents: 464, upscale_batches: [{ actual_cny: '0.70', reserved_cny: '0.00', remaining_cny: '8.30' }] })
})

it('rejects stale, overlapping, reordered-identity and cross-project observations without mutating the budget', async () => {
  const ledger = await bench()
  const before = await readProjectBudget(ledger, script_id)
  const create = () => updateUpscaleBatchBudget(ledger, { ...scope, expected_revision: before.revision })
  const results = await Promise.allSettled([create(), create()])
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  const { revision } = await readProjectBudget(ledger, script_id)
  const edit = (batch: string, ids: number[]) => updateUpscaleBatchBudget(ledger,
    { ...scope, batch_id: batch, expected_revision: revision, source_task_ids: ids })
  await expect(edit('toString', source_task_ids)).rejects.toThrow('batch ID')
  await expect(edit(batch_id, [1101721])).rejects.toThrow('different source tasks')
  await expect(edit(batch_id, [1101721, ...source_task_ids.slice(1)])).rejects.toThrow('different source tasks')
  await expect(edit('other', source_task_ids)).rejects.toThrow('overlapping')
  await expect(reconcileUpscaleBatchCharges(ledger, { script_id: 7315, batch_id, charges })).rejects.toThrow('missing')
  await expect(reconcileUpscaleBatchCharges(ledger, { script_id, batch_id: 'other', charges })).rejects.toThrow('missing')
  const updated = await edit(batch_id, [...source_task_ids].reverse())
  expect(updated.upscale_batches?.[0]?.source_task_ids).toEqual([...source_task_ids].reverse())
})

it.each([
  null, [], { invalid: {} }, { 1: { '-bad': {} } }, { 1: { constructor: {} } }, { 1: { a: null } },
  { 1: { a: { limit_cny: 'bad', source_task_ids: [1] } } },
  ...[{ source_task_ids: [] }, { source_task_ids: '1' }, { source_task_ids: ['1'] }, { source_task_ids: [1.5] },
    { source_task_ids: [0] }, { source_task_ids: [1, 1] }, { authorization_history: {} }, { charges: {} },
    ...[{ source_task_id: 2 }, { order_id: 7 }, { order_id: 'x' }, { order_id: '9007199254740993' }, { actual_cny: 'NaN' }, { reserved_cny: '-1' },
      { ledger_key: ' ' }, { ledger_key: 1 }].map(overrides => ({ charges: [{ source_task_id: 1, order_id: '7', actual_cny: null, ...overrides }] })),
    { charges: [{ source_task_id: 1, order_id: '7', actual_cny: '1' }, { source_task_id: 1, order_id: '7', actual_cny: '1' }] },
    { charges: ['7', '8'].map(order_id => ({ source_task_id: 1, order_id, actual_cny: null, ledger_key: 'same' })) },
  ].map(row => ({ 1: { a: { limit_cny: '1', source_task_ids: [1], ...row } } })),
].map(value => ({ value })))('rejects invalid saved accounting %#', ({ value }) => { expect(() => parseUpscaleBatches(value)).toThrow() })

it('retains the highest unresolved quote and refuses inconsistent evidence for an order', () => {
  const original = { source_task_id: 1, order_id: '7', actual_cny: null, reserved_cny: '1', ledger_key: 'k' }
  expect(mergeCharges([original], [{ ...original, reserved_cny: '0.50' }])).toEqual([original])
  expect(mergeCharges([original], [{ ...original, reserved_cny: '2' }])[0]?.reserved_cny).toBe('2')
  expect(() => mergeCharges([original], [{ ...original, source_task_id: 2 }])).toThrow('Conflicting')
  expect(() => mergeCharges([original], [{ ...original, ledger_key: 'other' }])).toThrow('Conflicting')
  const paid = { ...original, actual_cny: '1.01' }
  expect(() => mergeCharges([paid], [{ ...paid, actual_cny: '1.02' }])).toThrow('Conflicting')
  expect(mergeCharges([paid], [{ ...paid, actual_cny: '1.010' }])[0]?.actual_cny).toBe('1.010')
})

it('does not release a pending order when its source, local receipt, currency, or amount cannot be verified', async () => {
  const ledger = await bench()
  const { record } = await ledger.begin({ idempotencyKey: 'k', method: 'video_upscale', scriptId: 1, upscaleSourceTaskId: 1, upscaleBatchId: 'a',
    requestSha256: 'sha256:k', quoteUnit: 'CNY', quotedAmount: '2' })
  const batch = { source_task_ids: [1], limit_cny: '9' }
  expect(upscaleBalance(1, 'a', batch, []).remaining_cny).toBe('9.00')
  const line = { source_task_id: 1, order_id: '7', actual_cny: null, ledger_key: 'k' }
  const balance = (observations: UpscaleCharge[], rows: JubianLedgerRecord[]) => upscaleBalance(1, 'a', { ...batch, charges: observations }, rows)
  expect(balance([line], [record]).reserved_cny).toBe('2.00')
  expect(balance([{ ...line, reserved_cny: '3' }], [record]).reserved_cny).toBe('3.00')
  expect(balance([{ ...line, actual_cny: '0.225' }], [record])).toMatchObject({ reserved_cny: '0.00', remaining_cny: '8.775' })
  for (const patch of [{ script_id: 2 }, { method: 'generate' as const }, { upscale_source_task_id: 2 }, { upscale_batch_id: 'b' }]) {
    expect(balance([line], [{ ...record, ...patch } as JubianLedgerRecord]).remaining_cny).toBeNull()
  }
  for (const patch of [{ method: 'generate' as const }, { upscale_source_task_id: 2 }, { quote_unit: 'USD' }, { quoted_amount: null }, { quoted_amount: '0' }]) {
    expect(balance([], [{ ...record, ...patch } as JubianLedgerRecord]).remaining_cny).toBeNull()
  }
  expect(balance([line], []).remaining_cny).toBeNull()
  expect(balance([{ ...line, reserved_cny: '0' }], []).remaining_cny).toBeNull()
  expect(balance([], [{ ...record, outcome: 'not_sent' }]).remaining_cny).toBe('9.00')
  expect(balance([], [{ ...record, quoted_amount: '10' }]).remaining_cny).toBe('0.00')
  expect(balance([line], [{ ...record, quote_unit: 'USD' }]).remaining_cny).toBeNull()
  const check = (quote: { unit?: string; amount?: string }, count: number, lines: UpscaleCharge[] = [], rows: JubianLedgerRecord[] = []) =>
    checkUpscale({ a: { ...batch, charges: lines } }, 1, 1, rows, quote, count)
  for (const quote of [{}, { unit: 'CNY' }, { unit: 'CNY', amount: '0' }]) expect(check(quote, 1).status).toBe('refused')
  expect(check({}, 2).status).toBe('refused')
  expect(check({}, 1, [line]).reason).toContain('未定额')
  expect(check({}, 1, [], [record]).reason).toContain('原视频已有')
})

it('blocks unexplained history in the base ledger while preserving production limits for unaffected projects', async () => {
  const ledger = await bench()
  const before = await readProjectBudget(ledger, script_id)
  await updateUpscaleBatchBudget(ledger, { ...scope, expected_revision: before.revision })
  await ledger.begin({ idempotencyKey: 'unattributed', method: 'image_generate', requestSha256: 'unknown' })
  expect(await checkBudget({ ledger, method: 'video_upscale', scriptId: script_id, upscaleSourceTaskId: 1101722, quote: { amount: '1', unit: 'CNY' } }))
    .toMatchObject({ status: 'refused' })
  const other = await bench()
  await writeFile(join(other.root, 'authorization.json'), JSON.stringify({ version: 1, projects: { '7241': { limit: '100', unit: 'USD' } },
    upscale_batches: { '7241': { [batch_id]: { limit_cny: '9', source_task_ids } } } }))
  expect(await checkBudget({ ledger: other, method: 'video_upscale', scriptId: script_id, upscaleSourceTaskId: 1101722, quote: { amount: '1', unit: 'CNY' } }))
    .toMatchObject({ status: 'refused' })
})

it('reconciles an older batch without receipt fields and respects an independently observed unknown video send', async () => {
  const ledger = await bench()
  await expect(reconcileUpscaleBatchCharges(ledger, { script_id, batch_id, charges: [] })).rejects.toThrow('missing')
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({
    version: 1, projects: {}, upscale_batches: { [script_id]: { [batch_id]: { limit_cny: '9', source_task_ids } } },
  }))
  const observed = new JubianLedger({ root: ledger.root, defaultLimitCents: () => 10000, unpricedVideoKeys: async () => ['unknown-native-send'] })
  const updated = await reconcileUpscaleBatchCharges(observed, { script_id, batch_id, charges })
  expect(updated).toMatchObject({ accounting_complete: false, remaining_cents: null, upscale_batches: [{ remaining_cny: '6.55' }] })
  const decision = await checkBudget({ ledger: observed, method: 'video_upscale', scriptId: script_id,
    upscaleSourceTaskId: 1101722, quote: { amount: '1.60', unit: 'CNY' } })
  expect(decision.status).toBe('refused')
})

it('transfers an old quote only when a source-matched cloud order exactly matches its stored accepted response digest', async () => {
  const ledger = await bench()
  // Exact legacy response serialization for a synthetic provider order.
  const receipt = 'sha256:6d792772378b7ab71de61fd85443baff2ee0f0627c0e9b85e3425cc109e0c5cc'
  const add = async (key: string, digest: string) => {
    await ledger.begin({ idempotencyKey: key, method: 'video_upscale', scriptId: script_id,
      requestSha256: 'sha256:req', quotedAmount: '1.50', quoteUnit: 'CNY' })
    await ledger.settle(key, { outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: digest })
  }
  await add('legacy-order', receipt)
  await add('unrelated', 'sha256:other-provider-response')
  const before = await readProjectBudget(ledger, script_id)
  const order = { source_task_id: 1101725, order_id: '7000001', actual_cny: null, reserved_cny: '2.20' }
  const pending = await updateUpscaleBatchBudget(ledger, { ...scope, expected_revision: before.revision, charges: [order] })
  expect(pending).toMatchObject({ settled_cents: 150, upscale_batches: [{ actual_cny: '0.00', reserved_cny: '2.20' }] })
  const cash = { ...order, actual_cny: '0.275', ledger_key: 'legacy-order' }
  const settled = await reconcileUpscaleBatchCharges(ledger, { script_id, batch_id, charges: [cash] })
  expect(settled).toMatchObject({ settled_cents: 150, upscale_batches: [{ actual_cny: '0.275', reserved_cny: '0.00' }] })
  const preexisting = (await ledger.records()).filter(row => row.idempotency_key === 'legacy-order')
  const scoped = preexisting.map(row => ({ ...row, upscale_batch_id: batch_id, upscale_source_task_id: order.source_task_id }))
  const projected = (rows: JubianLedgerRecord[]) => upscaleBalance(script_id, batch_id, { ...scope, charges: [order] }, rows)
  expect(projected(scoped)).toMatchObject({ reserved_cny: '2.20', remaining_cny: '6.80' })
  expect(projected(scoped.map(row => ({ ...row, upscale_batch_id: 'different' }))).remaining_cny).toBeNull()
  expect(projected(scoped.map(row => ({ ...row, upscale_source_task_id: 2 }))).remaining_cny).toBeNull()
  const mismatchedKey = { ...cash, ledger_key: 'unrelated' }
  expect(upscaleBalance(script_id, batch_id, { ...scope, charges: [mismatchedKey] }, preexisting).accounting_complete).toBe(false)
  await add('ambiguous-same-receipt', receipt)
  const ambiguous = await readProjectBudget(ledger, script_id)
  expect(ambiguous).toMatchObject({ settled_cents: 450, upscale_batches: [{ accounting_complete: false, remaining_cny: null }] })
})
