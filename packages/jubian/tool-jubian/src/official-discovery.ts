/** Find possible original video orders by storyboard ID. Receipt verification and recovery remain separate reads. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { describeOfficialRead, prepareOfficialRead, rejectedOfficialRow } from './official-read.ts'

const id = z.int().positive()
const input = z.strictObject({ scriptId: id, episodeId: id, storyboardIds: z.array(id).min(1).max(50) })
const maxExtraPages = 20
const maxVideoOrders = 100
const taskTypes = describeOfficialRead('query_task').fields.taskType?.values
type Plan = z.infer<typeof input>
type Read = (request: ReturnType<typeof prepareOfficialRead>) => Promise<unknown>
type Row = Record<string, unknown>
type Gap = 'invalid_receipt' | 'scope_mismatch' | 'account_mismatch' | 'episode_missing' | 'storyboards_mismatch'
  | 'incomplete_page' | 'read_limit' | 'duplicate_id' | 'unassigned_task' | 'subtasks_mismatch' | 'results_mismatch'

/** Local parameters for finding video orders when the original task numbers are missing. */
export const officialDiscoveryFields = {
  name: 'discover_episode',
  required: Object.keys(input.shape),
  constraints: [
    'Supply scriptId, episodeId and 1–50 distinct storyboardIds in the requested order. Use safe positive integer IDs.',
    'Checks the episode and lists video orders, then reads their subtasks. Up to 20 extra pages and 100 video orders, 124 reads in total.',
    'Additional storyboards belong to this episode but have no assigned purpose. Multiple orders for one storyboard remain ambiguous.',
    'Candidate IDs only. Confirm original receipts with inspect_episode or verify an exact original with recover_video.',
    'No claim, submission, retry, download, charge verification or episode delivery.',
  ],
}

/**
 * Reject extra filters and unsafe or duplicate IDs before account access.
 * @param params - Exact project, episode and ordered storyboard IDs from the caller.
 * @returns An independent copy of the three validated fields.
 * @throws {ToolArgsError} For an invalid request.
 */
export function validateOfficialDiscovery(params: unknown): Plan {
  const parsed = input.safeParse(params)
  if (!parsed.success || new Set(parsed.data.storyboardIds).size !== parsed.data.storyboardIds.length) {
    throw new ToolArgsError(['Use describe with discover_episode and supply 1–50 different storyboard IDs in order.'])
  }
  return parsed.data
}

class MissingEvidence extends HarnessError {
  constructor(readonly reason: Gap) {
    super('Original video orders could not be identified.', 'JUBIAN_MCP_EVIDENCE')
  }
}

function stop(reason: Gap): never {
  throw new MissingEvidence(reason)
}

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) stop('invalid_receipt')
  const record = value as Row
  if (rejectedOfficialRow(record)) stop('invalid_receipt')
  return record
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) stop('invalid_receipt')
  return value.map(row)
}

