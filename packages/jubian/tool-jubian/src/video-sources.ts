/** Read-only, card-bound video history for extraction and reuse across generation settings. */
import { createHash } from 'node:crypto'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianRequest, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, SUCCESS_STATUSES, readSubtaskPage, taskIdOf, taskStatusOf } from '@deepseek-ai/dsh-jubian-api'

type Row = Record<string, unknown>

/** Deployment limits for source discovery; reaching a limit leaves coverage incomplete. */
export interface VideoSourceOptions {
  pageSize: number
  pageLimit: number
  taskLimit: number
  resultLimit: number
  /** Maximum UTF-16 code units in the complete JSON result; whole rows are omitted when necessary. */
  maxResultChars: number
}

/** One successfully generated, independently verified source; speaker identity remains unverified. */
export interface VideoSource {
  task_id: number
  subtask_id: number
  first_result_id: number | null
  video_url: string
  base_video_url: string | null
  model_id: string | null
  resolution: string | null
  status: string
}

/** Native history evidence for the original generation of one exact card result. */
export interface HistoricalVideoSourceIdentity {
  readonly scriptId: number
  readonly episodeId: number
  readonly storyboardId: number
  readonly taskId: number
  readonly subtaskId: number
  readonly firstResultId: number
}

/** Original URL fingerprint; a later processed video URL never substitutes for it. */
export interface HistoricalVideoSourceEvidence extends HistoricalVideoSourceIdentity {
  readonly originalUrlSha256: string
}

interface RetainedVideoSourceEvidence extends HistoricalVideoSourceEvidence {
  readonly episodeCount: number
  readonly parentResultId: number
  readonly durationSeconds: number
}

type RetainedVideoSourceSink = {
  selected: HistoricalVideoSourceIdentity
  record: (source: RetainedVideoSourceEvidence | undefined) => void
}

/** Advisory source evidence, never authorization to submit or repeat a generation. */
export interface VideoSourceResult {
  script_id: number
  storyboard_id: number
  queried_at: string
  status: 'available' | 'pending' | 'none_found' | 'unknown'
  complete: boolean
  coverage: { history: 'card' | 'project' | 'task'; pages_read: number; tasks_found: number; tasks_checked: number; results_found: number }
  sources: VideoSource[]
  tasks: { task_id: number; status: string }[]
  issues: string[]
  next: string
}

/**
 * Resolve bounds for advisory video-history reads.
 * @param config - Optional deployment-owned page, hydration and result bounds.
 * @returns Explicit limits shared by source reads and prepare advice.
 */
export function resolveVideoSourceOptions(config: {
  videoSourcePageSize?: number
  videoSourcePageLimit?: number
  videoSourceTaskLimit?: number
  videoSourceResultLimit?: number
  videoSourceMaxResultChars?: number
} = {}): VideoSourceOptions {
  const result = { pageSize: config.videoSourcePageSize ?? 100, pageLimit: config.videoSourcePageLimit ?? 20,
    taskLimit: config.videoSourceTaskLimit ?? 50, resultLimit: config.videoSourceResultLimit ?? 20 }
  for (const [key, value] of Object.entries(result)) {
    if (!Number.isSafeInteger(value) || value < 1 || value > 100) {
      throw new JubianError('INVALID_ARGUMENT', `videoSource ${key} must be an integer within its supported range`)
    }
  }
  const maxResultChars = config.videoSourceMaxResultChars ?? 12000
  if (!Number.isSafeInteger(maxResultChars) || maxResultChars < 2048 || maxResultChars > 1000000) {
    throw new JubianError('INVALID_ARGUMENT', 'videoSourceMaxResultChars must be an integer within 2048..1000000')
  }
  return { ...result, maxResultChars }
}

function record(value: unknown): Row {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new JubianError('CONTRACT_CHANGED')
  return value as Row
}
function identity(value: unknown): number | null {
  const candidate = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value
  return typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : null
}
function owned(row: Row, scriptId: number): boolean {
  return identity(row.scriptId) === scriptId
}

function succeeded(status: unknown): boolean {
  return typeof status === 'string' && (SUCCESS_STATUSES as readonly string[]).includes(status.trim().toLowerCase())
}

