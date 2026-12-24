import { createHash } from 'node:crypto'
import { readFile, symlink, writeFile } from 'node:fs/promises'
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
import { fileSha256 } from '../src/cache.ts'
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

async function production(count: number, percent?: number, existing?: string, normalizeSubtitleText = false) {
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
  await ctx.plugin({ name: 'production-checks', inject, apply }, {
    ...(percent === undefined ? {} : { sourceSamplePercent: percent }), ...(normalizeSubtitleText && { normalizeSubtitleText }),
  })
  const shots = files.map((video, index) => ({ shot: index + 1, package: index + 1, video }))
  await writePlaceholder(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: 71, project_bible: {
    delivery: { visual_medium: 'animation_3d', width: 320, height: 180, fps: 25 } } }))
  await writePlaceholder(join(project, 'shots.json'), JSON.stringify({ shots }))
  await writePlaceholder(join(project, 'mock.srt'), srtDocument([{ start: '00:00:00,100', end: '00:00:01,700', text: '你好' }]))
  if (!existing) for (const file of files) await writePlaceholder(file, basename(file))
  let serial = 0
  const prepareReport = async (episode: number, transcripts?: string) => {
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('check-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'prepare', project, episode, shots: 'shots.json', subtitle_srt: 'mock.srt',
        ...(transcripts === undefined ? {} : { speech_transcripts: transcripts }) } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    expect(result.value).toMatchObject({ ok: true, method: 'prepare', summary: { shots: count } })
    return preparedReport.parse(result.value)
  }
  const prepare = async (episode = 1) => (await prepareReport(episode)).source_sampling
  const speech = async () => {
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('speech-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'speech_coverage', project, episode: 1, shots: 'shots.json',
        timeline: 'editing/01-timeline.json', subtitle_srt: 'mock.srt', speech_transcripts: 'receipts.json' } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    return speechReport.parse(result.value)
  }
  const subtitles = async (lines: string[][], evidence: Record<string, unknown>[], episode = 1) => {
    await writePlaceholder(join(project, 'lines.json'), JSON.stringify({ shots: lines.map((text, index) => ({ shot: index + 1, lines: text })) }))
    await writePlaceholder(join(project, 'aligned.json'), JSON.stringify({ shots: evidence.map((row, index) => ({ shot: index + 1, cues: [], ...row })) }))
    const result = await executeToolFixture(ctx, { ...runContext(), callId: ToolCallId('subtitles-' + String(++serial)),
      agent, name: 'drama_render', arguments: { method: 'subtitles', project, episode, shots: 'shots.json',
        lines: 'lines.json', alignment: 'aligned.json', subtitle_srt: 'candidate.srt' } })
    expect(result.isError, JSON.stringify(result.content).slice(0, 480)).toBe(false)
    return subtitleReport.parse(result.value)
  }
  return { project, files, decoded, prepare, calls, release: () => { held.resolve(undefined) },
    broken, unavailable, speech, close, subtitles, prepareReport, channel,
    manual: () => { automatic = false }, parse: ctx.get('shotScriptVoice')! }
}

