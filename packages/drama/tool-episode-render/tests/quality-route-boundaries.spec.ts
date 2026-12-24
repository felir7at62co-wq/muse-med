import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished, vi } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import { resolveSettings, runDramaRender } from '../src/index.ts'
import { episodeNumberOf, episodePaths, shotFileName } from '../src/paths.ts'
import { sourceChecks } from '../src/quality-route.ts'
import { reviewSpeechCoverage } from '../src/speech-coverage.ts'
import { appendClips } from '../src/timeline.ts'
import { cleanup, decodeHandler, isDecodeProbe, outputPath, probeHandler, srtDocument, stubChannel,
  tempProject, writePlaceholder, type ChannelCall, type StubHandler } from './harness.ts'

function inputName(call: ChannelCall) {
  return basename(call.args[call.args.indexOf('-i') + 1]!)
}

async function setup(count: number, options: { decode?: StubHandler; missingAudio?: number } = {}) {
  const project = await tempProject()
  const contexts: Context[] = []
  onTestFinished(async () => {
    try {
      for (const owner of contexts) await owner.fiber.dispose()
    } finally {
      await cleanup(project)
    }
  })
  const sources = Array.from({ length: count }, (_unused, index) => ({
    shot: index + 1, package: index + 1, video: join(project, 'take-' + String(index + 1) + '.mp4'),
  }))
  for (const source of sources) await writePlaceholder(source.video, basename(source.video))
  const shots = join(project, 'shots.json'), subtitleSrt = join(project, 'source.srt')
  const config = join(project, 'project_config.json')
  await writeFile(config, JSON.stringify({ jubian_script_id: 71, project_bible: {
    delivery: { visual_medium: 'animation_3d', width: 320, height: 180, fps: 25, require_source_review: true },
  } }))
  await writeFile(shots, JSON.stringify({ shots: sources }))
  await writeFile(subtitleSrt, srtDocument([{ start: '00:00:00,100', end: '00:00:01,700', text: '你好' }]))
  const media = stubChannel([
    probeHandler(Object.fromEntries(sources.map(source => [source.video, {
      durationSeconds: 3, video: {}, audio: source.shot === options.missingAudio ? false as const : {},
    }]))),
    call => call.args.includes('pcm_s16le') ? { after: () => writeFile(outputPath(call), 'mixed sound') } : undefined,
    call => isDecodeProbe(call) ? options.decode?.(call) : undefined,
    decodeHandler(),
  ])
  const settings = { ...resolveSettings({ ffmpegPath: 'ffmpeg', ffprobePath: 'ffprobe' }), channel: media.channel }
  const checks = (percent = 0) => {
    const owner = new Context()
    contexts.push(owner)
    return sourceChecks(owner, settings, percent)
  }
  const run = async (args: Parameters<typeof runDramaRender>[0]) => {
    const quality: NonNullable<Parameters<typeof runDramaRender>[9]> = {}
    const report = await runDramaRender(args, settings, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, quality)
    return { report, quality }
  }
  const prepare = async (episode = 1) => {
    const { report, quality } = await run({ method: 'prepare', project, episode, shots, subtitleSrt })
    if (!report.ok || !quality.episode) throw Error('Missing prepared episode')
    return { report, prepared: quality.episode }
  }
  const decoded = () => media.calls.filter(isDecodeProbe).map(inputName)
  return { project, config, sources, shots, subtitleSrt, checks, prepare, run, decoded, paths: episodePaths(project, '01') }
}

