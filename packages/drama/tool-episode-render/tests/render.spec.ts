/** `render`: the encode pipeline, its cache, its log, and the delivery verdict it returns. */

import { copyFile, cp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { pcmWavDuration } from '@deepseek-ai/dsh-util-values'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runDramaRender } from '../src/index.ts'
import { captureEpisodeSourceReview } from '../src/episode-source-capture.ts'
import { readSourceRecord, sourceRecordPathFor, writeSourceRecord } from '../src/source-record.ts'
import { fileSha256 } from '../src/cache.ts'
import { createMediaToolkit } from '../src/ffmpeg.ts'
import { episodePaths, shotFileName } from '../src/paths.ts'
import { endingTailSource, renderEpisode, type RenderInput } from '../src/render.ts'
import { subtitleClockPath, writeSubtitleClock } from '../src/subtitle-clock.ts'
import { verifySelectedSourceReviews } from '../src/approved-sources.ts'
import { sourceQaFixture } from './source-qa-fixture.ts'
import { createSourceQaStagedAccess, type SourceQaVerifier } from '../src/source-qa.ts'
import type { RenderSettings } from '../src/types.ts'
import {
  cleanup,
  decodeHandler,
  framemd5Line,
  probeHandler,
  probeJson,
  renderedPictureProbe,
  shippedEndingAsset,
  sizeOf,
  srtDocument,
  stubChannel,
  tempProject,
  timelineJson,
  writePlaceholder,
  type ProbeSpec,
  type StubHandler,
} from './harness.ts'

const temporary: string[] = []
const publication = vi.hoisted(() => ({ target: '', rollbackTarget: '', rollback: '', cleanupFailure: false,
  replaceRead: '', reads: 0, removeClockAfter: '', removeClock: '' }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
    await actual.writeFile(...args)
    if (typeof args[0] === 'string' && publication.removeClock && basename(args[0]) === publication.removeClockAfter) {
      await actual.unlink(publication.removeClock)
    }
  }, link: async (...args: Parameters<typeof actual.link>) => {
    if (String(args[1]) === publication.target) {
      if (publication.rollbackTarget) {
        await actual.unlink(publication.rollbackTarget)
        if (publication.rollback === 'replacement') await actual.writeFile(publication.rollbackTarget, 'another publisher owns this output')
      }
      await actual.writeFile(args[1], 'concurrent publication', { flag: 'wx' })
      throw Object.assign(new Error('publication already exists'), { code: 'EEXIST' })
    }
    await actual.link(...args)
  }, rm: async (...args: Parameters<typeof actual.rm>) => {
    if (publication.cleanupFailure && String(args[0]).endsWith('concat.txt')) {
      throw Object.assign(new Error('Cache cleanup denied'), { code: 'EACCES' })
    }
    await actual.rm(...args)
  } }
})
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
    if (String(args[0]) === publication.replaceRead && ++publication.reads === 1) {
      actual.writeFileSync(publication.replaceRead, 'review replaced after validation')
    }
    return actual.createReadStream(...args)
  } }
})

afterEach(async () => {
  publication.target = ''
  publication.rollbackTarget = ''
  publication.rollback = ''
  publication.cleanupFailure = false
  publication.replaceRead = ''
  publication.reads = 0
  publication.removeClockAfter = ''
  publication.removeClock = ''
  await Promise.all(temporary.splice(0).map(async (dir) => { await cleanup(dir) }))
})

/** The deployment-varying settings every render test runs with. */
const settings: RenderSettings = {
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe',
  masterVolume: 1.45,
  bgmVolume: 0.24,
  preferNvenc: true,
  fontsDir: 'C:/Windows/Fonts',
  subtitleFontFamily: 'SimHei',
  watermarkFontFamily: 'Microsoft YaHei',
}

/** A prepared project: two shots, a master, a timeline, and a subtitle. */
interface Prepared {
  readonly project: string
  readonly paths: ReturnType<typeof episodePaths>
  readonly timeline: string
  readonly subtitle: string
  readonly bgm: string
  readonly endingAudio: string
  readonly endingEffect: string
  readonly output: string
}

/** Lay out everything a render reads, exactly as `prepare` would have. */
async function preparedProject(): Promise<Prepared> {
  const project = await tempProject()
  temporary.push(project)
  await writePlaceholder(join(project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'photorealistic' } }))
  const paths = episodePaths(project, '02')
  await writePlaceholder(join(paths.videoDir, 'shot_001.mp4'), 'shot one')
  await writePlaceholder(join(paths.videoDir, 'shot_002.mp4'), 'shot two')
  await writePlaceholder(paths.masterAudio, 'master')
  const timeline = join(project, 'editing', '02-timeline.json')
  await writePlaceholder(timeline, timelineJson([
    { shot: 1, startUs: 0, durationUs: 5_050_000 },
    { shot: 2, startUs: 5_050_000, durationUs: 109_683_332 },
  ], 114.733332))
  const subtitle = join(project, 'editing', '02.srt')
  await writePlaceholder(subtitle, srtDocument([{ start: '00:00:01,680', end: '00:00:03,580', text: '台词' }]))
  const bgm = join(project, 'audio', 'bgm.mp3')
  await writePlaceholder(bgm, 'bgm')
  // `render` accepts the ending sound and effect only as the shipped bytes, so the
  // fixture copies the shipped assets in: the checks read real bytes, and a stub
  // that writes over an output path can never touch the repository's own assets.
  const endingAudio = join(project, 'audio', 'ending_audio.mp3')
  const endingEffect = join(project, 'assets', 'ending_effect.mp4')
  await mkdir(join(project, 'assets'), { recursive: true })
  await copyFile(shippedEndingAsset('ending_audio.mp3'), endingAudio)
  await copyFile(shippedEndingAsset('ending_effect.mp4'), endingEffect)
  return { project, paths, timeline, subtitle, bgm, endingAudio, endingEffect, output: join(project, 'export', 'ep02.mp4') }
}

/** Filesystem acceptance cases replace only the independent Host authority, whose real Session owner has separate tests. */
async function reviewedProject(dialoguePatch = false) {
  const prepared = await preparedProject()
  const scriptId = 601, episodeId = 41001
  await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
    ...(dialoguePatch ? { jubian_script_id: scriptId } : {}),
    project_bible: { visual_medium: 'photorealistic', delivery: { require_source_review: true,
      ...(dialoguePatch ? { subtitle: { require_speech_coverage: true } } : {}) } },
  }))
  const packagePath = join(prepared.project, 'episode_packages', '02', 'package.json')
  await writePlaceholder(packagePath, JSON.stringify({ episode: '02', ...(dialoguePatch ? { script_id: scriptId, episode_id: episodeId } : {}),
    video_tasks: [1, 2].map(index => ({ shots: [index], ...(dialoguePatch ? { index, storyboard_id: 100 + index } : {}) })) }))
  const rows: { shot: number; package: number; video: string; audio: string }[] = []
  const artifacts: string[] = []
  for (const shot of [1, 2]) {
    const isPatched = dialoguePatch && shot === 1
    const video = isPatched ? join(prepared.project, 'editing', 'dialogue-patch-02-ABC123', 'clip.mov')
      : join(prepared.project, 'selected', `source-${shot}.mp4`)
    await mkdir(dirname(video), { recursive: true })
    await copyFile(join(prepared.paths.videoDir, shotFileName(shot)), video)
    const sha = await fileSha256(video), frame = join(prepared.project, `review-frame-${shot}.png`)
    const download = join(prepared.project, `download-${shot}.json`)
    await writePlaceholder(frame, 'recorded frame fixture')
    if (!isPatched) await writePlaceholder(download, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
      path: video, sha256: `sha256:${sha}`, source_sha256: 'a'.repeat(64) }))
    const qa = await sourceQaFixture(prepared.project, video, `shot-${shot}`)
    artifacts.push(qa.declaration.ocr.path, qa.declaration.inspection.path)
    await writePlaceholder(join(prepared.project, 'reviews', `ep02-p${String(shot).padStart(2, '0')}.json`), JSON.stringify({
      episode: '02', package: shot, status: 'approved', subtitle_cleanup: 'not_required',
      package_sha256: await fileSha256(packagePath), video_path: video, video_sha256: sha,
      audio_path: video, audio_sha256: sha, review_frames: [frame],
      ...(isPatched ? { storyboard_id: 100 + shot, local_dialogue_patch: await dialoguePatchOrigins(prepared.project) }
        : { original_download_receipt_path: download }),
      source_qa: { version: 1, selected: qa.declaration },
      content_review: { identity: 'pass', wardrobe: 'pass', scene: 'pass', prop: 'pass', action_and_dialogue: 'pass',
        visible_artifacts: 'pass', continuity: 'pass', voice_and_speaker: 'pass', av_sync: 'pass',
        embedded_subtitles: 'absent', sensitive_content: 'pass' },
    }))
    rows.push({ shot, package: shot, video, audio: video })
  }
  const verifier = vi.fn<SourceQaVerifier>(async (binding) => {
    expect(await fileSha256(binding.mediaPath)).toBe(binding.mediaSha256)
    expect(await fileSha256(binding.ocrPath)).toBe(binding.ocrSha256)
    expect(await fileSha256(binding.inspectionPath)).toBe(binding.inspectionSha256)
  })
  const reviews = await verifySelectedSourceReviews(prepared.paths, rows, true, true, verifier)
  const clips = [{ shot: 1, start_us: 0, duration_us: 5_050_000 },
    { shot: 2, start_us: 5_050_000, duration_us: 109_683_332 }]
  const manifest = { ...(dialoguePatch ? { master_audio_sha256: await fileSha256(prepared.paths.masterAudio), timeline_clips: clips } : {}),
    shots: rows.map((row) => {
      const approved = reviews.find(review => review.shot === row.shot)
      if (approved === undefined) throw Error('Fixture source review did not complete')
      return { ...row, sha256: approved.videoSha256, review_sha256: approved.reviewSha256, audio_sha256: approved.audioSha256 }
    }) }
  await writePlaceholder(prepared.paths.sources, JSON.stringify(manifest))
  if (dialoguePatch) await writeSubtitleClock(prepared.subtitle, await readFile(prepared.subtitle, 'utf8'), '02', clips.map((clip, index) => {
    const source = rows[index]
    if (source === undefined) throw Error('Missing local dialogue patch source')
    const path = join(prepared.paths.videoDir, shotFileName(clip.shot))
    return { source, video: path, audio: path, durationUs: clip.duration_us }
  }))
  verifier.mockClear()
  return { ...prepared, verifier, manifest, artifacts }
}

async function dialoguePatchOrigins(project: string) {
  const original = async (label: string, id: number) => {
    const path = join(project, `original-${label}.mp4`), receipt = join(project, `original-${label}.json`)
    await writePlaceholder(path, `original download ${label}`)
    const sha = await fileSha256(path)
    await writePlaceholder(receipt, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
      path, sha256: `sha256:${sha}`, source_sha256: sha }))
    return { task_id: id, subtask_id: id + 1, first_result_id: id + 2, source_path: path, source_sha256: sha,
      download_receipt_path: receipt }
  }
  return { target: await original('target', 1000), donor: await original('donor', 2000),
    recheck_evidence_id: '5496c6b5-a416-4932-acc7-7d2baa03a932' }
}

/**
 * Build the channel a full render talks to.
 * @param prepared - The project the render reads and writes.
 * @param options - Whether the GPU probe succeeds, and the delivered file's measured facts.
 * @returns The stub channel and its recorded calls.
 */
function renderChannel(prepared: Prepared, options: {
  gpu?: boolean
  durationSeconds?: number
  bitRateBps?: number
  seekWrites?: boolean
  imageHashes?: readonly string[]
  videoHashes?: readonly string[]
  deliveredHasStreams?: boolean
  resume?: boolean
  sourceProbe?: ProbeSpec
  layout?: boolean
  pictureFrameAdjustment?: number
} = {}): ReturnType<typeof stubChannel> {
  const queued = [...(options.imageHashes ?? ['tail'])]
  const deliveredProbe = {
    durationSeconds: options.durationSeconds ?? 116.733332,
    sizeBytes: 400_000_000,
    bitRateBps: options.bitRateBps ?? 27_000_000,
    video: options.deliveredHasStreams === false ? undefined : {},
    audio: options.deliveredHasStreams === false ? false as const : {},
  }
  const handlers: StubHandler[] = [
    renderedPictureProbe(options.pictureFrameAdjustment),
    ...(options.layout === true ? [(call => call.args.some(argument => argument.includes('bbox=min_val=1')) ? {
      stderr: 'fontselect: (SimHei, 400, 0) -> SimHei, 0, SimHei\n[Parsed_bbox] x1:1000 x2:1199 y1:1200 y2:1239 w:200 h:40',
      after: async () => { for (const path of call.args.filter(argument => argument.endsWith('.png'))) await writePlaceholder(path, 'glyph probe image') },
    } : undefined) satisfies StubHandler] : []),
    ...(options.resume === true ? [
      ((call) => {
        const path = call.args.at(-1) ?? ''
        if (basename(path) !== 'output.mp4' && !basename(path).includes('.resume-')) return undefined
        return probeHandler({ [path]: deliveredProbe })(call)
      }) satisfies StubHandler,
      (call => call.args.includes('blackdetect=d=0.1:pix_th=0.1')
        || call.args.includes('silencedetect=noise=-50dB:d=1') ? {} : undefined) satisfies StubHandler,
      decodeHandler(),
    ] : []),
    probeHandler({
      [join(prepared.paths.videoDir, 'shot_001.mp4')]: options.sourceProbe ?? { video: {} },
      [join(prepared.paths.videoDir, 'shot_002.mp4')]: { video: {} },
      [prepared.output]: deliveredProbe,
      [prepared.endingEffect]: { durationSeconds: 1.02 },
    }),
    call => (call.args.includes('lavfi') ? { code: options.gpu === false ? 1 : 0, stderr: 'Cannot load nvcuda.dll' } : undefined),
    (call) => {
      if (!call.args.includes('-sseof')) return undefined
      if (options.seekWrites === false) return {}
      return { after: async () => { await writePlaceholder(call.args[call.args.length - 1] ?? '', 'png') } }
    },
    (call) => {
      if (!call.args.includes('framemd5')) return undefined
      const input = call.args[call.args.indexOf('-i') + 1] ?? ''
      if (input.endsWith('.png')) {
        const hash = queued.shift() ?? 'tail'
        return { stdout: `${framemd5Line(0, hash)}\n` }
      }
      return { stdout: `${(options.videoHashes ?? ['a', 'tail']).map((hash, index) => framemd5Line(index, hash)).join('\n')}\n` }
    },
    call => (call.command === 'ffmpeg'
      ? { after: async () => {
        if (call.args.includes('[musicstem]')) {
          const output = call.args.find(arg => basename(arg) === 'output.mp4')
          if (output === undefined) throw new Error('music-stem mux requires its staged video output')
          await writePlaceholder(output, 'muxed media')
        }
        await writePlaceholder(call.args[call.args.length - 1] ?? '', 'media')
      } }
      : undefined),
  ]
  return stubChannel(handlers)
}

