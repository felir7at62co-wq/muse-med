/** Per-shot transcript caching and recovery through persisted audio-pack receipts. */
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MuseAsrError } from '@deepseek-ai/dsh-muse-account'
import * as runner from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { readShotTranscript, transcribeShots, type AsrDeps, type AsrRequest } from '../src/asr.ts'
import { extractPcm, gateway, project, runnerMedia, settings } from './fixture.ts'

afterEach(() => { vi.restoreAllMocks() })

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-subtitle-transcripts-'))
  onTestFinished(async () => { await rm(root, { recursive: true, force: true }) })
  const packs = join(root, 'transcript', 'packs')
  const shots = join(root, 'transcript', 'shots')
  const deps: AsrDeps = {
    root, account: gateway(root, new Map()).account, runner: settings, pacing: { retryBudgetMs: 0 },
    pollIntervalMs: 10, packSeconds: 10, gapSeconds: 0.2, maxBatchInputs: 1,
    media: { extractPcm, runner: runnerMedia },
  }
  const request = async (name: string, size = 32_000): Promise<AsrRequest> => {
    const audio = join(root, `${name}.pcm`)
    const bytes = Buffer.alloc(size, name)
    await writeFile(audio, bytes)
    return { audio_sha256: createHash('sha256').update(bytes).digest('hex'), audio }
  }
  const pathOf = (shot: AsrRequest) => join(shots, `${shot.audio_sha256}.json`)
  return { root, packs, shots, deps, request, pathOf }
}

const fresh = { allowNew: true, waitMs: 0 }
const saved = { allowNew: false, waitMs: 0 }
const receipt: runner.AudioRunResult = { status: 'processing', receipt: 'receipt.json', job_id: 'original-job' }

it('distinguishes absent, malformed and unreadable shot caches', async () => {
  const f = await fixture()
  const shot = await f.request('direct')
  await expect(readShotTranscript(f.root, shot.audio_sha256)).resolves.toBeUndefined()
  await mkdir(f.shots, { recursive: true })
  const identity = { version: 1, audio_sha256: shot.audio_sha256, words: [] }
  for (const invalid of [{ ...identity, version: 0 }, { ...identity, audio_sha256: '' }, { ...identity, words: {} }]) {
    await writeFile(f.pathOf(shot), JSON.stringify(invalid))
    await expect(readShotTranscript(f.root, shot.audio_sha256)).rejects.toThrow('镜头转写缓存无效')
  }
  await rm(f.pathOf(shot))
  await mkdir(f.pathOf(shot))
  await expect(readShotTranscript(f.root, shot.audio_sha256)).rejects.toMatchObject({ code: 'EISDIR' })
  await writeFile(f.packs, '')
  await expect(transcribeShots([shot], f.deps, saved)).rejects.toMatchObject({ code: 'ENOTDIR' })
})

it('deduplicates requests, caches empty PCM and reports a concurrently replaced source', async () => {
  const f = await fixture()
  const silent = await f.request('silent', 0)
  const changed = await f.request('changed')
  const extraction = vi.fn(async (source: string, target: string) => {
    await extractPcm(source, target)
    if (source === changed.audio) await writeFile(source, 'replacement with a different size')
  })
  const deps = { ...f.deps, media: { runner: runnerMedia, extractPcm: extraction } }
  const start = vi.spyOn(runner, 'startAudioTranscriptionBatch')
  const outcome = await transcribeShots([silent, { ...silent, audio: changed.audio }, changed], deps, fresh)
  expect(extraction).toHaveBeenCalledTimes(2)
  expect(start).not.toHaveBeenCalled()
  expect(outcome.states.get(silent.audio_sha256)).toMatchObject({ kind: 'ready', transcript: { samples: 0, silent: true } })
  expect(outcome.states.get(changed.audio_sha256)).toEqual({ kind: 'blocked', reason: 'media_changed' })
  await expect(readdir(join(f.packs, 'pcm'))).resolves.toEqual([])
  await expect(readShotTranscript(f.root, silent.audio_sha256)).resolves.toMatchObject({ transcript: { silent: true } })
})

