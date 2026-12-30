/** Validate the selected official Jubian reads and expose only bounded business evidence to the model. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'

/** Local read permissions. A server advertising more tools cannot enlarge this list. */
export const officialReadNames = [
  'get_balance', 'get_quota_user_available', 'list_quota_consumption',
  'list_workflow_projects', 'list_canvas_projects', 'get_script_detail', 'list_project_shares',
  'list_episodes', 'list_assets', 'list_materials', 'list_storyboards', 'list_storyboard_materials',
  'list_charge_standards', 'list_video_standards', 'query_task', 'query_task_sub_results',
  'list_storyboard_generated_videos',
] as const

type ReadName = typeof officialReadNames[number]
type Fields = Readonly<Record<string, unknown>>
type Row = Record<string, unknown>

const id = z.int().positive()
const count = z.int().nonnegative()
const page = { pageNum: id.optional(), pageSize: id.max(50).optional() }
const org = { companyId: id.optional(), mainDeptId: id.optional(), secondDeptId: id.optional() }
const taskStatus = z.enum(['queued', 'submit', 'noSubmit', 'running', 'downgrade', 'succeeded', 'failed',
  'retry', 'no_all_failed', 'cancelled', 'expired'])
const taskTypes = [1, 2, 3, 4, 10, 20, 30, 40, 50] as const
const ratio = z.enum(['1:1', '1:2', '3:4', '4:3', '16:9', '9:16', '3:2', '2:3', '21:9', 'adaptive'])
const filter = z.string().min(1).max(128).refine(value => value.trim().length > 0
  && !/[\p{Cc}\p{Cf}]|:\/\/|bearer\s|(?:^|\s)(?:sk-|api[-_ ]?key|token|secret|password|authorization)/iu.test(value))
const resolution = filter.regex(/^(?:[A-Za-z0-9_-]{1,24}|1\.5[Kk])$/u)
const modelId = filter.regex(/^[a-z0-9_-]+(?:\.[0-9][a-z0-9_-]*)*$/iu)
const shareMode = z.literal([1, 2])
const projects = z.strictObject({
  projectId: id.optional(), scriptName: filter.optional(), beginTime: z.iso.date().optional(),
  endTime: z.iso.date().optional(), ...page,
}).refine(({ beginTime, endTime }) => !beginTime || !endTime || beginTime <= endTime)
  .describe('Dates use YYYY-MM-DD. beginTime cannot follow endTime.')

const inputs = {
  get_balance: z.strictObject({}),
  get_quota_user_available: z.strictObject({ userId: id }),
  list_quota_consumption: z.strictObject({
    dimension: z.enum(['user', 'mainDept', 'secondDept', 'company']), ...org, userId: id.optional(), ...page,
  }).refine(args => args.dimension === 'user' || !(args.userId || args.pageNum || args.pageSize))
    .describe('Only dimension=user accepts userId, pageNum or pageSize.'),
  list_workflow_projects: projects,
  list_canvas_projects: projects,
  get_script_detail: z.strictObject({ scriptId: id }),
  list_project_shares: z.strictObject({ scriptId: id, shareTargetType: shareMode.optional() }),
  list_episodes: z.strictObject({ scriptId: id, episode: filter.optional(), ...page }),
  list_assets: z.strictObject({
    scriptId: id.optional(), source: z.enum(['script', 'library']).optional(), assetType: id.max(4).optional(),
    assetName: filter.optional(), ...page,
  }).refine(args => args.source === 'library' ? !args.scriptId : !!args.scriptId)
    .describe('For source=library omit scriptId. Otherwise scriptId is required.'),
  list_materials: z.strictObject({
    scriptId: id.optional(), assetId: id.optional(), assetType: id.max(3).optional(), isUsed: z.literal([0, 1]).optional(), ...page,
  }),
  list_storyboards: z.strictObject({
    scriptId: id, storyboardId: id.optional(), episodeId: id.optional(), storyboardName: filter.optional(),
  }).refine(args => !args.storyboardId || !(args.episodeId || args.storyboardName))
    .describe('For a single card supply storyboardId without episodeId or storyboardName.'),
  list_storyboard_materials: z.strictObject({ storyboardId: id }),
  list_charge_standards: z.strictObject({
    modelId: modelId.optional(), modelName: filter.optional(), modelType: z.literal([...taskTypes, 60]).optional(),
  }),
  list_video_standards: z.strictObject({
    standardId: id.optional(), modelId: modelId.optional(), ratio: ratio.optional(), resolution: resolution.optional(), ...page,
  }).refine(args => !!(args.modelId || args.standardId))
    .describe('Supply modelId or standardId. When both are present, standardId takes precedence.'),
  query_task: z.strictObject({
    taskId: id.optional(), taskName: filter.optional(), taskStatus: taskStatus.optional(), taskType: z.literal(taskTypes).optional(),
    scriptId: id.optional(), episodeId: id.optional(), ...org, creatorUserId: id.optional(), ...page,
  }),
  query_task_sub_results: z.strictObject({ taskId: id, taskStatus: taskStatus.optional() }),
  list_storyboard_generated_videos: z.strictObject({ storyboardId: id, scriptId: id.optional() }),
} satisfies Record<ReadName, z.ZodObject>