it('prioritizes swapped voice references and speaker changes, not the silent EP02-P4 file handoff', async () => {
  const fixture = await production(9, 0)
  const speakers = ['林姐', '林姐', '林姐', '', '陈叔', '林姐', '林姐', '陈叔', '陈叔', '陈叔']
  const source = speakers.map((speaker, index) => [
    '【镜头' + String(index + 1) + '】', speaker ? '画面：两人交谈。' : '画面：林姐把文件递给陈叔。',
    '主体状态追踪：', speaker ? '台词：' + speaker + '：请签字。\n发声类型：dialogue' : '发声类型：action',
  ].join('\n')).join('\n\n')
  const parsed = fixture.parse(source)
  expect(parsed.issues.filter(issue => issue.severity === 'failure')).toEqual([])
  expect(parsed.shots.map(shot => shot.speaker)).toEqual(speakers)
  const script = join(fixture.project, 'script.txt')
  await writeFile(script, source)
  const female = { assetId: 11 }, male = { assetId: 22 }
  const bindings = [[female], [{ materialAssetId: 11 }, {}], [male], [female], [male, female],
    [female], [male], [{ materialAssetId: 22 }], [female]]
  const groups = [[1], [2], [3], [4], [5, 6], [7], [8], [9], [10]]
  const manifest = join(fixture.project, 'episode_packages', '02', 'package.json')
  const bytes = JSON.stringify({ operation: 'muse_production', episode: '02', script_id: 71,
    source_path: script, source_sha256: hash(source), video_tasks: bindings.map((refs, index) => ({
      index: index + 1, shots: groups[index], material_bindings: refs.map(ref => ({ materialType: 'audio', ...ref })),
    })) })
  await writePlaceholder(manifest, bytes)
  const priority = [1, 3, 5, 6, 7, 9]
  expect(await fixture.prepare(2)).toMatchObject({ technical: 9, priority: 6, speaker_map: true,
    speaker_shots: priority, signal_shots: [], selected: 0, pending: 6, unchecked: 9 })
  const lines = groups.map(group => group.flatMap(shot => speakers[shot - 1] ? ['请签字。'] : []))
  const aligned = lines.map((text, index) => ({
    strategy: text.length ? 'asr_aligned' : 'no_lines', source_sha256: hash(basename(fixture.files[index]!)),
    cues: text.map((phrase, position) => ({ text: phrase, start: 0.1 + position, end: 1 + position })),
  }))
  const quiet = await fixture.subtitles(lines, aligned, 2)
  expect(quiet.speech_observations).toBeUndefined()
  expect(quiet.source_sampling).toMatchObject({ priority: 6, signal_shots: [], speaker_shots: priority })
  const unexpected = aligned.map((entry, index) => index === 3 ? {
    strategy: 'unmapped_speech', observation_source_sha256: entry.source_sha256,
    unmapped_speech: [{ start: 0.4, end: 0.8, text: '文件' }],
  } : entry)
  const audible = await fixture.subtitles(lines, unexpected, 2)
  expect(audible.speech_observations).toMatchObject([
    { shot: 4, kind: 'unplanned_words', timing: 'word', start_seconds: 9.4, end_seconds: 9.8 },
  ])
  expect(audible.source_sampling).toMatchObject({ priority: 7, signal_shots: [4], speaker_shots: priority, pending: 7 })
  expect(audible.not_checked).toContain('speech_alignment')
  expect(await readFile(manifest, 'utf8')).toBe(bytes)
  expect(await readFile(script, 'utf8')).toBe(source)
})

it('keeps technical checks but never guesses speakers from an untrusted package or script', async () => {
  const fixture = await production(2, 0)
  const folder = join(fixture.project, 'scripts')
  const script = join(folder, '01.txt')
  const source = ['林姐', '陈叔'].map((name, index) => '【镜头' + String(index + 1)
    + '】\n画面：办公室。\n主体状态追踪：\n台词：' + name + '：收到。\n发声类型：dialogue').join('\n\n')
  const conflict = source.replace('发声类型：dialogue', '发声类型：action')
  expect(fixture.parse(conflict).issues.some(issue => issue.severity === 'failure')).toBe(true)
  await writePlaceholder(script, source)
  const link = join(fixture.project, 'linked-scripts')
  await symlink(folder, link, 'junction')
  const tasks = [1, 2].map(index => ({ index, shots: [index], material_bindings: [{ materialType: 'audio', assetId: index }] }))
  const manifest = join(fixture.project, 'episode_packages', '01', 'package.json')
  const plan = { operation: 'muse_production', episode: '01', script_id: 71, source_path: script,
    source_sha256: hash(source), video_tasks: tasks }
  const cases = [
    { reason: 'project root', edit: { source_path: '.' } },
    { reason: 'parent traversal', edit: { source_path: '../script.txt' } },
    { reason: 'linked parent', edit: { source_path: join(link, '01.txt') } },
    { reason: 'directory instead of script', edit: { source_path: folder } },
    { reason: 'other episode', edit: { episode: '02' } },
    { reason: 'another project', edit: { script_id: 72 } },
    { reason: 'missing package', edit: { video_tasks: tasks.slice(0, 1) } },
    { reason: 'wrong package index', edit: { video_tasks: [...tasks].reverse() } },
    { reason: 'wrong shot order', edit: { video_tasks: tasks.map(task => ({ ...task, shots: [3 - task.index] })) } },
    { reason: 'omitted shot', edit: { video_tasks: tasks.map(task => ({ ...task, shots: [1] })) } },
    { reason: 'extra shot', edit: { video_tasks: [tasks[0], { ...tasks[1], shots: [2, 3] }] } },
    { reason: 'action with dialogue', edit: { source_sha256: hash(conflict) } },
  ]
  for (const { reason, edit } of cases) {
    if ('source_sha256' in edit) await writeFile(script, conflict)
    await writePlaceholder(manifest, JSON.stringify({ ...plan, ...edit }))
    expect(await fixture.prepare(), reason).toMatchObject({ technical: 2, speaker_map: false, speaker_shots: [],
      priority: 0, selected: 0, pending: 0, unchecked: 2, findings: [] })
  }
  await writeFile(script, source)
  await writeFile(manifest, JSON.stringify(plan))
  const selection = join(fixture.project, 'shots.json')
  const initial = await readFile(selection)
  await writeFile(selection, JSON.stringify({ shots: fixture.files.map((video, index) => ({
    shot: index + 1, package: 2 - index, video,
  })) }))
  expect(await fixture.prepare()).toMatchObject({ speaker_map: false, priority: 0, pending: 0 })
  await writeFile(selection, initial)
  const changed = JSON.stringify({ ...plan, video_tasks: [tasks[0],
    { ...tasks[1], material_bindings: [{ materialType: 'audio', assetId: 7 }] }] })
  const run = fixture.channel.run.bind(fixture.channel)
  const swap = vi.spyOn(fixture.channel, 'run').mockImplementation(async (command, args) => {
    const outcome = await run(command, args)
    if (args.includes('pcm_s16le')) await writeFile(manifest, changed)
    return outcome
  })
  try {
    expect(await fixture.prepare()).toMatchObject({ speaker_map: false, priority: 0, pending: 0 })
    expect(await readFile(manifest, 'utf8')).toBe(changed)
    expect(fixture.decoded).toEqual([])
  } finally {
    swap.mockRestore()
  }
  expect(await fixture.prepare()).toMatchObject({ speaker_map: true, speaker_shots: [1, 2], priority: 2, pending: 2 })
})

