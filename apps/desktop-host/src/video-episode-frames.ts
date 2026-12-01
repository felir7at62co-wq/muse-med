/**
 * Per-episode frame-observation status of one source-video folder, read from durable `video_inspect` reports. A report
 * belongs to the video it names, not to the Session that wrote it: reports are looked for in the owning Session's
 * workspace and beside the drama (the source folder and its parent folders, where a sub-agent working in the drama
 * folder keeps them), and match a video by its resolved file and current version.
 */
import { dirname, join } from 'node:path'
import type { FileSystem, FsTarget, FsTargetKey } from '@deepseek-ai/dsh-fs'
import { z } from 'zod'

/** Deployment bounds for scanning a source folder and the workspace's observation reports. */
export interface VideoEpisodeFrameLimits {
  /** Maximum directory entries visited below the source folder, depth included. */
  videoEpisodeMaxFiles: number
  /** Maximum `.muse/video-observations` report files considered. */
  videoEpisodeMaxReports: number
  /** Largest observation report read in full. */
  videoEpisodeMaxReportBytes: number
  /** Parent folders above the source folder whose `.muse/video-observations` reports are read too. */
  videoEpisodeReportAncestors: number
}

/**
 * Observation state of one episode:
 * `complete` — a report for the current video version has a complete scan and an observation on every frame;
 * `incomplete` — a current report lacks scan completion or a frame observation;
 * `stale` — reports exist only for another version of the video;
 * `not_viewed` — no report names the video;
 * `no_video` / `ambiguous_video` — the folder has zero or several videos numbered as this episode.
 */
export type EpisodeFrameState = 'complete' | 'incomplete' | 'stale' | 'not_viewed' | 'no_video' | 'ambiguous_video'

/** One episode's state, its matched video path and frame counts from the best current report. */
export interface EpisodeFrameStatus {
  episode: number
  state: EpisodeFrameState
  video?: string
  frames?: number
  recorded?: number
}

/** Folder-level result; `videos` counts the numbered source videos found. */
export interface VideoEpisodeFrames {
  video_dir: string
  videos: number
  episodes: EpisodeFrameStatus[]
}

/** Filesystem operations the check needs; the Host `ctx.fs` provides them. */
export type VideoEpisodeFs = Pick<FileSystem, 'resolve' | 'stat' | 'listDir' | 'readText' | 'readByteRange'>

const VIDEO_EXTENSION = /\.(?:mp4|mov|m4v|mkv|webm|avi|flv|ts)$/iu
const MAX_DEPTH = 3
const HEAD_BYTES = 4096
const reportSchema = z.object({ path: z.string(), source_version: z.string(), scan_complete: z.boolean(),
  frames: z.array(z.object({ id: z.string(), observation: z.object({ visible: z.string() }).nullish() })) })
type Report = z.infer<typeof reportSchema>

function failure(code: string, reason: string): Error {
  return Object.assign(new Error(`${code}: ${reason}`), { code })
}

/**
 * Episode number of a source video file: the last digit run in its name without extension.
 * @param name - File basename such as `剧名 014.mp4` or `episode-0034.mp4`.
 * @returns The positive episode number, or undefined when the name carries no digits.
 */
export function videoEpisodeNumber(name: string): number | undefined {
  const digits = name.replace(VIDEO_EXTENSION, '').match(/\d+/gu)?.at(-1)
  const value = digits === undefined ? undefined : Number(digits)
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

async function videosIn(fs: VideoEpisodeFs, root: FsTarget, limits: VideoEpisodeFrameLimits, signal: AbortSignal) {
  const videos = new Map<number, FsTarget[]>()
  const queue: { target: FsTarget; depth: number }[] = [{ target: root, depth: 0 }]
  let visited = 0
  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined) break
    for (const entry of await fs.listDir(next.target, signal)) {
      visited += 1
      if (visited > limits.videoEpisodeMaxFiles) {
        throw failure('VIDEO_EPISODE_SOURCE_LIMIT', `原片目录下的文件超过 ${limits.videoEpisodeMaxFiles} 个；请指定只含本剧原片的目录。`)
      }
      if (entry.type === 'directory' && next.depth + 1 < MAX_DEPTH) queue.push({ target: entry.target, depth: next.depth + 1 })
      if (entry.type !== 'file' || !VIDEO_EXTENSION.test(entry.name)) continue
      const episode = videoEpisodeNumber(entry.name)
      if (episode !== undefined) videos.set(episode, [...videos.get(episode) ?? [], entry.target])
    }
  }
  return videos
}