function readName(name: string): ReadName {
  const known = officialReadNames.find(value => value === name)
  if (!known) throw new HarnessError('Choose a supported read-only Jubian operation.', 'INVALID_ARGS')
  return known
}

type ReadField = { type: string; required: boolean; values?: (string | number)[] }

/**
 * Describe one local read without opening a connection or consulting account data. Conditional
 * requirements are listed separately from fields required on every request.
 * @param name - Exact name of a supported official read.
 * @returns A fresh list of filters, allowed values and conditional requirements.
 * @throws {HarnessError} INVALID_ARGS for an unsupported read, or JUBIAN_MCP_PROTOCOL for an unsupported field definition.
 */
export function describeOfficialRead(name: string): { name: string; fields: Record<string, ReadField>; constraints: string[] } {
  const operation = readName(name)
  const schema = z.toJSONSchema(inputs[operation], { io: 'input' })
  const fields: Record<string, ReadField> = {}
  const constraints = schema.description ? [schema.description] : []
  if (operation === 'query_task') {
    constraints.push('Supply both scriptId and taskId for a reported parent cost in CNY. Pending or unknown is never zero.')
  }
  for (const [key, field] of Object.entries(schema.properties ?? {})) {
    if (typeof field === 'boolean' || typeof field.type !== 'string') {
      throw new HarnessError('Unsupported Jubian read field.', 'JUBIAN_MCP_PROTOCOL')
    }
    const values = field.enum?.filter(item => typeof item === 'string' || typeof item === 'number')
    const type = field.type === 'number' && values?.every(Number.isSafeInteger) ? 'integer' : field.type
    fields[key] = { type, required: schema.required?.includes(key) ?? false, ...values ? { values } : {} }
    if (field.exclusiveMinimum === 0 && field.maximum !== undefined && field.maximum < Number.MAX_SAFE_INTEGER) {
      constraints.push(`Use 1 to ${field.maximum} for ${key}.`)
    }
  }
  return { name: operation, fields, constraints }
}

function record(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
}

/**
 * Select a read before resolving credentials. Reject unknown keys and integers that JSON would round.
 * @param name - Exact official operation.
 * @param args - Untrusted operation arguments.
 * @returns The validated operation with a fresh argument object for the MCP call.
 * @throws {HarnessError} INVALID_ARGS for writes, unknown operations or invalid filters.
 */
export function prepareOfficialRead(name: string, args: unknown): { name: string; args: Fields } {
  const input = inputs[readName(name)]
  const parsed = record(args) && Object.keys(args).every(key => Object.hasOwn(input.shape, key) && args[key] !== undefined)
    && input.safeParse(args)
  if (!parsed || !parsed.success) {
    throw new HarnessError('Check the required fields, supported filters and safe integer IDs for ' + name + '.', 'INVALID_ARGS')
  }
  return { name, args: parsed.data }
}

// Provider IDs can arrive as decimal strings, including values beyond Number.MAX_SAFE_INTEGER.
const wireId = z.union([id, z.string().regex(/^[1-9][0-9]{0,39}$/u)])
const amount = z.union([z.number().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  z.string().regex(/^-?\d{1,24}(?:\.\d{1,16})?$/u)])
const label = filter.max(72).regex(/^[\p{L}\p{N} _·（）()【】《》「」\-，！、。]+$/u)
  .refine(value => !/密钥|口令|密码|凭证|令牌|[a-z0-9_-]{28,}/iu.test(value))