it('uses prepare word evidence only inside one matching source and retains the measured display times', async () => {
  const fixture = await production(6, 0, undefined, true)
  const { project, files } = fixture
  const alternate = join(project, 'media', 'phone.wav')
  await writeFile(alternate, 'separate phone recording')
  const shots = files.map((video, index) => ({ shot: index + 1, video, ...(index === 4 ? { audio: alternate } : {}) }))
  await writeFile(join(project, 'shots.json'), JSON.stringify({ shots }))
  const original = srtDocument([
    { start: '00:00:00,100', end: '00:00:01,700', text: '你好！' },
    { start: '00:00:05,900', end: '00:00:06,200', text: '跨镜' },
    { start: '00:00:09,100', end: '00:00:10,700', text: '静默' },
    { start: '00:00:18,100', end: '00:00:18,800', text: '片外' },
  ])
  await writeFile(join(project, 'mock.srt'), original)
  const receipts = []
  for (const { shot, video, audio } of shots) {
    const source = audio ?? video
    const text = ['你好', '', '', '', '电话', '签字'][shot - 1]!
    const stem = 'voice-' + String(shot)
    const receipt = join(project, 'transcript', 'jobs', stem + '-v1.json')
    await writePlaceholder(receipt, JSON.stringify({ status: text ? 'complete' : 'silent',
      source, sourceSha256: await fileSha256(source), stem, version: 1 }))
    if (text) await writePlaceholder(join(project, 'transcript', 'raw', stem + '-v1.json'),
      JSON.stringify([{ text, start: 0, end: 3, words: [{ text, start: 0.1, end: 1.7 }] }]))
    receipts.push({ shot, receipt })
  }
  await writeFile(join(project, 'receipts.json'), JSON.stringify({ shots: receipts }))
  const prepared = await fixture.prepareReport(1, 'receipts.json')
  expect(prepared.source_sampling).toMatchObject({ technical: 6, speaker_map: false,
    signal_shots: [6], priority: 1, pending: 1, inspected: 0, selected: 0 })
  const preview = schema.object({ subtitle: schema.object({ path: schema.string() }) }).parse(prepared.render_preview)
  expect(prepared.written).toContain(preview.subtitle.path)
  expect(await readFile(preview.subtitle.path, 'utf8')).toContain('00:00:00,100 --> 00:00:01,700\n你好\n')
  expect(await readFile(join(project, 'editing', '01.srt'), 'utf8')).toBe(original)
  const report = await fixture.speech()
  expect(report.speech_coverage).toMatchObject({ evidence_complete: true, listening_verified: false, findings: [
    { kind: 'recognized_without_subtitle', word_ids: ['5:1'], start_seconds: 12.1, end_seconds: 13.7 },
    { kind: 'recognized_without_subtitle', word_ids: ['6:1'], start_seconds: 15.1, end_seconds: 16.7 },
    { kind: 'subtitle_without_recognition', cue_indexes: [2], start_seconds: 5.9, end_seconds: 6.2 },
    { kind: 'subtitle_without_recognition', cue_indexes: [3], start_seconds: 9.1, end_seconds: 10.7 },
    { kind: 'subtitle_without_recognition', cue_indexes: [4], start_seconds: 18.1, end_seconds: 18.8 },
  ] })
  expect(report.written).toEqual([])
  expect(report.source_sampling).toEqual(prepared.source_sampling)
  await vi.waitFor(() => { expect(fixture.decoded).toEqual(['shot_006.mp4']) })
  expect(await readFile(join(project, 'mock.srt'), 'utf8')).toBe(original)
})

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

