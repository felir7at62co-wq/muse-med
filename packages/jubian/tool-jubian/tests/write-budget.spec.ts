import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { fixtureHistoryClient } from './fixtures/history-write-client.ts'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { afterEach, expect, it, vi } from 'vitest'
import { acceptedWriteResponse, bodyHash, requireArguments, writeUnderLedger } from '../src/write.ts'

const temporary: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(temporary.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('blocks a new write before building its body or reserving budget in historical mode', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-history-ledger-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root })
  const client = fixtureHistoryClient()
  vi.stubEnv('MUSE_JUBIAN_HISTORY_READ_ONLY', '1')
  const prepare = vi.fn(() => ({ name: 'fixture' }))
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 200 }, response_sha256: null, data: null }))
  await expect(writeUnderLedger(client, ledger, 'history-write', 'storyboard_save', prepare, send))
    .rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  expect(prepare).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(await ledger.find('history-write')).toBeUndefined()
})

it.each(['already-aborted', 'aborted-during-preparation'] as const)
('refuses an image recovery without Host evidence when %s', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-recovery-race-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
  const payload = { name: 'same' }, key = 'recovery-race'
  const abort = async () => {
    const { record } = await ledger.begin({ idempotencyKey: key, method: 'image_generate', scriptId: 2708,
      requestSha256: bodyHash(payload), quotedAmount: '1.00', quoteUnit: 'CNY' })
    await ledger.settle(key, { httpStatus: null, applicationCode: null, responseSha256: null, outcome: 'unknown' })
    await ledger.preDispatchAbort({ recordId: record.record_id, idempotencyKey: key, method: 'image_generate',
      requestSha256: bodyHash(payload), actor: 'fixture-owner', guardEvidenceSha256: 'a'.repeat(64),
      reconciliationEvidenceSha256: 'b'.repeat(64) })
  }
  if (scenario === 'already-aborted') await abort()
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 200 },
    response_sha256: null, data: null }))
  await expect(writeUnderLedger(fixtureHistoryClient(), ledger, key, 'image_generate', async () => {
    if (scenario === 'aborted-during-preparation') await abort()
    return payload
  }, send, () => ({ scriptId: 2708, amount: '1.00', unit: 'CNY' })))
    .rejects.toThrow(scenario === 'already-aborted' ? 'matching Host recovery evidence' : 'Recovery state changed')
  expect(send).not.toHaveBeenCalled()
  expect(await ledger.find(key)).toMatchObject({ outcome: 'not_sent' })
})

it('requires one storyboard-create body while accepting inline or file-backed requests', () => {
  expect(() => { requireArguments('jubian_storyboard', { method: 'create' }) }).toThrow('body or body_path')
  expect(() => { requireArguments('jubian_storyboard', { method: 'create', body: {} }) }).not.toThrow()
  expect(() => { requireArguments('jubian_storyboard', { method: 'create', body_path: 'storyboard.json' }) }).not.toThrow()
  expect(() => { requireArguments('jubian_catalog', {}) }).not.toThrow()
})

it.each([
  { http_status: null, application_code: 200, accepted: false },
  { http_status: 199, application_code: 200, accepted: false },
  { http_status: 300, application_code: 200, accepted: false },
  { http_status: 201, application_code: 0, accepted: true },
  { http_status: 201, application_code: null, accepted: false },
])('settles only documented transport and application success %j', ({ accepted, ...transport }) => {
  expect(acceptedWriteResponse(transport)).toBe(accepted)
})

it.each(['different-method', 'different-body', 'accepted-match'])
('checks a competing claim made during body preparation: %s', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-write-racing-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root }), send = vi.fn(async () => ({
    transport: { http_status: 200, application_code: 200 }, response_sha256: null, data: null,
  }))
  const result = writeUnderLedger(fixtureHistoryClient(), ledger, 'racing', 'storyboard_save', async () => {
    await ledger.begin({ idempotencyKey: 'racing', method: scenario === 'different-method' ? 'asset_remove' : 'storyboard_save',
      requestSha256: bodyHash(scenario === 'different-body' ? { name: 'other' } : { name: 'same' }) })
    if (scenario === 'accepted-match') await ledger.settle('racing', {
      httpStatus: 200, applicationCode: 200, responseSha256: 'sha256:recorded', outcome: 'accepted',
    })
    return { name: 'same' }
  }, send)
  if (scenario === 'accepted-match') {
    expect(await result).toEqual({ replayed: true, outcome: 'accepted', response_sha256: 'sha256:recorded', data: null,
      budget: { status: 'not_rechecked', reason: '', project_accounting: null,
        this_submission: { reservation: { status: 'not_required' }, provider_billing: 'not_observed' } } })
  } else await expect(result).rejects.toThrow('different write')
  expect(send).not.toHaveBeenCalled()
})

