import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { JubianLedger } from '../src/ledger.ts'
import { checkBudget, readEpisodeVideoLimits, readEpisodeVideoReservations, readProjectBudget,
  updateEpisodeVideoBudget, updateProjectBudget } from '../src/budget.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function bench() {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-update-'))
  roots.push(root)
  return new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
}

it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])('refuses an unusable remote project identity %s', async (script_id) => {
  const ledger = await bench()
  await expect(readProjectBudget(ledger, script_id)).rejects.toThrow('positive safe integer')
  await expect(updateProjectBudget(ledger, { script_id, limit_cents: 0, expected_revision: '',
    authorization: { kind: 'settings', reference: 'ui', text: 'Budget' } })).rejects.toThrow('positive safe integer')
})

it('reports an unconfigured project without treating its absent cap as zero', async () => {
  const configured = await bench(), ledger = new JubianLedger({ root: configured.root })
  expect(await readProjectBudget(ledger, 2708)).toMatchObject({ source: 'unconfigured', limit_cents: null, remaining_cents: null })
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: {} }))
  expect(await readProjectBudget(ledger, 2708)).toMatchObject({ source: 'unconfigured', limit_cents: null, remaining_cents: null })
})

it('reports an uncapped project with no ceiling or remaining amount', async () => {
  const ledger = await bench(), manual = new JubianLedger({ root: ledger.root })
  expect(await readProjectBudget(ledger, 2708)).toMatchObject({ source: 'uncapped', limit_cents: null, remaining_cents: null,
    unit: 'CNY', accounting_complete: true })
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2709': { limit: '100.00', unit: 'CNY' } } }))
  const uncapped = await readProjectBudget(ledger, 2708)
  expect(uncapped).toMatchObject({ source: 'uncapped', limit_cents: null, remaining_cents: null })
  expect((await readProjectBudget(manual, 2708)).revision).not.toBe(uncapped.revision)
  expect(await readProjectBudget(ledger, 2709)).toMatchObject({ source: 'project', limit_cents: 10000, remaining_cents: 10000 })
})

it('refuses changing a ceiling while an attributed charge lacks its currency', async () => {
  const ledger = await bench()
  await ledger.begin({ idempotencyKey: 'no-currency', method: 'image_generate', scriptId: 2708,
    requestSha256: 'sha256:legacy-quote', quotedAmount: '1.00' })
  const before = await readProjectBudget(ledger, 2708)
  expect(before).toMatchObject({ accounting_complete: false, remaining_cents: null })
  // An uncapped project is not compared against its ledger, so only the ceiling change waits for reconciliation.
  expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
    quote: { amount: '1.00', unit: 'CNY' } })).toMatchObject({ status: 'authorized' })
  expect(await checkBudget({ ledger: new JubianLedger({ root: ledger.root }), method: 'image_generate', scriptId: 2708,
    quote: { amount: '1.00', unit: 'CNY' } })).toMatchObject({ status: 'refused' })
  await expect(updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'ui', text: 'Budget' } })).rejects.toThrow('currency is unresolved')
  expect(await ledger.records()).toHaveLength(1)
})

it('propagates an unreadable authorization file instead of interpreting it as absent', async () => {
  const ledger = await bench()
  await mkdir(join(ledger.root, 'authorization.json'))
  await expect(readProjectBudget(ledger, 2708)).rejects.toMatchObject({ code: 'EISDIR' })
})

it.each(['authorization.json', '.authorization.lock'])('refuses a symlink at %s without changing its target', async (name) => {
  const ledger = await bench(), before = await readProjectBudget(ledger, 2708)
  const target = join(ledger.root, 'target.json')
  await writeFile(target, 'preserved')
  await symlink(target, join(ledger.root, name))
  await expect(updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'ui', text: 'Budget' } })).rejects.toThrow('regular file')
  expect(await readFile(target, 'utf8')).toBe('preserved')
})