// Only IDs that cross the numeric request interface need to fit a JavaScript safe integer.
function decimal(value: unknown): string {
  if (typeof value === 'string' && /^[1-9][0-9]{0,39}$/u.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return stop('invalid_receipt')
}

function requestId(value: unknown): number {
  const number = Number(decimal(value))
  if (!Number.isSafeInteger(number)) stop('invalid_receipt')
  return number
}

function bind(record: Row, expected: Record<string, string | number>): void {
  for (const [key, value] of Object.entries(expected)) {
    if (record[key] !== undefined && decimal(record[key]) !== String(value)) stop('scope_mismatch')
  }
}

function unique<T>(seen: Set<T>, key: T): void {
  if (seen.has(key)) stop('duplicate_id')
  seen.add(key)
}

/** The host binds the login between reads. Check any identifiers the provider echoes separately. */
function scopeOf({ scriptId, episodeId }: Plan) {
  const account = new Map<string, string>()
  return (record: Row, video = false) => {
    bind(record, { scriptId, projectId: scriptId, episodeId })
    if (video && record.taskType !== undefined && record.taskType !== 1) stop('scope_mismatch')
    for (const field of ['companyId', 'accountId', 'ownerId', 'userId', ...video ? ['creatorUserId'] : []]) {
      if (record[field] === undefined) continue
      const value = decimal(record[field])
      if (account.has(field) && account.get(field) !== value) stop('account_mismatch')
      account.set(field, value)
    }
  }
}

type Check = ReturnType<typeof scopeOf>
type Pages = { read: number; records: number; total?: number; pageSize?: number }

/** Finish the full list before following task IDs. Even a later page can invalidate an earlier unique candidate. */
async function listPages(plan: Plan, read: Read, check: Check, collection: 'episodes' | 'tasks', pages: Pages,
  visit: (entry: Row, header: Row) => void): Promise<Set<string>> {
  const { scriptId, episodeId } = plan
  const seen = new Set<string>()
  const tasks = collection === 'tasks'
  for (let pageNum = 1; ; pageNum++) {
    const page = { pageNum, pageSize: pages.pageSize ?? 50 }
    const request = tasks
      ? prepareOfficialRead('query_task', { scriptId, episodeId, taskType: 1, ...page })
      : prepareOfficialRead('list_episodes', { scriptId, ...page })
    const data = row(await read(request))
    check(data, tasks)
    if (tasks && (data.taskId !== undefined || data.results !== undefined || data.taskStatus !== undefined)) stop('invalid_receipt')
    const entries = rows(data[collection])
    const pageSize = data.pageSize === undefined ? page.pageSize : data.pageSize
    const total = data.total
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0
      || typeof pageSize !== 'number' || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50
      || (pages.total !== undefined && pages.total !== total) || (pages.pageSize !== undefined && pages.pageSize !== pageSize)
      || (tasks && data.taskCount !== undefined && data.taskCount !== total)) stop('incomplete_page')
    const count = Math.ceil(total / pageSize)
    if (((count > 1 || data.pageNum !== undefined) && data.pageNum !== pageNum)
      || (data.pages !== undefined && data.pages !== count && !(total === 0 && data.pages === 1))
      || (data.hasMore !== undefined && data.hasMore !== (pageNum < count))
      || entries.length !== Math.min(pageSize, total - seen.size)) stop('incomplete_page')
    pages.total = total
    pages.pageSize = pageSize
    for (const entry of entries) {
      unique(seen, decimal(tasks ? entry.taskId : entry.episodeId))
      visit(entry, data)
    }
    pages.read++
    pages.records = seen.size
    if (seen.size === total) return seen
  }
}

// The official storyboard and subtask reads have no page selector.
function singlePage(data: Row, field: string): Row[] {
  const items = rows(data[field])
  if (data.total !== items.length || (data.pageNum !== undefined && data.pageNum !== 1)
    || (data.pages !== undefined && data.pages !== 1 && !(items.length === 0 && data.pages === 0))
    || (data.hasMore !== undefined && data.hasMore !== false)
    || (data.pageSize !== undefined && (typeof data.pageSize !== 'number' || !Number.isSafeInteger(data.pageSize)
      || data.pageSize < Math.max(items.length, 1)))) stop('incomplete_page')
  return items
}

