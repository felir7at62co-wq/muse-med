/** Subtitle transcription resumes staged packs, records terminal outcomes, and validates local media. */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseAsrError, type MuseAsrJob } from '@deepseek-ai/dsh-muse-account'
import * as audioRunner from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { readShotTranscript, transcribeShots, type AsrDeps } from '../src/asr.ts'
import { extractPcm, gateway, project, runnerMedia, settings } from './fixture.ts'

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

it.each([
  [{ status: 'failed', error_code: 'provider_rejected' }, 'asr_failed'],
  [{ status: 'uncertain', recovery: { capability: 'no_query', next_action: 'inspect_receipt', automatic_resubmit: false } }, 'asr_uncertain'],
] as const satisfies readonly (readonly [Omit<MuseAsrJob, 'id'>, string])[])(
  'keeps the %j pack blocked on later calls', async (job, reason) => {
    const { deps, service, shots } = await setup(1)
    const audioStatus = vi.fn<typeof deps.account.audioStatus>().mockImplementation(async id => ({ id, ...job }))
    const account = { ...deps.account, audioStatus }
    const run = () => transcribeShots(shots, { ...deps, account }, { allowNew: true, waitMs: 0 })
    await run()
    expect((await run()).states.get(shots[0]!.audio_sha256)).toEqual({ kind: 'blocked', reason })
    const checks = audioStatus.mock.calls.length
    expect(checks).toBeGreaterThan(0)
    expect((await run()).states.get(shots[0]!.audio_sha256)).toEqual({ kind: 'blocked', reason })
    expect(audioStatus).toHaveBeenCalledTimes(checks)
    expect(service.submits).toHaveLength(1)
  },
)

it('records empty audio locally and discards extraction when the source changes', async () => {
  const { deps, service, shots } = await setup()
  const [changed, silent] = shots
  const outcome = await transcribeShots(shots, { ...deps, media: { runner: runnerMedia, extractPcm: async (source, target) => {
    if (source === silent!.audio) { await writeFile(target, ''); return }
    await extractPcm(source, target)
    await writeFile(source, 'replacement sound')
  } } }, { allowNew: true, waitMs: 0 })
  expect(outcome.states.get(changed!.audio_sha256)).toEqual({ kind: 'blocked', reason: 'media_changed' })
  expect(outcome.states.get(silent!.audio_sha256)).toMatchObject({
    kind: 'ready', transcript: { samples: 0, silent: true, words: [], flags: [] },
  })
  expect(outcome.newSeconds).toBe(0)
  expect(service.submits).toHaveLength(0)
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

it.each([
  ['signed-out', 'sign_in_required'],
  ['plain gateway rejection', 'asr_error'],
] as const)('retains a pack and its receipt after %s', async (failure, reason) => {
  const { deps, service, shots } = await setup(1)
  await transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })
  const account = failure === 'signed-out' ? { ...deps.account, status: async () => ({ state: 'signed-out' as const }) }
    : { ...deps.account, audioStatus: vi.fn<typeof deps.account.audioStatus>().mockRejectedValue('lookup failed') }
  const result = await transcribeShots(shots, { ...deps, account }, { allowNew: false, waitMs: 0 })
  expect(result.states.get(shots[0]!.audio_sha256)).toEqual({ kind: 'blocked', reason })
  service.complete()
  const retry = await transcribeShots(shots, deps, { allowNew: false, waitMs: 0 })
  expect(retry.states.get(shots[0]!.audio_sha256)).toMatchObject({ kind: 'ready' })
  expect(service.submits).toHaveLength(1)
})