it('accepts a strict report only for its own take and leaves the earlier batch intact on malformed shot numbers', async () => {
  const fixture = await setup(2)
  const check = fixture.checks()
  const first = await fixture.prepare()
  expect(first.report.clips[0]?.source_sha256).toBe(await fileSha256(fixture.sources[0]!.video))
  const initial = await check(first.report, first.prepared)
  expect(initial).toMatchObject({ technical: 2, speaker_map: false, priority: 0, pending: 0, unchecked: 2 })
  expect(await check(first.report)).toEqual(initial)
  await writeFile(fixture.sources[0]!.video, 'replacement picture with the same duration')
  const replacement = await fixture.prepare()
  expect(replacement.report.clips[0]?.source_sha256).not.toBe(first.report.clips[0]?.source_sha256)
  expect(await check(replacement.report, replacement.prepared)).toEqual(initial)
  expect(await check(first.report)).toBeUndefined()
  const before = await readFile(fixture.paths.sources)
  for (const shot of [1, 3]) {
    await writeFile(fixture.shots, JSON.stringify({ shots: [fixture.sources[0], { ...fixture.sources[1], shot }] }))
    await expect(fixture.prepare()).rejects.toThrow('镜头号必须是 1..2 连续无重复')
    expect(await readFile(fixture.paths.sources)).toEqual(before)
    expect(await check(replacement.report)).toEqual(initial)
  }
  expect(fixture.decoded()).toEqual([])
})

it('rejects an injected cross-version pairing at sourceChecks without queuing a partial batch or reusing stale findings', async () => {
  let damagedShot = 1
  const fixture = await setup(2, { decode: call => inputName(call) === shotFileName(damagedShot) ? decodeHandler(0)(call) : undefined })
  const check = fixture.checks(100)
  const receipts = async () => {
    const records = []
    for (const name of (await readdir(fixture.paths.cacheDir)).sort()) {
      if (name.startsWith('source-check-') && name.endsWith('.json')) {
        records.push({ name, bytes: await readFile(join(fixture.paths.cacheDir, name), 'utf8') })
      }
    }
    return records
  }
  const single = fixture.sources.slice(1).map(({ video }) => ({ shot: 1, package: 1, video }))
  await writeFile(fixture.shots, JSON.stringify({ shots: single }))
  const previous = await fixture.prepare()
  expect(await check(previous.report, previous.prepared)).toMatchObject({ technical: 1, pending: 1, inspected: 0 })
  await vi.waitFor(async () => {
    expect(await check(previous.report)).toMatchObject({ pending: 0, sampled: 1, inspected: 1, unchecked: 0, findings: [1] })
  })
  const priorReceipts = await receipts()
  expect(priorReceipts).toHaveLength(1)
  const priorProbes = Array<string>(3).fill(shotFileName(1))
  expect(fixture.decoded()).toEqual(priorProbes)

  damagedShot = 2
  await writeFile(fixture.shots, JSON.stringify({ shots: fixture.sources }))
  const current = await fixture.prepare()
  expect(current.report.episode).toBe(previous.report.episode)
  expect(current.prepared.shots).toHaveLength(2)
  const oldDigest = previous.prepared.selectedSources[0]?.sha256
  expect(current.prepared.selectedSources[0]?.sha256).not.toBe(oldDigest)
  expect(current.prepared.selectedSources[1]?.sha256).toBe(oldDigest)
  const manifest = await readFile(fixture.paths.sources)
  const rejected = check(current.report, { ...current.prepared, shots: previous.prepared.shots })
  await expect(rejected).rejects.toBeInstanceOf(TypeError)
  await expect(rejected).rejects.toMatchObject({ message: 'Missing source check entry at index 1' })
  expect(await check(current.report)).toBeUndefined()
  expect(await check(previous.report)).toBeUndefined()
  expect(fixture.decoded()).toEqual(priorProbes)
  expect(await receipts()).toEqual(priorReceipts)
  expect(await readFile(fixture.paths.sources)).toEqual(manifest)

  expect(await check(current.report, current.prepared)).toMatchObject({
    technical: 2, selected: 2, pending: 2, inspected: 0, sampled: 0, unchecked: 2, findings: [],
  })
  await vi.waitFor(async () => {
    expect(await check(current.report)).toMatchObject({
      technical: 2, selected: 2, priority: 0, pending: 0, sampled: 2, inspected: 2, unchecked: 0, findings: [2],
    })
  })
  expect(await check(previous.report)).toBeUndefined()
  expect(fixture.decoded()).toEqual([...priorProbes, ...priorProbes, ...Array<string>(3).fill(shotFileName(2))])
  const committed = await receipts()
  expect(committed).toHaveLength(3)
  expect(committed).toEqual(expect.arrayContaining(priorReceipts))
  expect(await readFile(fixture.paths.sources)).toEqual(manifest)
})

