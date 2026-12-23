/** Validated project inventory reads shared by production and storyboard recovery. */
import { isDeepStrictEqual } from 'node:util'
import { JubianError, type JubianClient } from '@deepseek-ai/dsh-jubian'
import { readAssetList, readEpisodes, readMaterialList, readStoryboardPage } from '@deepseek-ai/dsh-jubian-api'

type Row = Record<string, unknown>

/** Default project inventory bounds shared by project sharing and free storyboard readback. */
export const defaultProjectInventoryLimits = { pageSize: 100, pageLimit: 20 } as const

function object(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid project inventory response')
  return value as Row
}

function consistentInventoryPage(payload: Row, page: number, pageSize: number, count: number, total: number): boolean {
  const remaining = total - (page - 1) * pageSize
  const more = remaining > pageSize
  return payload.list === undefined && count === Math.min(pageSize, remaining)
    && [payload.pageNum, payload.pageNo].every(value => value === undefined || value === page)
    && (payload.pageSize === undefined || payload.pageSize === pageSize)
    && (payload.totalPages === undefined || payload.totalPages === Math.ceil(total / pageSize))
    && [payload.hasMore, payload.has_more, payload.hasNext, payload.hasNextPage].every(value => value === undefined || value === more)
    && [payload.isLast, payload.isLastPage].every(value => value === undefined || value === !more)
    && [payload.nextPage, payload.next_page].every(value => value === undefined || value === (more ? page + 1 : null))
}

/** Read all inventory pages, rejecting duplicate IDs, incomplete totals and contradictory storyboard continuation flags.
 * @param client - Authenticated transport.
 * @param scriptId - Bound remote project.
 * @param kind - Provider inventory being read.
 * @param pageSize - Configured page size.
 * @param pageLimit - Maximum pages to acquire.
 * @param signal - Optional cancellation checked before every page.
 * @param strictPages - Whether incomplete or inconsistent provider pagination must be rejected.
 * @returns Original validated inventory rows.
 */
export async function productionRows(client: JubianClient, scriptId: number, kind: 'asset' | 'material' | 'storyboard' | 'episode',
  pageSize: number, pageLimit: number, signal?: AbortSignal, strictPages = kind === 'storyboard'): Promise<Row[]> {
  const result: Row[] = [], seen = new Set<number>()
  let total: number | null = null
  for (let page = 1; page <= pageLimit; page++) {
    signal?.throwIfAborted()
    const { data } = await client.request({ method: 'GET',
      path: `/aigc/${kind}/list?scriptId=${scriptId}&pageNum=${page}&pageSize=${pageSize}`, ...(signal === undefined ? {} : { signal }) })
    const payload = object(data)
    const parsed = kind === 'asset' ? readAssetList(data) : kind === 'material' ? readMaterialList(data)
      : kind === 'episode' ? readEpisodes(data) : readStoryboardPage(data, scriptId)
    if (!Array.isArray(payload.rows) || typeof payload.total !== 'number' || !Number.isSafeInteger(payload.total)
      || payload.total < 0 || typeof parsed.total !== 'number' || total !== null && total !== parsed.total
      || strictPages && !consistentInventoryPage(payload, page, pageSize, payload.rows.length, parsed.total)) {
      throw new Error('Project inventory pagination is incomplete or changed; read the inventory again')
    }
    if (payload.rows.length > pageSize) throw new Error('Provider inventory page exceeds the configured acquisition bound')
    total = parsed.total
    for (const value of payload.rows) {
      const row = object(value), id = Number(row.id)
      if (!Number.isSafeInteger(id) || id < 1 || seen.has(id)) throw new Error('Duplicate or invalid project inventory identity')
      if (row.scriptId !== undefined && Number(row.scriptId) !== scriptId) throw new Error('Project inventory contains a foreign asset')
      seen.add(id); result.push(row)
    }
    if (result.length === total) return result
    if (!payload.rows.length || result.length > total) break
  }
  throw new Error('Project inventory exceeds the configured page limit or is incomplete; no complete-inventory claim is available')
}

/**
 * Read the storyboard summaries for the requested episodes from the verified project inventory.
 * @param client - Read-only provider client.
 * @param scriptId - Bound provider project identifier.
 * @param ids - Provider episode identifiers to include.
 * @param limits - Upper limits for page size and page count.
 * @param cancellation - Optional caller cancellation combined with the read deadline.
 * @returns Per-episode rows and the completeness result with no paid requests.
 */
export async function readEpisodeStoryboards(client: JubianClient, scriptId: number, ids: number[],
  limits: { pageSize: number; pageLimit: number } = defaultProjectInventoryLimits, cancellation?: AbortSignal): Promise<{
  script_id: number
  complete: boolean
  episodes: {
    episode_id: number
    total: number
    storyboards: { storyboard_id: number; script_id: number; episode_id: number | null; name: string | null }[]
  }[]
  paid_requests: number
}> {
  const pageSize = Math.min(limits.pageSize, defaultProjectInventoryLimits.pageSize)
  const pageLimit = Math.min(limits.pageLimit, defaultProjectInventoryLimits.pageLimit)
  const deadline = AbortSignal.timeout(30_000)
  const signal = cancellation ? AbortSignal.any([cancellation, deadline]) : deadline
  const unstable = () => new JubianError('CONTRACT_CHANGED', '分集分镜清单未核全或已变化；保留待核，不把缺项当成无卡。')
  const selectedIds = new Set(ids)
  const scan = async () => {
    const catalog = await productionRows(client, scriptId, 'episode', pageSize, pageLimit, signal, true)
    const episodes = readEpisodes({ rows: catalog }).rows
      .map(({ episode_id, episode_count }) => ({ episode_id, episode_count })).sort((left, right) => left.episode_id - right.episode_id)
    const episodeIds = new Set(episodes.map(row => row.episode_id))
    if (ids.some(id => !episodeIds.has(id))) throw new JubianError('INVALID_ARGUMENT', '请使用当前项目目录中真实的分集 ID，不是显示集号。')
    if (episodes.some(row => selectedIds.has(row.episode_id)
      && (!row.episode_count || episodes.filter(candidate => candidate.episode_count === row.episode_count).length !== 1))) throw unstable()
    const raw = await productionRows(client, scriptId, 'storyboard', pageSize, pageLimit, signal)
    if (raw.some(row => !Object.hasOwn(row, 'episodeId'))) throw unstable()
    const cards = readStoryboardPage({ rows: raw }, scriptId).rows
    if (cards.some(row => row.episode_id !== null && !episodeIds.has(row.episode_id))) throw unstable()
    return { episodes, cards: cards.sort((left, right) => left.storyboard_id - right.storyboard_id) }
  }
  try {
    const first = await scan()
    const second = await scan()
    signal.throwIfAborted()
    if (!isDeepStrictEqual(first, second)) throw unstable()
    const episodes = ids.map((episode_id) => {
      const storyboards = second.cards.filter(row => row.episode_id === episode_id)
      return { episode_id, total: storyboards.length, storyboards }
    })
    const result = { script_id: scriptId, complete: true, episodes, paid_requests: 0 }
    if (episodes.some(row => row.total > 100) || Buffer.byteLength(JSON.stringify(result)) > 64 * 1024) throw unstable()
    return result
  } catch (error) {
    cancellation?.throwIfAborted()
    if (deadline.aborted) throw new JubianError('NETWORK_ERROR', '分集分镜清单读取超时；仍待核对。')
    throw error instanceof JubianError ? error : unstable()
  }
}
