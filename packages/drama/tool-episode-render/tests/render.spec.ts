/** `render`: the encode pipeline, its cache, its log, and the delivery verdict it returns. */

import { copyFile, cp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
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
  replaceRead: '', replaceReadAt: 1, reads: 0, removeClockAfter: '', removeClock: '',
  checkpointPath: '', checkpointFault: '' }))
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
    await actual.writeFile(...args)
    if (typeof args[0] === 'string' && publication.removeClock && basename(args[0]) === publication.removeClockAfter) {
      await actual.unlink(publication.removeClock)
    }
  }, copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
    if (String(args[0]) === publication.checkpointPath && publication.checkpointFault === 'restore') {
      throw Object.assign(new Error('Checkpoint copy denied'), { code: 'EACCES' })
    }
    await actual.copyFile(...args)
    if (String(args[0]) === publication.checkpointPath && publication.checkpointFault === 'restored media') {
      publication.replaceRead = String(args[1])
      publication.replaceReadAt = 2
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
    if ((publication.cleanupFailure && String(args[0]).endsWith('concat.txt'))
      || (publication.checkpointFault === 'cleanup' && String(args[0]) === publication.checkpointPath)) {
      throw Object.assign(new Error('Cache cleanup denied'), { code: 'EACCES' })
    }
    await actual.rm(...args)
  } }
})
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
    if (String(args[0]) === publication.replaceRead && ++publication.reads === publication.replaceReadAt) {
      actual.writeFileSync(publication.replaceRead, 'file replaced after validation')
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
  publication.replaceReadAt = 1
  publication.reads = 0
  publication.removeClockAfter = ''
  publication.removeClock = ''
  publication.checkpointPath = ''
  publication.checkpointFault = ''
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

function interruptedRenderChannel(prepared: Prepared, interrupted: string, media = 'media') {
  const base = renderChannel(prepared, { resume: true })
  return { ...base, channel: { run: async (command: string, args: readonly string[]) => {
    const target = args.at(-1) ?? ''
    if (command === 'ffmpeg' && basename(target) === interrupted) {
      await writeFile(target, 'unreadable partial')
      return { code: 1, stdout: '', stderr: 'render interrupted' }
    }
    const result = await base.channel.run(command, args)
    if (command === 'ffmpeg' && basename(target).startsWith('shot_') && result.code === 0) await writeFile(target, media)
    return result
  } } }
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

  it('binds source QA and external subtitle evidence for unattended delivery when the project has no strict flags', async () => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241 }))
    const capture = await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline,
      { ...settings, unattendedReview: true }, prepared.verifier)
    if (capture === undefined) throw new Error('Missing the captured source QA')
    prepared.verifier.mockClear()
    const scan = Object.assign(vi.fn(), { signal: new AbortController().signal })
    const result = await render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier,
      sourceSubtitleScan: scan, settings: { ...settings, strictSourcePreflight: true } })
    const receipt = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(receipt?.delivery_inputs).toMatchObject({ source_qa_sha256: capture.sourceQaSha256, subtitle_display: 'external' })
    expect(prepared.verifier).toHaveBeenCalledTimes(2)
    expect(scan).not.toHaveBeenCalled()
    for (const file of capture.files) expect(receipt?.input_files).toContainEqual(file)
  })

  it.each([false, true])('checks source assessments and diagnoses overlapping dialogue before encoding (duplicate: %s)', async (duplicate) => {
    const prepared = await reviewedProject(), channel = renderChannel(prepared, { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241 }))
    const reviewPath = join(prepared.project, 'reviews', 'ep02-p01.json')
    const review = JSON.parse(await readFile(reviewPath, 'utf8')) as { content_review: Record<string, unknown> }
    await writeFile(reviewPath, JSON.stringify({ ...review, content_review: {
      ...review.content_review, voice_and_speaker: 'unverified', av_sync: 'unverified',
    } }))
    const dialogue = '给我女儿买几件衣服'
    await writePlaceholder(prepared.subtitle, srtDocument([{ start: '00:00:01,680', end: '00:00:03,580', text: dialogue }]))
    const scan = Object.assign(vi.fn<NonNullable<RenderInput['sourceSubtitleScan']>>().mockImplementation(async (_root, path) => ({
      complete: true, ranges: [{ path: 'native-ocr.json', scan: { schema_version: 1, evidence_algorithm: 'decoded-pts-spatial-v2',
        path, source_version: 'current', duration_seconds: 5.05, interval: { start_seconds: 0, end_seconds: 5.05 },
        scan_status: 'complete', coverage: { failed_frame_count: 0, planned_frame_count: 1, processed_frame_count: 1,
          frame_interval_seconds: 0.5 }, frames: [{ timestamp_seconds: 2, image_height: 180, lines: duplicate
          ? [{ text: dialogue, bounding_box: { y: 124, height: 10 } }] : [] }] } }],
    })), { signal: new AbortController().signal })
    const result = render(prepared, channel, false, undefined, { resume: true, sourceQaVerifier: prepared.verifier,
      sourceSubtitleScan: scan, settings: { ...settings, strictSourcePreflight: true } })
    if (duplicate) {
      await expect(result).rejects.toMatchObject({ code: 'SOURCE_SUBTITLE_REPAIR_REQUIRED' })
      await expect(result).rejects.toThrow('镜头 1 / P1')
    } else {
      await expect(result).rejects.toMatchObject({ code: 'SOURCE_CONTENT_REVIEW_REQUIRED' })
      await expect(result).rejects.toThrow('待核字段为 voice_and_speaker、av_sync')
    }
    expect(scan).toHaveBeenCalledOnce()
    expect(channel.calls).toEqual([])
    expect(prepared.verifier).not.toHaveBeenCalled()
    await expect(readFile(prepared.output)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['ordinary', 'candidate', 'partial'] as const)('keeps an unreviewed %s render available for preview', async (mode) => {
    const prepared = await preparedProject()
    const channel = renderChannel(prepared, mode === 'partial' ? { durationSeconds: 7.05 } : { resume: true })
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241 }))
    await writeFile(prepared.paths.sources, JSON.stringify({ shots: [1, 2].map(shot => ({
      shot, package: shot, video: join(prepared.paths.videoDir, shotFileName(shot)),
    })) }))
    const scan = Object.assign(vi.fn().mockResolvedValue({ complete: true, ranges: [] }), { signal: new AbortController().signal })
    const result = await render(prepared, channel, false, undefined, {
      ...(mode === 'partial' ? { lastShot: 1 } : { resume: true }),
      ...(mode === 'candidate' ? { candidateOnly: true } : {}),
      ...(mode === 'ordinary' ? {} : { settings: { ...settings, strictSourcePreflight: true }, sourceSubtitleScan: scan }),
    })
    expect(result.ok).toBe(true)
    const record = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(record?.delivery_inputs?.source_qa_sha256).toBeUndefined()
    expect(scan).toHaveBeenCalledTimes(mode === 'ordinary' ? 0 : 1)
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

  it('refuses a resume input changed by the time the encoder has been selected', async () => {
    const p = await preparedProject(), channel = renderChannel(p, { resume: true })
    const changed = { ...channel, channel: { run: async (command: string, args: readonly string[]) => {
      if (command === 'ffmpeg' && args.includes('h264_nvenc') && args.includes('lavfi')) {
        await writeFile(join(p.paths.videoDir, 'shot_001.mp4'), 'replacement after capturing resume inputs')
      }
      return await channel.channel.run(command, args)
    } } }

    await expect(render(p, changed, false, undefined, { resume: true })).rejects.toThrow('续跑渲染期间输入已变化')
    await expect(readFile(sourceRecordPathFor(p.output))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(channel.calls.some(call => call.args.includes(join(p.paths.videoDir, 'shot_001.mp4')) && call.args.includes('-c:v'))).toBe(false)
  })

  it('re-encodes a shot when restoring its checkpoint raises an I/O error', async () => {
    const p = await preparedProject()
    await expect(render(p, interruptedRenderChannel(p, 'base.mp4'), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    publication.checkpointPath = join(p.paths.cacheDir, 'resume-shot_001.mp4')
    publication.checkpointFault = 'restore'

    const result = await render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true })

    expect(result).toMatchObject({ ok: true, encoded_shots: [1], reused_shots: [2] })
    expect(result.warnings).toContain('镜头 1 的续跑编码缓存不可用。')
    expect(await readFile(result.log_path, 'utf8')).toContain('shot_checkpoint_error=Error: Checkpoint copy denied')
  })

  it('rejects changed private media after restoring a valid checkpoint', async () => {
    const p = await preparedProject()
    await expect(render(p, interruptedRenderChannel(p, 'base.mp4'), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    publication.checkpointPath = join(p.paths.cacheDir, 'resume-shot_001.mp4')
    publication.checkpointFault = 'restored media'
    const checkpoint = await readFile(publication.checkpointPath)

    await expect(render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true }))
      .rejects.toThrow('核验期间续跑镜头缓存已变化')
    await expect(readFile(p.output)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(publication.checkpointPath)).resolves.toEqual(checkpoint)
  })

  it('returns the published candidate and retains a checkpoint if checkpoint cleanup fails', async () => {
    const p = await preparedProject()
    publication.checkpointPath = join(p.paths.cacheDir, 'resume-shot_001.mp4')
    publication.checkpointFault = 'cleanup'

    const result = await render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true })

    expect(result.ok).toBe(true)
    expect(result.warnings).toContain(`续跑候选已保存。中间文件保留在 ${publication.checkpointPath}。`)
    const retained = await readFile(`${publication.checkpointPath}.identity`, 'utf8')
    expect(retained.split('\n')[1]).toBe(await fileSha256(publication.checkpointPath))
    const receipt = await readSourceRecord(sourceRecordPathFor(result.output))
    expect(receipt?.output.sha256).toBe(await fileSha256(result.output))
  })

  it.each([
    { interrupted: 'shot_002.mp4', reused: [1], encoded: [2] },
    { interrupted: 'base.mp4', reused: [1, 2], encoded: [] },
    { interrupted: 'subtitled.mp4', reused: [1, 2], encoded: [] },
  ])('reuses only completed shots after interruption at $interrupted', async ({ interrupted, reused, encoded }) => {
    const p = await preparedProject()
    await expect(render(p, interruptedRenderChannel(p, interrupted), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    const checkpointFiles = (names: string[]) => names.filter(name => name.startsWith('resume-shot_'))
    expect(checkpointFiles(await readdir(p.paths.cacheDir)).sort()).toEqual(reused.flatMap(shot => [
      `resume-${shotFileName(shot)}`, `resume-${shotFileName(shot)}.identity`,
    ]))
    const retry = renderChannel(p, { resume: true })
    const result = await render(p, retry, false, undefined, { resume: true })
    expect(result).toMatchObject({ ok: true, reused_shots: reused, encoded_shots: encoded })
    expect(retry.calls.filter(call => call.command === 'ffmpeg' && call.args.includes('-frames:v'))
      .map(call => basename(call.args.at(-1) ?? '')).filter(name => name.startsWith('shot_')))
      .toEqual(encoded.map(shotFileName))
    expect(retry.calls.some(call => call.args.includes('concat'))).toBe(true)
    expect(retry.calls.some(call => call.args.at(-1)?.endsWith('subtitled.mp4'))).toBe(true)
    expect(checkpointFiles(await readdir(p.paths.cacheDir))).toEqual([])
  })

  it.each([
    { change: 'source', encoded: [1], reused: [2] },
    { change: 'cut', encoded: [1, 2], reused: [] },
    { change: 'encoder', encoded: [1, 2], reused: [] },
    { change: 'force', encoded: [1, 2], reused: [] },
  ])('checks the current $change before reusing interrupted shot encodes', async ({ change, encoded, reused }) => {
    const p = await preparedProject()
    await expect(render(p, interruptedRenderChannel(p, 'base.mp4'), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    if (change === 'source') await writeFile(join(p.paths.videoDir, 'shot_001.mp4'), 'replacement source')
    if (change === 'cut') await writeFile(p.timeline, timelineJson([
      { shot: 1, startUs: 0, durationUs: 6_050_000 },
      { shot: 2, startUs: 6_050_000, durationUs: 108_683_332 },
    ], 114.733332))
    const result = await render(p, renderChannel(p, { resume: true, gpu: change !== 'encoder' }),
      change === 'force', undefined, { resume: true })
    expect(result).toMatchObject({ ok: true, encoded_shots: encoded, reused_shots: reused })
  })

  it.each(['resume-shot_001.mp4', 'resume-shot_001.mp4.identity'])('re-encodes a shot with damaged checkpoint file %s', async (name) => {
    const p = await preparedProject()
    await expect(render(p, interruptedRenderChannel(p, 'base.mp4'), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    const damaged = join(p.paths.cacheDir, name)
    const bytes = await readFile(damaged)
    bytes[0] = bytes[0] === 0 ? 1 : 0
    await writeFile(damaged, bytes)
    const result = await render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true })
    expect(result).toMatchObject({ ok: true, encoded_shots: [1], reused_shots: [2] })
  })

  it('keeps a matching checkpoint when interrupted render attempts overlap', async () => {
    const p = await preparedProject()
    await Promise.all(['first media', 'second media'].map(async (media) => {
      await expect(render(p, interruptedRenderChannel(p, 'base.mp4', media), false, undefined, { resume: true }))
        .rejects.toThrow('render interrupted')
    }))
    const result = await render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true })
    expect(result).toMatchObject({ ok: true, encoded_shots: [], reused_shots: [1, 2] })
  })

  it('keeps a concurrent checkpoint replacement after publishing its own candidate', async () => {
    const p = await preparedProject()
    const enteredConcat = Promise.withResolvers<undefined>()
    const releaseConcat = Promise.withResolvers<undefined>()
    const original = renderChannel(p, { resume: true })
    const paused = { ...original, channel: { run: async (command: string, args: readonly string[]) => {
      if (command === 'ffmpeg' && args.includes('concat')) {
        enteredConcat.resolve(undefined)
        await releaseConcat.promise
      }
      return await original.channel.run(command, args)
    } } }
    const finishing = render(p, paused, false, undefined, { resume: true })
    try {
      await Promise.race([enteredConcat.promise, finishing])
      await expect(render(p, interruptedRenderChannel(p, 'base.mp4', 'concurrent variant'), true, undefined, { resume: true }))
        .rejects.toThrow('render interrupted')
    } finally {
      releaseConcat.resolve(undefined)
      await finishing
    }
    expect(await readFile(join(p.paths.cacheDir, 'resume-shot_001.mp4'), 'utf8')).toBe('concurrent variant')
    expect((await finishing).ok).toBe(true)
  })

  it('preserves a delivery using a checkpoint filename in the cache directory', async () => {
    const p = await preparedProject()
    const output = join(p.paths.cacheDir, 'resume-shot_001.mp4')
    const first = await render(p, renderChannel(p, { resume: true }), false, undefined, { resume: true, output })
    const receipt = sourceRecordPathFor(output)
    const delivery = await readFile(output)
    const record = await readFile(receipt)
    expect(first).toMatchObject({ output, ok: true })
    await expect(render(p, interruptedRenderChannel(p, 'base.mp4', 'different bytes'), false, undefined, { resume: true }))
      .rejects.toThrow('render interrupted')
    expect(await readFile(output)).toEqual(delivery)
    expect(await readFile(receipt)).toEqual(record)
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

  async function strictMusicRenderFixture(mode: 'music' | 'none' = 'music', project?: Prepared) {
    const prepared = project ?? await preparedProject()
    const bgm = join(prepared.project, 'audio', 'bgm', '02.wav')
    const bgmGeneration = join(prepared.project, 'audio', 'bgm', '02.generation.json')
    const bgmPlan = join(prepared.project, 'bgm-plan.json')
    const mixProfile = join(prepared.project, 'mix.json')
    const trackSha = 'a'.repeat(64)
    const segment = { track: 'theme', source: prepared.bgm, start_seconds: 0, end_seconds: 114.733332,
      source_start_seconds: 0, track_id: `sha256:${trackSha}`, source_sha256: trackSha }
    const segments = mode === 'none' ? [] : [segment]
    const plan = { episodes: [{ episode: '02', body_duration_seconds: 114.733332,
      music_decision: mode, decision_reason: 'the scene warrants this decision', segments }] }
    await Promise.all([
      writePlaceholder(join(prepared.project, 'project_config.json'),
        JSON.stringify({ project_bible: { delivery: { audio: { require_music_decision: true } } } })),
      writePlaceholder(bgmPlan, JSON.stringify(plan)),
      writePlaceholder(mixProfile, JSON.stringify({ schema_version: 1, mode: mode === 'none' ? 'no_bgm' : 'legacy',
        analysis_window_ms: 100, music_gain: 0.3 })),
    ])
    const receipt = { method: 'compose', episode: '02', timeline: prepared.timeline, plan: bgmPlan, output: bgm,
      body_duration_seconds: 114.733332, segments, media: { sha256: '' } }
    if (mode === 'music') {
      await writePlaceholder(bgm, 'actual composed music')
      receipt.media.sha256 = await fileSha256(bgm)
      await writePlaceholder(bgmGeneration, JSON.stringify(receipt))
    }
    const channel = renderChannel(prepared, { resume: true })
    const call = { method: 'render' as const, project: prepared.project, episode: 2, timeline: prepared.timeline,
      subtitleSrt: prepared.subtitle, lastShot: 2, bgmPlan, mixProfile, ...(mode === 'none' ? {} : { bgm }),
      endingAudio: prepared.endingAudio, endingEffect: prepared.endingEffect, output: prepared.output, resume: true }
    return { prepared, call, channel, plan, bgm, bgmPlan, bgmGeneration, mixProfile, receipt,
      settings: { ...settings, channel: channel.channel, strictMusicPreflight: true } }
  }

  it('binds source QA, external subtitles, and the existing compose receipt for explicit formal delivery', async () => {
    const prepared = await reviewedProject()
    const f = await strictMusicRenderFixture('music', prepared)
    const call = { ...f.call, formalDelivery: true }
    const regular = { ...settings, channel: f.channel.channel }
    await expect(runDramaRender(call, regular, prepared.verifier))
      .rejects.toHaveProperty('code', 'RENDER_FORMAL_PROJECT_REQUIRED')
    expect(f.channel.calls).toEqual([])
    await writePlaceholder(join(prepared.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 7241,
      project_bible: { delivery: { audio: { require_music_decision: true } } } }))
    const capture = await captureEpisodeSourceReview(prepared.project, '02', prepared.timeline,
      { ...settings, unattendedReview: true }, prepared.verifier)
    if (capture === undefined) throw new Error('Missing the captured source QA')
    prepared.verifier.mockClear()

    const otherTimeline = join(prepared.project, 'editing', 'copy-timeline.json')
    await copyFile(prepared.timeline, otherTimeline)
    await expect(runDramaRender({ ...call, timeline: otherTimeline }, regular, prepared.verifier))
      .rejects.toHaveProperty('code', 'RENDER_BGM_EVIDENCE_REQUIRED')
    expect(f.channel.calls).toEqual([])
    expect(prepared.verifier).not.toHaveBeenCalled()

    const rendered = await runDramaRender(call, regular, prepared.verifier)
    expect(rendered.ok).toBe(true)
    expect(prepared.verifier).toHaveBeenCalledTimes(2)
    const receipt = await readSourceRecord(sourceRecordPathFor(rendered.output))
    expect(receipt?.delivery_inputs).toMatchObject({ source_qa_sha256: capture.sourceQaSha256, subtitle_display: 'external',
      music: { mode: 'music', gain: 0.3, plan_path: f.bgmPlan, bed_path: f.bgm, generation_path: f.bgmGeneration } })
    for (const file of [...capture.files, { path: f.bgmGeneration, sha256: await fileSha256(f.bgmGeneration) }]) {
      expect(receipt?.input_files).toContainEqual(file)
    }
  })

  it.each(['music', 'none'] as const)('resumes scoped strict %s with the existing decision and no receipt argument', async (mode) => {
    const f = await strictMusicRenderFixture(mode)
    const rendered = await runDramaRender(f.call, f.settings)
    const record = await readSourceRecord(sourceRecordPathFor(rendered.output))
    expect(record?.delivery_inputs?.music).toEqual({ mode, gain: mode === 'none' ? 0 : 0.3, plan_path: f.bgmPlan,
      ...(mode === 'none' ? {} : { bed_path: f.bgm, generation_path: f.bgmGeneration }),
    })
    expect(record?.input_files).toContainEqual({ path: f.bgmPlan, sha256: await fileSha256(f.bgmPlan) })
    if (mode === 'music') {
      expect(record?.input_files).toContainEqual({ path: f.bgmGeneration, sha256: await fileSha256(f.bgmGeneration) })
      expect(record?.input_files).toContainEqual({ path: f.bgm, sha256: f.receipt.media.sha256 })
    } else {
      expect(record?.input_files?.some(file => file.path === f.bgmGeneration || file.path === f.bgm)).toBe(false)
    }
    f.channel.calls.length = 0
    const retried = await runDramaRender(f.call, f.settings)
    expect(retried.output).toBe(rendered.output)
    expect(f.channel.calls.some(entry => entry.command === 'ffmpeg' && entry.args.includes(f.bgm))).toBe(false)
  })

  it.each(['missing', 'bytes', 'episode', 'timeline', 'output', 'gain', 'explicit', 'non-wav', 'large'] as const)(
    'reports %s music evidence before FFmpeg starts on a scoped render', async (problem) => {
      const f = await strictMusicRenderFixture()
      const explicit = join(f.prepared.project, 'wrong.generation.json')
      if (problem === 'missing') await rm(f.bgmGeneration)
      if (problem === 'bytes') await writePlaceholder(f.bgm, 'different bed')
      if (problem === 'episode') await writePlaceholder(f.bgmGeneration, JSON.stringify({ ...f.receipt, episode: '03' }))
      if (problem === 'timeline') await writePlaceholder(f.bgmGeneration, JSON.stringify({ ...f.receipt, timeline: 'other.json' }))
      if (problem === 'output') await writePlaceholder(f.bgmGeneration, JSON.stringify({ ...f.receipt, output: 'copied.wav' }))
      if (problem === 'gain') await writePlaceholder(f.mixProfile, JSON.stringify({
        schema_version: 1, mode: 'legacy', music_gain: 0, analysis_window_ms: 100 }))
      if (problem === 'explicit') await writePlaceholder(explicit, '{}')
      if (problem === 'large') await writePlaceholder(f.bgmGeneration, ' '.repeat(2_097_153))
      const attempt = runDramaRender({ ...f.call, ...(problem === 'explicit' ? { bgmGeneration: explicit } : {}),
        ...(problem === 'non-wav' ? { bgm: f.prepared.bgm } : {}) }, f.settings)
      await expect(attempt).rejects.toHaveProperty('code', 'RENDER_BGM_EVIDENCE_REQUIRED')
      await expect(attempt).rejects.toThrow('drama_bgm compose')
      expect(f.channel.calls).toHaveLength(0)
      await expect(readFile(f.call.output)).rejects.toHaveProperty('code', 'ENOENT')
    })

  it.each(['bgmPlan', 'bgm'] as const)('does not infer the absent %s on an unattended strict render', async (key) => {
    const f = await strictMusicRenderFixture()
    const args = { ...f.call }
    const { [key]: _missing, ...rest } = args
    await expect(runDramaRender(rest, f.settings)).rejects.toHaveProperty('code', 'RENDER_BGM_EVIDENCE_REQUIRED')
    expect(f.channel.calls).toHaveLength(0)
  })

  it('gets the same binding from an explicit receipt as from the matching WAV sidecar', async () => {
    const f = await strictMusicRenderFixture()
    const explicit = await runDramaRender({ ...f.call, bgmGeneration: f.bgmGeneration }, f.settings)
    const implicit = await runDramaRender(f.call, f.settings)
    expect(implicit.output).toBe(explicit.output)
  })

  it('rejects changed music evidence after source probing and before encoding', async () => {
    const f = await strictMusicRenderFixture()
    const channel = { run: async (...args: Parameters<typeof f.channel.channel.run>) => {
      const result = await f.channel.channel.run(...args)
      if (args[0] === 'ffprobe') await writePlaceholder(f.bgmGeneration, '{}')
      return result
    } }
    const attempt = runDramaRender(f.call, { ...f.settings, channel })
    await expect(attempt).rejects.toHaveProperty('code', 'RENDER_BGM_EVIDENCE_REQUIRED')
    await expect(attempt).rejects.toThrow('在预检后发生变化')
    expect(f.channel.calls.some(entry => entry.command === 'ffmpeg')).toBe(false)
  })

  it('keeps the non-strict scoped render independent of composer evidence', async () => {
    const f = await strictMusicRenderFixture()
    await writePlaceholder(join(f.prepared.project, 'project_config.json'), '{}')
    await rm(f.bgmGeneration)
    const result = await runDramaRender(f.call, f.settings)
    expect((await readSourceRecord(sourceRecordPathFor(result.output)))?.delivery_inputs?.music).toBeUndefined()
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
