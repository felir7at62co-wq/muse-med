/** Formal source verification never substitutes for independent source QA or listening. */
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { LocalClipRepairVerifier } from '../src/local-clip-evidence.ts'
import type { OfflinePronunciationEvidence, OfflinePronunciationVerifier } from '../src/offline-pronunciation-evidence.ts'
import type { SameSourceDialogueTrialReader } from '../src/same-source-dialogue-evidence.ts'
import { createSameSourceDialogueSourceVerifier, type SameSourceDialogueSourceBinding } from '../src/same-source-dialogue-origin.ts'
import { sameSourceDialogueTrialSchema } from '../src/same-source-dialogue-trial.ts'

const signal = new AbortController().signal
const sha = (value: string) => createHash('sha256').update(value).digest('hex')

async function fixture(service = true) {
  const project = await realpath(await mkdtemp(join(tmpdir(), 'muse-dialogue-source-')))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); await rm(project, { recursive: true, force: true }) })
  const original = join(project, 'original.mp4'), reordered = join(project, 'reordered.mp4'), output = join(project, 'trial.mp4')
  const receiptPath = join(project, 'original.download.json')
  await Promise.all([writeFile(original, 'original'), writeFile(reordered, 'reordered'), writeFile(output, 'trial'), writeFile(receiptPath, '{}')])
  const trial = sameSourceDialogueTrialSchema.parse({
    kind: 'muse_same_source_dialogue_trial', version: 1, project, episode: '14',
    reordered: { project, episode: '14', original: { path: original, sha256: sha('original') },
      output: { path: reordered, sha256: sha('reordered') }, startMs: 0, endMs: 4000, durationSeconds: 4,
      frameOrder: { frameRate: '24/1', sourceFrameCount: 96, audioSampleRate: 48000, audioSampleCount: 192000,
        ranges: [{ startFrame: 48, endFrame: 96 }, { startFrame: 0, endFrame: 48 }] },
      pictureClock: { status: 'matching', matchingSamples: 4 } },
    recipe: { target: { startSample: 24000, endSample: 33600 }, donor: { startSample: 120000, endSample: 129600 },
      gain: .72, fadeSamples: 264 }, output: { path: output, sha256: sha('trial') },
    video: { packetsSha256: sha('packets'), frames: 96, timeBase: '1/12288' },
    audio: { sampleRate: 48000, sampleFormat: 's16le', channels: 2, samples: 192000,
      beforeSha256: sha('before'), afterSha256: sha('after'), outsideTargetSha256: sha('outside'),
      targetBeforeSha256: sha('target-before'), targetAfterSha256: sha('target-after') },
    reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false,
  })
  const evidenceIds = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002']
  const checks = evidenceIds.map((evidenceId, index): OfflinePronunciationEvidence => ({
    version: 1, evidence_id: evidenceId, project, source: { path: output, sha256: trial.output.sha256 },
    model: { name: 'robinsonphan/sensevoice-small-zh-pinyin-dual-ctc', revision: '884e70660b97f9c242f1d77c8516aea62a8fdf29',
      sha256: 'ed3c7db2468b99fd3811578fff6000c990875c22b1e93abcd08f9c05bc61a93a' },
    status: 'matching_in_windows', expected: index === 0 ? 'shi2' : 'bao3', alternative: index === 0 ? 'shi4' : 'bao1',
    target_index: index === 0 ? 3 : 2, tokens: ['wo3', 'kan4', 'bao3', 'shi2', 'le5'],
    windows: [{ start: .1, end: .9 }, { start: .05, end: .95 }].map(range => ({ ...range,
      observed: index === 0 ? 'shi2' : 'bao3', target_seconds: index === 0 ? .6 : .3, alternative_minus_expected: -12,
      pcm: { sha256: sha('pcm'), sampleRate: 16000, samples: Math.round((range.end - range.start) * 16000) } })),
    minimum_margin: 8, listening_verified: false, note: 'Machine localization only.',
  }))
  const binding: SameSourceDialogueSourceBinding = { project, episode: '14', output, sha256: trial.output.sha256, trial,
    scriptId: 42, episodeId: 140, storyboardId: 77,
    original: { task_id: 333, subtask_id: 444, first_result_id: 555, path: original, sha256: sha('original'),
      receiptPath, urlSha256: sha('original-url') }, pronunciationEvidenceIds: evidenceIds }
  const authority = { trial, fingerprint: sha('issued-trial'), issuerSessionId: 'ordinary-producer', callId: 'native-trial' }
  const readTrial = vi.fn<SameSourceDialogueTrialReader>(() => structuredClone(authority))
  const verifyClip = vi.fn<LocalClipRepairVerifier>()
  const readPronunciation = vi.fn<OfflinePronunciationVerifier>((_session, id) => {
    const value = checks.find(check => check.evidence_id === id)
    if (!value) throw new Error('Missing native pronunciation')
    return structuredClone(value)
  })
  const originalProof = { path: original, sha256: binding.original.sha256, receiptPath, urlSha256: binding.original.urlSha256 }
  const historical = vi.fn(async (_session: unknown, request: Record<string, unknown>, _signal: AbortSignal) => {
    if (request.scriptId !== 42 || request.episodeId !== 140 || request.storyboardId !== 77
      || request.taskId !== 333 || request.subtaskId !== 444 || request.firstResultId !== 555) {
      throw new Error('HISTORICAL_VIDEO_SOURCE_RESULT: wrong native card identity')
    }
    return originalProof
  })
  if (service) ctx.effect(() => ctx.provide('jubianHistoricalVideoSource', historical))
  const id = SessionId('same-source-consumer')
  const session = Session.create(id, [], { id, version: SESSION_FORMAT_VERSION, createdAt: 0, cwd: project, isSeeded: false })
  let installed: { verify: ReturnType<typeof createSameSourceDialogueSourceVerifier> } | undefined
  await ctx.plugin((scope: Context) => {
    installed = { verify: createSameSourceDialogueSourceVerifier(scope, readTrial, verifyClip, readPronunciation) }
  })
  if (installed === undefined) throw new Error('Source verifier owner did not mount')
  const { verify } = installed
  return { project, ctx, session, binding, trial, checks, authority, readTrial, verifyClip, readPronunciation,
    historical, originalProof, verify }
}

