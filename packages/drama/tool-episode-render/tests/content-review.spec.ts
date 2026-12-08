import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import { contentListeningQuestion, verifyContentListeningAnswer, verifyEpisodeContentReview, type ContentReviewVerifier } from '../src/content-review.ts'
import type { ProcessChannel } from '../src/types.ts'
import { createMediaRunner, ffmpeg, ffprobe, hasFfmpeg } from './audio-ffmpeg-harness.ts'
import { contentReviewFixture } from './content-review-fixture.ts'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }) })

async function readObservation(path: string): Promise<object> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected an observation report object')
  return value
}

async function fixture() {
  const project = await mkdtemp(join(tmpdir(), 'content-review-')); roots.push(project)
  const output = join(project, 'output.mp4'), source = join(project, 'source.mp4')
  await mkdir(project, { recursive: true }); await writeFile(source, 'source'); await writeFile(output, 'output')
  const saved = await contentReviewFixture({ project, episode: '50', output, duration: 5,
    sources: [{ shot: 1, path: source, duration: 5 }] })
  const input = { project, episode: '50', output, outputSha256: await fileSha256(output), duration: 5,
    sources: [{ shot: 1, sha256: await fileSha256(source), duration: 5 }], cuts: [] }
  const verifier = vi.fn<ContentReviewVerifier>(async () => {})
  return { project, output, source, saved, input, verifier,
    save: async () => { await saved.json(saved.path, saved.document) } }
}

it('binds both pre-concatenation sources and current output to real observation and listening verification', async () => {
  const f = await fixture()
  const result = await verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })
  expect(result.sha256).toBe(await fileSha256(f.saved.path))
  expect(f.verifier.mock.calls.map(([binding]) => binding.kind)).toEqual(['video', 'video', 'listening'])
  expect(result.files).toHaveLength(5)
  expect(result.files).toContainEqual({ path: f.output, sha256: f.input.outputSha256 })
  expect(result.files).toContainEqual({ path: f.source, sha256: f.input.sources[0]!.sha256 })
})

it('rejects self-written pass flags without an actual Host evidence verifier', async () => {
  const f = await fixture()
  await expect(verifyEpisodeContentReview(f.input)).rejects.toThrow('真实观察和试听')
})

it.each(['issues', 'unverified'])('does not promote %s content after successful technical checks', async (status) => {
  const f = await fixture(); f.saved.entry.content_review.output.checks[0]!.status = status; await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('仍有问题或未核实')
})

it('rejects a known issue even when top-level dimensions say ok', async () => {
  const f = await fixture()
  const document = f.saved.document
  Object.assign(f.saved.entry, { issues: [{ time: '2–3', detail: '开关位于玻璃上' }] })
  await f.saved.json(f.saved.path, document)
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('issues或unverified')
})

it.each(['issue', 'unverified', 'ok'])('checks a bound speaker finding with status %s', async (status) => {
  const f = await fixture()
  const output = f.saved.entry.content_review.output
  output.checks.push({ ...output.checks[0]!, dimension: 'speaker', status,
    expected: '本镜由指定角色开口', reason: '根据首尾两张原始观察帧复核' })
  await f.save()
  const result = verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })
  if (status === 'ok') await expect(result).resolves.toHaveProperty('sha256')
  else await expect(result).rejects.toThrow(status === 'issue' ? /CONTENT_REVIEW_REPAIR_REQUIRED.*对白开口人/u
    : /CONTENT_REVIEW_PENDING.*对白开口人/u)
})

it('rejects incomplete ranges and duplicate frames masquerading as before/after evidence', async () => {
  const f = await fixture(); const checks = f.saved.entry.content_review.output.checks
  checks[0]!.end_seconds = 4; await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('未覆盖完整')
  checks[0]!.end_seconds = 5; checks[0]!.frame_ids = ['first', 'first']; await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('不同实际观察帧')
})

it('rejects unresolved event uncertainty despite passing frame and summary fields', async () => {
  const f = await fixture(), target = f.saved.entry.content_review.output
  target.inspection.sha256 = await f.saved.json(target.inspection.path, { duration: 5,
    frames: [{ id: 'first', decoded_time: 0.1 }, { id: 'last', decoded_time: 4.9 }],
    event_groups: [{ uncertainty: '无法确认开关是在墙上还是玻璃上' }] })
  await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('动作事件仍有未决疑点')
})

