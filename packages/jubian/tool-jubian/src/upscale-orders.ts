/** Reconcile the project's cloud conversion orders with the exact source result before paying. */
import { JubianError, type JubianClient, type UpscaleCharge } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, readEpisodes, readSubtaskPage, readTaskList, readTaskPage, responseRecords, SUCCESS_STATUSES,
  type VideoSubtask, type VideoTask } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { defaultProjectInventoryLimits, productionRows } from './project-inventory.ts'

const totalSchema = z.object({ total: z.number().int().nonnegative() })
type ResultIdentity = { firstResultId: number; parentResultId: number; episodeId?: number; episodeCount?: number }
type UpscaleReuse = 'needs_verification' | 'terminal_failed' | 'spec_mismatch' | 'reusable' | 'pending'
type ExistingUpscaleOrder = UpscaleCharge & {
  provider_status: VideoTask['status']
  reuse_state: UpscaleReuse
  outputs: (Pick<VideoSubtask, 'subtask_id' | 'status' | 'model_id' | 'resolution'> & {
    platform_id: string | null
    has_video: boolean
  })[]
}

function incomplete(): never {
  throw new JubianError('CONTRACT_CHANGED', '无法完整核对剧变高清原单、来源或收费归属。请按原任务继续查询，本次未发出高清申请。')
}

function pageTotal(raw: unknown) {
  const parsed = totalSchema.safeParse(raw)
  return parsed.success ? parsed.data.total : incomplete()
}

async function projectOrders(client: JubianClient, scriptId: number, signal?: AbortSignal) {
  const orders = new Map<number, VideoTask>()
  const options = signal === undefined ? {} : { signal }
  let expected: number | undefined
  for (let page = 1; ; page++) {
    const raw = (await client.request({ method: 'GET', ...options,
      path: `/admin/aigc/video/task/list?scriptId=${scriptId}&taskType=20&pageNum=${page}&pageSize=100` })).data
    const total = pageTotal(raw)
    const { rows } = readTaskList(raw)
    if (expected !== undefined && expected !== total) incomplete()
    expected = total
    for (const row of rows) {
      if (row.script_id !== scriptId || row.task_type !== 20 || row.parent_result_id === null || orders.has(row.task_id)) incomplete()
      orders.set(row.task_id, row)
    }
    if (orders.size === total) return [...orders.values()]
    if (orders.size > total || !rows.length) incomplete()
  }
}

/** Resolve a missing task episode ID only from one complete inventory per operation.
 * @param client - Project transport.
 * @param scriptId - Project verified on the source task.
 * @param signal - Cancellation for inventory pages.
 * @returns Lookup by provider episode number, rejecting absent or ambiguous records.
 */
export function sourceEpisodeLookup(client: JubianClient, scriptId: number, signal?: AbortSignal): (episode: number) => Promise<number> {
  const { pageSize, pageLimit } = defaultProjectInventoryLimits
  let inventory: Promise<ReturnType<typeof readEpisodes>['rows']> | undefined
  return async (episode: number) => {
    inventory ??= productionRows(client, scriptId, 'episode', pageSize, pageLimit, signal)
      .then(rows => readEpisodes({ rows }).rows)
    const matches = (await inventory).filter(row => row.episode_count === episode)
    const [match] = matches
    if (!match || matches.length !== 1) {
      throw new JubianError('CONTRACT_CHANGED', '项目分集列表无法唯一匹配原视频集数，未提交处理。请核对项目分集。')
    }
    return match.episode_id
  }
}

async function boundOrders(client: JubianClient, scriptId: number, sourceTaskId: number, orders: VideoTask[],
  lookup: ReturnType<typeof sourceEpisodeLookup>, signal?: AbortSignal,
  selected?: ResultIdentity) {
  const options = signal === undefined ? {} : { signal }
  const source = readTaskPage((await client.request({ method: 'GET', ...options, path: `/admin/aigc/video/task/${sourceTaskId}` })).data)
  if (source.task_id !== sourceTaskId || source.script_id !== scriptId || source.task_type !== 1) incomplete()
  if (source.episode_count !== null && selected?.episodeCount !== undefined && source.episode_count !== selected.episodeCount) incomplete()
  let episodeId = source.episode_id
  if (episodeId === null) {
    if (!source.episode_count) incomplete()
    episodeId = selected?.episodeId ?? await lookup(source.episode_count)
  }
  if (selected?.episodeId !== undefined && selected.episodeId !== episodeId) incomplete()
  const raw = (await client.request({ method: 'POST', path: '/admin/aigc/video/task/sub/list?orderByColumn=createTime&orderBy=desc',
    body: { aigcVideoTaskId: sourceTaskId }, ...options })).data
  const { rows } = readSubtaskPage(raw)
  if (pageTotal(raw) !== rows.length
    || !rows.length || rows.some(row => row.parent_task_id !== sourceTaskId || row.first_result_id === null)) incomplete()
  const ids = new Set(rows.flatMap(row => [row.first_result_id, row.parent_result_id]))
  const matches = orders.filter(order => ids.has(order.parent_result_id))
  if (matches.some(order => order.episode_id !== episodeId)
    || rows.some(row => (row.last_task_type === 20 || (row.hd_count ?? 0) > 0)
      && !matches.some(order => order.parent_result_id === row.first_result_id
        || order.parent_result_id === row.parent_result_id))) incomplete()
  if (!selected) return matches
  if (!rows.some(row => row.first_result_id === selected.firstResultId
    && (row.parent_result_id ?? row.first_result_id) === selected.parentResultId)) incomplete()
  return matches.filter(order => order.parent_result_id === selected.firstResultId || order.parent_result_id === selected.parentResultId)
}

