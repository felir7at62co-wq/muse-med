import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import { resolveSettings, runDramaRender } from '../src/index.ts'
import { cleanup, probeHandler, stubChannel, tempProject, writePlaceholder } from './harness.ts'

const words = { start: 0.25, end: 0.8, text: '交给你' }
const line = { start: 0.12, end: 1.9, text: '把文件交给你' }

async function observe(lines: string[] | undefined, evidence: Record<string, unknown>, track = 'separate') {
  const project = await tempProject()
  onTestFinished(() => cleanup(project))
  const shots = join(project, 'shots.json')
  const plan = join(project, 'lines.json')
  const alignment = join(project, 'alignment.json')
  const subtitleSrt = join(project, '02.srt')
  const first = [1, 2, 3]
  const clips = [...first, 4].map(shot => ({ shot, video: 'p' + String(shot) + '.mp4',
    ...shot === 4 && track !== 'absent' ? { audio: 'own.wav' } : {} }))
  const probes = Object.fromEntries(clips.map(clip => [join(project, clip.video), {
    durationSeconds: 2, video: {}, audio: clip.shot === 4 ? false as const : {},
  }]))
  const prior = []
  for (const clip of clips) {
    await writePlaceholder(join(project, clip.video), clip.video)
    if (clip.shot !== 4) prior.push({ shot: clip.shot, strategy: 'no_lines', cues: [],
      source_sha256: await fileSha256(join(project, clip.video)) })
  }
  const selected = join(project, 'own.wav')
  await writePlaceholder(selected, 'selected local audio')
  const digest = await fileSha256(selected)
  await writePlaceholder(shots, JSON.stringify({ shots: clips }))
  await writePlaceholder(plan, JSON.stringify({ shots: [...first.map(shot => ({ shot, lines: [] })),
    ...lines === undefined ? [] : [{ shot: 4, lines }]] }))
  await writePlaceholder(alignment, JSON.stringify({ shots: [...prior, { shot: 4, cues: [],
    ...evidence.strategy === 'asr_aligned' || evidence.strategy === 'no_lines'
      ? { source_sha256: digest } : { observation_source_sha256: digest }, ...evidence }] }))
  await writePlaceholder(subtitleSrt, '已有字幕')
  if (track === 'withdrawn') await unlink(selected)
  const stub = stubChannel([probeHandler(probes)])
  const report = await runDramaRender({ method: 'subtitles', project, episode: 2, shots, lines: plan,
    alignment, subtitleSrt }, { ...resolveSettings({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }), channel: stub.channel })
  expect(stub.calls.map(call => call.command)).toEqual(Array(4).fill('ffprobe'))
  expect(report.ok).toBe(true)
  expect(report.failures).toEqual([])
  expect(report.not_checked).toContain('speech_alignment')
  return { report, subtitle: await readFile(subtitleSrt, 'utf8') }
}

const extra = { strategy: 'unmapped_speech', unmapped_speech: [words] }

it.each([
  { reason: 'no word behind the unmapped label', track: 'separate', evidence: { strategy: 'unmapped_speech', unmapped_speech: [] } },
  { reason: 'the selected sound was withdrawn', track: 'withdrawn', evidence: extra },
])('keeps the file handoff unverified when $reason', async ({ track, evidence }) => {
  const { report, subtitle } = await observe([], evidence, track)
  expect(report.speech_observations).toEqual([{
    shot: 4, kind: 'unverified', timing: 'shot_window', start_seconds: 6, end_seconds: 8,
    next: '先核对本镜台词计划、所选原声与同版字词记录，证据不足不能判定静音或错音。',
  }])
  expect(report.written).toEqual([join(report.project, '02.srt.review.txt')])
  expect(subtitle).toBe('已有字幕')
})

it('MED-337 locates unexpected words on a no-line shot without replacing subtitles or approving the alignment', async () => {
  const { report, subtitle } = await observe([], extra)
  expect(subtitle).toBe('已有字幕')
  const replayHint: unknown = expect.stringContaining('复听')
  expect(report.speech_observations).toEqual([{ shot: 4, kind: 'unplanned_words', timing: 'word',
    start_seconds: 6.25, end_seconds: 6.8, next: replayHint }])
  expect(JSON.stringify(report.speech_observations)).not.toContain(words.text)
})