it('does not let opening and closing frames hide an observed internal glass-panel defect', async () => {
  const f = await fixture(), target = f.saved.entry.content_review.output
  target.inspection.sha256 = await f.saved.json(target.inspection.path, { duration: 5,
    frames: [{ id: 'first', decoded_time: 0.1 }, { id: 'internal-cut', decoded_time: 2.5 }, { id: 'last', decoded_time: 4.9 }] })
  await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('跳过了已检测的切镜')
})

it('rejects stale P3 or output versions instead of reusing old review', async () => {
  const f = await fixture()
  await writeFile(f.source, 'repaired P3')
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('媒体字节已变化')
  await writeFile(f.source, 'source'); await writeFile(f.output, 'new cut')
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('媒体字节已变化')
})

it('identifies the signed source path when a shot registers a byte-identical render copy', async () => {
  const f = await fixture(), target = f.saved.entry.content_review.sources[0]!
  const copy = join(f.project, 'render-copy.mp4')
  await copyFile(f.source, copy)
  const observations = await readObservation(target.inspection.path)
  target.inspection.sha256 = await f.saved.json(target.inspection.path, { ...observations, path: f.source })
  target.source = 'render-copy.mp4'
  await f.save()
  f.verifier.mockImplementation(async (binding) => {
    if (binding.kind === 'video' && binding.mediaPath === copy) throw Error('SOURCE_QA_REVIEW: registered copy has no observations')
  })

  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier }))
    .rejects.toThrow(`第1镜登记的分包路径 "render-copy.mp4" 与审片报告签发的媒体路径 ${JSON.stringify(f.source)} 不同`)
  expect(f.verifier).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'video', mediaPath: await realpath(f.source) }))

  f.verifier.mockRejectedValueOnce(Error('SOURCE_QA_REVIEW: no matching issuance'))
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('no matching issuance')

  await writeFile(f.source, 'different bytes')
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('registered copy has no observations')
  expect(f.verifier).toHaveBeenNthCalledWith(3, expect.objectContaining({ kind: 'video', mediaPath: copy }))

  await copyFile(copy, f.source)
  target.source = 'source.mp4'
  await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).resolves.toHaveProperty('files')
})

it.each(['outside', 'missing'] as const)('does not recommend a reported source when it is %s', async (kind) => {
  const f = await fixture(), target = f.saved.entry.content_review.sources[0]!
  let candidate = join(f.project, 'missing.mp4')
  if (kind === 'outside') {
    const outside = await mkdtemp(join(tmpdir(), 'outside-content-review-')); roots.push(outside)
    candidate = join(outside, 'foreign.mp4')
    await copyFile(f.source, candidate)
  }
  const observations = await readObservation(target.inspection.path)
  target.inspection.sha256 = await f.saved.json(target.inspection.path, { ...observations, path: candidate })
  await f.save()
  f.verifier.mockRejectedValueOnce(Error('SOURCE_QA_REVIEW: no matching issuance'))
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('no matching issuance')
  expect(f.verifier).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'video', mediaPath: f.source }))
})

it.each(['source', 'output'] as const)('rechecks %s bytes after the final listening verification', async (target) => {
  const f = await fixture()
  const verifier: ContentReviewVerifier = async (binding) => {
    if (binding.kind === 'listening') await writeFile(f[target], 'changed during final verification')
  }
  await expect(verifyEpisodeContentReview({ ...f.input, verifier })).rejects.toThrow('核验期间内容证据已变化')
})

it('requires both sides of actual package joins in the output observation', async () => {
  const f = await fixture()
  await expect(verifyEpisodeContentReview({ ...f.input, cuts: [2.5], verifier: f.verifier })).rejects.toThrow('接缝缺少两侧')
})

it('rejects omitted pronunciation checks even when transcript and subtitle text match', async () => {
  const f = await fixture(); f.saved.entry.content_review.audio.ranges = []; await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('pronunciation未覆盖')
})

it('propagates Host rejection instead of trusting a report copied from another Session', async () => {
  const f = await fixture()
  f.verifier.mockRejectedValue(new Error('SOURCE_QA_SESSION'))
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).rejects.toThrow('SOURCE_QA_SESSION')
})