type ClockScenario = 'verified' | 'unavailable source frame' | 'short ending' | 'missing burned video' | 'short burn' | 'output changed'

function deliveryClockChannel(prepared: Prepared, scenario: ClockScenario) {
  const base = renderChannel(prepared, { resume: true, durationSeconds: 4 })
  const clocks: { path: string; frames: number }[] = []
  const sources = [1, 2].map(shot => join(prepared.paths.videoDir, shotFileName(shot)))
  const channel = { run: async (command: string, args: readonly string[]) => {
    const path = args.at(-1) ?? ''
    const name = basename(path)
    if (command !== 'ffprobe') return await base.channel.run(command, args)
    if (args.includes('-show_frames')) {
      let count = name === 'ending.mp4' ? 120 : name.startsWith('shot_') ? 60 : 240
      if (name === 'ending.mp4' && scenario === 'short ending') count -= 1
      const frames = Array.from({ length: count }, (_, pts) => ({ pts }))
      clocks.push({ path, frames: count })
      if (name === 'output.mp4' && scenario === 'output changed') await writeFile(path, 'changed during output verification')
      return { code: 0, stderr: '', stdout: JSON.stringify({ frames, streams: [{ time_base: '1/60',
        avg_frame_rate: '60/1', r_frame_rate: '60/1', duration_ts: count, nb_frames: String(count) }] }) }
    }
    if (sources.includes(path)) {
      const frames = scenario === 'unavailable source frame' ? 60 : 72
      return { code: 0, stderr: '', stdout: probeJson({ durationSeconds: frames / 60, video: { fps: 60, startSeconds: 0,
        frameCount: frames, durationSeconds: frames / 60 } }) }
    }
    if (name === 'subtitled.mp4') {
      const frames = scenario === 'short burn' ? 239 : scenario === 'unavailable source frame' ? 241 : 240
      const durationSeconds = Number((frames / 60).toFixed(6))
      return { code: 0, stderr: '', stdout: probeJson({ durationSeconds,
        video: scenario === 'missing burned video' ? undefined : { fps: 60, startSeconds: 0, frameCount: frames,
          durationSeconds }, audio: false }) }
    }
    return await base.channel.run(command, args)
  } }
  return { ...base, channel, clocks }
}

/** Build the toolkit a render uses over a stub channel. */
function toolkit(channel: ReturnType<typeof stubChannel>) {
  return createMediaToolkit({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: channel.channel })
}

/** Run one full render, with any input the case substitutes. */
async function render(
  prepared: Omit<Prepared, 'bgm'> & { readonly bgm?: string },
  channel: ReturnType<typeof stubChannel>,
  force = false,
  bgmPlan?: string,
  overrides: Partial<RenderInput> = {},
) {
  return await renderEpisode({
    toolkit: toolkit(channel),
    settings,
    project: prepared.project,
    episode: '02',
    timelinePath: prepared.timeline,
    subtitleSrt: prepared.subtitle,
    lastShot: 2,
    ...(prepared.bgm === undefined ? {} : { bgm: prepared.bgm }),
    ...(bgmPlan === undefined ? {} : { bgmPlan }),
    endingAudio: prepared.endingAudio,
    endingEffect: prepared.endingEffect,
    output: prepared.output,
    force,
    ...overrides,
  })
}

async function musicProject(mode: 'music' | 'none', mismatched = false) {
  const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
  const plan = join(prepared.project, 'plan.json'), generation = join(prepared.project, 'generation.json')
  const profile = join(prepared.project, 'mix.json')
  const segment = { track: 'theme', source: 'music.wav', start_seconds: 0, end_seconds: 114.733332,
    source_start_seconds: 0, track_id: 'sha256:' + '1'.repeat(64), source_sha256: '1'.repeat(64) }
  await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
    project_bible: { delivery: { audio: { require_music_decision: true } } },
  }))
  const decision = { episode: '02', body_duration_seconds: 114.733332, music_decision: mode,
    decision_reason: 'scene', segments: mode === 'music' ? [segment] : [] }
  await writePlaceholder(plan, JSON.stringify({ episodes: [decision] }))
  if (mode === 'music') {
    const sha256 = mismatched ? '0'.repeat(64) : await fileSha256(prepared.bgm)
    await writePlaceholder(generation, JSON.stringify({ method: 'compose', episode: '02', plan, timeline: prepared.timeline,
      body_duration_seconds: 114.733332, media: { sha256 }, segments: [segment] }))
  } else {
    await writePlaceholder(profile, JSON.stringify({ schema_version: 1, mode: 'no_bgm', analysis_window_ms: 100, music_gain: 0.3 }))
  }
  return { prepared, channel, plan, generation, profile, decision }
}

describe('endingTailSource', () => {
  it('uses the prepared shot until the output has a measured body clock', () => {
    expect(endingTailSource('prepared/shot.mp4', ['cache/first.mp4', 'cache/last.mp4'], false)).toBe('prepared/shot.mp4')
    expect(endingTailSource('prepared/shot.mp4', ['cache/first.mp4', 'cache/last.mp4'], true)).toBe('cache/last.mp4')
  })

  it('refuses to freeze a different source when a measured body has no encoded tail', () => {
    expect(() => endingTailSource('prepared/shot.mp4', [], true)).toThrow(
      expect.objectContaining({ code: 'RENDER_FRAME_CLOCK' }),
    )
  })
})

