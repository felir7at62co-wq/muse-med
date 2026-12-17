/**
 * Episodes of a project folder linked to a gateway video project (`.muse/video-project.json`): the shots in episode order, grouped
 * into packages by the clip that covers them, so the card shows each generated video in place of its shots and follows generation
 * as it happens. Finished clips are copied into the project (`exports/cut/epNN/clips/<clip id>.mp4`) for playing and exporting.
 */
import { join } from 'node:path'
import { stat } from 'node:fs/promises'
import { z } from 'zod'
import { readFileSafely, writeFileSafely } from './muse-cut-files.ts'
import { cutDirectory, cutFilePath, type EpisodePackage, type EpisodeShot, type EpisodeView, type MeasureVideo, type PackageStatus } from './muse-cut-project.ts'
import { loadCut } from './muse-cut-state.ts'

/** Where a project folder names its video project. */
export const VIDEO_PROJECT_LINK = join('.muse', 'video-project.json')
/** Largest clip copied into a project. */
export const MAX_CLIP_BYTES = 512 * 1024 * 1024

/** The reads the card makes of video projects; provided by muse-account as `museVideoProjects`. */
export interface VideoProjectReader {
  project(id: string, signal?: AbortSignal): Promise<unknown>
  episode(id: string, signal?: AbortSignal): Promise<unknown>
  media(clipId: string, signal?: AbortSignal): Promise<unknown>
  /** Clips covering one shot; absent when this service only supports the older read interface. */
  clips?(shotId: string, signal?: AbortSignal): Promise<unknown>
  /** Choose a completed clip for one shot; absent when selection is not offered. */
  choose?(shotId: string, clipId: string, signal?: AbortSignal): Promise<unknown>
}

const projectId = z.string().regex(/^pj_[0-9a-f]{16}$/u)
const clipSummary = z.object({
  id: z.string().regex(/^cl_[0-9a-f]{16}$/u), shots: z.array(z.string()), state: z.enum(['queued', 'running', 'done', 'failed', 'uncertain']),
  reason: z.string().nullable().optional(),
  shot_seconds: z.array(z.number().positive()).optional(),
})
const shotRow = z.object({
  id: z.string().regex(/^sh_[0-9a-f]{16}$/u), seconds: z.number().positive(),
  chosen: clipSummary.nullable(), latest: clipSummary.nullable(),
})
const episodeRow = z.object({ id: z.string(), number: z.number().int().positive(), shots: z.array(shotRow) })
const projectRow = z.object({ id: projectId, episodes: z.array(z.object({ id: z.string(), number: z.number().int().positive() })) })
const mediaLink = z.object({ url: z.string().startsWith('https://').refine(value => URL.canParse(value)) })
type Clip = z.infer<typeof clipSummary>
type Shot = z.infer<typeof shotRow>

/**
 * The video project a folder is linked to.
 * @param project - Project folder.
 * @returns Its project id, or undefined when the folder has no usable link.
 */
export async function linkedVideoProject(project: string): Promise<string | undefined> {
  const text = await readFileSafely(project, join(project, VIDEO_PROJECT_LINK)).catch(() => undefined)
  if (text === undefined) return undefined
  try {
    const parsed = z.object({ project_id: projectId }).safeParse(JSON.parse(text.toString('utf8')))
    return parsed.success ? parsed.data.project_id : undefined
  } catch { return undefined }
}

/**
 * Link a folder to a video project.
 * @param project - Project folder.
 * @param id - Video project id.
 */
export async function linkVideoProject(project: string, id: string): Promise<void> {
  if (!projectId.safeParse(id).success) throw new Error('视频项目编号不对')
  await writeFileSafely(project, join(project, VIDEO_PROJECT_LINK), JSON.stringify({ project_id: id }) + '\n')
}

/** The chosen finished clip remains visible while another version is made. */
function coverOf(shot: Shot): Clip | null {
  if (shot.chosen?.state === 'done') return shot.chosen
  return shot.latest ?? null
}

const STATUS: Record<Clip['state'], PackageStatus> = { queued: 'queued', running: 'making', done: 'ready', failed: 'failed', uncertain: 'unconfirmed' }

/** Group adjacent shots only when they are also adjacent in the source clip and in the same order. */
export function packagesOfShots(shots: readonly Shot[]): { cover: Clip | null; shots: Shot[] }[] {
  const groups: { cover: Clip | null; shots: Shot[] }[] = []
  for (const shot of shots) {
    const cover = coverOf(shot), last = groups.at(-1)
    const index = cover?.shots.indexOf(shot.id) ?? -1
    const previous = last?.shots.at(-1), timing = cover?.shot_seconds
    const keepsWeights = cover?.state !== 'done' || timing === undefined
      || (timing[index - 1] === previous?.seconds && timing[index] === shot.seconds)
    const followsSource = index > 0 && previous?.id === cover?.shots[index - 1]
    if (cover !== null && last?.cover?.id === cover.id && followsSource && keepsWeights) last.shots.push(shot)
    else groups.push({ cover, shots: [shot] })
  }
  return groups
}

/** Copies one signed link into a project file; a size or transport failure throws. */
export type ClipCopier = (url: string, path: string, signal?: AbortSignal) => Promise<void>

/**
 * The stretch of a clip some of whose shots lie elsewhere: a clip covers shots in order, and its length is shared out by their
 * planned lengths.
 * @param cover - The clip.
 * @param shots - The shots of the group it covers here.
 * @param measured - The clip's measured length.
 * @returns The clip's length and the group's stretch, undefined for the whole clip, or null if the range cannot be read.
 */
