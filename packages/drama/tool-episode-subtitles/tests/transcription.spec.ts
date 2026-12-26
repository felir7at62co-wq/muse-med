/** Local reuse, receipt inspection and the one-shot Host decision for new recognition. */
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MuseAsrError } from '@deepseek-ai/dsh-muse-account'
import { afterEach, expect, it, vi } from 'vitest'
import type { UploadApproval } from '../src/approval.ts'
import { runEpisodeSubtitles, type EpisodeSubtitlesArgs } from '../src/tool.ts'
import { approve, fakeRules, gateway, project, services, settings } from './fixture.ts'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

async function setup(shots = 2, packSeconds = 600, seconds = 3) {
  const f = await project(shots, seconds)
  cleanups.push(f.cleanup)
  const g = gateway(f.root, f.script)
  const status = vi.spyOn(g.account, 'status')
  const upload = vi.spyOn(g.account, 'submitAudio')
  const inspect = vi.spyOn(g.account, 'audioStatus')
  const prices = vi.spyOn(g.account, 'audioServices')
  const approval = { loginIdentity: vi.fn(approve.loginIdentity), ask: vi.fn(approve.ask) }
  const deps = services(g.account, fakeRules())
  const call = (args: Partial<EpisodeSubtitlesArgs> = {}, channel: UploadApproval | null = approval) =>
    runEpisodeSubtitles({ source: 'local', project: f.root, episodes: [1], ...args }, { ...settings, packSeconds, uploadRetryBudgetMs: 120_000 },
      { ...deps, approval: channel ?? undefined })
  const request = () => call({ transcription: 'request', wait_seconds: 0 })
  const query = () => call({ transcription: 'inspect', wait_seconds: 0 })
  const packs = join(f.root, 'transcript', 'packs')
  const manifest = async () => join(packs, (await readdir(packs)).find(name => name.endsWith('.json'))!)
  return { f, g, call, request, query, status, upload, inspect, prices, approval, manifest, packs }
}

it('defaults to local for every waiting budget and reports all missing shots without touching the account', async () => {
  const { f, call, query, status, upload, inspect, prices, approval } = await setup(12)
  for (const result of [await call(), await call({ wait_seconds: 0 }), await call({ wait_seconds: 30 }), await query()]) {
    expect(result).toMatchObject({ status: 'blocked', blocked: [{ episode: 1, reason: 'asr_missing',
      shots: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] }], asr: { new_seconds: 0, pending_packs: 0 } })
    expect(result).not.toHaveProperty('next')
  }
  await expect(readdir(join(f.root, 'transcript'))).rejects.toMatchObject({ code: 'ENOENT' })
  for (const operation of [status, upload, inspect, prices, approval.ask]) expect(operation).not.toHaveBeenCalled()
})

it('requires the live question channel even when request and a wait are explicitly supplied', async () => {
  const { call, prices, upload, inspect, approval } = await setup()
  expect(await call({ transcription: 'request', wait_seconds: 30 }, null)).toMatchObject({
    status: 'blocked', blocked: [{ reason: 'asr_approval_required', shots: [1, 2] }] })
  for (const operation of [prices, upload, inspect, approval.ask]) expect(operation).not.toHaveBeenCalled()
  await expect(call({ method: 'review', transcription: 'request' })).rejects.toMatchObject({ code: 'INVALID_ARGS' })
})

it('uses the chosen route and measured price, only queries the original job, then builds offline from the cache', async () => {
  const { request, query, call, approval, status, upload, inspect, prices, g } = await setup()
  expect(await request()).toMatchObject({ status: 'waiting', pending_shots: { 1: [1, 2] }, asr: { new_seconds: 6, pending_packs: 1 },
    next: { args: { transcription: 'inspect' } } })
  expect(approval.ask).toHaveBeenCalledTimes(1)
  const detail = approval.ask.mock.calls[0]![0].detail!
  expect(detail).toContain('第1集镜头 1、2')
  expect(detail).toContain('flash 每小时 1.8 元，含拼接间隔共 7.60 秒，预估 0.01 元')
  expect(detail).not.toContain('fixture-login')
  expect(upload.mock.calls[0]?.slice(6)).toEqual(['flash', 'fixture-login'])
  expect(await call()).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_receipt', shots: [1, 2] }] })
  expect(inspect).not.toHaveBeenCalled()
  expect(await query()).toMatchObject({ status: 'waiting', pending_shots: { 1: [1, 2] } })
  g.complete()
  expect(await query()).toMatchObject({ status: 'ready', asr: { new_seconds: 0, pending_packs: 0 } })
  expect(inspect.mock.calls.map(([id]) => id)).toEqual([upload.mock.calls[0]![1], upload.mock.calls[0]![1]])
  expect(upload).toHaveBeenCalledTimes(1)
  vi.clearAllMocks()
  expect(await call()).toMatchObject({ status: 'ready', ready: [1] })
  for (const operation of [status, upload, inspect, prices, approval.ask]) expect(operation).not.toHaveBeenCalled()
})

