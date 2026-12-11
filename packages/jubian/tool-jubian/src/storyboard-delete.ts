/** Inspected, project-bound deletion of exact storyboard identities. */
import { join } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import type { JubianClient, JubianLedger, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, SUCCESS_STATUSES, stableJson, stableSha256, taskStatusOf } from '@deepseek-ai/dsh-jubian-api'
import { atomicWriteJson, positiveInteger, validateProjectBinding } from './native.ts'
import type { ImageBatchOptions, MethodArgs } from './methods.ts'
import { bodyHash, need, requireKey, writeUnderLedger } from './write.ts'
import { readPreparedJson } from './prepared-file.ts'
import { deletionTasks } from './storyboard-delete-tasks.ts'
import { productionRows } from './project-inventory.ts'
import type { DeletionTaskScanOptions } from './storyboard-delete-tasks.ts'

type Row = Record<string, unknown>
/** Provider statuses that mean a generation is still moving, as the video write path reads them. */
const ACTIVE_STATUSES: readonly string[] = ['submit', 'submitted', 'pending', 'queued', 'running', 'processing', 'waiting']
/** Provider statuses that end a generation, as the video readback path classifies them. */
const TERMINAL_STATUSES: readonly string[] = [...SUCCESS_STATUSES, ...FAILED_STATUSES]
/** Provider statuses of a generation that produced its video. */
const SUCCEEDED_STATUSES: readonly string[] = SUCCESS_STATUSES
/** The provider's `taskType` numbers a refusal names: video generation, subtitle erasure and upscale. */
const TASK_KINDS: Readonly<Record<string, string>> = { 1: 'video generation', 10: 'subtitle erasure', 20: 'upscale' }
/** One task state as the preview shows it: identity, status and current result identity. */
interface TaskEvidence {
  id: number | string | null
  status: string
  result_id: number | string | null
}
/** One task state still in progress, with what a person needs to find it on 剧变; a child names its parent task. */
interface BlockingTask {
  id: number | string | null
  kind: string
  status: string
  created_at: string | null
  parent_id?: number | string | null
}
/** A task state whose provider status is neither terminal nor a known in-progress state. */
interface UnverifiedTask {
  id: number | string | null
  status: string
}
interface Target {
  storyboard_id: number
  snapshot_hash: string
  name: unknown
  episode_id: unknown
  duration: unknown
  prompt: unknown
  material_count: number | null
  tasks: TaskEvidence[]
  active_generation: boolean
  unverified_generation: UnverifiedTask[]
  has_generated_media: boolean
}
interface Plan {
  version: 1
  operation: 'storyboard_delete'
  script_id: number
  delete_reason: string
  authorization_basis: string
  include_generated_media: boolean
  targets: Target[]
  fingerprint: string
}
function invalid(detail: string): never { throw new JubianError('INVALID_ARGUMENT', detail) }
function fail(detail: string): never { throw new JubianError('CONTRACT_CHANGED', detail) }
function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('Unreadable storyboard or task record')
  return value as Row
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) return invalid(`${field} must state the user's authorized deletion scope`)
  return value.trim()
}
function ids(value: unknown, maxItems: number): number[] {
  if (!Array.isArray(value) || !value.length || value.length > maxItems) return invalid(`storyboard_ids must contain 1..${maxItems} exact targets`)
  const result = value.map(positiveInteger).sort((a, b) => a - b)
  if (new Set(result).size !== result.length) invalid('Duplicate storyboard_id')
  return result
}
function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) }
  catch { return { unreadable: 'JSON', raw: value } }
}
/** Server-owned card fields the provider rewrites on every save; they never identify content. */
const CARD_AUDIT_FIELDS = new Set(['updateTime', 'updateBy', 'createTime', 'createBy', 'isGenerate'])
/** Copy a board without its server audit fields, so an unrelated save cannot change the content hash. */
function cardContent(board: Row): Row {
  return Object.fromEntries(Object.entries(board).filter(([field]) => !CARD_AUDIT_FIELDS.has(field)))
}
/** Read a task identity for review while preserving the provider's numeric form. */
function taskIdentity(task: Row): number | string | null {
  const value = task.id ?? task.taskId ?? task.aigcVideoTaskId
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
/** Read the newest result entry of one task state; an unreadable entry is absent. */
function currentResult(task: Row): Row | undefined {
  const results = task.resultList
  if (!Array.isArray(results) || results.length === 0) return undefined
  const current: unknown = results[0]
  return current && typeof current === 'object' && !Array.isArray(current) ? current as Row : undefined
}
/** Read the current result entry's id; rotating media URLs do not change the result. */
function resultIdentity(task: Row): number | string | null {
  const entry = currentResult(task)
  const value = entry?.firstResultId ?? entry?.lastResultId
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null
  return typeof value === 'string' && value.trim() ? value.trim() : null
}
/**
 * Read the status one task state reports: its own field, or the newest result entry
 * when the row is silent. An unreadable entry yields an empty status, not a guess.
 */
function taskStatus(task: Row): string {
  const listed = taskStatusOf(task)
  if (listed) return listed
  const entry = currentResult(task)
  if (entry === undefined) return ''
  const status = entry.resultStatus ?? entry.lastResultStatus
  return typeof status === 'string' && status.trim() ? status.trim().toLowerCase() : ''
}
/** Every parent task and its embedded children, each as one row. */
function taskStates(tasks: Row[]): Row[] {
  return tasks.flatMap((task) => {
    const children = task.subTaskList
    if (children === undefined || children === null) return [task]
    if (!Array.isArray(children)) return fail('Unreadable task children; deletion remains unverified')
    return [task, ...children.map(row)]
  })
}
/**
 * One stable entry per distinct task state: provider order and repeated rows cannot
 * churn the fingerprint, while a changed status or result identity still does.
 */
function taskEvidence(tasks: Row[]): TaskEvidence[] {
  const unique = new Map<string, TaskEvidence>()
  for (const task of tasks) {
    const evidence: TaskEvidence = { id: taskIdentity(task), status: taskStatus(task), result_id: resultIdentity(task) }
    unique.set(stableJson(evidence), evidence)
  }
  return [...unique.values()].sort((left, right) => compareIdentity(left.id, right.id)
    || compareText(left.status, right.status) || compareIdentity(left.result_id, right.result_id))
}
/** The kind of task a provider `taskType` names; a child without its own type has its parent's. */
function taskKind(task: Row, parent: Row | undefined): string {
  const type = task.taskType ?? parent?.taskType
  if (type === undefined || type === null || type === '') return 'unknown type'
  const key = scalarText(type)
  return TASK_KINDS[key] ?? `type ${key}`
}
/** A provider scalar as text; any other value as its stable JSON. */
function scalarText(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint' ? String(value) : stableJson(value)
}
/**
 * Every task state in progress, parents and children alike, so a refusal names what blocks the card.
 * Children were already checked as a list when the evidence was read.
 */
function blockingTasks(tasks: Row[]): BlockingTask[] {
  const unique = new Map<string, BlockingTask>()
  for (const task of tasks) {
    const children = Array.isArray(task.subTaskList) ? task.subTaskList.map(row) : []
    const states: Array<[Row, Row | undefined]> = [[task, undefined], ...children.map((child): [Row, Row] => [child, task])]
    for (const [state, parent] of states) {
      const status = taskStatus(state)
      if (!ACTIVE_STATUSES.includes(status)) continue
      const created = state.createTime
      const blocking: BlockingTask = { id: taskIdentity(state), kind: taskKind(state, parent), status,
        created_at: typeof created === 'string' && created.trim() ? created.trim() : null,
        ...(parent === undefined ? {} : { parent_id: taskIdentity(parent) }) }
      unique.set(stableJson(blocking), blocking)
    }
  }
  return [...unique.values()]
}
/** One blocking task in a refusal: identity, parent, kind, provider status and creation time. */
function blockingText(task: BlockingTask): string {
  const id = (value: number | string | null | undefined) => value === null || value === undefined ? 'unknown' : String(value)
  const which = task.parent_id === undefined ? `task ${id(task.id)}` : `child ${id(task.id)} of task ${id(task.parent_id)}`
  return `${which} (${task.kind}, provider status "${task.status}", created ${task.created_at ?? 'unknown'})`
}
/** Every task state whose status is neither terminal nor a known in-progress state. */
function unverifiedGeneration(evidence: TaskEvidence[]): UnverifiedTask[] {
  const unique = new Map<string, UnverifiedTask>()
  for (const task of evidence) {
    if (TERMINAL_STATUSES.includes(task.status) || ACTIVE_STATUSES.includes(task.status)) continue
    const unverified: UnverifiedTask = { id: task.id, status: task.status }
    unique.set(stableJson(unverified), unverified)
  }
  return [...unique.values()]
}
/** Whether a card has a finished video: a task state the provider reports as succeeded, or a video on a card without any task record. */
function finishedVideo(target: Target): boolean {
  return target.tasks.some(task => SUCCEEDED_STATUSES.includes(task.status)) || target.has_generated_media && target.tasks.length === 0
}
/** Order provider identities numerically, then by text, with an absent identity last. */
function compareIdentity(left: number | string | null, right: number | string | null): number {
  if (left === right) return 0
  if (left === null) return 1
  if (right === null) return -1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'string' && typeof right === 'string') return compareText(left, right)
  return typeof left === 'number' ? -1 : 1
}
function compareText(left: string, right: string): number { return left < right ? -1 : left > right ? 1 : 0 }
/** Read one persisted provider identity; the prepared file is a durable, hand-editable boundary. */
function parseIdentity(value: unknown, name: string): number | string | null {
  if (value === null) return null
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  if (typeof value === 'string' && value.trim()) return value
  return fail(`Invalid inspected task ${name}`)
}
/** Read one persisted task entry; the prepared file is a durable, hand-editable boundary. */
function parseTaskEvidence(value: unknown): TaskEvidence {
  const task = row(value)
  if (typeof task.status !== 'string') fail('Invalid inspected task evidence')
  return { id: parseIdentity(task.id, 'id'), status: task.status, result_id: parseIdentity(task.result_id, 'result identity') }
}
/** Read one persisted unverified task state; the prepared file is a durable, hand-editable boundary. */
function parseUnverifiedTask(value: unknown): UnverifiedTask {
  const task = row(value)
  if (typeof task.status !== 'string') fail('Invalid inspected task status')
  return { id: parseIdentity(task.id, 'id'), status: task.status }
}
/** A missing card arrives as `data: null`, or as a success envelope with no `data`, which the transport passes on holding only `code`. */
function absentCard(response: JubianResponse): boolean {
  const { data } = response
  return data === null || response.envelope_layout === 'object-flat' && typeof data === 'object'
    && Object.keys(data).every(key => key === 'code')
}
function readIdentity(value: unknown): number | null {
  try { return positiveInteger(value) }
  catch (_error) { return null } // The caller names the field that could not be read.
}
async function readBoard(client: JubianClient, scriptId: number, id: number): Promise<Row | null> {
  const response = await client.request({ method: 'GET', path: `/aigc/storyboard/${id}` })
  if (absentCard(response)) return null
  const board = row(response.data)
  const unreadable = ([['id', id], ['scriptId', scriptId]] as const)
    .filter(([field, expected]) => readIdentity(board[field]) !== expected).map(([field]) => field)
  if (unreadable.length > 0) {
    fail(`Storyboard ${id} readback: ${unreadable.join(', ')} missing or not matching; fields present: ${Object.keys(board).sort().join(', ') || 'none'}`)
  }
  return board
}
/** Inventory paging bounds for confirming a deletion when the card itself cannot be read. */
export interface DeletionInventoryLimits { pageSize: number; pageLimit: number }
/**
 * Read a card back after its deletion was sent. When the card read fails, a complete project inventory decides:
 * a card it no longer lists is deleted, a card it lists is still present; the card read's failure stays in the item.
 */