async function checkEpisode(plan: Plan, read: Read, check: Check, pages: Pages): Promise<number[]> {
  const { scriptId, episodeId, storyboardIds } = plan
  const project = row(await read(prepareOfficialRead('get_script_detail', { scriptId })))
  check(project)
  bind(project, { id: scriptId })
  if (project.projectId === undefined && project.scriptId === undefined) stop('scope_mismatch')
  const episodes = await listPages(plan, read, check, 'episodes', pages, (entry, header) => {
    if (decimal(entry.episodeId) !== String(episodeId)) return
    check(entry)
    bind(entry, { id: episodeId })
    if ([header, entry].every(item => item.scriptId === undefined && item.projectId === undefined)) stop('scope_mismatch')
  })
  if (!episodes.has(String(episodeId))) stop('episode_missing')
  const data = row(await read(prepareOfficialRead('list_storyboards', { scriptId, episodeId })))
  check(data)
  const cards = singlePage(data, 'storyboards')
  const seen = new Set<number>()
  const remaining = new Set(storyboardIds)
  const additional: number[] = []
  for (const card of cards) {
    const storyboardId = requestId(card.storyboardId)
    unique(seen, storyboardId)
    if (requestId(card.scriptId) !== scriptId || requestId(card.episodeId) !== episodeId) {
      if (remaining.has(storyboardId)) stop('storyboards_mismatch')
      continue
    }
    check(card)
    bind(card, { id: storyboardId })
    if (!remaining.delete(storyboardId)) additional.push(storyboardId)
  }
  if (data.storyboardId !== undefined && (cards.length !== 1 || !seen.has(requestId(data.storyboardId)))) stop('storyboards_mismatch')
  if (remaining.size) stop('storyboards_mismatch')
  return additional
}

function outcome(value: unknown) {
  if (value === 'failed' || value === 'expired' || value === 'cancelled') return value
  if (value === 'no_all_failed') return 'partial_failure'
  if (value === 'succeeded') return 'candidate'
  if (['queued', 'submit', 'noSubmit', 'running', 'downgrade', 'retry'].some(state => state === value)) return 'pending'
  return 'unknown'
}

type Candidate = { taskId: number; subTaskId: string; resultId?: string; status: ReturnType<typeof outcome> | 'ambiguous' }
type Findings = Map<number, Candidate[]>

/** Identify orders only via the child storyboard. A later failed order is just as relevant to ambiguity as an earlier success. */
function collectOrders(check: Check, findings: Findings) {
  const subTasks = new Set<string>()
  const results = new Set<string>()
  return (taskId: number, parent: Row, detail: Row) => {
    check(detail, true)
    bind(detail, { taskId, id: taskId })
    if (requestId(detail.taskId) !== taskId || detail.subResults !== undefined
      || (detail.taskStatus !== undefined && detail.taskStatus !== parent.taskStatus)) stop('subtasks_mismatch')
    const children = singlePage(detail, 'subTasks')
    if (!children.length) stop('unassigned_task')
    const headers = [parent, detail]
    if (children.length > 50 || headers.some(item => (item.subTaskCount !== undefined && item.subTaskCount !== children.length)
      || (children.length > 1 && [item.storyboardId, item.subTaskId, item.resultId].some(key => key !== undefined)))) {
      stop('subtasks_mismatch')
    }
    let outputCount = 0
    for (const child of children) {
      const storyboardId = requestId(child.storyboardId)
      const subTaskId = decimal(child.subTaskId)
      unique(subTasks, subTaskId)
      const scope = { taskId, storyboardId, subTaskId }
      for (const item of headers) bind(item, scope)
      bind(child, { ...scope, id: subTaskId })
      const bucket = findings.get(storyboardId)
      const outputs = child.results === undefined ? [] : rows(child.results)
      if (child.resultCount !== undefined && child.resultCount !== outputs.length) stop('results_mismatch')
      outputCount += outputs.length
      if (bucket) check(child, true)
      for (const output of outputs) {
        const resultId = decimal(output.resultId)
        unique(results, resultId)
        bind(output, { ...scope, id: resultId })
        if (bucket) check(output, true)
      }
      if (!bucket) continue
      const result = outputs[0]
      const resultId = outputs.length === 1 && result ? decimal(result.resultId) : undefined
      const states = [parent.taskStatus, child.taskStatus, result?.resultStatus]
      if (result?.taskStatus !== undefined) states.push(result.taskStatus)
      for (const item of [...headers, child]) {
        if (item.resultId !== undefined && decimal(item.resultId) !== resultId) stop('results_mismatch')
        if (item.resultStatus !== undefined) states.push(item.resultStatus)
      }
      const status = outputs.length > 1 ? 'ambiguous' : states.map(outcome).find(state => state !== 'candidate') ?? 'candidate'
      bucket.push({ taskId, subTaskId, ...(resultId ? { resultId } : {}), status })
    }
    if (headers.some(item => item.resultCount !== undefined && item.resultCount !== outputCount)) stop('results_mismatch')
  }
}