it('keeps the original receipt when a new message ends waiting and caches both shots when it completes', async () => {
  const f = await fixture()
  const a = await f.request('first')
  const b = await f.request('second')
  const source = await transcribeShots([a, b], f.deps, fresh)
  expect(source).toMatchObject({ newSeconds: 2, pendingPacks: 1 })
  const manifests = (await readdir(f.packs)).filter(name => name.endsWith('.json'))
  expect(manifests).toHaveLength(1)
  const manifest = join(f.packs, manifests[0]!)
  const staged = JSON.parse(await readFile(manifest, 'utf8')) as { receipt: string; wav: string }
  await writeFile(join(f.packs, 'unrelated.json'), 'not a pack manifest')

  const controller = new AbortController()
  const finish = vi.spyOn(runner, 'finishAudioTranscription').mockImplementationOnce(async (_root, original, _account, _signal,
    _resume, options) => {
    expect(original).toBe(staged.receipt)
    expect(options?.release).toBe(controller.signal)
    expect(options?.waitMs).toBeGreaterThan(0)
    await expect(options?.probe(staged.wav)).resolves.toBeGreaterThan(2)
    controller.abort()
    return { ...receipt, receipt: original, retry_after_seconds: 3 }
  })
  const waited = await transcribeShots([a, b], f.deps, { ...saved, waitMs: 1000, release: controller.signal })
  expect(waited).toMatchObject({ released: true, pendingPacks: 1, retryAfter: 3, newSeconds: 0 })
  expect(finish).toHaveBeenCalledTimes(1)

  const result = join(f.root, 'transcript-result.json')
  await writeFile(result, JSON.stringify([{ start: 0.1, end: 0.3, text: '一句话' }]))
  finish.mockResolvedValueOnce({ ...receipt, receipt: staged.receipt, status: 'complete', output_json: result,
    service_version: 'standard-v2' })
  const settled = await transcribeShots([a, b], f.deps, saved)
  expect(settled).toMatchObject({ pendingPacks: 0, newSeconds: 0 })
  expect(settled.states.get(a.audio_sha256)).toMatchObject({ kind: 'ready', transcript: { service_version: 'standard-v2', silent: false,
    words: [{ text: '一句话', start: 0.1, end: 0.3 }], pack: { receipt: staged.receipt, offset_samples: 0 } } })
  expect(settled.states.get(b.audio_sha256)).toMatchObject({ kind: 'ready', transcript: { silent: true, words: [],
    pack: { receipt: staged.receipt, offset_samples: 19_200 } } })
  await expect(readFile(staged.wav)).rejects.toMatchObject({ code: 'ENOENT' })
})

const blockedCases = [
  [{ ...receipt, error_code: 'sign-in-required' }, 'sign_in_required', 1],
  [{ ...receipt, error_code: 'daily_quota' }, 'daily_quota', 1],
  [{ ...receipt, status: 'failed' }, 'asr_failed', 0],
  [{ ...receipt, status: 'uncertain', recovery: { capability: 'no_query', next_action: 'inspect_receipt',
    automatic_resubmit: false } }, 'asr_uncertain', 0],
  [{ ...receipt, error_code: 'provider_rejected' }, 'asr_error', 1],
] as const satisfies ReadonlyArray<readonly [runner.AudioRunResult, string, number]>

it.each(blockedCases)('preserves the receipt when %j blocks a shot', async (response, reason, pendingPacks) => {
  const f = await fixture()
  const shot = await f.request(reason)
  const start = vi.spyOn(runner, 'startAudioTranscriptionBatch').mockImplementation(async (_root, inputs) => ({
    items: inputs.map(input => ({ ...response, input })),
  }))
  const original = await transcribeShots([shot], f.deps, fresh)
  expect(original).toMatchObject({ newSeconds: 1, pendingPacks })
  expect(original.states.get(shot.audio_sha256)).toEqual({ kind: 'blocked', reason })
  if (pendingPacks === 0) {
    const finish = vi.spyOn(runner, 'finishAudioTranscription')
    const reopened = await transcribeShots([shot], f.deps, fresh)
    expect(reopened.states.get(shot.audio_sha256)).toEqual({ kind: 'blocked', reason })
    expect(finish).not.toHaveBeenCalled()
  }
  expect(start).toHaveBeenCalledTimes(1)
})