it('refuses malformed approval history without rewriting an otherwise valid authorization', async () => {
  const ledger = await bench(), path = join(ledger.root, 'authorization.json')
  const original = JSON.stringify({ version: 1, projects: {
    '2708': { limit: '4000', unit: 'CNY', authorization_history: 'corrupt' },
  } })
  await writeFile(path, original)
  const before = await readProjectBudget(ledger, 2708)
  await expect(updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'ui', text: 'Budget' } })).rejects.toThrow('authorization_history')
  expect(await readFile(path, 'utf8')).toBe(original)
})

it('updates one authorized project immediately without changing other projects, spend, reservations or estimates', async () => {
  const ledger = await bench()
  await writeFile(join(ledger.root, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    '2708': { limit: '4000.00', unit: 'CNY', estimates: { storyboard_native_submit: '8.00' } },
    '2709': { limit: '100.00', unit: 'CNY', note: 'other project' },
  } }))
  const accepted = await ledger.begin({ idempotencyKey: 'paid', method: 'image_generate', scriptId: 2708,
    requestSha256: 'sha256:accepted', quotedAmount: '100.00', quoteUnit: 'CNY' })
  await ledger.settle('paid', { httpStatus: 200, applicationCode: 200,
    responseSha256: 'sha256:response', outcome: 'accepted' })
  await ledger.begin({ idempotencyKey: 'pending', method: 'storyboard_native_submit', scriptId: 2708,
    requestSha256: 'sha256:pending', quotedAmount: '8.00', quoteUnit: 'CNY' })
  const before = await readProjectBudget(ledger, 2708)
  expect(before).toMatchObject({ limit_cents: 400000, settled_cents: 10000, reserved_cents: 800 })
  const updated = await updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000,
    expected_revision: before.revision, authorization: { kind: 'user-message', reference: 'session/message', text: '项目预算调整为5000元' } })
  expect(updated).toMatchObject({ limit_cents: 500000, settled_cents: 10000, reserved_cents: 800 })
  expect(await readProjectBudget(ledger, 2708)).toEqual(updated)
  expect(await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708 })).toMatchObject({ status: 'authorized', limitCents: 500000 })
  expect(await readProjectBudget(ledger, 2710)).toMatchObject({ limit_cents: null, source: 'uncapped' })
  const document: unknown = JSON.parse(await readFile(join(ledger.root, 'authorization.json'), 'utf8'))
  expect(document).toMatchObject({ projects: {
    '2708': { estimates: { storyboard_native_submit: '8.00' } },
    '2709': { limit: '100.00', unit: 'CNY', note: 'other project' },
  } })
  expect(await ledger.find('paid')).toMatchObject({ record_id: accepted.record.record_id, outcome: 'accepted' })
})

it('rejects stale concurrent updates and limits below accounted spend', async () => {
  const ledger = await bench()
  const before = await readProjectBudget(ledger, 2708)
  const input = { script_id: 2708, expected_revision: before.revision,
    authorization: { kind: 'settings' as const, reference: 'settings-ui', text: 'User submitted budget' } }
  const updates = await Promise.allSettled([updateProjectBudget(ledger, { ...input, limit_cents: 500000 }),
    updateProjectBudget(ledger, { ...input, limit_cents: 600000 })])
  expect(updates.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(updates.filter(result => result.status === 'rejected')).toHaveLength(1)
  await ledger.begin({ idempotencyKey: 'reserved', method: 'image_generate', scriptId: 2708,
    requestSha256: 'sha256:reserved', quotedAmount: '20.00', quoteUnit: 'CNY' })
  const current = await readProjectBudget(ledger, 2708)
  await expect(updateProjectBudget(ledger, { ...input, expected_revision: current.revision, limit_cents: 1000 }))
    .rejects.toThrow('settled and reserved')
  expect(await readProjectBudget(ledger, 2708)).toEqual(current)
})

it('fails closed on invalid authorization, unsupported units and malformed files', async () => {
  const ledger = await bench()
  const current = await readProjectBudget(ledger, 2708)
  await expect(updateProjectBudget(ledger, { script_id: 2708, expected_revision: current.revision, limit_cents: -1,
    authorization: { kind: 'settings', reference: 'settings-ui', text: 'Budget' } })).rejects.toThrow()
  await expect(updateProjectBudget(ledger, { script_id: 2708, expected_revision: current.revision, limit_cents: 500000,
    authorization: { kind: 'user-message', reference: '', text: '' } })).rejects.toThrow('authorization')
  await writeFile(join(ledger.root, 'authorization.json'), '{bad')
  await expect(readProjectBudget(ledger, 2708)).rejects.toThrow('JSON')
})

it.each([{ version: 1, projects: [] }, { version: 1, projects: { '2708': [] } },
  { version: 1, projects: { '2708': null } }, { version: 1, projects: { '2708': { limit: '4000', unit: 'CNY', estimates: [] } } }])
('refuses invalid stored authorization before replacing any bytes: %j', async (document) => {
  const ledger = await bench()
  const path = join(ledger.root, 'authorization.json'), original = JSON.stringify(document)
  await writeFile(path, original)
  await expect(readProjectBudget(ledger, 2708)).rejects.toThrow()
  await expect(updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: 'stale',
    authorization: { kind: 'settings', reference: 'ui', text: 'User submitted budget' } })).rejects.toThrow()
  expect(await readFile(path, 'utf8')).toBe(original)
})

