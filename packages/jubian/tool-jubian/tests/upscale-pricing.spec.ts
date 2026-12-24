import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger, readProjectBudget, updateUpscaleBatchBudget } from '@deepseek-ai/dsh-jubian'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { MuseMediaPostprocessJobKey, MuseMediaPostprocessStatus, MuseMediaPostprocessSubmission } from '@deepseek-ai/dsh-muse-account'
import { describe, expect, it, onTestFinished } from 'vitest'
import { mediaPostprocessLedgerKey, priorUpscaleGateway, type MediaPostprocessClient } from '../src/mediakit.ts'
import { videoMethod } from '../src/methods.ts'
import { readUpscaleCharges } from '../src/upscale-orders.ts'
import { readUpscaleQuote } from '../src/upscale-price.ts'
import { bodyHash } from '../src/write.ts'

// Captured taskType 20 catalogue: jubian-api/tests/fixtures/catalogue-20261016.json.
const MEDIAKIT_ROW = { id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT',
  unitPrice: 0.375, unit: '元/分钟(1系数)', videoStandards: [
    { id: 165, modelId: 'AI MediaKit', resolution: '1080p', ratio: 'standard', height: 4, width: 0, frames: 31 },
    { id: 166, modelId: 'AI MediaKit', resolution: '720p', ratio: 'standard', height: 2, width: 0, frames: 31 },
  ] }
const SEED_ROW = { id: 55, modelId: '2074071626416742401', platformId: 'RUNNING_HUB',
  unitPrice: 1, unit: '元/条', videoStandards: [
    { id: 303, modelId: '2074071626416742401', resolution: '1080p' },
  ] }
const ARGS = { method: 'upscale', task_id: 42, idempotency_key: 'priced-upscale' } as const
const SEED_ARGS = { ...ARGS, model_id: SEED_ROW.modelId, platform_id: SEED_ROW.platformId }
const SELECTED = { modelId: SEED_ROW.modelId, platformId: SEED_ROW.platformId,
  standardId: SEED_ROW.id, videoStandardId: 303 }
const MEDIAKIT_1080P = { modelId: MEDIAKIT_ROW.modelId, platformId: MEDIAKIT_ROW.platformId,
  standardId: MEDIAKIT_ROW.id, videoStandardId: 165 }

const GENERATIVE_MODEL_ID = 'enhance-video-generative'
const GENERATIVE_720P = { id: 515, modelId: GENERATIVE_MODEL_ID, resolution: '720p', frames: 30, price: 2.5,
  width: null, height: null }
const GENERATIVE_1080P = { id: 514, modelId: GENERATIVE_MODEL_ID, resolution: '1080p', frames: 30, price: 5,
  width: null, height: null }
const GENERATIVE_ROW = { id: 201, modelId: GENERATIVE_MODEL_ID, platformId: MEDIAKIT_ROW.platformId,
  unitPrice: 2.5, unit: MEDIAKIT_ROW.unit, videoStandards: [GENERATIVE_720P, GENERATIVE_1080P] }
const GENERATIVE_ARGS = { ...ARGS, model_id: GENERATIVE_MODEL_ID, platform_id: GENERATIVE_ROW.platformId }

interface ProviderCall {
  method: string
  path: string
  body?: Record<string, unknown>
}

/** Own one ledger and simulate only the external provider transport. */
async function fixture(options: {
  catalogue?: unknown
  limitCents?: number
  catalogueDenied?: boolean
  catalogueOverflow?: boolean
  submitInterrupted?: boolean
  approvedEstimate?: string
  duration?: number
  sourceUrl?: () => string
  existingOrder?: boolean
  orderStatus?: string
  secondOrder?: boolean
  missingEpisode?: boolean
  episodeRows?: unknown[]
  sourceParent?: number
  sourceId?: number
  failAccounting?: boolean
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'jubian-upscale-price-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const ledger = new JubianLedger({ root, defaultLimitCents: () => options.limitCents ?? 400_000 })
  if (options.approvedEstimate !== undefined) await writeFile(join(root, 'authorization.json'), JSON.stringify({
    version: 1, projects: { '2708': { limit: '4000', unit: 'CNY',
      estimates: { video_upscale: options.approvedEstimate } } },
  }))
  const calls: ProviderCall[] = []
  const client = new JubianClient({ baseUrl: 'https://jubian.example.test', credential: async () => 'fixture-token',
    fetch: async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
      const call: ProviderCall = { method: String(init?.method), path: url.pathname + url.search,
        ...(typeof init?.body === 'string' ? { body: JSON.parse(init.body) as Record<string, unknown> } : {}) }
      calls.push(call)
      let data: unknown
      if (call.method === 'GET' && call.path === '/model/charge/getSelectList?taskType=20') {
        if (options.catalogueDenied) return new Response(JSON.stringify({ code: 403, msg: 'denied' }), { status: 200 })
        if (options.catalogueOverflow) return new Response(JSON.stringify({ code: 200, data: [SEED_ROW] })
          .replace('"unitPrice":1', '"unitPrice":1e400'), { status: 200 })
        data = options.catalogue ?? [MEDIAKIT_ROW, SEED_ROW]
      } else if (call.method === 'GET' && call.path === '/admin/aigc/video/task/42') {
        data = { id: options.sourceId ?? 42, taskType: 1, scriptId: 2708,
          episodeId: options.missingEpisode ? null : 46744, episodeCount: options.missingEpisode ? 211 : 1 }
      } else if (url.pathname === '/aigc/episode/list') {
        const rows = options.episodeRows ?? [{ id: 46744, scriptId: 2708, episodeCount: 211 }]
        data = { rows, total: rows.length }
      } else if (url.pathname === '/admin/aigc/video/task/list' || url.pathname.startsWith('/admin/aigc/video/task/42900')) {
        const order = { id: 429001, taskType: 20, scriptId: 2708, episodeId: 46744, parentResultId: 123,
          taskStatus: options.orderStatus ?? 'running', estimatedCost: '1.6' }
        const rows = options.existingOrder ? [order] : []
        if (options.secondOrder) rows.push({ ...order, id: 429002 })
        data = url.pathname.endsWith('/list') ? { rows, total: rows.length } : { ...order, id: Number(url.pathname.split('/').at(-1)) }
      } else if (call.method === 'POST' && url.pathname === '/admin/aigc/video/task/sub/list') {
        data = call.body?.aigcVideoTaskId !== 42 ? { rows: [], total: 0 } : { total: 1, rows: [{
          id: 990, aigcVideoTaskId: options.sourceParent ?? 42, taskStatus: 'succeeded',
          duration: options.duration ?? 13.5, firstResultId: 123, parentResultId: 456,
          resultList: [{ tosVideoUrl: options.sourceUrl?.() ?? 'https://media.example.test/source.mp4' }] }] }
      } else if (call.method === 'POST' && call.path === '/aigc/storyboard/hdConversion') {
        if (options.submitInterrupted) throw new Error('Simulated provider interruption')
        if (options.failAccounting) await writeFile(join(root, '.authorization.lock'), 'concurrent accounting writer')
        data = 429001
      } else throw new Error(`Unexpected fixture request: ${call.method} ${call.path}`)
      return new Response(JSON.stringify({ code: 200, data }), { status: 200 })
    } })
  return { root, ledger, client, calls,
    paidCalls: () => calls.filter(call => call.path === '/aigc/storyboard/hdConversion') }
}

