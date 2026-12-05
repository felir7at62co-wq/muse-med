/** Settling the local budget at the actual charge a finished task row states. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JubianLedger, type JubianClient, type JubianResponse } from '@deepseek-ai/dsh-jubian'
import { readTaskPage, type VideoTask } from '@deepseek-ai/dsh-jubian-api'
import { settleImageTask, settleTaskRows } from '../src/billing.ts'
import { videoMethod } from '../src/methods.ts'
import { recordedWriteBudget } from '../src/write.ts'

let root: string
let ledger: JubianLedger
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'jubian-billing-'))
  ledger = new JubianLedger({ root })
  await ledger.begin({ idempotencyKey: 'image-1', method: 'image_generate', requestSha256: 'sha256:1', scriptId: 2708,
    quotedAmount: '0.41', quoteUnit: 'CNY' })
  await ledger.settle('image-1', { httpStatus: 200, applicationCode: 0, responseSha256: 'sha256:r', outcome: 'accepted' })
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

const row = (fields: Record<string, unknown>): VideoTask => readTaskPage({ id: 7, taskType: 2, scriptId: 2708, ...fields })

function client(data: unknown): Pick<JubianClient, 'request'> {
  return { request: vi.fn(async () => ({ data }) as JubianResponse) }
}

describe('settleTaskRows', () => {
  it('records only finished rows that state a real cost', async () => {
    await ledger.linkTasks('image-1', [7, 8, 9])
    const settled = await settleTaskRows(ledger, [row({ taskStatus: 'running', realCost: '0' }),
      row({ id: 8, taskStatus: 'succeeded' }), row({ id: 9, taskStatus: ' Failed ', realCost: '0' }),
      row({ id: 10, realCost: '1' })])
    expect(settled).toEqual([{ idempotency_key: 'image-1', task_id: 9, amount: '0', unit: 'CNY',
      observed_at: expect.any(String) as string }])
  })
})

describe('task reads', () => {
  const finished = { id: 7, taskType: 20, scriptId: 2708, parentResultId: 55, taskStatus: 'succeeded', realCost: '3.50' }
  const provider = (data: Record<string, unknown>): JubianClient => ({ request: vi.fn(async ({ path }: { path: string }) =>
    ({ data: path.includes('/task/list') ? { total: 1, rows: [data] } : data }) as JubianResponse) }) as Pick<JubianClient, 'request'> as JubianClient

  it('settles the linked request from one task read and reports nothing already recorded on a list read', async () => {
    await ledger.linkTasks('image-1', [7])
    const one = await videoMethod(provider(finished), ledger, { method: 'task', task_id: 7 })
    expect(one.budget_settled).toEqual([{ idempotency_key: 'image-1', task_id: 7, amount: '3.50', unit: 'CNY',
      observed_at: expect.any(String) as string }])
    expect(await videoMethod(provider(finished), ledger, { method: 'tasks', script_id: 2708 }))
      .not.toHaveProperty('budget_settled')
    expect(await videoMethod(provider({ ...finished, realCost: '3.20' }), ledger, { method: 'tasks', script_id: 2708 }))
      .toMatchObject({ budget_settled: [{ task_id: 7, amount: '3.20' }] })
  })

  it('settles a processing task found by its original result', async () => {
    await ledger.linkTasks('image-1', [7])
    expect(await videoMethod(provider(finished), ledger,
      { method: 'tasks', script_id: 2708, task_type: 20, parent_result_id: 55 }))
      .toMatchObject({ budget_settled: [{ task_id: 7, amount: '3.50' }] })
  })
})

describe('settleImageTask', () => {
  it('links the image task and reports the actual charge its row states', async () => {
    const provider = client({ id: 7, taskType: 2, scriptId: 2708, taskStatus: 'succeeded', realCost: '0.135' })
    expect(await settleImageTask(provider, ledger, 'image-1', 7, 2708))
      .toEqual({ status: 'observed', amount: '0.135', unit: 'CNY', task_ids: [7] })
    expect(provider.request).toHaveBeenCalledWith({ method: 'GET', path: '/admin/aigc/video/task/7' })
    expect(recordedWriteBudget((await ledger.find('image-1'))!).this_submission.provider_billing)
      .toEqual({ status: 'observed', amount: '0.135', unit: 'CNY', task_ids: [7] })
  })

  it('links a running image task without reporting a charge yet', async () => {
    expect(await settleImageTask(client({ id: 7, taskType: 2, scriptId: 2708, taskStatus: 'running' }), ledger,
      'image-1', 7, 2708)).toBe('not_observed')
    expect((await ledger.find('image-1'))?.task_ids).toEqual([7])
  })

  it.each([
    ['another task', { id: 8, taskType: 2, scriptId: 2708 }],
    ['a video task', { id: 7, taskType: 1, scriptId: 2708 }],
    ['another project', { id: 7, taskType: 2, scriptId: 9 }],
  ])('links nothing when the row is %s', async (_name, data) => {
    expect(await settleImageTask(client({ ...data, taskStatus: 'succeeded', realCost: '1' }), ledger, 'image-1', 7, 2708))
      .toBe('not_observed')
    expect((await ledger.find('image-1'))?.task_ids).toBeUndefined()
  })

  it('leaves the charge unobserved when the task row cannot be read or the key has no record', async () => {
    const failing = { request: vi.fn(async () => { throw new Error('offline') }) }
    expect(await settleImageTask(failing, ledger, 'image-1', 7, 2708)).toBe('not_observed')
    expect(await settleImageTask(client({ id: 7, taskType: 2, scriptId: 2708 }), ledger, 'missing', 7, 2708))
      .toBe('not_observed')
    expect((await ledger.find('image-1'))?.task_ids).toBeUndefined()
  })
})