it('serializes a budget reduction behind an in-flight reservation from another instance of the same ledger', async () => {
  const ledger = await bench(), other = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
  const before = await readProjectBudget(ledger, 2708)
  let release: () => void = () => {}, started: () => void = () => {}
  const hold = new Promise<void>((resolve) => { release = resolve })
  const admitted = new Promise<void>((resolve) => { started = resolve })
  const claim = other.beginChecked('parallel-claim', async () => {
    started(); await hold
    return { idempotencyKey: 'parallel-claim', method: 'image_generate', scriptId: 2708,
      requestSha256: 'sha256:parallel', quotedAmount: '20.00', quoteUnit: 'CNY' }
  })
  await admitted
  const edit = updateProjectBudget(ledger, { script_id: 2708, limit_cents: 1000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'ui', text: 'User submitted 10 CNY' } })
  const outcome = Promise.allSettled([claim, edit])
  release()
  const results = await outcome
  expect(results[0]?.status).toBe('fulfilled')
  expect(results[1]?.status).toBe('rejected')
  if (results[1]?.status === 'rejected') expect(results[1].reason).toHaveProperty('message', 'Budget cannot be lower than settled and reserved spend')
  expect(await readProjectBudget(ledger, 2708)).toMatchObject({ source: 'uncapped', limit_cents: null, reserved_cents: 2000 })
})

it('does not remove another budget writer lock or overwrite an unresolved unknown reservation', async () => {
  const ledger = await bench(), before = await readProjectBudget(ledger, 2708)
  const lock = join(ledger.root, '.authorization.lock')
  await writeFile(lock, 'another writer')
  await expect(updateProjectBudget(ledger, { script_id: 2708, limit_cents: 500000, expected_revision: before.revision,
    authorization: { kind: 'settings', reference: 'ui', text: 'Budget' } })).rejects.toMatchObject({ code: 'EEXIST' })
  expect(await readFile(lock, 'utf8')).toBe('another writer')
})

it.each([
  { limits: [], error: 'Invalid episode video budgets' },
  { limits: { '02708': { '20': 100 } }, error: 'Invalid episode video budget project' },
  { limits: { '2708': [] }, error: 'Invalid episode video budget project' },
  { limits: { '2708': { '020': 100 } }, error: 'Invalid episode video budget entry' },
  { limits: { '2708': { '20': -1 } }, error: 'Invalid episode video budget entry' },
])('rejects an invalid persisted episode budget without replacing it: $limits', async ({ limits, error }) => {
  const ledger = await bench(), path = join(ledger.root, 'authorization.json')
  const original = JSON.stringify({ version: 1, projects: {}, episode_video_limits: limits })
  await writeFile(path, original)
  await expect(readEpisodeVideoLimits(ledger)).rejects.toThrow(error)
  expect(await readFile(path, 'utf8')).toBe(original)
})

