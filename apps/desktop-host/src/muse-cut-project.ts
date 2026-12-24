/**
 * What the edit card shows of a short-drama project: which episodes exist, the shots of each with their lengths, the subtitle
 * lines, the clean picture to cut (the shot videos joined in order, with their own sound, without burned subtitles), the saved
 * edit state and the segments that were made again.
 *
 * Paths in the project follow the layout of `drama_render`: `editing/NN-timeline.json`, `editing/NN-sources.json`, `editing/NN.srt`,
 * `matches/NN.matched.json`, `video/NN/shot_NNN.mp4` and the finished episode `exports/NN.mp4`. The card keeps its own files in
 * `exports/cut/epNN`.
 *
 * @module
 */
import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { lstat, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { inPrivateFolder, isInside, moveIntoProject, projectFingerprint, readFileSafely, readProjectFile, writeFileSafely } from './muse-cut-files.ts'
import { isStopOrTimeout, runMedia, type RunBounds } from './muse-cut-run.ts'
import { cutPath, loadCut, type Cue, type CutState } from './muse-cut-state.ts'

/** One authored shot of an episode and how long it plays. */
export interface EpisodeShot {
  readonly id: string
  readonly ms: number
  /** The video package (one generated video, `EPnn-P<package>`) the shot belongs to. */
  readonly package: number
}

/**
 * Where a video package of an episode stands before the episode is finished: `waiting` not started, `queued` submitted without a
 * 剧变 task yet, `making` generating, `failed` reported failed by 剧变, `unconfirmed` needs a check, `ready` its video is in the project.
 * `media-unavailable` means a finished clip has no playable file or usable range.
 */
export type PackageStatus = 'waiting' | 'queued' | 'making' | 'failed' | 'unconfirmed' | 'ready' | 'media-unavailable'

/** What the card reads of a 剧变 generation record (`GenerationPackStatus` of the 剧变 tools). */
export interface GenerationRecord {
  readonly storyboardId: number | null
  readonly state: 'queued' | 'generating' | 'done' | 'failed' | 'unconfirmed'
  readonly reason?: string
}

/**
 * One video package of an episode, from its production plan: the card shows its shots as placeholders until the video is in the
 * project, and then plays the video in their place.
 */
export interface EpisodePackage {
  /** The package number, from 1 (`EPnn-P<package>`). */
  readonly package: number
  readonly name: string
  /** The shots it holds, with their planned lengths. */
  readonly shots: readonly EpisodeShot[]
  readonly status: PackageStatus
  /** Why it failed or needs a check, as 剧变's record says. */
  readonly reason?: string
  /** Absolute path of the video, when ready. */
  readonly video?: string
  /** The linked video project’s clip ID when it identifies this file. */
  readonly clipId?: string
  /** Length of the video when it could be measured. */
  readonly ms?: number
  /**
   * The stretch of the video it plays, when the video also covers shots outside it (a video project's clip of which some shots were
   * made again); the whole video when absent.
   */
  readonly part?: { readonly fromMs: number; readonly ms: number }
}

/** Measures the length of a video in milliseconds; `undefined` when it cannot. */
export type MeasureVideo = (file: string) => Promise<number | undefined>

/** A segment that was made again: the new file and how long it plays. */
export interface SegmentVersion {
  /** Absolute path of the new video. */
  readonly src: string
  readonly ms: number
}

/** One episode of the project, as the card needs it. Files are absolute paths. */
export interface EpisodeView {
  readonly number: number
  /** `done` once the finished episode exists; `make` while only its timeline does. */
  readonly state: 'make' | 'done'
  readonly shots: readonly EpisodeShot[]
  readonly cues: readonly Cue[]
  /** The clean picture, when it is ready; undefined while it is not (or cannot be made). */
  readonly source: string | undefined
  readonly cut: CutState | undefined
  readonly versions: Readonly<Record<string, SegmentVersion>>
  /** The video packages of its production plan (`episode_packages/NN/package.json`), when the project has one. */
  readonly packages?: readonly EpisodePackage[]
  /** Why a finished episode could not be read, when it could not. */
  readonly problem?: string
  /** The videos the saved cut reads that are not as they were when it was saved: the cut may point at other content now. */
  readonly stale?: readonly string[]
  /** Each shot is its own segment: the episode comes from a gateway video project, where people regenerate a run of adjacent shots. */
  readonly byShot?: true
  /** The gateway video project and episode the shots belong to, for a quote that asks to regenerate some of them. */
  readonly place?: { readonly project_id: string; readonly episode_id: string }
}

interface Clip {
  readonly shot: number
  readonly durationUs: number
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
/** The id of a segment as the card makes it: `seg:` and the id of its first shot. */
export const SEGMENT_ID = /^seg:[\w:-]{1,64}$/u
const pad = (episode: number): string => String(episode).padStart(2, '0')

/**
 * Resolve a project folder and keep it inside the workspace of the session.
 * @param workspace - The working directory of the session.
 * @param project - The folder the card was made for; the workspace itself when not given.
 * @returns The real absolute path of the project.
 * @throws When the folder is outside the workspace or is not a folder.
 */
export async function projectIn(workspace: string, project: string | undefined): Promise<string> {
  const root = await realpath(workspace)
  const target = await realpath(resolve(workspace, project ?? '.'))
  const inside = relative(root, target)
  if (inside.startsWith('..') || isAbsolute(inside)) throw new Error('这个项目文件夹在会话的工作区之外')
  if (!(await stat(target)).isDirectory()) throw new Error('项目路径不是文件夹')
  return target
}

/** The folder the card keeps its files for one episode in. */
export function cutDirectory(project: string, episode: number): string {
  return join(project, 'exports', 'cut', `ep${pad(episode)}`)
}

/** Where the saved edit state of one episode lies. */
export function cutFilePath(project: string, episode: number): string {
  return cutPath(join(project, 'exports', 'cut'), episode)
}

/**
 * Read the lines of a subtitle file.
 * @param text - The SRT text, on the clock of the episode.
 * @returns One cue per block with a time line and some text; ids are `c1`, `c2`, in order.
 */
export function parseSrt(text: string): Cue[] {
  const cues: Cue[] = []
  for (const block of text.replace(/^﻿/u, '').replaceAll('\r\n', '\n').split(/\n{2,}/u)) {
    const lines = block.split('\n').filter(line => line.trim() !== '')
    const at = lines.findIndex(line => line.includes('-->'))
    const match = at < 0 ? null : /(\d+):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/u.exec(lines[at] ?? '')
    const body = lines.slice(at + 1).join('\n').trim()
    if (match === null || body === '') continue
    const ms = (h: string | undefined, m: string | undefined, s: string | undefined, f: string | undefined): number =>
      ((Number(h) * 60 + Number(m)) * 60 + Number(s)) * 1000 + Number((f ?? '0').padEnd(3, '0'))
    cues.push({ id: `c${String(cues.length + 1)}`, startMs: ms(match[1], match[2], match[3], match[4]), endMs: ms(match[5], match[6], match[7], match[8]), text: body })
  }
  return cues
}

/**
 * The clips of a timeline file.
 * @param value - The parsed `editing/NN-timeline.json`.
 * @returns The package clips in order.
 * @throws When the file has no clips.
 */
export function clipsOf(value: unknown): Clip[] {
  const clips = isRecord(value) && Array.isArray(value['clips']) ? value['clips'] : []
  const rows = clips.flatMap((clip): Clip[] => isRecord(clip) && typeof clip['shot'] === 'number' && typeof clip['duration_us'] === 'number' && clip['duration_us'] > 0
    ? [{ shot: clip['shot'], durationUs: clip['duration_us'] }] : [])
  if (rows.length === 0) throw new Error('the timeline has no clips')
  return rows
}

/**
 * The authored shots of an episode with their lengths on the clock of the finished picture.
 *
 * A package (one generated video) holds several authored shots whose planned lengths are whole seconds, while the video is
 * a little longer or shorter; each shot gets its share of the real length of its package.
 * @param clips - The package clips of the timeline.
 * @param matched - The parsed `matches/NN.matched.json`, when the project has it.
 * @returns One entry per authored shot; a package without a plan is one shot named `p<package>`.
 */
export function shotsOf(clips: readonly Clip[], matched: unknown): EpisodeShot[] {
  const planned = new Map<number, number>()
  const tasks: number[][] = []
  if (isRecord(matched)) {
    for (const row of Array.isArray(matched['shots']) ? matched['shots'] : []) {
      if (isRecord(row) && typeof row['shot'] === 'number' && typeof row['duration_seconds'] === 'number' && row['duration_seconds'] > 0) planned.set(row['shot'], row['duration_seconds'])
    }
    for (const task of Array.isArray(matched['video_tasks']) ? matched['video_tasks'] : []) {
      tasks.push(isRecord(task) && Array.isArray(task['shots']) ? task['shots'].filter((shot): shot is number => typeof shot === 'number') : [])
    }
  }
  return clips.flatMap((clip): EpisodeShot[] => {
    const ms = Math.round(clip.durationUs / 1000)
    const numbers = (tasks[clip.shot - 1] ?? []).filter(shot => planned.has(shot))
    const total = numbers.reduce((sum, shot) => sum + (planned.get(shot) ?? 0), 0)
    if (numbers.length === 0 || total <= 0) return [{ id: `p${String(clip.shot)}`, ms, package: clip.shot }]
    let used = 0
    return numbers.map((shot, at): EpisodeShot => {
      const share = at === numbers.length - 1 ? ms - used : Math.round(ms * (planned.get(shot) ?? 0) / total)
      used += share
      return { id: `s${String(shot)}`, ms: Math.max(1, share), package: clip.shot }
    })
  })
}

/** A JSON file of the project; a missing file reads as `undefined`. */
async function readJson(path: string): Promise<unknown> {
  const text = await readProjectFile(path)
  if (text === undefined) return undefined
  const value: unknown = JSON.parse(text)
  return value
}

/**
 * The real path of a shot video, when it is a file inside the project; the join reads it, and the card then plays what was joined.
 * @param project - The real path of the project.
 * @param path - Where the video is named.
 * @returns Its real path, or `undefined` when nothing is there.
 * @throws When it is outside the project or is not a file.
 */
async function projectVideo(project: string, path: string): Promise<string | undefined> {
  const real = await realpath(path).catch((error: unknown) => { if (isRecord(error) && error['code'] === 'ENOENT') return undefined; throw error })
  if (real === undefined) return undefined
  if (!isInside(project, real) || !(await stat(real)).isFile()) throw new Error(`${path} 不是项目里的视频文件`)
  return real
}

/**
 * The shot videos of an episode in order.
 * @param project - Project root.
 * @param episode - Episode number.
 * @param clips - The package clips of the timeline.
 * @returns Real paths inside the project, one per clip: `video/NN/shot_NNN.mp4` as `drama_render prepare` copies them, else the
 *   manifest row.
 * @throws When a clip's video is in neither place, or is not a file inside the project.
 */
export async function shotVideos(project: string, episode: number, clips: readonly Clip[]): Promise<string[]> {
  const real = await realpath(project)
  let manifest: Map<number, string> | undefined
  const paths: string[] = []
  for (const clip of clips) {
    // The pictures are joined into a file the card then plays, so a video outside the project is refused, whichever place names it.
    const copied = await projectVideo(real, join(project, 'video', pad(episode), `shot_${String(clip.shot).padStart(3, '0')}.mp4`))
    if (copied !== undefined) { paths.push(copied); continue }
    if (manifest === undefined) {
      manifest = new Map()
      const document = await readJson(join(project, 'editing', `${pad(episode)}-sources.json`)).catch(() => undefined)
      for (const row of isRecord(document) && Array.isArray(document['shots']) ? document['shots'] : []) {
        if (isRecord(row) && typeof row['shot'] === 'number' && typeof row['video'] === 'string') manifest.set(row['shot'], isAbsolute(row['video']) ? row['video'] : resolve(project, row['video']))
      }
    }
    const listed = manifest.get(clip.shot)
    const video = listed === undefined ? undefined : await projectVideo(real, listed)
    if (video === undefined) throw new Error(`the video of shot ${String(clip.shot)} is missing`)
    paths.push(video)
  }
  return paths
}

/** What runs ffmpeg for the joined picture; tests give their own. */
export type RunFfmpeg = (args: readonly string[]) => Promise<void>

/** What makes the clean picture of an episode: the runner of ffmpeg, and the host's folder it writes in first. */
export interface SourceMaker {
  readonly run: RunFfmpeg
  /** Outside every folder the Bot may write; see `inPrivateFolder`. */
  readonly privateBase: string
}

/**
 * Run ffmpeg and wait until it has exited.
 * @param ffmpeg - The executable.
 * @param limits - Stops every run when the plugin goes away, and the longest one run may take.
 * @returns A runner that rejects with a {@link MediaRunError} when ffmpeg fails, is stopped or takes too long.
 */
export function spawnFfmpeg(ffmpeg: string, limits: RunBounds): RunFfmpeg {
  return async (args) => { await runMedia(ffmpeg, args, limits) }
}

/**
 * One instruction of the concat list ffmpeg reads with `-safe 0`.
 *
 * The list has one instruction per line, so a path holding CR, LF or NUL cannot be written as one and is refused: a folder name with a
 * newline in it would add a `file '…'` instruction of its own, and the join would read a file the card never named. A Windows path is
 * written with forward slashes; elsewhere a backslash is a character of the name and is kept, since ffmpeg would otherwise look for a
 * file the join never named.
 * @param path - A path of a shot video.
 * @returns The instruction, `file '…'`.
 * @throws When the path holds CR, LF or NUL.
 */
export function concatInstruction(path: string): string {
  if (/[\r\n\0]/u.test(path)) throw new Error('剪辑的来源文件名里有换行或 NUL，没法拼成一条视频')
  const portable = /^(?:[A-Za-z]:[\\/]|\\\\)/u.test(path) ? path.replaceAll('\\', '/') : path
  return `file '${portable.replaceAll("'", String.raw`'\''`)}'`
}

/**
 * Join the shot videos of an episode into the clean picture the card cuts: one file, their own sound, no burned subtitles.
 * A cached picture is reused when its output and ordered source files still match the join receipt. ffmpeg writes it and reads
 * the list of videos in a private Host folder. The finished picture is moved into the project before its receipt is saved.
 * @param project - Project root.
 * @param episode - Episode number.
 * @param videos - The shot videos in order.
 * @param maker - What runs ffmpeg and where it writes first.
 * @returns The absolute path of the joined file.
 * @throws {MediaRunError} When ffmpeg fails, is stopped or takes too long.
 */
export async function ensureSource(project: string, episode: number, videos: readonly string[], maker: SourceMaker): Promise<string> {
  const instructions = videos.map(concatInstruction)
  const target = join(cutDirectory(project, episode), 'source.mp4')
  const receipt = join(cutDirectory(project, episode), 'source.identity')
  const inputIdentity = async (): Promise<string> => JSON.stringify(await Promise.all(videos.map(async video =>
    [video, pictureFileIdentity(await stat(video, { bigint: true }))])))
  const inputs = await inputIdentity()
  const joinIdentity = (output: BigIntStats): string => createHash('sha256')
    .update(JSON.stringify([inputs, pictureFileIdentity(output)])).digest('hex')
  const output = await lstat(target, { bigint: true }).catch(() => undefined)
  if (output?.isFile() === true && output.size > 0n) {
    const saved = await readFileSafely(project, receipt).catch(() => undefined)
    if (saved?.toString('utf8') === joinIdentity(output)) return target
  }
  return await inPrivateFolder(maker.privateBase, async (folder) => {
    const list = join(folder, 'source.txt')
    await writeFile(list, `${instructions.join('\n')}\n`, { flag: 'wx' })
    const head = ['-nostdin', '-hide_banner', '-n', '-protocol_whitelist', 'file', '-format_whitelist', 'concat,mov', '-f', 'concat', '-safe', '0', '-i', list]
    let joined = join(folder, 'copied.mp4')
    try {
      // Shot videos of one model share their coding, so the join normally copies; a file that cannot be copied into one is coded again.
      await maker.run([...head, '-c', 'copy', '-movflags', '+faststart', joined])
    } catch (error) {
      if (isStopOrTimeout(error)) throw error
      joined = join(folder, 'coded.mp4')
      await maker.run([...head, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', joined])
    }
    if (await inputIdentity() !== inputs) throw new Error('拼接期间选中的镜头文件已变更，请重新读取当前镜头文件并核对版本。')
    await moveIntoProject(project, joined, target)
    await writeFileSafely(project, receipt, joinIdentity(await lstat(target, { bigint: true })))
    return target
  })
}

/** Filesystem identity used to detect a replaced or edited input or output. */
function pictureFileIdentity(info: BigIntStats): string[] {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].map(String)
}

/**
 * The segments that were made again.
 * @param project - Project root.
 * @param episode - Episode number.
 * @returns The versions the card shows; none when none was registered.
 */
export async function readVersions(project: string, episode: number): Promise<Record<string, SegmentVersion>> {
  const document = await readJson(join(cutDirectory(project, episode), 'versions.json')).catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') return undefined
    throw error
  })
  const versions: Record<string, SegmentVersion> = {}
  for (const [id, row] of Object.entries(isRecord(document) ? document : {})) {
    // The file lies in the project, so only ids the card makes are taken (never `__proto__`).
    if (!SEGMENT_ID.test(id)) continue
    if (isRecord(row) && typeof row['src'] === 'string' && typeof row['ms'] === 'number' && Number.isFinite(row['ms']) && row['ms'] > 0) versions[id] = { src: row['src'], ms: row['ms'] }
  }
  return versions
}

/**
 * Register a video that replaces a segment.
 * @param project - Project root.
 * @param episode - Episode number.
 * @param segment - The id of the segment (`seg:s3`).
 * @param version - The new file and its length.
 */
export async function addVersion(project: string, episode: number, segment: string, version: SegmentVersion): Promise<void> {
  const all = await readVersions(project, episode)
  all[segment] = version
  await writeFileSafely(project, join(cutDirectory(project, episode), 'versions.json'), `${JSON.stringify(all, null, 2)}\n`)
}

/**
 * The videos a saved cut reads that changed since it was saved. Only files of the project are looked at: `cut.json` can name any path.
 * @param project - The real path of the project.
 * @param cut - The saved cut; one saved before sources were kept has no list and nothing is reported.
 * @returns The files of the project whose size or time differ from the saved ones, or that are gone.
 */
export async function staleSources(project: string, cut: CutState | undefined): Promise<string[]> {
  const stale: string[] = []
  for (const [file, key] of Object.entries(cut?.sources ?? {})) {
    const mark = await projectFingerprint(project, file)
    if (mark.kind === 'missing' || (mark.kind === 'file' && mark.key !== key)) stale.push(file)
  }
  return stale
}

/**
 * The video packages of an episode's production plan and where each stands, from the project's files alone.
 *
 * The plan is `episode_packages/NN/package.json` (`video_tasks`, written by the shot script before any video exists); the planned
 * length of a shot is its `duration_seconds` in `matches/NN.matched.json`, else an even share of the package's requested length. A
 * package is `ready` when its video is in `media/epNN/` as `p<k>-clean.mp4` or `p<k>.mp4` (the number also with two digits); otherwise
 * 剧变's newest record of its storyboard says where it stands, and without the records it is `making` when a prepared generation
 * request for its storyboard is in `video_tasks/` and `waiting` when not.
 * @param project - Project root.
 * @param episode - Episode number.
 * @param matched - The parsed `matches/NN.matched.json`, when the project has it.
 * @param measure - Measures a ready video; without it the length is left out.
 * @param generation - 剧变's generation records of the project, newest first; without them a package is only prepared or not.
 * @returns The packages in order, or `undefined` when the episode has no plan.
 * @throws When the plan cannot be parsed, or a package video is a link out of the project.
 */
export async function packagesOf(
  project: string, episode: number, matched: unknown, measure?: MeasureVideo, generation?: readonly GenerationRecord[],
): Promise<EpisodePackage[] | undefined> {
  const plan = await readJson(join(project, 'episode_packages', pad(episode), 'package.json'))
  if (plan === undefined) return undefined
  const tasks = isRecord(plan) && Array.isArray(plan['video_tasks']) ? plan['video_tasks'] : []
  const planned = new Map<number, number>()
  for (const row of isRecord(matched) && Array.isArray(matched['shots']) ? matched['shots'] : []) {
    if (isRecord(row) && typeof row['shot'] === 'number' && typeof row['duration_seconds'] === 'number' && row['duration_seconds'] > 0) planned.set(row['shot'], row['duration_seconds'])
  }
  const prepared = await readdir(join(project, 'video_tasks')).catch(() => [] as string[])
  const real = await realpath(project)
  const packages: EpisodePackage[] = []
  for (const [position, task] of tasks.entries()) {
    if (!isRecord(task)) continue
    const number = typeof task['index'] === 'number' && Number.isSafeInteger(task['index']) && task['index'] > 0 ? task['index'] : position + 1
    const numbers = Array.isArray(task['shots']) ? task['shots'].filter((shot): shot is number => typeof shot === 'number') : []
    const requested = typeof task['requested_duration'] === 'number' && task['requested_duration'] > 0 ? task['requested_duration'] : 4 * Math.max(1, numbers.length)
    const shots = numbers.map((shot): EpisodeShot => ({ id: `s${String(shot)}`, ms: Math.round((planned.get(shot) ?? requested / numbers.length) * 1000), package: number }))
    const name = typeof task['name'] === 'string' && task['name'] !== '' ? task['name'] : `EP${pad(episode)}-P${String(number)}`
    let video: string | undefined
    for (const file of [`p${String(number)}-clean.mp4`, `p${pad(number)}-clean.mp4`, `p${String(number)}.mp4`, `p${pad(number)}.mp4`]) {
      video = await projectVideo(real, join(project, 'media', `ep${pad(episode)}`, file))
      if (video !== undefined) break
    }
    const storyboard = typeof task['storyboard_id'] === 'string' || typeof task['storyboard_id'] === 'number' ? String(task['storyboard_id']) : undefined
    const ms = video === undefined ? undefined : await measure?.(video)
    const { status, reason } = video !== undefined ? { status: 'ready' as const, reason: undefined } : packageStatus(storyboard, prepared, generation)
    packages.push({
      package: number, name, shots, status,
      ...(reason === undefined ? {} : { reason }), ...(video === undefined ? {} : { video }), ...(ms === undefined ? {} : { ms }),
    })
  }
  return packages
}

/** Where a package without its video stands: from 剧变's newest record of its storyboard when the records are known, else from whether
 * a generation request was prepared for it. */
function packageStatus(
  storyboard: string | undefined, prepared: readonly string[], generation: readonly GenerationRecord[] | undefined,
): { status: PackageStatus; reason: string | undefined } {
  if (generation !== undefined) {
    // The records come newest first, so the first one of a storyboard is its latest attempt.
    const latest = storyboard === undefined
      ? undefined
      : generation.find(record => record.storyboardId !== null && String(record.storyboardId) === storyboard)
    switch (latest?.state) {
      case undefined: return { status: 'waiting', reason: undefined }
      case 'queued': return { status: 'queued', reason: undefined }
      case 'generating':
      case 'done': return { status: 'making', reason: undefined }
      case 'failed':
      case 'unconfirmed': return { status: latest.state, reason: latest.reason }
    }
  }
  const making = storyboard !== undefined && prepared.some(file => file.startsWith(`storyboard-${storyboard}-`) && file.endsWith('.storyboard-native.prepared.json'))
  return { status: making ? 'making' : 'waiting', reason: undefined }
}

/**
 * The episodes of a project that have a timeline or a production plan, with what the card needs of each.
 * @param project - Project root.
 * @param maker - What makes the joined picture; without it the picture is not made.
 * @param signal - Stops the listing between two episodes, and the join that runs.
 * @param measure - Measures the videos of ready packages; without it their lengths are left out.
 * @param generation - 剧变's generation records of the project, newest first; without them a package is only prepared or not.
 * @returns The episodes in order. An episode whose files cannot be read is listed as `make`; one that is not finished but has a
 *   production plan is listed as `make` with its planned shots, its packages and its saved cut.
 * @throws When the signal fires.
 */
export async function listEpisodes(
  project: string, maker?: SourceMaker, signal?: AbortSignal, measure?: MeasureVideo, generation?: readonly GenerationRecord[],
): Promise<EpisodeView[]> {
  const names = await readdir(join(project, 'editing')).catch(() => [] as string[])
  const planned = await readdir(join(project, 'episode_packages')).catch(() => [] as string[])
  const numbers = [...new Set([
    ...names.flatMap((name) => {
      const match = /^(\d+)-timeline\.json$/u.exec(name)
      return match?.[1] === undefined ? [] : [Number(match[1])]
    }),
    ...planned.flatMap(name => (/^\d{1,4}$/u.test(name) ? [Number(name)] : [])),
  ])].toSorted((left, right) => left - right)
  const episodes: EpisodeView[] = []
  for (const number of numbers) {
    signal?.throwIfAborted()
    const waiting: EpisodeView = { number, state: 'make', shots: [], cues: [], source: undefined, cut: undefined, versions: {} }
    try {
      const matched = await readJson(join(project, 'matches', `${pad(number)}.matched.json`)).catch(() => undefined)
      const packages = await packagesOf(project, number, matched, measure, generation)
      const cues = parseSrt(await readProjectFile(join(project, 'editing', `${pad(number)}.srt`)).catch(() => undefined) ?? '')
      if (!(await stat(join(project, 'exports', `${pad(number)}.mp4`)).then(() => true, () => false))) {
        // Before the episode is finished, its plan is what the card edits: one placeholder per segment, filled as each package arrives.
        episodes.push(packages === undefined ? waiting : {
          ...waiting, shots: packages.flatMap(item => item.shots), cues, packages, cut: await loadCut(cutFilePath(project, number)),
        })
        continue
      }
      const clips = clipsOf(await readJson(join(project, 'editing', `${pad(number)}-timeline.json`)))
      const videos = await shotVideos(project, number, clips)
      const source = maker === undefined ? undefined : await ensureSource(project, number, videos, maker)
      const cut = await loadCut(cutFilePath(project, number))
      const stale = await staleSources(project, cut)
      episodes.push({
        number, state: 'done', shots: shotsOf(clips, matched), cues, source, cut, versions: await readVersions(project, number),
        ...stale.length === 0 ? {} : { stale }, ...packages === undefined ? {} : { packages },
      })
    } catch (error) {
      if (signal?.aborted === true) throw error
      // One broken episode must not hide the others; it is listed as not ready, with the reason, and its files are left as they are.
      episodes.push({ ...waiting, problem: error instanceof Error ? error.message : String(error) })
    }
  }
  return episodes
}