it('restages inputs the interrupted batch did not start and retains the retry hint', async () => {
  const f = await fixture()
  const a = await f.request('a')
  const b = await f.request('b')
  const c = await f.request('c')
  const deps = { ...f.deps, packSeconds: 1, maxBatchInputs: 2 }
  const start = vi.spyOn(runner, 'startAudioTranscriptionBatch')
    .mockImplementationOnce(async (_root, [input, waiting]) => ({ items: [{ ...receipt, input: input!, error_code: 'queue_full',
      recovery: { capability: 'none', next_action: 'resume_upload', automatic_resubmit: false, retry_after: 17 } }],
    not_started: [waiting!] }))
    .mockImplementation(async (_root, inputs) => ({ items: inputs.map(input => ({ ...receipt, input, status: 'silent' })) }))
  const first = await transcribeShots([a, b, c], deps, fresh)
  expect(first).toMatchObject({ retryAfter: 17, newSeconds: 3, pendingPacks: 3 })
  expect(first.states.get(b.audio_sha256)).toEqual({ kind: 'pending' })
  expect(start).toHaveBeenCalledTimes(1)
  const restarted = await transcribeShots([b, c], deps, saved)
  expect(start).toHaveBeenCalledTimes(3)
  expect(restarted).toMatchObject({ newSeconds: 0, pendingPacks: 0 })
  for (const shot of [b, c]) {
    expect(restarted.states.get(shot.audio_sha256)).toMatchObject({ kind: 'ready', transcript: { silent: true, words: [] } })
  }
})

it('uses the configured media probe to recover the duration cited by an older receipt', async () => {
  const f = await fixture()
  const shot = await f.request('duration')
  await transcribeShots([shot], f.deps, fresh)
  const controller = new AbortController()
  const probe = vi.spyOn(runner, 'probeMediaDuration').mockResolvedValueOnce(1.2)
  const file = join(f.packs, 'recover.wav')
  const finish = vi.spyOn(runner, 'finishAudioTranscription').mockImplementationOnce(async (_root, original, _account,
    _signal, _resume, options) => {
    await expect(options?.probe(file, controller.signal)).resolves.toBe(1.2)
    return { ...receipt, receipt: original }
  })
  const outcome = await transcribeShots([shot], { ...f.deps, media: { extractPcm } }, saved, controller.signal)
  expect(outcome.states.get(shot.audio_sha256)).toEqual({ kind: 'pending' })
  expect(finish).toHaveBeenCalledTimes(1)
  expect(probe).toHaveBeenCalledExactlyOnceWith(file, settings, controller.signal)
})

it('distinguishes start and poll errors from owner cancellation and keeps a resumable receipt', async () => {
  const f = await fixture()
  const shot = await f.request('recover')
  const start = vi.spyOn(runner, 'startAudioTranscriptionBatch')
    .mockRejectedValueOnce(new Error('Sign in through Muse'))
    .mockRejectedValueOnce('unavailable')
    .mockImplementation(async (_root, inputs) => ({ items: inputs.map(input => ({ ...receipt, input })) }))
  const initial = await transcribeShots([shot], f.deps, fresh)
  expect(initial.states.get(shot.audio_sha256)).toEqual({ kind: 'blocked', reason: 'sign_in_required' })
  const retry = await transcribeShots([shot], f.deps, saved)
  expect(retry.states.get(shot.audio_sha256)).toEqual({ kind: 'blocked', reason: 'asr_error' })
  await transcribeShots([shot], f.deps, saved)
  expect(start).toHaveBeenCalledTimes(3)
  const finish = vi.spyOn(runner, 'finishAudioTranscription').mockRejectedValueOnce(new Error('Temporary workspace error'))
    .mockRejectedValueOnce('transport unavailable')
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await transcribeShots([shot], { ...f.deps, media: { extractPcm } }, saved, new AbortController().signal)
    expect(result.states.get(shot.audio_sha256)).toEqual({ kind: 'blocked', reason: 'asr_error' })
  }
  const controller = new AbortController()
  const cancellation = new Error('Owner ended the build')
  finish.mockImplementationOnce(async () => {
    controller.abort(cancellation)
    throw new Error('Canceled request')
  })
  await expect(transcribeShots([shot], f.deps, saved, controller.signal)).rejects.toBe(cancellation)
  expect(start).toHaveBeenCalledTimes(3)
})