it('blocks EP02-P4 without a sound track before preparation and accepts an explicitly selected original', async () => {
  const fixture = await setup(4, { missingAudio: 4 })
  const paths = episodePaths(fixture.project, '02')
  const check = fixture.checks()
  await expect(fixture.prepare(2)).rejects.toMatchObject({ code: 'RENDER_SOURCE_AUDIO_MISSING',
    message: '镜头 4 的成片没有音轨：' + fixture.sources[3]!.video
      + '（镜内 0–3 秒）。先核对该镜原片和对白计划；有同版原声时在清单里指定 audio。',
  })
  for (const path of [paths.sources, paths.timeline, paths.masterAudio, paths.subtitle, paths.cacheDir]) {
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' })
  }
  const audio = join(fixture.project, 'original-04.wav')
  await writeFile(audio, 'original room tone')
  await writeFile(fixture.shots, JSON.stringify({ shots: fixture.sources.map(source =>
    source.shot === 4 ? { ...source, audio } : source) }))
  const { report, prepared } = await fixture.prepare(2)
  expect(prepared.selectedSources[3]).toMatchObject({ shot: 4, video: fixture.sources[3]!.video, audio })
  expect(await check(report, prepared)).toMatchObject({ technical: 4, signal_shots: [], pending: 0, unchecked: 4 })
  expect(fixture.decoded()).toEqual([])
})

it('rejects over-limit sampling metadata before replacing the matching batch', async () => {
  const fixture = await setup(1)
  const check = fixture.checks()
  const { report, prepared } = await fixture.prepare()
  const config = await readFile(fixture.config, 'utf8')
  const exact = config + ' '.repeat(4 * 1024 * 1024 - Buffer.byteLength(config))
  await writeFile(fixture.config, exact)
  const original = await check(report, prepared)
  expect(original).toMatchObject({ technical: 1, pending: 0 })
  await writeFile(fixture.config, exact + '\n')
  await expect(check(report, prepared)).rejects.toThrow('Invalid source size')
  await writeFile(fixture.config, config)
  expect(await check(report)).toEqual(original)
  expect(fixture.decoded()).toEqual([])
})

it('does not transfer a word to the adjacent shot after recutting, relinking, or replacing the audio', async () => {
  const fixture = await setup(2)
  const { project, sources, subtitleSrt } = fixture
  const check = fixture.checks()
  const { report, prepared } = await fixture.prepare()
  const current = sources[1]!.video
  const alternate = join(project, 'alternate.mp4')
  await writeFile(alternate, await readFile(current))
  const transcriptsPath = join(project, 'transcripts.json')
  const compare = async (second: string, firstDuration: number) => {
    const audio = new Map([[1, sources[0]!.video], [2, second]])
    const receipts = []
    for (const [shot, source] of audio) {
      const text = shot === 1 ? '你好' : '再见'
      const stem = 'dialogue-' + String(shot)
      const receipt = join(project, 'transcript', 'jobs', stem + '-v1.json')
      await writePlaceholder(receipt, JSON.stringify({ status: 'complete', source,
        sourceSha256: await fileSha256(source), stem, version: 1 }))
      await writePlaceholder(join(project, 'transcript', 'raw', stem + '-v1.json'), JSON.stringify([{
        text, start: 0, end: 2, words: [{ text, start: 0.1, end: shot === 1 ? 1.7 : 0.7 }],
      }]))
      receipts.push({ shot, receipt })
    }
    await writeFile(transcriptsPath, JSON.stringify({ shots: receipts }))
    return reviewSpeechCoverage({ project, timeline: appendClips([firstDuration, 3_000_000]), sources: audio,
      subtitleSrt, transcriptsPath })
  }
  const stale = await compare(current, 2_000_000)
  expect(stale.findings).toMatchObject([{ word_ids: ['2:1'], start_seconds: 2.1, end_seconds: 2.7 }])
  expect(await check(report, prepared, stale)).toMatchObject({ priority: 0, signal_shots: [], pending: 0 })
  const relinked = await compare(alternate, 3_000_000)
  expect(relinked.sources[1]?.sha256).toBe(report.clips[1]?.source_sha256)
  expect(await check(report, undefined, relinked)).toMatchObject({ priority: 0, signal_shots: [] })
  const matching = await compare(current, 3_000_000)
  await writeFile(current, 'new take')
  const changed = await compare(current, 3_000_000)
  expect(changed.sources[1]?.sha256).not.toBe(report.clips[1]?.source_sha256)
  expect(await check(report, undefined, changed)).toMatchObject({ priority: 0, signal_shots: [] })
  expect(fixture.decoded()).toEqual([])
  await writeFile(current, await readFile(alternate))
  expect(matching.findings).toMatchObject([{ word_ids: ['2:1'], start_seconds: 3.1, end_seconds: 3.7 }])
  expect(await check(report, undefined, matching)).toMatchObject({ priority: 1, signal_shots: [2], pending: 1 })
  await vi.waitFor(async () => { expect(await check(report)).toMatchObject({ pending: 0, inspected: 1 }) })
  expect(fixture.decoded()).toEqual(Array(3).fill(shotFileName(2)))
})

