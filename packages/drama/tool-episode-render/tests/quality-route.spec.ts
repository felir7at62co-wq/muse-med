import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z as schema } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as ShotScript from '@deepseek-ai/dsh-tool-shot-script'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as media from '../src/ffmpeg.ts'
import { apply, inject } from '../src/index.ts'
import { cleanup, isDecodeProbe, outputPath, probeHandler, runContext, srtDocument, stubChannel, tempProject, writePlaceholder } from './harness.ts'

const sample = schema.looseObject({
  technical: schema.number(),
  priority: schema.number(),
  speaker_map: schema.boolean(),
  speaker_shots: schema.array(schema.number()),
  signal_shots: schema.array(schema.number()),
  selected: schema.number(),
  sampled: schema.number(),
  inspected: schema.number(),
  pending: schema.number(),
  unchecked: schema.number(),
  findings: schema.array(schema.number()),
})
const preparedReport = schema.looseObject({ source_sampling: sample.optional() })
const speechReport = preparedReport.extend({
  speech_coverage: schema.looseObject({ listening_verified: schema.boolean() }),
})
const subtitleReport = preparedReport.extend({
  speech_observations: schema.array(schema.looseObject({ shot: schema.number(), kind: schema.string() })).optional(),
  not_checked: schema.array(schema.string()),
})

const hash = (text: string) => createHash('sha256').update(text).digest('hex')

async function production(count: number, percent?: number, existing?: string) {
  const project = existing ?? await tempProject()
  const ctx = new Context()
  const held = Promise.withResolvers<undefined>()
  const decoded: string[] = []
  const broken = new Set<string>()
  const unavailable = new Set<string>()
  const files = Array.from({ length: count }, (_, index) => join(project, 'media', 'source-' + String(index + 1) + '.mp4'))
  const { channel, calls } = stubChannel([
    probeHandler(Object.fromEntries(files.map(file => [file, { durationSeconds: 3, video: {}, audio: {} }]))),
    call => call.args.includes('pcm_s16le') ? { after: () => writeFile(outputPath(call), 'synthetic master') } : undefined,
    (call) => {
      if (!isDecodeProbe(call)) return
      const file = basename(String(call.args[call.args.indexOf('-i') + 1]))
      decoded.push(file)
      return { stderr: unavailable.has(file) ? 'offline' : broken.has(file) ? '' : '[Parsed_showinfo] n: 0',
        code: unavailable.has(file) ? 1 : 0, after: async () => { await held.promise } }
    },
  ])
  const capture = vi.spyOn(media, 'createFileCaptureChannel').mockReturnValue(channel)
  const toolkit = vi.spyOn(media, 'createMediaToolkit').mockImplementation(options => ({ ...options, channel: options.channel ?? channel }))
  const close = async () => {
    held.resolve(undefined)
    await ctx.fiber.dispose()
    toolkit.mockRestore()
    capture.mockRestore()
  }
  onTestFinished(async () => {
    try { await close() } finally { if (!existing) await cleanup(project) }
  })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: project })
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('review-native'), {}, { cwd: project })
  let automatic = true
  ctx.provide('sessionCoordinator', { mode: { unattended: false },
    isUnattendedProduction: (actor: typeof agent) => automatic && actor === agent } as never)
  await ctx.plugin(ShotScript)
  await ctx.plugin({ name: 'production-checks', inject, apply }, percent === undefined ? {} : { sourceSamplePercent: percent })
  const shots = files.map((video, index) => ({ shot: index + 1, package: index + 1, video }))
  await writePlaceholder(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 71, project_bible: {
    delivery: { visual_medium: 'animation_3d', width: 320, height: 180, fps: 25 } } }))
  await writePlaceholder(join(project, 'shots.json'), JSON.stringify({ shots }))
  await writePlaceholder(join(project, 'mock.srt'), srtDocument([{ start: '00:00:00,100', end: '00:00:01,700', text: '你好' }]))
  if (!existing) for (const file of files) await writePlaceholder(file, basename(file))
  let serial = 0
  const prepare = async (episode = 1) => {
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('check-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'prepare', project, episode, shots: 'shots.json', subtitle_srt: 'mock.srt' } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    expect(result.value).toMatchObject({ ok: true, method: 'prepare', summary: { shots: count } })
    return preparedReport.parse(result.value).source_sampling
  }
  const speech = async () => {
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('speech-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'speech_coverage', project, episode: 1, shots: 'shots.json',
        timeline: 'editing/01-timeline.json', subtitle_srt: 'mock.srt', speech_transcripts: 'receipts.json' } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    return speechReport.parse(result.value)
  }
  const subtitles = async (lines: string[][], evidence: Record<string, unknown>[]) => {
    await writePlaceholder(join(project, 'lines.json'), JSON.stringify({ shots: lines.map((text, index) => ({ shot: index + 1, lines: text })) }))
    await writePlaceholder(join(project, 'aligned.json'), JSON.stringify({ shots: evidence.map((row, index) => ({ shot: index + 1, cues: [], ...row })) }))
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('subtitles-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'subtitles', project, episode: 1, shots: 'shots.json',
        lines: 'lines.json', alignment: 'aligned.json', subtitle_srt: 'candidate.srt' } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    return subtitleReport.parse(result.value)
  }
  return { project, files, decoded, prepare, calls, release: () => { held.resolve(undefined) },
    broken, unavailable, speech, close, subtitles,
    manual: () => { automatic = false }, parse: ctx.get('shotScriptVoice')! }
}