it('verifies a body-only replay and persists complete quote metadata for a fresh paid write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-write-quote-metadata-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 200 },
    response_sha256: 'sha256:response', data: { accepted: true } }))
  const authorizationPath = join(root, 'reviewed-authorization.json')
  await writeFile(authorizationPath, JSON.stringify({ version: 1, projects: { '2708': { limit: '10.00', unit: 'CNY' } } }))
  await ledger.begin({ idempotencyKey: 'body-only', method: 'storyboard_save', requestSha256: bodyHash({ name: 'ready' }) })
  expect(await writeUnderLedger(fixtureHistoryClient(), ledger, 'body-only', 'storyboard_save', () => ({ name: 'ready' }), send,
    undefined, { verifyReplayBody: true })).toMatchObject({ replayed: true, outcome: 'unknown' })
  await writeUnderLedger(fixtureHistoryClient(), ledger, 'priced', 'image_generate', () => ({ name: 'ready' }), send,
    () => ({ scriptId: 2708, amount: '1.00', unit: 'CNY', standardId: 123, observedAt: '2026-10-06T00:00:00Z' }),
    { authorizationPath })
  expect(await ledger.find('priced')).toMatchObject({ script_id: 2708, quoted_amount: '1.00',
    quote_unit: 'CNY', quote_standard_id: 123, quote_observed_at: '2026-10-06T00:00:00Z' })
  expect(send).toHaveBeenCalledOnce()
})

it('does not record or send a paid write when this user has no project grant', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-ungranted-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root: join(root, 'ledger') })
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 0 },
    response_sha256: null, data: {} }))
  await expect(writeUnderLedger(fixtureHistoryClient(), ledger, 'new-image', 'image_generate', () => ({}), send,
    () => ({ scriptId: 2708, amount: '1.00', unit: 'CNY' })))
    .rejects.toThrow('authorization.json')
  expect(send).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it('keeps provider rejection response evidence while leaving its paid outcome unknown', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-rejected-response-'))
  temporary.push(root)
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
  const digest = `sha256:${'a'.repeat(64)}`
  const send = vi.fn(async (): Promise<never> => {
    throw new JubianError('CONTRACT_CHANGED', 'provider rejected the request', {
      httpStatus: 200, applicationCode: 500, responseSha256: digest,
    })
  })
  await expect(writeUnderLedger(fixtureHistoryClient(), ledger, 'rejected-image', 'image_generate', () => ({ assetName: 'candidate' }),
    send, () => ({ scriptId: 2708, amount: '0.12', unit: 'CNY' }))).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(send).toHaveBeenCalledOnce()
  expect(await ledger.find('rejected-image')).toMatchObject({
    outcome: 'unknown', http_status: 200, application_code: 500, response_sha256: digest,
  })
})

it('awaits an external authorization check before reserving or sending a paid write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-external-authorization-'))
  temporary.push(root)
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '1.00', unit: 'CNY' },
  } }))
  const ledger = new JubianLedger({ root: ledgerRoot })
  let authorized = false
  const send = vi.fn(async () => {
    expect(authorized).toBe(true)
    return { transport: { http_status: 200, application_code: 0 }, response_sha256: null, data: {} }
  })
  await writeUnderLedger(fixtureHistoryClient(), ledger, 'authorized-image', 'image_generate', () => ({ name: 'ready' }), send,
    () => ({ scriptId: 2708, amount: '1.00', unit: 'CNY' }), {
      beforeReserve: async () => { await Promise.resolve(); authorized = true },
    })
  expect(send).toHaveBeenCalledOnce()
})

it('allows only one of two overlapping paid keys at the remaining limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-concurrent-'))
  temporary.push(root)
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '1.00', unit: 'CNY', estimates: { storyboard_native_submit: '1.00' } },
  } }))
  const ledger = new JubianLedger({ root: ledgerRoot })
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 0 },
    response_sha256: null, data: {} }))
  let entered = 0
  let release!: () => void
  const bothReady = new Promise<void>((resolve) => { release = resolve })
  const submit = (key: string) => writeUnderLedger(fixtureHistoryClient(), ledger, key, 'storyboard_native_submit',
    async () => { if (++entered === 2) release(); await bothReady; return { isGenerate: 1 } },
    send, () => ({ scriptId: 2708 }))
  const results = await Promise.allSettled([submit('a'), submit('b')])
  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(send).toHaveBeenCalledTimes(1)
  expect(await ledger.records()).toHaveLength(1)
})

it('reserves operator estimates across separate paid calls instead of losing their cost', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-estimate-'))
  temporary.push(root)
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '2.00', unit: 'CNY', estimates: { storyboard_native_submit: '1.00' } },
  } }))
  const ledger = new JubianLedger({ root: ledgerRoot })
  const send = vi.fn(async () => ({ transport: { http_status: 200, application_code: 0 },
    response_sha256: null, data: {} }))
  const submit = (key: string) => writeUnderLedger(fixtureHistoryClient(), ledger, key, 'storyboard_native_submit',
    () => ({ isGenerate: 1 }), send, () => ({ scriptId: 2708 }))
  await submit('first')
  await submit('second')
  await expect(submit('third')).rejects.toThrow()
  expect(send).toHaveBeenCalledTimes(2)
  expect((await ledger.records()).map(row => [row.quoted_amount, row.quote_unit]))
    .toEqual([['1.00', 'CNY'], ['1.00', 'CNY']])
})