it('counts the native and reconciled legacy orders for the requested episode only', async () => {
  const ledger = await bench()
  await ledger.begin({ idempotencyKey: 'native', method: 'storyboard_native_submit', scriptId: 2708,
    videoEpisodeId: 20, requestSha256: 'sha256:native', quotedAmount: '8.00', quoteUnit: 'CNY' })
  await ledger.begin({ idempotencyKey: 'legacy', method: 'storyboard_generate', scriptId: 2708,
    requestSha256: 'sha256:legacy', quotedAmount: '1.00', quoteUnit: 'CNY' })
  await ledger.begin({ idempotencyKey: 'other-episode', method: 'storyboard_native_submit', scriptId: 2708,
    videoEpisodeId: 21, requestSha256: 'sha256:other-episode' })
  await ledger.begin({ idempotencyKey: 'other-project', method: 'storyboard_generate', scriptId: 2709,
    requestSha256: 'sha256:other-project' })
  await ledger.begin({ idempotencyKey: 'other-method', method: 'image_generate', scriptId: 2708,
    requestSha256: 'sha256:other-method' })
  const lookedUp: string[] = []
  await expect(readEpisodeVideoReservations(ledger, 2708, [20], async (record) => {
    lookedUp.push(record.idempotency_key)
    return 20
  })).resolves.toEqual(new Map([[20, 900]]))
  expect(lookedUp).toEqual(['legacy'])
})

it('counts verified actual charges before estimates when reloading an episode budget', async () => {
  const ledger = await bench()
  await ledger.begin({ idempotencyKey: 'billed', method: 'storyboard_native_submit', scriptId: 2708,
    videoEpisodeId: 20, requestSha256: 'sha256:billed', quotedAmount: '8.00', quoteUnit: 'CNY' })
  await ledger.linkTasks('billed', [41])
  await ledger.recordTaskCharges([{ task_id: 41, amount: '12.34' }])
  const restarted = new JubianLedger({ root: ledger.root })
  await expect(readEpisodeVideoReservations(restarted, 2708, [20])).resolves.toEqual(new Map([[20, 1234]]))
})

it('refuses an unmatched old video order until reconciled', async () => {
  const ledger = await bench()
  await ledger.begin({ idempotencyKey: 'legacy', method: 'storyboard_generate',
    requestSha256: 'sha256:legacy', quotedAmount: '8.00', quoteUnit: 'CNY' })
  await expect(readEpisodeVideoReservations(ledger, 2708, [20], async () => 20)).rejects.toThrow('未核实分集归属')
})

it.each([['USD', '8.00'], ['CNY', String(Number.MAX_SAFE_INTEGER)], ['CNY', undefined]] as const)(
  'refuses a same-episode reservation that is %s %s and cannot be used as CNY cents', async (quoteUnit, quotedAmount) => {
    const ledger = await bench()
    await ledger.begin({ idempotencyKey: 'unusable-quote', method: 'storyboard_native_submit', scriptId: 2708,
      videoEpisodeId: 20, requestSha256: 'sha256:unusable-quote', quoteUnit,
      ...(quotedAmount === undefined ? {} : { quotedAmount }) })
    await expect(readEpisodeVideoReservations(ledger, 2708, [20])).rejects.toThrow('缺少可核实的人民币预留金额')
  })

it('rejects non-exact episode budget requests and preserves unusable approval history', async () => {
  const ledger = await bench(), path = join(ledger.root, 'authorization.json')
  const original = JSON.stringify({ version: 1, projects: {}, episode_video_approval_history: {} })
  await writeFile(path, original)
  const { revision } = await readProjectBudget(ledger, 2708)
  const input = { script_id: 2708, episode_ids: [20], limit_cents: 100, expected_revision: revision,
    authorization: { kind: 'user-answer' as const, reference: 'session/answer', text: '第20集基础视频1元' } }
  for (const invalid of [
    { ...input, authorization: { ...input.authorization, kind: 'user-message' as const } },
    { ...input, episode_ids: [] },
    { ...input, episode_ids: [20, 20] },
    { ...input, episode_ids: [0] },
    { ...input, limit_cents: -1 },
  ]) {
    await expect(updateEpisodeVideoBudget(ledger, invalid)).rejects.toThrow('requires a verified human answer')
  }
  await expect(updateEpisodeVideoBudget(ledger, input)).rejects.toThrow('Invalid episode video budget approval history')
  expect(await readFile(path, 'utf8')).toBe(original)
})