it('requires the complete native chain and matching checks for two distinct indices of one phrase', async () => {
  const f = await fixture()
  await expect(f.verify(f.session, f.binding, signal)).resolves.toBeUndefined()
  expect(f.historical).toHaveBeenCalledWith(f.session, { projectDir: f.project, sourcePath: f.binding.original.path,
    scriptId: 42, episodeId: 140, storyboardId: 77, taskId: 333, subtaskId: 444, firstResultId: 555 }, signal)
  expect(f.verifyClip).toHaveBeenCalledTimes(2)
  expect(f.verifyClip).toHaveBeenCalledWith(f.session, f.trial.reordered, signal, { matchingReorder: true })
  expect(f.readTrial).toHaveBeenCalledTimes(2)
  expect(f.readPronunciation).toHaveBeenCalledTimes(4)
  expect(f.trial).toMatchObject({ reviewStatus: 'pending_review', listeningVerified: false, sourceApproved: false })
})

it('accepts one strong native target check and normalizes a consistent phrase without borrowing another sound', async () => {
  const f = await fixture()
  f.checks[1]!.tokens = f.checks[1]!.tokens.map(token => token.toUpperCase())
  await expect(f.verify(f.session, f.binding, signal)).resolves.toBeUndefined()
  await expect(f.verify(f.session, { ...f.binding, pronunciationEvidenceIds: [f.binding.pronunciationEvidenceIds[0]!] }, signal))
    .resolves.toBeUndefined()
})

it('refuses missing, duplicate and unissued evidence, and any subagent or absent Session', async () => {
  const f = await fixture()
  for (const pronunciationEvidenceIds of [[], [f.binding.pronunciationEvidenceIds[0]!, f.binding.pronunciationEvidenceIds[0]!], ['not-a-native-id']]) {
    await expect(f.verify(f.session, { ...f.binding, pronunciationEvidenceIds }, signal)).rejects.toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  }
  await expect(f.verify(undefined, f.binding, signal)).rejects.toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  const id = SessionId('source-child')
  const child = Session.create(id, [], { ...f.session.header, id, origin: 'subagent' })
  await expect(f.verify(child, f.binding, signal)).rejects.toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  f.readTrial.mockImplementationOnce(() => { throw new Error('Trial was never issued') })
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('Trial was never issued')
})

it.each(['project', 'episode', 'output', 'sha256', 'original-path', 'original-sha'] as const)
('refuses selection mismatches at %s', async (field) => {
  const f = await fixture()
  const changed = { ...f.binding }
  if (field === 'project') changed.project = join(f.project, 'other')
  else if (field === 'episode') changed.episode = '15'
  else if (field === 'output') changed.output = join(f.project, 'other.mp4')
  else if (field === 'sha256') changed.sha256 = sha('other')
  else changed.original = { ...changed.original, ...(field === 'original-path' ? { path: join(f.project, 'other.mp4') } : { sha256: sha('other') }) }
  await expect(f.verify(f.session, changed, signal)).rejects.toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  expect(f.historical).not.toHaveBeenCalled()
})

it.each(['scriptId', 'episodeId', 'storyboardId', 'task_id', 'subtask_id', 'first_result_id'] as const)
('requires native same-card history for %s', async (field) => {
  const f = await fixture()
  const changed = field === 'scriptId' || field === 'episodeId' || field === 'storyboardId'
    ? { ...f.binding, [field]: 999 }
    : { ...f.binding, original: { ...f.binding.original, [field]: 999 } }
  await expect(f.verify(f.session, changed, signal)).rejects.toThrow('HISTORICAL_VIDEO_SOURCE_RESULT')
})

