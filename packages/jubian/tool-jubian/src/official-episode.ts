/** Read original video receipts for an explicit episode manifest. No provider text or file links enter the report. */
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { OfficialFileError } from './official-file-error.ts'
import { prepareOfficialRead, rejectedOfficialRow } from './official-read.ts'

const id = z.int().positive()
const decimalId = z.union([id, z.string().regex(/^[1-9][0-9]{0,39}$/u)])
const item = z.strictObject({ storyboardId: id, taskId: id, subTaskId: decimalId.optional(), resultId: decimalId.optional() })
const manifest = z.strictObject({ scriptId: id, episodeId: id, packages: z.array(item).min(1).max(50) })
const receiptId = decimalId.transform(String)
const originalPackage = z.strictObject({
  scriptId: id, episodeId: id, storyboardId: id, taskId: id, subTaskId: receiptId, resultId: receiptId,
})
type Plan = z.infer<typeof manifest>
type Target = z.infer<typeof originalPackage>
type Scope = Pick<Plan, 'scriptId' | 'episodeId'>
type Package = z.infer<typeof item>
type Row = Record<string, unknown>
type Read = (request: ReturnType<typeof prepareOfficialRead>) => Promise<unknown>
type Check = (row: Row) => void

/** Local description for the read-only episode inspection. */
export const officialEpisodeFields = {
  name: 'inspect_episode',
  required: Object.keys(manifest.shape),
  packageRequired: ['storyboardId', 'taskId'],
  packageOptional: ['subTaskId', 'resultId'],
  constraints: [
    'Supply all 1–50 expected packages in order. Use safe positive integers for scriptId, episodeId, storyboardId and taskId.',
    'Use each storyboard once. A batch can share one original taskId across different storyboards.',
    'Optional subTaskId and resultId accept safe positive integers or strings of 1–40 decimal digits without a leading zero.',
    'For discover_episode candidates, copy only IDs. Absent optional IDs must be uniquely identifiable in the receipts.',
    'Checks every episode and task page, with up to 20 additional pages overall. A truncated list cannot confirm a match.',
    'Checks the project, episode, storyboards and original video tasks. No download, submission, retry or charge verification.',
    'receipts_match covers the supplied IDs only. Playback, editing, delivery and settlement remain unverified.',
  ],
}

/**
 * Validate the whole manifest before looking up credentials. A parent can own several distinct shots.
 * @param params - One episode and its ordered original video orders.
 * @returns A detached copy containing only supported identifiers.
 * @throws {ToolArgsError} For missing, unsafe, ambiguous or excess identifiers.
 */
export function validateOfficialEpisode(params: unknown): Plan {
  const parsed = manifest.safeParse(params)
  if (!parsed.success) throw new ToolArgsError(['Use describe with inspect_episode and supply all original package IDs.'])
  for (const key of ['storyboardId', 'subTaskId', 'resultId'] as const) {
    const ids = parsed.data.packages.map(entry => entry[key]).filter(value => value !== undefined)
    if (new Set(ids.map(String)).size !== ids.length) throw new ToolArgsError(['Use each ' + key + ' only once in packages.'])
  }
  return parsed.data
}

/**
 * Check all six original identifiers before resolving the current account or reading a receipt.
 * @param params - One project, episode, storyboard, task, subtask and result. No link or path is accepted.
 * @returns A detached target with lossless decimal subtask and result IDs.
 * @throws {ToolArgsError} If any identifier is absent, unsafe or ambiguous.
 */
export function validateOfficialPackage(params: unknown): Target {
  const parsed = originalPackage.safeParse(params)
  if (!parsed.success) {
    throw new ToolArgsError(['Supply scriptId, episodeId, storyboardId, taskId, subTaskId and resultId from one original video.'])
  }
  return parsed.data
}

type Gap = 'project_mismatch' | 'episode_missing' | 'storyboards_mismatch' | 'scope_mismatch' | 'account_mismatch'
  | 'incomplete_page' | 'invalid_receipt' | 'duplicate_id' | 'subtasks_mismatch' | 'results_mismatch' | 'missing_reference'