describe('subtitle burn receipts', () => {
  async function verifyDisplay(prepared: Prepared, subtitleSrt = prepared.subtitle) {
    const channel = renderChannel(prepared, { resume: true })
    const report = await runDramaRender({ method: 'verify', project: prepared.project, episode: 2,
      output: prepared.output, timeline: prepared.timeline, subtitleSrt }, { ...settings, channel: channel.channel })
    expect(report.not_checked).toContain('speech_alignment')
    expect(report.written).toEqual([])
    return report
  }

  it.each([
    { label: 'SRT serialization and sub-centisecond variation', start: '01.681', end: '03.581', text: '风\\N停了', difference: '' },
    { label: '250 ms shift within the episode', start: '01.930', end: '03.830', text: '风\n停了', difference: '起止时码' },
    { label: 'line break moved', start: '01.680', end: '03.580', text: '风停\n了', difference: '分行' },
    { label: 'other line at another time', start: '01.680', end: '03.590', text: '风来了', difference: '起止时码及文字' },
  ])('compares final ASS rows for $label without editing the inputs', async ({ start, end, text, difference }) => {
    const prepared = await preparedProject()
    await writeFile(prepared.subtitle, '1\n00:00:01,680 --> 00:00:03,580\n风\n停了\n')
    await render(prepared, renderChannel(prepared))
    const claim = join(prepared.project, 'claim.srt')
    const srt = '\ufeff42\r\n00:00:' + start + ' --> 00:00:' + end + '\r\n' + text + '\r\n'
    await writeFile(claim, srt)
    const receipt = sourceRecordPathFor(prepared.output)
    const before = await readFile(receipt, 'utf8')
    expect(before).not.toContain('停了')
    const movie = await fileSha256(prepared.output)
    const report = await verifyDisplay(prepared, claim)
    expect(report.checks.find(check => check.id === 'output_source_record')?.ok).toBe(true)
    const proof = report.checks.find(check => check.id === 'subtitle_display_version')
    expect(proof?.ok).toBe(!difference)
    expect(report.ok).toBe(!difference)
    expect(proof?.detail).toContain(difference || '一致')
    if (difference) expect(proof?.fix).toContain('不重买')
    expect(await fileSha256(prepared.output)).toBe(movie)
    expect(await readFile(receipt, 'utf8')).toBe(before)
    expect(await readFile(claim, 'utf8')).toBe(srt)
  })

  it('compares only the normalized external rows of a retained overlay', async () => {
    const prepared = await preparedProject()
    await writeFile(prepared.subtitle, srtDocument([
      { start: '00:00:01,680', end: '00:00:03,580', text: '已有字幕' },
      { start: '00:00:06,000', end: '00:00:07,200', text: '风，停了。' },
    ]))
    const subtitlePlan = join(prepared.project, 'retain.json')
    await writePlaceholder(subtitlePlan, JSON.stringify({ schema_version: 1, decisions: [{ shot: 1,
      source_sha256: await fileSha256(join(prepared.paths.videoDir, 'shot_001.mp4')), start_seconds: 1, end_seconds: 4,
      text: '已有字幕', action: 'retain_embedded', reason: 'Preserve the original embedded caption' }] }))
    const rendered = await render(prepared, renderChannel(prepared), false, undefined,
      { subtitlePlan, settings: { ...settings, normalizeSubtitleText: true } })
    const display = rendered.subtitle_overlay?.resolved_srt
    if (!display) throw new Error('Expected resolved subtitle overlay')
    expect(await readFile(display, 'utf8')).toBe('1\n00:00:06,000 --> 00:00:07,200\n风 停了\n')
    expect((await verifyDisplay(prepared, display)).checks).toContainEqual(expect.objectContaining({
      id: 'subtitle_display_version', ok: true,
    }))
    expect((await verifyDisplay(prepared)).failures.join(' ')).toContain('subtitle_display_version')
  })

  it.each(['missing ASS', 'changed ASS', 'damaged binding'])('reports an unconfirmed edition for %s', async (defect) => {
    const prepared = await preparedProject()
    const external = renderChannel(prepared)
    const channel = { ...external, channel: { run: async (command: string, args: readonly string[]) => {
      const outcome = await external.channel.run(command, args)
      if (command === 'ffmpeg' && args.at(-1) === join(prepared.paths.cacheDir, 'subtitled.mp4')) {
        const ass = join(prepared.paths.cacheDir, 'display.ass')
        if (defect === 'missing ASS') await rm(ass)
        if (defect === 'changed ASS') await writeFile(ass, 'newer display job')
      }
      return outcome
    } } }
    await render(prepared, channel)
    const sidecar = sourceRecordPathFor(prepared.output)
    const record = await readSourceRecord(sidecar)
    if (defect === 'damaged binding') {
      if (!record?.burned_subtitles) throw new Error('Expected burn evidence')
      await writeSourceRecord(sidecar, { ...record, burned_subtitles: { ...record.burned_subtitles, timing_sha256: '0'.repeat(64) } })
    } else expect(record?.burned_subtitles).toBeUndefined()
    const report = await verifyDisplay(prepared)
    expect(report.ok).toBe(true)
    expect(report.checks.some(check => check.id === 'subtitle_display_version')).toBe(false)
    expect(report.checks.find(check => check.id === 'output_source_record')?.detail).toContain('无法确认')
  })

  it('does not attach the burn receipt to a replacement during the final probe', async () => {
    const prepared = await preparedProject()
    const external = renderChannel(prepared)
    const channel = { ...external, channel: { run: async (command: string, args: readonly string[]) => {
      const outcome = await external.channel.run(command, args)
      if (command === 'ffprobe' && args.at(-1) === prepared.output) await writeFile(prepared.output, 'replacement')
      return outcome
    } } }
    await expect(render(prepared, channel)).rejects.toMatchObject({ code: 'RENDER_OUTPUT_CHANGED' })
    expect(await readFile(prepared.output, 'utf8')).toBe('replacement')
    await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('renderEpisode', () => {
  it('renders reviewed clean short-drama packages when an old project omitted the strict switch', async () => {
    const prepared = await reviewedProject()
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241,
      project_bible: { visual_medium: 'photorealistic' } }))
    const unattended = { ...settings, unattendedReview: true }
    const captured = await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, unattended, prepared.verifier)
    expect(captured?.selectedPaths).toHaveLength(2)
    const result = await render(prepared, renderChannel(prepared), false, undefined,
      { sourceQaVerifier: prepared.verifier, settings: unattended })
    expect(result.output).toBe(prepared.output)
    await expect(readFile(prepared.output)).resolves.toBeDefined()
  })

  it('refuses to burn subtitles over a working picture whose own review confirmed existing dialogue', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'photorealistic' } }))
    const path = join(prepared.project, 'reviews', 'ep02-p01.json')
    const review = JSON.parse(await readFile(path, 'utf8')) as { content_review: { embedded_subtitles: string } }
    review.content_review.embedded_subtitles = 'present'
    await writePlaceholder(path, JSON.stringify(review))
    await expect(render(prepared, channel, false, undefined, { resume: true })).rejects.toThrow('已确认仍有烧录字幕')
    expect(channel.calls.some(call => call.args.includes('-c:v'))).toBe(false)
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stops a bound short drama with unreviewed source footage before any overlay or media command', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared)
    await writeFile(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241 }))
    await writePlaceholder(prepared.paths.sources, JSON.stringify({ shots: [
      { shot: 1, package: 4, video: 'video_hd/EP02-P4.mp4' },
      { shot: 2, package: 6, video: 'video_hd/EP02-P6.mp4' },
    ] }))
    const unattended = { ...settings, unattendedReview: true }
    await expect(render(prepared, channel, false, undefined, { settings: unattended })).rejects.toThrow(/EP02 镜头 1 P4 缺少本集选源审核/u)
    await expect(captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, unattended, async () => {
      throw Error('Unexpected complete evidence for an unreviewed episode')
    }))
      .rejects.toThrow(/EP02 镜头 1 P4 缺少本集选源审核/u)
    expect(channel.calls).toEqual([])
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses a Host source-review digest when the delivery never requested strict source QA', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared)
    await expect(render(prepared, channel, false, undefined, { sourceQaExpectedSha: 'a'.repeat(64) }))
      .rejects.toThrow('Host 指定的源片审核未在严格交付策略下核验')
    expect(channel.calls).toEqual([])
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('binds prepared sources to an explicit full-episode resume without asserting source or speech review', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    const { clips } = JSON.parse(await readFile(prepared.timeline, 'utf8')) as { clips: { shot: number }[] }
    const shots = await Promise.all(clips.map(async ({ shot }) => {
      const video = join(prepared.paths.videoDir, shotFileName(shot))
      return { shot, video, audio: video, sha256: await fileSha256(video) }
    }))
    const manifest = { shots, master_audio_sha256: await fileSha256(prepared.paths.masterAudio), timeline_clips: clips }
    await writePlaceholder(prepared.paths.sources, JSON.stringify(manifest))
    const options = { resume: true }
    const first = await render(prepared, channel, false, undefined, options)
    const record = await readSourceRecord(sourceRecordPathFor(first.output))
    expect(record?.input_files).toContainEqual({ path: prepared.paths.sources, sha256: await fileSha256(prepared.paths.sources) })
    expect(record?.delivery_inputs?.source_qa_sha256).toBeUndefined()
    expect(record?.delivery_inputs?.subtitle_display).toBeUndefined()
    expect(record?.delivery_inputs?.videos).toEqual(shots.map(({ shot, sha256 }) => ({ shot, sha256 })))
    const checkpoint = channel.calls.length
    expect((await render(prepared, channel, false, undefined, options)).output).toBe(first.output)
    expect(channel.calls.slice(checkpoint).some(call => call.args.includes('-c:v'))).toBe(false)
    await writeFile(prepared.paths.sources, JSON.stringify(manifest, null, 2))
    const next = await render(prepared, channel, false, undefined, options)
    expect(next.output).not.toBe(first.output)
    expect(await readSourceRecord(sourceRecordPathFor(first.output))).toEqual(record)
  })

  it('refuses partial-episode resume before probing or encoding any source', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared)
    await expect(render(prepared, channel, false, undefined, { resume: true, lastShot: 1 }))
      .rejects.toThrow('resume 只支持完整单集时间线')
    expect(channel.calls).toEqual([])
  })

  it('refuses an empty master before starting media work', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared)
    await writePlaceholder(prepared.paths.masterAudio, '')
    await expect(render(prepared, channel)).rejects.toThrow('整集原声 master是空文件')
    expect(channel.calls).toEqual([])
  })

  it('does not infer a picture-frame count from an absent video stream', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { sourceProbe: { video: undefined } })
    const result = await render(prepared, channel)
    expect(result.encoded_shots).toEqual([1, 2])
    expect(result.ok).toBe(true)
  })

  it.each(['explicit', 'missing both', 'mismatched', 'missing no_bgm plan'] as const)(
    'checks strict music evidence before processing a production candidate: %s', async (scenario) => {
      const { prepared, channel, plan, generation, profile } = await musicProject(
        scenario === 'missing no_bgm plan' ? 'none' : 'music', scenario === 'mismatched')
      await writePlaceholder(prepared.output, 'earlier candidate')
      const quiet = scenario === 'missing no_bgm plan'
      const attempt = render(prepared, channel, false, quiet || scenario === 'missing both' ? undefined : plan, {
        settings: { ...settings, resumeCandidates: true },
        resume: true,
        ...scenario === 'mismatched' ? { bgmGeneration: generation } : {},
        ...quiet ? { mixProfile: profile } : {},
      })
      await expect(attempt).rejects.toThrow(scenario === 'mismatched' ? /实际采用的 BGM 字节/u
        : quiet ? /bgm_plan/u : scenario === 'missing both' ? /bgm_plan.*bgm_generation/u : /bgm_generation.*stage_delivery/u)
      expect(channel.calls).toEqual([])
      expect(await readFile(prepared.output, 'utf8')).toBe('earlier candidate')
      await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toHaveProperty('code', 'ENOENT')
    })

  it.each(['music', 'none'] as const)('reuses a complete production candidate and checks changed %s evidence', async (mode) => {
    const { prepared, channel, plan, generation, profile, decision } = await musicProject(mode)
    const request = { settings: { ...settings, resumeCandidates: true }, resume: true,
      ...(mode === 'music' ? { bgmGeneration: generation } : { mixProfile: profile }) }
    const first = await render(prepared, channel, false, plan, request)
    const receipt = sourceRecordPathFor(first.output)
    const original = await readFile(receipt)
    expect(first.ok).toBe(true)
    expect((await readSourceRecord(receipt))?.delivery_inputs?.music).toEqual(mode === 'music'
      ? { mode, gain: settings.bgmVolume, plan_path: plan, bed_path: prepared.bgm, generation_path: generation }
      : { mode, gain: 0, plan_path: plan })
    const checkpoint = channel.calls.length
    expect((await render(prepared, channel, false, plan, request)).output).toBe(first.output)
    expect(channel.calls.slice(checkpoint).some(call => call.args.includes('-c:v'))).toBe(false)
    await writeFile(plan, JSON.stringify({ episodes: [{ ...decision, decision_reason: ' ' }] }))
    const changed = channel.calls.length
    await expect(render(prepared, channel, false, plan, request)).rejects.toThrow(/decision_reason/u)
    expect(channel.calls).toHaveLength(changed)
    expect(await readFile(receipt)).toEqual(original)
  })

  it.each(['partial', 'opt-out', 'omitted resume'] as const)(
    'leaves a strict project’s %s preview outside production preflight', async (kind) => {
      const { prepared } = await musicProject('music')
      const channel = renderChannel(prepared, { durationSeconds: kind === 'partial' ? 7.05 : 116.733332 })
      const preview = await render(prepared, channel, false, undefined, {
        settings: { ...settings, resumeCandidates: true },
        ...kind === 'partial' ? { lastShot: 1 } : kind === 'opt-out' ? { resume: false } : {},
      })
      expect(preview.ok).toBe(true)
      expect((await readSourceRecord(sourceRecordPathFor(preview.output)))?.delivery_inputs).toBeUndefined()
    })

  it('binds approved local reuse at the 2 MiB receipt limit and preserves that candidate one byte over', async () => {
    const { prepared, channel, plan, generation, decision } = await musicProject('music')
    const source = join(prepared.project, 'audio', 'theme.wav')
    await writePlaceholder(source, 'local theme recording')
    const license = { license: '本剧原创', source, commercial_use: true, scope: '本剧发行', attribution: '配乐组' }
    const segment = { track: '主题曲', source, source_sha256: await fileSha256(source),
      selection_origin: 'approved_reuse', reason: '延用本剧已确认的主题曲', license_info: license,
      start_seconds: 0, end_seconds: decision.body_duration_seconds, source_start_seconds: 1 }
    await writeFile(plan, JSON.stringify({ episodes: [{ ...decision, intended_use: 'commercial', segments: [segment] }] }))
    const composition = JSON.stringify({ method: 'compose', episode: decision.episode, plan, timeline: prepared.timeline,
      body_duration_seconds: decision.body_duration_seconds, media: { sha256: await fileSha256(prepared.bgm) }, segments: [segment] })
    const exact = composition + ' '.repeat(2_097_152 - Buffer.byteLength(composition))
    await writeFile(generation, exact)
    const request = { settings: { ...settings, resumeCandidates: true }, resume: true, bgmGeneration: generation }
    const result = await render(prepared, channel, false, plan, request)
    expect(result.ok).toBe(true)
    expect(result.bgm_plan.license_records).toMatchObject([{ license_info: { ...license, status: 'declared' }, warnings: [] }])
    const receipt = sourceRecordPathFor(result.output)
    const record = await readSourceRecord(receipt)
    expect(record?.input_files).toContainEqual({ path: generation, sha256: await fileSha256(generation) })
    const before = await readFile(receipt)
    const calls = channel.calls.length
    await writeFile(generation, exact + '\n')
    await expect(render(prepared, channel, false, plan, request)).rejects.toMatchObject({
      code: 'RENDER_MUSIC_RECEIPT_SIZE', message: '配乐合成收据不能超过 2 MiB。',
    })
    expect(channel.calls).toHaveLength(calls)
    expect(await readFile(receipt)).toEqual(before)
    expect(await fileSha256(result.output)).toBe(record?.output.sha256)
  })

  it.each(['music', 'none'] as const)('honors the %s decision when the local bed disappears', async (mode) => {
    const { prepared, channel, plan, profile, generation } = await musicProject(mode)
    await rm(prepared.bgm)
    const attempt = render(prepared, channel, false, plan, {
      settings: { ...settings, resumeCandidates: true }, resume: true, bgmGeneration: generation,
      ...(mode === 'none' ? { mixProfile: profile } : {}),
    })
    if (mode === 'music') {
      await expect(attempt).rejects.toMatchObject({ code: 'ENOENT', path: prepared.bgm })
      expect(channel.calls).toEqual([])
      await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toMatchObject({ code: 'ENOENT' })
      return
    }
    const result = await attempt
    expect(result.ok).toBe(true)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.delivery_inputs?.music).toEqual({ mode: 'none', gain: 0, plan_path: plan })
    expect(record?.input_files).toContainEqual({ path: plan, sha256: await fileSha256(plan) })
    for (const unused of [prepared.bgm, generation]) {
      expect(record?.input_files?.map(file => file.path)).not.toContain(unused)
      expect(channel.calls.some(call => call.args.includes(unused))).toBe(false)
    }
  })

  it('rejects a muted music decision instead of treating it as explicit no_bgm', async () => {
    const { prepared, channel, plan, generation } = await musicProject('music')
    await expect(render(prepared, channel, false, plan, {
      settings: { ...settings, resumeCandidates: true, bgmVolume: 0 }, resume: true, bgmGeneration: generation,
    })).rejects.toThrow('决定加配乐时需要非零实际混音增益')
    expect(channel.calls).toEqual([])
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['music', 'none'] as const)('binds only the consumed PCM bed during a same-size swap in %s mode', async (mode) => {
    const { prepared, channel, plan, generation, profile, decision } = await musicProject(mode)
    const bed = join(prepared.project, 'audio', 'theme.wav')
    const sampleRate = 8000
    const samples = Math.round(decision.body_duration_seconds * sampleRate)
    const tone = Buffer.alloc(44 + 2 * samples)
    tone.write('RIFF', 0)
    tone.writeUInt32LE(tone.length - 8, 4)
    tone.write('WAVEfmt ', 8)
    tone.writeUInt32LE(16, 16)
    tone.writeUInt16LE(1, 20)
    tone.writeUInt16LE(1, 22)
    tone.writeUInt32LE(sampleRate, 24)
    tone.writeUInt32LE(sampleRate * 2, 28)
    tone.writeUInt16LE(2, 32)
    tone.writeUInt16LE(16, 34)
    tone.write('data', 36)
    tone.writeUInt32LE(samples * 2, 40)
    const silence = Buffer.from(tone)
    for (let frame = 0; frame < samples; frame++) {
      tone.writeInt16LE(Math.round(4000 * Math.sin(2 * Math.PI * 440 * frame / sampleRate)), 44 + 2 * frame)
    }
    expect(pcmWavDuration(tone)).toBe(samples / sampleRate)
    expect(pcmWavDuration(silence)).toBe(pcmWavDuration(tone))
    await writeFile(bed, tone)
    const sha256 = await fileSha256(bed)
    await writeFile(generation, JSON.stringify({ method: 'compose', episode: '02', plan, timeline: prepared.timeline,
      body_duration_seconds: decision.body_duration_seconds, media: { sha256 }, segments: decision.segments }))
    const request = { settings: { ...settings, resumeCandidates: true }, resume: true, bgm: bed, bgmGeneration: generation,
      ...(mode === 'none' ? { mixProfile: profile } : {}) }
    const changed = { ...channel, channel: { async run(command: string, args: readonly string[]) {
      if (channel.calls.length === 0) await writeFile(bed, silence)
      return await channel.channel.run(command, args)
    } } }
    const attempt = render(prepared, changed, false, plan, request)
    if (mode === 'music') {
      await expect(attempt).rejects.toThrow('续跑渲染期间输入已变化')
      expect(channel.calls.some(call => call.args.includes('-c:v'))).toBe(false)
      await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await fileSha256(bed)).not.toBe(sha256)
      await writeFile(bed, tone)
    }
    const result = mode === 'music' ? await render(prepared, channel, false, plan, request) : await attempt
    expect(result.ok).toBe(true)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.delivery_inputs?.music).toEqual(mode === 'music'
      ? { mode, gain: settings.bgmVolume, plan_path: plan, bed_path: bed, generation_path: generation }
      : { mode, gain: 0, plan_path: plan })
    expect(record?.input_files?.filter(file => file.path === bed)).toEqual(mode === 'music' ? [{ path: bed, sha256 }] : [])
    expect(channel.calls.some(call => call.args.includes(bed))).toBe(mode === 'music')
    if (mode === 'none') {
      expect(await fileSha256(bed)).not.toBe(sha256)
      expect(result.audio_mix).toMatchObject({ mode: 'no_bgm', original_audio: prepared.paths.masterAudio, music_audio: '' })
      expect(result.render_preview?.audio).toMatchObject({ master_gain: settings.masterVolume, bgm_gain: 0 })
    }
  })

  it('stops publication if composition evidence changes after candidate preflight', async () => {
    const { prepared, channel, plan, generation } = await musicProject('music')
    const media = channel.channel.run.bind(channel.channel)
    const changed = { ...channel, channel: { async run(command: string, args: readonly string[]) {
      if (channel.calls.length === 0) await writeFile(generation, '{}')
      return await media(command, args)
    } } }
    await expect(render(prepared, changed, false, plan, {
      settings: { ...settings, resumeCandidates: true }, resume: true, bgmGeneration: generation,
    })).rejects.toThrow('续跑渲染期间输入已变化')
    expect(channel.calls.some(call => call.args.includes('-c:v'))).toBe(false)
    await expect(readFile(prepared.output)).rejects.toHaveProperty('code', 'ENOENT')
    await expect(readFile(sourceRecordPathFor(prepared.output))).rejects.toHaveProperty('code', 'ENOENT')
  })

  it('retains a missing music-decision diagnostic while binding the actual fallback music gain', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { audio: { require_music_decision: true } } },
    }))
    const result = await render(prepared, channel, false, undefined, { resume: true })
    expect((await readSourceRecord(sourceRecordPathFor(result.output)))?.delivery_inputs?.music)
      .toEqual({ mode: 'music', gain: settings.bgmVolume, bed_path: prepared.bgm })
    expect(result.bgm_plan.path).toBe('')
  })

  it.each(['no_bgm', 'legacy'] as const)('reuses a normalized overlay and current %s audio profile without re-encoding', async (mode) => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    const mixProfile = join(prepared.project, 'mix.json'), subtitlePlan = join(prepared.project, 'overlay.json')
    await writePlaceholder(mixProfile, JSON.stringify({ schema_version: 1, mode, analysis_window_ms: 100 }))
    await writePlaceholder(subtitlePlan, JSON.stringify({ schema_version: 1, decisions: [] }))
    await writePlaceholder(prepared.paths.sources, '{"shots":[]}')
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { subtitle: { require_speech_coverage: true } } },
    }))
    const first = await render(prepared, channel, false, undefined, { resume: true, mixProfile, subtitlePlan,
      settings: { ...settings, normalizeSubtitleText: true } })
    const checkpoint = channel.calls.length
    const next = await render(prepared, channel, false, undefined, { resume: true, mixProfile, subtitlePlan,
      settings: { ...settings, normalizeSubtitleText: true } })
    expect(next.output).toBe(first.output)
    expect(next.audio_mix).toMatchObject({ mode, music_audio: mode === 'no_bgm' ? '' : prepared.bgm,
      music_stem: mode === 'no_bgm' ? '' : first.audio_mix?.music_stem })
    expect(next.subtitle_overlay?.plan_path).toBe(subtitlePlan)
    expect(next.written).toContain(next.subtitle_overlay?.resolved_srt)
    expect(channel.calls.slice(checkpoint).some(call => call.args.includes('-c:v'))).toBe(false)
  })

  it('keeps generated subtitle source-clock evidence with a normalized resume display', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    const clips = [5_050_000, 109_683_332].map((durationUs, index) => {
      const shot = index + 1, video = join(prepared.paths.videoDir, shotFileName(shot))
      return { source: { shot, video, audio: video }, video, audio: video, durationUs }
    })
    await writePlaceholder(prepared.paths.sources, JSON.stringify({ shots: clips.map(clip => clip.source) }))
    await writeSubtitleClock(prepared.subtitle, await readFile(prepared.subtitle, 'utf8'), '02', clips)
    const result = await render(prepared, channel, false, undefined,
      { resume: true, settings: { ...settings, normalizeSubtitleText: true } })
    expect(result.written.filter(path => path.endsWith('.clock.json'))).toHaveLength(1)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.delivery_inputs?.subtitle_sha256).toBe(await fileSha256(result.render_preview!.subtitle.path))
  })

  it.each(['owned', 'missing', 'replacement'] as const)('rolls back only owned links when the published output is %s', async (rollback) => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    publication.target = sourceRecordPathFor(prepared.output)
    publication.rollbackTarget = rollback === 'owned' ? '' : prepared.output
    publication.rollback = rollback
    await expect(render(prepared, channel, false, undefined, { resume: true })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(publication.target, 'utf8')).toBe('concurrent publication')
    if (rollback === 'replacement') expect(await readFile(prepared.output, 'utf8')).toBe('another publisher owns this output')
    else await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('returns the published resume candidate with a diagnostic if only intermediate cleanup fails', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    publication.cleanupFailure = true
    const result = await render(prepared, channel, false, undefined, { resume: true })
    expect(result.ok).toBe(true)
    expect(result.warnings.join('\n')).toContain('部分中间文件保留')
    expect(await readSourceRecord(sourceRecordPathFor(result.output))).toMatchObject({ episode: '02' })
  })

  it('resumes a body-only animation without reading or binding ending assets', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true, durationSeconds: 114.733332 })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
      project_bible: { visual_medium: 'animation_3d' },
    }))
    const result = await render(prepared, channel, false, undefined, { resume: true })
    expect(result.ok).toBe(true)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.input_files?.some(file => [prepared.endingAudio, prepared.endingEffect].includes(file.path))).toBe(false)
    expect(channel.calls.some(call => call.args.includes('-sseof'))).toBe(false)
  })

  it('keeps overlay and glyph evidence when an overwide normalized subtitle stops encoding', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { layout: true })
    const timeline = JSON.parse(await readFile(prepared.timeline, 'utf8')) as Record<string, unknown>
    timeline.delivery = { width: 1440, height: 2560, fps: 60, subtitle_visual: {
      schema_version: 1, reference_width: 1080, reference_height: 1920, font_size_px: 40,
      outline_px: 2, center_y_ratio: 0.64, max_width_ratio: 0.1, font_family: 'SimHei',
    } }
    await writePlaceholder(prepared.timeline, JSON.stringify(timeline))
    const subtitlePlan = join(prepared.project, 'overlay.json')
    await writePlaceholder(subtitlePlan, '{"schema_version":1,"decisions":[]}')
    const result = await render(prepared, channel, false, undefined,
      { subtitlePlan, settings: { ...settings, normalizeSubtitleText: true } })
    expect(result.ok).toBe(false)
    expect(result.encoded_shots).toEqual([])
    expect(result.written).toContain(result.subtitle_overlay?.resolved_srt)
    expect(result.written).toContain(result.subtitle_layout?.report_path)
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each([false, true])('renders reviewed private sources with the original unavailable (implicit review %s)', async (implicit) => {
    const original = await reviewedProject(), stageRoot = await tempProject()
    temporary.push(stageRoot)
    if (implicit) await writePlaceholder(join(original.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241,
      project_bible: { visual_medium: 'photorealistic' } }))
    const stage = await realpath(stageRoot)
    const originalRoot = await realpath(original.project)
    await cp(original.project, stage, { recursive: true })
    const files: { originalPath: string; stagedPath: string; sha256: string; bytes: number; aliases: string[] }[] = []
    const walk = async (directory: string): Promise<void> => {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        const originalPath = join(directory, entry.name)
        if (entry.isDirectory()) { await walk(originalPath); continue }
        if (!entry.isFile()) throw Error('Unexpected fixture file')
        const suffix = relative(originalRoot, originalPath), stagedPath = join(stage, suffix), bytes = await readFile(stagedPath)
        const alias = join(original.project, suffix)
        files.push({ originalPath, stagedPath, sha256: await fileSha256(stagedPath), bytes: bytes.length,
          aliases: alias === originalPath ? [] : [alias] })
      }
    }
    await walk(originalRoot)
    const reviews = join(originalRoot, 'reviews')
    const access = createSourceQaStagedAccess(originalRoot, stage, files, new AbortController().signal,
      [{ originalPath: reviews, entries: await readdir(reviews) }])
    const captured = await captureEpisodeSourceReview(original.project, '02', original.timeline,
      { ...settings, unattendedReview: implicit }, original.verifier)
    if (captured === undefined) throw Error('Strict source review was not captured')
    const replace = (file: string): string => join(stage, relative(original.project, file))
    const staged = { ...original, project: stage, paths: episodePaths(stage, '02'), timeline: replace(original.timeline),
      subtitle: replace(original.subtitle), bgm: replace(original.bgm), endingAudio: replace(original.endingAudio),
      endingEffect: replace(original.endingEffect), output: replace(original.output) }
    const verifier = vi.fn<SourceQaVerifier>(async (binding) => {
      expect(await access.hash(binding.mediaPath)).toBe(binding.mediaSha256)
      expect(await access.hash(binding.ocrPath)).toBe(binding.ocrSha256)
      expect(await access.hash(binding.inspectionPath)).toBe(binding.inspectionSha256)
    })
    const held = original.project + '-unavailable'
    await rename(original.project, held)
    try {
      const args = { method: 'render' as const, project: stage, episode: 2, timeline: staged.timeline,
        subtitleSrt: staged.subtitle, lastShot: 2, bgm: staged.bgm, endingAudio: staged.endingAudio,
        endingEffect: staged.endingEffect, output: staged.output }
      const invalid = renderChannel(staged)
      await expect(runDramaRender(args, { ...settings, channel: invalid.channel },
        verifier, undefined, access, '0'.repeat(64)))
        .rejects.toThrow('暂存的源片审核事实与 Host 核验不一致')
      expect(invalid.calls).toEqual([])
      verifier.mockClear()
      const channel = renderChannel(staged)
      const result = await runDramaRender(args, { ...settings, channel: channel.channel },
        verifier, undefined, access, captured.sourceQaSha256)
      expect(result.ok).toBe(true)
      expect(verifier).toHaveBeenCalledTimes(2)
      expect(await readFile(result.output, 'utf8')).toBe('media')
    } finally { await rename(held, original.project) }
  })

  it('renders a captured subtitle clock only with the matching private audio copies', async () => {
    const original = await preparedProject(), stageRoot = await tempProject()
    temporary.push(stageRoot)
    const stage = await realpath(stageRoot)
    const clips = [5_050_000, 109_683_332].map((durationUs, index) => {
      const shot = index + 1, video = join(original.paths.videoDir, shotFileName(shot))
      const audio = join(original.project, 'selected', `source-${String(shot)}.wav`)
      return { source: { shot, video, audio }, video, audio, durationUs }
    })
    for (const clip of clips) await writePlaceholder(clip.audio, `selected voice ${String(clip.source.shot)}`)
    await writePlaceholder(original.paths.sources, JSON.stringify({ shots: clips.map(clip => clip.source) }))
    await writeSubtitleClock(original.subtitle, await readFile(original.subtitle, 'utf8'), '02', clips)
    await cp(original.project, stage, { recursive: true })
    const replace = (file: string): string => join(stage, relative(original.project, file))
    const staged = { ...original, project: stage, paths: episodePaths(stage, '02'), timeline: replace(original.timeline),
      subtitle: replace(original.subtitle), bgm: replace(original.bgm), endingAudio: replace(original.endingAudio),
      endingEffect: replace(original.endingEffect), output: replace(original.output) }
    const args = { method: 'render' as const, project: stage, episode: 2, timeline: staged.timeline,
      subtitleSrt: staged.subtitle, lastShot: 2, bgm: staged.bgm, endingAudio: staged.endingAudio,
      endingEffect: staged.endingEffect, output: staged.output }
    const audioCopies = new Map(clips.map(clip => [clip.audio, replace(clip.audio)]))
    const stagedAudio = (sourceAudio: string): string => {
      const path = audioCopies.get(sourceAudio)
      if (path === undefined) throw Error('Audio reference was not captured')
      return path
    }
    const held = original.project + '-unavailable'
    temporary.push(held)
    await rename(original.project, held)
    try {
      for (const clip of clips) await expect(readFile(clip.audio)).rejects.toMatchObject({ code: 'ENOENT' })
      const missing = renderChannel(staged)
      await expect(runDramaRender(args, { ...settings, channel: missing.channel })).rejects.toMatchObject({ code: 'ENOENT' })
      expect(missing.calls).toEqual([])
      const wrong = renderChannel(staged)
      await expect(runDramaRender(args, { ...settings, channel: wrong.channel }, undefined, () => staged.paths.masterAudio))
        .rejects.toThrow(/生成字幕与当前集/u)
      expect(wrong.calls).toEqual([])
      await expect(readFile(staged.output)).rejects.toMatchObject({ code: 'ENOENT' })
      const channel = renderChannel(staged)
      const result = await runDramaRender(args, { ...settings, channel: channel.channel }, undefined, stagedAudio)
      expect(result.ok).toBe(true)
      expect(await readFile(result.output, 'utf8')).toBe('media')
      for (const clip of clips) expect(await readFile(stagedAudio(clip.audio), 'utf8'))
        .toBe(`selected voice ${String(clip.source.shot)}`)
    } finally { await rename(held, original.project) }
  })

  it('captures strict source evidence without media calls and rejects a changed prepared selection', async () => {
    const prepared = await reviewedProject()
    const captured = await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, settings, prepared.verifier)
    expect(captured?.bindings).toHaveLength(2)
    expect(captured?.bindings.map(binding => binding.sessionId)).toEqual(['test-source-session', 'test-source-session'])
    expect(captured?.files.some(file => file.path.endsWith('ep02-p01.json'))).toBe(true)
    const first = prepared.manifest.shots[0]
    if (first === undefined) throw Error('Missing first fixture source')
    first.audio_sha256 = '0'.repeat(64)
    await writePlaceholder(prepared.paths.sources, JSON.stringify(prepared.manifest))
    await expect(captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, settings, prepared.verifier))
      .rejects.toThrow('选源或审核已变化')
  })

  // Real entry: `renderEpisode` resumed over a strict project. While the first source probe runs,
  // the Host rewrites the shot's OCR record that the strict review had just bound. The resume
  // request re-reads every source-QA file at publication time, and its digest no longer matches
  // the reviewed evidence, so the render refuses before encoding anything.
  it('refuses source-review evidence rewritten after capture while a resumed render re-reads it', async () => {
    const prepared = await reviewedProject(), base = renderChannel(prepared, { resume: true })
    const evidence = prepared.artifacts[0]
    if (evidence === undefined) throw Error('Missing captured OCR evidence')
    const probeOf = join(prepared.paths.videoDir, 'shot_001.mp4')
    const channel = { calls: base.calls, channel: { run: async (command: string, args: readonly string[]) => {
      const result = await base.channel.run(command, args)
      if (command === 'ffprobe' && args.at(-1) === probeOf) await writePlaceholder(evidence, 'rewritten OCR evidence')
      return result
    } } }
    await expect(render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier }))
      .rejects.toThrow('源片复验后文件发生变化')
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rechecks the local cut clock if the master changes during source review', async () => {
    const prepared = await reviewedProject()
    const { project, paths } = prepared
    const reviewPath = join(project, 'reviews', 'ep02-p01.json')
    const review = JSON.parse(await readFile(reviewPath, 'utf8')) as {
      video_path: string
      video_sha256: string
      source_qa: { selected: unknown }
    }
    const video = join(project, 'selected', 'trimmed.mp4')
    await writePlaceholder(video, 'four-second local cut')
    const selected = await sourceQaFixture(project, video, 'trimmed')
    selected.ocr.duration_seconds = 4
    selected.ocr.interval.end_seconds = 4
    selected.ocr.coverage.scanned_ranges[0]!.end_seconds = 4
    selected.ocr.frames = selected.ocr.frames.slice(0, 8)
    selected.ocr.coverage.planned_frame_count = selected.ocr.frames.length
    selected.ocr.coverage.processed_frame_count = selected.ocr.frames.length
    selected.inspection.duration = 4
    selected.inspection.scanned_until = 4
    const sha256 = await fileSha256(video)
    await writeFile(reviewPath, JSON.stringify({ ...review, video_path: video, audio_path: video,
      video_sha256: sha256, audio_sha256: sha256,
      local_clip_repair: { original_path: review.video_path, original_sha256: review.video_sha256,
        start_ms: 1000, end_ms: 5000, duration_seconds: 4 },
      source_qa: { version: 1, original: review.source_qa.selected, selected: await selected.save() } }))
    const second = prepared.manifest.shots[1]!.video
    const shots = [video, second].map((file, index) => ({ shot: index + 1, package: index + 1, video: file, audio: file }))
    const shotsPath = join(project, 'shots.json'), subtitleSrt = join(project, 'cut.srt')
    await writePlaceholder(shotsPath, JSON.stringify({ shots }))
    await copyFile(prepared.subtitle, subtitleSrt)
    await writeSubtitleClock(subtitleSrt, await readFile(subtitleSrt, 'utf8'), '02',
      shots.map(source => ({ source, video: source.video, audio: source.audio, durationUs: source.shot === 1 ? 4_000_000 : 5_000_000 })))
    const media = stubChannel([
      probeHandler({ [video]: { durationSeconds: 4, video: {} }, [second]: { durationSeconds: 5, video: {} } }),
      call => call.args.includes('pcm_s16le') ? { after: () => writeFile(paths.masterAudio, 'trimmed master') } : undefined,
    ])
    const layout = await runDramaRender({ method: 'prepare', project, episode: 2, shots: shotsPath, subtitleSrt },
      { ...settings, channel: media.channel })
    expect(layout.clips).toMatchObject([{ shot: 1, duration_us: 4_000_000 }, { shot: 2, start_us: 4_000_000 }])
    const channel = renderChannel(prepared, { durationSeconds: 11, resume: true })
    const clock = await fileSha256(subtitleClockPath(prepared.subtitle))
    const request = { resume: true, sourceQaVerifier: prepared.verifier }
    const first = await render(prepared, channel, false, undefined, request)
    expect(first.ok).toBe(true)
    const receipt = sourceRecordPathFor(first.output)
    const before = await readFile(receipt)
    const original = await fileSha256(first.output)
    const checkpoint = channel.calls.length
    const swap: SourceQaVerifier = async (binding) => {
      await prepared.verifier(binding)
      if (binding.localRepair) await writeFile(paths.masterAudio, 'original uncut master')
    }
    await expect(render(prepared, channel, false, undefined, { ...request, sourceQaVerifier: swap }))
      .rejects.toThrow('EP02 整集原声与准备记录不一致')
    expect(channel.calls).toHaveLength(checkpoint)
    expect(await fileSha256(subtitleClockPath(prepared.subtitle))).toBe(clock)
    expect(await fileSha256(first.output)).toBe(original)
    expect(await readFile(receipt)).toEqual(before)
  })

  it('binds all current source-review artifacts and independently reuses a strict candidate', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared, { resume: true })
    const result = await render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier })
    expect(prepared.verifier).toHaveBeenCalledTimes(2)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.delivery_inputs?.source_qa_sha256).toMatch(/^[a-f0-9]{64}$/u)
    for (const path of prepared.artifacts) {
      expect(record?.input_files).toContainEqual({ path: await realpath(path), sha256: await fileSha256(path) })
    }
    const checkpoint = channel.calls.length
    const next = await render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier })
    expect(next.output).toBe(result.output)
    expect(prepared.verifier).toHaveBeenCalledTimes(4)
    expect(channel.calls.slice(checkpoint).some(call => call.args.includes('-c:v'))).toBe(false)
  })

  it.each(['count', 'video', 'review', 'audio', 'timeline'] as const)('rejects a changed %s identity in the prepared strict manifest', async (kind) => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared)
    const first = prepared.manifest.shots[0]
    if (first === undefined) throw Error('Missing first fixture source')
    if (kind === 'count') await writePlaceholder(prepared.timeline, timelineJson([{ shot: 1, startUs: 0, durationUs: 5_050_000 }], 5.05))
    if (kind === 'video') first.sha256 = '0'.repeat(64)
    if (kind === 'review') first.review_sha256 = '0'.repeat(64)
    if (kind === 'audio') first.audio_sha256 = '0'.repeat(64)
    if (kind === 'timeline') await writePlaceholder(prepared.timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 5_050_000 }, { shot: 1, startUs: 5_050_000, durationUs: 109_683_332 },
    ], 114.733332))
    await writePlaceholder(prepared.paths.sources, JSON.stringify(prepared.manifest))
    await expect(render(prepared, channel, false, undefined, { sourceQaVerifier: prepared.verifier,
      ...(kind === 'count' ? { lastShot: 1 } : {}) }))
      .rejects.toThrow('选源或审核已变化')
    expect(channel.calls).toEqual([])
  })

  it('rejects a replaced prepared picture even when original source review remains current', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared)
    const picture = join(prepared.paths.videoDir, 'shot_001.mp4'), original = await readFile(picture)
    const captured = await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, settings, prepared.verifier)
    if (captured === undefined) throw Error('Strict source review was not captured')
    await writePlaceholder(picture, 'unreviewed copied picture')
    for (const file of captured.files) expect(await fileSha256(file.path)).toBe(file.sha256)
    await expect(captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, settings, prepared.verifier))
      .rejects.toThrow('镜头副本与已审看源片字节不符')
    await expect(render(prepared, channel, false, undefined, { sourceQaVerifier: prepared.verifier }))
      .rejects.toThrow('镜头副本与已审看源片字节不符')
    expect(channel.calls).toEqual([])
    await writeFile(picture, original)
    expect(await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline, settings, prepared.verifier)).toEqual(captured)
  })

  it('refuses a review replaced during source evidence verification before rendering', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared, { resume: true })
    publication.replaceRead = join(prepared.project, 'reviews', 'ep02-p01.json')
    await expect(render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier }))
      .rejects.toThrow('核验期间源片或审核证据已变化')
    expect(publication.reads).toBe(1)
    expect(channel.calls.every(call => call.command === 'ffprobe')).toBe(true)
  })

  it('refuses retaining burned dialogue in a strict source-reviewed delivery before encoding', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared)
    const subtitlePlan = join(prepared.project, 'retain.json')
    await writePlaceholder(subtitlePlan, JSON.stringify({ schema_version: 1, decisions: [{ shot: 1,
      source_sha256: await fileSha256(join(prepared.paths.videoDir, 'shot_001.mp4')), start_seconds: 1, end_seconds: 4,
      text: '台词', action: 'retain_embedded', reason: 'Caller claimed old burned dialogue' }] }))
    await expect(render(prepared, channel, false, undefined, { subtitlePlan, sourceQaVerifier: prepared.verifier }))
      .rejects.toThrow('不能沿用retain_embedded对白')
    expect(channel.calls.every(call => call.command === 'ffprobe')).toBe(true)
  })

  it('refuses changed source-review evidence during the final mux without publishing new media', async () => {
    const prepared = await reviewedProject(), base = renderChannel(prepared)
    const channel = { calls: base.calls, channel: { run: async (command: string, args: readonly string[]) => {
      const result = await base.channel.run(command, args)
      if (args.includes('-c:a') && args.includes('aac')) await writePlaceholder(prepared.artifacts[0] ?? '', 'changed OCR evidence')
      return result
    } } }
    await expect(render(prepared, channel, false, undefined, { sourceQaVerifier: prepared.verifier }))
      .rejects.toThrow('渲染期间源片复验文件已变化')
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each([false, true])('measures glyphs once per retry, not across retries, with normalization %s', async (normalizeSubtitleText) => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true, layout: true })
    const options = { ...settings, normalizeSubtitleText, defaultSubtitleVisual: {
      schema_version: 1, reference_width: 1080, reference_height: 1920, font_size_px: 40, outline_px: 2,
      center_y_ratio: 0.75, max_width_ratio: 0.9, font_family: 'SimHei',
    } } satisfies RenderSettings
    const run = () => render(prepared, channel, false, undefined, { settings: options, resume: true })
    const first = await run()
    const record = sourceRecordPathFor(first.output)
    const initial = await fileSha256(record)
    const reports = new Set([first.subtitle_layout?.report_path])
    for (const attempt of [1, 2]) {
      const start = channel.calls.length
      const replay = await run()
      const calls = channel.calls.slice(start)
      expect(replay).toMatchObject({ ok: true, output: first.output, encoded_shots: [], reused_shots: [] })
      expect(calls.filter(call => call.args.some(arg => arg.includes('bbox=min_val=1')))).toHaveLength(1)
      expect(calls.filter(call => call.args.includes('-xerror'))).toHaveLength(1)
      expect(calls.some(call => call.args.includes('-c:v'))).toBe(false)
      expect(replay.checks).toContainEqual(expect.objectContaining({ id: 'subtitle_display_font', ok: true }))
      expect(replay.subtitle_layout?.report_path).toEqual(expect.any(String))
      reports.add(replay.subtitle_layout?.report_path)
      expect(reports.size).toBe(attempt + 1)
      expect(await fileSha256(record)).toBe(initial)
    }
    const start = channel.calls.length
    const verified = await runDramaRender({ method: 'verify', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, output: first.output }, { ...options, channel: channel.channel })
    expect(verified.ok).toBe(true)
    expect(channel.calls.slice(start).filter(call => call.args.some(arg => arg.includes('bbox=min_val=1')))).toHaveLength(1)
    expect(reports.has(verified.subtitle_layout?.report_path)).toBe(false)
  })

  it.each(['text', 'timing', 'report'] as const)('rejects a mid-verification change to current layout %s', async (kind) => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true, layout: true })
    const request = { resume: true, settings: { ...settings, defaultSubtitleVisual: {
      schema_version: 1, reference_width: 1080, reference_height: 1920, font_size_px: 40, outline_px: 2,
      center_y_ratio: 0.75, max_width_ratio: 0.9, font_family: 'SimHei',
    } } } satisfies Partial<RenderInput>
    const first = await render(prepared, channel, false, undefined, request)
    const record = sourceRecordPathFor(first.output)
    const initial = await fileSha256(record)
    const prior = new Set(await readdir(prepared.paths.cacheDir))
    const start = channel.calls.length
    const changed: typeof channel = { ...channel, channel: { run: async (command, args) => {
      if (command === 'ffprobe' && args.at(-1) === first.output) {
        if (kind === 'report') {
          const current = (await readdir(prepared.paths.cacheDir)).filter(name => name.startsWith('subtitle-layout-') && !prior.has(name))
          expect(current).toHaveLength(1)
          await writePlaceholder(join(prepared.paths.cacheDir, current[0]!, 'report.json'), 'changed')
        } else {
          await writePlaceholder(prepared.subtitle, srtDocument([{ start: kind === 'timing' ? '00:00:01,700' : '00:00:01,680',
            end: '00:00:03,580', text: kind === 'text' ? '改词' : '台词' }]))
        }
      }
      return await channel.channel.run(command, args)
    } } }
    await expect(render(prepared, changed, false, undefined, request)).rejects.toThrow('续跑渲染期间输入已变化')
    const calls = channel.calls.slice(start)
    expect(calls.filter(call => call.args.some(arg => arg.includes('bbox=min_val=1')))).toHaveLength(kind === 'report' ? 1 : 2)
    expect(calls.some(call => call.args.includes('-c:v'))).toBe(false)
    expect(await fileSha256(record)).toBe(initial)
  })

  it('records measured product subtitle checks and preserves a prior candidate missing that proof', async () => {
    const p = await preparedProject()
    const timeline = JSON.parse(await readFile(p.timeline, 'utf8')) as { delivery: {
      width: number
      height: number
      fps: number
      subtitle_visual?: unknown
    } }
    timeline.delivery = { width: 1440, height: 2560, fps: 60 }
    timeline.delivery.subtitle_visual = { schema_version: 1, reference_width: 1080, reference_height: 1920,
      font_size_px: 40, outline_px: 2, center_y_ratio: 0.75, max_width_ratio: 0.9, font_family: 'SimHei' }
    await writePlaceholder(p.timeline, JSON.stringify(timeline))
    const channel = renderChannel(p, { resume: true, layout: true })
    const first = await render(p, channel, false, undefined, { resume: true })
    const path = sourceRecordPathFor(first.output)
    const record = (await readSourceRecord(path))!
    const verification = record.delivery_inputs!.subtitle_visual_verification!
    expect(verification).toMatchObject({ version: 1, subtitle_sha256: record.delivery_inputs!.subtitle_sha256,
      requested_font: 'SimHei', delivery: { width: 1440, height: 2560, fps: 60 }, visual: timeline.delivery.subtitle_visual, checks: [
        { id: 'subtitle_display_text', ok: true }, { id: 'subtitle_display_width', ok: true }, { id: 'subtitle_display_font', ok: true },
      ] })
    expect(record.input_files).toContainEqual({ path: verification.report_path, sha256: await fileSha256(verification.report_path) })
    const { subtitle_visual_verification: _verification, ...legacy } = record.delivery_inputs!
    await writeSourceRecord(path, { ...record, delivery_inputs: legacy })
    const next = await render(p, channel, false, undefined, { resume: true })
    expect(next.output).not.toBe(first.output)
    expect((await readSourceRecord(path))?.delivery_inputs?.subtitle_visual_verification).toBeUndefined()
  })
  it('requires current source QA before media processing on a strict formal render', async () => {
    const p = await preparedProject()
    await writePlaceholder(join(p.project, 'project_config.json'), JSON.stringify({
      project_bible: { visual_medium: 'photorealistic', delivery: { require_source_review: true } },
    }))
    await writePlaceholder(p.paths.sources, JSON.stringify({ shots: [
      { shot: 1, package: 1, video: join(p.paths.videoDir, 'shot_001.mp4') },
      { shot: 2, package: 2, video: join(p.paths.videoDir, 'shot_002.mp4') },
    ] }))
    const channel = stubChannel([])
    await expect(render(p, channel)).rejects.toThrow(/缺少本集选源审核/u)
    expect(channel.calls).toHaveLength(0)
  })
  it('blocks a legacy AAC-duration cut that would duplicate a decoded source frame', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { sourceProbe: {
      durationSeconds: 5.049999, video: { fps: 60, startSeconds: 0, durationSeconds: 5.033333, frameCount: 302 },
    } })
    await expect(render(prepared, channel)).rejects.toThrow('镜头 1 的时间线需要 303 帧，实际画面只有 302 帧')
    expect(channel.calls).toHaveLength(1)
    expect(channel.calls[0]?.command).toBe('ffprobe')
  })

  it('rejects generated subtitles from another episode or cut before running any media command', async () => {
    const prepared = await preparedProject()
    const clips = [5_050_000, 109_683_332].map((durationUs, index) => {
      const shot = index + 1
      const video = join(prepared.paths.videoDir, shotFileName(shot))
      return { source: { shot, video, audio: video }, video, audio: video, durationUs }
    })
    await writePlaceholder(prepared.paths.sources, JSON.stringify({ shots: clips.map(clip => clip.source) }))
    const otherSubtitle = join(prepared.project, 'editing', '03.srt')
    const srt = await readFile(prepared.subtitle, 'utf8')
    await writePlaceholder(otherSubtitle, srt)
    await writeSubtitleClock(otherSubtitle, srt, '03', clips)

    const channel = renderChannel(prepared, { resume: true })
    const args = { method: 'render' as const, project: prepared.project, episode: 2, timeline: prepared.timeline,
      subtitleSrt: otherSubtitle, lastShot: 2, bgm: prepared.bgm, endingAudio: prepared.endingAudio,
      endingEffect: prepared.endingEffect, output: prepared.output, resume: true }
    const options = { ...settings, channel: channel.channel }
    await expect(runDramaRender(args, options)).rejects.toThrow(/生成字幕与当前集/)
    expect(channel.calls).toEqual([])

    await writeSubtitleClock(otherSubtitle, srt, '02', clips)
    const originalTimeline = await readFile(prepared.timeline, 'utf8')
    await writePlaceholder(prepared.timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 4_050_000 },
      { shot: 2, startUs: 4_050_000, durationUs: 110_683_332 },
    ], 114.733332))
    await expect(runDramaRender(args, options)).rejects.toThrow(/生成字幕与当前集/)
    expect(channel.calls).toEqual([])

    await writePlaceholder(prepared.timeline, originalTimeline)
    await expect(runDramaRender(args, options)).resolves.toMatchObject({ method: 'render', ok: true })
  })

  it('independently verifies and reuses the exact single-episode candidate through the normal render method', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true })
    const args = { method: 'render' as const, project: prepared.project, episode: 2, timeline: prepared.timeline,
      subtitleSrt: prepared.subtitle, lastShot: 2, bgm: prepared.bgm, endingAudio: prepared.endingAudio,
      endingEffect: prepared.endingEffect, output: prepared.output, resume: true }
    const options = { ...settings, channel: channel.channel }
    const first = await runDramaRender(args, options)
    expect(first.ok).toBe(true)
    const source = await readSourceRecord(sourceRecordPathFor(first.output))
    expect(source?.request_sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(source?.delivery_inputs).toEqual({
      timeline_sha256: await fileSha256(prepared.timeline),
      subtitle_sha256: await fileSha256(prepared.subtitle),
      master_audio_sha256: await fileSha256(prepared.paths.masterAudio),
      videos: await Promise.all([1, 2].map(async shot => ({
        shot, sha256: await fileSha256(join(prepared.paths.videoDir, shotFileName(shot))),
      }))),
    })
    expect(source?.input_files).toContainEqual({ path: prepared.timeline, sha256: source?.delivery_inputs?.timeline_sha256 })
    expect((await readdir(dirname(first.log_path))).sort()).toEqual(['last_video_tail_frame.png', 'render.log'])
    const checkpoint = channel.calls.length
    const next = await runDramaRender(args, options)
    expect(next).toMatchObject({ method: 'render', ok: true, output: first.output, written: [] })
    expect(next.checks.find(check => check.id === 'output_source_record')?.ok).toBe(true)
    expect(next.checks.find(check => check.id === 'decode_probe')?.ok).toBe(true)
    expect(channel.calls.slice(checkpoint).some(call => call.args.includes('-c:v'))).toBe(false)
  })

  it('binds strict coverage to the prepared source manifest and external SRT in the render receipt', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'),
      JSON.stringify({ project_bible: { delivery: { subtitle: { require_speech_coverage: true } } } }))
    await writePlaceholder(prepared.paths.sources, '{"shots":[]}')
    const rendered = await runDramaRender({ method: 'render', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, lastShot: 2, bgm: prepared.bgm,
      endingAudio: prepared.endingAudio, endingEffect: prepared.endingEffect, output: prepared.output, resume: true,
    }, { ...settings, channel: channel.channel })
    const record = await readSourceRecord(sourceRecordPathFor(rendered.output))
    expect(record?.delivery_inputs?.subtitle_display).toBe('external')
    expect(record?.input_files).toContainEqual({ path: prepared.paths.sources, sha256: await fileSha256(prepared.paths.sources) })
  })

  it('keeps a pending repaired clip out of the ordinary nonstrict render route', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared)
    await writePlaceholder(prepared.paths.sources, JSON.stringify({ shots: [
      null,
      { shot: 1, video: 'editing/dialogue-patch-02-ABC123/clip.mov' },
    ] }))
    await expect(render(prepared, channel)).rejects.toHaveProperty('code', 'SOURCE_DIALOGUE_PATCH_PENDING')
    expect(channel.calls).toHaveLength(0)
  })

  it('requires both strict checks and original-session access before mixing a repaired clip', async () => {
    const f = await reviewedProject(true)
    const config = join(f.project, 'project_config.json')
    const savedConfig = await readFile(config, 'utf8')
    await writeFile(config, JSON.stringify({ project_bible: { visual_medium: 'photorealistic', delivery: { require_source_review: true } } }))
    const channel = renderChannel(f)
    await expect(render(f, channel)).rejects.toHaveProperty('code', 'SOURCE_DIALOGUE_PATCH_PENDING')
    await writeFile(config, savedConfig)
    const stage = await tempProject()
    temporary.push(stage)
    const access = createSourceQaStagedAccess(f.project, stage, [], new AbortController().signal)
    await expect(render(f, channel, false, undefined, { sourceQaStage: access }))
      .rejects.toHaveProperty('code', 'SOURCE_DIALOGUE_PATCH_PENDING')
    expect(channel.calls).toHaveLength(0)
  })

  it('carries the edited audio clock into the derived subtitle and binds both in a resume receipt', async () => {
    const f = await reviewedProject(true)
    const subtitlePlan = join(f.project, 'repaired-overlay.json')
    await writePlaceholder(subtitlePlan, '{"schema_version":1,"decisions":[]}')
    const result = await render(f, renderChannel(f, { resume: true }), false, undefined,
      { sourceQaVerifier: f.verifier, subtitlePlan, resume: true })
    expect(result.ok).toBe(true)
    const patch = f.verifier.mock.calls.find(([binding]) => binding.localDialoguePatch !== undefined)?.[0].localDialoguePatch
    expect(patch).toMatchObject({
      episode: '02', scriptId: 601, episodeId: 41001, storyboardId: 101,
    })
    const display = result.subtitle_overlay?.resolved_srt
    if (display === undefined) throw Error('Repaired media is missing the derived subtitle')
    const sourceClock = subtitleClockPath(f.subtitle), displayClock = subtitleClockPath(display)
    expect(result.written).toContain(displayClock)
    expect(JSON.parse(await readFile(displayClock, 'utf8'))).toMatchObject({
      ...JSON.parse(await readFile(sourceClock, 'utf8')) as object, srt_sha256: await fileSha256(display),
    })
    const receipt = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(receipt?.delivery_inputs).toMatchObject({ subtitle_display: 'overlay', subtitle_sha256: await fileSha256(display) })
    expect(receipt?.input_files).toEqual(expect.arrayContaining(await Promise.all([sourceClock, displayClock]
      .map(async path => ({ path, sha256: await fileSha256(path) })))))
  }, 15_000)

  it.each(['resolved-overlay.srt', 'remove during source probe'] as const)(
    'keeps the prior output when the repaired subtitle clock disappears at %s', async (timing) => {
      const f = await reviewedProject(true)
      const originalSrt = await readFile(f.subtitle)
      const sourceClock = subtitleClockPath(f.subtitle)
      await writePlaceholder(f.output, 'older accepted delivery')
      const base = renderChannel(f)
      let overrides: Partial<RenderInput> = { sourceQaVerifier: f.verifier }
      if (timing === 'resolved-overlay.srt') {
        const subtitlePlan = join(f.project, 'repaired-overlay.json')
        await writePlaceholder(subtitlePlan, '{"schema_version":1,"decisions":[]}')
        publication.removeClock = sourceClock
        publication.removeClockAfter = timing
        overrides = { ...overrides, subtitlePlan }
      } else {
        const source = join(f.paths.videoDir, shotFileName(2))
        const channel = { run: async (command: string, args: readonly string[]) => {
          const result = await base.channel.run(command, args)
          if (command === 'ffprobe' && args.at(-1) === source) await rm(sourceClock)
          return result
        } }
        overrides = { ...overrides, toolkit: toolkit({ ...base, channel }), settings: { ...settings, normalizeSubtitleText: true } }
      }
      await expect(render(f, base, false, undefined, overrides)).rejects
        .toHaveProperty('code', 'SOURCE_DIALOGUE_PATCH_SUBTITLE_CLOCK_REQUIRED')
      expect(await readFile(f.output, 'utf8')).toBe('older accepted delivery')
      expect(await readFile(f.subtitle)).toEqual(originalSrt)
      expect(base.calls.some(call => call.command === 'ffmpeg')).toBe(false)
      await expect(readFile(sourceRecordPathFor(f.output))).rejects.toHaveProperty('code', 'ENOENT')
    })

  it.each(['music', 'none'] as const)('binds actual %s music mode and consumed evidence in the normal render receipt', async (mode) => {
    const prepared = await preparedProject(), channel = renderChannel(prepared, { resume: true })
    const bgmPlan = join(prepared.project, 'bgm-plan.json'), bgmGeneration = join(prepared.project, 'bgm.generation.json')
    const mixProfile = join(prepared.project, 'mix.json')
    await Promise.all([
      writePlaceholder(join(prepared.project, 'project_config.json'),
        JSON.stringify({ project_bible: { delivery: { audio: { require_music_decision: true } } } })),
      writePlaceholder(bgmPlan, JSON.stringify({ episodes: [{ episode: '02', body_duration_seconds: 114.733332,
        music_decision: mode, decision_reason: 'scene reasons', segments: mode === 'none' ? [] : [{
          track: 'theme', source: prepared.bgm, start_seconds: 0, end_seconds: 114.733332,
        }] }] })),
      writePlaceholder(mixProfile, JSON.stringify({ schema_version: 1, mode: mode === 'none' ? 'no_bgm' : 'legacy',
        analysis_window_ms: 100, music_gain: 0.3 })),
      ...(mode === 'none' ? [] : [writePlaceholder(bgmGeneration, '{"method":"compose"}')]),
    ])
    const rendered = await runDramaRender({ method: 'render', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, lastShot: 2, bgm: prepared.bgm, bgmPlan, bgmGeneration, mixProfile,
      endingAudio: prepared.endingAudio, endingEffect: prepared.endingEffect, output: prepared.output, resume: true,
    }, { ...settings, channel: channel.channel })
    const record = await readSourceRecord(sourceRecordPathFor(rendered.output))
    expect(record?.delivery_inputs?.music).toEqual({ mode, gain: mode === 'none' ? 0 : 0.3, plan_path: bgmPlan,
      ...(mode === 'none' ? {} : { bed_path: prepared.bgm, generation_path: bgmGeneration }),
    })
    expect(record?.input_files).toContainEqual({ path: bgmPlan, sha256: await fileSha256(bgmPlan) })
    expect(record?.input_files?.some(file => file.path === bgmGeneration)).toBe(mode === 'music')
    expect(channel.calls.some(call => call.args.includes(prepared.bgm))).toBe(mode === 'music')
  })

  it('allocates a different candidate when the source subtitles change and reuses the new one on replay', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true })
    const first = await render(prepared, channel, false, undefined, { resume: true })
    const initial = await readFile(sourceRecordPathFor(first.output), 'utf8')
    await writePlaceholder(prepared.subtitle, srtDocument([{ start: '00:00:02,680', end: '00:00:03,580', text: '修订' }]))
    const second = await render(prepared, channel, false, undefined, { resume: true })
    expect(second.ok).toBe(true)
    expect(second.output).not.toBe(first.output)
    expect(await readFile(sourceRecordPathFor(first.output), 'utf8')).toBe(initial)
    const next = await render(prepared, channel, false, undefined, { resume: true })
    expect(next).toMatchObject({ ok: true, output: second.output, written: [] })
  })

  it('preserves an older resume receipt without archive evidence and returns a stageable candidate', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true })
    const first = await render(prepared, channel, false, undefined, { resume: true })
    const oldPath = sourceRecordPathFor(first.output)
    const record = await readSourceRecord(oldPath)
    if (record === undefined) throw new Error('Fixture did not produce a render receipt')
    const { delivery_inputs: _inputs, input_files: _files, ...legacy } = record
    const unchanged = JSON.stringify(legacy)
    await writePlaceholder(oldPath, unchanged)

    const next = await render(prepared, channel, false, undefined, { resume: true })
    expect(next.output).not.toBe(first.output)
    expect(await readFile(oldPath, 'utf8')).toBe(unchanged)
    expect(await readSourceRecord(sourceRecordPathFor(next.output))).toMatchObject({
      delivery_inputs: record.delivery_inputs, input_files: record.input_files,
    })
    const resumed = await render(prepared, channel, false, undefined, { resume: true })
    expect(resumed).toMatchObject({ output: next.output, written: [] })
  })

  it('preserves a torn output and a candidate whose receipt is bound to another episode', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(prepared.output, 'surviving output from a torn prior publication')
    const first = await render(prepared, channel, false, undefined, { resume: true })
    expect(first.output).not.toBe(prepared.output)
    expect(await readFile(prepared.output, 'utf8')).toBe('surviving output from a torn prior publication')
    const firstRecordPath = sourceRecordPathFor(first.output)
    const mismatched = { ...await readSourceRecord(firstRecordPath), episode: '03' }
    await writePlaceholder(firstRecordPath, JSON.stringify(mismatched))
    const next = await render(prepared, channel, false, undefined, { resume: true })
    expect(next.output).not.toBe(first.output)
    expect(await readFile(firstRecordPath, 'utf8')).toBe(JSON.stringify(mismatched))
    expect(await readFile(first.output, 'utf8')).toBe('media')
  })

  it('refuses an external output before media commands or writing an overlay', async () => {
    const prepared = await preparedProject()
    const external = await tempProject()
    temporary.push(external)
    const output = join(external, 'final.mp4')
    await writePlaceholder(output, 'external media')
    const channel = renderChannel(prepared, { resume: true })
    await expect(render(prepared, channel, false, undefined, {
      output, resume: true, subtitlePlan: join(prepared.project, 'missing-overlay.json'),
    })).rejects.toThrow('输出必须位于项目目录内')
    expect(channel.calls).toEqual([])
    expect(await readFile(output, 'utf8')).toBe('external media')
  })

  it.each([1, undefined])('renders no_bgm with profile gain %s and project fallback without opening music or replacing output', async (originalGain) => {
    const prepared = await preparedProject()
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { audio: { master_gain: 0.7, bgm_gain: 0.1 } } },
    }))
    await rm(prepared.bgm)
    const profile = join(prepared.project, 'audio', 'no-music.json')
    await writePlaceholder(profile, JSON.stringify({ schema_version: 1, mode: 'no_bgm',
      ...(originalGain === undefined ? {} : { original_gain: originalGain }), analysis_window_ms: 100 }))
    const channel = renderChannel(prepared)
    const subtitlePlan = join(prepared.project, 'subtitle-plan.json')
    await writePlaceholder(subtitlePlan, JSON.stringify({ schema_version: 1, decisions: [] }))
    const report = await runDramaRender({ method: 'render', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, subtitlePlan, lastShot: 2,
      mixProfile: profile, bgmPlan: join(prepared.project, 'missing-plan.json'),
      endingAudio: prepared.endingAudio, endingEffect: prepared.endingEffect, output: prepared.output },
    { ...settings, channel: channel.channel })
    expect(report.audio_mix).toMatchObject({ mode: 'no_bgm', original_audio: prepared.paths.masterAudio,
      music_audio: '', music_stem: '', detector: 'none' })
    expect(report.bgm_plan.path).toBe('')
    expect(report.subtitle_overlay?.plan_path).toBe(subtitlePlan)
    expect(report.written).toContain(report.subtitle_overlay?.resolved_srt)
    expect(report.render_preview?.audio).toMatchObject({ master_gain: originalGain ?? 0.7, bgm_gain: 0,
      bgm_path: '', bgm_plan_path: '' })
    expect(report.warnings.join('\n')).not.toContain('尚未提供 BGM')
    expect(report.warnings.join('\n')).not.toContain('未提供 bgm_plan')
    expect(channel.calls.some(call => call.args.includes(prepared.bgm))).toBe(false)
    const final = channel.calls.find(call => call.args.includes('-filter_complex') && call.args.includes('aac'))
    expect(final?.args[final.args.indexOf('-filter_complex') + 1]).not.toContain('sidechaincompress')
    const before = await readFile(prepared.output)
    await expect(render(prepared, renderChannel(prepared), false, undefined, { mixProfile: profile }))
      .rejects.toThrow('不会覆盖')
    expect(await readFile(prepared.output)).toEqual(before)
  })

  it('rejects missing music unless the explicit audio profile selects no_bgm', async () => {
    const prepared = await preparedProject()
    const { bgm: _bgm, ...withoutMusic } = prepared
    await expect(render(withoutMusic, renderChannel(prepared))).rejects.toThrow('需要 bgm')
  })

  it('publishes separate music stems and original-sound gains through the renderer method', async () => {
    const prepared = await preparedProject(), channel = renderChannel(prepared)
    const mixProfile = join(prepared.project, 'mix.json')
    await writePlaceholder(mixProfile, JSON.stringify({ schema_version: 1, mode: 'legacy',
      analysis_window_ms: 100, original_gain: 0.8, music_gain: 0.2 }))
    const report = await runDramaRender({ method: 'render', project: prepared.project, episode: 2,
      timeline: prepared.timeline, subtitleSrt: prepared.subtitle, lastShot: 2, mixProfile,
      bgm: prepared.bgm, endingAudio: prepared.endingAudio, endingEffect: prepared.endingEffect, output: prepared.output },
    { ...settings, channel: channel.channel })
    expect(report.audio_mix).toMatchObject({ mode: 'legacy', music_audio: prepared.bgm,
      music_stem: join(prepared.project, 'export/ep02.music-stem.wav') })
    expect(await readFile(report.audio_mix!.music_stem, 'utf8')).toBe('media')
    expect(await readFile(prepared.output, 'utf8')).toBe('muxed media')
    expect(report.written).toContain(report.audio_mix!.music_stem)
  })

  it.each(['output', 'stem'])('preserves a concurrent %s publication and rolls back only its own new links', async (conflict) => {
    const prepared = await preparedProject(), mixProfile = join(prepared.project, 'mix.json')
    await writePlaceholder(mixProfile, JSON.stringify({ schema_version: 1, mode: 'legacy', analysis_window_ms: 100 }))
    publication.target = conflict === 'output' ? prepared.output : join(prepared.project, 'export/ep02.music-stem.wav')
    await expect(render(prepared, renderChannel(prepared), false, undefined, { mixProfile })).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(publication.target, 'utf8')).toBe('concurrent publication')
    if (conflict === 'stem') await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(prepared.paths.masterAudio, 'utf8')).toBe('master')
  })

  it('refuses an animation timeline marking an included ending before media commands', async () => {
    const prepared = await preparedProject()
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'animation_3d' } }))
    await writePlaceholder(prepared.timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 5_050_000 },
      { shot: 2, startUs: 5_050_000, durationUs: 109_683_332 },
    ], 112.733332))
    const channel = renderChannel(prepared)
    await expect(render(prepared, channel)).rejects.toThrow('仅保留正片镜头')
    expect(channel.calls).toEqual([])
  })

  it('renders 3D without ending assets, a stale ending, tail extraction, or watermark', async () => {
    const prepared = await preparedProject()
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: 'animation_3d' } }))
    await rm(prepared.endingAudio)
    await rm(prepared.endingEffect)
    await writePlaceholder(join(prepared.paths.cacheDir, 'ending.mp4'), 'stale ending')
    const channel = renderChannel(prepared, { durationSeconds: 114.733332 })
    const input = {
      toolkit: toolkit(channel), settings, project: prepared.project, episode: '02',
      timelinePath: prepared.timeline, subtitleSrt: prepared.subtitle, lastShot: 2, bgm: prepared.bgm,
      output: prepared.output, force: false,
    }
    const report = await renderEpisode(input)
    expect(report.ok).toBe(true)
    expect(report.expected_duration_seconds).toBe(114.733332)
    expect(report.tail_frame.path).toBe('')
    expect(report.warnings).toEqual([
      expect.stringContaining('未提供 bgm_plan'), expect.stringContaining('SRT 不携带字体样式'),
    ])
    const commands = channel.calls.flatMap(call => call.args).join(' ')
    expect(commands).not.toContain('ending_audio')
    expect(commands).not.toContain('ending_effect')
    expect(commands).not.toContain('-sseof')
    expect(commands).not.toContain('framemd5')
    expect(commands).toContain('amix=inputs=2')
    expect(commands).not.toContain('[3:a]')
    expect(await readFile(join(prepared.paths.cacheDir, 'concat.txt'), 'utf8')).not.toContain('ending.mp4')
    expect(await readFile(join(prepared.paths.cacheDir, 'display.ass'), 'utf8')).not.toContain('Watermark')
  })

  it('retains the prior delivery and refuses a cache identity when a selected source changes during encoding', async () => {
    const prepared = await preparedProject()
    await writePlaceholder(prepared.output, 'previous delivery')
    const source = join(prepared.paths.videoDir, 'shot_001.mp4')
    const cached = join(prepared.paths.cacheDir, 'shot_001.mp4')
    const base = renderChannel(prepared)
    const channel: ReturnType<typeof stubChannel> = { calls: base.calls, channel: {
      async run(command, args) {
        const outcome = await base.channel.run(command, args)
        if (args.at(-1) === cached) await writePlaceholder(source, 'replacement generation')
        return outcome
      },
    } }
    await expect(render(prepared, channel)).rejects.toThrow('编码期间源视频发生变化')
    expect(await readFile(prepared.output, 'utf8')).toBe('previous delivery')
    await expect(readFile(`${cached}.identity`)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(`${prepared.output}.source-record.json`)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(channel.calls.some(call => call.args.includes('-movflags'))).toBe(false)
  })
  it.each(['source', 'ending', 'subtitled'])('keeps the old delivery when a %s ban arrives during final mux', async (kind) => {
    const prepared = await preparedProject()
    await writePlaceholder(prepared.output, 'previous delivery')
    const { runDramaVideo } = await import('../src/video.ts')
    const base = renderChannel(prepared)
    const channel: ReturnType<typeof stubChannel> = { calls: base.calls, channel: {
      async run(command, args) {
        const result = await base.channel.run(command, args)
        if (args.at(-1) === join(prepared.paths.cacheDir, 'ending.mp4')) {
          await writePlaceholder(join(prepared.paths.cacheDir, 'ending.mp4'), 'distinct ending')
        }
        if (args.at(-1) === join(prepared.paths.cacheDir, 'subtitled.mp4')) {
          await writePlaceholder(join(prepared.paths.cacheDir, 'subtitled.mp4'), 'distinct subtitled')
        }
        if (args.includes('-movflags')) {
          await runDramaVideo({ method: 'ban', project: prepared.project,
            video: kind === 'source' ? join(prepared.paths.videoDir, 'shot_001.mp4')
              : join(prepared.paths.cacheDir, `${kind}.mp4`), labels: ['人物对调'] })
        }
        return result
      },
    } }
    await expect(render(prepared, channel)).rejects.toThrow('人物对调')
    expect(await readFile(prepared.output, 'utf8')).toBe('previous delivery')
  })

  it('rechecks user bans before final mux when a ban arrives during encoding', async () => {
    const prepared = await preparedProject()
    const { runDramaVideo } = await import('../src/video.ts')
    const base = renderChannel(prepared)
    const channel: ReturnType<typeof stubChannel> = { calls: base.calls, channel: {
      async run(command, args) {
        const result = await base.channel.run(command, args)
        if (args.at(-1)?.endsWith('subtitled.mp4')) {
          await runDramaVideo({ method: 'ban', project: prepared.project,
            video: join(prepared.paths.videoDir, 'shot_001.mp4'), labels: ['字幕错误'] })
        }
        return result
      },
    } }
    await expect(render(prepared, channel)).rejects.toThrow('字幕错误')
    expect(channel.calls.some(call => call.args.at(-1) === prepared.output)).toBe(false)
  })

  it('refuses a directly banned encoded cache before reusing it', async () => {
    const prepared = await preparedProject()
    await render(prepared, renderChannel(prepared))
    const { runDramaVideo } = await import('../src/video.ts')
    await runDramaVideo({ method: 'ban', project: prepared.project,
      video: join(prepared.paths.cacheDir, 'shot_001.mp4'), labels: ['缓存字幕错误'] })
    await expect(render(prepared, renderChannel(prepared))).rejects.toThrow('缓存字幕错误')
  })

  it('refuses a banned prepared copy even when its encoded cache already exists', async () => {
    const prepared = await preparedProject()
    await render(prepared, renderChannel(prepared))
    const { fileSha256 } = await import('../src/cache.ts')
    const source = join(prepared.paths.videoDir, 'shot_001.mp4')
    await writePlaceholder(join(prepared.project, 'video-bans.json'), JSON.stringify({ version: 1, videos: [{
      sha256: await fileSha256(source), video: source, labels: ['人物对调'], reason: '用户禁用',
      banned: true, updated_at: new Date().toISOString(),
    }] }))
    const channel = renderChannel(prepared)
    await expect(render(prepared, channel)).rejects.toThrow('人物对调')
    expect(channel.calls).toEqual([])
    const { runDramaVideo } = await import('../src/video.ts')
    await runDramaVideo({ method: 'unban', project: prepared.project, video: source })
    expect((await render(prepared, renderChannel(prepared))).reused_shots).toEqual([1, 2])
    await runDramaVideo({ method: 'ban', project: prepared.project, video: source, labels: ['人物对调'] })
    await writePlaceholder(source, 'new generation at the same path')
    const replacement = await render(prepared, renderChannel(prepared))
    expect(replacement.ok).toBe(true)
    expect(replacement.encoded_shots).toEqual([1])
    expect(replacement.not_checked).toContain('content_review')
  })

  it('encodes every body clip, rebuilds the ending, burns the subtitle, and reports the delivery', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared)
    const report = await render(prepared, channel)

    expect(report.ok).toBe(true)
    expect(report.encoder).toBe('h264_nvenc')
    expect(report.gpu_requested).toBe(true)
    expect(report.gpu_used).toBe(true)
    expect(report.encoder_fallback_reason).toBe('')
    expect(report.encoded_shots).toEqual([1, 2])
    expect(report.reused_shots).toEqual([])
    expect(report.tail_frame).toEqual({
      path: join(prepared.paths.cacheDir, 'last_video_tail_frame.png'),
      frame_md5: 'tail',
      sequential_tail_md5: 'tail',
      from_sequential_decode: false,
      matches_sequential_tail: true,
    })
    expect(report.media.duration_seconds).toBe(116.733332)
    expect(report.media.bitrate_bps).toBe(27_000_000)
    expect(report.body_end_seconds).toBe(114.733332)
    expect(report.expected_duration_seconds).toBe(116.733332)
    expect(report.clips).toEqual([
      { shot: 1, source: join(prepared.paths.videoDir, 'shot_001.mp4'), start_us: 0, duration_us: 5_050_000 },
      { shot: 2, source: join(prepared.paths.videoDir, 'shot_002.mp4'), start_us: 5_050_000, duration_us: 109_683_332 },
    ])
    expect(report.written).toEqual([prepared.output, `${prepared.output}.source-record.json`,
      prepared.paths.renderLog])
    expect(report.log_path).toBe(prepared.paths.renderLog)
    expect(report.failures).toEqual([])
    expect(await sizeOf(prepared.output)).toBe(5)

    const log = await readFile(prepared.paths.renderLog, 'utf8')
    expect(log).toContain('encoder=h264_nvenc gpu_requested=true gpu_used=true')
    expect(log).toContain('encoder_fallback_reason=(none)')
    expect(log).toContain('encoded_shots=1,2 reused_shots=(none)')
    expect(log).toContain('check duration ok')
    expect(log).toContain(`output=${prepared.output}`)

    const concat = await readFile(join(prepared.paths.cacheDir, 'concat.txt'), 'utf8')
    expect(concat).toBe([
      `file '${join(prepared.paths.cacheDir, 'shot_001.mp4').split('\\').join('/')}'`,
      'duration 5.050000',
      `file '${join(prepared.paths.cacheDir, 'shot_002.mp4').split('\\').join('/')}'`,
      'duration 109.683333',
      `file '${join(prepared.paths.cacheDir, 'ending.mp4').split('\\').join('/')}'`,
      '',
    ].join('\n'))
    // Without a verified clock the clips are still cut on absolute delivery frames, not on rounded seconds.
    const encodedFrames = channel.calls.filter(call => call.args.includes('-an') && call.args.includes('-frames:v')
      && call.args.some(arg => arg.startsWith(prepared.paths.videoDir)))
      .map(call => call.args[call.args.indexOf('-frames:v') + 1])
    expect(encodedFrames).toEqual(['303', '6581'])

    const burn = channel.calls.find(call => call.args.includes('-vf')
      && (call.args[call.args.indexOf('-vf') + 1] ?? '').startsWith('scale=2880'))
    const burnFilter = burn?.args[burn.args.indexOf('-vf') + 1] ?? ''
    const escapedAss = join(prepared.paths.cacheDir, 'display.ass').split('\\').join('/').replace(/:/g, '\\:')
    expect(burnFilter).toContain(`ass='${escapedAss}'`)
    expect(burnFilter).toContain("fontsdir='C\\:/Windows/Fonts'")
    // The burn chain ends on the rate filter, so nothing after the subtitles can
    // anchor the picture back to the source frame rate.
    expect(burnFilter.endsWith('scale=1440:2560:flags=lanczos,tpad=stop_mode=clone:stop_duration=0.016666667,fps=60')).toBe(true)
    expect(await readFile(join(prepared.paths.cacheDir, 'display.ass'), 'utf8')).toContain('内容由AI生成')

    const mux = channel.calls.find(call => call.args.includes('+faststart'))
    expect(mux?.args.slice(0, 4)).toEqual(['-y', '-v', 'error', '-i'])
    expect(mux?.args[mux.args.indexOf('-filter_complex') + 1] ?? '')
      .toContain('alimiter=limit=0.95:level=false:latency=1[a]')
    expect(mux?.args.slice(mux.args.indexOf('-movie_timescale'), mux.args.indexOf('-movie_timescale') + 2))
      .toEqual(['-movie_timescale', '48000'])
    expect(mux?.args).toContain('+faststart')
    expect(mux?.args.at(-1)).toContain('.drama-render-')
    expect(mux?.args.at(-1)).not.toBe(prepared.output)
  })

  it('uses the actual silent picture count when its final burn differs by one frame', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, { pictureFrameAdjustment: -1 })
    await render(prepared, channel)
    const mux = channel.calls.find(call => call.args.includes('+faststart'))
    const graph = mux?.args[mux.args.indexOf('-filter_complex') + 1]
    expect(graph).toContain('atrim=end_sample=5602400,alimiter')
    expect(graph).toContain('adelay=delays=5507200S:all=1')
  })

  it.each(['verified', 'unavailable source frame'] as const)(
    'binds the mux audio clock to actual picture with %s delivery planning', async (scenario) => {
      const f = await preparedProject()
      const clipDuration = scenario === 'verified' ? 1_000_000 : 1_008_333
      await writeFile(f.timeline, timelineJson([{ shot: 1, startUs: 0, durationUs: clipDuration },
        { shot: 2, startUs: clipDuration, durationUs: clipDuration }], clipDuration * 2 / 1_000_000))
      await writeFile(f.subtitle, srtDocument([{ start: '00:00:00,100', end: '00:00:00,500', text: '台词' }]))
      const channel = deliveryClockChannel(f, scenario)
      const first = await render(f, channel, false, undefined, { resume: true })
      expect(first.ok).toBe(true)
      const record = await readSourceRecord(sourceRecordPathFor(first.output))
      const mux = channel.calls.find(call => call.args.includes('+faststart'))
      const graph = mux?.args[mux.args.indexOf('-filter_complex') + 1]
      const seek = channel.calls.find(call => call.args.includes('-sseof'))
      const tailSource = seek?.args[seek.args.indexOf('-i') + 1]
      if (scenario === 'unavailable source frame') {
        expect(channel.clocks).toEqual([])
        expect(tailSource).toBe(join(f.paths.videoDir, 'shot_002.mp4'))
        expect(record?.delivery_inputs).not.toHaveProperty('picture_clock')
        expect(graph).toContain('atrim=end_sample=192800,alimiter')
        expect(graph).toContain('adelay=delays=96800S:all=1')
        return
      }
      expect(channel.clocks.map(({ path, frames }) => [basename(path), frames])).toEqual([
        ['shot_001.mp4', 60], ['shot_002.mp4', 60], ['ending.mp4', 120], ['base.mp4', 240], ['output.mp4', 240],
      ])
      expect(tailSource).toBe(channel.clocks[1]?.path)
      expect(record?.delivery_inputs?.picture_clock).toMatchObject({ fps: 60, body_end_frame: 120, total_frames: 240 })
      expect(graph).toContain('atrim=end_sample=192000,alimiter')
      expect(graph).toContain('adelay=delays=96000S:all=1')
      const next = await render(f, channel, false, undefined, { resume: true })
      expect(next).toMatchObject({ ok: true, output: first.output, written: [] })
      expect(channel.clocks.at(-1)).toMatchObject({ path: f.output, frames: 240 })
      expect(channel.calls.filter(call => call.args.includes('+faststart'))).toHaveLength(1)
    })

  it.each([
    ['short ending', 'RENDER_FRAME_CLOCK'], ['missing burned video', 'RENDER_AUDIO_CLOCK'],
    ['short burn', 'RENDER_FRAME_CLOCK'], ['output changed', 'RENDER_FRAME_CLOCK'],
  ] as const)('keeps an existing delivery when a resume render finds %s', async (scenario, expectedCode) => {
    const f = await preparedProject()
    await writeFile(f.timeline, timelineJson([{ shot: 1, startUs: 0, durationUs: 1_000_000 },
      { shot: 2, startUs: 1_000_000, durationUs: 1_000_000 }], 2))
    await writePlaceholder(f.output, 'older accepted delivery')
    const channel = deliveryClockChannel(f, scenario)
    await expect(render(f, channel, false, undefined, { resume: true })).rejects.toHaveProperty('code', expectedCode)
    expect(await readFile(f.output, 'utf8')).toBe('older accepted delivery')
    expect((await readdir(dirname(f.output))).filter(path => path.endsWith('.mp4'))).toEqual([basename(f.output)])
    expect((await readdir(dirname(f.output))).filter(path => path.startsWith('.drama-render-'))).toEqual([])
  })

  it('records the GPU probe failure and reports the CPU encoder it fell back to', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared, { gpu: false }))
    expect(report.encoder).toBe('libx264')
    expect(report.gpu_used).toBe(false)
    expect(report.encoder_fallback_reason).toBe('h264_nvenc 探测失败（退出码 1）：Cannot load nvcuda.dll')
    expect(await readFile(prepared.paths.renderLog, 'utf8')).toContain('Cannot load nvcuda.dll')
  })

  it('reuses the cached clips on a second run and re-encodes them when forced', async () => {
    const prepared = await preparedProject()
    const first = await render(prepared, renderChannel(prepared))
    expect(first.encoded_shots).toEqual([1, 2])

    const second = await render(prepared, renderChannel(prepared))
    expect(second.reused_shots).toEqual([1, 2])
    expect(second.encoded_shots).toEqual([])
    expect(second.summary).toEqual({ shots: 2, encoded: 0, reused: 2, checks: 5, failed_checks: 0, warnings: 2 })

    const forced = await render(prepared, renderChannel(prepared), true)
    expect(forced.encoded_shots).toEqual([1, 2])
    expect(forced.reused_shots).toEqual([])
  })

  it('invalidates cached pictures when selected source bytes change', async () => {
    const prepared = await preparedProject()
    await render(prepared, renderChannel(prepared))
    await writePlaceholder(join(prepared.paths.videoDir, 'shot_001.mp4'), 'clean replacement')
    const report = await render(prepared, renderChannel(prepared))
    expect(report.encoded_shots).toEqual([1])
    expect(report.reused_shots).toEqual([2])
  })

  it('does not reuse a partial cache after a failed forced encode', async () => {
    const prepared = await preparedProject()
    await render(prepared, renderChannel(prepared))
    const broken = stubChannel([
      // The ending checks run before the encode, so the failure has to be the encode itself.
      probeHandler({ [prepared.endingEffect]: { durationSeconds: 1.02 },
        [join(prepared.paths.videoDir, 'shot_001.mp4')]: { video: {} },
        [join(prepared.paths.videoDir, 'shot_002.mp4')]: { video: {} } }),
      call => (call.args.includes('lavfi') ? {} : undefined),
      call => (call.command === 'ffmpeg' ? { code: 1, stderr: 'encode interrupted', after: async () => {
        await writePlaceholder(call.args.at(-1) ?? '', 'partial')
      } } : undefined),
    ])
    await expect(render(prepared, broken, true)).rejects.toThrow('encode interrupted')
    const report = await render(prepared, renderChannel(prepared))
    expect(report.encoded_shots).toEqual([1])
    expect(report.reused_shots).toEqual([2])
  })

  it('invalidates cached pictures when durations or encoder arguments change', async () => {
    const prepared = await preparedProject()
    await render(prepared, renderChannel(prepared))
    await writePlaceholder(prepared.timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 6_050_000 },
      { shot: 2, startUs: 6_050_000, durationUs: 108_683_332 },
    ], 114.733332))
    expect((await render(prepared, renderChannel(prepared))).encoded_shots).toEqual([1, 2])
    expect((await render(prepared, renderChannel(prepared, { gpu: false }))).encoded_shots).toEqual([1, 2])
  })

  it('reports optional BGM segments and repeated sequences as advice, not listening approval', async () => {
    const prepared = await preparedProject()
    const bgmPlan = join(prepared.project, 'bgm-plan.json')
    const segments = [{ track: 'song', source: prepared.bgm, start_seconds: 0, end_seconds: 114.733332, reason: 'quiet scene' }]
    await writePlaceholder(bgmPlan, JSON.stringify({ episodes: [
      { episode: '02', body_duration_seconds: 114.733332, segments },
      { episode: '03', body_duration_seconds: 114.733332, segments },
    ] }))
    const report = await render(prepared, renderChannel(prepared), false, bgmPlan)
    expect(report.bgm_plan).toMatchObject({ path: bgmPlan, segments, repeated_sequence_episodes: ['03'] })
    expect(report.bgm_plan.bed_sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(report.bgm_plan.intended_use).toBe('unknown')
    expect(report.bgm_plan.segments[0]?.license_info).toMatchObject({ status: 'unknown', commercial_use: 'unknown' })
    expect(report.bgm_plan.license_records[0]?.warnings).toContain('音乐授权信息未知或不完整；不能据此认定已获使用授权。')
    expect(report.not_checked).toContain('bgm_listening')
    expect(report.not_checked).not.toContain('bgm_plan')
    expect(report.ok).toBe(true)
  })

  it('rejects BGM plans with out-of-bounds segments before any encode', async () => {
    const prepared = await preparedProject()
    const bgmPlan = join(prepared.project, 'bgm-plan.json')
    await writePlaceholder(bgmPlan, JSON.stringify({ episodes: [
      { episode: '02', body_duration_seconds: 114.733332,
        segments: [{ track: 'song', source: prepared.bgm, start_seconds: 2, end_seconds: 120, reason: 'quiet scene' }] },
    ] }))
    const channel = renderChannel(prepared)
    await expect(render(prepared, channel, false, bgmPlan)).rejects.toThrow('BGM')
    expect(channel.calls).toHaveLength(0)
  })

  it('reports unchecked QA independently of a successful render', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared))
    expect(report.ok).toBe(true)
    expect(report.not_checked).toEqual(expect.arrayContaining([
      'black_frames', 'silence', 'subtitle_bounds', 'speech_alignment', 'embedded_subtitles', 'bgm_listening',
    ]))
  })

  it('reports a delivery below the bitrate floor instead of refusing to hand it back', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared, { bitRateBps: 4_000_000 }))
    expect(report.ok).toBe(false)
    expect(report.failures).toHaveLength(1)
    expect(report.failures[0]).toContain('bitrate_floor')
    expect(report.failures[0]).toContain('修法：')
    expect(report.output).toBe(prepared.output)
    expect(report.summary.failed_checks).toBe(1)
  })

  it('reports zeroes when the delivered file turns out to have no stream at all', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared, { deliveredHasStreams: false }))
    expect(report.media).toEqual({
      duration_seconds: 116.733332,
      size_bytes: 400_000_000,
      bitrate_bps: 27_000_000,
      video_codec: '',
      width: 0,
      height: 0,
      fps: 0,
      has_audio: false,
      audio_codec: '',
      audio_sample_rate: 0,
    })
    expect(report.ok).toBe(false)
    expect(report.failures.map(failure => failure.split(':')[0]))
      .toEqual(['video_stream', 'frame_rate', 'audio_stream'])
  })

  it('warns when the seeked frame had to be replaced by a sequential decode', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared, { imageHashes: ['wrong', 'tail'] }))
    expect(report.ok).toBe(true)
    expect(report.tail_frame.from_sequential_decode).toBe(true)
    expect(report.warnings).toEqual([
      expect.stringContaining('未提供 bgm_plan'), expect.stringContaining('SRT 不携带字体样式'),
      expect.stringContaining('已改用顺序解码的最后一帧'),
    ])
    expect(report.summary.warnings).toBe(3)
  })

  it('fails loud when the episode master is missing', async () => {
    const prepared = await preparedProject()
    await writePlaceholder(prepared.paths.masterAudio, '')
    await expect(render(prepared, renderChannel(prepared))).rejects.toThrow('整集原声 master是空文件')
  })

  it('fails loud when a shot was never prepared', async () => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared)
    await expect(renderEpisode({
      toolkit: toolkit(channel),
      settings,
      project: prepared.project,
      episode: '02',
      timelinePath: prepared.timeline,
      subtitleSrt: prepared.subtitle,
      lastShot: 3,
      bgm: prepared.bgm,
      endingAudio: prepared.endingAudio,
      endingEffect: prepared.endingEffect,
      output: prepared.output,
      force: false,
    })).rejects.toThrow('时间线里 shot <= 3 的镜头有 2 个')
  })

  it('fails loud when the BGM is missing', async () => {
    const prepared = await preparedProject()
    await expect(renderEpisode({
      toolkit: toolkit(renderChannel(prepared)),
      settings,
      project: prepared.project,
      episode: '02',
      timelinePath: prepared.timeline,
      subtitleSrt: prepared.subtitle,
      lastShot: 2,
      bgm: join(prepared.project, 'audio', 'absent.mp3'),
      endingAudio: prepared.endingAudio,
      endingEffect: prepared.endingEffect,
      output: prepared.output,
      force: false,
    })).rejects.toThrow('BGM不存在或不可读')
  })

  it('fails loud when the ending sound is missing', async () => {
    const prepared = await preparedProject()
    await expect(renderEpisode({
      toolkit: toolkit(renderChannel(prepared)),
      settings,
      project: prepared.project,
      episode: '02',
      timelinePath: prepared.timeline,
      subtitleSrt: prepared.subtitle,
      lastShot: 2,
      bgm: prepared.bgm,
      endingAudio: join(prepared.project, 'audio', 'absent.mp3'),
      endingEffect: prepared.endingEffect,
      output: prepared.output,
      force: false,
    })).rejects.toThrow('片尾音不存在或不可读')
  })

  it('fails loud when the ending effect is missing', async () => {
    const prepared = await preparedProject()
    await expect(renderEpisode({
      toolkit: toolkit(renderChannel(prepared)),
      settings,
      project: prepared.project,
      episode: '02',
      timelinePath: prepared.timeline,
      subtitleSrt: prepared.subtitle,
      lastShot: 2,
      bgm: prepared.bgm,
      endingAudio: prepared.endingAudio,
      endingEffect: join(prepared.project, 'assets', 'absent.mp4'),
      output: prepared.output,
      force: false,
    })).rejects.toThrow('片尾特效不存在或不可读')
  })

  it('refuses a substituted ending effect before any encode', async () => {
    const prepared = await preparedProject()
    const substituted = join(prepared.project, 'assets', 'substituted.mp4')
    await writePlaceholder(substituted, 'some other ending')
    const channel = renderChannel(prepared)
    await expect(render(prepared, channel, false, undefined, { endingEffect: substituted }))
      .rejects.toThrow('片尾特效不是随包素材')
    expect(channel.calls).toEqual([])
  })

  it('refuses a substituted ending sound before any encode', async () => {
    const prepared = await preparedProject()
    const substituted = join(prepared.project, 'audio', 'substituted.mp3')
    await writePlaceholder(substituted, 'some other ending sound')
    const channel = renderChannel(prepared)
    await expect(render(prepared, channel, false, undefined, { endingAudio: substituted }))
      .rejects.toThrow('片尾音不是随包素材')
    expect(channel.calls).toEqual([])
  })

  it('fails loud when the timeline file does not exist', async () => {
    const prepared = await preparedProject()
    await expect(renderEpisode({
      toolkit: toolkit(renderChannel(prepared)),
      settings,
      project: prepared.project,
      episode: '02',
      timelinePath: join(prepared.project, 'editing', 'absent.json'),
      subtitleSrt: prepared.subtitle,
      lastShot: 2,
      bgm: prepared.bgm,
      endingAudio: prepared.endingAudio,
      endingEffect: prepared.endingEffect,
      output: prepared.output,
      force: false,
    })).rejects.toThrow()
  })

  it('falls back to the proved sequential tail when seek writes no file', async () => {
    const prepared = await preparedProject()
    const report = await render(prepared, renderChannel(prepared, { seekWrites: false }))
    expect(report.tail_frame.from_sequential_decode).toBe(true)
    expect(report.tail_frame.matches_sequential_tail).toBe(true)
    expect(report.warnings).toContain(
      'sseof 抽到的帧不是真实尾帧，已改用顺序解码的最后一帧作为片尾定格（见 tail_frame 字段）。',
    )
  })
})