async function deletionReadback(client: JubianClient, scriptId: number, id: number, inventory: DeletionInventoryLimits): Promise<Row> {
  try {
    return { status: await readBoard(client, scriptId, id) === null ? 'deleted' : 'still_present' }
  } catch (error) {
    const code = error instanceof JubianError ? error.code : 'READBACK_FAILED'
    let rows: Row[]
    try { rows = await productionRows(client, scriptId, 'storyboard', inventory.pageSize, inventory.pageLimit) }
    catch (inventoryError) {
      return { status: 'unknown', error: code, error_detail: errorDetail(error), inventory_error_detail: errorDetail(inventoryError) }
    }
    return { status: rows.some(card => Number(card.id) === id) ? 'still_present' : 'deleted', readback: 'project_inventory',
      card_read_error: { code, detail: errorDetail(error) } }
  }
}
/** A card as inspected: the reviewed target, and the tasks in progress that keep it from being deleted. */
interface Inspection { target: Target; blocking: BlockingTask[] }
async function inspect(client: JubianClient, scriptId: number, id: number, taskScan: DeletionTaskScanOptions): Promise<Inspection> {
  const board = await readBoard(client, scriptId, id)
  if (board === null) return invalid(`Storyboard ${id} is absent; remove it from the inspection targets`)
  const tasks = await deletionTasks(client, scriptId, id, taskScan)
  const configValue = parsed(board.modelConfig)
  const config = configValue && typeof configValue === 'object' && !Array.isArray(configValue) ? row(configValue) : {}
  const materials = parsed(board.storyboardMaterialList)
  const evidence = taskEvidence(taskStates(tasks))
  const target: Target = { storyboard_id: id, snapshot_hash: stableSha256({ board: cardContent(board), tasks: evidence }),
    name: board.storyboardName ?? null, episode_id: board.episodeId ?? null,
    duration: config.duration ?? null, prompt: config.prompt ?? null,
    material_count: Array.isArray(materials) ? materials.length : materials === null || materials === undefined ? 0 : null,
    tasks: evidence, active_generation: evidence.some(task => ACTIVE_STATUSES.includes(task.status)),
    unverified_generation: unverifiedGeneration(evidence),
    has_generated_media: tasks.length > 0 || ['resultVideoUrl', 'videoUrl', 'tosVideoUrl'].some(key => Boolean(board[key])) }
  return { target, blocking: blockingTasks(tasks) }
}
/** A card's episode as the project inventory and the preview record it; a card outside any episode has `null`. */
function episodeKey(value: unknown): string { return value === undefined || value === null ? 'null' : scalarText(value) }
/** The project inventory's cards in the given episodes, by card identity, or why the inventory could not be read. */
type EpisodeCards = { cards: Map<number, Row> } | { error: string }
async function episodeCards(client: JubianClient, scriptId: number, episodes: ReadonlySet<string>,
  inventory: DeletionInventoryLimits): Promise<EpisodeCards> {
  try {
    const rows = await productionRows(client, scriptId, 'storyboard', inventory.pageSize, inventory.pageLimit)
    return { cards: new Map(rows.filter(card => episodes.has(episodeKey(card.episodeId))).map(card => [Number(card.id), card])) }
  } catch (error) { return { error: errorDetail(error) } }
}
/**
 * Compare the targets' episodes in the project inventory before and after the cards this call deleted: the count must drop
 * by exactly those cards plus any card created meanwhile, and none of them may still be listed. A card listed after but not
 * before is reported with the creation time and creator 剧变 recorded, so a card made during the deletion is not mistaken
 * for one that was not deleted.
 * @param before - The episodes' cards read before the first deletion of this call.
 * @param after - The same episodes read after the batch.
 * @param deleted - Cards this call deleted and confirmed absent.
 * @returns `consistent` or `inconsistent` with the counts, or `unavailable` with the inventory read failure.
 */