async function setup(shotCount = 2) {
  const fixture = await project(shotCount)
  onTestFinished(fixture.cleanup)
  const service = gateway(fixture.root, fixture.script)
  const deps: AsrDeps = {
    root: fixture.root, account: service.account, runner: settings, pacing: { retryBudgetMs: 0 },
    pollIntervalMs: settings.pollIntervalMs, packSeconds: 3, gapSeconds: settings.gapSeconds, maxBatchInputs: 2,
    media: { runner: runnerMedia, extractPcm },
  }
  const shots = await Promise.all(Array.from({ length: shotCount }, async (_, index) => {
    const shot = index + 1
    return { audio_sha256: await fixture.audioSha(shot), audio: join(fixture.root, 'media', '01', `p${shot}-a${shot}.wav`) }
  }))
  return { deps, service, shots }
}

it('retains staged packs after sign-out and submits each pack once after sign-in', async () => {
  const { deps, service, shots } = await setup()
  const [first, second] = shots
  const signedOut = { ...deps.account, status: async () => ({ state: 'signed-out' as const }) }
  const initial = await transcribeShots([first!, first!, second!], { ...deps, account: signedOut }, { allowNew: true, waitMs: 0 })
  expect(initial.states.get(first!.audio_sha256)).toEqual({ kind: 'blocked', reason: 'sign_in_required' })
  expect(initial.states.get(second!.audio_sha256)).toEqual({ kind: 'pending' })
  expect(initial.pendingPacks).toBe(2)
  expect(service.submits).toHaveLength(0)

  const resumed = await transcribeShots(shots, deps, { allowNew: false, waitMs: 0 })
  expect(resumed.pendingPacks).toBe(2)
  expect(resumed.newSeconds).toBe(0)
  expect(service.submits).toEqual([[first!.audio_sha256], [second!.audio_sha256]])
  service.complete()
  const account = { ...deps.account, audioStatus: async (id: string) => ({
    ...await deps.account.audioStatus(id), service_version: 'standard-v2' as const,
  }) }
  const complete = await transcribeShots(shots, { ...deps, account }, { allowNew: false, waitMs: 0 })
  expect([...complete.states.values()]).toMatchObject([
    { kind: 'ready', transcript: { service_version: 'standard-v2' } },
    { kind: 'ready', transcript: { service_version: 'standard-v2' } },
  ])
  expect(service.submits).toHaveLength(2)
})

it('publishes a silent pack when a completed cloud task has no speech', async () => {
  const { deps, service, shots } = await setup(1)
  await transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })
  const silent = { ...deps.account, audioStatus: async (id: string) => ({ id, status: 'silent' as const }) }
  const outcome = await transcribeShots(shots, { ...deps, account: silent }, { allowNew: false, waitMs: 0 })
  expect(outcome.states.get(shots[0]!.audio_sha256)).toMatchObject({
    kind: 'ready', transcript: { samples: 48_000, silent: true, words: [] },
  })
  expect(outcome.pendingPacks).toBe(0)
  expect(service.submits).toHaveLength(1)
})

it.each([
  ['sign-in-required', 'sign_in_required'],
  ['daily_quota', 'daily_quota'],
  ['server-not-configured', 'asr_error'],
] as const)('reports %s with the gateway retry delay on a tracked pack', async (code, reason) => {
  const { deps, service, shots } = await setup(1)
  await transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })
  const audioStatus = vi.fn<typeof deps.account.audioStatus>().mockRejectedValue(new MuseAsrError(code, 17))
  const result = await transcribeShots(shots, { ...deps, account: { ...deps.account, audioStatus } }, { allowNew: false, waitMs: 0 })
  expect(result.states.get(shots[0]!.audio_sha256)).toEqual({ kind: 'blocked', reason })
  expect(result.retryAfter).toBe(17)
  expect(service.submits).toHaveLength(1)
})

it('passes the original audio to the runner extractor when no adapter is supplied', async () => {
  const { deps, service, shots } = await setup(1)
  const extractor = vi.spyOn(runner, 'extractSpeechPcm').mockImplementation(extractPcm)
  onTestFinished(() => { extractor.mockRestore() })
  const result = await transcribeShots(shots, { ...deps, media: { runner: runnerMedia } }, { allowNew: true, waitMs: 0 })
  expect(extractor.mock.calls.map(([source]) => source)).toEqual([shots[0]!.audio])
  expect(result.pendingPacks).toBe(1)
  expect(service.submits).toHaveLength(1)
})