it.each(['audio', 'effect'] as const)('requires the %s ending input at the direct render entry', async (missing) => {
  const prepared = await preparedProject(), channel = renderChannel(prepared)
  const input: RenderInput = { toolkit: toolkit(channel), settings, project: prepared.project, episode: '02',
    timelinePath: prepared.timeline, subtitleSrt: prepared.subtitle, lastShot: 2, bgm: prepared.bgm,
    ...(missing === 'audio' ? { endingEffect: prepared.endingEffect } : { endingAudio: prepared.endingAudio }),
    output: prepared.output, force: false }
  await expect(renderEpisode(input)).rejects.toThrow(missing === 'audio' ? '需要 endingAudio' : '需要 endingEffect')
  expect(channel.calls).toEqual([])
})

it.each(['photorealistic', 'animation_3d'] as const)('retains explicit source_once ending semantics for %s', async (medium) => {
  const prepared = await preparedProject()
  await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ project_bible: { visual_medium: medium } }))
  const channel = renderChannel(prepared, { durationSeconds: medium === 'photorealistic' ? 116.733332 : 114.733332 })
  const result = await render(prepared, channel, false, undefined, { settings: { ...settings, defaultEndingEffectFit: 'source_once' } })
  expect(result.ok, result.failures.join('\n')).toBe(true)
  if (medium === 'photorealistic') expect(result.ending_effect?.fit).toBe('source_once')
  else expect(result).not.toHaveProperty('ending_effect')
})