it('preserves a prior SRT on a mixed hit, lists only the missing shot, and scopes the next grant to that shot', async () => {
  const { f, g, request, call, query, upload, approval } = await setup(3)
  await request()
  g.complete()
  await query()
  const srt = join(f.root, 'editing', '01.srt')
  const previous = await readFile(srt)
  await f.regenerate(2, '换过的音频')
  expect(await call({ wait_seconds: 0 })).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_missing', shots: [2] }] })
  expect(await query()).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_missing', shots: [2] }] })
  expect(await readFile(srt)).toEqual(previous)
  expect(upload).toHaveBeenCalledTimes(1)
  expect(await request()).toMatchObject({ status: 'waiting', pending_shots: { 1: [2] } })
  expect(approval.ask.mock.calls[1]?.[0].detail).toContain('第1集镜头 2\n')
  expect(g.submits[1]).toEqual([await f.audioSha(2)])
})

it('keeps a pending receipt distinct from uncovered shots of the same episode', async () => {
  const { f, request, call, query, upload } = await setup(3)
  await request()
  await f.regenerate(2, '换过的音频')
  expect(await call()).toMatchObject({ status: 'blocked', blocked: [
    { reason: 'asr_receipt', shots: [1, 3] }, { reason: 'asr_missing', shots: [2] }] })
  expect(await query()).toMatchObject({ status: 'blocked', pending_shots: { 1: [1, 3] }, blocked: [
    { reason: 'asr_missing', shots: [2] }], asr: { pending_packs: 1 } })
  expect(upload).toHaveBeenCalledTimes(1)
})

it('never interprets a declined, unscoped or custom reply as permission and leaves no phantom pack', async () => {
  const { call, request, approval, upload, packs } = await setup()
  approval.ask.mockImplementationOnce(async question => ({ answers: [{ id: question.id, selected: ['不上传'] }] }))
    .mockImplementationOnce(async question => ({ answers: [{ id: 'another-batch', selected: [question.intent!.approve] }] }))
    .mockImplementationOnce(async question => ({ answers: [{ id: question.id, selected: [], custom: '同意' }] }))
  for (let i = 0; i < 3; i++) {
    expect(await request()).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_declined', shots: [1, 2] }],
      asr: { new_seconds: 0, pending_packs: 0 } })
    expect(await readdir(packs)).toEqual(['pcm'])
  }
  expect(await call()).toMatchObject({ blocked: [{ reason: 'asr_missing' }] })
  expect(upload).not.toHaveBeenCalled()
})

it('stops before approval on an unverified login or missing price and before upload on a changed login or price', async () => {
  const { request, approval, status, prices, upload } = await setup()
  status.mockResolvedValueOnce({ state: 'signed-in', username: 'alice', verified: false })
  expect(await request()).toMatchObject({ blocked: [{ reason: 'sign_in_required' }] })
  const noPrice = { services: [{ service_version: 'flash', yuan_per_hour: null }],
    default: 'flash', routes: { subtitles: 'flash', screenplay: 'flash' } } as const
  prices.mockResolvedValueOnce(noPrice)
  expect(await request()).toMatchObject({ blocked: [{ reason: 'asr_quote_unavailable' }] })
  expect(approval.ask).not.toHaveBeenCalled()
  approval.ask.mockImplementationOnce(async (question) => {
    approval.loginIdentity.mockResolvedValueOnce('different-login')
    return await approve.ask(question)
  })
  expect(await request()).toMatchObject({ blocked: [{ reason: 'asr_account_changed' }] })
  approval.ask.mockImplementationOnce(async (question) => {
    prices.mockResolvedValueOnce({ ...noPrice, services: [{ service_version: 'flash', yuan_per_hour: 12 }] })
    return await approve.ask(question)
  })
  expect(await request()).toMatchObject({ blocked: [{ reason: 'asr_quote_unavailable' }] })
  expect(upload).not.toHaveBeenCalled()
})

it('does not upload a staged pack after loss of its receipt, even on an explicit new request', async () => {
  const { request, query, manifest, upload, inspect, approval } = await setup()
  await request()
  const file = await manifest()
  const pack = JSON.parse(await readFile(file, 'utf8')) as { receipt?: string; status: string }
  await rm(pack.receipt!)
  delete pack.receipt
  pack.status = 'staged'
  await writeFile(file, JSON.stringify(pack))
  for (const outcome of [await query(), await request()]) {
    expect(outcome).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_uncertain', shots: [1, 2] }] })
    expect(outcome).not.toHaveProperty('next')
  }
  expect(upload).toHaveBeenCalledTimes(1)
  expect(approval.ask).toHaveBeenCalledTimes(1)
  expect(inspect).not.toHaveBeenCalled()
})