async function readConversionOrders(client: JubianClient, scriptId: number, sourceTaskIds: readonly number[], signal?: AbortSignal,
  selected?: ResultIdentity) {
  const orders = await projectOrders(client, scriptId, signal)
  const lookup = sourceEpisodeLookup(client, scriptId, signal)
  const charges: { detail: VideoTask; charge: UpscaleCharge }[] = []
  const seen = new Set<number>()
  for (const source of sourceTaskIds) {
    for (const order of await boundOrders(client, scriptId, source, orders, lookup, signal, selected)) {
      if (seen.has(order.task_id)) incomplete()
      seen.add(order.task_id)
      const detail = readTaskPage((await client.request({ method: 'GET', path: `/admin/aigc/video/task/${order.task_id}`,
        ...(signal === undefined ? {} : { signal }) })).data)
      if (detail.task_id !== order.task_id || detail.script_id !== scriptId || detail.task_type !== 20
        || detail.episode_id !== order.episode_id || detail.parent_result_id !== order.parent_result_id) incomplete()
      const terminal = [...SUCCESS_STATUSES, ...FAILED_STATUSES].some(status => status === detail.status)
      charges.push({ detail, charge: { source_task_id: source, order_id: String(detail.task_id),
        actual_cny: terminal ? detail.real_cost : null,
        ...(!terminal && Number(detail.estimated_cost) > 0 ? { reserved_cny: String(detail.estimated_cost) } : {}) } })
    }
  }
  return charges
}

/** Return provider-reported spend and pending reservations (including manual orders).
 * @param client - Authenticated project client.
 * @param scriptId - Exact project authorized for this scope.
 * @param sourceTaskIds - Original generation tasks covered by the budget.
 * @param signal - Cancellation of free reads.
 * @param selected - Optional source result for a single conversion.
 * @returns One verified observation per provider charge.
 */
export async function readUpscaleCharges(client: JubianClient, scriptId: number, sourceTaskIds: readonly number[], signal?: AbortSignal,
  selected?: ResultIdentity): Promise<UpscaleCharge[]> {
  return (await readConversionOrders(client, scriptId, sourceTaskIds, signal, selected)).map(row => row.charge)
}

/** Inspect the original order's actual result and requested selectors before presenting it for reuse.
 * @param client - Authenticated project client.
 * @param scriptId - Verified project ID.
 * @param taskId - Original source task.
 * @param selected - Exact source result being submitted.
 * @param target - Requested conversion specifications.
 * @param signal - Cancellation of free status reads.
 * @returns Original order IDs, individual result specifications and reuse status. No submission.
 */
export async function existingUpscaleOrders(client: JubianClient, scriptId: number, taskId: number,
  selected: ResultIdentity, target: { modelId: string; platformId: string | undefined; resolution: string }, signal?: AbortSignal):
Promise<ExistingUpscaleOrder[]> {
  const orders = await readConversionOrders(client, scriptId, [taskId], signal, selected)
  return await Promise.all(orders.map(async ({ detail, charge }) => {
    const raw = (await client.request({ method: 'POST', path: '/admin/aigc/video/task/sub/list?orderByColumn=createTime&orderBy=desc',
      body: { aigcVideoTaskId: detail.task_id }, ...(signal === undefined ? {} : { signal }) })).data
    const { rows } = readSubtaskPage(raw)
    if (pageTotal(raw) !== rows.length || rows.some(row => row.parent_task_id !== detail.task_id)) incomplete()
    const platforms = responseRecords(raw).map(record => record.platformId)
    const outputs = rows.map((row, i) => {
      const platform = platforms[i]
      return { subtask_id: row.subtask_id, status: row.status, model_id: row.model_id, resolution: row.resolution,
        platform_id: typeof platform === 'string' ? platform : null, has_video: row.video_url !== null }
    })
    const [result] = outputs
    const failed = (status: string | null) => FAILED_STATUSES.some(value => value === status)
    const succeeded = (status: string | null) => SUCCESS_STATUSES.some(value => value === status)
    let reuse: UpscaleReuse = 'needs_verification'
    if (failed(detail.status) || outputs.some(row => failed(row.status))) reuse = 'terminal_failed'
    else if (result && outputs.length === 1) {
      const mismatch = (expected: string | undefined, actual: string | null) => Boolean(expected && actual && expected !== actual)
      if (mismatch(target.modelId, result.model_id) || mismatch(target.platformId, result.platform_id)
        || mismatch(target.resolution, result.resolution)) reuse = 'spec_mismatch'
      else if (succeeded(detail.status) && succeeded(result.status) && result.has_video
        && result.model_id === target.modelId && result.resolution === target.resolution
        && (target.platformId === undefined || result.platform_id === target.platformId)) reuse = 'reusable'
    }
    if (reuse === 'needs_verification' && ['submit', 'submitted', 'pending', 'queued', 'running', 'processing'].some(s => s === detail.status)) {
      reuse = 'pending'
    }
    return { ...charge, provider_status: detail.status, reuse_state: reuse, outputs }
  }))
}