function inventoryCheck(before: EpisodeCards, after: EpisodeCards, deleted: readonly number[]): Row {
  if ('error' in before) return { status: 'unavailable', error_detail: before.error }
  if ('error' in after) return { status: 'unavailable', error_detail: after.error }
  const removed = deleted.filter(id => before.cards.has(id))
  const stillListed = removed.filter(id => after.cards.has(id))
  const created = [...after.cards.entries()].filter(([id]) => !before.cards.has(id)).map(([id, card]) => ({
    storyboard_id: id, episode_id: card.episodeId ?? null, created_at: card.createTime ?? null, created_by: card.createBy ?? null }))
  const consistent = stillListed.length === 0 && after.cards.size === before.cards.size - removed.length + created.length
  return { status: consistent ? 'consistent' : 'inconsistent', listed_before: before.cards.size, listed_after: after.cards.size,
    deleted: removed.length, ...(created.length === 0 ? {} : { created_after_delete: created }),
    ...(stillListed.length === 0 ? {} : { still_listed: stillListed }) }
}
function destination(root: string, fingerprint: string): string { return join(root, 'video_tasks', `${fingerprint}.storyboard-delete.prepared.json`) }
/** Hash only reviewed identity and content; reworded authorization stays in the plan, not its key. */
function digest(plan: Omit<Plan, 'fingerprint'>): string {
  return stableSha256({ version: plan.version, operation: plan.operation, script_id: plan.script_id,
    include_generated_media: plan.include_generated_media, targets: plan.targets })
}
function removalRequest(scriptId: number, target: Target): Row {
  return { storyboard_id: target.storyboard_id, script_id: scriptId, snapshot_hash: target.snapshot_hash }
}
function verifyClaim(record: { method: string; script_id: number | null; request_sha256: string }, scriptId: number, hash: string): void {
  if (record.method !== 'storyboard_remove' || record.script_id !== scriptId || record.request_sha256 !== hash) {
    fail('Deletion key belongs to another write')
  }
}
function parsePlan(value: unknown, maxItems: number): Plan {
  const valueRow = row(value)
  if (valueRow.version !== 1 || valueRow.operation !== 'storyboard_delete' || typeof valueRow.include_generated_media !== 'boolean') fail('Invalid deletion preview')
  const targets = need(valueRow.targets)
  if (!Array.isArray(targets)) return fail('Invalid deletion targets')
  const targetIds = ids(targets.map(target => row(target).storyboard_id), maxItems)
  if (targets.some((target, index) => row(target).storyboard_id !== targetIds[index])) fail('Deletion targets must be ordered')
  const plan: Omit<Plan, 'fingerprint'> = { version: 1, operation: 'storyboard_delete',
    script_id: positiveInteger(valueRow.script_id), delete_reason: text(valueRow.delete_reason, 'delete_reason'),
    authorization_basis: text(valueRow.authorization_basis, 'authorization_basis'), include_generated_media: valueRow.include_generated_media,
    targets: targets.map((raw) => {
      const target = row(raw)
      if (typeof target.snapshot_hash !== 'string' || !Array.isArray(target.tasks)
        || !Array.isArray(target.unverified_generation)
        || typeof target.active_generation !== 'boolean' || typeof target.has_generated_media !== 'boolean') fail('Invalid inspected target')
      return { storyboard_id: positiveInteger(target.storyboard_id), snapshot_hash: target.snapshot_hash,
        name: target.name, episode_id: target.episode_id, duration: target.duration, prompt: target.prompt,
        material_count: typeof target.material_count === 'number' ? target.material_count : null,
        tasks: target.tasks.map(parseTaskEvidence), active_generation: target.active_generation,
        unverified_generation: target.unverified_generation.map(parseUnverifiedTask),
        has_generated_media: target.has_generated_media }
    }) }
  const fingerprint = digest(plan)
  if (valueRow.fingerprint !== fingerprint) fail('Deletion preview fingerprint mismatch')
  return { ...plan, fingerprint }
}