const pilotJobKey = brandString<MuseMediaPostprocessJobKey>('c'.repeat(64))

function mediaKit(accepted: MuseMediaPostprocessSubmission, queried: MuseMediaPostprocessStatus,
  resolution: '720p' | '1080p' = '1080p') {
  const jobKey = pilotJobKey
  let submissions = 0, queries = 0, claims = 0
  const client: MediaPostprocessClient = {
    previewMediaPostprocess: async (input) => {
      expect(input).toMatchObject({ operation: 'upscale', scriptId: 2708, taskId: 42, resolution })
      return { state: 'ready', jobKey, amount: '1.00', unit: 'CNY' }
    },
    submitMediaPostprocess: async (input) => {
      expect(input).toMatchObject({ jobKey, resolution })
      submissions++
      return accepted
    },
    statusMediaPostprocess: async (key) => { expect(key).toBe(jobKey); queries++; return queried },
    claimMediaPostprocessFallback: async (key) => {
      expect(key).toBe(jobKey)
      return ++claims === 1
    },
  }
  return { client, attempts: () => ({ submissions, queries, claims }) }
}

describe('approved MediaKit upscale pilot', () => {
  it('checks the bound credential and stops an upscale withdrawn at dispatch', async () => {
    const { client, ledger, paidCalls } = await fixture()
    const gateway = mediaKit({ state: 'unknown' }, { state: 'unknown' })
    const phases: string[] = []
    const submit = videoMethod(client, ledger, ARGS, { postprocess: gateway.client,
      checkUpscale: { result: undefined, verify: async (account, original, source, phase) => {
        expect(original).toBe(client)
        expect(account).not.toBe(client)
        expect(source.media.scriptId).toBe(2708)
        phases.push(phase)
        if (phase === 'dispatch') throw new Error('withdrawn before dispatch')
      } } })
    await expect(submit).rejects.toThrow('withdrawn before dispatch')
    expect(phases).toEqual(['quote', 'reserve', 'dispatch'])
    expect(gateway.attempts().submissions).toBe(0)
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toHaveLength(1)
    expect(await ledger.find(mediaPostprocessLedgerKey(ARGS.idempotency_key))).toMatchObject({
      method: 'video_upscale', outcome: 'unknown', script_id: 2708, quoted_amount: '1.00',
    })
    expect(await priorUpscaleGateway(ledger, 'different-key', 2708, ARGS.task_id)).toBe(pilotJobKey)
    expect(await priorUpscaleGateway(ledger, 'different-key', 2708, ARGS.task_id + 1)).toBeUndefined()
    expect(await ledger.find(ARGS.idempotency_key)).toBeUndefined()
  })

  it('resolves missing episode identity from the source project and keeps the exact order on replay', async () => {
    const { client, ledger, paidCalls } = await fixture({ missingEpisode: true })
    await videoMethod(client, ledger, ARGS)
    await videoMethod(client, ledger, ARGS)
    expect(paidCalls()).toHaveLength(1)
    expect(paidCalls()[0]?.body).toMatchObject({ scriptId: 2708, episodeId: 46744, episodeCount: 211 })
  })

  it('finds a manual order before sending a recovered source to either provider', async () => {
    const { client, ledger, paidCalls } = await fixture({ missingEpisode: true, existingOrder: true })
    const gateway = mediaKit({ state: 'accepted' }, { state: 'pending' })
    await expect(videoMethod(client, ledger, ARGS, { postprocess: gateway.client })).rejects.toThrow('已有剧变高清订单')
    expect(await videoMethod(client, ledger, { ...ARGS, upscale_provider: 'jubian' })).toMatchObject({
      submitted: false, accepted_task_id: '429001' })
    expect(paidCalls()).toEqual([])
    expect(gateway.attempts().submissions).toBe(0)
  })

  it('reconciles a manual conversion without a selected preview and rejects source drift before a new charge', async () => {
    const { client, paidCalls } = await fixture({ missingEpisode: true, existingOrder: true })
    expect(await readUpscaleCharges(client, 2708, [42])).toMatchObject([{ source_task_id: 42, order_id: '429001' }])
    const selected = { firstResultId: 123, parentResultId: 123, episodeId: 46744, episodeCount: 212 }
    await expect(readUpscaleCharges(client, 2708, [42], undefined, selected)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    const other = await fixture()
    await expect(readUpscaleCharges(other.client, 2708, [42], undefined, { ...selected, episodeCount: 1, episodeId: 9 }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(other.paidCalls()).toEqual([])
  })

  it('reads a single inventory for multiple source tasks with missing episode IDs in one batch', async () => {
    let inventories = 0
    const client = new JubianClient({ credential: async () => 'fixture', baseUrl: 'https://provider.test', fetch: async (input, init) => {
      const { pathname } = new URL(input instanceof Request ? input.url : input)
      let data: unknown
      if (pathname.endsWith('/episode/list')) {
        inventories++
        data = { total: 2, rows: [{ id: 19, episodeCount: 2 }, { id: 11, episodeCount: 1 }] }
      } else if (pathname.endsWith('/sub/list') && typeof init?.body === 'string') {
        const { aigcVideoTaskId } = JSON.parse(init.body) as { aigcVideoTaskId: number }
        data = { rows: [{ id: 7, aigcVideoTaskId, firstResultId: aigcVideoTaskId + 100 }], total: 1 }
      } else if (pathname.endsWith('/task/list')) data = { total: 0, rows: [] }
      else {
        const id = Number(pathname.split('/').at(-1))
        data = { id, scriptId: 7, taskType: 1, episodeCount: id - 40 }
      }
      return new Response(JSON.stringify({ code: 200, data }))
    } })
    expect(await readUpscaleCharges(client, 7, [41, 42])).toEqual([])
    expect(inventories).toBe(1)
  })

  it.each([{ episodeRows: [] }, { episodeRows: [{ id: 72, scriptId: 8, episodeCount: 211 }] },
    { episodeRows: [{ id: 1, episodeCount: 211 }, { id: 2, episodeCount: '211' }] },
    { sourceParent: 7 }, { sourceId: 9 }])('does not pay on ambiguous or foreign source %j', async (options) => {
    const { client, ledger, paidCalls } = await fixture({ missingEpisode: true, ...options })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toThrow()
    expect(paidCalls()).toEqual([])
  })

  it('finds the existing manual conversion or a differently keyed pending gateway job before buying a backup', async () => {
    const args = { ...ARGS, upscale_provider: 'jubian' as const }
    const gateway = mediaKit({ state: 'accepted' }, { state: 'pending' })
    const deps = { postprocess: gateway.client }
    const native = await fixture({ existingOrder: true })
    expect(await videoMethod(native.client, native.ledger, args, deps)).toMatchObject({ replayed: true, submitted: false,
      accepted_task_id: '429001', orders: [{ source_task_id: 42, reserved_cny: '1.6' }] })
    expect(gateway.attempts().submissions).toBe(0)
    const several = await fixture({ existingOrder: true, secondOrder: true })
    expect(await videoMethod(several.client, several.ledger, args, deps)).toMatchObject({ accepted_task_id: null, submitted: false })
    const failed = await fixture({ existingOrder: true, orderStatus: 'failed' })
    expect(await videoMethod(failed.client, failed.ledger, args, deps)).toMatchObject({ accepted_task_id: null, reuse_state: 'terminal_failed',
      submitted: false, orders: [{ order_id: '429001', provider_status: 'failed' }] })
    expect(failed.paidCalls()).toEqual([])
    const prior = await fixture()
    await videoMethod(prior.client, prior.ledger, ARGS, deps)
    expect(await videoMethod(prior.client, prior.ledger, { ...args, idempotency_key: 'new-key' }, deps)).toMatchObject({
      status: 'reconciliation_required', processing_job_key: pilotJobKey, submitted: false })
    expect(gateway.attempts().submissions).toBe(1)
    expect(native.paidCalls()).toEqual([])
    expect(prior.paidCalls()).toEqual([])
  })

  it('explicitly submits ordinary HD under its original source and binds the returned order to the scoped reservation', async () => {
    const { client, ledger, paidCalls } = await fixture({ limitCents: 0 })
    const before = await readProjectBudget(ledger, 2708)
    await updateUpscaleBatchBudget(ledger, { script_id: 2708, batch_id: 'P2-P7', source_task_ids: [42], limit_cny: '9',
      expected_revision: before.revision, authorization: { kind: 'user-answer', reference: 'input/1', text: '项目2708高清预算9元，来源任务[42]' } })
    const gateway = mediaKit({ state: 'accepted' }, { state: 'pending' })
    const args = { ...ARGS, upscale_provider: 'jubian' as const }
    await expect(videoMethod(client, ledger, { ...args, script_id: 2709 })).rejects.toThrow('项目')
    expect(await videoMethod(client, ledger, args, { postprocess: gateway.client })).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
    expect(await videoMethod(client, ledger, args)).toMatchObject({ replayed: true, outcome: 'accepted' })
    expect(await readProjectBudget(ledger, 2708)).toMatchObject({ limit_cents: 0, upscale_batches: [{ reserved_cny: '1.50', remaining_cny: '7.50' }] })
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ upscale_source_task_id: 42, upscale_batch_id: 'P2-P7' })
    await expect(videoMethod(client, ledger, { ...args, idempotency_key: 'second-key' })).rejects.toThrow('原片已有本地高清预留')
    expect(paidCalls()).toHaveLength(1)
    expect(gateway.attempts().submissions).toBe(0)
  })

  it('retains the returned cloud task during a post-acceptance budget refresh failure', async () => {
    const { client, ledger, paidCalls } = await fixture({ failAccounting: true })
    const before = await readProjectBudget(ledger, 2708)
    await updateUpscaleBatchBudget(ledger, { script_id: 2708, batch_id: 'limited', source_task_ids: [42], limit_cny: '9',
      expected_revision: before.revision, authorization: { kind: 'user-answer', reference: 'input', text: '高清专项9元' } })
    const args = { ...ARGS, upscale_provider: 'jubian' as const, model_id: 'AI MediaKit' }
    const result = await videoMethod(client, ledger, args)
    expect(result).toMatchObject({ accepted_task_id: '429001' })
    expect(result.accounting_warning).toBeTypeOf('string')
    expect(paidCalls()).toHaveLength(1)
  })

  it.each([{ sourceId: 99, project: 2708 }, { sourceId: 42, project: 2 }])('rejects a reused payment key for another source or project', async (old) => {
    const { client, ledger, paidCalls } = await fixture()
    await ledger.begin({ idempotencyKey: ARGS.idempotency_key, method: 'video_upscale', requestSha256: 'original',
      scriptId: old.project, upscaleSourceTaskId: old.sourceId })
    await expect(videoMethod(client, ledger, { ...ARGS, upscale_provider: 'jubian' })).rejects.toThrow('该提交键已经绑定其他高清来源')
    expect(paidCalls()).toEqual([])
  })

  it.each(['720p', '1080p'] as const)('reserves project spending for MediaKit %s and queries its original job on replay', async (resolution) => {
    const { client, ledger, calls, paidCalls } = await fixture()
    const gateway = mediaKit({ state: 'accepted' }, { state: 'pending' }, resolution)
    const deps = { postprocess: gateway.client }
    const args = { ...ARGS, resolution }
    expect(await videoMethod(client, ledger, args, deps)).toMatchObject({
      provider: 'volcengine-mediakit', processing_job_key: pilotJobKey, status: 'accepted',
    })
    expect(await videoMethod(client, ledger, args, deps)).toMatchObject({ status: 'pending', replayed: true })
    expect(gateway.attempts()).toEqual({ submissions: 1, queries: 1, claims: 0 })
    expect(calls).toHaveLength(2)
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toMatchObject([{ method: 'video_upscale', quoted_amount: '1.00', outcome: 'accepted' }])
  })

  it.each(['MEDIAKIT_CAPACITY_LIMIT', undefined] as const)('falls back to the budgeted Jubian route once for rejection with code %s', async (code) => {
    const { client, ledger, paidCalls } = await fixture()
    const rejection = { state: 'rejected', ...(code === undefined ? {} : { code }) } as const
    const gateway = mediaKit(rejection, rejection)
    const deps = { postprocess: gateway.client }
    const result = await videoMethod(client, ledger, ARGS, deps)
    expect(result).toMatchObject({
      provider: 'jubian', fallback_from: 'volcengine-mediakit', accepted_task_id: '429001',
    })
    if (code === undefined) expect(result).not.toHaveProperty('fallback_reason')
    else expect(result).toHaveProperty('fallback_reason', code)
    expect(await videoMethod(client, ledger, ARGS, deps)).toMatchObject({ provider: 'jubian', replayed: true })
    expect(gateway.attempts()).toEqual({ submissions: 1, queries: 1, claims: 1 })
    expect(paidCalls()).toHaveLength(1)
  })

  it('requires the shared gateway grant across independent local ledgers even for different caller keys', async () => {
    const first = await fixture()
    const second = await fixture()
    const rejection = { state: 'rejected', code: 'MEDIAKIT_RATE_LIMITED' } as const
    const gateway = mediaKit(rejection, rejection)
    const deps = { postprocess: gateway.client }
    const firstResult = await videoMethod(first.client, first.ledger, ARGS, deps)
    expect(firstResult).toMatchObject({ provider: 'jubian', accepted_task_id: '429001' })
    await expect(videoMethod(second.client, second.ledger, { ...ARGS, idempotency_key: 'pilot-retry-other-desktop' }, deps))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(first.paidCalls()).toHaveLength(1)
    expect(second.paidCalls()).toHaveLength(0)
    expect(await second.ledger.records()).toMatchObject([{ method: 'video_upscale', outcome: 'unknown' }])
    expect(gateway.attempts()).toEqual({ submissions: 2, queries: 0, claims: 2 })
  })

  it('does not submit to Jubian after an uncertain or already accepted Fire job', async () => {
    const { client, ledger, paidCalls } = await fixture()
    const gateway = mediaKit({ state: 'unknown' }, { state: 'failed' })
    const deps = { postprocess: gateway.client }
    expect(await videoMethod(client, ledger, ARGS, deps)).toMatchObject({ status: 'unknown' })
    expect(await videoMethod(client, ledger, ARGS, deps)).toMatchObject({ status: 'failed', replayed: true })
    await expect(videoMethod(client, ledger, SEED_ARGS, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(gateway.attempts()).toEqual({ submissions: 1, queries: 1, claims: 0 })
    expect(paidCalls()).toEqual([])
  })

  it('checks the project cap before starting a paid MediaKit job', async () => {
    const { client, ledger, paidCalls } = await fixture({ limitCents: 99 })
    const gateway = mediaKit({ state: 'accepted' }, { state: 'pending' })
    await expect(videoMethod(client, ledger, ARGS, { postprocess: gateway.client }))
      .rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(gateway.attempts()).toEqual({ submissions: 0, queries: 0, claims: 0 })
    expect(paidCalls()).toEqual([])
  })

  it('keeps the fallback behind the remaining project cap after confirmed rejection', async () => {
    const { client, ledger, paidCalls } = await fixture({ limitCents: 150 })
    const rejection = { state: 'rejected', code: 'MEDIAKIT_RATE_LIMITED' } as const
    const gateway = mediaKit(rejection, rejection)
    await expect(videoMethod(client, ledger, ARGS, { postprocess: gateway.client }))
      .rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(gateway.attempts()).toEqual({ submissions: 1, queries: 0, claims: 0 })
    expect(paidCalls()).toEqual([])
  })

  it('does not apply confirmed rejection to different source material on replay', async () => {
    let sourceUrl = 'https://media.example.test/source.mp4'
    const { client, ledger, paidCalls } = await fixture({ sourceUrl: () => sourceUrl })
    const gateway = mediaKit({ state: 'unknown' }, { state: 'rejected', code: 'MEDIAKIT_RATE_LIMITED' })
    const deps = { postprocess: gateway.client }
    expect(await videoMethod(client, ledger, ARGS, deps)).toMatchObject({ status: 'unknown' })
    sourceUrl = 'https://media.example.test/changed.mp4'
    await expect(videoMethod(client, ledger, ARGS, deps)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
  })

  it('serializes a pending primary route against a simultaneous legacy selector using the same key', async () => {
    const { client, ledger, paidCalls } = await fixture()
    const initial = mediaKit({ state: 'unknown' }, { state: 'unknown' })
    const started = Promise.withResolvers<undefined>()
    const continuePreview = Promise.withResolvers<undefined>()
    const gateway: MediaPostprocessClient = { ...initial.client, previewMediaPostprocess: async (input) => {
      started.resolve(undefined)
      await continuePreview.promise
      return await initial.client.previewMediaPostprocess(input)
    } }
    const first = videoMethod(client, ledger, ARGS, { postprocess: gateway })
    await started.promise
    const concurrent = expect(videoMethod(client, ledger, SEED_ARGS, { postprocess: gateway }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    continuePreview.resolve(undefined)
    await expect(first).resolves.toMatchObject({ status: 'unknown' })
    await concurrent
    expect(initial.attempts()).toEqual({ submissions: 1, queries: 0, claims: 0 })
    expect(paidCalls()).toEqual([])
  })
})

describe('live upscale pricing without operator estimates', () => {
  it('prices default MediaKit 1080p from its live per-minute coefficient before reserving and submitting', async () => {
    const { client, ledger, calls, paidCalls } = await fixture()
    expect(await videoMethod(client, ledger, ARGS)).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
    expect(calls.filter(call => call.path === '/model/charge/getSelectList?taskType=20')).toHaveLength(1)
    expect(paidCalls()).toMatchObject([{ body: { modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT',
      standardId: 27, videoStandardId: 165, duration: 13.5 } }])
    const record = await ledger.find(ARGS.idempotency_key)
    // 0.375 per coefficient-minute, coefficient 4 for 1080p, one started minute.
    expect(record).toMatchObject({ method: 'video_upscale', script_id: 2708,
      outcome: 'accepted', quoted_amount: '1.50', quote_unit: 'CNY', quote_standard_id: 27 })
    expect(Number.isFinite(Date.parse(record?.quote_observed_at ?? ''))).toBe(true)
  })

  it('prices an explicitly named SeedVR2 per item and submits its selectors', async () => {
    const { client, ledger, paidCalls } = await fixture()
    expect(await videoMethod(client, ledger, SEED_ARGS)).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
    expect(paidCalls()).toMatchObject([{ body: { modelId: SEED_ROW.modelId, platformId: 'RUNNING_HUB',
      standardId: 55, videoStandardId: 303, duration: 13.5 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.00', quote_standard_id: 55 })
  })

  it('prices an explicit MediaKit 720p standard with its own coefficient', async () => {
    const { client, ledger, paidCalls } = await fixture()
    await videoMethod(client, ledger, { ...ARGS, resolution: '720p' })
    expect(paidCalls()).toMatchObject([{ body: { modelId: 'AI MediaKit', standardId: 27, videoStandardId: 166 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '0.75', quote_standard_id: 27 })
  })

  it('does not fall back to SeedVR2 when the live catalogue no longer lists MediaKit', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [SEED_ROW] })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not fall back to SeedVR2 when MediaKit no longer offers the default 1080p standard', async () => {
    const mediaKit720 = { ...MEDIAKIT_ROW, videoStandards: [MEDIAKIT_ROW.videoStandards[1]] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [mediaKit720, SEED_ROW] })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
      detail: 'Select one supported output resolution from the live model standards' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('selects SeedVR2 when model_id alone names it', async () => {
    const { client, ledger, paidCalls } = await fixture()
    await videoMethod(client, ledger, { ...ARGS, model_id: SEED_ROW.modelId })
    expect(paidCalls()).toMatchObject([{ body: { modelId: SEED_ROW.modelId, platformId: 'RUNNING_HUB',
      standardId: 55, videoStandardId: 303 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.00', quote_standard_id: 55 })
  })

  it('does not turn a platform without a model into SeedVR2', async () => {
    const { client, ledger, paidCalls } = await fixture()
    await expect(videoMethod(client, ledger, { ...ARGS, platform_id: SEED_ROW.platformId }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { duration: 60, amount: '1.50' },
    { duration: 60.5, amount: '3.00' },
    { duration: 125, amount: '4.50' },
  ])('reserves MediaKit 1080p for every started minute of a $duration second source', async ({ duration, amount }) => {
    const { client, ledger, paidCalls } = await fixture({ duration })
    await videoMethod(client, ledger, ARGS)
    expect(paidCalls()).toMatchObject([{ body: { modelId: 'AI MediaKit', videoStandardId: 165, duration } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: amount, quote_standard_id: 27 })
  })

  it('rejects a non-positive source duration before reserving a per-minute price', async () => {
    const { client, ledger, paidCalls } = await fixture({ duration: 0 })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED',
      detail: 'Invalid source duration for a per-minute upscale price' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('replays an accepted SeedVR2 key from before the MediaKit default without any provider read', async () => {
    const { client, ledger, calls } = await fixture()
    const seedVr2Body = { scriptId: 2708, episodeId: 46744, episodeCount: 1, firstResultId: 123, parentResultId: 456,
      duration: 13.5, taskName: 'task-42-高清转换', taskType: 20, modelId: SEED_ROW.modelId, platformId: SEED_ROW.platformId,
      standardId: 55, videoStandardId: 303, videoUrl: 'https://media.example.test/source.mp4' }
    await ledger.begin({ idempotencyKey: ARGS.idempotency_key, method: 'video_upscale', requestSha256: bodyHash(seedVr2Body),
      scriptId: 2708, quotedAmount: '1.00', quoteUnit: 'CNY', quoteStandardId: 55 })
    await ledger.settle(ARGS.idempotency_key, { httpStatus: 200, applicationCode: 200, responseSha256: null,
      outcome: 'accepted' })
    expect(await videoMethod(client, ledger, ARGS))
      .toMatchObject({ replayed: true, outcome: 'accepted', accepted_task_id: null })
    expect(calls).toEqual([])
    expect(await ledger.records()).toMatchObject([{ request_sha256: bodyHash(seedVr2Body), quoted_amount: '1.00',
      quote_standard_id: 55, outcome: 'accepted' }])
  })

  it('refuses a known price above the current budget without a paid intent or submission', async () => {
    const { client, ledger, paidCalls } = await fixture({ limitCents: 149 })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { price: 1.1, amount: '1.10' },
    { price: 0.07, amount: '0.07' },
    { price: 1.001, amount: '1.01' },
    { price: 0.000001, amount: '0.01' },
    { price: 1e-7, amount: '0.01' },
  ])('reserves the positive per-item price $price without rounding below its decimal amount', async ({ price, amount }) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [{ ...SEED_ROW, unitPrice: price }] })
    await videoMethod(client, ledger, SEED_ARGS)
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: amount, quote_unit: 'CNY' })
  })

  it('resolves explicit model, platform and output resolution with that row\'s price', async () => {
    const row = { ...SEED_ROW, id: 77, modelId: 'fixture-upscale-model', platformId: 'FIXTURE_PLATFORM',
      unitPrice: 1.25, videoStandards: [{ id: 701, modelId: 'fixture-upscale-model', resolution: '720p' }] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [SEED_ROW, row] })
    await videoMethod(client, ledger, { ...ARGS, model_id: row.modelId, platform_id: row.platformId, resolution: '720p' })
    expect(paidCalls()).toMatchObject([{ body: { modelId: row.modelId, platformId: row.platformId,
      standardId: 77, videoStandardId: 701 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.25', quote_standard_id: 77 })
  })

  it('does not inherit the default platform when an explicit model has one different live platform', async () => {
    const row = { ...SEED_ROW, platformId: 'FIXTURE_PLATFORM', unitPrice: 1.25 }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row] })
    await videoMethod(client, ledger, { ...ARGS, model_id: row.modelId })
    expect(paidCalls()).toMatchObject([{ body: { platformId: row.platformId, standardId: row.id } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.25' })
  })

  it('keeps the default platform when the same model is also offered by another platform', async () => {
    const other = { ...MEDIAKIT_ROW, id: 99, platformId: 'FIXTURE_PLATFORM', unitPrice: 0.01 }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [other, MEDIAKIT_ROW] })
    await videoMethod(client, ledger, ARGS)
    expect(paidCalls()).toMatchObject([{ body: { platformId: 'AI_MEDIA_KIT', standardId: 27 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.50', quote_standard_id: 27 })
  })

  it('binds the quote to the selected model and platform instead of another row with the same id', async () => {
    const other = { ...SEED_ROW, platformId: 'FIXTURE_PLATFORM', unitPrice: 0.01 }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [other, { ...SEED_ROW, unitPrice: 1.25 }] })
    await videoMethod(client, ledger, { ...ARGS, model_id: SEED_ROW.modelId, platform_id: SEED_ROW.platformId })
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '1.25', quote_standard_id: 55 })
  })

  it.each([
    { label: 'missing price', row: { ...SEED_ROW, unitPrice: undefined } },
    { label: 'missing unit', row: { ...SEED_ROW, unit: undefined } },
    { label: 'unknown unit', row: { ...SEED_ROW, unit: 'credits' } },
    { label: 'per-second unit', row: { ...SEED_ROW, unit: '元/秒' } },
    { label: 'per-minute coefficient without a standard coefficient', row: { ...SEED_ROW, unit: '元/分钟(1系数)' } },
  ])('refuses $label without an operator estimate or paid submission', async ({ row }) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row] })
    await expect(videoMethod(client, ledger, SEED_ARGS)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([0, -1, Number.MAX_SAFE_INTEGER])('rejects unusable per-item price %s without a paid submission', async (price) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [{ ...SEED_ROW, unitPrice: price }] })
    await expect(videoMethod(client, ledger, SEED_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('rejects a non-finite number decoded from the provider catalogue', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogueOverflow: true })
    await expect(videoMethod(client, ledger, SEED_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it.each([
    { label: 'missing price', row: { ...SEED_ROW, unitPrice: undefined } },
    { label: 'null price', row: { ...SEED_ROW, unitPrice: null } },
    { label: 'missing unit', row: { ...SEED_ROW, unit: undefined } },
    { label: 'unresolved coefficient', row: { ...SEED_ROW, unit: '元/分钟(1系数)' } },
  ])('preserves an existing operator-approved estimate for $label', async ({ row }) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row], approvedEstimate: '2.50' })
    await videoMethod(client, ledger, SEED_ARGS)
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '2.50', quote_unit: 'CNY',
      quote_standard_id: SEED_ROW.id })
  })

  it('preserves an existing operator-approved estimate for a MediaKit standard without a coefficient', async () => {
    const row = { ...MEDIAKIT_ROW, videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p' }] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row], approvedEstimate: '2.50' })
    await videoMethod(client, ledger, ARGS)
    expect(paidCalls()).toMatchObject([{ body: { modelId: 'AI MediaKit', standardId: 27, videoStandardId: 165 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '2.50', quote_standard_id: 27 })
  })

  it.each([0, -1, 'NaN'])('does not substitute an operator estimate for invalid price %s', async (price) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [{ ...SEED_ROW, unitPrice: price }],
      approvedEstimate: '2.50' })
    await expect(videoMethod(client, ledger, SEED_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not substitute an operator estimate for a non-finite provider price', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogueOverflow: true, approvedEstimate: '2.50' })
    await expect(videoMethod(client, ledger, SEED_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('requires the default model to remain present in the live catalogue', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [] })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('propagates a catalogue application-level 403 without a paid intent or submission', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogueDenied: true })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('replays an accepted upscale after opening the ledger again without another provider request', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture()
    await videoMethod(client, ledger, ARGS)
    const count = calls.length
    expect(await videoMethod(client, new JubianLedger({ root }), ARGS))
      .toMatchObject({ replayed: true, outcome: 'accepted', accepted_task_id: null })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.records()).toHaveLength(1)
  })

  it('retains an interrupted submission as unknown and never resubmits the same key', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture({ submitInterrupted: true })
    await expect(videoMethod(client, ledger, ARGS)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ outcome: 'unknown', quoted_amount: '1.50' })
    const count = calls.length
    expect(await videoMethod(client, new JubianLedger({ root }), ARGS))
      .toMatchObject({ replayed: true, outcome: 'unknown', accepted_task_id: null })
    expect(calls).toHaveLength(count)
    expect(paidCalls()).toHaveLength(1)
  })
})

describe('MediaKit generative upscale pricing', () => {
  it.each([
    { standard: GENERATIVE_720P, duration: 13.5, amount: '10.00' },
    { standard: GENERATIVE_1080P, duration: 13.5, amount: '20.00' },
    { standard: GENERATIVE_1080P, duration: 60.5, amount: '40.00' },
  ])('reserves the maximum FPS band for $standard.resolution over $duration seconds', async ({ standard, duration, amount }) => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [MEDIAKIT_ROW, GENERATIVE_ROW], duration })
    const args = { ...GENERATIVE_ARGS, resolution: standard.resolution }
    expect(await videoMethod(client, ledger, args)).toMatchObject({ outcome: 'accepted', accepted_task_id: '429001' })
    expect(paidCalls()).toMatchObject([{ body: { taskType: 20, modelId: GENERATIVE_MODEL_ID,
      platformId: GENERATIVE_ROW.platformId, standardId: GENERATIVE_ROW.id,
      videoStandardId: standard.id, duration } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({
      outcome: 'accepted', quoted_amount: amount, quote_standard_id: GENERATIVE_ROW.id, quote_unit: 'CNY',
    })
  })

  it('uses a different live base price with a matching 1080p child price', async () => {
    const child = { ...GENERATIVE_1080P, id: 912, price: 6.5, width: undefined, height: undefined }
    const row = { ...GENERATIVE_ROW, id: 722, unitPrice: 3.25, videoStandards: [child] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row] })
    await videoMethod(client, ledger, GENERATIVE_ARGS)
    expect(paidCalls()).toMatchObject([{ body: { standardId: 722, videoStandardId: 912 } }])
    expect(await ledger.find(ARGS.idempotency_key)).toMatchObject({ quoted_amount: '26.00', quote_standard_id: 722 })
  })

  it('refuses a reservation that fits only the stated 30 FPS price', async () => {
    const { client, ledger, paidCalls } = await fixture({ catalogue: [GENERATIVE_ROW], limitCents: 1999 })
    await expect(videoMethod(client, ledger, GENERATIVE_ARGS)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('replays the original reservation without another catalogue read or conversion', async () => {
    const { client, ledger, root, calls, paidCalls } = await fixture({ catalogue: [GENERATIVE_ROW] })
    await videoMethod(client, ledger, GENERATIVE_ARGS)
    const initialCalls = calls.length
    expect(await videoMethod(client, new JubianLedger({ root }), GENERATIVE_ARGS))
      .toMatchObject({ replayed: true, outcome: 'accepted' })
    expect(calls).toHaveLength(initialCalls)
    expect(paidCalls()).toHaveLength(1)
    expect(await ledger.records()).toMatchObject([{ quoted_amount: '20.00', quote_standard_id: GENERATIVE_ROW.id }])
  })

  it.each([
    { label: 'a missing child price', child: { ...GENERATIVE_1080P, price: undefined } },
    { label: 'a conflicting child price', child: { ...GENERATIVE_1080P, price: 5.01 } },
    { label: 'a non-positive child price', child: { ...GENERATIVE_1080P, price: 0 } },
    { label: 'a text child price', child: { ...GENERATIVE_1080P, price: '5' } },
    { label: 'an unsupported FPS band', child: { ...GENERATIVE_1080P, frames: 60 } },
    { label: 'a missing FPS band', child: { ...GENERATIVE_1080P, frames: undefined } },
    { label: 'an unsupported resolution', child: { ...GENERATIVE_1080P, resolution: '4K' } },
    { label: 'pixel dimensions instead of the known shape', child: { ...GENERATIVE_1080P, width: 1920, height: 1080 } },
    { label: 'a height without a width', child: { ...GENERATIVE_1080P, height: 1080 } },
    { label: 'an unsupported platform', child: GENERATIVE_1080P, platformId: 'OTHER_PLATFORM' },
  ])('does not reserve or submit for $label without a verified quote', async ({ child, platformId }) => {
    const row = { ...GENERATIVE_ROW, platformId: platformId ?? GENERATIVE_ROW.platformId, videoStandards: [child] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row] })
    const args = { ...GENERATIVE_ARGS, platform_id: row.platformId, resolution: child.resolution }
    await expect(videoMethod(client, ledger, args)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('refuses to choose between duplicate 1080p children', async () => {
    const row = { ...GENERATIVE_ROW, videoStandards: [GENERATIVE_1080P, { ...GENERATIVE_1080P, id: 999 }] }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [row] })
    await expect(videoMethod(client, ledger, GENERATIVE_ARGS)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })

  it('does not quote an ID shared by two specs or by a spec for another model', () => {
    const selected = { modelId: GENERATIVE_MODEL_ID, platformId: GENERATIVE_ROW.platformId,
      standardId: GENERATIVE_ROW.id, videoStandardId: GENERATIVE_1080P.id }
    const shared = [{ ...GENERATIVE_720P, id: GENERATIVE_1080P.id }, GENERATIVE_1080P]
    expect(readUpscaleQuote([{ ...GENERATIVE_ROW, videoStandards: shared }], selected, 13.5)).toEqual({})
    const mismatched = [{ ...GENERATIVE_1080P, modelId: 'other-model' }]
    expect(readUpscaleQuote([{ ...GENERATIVE_ROW, videoStandards: mismatched }], selected, 13.5)).toEqual({})
  })

  it('refuses a legacy zero-width coefficient on the generative pricing route', async () => {
    const child = { ...GENERATIVE_1080P, width: 0, height: 2 }
    const { client, ledger, paidCalls } = await fixture({ catalogue: [{ ...GENERATIVE_ROW, videoStandards: [child] }] })
    await expect(videoMethod(client, ledger, GENERATIVE_ARGS)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' })
    expect(paidCalls()).toEqual([])
    expect(await ledger.records()).toEqual([])
  })
})

describe('selected upscale quote validation', () => {
  it.each([undefined, null, {}, 'catalogue'])('rejects a non-array catalogue %j', (catalogue) => {
    expect(() => readUpscaleQuote(catalogue, SELECTED, 13.5)).toThrow('Invalid live upscale price')
  })

  it('rejects a catalogue with no exact selected row', () => {
    expect(() => readUpscaleQuote([], SELECTED, 13.5)).toThrow('Invalid live upscale price')
  })

  it('skips non-object and mismatching rows before using an exact standardId match', () => {
    const { id, ...row } = SEED_ROW
    expect(readUpscaleQuote([null, [], 1, {}, { ...SEED_ROW, modelId: 'other-model' },
      { ...SEED_ROW, platformId: 'OTHER_PLATFORM' }, { ...SEED_ROW, id: 99 },
      { ...row, standardId: id }], SELECTED, 13.5)).toEqual({ amount: '1.00', unit: 'CNY' })
  })

  it.each([undefined, null])('leaves missing price %j to the existing operator-estimate policy', (price) => {
    expect(readUpscaleQuote([{ ...SEED_ROW, unitPrice: price }], SELECTED, 13.5)).toEqual({})
  })

  it.each(['1', 'NaN', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1, 0, {}, [], true])
  ('rejects malformed or nonpositive price %j', (price) => {
    expect(() => readUpscaleQuote([{ ...SEED_ROW, unitPrice: price }], SELECTED, 13.5)).toThrow('Invalid live upscale price')
  })

  it.each([
    { price: 1e-7, amount: '0.01' },
    { price: 0.29, amount: '0.29' },
    { price: 90071992547409.9, amount: '90071992547409.90' },
  ])('quotes safe decimal price $price as $amount', ({ price, amount }) => {
    expect(readUpscaleQuote([{ ...SEED_ROW, unitPrice: price }], SELECTED, 13.5)).toEqual({ amount, unit: 'CNY' })
  })

  it.each([90071992547409.92, Number.MAX_SAFE_INTEGER, 1e21])('rejects a quote outside safe cents: %s', (price) => {
    expect(() => readUpscaleQuote([{ ...SEED_ROW, unitPrice: price }], SELECTED, 13.5)).toThrow('Invalid live upscale price')
  })

  it('quotes a per-item price without reading the duration', () => {
    expect(readUpscaleQuote([SEED_ROW], SELECTED, Number.NaN)).toEqual({ amount: '1.00', unit: 'CNY' })
  })

  it.each([
    { duration: 13.5, videoStandardId: 165, amount: '1.50' },
    { duration: 60, videoStandardId: 165, amount: '1.50' },
    { duration: 60.01, videoStandardId: 165, amount: '3.00' },
    { duration: 13.5, videoStandardId: 166, amount: '0.75' },
    { duration: 125, videoStandardId: 166, amount: '2.25' },
  ])('quotes MediaKit standard $videoStandardId for $duration seconds as $amount', ({ duration, videoStandardId, amount }) => {
    expect(readUpscaleQuote([MEDIAKIT_ROW], { ...MEDIAKIT_1080P, videoStandardId }, duration))
      .toEqual({ amount, unit: 'CNY' })
  })

  it.each([
    { label: 'an absent standard', standards: [] },
    { label: 'a non-list standard field', standards: null },
    { label: 'a non-object standard', standards: [null, 165] },
    { label: 'a missing coefficient', standards: [{ id: 165, width: 0 }] },
    { label: 'a fractional coefficient', standards: [{ id: 165, height: 1.5, width: 0 }] },
    { label: 'a zero coefficient', standards: [{ id: 165, height: 0, width: 0 }] },
    { label: 'a text coefficient', standards: [{ id: 165, height: '4', width: 0 }] },
    { label: 'a height without the zero width', standards: [{ id: 165, height: 4 }] },
    { label: 'pixel dimensions', standards: [{ id: 165, height: 1920, width: 1080 }] },
  ])('leaves $label to the existing operator-estimate policy', ({ standards }) => {
    expect(readUpscaleQuote([{ ...MEDIAKIT_ROW, videoStandards: standards }], MEDIAKIT_1080P, 13.5)).toEqual({})
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('rejects unusable duration %s for a per-minute price', (duration) => {
    expect(() => readUpscaleQuote([MEDIAKIT_ROW], MEDIAKIT_1080P, duration))
      .toThrow('Invalid source duration for a per-minute upscale price')
  })

  it('rejects a per-minute quote outside safe cents', () => {
    expect(() => readUpscaleQuote([MEDIAKIT_ROW], MEDIAKIT_1080P, 1e300)).toThrow('Invalid live upscale price')
  })
})