/**
 * The folders whose `.muse/video-observations` reports may name this drama's videos, each once: the Session workspace,
 * then the source folder and up to `videoEpisodeReportAncestors` folders above it.
 * @returns Each folder that owns a `.muse` directory, with its report folder.
 */
async function reportFolders(fs: VideoEpisodeFs, cwd: string, root: FsTarget, limits: VideoEpisodeFrameLimits,
  signal: AbortSignal): Promise<{ owner: string; folder: FsTarget }[]> {
  const owners = [cwd]
  for (let at = root.displayPath, level = 0; level <= limits.videoEpisodeReportAncestors; level += 1) {
    owners.push(at)
    const up = dirname(at)
    if (up === at) break
    at = up
  }
  const seen = new Set<FsTargetKey>()
  const found: { owner: string; folder: FsTarget }[] = []
  for (const owner of owners) {
    const folder = await fs.resolve(join(owner, '.muse', 'video-observations'), { cwd, signal })
    if (seen.has(folder.targetKey)) continue
    seen.add(folder.targetKey)
    if ((await fs.stat(folder, signal))?.type === 'directory') found.push({ owner: (await fs.resolve(owner, { cwd, signal })).displayPath, folder })
  }
  return found
}

/**
 * Reports naming the wanted videos, by video identity. A report's path is resolved against the folder that owns its
 * `.muse` directory, which is the workspace of the Session that wrote it, so a relative or absolute path written from
 * any workspace names the same file.
 */
async function reportsFor(fs: VideoEpisodeFs, cwd: string, root: FsTarget, wanted: ReadonlySet<FsTargetKey>,
  limits: VideoEpisodeFrameLimits, signal: AbortSignal): Promise<Map<FsTargetKey, Report[]>> {
  const result = new Map<FsTargetKey, Report[]>()
  for (const { owner, folder } of await reportFolders(fs, cwd, root, limits, signal)) {
    const entries = (await fs.listDir(folder, signal)).filter(entry => entry.type === 'file' && entry.name.endsWith('.json'))
    if (entries.length > limits.videoEpisodeMaxReports) {
      throw failure('VIDEO_EPISODE_REPORT_LIMIT', `${folder.displayPath} 里的看帧报告超过 ${limits.videoEpisodeMaxReports} 份；请调高 videoEpisodeMaxReports 或归档旧报告。`)
    }
    for (const entry of entries) {
      signal.throwIfAborted()
      const size = entry.size ?? (await fs.stat(entry.target, signal))?.size
      if (size === undefined || size > limits.videoEpisodeMaxReportBytes) continue
      const head = new TextDecoder().decode(await fs.readByteRange(entry.target, { offset: 0, length: Math.min(size, HEAD_BYTES) }, signal))
      const literal = /"path"\s*:\s*("(?:[^"\\]|\\.)*")/u.exec(head)?.[1]
      if (literal === undefined) continue
      let path: unknown
      try { path = JSON.parse(literal) } catch (error) { if (error instanceof SyntaxError) continue; throw error }
      if (typeof path !== 'string' || path === '') continue
      const video = (await fs.resolve(path, { cwd: owner, signal })).targetKey
      if (!wanted.has(video)) continue
      let parsed: unknown
      const text = await fs.readText(entry.target, signal)
      try { parsed = JSON.parse(text) } catch (error) { if (error instanceof SyntaxError) continue; throw error }
      const report = reportSchema.safeParse(parsed)
      if (report.success) result.set(video, [...result.get(video) ?? [], report.data])
    }
  }
  return result
}

function observed(report: Report): number {
  return report.frames.filter(frame => (frame.observation?.visible.trim().length ?? 0) > 0).length
}

/** A folder name without punctuation, symbols or spaces: the characters a retyped path most often drops or adds. */
function looseName(name: string): string {
  return name.normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, '')
}