const money = { availableAmount: amount, withholdAmount: amount, remainingAmount: amount }
// Only recognized currency units may include a slash. Other labels retain the normal text restrictions.
const billingUnit = z.union([label, count, z.enum(['元/张', '元/条', '元/秒', '元/百万tokens', '元/分钟(1系数)'])])
const project = { scriptName: label, episodeCount: count, storyboardTotal: count }
const location = { scriptId: wireId, episodeId: wireId, storyboardId: wireId }
const material = {
  assetId: wireId, assetMaterialId: wireId, storyboardMaterialId: wireId, materialId: wireId,
  materialType: z.union([count, z.enum(['image', 'audio', 'video'])]), sortOrder: count, isUsed: z.literal([0, 1]),
}
const saved = {
  standardId: wireId, modelId, videoStandardId: wireId, genType: count, genNum: id, ratio, resolution,
  duration: z.union([id, z.string().regex(/^[1-9][0-9]{0,12}$/u)]),
}
const task = { ...location, taskId: wireId, taskStatus, taskType: z.literal(taskTypes), modelId }
const result = { ...location, taskId: wireId, subTaskId: wireId, resultId: wireId, resultStatus: taskStatus }

type Rules = Record<string, z.ZodType>
interface View {
  collection?: string
  fields: Rules
  /** A recognizable record needs every required field and at least one identifying field, if specified. */
  required?: readonly string[]
  identify?: readonly string[]
}

const projectList = { collection: 'projects', fields: { projectId: wireId, ...project }, required: ['projectId'] }
const materialRows = { collection: 'materials', fields: material,
  identify: ['storyboardMaterialId', 'assetMaterialId', 'materialId', 'assetId'] }
const views: Record<ReadName, View> = {
  get_balance: { fields: money, identify: ['remainingAmount', 'availableAmount'] },
  get_quota_user_available: { fields: { availableAmount: amount }, required: ['availableAmount'] },
  list_quota_consumption: {
    collection: 'rows', fields: { ...money, totalAmount: amount, consumedAmount: amount },
    identify: ['availableAmount', 'remainingAmount', 'consumedAmount', 'totalAmount'],
  },
  list_workflow_projects: projectList,
  list_canvas_projects: projectList,
  get_script_detail: { fields: { ...project, scriptId: wireId, projectId: wireId }, identify: ['projectId', 'scriptId'] },
  list_project_shares: { collection: 'shares', fields: { shareType: shareMode, shareTargetType: shareMode },
    required: ['shareType', 'shareTargetType'] },
  list_episodes: { collection: 'episodes', fields: { episodeId: wireId, episodeCount: count }, required: ['episodeId'] },
  list_assets: { collection: 'assets', fields: { assetId: wireId, assetName: label, scriptId: wireId, assetType: id.max(4) },
    required: ['assetId'] },
  list_materials: materialRows,
  list_storyboards: { collection: 'storyboards', fields: { ...location, episodeCount: count, storyboardName: label, sortOrder: count },
    required: ['storyboardId', 'scriptId'] },
  list_storyboard_materials: materialRows,
  list_charge_standards: {
    collection: 'models', fields: { standardId: wireId, modelId, modelName: label, modelTypeDesc: label, platformName: label,
      unitPrice: amount.refine(n => Number(n) >= 0), unit: billingUnit, unitDivisor: amount.refine(n => Number(n) > 0) },
    required: ['standardId', 'modelId'],
  },
  list_video_standards: {
    collection: 'standards', fields: { videoStandardId: wireId, modelId, resolution, ratio,
      quality: z.enum(['low', 'medium', 'high']), width: id, height: id, frames: id },
    required: ['videoStandardId', 'modelId', 'resolution', 'ratio'] },
  query_task: { collection: 'tasks', fields: task, required: ['taskId'] },
  query_task_sub_results: { collection: 'subResults', fields: { ...task, ...result }, required: ['storyboardId'] },
  list_storyboard_generated_videos: { collection: 'videos', fields: { ...task, ...result }, required: ['taskId'] },
}

function pick(data: Fields, fields: Rules): Row {
  const output: Row = {}
  for (const [key, schema] of Object.entries(fields)) {
    if (!Object.hasOwn(data, key)) continue
    const field = schema.safeParse(data[key])
    if (field.success) output[key] = field.data
  }
  return output
}

function hasFields(row: Fields, view: View): boolean {
  return (!view.required || view.required.every(key => Object.hasOwn(row, key)))
    && (!view.identify || view.identify.some(key => Object.hasOwn(row, key)))
}