it('does not cache in-flight or queued replacements or classify a decoder failure as frame loss', async () => {
  const release = Promise.withResolvers<undefined>()
  const fixture = await setup(4, { decode: (call) => {
    if (inputName(call) === shotFileName(1)) return { ...decodeHandler()(call), after: () => release.promise }
    if (inputName(call) === shotFileName(3)) return decodeHandler(0, 1)(call)
    return undefined
  } })
  const check = fixture.checks(100)
  const { report, prepared } = await fixture.prepare()
  try {
    expect(await check(report, prepared)).toMatchObject({ pending: 4, selected: 4 })
    await vi.waitFor(() => { expect(fixture.decoded()).toEqual([shotFileName(1)]) })
    for (const shot of [1, 2]) await writeFile(join(fixture.paths.videoDir, shotFileName(shot)), 'replacement')
  } finally {
    release.resolve(undefined)
  }
  await vi.waitFor(async () => {
    expect(await check(report)).toMatchObject({ pending: 0, sampled: 1, inspected: 1, unchecked: 3, findings: [] })
  })
  expect(fixture.decoded()).toEqual([1, 1, 1, 3, 4, 4, 4].map(shotFileName))
  const cache = await readdir(fixture.paths.cacheDir)
  expect(cache.filter(name => name.endsWith('.json'))).toHaveLength(1)
  const restored = await fixture.prepare()
  const retry = fixture.checks(100)
  await retry(restored.report, restored.prepared)
  await vi.waitFor(async () => {
    expect(await retry(restored.report)).toMatchObject({ pending: 0, sampled: 3, unchecked: 1, findings: [] })
  })
  expect(fixture.decoded().slice(7)).toEqual([1, 1, 1, 2, 2, 2, 3].map(shotFileName))
})

