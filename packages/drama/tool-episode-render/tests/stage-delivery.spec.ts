import { appendFile, mkdir, readdir, readFile, realpath, rename, symlink, truncate, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fileSha256 } from '../src/cache.ts'
import type { RenderedDraftMix } from '../src/draft-playback-mix.ts'
import { createMediaToolkit } from '../src/ffmpeg.ts'
import { resolveCall, resolveSettings } from '../src/index.ts'
import { episodePaths } from '../src/paths.ts'
import { planDeliveryPictureClock } from '../src/picture-clock.ts'
import { buildSourceRecord, readSourceRecord, sourceRecordPathFor, writeSourceRecord, type DeliveryRenderInputs } from '../src/source-record.ts'
import { PendingEpisodeSourceReview, verifySelectedSourceReviews } from '../src/approved-sources.ts'
import { LISTENING_PENDING } from '../src/content-review.ts'
import { summarizeSourceQa } from '../src/source-qa.ts'
import { reviewSpeechCoverage } from '../src/speech-coverage.ts'
import * as speechComparison from '../src/speech-coverage.ts'
import { MissingStageSourceRecord, requirePairedPictureShot, stageEpisodeDelivery } from '../src/stage-delivery.ts'
import { stageDeliveryForSession } from '../src/stage-candidate-review.ts'
import type { ScanSource } from '../src/source-subtitles-preflight.ts'
import { writeSubtitleClock } from '../src/subtitle-clock.ts'
import { readTimeline } from '../src/timeline.ts'
import { runDramaVideo } from '../src/video.ts'
import { cleanup, decodeHandler, probeHandler, srtDocument, stubChannel, tempProject, timelineJson, writePlaceholder } from './harness.ts'
import { sourceQaFixture, verifiedSourceQaFixture } from './source-qa-fixture.ts'
import { contentReviewFixture } from './content-review-fixture.ts'
import { draftFontFixture } from './draft-font-fixture.ts'

const temporary: string[] = []

const storage = vi.hoisted(() => ({
  beforeStat: undefined as ((path: string) => Promise<void>) | undefined,
  beforeRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterRead: undefined as ((path: string) => Promise<void>) | undefined,
  afterCopy: undefined as ((source: string, target: string) => Promise<void>) | undefined,
  beforeLink: undefined as ((source: string, target: string) => Promise<void>) | undefined,
  afterMkdir: undefined as ((path: string) => Promise<void>) | undefined,
  realpathAlias: undefined as ((path: string, canonical: string) => string) | undefined,
}))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs,
    realpath: async (path: string) => {
      const canonical = await fs.realpath(path)
      return storage.realpathAlias?.(path, canonical) ?? canonical
    },
    lstat: async (...args: Parameters<typeof fs.lstat>) => {
      await storage.beforeStat?.(String(args[0]))
      return await fs.lstat(...args)
    },
    readFile: async (path: string, options?: Parameters<typeof fs.readFile>[1]) => {
      await storage.beforeRead?.(path)
      const bytes = await fs.readFile(path, options ?? null)
      await storage.afterRead?.(path)
      return bytes
    },
    copyFile: async (...args: Parameters<typeof fs.copyFile>) => {
      await fs.copyFile(...args)
      await storage.afterCopy?.(String(args[0]), String(args[1]))
    },
    link: async (...args: Parameters<typeof fs.link>) => {
      await storage.beforeLink?.(String(args[0]), String(args[1]))
      await fs.link(...args)
    },
    mkdir: async (...args: Parameters<typeof fs.mkdir>) => {
      const result = await fs.mkdir(...args)
      await storage.afterMkdir?.(String(args[0]))
      return result
    },
  }
})

afterEach(async () => {
  for (const key of Object.keys(storage) as (keyof typeof storage)[]) storage[key] = undefined
  await Promise.all(temporary.splice(0).map(async (directory) => { await cleanup(directory) }))
})

async function fixture(clips = [{ shot: 1, startUs: 0, durationUs: 5_000_000 }],
  subtitle: { explicitVisual: boolean
    text: string
    requireNoPunctuation?: boolean
    requireSpeechCoverage?: boolean
    display?: 'external' | 'overlay' | 'unknown'
    missingStreamClock?: boolean
    cues?: Parameters<typeof srtDocument>[0]
  } = { explicitVisual: false, text: '台词' }, musicKind?: string, nestedProject = false) {
  const projectRoot = await realpath(await tempProject())
  temporary.push(projectRoot)
  const project = nestedProject ? join(projectRoot, '第26集') : projectRoot
  await mkdir(project, { recursive: true })
  const episode = '26'
  const paths = episodePaths(project, episode)
  const shots = clips.map(clip => join(paths.videoDir, `shot_${String(clip.shot).padStart(3, '0')}.mp4`))
  const draft = join(project, '02_剪映草稿', '第26集')
  const draftSourcePath = join(draft, 'muse-episode-source.json')
  const upload = join(project, '01_可交付视频')
  const video = join(upload, '第26集.mp4')
  const receipt = join(project, '成片与草稿回执.json')
  const timeline = timelineJson(clips, 5)
  const delivery = { width: 1440, height: 2560, fps: 60,
    ...(subtitle.explicitVisual ? { subtitle_visual: {
      schema_version: 1, reference_width: 1080, reference_height: 1920,
      font_size_px: 40, outline_px: 2, center_y_ratio: 0.75, max_width_ratio: 0.9,
    } } : {}),
    subtitle: { ...(subtitle.requireNoPunctuation === undefined ? {} : { require_no_punctuation: subtitle.requireNoPunctuation }),
      ...(subtitle.requireSpeechCoverage === undefined ? {} : { require_speech_coverage: subtitle.requireSpeechCoverage }) },
    ...(musicKind === undefined ? {} : { audio: { require_music_decision: musicKind !== 'legacy' } }),
  }
  await Promise.all([
    writePlaceholder(paths.output, 'verified render bytes'),
    writePlaceholder(paths.timeline, musicKind !== undefined || subtitle.explicitVisual
      || subtitle.requireNoPunctuation !== undefined || subtitle.requireSpeechCoverage !== undefined
      ? JSON.stringify({ ...JSON.parse(timeline), delivery }) : timeline),
    writePlaceholder(paths.subtitle, srtDocument(subtitle.cues ?? [{ start: '00:00:01,000', end: '00:00:02,000', text: subtitle.text }])),
    writePlaceholder(paths.masterAudio, 'verified master bytes'),
    ...shots.map(shot => writePlaceholder(shot, 'selected shot bytes')),
    writePlaceholder(join(draft, 'draft_content.json'), '{}'),
    writePlaceholder(join(draft, 'draft_meta_info.json'), '{}'),
  ])
  const mediaPaths = [paths.timeline, paths.subtitle, paths.masterAudio, ...shots]
  const materials = await Promise.all(mediaPaths.map(async path => ({ path, sha256: await fileSha256(path) })))
  const files = await Promise.all(['draft_content.json', 'draft_meta_info.json'].map(async path => ({
    path, sha256: await fileSha256(join(draft, path)),
  })))
  const deliveryInputs = {
    timeline_sha256: await fileSha256(paths.timeline),
    subtitle_sha256: await fileSha256(paths.subtitle),
    master_audio_sha256: await fileSha256(paths.masterAudio),
    videos: await Promise.all(shots.map(async (path, index) => ({ shot: clips[index]!.shot, sha256: await fileSha256(path) }))),
  }
  await writePlaceholder(paths.sources, JSON.stringify({ shots: deliveryInputs.videos.map((row, index) => ({
    ...row, video: shots[index], audio: shots[index],
  })), ...(subtitle.requireSpeechCoverage === true ? { master_audio_sha256: deliveryInputs.master_audio_sha256,
    timeline_clips: clips.map(clip => ({ shot: clip.shot, start_us: clip.startUs, duration_us: clip.durationUs })) } : {}) }))
  const source = { version: 1, episode, audio_mode: 'independent', ...deliveryInputs, files, materials,
    ...(subtitle.requireSpeechCoverage === true ? { track_verification: 'independent-v1' } : {}) }
  await writePlaceholder(draftSourcePath, JSON.stringify(source))
  let music: DeliveryRenderInputs['music']
  const musicFiles: string[] = []
  if (musicKind !== undefined && musicKind !== 'legacy') {
    const plan = join(project, 'bgm-plan.json'), bed = join(project, 'bgm.wav'), generation = join(project, 'bgm.generation.json')
    const none = ['justified no_bgm', 'missing plan', 'blank reason', 'mode conflicts'].includes(musicKind)
    const sourceSha = '1'.repeat(64)
    const identity = musicKind === 'missing track identity' ? {} : musicKind === 'catalog music'
      ? { source_sha256: sourceSha, track_id: `sha256:${sourceSha}` } : musicKind === 'nonmatching catalog id'
        ? { source_sha256: sourceSha, track_id: `sha256:${'2'.repeat(64)}` }
        : { source_sha256: sourceSha, selection_origin: 'approved_reuse', reason: '沿用已认可的本剧主题曲' }
    const planRow = { episode, body_duration_seconds: 5, music_decision: none ? 'none' : 'music',
      decision_reason: musicKind === 'blank reason' ? '   ' : '本集对白与画面采用已确认决定',
      segments: none ? [] : [{ track: '主题曲', source: 'music/theme.wav', start_seconds: 0, end_seconds: 5, source_start_seconds: 1,
        ...identity }] }
    if (musicKind !== 'missing plan') {
      await writePlaceholder(plan, JSON.stringify({ episodes: [planRow] }))
      musicFiles.push(plan)
    }
    music = { mode: none && musicKind !== 'mode conflicts' ? 'none' : 'music',
      gain: none || musicKind === 'muted music' ? 0 : 0.2,
      ...(musicKind === 'missing plan' ? {} : { plan_path: plan }) }
    if (!none || musicKind === 'mode conflicts') {
      await writePlaceholder(bed, 'music chosen by composer')
      const bedSha = await fileSha256(bed)
      musicFiles.push(bed)
      music = { ...music, bed_path: bed }
      if (musicKind !== 'missing generation') {
        await writePlaceholder(generation, JSON.stringify({ method: 'compose', episode, plan, timeline: paths.timeline,
          body_duration_seconds: 5, media: { sha256: musicKind === 'different bed' ? '0'.repeat(64) : bedSha },
          segments: [{ ...planRow.segments[0], source: join(project, 'music/theme.wav'), source_sha256: sourceSha,
            source_start_seconds: musicKind === 'different source cut' ? 2 : 1 }] }))
        musicFiles.push(generation)
        music = { ...music, generation_path: generation }
      }
    }
  }
  const renderFiles = [...materials, ...await Promise.all(musicFiles.map(async path => ({ path, sha256: await fileSha256(path) }))),
    ...(subtitle.requireSpeechCoverage === true ? [{ path: paths.sources, sha256: await fileSha256(paths.sources) }] : [])]
  const sha256 = await fileSha256(paths.output)
  await writeSourceRecord(sourceRecordPathFor(paths.output), buildSourceRecord({
    episode, output: paths.output, outputSha256: sha256, sizeBytes: 21, durationSeconds: 7,
    inputs: [deliveryInputs.videos[0]!.sha256],
    inputFiles: renderFiles,
    deliveryInputs: { ...deliveryInputs,
      ...(subtitle.requireSpeechCoverage === true && subtitle.display !== 'unknown'
        ? { subtitle_display: subtitle.display ?? 'external' } : {}),
      ...(music === undefined ? {} : { music }),
    },
    encoder: 'libx264', checks: [], now: new Date('2026-11-04T00:00:00Z'),
  }))
  const toolkit = createMediaToolkit({
    ffmpeg: 'ffmpeg', ffprobe: 'ffprobe',
    channel: stubChannel([probeHandler({ [paths.output]: { durationSeconds: 7,
      video: subtitle.requireSpeechCoverage && !subtitle.missingStreamClock ? { startSeconds: 0, durationSeconds: 7 } : {},
      audio: subtitle.requireSpeechCoverage && !subtitle.missingStreamClock ? { startSeconds: 0, durationSeconds: 7 } : {},
    } }),
    call => call.args.some(argument => argument.includes('bbox=min_val=1')) ? {
      stderr: 'fontselect: (SimHei, 400, 0) -> SimHei, 0, SimHei\n'
          + '[Parsed_bbox] x1:1200 x2:1299 y1:1800 y2:1839 w:100 h:40',
      after: async () => {
        for (const path of call.args.filter(argument => argument.endsWith('.png'))) await writePlaceholder(path, 'measured glyph image')
      },
    } : undefined,
    decodeHandler(), () => ({})]).channel,
  })
  const input = {
    toolkit, settings: resolveSettings({}), project, episode,
    output: paths.output, timelinePath: paths.timeline, subtitleSrt: paths.subtitle,
  }
  return { projectRoot, project, paths, shot: shots[0]!, input, draft, draftSourcePath, source, upload, video, receipt, sha256 }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

async function changeJson(path: string, change: (value: Record<string, unknown>) => void) {
  const value = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  change(value)
  await writePlaceholder(path, JSON.stringify(value))
}

async function changeRender(f: Fixture, change: (value: Record<string, unknown>) => void) {
  await changeJson(sourceRecordPathFor(f.paths.output), change)
}

async function legacyDelivery(f: Fixture, disabled: boolean) {
  const delivery = { width: 1440, height: 2560, fps: 60,
    ...(disabled ? { require_source_review: false, subtitle: { require_speech_coverage: false } } : {}) }
  await changeJson(f.paths.timeline, (row) => { row.delivery = delivery })
  const timelineSha = await fileSha256(f.paths.timeline)
  await changeRender(f, (row) => {
    ;(row.delivery_inputs as Record<string, unknown>).timeline_sha256 = timelineSha
    const files = row.input_files as { path: string; sha256: string }[]
    files.find(file => file.path === f.paths.timeline)!.sha256 = timelineSha
  })
  f.source.timeline_sha256 = timelineSha
  f.source.materials.find(file => file.path === f.paths.timeline)!.sha256 = timelineSha
  await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, material_scope: 'episode' }))
  return delivery
}

async function expectNoDelivery(f: Fixture) {
  expect(await readdir(f.project)).not.toContain('01_可交付视频')
  expect(await readdir(f.project)).not.toContain('成片与草稿回执.json')
  expect(await fileSha256(f.paths.output)).toBe(f.sha256)
}