function originalUrlDigest(child: Row, resultId: number, base: string | null, selected: string): string | undefined {
  if (base === null || !Array.isArray(child.resultList) || child.resultList.length !== 1) return undefined
  // readSubtaskPage has already validated this row and selected the current URL in provider order.
  const result = record(child.resultList[0])
  if (identity(result.firstResultId) !== resultId || (child.firstResultId != null && identity(child.firstResultId) !== resultId)
    || result.taskType !== 1 || !succeeded(result.resultStatus)) return undefined
  if (base === selected) {
    if (result.hdCount != null && result.hdCount !== 0) return undefined
    const hasLastUrl = result.lastTosVideoUrl != null && result.lastTosVideoUrl !== ''
    if (result.lastTaskType === 1) {
      if (result.lastResultId != null && identity(result.lastResultId) !== resultId) return undefined
      if (hasLastUrl ? result.lastTosVideoUrl !== base || !succeeded(result.lastResultStatus)
        : result.lastResultStatus != null) return undefined
    } else if (result.lastTaskType != null || hasLastUrl || result.lastResultId != null || result.lastResultStatus != null) {
      return undefined
    }
  } else {
    const lastId = identity(result.lastResultId)
    if ((result.lastTaskType !== 10 && result.lastTaskType !== 20) || !succeeded(result.lastResultStatus)
      || result.lastTosVideoUrl !== selected || (result.lastResultId != null && (lastId === null || lastId === resultId))) return undefined
  }
  const originalFields = [result.tosVideoUrl, result.originalVideoUrl].filter(value => value != null && value !== '')
  if (originalFields.length === 0 || originalFields.some(value => value !== base) || base.includes('\\')) return undefined
  try {
    const url = new URL(base)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.hash) return createHash('sha256').update(base).digest('hex')
  } catch {
    // Invalid URLs do not establish an original source.
  }
  return undefined
}

function list(response: JubianResponse, allowUnpaged: boolean): { rows: Row[]; total: number | null; unpaged: boolean } {
  if (Array.isArray(response.data)) return { rows: response.data.map(record),
    total: allowUnpaged ? response.data.length : null, unpaged: allowUnpaged }
  const data = record(response.data)
  if (response.envelope_layout === 'array-single' && !Object.hasOwn(data, 'rows') && !Object.hasOwn(data, 'list')) {
    return { rows: [data], total: allowUnpaged ? 1 : null, unpaged: allowUnpaged }
  }
  const rows = data.rows ?? data.list
  if (!Array.isArray(rows)) throw new JubianError('CONTRACT_CHANGED')
  const total = typeof data.total === 'number' && Number.isSafeInteger(data.total) && data.total >= 0 ? data.total : null
  return { rows: rows.map(record), total, unpaged: false }
}

/**
 * Find verified existing videos on an exact project/card, independent of today's model choice.
 * Every network operation is a read, including the child-list POST. Partial reads retain verified
 * sources and report unknown coverage; a read failure never requires new generation.
 * @param client - Authenticated read transport.
 * @param args - Exact project and original card identities; an internal task ID limits the read to that task.
 * @param options - Explicit bounds for pagination, task hydration and output.
 * @param signal - Foreground cancellation, propagated without converting it into a finding.
 * @param recordEvidence - Optional native metadata sink for original results from a complete read.
 * @param preparedCard - Live card from this preparation only; historical evidence always requires its own read.
 * @returns Bounded source evidence and coverage; successful media still needs speaker/content inspection.
 */
