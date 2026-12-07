/** The spend cap: what it counts, what it refuses, and what it never guesses. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JubianLedger, checkBudget, readAuthorization } from '../src/index.ts'
import type { JubianLedgerMethod } from '../src/index.ts'

const temporary: string[] = []

afterEach(async () => {
  await Promise.all(temporary.splice(0).map(async (dir) => { await rm(dir, { recursive: true, force: true }) }))
})

/** One ledger and its authorization file, both inside a directory this spec owns. */
async function fixture(authorization?: Record<string, unknown>): Promise<{
  ledger: JubianLedger
  authorizationPath: string
}> {
  const root = await mkdtemp(join(tmpdir(), 'jubian-budget-'))
  temporary.push(root)
  const ledgerRoot = join(root, 'ledger')
  const authorizationPath = join(ledgerRoot, 'authorization.json')
  if (authorization !== undefined) {
    await mkdir(ledgerRoot, { recursive: true })
    await writeFile(authorizationPath, JSON.stringify(authorization), 'utf8')
  }
  return { ledger: new JubianLedger({ root: ledgerRoot }), authorizationPath }
}

/** Write one settled or in-flight paid record into the ledger. */
async function record(ledger: JubianLedger, input: {
  key: string
  scriptId?: number | undefined
  amount?: string | undefined
  unit?: string | undefined
  method?: JubianLedgerMethod
  settle?: 'accepted' | 'unknown' | 'none'
}): Promise<void> {
  await ledger.begin({ idempotencyKey: input.key, method: input.method ?? 'image_generate',
    requestSha256: `sha256:${input.key}`,
    ...(input.scriptId === undefined ? {} : { scriptId: input.scriptId }),
    ...(input.amount === undefined ? {} : { quotedAmount: input.amount }),
    ...(input.unit === undefined ? {} : { quoteUnit: input.unit }) })
  if (input.settle === undefined || input.settle === 'none') return
  await ledger.settle(input.key, { httpStatus: 200, applicationCode: 0, responseSha256: 'sha256:r',
    outcome: input.settle })
}

const AUTHORIZED = { version: 1, projects: { '2708': { limit: '10.00', unit: 'CNY', note: '用户授权' } } }

describe('verified free subtitle erasure', () => {
  it('requires no authorization or automatic allowance for the verified zero quote', async () => {
    const { ledger } = await fixture()
    expect(await checkBudget({ ledger, method: 'erase_subtitle', scriptId: 2708,
      quote: { amount: '0.00', unit: 'CNY' }, verifiedFreeSubtitleErase: true }))
      .toMatchObject({ status: 'authorized', chargedAmount: '0.00', chargedUnit: 'CNY' })
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { verifiedFreeSubtitleErase: false },
    { method: 'image_generate' as const },
    { quote: { amount: '0.00', unit: 'USD' } },
    { quote: { amount: '0.01', unit: 'CNY' } },
    { scriptId: 0 },
    { scriptId: undefined },
  ])('keeps invalid free evidence subject to ordinary budget checks: %j', async (extra) => {
    const { ledger } = await fixture()
    expect(await checkBudget({ ledger, method: 'erase_subtitle', scriptId: 2708,
      quote: { amount: '0.00', unit: 'CNY' }, verifiedFreeSubtitleErase: true, ...extra }))
      .toMatchObject({ status: 'refused' })
  })

  it('retains positive integer batch validation before the free exception', async () => {
    const { ledger } = await fixture()
    await expect(checkBudget({ ledger, method: 'erase_subtitle', scriptId: 2708,
      quote: { amount: '0.00', unit: 'CNY' }, verifiedFreeSubtitleErase: true, count: 0 }))
      .rejects.toThrow('positive safe integer')
  })
})

