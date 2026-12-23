/** Publish a verified working MP4 next to its same-source editable draft. */

import { createHash } from 'node:crypto'
import { copyFile, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, format, isAbsolute, parse, relative, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { hasSeparateAudio, verifySelectedSourceReviews } from './approved-sources.ts'
import { checkMusicDecision } from './bgm.ts'
import { fileSha256 } from './cache.ts'
import { findShortDramaProject, resolveDeliveryPolicy } from './delivery-policy.ts'
import { episodePaths, shotFileName } from './paths.ts'
import { deliveryFrameTimeUs, deliveryPictureClockSchema, planDeliveryPictureClock, requireRenderedPicturePts,
  type DeliveryPictureClock } from './picture-clock.ts'
import type { OfflineWordReceiptVerifier } from './offline-word-evidence.ts'
import { parseShotManifest, verifyPreparedSubtitleClock } from './prepare.ts'
import { readSourceRecord, sourceRecordPathFor, writeSourceRecord, type DeliveryRenderInputs, type DeliverySourceRecord } from './source-record.ts'
import { episodeReviewDirectory, localTimingCorrection, recordEpisodeReview } from './episode-review-status.ts'
import { reviewSpeechCoverage, type SpeechCoverageReport } from './speech-coverage.ts'
import { subtitleClockPath } from './subtitle-clock.ts'
import { activeSubtitleVisual } from './subtitle-visual.ts'
import { parseSrtDocument } from './subtitles.ts'
import { parseTimelineDocument } from './timeline.ts'
import type { DramaRenderReport, Timeline, TimelineClip } from './types.ts'
import { verifyEpisode, type VerifyInput } from './verify.ts'
import { summarizeSourceQa, type SourceQaVerifier } from './source-qa.ts'
import { assertVideoHashesAllowed } from './video.ts'
import { verifyEpisodeContentReview, type ContentReviewVerifier } from './content-review.ts'
import { verifyDraftSubtitleFont } from './draft-font.ts'
import { renderedDraftMixSchema, verifyRenderedDraftMix, type RenderedDraftMix } from './draft-playback-mix.ts'

const DRAFTS = '02_剪映草稿'
const UPLOAD = '01_可交付视频'
const DRAFT_SOURCE = 'muse-episode-source.json'
const RECEIPT = '成片与草稿回执.json'
const DRAFT_FILES = ['draft_content.json', 'draft_meta_info.json']
const CANDIDATE_WARNING = '已归档技术检查通过的候选，画面、对白与字幕同步仍待内容验收。'

interface StageDeliveryInput extends VerifyInput {
  readonly transcriptsPath?: string
  readonly decisionsPath?: string
  readonly sourceQaVerifier?: SourceQaVerifier
  readonly contentReviewVerifier?: ContentReviewVerifier
  readonly verifyOfflineWords?: OfflineWordReceiptVerifier
}

const digest = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function list(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

function inside(root: string, path: string): boolean {
  const name = relative(root, path)
  return name !== '' && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name)
}

async function localEntry(path: string) {
  try {
    // A trailing separator can make lstat follow a directory link; keep every raw parent component.
    let current = format(parse(path))
    const info = await lstat(current)
    let entry = info
    // Realpath can expand Windows short names without traversing a link.
    for (;;) {
      if (entry.isSymbolicLink()) throw new Error(`交付归档不接受通过链接访问的文件或目录：${path}`)
      const parent = dirname(current)
      if (parent === current) return info
      current = parent
      entry = await lstat(current)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

async function localDigest(path: string, optional?: false): Promise<string>
async function localDigest(path: string, optional: boolean): Promise<string | null>
async function localDigest(path: string, optional = false): Promise<string | null> {
  const info = await localEntry(path)
  if (optional && info === undefined) return null
  if (!info?.isFile()) throw new Error(`交付归档需要可读取的普通文件：${path}`)
  return await fileSha256(path)
}

/** Read the same bytes the render receipt identifies before using them for a layout decision. */
async function readBoundText(path: string, expected: string): Promise<string> {
  const bytes = await readFile(path)
  if (createHash('sha256').update(bytes).digest('hex') !== expected) {
    throw new Error(`归档期间工作成片记录的输入已变化：${path}`)
  }
  return bytes.toString('utf8')
}

/** Read back the saved mix track and its editable, muted original tracks. */
function draftPlaybackFiles(native: unknown, mix: RenderedDraftMix, retained: ReadonlyMap<string, string>, masterSha: string) {
  const mismatch = () => new Error('剪映草稿必须完整播放本集已验成片混音，同时保留静音的可编辑原声、配乐及片尾。')
  if (!object(native) || !object(native.config) || native.config.video_mute !== false || !list(native.tracks)
    || !object(native.materials) || !list(native.materials.audios) || !list(native.materials.speeds)
    || typeof native.duration !== 'number' || !Number.isSafeInteger(native.duration)
    || native.duration < mix.duration_us) throw mismatch()

  const tracks = native.tracks
  const namedAudio = (name: string) => {
    const matches = tracks.filter(track => object(track) && track.type === 'audio' && track.name === name)
    const track = matches.length === 1 ? matches[0] : undefined
    if (!object(track) || !list(track.segments) || track.segments.length !== 1) throw mismatch()
    return { track, segment: track.segments[0] }
  }
  const { track: mixTrack, segment: mixSegment } = namedAudio('成片混音')
  const { segment: masterSegment } = namedAudio('主音频轨道')
  const materials = native.materials.audios
  const audioMaterial = (segment: unknown) => {
    if (!object(segment) || typeof segment.material_id !== 'string' || segment.material_id === '') throw mismatch()
    const matches = materials.filter(row => object(row) && row.id === segment.material_id)
    const row = matches.length === 1 ? matches[0] : undefined
    if (!object(row) || typeof row.path !== 'string' || !isAbsolute(row.path)) throw mismatch()
    return { path: resolve(row.path), row }
  }

  const playback = audioMaterial(mixSegment)
  const master = audioMaterial(masterSegment)
  if (master.path === playback.path || retained.get(master.path) !== masterSha || playback.path !== resolve(mix.path)
    || retained.get(playback.path) !== mix.sha256 || playback.row.duration !== mix.duration_us
    || playback.row.type !== 'extract_music' || playback.row.effect_id !== '' || playback.row.formula_id !== ''
    || mixTrack.attribute !== 0 || mixTrack.flag !== 0 || !object(mixSegment)
    || mixSegment.volume !== 1 || mixSegment.speed !== 1 || mixSegment.visible !== true || mixSegment.reverse !== false
    || mixSegment.track_attribute !== 0 || mixSegment.is_tone_modify !== false
    || !list(mixSegment.common_keyframes) || mixSegment.common_keyframes.length !== 0
    || !list(mixSegment.keyframe_refs) || mixSegment.keyframe_refs.length !== 0
    || !list(mixSegment.extra_material_refs) || mixSegment.extra_material_refs.length !== 1
    || typeof mixSegment.extra_material_refs[0] !== 'string'
    || [mixSegment.source_timerange, mixSegment.target_timerange].some(range =>
      !object(range) || range.start !== 0 || range.duration !== mix.duration_us)) throw mismatch()

  const speedId = mixSegment.extra_material_refs[0]
  const speedRows = native.materials.speeds.filter(row => object(row) && row.id === speedId)
  const speed = speedRows.length === 1 ? speedRows[0] : undefined
  if (!object(speed) || speed.type !== 'speed' || speed.speed !== 1 || speed.mode !== 0 || speed.curve_speed !== null
    || Object.entries(native.materials).some(([group, rows]) => group !== 'speeds'
      && list(rows) && rows.some(row => object(row) && row.id === speedId))) throw mismatch()

  const files = new Map([[playback.path, mix.sha256]])
  for (const track of tracks) {
    if (!object(track) || (track.type !== 'audio' && track.type !== 'video' && track.type !== 'text')
      || !list(track.segments)) throw mismatch()
    if (track === mixTrack || track.type === 'text') continue
    for (const segment of track.segments) {
      if (!object(segment) || segment.volume !== 0 || [segment.common_keyframes, segment.keyframe_refs].some(keys =>
        keys !== undefined && (!list(keys) || keys.length !== 0))) throw mismatch()
      if (track.type !== 'audio') continue
      const { path } = audioMaterial(segment)
      const sha256 = retained.get(path)
      if (sha256 === undefined || path === playback.path) throw mismatch()
      files.set(path, sha256)
    }
  }
  return [...files].map(([path, sha256]) => ({ path, sha256 }))
}

interface DraftPicturePolicy {
  readonly timeline: Timeline
  readonly fps: number
  readonly endingSeconds: number
}

function draftPictureMismatch(): Error {
  return new Error('原生剪映草稿与正式成片的画面切点、素材或片尾起点不符。请用本次时间线重新生成配套草稿。')
}

interface PairedPictureShot {
  readonly original: TimelineClip
  readonly rendered: DeliveryRenderInputs['videos'][number]
}

/**
 * Bind a picture-clock cut to the same shot in the authored timeline and the native render receipt.
 * @param shot - Shot on the measured picture clock.
 * @param original - Timeline clip at the same position.
 * @param rendered - Bound picture source at the same position.
 * @returns The matching authored clip and native picture source.
 */
export function requirePairedPictureShot(shot: number, original: TimelineClip | undefined,
  rendered: DeliveryRenderInputs['videos'][number] | undefined): PairedPictureShot {
  if (original?.shot !== shot || rendered?.shot !== shot) throw draftPictureMismatch()
  return { original, rendered }
}

/** Match the saved body and ending ranges to the same cuts and retained source bytes. */
function draftPictureFiles(input: DraftPicturePolicy & {
  readonly clock: DeliveryPictureClock
  readonly native: unknown
  readonly draft: string
  readonly episode: string
  readonly render: DeliveryRenderInputs
  readonly retained: ReadonlyMap<string, string>
  readonly mix?: RenderedDraftMix | undefined
}) {
  const { timeline, native, clock, fps, endingSeconds, retained, episode, draft, render, mix } = input
  const endingFrames = endingSeconds * fps
  const pictureEnd = deliveryFrameTimeUs(clock.total_frames, fps)
  const audioEnd = mix?.duration_us ?? pictureEnd
  // A decoded 48 kHz audio endpoint may round up by half a sample or end within the last video frame.
  if (!isDeepStrictEqual(clock, planDeliveryPictureClock(timeline.clips, fps, endingSeconds)) || audioEnd - pictureEnd > 11
    || pictureEnd - audioEnd > Math.ceil(1_000_000 / fps)
    || !object(native) || native.fps !== fps || native.duration !== Math.max(pictureEnd, audioEnd)
    || !list(native.tracks) || !object(native.materials) || !list(native.materials.videos)) throw draftPictureMismatch()

  const namedTracks = native.tracks.filter(track => object(track) && track.type === 'video' && track.name === '视频轨道')
  const track = namedTracks.length === 1 ? namedTracks[0] : undefined
  if (!object(track) || !list(track.segments)
    || track.segments.length !== clock.clips.length + Number(endingFrames > 0)) throw draftPictureMismatch()
  const segments = track.segments
  const videos = native.materials.videos

  // Bind the batch through its retained timeline path and hash, then derive exact media paths inside that batch.
  const batches = resolve(draft, '..', '..', '制作资料', '剪映素材')
  const stages = [...retained].filter(([path, sha]) => {
    const [batch, group, file, ...extra] = relative(batches, path).split(sep)
    return sha === render.timeline_sha256 && inside(batches, path) && batch !== undefined && group === '05_timeline'
      && file === `${episode}.timeline.json` && extra.length === 0
  })
  const stageTimeline = stages.length === 1 ? stages[0]?.[0] : undefined
  if (stageTimeline === undefined) throw draftPictureMismatch()
  const stage = dirname(dirname(stageTimeline))

  const match = (index: number, start: number, duration: number, sourceLength: number, path: string, type: 'video' | 'photo') => {
    const segment = segments[index]
    if (!object(segment) || !object(segment.target_timerange) || segment.target_timerange.start !== start
      || segment.target_timerange.duration !== duration || !object(segment.source_timerange)
      || segment.source_timerange.start !== 0 || segment.source_timerange.duration !== sourceLength
      || segment.speed !== 1 || segment.reverse !== false || segment.visible !== true
      || typeof segment.material_id !== 'string' || segment.material_id === '') throw draftPictureMismatch()
    const matches = videos.filter(row => object(row) && row.id === segment.material_id)
    const material = matches.length === 1 ? matches[0] : undefined
    const sha256 = retained.get(path)
    if (!object(material) || material.type !== type || typeof material.path !== 'string' || !isAbsolute(material.path)
      || resolve(material.path) !== path || sha256 === undefined) throw draftPictureMismatch()
    return { path, sha256 }
  }
  const files = clock.clips.map((clip, index) => {
    const { original, rendered } = requirePairedPictureShot(clip.shot, timeline.clips[index], render.videos[index])
    const selected = match(index, clip.start_us, clip.duration_us, original.durationUs,
      resolve(stage, '02_media', episode, shotFileName(clip.shot)), 'video')
    if (selected.sha256 !== rendered.sha256) throw draftPictureMismatch()
    return selected
  })
  if (endingFrames > 0) {
    const endingLength = endingSeconds * 1_000_000
    files.push(match(clock.clips.length, clock.body_end_us, endingLength, endingLength,
      resolve(draft, 'Resources', 'last_video_tail_frame.png'), 'photo'))
  }
  return files
}

function musicBindings(project: string, music: DeliveryRenderInputs['music'],
  checked: ReadonlyMap<string, string | null>) {
  const mode: unknown = music?.mode
  if (!object(music) || (mode !== 'music' && mode !== 'none') || typeof music.gain !== 'number') {
    return { problem: '工作成片缺少严格配乐来源，请以当前配乐决定重新执行 resume=true 渲染。' }
  }
  const missing: string[] = []
  const bound = (path: string | undefined, label: string) => {
    const sha = typeof path === 'string' && isAbsolute(path) && inside(project, path)
      ? checked.get(resolve(path)) : undefined
    if (path !== undefined && digest(sha)) return { path, sha }
    missing.push(label)
    return undefined
  }
  const plan = bound(music.plan_path, '配乐计划 bgm_plan')
  const bed = music.mode === 'music' || music.bed_path !== undefined ? bound(music.bed_path, '实际采用的 BGM') : undefined
  const generation = music.mode === 'music' ? bound(music.generation_path, 'drama_bgm 合成收据 bgm_generation') : undefined
  if (plan === undefined || missing.length > 0) {
    return { problem: `严格配乐归档需要渲染回执绑定本集${missing.join('、')}。stage_delivery 不能补绑；`
      + '保留原件，先核对同版工作成片，确实缺失时在 render 补齐并用 resume=true。' }
  }
  return { music, plan, bed, generation }
}

/** Use the renderer's exact consumed inputs when checking the episode's music decision. */
async function checkBoundMusicDecision(input: VerifyInput, bindings: ReturnType<typeof musicBindings>, bodyEnd: number) {
  if (bindings.problem !== undefined) throw new HarnessError(bindings.problem, 'STAGE_MUSIC_BINDING')
  const { music, plan, bed, generation } = bindings
  if (generation !== undefined) {
    const file = await localEntry(generation.path)
    if (!file?.isFile() || file.size > 2_097_152) throw new Error('配乐合成收据必须是普通文件且不能超过 2 MiB。')
  }
  const verdict = checkMusicDecision({ project: input.project, episode: input.episode, bodyEnd,
    timelinePath: input.timelinePath, mode: music.mode, gain: music.gain, planPath: plan.path,
    planText: await readBoundText(plan.path, plan.sha), ...(bed === undefined ? {} : { bedSha: bed.sha }),
    ...(generation === undefined ? {} : { generationText: await readBoundText(generation.path, generation.sha) }),
  })
  return { ...verdict, mix_gain: music.gain, plan_sha256: plan.sha,
    ...(bed === undefined ? {} : { bed_sha256: bed.sha }),
    ...(generation === undefined ? {} : { generation_sha256: generation.sha }),
  }
}

/** Enforce the enabled display and picture-cut rules on the effective burned SRT. */
async function checkBoundSubtitleRules(input: VerifyInput, render: DeliveryRenderInputs,
  singleLine: boolean, noPunctuation: boolean, clips?: readonly TimelineClip[]): Promise<void> {
  if (!singleLine && !noPunctuation && clips === undefined) return
  const subtitleText = await readBoundText(input.subtitleSrt, render.subtitle_sha256)
  const cues = parseSrtDocument(subtitleText, input.subtitleSrt)
  const multiline = singleLine ? cues.filter(cue => /[\r\n]|\\[nN]/u.test(cue.text)) : []
  if (multiline.length > 0) {
    throw new Error(`第 ${multiline.map(cue => String(cue.index)).join('、')} 条字幕含有强制换行。`
      + '当前字幕视觉要求单行，请按已核对的字词时间拆分并重新渲染及生成同集草稿后归档。')
  }
  const punctuated = noPunctuation ? cues.filter(cue => /\p{P}/u.test(cue.text)) : []
  if (punctuated.length > 0) {
    throw new Error(`第 ${punctuated.map(cue => String(cue.index)).join('、')} 条字幕含有标点。`
      + '当前项目要求显示字幕无标点，请修正显示字幕并重新渲染及生成同集草稿后归档。')
  }
  const cuts = clips?.filter(clip => clip.startUs > 0).map(clip => ({
    actual: clip.startUs / 1_000_000,
    // A cue edge formatted as SRT may touch the cut at millisecond precision.
    srt: Math.round(clip.startUs / 1000) / 1000,
  })) ?? []
  for (const cue of cues) {
    if (!cue.text.trim()) continue
    const cut = cuts.find(point => cue.startSeconds < point.srt && cue.endSeconds > point.srt)
    if (cut !== undefined) {
      throw new Error(`第 ${String(cue.index)} 条字幕跨越 ${cut.actual.toFixed(6)} 秒画面切点。`
        + '请对照切点两侧的同源字词时间重新安排字幕，复验成片并生成同集草稿后再归档。')
    }
  }
}

/** Verify the editable draft, then match its selected body to the independently verified render. */
async function checkDraft(input: StageDeliveryInput, draft: string, render: DeliveryRenderInputs, outputSha: string,
  separateAudio: boolean, requireSpeech: boolean, picturePolicy: DraftPicturePolicy, episodeDir?: string,
  font?: { readonly fontsDir: string; readonly subtitleCount: number; readonly expectedFamily: string }) {
  const { project, episode, output, toolkit } = input
  const path = resolve(draft, DRAFT_SOURCE)
  const sha = await localDigest(path)
  const source: unknown = JSON.parse(await readBoundText(path, sha))
  if (!object(source) || source.version !== 1 || source.episode !== episode) throw new Error('剪映草稿来源回执集号或版本不符。')
  if (requireSpeech && (source.audio_mode !== 'independent' || source.track_verification !== 'independent-v1')) {
    throw new Error('严格归档需要剪映草稿的独立原声与字幕轨道核查。请用当前时间线和字幕重新生成本集独立音轨草稿。')
  }
  if (episodeDir !== undefined && (source.audio_mode !== 'independent' || source.material_scope !== 'episode')) {
    throw new Error('本集剪映草稿需要保留同集素材。请在本集 02_剪映草稿 目录重新生成独立音轨草稿。')
  }
  const episodeRoot = episodeDir === undefined ? undefined : await realpath(episodeDir)
  if (source.timeline_sha256 !== render.timeline_sha256 || source.subtitle_sha256 !== render.subtitle_sha256
    || !list(source.videos) || source.videos.length !== render.videos.length
    || source.videos.some((item, index) => !object(item) || item.shot !== render.videos[index]?.shot
      || item.sha256 !== render.videos[index]?.sha256)) {
    throw new Error('剪映草稿与成片使用的时间线、字幕或选片版本不符。')
  }
  if (!(source.audio_mode === 'embedded' && !separateAudio && source.master_audio_sha256 === undefined)
    && !(source.audio_mode === 'independent' && source.master_audio_sha256 === render.master_audio_sha256)) {
    throw new Error('剪映草稿与成片使用的整集原声版本不符。')
  }
  if (!list(source.files) || !list(source.materials)) {
    throw new Error('剪映草稿来源回执缺少原生草稿文件或保留的素材。')
  }
  const draftNames = new Set<string>()
  const materialFiles = new Map<string, string>()
  let nativeSha = ''
  for (const [files, isMaterial] of [[source.files, false], [source.materials, true]] as const) {
    for (const file of files) {
      if (!object(file) || typeof file.path !== 'string' || !digest(file.sha256) || isAbsolute(file.path) !== isMaterial) {
        throw new Error('剪映草稿来源回执的文件路径或摘要无效。')
      }
      const target = resolve(draft, file.path)
      if (!inside(isMaterial ? project : draft, target) || await localDigest(target) !== file.sha256) {
        throw new Error(`剪映草稿记录的文件越界或已变化：${file.path}`)
      }
      if (isMaterial && episodeRoot !== undefined && !inside(episodeRoot, await realpath(target))) {
        throw new Error(`剪映草稿引用的素材不在本集目录：${file.path}`)
      }
      if (isMaterial) materialFiles.set(target, file.sha256)
      else {
        draftNames.add(file.path)
        if (file.path === 'draft_content.json') nativeSha = file.sha256
      }
    }
  }
  if (!DRAFT_FILES.every(name => draftNames.has(name))) throw new Error('剪映草稿来源回执缺少原生草稿文件。')
  const retained = [render.timeline_sha256, render.subtitle_sha256, ...render.videos.map(item => item.sha256)]
  if (source.audio_mode === 'independent') retained.push(render.master_audio_sha256)
  const materialDigests = new Set(materialFiles.values())
  if (retained.some(sha256 => !materialDigests.has(sha256))) throw new Error('剪映草稿缺少已记录的本集素材。')
  const renderedMix = source.rendered_mix === undefined ? undefined : renderedDraftMixSchema.parse(source.rendered_mix)
  let pictureClock: DeliveryPictureClock | undefined
  if (render.picture_clock !== undefined || source.picture_clock !== undefined) {
    const formal = deliveryPictureClockSchema.safeParse(render.picture_clock)
    const saved = deliveryPictureClockSchema.safeParse(source.picture_clock)
    if (!formal.success || !saved.success || !isDeepStrictEqual(formal.data, saved.data)) {
      throw new Error('工作成片与剪映草稿需要相同的画面时钟回执，请重新生成同版成片或草稿。')
    }
    pictureClock = formal.data
  }
  const nativeFiles: { path: string; sha256: string }[] = []
  if (renderedMix !== undefined || pictureClock !== undefined) {
    const nativePath = resolve(draft, 'draft_content.json')
    const nativeFile = await localEntry(nativePath)
    if (!nativeFile?.isFile() || nativeFile.size > 64 * 1024 * 1024) throw new Error('原生剪映草稿需要为 64 MiB 以内的普通文件。')
    const native: unknown = JSON.parse(await readBoundText(nativePath, nativeSha))
    nativeFiles.push({ path: nativePath, sha256: nativeSha })
    if (renderedMix !== undefined) {
      if (source.audio_mode !== 'independent' || !isAbsolute(renderedMix.path) || extname(renderedMix.path).toLowerCase() !== '.wav'
        || renderedMix.source_mp4_sha256 !== outputSha) {
        throw new Error('剪映播放混音需要绑定本集实际成片与保留的独立原声素材。')
      }
      const audio = draftPlaybackFiles(native, renderedMix, materialFiles, render.master_audio_sha256)
      const resolvedEpisode = episodeRoot ?? await realpath(dirname(dirname(draft)))
      for (const file of audio) {
        if (!inside(resolvedEpisode, await realpath(file.path))) throw new Error('剪映播放混音和可编辑原声素材必须保留在本集目录。')
      }
      await verifyRenderedDraftMix(toolkit, output, renderedMix)
      nativeFiles.push(...audio)
    }
    if (pictureClock !== undefined) {
      nativeFiles.push(...draftPictureFiles({ ...picturePolicy, native, clock: pictureClock, draft,
        episode, render, retained: materialFiles, mix: renderedMix }))
      await requireRenderedPicturePts(toolkit, output, pictureClock)
    }
  }
  const fontFiles = font === undefined ? [] : await verifyDraftSubtitleFont({ draft, source, ...font,
    read: async (path) => {
      const entry = await localEntry(path)
      if (!entry?.isFile() || entry.size > 64 * 1024 * 1024) throw new Error('草稿字体证据必须是64MiB以内的普通文件。')
      return await readFile(path)
    } })
  if (sha !== await localDigest(path)) throw new Error('归档期间剪映草稿来源回执已变化。')
  return { sha, fontFiles, nativeSha, renderedMix, pictureClock, nativeFiles }
}

/** Retain the initially verified native font references so later editor saves remain user-owned. */
async function retainNativeFontSnapshot(draft: string, sha256: string) {
  const path = resolve(draft, 'muse-original-draft-content.json')
  if (await localEntry(path) === undefined) {
    await writeFile(path, await readFile(resolve(draft, 'draft_content.json')), { flag: 'wx', mode: 0o600 })
  }
  if (await localDigest(path) !== sha256) throw new Error('原始剪映字体快照与已验草稿不一致，不能覆盖或借用旧稿证据。')
  return { snapshot_path: path, snapshot_sha256: sha256 }
}

async function checkPreparedSources(project: string, episode: string, render: DeliveryRenderInputs,
  clips: DramaRenderReport['clips'], requireSpeech: boolean, requireSourceReview: boolean, sourceQaVerifier?: SourceQaVerifier) {
  const paths = episodePaths(project, episode)
  const sourceSha = await localDigest(paths.sources)
  const source: unknown = JSON.parse((await readFile(paths.sources, 'utf8')).replace(/^\uFEFF/u, ''))
  const rows = parseShotManifest(source, paths.sources)
  if (!object(source) || !list(source.shots) || rows.length !== render.videos.length
    || source.shots.some(item => !object(item)
      || !render.videos.some(video => video.shot === item.shot && video.sha256 === item.sha256))) {
    throw new Error('已准备的选源与工作成片不符，请重新 prepare 和渲染。')
  }
  const reviews = await verifySelectedSourceReviews(paths, rows, true, requireSourceReview, sourceQaVerifier)
  const requiresLocalDialoguePatch = reviews.some(review => review.requiresLocalDialoguePatch === true)
  if (requiresLocalDialoguePatch && !requireSpeech) throw new Error('局部修音归档需要完整声文检查。')
  const sourceQa = requireSourceReview ? summarizeSourceQa(reviews) : undefined
  if (sourceQa !== undefined && render.source_qa_sha256 !== sourceQa.sha256) {
    throw new Error('当前源片复验与工作成片绑定的OCR或审看版本不同，请重新正式渲染。')
  }
  const approved = new Map(reviews.map(row => [row.shot, row]))
  const previouslyReviewed = source.shots.some(item => object(item) && item.review_sha256 !== undefined)
  if (requireSpeech || reviews.length > 0 || previouslyReviewed
    || Object.hasOwn(source, 'master_audio_sha256') || Object.hasOwn(source, 'timeline_clips')) {
    const clock = source.timeline_clips
    if (!list(clock) || clock.length !== clips.length || clock.some((row, index) => {
      const clip = clips[index]
      return !object(row) || clip === undefined || row.shot !== clip.shot
        || row.start_us !== clip.start_us || row.duration_us !== clip.duration_us
    })) {
      throw new Error('已准备的原声与当前时间线切点不符，请重新 prepare 和渲染。')
    }
    if (source.master_audio_sha256 !== render.master_audio_sha256) {
      throw new Error('已准备的整集原声与工作成片不符，请重新 prepare 和渲染。')
    }
  }
  if (reviews.length > 0 || previouslyReviewed) {
    if (source.shots.some((item) => {
      const stored = item as { shot: number; sha256?: unknown; audio_sha256?: unknown; review_sha256?: unknown }
      const row = approved.get(stored.shot)
      return row === undefined || row.videoSha256 !== stored.sha256 || row.audioSha256 !== stored.audio_sha256
        || row.reviewSha256 !== stored.review_sha256
    })) {
      throw new Error('已准备的画面、原声或审核版本与工作成片不符，请重新 prepare 和渲染。')
    }
  }
  if (sourceSha !== await localDigest(paths.sources)) throw new Error('归档期间已准备选源已变化。')
  return { sourceSha, rows, approved, sourceQa, requiresLocalDialoguePatch, separateAudio: rows.some(row => hasSeparateAudio(project, row)),
    reviewedAudioHashes: reviews.map(row => row.audioSha256).filter(sha => sha !== undefined) }
}

/** Recover an absent sidecar only from a matching earlier render and rehashed input files. */
async function recoverSourceRecord(input: VerifyInput): Promise<boolean> {
  const target = sourceRecordPathFor(input.output), directory = dirname(target)
  if (!inside(await realpath(input.project), await realpath(input.output))) return false
  const names = (await readdir(directory, { withFileTypes: true })).filter(file => file.isFile() && file.name.endsWith('.source-record.json'))
  if (!names.length) return false
  const outputHash = await localDigest(input.output)
  let matched: DeliverySourceRecord | undefined
  for (const file of names) {
    const witness = resolve(directory, file.name)
    const row = await readSourceRecord(witness).catch(() => undefined)
    const files = row?.input_files, render = row?.delivery_inputs
    if (!row || row.episode !== input.episode || row.output.sha256 !== outputHash || !render || !list(files) || !files.length
      || !files.every(fact => object(fact) && typeof fact.path === 'string')
      || !Array.isArray(render.videos) || !render.videos.length || !Array.isArray(row.inputs) || !row.inputs.every(digest)
      || !files.some(item => item.path === input.timelinePath && item.sha256 === render.timeline_sha256)
      || !files.some(item => item.path === input.subtitleSrt && item.sha256 === render.subtitle_sha256)) continue
    if (row.output.path !== input.output && (typeof row.output.path !== 'string' || !inside(input.project, row.output.path)
      || sourceRecordPathFor(row.output.path) !== witness || await localDigest(row.output.path, true) !== outputHash)) continue
    let current = true
    for (const fact of files) {
      if (!isAbsolute(fact.path) || !inside(input.project, fact.path) || (fact.sha256 !== null && !digest(fact.sha256))
        || await localDigest(fact.path, true) !== fact.sha256) { current = false; break }
    }
    if (!current) continue
    if (matched && (!isDeepStrictEqual(matched.input_files, files) || !isDeepStrictEqual(matched.delivery_inputs, render)
      || !isDeepStrictEqual(matched.inputs, row.inputs))) throw Error('同一成片有相互冲突的来源回执，须复核本集。')
    matched = row
  }
  if (!matched) return false
  const temp = await mkdtemp(resolve(directory, '.source-recovery-')), staged = resolve(temp, 'record')
  try {
    await writeSourceRecord(staged, { ...matched, output: { ...matched.output, path: input.output } })
    if (await localDigest(input.output) !== outputHash) throw Error('恢复来源回执期间成片已变化。')
    try { await link(staged, target) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    return true
  } finally { await rm(staged, { force: true }); await rmdir(temp) }
}

/** Only equal-length substitutions anchored to both current audio and the same cue may wait for listening. */
function scopedSpeechRepairs(coverage: SpeechCoverageReport) {
  const findings = coverage.findings
  const anchoredCues = new Set(coverage.matches.map(match => match.cue_index))
  const cues = new Map<number, { printed: typeof findings[number][]; heard: typeof findings[number][] }>()
  for (const finding of findings) {
    const [index] = finding.cue_indexes
    if (finding.kind !== 'subtitle_without_recognition' || index === undefined || !anchoredCues.has(index)) continue
    const cue = cues.get(index) ?? { printed: [], heard: [] }
    cue.printed.push(finding)
    cues.set(index, cue)
  }
  for (const finding of findings) {
    if (finding.kind !== 'recognized_without_subtitle') continue
    const candidates = [...cues.values()].filter(({ printed: [cue] }) => cue !== undefined
      && Math.round(finding.start_seconds * 1000) >= Math.round(cue.start_seconds * 1000)
      && Math.round(finding.end_seconds * 1000) <= Math.round(cue.end_seconds * 1000))
    if (candidates.length === 1) candidates[0]?.heard.push(finding)
  }
  const deferred = new Set<string>()
  const length = (items: typeof findings) => items.reduce((total, finding) => total + Array.from(finding.text).length, 0)
  for (const { printed, heard } of cues.values()) {
    if (length(printed) === length(heard)) {
      for (const finding of [...printed, ...heard]) deferred.add(finding.id)
    }
  }
  return findings.filter(finding => finding.review?.decision === 'adjust_subtitle' || !deferred.has(finding.id))
}

/** Compare against current source-bound word evidence before publishing a strict candidate. */
async function checkBoundSpeechCoverage(input: StageDeliveryInput, render: DeliveryRenderInputs,
  timeline: ReturnType<typeof parseTimelineDocument>, prepared: Awaited<ReturnType<typeof checkPreparedSources>>, outputSha: string) {
  if (render.subtitle_display !== 'external') {
    if (input.settings.unattendedReview === true) {
      await recordEpisodeReview(input.project, { episode: input.episode, sha256: outputSha, working_output: input.output, status: 'repair_required',
        pending: ['本版保留原片字幕或字幕来源不明。复核本集原分包，清除已确认的旧字后重建同版成片和草稿。'] })
    }
    throw new Error('严格声文检查需要完整的外加显示 SRT。带保留原片字幕的叠加渲染或未记录字幕来源的成片不能归档。')
  }
  const transcriptsPath = input.transcriptsPath
  if (transcriptsPath === undefined) throw new Error('严格声文检查缺少 speech_transcripts，请提供本集同源词级转写与完整显示字幕声明。')
  if (!inside(input.project, transcriptsPath)) throw new Error('严格声文检查的 speech_transcripts 必须位于当前项目内。')
  const transcriptMapSha = await localDigest(transcriptsPath)
  const mapping: unknown = JSON.parse(await readFile(transcriptsPath, 'utf8'))
  const display = object(mapping) ? mapping.display : undefined
  if (!object(display) || display.embedded !== false || display.subtitle_sha256 !== render.subtitle_sha256
    || !list(display.video_sha256) || display.video_sha256.length !== render.videos.length
    || display.video_sha256.some((sha, index) => sha !== render.videos[index]?.sha256)) {
    throw new Error('严格声文检查需要完整显示字幕声明：确认当前所选画面不保留原片烧字，声明须匹配本次 SRT 和全部视频的 SHA-256。')
  }
  const sources = new Map(prepared.rows.map(row => [row.shot, resolve(input.project, row.audio)]))
  const pictureHashes = new Map(render.videos.map(video => [video.shot, video.sha256]))
  const audioHashes = new Map(prepared.rows.map(row => [row.shot, hasSeparateAudio(input.project, row)
    ? prepared.approved.get(row.shot)?.audioSha256 : pictureHashes.get(row.shot)]))
  const comparison = { project: input.project, timeline, sources,
    subtitleSrt: input.subtitleSrt, transcriptsPath,
    ...(input.verifyOfflineWords === undefined ? {} : { verifyOfflineWords: input.verifyOfflineWords }),
    ...(input.decisionsPath === undefined ? {} : { decisionsPath: input.decisionsPath }) }
  const coverage = await reviewSpeechCoverage(comparison)
  if (transcriptMapSha !== await localDigest(transcriptsPath) || coverage.subtitle_sha256 !== render.subtitle_sha256
    || !coverage.evidence_complete || coverage.sources.some(source => source.sha256 !== audioHashes.get(source.shot))) {
    throw new Error('严格声文检查缺少与当前音轨和烧录字幕一致的完整词级证据。'
      + (coverage.warnings.length ? ` ${coverage.warnings.join('；')}` : ''))
  }
  const scoped = input.settings.deferListening === true && input.settings.unattendedReview !== true
  // A background task's caller-provided decisions do not prove human listening.
  const pending = scoped ? coverage.findings
    : coverage.findings.filter(finding => finding.review?.decision !== 'keep' && finding.review?.decision !== 'asr_error')
  const describe = (finding: typeof pending[number]) =>
    `${finding.start_seconds.toFixed(3)}–${finding.end_seconds.toFixed(3)} 秒「${finding.text}」(${finding.kind})`
  const hard = scoped ? scopedSpeechRepairs(coverage)
    : pending.filter(finding => finding.kind === 'timing_mismatch' || finding.review?.decision === 'adjust_subtitle')
  if ((scoped || input.settings.unattendedReview === true) && hard.length > 0) {
    const directory = await episodeReviewDirectory(input.project, input.episode)
    const text = await readBoundText(input.subtitleSrt, render.subtitle_sha256)
    const corrected = localTimingCorrection(parseSrtDocument(text, input.subtitleSrt), coverage, hard)
    let repairSubtitle: string | undefined
    if (corrected !== undefined) {
      const scratch = await mkdtemp(resolve(directory, '.timing-'))
      try {
        const candidate = resolve(scratch, 'candidate.srt')
        await writeFile(candidate, corrected, { flag: 'wx' })
        const { decisionsPath: _decisions, ...sourcesOnly } = comparison
        const after = await reviewSpeechCoverage({ ...sourcesOnly, subtitleSrt: candidate })
        // Accept an edit only if the same words/sources were compared and the remaining differences form a strict subset.
        const key = (item: typeof pending[number]) => JSON.stringify([
          item.kind, item.text, item.start_seconds, item.end_seconds, item.cue_indexes, item.word_ids,
        ])
        const before = new Set(coverage.findings.map(key))
        if (after.evidence_complete && isDeepStrictEqual(after.sources, coverage.sources) && isDeepStrictEqual(after.words, coverage.words)
          && after.findings.length < coverage.findings.length && after.findings.every(item => before.has(key(item)))) {
          repairSubtitle = resolve(directory, `${outputSha}-${coverage.evidence_sha256}.srt`)
          await writeFileAtomic(repairSubtitle, corrected, { mode: 0o600 })
        }
      } finally {
        await rm(resolve(scratch, 'candidate.srt'), { force: true })
        await rmdir(scratch)
      }
    }
    await recordEpisodeReview(input.project, { episode: input.episode, sha256: outputSha,
      status: 'repair_required', pending: hard.map(describe), working_output: input.output,
      ...(repairSubtitle === undefined ? {} : { repair_subtitle: repairSubtitle }) })
    throw Error(`EP${input.episode} 严格声文检查还有 ${hard.map(describe).join('；')}。`
      + (repairSubtitle === undefined ? '请核对并局修上述时段字幕。' : `已自动局修并复验字幕候选 ${repairSubtitle}。`)
      + '使用修订字幕重新生成同集草稿、渲染和 stage_delivery 复验，其他集继续制作。')
  }
  if (pending.length > 0 && !scoped && input.settings.unattendedReview !== true) {
    throw new Error(`严格声文检查还有 ${String(pending.length)} 项字幕或发声待核：${pending.slice(0, 5).map(describe).join('；')}。`
      + '请用 speech_coverage 定位，修正并重做同集成片与草稿，或提供与本次证据匹配的逐项核听声明。')
  }
  return { sha256: coverage.evidence_sha256, pending: pending.map(describe) }
}

/** An old work output has no complete receipt binding it to its current inputs. */
export class MissingStageSourceRecord extends Error {}

/**
 * Stage a technically verified candidate without changing the working render or the draft.
 * Input and publication paths must not traverse symbolic links or junctions.
 * Short-drama project markers require current source, speech and draft-track evidence even when
 * the project or saved timeline omits or disables the corresponding optional checks.
 * @param input - The working MP4 and its effective timeline and subtitle inputs.
 * @param draft - The saved native draft directory in this episode's draft folder.
 * @returns The verification report and, if staged, the exact candidate paths.
 */
export async function stageEpisodeDelivery(input: StageDeliveryInput, draft: string): Promise<DramaRenderReport> {
  const { project, episode, output, timelinePath, subtitleSrt } = input
  const draftRoot = dirname(draft)
  const episodeDir = dirname(draftRoot)
  if (!/^\d{2,}$/.test(episode) || basename(draftRoot) !== DRAFTS || !inside(project, draftRoot)
    || !(await localEntry(draft))?.isDirectory()) {
    throw new Error('请指定本集项目内 02_剪映草稿 下实际保存的剪映草稿目录。')
  }
  const labeledEpisode = /^第\s*([0-9]+)\s*集$|^EP[ _-]?([0-9]+)$/iu.exec(basename(episodeDir))
  const folderEpisode = labeledEpisode?.[1] ?? labeledEpisode?.[2]
  if (folderEpisode !== undefined && Number(folderEpisode) !== Number(episode)) {
    throw new Error(`交付目录集号 ${folderEpisode} 与工作成片集号 ${episode} 不符。请选择本集草稿目录。`)
  }
  const upload = resolve(episodeDir, UPLOAD)
  const video = resolve(upload, `第${episode}集.mp4`)
  const receipt = resolve(episodeDir, RECEIPT)
  if (extname(output).toLowerCase() !== '.mp4' || inside(upload, output)
    || [output, timelinePath, subtitleSrt].some(path => !inside(project, path))) {
    throw new Error('归档需要项目内的工作成片、时间线和实际烧录的 SRT。')
  }
  const sourcePath = sourceRecordPathFor(output)
  let sourceSha = await localDigest(sourcePath, true)
  const recovered = sourceSha === null && await recoverSourceRecord(input)
  if (recovered) sourceSha = await localDigest(sourcePath, true)
  if (sourceSha === null) {
    throw new MissingStageSourceRecord('工作成片缺少完整的单集续跑来源回执。保留现有候选，用 drama_render method=render、resume=true 生成带回执的工作成片，再与同版草稿一起归档。')
  }
  const record = await readSourceRecord(sourcePath)
  const render = record?.delivery_inputs
  const inputFiles = record?.input_files
  if (record === undefined || render == null || !list(inputFiles) || !digest(record.output.sha256)
    || !list(record.inputs) || !record.inputs.every(digest)
    || !list(render.videos) || render.videos.length === 0) {
    throw new MissingStageSourceRecord('工作成片缺少完整的单集续跑来源回执。请以 resume=true 重新渲染后归档。')
  }
  for (const path of [output, timelinePath, subtitleSrt]) {
    if (!(await localEntry(path))?.isFile()) throw new Error(`归档需要可读取的工作文件：${path}`)
  }
  const paths = episodePaths(project, episode)
  const checked = new Map<string, string | null>()
  for (const file of inputFiles) {
    if (!object(file) || typeof file.path !== 'string' || !isAbsolute(file.path)
      || (file.sha256 !== null && !digest(file.sha256))) {
      throw new Error('工作成片记录的输入路径或摘要无效。')
    }
    checked.set(resolve(file.path), file.sha256)
  }
  const required = [
    [timelinePath, render.timeline_sha256, 'timeline'],
    [subtitleSrt, render.subtitle_sha256, 'subtitle_srt'],
    [paths.masterAudio, render.master_audio_sha256, '整集原声'],
  ] as const
  const mismatched = required.filter(([path, sha]) => !digest(sha) || checked.get(resolve(path)) !== sha).map(row => row[2])
  const bindings = musicBindings(project, render.music, checked)
  let musicProblem = ''
  if (bindings.problem !== undefined && render.music !== undefined && !mismatched.includes('timeline')) {
    const text = await readBoundText(timelinePath, render.timeline_sha256)
    const timeline = parseTimelineDocument(JSON.parse(text.replace(/^\uFEFF/u, '')), timelinePath)
    if ((await resolveDeliveryPolicy(project, timeline.delivery)).delivery.audio?.require_music_decision === true) {
      musicProblem = bindings.problem
    }
  }
  if (mismatched.length > 0) {
    throw new HarnessError(`工作成片未记录当前时间线、烧录字幕、整集原声或选片的文件摘要。不匹配：${mismatched.join('、')}。`
      + '先核对实际 output 的 .source-record.json，使用 input_files 中路径与 delivery_inputs 摘要均匹配的原文件；'
      + '另存的同文字幕不能替代。' + (musicProblem || '原件一致时只需重试 stage_delivery。'), 'STAGE_INPUT_BINDING')
  }
  if (musicProblem) throw new HarnessError(musicProblem, 'STAGE_MUSIC_BINDING')
  const verified = { ...await verifyEpisode(input), method: 'stage_delivery' as const }
  if (!verified.ok) {
    if (input.settings.unattendedReview === true && await fileSha256(output) === record.output.sha256) {
      await recordEpisodeReview(project, { episode, sha256: record.output.sha256, working_output: output, status: 'repair_required',
        pending: verified.checks.filter(check => !check.ok && check.severity === 'failure').map(check => check.detail + ' ' + check.fix) })
    }
    return verified
  }
  if (!verified.checks.some(check => check.id === 'output_source_record' && check.ok)) {
    throw new Error('成片复验无法证明当前文件与本集来源回执一致。')
  }
  const shots = verified.clips.map(clip => clip.shot).sort((a, b) => a - b)
  if (shots.length !== render.videos.length || render.videos.some((item, index) =>
    !object(item) || item.shot !== shots[index] || !digest(item.sha256))) throw new Error('归档要求成片覆盖完整时间线选片。')

  return await withFileLock(receipt, async () => {
    for (const file of inputFiles) {
      if (await localDigest(file.path, file.sha256 === null) !== file.sha256) {
        throw new Error(`工作成片记录的输入已变化：${file.path}`)
      }
    }
    if (render.videos.some(({ shot, sha256 }) => checked.get(resolve(paths.videoDir, shotFileName(shot))) !== sha256)) {
      throw new Error('工作成片未记录当前时间线、烧录字幕、整集原声或选片的文件摘要。')
    }
    const timelineText = await readBoundText(timelinePath, render.timeline_sha256)
    const timeline = parseTimelineDocument(JSON.parse(timelineText.replace(/^\uFEFF/u, '')), timelinePath)
    const policy = await resolveDeliveryPolicy(project, timeline.delivery)
    const shortDrama = await findShortDramaProject(project) !== undefined
    const musicDecision = policy.delivery.audio?.require_music_decision === true
      ? await checkBoundMusicDecision(input, bindings, timeline.bodyEndSeconds) : undefined
    const requireSpeech = shortDrama || policy.delivery.subtitle?.require_speech_coverage === true
    const requireSourceReview = shortDrama || policy.delivery.require_source_review === true
    if (requireSpeech && !verified.checks.some(check => check.id === 'av_stream_clock' && check.ok)) {
      throw new Error('严格归档缺少成片音视频流的实测起止时间。请从当前已核对的原声与时间线重新渲染后复验。')
    }
    await checkBoundSubtitleRules(input, render, activeSubtitleVisual(policy.delivery) !== undefined,
      policy.delivery.subtitle?.require_no_punctuation === true, requireSpeech ? timeline.clips : undefined)
    const prepared = await checkPreparedSources(project, episode, render, verified.clips,
      requireSpeech, requireSourceReview, input.sourceQaVerifier).catch(async (error: unknown) => {
      if (input.settings.unattendedReview !== true || !(error instanceof Error)) throw error
      const message = error.message
      if (!/选源|审核集号|所选画面|去字幕|SOURCE_QA_|独立原声/u.test(message)) throw error
      const next = '核对所列镜头的当前集号、包号、任务和审核摘要，替换本包串集素材或清理旧字幕，再执行 prepare、render resume=true、生成同版草稿并复验。'
      await recordEpisodeReview(project, { episode, sha256: record.output.sha256,
        working_output: output, status: message.includes('选源没有覆盖') || message.includes('缺少本集选源审核') ? 'needs_review' : 'repair_required',
        pending: [message, next] })
      throw new Error(message + ' ' + next + ' 其他集继续制作。', { cause: error })
    })
    const recheckPatchClock = async () => {
      if (!prepared.requiresLocalDialoguePatch) return undefined
      const clock = subtitleClockPath(subtitleSrt)
      const expectedSha = checked.get(resolve(clock))
      if (!digest(expectedSha)) throw new Error('工作成片缺少当前修音字幕的同源对齐记录，请重新渲染。')
      await verifyPreparedSubtitleClock(subtitleSrt, paths, timeline, undefined, undefined, undefined, true)
      if (await localDigest(clock) !== expectedSha) throw new Error('归档期间修音字幕对齐记录已变化。')
      return expectedSha
    }
    const patchClockSha = await recheckPatchClock()
    if (prepared.sourceQa?.files.some(file => checked.get(file.path) !== file.sha256)) {
      throw new Error('正式成片缺少当前OCR及审看文件的来源绑定，请以 resume=true 重新渲染。')
    }
    if (requireSpeech && checked.get(paths.sources) !== prepared.sourceSha) {
      throw new Error('严格声文检查需要工作成片绑定已准备的音画来源。请重新 prepare 并以 resume=true 渲染。')
    }
    const sha256 = record.output.sha256
    const speechEvidence = requireSpeech ? await checkBoundSpeechCoverage(input, render, timeline, prepared, sha256) : undefined
    const draftProof = await checkDraft(input, draft, render, sha256, prepared.separateAudio, requireSpeech,
      { timeline, fps: policy.delivery.fps, endingSeconds: policy.endingSeconds },
      requireSourceReview ? episodeDir : undefined,
      requireSourceReview && render.subtitle_visual_verification !== undefined ? {
        fontsDir: input.settings.fontsDir, expectedFamily: render.subtitle_visual_verification.requested_font,
        subtitleCount: parseSrtDocument(await readBoundText(subtitleSrt, render.subtitle_sha256), subtitleSrt).length,
      } : undefined)
    const draftSha = draftProof.sha
    const clipDurations = new Map(timeline.clips.map(clip => [clip.shot, clip.durationUs]))
    const contentReview = requireSourceReview ? await verifyEpisodeContentReview({ project, episode, output,
      outputSha256: sha256, duration: verified.media.duration_seconds,
      sources: render.videos.map(row => ({ ...row, duration: Number(clipDurations.get(row.shot)) / 1_000_000 })),
      cuts: timeline.clips.map(clip => clip.startUs / 1_000_000).slice(1),
      ...(input.settings.unattendedReview === true ? { unattended: true } : {}),
      ...(input.settings.deferListening === true ? { deferListening: true } : {}),
      ...(input.contentReviewVerifier === undefined ? {} : { verifier: input.contentReviewVerifier }) }).catch(async (error: unknown) => {
      if (input.settings.unattendedReview !== true || !(error instanceof Error) || !error.message.includes('成片字幕或规格审查未通过')) throw error
      await recordEpisodeReview(project, { episode, sha256, working_output: output, status: 'repair_required', pending: [error.message] })
      throw error
    }) : undefined
    const draftFont = draftProof.fontFiles.length === 0 ? undefined : await retainNativeFontSnapshot(draft, draftProof.nativeSha)
    const pending = [...contentReview?.pending ?? [], ...speechEvidence?.pending ?? []]
    const body = `${JSON.stringify({ version: 1, status: 'candidate', episode, video, draft, sha256,
      working_output: output, render_source_sha256: sourceSha, draft_source_sha256: draftSha,
      ...(prepared.sourceQa === undefined ? {} : { source_qa_sha256: prepared.sourceQa.sha256 }),
      ...(patchClockSha === undefined ? {} : { subtitle_clock_sha256: patchClockSha }),
      ...(musicDecision === undefined ? {} : { music_decision: musicDecision }),
      ...(contentReview === undefined ? {} : { content_review: contentReview }),
      ...(draftFont === undefined ? {} : { draft_font: draftFont }),
      ...(draftProof.renderedMix === undefined ? {} : { rendered_mix: draftProof.renderedMix }),
      ...(draftProof.pictureClock === undefined ? {} : {
        picture_clock: { ...draftProof.pictureClock, native_sha256: draftProof.nativeSha },
      }),
      ...(speechEvidence === undefined ? {} : { speech_evidence_sha256: speechEvidence.sha256,
        ...(speechEvidence.pending.length === 0 ? {} : { speech_pending: speechEvidence.pending }) }) }, null, 2)}\n`
    const present = await localEntry(receipt)
    let refresh = false
    if (present?.isFile()) {
      const previousText = await readFile(receipt, 'utf8')
      if (previousText !== body) {
        // Only reissue a pending review for the same immutable candidate, output, source and draft.
        const identity = (value: Record<string, unknown>) => {
          const { content_review: _review, speech_evidence_sha256: _words, speech_pending: _pending, ...rest } = value
          return rest
        }
        let previous: unknown
        try { previous = JSON.parse(previousText) } catch { /* An invalid receipt is never replaced. */ }
        refresh = object(previous) && (list(previous.speech_pending) && previous.speech_pending.length > 0
          || object(previous.content_review) && list(previous.content_review.pending) && previous.content_review.pending.length > 0)
          && isDeepStrictEqual(identity(previous), identity(JSON.parse(body) as Record<string, unknown>))
        if (!refresh) throw new Error(`交付回执已存在并与本次候选不符：${receipt}`)
      }
    } else if (present !== undefined) {
      throw new Error(`交付回执已存在并与本次候选不符：${receipt}`)
    }
    const directory = await localEntry(upload)
    if (directory !== undefined && !directory.isDirectory()) throw new Error(`交付位置不是文件夹：${upload}`)
    const entries = directory === undefined ? [] : await readdir(upload)
    const reused = entries.length === 1 && entries[0] === basename(video) && present !== undefined
      && await localDigest(video) === sha256
    if (!reused && entries.length > 0) throw new Error(`交付文件夹已有其他文件或冲突的成片：${upload}`)
    if (await localDigest(sourcePath) !== sourceSha) throw new Error('归档期间成片来源回执已变化。')

    if (pending.length) await recordEpisodeReview(project, { episode, sha256, working_output: output,
      candidate_receipt: receipt, status: 'needs_review', pending })
    const written: string[] = []
    await withFileLock(resolve(project, 'video-bans.json'), async () => {
      await assertVideoHashesAllowed(project, [sha256, ...record.inputs, ...render.videos.map(item => item.sha256),
        ...prepared.reviewedAudioHashes])
      const recheckSelection = async () => {
        await recheckPatchClock()
        if (draftFont !== undefined && await localDigest(draftFont.snapshot_path) !== draftFont.snapshot_sha256) {
          throw new Error('归档期间原始剪映字体快照已变化。')
        }
        for (const file of draftProof.fontFiles) {
          if (await localDigest(file.path) !== file.sha256) throw new Error('归档期间草稿字体文件或引用证据已变化。')
        }
        for (const file of draftProof.nativeFiles) {
          if (await localDigest(file.path) !== file.sha256) throw new Error('归档期间草稿播放混音或画面引用已变化。')
        }
        if (contentReview !== undefined) for (const file of contentReview.files) {
          if (await localDigest(file.path) !== file.sha256) throw new Error('归档期间内容审查证据已变化。')
        }
        if (prepared.sourceSha !== (await checkPreparedSources(project, episode, render, verified.clips,
          requireSpeech, requireSourceReview, input.sourceQaVerifier)).sourceSha
          || draftSha !== await localDigest(resolve(draft, DRAFT_SOURCE))
          || sourceSha !== await localDigest(sourcePath)) {
          throw new Error('归档期间选源、成片或草稿回执已变化。')
        }
      }
      if (reused) {
        if (await localDigest(output) !== sha256) throw new Error('归档期间工作成片已变化。')
        await recheckSelection()
        if (refresh) await writeFileAtomic(receipt, body, { mode: 0o600 })
        return
      }
      const staging = await mkdtemp(resolve(episodeDir, '.delivery-stage-'))
      const stagedVideo = resolve(staging, 'video.mp4')
      const stagedReceipt = resolve(staging, 'receipt.json')
      try {
        await copyFile(output, stagedVideo)
        if (await fileSha256(stagedVideo) !== sha256) throw new Error('归档期间工作成片已变化。')
        await recheckSelection()
        if (directory === undefined) await mkdir(upload)
        if (!(await localEntry(upload))?.isDirectory() || (await readdir(upload)).length > 0) {
          throw new Error(`归档期间交付文件夹已变化：${upload}`)
        }
        if (present === undefined) {
          await writeFile(stagedReceipt, body, { flag: 'wx', mode: 0o600 })
          await link(stagedReceipt, receipt)
          written.push(receipt)
        } else if (refresh) await writeFileAtomic(receipt, body, { mode: 0o600 })
        // The receipt goes first. A matching receipt and empty upload folder can resume after interruption.
        await link(stagedVideo, video)
        written.push(video)
      } finally {
        await Promise.all([stagedVideo, stagedReceipt].map(async (path) => {
          await rm(path, { force: true })
        }))
        await rmdir(staging)
      }
    })
    if ((requireSpeech || requireSourceReview) && pending.length === 0) {
      await recordEpisodeReview(project, { episode, sha256, status: 'verified',
        working_output: output, candidate_receipt: receipt, pending })
    }
    const pendingWarnings = [...(recovered ? ['已按同集同字节成片和当前输入摘要恢复来源回执。'] : []),
      ...pending.map(item => `待人工复核：${item}`)]
    return { ...verified, output: video, written,
      checks: contentReview === undefined ? verified.checks : [...verified.checks, { id: 'content_review', severity: 'failure' as const,
        ok: true, detail: pending.length === 0
          ? '当前分包和成片的观察证据、内容结论与真实试听回答已绑定；不代表自动语义检测完美。'
          : `无人值守归档：当前分包和成片的观察证据已绑定，另有${pending.length}项待人工复核（含整集试听时须全剧完成后人工听校），已写入交付回执。`,
        fix: '' }],
      not_checked: contentReview === undefined ? verified.not_checked : verified.not_checked.filter(id => id !== 'content_review'),
      warnings: [...verified.warnings, CANDIDATE_WARNING, ...pendingWarnings],
      summary: { ...verified.summary, checks: verified.summary.checks + (contentReview === undefined ? 0 : 1),
        warnings: verified.summary.warnings + 1 + pendingWarnings.length },
      delivery_package: { status: 'candidate', video, draft, sha256, reused, receipt } }
  })
}