function savedConfig(raw: unknown): Row | undefined {
  let value: unknown = raw
  if (typeof raw === 'string' && raw.length <= 65_536) {
    try { value = JSON.parse(raw) }
    catch (error) {
      if (error instanceof SyntaxError) return undefined
      throw error
    }
  }
  if (!record(value) || rejectedOfficialRow(value)) return undefined
  const data = pick(value, saved)
  if (!Object.keys(data).length) return undefined
  if (Array.isArray(value.backupModelList)) data.backupModelCount = value.backupModelList.length
  return { ...data, hasPrompt: typeof value.prompt === 'string' && value.prompt.trim().length > 0 }
}

const ids = { taskId: wireId, subTaskId: wireId, resultId: wireId, ...location, projectId: wireId, assetId: wireId, standardId: wireId }
const rootIds: Partial<Record<ReadName, Rules>> = {
  list_video_standards: { modelId, standardId: wireId },
  list_episodes: { scriptId: wireId },
  list_storyboard_materials: { scriptId: wireId, storyboardId: wireId },
  list_storyboard_generated_videos: { scriptId: wireId, storyboardId: wireId },
  query_task: { taskId: wireId },
  query_task_sub_results: { taskId: wireId },
}
const paging = { total: count, pageNum: id, pageSize: id, pages: count, taskCount: count, resultCount: count }

function conflicts(row: Fields, scope: Fields): boolean {
  if (['modelId', 'ratio', 'resolution', 'shareTargetType', 'source', 'assetType', 'isUsed', 'modelType', 'taskType', 'taskStatus']
    .some(key => Object.hasOwn(scope, key) && Object.hasOwn(row, key) && row[key] !== scope[key])) return true
  return [...Object.keys(ids), 'userId', 'companyId', 'mainDeptId', 'secondDeptId', 'creatorUserId'].some(key =>
    Object.hasOwn(scope, key) && Object.hasOwn(row, key)
      && (!wireId.safeParse(row[key]).success || String(scope[key]) !== String(row[key])))
}

/**
 * Detect a rejected provider detail even if its enclosing response succeeded.
 * @param item - Unwrapped response or nested receipt row. No data is forwarded.
 * @returns Whether an explicit failure or an unknown success code prevents using this row.
 */
export function rejectedOfficialRow(item: Fields): boolean {
  return (item.error !== undefined && item.error !== null && item.error !== false)
    || (item.isError !== undefined && item.isError !== false) || (item.success !== undefined && item.success !== true)
    || (item.code !== undefined && ![0, 200, '0', '200'].some(code => item.code === code))
}

/**
 * Interpret explicit project restrictions consistently for quoted and ordinary changes.
 * @param item - Original project detail. Some provider versions omit permissions.
 * @param access - Reconciliation needs read access only, even after a project became read-only.
 * @returns Whether a required permission was denied or the supplied flag was ambiguous.
 */
export function deniedOfficialProjectAccess(item: Fields, access: 'read' | 'write'): boolean {
  const denied = (field: string) => Object.hasOwn(item, field)
    && item[field] !== true && item[field] !== 1 && item[field] !== '1'
  if (denied('canRead')) return true
  if (access === 'read') return false
  return denied('canEdit') || denied('canWrite') || (Object.hasOwn(item, 'readOnly')
    && item.readOnly !== false && item.readOnly !== 0 && item.readOnly !== '0')
}

/** A nonempty HTTPS reference proves neither download permission nor file contents. */
function hasFileReference(row: Fields): boolean {
  return ['resultUrl', 'tosUrl', 'videoUrl', 'tosVideoUrl', 'resultVideoUrl'].some((key) => {
    const value = row[key]
    if (typeof value !== 'string' || !value.startsWith('https://')) return false
    const url = URL.parse(value)
    return url !== null && !url.username && !url.password && url.pathname !== '/'
  })
}

