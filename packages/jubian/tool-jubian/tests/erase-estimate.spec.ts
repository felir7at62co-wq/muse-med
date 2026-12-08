import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { describe, expect, it, onTestFinished } from 'vitest'
import { storyboardMethod } from '../src/methods.ts'

const ARGS = { method: 'erase_subtitle', task_id: 42, video_width: 480, video_height: 854,
  idempotency_key: 'erase-estimate' } as const
const MODELS = ['quzimuToB', 'ark-erase-video-subtitle-pro'] as const
// This is a caller-declared test reservation, not a conversion of a directory price.
const ESTIMATE = { estimated_cost_cny: '1.00',
  estimate_basis: 'Offline test caller reservation from a separately supplied comparable-cost estimate; not a provider quote.' }
const FIRE_ROW = { id: 67, modelId: MODELS[1], platformId: 'AI_MEDIA_KIT',
  unitPrice: 0, unit: '元/条', videoStandards: [] }
const FREE_ARGS = { ...ARGS, model_id: MODELS[1], platform_id: 'AI_MEDIA_KIT', only_if_verified_free: true }

interface ProviderCall { method: string; path: string; body?: Record<string, unknown> }

async function fixture(options: {
  limitCents?: number
  approvedEstimate?: string
  interrupted?: boolean
  catalogue?: unknown
  expectedQuote?: string
  catalogueFailureCode?: number
  firstErasureResponse?: Record<string, unknown>
  /** How the accepted erasure task 429001 reads back: its status and child rows, or a failing read. */
  erasureTask?: { status: string; rows?: Record<string, unknown>[] } | 'unreadable'
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'jubian-erase-estimate-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const ledger = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
  // A limit or approved estimate is a budget the user saved for project 2708; without either it is uncapped.
  if (options.limitCents !== undefined || options.approvedEstimate !== undefined) {
    await writeFile(join(root, 'authorization.json'), JSON.stringify({ version: 1, projects: { '2708': {
      limit: options.limitCents === undefined ? '4000' : (options.limitCents / 100).toFixed(2), unit: 'CNY',
      ...(options.approvedEstimate === undefined ? {} : { estimates: { erase_subtitle: options.approvedEstimate } }) } } }))
  }
  const calls: ProviderCall[] = []
  const client = new JubianClient({ baseUrl: 'https://erase-estimate.invalid', credential: async () => 'offline-fixture-token',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      expect(url.origin, 'all provider traffic must remain inside this fixture').toBe('https://erase-estimate.invalid')
      const call: ProviderCall = { method: init?.method ?? 'GET', path: url.pathname + url.search,
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) }
      calls.push(call)
      let data: unknown
      if (call.path === '/admin/aigc/video/task/429001'
        || (call.path === '/admin/aigc/video/task/sub/list' && call.body?.aigcVideoTaskId === 429001)) {
        if (options.erasureTask === undefined || options.erasureTask === 'unreadable') {
          return new Response(JSON.stringify({ code: 500, msg: 'private provider detail' }), { status: 200 })
        }
        data = call.method === 'GET' ? { id: 429001, scriptId: 2708, taskStatus: options.erasureTask.status, taskType: 10 }
          : { total: options.erasureTask.rows?.length ?? 0, rows: options.erasureTask.rows ?? [] }
      } else if (call.method === 'GET' && call.path === '/admin/aigc/video/task/42') {
        data = { id: 42, scriptId: 2708, episodeId: 46744, episodeCount: 1, taskName: 'fixture-source' }
      } else if (call.method === 'POST' && call.path === '/admin/aigc/video/task/sub/list') {
        data = { total: 1, rows: [{ id: 990, aigcVideoTaskId: 42, taskStatus: 'succeeded', duration: 13.5,
          firstResultId: 123, parentResultId: 456,
          resultList: [{ taskType: 1, tosVideoUrl: 'https://media.example.test/source.mp4' }] }] }
      } else if (call.method === 'POST' && call.path === '/aigc/storyboard/subtitleEraser') {
        const admission = (await ledger.records()).find(record => record.method === 'erase_subtitle' && record.outcome === null)
        onTestFinished(() => {
          expect(admission).toMatchObject({ outcome: null,
            quoted_amount: options.expectedQuote ?? '1.00',
            quote_unit: 'CNY', method: 'erase_subtitle', script_id: 2708 })
        })
        if (options.interrupted) throw new Error('Offline submission interrupted')
        if (options.firstErasureResponse !== undefined && calls.filter(item => item.path === call.path).length === 1) {
          return new Response(JSON.stringify(options.firstErasureResponse), { status: 200 })
        }
        data = { taskId: 429001 }
      } else if (call.method === 'GET' && call.path === '/model/charge/getSelectList?taskType=10') {
        if (options.catalogue === undefined) return new Response(JSON.stringify({
          code: options.catalogueFailureCode ?? 403, msg: 'private provider detail' }), { status: 200 })
        data = options.catalogue
      } else throw new Error(`Unexpected offline request: ${call.method} ${call.path}`)
      return new Response(JSON.stringify({ code: 200, data }), { status: 200 })
    } })
  return { root, ledger, client, calls,
    paidCalls: () => calls.filter(call => call.path === '/aigc/storyboard/subtitleEraser') }
}

