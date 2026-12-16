/** Read and select versions of one shot in the linked video project. */
import { z } from 'zod'
import { MAX_CLIP_BYTES, type VideoProjectReader } from './muse-cut-video-project.ts'

const projectId = z.string().regex(/^pj_[0-9a-f]{16}$/u)
const episodeId = z.string().regex(/^ep_[0-9a-f]{16}$/u)
const shotId = z.string().regex(/^sh_[0-9a-f]{16}$/u)
const clipId = z.string().regex(/^cl_[0-9a-f]{16}$/u)
const summary = z.object({ id: clipId, shot_seconds: z.array(z.number().positive()).max(30).optional() })
const shot = z.object({ id: shotId, chosen: summary.nullable(), latest: summary.nullable() })
const project = z.object({ id: projectId, episodes: z.array(z.object({ id: episodeId, number: z.number().int().positive() })).max(2000) })
const episode = z.object({ id: episodeId, number: z.number().int().positive(), shots: z.array(shot).max(500) })
const clip = z.object({ id: clipId, project_id: projectId, episode_id: episodeId, shots: z.array(shotId).min(1).max(30),
  state: z.enum(['queued', 'running', 'done', 'failed', 'uncertain']), seconds: z.number().positive().nullable().optional(),
  shot_seconds: z.array(z.number().positive()).max(30).optional() })
const listing = z.object({ clips: z.array(clip).max(500) })
const media = z.object({ url: z.string().startsWith('https://').refine(value => URL.canParse(value)) })
const chosen = z.object({ id: shotId, project_id: projectId, episode_id: episodeId, chosen_clip: clipId.nullable() })

type Summary = z.infer<typeof summary>
type Clip = z.infer<typeof clip>

/** A version's allocated stretch in its file; null means its timing cannot be established. */
export interface VersionWindow { readonly fromMs: number; readonly toMs: number | null }
/** One gateway clip; restorable means its own saved timing remains usable after the selected clip changes. */
export interface CutShotVersion { readonly id: string; readonly state: Clip['state']; readonly chosen: boolean; readonly restorable: boolean; readonly window: VersionWindow | null }
/** Versions returned for one shot. */
export interface CutShotVersions {
  readonly shotId: string
  readonly chosenId: string | null
  readonly truncated: boolean
  readonly versions: readonly CutShotVersion[]
}

function windowOf(clip: Clip, shot: string, summaries: readonly (Summary | null)[]): VersionWindow | null {
  const index = clip.shots.indexOf(shot)
  if (index < 0) return null
  if (clip.shots.length === 1) return { fromMs: 0, toMs: clip.seconds == null ? null : Math.round(clip.seconds * 1000) }
  const weights = clip.shot_seconds ?? summaries.find(value => value?.id === clip.id)?.shot_seconds
  if (weights === undefined || weights.length !== clip.shots.length || clip.seconds == null) return null
  const total = weights.reduce((sum, value) => sum + value, 0)
  const before = weights.slice(0, index).reduce((sum, value) => sum + value, 0)
  const fromMs = Math.round(before / total * clip.seconds * 1000)
  const toMs = Math.round((before + (weights[index] ?? 0)) / total * clip.seconds * 1000)
  return toMs > fromMs ? { fromMs, toMs } : null
}

/**
 * Read one shot's gateway versions and verify project, episode and shot ownership.
 * @param reader - The signed-in video-project service.
 * @param projectKey - Project bound to the card's folder.
 * @param episodeKey - Episode containing the shot.
 * @param shotKey - Shot whose versions are requested.
 * @param signal - Request cancellation.
 * @returns The bounded gateway list, with unknown source windows left null.
 */
export async function shotVersions(reader: VideoProjectReader, projectKey: string, episodeKey: string, shotKey: string,
  signal?: AbortSignal): Promise<CutShotVersions> {
  if (!projectId.safeParse(projectKey).success || !episodeId.safeParse(episodeKey).success || !shotId.safeParse(shotKey).success
    || reader.clips === undefined) {
    throw new Error('这个项目暂时不能读取镜头版本')
  }
  const parent = project.parse(await reader.project(projectKey, signal))
  const matches = parent.episodes.filter(item => item.id === episodeKey)
  if (parent.id !== projectKey || matches.length !== 1) throw new Error('镜头不属于这个视频项目')
  const data = episode.parse(await reader.episode(episodeKey, signal))
  const selected = data.shots.filter(item => item.id === shotKey), [current] = selected
  if (data.id !== episodeKey || data.number !== matches[0]?.number || selected.length !== 1 || current === undefined) throw new Error('镜头不属于这一集')
  const rows = listing.parse(await reader.clips(shotKey, signal)).clips
  const foreign = rows.some(item => item.project_id !== projectKey || item.episode_id !== episodeKey
    || !item.shots.includes(shotKey) || new Set(item.shots).size !== item.shots.length)
  if (new Set(rows.map(item => item.id)).size !== rows.length || foreign) throw new Error('版本列表与镜头不一致')
  const chosenId = current.chosen?.id ?? null
  return { shotId: shotKey, chosenId, truncated: rows.length === 500, versions: rows.map(item => ({ id: item.id, state: item.state,
    chosen: item.id === chosenId, restorable: item.state === 'done' && windowOf(item, shotKey, []) !== null,
    window: item.state === 'done' ? windowOf(item, shotKey, [current.chosen, current.latest]) : null })) }
}