function addDetails(name: ReadName, raw: Fields, row: Row, scope: Fields): boolean {
  let complete = true
  if (name === 'list_charge_standards') {
    return row.unitPrice !== undefined && row.unit !== undefined && row.unitDivisor !== undefined
  }
  if (name === 'list_storyboards') {
    const config = savedConfig(raw.modelConfig)
    row.modelConfig = config ?? null
    if (!config || config.backupModelCount
      || !['modelId', 'ratio', 'resolution', 'duration', 'genNum', 'genType'].every(key => Object.hasOwn(config, key))) {
      complete = false
    }
  }
  if (name === 'list_assets' || name === 'list_storyboards') {
    if (!Array.isArray(raw.materials)) return false
    const materials = raw.materials.slice(0, 12).flatMap((item) => {
      if (!record(item) || rejectedOfficialRow(item) || conflicts(item, scope)) return []
      const entry = pick(item, material)
      return hasFields(entry, materialRows) ? [entry] : []
    })
    row.materialCount = raw.materials.length
    row.materials = materials
    return complete && materials.length === raw.materials.length
      && (name !== 'list_assets' || materials.every(entry => entry.assetMaterialId !== undefined))
  }
  if (name === 'list_storyboard_materials') return row.storyboardMaterialId !== undefined
  if (name === 'query_task' || name === 'query_task_sub_results' || name === 'list_storyboard_generated_videos') {
    row.hasFileReference = hasFileReference(raw)
    if (Array.isArray(raw.results)) {
      const results = raw.results.slice(0, 12).flatMap((item) => {
        if (!record(item) || rejectedOfficialRow(item) || conflicts(item, scope)) return []
        const entry = pick(item, result)
        const reference = hasFileReference(item)
        if (!entry.resultStatus && !reference) return []
        if (!entry.resultStatus || (entry.resultStatus === 'succeeded' && !reference)
          || (row.taskStatus === 'succeeded' && entry.resultStatus !== 'succeeded')) complete = false
        return [{ ...entry, hasFileReference: reference }]
      })
      row.results = results
      row.resultCount = raw.results.length
      if (results.length !== raw.results.length) complete = false
      if (results.some(item => item.hasFileReference)) row.hasFileReference = true
    } else if (raw.results !== undefined) complete = false
    const status = row.taskStatus ?? row.resultStatus
    if (!status || (status === 'succeeded' && !row.hasFileReference)
      || (row.taskStatus === 'succeeded' && raw.resultStatus !== undefined && row.resultStatus !== 'succeeded')) complete = false
  }
  return complete
}

/** A final parent realCost is a provider observation in CNY. Neither a child nor a balance change can supply it. */
function addTaskCost(summary: Row, request: Fields, root: Fields, parent: Fields): void {
  // Require both IDs on the parent itself. Do not infer them from a page header or from a child.
  if (String(parent.taskId) !== String(request.taskId) || String(parent.scriptId) !== String(request.scriptId)
    || parent.subTaskId != null || parent.resultId != null
    || (root !== parent && (root.realCost !== undefined || root.results !== undefined || conflicts(root, parent)))
    || (root.hasMore !== undefined && root.hasMore !== false) || (root.pageSize !== undefined && !id.safeParse(root.pageSize).success)
    || [request.pageNum, root.pageNum, root.pages, root.total, root.taskCount].some(value => value !== undefined && value !== 1)) return
  const scope = { projectId: request.scriptId, taskId: request.taskId, scriptId: request.scriptId }
  for (const item of [root, parent]) {
    const alias = wireId.safeParse(item.id)
    if (conflicts(item, scope) || (item.taskStatus !== undefined && item.taskStatus !== parent.taskStatus)
      || (item.id !== undefined && (!alias.success || String(alias.data) !== String(request.taskId)))
      || (item.taskType !== undefined && item.taskType !== 1 && item.taskType !== 2)
      || [item.currency, item.unit].some(value => value !== undefined && value !== 'CNY' && value !== '元')) return
  }
  const status = taskStatus.safeParse(parent.taskStatus)
  if (!status.success) return
  if (!['succeeded', 'failed', 'no_all_failed', 'cancelled', 'expired'].includes(status.data)) {
    summary.providerCostStatus = 'pending'
    return
  }
  // Zero is also the provider's initial value. It cannot prove a free run, even on a failed task.
  const parsed = amount.safeParse(parent.realCost)
  if (!parsed.success) return
  const cny = String(parsed.data)
  if (!/^\d{1,24}(?:\.\d{1,16})?$/u.test(cny) || !/[1-9]/u.test(cny)) return
  summary.providerCostStatus = 'reported'
  summary.providerCostSource = 'query_task.realCost'
  summary.providerReportedCostCny = cny
}