describe('readAuthorization', () => {
  it('propagates an unreadable authorization path instead of treating it as absent', async () => {
    const { authorizationPath } = await fixture()
    await mkdir(authorizationPath, { recursive: true })
    await expect(readAuthorization(authorizationPath)).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it.each(['null', 'false', '[]'])('refuses a nonobject authorization document %s', async (contents) => {
    const { authorizationPath } = await fixture()
    await mkdir(join(authorizationPath, '..'), { recursive: true })
    await writeFile(authorizationPath, contents)
    await expect(readAuthorization(authorizationPath)).rejects.toThrow('JSON authorization object')
  })
  it('reads a version 1 authorization', async () => {
    const { authorizationPath } = await fixture(AUTHORIZED)
    const read = await readAuthorization(authorizationPath)
    expect(read?.projects['2708']?.limit).toBe('10.00')
  })

  it('treats a missing file as no authorization at all', async () => {
    const { authorizationPath } = await fixture()
    expect(await readAuthorization(authorizationPath)).toBeUndefined()
  })

  it('refuses a malformed file rather than reading it as no cap', async () => {
    const { authorizationPath, ledger } = await fixture()
    await mkdir(join(authorizationPath, '..'), { recursive: true })
    await writeFile(authorizationPath, '{ not json', 'utf8')
    await expect(readAuthorization(authorizationPath)).rejects.toThrow('不是合法 JSON')
    await expect(checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1', unit: 'CNY' }, authorizationPath })).rejects.toThrow('不是合法 JSON')
  })

  it('refuses entries whose limit or unit is unusable', async () => {
    const { authorizationPath } = await fixture({ version: 1, projects: { '2708': { limit: '', unit: 'CNY' } } })
    await expect(readAuthorization(authorizationPath)).rejects.toThrow('limit 与 unit')
  })
})

describe('checkBudget', () => {
  it.each([0, -1, 1.5])('refuses an invalid aggregate request count of %s', async (count) => {
    const { ledger } = await fixture(AUTHORIZED)
    await expect(checkBudget({ ledger, method: 'image_generate', scriptId: 2708, count }))
      .rejects.toThrow('positive safe integer')
  })

  it('refuses a non-CNY historical authorization under the uncapped policy', async () => {
    const { ledger } = await fixture({ version: 1, projects: { '2708': { limit: '10.00', unit: 'USD' } } })
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    const decision = await checkBudget({ ledger: uncapped, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1', unit: 'USD' } })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('历史授权单位 USD')
  })

  it('keeps a non-CNY historical authorization usable under manual authorization', async () => {
    const { ledger } = await fixture({ version: 1, projects: { '2708': { limit: '10.00', unit: 'USD' } } })
    expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708, quote: { amount: '1', unit: 'USD' } }))
      .toMatchObject({ status: 'authorized', limitCents: 1000, chargedUnit: 'USD' })
  })

  it.each(['one foreign currency', 'mixed currencies'])('refuses incompatible historical accounting: %s', async (scenario) => {
    const { ledger } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'usd', scriptId: 2708, amount: '1', unit: 'USD', settle: 'accepted' })
    if (scenario === 'mixed currencies') {
      await record(ledger, { key: 'cny', scriptId: 2708, amount: '1', unit: 'CNY', settle: 'accepted' })
    }
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1', unit: 'CNY' } })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('单位不一致')
  })

  it('explains the native submission estimate requirement when no price evidence exists', async () => {
    const { ledger } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708 })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('estimate_basis')
  })
  it('refuses a paid call while no authorization exists', async () => {
    const { ledger, authorizationPath } = await fixture()
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('authorization.json')
    expect(decision.reason).toContain('不会提交')
  })

  it('sends a project without a saved budget uncapped, charging its positive quote', async () => {
    const { ledger, authorizationPath } = await fixture()
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    const decision = await checkBudget({ ledger: uncapped, method: 'storyboard_native_submit', scriptId: 2708,
      quote: { amount: '0.50', unit: 'CNY' }, authorizationPath })
    expect(decision).toEqual({ status: 'authorized', reason: '', settledCents: 0, reservedCents: 0,
      chargedAmount: '0.50', chargedUnit: 'CNY' })
  })

  it('reports but never compares an uncapped project\'s spend, unquoted or unattributed records', async () => {
    const { ledger, authorizationPath } = await fixture()
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    await record(uncapped, { key: 'spent', scriptId: 2708, amount: '400000.00', unit: 'CNY', settle: 'accepted' })
    await record(uncapped, { key: 'pending', scriptId: 2708, amount: '3.00', unit: 'CNY' })
    await record(uncapped, { key: 'unquoted', scriptId: 2708, settle: 'accepted' })
    await record(uncapped, { key: 'unattributed', amount: '1.00', unit: 'CNY', settle: 'accepted' })
    await record(uncapped, { key: 'foreign', scriptId: 2708, amount: '1.00', unit: 'USD', settle: 'accepted' })
    await record(uncapped, { key: 'free', scriptId: 2708, method: 'storyboard_save', settle: 'accepted' })
    expect(await checkBudget({ ledger: uncapped, method: 'image_generate', scriptId: 2708,
      quote: { amount: '99999.00', unit: 'CNY' }, authorizationPath }))
      .toMatchObject({ status: 'authorized', settledCents: 40_000_100, reservedCents: 300, chargedAmount: '99999.00' })
  })

  it.each([
    ['no amount', undefined, '没有报价或估算'],
    ['a zero amount', '0.00', '至少为 0.01 CNY'],
    ['an amount below one hundredth', '0.001', '至少为 0.01 CNY'],
  ])('still refuses an uncapped paid call with %s', async (_label, amount, text) => {
    const { ledger, authorizationPath } = await fixture()
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    const decision = await checkBudget({ ledger: uncapped, method: 'storyboard_native_submit', scriptId: 2708,
      quote: { ...(amount === undefined ? { reason: 'price_missing' } : { amount }), unit: 'CNY' }, authorizationPath })
    expect(decision).toMatchObject({ status: 'refused', settledCents: 0, reservedCents: 0 })
    expect(decision).not.toHaveProperty('limitCents')
    expect(decision.reason).toContain(text)
    if (amount === undefined) expect(decision.reason).toContain('price_missing')
    expect(await uncapped.records()).toEqual([])
  })

  it('refuses an uncapped call without a project or with a non-CNY quote', async () => {
    const { ledger, authorizationPath } = await fixture()
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    expect((await checkBudget({ ledger: uncapped, method: 'image_generate',
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })).reason).toContain('没有带项目 ID')
    expect((await checkBudget({ ledger: uncapped, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'USD' }, authorizationPath })).reason).toContain('报价单位 USD')
  })

  it('enforces a saved project ceiling under the uncapped policy', async () => {
    const { ledger, authorizationPath } = await fixture({ version: 1, projects: {
      '2708': { limit: '10000.00', unit: 'CNY' },
    } })
    const uncapped = new JubianLedger({ root: ledger.root, unbudgetedProjects: () => 'uncapped' })
    expect(await checkBudget({ ledger: uncapped, method: 'image_generate', scriptId: 2708,
      quote: { amount: '5000.00', unit: 'CNY' }, authorizationPath }))
      .toMatchObject({ status: 'authorized', limitCents: 1_000_000 })
    const over = await checkBudget({ ledger: uncapped, method: 'image_generate', scriptId: 2708,
      quote: { amount: '10000.01', unit: 'CNY' }, authorizationPath })
    expect(over).toMatchObject({ status: 'refused', limitCents: 1_000_000 })
    expect(over.reason).toContain('已超过上限')
  })

  it('never asks for an authorization on a call that cannot spend', async () => {
    const { ledger, authorizationPath } = await fixture()
    const decision = await checkBudget({ ledger, method: 'storyboard_save', scriptId: 2708, authorizationPath })
    expect(decision).toMatchObject({ status: 'authorized', reason: '' })
  })

  it('refuses a project the authorization does not cover', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 9999,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有授权记录')
  })

  it('refuses a paid call with no project to attribute it to', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'image_generate',
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有带项目 ID')
  })

  it('accepts a call that fits the remaining limit', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 2708, amount: '2.00', unit: 'CNY', settle: 'accepted' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '3.00', unit: 'CNY' }, authorizationPath })
    expect(decision).toMatchObject({ status: 'authorized', settledCents: 200, reservedCents: 0,
      limitCents: 1_000 })
  })

  it('checks the whole count against one project limit before any reservation', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '3.50', unit: 'CNY' }, count: 3, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('授权上限 10.00')
    expect(decision.reason).toContain('每笔 3.50 CNY、共 3 笔')
    expect(decision.reason).toContain('本次合计 10.50')
    expect(decision.reason).toContain('加上本次后的合计 10.50')
    expect(await ledger.records()).toEqual([])
  })

  it('refuses a paid batch whose fractional-cent estimate rounds to zero', async () => {
    const { ledger, authorizationPath } = await fixture({ version: 1, projects: {
      '2708': { limit: '0.00', unit: 'CNY', estimates: { storyboard_native_submit: '0.001' } },
    } })
    const decision = await checkBudget({ ledger, method: 'storyboard_native_submit',
      scriptId: 2708, count: 100, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('正数')
    expect(await ledger.records()).toEqual([])
  })

  it('counts a call that was sent and never settled as reserved', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 2708, amount: '8.00', unit: 'CNY', settle: 'none' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '3.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('在途')
    expect(decision.reservedCents).toBe(800)
  })

  it('releases a proven pre-dispatch abort and reserves the same quote again on resume', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const input = { idempotencyKey: 'recoverable', method: 'image_generate' as const, scriptId: 2708,
      requestSha256: `sha256:${'1'.repeat(64)}`, quotedAmount: '8.00', quoteUnit: 'CNY' }
    const began = await ledger.begin(input)
    await ledger.settle(input.idempotencyKey, { httpStatus: null, applicationCode: null,
      responseSha256: null, outcome: 'unknown' })
    const abort = { recordId: began.record.record_id, idempotencyKey: input.idempotencyKey,
      method: input.method, requestSha256: input.requestSha256, actor: 'desktop-host',
      guardEvidenceSha256: `sha256:${'2'.repeat(64)}`,
      reconciliationEvidenceSha256: `sha256:${'3'.repeat(64)}` }
    await ledger.preDispatchAbort(abort)

    expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '3.00', unit: 'CNY' }, authorizationPath }))
      .toMatchObject({ status: 'authorized', reservedCents: 0 })
    const evidence = { recordId: abort.recordId, actor: abort.actor,
      guardEvidenceSha256: abort.guardEvidenceSha256,
      reconciliationEvidenceSha256: abort.reconciliationEvidenceSha256 }
    await ledger.resumeChecked(input.idempotencyKey, evidence, async () => {
      expect(await checkBudget({ ledger, method: input.method, scriptId: input.scriptId,
        quote: { amount: input.quotedAmount, unit: input.quoteUnit }, authorizationPath }))
        .toMatchObject({ status: 'authorized', reservedCents: 0, chargedAmount: input.quotedAmount })
      return input
    })
    expect(await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '3.00', unit: 'CNY' }, authorizationPath }))
      .toMatchObject({ status: 'refused', reservedCents: 800 })
  })

  it('refuses when the settled spend plus this quote passes the limit', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 2708, amount: '9.50', unit: 'CNY', settle: 'accepted' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('授权上限 10.00')
    expect(decision.reason).toContain('已结算 9.50')
    expect(decision.reason).toContain('在途已占 0.00')
    expect(decision.reason).toContain('本次合计 1.00')
    expect(decision.reason).toContain('加上本次后的合计 10.50')
  })

  it('refuses a paid call carrying no quote instead of counting it as zero', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'erase_subtitle', scriptId: 2708, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有报价')
  })

  it('reports the caller-authored reason a paid call could not quote itself', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'video_upscale', scriptId: 2708,
      quote: { reason: 'coefficient_unreadable' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('报价缺失原因：coefficient_unreadable')
    expect(decision.reason).toContain('不把未知费用当作零')
  })

  it.each(['accepted', 'unknown', 'none'] as const)('refuses an unquoted paid record with outcome %s', async (settle) => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 2708, settle })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有报价')
    // The reason names the ledger records it could not price.
    expect(decision.reason).toContain('jub_')
  })

  it.each(['accepted', 'unknown', 'none'] as const)('refuses an unattributed paid record with outcome %s', async (settle) => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', amount: '1.00', unit: 'CNY', settle })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有项目归属')
  })

  it('refuses a quote whose unit is not the authorized one', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 2708, amount: '1.00', unit: 'USD', settle: 'accepted' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'USD' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('单位')
  })

  it('refuses a new quote in a different currency even without earlier spend', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'USD' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('USD')
  })

  it.each([undefined, 'invalid'])('isolates another project’s unknown unpriced charge (%s)', async (amount) => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'unknown', scriptId: 9999, amount, settle: 'unknown' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('authorized')
    expect(decision.settledCents).toBe(0)
    expect(decision.reservedCents).toBe(0)
  })

  it('refuses an unknown charge whose recorded quote is invalid', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'unknown', scriptId: 2708, amount: 'invalid', settle: 'unknown' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有报价')
  })

  it('ignores another project’s spend when judging this one', async () => {
    const { ledger, authorizationPath } = await fixture(AUTHORIZED)
    await record(ledger, { key: 'a', scriptId: 9999, amount: '9.00', unit: 'CNY', settle: 'accepted' })
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708,
      quote: { amount: '1.00', unit: 'CNY' }, authorizationPath })
    expect(decision.status).toBe('authorized')
    expect(decision.settledCents).toBe(0)
  })
})