it('MED-338 probes every prepared shot and does not wait for spot checks before preparing another episode', async () => {
  const fixture = await production(40)
  const first = await fixture.prepare()
  expect(fixture.calls.filter(call => call.command === 'ffprobe')).toHaveLength(40)
  expect(first).toMatchObject({ technical: 40, priority: 0, inspected: 0, sampled: 0, unchecked: 40 })
  expect(first!.selected).toBeGreaterThan(0)
  expect(first!.selected).toBeLessThan(40)
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(1) })
  const second = await fixture.prepare(2)
  expect(second?.technical).toBe(40)
  expect(fixture.decoded).toHaveLength(1)
  fixture.release()
  const total = first!.selected + second!.selected
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(3 * total) })
  const repeated = await fixture.prepare()
  expect(repeated).toMatchObject({ selected: first!.selected, sampled: first!.selected, unchecked: 40 - first!.selected, pending: 0 })
  expect(fixture.decoded).toHaveLength(3 * total)
})

it('routes authored speaker changes and binding changes ahead of ordinary shots and ignores a stale script', async () => {
  const fixture = await production(6, 0)
  const source = ['甲', '甲', '甲', '乙', '甲', '甲', '甲'].map((speaker, index) =>
    ['【镜头' + String(index + 1) + '】', '画面：房间。', '主体状态追踪：', '台词：' + speaker + '：你好',
      '发声类型：dialogue'].join('\n')).join('\n\n')
  expect(fixture.parse(source).issues.filter(issue => issue.severity === 'failure')).toEqual([])
  const script = join(fixture.project, 'script.txt')
  await writeFile(script, source)
  await writePlaceholder(join(fixture.project, 'episode_packages', '01', 'package.json'), JSON.stringify({
    version: 1, operation: 'muse_production', episode: '01', script_id: 71, source_path: script, source_sha256: hash(source),
    video_tasks: [[11], [11], [12], [13, 12], [12], [12]].map((ids, index) => ({ index: index + 1,
      shots: [[1], [2], [3], [4, 5], [6], [7]][index],
      material_bindings: ids.map(assetId => ({ materialType: 'audio', assetId })) })),
  }))
  fixture.broken.add('shot_003.mp4')
  fixture.unavailable.add('shot_004.mp4')
  expect(await fixture.prepare()).toMatchObject({ technical: 6, priority: 3, selected: 0, speaker_map: true, speaker_shots: [1, 3, 4] })
  fixture.release()
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(7) })
  expect(fixture.decoded.filter((_, index) => index % 3 === 0)).toEqual(['shot_001.mp4', 'shot_003.mp4', 'shot_004.mp4'])
  expect(await fixture.prepare()).toMatchObject({ inspected: 2, sampled: 0, pending: 0, unchecked: 4, findings: [3] })
  await writeFile(script, source + '\n')
  expect(await fixture.prepare()).toMatchObject({ priority: 0, selected: 0, pending: 0, speaker_map: false, speaker_shots: [] })
  expect(fixture.decoded).toHaveLength(7)
})

it('reuses actual same-version decodes across plugin restart and checks only replacement bytes', async () => {
  const fixture = await production(3, 100)
  fixture.release()
  expect(await fixture.prepare()).toMatchObject({ technical: 3, selected: 3 })
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(9) })
  await vi.waitFor(async () => { expect(await fixture.prepare()).toMatchObject({ sampled: 3, pending: 0 }) })
  await fixture.close()
  const restarted = await production(3, 100, fixture.project)
  await restarted.prepare()
  await vi.waitFor(async () => { expect(await restarted.prepare()).toMatchObject({ sampled: 3, pending: 0 }) })
  expect(restarted.decoded).toHaveLength(0)
  await writeFile(restarted.files[1]!, 'new version')
  expect(await restarted.prepare()).toMatchObject({ sampled: 2, unchecked: 1 })
  await vi.waitFor(() => { expect(restarted.decoded).toEqual(['shot_002.mp4']) })
  restarted.release()
  await vi.waitFor(() => { expect(restarted.decoded).toHaveLength(3) })
  restarted.manual()
  expect(await restarted.prepare(2)).toBeUndefined()
})