it.each([new Error('pack vanished before submission'), 'storage temporarily unavailable'])(
  'leaves staged audio recoverable when the batch stops with %s', async (failure) => {
    const { deps, service, shots } = await setup(3)
    const start = vi.spyOn(audioRunner, 'startAudioTranscriptionBatch').mockRejectedValueOnce(failure)
    onTestFinished(() => { start.mockRestore() })
    const result = await transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })
    expect([...result.states.values()]).toEqual(Array.from({ length: 3 }, () => ({ kind: 'blocked', reason: 'asr_error' })))
    expect(result.pendingPacks).toBe(3)
    expect(service.submits).toHaveLength(0)
    const resumed = await transcribeShots(shots, deps, { allowNew: false, waitMs: 0 })
    expect(resumed.pendingPacks).toBe(3)
    expect(service.submits).toHaveLength(3)
  },
)

it('passes the original audio to the runner extractor when no adapter is supplied', async () => {
  const { deps, service, shots } = await setup(1)
  const extractor = vi.spyOn(audioRunner, 'extractSpeechPcm').mockImplementation(extractPcm)
  onTestFinished(() => { extractor.mockRestore() })
  const result = await transcribeShots(shots, { ...deps, media: { runner: runnerMedia } }, { allowNew: true, waitMs: 0 })
  expect(extractor.mock.calls.map(([source]) => source)).toEqual([shots[0]!.audio])
  expect(result.pendingPacks).toBe(1)
  expect(service.submits).toHaveLength(1)
})

it.each([true, false])('passes a duration reader to a resumed pack and respects a released wait (adapter: %s)', async (customMedia) => {
  const { deps, service, shots } = await setup(1)
  await transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })
  const defaultProbe = vi.spyOn(audioRunner, 'probeMediaDuration').mockResolvedValue(3)
  const injectedProbe = vi.fn<typeof runnerMedia.probe>().mockResolvedValue(3)
  const finish = audioRunner.finishAudioTranscription
  const finishSpy = vi.spyOn(audioRunner, 'finishAudioTranscription').mockImplementation(async (...args) => {
    const probe = args[5]?.probe
    if (probe === undefined) throw new Error('Resume requires a duration reader')
    expect(await probe(shots[0]!.audio)).toBe(3)
    return await finish(...args)
  })
  onTestFinished(() => { finishSpy.mockRestore(); defaultProbe.mockRestore() })
  const release = new AbortController()
  const account = { ...deps.account, audioStatus: async (id: string) => {
    const result = await deps.account.audioStatus(id)
    release.abort()
    return result
  } }
  const media = customMedia ? { runner: { ...runnerMedia, probe: injectedProbe } } : {}
  const result = await transcribeShots(shots, { ...deps, account, media }, { allowNew: false, waitMs: 30_000, release: release.signal })
  expect(result).toMatchObject({ released: true, pendingPacks: 1 })
  expect(result.states.get(shots[0]!.audio_sha256)).toEqual({ kind: 'pending' })
  expect((customMedia ? injectedProbe : defaultProbe).mock.calls[0]?.[0]).toBe(shots[0]!.audio)
  expect(service.submits).toHaveLength(1)
})

it('rejects a stale transcript cache and surfaces filesystem errors', async () => {
  const { deps, shots } = await setup(1)
  const directory = join(deps.root, 'transcript', 'shots')
  const sha = shots[0]!.audio_sha256
  const cache = join(directory, `${sha}.json`)
  await mkdir(directory, { recursive: true })
  await writeFile(cache, JSON.stringify({ version: 1, audio_sha256: 'stale', words: [] }))
  await expect(readShotTranscript(deps.root, sha)).rejects.toThrow('镜头转写缓存无效')
  expect(JSON.parse(await readFile(cache, 'utf8'))).toEqual({ version: 1, audio_sha256: 'stale', words: [] })
  await rm(cache)
  await mkdir(cache)
  await expect(readShotTranscript(deps.root, sha)).rejects.toMatchObject({ code: 'EISDIR' })
  await writeFile(join(deps.root, 'transcript', 'packs'), 'unexpected file')
  await expect(transcribeShots(shots, deps, { allowNew: true, waitMs: 0 })).rejects.toMatchObject({ code: 'ENOTDIR' })
})