describe('ledger.unresolved', () => {
  it('lists what a restart must reconcile, and nothing that already settled', async () => {
    const { ledger } = await fixture()
    await record(ledger, { key: 'sent-never-read', scriptId: 2708, amount: '1.00', unit: 'CNY' })
    await record(ledger, { key: 'provider-said-no', scriptId: 2708, amount: '1.00', unit: 'CNY',
      settle: 'unknown' })
    await record(ledger, { key: 'settled', scriptId: 2708, amount: '1.00', unit: 'CNY', settle: 'accepted' })
    const open = await ledger.unresolved()
    expect(open.map(item => item.idempotency_key)).toEqual(['sent-never-read', 'provider-said-no'])
    expect(open[0]?.outcome).toBeNull()
    expect(open[1]?.outcome).toBe('unknown')
  })

  it('filters by project', async () => {
    const { ledger } = await fixture()
    await record(ledger, { key: 'mine', scriptId: 2708 })
    await record(ledger, { key: 'other', scriptId: 9999 })
    expect((await ledger.unresolved(2708)).map(item => item.idempotency_key)).toEqual(['mine'])
  })

  it('reports nothing on an untouched ledger', async () => {
    const { ledger } = await fixture()
    expect(await ledger.unresolved()).toEqual([])
  })
})