it('drains a new speech risk ahead of waiting samples without duplicating the in-flight check', async () => {
  const fixture = await production(4, 100)
  expect(await fixture.prepare()).toMatchObject({ selected: 4, priority: 0, pending: 4 })
  await vi.waitFor(() => { expect(fixture.decoded).toEqual(['shot_001.mp4']) })
  const evidence = fixture.files.map((file, index) => index === 2
    ? { strategy: 'unmapped_speech', observation_source_sha256: hash(basename(file)),
      unmapped_speech: [{ start: 0.3, end: 0.7, text: '等等' }] }
    : { strategy: 'no_lines', source_sha256: hash(basename(file)) })
  const update = async () => (await fixture.subtitles([[], [], [], []], evidence)).source_sampling
  expect(await update()).toMatchObject({ selected: 3, signal_shots: [3], priority: 1, pending: 4, inspected: 0 })
  expect(fixture.decoded).toEqual(['shot_001.mp4'])
  fixture.release()
  await vi.waitFor(async () => {
    expect(await update()).toMatchObject({ pending: 0, sampled: 3, inspected: 4, unchecked: 0, findings: [] })
  })
  expect(fixture.decoded).toEqual([1, 3, 2, 4].flatMap(shot => Array<string>(3).fill(`shot_00${shot}.mp4`)))
})

async function quietSampling(fixture: Awaited<ReturnType<typeof production>>, files = fixture.files) {
  const evidence = files.map(file => ({ strategy: 'no_lines', source_sha256: hash(basename(file)) }))
  const report = await fixture.subtitles(files.map(() => []), evidence)
  return report.source_sampling
}

it('rejects both shorter and longer subtitle cuts without replacing the prepared pair', async () => {
  const fixture = await production(2, 0)
  const selected = join(fixture.project, 'shots.json')
  const manifest = join(fixture.project, 'editing', '01-sources.json')
  const first = await fixture.prepare()
  expect(first).toMatchObject({ technical: 2, pending: 0, unchecked: 2 })
  const original = await readFile(manifest)
  for (const count of [1, 3, 2]) {
    const files = fixture.files.concat(fixture.files).slice(0, count)
    await writeFile(selected, JSON.stringify({ shots: files.map((video, index) => ({
      shot: index + 1, package: index + 1, video,
    })) }))
    expect(await quietSampling(fixture, files)).toEqual(count === 2 ? first : undefined)
    expect(await readFile(manifest)).toEqual(original)
  }
  expect(fixture.decoded).toEqual([])
})

it('abandons a partial probe on disposal and retries it and the untouched queue on restart', async () => {
  const fixture = await production(2, 100)
  expect(await fixture.prepare()).toMatchObject({ pending: 2, inspected: 0 })
  await vi.waitFor(() => { expect(fixture.decoded).toEqual(['shot_001.mp4']) })
  await fixture.close()
  expect(fixture.decoded).toEqual(['shot_001.mp4'])
  const restarted = await production(2, 100, fixture.project)
  expect(await restarted.prepare()).toMatchObject({ pending: 2, unchecked: 2 })
  restarted.release()
  await vi.waitFor(async () => {
    expect(await quietSampling(restarted)).toMatchObject({ pending: 0, sampled: 2, inspected: 2, findings: [] })
  })
  expect(restarted.decoded).toEqual([1, 2].flatMap(shot => Array<string>(3).fill(`shot_00${shot}.mp4`)))
})

it.each(['', '[Parsed_showinfo] n: 0'])('never caches a failed second probe with stderr "%s"', async (stderr) => {
  const fixture = await production(2, 100)
  const run = fixture.channel.run.bind(fixture.channel)
  const failure = vi.spyOn(fixture.channel, 'run').mockImplementation(async (command, args) => {
    const outcome = await run(command, args)
    return isDecodeProbe({ command, args }) && fixture.decoded.length === 2 ? { ...outcome, code: 1, stderr } : outcome
  })
  try {
    expect(await fixture.prepare()).toMatchObject({ pending: 2 })
    fixture.release()
    await vi.waitFor(async () => {
      expect(await quietSampling(fixture)).toMatchObject({ pending: 0, inspected: 1, unchecked: 1, findings: [] })
    })
    expect(fixture.decoded).toEqual(['shot_001.mp4', 'shot_001.mp4', 'shot_002.mp4', 'shot_002.mp4', 'shot_002.mp4'])
  } finally {
    failure.mockRestore()
  }
  await fixture.close()
  const restarted = await production(2, 100, fixture.project)
  await restarted.prepare()
  restarted.release()
  await vi.waitFor(async () => {
    expect(await quietSampling(restarted)).toMatchObject({ pending: 0, inspected: 2, unchecked: 0, findings: [] })
  })
  expect(restarted.decoded).toEqual(Array<string>(3).fill('shot_001.mp4'))
})