it.each(['phrase', 'id', 'status', 'project', 'path', 'sha256', 'expected', 'target-index'] as const)
('requires every pronunciation certificate to match the current output and phrase: %s', async (field) => {
  const f = await fixture()
  const check = f.checks[1]!
  if (field === 'phrase') check.tokens = ['wo3', 'kan4', 'li3', 'shi2', 'le5']
  else if (field === 'id') f.readPronunciation.mockReturnValueOnce({ ...f.checks[0]!, evidence_id: f.checks[1]!.evidence_id })
  else if (field === 'status') check.status = 'uncertain'
  else if (field === 'project') check.project = join(f.project, 'other')
  else if (field === 'path') check.source.path = f.binding.original.path
  else if (field === 'sha256') check.source.sha256 = sha('old-output')
  else if (field === 'expected') check.expected = 'bao1'
  else check.target_index = 23
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('SOURCE_SAME_SOURCE_DIALOGUE')
  expect(f.historical).not.toHaveBeenCalled()
})

it.each(['outside', 'margin', 'one-window'] as const)('does not infer the edited sound from %s evidence', async (field) => {
  const f = await fixture()
  const check = f.checks[0]!
  if (field === 'outside') for (const window of check.windows) window.target_seconds = .4
  else if (field === 'margin') for (const window of check.windows) window.alternative_minus_expected = -7
  else check.windows[1]!.observed = check.alternative
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('两次可靠测量')
})

it.each(['path', 'sha256', 'receiptPath', 'urlSha256', 'malformed'] as const)
('requires the actual historical download receipt at %s', async (field) => {
  const f = await fixture()
  if (field === 'malformed') f.historical.mockResolvedValueOnce({} as typeof f.originalProof)
  else f.originalProof[field] = field === 'path' || field === 'receiptPath' ? join(f.project, 'other') : sha('other')
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('同卡原始生成和下载回执')
})

it('fails closed without the native historical reader or exact current media', async () => {
  const f = await fixture(false)
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('历史及下载核验服务')
  await writeFile(f.binding.output, 'changed')
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('实际字节已变化')
})

it.each(['original', 'reorder', 'output'] as const)('rechecks %s bytes after asynchronous verification', async (field) => {
  const f = await fixture()
  f.historical.mockImplementationOnce(async () => {
    const path = field === 'original' ? f.binding.original.path : field === 'reorder' ? f.trial.reordered.output.path : f.binding.output
    await writeFile(path, 'changed during read')
    return f.originalProof
  })
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('实际字节已变化')
})

it.each(['fingerprint', 'issuerSessionId', 'callId', 'pronunciation'] as const)
('rechecks native authority after asynchronous work: %s', async (field) => {
  const f = await fixture()
  f.historical.mockImplementationOnce(async () => {
    if (field === 'pronunciation') f.checks[0]!.note = 'different native record'
    else f.authority[field] = field === 'fingerprint' ? sha('other') : 'another invocation'
    return f.originalProof
  })
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('核验期间')
})

it('retains native clip refusal, cancellation and owner disposal', async () => {
  const f = await fixture()
  f.verifyClip.mockImplementationOnce(() => { throw new Error('Not the native reorder') })
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow('Not the native reorder')
  const controller = new AbortController()
  controller.abort(new Error('cancelled source verification'))
  await expect(f.verify(f.session, f.binding, controller.signal)).rejects.toThrow('cancelled source verification')
  await f.ctx.fiber.dispose()
  await expect(f.verify(f.session, f.binding, signal)).rejects.toThrow()
})

it.each(['pronunciation', 'reorder', 'trial', 'cancel', 'owner'] as const)
('rejects %s authority revoked during history lookup', async (field) => {
  const f = await fixture()
  const controller = new AbortController()
  f.historical.mockImplementationOnce(async () => {
    if (field === 'pronunciation') {
      f.readPronunciation.mockImplementationOnce(() => { throw new Error('Pronunciation was revoked') })
    } else if (field === 'reorder') {
      f.verifyClip.mockImplementationOnce(() => { throw new Error('Reorder was revoked') })
    } else if (field === 'trial') {
      f.readTrial.mockImplementationOnce(() => { throw new Error('Trial was revoked') })
    } else if (field === 'cancel') controller.abort(new Error('cancelled source verification'))
    else await f.ctx.fiber.dispose()
    return f.originalProof
  })
  await expect(f.verify(f.session, f.binding, controller.signal)).rejects.toThrow()
})

it('preserves the platform path comparison without accepting a changed source identity', async () => {
  const f = await fixture()
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  if (platform === undefined) throw new Error('Missing platform descriptor')
  try {
    for (const value of ['linux', 'win32'] as const) {
      Object.defineProperty(process, 'platform', { ...platform, value })
      await expect(f.verify(f.session, f.binding, signal)).resolves.toBeUndefined()
    }
  } finally { Object.defineProperty(process, 'platform', platform) }
})
