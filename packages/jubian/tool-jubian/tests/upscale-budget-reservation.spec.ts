import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianLedger, readProjectBudget, reconcileUpscaleBatchCharges, updateUpscaleBatchBudget } from '@deepseek-ai/dsh-jubian'
import { afterEach, expect, it, vi } from 'vitest'
import { writeUnderLedger } from '../src/write.ts'
import { fixtureHistoryClient } from './fixtures/history-write-client.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

it.each(['different keys for one source', 'different sources exceeding the remaining balance'])
('allows only one paid dispatch across concurrent workers with %s', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-hd-reservation-'))
  roots.push(root)
  const ledger = new JubianLedger({ root, defaultLimitCents: () => 10000 })
  const script_id = 7241, batch_id = 'EP4'
  const approval = { kind: 'user-answer' as const, reference: 'test', text: 'Project 7241, EP4, HD batch' }
  await updateUpscaleBatchBudget(ledger, { script_id, batch_id, limit_cny: '1.600001', source_task_ids: [1101722, 1101725],
    expected_revision: (await readProjectBudget(ledger, script_id)).revision, authorization: approval })
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 200 }, response_sha256: null, data: {} }))
  const submit = (source: number, key: string) => writeUnderLedger(fixtureHistoryClient(),
    new JubianLedger({ root, defaultLimitCents: () => 10000 }), key, 'video_upscale', () => ({ source }), send,
    () => ({ scriptId: script_id, amount: '1.600001', unit: 'CNY' }), { upscaleSourceTaskId: source })
  const results = await Promise.allSettled([submit(1101722, 'HD-a'), submit(scenario === 'different keys for one source' ? 1101722 : 1101725, 'HD-b')])
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(send).toHaveBeenCalledOnce()
  const [row] = await ledger.records()
  if (row?.upscale_source_task_id === undefined) throw new Error('Accepted HD intent is missing its source')
  expect(row).toMatchObject({ upscale_batch_id: batch_id, outcome: 'accepted' })
  expect(await readProjectBudget(ledger, script_id)).toMatchObject({ remaining_cents: 10000,
    upscale_batches: [{ actual_cny: '0.00', reserved_cny: '1.600001', remaining_cny: '0.00' }] })
  const paid = await reconcileUpscaleBatchCharges(ledger, { script_id, batch_id, charges: [{ source_task_id: row.upscale_source_task_id,
    order_id: '1107999', actual_cny: '0.2', ledger_key: row.idempotency_key }] })
  expect(paid).toMatchObject({ remaining_cents: 10000, upscale_batches: [{ actual_cny: '0.20', reserved_cny: '0.00', remaining_cny: '1.400001' }] })
})