it('allows Host-issued observations in the owning Session cache outside a nested episode project', async () => {
  const f = await fixture(), cache = await mkdtemp(join(tmpdir(), 'content-review-session-')); roots.push(cache)
  const target = f.saved.entry.content_review.output, path = join(cache, 'observations.json')
  await writeFile(path, await readFile(target.inspection.path))
  target.inspection.path = path
  await f.save()
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: f.verifier })).resolves.toHaveProperty('files')
  expect(f.verifier).toHaveBeenCalledWith(expect.objectContaining({ kind: 'video', inspectionPath: path }))
})

async function setListeningReference(f: Awaited<ReturnType<typeof fixture>>, path: string) {
  const sha256 = await fileSha256(path)
  const audio = f.saved.entry.content_review.audio
  const { session_id: sessionId, question_call_id: callId } = audio
  Object.assign(audio, { identical_to: { path, sha256 } })
  await f.save()
  const question = contentListeningQuestion(path, sha256, f.input.duration)
  const verifier: ContentReviewVerifier = async (binding) => {
    if (binding.kind !== 'listening') {
      await f.verifier(binding)
      return
    }
    verifyContentListeningAnswer(sessionId, [
      { type: 'tool/call', data: { name: 'ask_user_question', callId, arguments: { questions: [question] } } },
      { type: 'tool/result', data: { message: { toolCallId: callId,
        content: [{ type: 'text', text: JSON.stringify({ answers: [{ id: question.id, selected: [question.options[0]!.label] }] }) }] } } },
    ], binding)
  }
  return { sha256, verifier }
}

it.skipIf(!hasFfmpeg)('reuses real listening for different picture bytes with identical full floating-point audio', async () => {
  const f = await fixture(), previous = join(f.project, 'heard.mp4'), changed = join(f.project, 'changed.mp4')
  const runner = createMediaRunner()
  try {
    const encode = async (...args: string[]) => {
      const result = await runner.runCommand(ffmpeg, ['-nostdin', '-v', 'error', ...args])
      expect(result.code, result.stderr).toBe(0)
    }
    const color = (value: string) => ['-f', 'lavfi', '-i', `color=${value}:size=32x32:rate=24:duration=5`]
    const tone = (pitch: number) => ['-f', 'lavfi', '-i', `aevalsrc=sin(2*PI*${String(pitch)}*t)|sin(2*PI*500*t):s=48000:d=5:c=stereo`]
    await encode(...color('black'), ...tone(440), '-c:v', 'mpeg4', '-c:a', 'aac', previous)
    await encode('-y', ...color('white'), '-i', previous, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'mpeg4', '-c:a', 'copy', f.output)
    await encode(...color('white'), ...tone(445), '-c:v', 'mpeg4', '-c:a', 'aac', changed)
    const reference = await setListeningReference(f, previous)
    const toolkit = { ffmpeg, ffprobe, channel: runner.channel }
    const updateOutput = async () => {
      f.input.outputSha256 = await fileSha256(f.output)
      f.saved.entry.sha256 = f.input.outputSha256
      f.saved.entry.content_review.output.sha256 = f.input.outputSha256
      await f.save()
    }
    await updateOutput()
    expect(f.input.outputSha256).not.toBe(reference.sha256)
    const input = { ...f.input, toolkit, verifier: reference.verifier }
    const result = await verifyEpisodeContentReview(input)
    expect(result.files).toContainEqual({ path: previous, sha256: reference.sha256 })
    expect(f.verifier.mock.calls.map(([binding]) => binding.kind)).toEqual(['video', 'video'])
    await writeFile(f.output, await readFile(changed))
    await updateOutput()
    await expect(verifyEpisodeContentReview({ ...input, ...f.input })).rejects.toThrow('完整播放音轨不一致')
  } finally {
    await runner.dispose()
  }
})