it.each(['upload-timeout', 'request_rate', 'upload_busy'] as const)('does not retry %s or reupload when the gateway cannot find the original job', async (code) => {
  const { request, query, inspect, upload, approval } = await setup()
  upload.mockRejectedValueOnce(new MuseAsrError(code, 1))
  const result = await request()
  expect(result).toMatchObject({ status: 'blocked', asr: { new_seconds: 0, pending_packs: 0, retry_after: 1 } })
  expect(result).not.toHaveProperty('next')
  inspect.mockRejectedValue(new MuseAsrError('job-not-found'))
  for (const outcome of [await query(), await request()]) {
    expect(outcome).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_uncertain', shots: [1, 2] }] })
  }
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(upload).toHaveBeenCalledTimes(1)
  expect(approval.ask).toHaveBeenCalledTimes(1)
})

it('reports an unqueryable uncertain task once and never starts, resumes, or polls it again', async () => {
  const { request, query, inspect, upload } = await setup()
  await request()
  inspect.mockImplementationOnce(async id => ({ id, status: 'uncertain',
    recovery: { capability: 'no_query', next_action: 'inspect_receipt', automatic_resubmit: false } }))
  for (const outcome of [await query(), await request(), await query()]) {
    expect(outcome).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_uncertain', shots: [1, 2] }] })
    expect(outcome).not.toHaveProperty('next')
  }
  expect(inspect).toHaveBeenCalledTimes(1)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('finds the one original receipt left by an interrupted start and recovers its result without another upload', async () => {
  const { g, request, query, manifest, upload, inspect, approval } = await setup()
  await request()
  const file = await manifest()
  const pack = JSON.parse(await readFile(file, 'utf8')) as { receipt?: string; status: string }
  delete pack.receipt
  pack.status = 'staged'
  await writeFile(file, JSON.stringify(pack))
  g.complete()
  expect(await query()).toMatchObject({ status: 'ready', asr: { new_seconds: 0, pending_packs: 0 } })
  expect(inspect.mock.calls[0]?.[0]).toBe(upload.mock.calls[0]?.[1])
  expect(approval.ask).toHaveBeenCalledTimes(1)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('refuses the original runner upload recovery instruction even with a new request', async () => {
  const { request, query, inspect, upload, approval } = await setup()
  await request()
  inspect.mockImplementation(async id => ({ id, status: 'preparing',
    recovery: { capability: 'query_original_task', next_action: 'resume_upload', automatic_resubmit: false } }))
  for (const result of [await query(), await request()]) {
    expect(result).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_uncertain', shots: [1, 2] }] })
    expect(result).not.toHaveProperty('next')
  }
  expect(upload).toHaveBeenCalledTimes(1)
  expect(approval.ask).toHaveBeenCalledTimes(1)
})

it('stops a priced group on ambiguous acceptance and leaves the rest unsubmitted', async () => {
  const { request, upload, approval } = await setup(4, 10)
  upload.mockImplementationOnce(async (_file, id) => ({ id, status: 'uncertain',
    recovery: { capability: 'no_query', next_action: 'inspect_receipt', automatic_resubmit: false } }))
  expect(await request()).toMatchObject({ status: 'blocked', blocked: [
    { reason: 'asr_uncertain', shots: [1, 2] }, { reason: 'asr_missing', shots: [3, 4] }],
  asr: { new_seconds: 0, pending_packs: 0 } })
  expect(await request()).toMatchObject({ status: 'blocked' })
  expect(approval.ask).toHaveBeenCalledTimes(1)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('refuses changed pack bytes after the question, even when the new audio has exactly the same duration', async () => {
  const { request, approval, upload, packs } = await setup()
  approval.ask.mockImplementationOnce(async (question) => {
    const file = join(packs, (await readdir(packs)).find(name => name.endsWith('.wav'))!)
    await changeAudio(file)
    return await approve.ask(question)
  })
  expect(await request()).toMatchObject({ status: 'blocked', blocked: [{ reason: 'media_changed', shots: [1, 2] }] })
  expect(upload).not.toHaveBeenCalled()
})

it('keeps an approved batch from crossing a login change during final staging', async () => {
  const { request, approval, status, upload } = await setup()
  status.mockImplementation(async ({ verify }) => {
    if (!verify) approval.loginIdentity.mockResolvedValue('new-login')
    return { state: 'signed-in', username: 'alice', verified: verify === true }
  })
  expect(await request()).toMatchObject({ status: 'blocked', asr: { new_seconds: 0 } })
  expect(upload).not.toHaveBeenCalled()
})

it('stops inside a split pack on uncertain acceptance and keeps the original part receipt', async () => {
  const { request, query, upload, inspect, manifest, approval } = await setup(1, 600, 600)
  upload.mockImplementation(async (_file, id) => ({ id, status: 'uncertain',
    recovery: { capability: 'no_query', next_action: 'inspect_receipt', automatic_resubmit: false } }))
  const first = await request()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(first).toMatchObject({ status: 'blocked', blocked: [{ reason: 'asr_uncertain', shots: [1] }], asr: { new_seconds: 0 } })
  const pack = JSON.parse(await readFile(await manifest(), 'utf8')) as { receipt: string }
  const receipt = JSON.parse(await readFile(pack.receipt, 'utf8')) as { parts: { id: string }[] }
  expect(receipt.parts).toHaveLength(2)
  expect(receipt.parts[0]).toMatchObject({ id: upload.mock.calls[0]![1], recovery: { next_action: 'inspect_receipt' } })
  for (const result of [await query(), await request()]) expect(result).toMatchObject({ blocked: [{ reason: 'asr_uncertain' }] })
  expect(upload).toHaveBeenCalledTimes(1)
  expect(approval.ask).toHaveBeenCalledTimes(1)
  expect(inspect).not.toHaveBeenCalled()
})

async function changeAudio(file: string) {
  const bytes = await readFile(file)
  bytes[100] = 42
  await writeFile(file, bytes)
}

it('stops before starting a second pack replaced by an equal-length WAV during the first upload', async () => {
  const { request, upload, manifest, packs } = await setup(4, 10)
  upload.mockImplementationOnce(async (_file, id) => {
    const first = JSON.parse(await readFile(await manifest(), 'utf8')) as { wav: string }
    const other = (await readdir(packs)).map(name => join(packs, name)).find(file => file.endsWith('.wav') && file !== first.wav)!
    await changeAudio(other)
    return { id, status: 'processing' }
  })
  const result = await request()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(result).toMatchObject({ blocked: [{ reason: 'media_changed', shots: [3, 4] }], asr: { new_seconds: 6 } })
  expect((await readdir(packs)).filter(name => name.endsWith('.json'))).toHaveLength(1)
})

it.each([
  ['source', 'media_changed'], ['price', 'asr_quote_unavailable'], ['login', 'asr_account_changed'],
] as const)('stops between packs when the %s changes, leaving the first receipt untouched', async (change, reason) => {
  const { request, upload, prices, approval, packs, f } = await setup(4, 10)
  upload.mockImplementationOnce(async (_file, id) => {
    if (change === 'source') await changeAudio(join(f.root, 'media', '01', 'p3-a3.wav'))
    else if (change === 'login') approval.loginIdentity.mockResolvedValue('new-login')
    else prices.mockResolvedValue({ services: [{ service_version: 'flash', yuan_per_hour: 9 }],
      default: 'flash', routes: { subtitles: 'flash', screenplay: 'flash' } })
    return { id, status: 'processing' }
  })
  expect(await request()).toMatchObject({ blocked: [{ reason, shots: [3, 4] }],
    pending_shots: { 1: [1, 2] }, asr: { new_seconds: 6, pending_packs: 1 } })
  expect(upload).toHaveBeenCalledTimes(1)
  expect((await readdir(packs)).filter(name => name.endsWith('.json'))).toHaveLength(1)
})

it('compares to the approved digest again when the runner opens a changed pack after preflight', async () => {
  const { request, upload, packs, status } = await setup()
  status.mockImplementation(async ({ verify }) => {
    if (!verify) await changeAudio(join(packs, (await readdir(packs)).find(name => name.endsWith('.wav'))!))
    return { state: 'signed-in', username: 'alice', verified: verify === true }
  })
  expect(await request()).toMatchObject({ blocked: [{ reason: 'media_changed', shots: [1, 2] }], asr: { new_seconds: 0 } })
  expect(upload).not.toHaveBeenCalled()
})

it('accepts both parts of a long shot when each part is acknowledged under the approved login and rate', async () => {
  const { request, upload, approval } = await setup(1, 600, 600)
  upload.mockImplementation(async (_file, id) => ({ id, status: 'processing' }))
  expect(await request()).toMatchObject({ status: 'waiting', asr: { new_seconds: 600, pending_packs: 1 } })
  expect(approval.ask).toHaveBeenCalledTimes(1)
  expect(upload.mock.calls.map(call => call.slice(6))).toEqual([['flash', 'fixture-login'], ['flash', 'fixture-login']])
  expect(new Set(upload.mock.calls.map(call => call[1])).size).toBe(2)
})