describe('same-version draft playback claim', () => {
  it.each(['matching', 'stale MP4', 'second audible track', 'shifted track', 'short timeline', 'different samples', 'changed WAV',
    'duplicate mix track', 'missing editable segment ID', 'duplicate audio material', 'non-native speed', 'unknown track type',
    'malformed editable keyframes', 'editable keyframes', 'unretained audio', 'rerouted mix', 'disappearing draft'] as const)(
    'checks the saved tracks and fresh audio readback when the claim is present: %s', async (kind) => {
      const f = await fixture()
      const path = join(f.draft, 'rendered_mix.wav')
      const nativePath = join(f.draft, 'draft_content.json')
      await writePlaceholder(path, 'retained playback WAV')
      const mix: RenderedDraftMix = { schema_version: 1, path, sha256: await fileSha256(path),
        source_mp4_sha256: kind === 'stale MP4' ? '0'.repeat(64) : f.sha256,
        pcm_sha256: 'a'.repeat(64), sample_count: 336_000, duration_us: 7_000_000, sample_rate: 48_000, channels: 2 }
      const sourceRange = { start: 0, duration: mix.duration_us }
      const targetRange = { ...sourceRange, start: kind === 'shifted track' ? 1 : 0 }
      const playback = { material_id: 'playback', volume: 1, speed: 1, visible: true, reverse: false,
        track_attribute: 0, is_tone_modify: false, common_keyframes: [], keyframe_refs: [],
        extra_material_refs: ['playback-speed'], source_timerange: sourceRange, target_timerange: targetRange }
      const mixTrack = { type: 'audio', name: '成片混音', attribute: 0, flag: 0, segments: [playback] }
      const voice = { material_id: kind === 'missing editable segment ID' ? '' : 'voice',
        volume: Number(kind === 'second audible track'),
        common_keyframes: kind === 'malformed editable keyframes' ? 'invalid' : kind === 'editable keyframes' ? [{}] : [] }
      const tracks = [mixTrack, { type: 'audio', name: '主音频轨道', segments: [voice] },
        { type: kind === 'unknown track type' ? 'effect' : 'video', name: '可编辑画面', segments: [{ volume: 0 }] },
        { type: 'text', name: '字幕', segments: [] }]
      const audios = [{ id: 'playback', path, duration: mix.duration_us, type: 'extract_music', effect_id: '', formula_id: '' },
        { id: 'voice', path: f.paths.masterAudio }]
      const speed = { id: 'playback-speed', type: 'speed', mode: 0, speed: 1, curve_speed: null }
      if (kind === 'duplicate mix track') tracks.push({ ...mixTrack })
      if (kind === 'duplicate audio material') audios.push({ ...audios[0]! })
      if (kind === 'unretained audio') {
        const extra = join(f.draft, 'unretained.wav')
        const extraSegment = { material_id: 'unretained', volume: 0 }
        await writePlaceholder(extra, 'not included in the source receipt')
        audios.push({ id: 'unretained', path: extra })
        tracks.push({ name: '额外音轨', type: 'audio', segments: [extraSegment] })
      }
      await writePlaceholder(nativePath, JSON.stringify({
        duration: mix.duration_us - (kind === 'short timeline' ? 1 : 0), config: { video_mute: false },
        tracks, materials: { audios, speeds: kind === 'non-native speed' ? [speed, { ...speed }] : [speed] },
      }))
      f.source.files.find(file => file.path === 'draft_content.json')!.sha256 = await fileSha256(nativePath)
      f.source.materials.push({ path, sha256: mix.sha256 })
      await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, rendered_mix: mix }))
      const run = f.input.toolkit.channel.run.bind(f.input.toolkit.channel)
      vi.spyOn(f.input.toolkit.channel, 'run').mockImplementation(async (cmd, args) => {
        if (args.includes('-select_streams') && args.includes('a')) {
          return { code: 0, stderr: '', stdout: JSON.stringify({ streams: [{
            codec_name: args.includes(path) ? 'pcm_s16le' : 'aac', sample_rate: '48000', channels: 2,
            time_base: '1/48000', start_pts: 0, duration_ts: mix.sample_count,
          }] }) }
        }
        if (args.includes('-hash')) {
          const pcm = args.includes(path) && kind === 'different samples' ? 'b'.repeat(64) : mix.pcm_sha256
          return { code: 0, stderr: '', stdout: `SHA256=${pcm}\n` }
        }
        return await run(cmd, args)
      })
      if (kind === 'changed WAV') {
        storage.afterCopy = async (source) => {
          if (source === f.paths.output) await writePlaceholder(path, 'replaced WAV')
        }
      }
      if (kind === 'rerouted mix') {
        const outside = await realpath(await tempProject())
        temporary.push(outside)
        const outsideMix = join(outside, 'rendered_mix.wav')
        await writePlaceholder(outsideMix, await readFile(path, 'utf8'))
        storage.realpathAlias = (actual, canonical) => actual === path ? outsideMix : canonical
      }
      if (kind === 'disappearing draft') {
        let checks = 0
        storage.beforeStat = async (actual) => { if (actual === nativePath && ++checks === 2) await unlink(nativePath) }
      }
      if (kind === 'matching') {
        expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
        expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ rendered_mix: mix })
        expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.reused).toBe(true)
        return
      }
      await expect(stageEpisodeDelivery(f.input, f.draft))
        .rejects.toThrow(/需要绑定本集实际成片|必须完整播放|实际解码的 PCM|草稿播放混音.*已变化|必须保留在本集目录|原生剪映草稿需要为 64 MiB/u)
      await expectNoDelivery(f)
    })
})

it('reports the exact missing source receipt when an otherwise complete draft is unbound', async () => {
  const f = await fixture()
  await unlink(f.draftSourcePath)
  await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(`归档需要可读取的普通文件：${f.draftSourcePath}`)
  await expectNoDelivery(f)
})

describe('same-version draft picture clock', () => {
  it('requires the authored and rendered source to identify the same clock shot', () => {
    const original = { shot: 2, startUs: 1_000_000, durationUs: 2_000_000 }
    const rendered = { shot: 2, sha256: 'a'.repeat(64) }
    expect(requirePairedPictureShot(2, original, rendered)).toEqual({ original, rendered })
    expect(() => requirePairedPictureShot(2, undefined, rendered)).toThrow('画面切点、素材或片尾起点不符')
    expect(() => requirePairedPictureShot(2, original, { ...rendered, shot: 3 })).toThrow('画面切点、素材或片尾起点不符')
  })

  it.each(['matching', 'render claim only', 'draft claim only', 'different claims', 'real PTS drift',
    'native cut shifted', 'same-name copy', 'tail shifted', 'material changed', 'common impossible clock',
    'duplicate video track', 'duplicate picture material', 'ambiguous timeline batch', 'retained different picture'] as const)(
    'checks both claims, the decoded output clock and saved native picture ranges: %s', async (kind) => {
      const clips = [{ shot: 1, startUs: 0, durationUs: 2_041_667 }, { shot: 2, startUs: 2_041_667, durationUs: 2_958_333 }]
      const f = await fixture(clips)
      const clock = planDeliveryPictureClock(clips, 60, 2)!
      const claim = kind === 'common impossible clock' ? { ...clock, total_frames: clock.total_frames + 1 } : clock
      if (kind !== 'draft claim only') await changeRender(f, (row) => {
        ;(row.delivery_inputs as Record<string, unknown>).picture_clock = claim
      })
      const batch = join(f.project, '制作资料', '剪映素材', 'batch-one')
      const retainedTimeline = join(batch, '05_timeline', '26.timeline.json')
      const scene = (shot: number) => `shot_${String(shot).padStart(3, '0')}.mp4`
      const retain = async (source: string, target: string) => {
        await writePlaceholder(target, await readFile(source, 'utf8'))
        f.source.materials.push({ path: target, sha256: await fileSha256(target) })
        return target
      }
      await retain(f.paths.timeline, retainedTimeline)
      if (kind === 'ambiguous timeline batch') {
        await retain(f.paths.timeline, join(dirname(batch), 'batch-other', '05_timeline', '26.timeline.json'))
      }
      const videos = await Promise.all(clips.map(async ({ shot }) => ({ id: `body-${shot}`, type: 'video',
        path: await retain(join(f.paths.videoDir, scene(shot)), join(batch, '02_media', '26', scene(shot))) })))
      if (kind === 'same-name copy') {
        videos[0]!.path = await retain(videos[0]!.path,
          join(dirname(batch), 'batch-other', '02_media', '26', scene(1)))
      }
      if (kind === 'retained different picture') {
        const path = videos[0]!.path
        await writePlaceholder(path, 'other retained picture bytes')
        f.source.materials.find(file => file.path === path)!.sha256 = await fileSha256(path)
      }
      if (kind === 'duplicate picture material') videos.push({ ...videos[0]! })
      const still = join(f.draft, 'Resources', 'last_video_tail_frame.png')
      await writePlaceholder(still, 'retained ending frame')
      f.source.materials.push({ path: still, sha256: await fileSha256(still) })
      videos.push({ id: 'end', type: 'photo', path: still })
      const nativeSegment = (material_id: string, sourceDuration: number, start: number, targetDuration: number) => ({
        material_id, source_timerange: { start: 0, duration: sourceDuration },
        target_timerange: { start, duration: targetDuration }, speed: 1, reverse: false, visible: true,
      })
      const body = clock.clips.map((clip, index) => nativeSegment(`body-${clip.shot}`, clips[index]!.durationUs,
        clip.start_us + (kind === 'native cut shifted' && index === 1 ? 1 : 0), clip.duration_us))
      const ending = nativeSegment('end', 2_000_000, clock.body_end_us + (kind === 'tail shifted' ? 1 : 0), 2_000_000)
      const nativePath = join(f.draft, 'draft_content.json')
      const track = { type: 'video', name: '视频轨道', segments: [...body, ending] }
      await writePlaceholder(nativePath, JSON.stringify({ fps: 60, duration: 7_000_000,
        tracks: kind === 'duplicate video track' ? [track, { ...track }] : [track], materials: { videos } }))
      const nativeSha = await fileSha256(nativePath)
      f.source.files.find(file => file.path === 'draft_content.json')!.sha256 = nativeSha
      await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, ...(kind === 'render claim only' ? {} : {
        picture_clock: { ...claim, total_frames: claim.total_frames + (kind === 'different claims' ? 1 : 0) },
      }) }))
      const run = f.input.toolkit.channel.run.bind(f.input.toolkit.channel)
      let pictureReadbacks = 0
      vi.spyOn(f.input.toolkit.channel, 'run').mockImplementation(async (cmd, args) => {
        if (!args.includes('stream=time_base,avg_frame_rate,r_frame_rate,duration_ts,nb_frames:frame=pts')) return await run(cmd, args)
        pictureReadbacks++
        const frames = Array.from({ length: clock.total_frames }, (_, pts) => ({ pts: pts + (kind === 'real PTS drift' && pts === 80 ? 1 : 0) }))
        return { code: 0, stderr: '', stdout: JSON.stringify({ frames, streams: [{ time_base: '1/60',
          avg_frame_rate: '60/1', r_frame_rate: '60/1', duration_ts: clock.total_frames, nb_frames: String(clock.total_frames) }] }) }
      })
      if (kind === 'material changed') {
        storage.afterCopy = async (source) => {
          if (source === f.paths.output) await writePlaceholder(videos[0]!.path, 'changed after picture checks')
        }
      }
      if (kind === 'matching') {
        expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
        expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ picture_clock: { ...clock, native_sha256: nativeSha } })
        expect(pictureReadbacks).toBeGreaterThan(0)
        return
      }
      await expect(stageEpisodeDelivery(f.input, f.draft))
        .rejects.toThrow(/相同的画面时钟回执|画面切点|画面的帧数或时间戳|草稿播放混音或画面引用已变化/u)
      await expectNoDelivery(f)
    })
})

async function reviewedFixture(strict = false, separate = false) {
  const f = await fixture(undefined, { explicitVisual: false, text: '现在做饭', requireSpeechCoverage: strict })
  const packagePath = join(f.project, 'episode_packages', '26', 'package.json')
  const reviewPath = join(f.project, 'reviews', 'ep26-p01.json')
  const frame = join(f.project, 'review.png'), download = join(f.project, 'download.json')
  const audio = separate ? join(f.project, 'original-audio.mp4') : f.shot
  if (separate) await writePlaceholder(audio, 'reviewed independent audio')
  const audioSha = await fileSha256(audio), sha = f.source.videos[0]!.sha256
  const qa = await sourceQaFixture(f.project, f.shot)
  const originalQa = separate ? await sourceQaFixture(f.project, audio, 'original') : undefined
  const selectedDownload = separate ? join(f.project, 'clean-download.json') : download
  const cleanUrlSha = 'c'.repeat(64)
  await Promise.all([
    writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { require_source_review: true } },
    })),
    writePlaceholder(frame, 'review frame'),
    writePlaceholder(packagePath, JSON.stringify({ episode: '26', video_tasks: [{ shots: [1] }] })),
    writePlaceholder(download, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
      path: audio, sha256: `sha256:${audioSha}`, source_sha256: 'b'.repeat(64) })),
  ])
  if (separate) await writePlaceholder(selectedDownload, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
    path: f.shot, sha256: `sha256:${sha}`, source_sha256: cleanUrlSha }))
  await writePlaceholder(reviewPath, JSON.stringify({ episode: '26', package: 1, status: 'approved',
    subtitle_cleanup: separate ? 'clean' : 'not_required', video_path: f.shot, video_sha256: sha,
    audio_path: audio, audio_sha256: audioSha,
    package_sha256: await fileSha256(packagePath), original_download_receipt_path: download, review_frames: [frame],
    source_qa: { version: 1, selected: qa.declaration,
      ...(originalQa === undefined ? {} : { original: originalQa.declaration,
        affected_intervals: [{ start_seconds: 2, end_seconds: 3 }] }),
    },
    ...(separate ? { subtitle_erasure: { stage: 'erase_subtitle', source_task_id: 629024,
      operation_task_id: 700001, result_id: 700002, output_url_sha256: cleanUrlSha,
      download_receipt_path: selectedDownload } } : {}),
    content_review: { identity: 'pass', wardrobe: 'pass', scene: 'pass', prop: 'pass', action_and_dialogue: 'pass',
      visible_artifacts: 'pass', continuity: 'pass', voice_and_speaker: 'pass', av_sync: 'pass',
      sensitive_content: 'pass', embedded_subtitles: 'absent' },
  }))
  const rows = [{ shot: 1, package: 1, video: f.shot, audio }]
  await writePlaceholder(f.paths.sources, JSON.stringify({ shots: [{ ...rows[0], sha256: sha, audio_sha256: audioSha,
    review_sha256: await fileSha256(reviewPath) }], master_audio_sha256: f.source.master_audio_sha256,
  timeline_clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
  const verified = summarizeSourceQa(await verifySelectedSourceReviews(f.paths, rows, true, true, verifiedSourceQaFixture))
  await changeRender(f, (record) => {
    ;(record.delivery_inputs as Record<string, unknown>).source_qa_sha256 = verified.sha256
    const files = record.input_files as Record<string, unknown>[]
    record.input_files = [...files.filter(file => file.path !== f.paths.sources), ...verified.files]
  })
  const record = (await readSourceRecord(sourceRecordPathFor(f.paths.output)))!
  await writeSourceRecord(sourceRecordPathFor(f.paths.output), { ...record,
    input_files: [...record.input_files!, { path: f.paths.sources, sha256: await fileSha256(f.paths.sources) }] })
  await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, material_scope: 'episode' }))
  const transcriptsPath = join(f.project, 'coverage.json'), receipt = 'transcript/jobs/reviewed-v1.json'
  await writePlaceholder(transcriptsPath, JSON.stringify({ shots: [{ shot: 1, receipt }], display: { embedded: false,
    subtitle_sha256: f.source.subtitle_sha256, video_sha256: [sha] } }))
  await writePlaceholder(join(f.project, receipt), JSON.stringify({ status: 'complete', stem: 'reviewed', version: 1,
    source: audio, sourceSha256: audioSha }))
  await writePlaceholder(join(f.project, 'transcript/raw/reviewed-v1.json'), JSON.stringify([
    { start: 1, end: 2, words: [{ text: '现在做饭', start: 1, end: 2 }] },
  ]))
  await contentReviewFixture({ project: f.project, episode: f.input.episode, output: f.input.output, duration: 7,
    sources: [{ shot: 1, path: f.shot, duration: 5 }] })
  return { ...f, audio, audioSha, reviewPath, qa, verified,
    input: { ...f.input, sourceQaVerifier: verifiedSourceQaFixture, transcriptsPath,
      contentReviewVerifier: async () => {} } }
}