it('raises only a same-source speech discrepancy without certifying listening or affecting adjacent shots', async () => {
  const fixture = await production(2, 0)
  const receipts = []
  for (const [index, file] of fixture.files.entries()) {
    const stem = 'source-' + String(index + 1)
    const receipt = join(fixture.project, 'transcript', 'jobs', stem + '-v1.json')
    await writePlaceholder(receipt, JSON.stringify({ status: 'complete', source: file, sourceSha256: hash(basename(file)), stem, version: 1 }))
    const text = index === 0 ? '你好' : '再见'
    await writePlaceholder(join(fixture.project, 'transcript', 'raw', stem + '-v1.json'),
      JSON.stringify([{ text, start: 0, end: 3, words: [{ text, start: 0.1, end: 1.7 }] }]))
    receipts.push({ shot: index + 1, receipt })
  }
  await writeFile(join(fixture.project, 'receipts.json'), JSON.stringify({ shots: receipts }))
  expect(await fixture.prepare()).toMatchObject({ priority: 0, selected: 0 })
  const report = await fixture.speech()
  expect(report.speech_coverage.listening_verified).toBe(false)
  expect(report.source_sampling).toMatchObject({ priority: 1, pending: 1, unchecked: 2, signal_shots: [2], speaker_map: false })
  await vi.waitFor(() => { expect(fixture.decoded).toEqual(['shot_002.mp4']) })
  fixture.release()
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(3) })
  expect((await fixture.speech()).source_sampling).toMatchObject({ inspected: 1, sampled: 0, unchecked: 1, findings: [] })
  expect(fixture.decoded).toHaveLength(3)
  await writeFile(join(fixture.project, 'editing', '01-sources.json'), JSON.stringify({ shots: [] }))
  expect((await fixture.speech()).source_sampling).toBeUndefined()
})

it('routes bound subtitle observations before prepare and reuses each checked shot on later observations', async () => {
  const fixture = await production(4, 0)
  const cue = { start: 0.2, end: 1.7, text: '打电话' }
  const extra = { strategy: 'unmapped_speech', unmapped_speech: [{ start: 1.9, end: 2.2, text: '喂' }] }
  const lines = [[], [cue.text], [cue.text], []]
  const alignment = [
    { ...extra, observation_source_sha256: hash('source-1.mp4') },
    { ...extra, observation_source_sha256: hash('source-2.mp4'), cues: [cue], missing_script_speech: [{ line: 1, text: '话' }] },
    { strategy: 'asr_aligned', source_sha256: hash('source-3.mp4'), cues: [cue],
      script_text_differences: [{ line: 1, script: '话', recognized: '画', start: 1.1, end: 1.3 }] },
    { strategy: 'no_lines', source_sha256: hash('source-4.mp4') },
  ]
  const first = await fixture.subtitles(lines, alignment)
  expect(first.speech_observations?.map(item => item.kind)).toEqual(['unplanned_words', 'extra_words', 'missing_words', 'word_difference'])
  expect(first.not_checked).toContain('speech_alignment')
  expect(fixture.decoded).toEqual([])
  expect(await fixture.prepare()).toMatchObject({ signal_shots: [1, 2, 3], priority: 3, selected: 0, pending: 3 })
  fixture.release()
  await vi.waitFor(() => { expect(fixture.decoded).toHaveLength(9) })
  const repeated = await fixture.subtitles(lines, alignment)
  expect(repeated.source_sampling).toMatchObject({ signal_shots: [1, 2, 3], inspected: 3, sampled: 0, unchecked: 1, findings: [] })
  expect(fixture.decoded).toHaveLength(9)
  expect(fixture.calls.filter(call => call.command === 'ffprobe')).toHaveLength(12)
})

it('keeps unverified subtitle observations advisory and will not attach a different source to prepared shots', async () => {
  const fixture = await production(4, 0)
  expect(await fixture.prepare()).toMatchObject({ signal_shots: [], selected: 0 })
  await writeFile(fixture.files[2]!, 'other take')
  const extra = { strategy: 'unmapped_speech', unmapped_speech: [{ start: 0.3, end: 0.7, text: '好' }] }
  const result = await fixture.subtitles([[], [], [], []], [
    extra, { ...extra, observation_source_sha256: hash('different audio') },
    { ...extra, observation_source_sha256: hash('other take') }, { ...extra, observation_source_sha256: hash('source-4.mp4') },
  ])
  expect(result.speech_observations?.map(item => item.kind)).toEqual(['unverified', 'unverified', 'unplanned_words', 'unplanned_words'])
  expect(result.source_sampling).toMatchObject({ signal_shots: [4], priority: 1, pending: 1, findings: [] })
  await vi.waitFor(() => { expect(fixture.decoded).toEqual(['shot_004.mp4']) })
})