/**
 * Explain the model's inspection required before an irreversible deletion.
 * @param value - Tool arguments observed by the pre-execute hook and the method.
 * @returns A denial reason for an unreviewed delete_apply, or undefined for other calls.
 */
export function deletionInspectionReason(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const args = value as Row
  if (args.method !== 'delete_apply') return undefined
  const missing = [
    typeof args.preview_path === 'string' && args.preview_path.trim() ? undefined : 'preview_path',
    Array.isArray(args.checked_storyboard_ids) && args.checked_storyboard_ids.length ? undefined : 'checked_storyboard_ids',
    typeof args.idempotency_key === 'string' && args.idempotency_key.trim() ? undefined : 'idempotency_key',
  ].filter((name): name is string => name !== undefined)
  if (!missing.length) return undefined
  return `删除检查：delete_apply 缺少 ${missing.join('、')}。先调用 delete_preview，核对每张卡的项目、分集、内容、素材和关联生成记录；`
    + '确认它们都在用户授权范围后，把 delete_preview 返回的 preview_path、全部目标 ID（checked_storyboard_ids）'
    + '和 fingerprint（作 idempotency_key）一起传给 delete_apply。'
}

/** What a preview shows for review; a deletion earlier in the same batch can change other fields of the remaining cards. */
function reviewed(target: Target): Omit<Target, 'snapshot_hash'> {
  const { snapshot_hash: _hash, ...shown } = target
  return shown
}