async function dialoguePatchedStageFixture(strict: boolean, bindClock: boolean) {
  const f = await reviewedFixture(strict)
  const projectConfig = join(f.project, 'project_config.json')
  const packagePath = join(f.project, 'episode_packages', '26', 'package.json')
  const repaired = join(f.project, 'editing', 'dialogue-patch-26-ABC123', 'clip.mov')
  const storyboard = 2711188
  const script = 6613
  const unboundConfig = await readFile(projectConfig, 'utf8')
  await changeJson(projectConfig, (config) => { config.jubian_script_id = script })
  const boundConfig = await readFile(projectConfig, 'utf8')
  await writePlaceholder(packagePath, JSON.stringify({ episode: '26', script_id: script, episode_id: 154534,
    video_tasks: [{ shots: [1], index: 1, storyboard_id: storyboard }] }))
  await writePlaceholder(repaired, await readFile(f.shot, 'utf8'))
  const current = await sourceQaFixture(f.project, repaired, 'repaired')
  const original = async (label: string, task: number, urlSha: string) => {
    const path = join(f.project, `${label}.mp4`), receipt = join(f.project, `${label}-download.json`)
    await writePlaceholder(path, `${label} native video`)
    const sha256 = await fileSha256(path)
    await writePlaceholder(receipt, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
      path, sha256: `sha256:${sha256}`, source_sha256: urlSha }))
    return { task_id: task, subtask_id: task + 1, first_result_id: task + 2,
      source_path: path, source_sha256: sha256, download_receipt_path: receipt }
  }
  const [target, donor] = await Promise.all([original('target', 510, 'a'.repeat(64)), original('donor', 520, 'b'.repeat(64))])
  const selectedSha = await fileSha256(repaired)
  const packageSha = await fileSha256(packagePath)
  await changeJson(f.reviewPath, (review) => {
    delete review.original_download_receipt_path
    Object.assign(review, { storyboard_id: storyboard, package_sha256: packageSha,
      video_path: repaired, audio_path: repaired, video_sha256: selectedSha, audio_sha256: selectedSha,
      local_dialogue_patch: { target, donor, recheck_evidence_id: '5496c6b5-a416-4932-acc7-7d2baa03a932' },
      source_qa: { version: 1, selected: current.declaration } })
  })
  const row = { shot: 1, package: 1, video: repaired, audio: repaired }
  const reviewSha = await fileSha256(f.reviewPath)
  await writePlaceholder(f.paths.sources, JSON.stringify({
    shots: [{ ...row, sha256: selectedSha, audio_sha256: selectedSha, review_sha256: reviewSha }],
    master_audio_sha256: f.source.master_audio_sha256, timeline_clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }],
  }))
  const verified = summarizeSourceQa(await verifySelectedSourceReviews(f.paths, [row], true, true, verifiedSourceQaFixture))
  const clock = await writeSubtitleClock(f.paths.subtitle, await readFile(f.paths.subtitle, 'utf8'), '26',
    [{ source: row, video: f.shot, audio: f.shot, durationUs: 5_000_000 }], new Map([[1, selectedSha]]))
  const clockSha = await fileSha256(clock)
  const sourceRecordPath = sourceRecordPathFor(f.paths.output)
  const record = (await readSourceRecord(sourceRecordPath))!
  const files = [...f.source.materials, ...verified.files, { path: f.paths.sources, sha256: await fileSha256(f.paths.sources) },
    ...(bindClock ? [{ path: clock, sha256: clockSha }] : [])]
  await writeSourceRecord(sourceRecordPath, { ...record, input_files: [...new Map(files.map(file => [file.path, file])).values()],
    delivery_inputs: { ...record.delivery_inputs!, source_qa_sha256: verified.sha256 } })

  const offline = join(f.project, 'transcript', 'offline', 'local-A12B34')
  const receipt = join(offline, 'receipt.json'), words = join(offline, 'words.json')
  await writePlaceholder(words, await readFile(join(f.project, 'transcript/raw/reviewed-v1.json'), 'utf8'))
  const recorded = { kind: 'muse_offline_word_timing', version: 1, project: f.project, receipt,
    source: { path: repaired, sha256: selectedSha }, transcript: { path: words, sha256: await fileSha256(words) },
    pcm: { sha256: 'b'.repeat(64), sampleRate: 16000, samples: 80000 },
    model: { name: 'Systran/faster-whisper-small', revision: '536b0662742c02347bc0e980a01041f333bce120',
      sha256: '3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671' }, listening_verified: false }
  await writePlaceholder(receipt, JSON.stringify(recorded))
  await changeJson(f.input.transcriptsPath, (mapping) => { mapping.shots = [{ shot: 1, receipt }] })
  const verifyOfflineWords = vi.fn()
  return { ...f, input: { ...f.input, verifyOfflineWords }, verifyOfflineWords, clock, clockSha, recorded,
    projectConfig, boundConfig, unboundConfig }
}

describe('repaired dialogue delivery', () => {
  it.each(['bound', 'clock omitted', 'clock replaced after copy', 'speech policy changed'] as const)
  ('checks the freshly issued subtitle clock and retains fail-closed staging: %s', async (kind) => {
    const f = await dialoguePatchedStageFixture(kind !== 'speech policy changed', kind !== 'clock omitted')
    if (kind === 'clock replaced after copy') {
      const clock = await readFile(f.clock, 'utf8')
      storage.afterCopy = async (source) => { if (source === f.paths.output) await writePlaceholder(f.clock, `${clock}\n`) }
    }
    if (kind === 'speech policy changed') {
      let reads = 0
      storage.beforeRead = async (path) => {
        if (path === f.projectConfig && ++reads === 3) await writePlaceholder(path, f.unboundConfig)
      }
      storage.afterRead = async (path) => {
        if (path === f.projectConfig && reads === 3) await writePlaceholder(path, f.boundConfig)
      }
    }
    const stage = () => stageEpisodeDelivery(f.input, f.draft)
    if (kind === 'bound') {
      expect((await stage()).delivery_package?.status).toBe('candidate')
      expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toHaveProperty('subtitle_clock_sha256', f.clockSha)
      expect(f.verifyOfflineWords).toHaveBeenCalledWith(f.recorded)
      return
    }
    const reason = kind === 'clock omitted' ? '缺少当前修音字幕的同源对齐记录'
      : kind === 'clock replaced after copy' ? '归档期间修音字幕对齐记录已变化' : '局部修音归档需要完整声文检查'
    await expect(stage()).rejects.toThrow(reason)
    await expectNoDelivery(f)
  })
})

async function fontBoundFixture() {
  const f = await reviewedFixture(), bound = await draftFontFixture(f.project, f.draft)
  const files = [...f.source.files.filter(row => row.path !== 'draft_content.json'), ...bound.source.files]
  await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, material_scope: 'episode', files,
    materials: [...f.source.materials, ...bound.source.materials], subtitle_font: bound.source.subtitle_font }))
  await changeRender(f, (row) => {
    ;(row.delivery_inputs as Record<string, unknown>).subtitle_visual_verification = {
      version: 1, subtitle_sha256: f.source.subtitle_sha256, report_path: 'layout.json', report_sha256: 'f'.repeat(64),
      requested_font: bound.input.expectedFamily, delivery: { width: 1440, height: 2560, fps: 60 },
      visual: { schema_version: 1, reference_width: 1080, reference_height: 1920, font_size_px: 40,
        outline_px: 2, center_y_ratio: 0.74, max_width_ratio: 0.9 }, checks: [],
    }
  })
  return { ...f, bound, input: { ...f.input, settings: { ...f.input.settings, fontsDir: bound.input.fontsDir } } }
}