describe('operator estimates', () => {
  const WITH_ESTIMATE = { version: 1, projects: { '2708': { limit: '20.00', unit: 'CNY',
    estimates: { storyboard_native_submit: '15.00' } } } }

  it('charges a call that cannot quote itself against the operator’s estimate', async () => {
    const { ledger, authorizationPath } = await fixture(WITH_ESTIMATE)
    const decision = await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708,
      authorizationPath })
    expect(decision).toMatchObject({ status: 'authorized', estimated: true })
  })

  it('refuses the next one once the estimates have consumed the limit', async () => {
    const { ledger, authorizationPath } = await fixture(WITH_ESTIMATE)
    await record(ledger, { key: 'a', scriptId: 2708, amount: '15.00', unit: 'CNY',
      method: 'storyboard_native_submit', settle: 'accepted' })
    const decision = await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708,
      authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('按授权文件里的估算')
  })

  it('prefers a real quote over the estimate and is not marked estimated', async () => {
    const { ledger, authorizationPath } = await fixture(WITH_ESTIMATE)
    const decision = await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708,
      quote: { amount: '3.00', unit: 'CNY' }, authorizationPath })
    expect(decision).toMatchObject({ status: 'authorized' })
    expect(decision.estimated).toBeUndefined()
  })

  it('refuses an estimate that is not a decimal amount', async () => {
    const { authorizationPath } = await fixture({ version: 1, projects: { '2708': { limit: '20.00',
      unit: 'CNY', estimates: { storyboard_native_submit: 'lots' } } } })
    await expect(readAuthorization(authorizationPath)).rejects.toThrow('estimates.storyboard_native_submit')
  })

  it('still refuses a method the estimates do not cover', async () => {
    const { ledger, authorizationPath } = await fixture(WITH_ESTIMATE)
    const decision = await checkBudget({ ledger, method: 'image_generate', scriptId: 2708, authorizationPath })
    expect(decision.status).toBe('refused')
    expect(decision.reason).toContain('没有报价')
  })
})


it('sends a project absent from an existing authorization file uncapped while saved projects keep their ceiling', async () => {
  const { authorizationPath } = await fixture(AUTHORIZED)
  const ledger = new JubianLedger({ root: join(authorizationPath, '..'), unbudgetedProjects: () => 'uncapped' })
  const absent = await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 9999,
    quote: { amount: '8.00', unit: 'CNY' }, authorizationPath })
  expect(absent).toMatchObject({ status: 'authorized', chargedAmount: '8.00' })
  expect(absent).not.toHaveProperty('limitCents')
  expect(await checkBudget({ ledger, method: 'storyboard_native_submit', scriptId: 2708,
    quote: { amount: '11.00', unit: 'CNY' }, authorizationPath })).toMatchObject({ status: 'refused', limitCents: 1000 })
})
