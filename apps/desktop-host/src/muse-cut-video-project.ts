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
const MAX_CLIP_BYTES = 512 * 1024 * 1024

/** The reads the card makes of video projects; provided by muse-account as `museVideoProjects`. */
export interface VideoProjectReader {
  project(id: string, signal?: AbortSignal): Promise<unknown>
  episode(id: string, signal?: AbortSignal): Promise<unknown>
  media(clipId: string, signal?: AbortSignal): Promise<unknown>
}

const projectId = z.string().regex(/^pj_[0-9a-f]{16}$/u)
const clipSummary = z.object({
  id: z.string().regex(/^cl_[0-9a-f]{16}$/u), shots: z.array(z.string()), state: z.enum(['queued', 'running', 'done', 'failed', 'uncertain']),
  reason: z.string().nullable().optional(),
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

/** The clip a shot shows: one being made wins, then the chosen finished one, then the newest failed one. */
function coverOf(shot: Shot): Clip | null {
  if (shot.latest !== null && ['queued', 'running', 'uncertain'].includes(shot.latest.state)) return shot.latest
  if (shot.chosen?.state === 'done') return shot.chosen
  return shot.latest ?? null
}

const STATUS: Record<Clip['state'], PackageStatus> = { queued: 'queued', running: 'making', done: 'ready', failed: 'failed', uncertain: 'unconfirmed' }

/** Group consecutive shots covered by the same clip; a shot with no clip is its own waiting package. */
export function packagesOfShots(shots: readonly Shot[]): { cover: Clip | null; shots: Shot[] }[] {
  const groups: { cover: Clip | null; shots: Shot[] }[] = []
  for (const shot of shots) {
    const cover = coverOf(shot), last = groups.at(-1)
    if (cover !== null && last?.cover?.id === cover.id) last.shots.push(shot)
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
 * @param planned - Planned milliseconds of the episode's shots.
 * @param measured - The clip's measured length.
 * @returns The clip's length and the group's stretch of it, or undefined when the clip covers exactly these shots.
 */
export function partOf(cover: Clip, shots: readonly Shot[], planned: ReadonlyMap<string, number>, measured: number | undefined):
  { ms: number; part: { fromMs: number; ms: number } } | undefined {
  const ids = shots.map(shot => shot.id)
  const at = cover.shots.indexOf(ids[0] ?? '')
  if (at < 0 || (cover.shots.length === ids.length && at === 0)) return undefined
  const share = (list: readonly string[]): number => list.reduce((sum, id) => sum + (planned.get(id) ?? 0), 0)
  const total = share(cover.shots)
  if (total <= 0) return undefined
  const ms = measured ?? total, scale = ms / total
  return { ms, part: { fromMs: Math.round(share(cover.shots.slice(0, at)) * scale), ms: Math.round(share(ids) * scale) } }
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
  const episodes: EpisodeView[] = []
  for (const item of summary.episodes.toSorted((a, b) => a.number - b.number)) {
    signal?.throwIfAborted()
    const empty: EpisodeView = { number: item.number, state: 'make', shots: [], cues: [], source: undefined, cut: undefined, versions: {}, byShot: true,
      place: { project_id: summary.id, episode_id: item.id } }
    try {
      const episode = episodeRow.parse(await reader.episode(item.id, signal))
      const packages: EpisodePackage[] = []
      const planned = new Map(episode.shots.map(shot => [shot.id, shot.seconds * 1000]))
      let next = 1
      for (const [index, group] of packagesOfShots(episode.shots).entries()) {
        const number = index + 1
        const first = next, last = first + group.shots.length - 1
        next = last + 1
        const shots = group.shots.map((shot): EpisodeShot => ({ id: shot.id, ms: Math.round(shot.seconds * 1000), package: number }))
        const name = first === last ? `镜头 ${String(first)}` : `镜头 ${String(first)}–${String(last)}`
        const cover = group.cover
        if (cover === null) { packages.push({ package: number, name, shots, status: 'waiting' }); continue }
        let status = STATUS[cover.state], video: string | undefined
        if (cover.state === 'done') {
          video = await clipFile(project, item.number, cover.id, options).catch(() => undefined)
          if (video === undefined) status = 'making'
        }
        const measured = video === undefined ? undefined : await options.measure?.(video)
        const stretch = video === undefined ? undefined : partOf(cover, group.shots, planned, measured)
        const ms = stretch?.ms ?? measured
        packages.push({ package: number, name, shots, status, ...cover.reason ? { reason: cover.reason } : {},
          ...video === undefined ? {} : { video }, ...ms === undefined ? {} : { ms },
          ...stretch === undefined ? {} : { part: stretch.part } })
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