function packageEvidence(storyboardId: number, candidates: Candidate[]) {
  const only = candidates[0]
  if (!only) return { storyboardId, status: 'missing' }
  if (candidates.length === 1) return { storyboardId, ...only }
  const taskIds = [...new Set(candidates.map(item => item.taskId))]
  return { storyboardId, status: 'ambiguous', alternatives: candidates.length, ...(taskIds.length <= 4 ? { taskIds } : {}) }
}

/**
 * Discover existing orders without using task names, ordering, links or billing data as evidence.
 * @param params - A project, an episode and only the storyboard IDs being sought.
 * @param read - Sequential, owner-bound official reads. Authorization and transport failures stop immediately.
 * @returns Ordered candidate IDs and page evidence. Any incomplete scan withholds all provisional IDs.
 * @throws {ToolArgsError} For invalid input. A rejected read propagates without retry.
 */
export async function discoverOfficialEpisode(params: unknown, read: Read): Promise<object> {
  const plan = validateOfficialDiscovery(params)
  const { scriptId, episodeId, storyboardIds } = plan
  const check = scopeOf(plan)
  const episodes: Pages = { read: 0, records: 0 }
  const tasks: Pages = { read: 0, records: 0 }
  const findings: Findings = new Map(storyboardIds.map(storyboardId => [storyboardId, []]))
  const orders = new Map<number, Row>()
  let extraPages = 0
  let reads = 0
  let subtaskReads = 0
  const lookup: Read = async (request) => {
    if (request.args.pageNum !== undefined && request.args.pageNum !== 1 && ++extraPages > maxExtraPages) stop('read_limit')
    reads++
    return await read(request)
  }
  let additional: number[] | undefined
  let reason: Gap | undefined
  try {
    additional = await checkEpisode(plan, lookup, check, episodes)
    await listPages(plan, lookup, check, 'tasks', tasks, (parent) => {
      const taskId = requestId(parent.taskId)
      bind(parent, { id: taskId })
      if (typeof parent.taskType !== 'number' || !taskTypes?.includes(parent.taskType)) stop('invalid_receipt')
      if (parent.taskType !== 1 || (parent.scriptId !== undefined && requestId(parent.scriptId) !== scriptId)
        || (parent.episodeId !== undefined && requestId(parent.episodeId) !== episodeId)) return
      check(parent, true)
      if (orders.size === maxVideoOrders) stop('read_limit')
      orders.set(taskId, parent)
    })
    const collect = collectOrders(check, findings)
    for (const [taskId, parent] of orders) {
      const detail = row(await lookup(prepareOfficialRead('query_task_sub_results', { taskId })))
      subtaskReads++
      collect(taskId, parent, detail)
    }
  } catch (error) {
    if (!(error instanceof MissingEvidence)) throw error
    reason = error.reason
  }
  const packages = [...findings].map(([storyboardId, candidates]) =>
    reason ? { storyboardId, status: 'not_checked' } : packageEvidence(storyboardId, candidates))
  const candidates = packages.filter(item => item.status === 'candidate').length
  return {
    name: 'discover_episode', scriptId, episodeId, status: candidates === packages.length ? 'candidates_only' : 'incomplete',
    ...(reason ? { reason } : {}), expected: packages.length, candidates, packages, reads, pages: { episodes, tasks }, subtaskReads,
    ...(additional ? { additionalStoryboardIds: additional.slice(0, 50), additionalStoryboardCount: additional.length } : {}),
    submitted: false, settlement: 'unverified', fileVerification: 'not_checked',
  }
}
