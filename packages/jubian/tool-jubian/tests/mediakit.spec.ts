/** Original-key recovery and fail-closed reads for the MediaKit pilot. */
import { createHash } from 'node:crypto'
import { fixtureHistoryClient } from './fixtures/history-write-client.ts'
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { MuseMediaPostprocessInput, MuseMediaPostprocessJobKey } from '@deepseek-ai/dsh-muse-account'
import { expect, it, onTestFinished, vi } from 'vitest'
import { priorUpscaleGateway, readMediaPostprocess, routeMediaPostprocess, withMediaPostprocessLock, type MediaPostprocessClient } from '../src/mediakit.ts'
import { bodyHash } from '../src/write.ts'

const key = 'reviewed-media-key'
const jobKey = brandString<MuseMediaPostprocessJobKey>('b'.repeat(64))
const input = { operation: 'upscale', scriptId: 7, taskId: 14, videoUrl: 'https://source.example/episode.mp4', resolution: '1080p' } as const
const ready = { state: 'ready', jobKey, amount: '1.00', unit: 'CNY' } as const
const digest = createHash('sha256').update(key).digest('hex')

it('only blocks a different key on its original HD gateway source and holds requests when the original order binding is missing or conflicting', async () => {
  const ledger = await ledgerFixture()
  await route(ledger, gatewayFixture(), input)
  expect(await priorUpscaleGateway(ledger, key, 7, 14)).toBeUndefined()
  expect(await priorUpscaleGateway(ledger, 'other', 8, 14)).toBeUndefined()
  expect(await priorUpscaleGateway(ledger, 'other', 7, 19)).toBeUndefined()
  const path = join(ledger.root, 'media-postprocess', digest + '.json')
  const binding = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  await writeFile(path, JSON.stringify({ ...binding, stage: 'erase_subtitle' }))
  await expect(priorUpscaleGateway(ledger, 'other', 7, 14)).rejects.toThrow('未核对来源')
  await unlink(path)
  await expect(priorUpscaleGateway(ledger, 'other', 7, 14)).rejects.toThrow('未核对来源')
})