describe('caller-declared erasure reservations', () => {
  it('can use the normally budgeted Yudian route after the free route is unavailable', async () => {
    const catalogue = [{ id: 26, modelId: MODELS[0], platformId: 'YU_DIAN',
      unitPrice: 1, unit: '元/分钟', videoStandards: [] }]
    const { client, ledger, paidCalls } = await fixture({ catalogue })
    const freeKey = 'free-before-yudian'
    await expect(storyboardMethod(client, ledger, { ...FREE_ARGS, idempotency_key: freeKey }))
      .rejects.toMatchObject({ detail: expect.stringContaining('no erasure was submitted') as string })
    expect(await ledger.find(freeKey)).toBeUndefined()
    const paidArgs = { ...ARGS, model_id: MODELS[0], platform_id: 'YU_DIAN' }
    await expect(storyboardMethod(client, ledger, paidArgs)).resolves.toMatchObject({
      outcome: 'accepted', budget: { status: 'authorized' },
    })
    await expect(storyboardMethod(client, ledger, paidArgs)).resolves.toMatchObject({ replayed: true })
    expect(paidCalls()).toHaveLength(1)
    expect(paidCalls()[0]?.body).toMatchObject({ modelId: MODELS[0], platformId: 'YU_DIAN', standardId: 26 })
  })

  it.each(MODELS)('keeps %s unpriced when catalogue access is denied and no estimate is approved', async (model_id) => {
    const { client, ledger, paidCalls } = await fixture()
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { model_id: MODELS[0], cataloguePrice: 0.505, unit: '元/分钟', expectedQuote: '0.51' },
    { model_id: MODELS[1], cataloguePrice: 0, unit: '元/条', expectedQuote: '0.00' },
  ])('uses the live catalogue for $model_id without a caller estimate', async ({ model_id,
    cataloguePrice, unit, expectedQuote }) => {
    const catalogue = [{ id: model_id === MODELS[0] ? 26 : 67,
      platformId: model_id === MODELS[0] ? 'YU_DIAN' : 'AI_MEDIA_KIT', modelId: model_id,
      unitPrice: cataloguePrice, unit, videoStandards: [] }]
    const { client, ledger, root, calls, paidCalls } = await fixture({ catalogue, expectedQuote })
    const args = { ...ARGS, model_id }
    const result = await storyboardMethod(client, ledger, args)
    expect(result).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001',
      budget: { status: 'authorized' } })
    expect(result.next).toContain(model_id === MODELS[0] ? '实际结算以账单为准' : '最终结算以供应商账单为准')
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: expectedQuote,
      quote_unit: 'CNY', outcome: 'accepted' })
    const count = calls.length
    expect(await storyboardMethod(client, new JubianLedger({ root }), args)).toMatchObject({ replayed: true })
    expect(calls).toHaveLength(count)
  })

  it('refuses a malformed live price before recording an intent or sending', async () => {
    const catalogue = [{ id: 26, platformId: 'YU_DIAN', modelId: MODELS[0],
      unitPrice: -1, unit: '元/分钟', videoStandards: [] }]
    const { client, ledger, paidCalls } = await fixture({ catalogue })
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0] }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not fall back to pinned selectors for an unknown model when catalogue access is denied', async () => {
    const { client, ledger, paidCalls } = await fixture()
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: 'new-eraser', erase_mode: 'region' }))
      .rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not mask a catalogue rate limit as an approved estimate', async () => {
    const { client, ledger, paidCalls } = await fixture({ approvedEstimate: '1.00', catalogueFailureCode: 429 })
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0] }))
      .rejects.toMatchObject({ code: 'RATE_LIMITED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each(MODELS)('reserves the explicit estimate for %s before submitting once', async (model_id) => {
    const { client, ledger, calls, paidCalls } = await fixture()
    const result = await storyboardMethod(client, ledger, { ...ARGS, model_id, ...ESTIMATE })
    expect(result).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001', budget: { status: 'authorized' } })
    expect(result.next).toContain('估算')
    expect(result.next).toContain('不是供应商报价或实际结算金额')
    expect(paidCalls()).toHaveLength(1)
    expect(paidCalls()[0]?.body).toMatchObject({ modelId: model_id, scriptId: 2708, taskType: 10,
      duration: 13.5, firstResultId: 123, parentResultId: 456, videoUrl: 'https://media.example.test/source.mp4' })
    expect(paidCalls()[0]?.body).not.toHaveProperty('estimated_cost_cny')
    expect(paidCalls()[0]?.body).not.toHaveProperty('estimate_basis')
    expect(await ledger.records()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.00', quote_unit: 'CNY' })
    const callCount = calls.length
    expect(await storyboardMethod(client, new JubianLedger({ root: ledger.root }), { ...ARGS, model_id, ...ESTIMATE }))
      .toMatchObject({ replayed: true, outcome: 'accepted' })
    expect(calls).toHaveLength(callCount)
    expect(paidCalls()).toHaveLength(1)
  })

  it('preserves the existing trusted authorization estimate when the call omits one', async () => {
    const { client, ledger, paidCalls } = await fixture({ approvedEstimate: '1.00' })
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0] })).resolves.toMatchObject({ outcome: 'accepted' })
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.00' })
  })

  it.each([
    { estimated_cost_cny: '0', estimate_basis: 'not free' },
    { estimated_cost_cny: '-1', estimate_basis: 'invalid negative' },
    { estimated_cost_cny: 'NaN', estimate_basis: 'invalid number' },
    { estimated_cost_cny: '1.00', estimate_basis: ' ' },
    { estimated_cost_cny: '1.00' },
    { estimate_basis: 'amount missing' },
  ])('rejects an unusable explicit estimate before any paid intent: %j', async (estimate) => {
    const { client, ledger, paidCalls } = await fixture()
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0], ...estimate }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not enlarge the project cap to accommodate the declared estimate', async () => {
    const { client, ledger, paidCalls } = await fixture({ limitCents: 99 })
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0], ...ESTIMATE }))
      .rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not hide an invalid explicit estimate behind a trusted authorization estimate', async () => {
    const { client, ledger, paidCalls } = await fixture({ approvedEstimate: '1.00' })
    await expect(storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[0],
      estimated_cost_cny: '0', estimate_basis: 'invalid caller amount' }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('keeps an interrupted estimated submission unknown and never resends its key', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture({ interrupted: true })
    const args = { ...ARGS, model_id: MODELS[0], ...ESTIMATE }
    await expect(storyboardMethod(client, ledger, args)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ outcome: 'unknown', quoted_amount: '1.00' })
    const callCount = calls.length
    expect(await storyboardMethod(client, new JubianLedger({ root }), args)).toMatchObject({ replayed: true, outcome: 'unknown' })
    expect(calls).toHaveLength(callCount)
    expect(paidCalls()).toHaveLength(1)
  })
})