export async function readVideoSources(client: JubianClient,
  args: { script_id: number; storyboard_id: number; task_id?: number; page_num?: number },
  options: VideoSourceOptions, signal?: AbortSignal,
  recordEvidence?: ((rows: readonly HistoricalVideoSourceEvidence[]) => void) | RetainedVideoSourceSink,
  preparedCard?: Row): Promise<VideoSourceResult> {
  const recordOriginals = typeof recordEvidence === 'function' ? recordEvidence : undefined
  const retainedSource = typeof recordEvidence === 'object' ? recordEvidence : undefined
  const selected = retainedSource?.selected
  const exactTask = args.task_id
  if (selected && (selected.scriptId !== args.script_id || selected.storyboardId !== args.storyboard_id
    || selected.taskId !== exactTask || identity(selected.episodeId) === null || identity(selected.subtaskId) === null
    || identity(selected.firstResultId) === null)) {
    throw new JubianError('INVALID_ARGUMENT', '原片版本与本次指定的项目、分镜或任务不一致。')
  }
  if (identity(args.script_id) === null || identity(args.storyboard_id) === null) {
    throw new JubianError('INVALID_ARGUMENT', 'script_id and storyboard_id must be positive integers')
  }
  if (exactTask !== undefined && identity(exactTask) === null) {
    throw new JubianError('INVALID_ARGUMENT', 'task_id must be a positive integer')
  }
  const taskPage = exactTask === undefined ? args.page_num ?? 1 : 1
  if (!Number.isSafeInteger(taskPage) || taskPage < 1) throw new JubianError('INVALID_ARGUMENT', 'page_num must be a positive integer')
  const offset = (taskPage - 1) * options.taskLimit
  const result: VideoSourceResult = { script_id: args.script_id, storyboard_id: args.storyboard_id,
    queried_at: new Date().toISOString(), status: 'unknown', complete: true,
    coverage: { history: exactTask === undefined ? 'card' : 'task', pages_read: 0, tasks_found: 0, tasks_checked: 0, results_found: 0 },
    sources: [], tasks: [], issues: [], next: '' }
  const originals: HistoricalVideoSourceEvidence[] = []
  let retained: RetainedVideoSourceEvidence | undefined
  const resultPairs = new Set<string>()
  const ambiguousPairs = new Set<string>()
  let pendingChild = false
  const issue = (code: string) => { result.complete = false; if (!result.issues.includes(code)) result.issues.push(code) }
  const read = async (request: JubianRequest): Promise<JubianResponse | null> => {
    signal?.throwIfAborted()
    try { return await client.request({ ...request, ...(signal === undefined ? {} : { signal }) }) }
    catch (error) {
      signal?.throwIfAborted()
      if (error instanceof Error && error.name === 'AbortError') throw error
      issue(error instanceof JubianError ? error.code : 'READ_FAILED')
      return null
    }
  }
  const page = (response: JubianResponse, allowUnpaged = false): ReturnType<typeof list> | null => {
    try { return list(response, allowUnpaged) }
    catch (_error) { issue('UNREADABLE_HISTORY'); return null }
  }
  const describe = (): void => {
    const waiting = pendingChild || result.tasks.some(task => task.status !== '' && !(FAILED_STATUSES as readonly string[]).includes(task.status)
      && !(SUCCESS_STATUSES as readonly string[]).includes(task.status))
    result.status = result.sources.length ? 'available' : !result.complete ? 'unknown' : waiting ? 'pending' : 'none_found'
    result.next = result.sources.length
      ? '已有成功视频可供提取：用 sources 中的原 task_id、subtask_id 和 video_url 下载并核对实际说话人；旧模型或分辨率不同不妨碍作为取样来源。'
      : result.status === 'pending' ? '已有任务尚未完成，继续查询原 task_id；提取声线不等于授权重新生成。'
        : result.status === 'none_found' ? (exactTask === undefined
          ? '本次完整查询未找到此原卡的成功视频；这不是新生成授权，可继续查其他已知来源或报告缺少来源。'
          : '本次指定任务未找到成功视频；这不是新生成授权，可继续查其他已知来源或报告缺少来源。')
          : '来源查询尚未完整核实，不能认定此卡从未生成；保留已有证据，继续只读核对，不因查询缺口重新生成。'
    if (!result.complete && result.sources.length) result.next += ' 查询覆盖不完整，其他历史结果仍未知。'
    if (result.issues.includes('TASK_LIMIT')) {
      if (waiting) result.next += ' 本卡仍有未完成任务，只读回查原任务，不重新提交。'
      result.next += !result.issues.includes('TASK_SCAN_INCOMPLETE') && offset + result.coverage.tasks_checked < result.coverage.tasks_found
        ? ` 用 jubian_video sources 保持原 script_id、storyboard_id，只读续查 page_num=${taskPage + 1}；清单变化或候选重复时停止翻页。`
        : ' 本次不再翻页，不代表整卡历史完整。仍缺归属时保留未知，不重复查询同页或重新生成。'
    }
    if (exactTask !== undefined) result.next = '本次只核对指定任务，未扫描整卡历史。' + result.next
  }
  const finish = (): VideoSourceResult => {
    if (exactTask !== undefined) signal?.throwIfAborted()
    describe()
    while (JSON.stringify(result).length > options.maxResultChars && (result.sources.length || result.tasks.length)) {
      issue('OUTPUT_LIMIT')
      if (result.sources.length) result.sources.pop()
      else result.tasks.pop()
      describe()
    }
    const episode = originals[0]?.episodeId
    const complete = result.complete && originals.every(original => original.episodeId === episode)
    recordOriginals?.(complete ? originals : [])
    if (retainedSource) {
      signal?.throwIfAborted()
      const confirmed = complete && retained && !ambiguousPairs.has(`${retained.firstResultId}/${retained.parentResultId}`)
      retainedSource.record(confirmed ? retained : undefined)
    }
    return result
  }
  const cardResponse = preparedCard && !recordEvidence
    ? { data: preparedCard }
    : await read({ method: 'GET', path: `/aigc/storyboard/${args.storyboard_id}` })
  if (cardResponse === null) return finish()
  let card: Row
  try { card = record(cardResponse.data) }
  catch (_error) { issue('UNREADABLE_CARD'); return finish() }
  if (identity(card.id ?? card.storyboardId) !== args.storyboard_id || !owned(card, args.script_id)) {
    issue('CARD_IDENTITY_MISMATCH'); return finish()
  }
  const historyResponse = exactTask === undefined
    ? await read({ method: 'GET', path: `/aigc/storyboard/byStoryboard/${args.storyboard_id}` }) : null
  const linked = historyResponse === null ? null : page(historyResponse, true)
  let candidates: Row[] = exactTask === undefined ? linked?.rows ?? [] : [{ id: exactTask }]
  const linkedComplete = exactTask !== undefined || (linked !== null && linked.total !== null && linked.rows.length === linked.total)
  const ownerHints = new Map<number, number | null>()
  if (!linkedComplete) {
    result.coverage.history = 'project'
    const linkedCandidates = candidates
    candidates = []
    const seen = new Map<number, Row>()
    let total: number | null = null, complete = false
    for (let num = 1; num <= options.pageLimit; num++) {
      const response = await read({ method: 'GET', path: `/admin/aigc/video/task/list?scriptId=${args.script_id}`
        + `&pageNum=${num}&pageSize=${options.pageSize}&orderByColumn=createTime&orderBy=desc` })
      if (response === null) break
      result.coverage.pages_read++
      const data = page(response)
      if (data === null || data.total === null || (total !== null && total !== data.total)) { issue('UNSTABLE_TASK_TOTAL'); break }
      total = data.total
      let repeated = false
      for (const task of data.rows) {
        const id = identity(taskIdOf(task))
        if (id === null || seen.has(id) || !owned(task, args.script_id)) { issue('TASK_IDENTITY_MISMATCH'); repeated = true; continue }
        seen.set(id, task)
        candidates.push(task)
      }
      if (repeated) break
      if (candidates.length === total) { complete = true; break }
      if (candidates.length > total || data.rows.length === 0) { issue('INCOMPLETE_TASK_PAGE'); break }
    }
    if (!complete) issue('TASK_SCAN_INCOMPLETE')
    else if (result.issues.every(code => ['UNREADABLE_HISTORY', 'CONTRACT_CHANGED'].includes(code))) {
      result.issues = []; result.complete = true
    }
    for (const candidate of linkedCandidates) {
      const id = identity(taskIdOf(candidate))
      if (id === null) { issue('TASK_IDENTITY_MISMATCH'); continue }
      if (!seen.has(id)) {
        if (complete) issue('HISTORY_TASK_MISMATCH')
        seen.set(id, candidate); candidates.push(candidate)
      } else {
        const projectOwner = identity(seen.get(id)?.storyboardId)
        const linkedOwner = identity(candidate.storyboardId)
        if ((projectOwner !== null && projectOwner !== args.storyboard_id)
          || (linkedOwner !== null && linkedOwner !== args.storyboard_id)
          || (candidate.scriptId !== undefined && identity(candidate.scriptId) !== args.script_id)) {
          issue('HISTORY_TASK_MISMATCH')
          // A disputed listing cannot supply card ownership or a fallback task status.
          ownerHints.set(id, null)
        } else if (linkedOwner === args.storyboard_id && !ownerHints.has(id)) {
          ownerHints.set(id, linkedOwner)
        }
      }
    }
  }
  const ids = new Set<number>()
  const eligible: { candidate: Row; taskId: number; listedOwner: number | null }[] = []
  for (const candidate of candidates) {
    const taskId = identity(taskIdOf(candidate))
    if (taskId === null || ids.has(taskId)) { issue('TASK_IDENTITY_MISMATCH'); continue }
    ids.add(taskId)
    if (candidate.scriptId !== undefined && identity(candidate.scriptId) !== args.script_id) { issue('TASK_IDENTITY_MISMATCH'); continue }
    const ownerHint = ownerHints.get(taskId)
    const listedOwner = ownerHint === undefined ? identity(candidate.storyboardId) : ownerHint
    if (listedOwner !== null && listedOwner !== args.storyboard_id) {
      if (result.coverage.history !== 'project') issue('LINKED_CARD_MISMATCH')
      continue
    }
    eligible.push({ candidate, taskId, listedOwner })
  }
  result.coverage.tasks_found = eligible.length
  if (result.coverage.history === 'project' && eligible.length > options.taskLimit) {
    eligible.sort((left, right) => Number(left.listedOwner === null) - Number(right.listedOwner === null))
  }
  if (offset) issue('TASK_LIMIT')
  for (const { candidate, taskId, listedOwner } of eligible.slice(offset)) {
    if (result.coverage.tasks_checked >= options.taskLimit) { issue('TASK_LIMIT'); break }
    result.coverage.tasks_checked++
    const detailResponse = await read({ method: 'GET', path: `/admin/aigc/video/task/${taskId}` })
    if (detailResponse === null) continue
    let detail: Row
    try { detail = record(detailResponse.data) }
    catch (_error) { issue('UNREADABLE_TASK'); continue }
    const owner = identity(detail.storyboardId)
    if (identity(taskIdOf(detail)) !== taskId || !owned(detail, args.script_id)
      || (listedOwner !== null && owner !== null && listedOwner !== owner)) { issue('TASK_IDENTITY_MISMATCH'); continue }
    if (owner !== null && owner !== args.storyboard_id) {
      if (result.coverage.history !== 'project') issue('LINKED_CARD_MISMATCH')
      continue
    }
    const parentHasCard = owner === args.storyboard_id || listedOwner === args.storyboard_id
    let parentMatched = parentHasCard
    const parentStatus = taskStatusOf(detail, ownerHints.get(taskId) === null ? {} : candidate)
    const episodeId = identity(detail.episodeId)
    const episodeCount = identity(detail.episodeCount)
    const originalGeneration = detail.taskType === 1 && succeeded(taskStatusOf(detail, {}))
    if (!parentStatus) issue('TASK_STATUS_UNKNOWN')
    const seenChildren = new Set<number>()
    let total: number | null = null, complete = false
    for (let num = 1; num <= options.pageLimit; num++) {
      const response = await read({ method: 'POST', path: `/admin/aigc/video/task/sub/list?pageNum=${num}`
        + `&pageSize=${options.pageSize}&orderByColumn=createTime&orderBy=desc`, body: { aigcVideoTaskId: taskId } })
      if (response === null) break
      result.coverage.pages_read++
      const data = page(response)
      if (data === null || data.total === null || (total !== null && total !== data.total)) { issue('UNSTABLE_CHILD_TOTAL'); break }
      total = data.total
      const before = seenChildren.size
      for (const child of data.rows) {
        const id = identity(child.id ?? child.subTaskId)
        if (id === null || seenChildren.has(id) || identity(child.aigcVideoTaskId) !== taskId
          || !owned(child, args.script_id)) { issue('CHILD_IDENTITY_MISMATCH'); continue }
        seenChildren.add(id)
        const childOwner = identity(child.storyboardId)
        const otherCard = childOwner !== null && childOwner !== args.storyboard_id
        if (otherCard && parentHasCard) issue('CHILD_CARD_MISMATCH')
        if (otherCard && !selected) continue
        if (childOwner === null && !parentHasCard) { issue('CHILD_CARD_UNKNOWN'); continue }
        if (!otherCard) parentMatched = true
        let parsed: ReturnType<typeof readSubtaskPage>['rows'][number]
        // The page reader maps each supplied row or throws; this input has exactly one row.
        try { parsed = readSubtaskPage({ total: 1, rows: [child] }).rows[0] as ReturnType<typeof readSubtaskPage>['rows'][number] }
        catch (_error) { issue('UNREADABLE_CHILD'); continue }
        const parentResultId = parsed.parent_result_id
        if (selected && parsed.first_result_id !== null) {
          const pair = `${parsed.first_result_id}/${parentResultId ?? parsed.first_result_id}`
          if (resultPairs.has(pair)) ambiguousPairs.add(pair)
          resultPairs.add(pair)
        }
        if (otherCard) continue
        const status = parsed.status?.trim().toLowerCase() ?? ''
        if (!status) issue('CHILD_STATUS_UNKNOWN')
        else if (!(SUCCESS_STATUSES as readonly string[]).includes(status)
          && !(FAILED_STATUSES as readonly string[]).includes(status)) pendingChild = true
        if (!(SUCCESS_STATUSES as readonly string[]).includes(status)) continue
        if (parsed.video_url === null) { issue('SUCCESS_WITHOUT_MEDIA'); continue }
        let media: URL
        try { media = new URL(parsed.video_url) }
        catch (_error) { issue('UNREADABLE_MEDIA_URL'); continue }
        if (media.protocol !== 'https:' || media.username || media.password || parsed.video_url.includes('\\')) {
          issue('UNREADABLE_MEDIA_URL'); continue
        }
        result.coverage.results_found++
        if (result.sources.length >= options.resultLimit) { issue('RESULT_LIMIT'); continue }
        result.sources.push({ task_id: taskId, subtask_id: parsed.subtask_id, first_result_id: parsed.first_result_id,
          video_url: parsed.video_url, base_video_url: parsed.base_video_url, model_id: parsed.model_id,
          resolution: parsed.resolution, status })
        if (recordEvidence !== undefined && originalGeneration && episodeId !== null
          && (owner === args.storyboard_id || childOwner === args.storyboard_id)
          && [card.episodeId, candidate.episodeId, child.episodeId].every(value => value == null || identity(value) === episodeId)
          && parsed.subtask_id === id && parsed.first_result_id !== null) {
          const fingerprint = originalUrlDigest(child, parsed.first_result_id, parsed.base_video_url, parsed.video_url)
          if (fingerprint === undefined) continue
          const original = { scriptId: args.script_id, episodeId, storyboardId: args.storyboard_id,
            taskId, subtaskId: id, firstResultId: parsed.first_result_id, originalUrlSha256: fingerprint }
          originals.push(original)
          const duration = parsed.duration_seconds
          if (selected?.episodeId === episodeId && selected.subtaskId === id && selected.firstResultId === parsed.first_result_id
            && episodeCount !== null && parentResultId !== null && duration !== null && duration > 0
            && [card.episodeCount, child.episodeCount].every(value => value == null || identity(value) === episodeCount)) {
            retained = { ...original, episodeCount, parentResultId, durationSeconds: duration }
          }
        }
      }
      if (seenChildren.size === total) { complete = true; break }
      if (before + data.rows.length >= total || seenChildren.size === before) { issue('INCOMPLETE_CHILD_PAGE'); break }
    }
    if (!complete) issue('CHILD_SCAN_INCOMPLETE')
    if (parentMatched) result.tasks.push({ task_id: taskId, status: parentStatus })
    else issue('TASK_CARD_UNKNOWN')
  }
  return finish()
}