it('evicts only the oldest of 65 batches and applies retained observations only to the approved alternate audio', async () => {
  const fixture = await setup(1)
  const { project, shots } = fixture
  const check = fixture.checks()
  const source = fixture.sources[0]!
  const audio = join(project, 'original.wav')
  const lines = join(project, 'lines.json'), alignment = join(project, 'alignment.json')
  await writeFile(audio, 'original dialogue')
  await writeFile(shots, JSON.stringify({ shots: [{ ...source, audio }] }))
  await writeFile(lines, JSON.stringify({ shots: [{ shot: 1, lines: [] }] }))
  await writeFile(alignment, JSON.stringify({ shots: [{ shot: 1, strategy: 'unmapped_speech', cues: [],
    observation_source_sha256: await fileSha256(audio), unmapped_speech: [{ start: 0.1, end: 0.4, text: '喂' }] }] }))
  const unbound = { priority: 0, signal_shots: [], pending: 0, technical: 1 }
  const collect = async (episode: number) => {
    const subtitles = await fixture.run({ method: 'subtitles', project, episode, shots, lines, alignment,
      subtitleSrt: join(project, 'candidate.srt') })
    expect(subtitles.report.speech_observations).toMatchObject([{ shot: 1, kind: 'unplanned_words' }])
    expect(await check(subtitles.report, undefined, undefined, subtitles.quality.subtitles)).toBeUndefined()
    const batch = await fixture.prepare(episode)
    expect(await check(batch.report, batch.prepared)).toMatchObject(unbound)
    return batch
  }
  const first = await collect(1), second = await collect(2)
  for (let episode = 3; episode <= 64; episode++) await collect(episode)
  expect(await check(first.report, first.prepared)).toMatchObject(unbound)
  expect(await check(second.report)).toMatchObject(unbound)
  const latest = await collect(65)
  expect(await check(first.report)).toBeUndefined()
  expect(await check(second.report)).toMatchObject(unbound)
  expect(await check(latest.report)).toMatchObject(unbound)
  const approve = async (number: number) => {
    const episode = episodeNumberOf(number)
    const manifest = join(project, 'episode_packages', episode, 'package.json')
    await writePlaceholder(manifest, JSON.stringify({ episode, video_tasks: [{ shots: [1] }] }))
    await writePlaceholder(join(project, 'reviews', 'ep' + episode + '-p01.json'), JSON.stringify({
      episode, package: 1, status: 'approved', subtitle_cleanup: 'clean', package_sha256: await fileSha256(manifest),
      video_path: source.video, video_sha256: await fileSha256(source.video), audio_path: audio, audio_sha256: await fileSha256(audio),
    }))
    return fixture.prepare(number)
  }
  const expired = await approve(1)
  expect(await check(expired.report, expired.prepared)).toMatchObject(unbound)
  expect(fixture.decoded()).toEqual([])
  const retained = await approve(2)
  expect(await check(retained.report, retained.prepared)).toMatchObject({ priority: 1, signal_shots: [1], pending: 1 })
  await vi.waitFor(async () => { expect(await check(retained.report)).toMatchObject({ inspected: 1, pending: 0 }) })
  await writeFile(audio, 'different recording')
  const replacement = await approve(2)
  expect(await check(replacement.report, replacement.prepared)).toMatchObject(unbound)
  expect(fixture.decoded()).toEqual(Array(3).fill(shotFileName(1)))
})

it.each(['wrong key', 'partial probe'] as const)('reuses a cached frame loss but rechecks a %s', async (fault) => {
  const fixture = await setup(2, { decode: call => inputName(call) === shotFileName(1) ? decodeHandler(0)(call) : undefined })
  const { report, prepared } = await fixture.prepare()
  const settle = async () => {
    const check = fixture.checks(100)
    await check(report, prepared)
    await vi.waitFor(async () => {
      expect(await check(report)).toMatchObject({ pending: 0, sampled: 2, inspected: 2, findings: [1] })
    })
  }
  await settle()
  const files = (await readdir(fixture.paths.cacheDir)).filter(name => name.endsWith('.json'))
  expect(files).toHaveLength(2)
  const records = await Promise.all(files.map(async (name) => {
    const path = join(fixture.paths.cacheDir, name)
    const bytes = await readFile(path, 'utf8')
    return { path, bytes, data: JSON.parse(bytes) as { key: string; frames: number[] } }
  }))
  const lost = records.find(record => record.data.frames.includes(0))!
  const good = records.find(record => !record.data.frames.includes(0))!
  expect(lost.data.frames).toEqual([0, 0, 0])
  expect(good.data.frames).toEqual([1, 1, 1])
  await writeFile(good.path, JSON.stringify(fault === 'wrong key' ? lost.data : { ...good.data, frames: [1, 1] }))
  await settle()
  expect(fixture.decoded()).toEqual([1, 1, 1, 2, 2, 2, 2, 2, 2].map(shotFileName))
  for (const record of records) expect(await readFile(record.path, 'utf8')).toBe(record.bytes)
})