/**
 * Retain only business fields from an unwrapped MCP response. The state measures how much of this page
 * was recognized. Even an observed task is not evidence of settlement, local files or creative approval.
 * @param name - Name of the operation that supplied the reply.
 * @param data - Provider data after MCP errors and business envelopes have been checked.
 * @param request - Validated arguments, used to reject conflicting IDs and retain the requested task ID.
 * @returns A bounded view with rows and evidence state. Empty and unrecognized responses carry no rows.
 * @throws {HarnessError} INVALID_ARGS if the requested operation is outside the read list.
 */
export function summarizeOfficialRead(name: string, data: unknown, request: Fields = {}): object {
  const operation = readName(name)
  const view = views[operation]
  const root = record(data) ? data : {}
  const summary: Row = { name: operation }
  if ((operation === 'query_task' || operation === 'query_task_sub_results') && wireId.safeParse(request.taskId).success) {
    summary.requestedTaskId = request.taskId
  }
  if (operation === 'list_charge_standards') summary.pricing = 'catalog_only'
  if (operation === 'list_quota_consumption') summary.pricing = 'quota_aggregate'
  if (operation === 'get_balance' || operation === 'get_quota_user_available') summary.pricing = 'balance_snapshot'
  if (operation === 'query_task' || operation === 'query_task_sub_results' || operation === 'list_storyboard_generated_videos') {
    summary.fileVerification = 'not_checked'
    summary.settlement = 'unverified'
  }
  const costRequested = operation === 'query_task' && id.safeParse(request.taskId).success && id.safeParse(request.scriptId).success
  if (costRequested) summary.providerCostStatus = 'unknown'
  const unknown = { ...summary, state: 'unrecognized', rows: [] }
  const filters = operation === 'list_assets' && request.scriptId !== undefined ? { source: 'script', ...request } : request
  if (conflicts(root, filters) || rejectedOfficialRow(root)) return unknown
  const direct = operation === 'query_task' && root.tasks === undefined && root.taskId !== undefined
  // The official task detail uses subTasks. Never merge it with a second, ambiguous result collection.
  const children = operation === 'query_task_sub_results' && Object.hasOwn(root, 'subTasks')
  if (children && (Object.hasOwn(root, 'subResults') || !wireId.safeParse(root.taskId).success)) return unknown
  const collection = children ? 'subTasks' : view.collection
  const source = collection && !direct ? (Array.isArray(data) ? data : root[collection]) : [data]
  if (!Array.isArray(source)) return unknown
  if (children && root.total !== undefined && root.total !== source.length) return unknown
  const identity = pick(root, rootIds[operation] ?? {})
  const scope = { ...filters, ...identity }
  // A model resolved by standardId owns every returned specification, even when modelId was omitted.
  if (operation === 'list_video_standards' && root.modelId !== undefined && identity.modelId === undefined) return unknown
  if (view.collection) Object.assign(summary, identity, pick(root, paging))
  // The history read has no paging. Contradictory totals cannot establish the absence of an accepted task.
  if (!source.length) {
    if (operation === 'list_storyboard_generated_videos'
      && [root.taskCount, root.resultCount].some(value => value !== undefined && value !== 0)) {
      return { ...summary, state: 'unrecognized', rows: [] }
    }
    return { ...summary, state: 'empty', rows: [] }
  }
  const rows: Row[] = []
  let partial = false
  let bytes = 0
  for (const raw of source.slice(0, 50)) {
    if (!record(raw) || rejectedOfficialRow(raw) || conflicts(raw, scope)) continue
    const row = pick(raw, view.fields)
    if (!hasFields(row, view)) continue
    if (operation === 'get_script_detail' && row.projectId !== undefined) {
      const project = wireId.safeParse(row.projectId)
      const script = wireId.safeParse(row.scriptId ?? request.scriptId ?? row.projectId)
      if (!project.success || !script.success || String(project.data) !== String(script.data)) continue
    }
    if (!addDetails(operation, raw, row, { ...scope, ...pick(row, ids) })) partial = true
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1
    if (bytes > 14_000) break
    rows.push(row)
  }
  if (!rows.length) return unknown
  if (costRequested && source.length === 1 && record(source[0])) addTaskCost(summary, request, root, source[0])
  const omitted = source.length - rows.length
  if (operation === 'list_storyboard_generated_videos') {
    const tasks = new Set(rows.map(row => String(row.taskId)))
    if ((root.taskCount !== undefined && root.taskCount !== tasks.size)
      || (root.resultCount !== undefined && root.resultCount !== source.length)) partial = true
  }
  return { ...summary, state: partial || omitted ? 'partial' : 'observed', rows, ...(omitted ? { omitted } : {}) }
}
