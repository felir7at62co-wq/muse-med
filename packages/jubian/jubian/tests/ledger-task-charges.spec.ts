/** Actual charges: requests link to the tasks they created, and a finished task's real cost settles the request. */
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JubianLedger, actualCharge, checkBudget, readProjectBudget } from '../src/index.ts'

let root: string
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'jubian-charges-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

async function paid(ledger: JubianLedger, key: string, amount?: string): Promise<void> {
  await ledger.begin({ idempotencyKey: key, method: 'image_generate', requestSha256: `sha256:${key}`, scriptId: 2708,
    ...(amount === undefined ? {} : { quotedAmount: amount, quoteUnit: 'CNY' }) })
  await ledger.settle(key, { httpStatus: 200, applicationCode: 0, responseSha256: 'sha256:r', outcome: 'accepted' })
}

async function lines(): Promise<Array<Record<string, unknown>>> {
  const day = new Date().toISOString().slice(0, 10)
  return (await readFile(join(root, `${day}.ndjson`), 'utf8')).trim().split('\n')
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

describe('task charges', () => {
  it('links tasks once per ID and reports nothing for an unknown key', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'image-1', '0.41')
    expect(await ledger.linkTasks('missing', [7])).toBeUndefined()
    expect((await ledger.linkTasks('image-1', [7, 7]))?.task_ids).toEqual([7])
    expect((await ledger.linkTasks('image-1', [7]))?.task_ids).toEqual([7])
    expect((await ledger.linkTasks('image-1', [8, 7]))?.task_ids).toEqual([7, 8])
    expect((await lines()).filter(line => line.phase === 'task').map(line => line.task_ids)).toEqual([[7], [8]])
    await expect(ledger.linkTasks('image-1', [])).rejects.toThrow('positive integers')
    await expect(ledger.linkTasks('image-1', [0])).rejects.toThrow('positive integers')
  })

  it('records a finished task charge for its only owner and settles the request at that charge', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'image-1', '0.41')
    await paid(ledger, 'unlinked', '0.41')
    await ledger.linkTasks('image-1', [7])
    expect(await ledger.recordTaskCharges([])).toEqual([])
    const written = await ledger.recordTaskCharges([{ task_id: 7, amount: '0.135' }, { task_id: 7, amount: '0.135' },
      { task_id: 99, amount: '1' }])
    expect(written).toEqual([{ idempotency_key: 'image-1', task_id: 7, amount: '0.135',
      observed_at: expect.any(String) as string }])
    expect(await ledger.recordTaskCharges([{ task_id: 7, amount: '0.135' }])).toEqual([])
    const record = await ledger.find('image-1')
    expect(record?.task_charges).toEqual([{ task_id: 7, amount: '0.135', observed_at: expect.any(String) as string }])
    expect(actualCharge(record!)).toEqual({ amount: '0.135', unit: 'CNY', task_ids: [7] })
    expect(await readProjectBudget(ledger, 2708)).toMatchObject({ settled_cents: 55, reserved_cents: 0 })
  })

  it('replaces a task charge read again with a new amount', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'video-1', '14.97')
    await ledger.linkTasks('video-1', [5])
    await ledger.recordTaskCharges([{ task_id: 5, amount: '0' }])
    await ledger.recordTaskCharges([{ task_id: 5, amount: '14.34' }])
    expect((await ledger.find('video-1'))?.task_charges)
      .toEqual([{ task_id: 5, amount: '14.34', observed_at: expect.any(String) as string }])
  })

  it('leaves a task claimed by two requests unsettled', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'pack-a', '2.16')
    await paid(ledger, 'pack-b', '2.16')
    await ledger.linkTasks('pack-a', [5])
    await ledger.linkTasks('pack-b', [5])
    expect(await ledger.recordTaskCharges([{ task_id: 5, amount: '2.09' }])).toEqual([])
    expect(await readProjectBudget(ledger, 2708)).toMatchObject({ settled_cents: 432 })
  })

  it('refuses malformed costs before reading the ledger', async () => {
    const ledger = new JubianLedger({ root })
    for (const cost of [{ task_id: 0, amount: '1' }, { task_id: 1, amount: '-1' }, { task_id: 1, amount: '1.' }]) {
      await expect(ledger.recordTaskCharges([cost])).rejects.toThrow('nonnegative decimal amounts')
    }
  })

  it('sums every task of a request and waits until each has a charge', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'pack', '20')
    await ledger.linkTasks('pack', [1, 2, 3])
    await ledger.recordTaskCharges([{ task_id: 1, amount: '14' }, { task_id: 2, amount: '0.135' }])
    expect(actualCharge((await ledger.find('pack'))!)).toBeUndefined()
    expect(await readProjectBudget(ledger, 2708)).toMatchObject({ settled_cents: 2000 })
    await ledger.recordTaskCharges([{ task_id: 3, amount: '2' }])
    expect(actualCharge((await ledger.find('pack'))!)).toEqual({ amount: '16.135', unit: 'CNY', task_ids: [1, 2, 3] })
    await paid(ledger, 'whole', '3')
    await ledger.linkTasks('whole', [4])
    await ledger.recordTaskCharges([{ task_id: 4, amount: '2' }])
    const whole = (await ledger.find('whole'))!
    expect(actualCharge(whole)?.amount).toBe('2')
    const { task_ids: _linked, ...unlinked } = whole
    expect(actualCharge(unlinked)).toBeUndefined()
  })

  it('counts an unquoted request once its tasks state their real cost', async () => {
    await mkdir(root, { recursive: true })
    const authorizationPath = join(root, 'authorization.json')
    await writeFile(authorizationPath, JSON.stringify({ version: 1, projects: { '2708': { limit: '10.00', unit: 'CNY' } } }))
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'unquoted')
    const quote = { amount: '1.00', unit: 'CNY' }
    expect((await checkBudget({ ledger, method: 'image_generate', scriptId: 2708, quote, authorizationPath })).status)
      .toBe('refused')
    await ledger.linkTasks('unquoted', [9])
    await ledger.recordTaskCharges([{ task_id: 9, amount: '0.50' }])
    expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708, quote, authorizationPath }))
      .toMatchObject({ status: 'authorized', settledCents: 50, reservedCents: 0 })
  })

  it('ignores task lines of an earlier record identity and rejects malformed task lines', async () => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'image-1', '0.41')
    const day = join(root, `${new Date().toISOString().slice(0, 10)}.ndjson`)
    const write = async (line: Record<string, unknown>) => { await appendFile(day, `${JSON.stringify(line)}\n`) }
    await write({ phase: 'task', record_id: 'jub_other', idempotency_key: 'image-1', task_ids: [3] })
    await write({ phase: 'billed', record_id: 'jub_other', idempotency_key: 'image-1', task_id: 3, amount: '1',
      unit: 'CNY', observed_at: 'x' })
    expect((await ledger.find('image-1'))?.task_ids).toBeUndefined()
    const { record_id } = (await ledger.find('image-1'))!
    await write({ phase: 'billed', record_id, idempotency_key: 'image-1', task_id: 3, amount: '1', unit: 'CNY', observed_at: 'x' })
    await expect(ledger.find('image-1')).rejects.toThrow('invalid task charge')
  })

  it.each([['3'], [], 'three'])('rejects a task line naming %j', async (taskIds) => {
    const ledger = new JubianLedger({ root })
    await paid(ledger, 'image-2', '0.41')
    const { record_id } = (await ledger.find('image-2'))!
    await appendFile(join(root, `${new Date().toISOString().slice(0, 10)}.ndjson`),
      `${JSON.stringify({ phase: 'task', record_id, idempotency_key: 'image-2', task_ids: taskIds })}\n`)
    await expect(ledger.find('image-2')).rejects.toThrow('invalid task IDs')
  })
})