/** A local evidence gap stops the scan. Transport, cancellation and account failures propagate to the caller. */
class EvidenceGap extends HarnessError {
  constructor(readonly reason: Gap) {
    super('Unconfirmed original video receipt.', 'JUBIAN_MCP_EVIDENCE')
  }
}

function gap(reason: Gap): never {
  throw new EvidenceGap(reason)
}

function isRow(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

function record(value: unknown): Row {
  if (!isRow(value) || rejectedOfficialRow(value)) gap('invalid_receipt')
  return value
}

function rows(value: unknown): Row[] {
  if (!Array.isArray(value)) gap('invalid_receipt')
  return value.map(record)
}

// Decimal string IDs never pass through Number, including result IDs larger than the safe integer range.
function identity(value: unknown): string {
  if (typeof value === 'string' && /^[1-9][0-9]{0,39}$/u.test(value)) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return String(value)
  return gap('invalid_receipt')
}

function bind(row: Row, expected: Record<string, string | number>): void {
  for (const [key, id] of Object.entries(expected)) {
    if (row[key] !== undefined && identity(row[key]) !== String(id)) gap('scope_mismatch')
  }
}

/** The host binds every read to one login and key. A project creator can differ from the task creator. */
function scopeOf({ scriptId, episodeId }: Scope) {
  const account = new Map<string, string>()
  function sameAccount(row: Row, keys: string[]): void {
    for (const key of keys) {
      if (row[key] === undefined) continue
      const value = identity(row[key])
      if (account.has(key) && value !== account.get(key)) gap('account_mismatch')
      account.set(key, value)
    }
  }
  function project(row: Row): void {
    bind(row, { projectId: scriptId, scriptId, episodeId })
    sameAccount(row, ['accountId', 'companyId', 'userId', 'ownerId'])
  }
  function task(row: Row): void {
    project(row)
    sameAccount(row, ['creatorUserId'])
    if (row.taskType !== undefined && row.taskType !== 1) gap('scope_mismatch')
  }
  return { project, task }
}

function singlePage(row: Row, length: number): void {
  if ((row.total !== undefined && row.total !== length) || (row.pageNum !== undefined && row.pageNum !== 1)
    || (row.pages !== undefined && row.pages !== 1) || (row.hasMore !== undefined && row.hasMore !== false)
    || (row.pageSize !== undefined && (typeof row.pageSize !== 'number' || !Number.isSafeInteger(row.pageSize)
      || row.pageSize < length))) gap('incomplete_page')
}

/** Scan past an early match to reject duplicate IDs, page drift and omitted rows. Retain only the requested record. */
async function findRecord(read: Read, check: Check, plan: Scope, taskId?: number): Promise<Row | undefined> {
  const { scriptId, episodeId } = plan
  const key = taskId ? 'taskId' : 'episodeId'
  const target = String(taskId ?? episodeId)
  const seen = new Set<string>()
  let match: Row | undefined
  let total: number | undefined
  let pageSize = 50
  for (let pageNum = 1; ; pageNum++) {
    const request = taskId
      ? prepareOfficialRead('query_task', { scriptId, episodeId, taskId, taskType: 1, pageNum, pageSize })
      : prepareOfficialRead('list_episodes', { scriptId, pageNum, pageSize })
    const data = record(await read(request))
    check(data)
    if (taskId) {
      bind(data, { taskId })
      if (data.tasks === undefined) {
        if (pageNum !== 1 || data.taskId === undefined) gap('incomplete_page')
        singlePage(data, 1)
        return data
      }
      if (data.results !== undefined || data.taskStatus !== undefined) gap('invalid_receipt')
    }
    const entries = rows(taskId ? data.tasks : data.episodes)
    if (pageNum === 1 && typeof data.pageSize === 'number') pageSize = data.pageSize
    if (typeof data.total !== 'number' || !Number.isSafeInteger(data.total) || data.total < 0
      || (total !== undefined && total !== data.total)
      || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 50
      || (data.pageSize !== undefined && data.pageSize !== pageSize)) gap('incomplete_page')
    total = data.total
    const pages = Math.ceil(total / pageSize)
    if (((pages > 1 || data.pageNum !== undefined) && data.pageNum !== pageNum)
      || (data.pages !== undefined && data.pages !== pages && !(total === 0 && data.pages === 1))
      || (data.hasMore !== undefined && data.hasMore !== (pageNum < pages))
      || entries.length !== Math.min(pageSize, total - seen.size)) gap('incomplete_page')
    for (const entry of entries) {
      const id = identity(entry[key])
      if (seen.has(id)) gap('duplicate_id')
      seen.add(id)
      if (id !== target) continue
      check(entry)
      if (!taskId && data.scriptId === undefined && data.projectId === undefined
        && entry.scriptId === undefined && entry.projectId === undefined) gap('project_mismatch')
      match = entry
    }
    if (seen.size === total) return match
  }
}

async function inspectScope(read: Read, check: Check, plan: Plan | Target): Promise<Set<string>> {
  const { scriptId, episodeId } = plan
  const project = record(await read(prepareOfficialRead('get_script_detail', { scriptId })))
  check(project)
  if (project.scriptId === undefined && project.projectId === undefined) gap('project_mismatch')
  const episodeRecord = await findRecord(read, check, plan)
  if (!episodeRecord) gap('episode_missing')
  if (!('packages' in plan)) {
    bind(project, { id: scriptId })
    bind(episodeRecord, { id: episodeId })
  }
  const data = record(await read(prepareOfficialRead('list_storyboards', { scriptId, episodeId })))
  check(data)
  const cards = rows(data.storyboards)
  singlePage(data, cards.length)
  if (data.total !== cards.length) gap('incomplete_page')
  if (data.storyboardId !== undefined && (cards.length !== 1
    || identity(data.storyboardId) !== identity(cards[0]?.storyboardId))) gap('storyboards_mismatch')
  const expected = new Set(('packages' in plan ? plan.packages : [plan]).map(entry => String(entry.storyboardId)))
  const seen = new Set<string>()
  const episode = new Set<string>()
  for (const card of cards) {
    const id = identity(card.storyboardId)
    if (seen.has(id)) gap('duplicate_id')
    seen.add(id)
    const sameEpisode = identity(card.scriptId) === String(scriptId) && identity(card.episodeId) === String(episodeId)
    if (!sameEpisode && !expected.has(id)) continue
    check(card)
    if (!('packages' in plan)) bind(card, { id })
    episode.add(id)
    if (!expected.delete(id) && 'packages' in plan) gap('storyboards_mismatch')
  }
  if (expected.size) gap('storyboards_mismatch')
  return episode
}

const linkFields = ['resultUrl', 'tosUrl', 'videoUrl', 'tosVideoUrl', 'resultVideoUrl']

function reference(value: unknown): URL | undefined {
  if (typeof value !== 'string' || !value.startsWith('https://') || value.length > 16384 || /[\s\\]/u.test(value)) return undefined
  const url = URL.parse(value)
  if (!url || url.username || url.password || url.pathname === '/'
    || [...url.searchParams.keys()].some(name => /^(?:x-)?api[-_]?key$|^authorization$/iu.test(name))) return undefined
  return url
}

function hasReference(result: Row): boolean {
  return linkFields.some(key => reference(result[key]) !== undefined)
}

/** Only authentication can vary between reads. Keep versions, transformations and repeated business parameters. */
function mediaIdentity(value: string): string {
  const url = reference(value)
  if (!url || url.href !== value || !value.isWellFormed() || /[#\p{Cc}\p{Cf}]|%(?![a-f0-9]{2})/iu.test(value)
    || !MEDIA_ALLOWED_ORIGINS.some(origin => origin === url.origin) || /%(?:00|0a|0d|2f|5c)/iu.test(url.pathname)) gap('missing_reference')
  const signing = /^(?:(?:x-tos-|x-amz-)(?:signature|algorithm|credential|date|expires|security-token|signedheaders)|signature|expires)$/iu
  for (const [key, param] of [...url.searchParams]) {
    if (/^(?:(?:access[-_]?)?token|password|secret|bearer)$/iu.test(key)
      || /[\p{Cc}\p{Cf}\ufffd]/u.test(key + param)) gap('missing_reference')
    if (signing.test(key)) url.searchParams.delete(key)
  }
  url.searchParams.sort()
  return url.href
}

/** Keep the latest original credential-free URL intact. Never publish a signed link or its comparison key. */
function verifiedReference(parent: Row, child: Row) {
  let resource: string | undefined
  let link: string | undefined
  for (const row of [parent, child]) {
    link = undefined
    for (const field of linkFields) {
      const value = row[field]
      if (value == null || value === '') continue
      if (typeof value !== 'string') gap('missing_reference')
      const key = mediaIdentity(value)
      if (resource !== undefined && resource !== key) gap('results_mismatch')
      resource = key
      if (!link || field === 'tosVideoUrl') link = value
    }
    if (!link) gap('missing_reference')
  }
  if (!resource || !link) gap('missing_reference')
  return { resource, link }
}

const status = z.enum(['queued', 'submit', 'noSubmit', 'running', 'downgrade', 'succeeded', 'failed',
  'retry', 'no_all_failed', 'cancelled', 'expired'])
type Status = z.infer<typeof status>

function taskStatus(row: Row): Status {
  const parsed = status.safeParse(row.taskStatus)
  if (!parsed.success) gap('invalid_receipt')
  return parsed.data
}

function outcome(state: Status) {
  if (state === 'failed' || state === 'expired' || state === 'cancelled') return state
  if (state === 'no_all_failed') return 'partial_failure'
  return 'pending'
}

type Entry = {
  storyboardId: number
  taskId: number
  status: 'not_checked' | 'missing_task' | 'matched' | Gap | ReturnType<typeof outcome>
  taskStatus?: Status
  subTaskStatus?: Status
  subTaskId?: string
  resultId?: string
}

type Inspection = { mode: 'episode'; batch: Package[]; report: Map<number, Entry> }
  | { mode: 'package'; target: Target; cards: ReadonlySet<string> }

/** Each storyboard has one child. Only exact recovery can select among its fully reconciled results. */
async function inspectTask(read: Read, check: Check, plan: Scope, taskId: number, request: Inspection): Promise<string | undefined> {
  const parent = await findRecord(read, check, plan, taskId)
  const entries = request.mode === 'episode' ? [...request.report.values()].filter(entry => entry.taskId === taskId) : []
  if (!parent) {
    for (const entry of entries) entry.status = 'missing_task'
    return undefined
  }
  const parentStatus = taskStatus(parent)
  if (request.mode === 'package') {
    bind(parent, { id: taskId })
    if (parentStatus !== 'succeeded') gap('invalid_receipt')
  }
  for (const entry of entries) entry.taskStatus = parentStatus
  const detail = record(await read(prepareOfficialRead('query_task_sub_results', { taskId })))
  const inspect = (row: Row) => {
    check(row)
    bind(row, { taskId })
  }
  inspect(parent)
  inspect(detail)
  if (request.mode === 'package') bind(detail, { id: taskId })
  if (identity(detail.taskId) !== String(taskId) || (detail.taskStatus !== undefined && detail.taskStatus !== parentStatus)
    || (detail.subTasks !== undefined && detail.subResults !== undefined)) gap('subtasks_mismatch')
  const children = rows(detail.subTasks === undefined ? detail.subResults : detail.subTasks)
  singlePage(detail, children.length)
  if (!children.length || children.length > 50 || (request.mode === 'episode' && children.length !== request.batch.length)
    || [parent, detail].some(row => row.subTaskCount !== undefined && row.subTaskCount !== children.length)
    || (children.length > 1 && (parent.storyboardId !== undefined || detail.storyboardId !== undefined))) gap('subtasks_mismatch')
  const boardIds = request.mode === 'package' ? request.cards : new Set(request.batch.map(entry => String(entry.storyboardId)))
  const subTasks = new Map<string, Row>()
  for (const child of children) {
    inspect(child)
    const board = identity(child.storyboardId)
    if (!boardIds.has(board) || subTasks.has(board)) gap('subtasks_mismatch')
    if (parent.taskType !== 1 && child.taskType !== 1) gap('scope_mismatch')
    subTasks.set(board, child)
  }
  const outputs = new Map<string, Row>()
  for (const result of rows(parent.results === undefined && parentStatus !== 'succeeded' ? [] : parent.results)) {
    inspect(result)
    const id = identity(result.resultId)
    if (outputs.has(id)) gap('duplicate_id')
    outputs.set(id, result)
  }
  if ([parent, detail].some(row => row.resultCount !== undefined && row.resultCount !== outputs.size)) gap('results_mismatch')
  // A multi-result receipt must identify one collection of children and one parent list of results.
  const multiple = request.mode === 'package' && children.some(child => Array.isArray(child.results) && child.results.length > 1)
  if (multiple && (detail.subTasks === undefined || detail.results !== undefined
    || parent.subTasks !== undefined || parent.subResults !== undefined)) gap('results_mismatch')
  const expected = new Map((request.mode === 'episode' ? request.batch : [request.target])
    .map(item => [String(item.storyboardId), item] as const))
  const seen = new Set<string>()
  const resources = new Set<string>()
  let selected: string | undefined
  for (const [storyboardId, child] of subTasks) {
    const item = expected.get(storyboardId)
    const entry = request.mode === 'episode' && item ? request.report.get(item.storyboardId) : undefined
    if (request.mode === 'episode' && !entry) gap('subtasks_mismatch')
    const subTaskId = identity(child.subTaskId)
    if (request.mode === 'package' && seen.has(subTaskId)) gap('duplicate_id')
    seen.add(subTaskId)
    if (item?.subTaskId !== undefined && subTaskId !== String(item.subTaskId)) gap('subtasks_mismatch')
    const scope = { storyboardId, subTaskId }
    for (const row of [parent, detail, child]) bind(row, scope)
    const childStatus = taskStatus(child)
    if (entry) {
      entry.subTaskId = subTaskId
      entry.subTaskStatus = childStatus
    }
    if (parentStatus !== 'succeeded' || childStatus !== 'succeeded') {
      if (!entry) gap('invalid_receipt')
      entry.status = outcome(childStatus === 'succeeded' ? parentStatus : childStatus)
      continue
    }
    const results = rows(child.results)
    if (!results.length || (!multiple && results.length !== 1)
      || (child.resultCount !== undefined && child.resultCount !== results.length)) gap('results_mismatch')
    if (multiple) {
      singlePage(child, results.length)
      if (child.subTasks !== undefined || child.subResults !== undefined) gap('results_mismatch')
    }
    if (request.mode === 'package') bind(child, { id: subTaskId })
    for (const result of results) {
      inspect(result)
      const resultId = identity(result.resultId)
      const original = outputs.get(resultId)
      if (!original || (entry && item?.resultId !== undefined && resultId !== String(item.resultId))) gap('results_mismatch')
      for (const row of [parent, detail, child, original, result]) {
        bind(row, { ...scope, resultId })
        if ((row.resultStatus !== undefined && row.resultStatus !== 'succeeded')
          || (row.taskStatus !== undefined && row.taskStatus !== 'succeeded')) gap('results_mismatch')
      }
      if (original.resultStatus !== 'succeeded' || result.resultStatus !== 'succeeded') gap('results_mismatch')
      outputs.delete(resultId)
      if (entry) {
        if (!hasReference(original) || !hasReference(result)) gap('missing_reference')
        entry.resultId = resultId
        entry.status = 'matched'
      } else {
        if (identity(original.subTaskId) !== subTaskId) gap('subtasks_mismatch')
        for (const row of [original, result]) bind(row, { id: resultId })
        const { resource, link } = verifiedReference(original, result)
        if (resources.has(resource)) gap('duplicate_id')
        resources.add(resource)
        if (item && resultId === item.resultId) selected = link
      }
    }
  }
  if (parentStatus === 'succeeded' && entries.every(entry => entry.status === 'matched') && outputs.size) gap('results_mismatch')
  return selected
}

/** Every lookup sequence has a shared limit on pages beyond the first of each collection. */
function boundedRead(read: Read): Read {
  let extraPages = 20
  return async (request) => {
    if (request.args.pageNum !== undefined && request.args.pageNum !== 1 && --extraPages < 0) gap('incomplete_page')
    return await read(request)
  }
}

/**
 * Reconcile a single package inside its whole original batch. Additional cards from this episode may exist.
 * A child with multiple results requires a distinct successful receipt and media object for every result in both views.
 * @param params - All six exact IDs. The caller must never supply a download address.
 * @param read - Sequential host reads with one verified account and cancellation signal.
 * @returns A signed HTTPS reference exclusively for the host downloader. Never log or publish it as a tool result.
 * @throws {HarnessError} For invalid IDs, interrupted reads, conflicting receipts or an unsafe media reference.
 */
export async function resolveOfficialPackage(params: unknown, read: Read): Promise<string> {
  const target = validateOfficialPackage(params)
  const check = scopeOf(target)
  const lookup = boundedRead(read)
  try {
    const cards = await inspectScope(lookup, check.project, target)
    const link = await inspectTask(lookup, check.task, target, target.taskId, { mode: 'package', target, cards })
    if (!link) gap('missing_reference')
    return link
  } catch (error) {
    if (error instanceof HarnessError && !(error instanceof EvidenceGap)) throw error
    if (error instanceof Error && error.name === 'AbortError') throw new OfficialFileError('ABORTED')
    throw new OfficialFileError('JUBIAN_MCP_FILE_RECEIPT')
  }
}

/**
 * Inspect the supplied original orders in one owner-bound scope. The host revalidates the login and key
 * between reads. Only fixed official reads run, in sequence, without resubmission or download.
 * @param params - Exact project, episode and ordered package manifest. Optional IDs further constrain each match.
 * @param read - Host reader returning unwrapped official replies and rejecting on cancellation or transport failure.
 * @returns Bounded per-package evidence. Only an unambiguous match of every receipt yields receipts_match.
 * @throws {ToolArgsError} For invalid arguments before the first read. Reader failures propagate without retries.
 */
export async function inspectOfficialEpisode(params: unknown, read: Read): Promise<object> {
  const plan = validateOfficialEpisode(params)
  const { scriptId, episodeId } = plan
  const report = new Map<number, Entry>()
  for (const { storyboardId, taskId } of plan.packages) report.set(storyboardId, { storyboardId, taskId, status: 'not_checked' })
  const check = scopeOf(plan)
  let reads = 0
  const lookup = boundedRead(async (request) => {
    reads++
    return await read(request)
  })
  let reason: Gap | undefined
  let current: number | undefined
  try {
    await inspectScope(lookup, check.project, plan)
    for (const [taskId, batch] of Map.groupBy(plan.packages, entry => entry.taskId)) {
      current = taskId
      await inspectTask(lookup, check.task, plan, taskId, { mode: 'episode', batch, report })
    }
  } catch (error) {
    if (!(error instanceof EvidenceGap)) throw error
    reason = error.reason
    for (const entry of report.values()) {
      if (entry.taskId === current) entry.status = reason
    }
  }
  const packages = [...report.values()]
  for (const key of ['subTaskId', 'resultId'] as const) {
    for (const [value, group] of Map.groupBy(packages, entry => entry[key])) {
      if (value === undefined || group.length === 1) continue
      reason ??= 'duplicate_id'
      for (const entry of group) entry.status = 'duplicate_id'
    }
  }
  const matched = packages.filter(entry => entry.status === 'matched').length
  return {
    name: 'inspect_episode', scriptId, episodeId, status: !reason && matched === packages.length ? 'receipts_match' : 'incomplete',
    expected: packages.length, matched, packages, reads, ...(reason ? { reason } : {}),
    submitted: false, settlement: 'unverified', fileVerification: 'not_checked',
  }
}