describe('stageEpisodeDelivery', () => {
  it('rejects independent audio presented as an untreated source', async () => {
    const f = await reviewedFixture(true, true)
    await changeJson(f.reviewPath, (review) => { review.subtitle_cleanup = 'not_required' })
    await expect(verifySelectedSourceReviews(f.paths, [{ shot: 1, package: 1, video: f.shot, audio: f.audio }],
      true, true, verifiedSourceQaFixture)).rejects.toThrow('独立原声音轨缺少可验证的原片复验')
    await expectNoDelivery(f)
  })

  it('stages an explicit short-drama font only with retained native span evidence', async () => {
    const f = await fontBoundFixture()
    expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
    const snapshot = join(f.draft, 'muse-original-draft-content.json')
    expect(await fileSha256(snapshot)).toBe(await fileSha256(join(f.draft, 'draft_content.json')))
    const receipt: unknown = JSON.parse(await readFile(f.receipt, 'utf8'))
    expect(receipt).toHaveProperty('draft_font', {
      snapshot_path: snapshot, snapshot_sha256: await fileSha256(snapshot),
    })
    expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.reused).toBe(true)
  })

  it.each(['stale', 'changed during publication'])('rejects a %s initial font snapshot', async (kind) => {
    const f = await fontBoundFixture(), snapshot = join(f.draft, 'muse-original-draft-content.json')
    if (kind === 'stale') await writePlaceholder(snapshot, 'another draft')
    else storage.afterCopy = async () => {
      storage.afterCopy = undefined
      await writePlaceholder(snapshot, 'changed snapshot')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/字体快照.*不一致|字体快照已变化/u)
    await expectNoDelivery(f)
  })

  it.each(['missing manifest', 'manifest directory', 'oversized manifest', 'changed after copying'])(
    'rejects %s before publishing an explicit-font short drama', async (kind) => {
      const f = await fontBoundFixture()
      if (kind === 'missing manifest') await unlink(f.bound.manifestPath)
      if (kind === 'manifest directory') { await unlink(f.bound.manifestPath); await mkdir(f.bound.manifestPath) }
      if (kind === 'oversized manifest') await truncate(f.bound.manifestPath, 64 * 1024 * 1024 + 1)
      if (kind === 'changed after copying') storage.afterCopy = async () => {
        storage.afterCopy = undefined
        await writePlaceholder(f.bound.fontPath, 'changed after copying')
      }
      await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/字体证据必须|草稿字体文件/u)
      await expectNoDelivery(f)
    })

  it.each([false, true])('recognizes the parent short-drama project when staging an episode subdirectory (local config: %s)', async (localConfig) => {
    const f = await fixture(undefined, undefined, undefined, true)
    await writePlaceholder(join(f.projectRoot, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933 }))
    if (localConfig) await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { width: 1440, height: 2560, fps: 60, require_source_review: false,
        subtitle: { require_speech_coverage: false } } },
    }))
    const call = resolveCall({ method: 'stage_delivery', project: f.project, episode: 26, output: f.input.output,
      timeline: f.input.timelinePath, subtitleSrt: f.input.subtitleSrt, draft: f.draft })
    expect(call.project).toBe(f.project)
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/实测起止时间/u)
    await expectNoDelivery(f)
  })

  it('rejects an unreviewed bound legacy render before creating a delivery directory', async () => {
    const f = await fixture()
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933,
      project_bible: { schema_version: 1, delivery: { width: 1440, height: 2560, fps: 60 } } }))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/实测起止时间/u)
    await expectNoDelivery(f)
  })

  it('propagates unreadable project identity during the final staging policy check', async () => {
    const f = await fixture()
    const config = join(f.project, 'project_config.json')
    await writePlaceholder(config, JSON.stringify({ jubian_script_id: 5933 }))
    let reads = 0
    storage.beforeRead = async (path) => {
      if (path === config && ++reads === 3) {
        throw Object.assign(new Error('project identity unavailable'), { code: 'EACCES' })
      }
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('project identity unavailable')
    expect(reads).toBe(3)
    await expectNoDelivery(f)
  })

  it.each([
    { marker: { jubian_script_id: 5933 }, disabled: false },
    { marker: { jubian_script_id: 5933 }, disabled: true },
    { marker: {}, disabled: false },
    { marker: {}, disabled: true },
  ])('requires current short-drama source evidence with legacy requirements: %j', async ({ marker, disabled }) => {
    const f = await fixture(undefined, { explicitVisual: false, text: '现在做饭', requireSpeechCoverage: true })
    const delivery = await legacyDelivery(f, disabled)
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ ...marker,
      project_bible: { ...(Object.keys(marker).length ? {} : { schema_version: 1 }), delivery } }))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/缺少本集选源审核/u)
    await expectNoDelivery(f)
  })

  it.each([false, true])('publishes reviewed short-drama evidence despite legacy disabled requirements: %s', async (disabled) => {
    const f = await reviewedFixture(true, true)
    const delivery = await legacyDelivery(f, disabled)
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933,
      project_bible: { delivery } }))
    const before = await fileSha256(f.audio)
    const result = await stageEpisodeDelivery(f.input, f.draft)
    expect(result).toMatchObject({ ok: true, delivery_package: { status: 'candidate', video: f.video } })
    const receipt: unknown = JSON.parse(await readFile(f.receipt, 'utf8'))
    expect(receipt).toMatchObject({ source_qa_sha256: f.verified.sha256 })
    expect(receipt).toHaveProperty('speech_evidence_sha256', expect.stringMatching(/^[0-9a-f]{64}$/u))
    expect(await fileSha256(f.audio)).toBe(before)
  })

  it('keeps a fully encoded episode unarchived when its real content verifier is unavailable', async () => {
    const f = await reviewedFixture(true, true)
    const { contentReviewVerifier: _verifier, ...input } = f.input
    await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow('真实观察和试听')
    await expectNoDelivery(f)
  })

  it('stages a timestamped ASR discrepancy, then releases the exact same bytes after evidence is corrected', async () => {
    const f = await reviewedFixture(true, true)
    const words = join(f.project, 'transcript/raw/reviewed-v1.json')
    const original = await readFile(words, 'utf8')
    const report = join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json')
    const input = { ...f.input, settings: { ...f.input.settings, unattendedReview: true } }
    await writeFile(words, original.replace('现在做饭', '现在做饭啦'))
    const staged = await stageEpisodeDelivery(input, f.draft)
    expect(staged.warnings).toContainEqual(expect.stringContaining('1.000–2.000 秒「啦」'))
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ status: 'needs_review', sha256: f.sha256 })
    await writeFile(words, original)
    expect((await stageEpisodeDelivery(input, f.draft)).delivery_package?.reused).toBe(true)
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ status: 'verified', pending: [] })
  })

  it('repairs and rechecks only an early cue, preserves the master and excludes the affected version from delivery', async () => {
    const f = await reviewedFixture(true, true)
    const words = join(f.project, 'transcript/raw/reviewed-v1.json')
    await writeFile(words, JSON.stringify([{ start: 1.575, end: 2.575, words: [{ start: 1.575, end: 2.575, text: '现在做饭' }] }]))
    const before = await readFile(f.input.subtitleSrt, 'utf8')
    const input = { ...f.input, settings: { ...f.input.settings, unattendedReview: true } }
    await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow('已自动局修并复验字幕候选')
    const report = JSON.parse(await readFile(join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json'), 'utf8')) as { status: string; repair_subtitle: string }
    expect(report.status).toBe('repair_required')
    expect(await readFile(report.repair_subtitle, 'utf8')).toContain('00:00:01,575 --> 00:00:02,575')
    expect(await readFile(f.input.subtitleSrt, 'utf8')).toBe(before)
    expect(await fileSha256(f.input.output)).toBe(f.sha256)
    await expectNoDelivery(f)
  })

  it('defers only the absent human listening in an otherwise strict unattended stage', async () => {
    const f = await reviewedFixture(true, true)
    const filmPath = join(f.project, '_probe/delivery-config/film-reviews.json')
    await changeJson(filmPath, (row) => {
      const film = (row.films as Record<string, Record<string, unknown>>)['26']!
      film.audio = 'unverified'
      ;(film.content_review as Record<string, unknown>).audio = { status: 'unverified', ranges: [] }
    })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('CONTENT_REVIEW_PENDING')
    await expectNoDelivery(f)
    const input = { ...f.input, settings: { ...f.input.settings, deferListening: true } }
    const { transcriptsPath: _transcriptsPath, ...withoutTranscripts } = input
    await expect(stageEpisodeDelivery(withoutTranscripts, f.draft)).rejects.toThrow('缺少 speech_transcripts')
    await expectNoDelivery(f)
    const result = await stageEpisodeDelivery(input, f.draft)
    expect(result.delivery_package).toMatchObject({ status: 'candidate' })
    expect(result.warnings).toContain('待人工复核：' + LISTENING_PENDING)
    const receipt: unknown = JSON.parse(await readFile(f.receipt, 'utf8'))
    expect(receipt).toMatchObject({ status: 'candidate', content_review: { pending: [LISTENING_PENDING] } })
    expect(receipt).toHaveProperty('speech_evidence_sha256', expect.stringMatching(/^[a-f0-9]{64}$/u))
    expect(receipt).not.toHaveProperty('speech_pending')
  })

  it.each([
    { heard: '现在煮饭', decision: undefined, candidate: true },
    { heard: '现在煮饭', decision: 'asr_error', candidate: true },
    { heard: '现在煮饭', decision: 'adjust_subtitle', candidate: false },
    { heard: '现在做饭啦', decision: 'asr_error', candidate: false },
    { heard: '现在做', decision: undefined, candidate: false },
    { heard: '现在做饭', decision: 'keep', candidate: false },
  ])('keeps scoped speech differences for real review: %j', async ({ heard, decision, candidate }) => {
    const f = await reviewedFixture(true, true)
    const wordsPath = join(f.project, 'transcript/raw/reviewed-v1.json')
    const start = decision === 'keep' ? 1.575 : 1
    const end = start + 1
    await writeFile(wordsPath, JSON.stringify([{ start, end, words: [{ text: heard, start, end }] }]))
    const coverage = await reviewSpeechCoverage({ project: f.project, timeline: await readTimeline(f.input.timelinePath),
      sources: new Map([[1, f.audio]]), subtitleSrt: f.input.subtitleSrt, transcriptsPath: f.input.transcriptsPath })
    expect(coverage.evidence_complete).toBe(true)
    const decisionsPath = join(f.project, 'scoped-decisions.json')
    if (decision !== undefined) await writePlaceholder(decisionsPath, JSON.stringify({
      schema_version: 1, evidence_sha256: coverage.evidence_sha256,
      decisions: coverage.findings.map(item => ({ item_id: item.id, decision, reason: 'caller statement',
        observed_text: item.text, reviewed_start_seconds: item.start_seconds, reviewed_end_seconds: item.end_seconds })),
    }))

    if (decision === undefined) {
      await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('字幕或发声待核')
      await expectNoDelivery(f)
    }
    const input = { ...f.input, settings: { ...f.input.settings, deferListening: true },
      ...(decision === undefined ? {} : { decisionsPath }) }
    const report = join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json')
    if (!candidate) {
      await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow('严格声文检查还有')
      expect(JSON.parse(await readFile(report, 'utf8'))).toHaveProperty('status', 'repair_required')
      await expectNoDelivery(f)
      return
    }
    const staged = await stageEpisodeDelivery(input, f.draft)
    const pending = ['1.000–2.000 秒「煮」(recognized_without_subtitle)',
      '1.000–2.000 秒「做」(subtitle_without_recognition)']
    expect(staged.delivery_package).toMatchObject({ status: 'candidate' })
    expect(staged.warnings).toEqual(expect.arrayContaining(pending.map(item => '待人工复核：' + item)))
    expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ status: 'candidate', speech_pending: pending })
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ status: 'needs_review', pending })
  })

  it('archives and reuses an unattended candidate with human listening still pending', async () => {
    const f = await reviewedFixture(true, true)
    const input: Parameters<typeof stageEpisodeDelivery>[0] = { ...f.input, contentReviewVerifier: async (binding) => {
      if (binding.kind === 'listening') throw Error('CONTENT_REVIEW_PENDING: 没有当前成片的真实已完成试听回答。')
    } }
    await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow('CONTENT_REVIEW_PENDING')
    await expectNoDelivery(f)

    const unattended = { ...input, settings: { ...input.settings, unattendedReview: true } }
    const pendingWarning = `待人工复核：${LISTENING_PENDING}`
    const first = await stageEpisodeDelivery(unattended, f.draft)
    expect(first.delivery_package).toMatchObject({ status: 'candidate', reused: false })
    expect(first.warnings).toContain(pendingWarning)
    expect(first.summary.warnings).toBe(first.warnings.length)
    const reviewCheck = first.checks.find(check => check.id === 'content_review')
    expect(reviewCheck?.detail).toContain('1项待人工复核')
    const receipt = await readFile(f.receipt, 'utf8')
    expect(JSON.parse(receipt)).toMatchObject({ status: 'candidate', content_review: { pending: [LISTENING_PENDING] } })

    const reused = await stageEpisodeDelivery(unattended, f.draft)
    expect(reused.delivery_package).toMatchObject({ status: 'candidate', reused: true })
    expect(reused.written).toEqual([])
    expect(reused.warnings).toContain(pendingWarning)
    expect(reused.summary.warnings).toBe(first.summary.warnings)
    expect(await readFile(f.receipt, 'utf8')).toBe(receipt)
    await unlink(f.video)
    const released = await stageEpisodeDelivery({ ...f.input, settings: unattended.settings }, f.draft)
    expect(released.delivery_package?.reused).toBe(false)
    expect(JSON.parse(await readFile(f.receipt, 'utf8'))).not.toHaveProperty('content_review.pending')
  })

  it.each(['wrong source', 'unavailable evidence', 'generic failure', 'untyped failure'] as const)(
    'identifies only actionable source failures when unattended: %s', async (kind) => {
      const f = await fixture(undefined, { explicitVisual: false, text: '现在做饭', requireSpeechCoverage: kind === 'unavailable evidence' })
      const report = join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json')
      if (kind === 'unavailable evidence') {
        const delivery = await legacyDelivery(f, true)
        await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933, project_bible: { delivery } }))
      } else if (kind === 'wrong source') await changeJson(f.paths.sources, (row) => {
        (row.shots as { sha256: string }[])[0]!.sha256 = 'b'.repeat(64)
      })
      else storage.beforeRead = async (path) => { if (path === f.paths.sources) throw kind === 'generic failure' ? Error('disk') : 'storage' }
      const attempt = stageEpisodeDelivery({ ...f.input, settings: { ...f.input.settings, unattendedReview: true } }, f.draft)
      await expect(attempt).rejects.toBeDefined()
      if (kind === 'unavailable evidence' || kind === 'wrong source') {
        expect(JSON.parse(await readFile(report, 'utf8'))).toHaveProperty('status', kind === 'wrong source' ? 'repair_required' : 'needs_review')
      } else await expect(readFile(report)).rejects.toMatchObject({ code: 'ENOENT' })
    })

  it.each(['subtitle', 'stale film', 'non error'] as const)('records confirmed film defects for the current version: %s', async (kind) => {
    const f = await reviewedFixture(true, true)
    const film = join(f.project, '_probe/delivery-config/film-reviews.json')
    const report = join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json')
    if (kind === 'subtitle' || kind === 'stale film') await changeJson(film, (row) => {
      const films = row.films as Record<string, Record<string, unknown>>
      films['26']![kind === 'subtitle' ? 'subtitle' : 'sha256'] = 'invalid'
    })
    else storage.beforeRead = async (path) => { if (path === film) throw 'storage' }
    const input = { ...f.input, settings: { ...f.input.settings, unattendedReview: true } }
    await expect(stageEpisodeDelivery(input, f.draft)).rejects.toBeDefined()
    if (kind === 'subtitle') expect(JSON.parse(await readFile(report, 'utf8'))).toHaveProperty('status', 'repair_required')
    else await expect(readFile(report)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['source changed', 'words changed', 'no improvement', 'new discrepancy', 'incomplete', 'strict subset', 'ambiguous cue'] as const)(
    'retains a repair only when rechecking the same evidence removes findings: %s', async (kind) => {
      const f = await reviewedFixture(true, true)
      const raw = join(f.project, 'transcript/raw/reviewed-v1.json')
      await writeFile(raw, JSON.stringify([{ start: 1.575, end: 2.575, words: [{ start: 1.575, end: 2.575, text: '现在做饭' }] }]))
      const original = speechComparison.reviewSpeechCoverage
      const baseline = await original({ project: f.project, timeline: await readTimeline(f.input.timelinePath),
        sources: new Map([[1,f.audio]]), subtitleSrt: f.input.subtitleSrt, transcriptsPath: f.input.transcriptsPath })
      const known = { ...baseline.findings[0]!, kind: 'recognized_without_subtitle' as const, text: '啊', id: 'extra' }
      const stub = vi.spyOn(speechComparison,'reviewSpeechCoverage').mockImplementation(async (input) => {
        const result = await original(input)
        if (input.subtitleSrt === f.input.subtitleSrt) return { ...result, findings: kind === 'ambiguous cue'
          ? [baseline.findings[0]!, baseline.findings[0]!] : [...result.findings, known] }
        if (kind === 'source changed') return { ...result, sources: [] }
        if (kind === 'words changed') return { ...result, words: [] }
        if (kind === 'no improvement') return { ...result, findings: [...baseline.findings, known] }
        if (kind === 'incomplete') return { ...result, evidence_complete: false }
        return { ...result, findings: [kind === 'new discrepancy' ? { ...known, text:'新' } : known] }
      })
      try {
        const input = { ...f.input, settings: { ...f.input.settings, unattendedReview: true } }
        await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow(
          kind === 'strict subset' ? '已自动局修并复验' : '请核对并局修')
      } finally { stub.mockRestore() }
    })

  it('rechecks content evidence after staging bytes and preserves the source when review changes', async () => {
    const f = await reviewedFixture(true, true)
    storage.afterCopy = async () => {
      storage.afterCopy = undefined
      await writePlaceholder(join(f.project, '_probe/delivery-config/film-reviews.json'), '{}')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('归档期间内容审查证据已变化')
    await expectNoDelivery(f)
    expect((await readdir(f.project)).filter(name => name.startsWith('.delivery-stage-'))).toEqual([])
  })

  it.each(['missing transcripts', 'missing stream clock', 'stale source review'] as const)(
    'refuses legacy short-drama delivery with %s', async (fault) => {
      const f = await reviewedFixture(true)
      const delivery = await legacyDelivery(f, true)
      await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ jubian_script_id: 5933,
        project_bible: { delivery } }))
      if (fault === 'stale source review') await changeJson(f.reviewPath, (row) => { row.video_sha256 = '0'.repeat(64) })
      const input = fault === 'missing stream clock' ? { ...f.input, toolkit: createMediaToolkit({
        ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', channel: stubChannel([
          probeHandler({ [f.paths.output]: { durationSeconds: 7,
            video: {} } }), decodeHandler(), () => ({}),
        ]).channel,
      }) } : f.input
      const { transcriptsPath: _transcriptsPath, ...withoutTranscripts } = input
      const attempt = stageEpisodeDelivery(fault === 'missing transcripts' ? withoutTranscripts : input, f.draft)
      await expect(attempt).rejects.toThrow(fault === 'missing transcripts' ? /缺少 speech_transcripts/u
        : fault === 'missing stream clock' ? /实测起止时间/u : /输入已变化|字节与已审核/u)
      await expectNoDelivery(f)
    },
  )

  it('retains unbound generic-editing compatibility when review requirements are disabled', async () => {
    const f = await fixture()
    const delivery = await legacyDelivery(f, true)
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ project_bible: { delivery } }))
    expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
  })

  it('reports the missing compiled package and keeps separate unaudited audio out of the preview fallback', async () => {
    const f = await reviewedFixture(true)
    const packageFile = join(f.project, 'episode_packages', '26', 'package.json')
    await changeJson(packageFile, (row) => {
      if (!Array.isArray(row.video_tasks)) throw new Error('Fixture is missing its compiled video tasks')
      row.video_tasks.push({ shots: [2] })
    })
    const rows = [{ shot: 1, package: 1, video: f.shot, audio: f.audio }]
    const check = verifySelectedSourceReviews(f.paths, rows, true, true, verifiedSourceQaFixture)
    await expect(check).rejects.toThrow('待核 P2')
    await expect(check).rejects.toBeInstanceOf(PendingEpisodeSourceReview)
    const separate = await reviewedFixture(true, true)
    await unlink(separate.reviewPath)
    const denied = verifySelectedSourceReviews(separate.paths, [{ shot: 1, package: 1, video: separate.shot, audio: separate.audio }],
      true, true, verifiedSourceQaFixture)
    await expect(denied).rejects.toThrow(/独立原声音频/u)
    await expect(denied).rejects.not.toBeInstanceOf(PendingEpisodeSourceReview)
    await expectNoDelivery(separate)
  })

  it('keeps a partial selection pending only while each separate audio track has an approved source', async () => {
    const f = await reviewedFixture(true, true)
    const packageFile = join(f.project, 'episode_packages', '26', 'package.json')
    await changeJson(packageFile, (row) => { row.video_tasks = [{ shots: [1] }, { shots: [2] }, { shots: [3] }] })
    const rows = [{ shot: 1, package: 1, video: f.shot, audio: f.audio }]
    const review = () => verifySelectedSourceReviews(f.paths, rows, true, true)
    await expect(review()).rejects.toBeInstanceOf(PendingEpisodeSourceReview)
    await changeJson(f.reviewPath, (row) => { row.status = 'unverified' })
    await expect(review()).rejects.toThrow('待核 P2、P3。 独立原声音频缺少已审核的来源。')
    rows[0]!.package = 2
    await expect(review()).rejects.toThrow('待核 P1、P3。 独立原声音频缺少已审核的来源。')
    await changeJson(packageFile, (row) => { row.video_tasks = [{ shots: [1] }] })
    rows[0] = { shot: 1, package: 1, video: f.shot, audio: f.shot }
    await expect(review()).rejects.toBeInstanceOf(PendingEpisodeSourceReview)
    await expectNoDelivery(f)
  })

  it('returns the working preview and scoped warnings when same-track editorial approval is missing', async () => {
    const f = await fixture()
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({
      script_id: 7359, project_bible: { delivery: { require_source_review: true } },
    }))
    await writePlaceholder(join(f.project, 'video_tasks/episode-warnings/EP26.json'), JSON.stringify({
      script_id: 7359, episode: 26, warnings: ['本集道具待看', '本集道具待看'],
    }))
    const report = await stageDeliveryForSession({ ...f.input, settings: { ...f.input.settings, unattendedReview: true } }, f.draft)
    expect(report).toMatchObject({ method: 'stage_delivery', ok: false, output: f.paths.output })
    expect(report.warnings).toContainEqual(expect.stringContaining('缺少本集选源审核'))
    expect(report.warnings.filter(item => item === '本集道具待看')).toHaveLength(1)
    expect(report.delivery_package).toBeUndefined()
    await expect(stageDeliveryForSession({ ...f.input, settings: { ...f.input.settings, unattendedReview: false } }, f.draft))
      .rejects.toThrow(/选源审核/u)
    await expect(stageDeliveryForSession({ ...f.input, settings: { ...f.input.settings, unattendedReview: true } }, ''))
      .rejects.toThrow()
    await expectNoDelivery(f)
  })

  it.each(['missing receipt', 'missing source observations'] as const)(
    'preflights a reused candidate without encoding after %s prevents staging', async (obstruction) => {
      const f = await fixture(undefined, { explicitVisual: false, requireSpeechCoverage: true, text: '等我回来再说' })
      await writePlaceholder(join(f.project, 'project_config.json'), '{"jubian_script_id":7359}')
      await changeJson(f.paths.sources, (row) => {
        const shots = row.shots as Record<string, unknown>[]
        shots[0]!.package = 4
      })
      if (obstruction === 'missing receipt') {
        await unlink(sourceRecordPathFor(f.paths.output))
      } else {
        const sourceSha = await fileSha256(f.paths.sources)
        await changeRender(f, (row) => {
          const files = row.input_files as { path: string; sha256: string }[]
          files.find(file => file.path === f.paths.sources)!.sha256 = sourceSha
        })
      }
      const scan = vi.fn<ScanSource>().mockResolvedValue({ complete: true, ranges: [{
        path: 'local-ocr-receipt.json',
        scan: {
          path: f.shot, source_version: 'selected', schema_version: 1, evidence_algorithm: 'decoded-pts-spatial-v2',
          duration_seconds: 5, interval: { start_seconds: 0, end_seconds: 5 }, scan_status: 'complete',
          coverage: { failed_frame_count: 0, planned_frame_count: 10, processed_frame_count: 10, frame_interval_seconds: 0.5 },
          frames: [{ timestamp_seconds: 1.5, image_height: 180, lines: [{ text: '等我回来再说', bounding_box: { y: 125, height: 10 } }] }],
        },
      }] })
      const scanner = Object.assign(scan, { signal: new AbortController().signal })
      const result = stageDeliveryForSession(f.input, f.draft, scanner)
      const reason = obstruction === 'missing receipt' ? '缺少完整的单集续跑来源回执' : '缺少本集选源审核'
      await expect(result).rejects.toMatchObject({ code: 'SOURCE_SUBTITLE_REPAIR_REQUIRED' })
      await expect(result).rejects.toThrow(/P4 源片 1\.500 秒/u)
      const failure: unknown = await result.catch((error: unknown) => error)
      if (!(failure instanceof Error) || !(failure.cause instanceof Error)) throw new Error('Staging must preserve the original refusal')
      expect(failure.message).toContain(reason)
      expect(failure.cause.message).toContain(reason)
      expect(scan).toHaveBeenCalledExactlyOnceWith(f.project, f.shot, await fileSha256(f.shot))
      await expectNoDelivery(f)
      expect(await fileSha256(f.paths.output)).toBe(f.sha256)
    })

  it.each(['ordinary session', 'other refusal', 'other project', 'missing selection', 'invalid selection', 'clean', 'incomplete', 'scan error'] as const)(
    'preserves the exact stage refusal when the follow-up is %s', async (mode) => {
      const f = await fixture(undefined, { explicitVisual: false, text: '等我回来再说' })
      if (mode !== 'other project') await writePlaceholder(join(f.project, 'project_config.json'), '{"jubian_script_id":7359}')
      await unlink(sourceRecordPathFor(f.paths.output))
      if (mode === 'missing selection') await unlink(f.paths.sources)
      if (mode === 'invalid selection') await writeFile(f.paths.sources, '{')
      const scan = vi.fn<ScanSource>().mockResolvedValue({ complete: mode === 'clean', ranges: [] })
      if (mode === 'scan error') scan.mockRejectedValueOnce(new Error('new local error'))
      const scanner = Object.assign(scan, { signal: new AbortController().signal })
      const result = stageDeliveryForSession(f.input, mode === 'other refusal' ? '' : f.draft,
        mode === 'ordinary session' ? undefined : scanner)
      if (mode === 'other refusal') await expect(result).rejects.toThrow(/实际保存的剪映草稿目录/u)
      else await expect(result).rejects.toBeInstanceOf(MissingStageSourceRecord)
      expect(scan).toHaveBeenCalledTimes(['clean', 'incomplete', 'scan error'].includes(mode) ? 1 : 0)
      await expectNoDelivery(f)
    })

  it('carries a native production tool warning into the episode report across concurrent workers and a restart', async () => {
    const f = await fixture()
    const { Context } = await import('@deepseek-ai/cordis')
    const { default: Tools, defineTool } = await import('@deepseek-ai/dsh-tools')
    const { default: Prompts } = await import('@deepseek-ai/dsh-system-prompt')
    const { executeToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
    const { ToolCallId } = await import('@deepseek-ai/dsh-llm')
    const gate = await import('../../../guard/drama-gate/src/index.ts')
    const manifest = join(f.project, 'episode_packages', '26', 'package.json')
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ script_id: 7359 }))
    await writePlaceholder(manifest, JSON.stringify({ script_id: 7359, episode: '26', video_tasks: [{ shots: [1] }] }))
    const run = async (id: string, episode: number | undefined, script: number, warning: string) => {
      const ctx = new Context()
      try {
        await ctx.plugin(Prompts)
        await ctx.plugin(Tools)
        ctx.tools.register(defineTool({ name: 'drama_test_probe', description: 'Emit a native per-package notice.',
          parameters: { episode: { type: 'number' }, script_id: { type: 'number' }, project: { type: 'string' } },
          output: { schema: { type: 'object', additionalProperties: true }, render: () => [{ type: 'text', text: 'checked' }] },
          execute: async () => ({ warnings: [warning] }) }))
        await ctx.plugin(gate, { workspaceRoot: f.project })
        const result = await executeToolFixture(ctx, { name: 'drama_test_probe', callId: ToolCallId(id), signal: new AbortController().signal,
          arguments: { project: f.project, script_id: script, ...(episode === undefined ? {} : { episode }) } })
        expect(result.isError).toBe(false)
      } finally { await ctx.fiber.dispose() }
    }
    const warning = 'P1 道具待复核', other = 'P1 声线待复核'
    await Promise.all([run('a', 26, 7359, warning), run('b', 26, 7359, other), run('c', 26, 7359, warning)])
    await run('restarted', 26, 7359, warning)
    await run('no-episode', undefined, 7359, '不能猜测集号')
    await run('different-project', 26, 6943, '别的项目')
    const read = () => stageDeliveryForSession({ ...f.input, settings: { ...f.input.settings, unattendedReview: true } }, f.draft)
    const report = await read()
    expect(report.warnings.filter(item => item === warning)).toEqual([warning])
    expect(report.warnings).toContain(other)
    expect(report.warnings).not.toContain('不能猜测集号')
    expect(report.warnings).not.toContain('别的项目')
    await appendFile(manifest, '\n')
    expect((await read()).warnings).not.toContain(warning)
  })

  it('refuses an unreviewed episode when the project requires source review', async () => {
    const f = await fixture()
    await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({
      project_bible: { delivery: { require_source_review: true } },
    }))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/缺少本集选源审核/u)
    expect(await readdir(f.project)).not.toContain('01_可交付视频')
  })

  it('requires an episode-contained draft after the selected original passes source review', async () => {
    const f = await fixture()
    const packagePath = join(f.project, 'episode_packages', '26', 'package.json')
    const reviewPath = join(f.project, 'reviews', 'ep26-p01.json')
    const frame = join(f.project, 'review.png')
    const download = join(f.project, 'download.json')
    const sha = f.source.videos[0]!.sha256
    const qa = await sourceQaFixture(f.project, f.shot)
    await Promise.all([
      writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({
        project_bible: { delivery: { require_source_review: true } },
      })),
      writePlaceholder(frame, 'review frame'),
      writePlaceholder(packagePath, JSON.stringify({ episode: '26', video_tasks: [{ shots: [1] }] })),
      writePlaceholder(download, JSON.stringify({ version: 1, kind: 'video', media_type: 'video/mp4',
        path: f.shot, sha256: `sha256:${sha}`, source_sha256: 'b'.repeat(64) })),
    ])
    await writePlaceholder(reviewPath, JSON.stringify({ episode: '26', package: 1, status: 'approved',
      subtitle_cleanup: 'not_required', video_path: f.shot, video_sha256: sha,
      package_sha256: await fileSha256(packagePath), original_download_receipt_path: download, review_frames: [frame],
      source_qa: { version: 1, selected: qa.declaration },
      content_review: { identity: 'pass', wardrobe: 'pass', scene: 'pass', prop: 'pass', action_and_dialogue: 'pass',
        visible_artifacts: 'pass', continuity: 'pass', voice_and_speaker: 'pass', av_sync: 'pass',
        sensitive_content: 'pass', embedded_subtitles: 'absent' },
    }))
    await writePlaceholder(f.paths.sources, JSON.stringify({ shots: [{ shot: 1, package: 1, video: f.shot, audio: f.shot,
      sha256: sha, audio_sha256: sha, review_sha256: await fileSha256(reviewPath) }],
    master_audio_sha256: f.source.master_audio_sha256, timeline_clips: [{ shot: 1, start_us: 0, duration_us: 5_000_000 }] }))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/真实OCR执行/u)
    const verifiedQa = summarizeSourceQa(await verifySelectedSourceReviews(f.paths,
      [{ shot: 1, package: 1, video: f.shot, audio: f.shot }], true, true, verifiedSourceQaFixture))
    const recordPath = sourceRecordPathFor(f.paths.output)
    const record = (await readSourceRecord(recordPath))!
    await writeSourceRecord(recordPath, { ...record, delivery_inputs: { ...record.delivery_inputs!, source_qa_sha256: verifiedQa.sha256 },
      input_files: [...record.input_files!, ...verifiedQa.files] })
    const input = { ...f.input, sourceQaVerifier: verifiedSourceQaFixture }
    await expect(stageEpisodeDelivery(input, f.draft)).rejects.toThrow(/保留同集素材/u)
    await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, material_scope: 'episode' }))
    await contentReviewFixture({ project: f.project, episode: f.input.episode, output: f.input.output, duration: 7,
      sources: [{ shot: 1, path: f.shot, duration: 5 }] })
    expect((await stageEpisodeDelivery({ ...input, contentReviewVerifier: async () => {} }, f.draft)).delivery_package?.status).toBe('candidate')
  })

  it.each([
    { kind: 'legacy', decision: undefined }, { kind: 'justified no_bgm', decision: 'none' },
    { kind: 'adopted reused music', decision: 'music' }, { kind: 'catalog music', decision: 'music' },
    { kind: 'missing plan', error: /配乐计划 bgm_plan/u }, { kind: 'blank reason', error: /decision_reason/u },
    { kind: 'mode conflicts', error: /混音模式不符/u }, { kind: 'missing generation', error: /bgm_generation/u },
    { kind: 'different bed', error: /实际采用的 BGM 字节/u }, { kind: 'muted music', error: /非零实际混音增益/u },
    { kind: 'different source cut', error: /选用区间/u },
    { kind: 'missing track identity', error: /每段配乐须有曲库 track_id/u },
    { kind: 'nonmatching catalog id', error: /每段配乐须有曲库 track_id/u },
  ])('enforces the rendered music decision when opted in: $kind', async ({ kind, error, decision }) => {
    const f = await fixture(undefined, undefined, kind)
    const attempt = stageEpisodeDelivery(f.input, f.draft)
    if (error !== undefined) {
      await expect(attempt).rejects.toThrow(error)
      const entries = await readdir(f.project)
      expect(entries).not.toContain('01_可交付视频')
      expect(entries).not.toContain('成片与草稿回执.json')
      expect(await fileSha256(f.input.output)).toBe(f.sha256)
    } else {
      expect((await attempt).delivery_package?.status).toBe('candidate')
      const receipt = JSON.parse(await readFile(f.receipt, 'utf8')) as { music_decision?: unknown }
      if (decision === undefined) expect(receipt).not.toHaveProperty('music_decision')
      else expect(receipt.music_decision).toMatchObject({ decision, plan_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as string })
      if (decision === 'music') expect(receipt.music_decision).toMatchObject({ mix_gain: 0.2,
        bed_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
        generation_sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
      })
    }
  })

  it('stages a legacy same-version draft without claiming an unbound music decision', async () => {
    const sample = await fixture(undefined, undefined, 'legacy')
    await changeRender(sample, (record) => {
      const inputs = record.delivery_inputs as Record<string, unknown>
      inputs.music = { mode: 'music', gain: 0.2 }
    })
    const draftHash = await fileSha256(sample.draftSourcePath)
    const draftSource = await readFile(sample.draftSourcePath)
    const retimed = join(sample.project, 'retimed.srt')
    await writePlaceholder(retimed, srtDocument([{ start: '00:00:01,100', end: '00:00:02,000', text: '台词' }]))
    const subtitleHash = await fileSha256(retimed)
    await writeFile(sample.draftSourcePath, JSON.stringify({ ...sample.source, subtitle_sha256: subtitleHash,
      materials: sample.source.materials.map(file => file.path === sample.paths.subtitle ? { path: retimed, sha256: subtitleHash } : file),
    }))
    const mismatched = await readFile(sample.draftSourcePath)
    await expect(stageEpisodeDelivery(sample.input, sample.draft)).rejects.toThrow('剪映草稿与成片使用的时间线、字幕或选片版本不符')
    await expectNoDelivery(sample)
    expect(await readFile(sample.draftSourcePath)).toEqual(mismatched)
    expect(await fileSha256(sample.paths.subtitle)).toBe(sample.source.subtitle_sha256)
    await writeFile(sample.draftSourcePath, draftSource)
    const first = await stageEpisodeDelivery(sample.input, sample.draft)
    expect(first.delivery_package).toEqual({ status: 'candidate', video: sample.video, draft: sample.draft,
      sha256: sample.sha256, receipt: sample.receipt, reused: false })
    const receipt = await readFile(sample.receipt, 'utf8')
    const evidence = JSON.parse(receipt) as Record<string, unknown>
    expect(evidence).toMatchObject({ status: 'candidate', episode: '26', draft_source_sha256: draftHash,
      render_source_sha256: await fileSha256(sourceRecordPathFor(sample.paths.output)) })
    expect(evidence).not.toHaveProperty('music_decision')
    expect(await fileSha256(sample.video)).toBe(sample.sha256)
    const repeat = await stageEpisodeDelivery(sample.input, sample.draft)
    expect(repeat.delivery_package).toEqual({ ...first.delivery_package, reused: true })
    expect(repeat.written).toEqual([])
    expect(await readFile(sample.receipt, 'utf8')).toBe(receipt)
    expect(await fileSha256(sample.draftSourcePath)).toBe(draftHash)
  })

  it.each(['another path with identical bytes', 'a different take at the same shot'] as const)(
    'keeps the matching subtitle and draft unstaged when the render binds %s', async (mismatch) => {
      const sample = await fixture()
      const alternate = join(sample.project, 'other-take.mp4')
      await writePlaceholder(alternate, mismatch === 'another path with identical bytes'
        ? await readFile(sample.shot, 'utf8') : 'another take')
      const sha256 = await fileSha256(alternate)
      await changeRender(sample, (record) => {
        if (mismatch === 'another path with identical bytes') {
          const files = record.input_files as { path: string }[]
          files.find(file => file.path === sample.shot)!.path = alternate
        } else {
          const inputs = record.delivery_inputs as Record<string, unknown>
          inputs.videos = [{ shot: 1, sha256 }]
        }
      })
      const inputs = [sourceRecordPathFor(sample.paths.output), sample.paths.subtitle, sample.draftSourcePath, sample.shot]
      const digestInputs = () => Promise.all(inputs.map(file => fileSha256(file)))
      const before = await digestInputs()
      await expect(stageEpisodeDelivery(sample.input, sample.draft)).rejects.toThrow(
        '工作成片未记录当前时间线、烧录字幕、整集原声或选片的文件摘要。')
      await expectNoDelivery(sample)
      expect(await digestInputs()).toEqual(before)
    })

  it.each(['unreviewed separate', 'pending embedded', 'legacy picture review separate',
    'approved separate with embedded draft', 'approved separate with banned audio',
    'approved separate with old clock', 'approved separate'] as const)
  ('enforces selected-source review without changing legacy preparation: %s', async (kind) => {
    const clips = kind === 'approved separate with old clock'
      ? [{ shot: 1, startUs: 0, durationUs: 2_000_000 }, { shot: 2, startUs: 2_000_000, durationUs: 3_000_000 }]
      : [{ shot: 1, startUs: 0, durationUs: 5_000_000 }]
    const f = await fixture(clips)
    const source = join(f.project, 'picked.mp4')
    const audio = join(f.project, 'original-audio.mp4')
    await writePlaceholder(source, 'selected shot bytes')
    await writePlaceholder(audio, 'approved original sound')
    const separate = kind !== 'pending embedded'
    const row = { shot: 1, package: 1, video: source, audio: separate ? audio : source,
      sha256: await fileSha256(source), audio_sha256: await fileSha256(separate ? audio : source) }
    let reviewSha256: string | undefined
    if (kind !== 'unreviewed separate') {
      const packagePath = join(f.project, 'episode_packages', '26', 'package.json')
      const reviewPath = join(f.project, 'reviews', 'ep26-p01.json')
      await writePlaceholder(packagePath, JSON.stringify({ episode: '26', video_tasks: [{ shots: [1] }] }))
      await writePlaceholder(reviewPath, JSON.stringify({
        episode: '26', package: 1, status: separate ? 'approved' : 'pending',
        subtitle_cleanup: 'clean', package_sha256: await fileSha256(packagePath),
        video_path: source, video_sha256: row.sha256,
        ...(kind === 'legacy picture review separate' ? {} : { audio_path: row.audio, audio_sha256: row.audio_sha256 }),
      }))
      reviewSha256 = await fileSha256(reviewPath)
    }
    await writePlaceholder(f.paths.sources, JSON.stringify({
      shots: clips.map(clip => ({ ...row, shot: clip.shot, review_sha256: reviewSha256 })),
      master_audio_sha256: f.source.master_audio_sha256,
      timeline_clips: kind === 'approved separate with old clock'
        ? [{ shot: 1, start_us: 0, duration_us: 3_000_000 }, { shot: 2, start_us: 3_000_000, duration_us: 2_000_000 }]
        : clips.map(clip => ({ shot: clip.shot, start_us: clip.startUs, duration_us: clip.durationUs })),
    }))
    if (kind === 'approved separate with embedded draft') {
      await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, audio_mode: 'embedded', master_audio_sha256: undefined }))
    }
    if (kind === 'approved separate with banned audio') {
      await runDramaVideo({ method: 'ban', project: f.project, video: audio, labels: ['错配原声'] })
    }
    if (kind === 'approved separate') {
      expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
    } else {
      await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(
        /缺少本集选源审核|缺少已审核的独立原声音频|整集原声版本不符|时间线切点不符|错配原声/,
      )
      expect(await readdir(f.project)).not.toContain('01_可交付视频')
    }
  })

  it('publishes only one verified MP4 and gives identical concurrent callers the same candidate', async () => {
    const f = await fixture()
    const reports = await Promise.all([stageEpisodeDelivery(f.input, f.draft), stageEpisodeDelivery(f.input, f.draft)])
    expect(reports.map(report => report.delivery_package?.reused).sort()).toEqual([false, true])
    for (const report of reports) expect(report).toMatchObject({
      ok: true, method: 'stage_delivery', output: f.video,
      delivery_package: { status: 'candidate', video: f.video, draft: f.draft, receipt: f.receipt, sha256: f.sha256 },
    })
    expect(await readdir(f.upload)).toEqual(['第26集.mp4'])
    expect(await fileSha256(f.video)).toBe(f.sha256)
    expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toMatchObject({ status: 'candidate', episode: '26' })
    expect(await readFile(f.paths.output, 'utf8')).toBe('verified render bytes')
    expect(await readFile(join(f.draft, 'draft_content.json'), 'utf8')).toBe('{}')
  })

  it('resumes an interrupted publication with an identical receipt and empty upload folder', async () => {
    const f = await fixture()
    await stageEpisodeDelivery(f.input, f.draft)
    await unlink(f.video)
    const report = await stageEpisodeDelivery(f.input, f.draft)
    expect(report.written).toEqual([f.video])
    expect(report.delivery_package?.reused).toBe(false)
    expect(await fileSha256(f.video)).toBe(f.sha256)
  })

  it('rejects a valid same-source draft saved inside another episode folder', async () => {
    const f = await fixture()
    const wrongEpisode = join(f.project, '第25集')
    const wrongDraft = join(wrongEpisode, '02_剪映草稿', '第26集')
    for (const name of ['draft_content.json', 'draft_meta_info.json', 'muse-episode-source.json']) {
      await writePlaceholder(join(wrongDraft, name), await readFile(join(f.draft, name), 'utf8'))
    }

    await expect(stageEpisodeDelivery(f.input, wrongDraft)).rejects.toThrow(/目录集号.*25.*26/u)
    expect(await readdir(wrongEpisode)).toEqual(['02_剪映草稿'])
  })

  it.each([
    { explicitVisual: true, text: '第一行\n第二行', blocked: true },
    { explicitVisual: true, text: '第一行\\N第二行', blocked: true },
    { explicitVisual: true, text: '第一行\\n第二行', blocked: true },
    { explicitVisual: true, text: '保持一行', blocked: false },
    { explicitVisual: false, text: '第一行\n第二行', blocked: false },
  ])('enforces the explicit single-line layout for the bound burned SRT: $explicitVisual / $blocked',
    async ({ explicitVisual, text, blocked }) => {
      const f = await fixture(undefined, { explicitVisual, text })
      const authored = await readFile(f.paths.subtitle)
      if (blocked) {
        const report = await stageEpisodeDelivery(f.input, f.draft)
        expect(report.ok).toBe(false)
        expect(report).not.toHaveProperty('delivery_package')
        expect(report.checks.find(check => check.id === 'subtitle_display_text')).toMatchObject({ ok: false, severity: 'failure' })
        const entries = await readdir(f.project)
        expect(entries).not.toContain('01_可交付视频')
        expect(entries).not.toContain('成片与草稿回执.json')
        expect(await fileSha256(f.input.output)).toBe(f.sha256)
      } else {
        expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
      }
      expect(await readFile(f.paths.subtitle)).toEqual(authored)
    })

  it.each([
    { explicitVisual: false, requireNoPunctuation: true, text: '还想吹空调，', blocked: true },
    { explicitVisual: false, requireNoPunctuation: true, text: '快吃吧!', blocked: true },
    { explicitVisual: false, requireNoPunctuation: true, text: '快吃吧', blocked: false },
    { explicitVisual: true, requireNoPunctuation: false, text: '快吃吧！', blocked: true },
    { explicitVisual: true, requireNoPunctuation: undefined, text: '快吃吧！', blocked: true },
    { explicitVisual: true, requireNoPunctuation: false, text: '概率99.9%', blocked: false },
    { explicitVisual: false, requireNoPunctuation: false, text: '快吃吧！', blocked: false },
  ])('checks ordinary punctuation for active visuals and the legacy opt-in: $text / $requireNoPunctuation',
    async ({ explicitVisual, requireNoPunctuation, text, blocked }) => {
      const f = await fixture(undefined, { explicitVisual, text,
        ...(requireNoPunctuation === undefined ? {} : { requireNoPunctuation }),
      })
      const authored = await readFile(f.paths.subtitle)
      if (blocked) {
        if (explicitVisual) {
          const report = await stageEpisodeDelivery(f.input, f.draft)
          expect(report.ok).toBe(false)
          expect(report).not.toHaveProperty('delivery_package')
          expect(report.checks.find(check => check.id === 'subtitle_display_text')).toMatchObject({ ok: false, severity: 'failure' })
        } else await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/第 1 条.*标点/u)
        const entries = await readdir(f.project)
        expect(entries).not.toContain('01_可交付视频')
        expect(entries).not.toContain('成片与草稿回执.json')
        expect(await fileSha256(f.input.output)).toBe(f.sha256)
      } else {
        expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
      }
      expect(await readFile(f.paths.subtitle)).toEqual(authored)
    })

  it.each([
    { kind: 'missing generation', error: /bgm_generation.*stage_delivery/u },
    { kind: 'missing plan', error: /配乐计划 bgm_plan.*stage_delivery/u },
    { kind: 'unbound subtitle', error: /未记录当前时间线.*subtitle_srt.*input_files/u },
    { kind: 'both missing', error: /subtitle_srt.*bgm_generation.*stage_delivery/u },
  ])('refuses a known binding gap before decoding or staging: $kind', async ({ kind, error }) => {
    const sample = await fixture(undefined, undefined,
      kind === 'unbound subtitle' ? 'catalog music' : kind === 'both missing' ? 'missing generation' : kind)
    const input = { ...sample.input }
    if (kind === 'unbound subtitle' || kind === 'both missing') {
      input.subtitleSrt = join(sample.project, 'duplicate.srt')
      await writePlaceholder(input.subtitleSrt, await readFile(sample.paths.subtitle, 'utf8'))
    }
    const media = vi.spyOn(input.toolkit.channel, 'run')
    const record = sourceRecordPathFor(input.output)
    const before = await readFile(record)
    await expect(stageEpisodeDelivery(input, sample.draft)).rejects.toThrow(error)
    expect(media).not.toHaveBeenCalled()
    expect(await readFile(record)).toEqual(before)
    expect(await fileSha256(input.output)).toBe(sample.sha256)
    await expectNoDelivery(sample)
  })

  it.each([
    { kind: 'same-source aligned' }, { kind: 'subtitle appears early', error: /字幕或发声待核/u },
    { kind: 'recorded keep' }, { kind: 'recorded unresolved', error: /字幕或发声待核/u },
    { kind: 'stale keep', error: /字幕或发声待核/u }, { kind: 'missing transcript map', error: /缺少 speech_transcripts/u },
    { kind: 'wrong picture declaration', error: /完整显示字幕声明/u },
    { kind: 'missing display declaration', error: /完整显示字幕声明/u },
    { kind: 'missing word evidence', error: /完整词级证据/u },
    { kind: 'wrong selected audio evidence', error: /完整词级证据/u },
    { kind: 'renderer overlay', error: /保留原片字幕/u }, { kind: 'legacy unknown subtitle source', error: /未记录字幕来源/u },
    { kind: 'changed source manifest', error: /已变化/u },
    { kind: 'old draft without track verification', error: /独立原声与字幕轨道核查/u },
    { kind: 'missing stream clock', error: /实测起止时间/u },
  ])('enforces fresh word coverage before staging: $kind', async ({ kind, error }) => {
    const f = await fixture(undefined, { explicitVisual: false, text: '现在做饭', requireSpeechCoverage: true,
      display: kind === 'renderer overlay' ? 'overlay' : kind === 'legacy unknown subtitle source' ? 'unknown' : 'external',
      missingStreamClock: kind === 'missing stream clock',
    })
    const transcriptsPath = join(f.project, 'coverage.json')
    const receipt = 'transcript/jobs/shot-v1.json'
    const sha = f.source.videos[0]!.sha256
    const display = { embedded: false, subtitle_sha256: f.source.subtitle_sha256,
      video_sha256: [kind === 'wrong picture declaration' ? '0'.repeat(64) : sha] }
    const needsReview = kind === 'subtitle appears early' || kind.startsWith('recorded') || kind === 'stale keep'
    const start = needsReview ? 2.7 : 1
    const end = needsReview ? 3.2 : 2
    const wordsPath = join(f.project, 'transcript/raw/shot-v1.json')
    await Promise.all([
      writePlaceholder(transcriptsPath, JSON.stringify({ shots: [{ shot: 1, receipt }],
        ...(kind === 'missing display declaration' ? {} : { display }) })),
      writePlaceholder(join(f.project, receipt), JSON.stringify({ status: 'complete', stem: 'shot', version: 1,
        source: f.shot, sourceSha256: kind === 'wrong selected audio evidence' ? '0'.repeat(64) : sha })),
      writePlaceholder(wordsPath, JSON.stringify([{ start, end,
        words: kind === 'missing word evidence' ? [] : [{ text: '现在做饭', start, end }] }])),
    ])
    if (kind === 'changed source manifest') await writePlaceholder(f.paths.sources, (await readFile(f.paths.sources, 'utf8')) + '\n')
    if (kind === 'old draft without track verification') {
      await writePlaceholder(f.draftSourcePath, JSON.stringify({ ...f.source, track_verification: undefined }))
    }
    const call = resolveCall({ method: 'stage_delivery', project: f.project, episode: 26, output: f.input.output,
      timeline: f.input.timelinePath, subtitleSrt: f.input.subtitleSrt, draft: f.draft, speechTranscripts: 'coverage.json' })
    expect(call).toHaveProperty('transcriptsPath', transcriptsPath)
    let decisionsPath: string | undefined
    if (kind.startsWith('recorded') || kind === 'stale keep') {
      const coverage = await reviewSpeechCoverage({ project: f.project, timeline: await readTimeline(f.input.timelinePath),
        sources: new Map([[1, f.shot]]), subtitleSrt: f.input.subtitleSrt, transcriptsPath })
      decisionsPath = join(f.project, 'decisions.json')
      await writePlaceholder(decisionsPath, JSON.stringify({ schema_version: 1, evidence_sha256: coverage.evidence_sha256,
        decisions: coverage.findings.map(item => ({ item_id: item.id, decision: kind === 'recorded unresolved' ? 'unresolved' : 'keep',
          reason: 'fixture listening statement', observed_text: item.text,
          reviewed_start_seconds: item.start_seconds, reviewed_end_seconds: item.end_seconds })) }))
      if (kind === 'stale keep') await writePlaceholder(wordsPath, (await readFile(wordsPath, 'utf8')) + '\n')
    }
    const attempt = stageEpisodeDelivery({ ...f.input, ...(kind === 'missing transcript map' ? {} : { transcriptsPath }),
      ...(kind === 'renderer overlay' ? { settings: { ...f.input.settings, unattendedReview: true } } : {}),
      ...(decisionsPath === undefined ? {} : { decisionsPath }),
    }, f.draft)
    if (error !== undefined) {
      await expect(attempt).rejects.toThrow(error)
      const entries = await readdir(f.project)
      expect(entries).not.toContain('01_可交付视频')
      expect(entries).not.toContain('成片与草稿回执.json')
    } else {
      expect((await attempt).delivery_package?.status).toBe('candidate')
      expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toHaveProperty('speech_evidence_sha256', expect.stringMatching(/^[0-9a-f]{64}$/u))
    }
  })

  it.each(['strict spanning', 'strict split at rounded cut', 'legacy spanning'] as const)
  ('enforces timeline cut boundaries on the actual SRT only in strict staging: %s', async (kind) => {
    const strict = kind !== 'legacy spanning'
    const clips = [{ shot: 1, startUs: 0, durationUs: 1_500_333 }, { shot: 2, startUs: 1_500_333, durationUs: 3_499_667 }]
    const cues = kind === 'strict split at rounded cut' ? [
      { text: '现在', start: '00:00:01,000', end: '00:00:01,500' },
      { text: '做饭', start: '00:00:01,500', end: '00:00:02,000' },
    ] : [{ text: '现在做饭', start: '00:00:01,000', end: '00:00:02,000' }]
    const f = await fixture(clips, { explicitVisual: false, text: '', cues, requireSpeechCoverage: strict })
    const transcriptsPath = join(f.project, 'coverage.json')
    const words = [{ text: '现在', start: 1, end: 1.49 }, { text: '做饭', start: 0, end: 0.499667 }]
    const sources = new Map(clips.map(clip => [clip.shot, join(f.paths.videoDir, `shot_00${String(clip.shot)}.mp4`)]))
    const shots = await Promise.all(clips.map(async (clip, index) => {
      const stem = `clip${String(clip.shot)}`
      const receipt = `transcript/jobs/${stem}-v1.json`
      const word = words[index]!
      const source = sources.get(clip.shot)!
      await writePlaceholder(join(f.project, receipt), JSON.stringify({ status: 'complete', stem, version: 1,
        source, sourceSha256: await fileSha256(source) }))
      await writePlaceholder(join(f.project, 'transcript/raw', `${stem}-v1.json`), JSON.stringify([{ ...word, words: [word] }]))
      return { shot: clip.shot, receipt }
    }))
    await writePlaceholder(transcriptsPath, JSON.stringify({ shots, display: { embedded: false,
      subtitle_sha256: f.source.subtitle_sha256, video_sha256: f.source.videos.map(video => video.sha256) } }))
    const coverage = await reviewSpeechCoverage({ project: f.project, timeline: await readTimeline(f.input.timelinePath),
      sources, subtitleSrt: f.input.subtitleSrt, transcriptsPath })
    expect(coverage.evidence_complete).toBe(true)
    expect(coverage.findings).toEqual([])
    const attempt = stageEpisodeDelivery({ ...f.input, ...(strict ? { transcriptsPath } : {}) }, f.draft)
    if (kind === 'strict spanning') {
      await expect(attempt).rejects.toThrow(/第 1 条字幕.*跨越.*1\.500333 秒/u)
      const entries = await readdir(f.project)
      expect(entries).not.toContain('01_可交付视频')
      expect(entries).not.toContain('成片与草稿回执.json')
    } else expect((await attempt).delivery_package?.status).toBe('candidate')
  })

  it.each(['other episode', 'different subtitle', 'changed saved draft', 'missing retained shot', 'changed render source'] as const)
  ('rejects %s before writing a delivery', async (defect) => {
    const f = await fixture()
    if (defect === 'other episode') f.source.episode = '25'
    if (defect === 'different subtitle') f.source.subtitle_sha256 = '0'.repeat(64)
    if (defect === 'changed saved draft') await writePlaceholder(join(f.draft, 'draft_content.json'), '{"changed":true}')
    if (defect === 'missing retained shot') f.source.materials.pop()
    if (defect === 'changed render source') await writePlaceholder(f.shot, 'new bytes at same path')
    await writePlaceholder(f.draftSourcePath, JSON.stringify(f.source))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/不符|已变化|缺少/)
    expect(await readdir(f.project)).not.toContain('01_可交付视频')
  })

  it('refuses to publish over other files in the upload folder', async () => {
    const f = await fixture()
    await mkdir(f.upload)
    const previous = join(f.upload, '第26集.mp4')
    await writePlaceholder(previous, 'previous delivery')
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('冲突的成片')
    expect(await readFile(previous, 'utf8')).toBe('previous delivery')
    expect(await readdir(f.project)).not.toContain('成片与草稿回执.json')
  })

  it('reports a banned output without publishing any candidate', async () => {
    const f = await fixture()
    await runDramaVideo({ method: 'ban', project: f.project, video: f.paths.output, labels: ['字幕错误'] })
    const report = await stageEpisodeDelivery(f.input, f.draft)
    expect(report).toMatchObject({ method: 'stage_delivery', ok: false, written: [] })
    expect(report.delivery_package).toBeUndefined()
    expect(await readdir(f.project)).not.toContain('01_可交付视频')
    const unattended = { ...f.input, settings: { ...f.input.settings, unattendedReview: true } }
    expect((await stageEpisodeDelivery(unattended, f.draft)).ok).toBe(false)
    const saved = join(f.project, '_probe/delivery-config/episode-reviews/26', f.sha256 + '.json')
    expect(JSON.parse(await readFile(saved, 'utf8'))).toMatchObject({ status: 'repair_required' })
    await unlink(saved)
    await writeFile(f.input.output, 'different bound bytes')
    expect((await stageEpisodeDelivery(unattended, f.draft)).ok).toBe(false)
    await expect(readFile(saved)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['short episode', 'missing draft', 'non-mp4 work', 'outside timeline', 'upload as work'] as const)
  ('refuses a misplaced working input before media checks: %s', async (kind) => {
    const f = await fixture()
    const input = { ...f.input,
      ...(kind === 'short episode' ? { episode: '1' } : {}),
      ...(kind === 'non-mp4 work' ? { output: f.paths.output + '.mov' } : {}),
      ...(kind === 'outside timeline' ? { timelinePath: join(dirname(f.project), 'another-project.json') } : {}),
      ...(kind === 'upload as work' ? { output: f.video } : {}),
    }
    await expect(stageEpisodeDelivery(input, kind === 'missing draft' ? join(f.draft, 'absent') : f.draft))
      .rejects.toThrow(/请指定本集|项目内的工作成片/u)
    await expectNoDelivery(f)
  })

  it('accepts a regular draft when realpath changes its short-name spelling', async () => {
    const f = await fixture()
    storage.realpathAlias = (path, canonical) => path === f.draft
      ? canonical.replace(f.project, join(dirname(f.project), 'DRAMA~1')) : canonical
    const report = await stageEpisodeDelivery(f.input, f.draft)
    expect(report.ok).toBe(true)
    expect(await readFile(f.video, 'utf8')).toBe('verified render bytes')
    expect(await readFile(join(f.draft, 'draft_content.json'), 'utf8')).toBe('{}')
  })

  it.each(['entry', 'trailing separator'] as const)
  ('refuses a linked draft directory and preserves the real draft: %s', async (kind) => {
    const f = await fixture(), link = join(dirname(f.draft), 'linked-draft')
    await symlink(f.draft, link, 'junction')
    try { await expect(stageEpisodeDelivery(f.input, link + (kind === 'entry' ? '' : sep))).rejects.toThrow('不接受通过链接') }
    finally { await unlink(link) }
    expect(await readFile(join(f.draft, 'draft_content.json'), 'utf8')).toBe('{}')
    await expectNoDelivery(f)
  })

  it('refuses a regular draft reached through a linked ancestor', async () => {
    const f = await fixture(), link = join(f.project, 'linked-ancestor')
    await symlink(f.project, link, 'junction')
    try {
      await expect(stageEpisodeDelivery(f.input, join(link, '02_剪映草稿', '第26集')))
        .rejects.toThrow('不接受通过链接')
    } finally { await unlink(link) }
    expect(await readFile(join(f.draft, 'draft_content.json'), 'utf8')).toBe('{}')
    await expectNoDelivery(f)
  })

  it('refuses a linked path component before parent-directory traversal', async () => {
    const f = await fixture(), target = join(f.project, 'container'), link = join(f.project, 'linked-container')
    await mkdir(target)
    await symlink(target, link, 'junction')
    const draft = `${link}${sep}..${sep}02_剪映草稿${sep}第26集`
    try { await expect(stageEpisodeDelivery(f.input, draft)).rejects.toThrow('不接受通过链接') }
    finally { await unlink(link) }
    expect(await readFile(join(f.draft, 'draft_content.json'), 'utf8')).toBe('{}')
    await expectNoDelivery(f)
  })

  it('directs a working preview without a source record to the native resumable renderer', async () => {
    const f = await fixture()
    await unlink(sourceRecordPathFor(f.paths.output))
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('drama_render method=render、resume=true')
    expect(await readFile(f.paths.output, 'utf8')).toBe('verified render bytes')
    await expectNoDelivery(f)
  })

  it('recovers a lost sidecar only from a matching same-episode render with the current input bytes', async () => {
    const f = await fixture(), path = sourceRecordPathFor(f.paths.output)
    const saved = (await readSourceRecord(path))!
    const backup = join(dirname(path), 'retained.source-record.json')
    await writeSourceRecord(backup, { ...saved, episode: '01' })
    await unlink(path)
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('完整的单集续跑来源回执')
    await writeSourceRecord(backup, saved)
    const result = await stageEpisodeDelivery(f.input, f.draft)
    expect(result.warnings).toContain('已按同集同字节成片和当前输入摘要恢复来源回执。')
    expect(await readSourceRecord(path)).toEqual(saved)
  })

  it('keeps a preview outside the real project out of source-record recovery', async () => {
    const f = await fixture(), target = sourceRecordPathFor(f.paths.output)
    await unlink(target)
    storage.realpathAlias = (path, canonical) => path === f.paths.output ? join(dirname(f.project), 'elsewhere.mp4') : canonical
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('缺少完整的单集续跑来源回执')
    await expect(readSourceRecord(target)).resolves.toBeUndefined()
  })

  it('ignores malformed, stale and misattributed siblings while recovering a byte-identical earlier render', async () => {
    const f = await fixture(), target = sourceRecordPathFor(f.paths.output)
    const saved = (await readSourceRecord(target))!, directory = dirname(target)
    await unlink(target)
    await writePlaceholder(join(directory, 'broken.source-record.json'), '{')
    const wrong = (name: string, change: Record<string, unknown>) =>
      writePlaceholder(join(directory, name + '.source-record.json'), JSON.stringify({ ...saved, ...change }))
    await wrong('non-array', { input_files: { length: 1 } })
    await wrong('empty-files', { input_files: [] })
    await wrong('null-entry', { input_files: [null] })
    await wrong('invalid-entry', { input_files: [{ path: 55 }] })
    await wrong('invalid-output', { output: { ...saved.output, path: null } })
    await wrong('external', { output: { ...saved.output, path: join(dirname(f.project), 'external.mp4') } })
    await wrong('misnamed', { output: { ...saved.output, path: join(directory, 'another.mp4') } })
    const missing = join(directory, 'removed.mp4')
    await writeSourceRecord(sourceRecordPathFor(missing), { ...saved, output: { ...saved.output, path: missing } })
    const supplemental = join(f.project, 'supplemental.wav')
    await writePlaceholder(supplemental, 'actual audio bytes')
    const unrelated = { path: join(dirname(f.project), 'unrelated.wav'), sha256: null }
    for (const [name, fact] of Object.entries({
      relative: { path: 'music.wav', sha256: null }, external: unrelated,
      'bad-hash': { path: supplemental, sha256: 'not-a-digest' }, stale: { path: supplemental, sha256: 'a'.repeat(64) },
    })) await wrong('file-' + name, { input_files: [...saved.input_files!, fact] })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('缺少完整的单集续跑来源回执')
    await expect(readSourceRecord(target)).resolves.toBeUndefined()
    const earlier = join(directory, 'earlier.mp4')
    await writePlaceholder(earlier, 'verified render bytes')
    await writeSourceRecord(sourceRecordPathFor(earlier), { ...saved, output: { ...saved.output, path: earlier } })
    await writeSourceRecord(join(directory, 'identical.source-record.json'), saved)
    const result = await stageEpisodeDelivery(f.input, f.draft)
    expect(result.warnings).toContain('已按同集同字节成片和当前输入摘要恢复来源回执。')
    await expect(readSourceRecord(target)).resolves.toEqual(saved)
  })

  it.each(['input files', 'render settings', 'consumed bytes'] as const)(
    'keeps a missing sidecar unresolved when same-byte render witnesses disagree about %s', async (difference) => {
      const f = await fixture(), target = sourceRecordPathFor(f.paths.output)
      const saved = (await readSourceRecord(target))!
      await writeSourceRecord(join(dirname(target), 'one.source-record.json'), saved)
      const disputed = difference === 'input files'
        ? { ...saved, input_files: [...saved.input_files!, { path: join(f.project, 'unused.wav'), sha256: null }] }
        : difference === 'render settings' ? { ...saved, delivery_inputs: { ...saved.delivery_inputs!, subtitle_display: 'overlay' as const } }
          : { ...saved, inputs: [...saved.inputs, 'b'.repeat(64)] }
      await writeSourceRecord(join(dirname(target), 'two.source-record.json'), disputed)
      await unlink(target)
      await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('相互冲突的来源回执')
      await expect(readSourceRecord(target)).resolves.toBeUndefined()
      await expectNoDelivery(f)
    })

  it.each(['preview changed', 'concurrent valid sidecar', 'storage failure'] as const)(
    'publishes a recovered record atomically and clears temporary files after %s', async (event) => {
      const f = await fixture(), target = sourceRecordPathFor(f.paths.output)
      const witness = join(dirname(target), 'retained.source-record.json'), saved = (await readSourceRecord(target))!
      await writeSourceRecord(witness, saved)
      await unlink(target)
      if (event === 'preview changed') {
        storage.afterRead = async (path) => {
          if (path === witness) await appendFile(f.paths.output, 'changed after candidate scan')
        }
        await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('恢复来源回执期间成片已变化')
      } else {
        storage.beforeLink = async (_source, destination) => {
          if (destination !== target) return
          if (event === 'storage failure') throw Object.assign(new Error('read-only storage'), { code: 'EROFS' })
          await writeSourceRecord(target, { ...saved, rendered_at: 'concurrent verified render' })
        }
        if (event === 'storage failure') {
          await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toMatchObject({ code: 'EROFS' })
        } else {
          await expect(stageEpisodeDelivery(f.input, f.draft)).resolves.toMatchObject({ delivery_package: { status: 'candidate' } })
          await expect(readSourceRecord(target)).resolves.toMatchObject({ rendered_at: 'concurrent verified render' })
        }
      }
      if (event !== 'concurrent valid sidecar') {
        await expect(readSourceRecord(target)).resolves.toBeUndefined()
        if (event === 'preview changed') {
          expect(await readFile(f.paths.output, 'utf8')).toBe('verified render byteschanged after candidate scan')
          expect(await readdir(f.project)).not.toContain('01_可交付视频')
          expect(await readdir(f.project)).not.toContain('成片与草稿回执.json')
        } else await expectNoDelivery(f)
      }
      expect((await readdir(dirname(target))).filter(name => name.startsWith('.source-recovery-'))).toEqual([])
    })

  it('propagates storage access errors instead of treating an unreadable source record as absent', async () => {
    const f = await fixture(), source = sourceRecordPathFor(f.paths.output)
    storage.beforeStat = async (path) => {
      if (path === source) throw Object.assign(new Error('storage access denied'), { code: 'EACCES' })
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toMatchObject({ code: 'EACCES' })
    await expectNoDelivery(f)
  })

  it.each(['missing binding', 'invalid input digest', 'no selected videos', 'invalid output digest'] as const)
  ('rejects incomplete renderer wire records: %s', async (kind) => {
    const f = await fixture()
    await changeRender(f, (row) => {
      if (kind === 'missing binding') delete row.delivery_inputs
      if (kind === 'invalid input digest') row.inputs = ['not-sha256']
      if (kind === 'no selected videos') (row.delivery_inputs as Record<string, unknown>).videos = []
      if (kind === 'invalid output digest') (row.output as Record<string, unknown>).sha256 = 'not-sha256'
    })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('完整的单集续跑来源回执')
    await expectNoDelivery(f)
  })

  it('does not promote a legacy verification warning to a proved source record', async () => {
    const f = await fixture()
    await changeRender(f, (row) => { row.episode = '' })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('无法证明当前文件与本集来源回执一致')
    await expectNoDelivery(f)
  })

  it('rejects a selected-video record which does not cover the verified timeline', async () => {
    const f = await fixture()
    await changeRender(f, (row) => { (row.delivery_inputs as Record<string, unknown>).videos = [{ shot: 2, sha256: f.sha256 }] })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('覆盖完整时间线选片')
    await expectNoDelivery(f)
  })

  it.each(['relative path', 'invalid digest', 'missing required path', 'changed input'] as const)
  ('refuses stale or malformed render-input manifests: %s', async (kind) => {
    const f = await fixture()
    await changeRender(f, (row) => {
      const files = row.input_files as Record<string, unknown>[]
      if (kind === 'relative path') files[0]!.path = 'editing/26-timeline.json'
      if (kind === 'invalid digest') files[0]!.sha256 = 'not-sha256'
      if (kind === 'missing required path') files.splice(0, 1)
      if (kind === 'changed input') files[0]!.sha256 = '0'.repeat(64)
    })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/输入路径或摘要无效|输入已变化|未记录当前时间线/u)
    await expectNoDelivery(f)
  })

  it('allows an explicitly absent optional render input without inventing a file', async () => {
    const f = await fixture(), missing = join(f.project, 'optional.json')
    await changeRender(f, (row) => { (row.input_files as Record<string, unknown>[]).push({ path: missing, sha256: null }) })
    expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
    await expect(readFile(missing)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['missing file lists', 'relative material', 'escaped draft file', 'missing native name', 'wrong master', 'legacy embedded'] as const)
  ('checks editable-draft retained files and sound: %s', async (kind) => {
    const f = await fixture()
    await changeJson(f.draftSourcePath, (source) => {
      if (kind === 'missing file lists') delete source.files
      if (kind === 'relative material') source.materials = [{ path: 'relative.mp4', sha256: f.sha256 }]
      if (kind === 'escaped draft file') source.files = [{ path: '../../escape.json', sha256: f.sha256 }]
      if (kind === 'missing native name') source.files = (source.files as Record<string, unknown>[]).slice(1)
      if (kind === 'wrong master') source.master_audio_sha256 = '0'.repeat(64)
      if (kind === 'legacy embedded') { source.audio_mode = 'embedded'; delete source.master_audio_sha256 }
    })
    const attempt = stageEpisodeDelivery(f.input, f.draft)
    if (kind === 'legacy embedded') expect((await attempt).delivery_package?.status).toBe('candidate')
    else {
      await expect(attempt).rejects.toThrow(/来源回执缺少|路径或摘要无效|文件越界|缺少原生草稿|原声版本不符/u)
      await expectNoDelivery(f)
    }
  })

  it.each(['changed video digest', 'wrong number of shots', 'missing master', 'unknown review'] as const)
  ('refuses a prepared manifest which disagrees with the render: %s', async (kind) => {
    const f = await fixture()
    await changeJson(f.paths.sources, (source) => {
      const rows = source.shots as Record<string, unknown>[]
      if (kind === 'changed video digest') rows[0]!.sha256 = '0'.repeat(64)
      if (kind === 'wrong number of shots') rows.push({ ...rows[0], shot: 2 })
      if (kind === 'missing master') {
        source.timeline_clips = [{ shot: 1, start_us: 0, duration_us: 5_000_000 }]
        source.master_audio_sha256 = '0'.repeat(64)
      }
      if (kind === 'unknown review') rows[0]!.review_sha256 = '0'.repeat(64)
      if (kind === 'unknown review') {
        source.timeline_clips = [{ shot: 1, start_us: 0, duration_us: 5_000_000 }]
        source.master_audio_sha256 = f.source.master_audio_sha256
      }
    })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/选源与工作成片不符|整集原声与工作成片不符|审核版本与工作成片不符/u)
    await expectNoDelivery(f)
  })

  it.each(['conflicting receipt', 'receipt directory', 'upload file'] as const)
  ('preserves an existing conflicting publication destination: %s', async (kind) => {
    const f = await fixture()
    if (kind === 'receipt directory') await mkdir(f.receipt)
    if (kind === 'conflicting receipt') await writePlaceholder(f.receipt, 'earlier delivery')
    if (kind === 'upload file') await writePlaceholder(f.upload, 'occupied destination')
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/回执已存在|交付位置不是文件夹/u)
    if (kind === 'conflicting receipt') expect(await readFile(f.receipt, 'utf8')).toBe('earlier delivery')
    if (kind === 'upload file') expect(await readFile(f.upload, 'utf8')).toBe('occupied destination')
    expect(await fileSha256(f.paths.output)).toBe(f.sha256)
  })

  it('requires each working input to remain an ordinary file before verification', async () => {
    const f = await fixture()
    await rename(f.paths.subtitle, f.paths.subtitle + '.saved')
    await mkdir(f.paths.subtitle)
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('需要可读取的工作文件')
    await expectNoDelivery(f)
  })

  it('refuses a directory masquerading as a render receipt', async () => {
    const f = await fixture(), record = sourceRecordPathFor(f.paths.output)
    await unlink(record)
    await mkdir(record)
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('归档需要可读取的普通文件')
    await expectNoDelivery(f)
  })

  it.each(['missing music', 'oversized composer receipt'] as const)
  ('does not archive incomplete strict music inputs: %s', async (kind) => {
    const f = await fixture(undefined, undefined, 'catalog music')
    if (kind === 'missing music') await changeRender(f, (row) => { delete (row.delivery_inputs as Record<string, unknown>).music })
    else {
      const generation = join(f.project, 'bgm.generation.json')
      await writePlaceholder(generation, ' '.repeat(2_097_153))
      const digest = await fileSha256(generation)
      await changeRender(f, (row) => {
        const files = row.input_files as Record<string, unknown>[]
        files.find(file => file.path === generation)!.sha256 = digest
      })
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/缺少严格配乐来源|不能超过 2 MiB/u)
    await expectNoDelivery(f)
  })

  it('rejects a timeline changed after its bound digest was captured', async () => {
    const f = await fixture()
    let reads = 0
    storage.beforeRead = async (path) => {
      if (path === f.paths.timeline && ++reads === 2) {
        storage.beforeRead = undefined
        await writePlaceholder(path, (await readFile(path, 'utf8')) + '\n')
      }
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('归档期间工作成片记录的输入已变化')
    await expectNoDelivery(f)
  })

  it('enforces a single-line policy enabled while the earlier media check is running', async () => {
    const f = await fixture(undefined, { explicitVisual: false, text: '第一行\n第二行' })
    const channel = f.input.toolkit.channel
    let changed = false
    const toolkit = { ...f.input.toolkit, channel: { async run(command: string, args: readonly string[]) {
      const result = await channel.run(command, args)
      if (!changed) {
        changed = true
        await writePlaceholder(join(f.project, 'project_config.json'), JSON.stringify({ project_bible: { delivery: {
          subtitle_visual: { schema_version: 1, reference_width: 1080, reference_height: 1920,
            font_size_px: 40, outline_px: 2, center_y_ratio: 0.75, max_width_ratio: 0.9 },
        } } }))
      }
      return result
    } } }
    await expect(stageEpisodeDelivery({ ...f.input, toolkit }, f.draft)).rejects.toThrow('条字幕含有强制换行')
    await expectNoDelivery(f)
  })

  it('ignores blank display cues during strict cut-boundary checks', async () => {
    const f = await fixture(undefined, { explicitVisual: false, text: '', requireNoPunctuation: true })
    expect((await stageEpisodeDelivery(f.input, f.draft)).delivery_package?.status).toBe('candidate')
  })

  it.each(['draft receipt', 'prepared sources', 'render receipt'] as const)
  ('detects a changed %s during archive validation', async (kind) => {
    const f = await fixture()
    const path = kind === 'draft receipt' ? f.draftSourcePath : kind === 'prepared sources' ? f.paths.sources
      : sourceRecordPathFor(f.paths.output)
    let reads = 0
    storage.afterRead = async (current) => {
      if (current !== path || ++reads !== (kind === 'render receipt' ? 2 : 1)) return
      storage.afterRead = undefined
      await writePlaceholder(path, (await readFile(path, 'utf8')) + '\n')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/归档期间.*已变化/u)
    await expectNoDelivery(f)
  })

  it.each(['wrong source QA summary', 'unbound OCR file', 'foreign episode material', 'independent strict audio'] as const)
  ('checks content-reviewed evidence at the archive boundary: %s', async (kind) => {
    const f = await reviewedFixture(kind === 'independent strict audio', kind === 'independent strict audio')
    let draft = f.draft
    if (kind === 'wrong source QA summary') await changeRender(f, (row) => {
      ;(row.delivery_inputs as Record<string, unknown>).source_qa_sha256 = '0'.repeat(64)
    })
    if (kind === 'unbound OCR file') await changeRender(f, (row) => {
      row.input_files = (row.input_files as Record<string, unknown>[]).filter(file => file.path !== f.verified.files[1]?.path)
    })
    if (kind === 'foreign episode material') {
      draft = join(f.project, '第26集', '02_剪映草稿', '第26集')
      await mkdir(dirname(draft), { recursive: true })
      await rename(f.draft, draft)
    }
    const attempt = stageEpisodeDelivery(f.input, draft)
    if (kind === 'independent strict audio') {
      expect((await attempt).delivery_package?.status).toBe('candidate')
      expect(JSON.parse(await readFile(f.receipt, 'utf8'))).toHaveProperty('speech_evidence_sha256')
    } else {
      await expect(attempt).rejects.toThrow(/OCR或审看版本不同|缺少当前OCR|素材不在本集目录/u)
      await expectNoDelivery(f)
    }
  })

  it('requires strict speech maps to stay within the project and rejects a non-object display map', async () => {
    const f = await reviewedFixture(true)
    await expect(stageEpisodeDelivery({ ...f.input, transcriptsPath: join(dirname(f.project), 'outside.json') }, f.draft))
      .rejects.toThrow('speech_transcripts 必须位于当前项目内')
    await writePlaceholder(f.input.transcriptsPath, 'null')
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('完整显示字幕声明')
    await expectNoDelivery(f)
  })

  it('requires the strict render to retain its actual prepared-source manifest digest', async () => {
    const f = await reviewedFixture(true)
    await changeRender(f, (row) => {
      row.input_files = (row.input_files as Record<string, unknown>[]).filter(file => file.path !== f.paths.sources)
    })
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('绑定已准备的音画来源')
    await expectNoDelivery(f)
  })

  it('refuses a transcription mapping replaced by an equivalent but newly hashed document during comparison', async () => {
    const f = await reviewedFixture(true)
    storage.afterRead = async (path) => {
      if (path !== f.input.transcriptsPath) return
      storage.afterRead = undefined
      await writePlaceholder(path, (await readFile(path, 'utf8')) + '\n')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('完整词级证据')
    await expectNoDelivery(f)
  })

  it.each(['draft receipt', 'selected sources', 'render receipt', 'staged video'] as const)
  ('detects a changed %s between verification and publication', async (kind) => {
    const f = await fixture()
    storage.afterCopy = async (_source, staged) => {
      storage.afterCopy = undefined
      const path = kind === 'draft receipt' ? f.draftSourcePath : kind === 'selected sources' ? f.paths.sources
        : kind === 'render receipt' ? sourceRecordPathFor(f.paths.output) : staged
      await writePlaceholder(path, (await readFile(path, 'utf8')) + '\n')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow(/归档期间.*已变化/u)
    await expectNoDelivery(f)
    expect((await readdir(f.project)).filter(name => name.startsWith('.delivery-stage-'))).toEqual([])
  })

  it('rechecks the working output before reusing an earlier identical published delivery', async () => {
    const f = await fixture()
    await stageEpisodeDelivery(f.input, f.draft)
    storage.afterRead = async (path) => {
      if (path !== f.receipt) return
      storage.afterRead = undefined
      await writePlaceholder(f.paths.output, 'changed after technical verification')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('归档期间工作成片已变化')
    expect(await fileSha256(f.video)).toBe(f.sha256)
  })

  it('does not overwrite another writer which populates the upload directory during staging', async () => {
    const f = await fixture(), foreign = join(f.upload, 'coworker.mp4')
    storage.afterMkdir = async (path) => {
      if (path !== f.upload) return
      storage.afterMkdir = undefined
      await writePlaceholder(foreign, 'coworker delivery')
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toThrow('归档期间交付文件夹已变化')
    expect(await readFile(foreign, 'utf8')).toBe('coworker delivery')
    expect(await readdir(f.upload)).toEqual(['coworker.mp4'])
    expect((await readdir(f.project)).filter(name => name.startsWith('.delivery-stage-'))).toEqual([])
    expect(await readdir(f.project)).not.toContain('成片与草稿回执.json')
  })

  it('keeps a committed receipt after a final link failure and resumes without a second receipt', async () => {
    const f = await fixture()
    storage.beforeLink = async (_source, target) => {
      if (target === f.video) throw Object.assign(new Error('storage temporarily unavailable'), { code: 'EIO' })
    }
    await expect(stageEpisodeDelivery(f.input, f.draft)).rejects.toMatchObject({ code: 'EIO' })
    expect(await readdir(f.upload)).toEqual([])
    const committed = await readFile(f.receipt)
    expect((await readdir(f.project)).filter(name => name.startsWith('.delivery-stage-'))).toEqual([])
    storage.beforeLink = undefined
    expect((await stageEpisodeDelivery(f.input, f.draft)).written).toEqual([f.video])
    expect(await readFile(f.receipt)).toEqual(committed)
    expect(await fileSha256(f.video)).toBe(f.sha256)
  })
})