export function partOf(cover: Clip, shots: readonly Shot[], measured: number | undefined):
  { ms: number; part: { fromMs: number; ms: number } } | undefined | null {
  const ids = shots.map(shot => shot.id)
  const at = cover.shots.indexOf(ids[0] ?? '')
  if (at < 0 || !ids.every((id, index) => id === cover.shots[at + index])) return null
  if (at === 0 && cover.shots.length === ids.length) return undefined
  if (cover.shot_seconds?.length !== cover.shots.length) return null
  const lengths = cover.shot_seconds.map(seconds => seconds * 1000)
  const share = (end: number): number => lengths.slice(0, end).reduce((sum, length) => sum + length, 0)
  const total = share(lengths.length)
  const ms = measured ?? total, scale = ms / total
  const fromMs = Math.round(share(at) * scale), toMs = Math.round(share(at + ids.length) * scale)
  return toMs > fromMs ? { ms, part: { fromMs, ms: toMs - fromMs } } : null
}

/** Options of a linked listing. */
export interface LinkedListing {
  readonly reader: VideoProjectReader
  readonly download?: ClipCopier | undefined
  readonly measure?: MeasureVideo | undefined
  readonly signal?: AbortSignal | undefined
}

/**
 * The episodes of a linked project as the card needs them.
 * @param project - Project folder.
 * @param id - Linked video project id.
 * @param options - Gateway reads, the clip copier and the video measurer.
 * @returns Episodes in order, each `make` with its shots as packages and `byShot` set; an episode that cannot be read is listed
 *   with the reason.
 */
export async function linkedEpisodes(project: string, id: string, options: LinkedListing): Promise<EpisodeView[]> {
  const { reader, signal } = options
  const summary = projectRow.parse(await reader.project(id, signal))
  if (summary.id !== id) throw new Error('网关返回了其他视频项目')
  const episodes: EpisodeView[] = []
  for (const item of summary.episodes.toSorted((a, b) => a.number - b.number)) {
    signal?.throwIfAborted()
    const empty: EpisodeView = { number: item.number, state: 'make', shots: [], cues: [], source: undefined, cut: undefined, versions: {}, byShot: true,
      place: { project_id: summary.id, episode_id: item.id } }
    try {
      const episode = episodeRow.parse(await reader.episode(item.id, signal))
      const packages: EpisodePackage[] = []
      let next = 1
      for (const [index, group] of packagesOfShots(episode.shots).entries()) {
        const number = index + 1
        const first = next, last = first + group.shots.length - 1
        next = last + 1
        const shots = group.shots.map((shot): EpisodeShot => ({ id: shot.id, ms: Math.round(shot.seconds * 1000), package: number }))
        const name = first === last ? `镜头 ${String(first)}` : `镜头 ${String(first)}–${String(last)}`
        const cover = group.cover
        if (cover === null) { packages.push({ package: number, name, shots, status: 'waiting' }); continue }
        let status = STATUS[cover.state], video: string | undefined, reason = cover.reason ?? undefined
        if (cover.state === 'done') {
          video = await clipFile(project, item.number, cover.id, options).catch(() => undefined)
          signal?.throwIfAborted()
          if (video === undefined) {
            status = 'media-unavailable'
            reason = '成片已完成，暂未取得可播放文件'
          }
        }
        const measured = video === undefined ? undefined : await options.measure?.(video)
        const stretch = video === undefined ? undefined : partOf(cover, group.shots, measured)
        if (stretch === null) {
          video = undefined
          status = 'media-unavailable'
          reason = '成片缺少对应镜头的时间信息'
        }
        const ms = stretch?.ms ?? measured
        packages.push({ package: number, name, shots, status, ...reason ? { reason } : {},
          ...video === undefined ? {} : { video, clipId: cover.id }, ...ms === undefined ? {} : { ms },
          ...stretch == null ? {} : { part: stretch.part } })
      }
      const cut = await loadCut(cutFilePath(project, item.number))
      episodes.push({ ...empty, shots: packages.flatMap(pkg => pkg.shots), packages, cut })
    } catch (error) {
      if (signal?.aborted === true) throw error
      episodes.push({ ...empty, problem: error instanceof Error ? error.message : String(error) })
    }
  }
  return episodes
}

/** The project copy of a finished clip, copied from its signed link the first time. */
async function clipFile(project: string, episode: number, clip: string, options: LinkedListing): Promise<string | undefined> {
  const path = join(cutDirectory(project, episode), 'clips', `${clip}.mp4`)
  if (await stat(path).then(info => info.isFile() && info.size > 0, () => false)) return path
  if (options.download === undefined) return undefined
  const link = mediaLink.safeParse(await options.reader.media(clip, options.signal))
  if (!link.success) return undefined
  await options.download(link.data.url, path, options.signal)
  return path
}

/**
 * Copy one signed link into a project file, at most `MAX_CLIP_BYTES`, written all at once.
 * @param project - Project folder the file belongs to.
 * @param fetcher - Fetch implementation.
 * @returns The copier for {@link LinkedListing.download}.
 */
export function clipDownloader(project: string, fetcher: typeof fetch = fetch): ClipCopier {
  return async (url, path, signal) => {
    const response = await fetcher(url, { redirect: 'error', ...signal === undefined ? {} : { signal } })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`片子下载失败（${String(response.status)}）`) }
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > MAX_CLIP_BYTES) { await response.body?.cancel(); throw new Error('片子太大') }
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLIP_BYTES) throw new Error('片子大小不对')
    await writeFileSafely(project, path, bytes)
  }
}