/** The provider's own words for an error, kept with its code so a skipped card says why. */
function errorDetail(error: unknown): string {
  return error instanceof JubianError ? error.detail ?? error.message : error instanceof Error ? error.message : String(error)
}

/** What a delete_apply result asks the model to do next, for a first call and for a retry of the same plan alike. */
const APPLY_NEXT = '删除以回读为准。同一 idempotency_key 再调用会接着处理这批卡：已经发过删除的卡只回读、不重发；没发过的卡照样逐张核对后再删。'
  + 'unknown 和 not_attempted 的卡用同一 key 再调用对账，不能换 key 重删；not_deleted（没能再次核对，见 error_detail）用同一 key 再调用会重新核对；'
  + 'stale（预览后内容变了）没有发删除请求，只对这些卡重新 delete_preview，核对后用新计划删除。'
  + 'inventory_check 比较这批卡所在分集删除前后的卡数：consistent 表示正好少了 deleted 张；'
  + 'created_after_delete 里的卡是这次删除开始之后才出现的新卡（created_at、created_by 是剧变记的创建时间和创建人），不是删除没生效，向用户说明。'

/**
 * Preview exact card deletion or apply a reviewed preview, with live readback.
 * A first apply compares every target with its full snapshot before the first deletion; a retry of the same plan skips that
 * comparison, reads back each card a request was already sent for and never sends it again, and checks and deletes each card
 * no request was sent for, exactly as a first apply does after its comparison. A lost response permits continuing only after
 * exact absence and the original unknown claim are both verified.
 * @param client - Transport for live card/task inspection and the provider's DELETE endpoint.
 * @param ledger - Records the plan and each deletion; a card's own record keeps its deletion to one request.
 * @param args - Project, exact target IDs, authorization and reviewed preview location.
 * @param limits - Deployment bounds shared with storyboard batches.
 * @param taskScan - Resolved bounds for complete fallback task inspections.
 * @param inventory - Paging bounds for the project inventory that settles a deletion readback when the card read fails and
 *   that the batch's before-and-after card count reads.
 * @returns Per-card inspection or removal results, including ambiguous response diagnostics.
 */