async function ledgerFixture() {
  const root = await mkdtemp(join(tmpdir(), 'jubian-mediakit-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  return new JubianLedger({ root, defaultLimitCents: () => 5_000 })
}

function gatewayFixture() {
  return {
    previewMediaPostprocess: vi.fn<MediaPostprocessClient['previewMediaPostprocess']>().mockResolvedValue(ready),
    submitMediaPostprocess: vi.fn<MediaPostprocessClient['submitMediaPostprocess']>().mockResolvedValue({ state: 'unknown' }),
    statusMediaPostprocess: vi.fn<MediaPostprocessClient['statusMediaPostprocess']>()
      .mockResolvedValue({ state: 'unknown', code: 'query_unconfirmed' }),
    claimMediaPostprocessFallback: vi.fn<MediaPostprocessClient['claimMediaPostprocessFallback']>().mockResolvedValue(false),
  }
}

function route(ledger: JubianLedger, gateway: MediaPostprocessClient, source: MuseMediaPostprocessInput = input,
  signal?: AbortSignal, readJubianCredential?: () => Promise<string | undefined>) {
  return withMediaPostprocessLock(ledger, key, () => routeMediaPostprocess(fixtureHistoryClient(),
    ledger, key, source.operation, source.taskId, gateway, async () => source, signal, readJubianCredential,
  ), signal)
}

it('keeps an ineligible quote on the legacy route without creating a paid reservation', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  gateway.previewMediaPostprocess.mockResolvedValueOnce({ state: 'ineligible' })
  await expect(route(ledger, gateway)).resolves.toEqual({ route: 'jubian' })
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it('fails closed on an unavailable quote and preserves caller cancellation', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture(), caller = new AbortController()
  gateway.previewMediaPostprocess.mockRejectedValueOnce(new Error('synthetic gateway error'))
    .mockImplementationOnce(async () => { caller.abort(); throw new Error('synthetic transport cancellation') })
  await expect(route(ledger, gateway)).rejects.toMatchObject({ code: 'NETWORK_ERROR' })
  await expect(route(ledger, gateway, input, caller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it('preserves a changed Muse account during preview without spending or falling back', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  gateway.previewMediaPostprocess.mockRejectedValueOnce(new HarnessError('Account changed', 'MEDIAKIT_ACCOUNT_CHANGED'))
  await expect(route(ledger, gateway)).rejects.toMatchObject({ code: 'MEDIAKIT_ACCOUNT_CHANGED' })
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it('preserves a lost Jubian credential before sending the preview', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  const readCredential = vi.fn<() => Promise<string | undefined>>().mockRejectedValue(new JubianError('AUTHENTICATION_REQUIRED'))
  await expect(route(ledger, gateway, input, undefined, readCredential)).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' })
  expect(gateway.previewMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it.each([
  ['MEDIAKIT_SOURCE_UNVERIFIED', '火山预检未能验证剧变源视频，请核对当前账号及原任务。'],
  ['MEDIAKIT_EXISTING_PROCESSING', '此源视频已有一笔火山处理，请使用原任务编号查询。'],
  ['MEDIAKIT_UNAVAILABLE', '火山接入预检不可用，本次仅预检，未向火山提交付费请求。此前的处理单请按原编号查询。'],
])('reports preview failure %s without submitting or reserving', async (code, message) => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  gateway.previewMediaPostprocess.mockRejectedValueOnce(new HarnessError('synthetic detail', code))
  const preview = route(ledger, gateway)
  await expect(preview).rejects.toMatchObject({ code: code === 'MEDIAKIT_UNAVAILABLE' ? 'NETWORK_ERROR' : code })
  await expect(preview).rejects.toThrow(message)
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
  expect(await ledger.records()).toEqual([])
})

it.each([ready, { ...ready, defaultRouting: false }, { ...ready, defaultRouting: true }])(
  'uses one private credential and records only the request digest for preview $defaultRouting', async (quote) => {
    const ledger = await ledgerFixture(), gateway = gatewayFixture()
    const token = 'offline-jubian-auth', readJubianCredential = vi.fn(async () => token)
    gateway.previewMediaPostprocess.mockResolvedValueOnce(quote)
    const result = await route(ledger, gateway, input, undefined, readJubianCredential)
    expect(gateway.previewMediaPostprocess).toHaveBeenCalledExactlyOnceWith(input, undefined, token)
    expect(gateway.submitMediaPostprocess).toHaveBeenCalledExactlyOnceWith({ ...input, jobKey,
      ...('defaultRouting' in quote && quote.defaultRouting ? { quoteAmount: ready.amount } : {}) }, undefined, token)
    expect(await ledger.find('muse-mediakit-' + digest)).toMatchObject({
      request_sha256: bodyHash({ ...input, jobKey }), quoted_amount: ready.amount })
    expect(JSON.parse(await readFile(join(ledger.root, 'media-postprocess', digest + '.json'), 'utf8'))).toEqual({
      stage: input.operation, taskId: input.taskId, jobKey, requestDigest: bodyHash({ ...input }) })
    expect(JSON.stringify(result)).not.toContain(token)
    await route(ledger, gateway, input, undefined, readJubianCredential)
    expect(readJubianCredential).toHaveBeenCalledTimes(1)
  },
)

it('reports the original job if another ledger writer records it during preview', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  gateway.previewMediaPostprocess.mockImplementationOnce(async () => {
    await ledger.begin({ idempotencyKey: 'muse-mediakit-' + digest, method: 'video_upscale',
      requestSha256: bodyHash({ ...input, jobKey }), scriptId: input.scriptId, quotedAmount: '1.00', quoteUnit: 'CNY' })
    return ready
  })
  await expect(route(ledger, gateway)).resolves.toMatchObject({ route: 'mediakit',
    result: { processing_job_key: jobKey, status: 'unknown', reason: 'query_unconfirmed', replayed: true } })
  expect(gateway.submitMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.statusMediaPostprocess).toHaveBeenCalledExactlyOnceWith(jobKey, undefined)
})

it('refuses to recover a different task or a missing local binding', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  await route(ledger, gateway)
  await expect(route(ledger, gateway, { ...input, operation: 'erase_subtitle' })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(route(ledger, gateway, { ...input, taskId: 15 })).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await unlink(join(ledger.root, 'media-postprocess', digest + '.json'))
  await expect(route(ledger, gateway)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
  expect(gateway.statusMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
})

it('reconciles a later rejection through its persisted job key, preserving the original caller signal', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture(), { signal } = new AbortController()
  await route(ledger, gateway)
  gateway.statusMediaPostprocess.mockResolvedValueOnce({ state: 'rejected', code: 'MEDIAKIT_RATE_LIMITED' })
  const answer = await route(ledger, gateway, input, signal)
  expect(answer).toMatchObject({ route: 'backup', ledgerKey: 'muse-mediakit-backup-' + jobKey })
  expect(gateway.statusMediaPostprocess).toHaveBeenCalledExactlyOnceWith(jobKey, signal)
  expect(gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
  if (answer.route !== 'backup') throw Error('Expected a backup after verified rejection')
  await expect(answer.beforeReserve()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(gateway.claimMediaPostprocessFallback).toHaveBeenCalledExactlyOnceWith(jobKey, signal)
})

it('resumes the existing Jubian erasure after a gateway fallback, even if the gateway is offline', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  const source = { operation: 'erase_subtitle', scriptId: 7241, taskId: 1078535, videoUrl: input.videoUrl } as const
  gateway.submitMediaPostprocess.mockResolvedValueOnce({ state: 'rejected', code: 'MEDIAKIT_RATE_LIMITED' })
  const original = await route(ledger, gateway, source)
  if (original.route !== 'backup') throw Error('Expected the first confirmed rejection to offer fallback')
  await ledger.begin({ idempotencyKey: original.ledgerKey, method: 'erase_subtitle', scriptId: source.scriptId,
    requestSha256: bodyHash({ source: source.taskId }), quotedAmount: '1.00', quoteUnit: 'CNY' })
  for (const service of [gateway, undefined]) {
    const replay = await routeMediaPostprocess(fixtureHistoryClient(), ledger, key, source.operation, source.taskId,
      service, () => { throw Error('Query the existing secondary, not the original source') })
    if (replay.route !== 'backup') throw Error('Lost the existing secondary operation')
    expect(replay.ledgerKey).toBe(original.ledgerKey)
    await expect(replay.beforeReserve()).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  }
  expect(gateway.statusMediaPostprocess).not.toHaveBeenCalled()
  expect(gateway.claimMediaPostprocessFallback).not.toHaveBeenCalled()
  expect(gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
})

it('requires a current gateway and valid key to query or download, and projects only safe status fields', async () => {
  const gateway = gatewayFixture()
  await expect(readMediaPostprocess(undefined, jobKey)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  await expect(readMediaPostprocess(gateway, '../other-job')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(gateway.statusMediaPostprocess).not.toHaveBeenCalled()
  await expect(readMediaPostprocess(gateway, jobKey)).resolves.toEqual({ provider: 'volcengine-mediakit',
    processing_job_key: jobKey, status: 'unknown', reason: 'query_unconfirmed' })
})

it('uses the original account grant when resuming an explicit Jubian erasure route', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  const source = { operation: 'erase_subtitle', scriptId: 7241, taskId: 1078565, videoUrl: input.videoUrl } as const
  await route(ledger, gateway, source)
  gateway.statusMediaPostprocess.mockResolvedValueOnce({ state: 'rejected' })
  gateway.claimMediaPostprocessFallback.mockResolvedValueOnce(true)
  const decision = await routeMediaPostprocess(fixtureHistoryClient(), ledger, key, source.operation, source.taskId,
    undefined, async () => source, undefined, undefined, undefined, gateway)
  if (decision.route !== 'backup') throw Error('Original account grant is missing')
  await decision.beforeReserve()
  expect(gateway.claimMediaPostprocessFallback).toHaveBeenCalledExactlyOnceWith(jobKey, undefined)
  expect(gateway.submitMediaPostprocess).toHaveBeenCalledTimes(1)
})

it('downloads an erasure with its exact original source through the verified gateway, including on resume', async () => {
  const ledger = await ledgerFixture(), gateway = gatewayFixture()
  const source = { operation: 'erase_subtitle', scriptId: 7241, taskId: 1078605, videoUrl: input.videoUrl } as const
  const output = join(ledger.root, 'EP03-P4.mp4'), origin = 'https://completed.example'
  await route(ledger, gateway, source)
  gateway.statusMediaPostprocess.mockResolvedValue({ state: 'completed', downloadOrigin: origin,
    videoUrl: origin + '/converted.mp4?signature=private' })
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(Buffer.from('000000106674797069736f6d00000000', 'hex')))
  onTestFinished(() => { fetch.mockRestore() })
  const binding = { provider: 'volcengine-mediakit', stage: source.operation, script_id: source.scriptId,
    source_task_id: source.taskId, processing_job_key: jobKey,
    source_url_sha256: createHash('sha256').update(source.videoUrl).digest('hex') }
  for (const reused of [false, true]) {
    const saved = await readMediaPostprocess(gateway, jobKey, output, undefined, ledger)
    expect(saved).toMatchObject({ status: 'completed', reused, subtitle_erasure: binding })
    const text = await readFile(String(saved.download_receipt_path), 'utf8')
    expect(JSON.parse(text)).toMatchObject({ subtitle_erasure: binding })
    expect(text).not.toContain('signature')
  }
  await expect(readMediaPostprocess(gateway, jobKey, output)).resolves.toMatchObject({ reused: true, subtitle_erasure: binding })
  await expect(readMediaPostprocess(gateway, 'e'.repeat(64), output)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  const index = join(ledger.root, 'media-postprocess', `erasure-${jobKey}.json`)
  await writeFile(index, JSON.stringify({ ...binding, processing_job_key: 'c'.repeat(64) }))
  await expect(readMediaPostprocess(gateway, jobKey, output, undefined, ledger)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  expect(fetch).toHaveBeenCalledTimes(1)
})