/**
 * Obtain a finished version's authorized media link without choosing it.
 * @param reader - The signed-in video-project service.
 * @param versions - A freshly read list for the requested shot.
 * @param id - Candidate clip ID.
 * @param signal - Request cancellation.
 * @returns The gateway link and the shot's allocated window.
 */
export async function shotVersionMedia(reader: VideoProjectReader, versions: CutShotVersions, id: string,
  signal?: AbortSignal): Promise<{ url: string; window: VersionWindow }> {
  const version = versions.versions.find(item => item.id === id)
  if (version === undefined || version.state !== 'done' || version.window === null) throw new Error('这版视频还不能预览')
  const link = media.safeParse(await reader.media(id, signal))
  if (!link.success) throw new Error('这版视频暂时不能播放')
  return { url: link.data.url, window: version.window }
}

/**
 * Stream a version without changing the selected clip or storing another copy.
 * @param reader - The signed-in video-project service.
 * @param versions - A freshly read list for the requested shot.
 * @param id - Candidate clip ID.
 * @param request - Browser request, including a single optional byte range.
 * @param fetcher - Media fetch, supplied by the host.
 * @returns A bounded private video response.
 */
export async function streamShotVersion(reader: VideoProjectReader, versions: CutShotVersions, id: string, request: Request,
  fetcher: typeof fetch = fetch): Promise<Response> {
  const range = request.headers.get('range')
  if (range !== null && !/^bytes=(?:[0-9]+-[0-9]*|-[0-9]+)$/u.test(range)) throw new Error('视频范围不对')
  const source = await shotVersionMedia(reader, versions, id, request.signal)
  const response = await fetcher(source.url, { redirect: 'error', signal: request.signal,
    ...(range === null ? {} : { headers: { range } }) })
  if (response.status !== (range === null ? 200 : 206) || response.body === null) {
    await response.body?.cancel()
    throw new Error('这版视频暂时不能播放')
  }
  const length = response.headers.get('content-length')
  const contentRange = response.headers.get('content-range')
  const total = contentRange?.match(/^bytes [0-9]+-[0-9]+\/([0-9]+)$/u)?.[1]
  if ((length !== null && (!/^[0-9]+$/u.test(length) || Number(length) > MAX_CLIP_BYTES))
    || (range !== null && total === undefined) || (total !== undefined && Number(total) > MAX_CLIP_BYTES)) {
    await response.body.cancel()
    throw new Error('这版视频大小或范围不对')
  }
  const input = response.body.getReader()
  let bytes = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await input.read()
        if (next.done) { controller.close(); return }
        bytes += next.value.byteLength
        if (bytes > MAX_CLIP_BYTES) { await input.cancel(); controller.error(new Error('这版视频太大')); return }
        controller.enqueue(next.value)
      } catch (error) { controller.error(error) }
    },
    async cancel(reason: unknown) { await input.cancel(reason) },
  })
  const headers = new Headers({ 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const value = response.headers.get(name)
    if (value !== null) headers.set(name, value)
  }
  return new Response(body, { status: response.status, headers })
}

/** Owns the in-flight choose operation for a card Host. */
export class ShotVersionChooser {
  private readonly pending = new Set<string>()

  /**
   * Choose one already-finished clip for one shot, at most one request at a time per shot.
   * @param reader - The signed-in video-project service.
   * @param projectKey - Project bound to the card's folder.
   * @param episodeKey - Episode containing the shot.
   * @param shotKey - Shot to update.
   * @param clipKey - Its finished candidate.
   * @param expectedClipKey - The selected clip the viewer last read.
   * @param signal - Request cancellation.
   * @returns Whether the selection changed.
   */
  async choose(reader: VideoProjectReader, projectKey: string, episodeKey: string, shotKey: string, clipKey: string,
    expectedClipKey: string, signal?: AbortSignal): Promise<{ changed: boolean; previousId?: string }> {
    const key = JSON.stringify([projectKey, episodeKey, shotKey])
    if (this.pending.has(key)) throw new Error('这个镜头正在采用版本')
    this.pending.add(key)
    try {
      if (reader.choose === undefined || !clipId.safeParse(clipKey).success || !clipId.safeParse(expectedClipKey).success) throw new Error('这个项目暂时不能采用版本')
      const versions = await shotVersions(reader, projectKey, episodeKey, shotKey, signal)
      if (versions.chosenId !== expectedClipKey) throw new Error('镜头版本已变化，请重新查看')
      if (versions.chosenId === clipKey) return { changed: false }
      const previous = versions.versions.find(item => item.id === expectedClipKey && item.state === 'done')
      if (previous === undefined) throw new Error('原版本无法确认，请重新查看')
      if (!previous.restorable) throw new Error('原版本缺少分段时间，无法安全撤销；请更新服务或保留当前版本')
      await shotVersionMedia(reader, versions, expectedClipKey, signal)
      await shotVersionMedia(reader, versions, clipKey, signal)
      const answer = chosen.parse(await reader.choose(shotKey, clipKey, signal))
      if (answer.id !== shotKey || answer.project_id !== projectKey || answer.episode_id !== episodeKey || answer.chosen_clip !== clipKey) {
        throw new Error('采用结果未能核实，请重新查看镜头')
      }
      return { changed: true, previousId: expectedClipKey }
    } finally { this.pending.delete(key) }
  }
}