export async function storyboardDeleteMethod(client: JubianClient, ledger: JubianLedger, args: MethodArgs,
  limits: ImageBatchOptions, taskScan: DeletionTaskScanOptions, inventory: DeletionInventoryLimits): Promise<Row> {
  const reason = deletionInspectionReason(args)
  if (reason) invalid(reason)
  const scriptId = positiveInteger(need(args.script_id, 'script_id'))
  const binding = await validateProjectBinding(need(args.project_dir, 'project_dir'), scriptId)
  if (args.method === 'delete_preview') {
    const idsToInspect = ids(args.storyboard_ids, limits.maxItems)
    const unsigned: Omit<Plan, 'fingerprint'> = { version: 1, operation: 'storyboard_delete', script_id: scriptId,
      delete_reason: text(args.delete_reason, 'delete_reason'), authorization_basis: text(args.authorization_basis, 'authorization_basis'),
      include_generated_media: args.include_generated_media === true, targets: [] }
    const active: Row[] = []
    for (const id of idsToInspect) {
      const { target, blocking } = await inspect(client, scriptId, id, taskScan)
      unsigned.targets.push(target)
      if (blocking.length > 0) active.push({ storyboard_id: id, tasks: blocking })
    }
    const plan = { ...unsigned, fingerprint: digest(unsigned) }
    const path = destination(binding.project_root, plan.fingerprint)
    await atomicWriteJson(path, plan)
    const finished = plan.targets.filter(finishedVideo).map(target => target.storyboard_id)
    return { ...plan, preview_path: path, paid_requests: 0, status: 'inspection_required',
      requires_generated_authorization: plan.targets.some(target => target.has_generated_media) && !plan.include_generated_media,
      finished_video_storyboard_ids: finished, ...(active.length === 0 ? {} : { active_tasks: active }),
      next: (finished.length > 0
        ? `卡 ${finished.join('、')} 已经出过成片（finished_video_storyboard_ids）；删除前向用户点名这些卡，确认成片也不要了。`
        : '这些卡都没有成功出片的记录。')
        + '检查身份与完整内容是否就是用户要求删除的卡。关联生成媒体的删除需要用户授权该范围；运行中的任务不能删除'
        + (active.length === 0 ? '。' : '：active_tasks 列出每张卡还没结束的任务（任务号、类型、状态、创建时间），等它们结束后重新 delete_preview。')
        + '核对后用 delete_apply，checked_storyboard_ids=全部目标 ID，idempotency_key=fingerprint。' }
  }
  if (args.method !== 'delete_apply') invalid('Unknown storyboard deletion method')
  const key = requireKey(args.idempotency_key)
  const raw = await readPreparedJson(binding.project_root, key, need(args.preview_path, 'preview_path'), 'storyboard-delete')
  const plan = parsePlan(raw, limits.maxItems)
  if (plan.script_id !== scriptId || plan.fingerprint !== key) fail('Deletion project/path/key mismatch')
  if (stableSha256(ids(args.checked_storyboard_ids, limits.maxItems)) !== stableSha256(plan.targets.map(target => target.storyboard_id))) {
    invalid('删除检查：checked_storyboard_ids 必须包含已逐张 inspect 检查过的全部目标')
  }
  const prior = await ledger.find(key)
  const retry = prior !== undefined
  if (prior !== undefined) {
    verifyClaim(prior, scriptId, `sha256:${key}`)
  } else {
    for (const target of plan.targets) {
      const { target: live, blocking } = await inspect(client, scriptId, target.storyboard_id, taskScan)
      if (stableSha256(live) !== stableSha256(target)) fail(`Stale deletion preview: card ${target.storyboard_id} changed; inspect again`)
      if (live.active_generation) {
        invalid(`Card ${target.storyboard_id} has active generation: ${blocking.map(blockingText).join(', ')}. `
          + 'Its isGenerate flag is not the reason: 剧变 stores 1 on every card. Wait for these tasks to finish, then inspect again.')
      }
      if (live.unverified_generation.length) {
        const states = live.unverified_generation
          .map(task => `task ${task.id === null ? 'unknown' : String(task.id)} (provider status "${task.status}")`).join(', ')
        invalid(`Card ${target.storyboard_id} generation is unverified for ${states}; inspect again once the provider reports a known status`)
      }
      if (live.has_generated_media && !plan.include_generated_media) invalid('关联生成媒体未获得删除授权：preview 必须明确 include_generated_media 后重新检查')
    }
    const claim = await ledger.begin({ idempotencyKey: key, method: 'storyboard_remove', scriptId, requestSha256: `sha256:${key}` })
    if (claim.replayed) return storyboardDeleteMethod(client, ledger, args, limits, taskScan, inventory)
  }
  const episodes = new Set(plan.targets.map(target => episodeKey(target.episode_id)))
  const before = await episodeCards(client, scriptId, episodes, inventory)
  const items: Row[] = []
  // A first apply matched every target with its full snapshot above, before the first deletion. A card that changed since, or
  // cannot be inspected again, is skipped without a request and the batch goes on; only a sent deletion whose result is not
  // verified stops the cards after it. A retry reads back the cards an earlier call sent a request for.
  let stopped = false
  for (const target of plan.targets) {
    const recorded = retry ? await ledger.find(`${key}:${target.storyboard_id}`) : undefined
    if (recorded === undefined && stopped) {
      items.push({ storyboard_id: target.storyboard_id, status: 'not_attempted', verified_readback: false })
      continue
    }
    if (recorded !== undefined) {
      verifyClaim(recorded, scriptId, bodyHash(removalRequest(scriptId, target)))
      const { status, ...evidence } = await deletionReadback(client, scriptId, target.storyboard_id, inventory)
      items.push({ storyboard_id: target.storyboard_id, status, response_status: recorded.outcome ?? 'unknown',
        verified_readback: status === 'deleted', earlier_attempt: true, ...evidence })
      if (status !== 'deleted') stopped = true
      continue
    }
    const item: Row = { storyboard_id: target.storyboard_id, status: 'unknown', verified_readback: false }
    const dispatch = { started: false }
    let recordedAttempt = false
    try {
      const current = (await inspect(client, scriptId, target.storyboard_id, taskScan)).target
      if (stableSha256(reviewed(current)) !== stableSha256(reviewed(target))) {
        items.push({ ...item, status: 'stale' })
        continue
      }
      const result = await writeUnderLedger(client, ledger, `${key}:${target.storyboard_id}`, 'storyboard_remove',
        () => removalRequest(scriptId, target),
        () => { dispatch.started = true; return client.request({ method: 'DELETE', path: `/aigc/storyboard/${target.storyboard_id}` }) }, undefined,
        { scriptId, verifyReplayBody: true })
      item.response_status = result.outcome
      recordedAttempt = !result.replayed
      if (result.outcome !== 'accepted' || result.replayed) stopped = true
    } catch (error) {
      const code = error instanceof JubianError ? error.code : 'REQUEST_OR_READBACK_FAILED'
      if (!dispatch.started) {
        items.push({ ...item, status: 'not_deleted', error: code, error_detail: errorDetail(error) })
        continue
      }
      item.response_status = 'unknown'; item.error = code; stopped = true
      try {
        const record = await ledger.find(`${key}:${target.storyboard_id}`)
        if (record !== undefined) {
          verifyClaim(record, scriptId, bodyHash(removalRequest(scriptId, target)))
          recordedAttempt = record.outcome === 'unknown'
        }
      } catch (_error) { /* An unreadable claim cannot authorize continuing the reviewed batch. */ }
    }
    Object.assign(item, await deletionReadback(client, scriptId, target.storyboard_id, inventory))
    item.verified_readback = item.status === 'deleted'
    if (item.status !== 'deleted') stopped = true
    else if (recordedAttempt) stopped = false
    items.push(item)
  }
  const deletedNow = items.filter(item => item.status === 'deleted' && item.earlier_attempt !== true).map(item => Number(item.storyboard_id))
  const check = deletedNow.length === 0 ? undefined
    : inventoryCheck(before, await episodeCards(client, scriptId, episodes, inventory), deletedNow)
  return { status: items.every(item => item.status === 'deleted') ? 'deleted' : 'partial', replayed: retry, paid_requests: 0, items,
    ...(check === undefined ? {} : { inventory_check: check }), next: APPLY_NEXT }
}