/**
 * Resolve the source-video folder. A named folder that does not exist resolves to the one sibling folder whose name
 * matches it once punctuation, symbols and spaces are ignored, as when a retyped name lost a full-width comma.
 * @param fs - Host filesystem service of the owning Session.
 * @param cwd - Session workspace for a relative folder.
 * @param videoDir - The folder as the caller wrote it.
 * @param signal - Caller cancellation.
 * @returns The folder that exists; its display path names it exactly.
 * @throws Error coded `VIDEO_EPISODE_SOURCE_DIR` when the folder is missing and no sibling, or several, match its name.
 */
async function sourceFolder(fs: VideoEpisodeFs, cwd: string, videoDir: string, signal: AbortSignal): Promise<FsTarget> {
  const root = await fs.resolve(videoDir, { cwd, signal })
  if ((await fs.stat(root, signal))?.type === 'directory') return root
  const trimmed = videoDir.replace(/[\\/]+$/u, '')
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  const wanted = looseName(trimmed.slice(cut + 1))
  const parent = await fs.resolve(cut < 0 ? '.' : trimmed.slice(0, cut) || trimmed.slice(0, cut + 1), { cwd, signal })
  const siblings = wanted === '' || (await fs.stat(parent, signal))?.type !== 'directory' ? []
    : (await fs.listDir(parent, signal)).filter(entry => entry.type === 'directory' && looseName(entry.name) === wanted)
  const only = siblings.length === 1 ? siblings[0] : undefined
  if (only !== undefined) return only.target
  throw failure('VIDEO_EPISODE_SOURCE_DIR', `原片目录不存在或不是目录：${root.displayPath}`
    + (siblings.length > 1 ? `；名称相近的目录有 ${siblings.length} 个：${siblings.map(entry => entry.name).join('、')}，请写出确切的一个` : ''))
}

/**
 * Report, per requested episode, whether every detected frame of its source video was shown to the model and recorded.
 * @param fs - Host filesystem service of the owning Session.
 * @param cwd - Session workspace; reports are read from its `.muse/video-observations` folder and from the same folder
 * beside the drama (the source folder and its parents), whichever Session wrote them.
 * @param videoDir - Folder holding this drama's source videos, numbered by episode in their file names.
 * @param episodes - Episode numbers present in the delivered manuscript.
 * @param limits - Folder, report and parent-folder scan bounds; exceeding a count fails instead of truncating.
 * @param signal - Caller cancellation.
 * @returns Folder identity, numbered-video count and one state per requested episode.
 */
export async function videoEpisodeFrames(fs: VideoEpisodeFs, cwd: string, videoDir: string, episodes: readonly number[],
  limits: VideoEpisodeFrameLimits, signal: AbortSignal): Promise<VideoEpisodeFrames> {
  const root = await sourceFolder(fs, cwd, videoDir, signal)
  const videos = await videosIn(fs, root, limits, signal)
  const wanted = new Set(episodes.flatMap((episode) => {
    const only = videos.get(episode)
    return only?.length === 1 && only[0] !== undefined ? [only[0].targetKey] : []
  }))
  const reports = await reportsFor(fs, cwd, root, wanted, limits, signal)
  const statuses: EpisodeFrameStatus[] = []
  for (const episode of episodes) {
    const matches = videos.get(episode) ?? []
    const video = matches[0]
    if (matches.length !== 1 || video === undefined) {
      statuses.push({ episode, state: matches.length === 0 ? 'no_video' : 'ambiguous_video' })
      continue
    }
    const version = (await fs.stat(video, signal))?.version
    const all = reports.get(video.targetKey) ?? []
    const current = all.filter(report => report.source_version === version)
    const best = current.toSorted((a, b) => Number(b.scan_complete) - Number(a.scan_complete) || observed(b) - observed(a))[0]
    if (best === undefined) {
      statuses.push({ episode, state: all.length > 0 ? 'stale' : 'not_viewed', video: video.displayPath })
      continue
    }
    const recorded = observed(best)
    statuses.push({ episode, state: best.scan_complete && recorded === best.frames.length ? 'complete' : 'incomplete',
      video: video.displayPath, frames: best.frames.length, recorded })
  }
  return { video_dir: root.displayPath, videos: [...videos.values()].reduce((sum, list) => sum + list.length, 0), episodes: statuses }
}