it.each(['wrong answer', 'outside the project', 'changed prior bytes', 'mutation during decode', 'missing toolkit', 'missing prior',
  'directory in place of prior', 'malformed reference', 'reference to current output'] as const)(
  'withholds listening reuse after %s', async (fault) => {
    const f = await fixture()
    const oldRoot = fault === 'outside the project' ? await mkdtemp(join(tmpdir(), 'other-listening-project-')) : f.project
    if (oldRoot !== f.project) roots.push(oldRoot)
    const path = join(oldRoot, 'previous.mp4')
    await writeFile(path, 'previous')
    const reference = await setListeningReference(f, path)
    const run = vi.fn<ProcessChannel['run']>(async (command) => {
      if (command === 'probe') return { code: 0, stderr: '', stdout: JSON.stringify({ format: { duration: '5' }, streams: [
        { codec_name: 'aac', channels: 2, channel_layout: 'stereo', start_pts: 0, time_base: '1/48000', sample_rate: '48000', duration_ts: 240_000 },
      ] }) }
      await writeFile(path, 'changed in decode')
      return { code: 0, stderr: '', stdout: '#hash: SHA256\n#tb 0: 1/48000\n#codec_id 0: pcm_f32le\n#channel_layout_name 0: stereo\n'
        + '0, 0, 0, 240000, 1920000, ' + '0'.repeat(64) + '\n' }
    })
    if (fault === 'changed prior bytes') await writeFile(path, 'changed before decode')
    if (fault === 'missing prior' || fault === 'directory in place of prior') await unlink(path)
    if (fault === 'directory in place of prior') await mkdir(path)
    if (fault === 'malformed reference' || fault === 'reference to current output') {
      Object.assign(f.saved.entry.content_review.audio, { identical_to: fault === 'malformed reference' ? { path }
        : { path: f.output, sha256: f.input.outputSha256 } })
      await f.save()
    }
    if (fault === 'wrong answer') {
      f.saved.entry.content_review.audio.question_call_id = 'other-question'
      await f.save()
    }
    const input = { ...f.input, verifier: reference.verifier,
      ...(fault === 'missing toolkit' ? {} : { toolkit: { ffmpeg: 'decode', ffprobe: 'probe', channel: { run } } }) }
    await expect(verifyEpisodeContentReview(input)).rejects.toThrow('CONTENT_REVIEW_PENDING')
    expect(run.mock.calls.length).toBe(fault === 'mutation during decode' ? 4 : 0)
  })

it.each(['probe error', 'invalid clock JSON', 'extra track', 'changed sample clock', 'decode error', 'missing header',
  'sample gap', 'partial decode'] as const)('withholds reuse when the managed playback check sees %s', async (fault) => {
  const f = await fixture(), path = join(f.project, 'previous.mp4')
  await writeFile(path, 'previous')
  const reference = await setListeningReference(f, path)
  const run: ProcessChannel['run'] = async (command, args) => {
    if (command === 'probe') {
      const stream = { codec_name: 'aac', channels: 2, channel_layout: 'stereo', start_pts: 0, time_base: '1/48000',
        sample_rate: '48000', duration_ts: fault === 'changed sample clock' && args.at(-1) === f.output ? 239_999 : 240_000 }
      const stdout = JSON.stringify({ format: { duration: '5' }, streams: fault === 'extra track' ? [stream, stream] : [stream] })
      return { code: fault === 'probe error' ? 1 : 0, stderr: '', stdout: fault === 'invalid clock JSON' ? 'bad JSON' : stdout }
    }
    const position = fault === 'sample gap' ? 1 : 0
    const count = fault === 'partial decode' ? 239_999 : 240_000
    const headers = fault === 'missing header' ? '#hash: SHA256\n' : '#hash: SHA256\n#tb 0: 1/48000\n#codec_id 0: pcm_f32le\n#channel_layout_name 0: stereo\n'
    return { code: fault === 'decode error' ? 1 : 0, stderr: '',
      stdout: `${headers}0, ${String(position)}, ${String(position)}, ${String(count)}, ${String(count * 8)}, ${'a'.repeat(64)}\n` }
  }
  await expect(verifyEpisodeContentReview({ ...f.input, toolkit: { ffmpeg: 'decode', ffprobe: 'probe', channel: { run } },
    verifier: reference.verifier })).rejects.toThrow('CONTENT_REVIEW_PENDING')
})

it('propagates operation cancellation during the audio comparison', async () => {
  const f = await fixture(), path = join(f.project, 'previous.mp4')
  await writeFile(path, 'previous')
  const reference = await setListeningReference(f, path)
  const cancellation = new DOMException('Aborted', 'AbortError')
  const run: ProcessChannel['run'] = async () => { throw cancellation }
  await expect(verifyEpisodeContentReview({ ...f.input, verifier: reference.verifier,
    toolkit: { ffmpeg: 'decode', ffprobe: 'probe', channel: { run } } })).rejects.toBe(cancellation)
})