describe('verified-free-only erasure', () => {
  it('does not reuse a verified-free receipt for a different explicitly requested project', async () => {
    const { client, ledger, calls, paidCalls } = await fixture({ catalogue: [FIRE_ROW], expectedQuote: '0.00', limitCents: 0 })
    await storyboardMethod(client, ledger, FREE_ARGS)
    const count = calls.length
    await expect(storyboardMethod(client, ledger, { ...FREE_ARGS, script_id: 9999 })).rejects.toMatchObject({
      code: 'CONTRACT_CHANGED', detail: expect.stringContaining('no matching verified free quote') as string,
    })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
  })

  it('records and submits the exact live free row without a project allowance', async () => {
    const row = { ...FIRE_ROW }
    const { client, ledger, root, calls, paidCalls } = await fixture({ catalogue: [row], expectedQuote: '0.00', limitCents: 0 })
    await expect(storyboardMethod(client, ledger, FREE_ARGS)).resolves.toMatchObject({
      replayed: false, verified_free: true, outcome: 'accepted', accepted_task_id: '429001' })
    expect(paidCalls()[0]?.body).toMatchObject({ standardId: 67, modelId: MODELS[1], platformId: 'AI_MEDIA_KIT' })
    expect(paidCalls()[0]?.body).not.toHaveProperty('only_if_verified_free')
    const count = calls.length
    row.unitPrice = 1
    await expect(storyboardMethod(client, new JubianLedger({ root }), FREE_ARGS)).resolves.toMatchObject({
      replayed: true, verified_free: true, outcome: 'accepted' })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
  })

  it.each([
    ['positive price', [{ ...FIRE_ROW, unitPrice: 0.01 }]],
    ['string zero', [{ ...FIRE_ROW, unitPrice: '0' }]],
    ['unknown standard', [{ ...FIRE_ROW, id: 68 }]],
    ['other unit', [{ ...FIRE_ROW, unit: '元/分钟' }]],
    ['other platform', [{ ...FIRE_ROW, platformId: 'YU_DIAN' }]],
    ['duplicate rows', [FIRE_ROW, FIRE_ROW]],
    ['missing row', []],
    ['unavailable catalogue', undefined],
  ] as const)('refuses %s even with a positive budget and trusted estimate', async (_name, catalogue) => {
    const { client, ledger, calls, paidCalls } = await fixture({ catalogue, approvedEstimate: '1.00' })
    await expect(storyboardMethod(client, ledger, FREE_ARGS)).rejects.toMatchObject({
      detail: expect.stringContaining('only_if_verified_free') as string,
    })
    expect(calls.filter(call => call.path === '/model/charge/getSelectList?taskType=10')).toHaveLength(1)
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([ESTIMATE, { estimated_cost_cny: '0' }, { estimate_basis: 'caller claim' }])('refuses a supplied estimate before any request: %j', async (estimate) => {
    const { client, ledger, calls } = await fixture({ catalogue: [FIRE_ROW] })
    await expect(storyboardMethod(client, ledger, { ...FREE_ARGS, ...estimate })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not present a previously charged key as a verified-free replay', async () => {
    const { client, ledger, calls, paidCalls } = await fixture()
    await storyboardMethod(client, ledger, { ...ARGS, model_id: MODELS[1], ...ESTIMATE })
    const count = calls.length
    await expect(storyboardMethod(client, ledger, FREE_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
      detail: expect.stringContaining('no matching verified free quote') as string })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
  })

  it('preserves an interrupted free attempt and does not dispatch the same key again', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture({ catalogue: [FIRE_ROW],
      expectedQuote: '0.00', limitCents: 0, interrupted: true })
    await expect(storyboardMethod(client, ledger, FREE_ARGS)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ outcome: 'unknown', quoted_amount: '0.00' })
    const count = calls.length
    await expect(storyboardMethod(client, new JubianLedger({ root }), FREE_ARGS)).resolves.toMatchObject({
      replayed: true, verified_free: true, outcome: 'unknown', accepted_task_id: null })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
  })
})

describe('erasure fallback through the real ledger', () => {
  const original = { ...ARGS, ...ESTIMATE, model_id: MODELS[0] }
  const alternate = { ...ARGS, ...ESTIMATE, model_id: MODELS[1], idempotency_key: 'alternate',
    erasure_fallback_for_key: ARGS.idempotency_key, resubmit_basis: '换个渠道再去一次字幕' }
  const missingPosition = { code: 500, msg: '字幕位置信息不能为空' }

  it('sends a new key after the exact no-job rejection only with the person\'s words, and replays it after restart', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture({
      firstErasureResponse: missingPosition, erasureTask: { status: 'running' },
    })
    await expect(storyboardMethod(client, ledger, original)).rejects.toMatchObject({
      responseEvidence: { definitiveRejection: 'subtitle_erase_missing_position' },
    })
    expect(await ledger.find(original.idempotency_key)).toMatchObject({
      outcome: 'unknown', http_status: 200, application_code: 500,
    })
    const restarted = new JubianLedger({ root, unbudgetedProjects: () => 'uncapped' })
    const { resubmit_basis: _words, ...unasked } = alternate
    await expect(storyboardMethod(client, restarted, unasked)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    const { erasure_fallback_for_key: _previous, ...unlinked } = alternate
    await expect(storyboardMethod(client, restarted, unlinked))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail: expect.stringContaining('只有用户明确要求重交时') as string })
    expect(paidCalls()).toHaveLength(1)
    await expect(storyboardMethod(client, restarted, alternate)).resolves.toMatchObject({
      outcome: 'accepted', accepted_task_id: '429001',
    })
    expect(paidCalls()).toHaveLength(2)
    const afterAcceptance = calls.length
    await expect(storyboardMethod(client, new JubianLedger({ root }), alternate)).resolves.toMatchObject({
      replayed: true, accepted_task_id: '429001',
    })
    expect(calls).toHaveLength(afterAcceptance)
    // The accepted alternate's task is still running: a third key that names it is refused and only reconciles.
    await expect(storyboardMethod(client, restarted, { ...alternate, idempotency_key: 'third', erasure_fallback_for_key: 'alternate' }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail: expect.stringContaining('任务 429001 还在跑') as string })
    expect(paidCalls()).toHaveLength(2)
  })

  it('allows the same channel again after the original was rejected', async () => {
    const { client, ledger, paidCalls } = await fixture({ firstErasureResponse: missingPosition })
    await expect(storyboardMethod(client, ledger, original)).rejects.toThrow()
    await expect(storyboardMethod(client, ledger, { ...alternate, model_id: MODELS[0] })).resolves.toMatchObject({ outcome: 'accepted' })
    expect(paidCalls()).toHaveLength(2)
  })

  it.each([
    { kind: 'confirmed failed', erasureTask: { status: 'failed', rows: [{ id: 1, aigcVideoTaskId: 429001, taskStatus: 'failed' }] }, sent: true },
    { kind: 'still running', erasureTask: { status: 'running' }, sent: false, detail: '还在跑' },
    { kind: 'succeeded', erasureTask: { status: 'succeeded' }, sent: false, detail: '已经有成功的结果' },
    { kind: 'failed with a result file', erasureTask: { status: 'failed', rows: [{ id: 1, taskStatus: 'failed',
      resultList: [{ taskType: 10, tosVideoUrl: 'https://media.example.test/erased.mp4' }] }] }, sent: false, detail: '已经有成功的结果' },
    { kind: 'unreadable', erasureTask: 'unreadable' as const, sent: false, detail: '读不到' },
  ])('after an accepted original whose task is $kind, a new key on the same channel is sent=$sent', async ({ erasureTask, sent, detail }) => {
    const { client, ledger, paidCalls } = await fixture({ erasureTask })
    await expect(storyboardMethod(client, ledger, original)).resolves.toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
    const retry = storyboardMethod(client, ledger, { ...alternate, model_id: MODELS[0] })
    if (sent) {
      await expect(retry).resolves.toMatchObject({ outcome: 'accepted' })
      expect(paidCalls()).toHaveLength(2)
    } else {
      await expect(retry).rejects.toMatchObject({ code: 'CONTRACT_CHANGED', detail: expect.stringContaining(detail ?? '') as string })
      expect(paidCalls()).toHaveLength(1)
      expect(await ledger.find(alternate.idempotency_key)).toBeUndefined()
    }
  })

  it.each([
    { kind: 'a timeout', options: { interrupted: true } },
    { kind: 'a different rejection', options: { firstErasureResponse: { code: 500, msg: '服务暂不可用' } } },
    { kind: 'a response with an accepted task field', options: { firstErasureResponse: { ...missingPosition, taskId: 429001 } } },
  ])('blocks another channel after $kind', async ({ options }) => {
    const { client, ledger, paidCalls } = await fixture(options)
    await expect(storyboardMethod(client, ledger, original)).rejects.toThrow()
    await expect(storyboardMethod(client, ledger, alternate)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(await ledger.find(alternate.idempotency_key)).toBeUndefined()
    expect(paidCalls()).toHaveLength(1)
  })

  it('keeps the existing project budget in force when the provider has definitively rejected', async () => {
    const { client, ledger, paidCalls } = await fixture({ firstErasureResponse: missingPosition, limitCents: 100 })
    await expect(storyboardMethod(client, ledger, original)).rejects.toMatchObject({
      responseEvidence: { definitiveRejection: 'subtitle_erase_missing_position' },
    })
    await expect(storyboardMethod(client, ledger, alternate)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(alternate.idempotency_key)).toBeUndefined()
  })
})