it('MED-337 distinguishes a missing phrase window from extra measured words on a dialogue shot', async () => {
  const { report, subtitle } = await observe([line.text], { ...extra, cues: [line],
    missing_script_speech: [{ line: 1, text: '文件' }] })
  expect(subtitle).toBe('已有字幕')
  expect(report.speech_observations).toMatchObject([
    { shot: 4, kind: 'extra_words', timing: 'word', start_seconds: 6.25, end_seconds: 6.8 },
    { shot: 4, kind: 'missing_words', line: 1, timing: 'line_window', start_seconds: 6.12, end_seconds: 7.9 },
  ])
})

it('MED-337 keeps aligned script text for a measured substitution and makes no speaker claim', async () => {
  const { report, subtitle } = await observe([line.text], { strategy: 'asr_aligned', cues: [line],
    script_text_differences: [{ line: 1, script: '件', recognized: '键', start: 0.45, end: 0.7 }] })
  expect(subtitle).toContain(line.text)
  const nextStep: unknown = expect.any(String)
  expect(report.speech_observations).toEqual([{ shot: 4, kind: 'word_difference', line: 1, timing: 'word',
    start_seconds: 6.45, end_seconds: 6.7, next: nextStep }])
})

it.each([
  ['unbound old row', [], { ...extra, observation_source_sha256: undefined }],
  ['other audio', [], { ...extra, observation_source_sha256: 'a'.repeat(64) }],
  ['no plan', undefined, extra],
  ['new script', ['另一句'], { ...extra, cues: [line] }],
  ['no usable words', [], { strategy: 'missing_evidence', observation_source_sha256: undefined }],
  ['noise marker', [], { ...extra, unmapped_speech: [{ ...words, text: '[音乐]' }] }],
  ['outside clip', [], { ...extra, unmapped_speech: [{ ...words, end: 2.7 }] }],
  ['no such line', [line.text], { strategy: 'missing_script_speech', cues: [line],
    missing_script_speech: [{ line: 2, text: '文件' }] }],
] as const)('MED-337 makes no positive inference for %s', async (_label, lines, evidence) => {
  const { report } = await observe(lines === undefined ? undefined : [...lines], evidence)
  const nextStep: unknown = expect.any(String)
  expect(report.speech_observations).toEqual([{ shot: 4, kind: 'unverified', timing: 'shot_window',
    start_seconds: 6, end_seconds: 8, next: nextStep }])
})

it('MED-337 does not treat a declared phone or narrator line or a no-words receipt as a mismatch', async () => {
  for (const text of ['电话那头说你好', '旁白讲起了往事', '']) {
    const { report } = await observe(text ? [text] : [], text
      ? { strategy: 'asr_aligned', cues: [{ ...line, text }] } : { strategy: 'no_lines' })
    expect(report.speech_observations).toBeUndefined()
  }
})

it('MED-337 preserves the technical no-track failure when no alternate audio is selected', async () => {
  const message: unknown = expect.stringMatching(/镜头 4.*没有音轨.*0.*2.*audio/)
  await expect(observe([line.text], {}, 'absent')).rejects.toMatchObject({
    code: 'RENDER_SOURCE_AUDIO_MISSING', message,
  })
})

it('MED-337 binds omission evidence to the current line, not just its number', async () => {
  const missing = (text: string) => observe([line.text], { strategy: 'missing_script_speech', cues: [line],
    missing_script_speech: [{ line: 1, text }] })
  expect((await missing('文件')).report.speech_observations).toMatchObject([
    { kind: 'missing_words', line: 1, timing: 'line_window', start_seconds: 6.12, end_seconds: 7.9 },
  ])
  expect((await missing('另一个人')).report.speech_observations).toMatchObject([{ kind: 'unverified' }])
})

it('MED-337 rejects substitution timing outside the referenced line and keeps other dialogue intact', async () => {
  const { report, subtitle } = await observe([line.text], { strategy: 'asr_aligned', cues: [line],
    script_text_differences: [{ line: 1, script: '件', recognized: '键', start: 0.01, end: 0.1 }] })
  expect(subtitle).toContain(line.text)
  expect(report.speech_observations).toMatchObject([{ kind: 'unverified' }])
})
