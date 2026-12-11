/**
 * The storyboard-native video flow: selection, free preparation and the one paid PUT.
 *
 * `jubian-api` decides *what* is allowed — the preview's shape, the fingerprint,
 * the claim rules. This module supplies the I/O around those decisions and keeps
 * three of them non-negotiable:
 *
 * - **Preparation never writes remotely.** It reads the live storyboard, the
 *   subject picker and the model catalogue, then writes one preview file into
 *   `<project>/video_tasks/`. No PUT, no task creation, no charge.
 * - **Submission is one PUT at most, ever.** The key is the preview's own
 *   fingerprint, so a preview can only ever cause one request, and a failed or
 *   ambiguous response is reconciled rather than retried.
 * - **Selection is free by construction.** Its body is always `isGenerate=0`,
 *   and the flow re-reads both the task list and the storyboard afterwards to
 *   prove that no task was created and that the saved order is the planned one.
 *
 * The task list is read as a complete, paged snapshot with drift and duplicate
 * detection: a partial list would make "no task appeared" an unsafe conclusion,
 * and that conclusion is what authorizes a paid PUT.
 */
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { promptRiskReview } from './prompt-risk.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'
import { readVideoSources, resolveVideoSourceOptions } from './video-sources.ts'
import type { VideoSourceOptions } from './video-sources.ts'
import type { CardCheck } from './card-reads.ts'
import { join, resolve, sep } from 'node:path'
import type { JubianClient, JubianLedger, JubianLedgerRecord, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { centsOf, checkBudget, JubianError } from '@deepseek-ai/dsh-jubian'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import {
  assertImageReferenceConsistency, buildNativeVideoPreview, buildSubjectSelection, childrenOf, classifyExistingNativeMatches,
  classifyNewNativeCandidates, isExplicitUnusedSubject, isRelatedTaskCandidate, matchesNativeEpisode, nativeEpisodeScope, nativeResultUrls,
  responseRecords, stableJson, stableSha256, submissionSemantics, storyboardMaterials, taskIdOf, taskSemanticFields, taskStatusOf,
  validateNativeVideoPreview, verifySubjectSelection, wireText,
  referenceAudioUrls, normalizedPrompt, resolveMaterialChannelIds, subjectIdentitySignature, substituteHttpSubjects,
} from '@deepseek-ai/dsh-jubian-api'
import type { HydratedTask, NativeClaim, NativeClaimExpectation, NativeEpisodeScope, NativeVideoPreview,
  PendingAudioMarker, SubjectIdentityItem, SubjectSelectionRequest } from '@deepseek-ai/dsh-jubian-api'
import { acceptedWriteResponse, bodyHash, checkedWriteBudget, estimatedCostReservation, need, recordedWriteBudget, requireKey, writeUnderLedger } from './write.ts'
import type { CostEstimate, WriteBudgetReceipt } from './write.ts'
import type { VideoModelOption } from './video-session-types.ts'
import { atomicWriteJson } from './json-file.ts'
import { readAccountFunds } from './account-funds.ts'
import { assertSelectionReady, clearReselection } from './reselection.ts'
import { reviewAssetReferences } from './asset-reference-review.ts'
export { atomicWriteJson } from './json-file.ts'

/** The provider's page cap for task and material listings. */
const MAX_PAGES = 20
/** Rows requested per task-list page. */
const TASK_PAGE_SIZE = 100
/** Rows requested per subject-material page. */
const SUBJECT_PAGE_SIZE = 100
/** Cap on related tasks hydrated from one snapshot, so reconciliation stays bounded. */
const MAX_HYDRATED_TASKS = 100

/** The project binding every prepared preview must satisfy. */
interface ProjectBinding { project_root: string; script_id: number }

/** The local configuration cannot establish the intended remote project. */
class JubianProjectBindingError extends HarnessError {
  constructor(detail: string) {
    super(`Muse 无法核对本地项目绑定: ${detail}`, 'PROJECT_BINDING_INVALID')
  }
}

/** Refuse one call whose input or provider state does not match the contract. */
function fail(): never { throw new JubianError('CONTRACT_CHANGED') }

/** Keep only SDK-redacted submission failures in the model-visible result. */
function submissionFailure(error: unknown): { code: string; message: string } {
  return error instanceof JubianError || (error instanceof HarnessError && error.code.startsWith('PRODUCTION_'))
    ? { code: error.code, message: error.message }
    : { code: 'UNEXPECTED_ERROR', message: 'Video submission failed' }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new JubianError('CONTRACT_CHANGED')
  return value as Record<string, unknown>
}

/**
 * Parse a positive safe integer from a number or a trimmed decimal digit string.
 * @param value - Untrusted input or provider field.
 * @returns The parsed positive integer.
 * @throws JubianError with CONTRACT_CHANGED when the value is not a positive safe integer.
 */
export function positiveInteger(value: unknown): number {
  const candidate = typeof value === 'string' && /^[0-9]+$/.test(value.trim()) ? Number(value.trim()) : value
  if (typeof candidate !== 'number' || !Number.isSafeInteger(candidate) || candidate < 1) {
    throw new JubianError('CONTRACT_CHANGED')
  }
  return candidate
}

/** The axes that identify the video option chosen in the Session. */
export type SelectedVideoOption = Pick<VideoModelOption, 'modelId' | 'platformId' | 'standardId' | 'resolution'>

function selectedModelReadback(storyboard: Record<string, unknown>, selection: SelectedVideoOption | undefined) {
  if (selection === undefined) return undefined
  const modelConfig = object(typeof storyboard.modelConfig === 'string'
    ? JSON.parse(storyboard.modelConfig) : storyboard.modelConfig)
  const expected = { modelId: selection.modelId, platformId: selection.platformId,
    standardId: String(selection.standardId), resolution: selection.resolution }
  const actual = {
    modelId: wireText(modelConfig.modelId),
    platformId: wireText(modelConfig.platformId),
    standardId: wireText(modelConfig.standardId),
    resolution: wireText(modelConfig.resolution),
    videoStandardId: wireText(modelConfig.videoStandardId) || wireText(modelConfig.modelVideoStandardId),
  }
  const fields = ['modelId', 'platformId', 'standardId', 'resolution'] as const
  const differingFields = fields.filter(field => expected[field] !== actual[field])
  return { status: differingFields.length === 0 ? 'matches_session' : 'differs_from_session',
    expected, actual, differing_fields: differingFields }
}

/**
 * Route the compatibility generate entry without creating another paid operation.
 * @param ledger - Durable operations whose original methods take precedence over new arguments.
 * @param args - Optional original key and native prepared-preview path.
 * @returns Historical read-only replay, native preparation, or native submission.
 * @throws JubianError when an explicit argument is invalid or its key belongs to another operation.
 */
export async function resolveGenerateMethod(ledger: JubianLedger, args: {
  idempotency_key?: unknown
  preview_path?: unknown
}): Promise<'legacy_replay' | 'prepare_video' | 'submit_video'> {
  if (args.idempotency_key !== undefined) {
    if (typeof args.idempotency_key !== 'string') throw new JubianError('INVALID_ARGUMENT', 'idempotency_key')
    const record = await ledger.find(requireKey(args.idempotency_key))
    if (record?.method === 'storyboard_generate') return 'legacy_replay'
    if (record && record.method !== 'storyboard_native_submit') throw new JubianError('CONTRACT_CHANGED')
    if (args.preview_path !== undefined && (typeof args.preview_path !== 'string' || !args.preview_path.trim())) {
      throw new JubianError('INVALID_ARGUMENT', 'preview_path')
    }
    if (record) return 'submit_video'
  }
  if (args.preview_path === undefined) return 'prepare_video'
  if (typeof args.preview_path !== 'string' || !args.preview_path.trim()) {
    throw new JubianError('INVALID_ARGUMENT', 'preview_path')
  }
  return 'submit_video'
}

/** Read one paged envelope, refusing a page whose rows cannot be listed. */
function pageOf(response: JubianResponse): { rows: Record<string, unknown>[]; total: number | null; hasMore: boolean | null } {
  const value = response.data
  // The transport unwraps a bare one-record array for singular endpoints.
  if (response.envelope_layout === 'array-single') {
    const record = object(value)
    if (!Object.hasOwn(record, 'rows') && !Object.hasOwn(record, 'list')) return { rows: [record], total: null, hasMore: null }
  }
  if (Array.isArray(value)) return { rows: value.map(object), total: null, hasMore: null }
  const record = object(value)
  const total = typeof record.total === 'number' && Number.isSafeInteger(record.total) ? record.total : null
  const hasMore = typeof record.hasMore === 'boolean' ? record.hasMore : null
  if (record.total != null && total === null) throw new JubianError('CONTRACT_CHANGED')
  const rows = record.rows ?? record.list
  if (!Array.isArray(rows)) throw new JubianError('CONTRACT_CHANGED')
  return { rows: rows.map(object), total, hasMore }
}

/** Terminal page-consistency verdict shared by the complete-inventory readers.
 * Completeness requires the declared total to equal the collected rows exactly;
 * otherwise a page must promise more rows and carry at least `minRows` of them.
 * @param page - The page just consumed.
 * @param collected - Rows accumulated so far.
 * @param knownTotal - Declared inventory total, when the provider exposes it.
 * @param minRows - Minimum rows a continuing page must carry.
 * @returns The collected rows once complete, else undefined to keep paging.
 */
function completeInventoryPage<T>(page: { rows: readonly unknown[]; hasMore: boolean | null },
  collected: T[], knownTotal: number | null, minRows: number): T[] | undefined {
  if (knownTotal !== null) {
    if (collected.length > knownTotal) throw new JubianError('CONTRACT_CHANGED')
    if (collected.length === knownTotal) {
      if (page.hasMore === true) throw new JubianError('CONTRACT_CHANGED')
      return collected
    }
    if (page.hasMore === false) throw new JubianError('CONTRACT_CHANGED')
    if (page.rows.length < minRows) throw new JubianError('CONTRACT_CHANGED')
  } else if (page.rows.length === 0) {
    return collected
  }
  return undefined
}

/** Parse one inventory page and cross-check its envelope against the declared total. */
function checkedInventoryPage(response: JubianResponse, knownTotal: number | null):
{ page: ReturnType<typeof pageOf>; knownTotal: number | null } {
  const page = pageOf(response)
  if (page.total !== null) {
    if (page.total < 0 || (knownTotal !== null && page.total !== knownTotal)) throw new JubianError('CONTRACT_CHANGED')
    knownTotal = page.total
  }
  if (page.hasMore === true && page.rows.length === 0) throw new JubianError('CONTRACT_CHANGED')
  return { page, knownTotal }
}

/**
 * Read every video task of one project as one complete snapshot.
 *
 * Page totals are cross-checked and duplicate stable ids are refused, because
 * the before/after id sets are the only boundary that can claim a task: an
 * incomplete list would turn "this task is new" into a guess. A selection audit
 * can count repeated same-page type-3 history rows toward the reported total,
 * since those rows cannot represent a generated video for the selection.
 * @param client - Jubian transport.
 * @param scriptId - Project id.
 * @param options - Cancellation or the free selection audit mode.
 * @returns Every task record the provider lists, in provider order.
 */
async function listAllVideoTasks(client: JubianClient, scriptId: number,
  options: { signal?: AbortSignal | undefined; selectionAudit?: true } = {}): Promise<Record<string, unknown>[]> {
  const { signal, selectionAudit } = options
  const collected: Record<string, unknown>[] = []
  const taskPages = new Map<string, number | null>()
  let knownTotal: number | null = null
  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum += 1) {
    signal?.throwIfAborted()
    const response = await client.request({ method: 'GET',
      path: `/admin/aigc/video/task/list?scriptId=${scriptId}&pageNum=${pageNum}&pageSize=${TASK_PAGE_SIZE}`
        + '&orderByColumn=createTime&orderBy=desc', ...(signal === undefined ? {} : { signal }) })
    const { page, knownTotal: pageTotal } = checkedInventoryPage(response, knownTotal)
    knownTotal = pageTotal
    for (const record of page.rows) {
      const taskId = taskIdOf(record)
      if (taskId === null) throw new JubianError('CONTRACT_CHANGED', 'Video task list contains a row without a stable ID')
      const historyPage = selectionAudit === true && page.total !== null
        && wireText(record.taskType) === '3' && wireText(record.scriptId) === String(scriptId) ? pageNum : null
      const previousPage = taskPages.get(taskId)
      if (previousPage !== undefined && (historyPage === null || previousPage !== historyPage)) {
        throw new JubianError('CONTRACT_CHANGED', selectionAudit
          ? `Duplicate video task ID on inventory page ${String(pageNum)}.` : undefined)
      }
      taskPages.set(taskId, historyPage)
      collected.push(record)
    }
    const complete = completeInventoryPage(page, collected, knownTotal, TASK_PAGE_SIZE)
    if (complete !== undefined) return complete
  }
  throw new JubianError('CONTRACT_CHANGED')
}

/** Read every child result of one task, in provider order. */
async function listSubtasks(client: JubianClient, taskId: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const children: Record<string, unknown>[] = []
  const seen = new Set<string>()
  let expectedTotal: number | null = null
  for (let pageNum = 1; pageNum <= MAX_PAGES; pageNum++) {
    const response = await client.request({ method: 'POST',
      path: `/admin/aigc/video/task/sub/list?pageNum=${pageNum}&pageSize=${TASK_PAGE_SIZE}`
        + '&orderByColumn=createTime&orderBy=desc',
      body: { aigcVideoTaskId: taskId }, ...(signal === undefined ? {} : { signal }) })
    const data = response.data
    const bare = data === null || (typeof data === 'object' && !Array.isArray(data)
      && !('rows' in data) && !('list' in data) && !('total' in data) && !('hasMore' in data))
    const page = bare ? { rows: responseRecords(data), total: null, hasMore: null } : pageOf(response)
    if (page.total !== null) {
      if (page.total < 0 || (expectedTotal !== null && page.total !== expectedTotal)) {
        throw new JubianError('CONTRACT_CHANGED', 'Video subtask total changed across pages')
      }
      expectedTotal = page.total
    }
    for (const child of page.rows) {
      const rawId = child.id ?? child.subTaskId
      const id = typeof rawId === 'number' || typeof rawId === 'string' ? wireText(rawId) : null
      if (!id?.trim() || seen.has(id)) {
        throw new JubianError('CONTRACT_CHANGED', 'Video subtask list lacks unique child IDs')
      }
      seen.add(id)
      children.push(child)
    }
    if (expectedTotal !== null) {
      if (children.length === expectedTotal && page.hasMore !== true) return children
      if (children.length >= expectedTotal || page.hasMore === false || page.rows.length === 0) {
        throw new JubianError('CONTRACT_CHANGED', 'Video subtask pages do not match their total')
      }
    } else if (page.hasMore === false || (page.hasMore === null && page.rows.length < TASK_PAGE_SIZE)) {
      return children
    } else if (page.rows.length === 0) {
      throw new JubianError('CONTRACT_CHANGED', 'Video subtask page is empty before the last page')
    }
  }
  throw new JubianError('CONTRACT_CHANGED', 'Video subtask list exceeded its page limit')
}

/** Read every active subject-setting row of one project as one complete snapshot. */
async function listAllSubjectMaterials(client: JubianClient, scriptId: number): Promise<Record<string, unknown>[]> {
  const collected: Record<string, unknown>[] = []
  const seenIds = new Set<string>()
  let knownTotal: number | null = null
  for (let pageNumber = 1; pageNumber <= MAX_PAGES; pageNumber += 1) {
    const response = await client.request({ method: 'GET',
      path: `/aigc/material/list?scriptId=${scriptId}&isUsed=1&pageNum=${pageNumber}`
        + `&pageNumber=${pageNumber}&pageSize=${SUBJECT_PAGE_SIZE}` })
    const { page, knownTotal: pageTotal } = checkedInventoryPage(response, knownTotal)
    knownTotal = pageTotal
    for (const row of page.rows) {
      const rawId = row.id ?? row.materialId
      const id = typeof rawId === 'string' ? rawId.trim()
        : typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : ''
      if (!id || seenIds.has(id)) {
        throw new JubianError('CONTRACT_CHANGED', 'Subject inventory lacks unique material identity')
      }
      seenIds.add(id)
    }
    collected.push(...page.rows)
    const complete = completeInventoryPage(page, collected, knownTotal, 1)
    if (complete !== undefined) return complete
  }
  throw new JubianError('CONTRACT_CHANGED')
}

/** Read one task's detail, refusing an unreadable body. */
async function taskDetail(client: JubianClient, taskId: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const response = await client.request({ method: 'GET', path: `/admin/aigc/video/task/${taskId}`, ...(signal === undefined ? {} : { signal }) })
  return object(response.data)
}

/** Read one parent asset, refusing a body that does not state the requested id. */
async function parentAsset(client: JubianClient, requested: string): Promise<Record<string, unknown>> {
  const response = await client.request({ method: 'GET', path: `/aigc/asset/${requested}` })
  const asset = object(response.data)
  if (wireText(asset.id) !== requested) throw new JubianError('CONTRACT_CHANGED')
  return asset
}

/** Keep the failed read and its numeric remote code without exposing provider text. */
async function preflightRead<T>(stage: string, read: () => Promise<T>): Promise<T> {
  try { return await read() }
  catch (error) {
    if (!(error instanceof JubianError)) throw error
    const applicationCode = /unmapped envelope code ([0-9]+)/u.exec(error.detail ?? '')?.[1]
    const httpStatus = /^HTTP ([0-9]+)$/u.exec(error.detail ?? '')?.[1]
    throw new JubianError(error.code, `prepare_video stage=${stage}`
      + (applicationCode === undefined ? '' : `; remote_code=${applicationCode}`)
      + (httpStatus === undefined ? '' : `; http_status=${httpStatus}`)
      + '; paid_request_sent=false; inspect the live storyboard and official assets')
  }
}

/** Resolve only a positive numeric parent identity; local subject IDs are never asset paths. */
function numericParentId(value: unknown): string | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[0-9]+$/u.test(value.trim()))) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 ? String(parsed) : null
}

/** Read the live storyboard snapshot, refusing a body that is not the requested storyboard. */
async function storyboardSnapshot(client: JubianClient, storyboardId: number): Promise<Record<string, unknown>> {
  const storyboard = object((await client.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}` })).data)
  if (positiveInteger(storyboard.id) !== storyboardId) throw new JubianError('CONTRACT_CHANGED')
  return storyboard
}

/**
 * Load the trusted inputs a native preview is built from.
 *
 * Every image is resolved to exactly one active subject-setting row
 * and one parent asset in the same project, and the asset's official URL must
 * equal the row's: these are the identities the paid PUT will translate, so a
 * field that disagrees is refused while the call is still free. Uploaded audio
 * remains a file reference and has no character-image parent to resolve.
 * @param client - Jubian transport.
 * @param storyboardId - The storyboard to prepare.
 * @returns The live storyboard and its uniquely keyed, enriched parent assets.
 */
async function loadLiveInputs(client: JubianClient, storyboardId: number):
Promise<{ storyboard: Record<string, unknown>; assets: Record<string, unknown>[] }> {
  const storyboard = await preflightRead('storyboard_read', () => storyboardSnapshot(client, storyboardId))
  assertImageReferenceConsistency(storyboard)
  const scriptId = positiveInteger(storyboard.scriptId)
  const { materials } = storyboardMaterials(storyboard)
  let rows: Record<string, unknown>[] | undefined
  let resolved = false
  const orderedMaterials = materials.map(material => ({ ...material }))
  for (const [index, material] of orderedMaterials.entries()) {
    if (material.materialType === 'audio' || numericParentId(material.materialAssetId) !== null) continue
    rows ??= await preflightRead('subject_list_read', () => listAllSubjectMaterials(client, scriptId))
    const localId = wireText(material.assetId)
    const matches = rows.filter(row => localId !== null && localId.trim() !== ''
      && wireText(row.hsAssetId) === localId && row.assetUrl === material.materialUrl
      && numericParentId(row.assetId) !== null && numericParentId(row.scriptId) === String(scriptId)
      && ((typeof row.isUsed === 'number' && row.isUsed === 1)
        || (typeof row.isUsed === 'string' && row.isUsed.trim() === '1'))
      && (wireText(row.hsAssetStatus) ?? '').trim().toLowerCase() === 'active')
    const [match] = matches
    if (matches.length !== 1 || match === undefined) throw new JubianError('CONTRACT_CHANGED',
      `prepare_video stage=subject_identity; image_index=${index + 1}; materialAssetId has no unique active official mapping; `
      + 'inspect the saved subject selection manually; paid_request_sent=false')
    material.materialAssetId = Number(match.assetId)
    resolved = true
  }
  const byId = new Map<string, Record<string, unknown>>()
  for (const material of orderedMaterials) {
    if (material.materialType === 'audio') continue
    // The resolution pass accepts only positive numeric parents or replaces them from an official row.
    const key = String(Number(material.materialAssetId))
    let asset = byId.get(key)
    if (asset === undefined) {
      asset = await preflightRead('parent_asset_read', () => parentAsset(client, key))
      if (positiveInteger(asset.scriptId) !== scriptId) throw new JubianError('CONTRACT_CHANGED')
      byId.set(key, asset)
    }
  }
  rows ??= await preflightRead('subject_list_read', () => listAllSubjectMaterials(client, scriptId))
  const rowsByParent = new Map<string, Record<string, unknown>[]>()
  for (const row of rows) {
    if (isExplicitUnusedSubject(row.isUsed)) continue
    const parent = wireText(row.assetId)
    if (parent === null || parent === '') continue
    if (!byId.has(parent)) continue
    rowsByParent.set(parent, [...(rowsByParent.get(parent) ?? []), row])
  }
  const trustedParents = new Map<string, string>()
  for (const [parentId, asset] of byId) {
    const matches = rowsByParent.get(parentId) ?? []
    if (matches.length !== 1) fail()
    const row = matches[0] as Record<string, unknown>
    if (positiveInteger(row.scriptId) !== scriptId) throw new JubianError('CONTRACT_CHANGED')
    const isUsed = row.isUsed
    const strictlyUsed = (typeof isUsed === 'number' && isUsed === 1) || (typeof isUsed === 'string' && isUsed.trim() === '1')
    if (!strictlyUsed || (wireText(row.hsAssetStatus) ?? '').trim().toLowerCase() !== 'active') {
      throw new JubianError('CONTRACT_CHANGED')
    }
    const trusted = typeof row.hsAssetId === 'string' ? row.hsAssetId.trim()
      : typeof row.hsAssetId === 'number' && row.hsAssetId > 0 ? row.hsAssetId : null
    const rowUrl = typeof row.assetUrl === 'string' ? row.assetUrl : null
    const parentUrl = typeof asset.url === 'string' ? asset.url
      : typeof asset.assetUrl === 'string' ? asset.assetUrl : null
    if (trusted === null || trusted === '' || rowUrl === null || rowUrl !== parentUrl) {
      throw new JubianError('CONTRACT_CHANGED')
    }
    const trustedKey = `t:${String(trusted)}`
    const existing = trustedParents.get(trustedKey)
    if (existing !== undefined && existing !== parentId) throw new JubianError('CONTRACT_CHANGED')
    trustedParents.set(trustedKey, parentId)
    asset.official = true
    asset.asset_status = 'confirmed'
    asset.asset_confirmation = 'verified'
    asset.hsAssetId = trusted
    asset.hsAssetStatus = row.hsAssetStatus
    asset.isUsed = row.isUsed
    asset.assetUrl = rowUrl
    Object.assign(asset, resolveMaterialChannelIds(row, asset,
      `资产 ${parentId}「${wireText(row.assetName) ?? ''}」`))
  }
  return { storyboard: resolved ? { ...storyboard, storyboardMaterialList: orderedMaterials } : storyboard,
    assets: [...byId.values()] }
}

/** The live catalogue of video-generation models. */
async function videoCatalogue(client: JubianClient): Promise<unknown> {
  const response = await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })
  if (response.envelope_layout !== 'array-single') return response.data
  const record = object(response.data)
  return Object.hasOwn(record, 'rows') || Object.hasOwn(record, 'list') ? record : [record]
}

/** Build a read-only preview, retaining the pure builder's package-authored validation details. */
async function livePreview(client: JubianClient, storyboardId: number, createdAt: string):
Promise<NativeVideoPreview> {
  let inputs: Awaited<ReturnType<typeof loadLiveInputs>>
  try { inputs = await loadLiveInputs(client, storyboardId) }
  catch (error) {
    if (!(error instanceof JubianError) || error.detail?.includes('stage=')
      || error.detail?.startsWith('IMAGE_REFERENCE_CONFLICT:')) throw error
    throw new JubianError(error.code, 'prepare_video stage=subject_validation; paid_request_sent=false; '
      + (error.detail === undefined ? 'check subject identity, project, active status and official image URL' : error.detail))
  }
  const { storyboard, assets } = inputs
  const models = await preflightRead('model_catalogue_read', () => videoCatalogue(client))
  try { return buildNativeVideoPreview({ storyboard, assets, models, createdAt }) }
  catch (error) {
    if (!(error instanceof JubianError) || error.code === 'INVALID_ARGUMENT'
      || error.detail?.startsWith('IMAGE_REFERENCE_CONFLICT:')) throw error
    throw new JubianError(error.code, 'prepare_video stage=preview_validation; paid_request_sent=false; '
      + (error.detail ?? 'check official materials and the saved ratio, model and duration'))
  }
}

/**
 * The refusal for a prepared preview whose card now builds a different submission.
 * @param prepared - The preview being submitted.
 * @param live - The preview rebuilt from the card, its materials and the model catalogue as they read now.
 * @returns A `CONTRACT_CHANGED` error that names the card, the changed fields and the recovery.
 */
function stalePreview(prepared: NativeVideoPreview, live: NativeVideoPreview): JubianError {
  const fields = changedFields(object(submissionSemantics(prepared.payload)), object(submissionSemantics(live.payload)))
  return new JubianError('CONTRACT_CHANGED', `stale video preview for storyboard ${prepared.storyboardId}: `
    + `the card now builds a different submission than prepare_video recorded at ${prepared.createdAt}`
    + ` (changed: ${fields.length > 0 ? fields.join(', ') : 'payload'}); paid_request_sent=false. `
    + 'A preview is not tied to a conversation; it goes stale when the card prompt or settings, its bound materials '
    + 'or the model catalogue change after prepare_video. Run prepare_video for this card again in the submitting conversation, '
    + 'check the new preview and price, then submit with the new preview_path and idempotency_key; retrying the old preview fails the same way.')
}

/**
 * Name the top-level submission fields that differ, and the `modelConfig` keys one level down.
 * @param before - The prepared submission semantics.
 * @param after - The live submission semantics.
 * @param prefix - Parent field name for nested keys.
 * @returns Sorted dotted field names.
 */
function changedFields(before: Record<string, unknown>, after: Record<string, unknown>, prefix = ''): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((key) => {
    if (stableJson(before[key]) === stableJson(after[key])) return []
    const nested = prefix === '' && key === 'modelConfig' ? [configObject(before[key]), configObject(after[key])] : []
    return nested[0] && nested[1] ? changedFields(nested[0], nested[1], `${key}.`) : [`${prefix}${key}`]
  })
}

/**
 * Read a `modelConfig` value, which the provider stores as a JSON string, as an object.
 * @param value - The stored value.
 * @returns The object, or undefined when the value is not a JSON object.
 */
function configObject(value: unknown): Record<string, unknown> | undefined {
  let parsed = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) } catch (error) {
      // An unparseable config is reported as the whole `modelConfig` field.
      void error
      return undefined
    }
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined
}

/** Whether one task record names this storyboard in its own `storyboardId` field. */
function statesStoryboard(record: Record<string, unknown>, storyboardId: number): boolean {
  return wireText(taskSemanticFields(record).storyboardId) === String(storyboardId)
}

/** Complete episode axes conflict when only one of the ID and number matches. */
function conflictingEpisode(actual: NativeEpisodeScope, expected: NativeEpisodeScope): boolean {
  return actual.episodeId !== null && expected.episodeId !== null
    && actual.episodeCount != null && expected.episodeCount != null
    && (actual.episodeId === expected.episodeId) !== (actual.episodeCount === expected.episodeCount)
}

/** Only task/project-correlated evidence can establish another storyboard. */
function belongsToAnotherStoryboard(task: Record<string, unknown>, children: Record<string, unknown>[],
  taskId: string, scriptId: number, storyboardId: number): boolean {
  const matches = (value: unknown, expected: string) => value == null || value === '' || wireText(value) === expected
  const project = String(scriptId)
  if (![task.id, task.taskId, task.aigcVideoTaskId].every(value => matches(value, taskId))
    || !matches(task.scriptId, project)
    || children.some(child => !matches(child.aigcVideoTaskId, taskId) || !matches(child.scriptId, project))) return false
  const different = (value: unknown) => value != null && value !== '' && positiveInteger(value) !== storyboardId
  return different(task.storyboardId) || (children.length > 0 && children.every(child => different(child.storyboardId)))
}

/** Report only task identity and validated episode axes; this read never authorizes a replacement PUT. */
function episodeConflict(taskId: string, storyboardId: number, actual: NativeEpisodeScope,
  expected: NativeEpisodeScope, ownership: 'same_storyboard' | 'unverified'): never {
  throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID', `VIDEO_EPISODE_CONFLICT: task_id=${taskId}; storyboard_id=${storyboardId}; `
    + `ownership=${ownership}; task_episode_id=${actual.episodeId}; task_episode_count=${actual.episodeCount ?? null}; `
    + `preview_episode_id=${expected.episodeId}; preview_episode_count=${expected.episodeCount ?? null}; `
    + 'read_only=true; reconcile task ownership before submitting; keep the original preview and key.')
}

/**
 * Hydrate every task of one snapshot that is provably this storyboard's.
 *
 * A project holds the tasks of every storyboard it ever submitted, and most task rows
 * state no `storyboardId`. Such a row is this storyboard's only when its detail or one
 * child result names this storyboard. Conflicting episode axes require confirmed
 * ownership before exclusion; missing ownership remains blocked. All retained rows
 * count toward the hydration limit, including unresolved episode conflicts.
 * @param client - Jubian transport.
 * @param records - A complete task snapshot.
 * @param scriptId - Project id.
 * @param storyboardId - Storyboard id.
 * @param episode - Frozen episode ID and number; only explicit differences exclude tasks before the cap.
 * @param signal - Optional cancellation of reconciliation reads.
 * @returns One hydrated entry per provably related task, each with its storyboard-matching children.
 */
async function hydrateRelated(client: JubianClient, records: Record<string, unknown>[],
  scriptId: number, storyboardId: number, episode: NativeEpisodeScope, signal?: AbortSignal): Promise<HydratedTask[]> {
  const related = records.filter(record => isRelatedTaskCandidate(record, scriptId, storyboardId)).flatMap((record) => {
    const scope = nativeEpisodeScope(record), conflict = conflictingEpisode(scope, episode)
    return statesStoryboard(record, storyboardId) || conflict || matchesNativeEpisode({ ...scope }, episode)
      ? [{ record, scope, conflict }] : []
  })
  if (related.length > MAX_HYDRATED_TASKS) throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID',
    `VIDEO_TASK_SCAN_LIMIT: storyboard ${storyboardId} has ${related.length} candidate tasks after episode filtering (limit ${MAX_HYDRATED_TASKS}; episodeId=${episode.episodeId}, episodeCount=${episode.episodeCount ?? null}). Reconcile task ownership or repair missing episode fields before submitting. This check is read-only; keep the original preview and key.`)
  const hydrated: HydratedTask[] = []
  for (const { record, scope, conflict } of related) {
    const taskId = taskIdOf(record) as string
    signal?.throwIfAborted()
    const task = await taskDetail(client, taskId, signal)
    const allChildren = await listSubtasks(client, taskId, signal), children = childrenOf(allChildren, storyboardId)
    if (children.length === 0 && !statesStoryboard(record, storyboardId) && !statesStoryboard(task, storyboardId)) {
      if (conflict && !belongsToAnotherStoryboard(task, allChildren, taskId, scriptId, storyboardId)) {
        episodeConflict(taskId, storyboardId, scope, episode, 'unverified')
      }
      continue
    }
    for (const actual of [scope, nativeEpisodeScope(task)]) {
      if (conflictingEpisode(actual, episode) || !matchesNativeEpisode({ ...actual }, episode)) {
        episodeConflict(taskId, storyboardId, actual, episode, 'same_storyboard')
      }
    }
    hydrated.push({ taskId, task, children })
  }
  return hydrated
}

/** Read the ordered trusted identity a preview claims. */
function expectedIdentity(preview: NativeVideoPreview): SubjectIdentityItem[] {
  return subjectIdentitySignature(preview.assetSummary.orderedAssets)
}

/** Read the validated preview's serialized model selectors and required prompt. */
function expectationOf(preview: NativeVideoPreview, beforeTaskIds: string[]): NativeClaimExpectation {
  const modelConfig = preview.payload.modelConfig
  if (typeof modelConfig !== 'string') throw new JubianError('CONTRACT_CHANGED')
  const config = JSON.parse(modelConfig) as Record<string, unknown>
  const fields = ['platformId', 'modelId', 'standardId', 'genType', 'modelGenerationTypeId', 'videoStandardId',
    'duration', 'ratio', 'resolution', 'genNum'] as const
  const expectedModel = fields.map((field): [string, string] => [field, String(config[field])])
  const prompt = config.prompt
  if (typeof prompt !== 'string' || !prompt) throw new JubianError('CONTRACT_CHANGED')
  return { scriptId: preview.scriptId, storyboardId: preview.storyboardId,
    ...nativeEpisodeScope(preview.payload),
    expectedIdentity: expectedIdentity(preview), expectedModel, expectedPrompt: normalizedPrompt(prompt),
    expectedAudioUrls: referenceAudioUrls(storyboardMaterials(preview.payload).materials),
    beforeTaskIds }
}

interface VideoClaimReport extends Record<string, unknown> {
  status: 'submitted' | 'subject_identity_lost' | 'reconcile_conflict' | 'reconcile_required'
  task_id: string | null
}

/**
 * Attach the task a submission claimed to its ledger record, so a later read of the task row settles it at the actual charge.
 * @param ledger - The write-path ledger.
 * @param key - The submission's idempotency key.
 * @param report - The claim verdict; only `submitted` names this submission's own task.
 */
async function linkClaimedTask(ledger: JubianLedger, key: string,
  report: { status: string; task_id: string | null }): Promise<void> {
  if (report.status === 'submitted') await ledger.linkTasks(key, [positiveInteger(report.task_id)])
}

/** Turn one claim into the model-facing status plus the reconciliation guidance it earns. */
function claimReport(claim: NativeClaim): VideoClaimReport {
  if (claim.status === 'matched') {
    const urls = nativeResultUrls([claim.task, claim.child])
    return { status: 'submitted', task_id: claim.taskId, task_status: taskStatusOf(claim.task, claim.child) || null,
      result_urls: urls,
      next: '任务已由这一次 storyboard PUT 创建，子项身份完整。生成是异步的，不要在这里等待——'
        + '稍后用 jubian_video subtasks 回读该任务（可带 delivery_resolution）。' }
  }
  if (claim.status === 'subject_identity_lost') {
    return { status: 'subject_identity_lost', task_id: claim.taskId,
      next: '子项缺少 assetId/materialName/imageUrl：终态，不要重放提交、不要改用 direct POST。人工核对。' }
  }
  if (claim.status === 'reconcile_conflict') {
    return { status: 'reconcile_conflict', task_id: null,
      next: '出现多个候选或证据不完整：只做对账，不要再次提交同一个 preview，也不要新建卡重提；把情况告诉用户。' }
  }
  return { status: 'reconcile_required', task_id: null,
    next: '本次 PUT 之后还没有看到唯一的新任务。用同一个 preview 和同一个 idempotency_key 再调一次 submit_video'
      + '（只会重新对账，绝不会再发 PUT），或用 jubian_video tasks/subtasks 回读。' }
}

/**
 * Read `project_config.json` and bind it to the live project id.
 * @param projectDir - The project directory the preview will be written into.
 * @param scriptId - The live storyboard's project id.
 * @returns The resolved project root and the configured project id.
 * @throws {JubianProjectBindingError} `PROJECT_BINDING_INVALID` for local configuration failures.
 * @throws {JubianError} `CONTRACT_CHANGED` for an invalid target ID.
 */
export async function validateProjectBinding(projectDir: string, scriptId: unknown): Promise<ProjectBinding> {
  const projectRoot = resolve(projectDir)
  let text: string
  try {
    text = await readFile(join(projectRoot, 'project_config.json'), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new JubianProjectBindingError('未找到 project_config.json。请打开包含该文件的原项目目录。')
    }
    throw new JubianProjectBindingError('无法读取 project_config.json。请检查它是否为可读文件。')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/u, ''))
  } catch (_error) {
    throw new JubianProjectBindingError('project_config.json 不是有效的 JSON。请核对原项目的配置文件。')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new JubianProjectBindingError('project_config.json 必须是 JSON 对象。请核对原项目的配置文件。')
  }
  if (!('jubian_script_id' in parsed)) {
    throw new JubianProjectBindingError('project_config.json 缺少 jubian_script_id。请核对原项目的配置文件。')
  }
  let configured: number
  try {
    configured = positiveInteger(parsed.jubian_script_id)
  } catch (_error) {
    throw new JubianProjectBindingError('project_config.json 的 jubian_script_id 必须是正整数。请核对原项目的配置文件。')
  }
  if (configured !== positiveInteger(scriptId)) {
    throw new JubianProjectBindingError('project_config.json 的 jubian_script_id 与目标剧变项目不符。请打开和目标匹配的项目目录。')
  }
  return { project_root: projectRoot, script_id: configured }
}

/** Resolve the project root that owns one prepared preview. */
function projectRootOfPreview(previewPath: string): string {
  const segments = resolve(previewPath).split(sep)
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    if (segments[index] === 'video_tasks') return segments.slice(0, index).join(sep)
  }
  throw new JubianError('CONTRACT_CHANGED')
}

function stateRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** A directory link must not hide the hold from either project that owns the preview. */
async function assertNoEpisodePaidHold(previewPath: string, preview: NativeVideoPreview): Promise<void> {
  const requestedRoot = projectRootOfPreview(previewPath)
  await assertProjectNoEpisodePaidHold(requestedRoot, preview)
  const physicalRoot = projectRootOfPreview(await realpath(previewPath))
  if (physicalRoot !== requestedRoot) {
    await validateProjectBinding(physicalRoot, preview.scriptId)
    await assertProjectNoEpisodePaidHold(physicalRoot, preview)
  }
}

async function assertProjectNoEpisodePaidHold(projectRoot: string, preview: NativeVideoPreview): Promise<void> {
  const unreadable = () => new JubianError('CONTRACT_CHANGED', 'EPISODE_STATE_UNREADABLE：无法核对本项目的 pipeline_state.json。请先恢复状态文件，再提交新付费视频。')
  let text: string
  try {
    text = await readFile(join(projectRoot, 'pipeline_state.json'), 'utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw unreadable()
  }
  let state: Record<string, unknown> | undefined
  try { state = stateRecord(JSON.parse(text.replace(/^\uFEFF/u, ''))) }
  catch { throw unreadable() }
  if (!state) throw unreadable()
  if (state.episodes === undefined) return
  const episodes = stateRecord(state.episodes)
  if (!episodes) throw unreadable()
  const { episodeCount, episodeId } = nativeEpisodeScope(preview.payload)
  for (const [number, candidate] of Object.entries(episodes)) {
    const countMatches = episodeCount != null && Number(number) === episodeCount
    const stage = stateRecord(stateRecord(candidate)?.video_tasks)
    const metadata = stateRecord(stage?.metadata)
    if (stage?.status !== 'blocked' || stage.status_source !== 'manual' || metadata?.script_id !== preview.scriptId) continue
    const heldEpisodeId = metadata.provider_episode_id
    if (episodeId !== null && heldEpisodeId === episodeId) {
      throw new JubianError('CONTRACT_CHANGED', 'EPISODE_PAID_HOLD：该集已人工暂停新的付费视频提交。保留原预览和 key；已有任务仍可只读对账和下载。经人工解除后再提交。')
    }
    if (countMatches && (episodeId === null || typeof heldEpisodeId !== 'number' || !Number.isSafeInteger(heldEpisodeId) || heldEpisodeId < 1)) {
      throw new JubianError('CONTRACT_CHANGED', 'EPISODE_PAID_HOLD：该集有人工暂停记录，但缺少可核对的剧变集 ID。已有任务仍可只读对账和下载；请先核对集 ID。')
    }
  }
}

/** Detect speech and off-screen thoughts, including speaker directions, outside action, visual and negative fields. */
function hasPromptSpeech(prompt: string): boolean {
  const names = new Set<string>()

  for (const match of prompt.matchAll(/@\[([^\]]+)\]\([^)]*\)/gu)) names.add((match[1] as string).trim())
  for (const match of prompt.matchAll(/^[ \t]*说话人\s*[：:]\s*([^\n\r；;]+)/gmu)) {
    names.add((match[1] as string).trim())
  }
  for (const match of prompt.matchAll(/^[ \t]*(?:人物|角色|角色名|出镜人物)\s*[：:]\s*([^\n\r]+)/gmu)) {
    for (const raw of (match[1] as string).split(/[、，,；;\/|]/u)) {
      const entry = raw.trim()
      if (/^(?:不要|不得|禁止|避免|排除|不出现)/u.test(entry)
        || /[（(][^）)]*(?:不要|不得|禁止|避免|排除|不出现|不说话|不发声|无台词|没有台词)[^）)]*[）)]/u.test(entry)) continue
      const name = entry.replace(/\s*[（(][^）)]*[）)]\s*$/u, '').trim()
      if (/^[\p{L}\p{N}·][\p{L}\p{N}· .]{0,29}$/u.test(name)
        && !/^(?:无|没有|暂无|none|null)$/iu.test(name)) names.add(name)
    }
  }
  const fields = new Set(['场景', '场景名称', '核心场景', '镜头', '景别', '时长', '动作', '人物动作', '动作状态',
    '人物', '角色', '角色名', '出镜人物', '说话人', '主体', '主体状态追踪', '道具', '关键道具',
    '风格', '声音', '声音参考', '音色', '语气', '语速', '音量', '停顿', '音效', '配乐', '说明', '参考',
    '字幕', '画面', '画面文字', '屏幕显示', '发声类型', '语音类型', '负面提示', '负向提示', '禁止', '规则', '提示词'])
  const emptySpeech = /^(?:无(?:对白|台词|旁白|语音|声音)?|没有(?:台词|对白|旁白)?|暂无(?:台词|对白|旁白)?|不说话|不发声|none|null)[。.!！]?$/iu
  const silentDirection = /(?:不说话|不发声|无(?:对白|台词|旁白|语音)|没有(?:对白|台词|旁白|语音))/u
  const negativeField = /^(?:负面提示|负向提示|negative prompt|negative|禁止|规则)$/iu
  const negatedCue = /(?:不要|不得|禁止|避免|不写|无|没有|不|并未)(?:使用|通过|用)?\s*$/u
  const speakerName = /^[\p{L}\p{N}·][\p{L}\p{N}· .]{0,29}$/u
  const explicitSpeech = new RegExp(
    String.raw`(?:^|[\s，,；;：:。！？.!?—–])(?:台词|对白|旁白|解说|画外音|画外声|心声|内心独白|VO|OS|dialogue)`
      + String.raw`\s*(?:[（(]([^（）()]*)[）)]\s*)?[：:]\s*([^；;]+)`,
    'giu',
  )
  const shotSpeech = new RegExp(
    String.raw`(?:画内开口(?:说)?|(?:随即|再次)开口|(?:内心独白|内心话)(?:以画外音)?(?:响起|继续)|画外内心独白|`
      + String.raw`画外音(?:在画外)?(?:响起|继续|说完这一句))(?:[，,]\s*语气[^：:，,；;。！？]{1,24})?\s*[：:]\s*([^；;]+)`,
    'gu',
  )
  let inVoiceInstructions = false
  for (const raw of prompt.split(/\r?\n/u)) {
    const heading = /^(?:【([^】]+)】|#{1,6}\s+([^：:]+)|\*\*([^*]+)\*\*|配音指令|配音台词|对白台词)\s*[：:]?$/u.exec(raw.trim())
    if (heading !== null) {
      inVoiceInstructions = /^(?:配音指令|配音台词|对白台词)$/u.test((heading[1] ?? heading[2] ?? heading[3] ?? heading[0]).replace(/[：:]$/u, '').trim())
      continue
    }
    const line = raw.trim().replace(/^(?:[-*+]\s+|\d+[.)、]\s*)/u, '')
    if (/^(?:负面提示|负向提示|negative prompt|negative|禁止|规则)\s*[：:]/iu.test(line)) {
      inVoiceInstructions = false
      continue
    }
    const numberedShot = /^(?:镜头|分镜|shot)\s*[\d一二三四五六七八九十百零〇]+\s*(?:[（(][^）)]*[）)]\s*)?[：:]/iu.test(line)
    if (numberedShot) inVoiceInstructions = false
    const ignored = [...line.matchAll(
      /(?:^|[\s：:，,；;。！？.!?])(场景|场景名称|核心场景|动作|人物动作|动作状态|主体状态追踪|字幕|画面文字|屏幕文字|屏幕显示|文字内容|负面提示|负向提示|negative prompt|negative|禁止|规则)\s*[：:]/giu,
    )]
    const quotes = [...line.matchAll(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu)]
    const outsideQuote = (index: number): boolean => !quotes.some(quote => index > quote.index
      && index < quote.index + quote[0].length)
    const speechAt = (index: number, explicitField = false): boolean => outsideQuote(index) && !ignored.some((field) => {
      if (field.index > index || !outsideQuote(field.index)) return false
      if (negativeField.test(String(field[1]))) return true
      const action = /^(?:动作|人物动作|动作状态|主体状态追踪)$/u.test(String(field[1]))
      if (action && explicitField) return false
      if ([...line.slice(field.index, index + 1).matchAll(action ? /[；;。！？.!?]/gu : /[；;]/gu)]
        .some(separator => outsideQuote(field.index + separator.index))) return false
      if (explicitField && /\s/u.test(line[index] ?? '')
        && line.slice(field.index + field[0].length, index).trim() !== '') return false
      return true
    })
    for (const speech of line.matchAll(explicitSpeech)) {
      if (speech[2] === undefined || silentDirection.test(speech[1] ?? '') || !speechAt(speech.index, true)) continue
      const before = line.slice(0, speech.index).trim()
      const content = speech[2].trim().replace(/^[^：:]{1,30}[：:]\s*/u, '').trim()
      if (!negatedCue.test(before)
        && content !== '' && !emptySpeech.test(content)) return true
    }
    if (numberedShot) {
      // Positioned voice cues in saved shot descriptions may include prose before the actual words.
      for (const cue of line.matchAll(shotSpeech)) {
        if (cue[1] !== undefined && speechAt(cue.index, true) && !negatedCue.test(line.slice(0, cue.index).trim())
          && cue[1].trim() !== '' && !emptySpeech.test(cue[1].trim())) return true
      }
      for (const name of names) {
        if (name === '') continue
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        for (const inline of line.matchAll(new RegExp(`(?:^|[\\s：:，,；;。！？.!?])${escaped}\\s*(?:[（(]([^（）()\\r\\n]*)[）)])?\\s*[：:]\\s*([^；;]+)`, 'giu'))) {
          if (inline[2] !== undefined && !silentDirection.test(inline[1] ?? '') && speechAt(inline.index)
            && !/(?:不要|不得|禁止|避免|不写|无|没有)\s*$/u.test(line.slice(0, inline.index).trim())
            && !emptySpeech.test(inline[2].trim())) return true
        }
      }
    }
    const named = /^([^：:]{1,30})\s*[：:]\s*(.+)$/u.exec(line)
    if (named?.[1] === undefined || named[2] === undefined) continue
    const direction = /[（(]([^（）()\r\n]*)[）)]\s*$/u.exec(named[1])
    const speaker = named[1].trim().replace(/\s*[（(][^（）()\r\n]*[）)]\s*$/u, '')
    const content = named[2].trim()
    if (!silentDirection.test(direction?.[1] ?? '')
      && !fields.has(speaker) && !/^(?:无(?:对白|台词|旁白|语音|声音|人物|角色)?$|没有|不要|禁止|避免|不得)/u.test(speaker)
      && !emptySpeech.test(content)
      && (names.has(speaker) || (inVoiceInstructions && speakerName.test(speaker))
        || (/^[\p{L}\p{N}·]{1,30}$/u.test(speaker) && /^[“"「『]/u.test(content)))) return true
  }
  return false
}

/**
 * Prepare one storyboard-native video package without any remote write.
 * @param client - Jubian transport.
 * @param ledger - Account-local selection requirements from in-place edits.
 * @param args - `storyboard_id`, `project_dir` and an optional `content_duration_ms` cross-check.
 * @param review - Resolved optional literal-term review settings.
 * @param sourceOptions - Optional bounded existing-video scan settings, resolved before reading history.
 * @param signal - Foreground cancellation for advisory history reads.
 * @returns The persisted preview, its path and advisory findings; existing-video evidence is not part of its fingerprint.
 * @throws {JubianError} `CONTRACT_CHANGED` when any live identity or setting fails.
 */
export async function prepareVideoMethod(client: JubianClient, ledger: JubianLedger, args: {
  storyboard_id?: number | undefined
  project_dir?: string | undefined
  content_duration_ms?: number | undefined
}, review?: PromptRiskReviewOptions, sourceOptions?: VideoSourceOptions,
signal?: AbortSignal): Promise<Record<string, unknown>> {
  const storyboardId = positiveInteger(need(args.storyboard_id))
  const preview = await livePreview(client, storyboardId, new Date().toISOString())
  const binding = await validateProjectBinding(need(args.project_dir), preview.scriptId)
  const modelConfig = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
  await assertSelectionReady(ledger, preview.scriptId, storyboardId, modelConfig.prompt)
  const duration = positiveInteger(modelConfig.duration)
  const contentDurationMs = (duration - 1) * 1000
  if (args.content_duration_ms !== undefined && args.content_duration_ms !== contentDurationMs) {
    throw new JubianError('CONTRACT_CHANGED')
  }
  const root = resolve(binding.project_root, 'video_tasks')
  const destination = resolve(root, `storyboard-${storyboardId}-${preview.idempotencyKey.slice(0, 12)}`
    + '.storyboard-native.prepared.json')
  await atomicWriteJson(destination, preview)
  const audio = storyboardMaterials(preview.payload).materials.filter(material => material.materialType === 'audio')
  const hasDialogue = hasPromptSpeech(String(modelConfig.prompt))
  const existingVideoSources = await readVideoSources(client,
    { script_id: preview.scriptId, storyboard_id: storyboardId }, sourceOptions ?? resolveVideoSourceOptions(), signal)
  const voiceContinuityReview = hasDialogue
    ? audio.length === 0
      ? { status: 'dialogue_without_voice_reference',
        message: '本卡有对白，但未绑定任何声线参考。首包可作为取样来源；若同一角色还会在后续包说话，先核对首包实际声线并绑定同一角色的认可参考，再提交后续包。仅重复文字描述不能保证跨包同音色。' }
      : { status: 'voice_reference_present_unverified',
        message: '本卡有音频参考，仍须逐角色核对实际说话人、引用身份及生成后的听感；存在参考不保证同音色。' }
    : { status: 'no_dialogue_detected', message: '未从本卡提示词识别到明确对白；如实际有对白，请人工核对。' }
  const assetReferenceReview = await reviewAssetReferences(binding.project_root, String(modelConfig.prompt),
    () => nativeEpisodeScope(preview.payload).episodeCount)
  return { ...preview, preview_path: destination, content_duration_ms: contentDurationMs,
    existing_video_sources: existingVideoSources,
    storyboard_duration_seconds: duration,
    voice_continuity_review: voiceContinuityReview,
    asset_reference_review: assetReferenceReview,
    ...promptRiskReview([{ storyboard_id: storyboardId,
      card_name: typeof preview.payload.storyboardName === 'string' ? preview.payload.storyboardName : null,
      prompt: String(modelConfig.prompt) }], review),
    audio_references: audio.map(material => ({ material_key: material.materialKey, material_url: material.materialUrl,
      duration_seconds: material.audioDuration ?? null,
      duration_basis: material.audioDuration === undefined || material.audioDuration === null
        ? 'unavailable' : 'saved_metadata', duration_verified: false })),
    next: (voiceContinuityReview.status === 'dialogue_without_voice_reference'
      ? '本卡有对白但没有声线参考；跨包角色请先核对首包声音并绑定后续包。' : '')
      + (assetReferenceReview.status === 'review' ? '提交前核对 asset_reference_review 列出的漏 @ 或非本集场景；这只是提醒，不拦截提交。' : '')
      + 'existing_video_sources 保留原卡历史成片；提取或复用时先采用已核实来源，查询未完成不等于没有成片。'
      + 'prepare 只写 preview：不 PUT、不创建任务、不收费。用户最新请求若为只预览或先看，到此展示结果，'
      + '不沿用此前制作授权进入付费提交，也不因缺素材额外生图。'
      + '仅当本次请求包含已授权生成时，按系统提示词中的固定自检清单核对后调用 submit_video 或 submit_video_batch，'
      + `并把它自己的 idempotency_key（${preview.idempotencyKey}）原样传入。预算和预览指纹不代表提交授权。` }
}

async function selectionStage<T>(stage: string, recovery: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof JubianError)) throw error
    const detail = [`select_assets stage=${stage}.`, recovery]
    if (error.responseEvidence !== undefined) detail.push(`HTTP ${String(error.responseEvidence.httpStatus)}.`)
    if (error.detail !== undefined) detail.push(error.detail)
    throw new JubianError(error.code, detail.join(' '), error.responseEvidence)
  }
}

/** One sentence naming every prompt audio marker this selection left unbound. */
function pendingAudioGuidance(markers: PendingAudioMarker[]): string {
  if (markers.length === 0) return ''
  return '提示词中的音频标记 '
    + markers.map(marker => `"${marker.name}"(${marker.key})`).join('、')
    + ' 尚未绑定音频素材；先 audio_preview → audio_apply，再 prepare_video。'
}

/**
 * Select the storyboard's subject assets and save them with generation disabled.
 * @param client - Jubian transport.
 * @param ledger - Write-path ledger.
 * @param args - `storyboard_id`, ordered `selections` and the caller's `idempotency_key`.
 * @param expectedModel - The invoking conversation's selected video model, if present.
 * @param cardCheck - When supplied, compare against the conversation's last read and remember successfully verified selections.
 * @returns The before/after state, the read-back verification and the task audit, or a `card_changed` refusal.
 * @throws {JubianError} `CONTRACT_CHANGED` when an identity, order or readback rule fails. Diagnostics
 * distinguish a task audit before any save from an unverified save response or a failed audit after the write.
 */
export async function selectAssetsMethod(client: JubianClient, ledger: JubianLedger, args: {
  storyboard_id?: number | undefined
  selections?: SubjectSelectionRequest[] | undefined
  idempotency_key?: string | undefined
}, expectedModel?: SelectedVideoOption, cardCheck?: CardCheck): Promise<Record<string, unknown>> {
  const key = requireKey(args.idempotency_key)
  const storyboardId = positiveInteger(need(args.storyboard_id))
  const storyboard = await storyboardSnapshot(client, storyboardId)
  const refusal = cardCheck?.refusal(storyboardId, storyboard)
  if (refusal !== undefined) return refusal
  const scriptId = positiveInteger(storyboard.scriptId)
  const requested = need(args.selections)
  if (!Array.isArray(requested)) throw new JubianError('CONTRACT_CHANGED')
  const subjectRows = await listAllSubjectMaterials(client, scriptId)
  const { selections, substituted } = substituteHttpSubjects(requested, subjectRows)
  const moved = substituted.length === 0 ? {} : { substituted }
  const movedNote = substituted.length === 0 ? ''
    : `已把 http 地址的素材换成同名的 https 资产：${substituted.map(item => `「${item.name}」${String(item.from_asset_id)}→${String(item.to_asset_id)}`).join('、')}。`
  const parents: Record<string, unknown>[] = []
  for (const assetId of [...new Set(selections.map(selection => String(selection.asset_id)))]) {
    parents.push(await parentAsset(client, assetId))
  }
  const plan = buildSubjectSelection({ storyboard, selections, subjectRows, parentAssets: parents })
  const modelMismatch = '卡片回读的模型设置与本次会话选择不一致。查看 video_model_readback，先准备并核对模型设置，再决定是否生成。'
  if (plan.status === 'already_applied') {
    await clearReselection(ledger, scriptId, storyboardId, (typeof storyboard.modelConfig === 'string'
      ? JSON.parse(storyboard.modelConfig) as Record<string, unknown> : object(storyboard.modelConfig)).prompt)
    const modelReadback = selectedModelReadback(storyboard, expectedModel)
    const verification = verifySubjectSelection(storyboard, plan.after)
    cardCheck?.remember(storyboardId, storyboard)
    return { operation: plan.operation, status: 'already_applied', applied: false, ...moved,
      scriptId: plan.scriptId, storyboardId: plan.storyboardId, before: plan.before, after: plan.after,
      verified_readback: verification.verified_readback,
      ...(modelReadback === undefined ? {} : { video_model_readback: modelReadback }),
      ...(plan.pendingAudioMarkers.length === 0 ? {} : { pending_audio_markers: plan.pendingAudioMarkers }),
      next: movedNote + '分镜已经保存的就是这个选择：没有发送 PUT，也没有收费。'
        + (modelReadback?.status === 'differs_from_session' ? modelMismatch : '')
        + pendingAudioGuidance(plan.pendingAudioMarkers) }
  }
  const beforeRecords = await selectionStage('before_save_task_audit', 'No selection PUT was sent by this call.',
    () => listAllVideoTasks(client, scriptId, { selectionAudit: true }))
  const beforeIds = new Set<string>()
  for (const record of beforeRecords) {
    if (!isRelatedTaskCandidate(record, scriptId, storyboardId)) continue
    const taskId = taskIdOf(record) as string
    beforeIds.add(taskId)
  }
  const result = await writeUnderLedger(client, ledger, key, 'storyboard_select_assets',
    () => plan.payload,
    payload => selectionStage('save_response',
      'Read back the storyboard and check for new video tasks before continuing. Keep the original key.',
      () => client.request({ method: 'PUT', path: '/aigc/storyboard', body: payload as Record<string, unknown> })))
  const afterRecords = await selectionStage('after_save_task_audit',
    'The selection write was recorded. Keep the original key and verify the storyboard and task inventory before continuing.',
    () => listAllVideoTasks(client, scriptId, { selectionAudit: true }))
  const newRelated: string[] = []
  for (const record of afterRecords) {
    if (!isRelatedTaskCandidate(record, scriptId, storyboardId)) continue
    const taskId = taskIdOf(record) as string
    if (!beforeIds.has(taskId)) newRelated.push(taskId)
  }
  const verified = await storyboardSnapshot(client, storyboardId)
  // No `is_generate` check here: the provider stores 1 on every storyboard, so it proves nothing. The
  // billing-safe signal is `newRelated` above — a selection-only save must not create a task.
  const verification = verifySubjectSelection(verified, plan.after)
  if (!verification.matches) throw new JubianError('CONTRACT_CHANGED',
    `POST_PUT_VERIFY_MISMATCH: selection PUT accepted; expected=${JSON.stringify(plan.after.orderedMaterials)}, actual=${JSON.stringify(verification.verified_readback)}; referenceSources=${JSON.stringify(verification.source_matches)}; materialHashChanged=${plan.after.orderedMaterialsSha256 !== verification.state.orderedMaterialsSha256}; promptChanged=${plan.after.promptSha256 !== verification.state.promptSha256}. Read the storyboard to reconcile; do not submit video or assume the write failed.`)
  if (newRelated.length === 0) await clearReselection(ledger, scriptId, storyboardId, (typeof verified.modelConfig === 'string'
    ? JSON.parse(verified.modelConfig) as Record<string, unknown> : object(verified.modelConfig)).prompt)
  const modelReadback = selectedModelReadback(verified, expectedModel)
  cardCheck?.remember(storyboardId, verified)
  return { ...result, operation: plan.operation, scriptId, storyboardId, ...moved,
    before: plan.before, after: plan.after, verification, verified_readback: verification.verified_readback,
    ...(modelReadback === undefined ? {} : { video_model_readback: modelReadback }),
    ...(plan.pendingAudioMarkers.length === 0 ? {} : { pending_audio_markers: plan.pendingAudioMarkers }),
    status: newRelated.length > 0 ? 'billing_safety_violation' : 'applied',
    applied: true, paid_requests: 0,
    next: movedNote + (newRelated.length > 0
      ? `选择保存（isGenerate=0）不应创建任务，但出现了新任务 ${newRelated.join(', ')}：立即停机人工核对，`
        + '不要再调用 prepare_video/submit_video。'
      : modelReadback?.status === 'differs_from_session'
        ? '素材已保存并回读一致（isGenerate=0，未收费）。' + modelMismatch
          + pendingAudioGuidance(plan.pendingAudioMarkers)
        : plan.pendingAudioMarkers.length > 0
          ? '选择已保存并回读一致（isGenerate=0，未收费）。' + pendingAudioGuidance(plan.pendingAudioMarkers)
          : '选择已保存并回读一致（isGenerate=0，未收费）。下一步是 prepare_video。') }
}

/**
 * Resolve the preview file a submission must use, refusing ambiguity.
 * @param args - An explicit path or the project directory and storyboard ID.
 * @returns The absolute path of the selected preview.
 */
export async function resolvePreviewPath(args: {
  preview_path?: string | undefined
  project_dir?: string | undefined
  storyboard_id?: number | undefined
}): Promise<string> {
  if (args.preview_path !== undefined) return resolve(args.preview_path)
  const storyboardId = positiveInteger(need(args.storyboard_id))
  const root = resolve(need(args.project_dir), 'video_tasks')
  let names: string[]
  try {
    names = await readdir(root)
  } catch { return fail() }
  const matches = names.filter(name => name.startsWith(`storyboard-${storyboardId}-`)
    && name.endsWith('.storyboard-native.prepared.json'))
  if (matches.length !== 1) fail()
  return resolve(root, matches[0] as string)
}

/**
 * Submit one prepared, approved storyboard-native video package.
 *
 * The key must be the preview's own fingerprint, which makes one preview equal to
 * one PUT for all time. Before that PUT the flow takes a complete task snapshot
 * twice and refuses to continue if it drifted; after it, a second snapshot is the
 * only evidence that may claim a task. A PUT that fails for any reason — timeout,
 * 5xx, connection loss — is treated as ambiguous: the submission records
 * `unknown` and returns reconciliation guidance instead of resending.
 * @param client - Jubian transport.
 * @param ledger - Write-path ledger.
 * @param args - `preview_path` (or `project_dir` plus `storyboard_id`) and `idempotency_key`.
 * @returns The submission verdict, the claimed task when there is one, and the next step.
 * @throws {JubianError} `CONTRACT_CHANGED` when the preview is stale, mismatched or not this plugin's own.
 */
/**
 * What the classifier actually read for each candidate it could not decide.
 *
 * A bare `reconcile_conflict` is not actionable: one verdict covers an unreadable
 * storyboard id, a task whose child lost its identity, and a task that is simply
 * not this submission. This reports the fields `isRelatedTaskCandidate` and
 * `taskSemanticFields` read, so the next conflict names its own cause. Read-only:
 * it re-derives nothing the classifier did not already consult.
 * @param candidates - The hydrated tasks the conflict was decided over.
 * @param expectation - The submission identity the classifier compared against.
 * @returns One row per related candidate, with `storyboard_id_read` null when unreadable.
 */
function conflictEvidence(candidates: HydratedTask[], expectation: NativeClaimExpectation):
Record<string, unknown>[] {
  return candidates
    .filter(candidate => isRelatedTaskCandidate(candidate.task, expectation.scriptId, expectation.storyboardId))
    .map((candidate) => {
      const semantic = taskSemanticFields(candidate.task)
      return {
        task_id: candidate.taskId,
        task_name: candidate.task.taskName ?? candidate.task.task_name ?? null,
        // Read exactly the way the classifier reads it, so a null here is the same
        // "unreadable" that made this candidate related in the first place.
        storyboard_id_read: wireText(semantic.storyboardId),
        episode_id: nativeEpisodeScope(candidate.task).episodeId,
        children: candidate.children.length,
      }
    })
}

/** Earlier payload formats can reserve a charge even when a fresh preview has a different key. */
async function recordedLegacyKey(ledger: JubianLedger, preview: NativeVideoPreview):
Promise<{ key: string; outcome: string } | null> {
  const { materials } = storyboardMaterials(preview.payload)
  const grouped = [...materials.filter(row => row.materialType === 'image'),
    ...materials.filter(row => row.materialType === 'audio')]
  const config = object(JSON.parse(String(preview.payload.modelConfig)))
  const seen = new Set([preview.idempotencyKey])
  const orderings = [materials, grouped]
  if (materials.some(row => row.extAssetId !== undefined)) {
    const withoutChannel = ({ extAssetId: _assetId, extGroupId: _groupId, ...row }: Record<string, unknown>) => row
    orderings.push(materials.map(withoutChannel), grouped.map(withoutChannel))
  }
  for (const order of orderings) {
    for (const prompt of [config.prompt, String(config.prompt).trim(), normalizedPrompt(config.prompt)]) {
      const payload = { ...preview.payload, storyboardMaterialList: order,
        modelConfig: JSON.stringify({ ...config, prompt, materialList: order }) }
      const key = stableSha256(submissionSemantics(payload))
      if (seen.has(key)) continue
      seen.add(key)
      const record = await ledger.find(key)
      if (record !== undefined && record.method === 'storyboard_native_submit' && record.script_id === preview.scriptId) {
        return { key, outcome: record.outcome ?? 'unknown' }
      }
    }
  }
  return null
}

/** Readback verdict for a previously recorded storyboard submission. */
export interface RecordedVideoReconciliation extends VideoClaimReport {
  replayed: true
  idempotency_key: string
  outcome: 'accepted' | 'unknown' | 'not_sent'
  /** Original reservation without a repeated authorization check or current project totals. */
  budget: WriteBudgetReceipt
}

function assertRecordedVideo(recorded: JubianLedgerRecord, preview: NativeVideoPreview): void {
  if (recorded.method !== 'storyboard_native_submit' || recorded.script_id !== preview.scriptId
    || recorded.request_sha256 !== bodyHash(preview.payload)) {
    throw new JubianError('CONTRACT_CHANGED', 'Recorded key belongs to a different video submission')
  }
}

async function reconcileNativePreview(client: JubianClient, ledger: JubianLedger, recorded: JubianLedgerRecord,
  preview: NativeVideoPreview, previewPath: string, signal?: AbortSignal): Promise<RecordedVideoReconciliation> {
  assertRecordedVideo(recorded, preview)
  const records = await listAllVideoTasks(client, preview.scriptId, { signal })
  const hydrated = await hydrateRelated(client, records, preview.scriptId, preview.storyboardId,
    nativeEpisodeScope(preview.payload), signal)
  const claim = recorded.before_task_ids === undefined
    ? classifyExistingNativeMatches(hydrated, expectationOf(preview, []))
    : classifyNewNativeCandidates(hydrated, expectationOf(preview, recorded.before_task_ids))
  const report = claimReport(claim)
  await linkClaimedTask(ledger, recorded.idempotency_key, report)
  return { replayed: true, outcome: recorded.outcome ?? 'unknown', response_sha256: recorded.response_sha256,
    budget: recordedWriteBudget(recorded),
    preview_path: previewPath, idempotency_key: preview.idempotencyKey, ...report,
    next: `同一个 idempotency_key 已有一条记录（outcome=${recorded.outcome ?? 'unknown'}），`
      + '因此不会再发送任何 PUT。上面是对账结果：submitted 表示这次提交确实已经创建了任务；'
      + 'reconcile_required 表示暂时看不到新任务，继续用同一个 key 对账即可。' }
}

/**
 * Read provider task evidence for an existing video intent, without a submission path.
 * @param client - Provider transport for task reads.
 * @param ledger - Original video intent ledger.
 * @param item - Frozen preview path and its exact original key.
 * @param signal - Optional cancellation of provider reads.
 * @returns The readback verdict, or undefined when the key has no ledger intent.
 */
export async function reconcileRecordedVideo(client: JubianClient, ledger: JubianLedger,
  item: Pick<VideoBatchItem, 'preview_path' | 'idempotency_key'>, signal?: AbortSignal):
Promise<RecordedVideoReconciliation | undefined> {
  signal?.throwIfAborted()
  const recorded = await ledger.find(requireKey(item.idempotency_key))
  if (recorded === undefined) return undefined
  const frozen = await batchPreview(item)
  signal?.throwIfAborted()
  return reconcileNativePreview(client, ledger, recorded, frozen.preview, frozen.preview_path, signal)
}

/**
 * Reconcile a frozen native-video preview and submit at most one charged storyboard PUT for its key.
 * @param client - Authenticated transport for live reads and the optional submission.
 * @param ledger - Write ledger used to reserve the charge and prevent a repeated PUT.
 * @param args - Preview locator, optional project/storyboard identity, and matching idempotency key.
 * @param assertModel - Optional synchronous conversation choice check before reserving a new paid request.
 * @param reconcileOnly - When true, a missing intent refuses before any live rebuild or paid request.
 * @param signal - Optional cancellation of read-only reconciliation.
 * @param beforeSend - Host watch fence persisted before the paid transport begins.
 * @returns Submission or reconciliation evidence, including unresolved outcomes without automatic resubmission.
 */
export async function submitVideoMethod(client: JubianClient, ledger: JubianLedger, args: CostEstimate & {
  preview_path?: string | undefined
  project_dir?: string | undefined
  storyboard_id?: number | undefined
  idempotency_key?: string | undefined
  /** The person's own words asking to send this package again after 剧变 refused it for an insufficient balance. */
  resubmit_basis?: string | undefined
}, assertModel?: (model: Record<string, unknown>) => void,
reconcileOnly = false, signal?: AbortSignal, beforeSend?: (key: string) => Promise<void>): Promise<Record<string, unknown>> {
  const key = need(args.idempotency_key)
  if (!key.trim()) throw new JubianError('CONTRACT_CHANGED')
  signal?.throwIfAborted()
  const previewPath = await resolvePreviewPath(args)
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(previewPath, 'utf8'))
  } catch { throw new JubianError('CONTRACT_CHANGED') }
  const preview = validateNativeVideoPreview(parsed)
  await validateProjectBinding(projectRootOfPreview(previewPath), preview.scriptId)
  if (key !== preview.idempotencyKey) throw new JubianError('CONTRACT_CHANGED')

  // The record is consulted before the live rebuild on purpose: a key that
  // already caused a PUT may only ever be reconciled, and reconciliation must
  // still work after the operator has moved the storyboard on.
  const recorded = await ledger.find(key)
  const resubmit = args.resubmit_basis !== undefined && !reconcileOnly
  if (resubmit && !args.resubmit_basis?.trim()) throw new JubianError('INVALID_ARGUMENT', 'resubmit_basis needs the person\'s own words asking to send this package again')
  if (recorded !== undefined && !(resubmit && balanceRefused(recorded))) {
    const reconciled = await reconcileNativePreview(client, ledger, recorded, preview, previewPath, signal)
    if (!balanceRefused(recorded)) {
      if (resubmit) throw new JubianError('INVALID_ARGUMENT', 'resubmit_basis resends only a package 剧变 refused for an insufficient balance; this key holds another outcome, so it is only reconciled')
      return reconciled
    }
    return { ...reconciled, refusal: 'insufficient_balance',
      next: (typeof reconciled.next === 'string' ? reconciled.next : '') + BALANCE_RESUBMIT }
  }

  if (reconcileOnly) throw new JubianError('CONTRACT_CHANGED', 'No recorded video submission for this key')
  if (resubmit && recorded === undefined) throw new JubianError('INVALID_ARGUMENT', 'resubmit_basis resends only a recorded package 剧变 refused for an insufficient balance; this key was never sent')
  client.assertHistoryWritable()
  await assertNoEpisodePaidHold(previewPath, preview)
  const previewEntry = await lstat(previewPath)
  if (!previewEntry.isFile() || previewEntry.isSymbolicLink()) throw new JubianError('CONTRACT_CHANGED')
  const canonicalPreview = await realpath(previewPath)
  const live = await livePreview(client, preview.storyboardId, preview.createdAt)
  await assertSelectionReady(ledger, live.scriptId, live.storyboardId, object(JSON.parse(String(live.payload.modelConfig))).prompt)
  if (live.idempotencyKey !== preview.idempotencyKey) throw stalePreview(preview, live)

  const preflightRecords = await listAllVideoTasks(client, preview.scriptId, { signal })
  const preflight = await hydrateRelated(client, preflightRecords, preview.scriptId,
    preview.storyboardId, nativeEpisodeScope(preview.payload), signal)
  const expectation = expectationOf(preview, [])
  const existing = classifyExistingNativeMatches(preflight, expectation)
  // On a resend after a balance refusal these answers keep that refusal on record and send nothing.
  const resendNote = recorded === undefined ? {} : { put_sent: false, refusal: 'insufficient_balance' }
  if (existing.status === 'reconcile_conflict') {
    return { replayed: false, outcome: 'unknown', status: 'reconcile_conflict', task_id: null,
      preview_path: previewPath, ...resendNote,
      candidates: conflictEvidence(preflight, expectation),
      next: '提交前对账发现多个候选或证据不完整：没有发送 PUT，没有扣费。不要新建卡、换 key 或改用批量提交绕过；'
        + '把 candidates 里的候选任务告诉用户，等用户决定。'
        + '上面的 candidates 是判定时实际读到的字段；storyboard_id_read 为 null 表示那条任务的归属读不出来，'
        + '它因此被当成可能属于本分镜。' }
  }
  if (existing.status === 'matched') {
    return { replayed: false, outcome: 'unknown', status: 'already_submitted', task_id: existing.taskId,
      preview_path: previewPath, ...resendNote,
      next: '提交前对账发现这次提交在远端已经存在完全一致的任务：没有发送 PUT。'
        + '后续用 jubian_video subtasks 回读该任务即可。' }
  }

  if (recorded !== undefined) {
    // A resend after a balance refusal: any task this storyboard gained since the first submission may be that refusal's.
    const appeared = classifyNewNativeCandidates(preflight, expectationOf(preview, recorded.before_task_ids ?? []))
    const related = preflightRecords.filter(record => isRelatedTaskCandidate(record, preview.scriptId, preview.storyboardId))
      .map(taskIdOf).filter((id): id is string => id !== null && !(recorded.before_task_ids ?? []).includes(id))
    if (appeared.status !== 'none' || related.length > 0) {
      return { replayed: true, outcome: recorded.outcome ?? 'unknown', status: 'reconcile_conflict', put_sent: false,
        task_id: null, preview_path: previewPath, idempotency_key: key, refusal: 'insufficient_balance',
        candidates: conflictEvidence(preflight, expectationOf(preview, recorded.before_task_ids ?? [])), new_task_ids: related,
        next: '重交前对账发现这张分镜卡在第一次提交之后多了任务：没有重发，也没有扣费。这些任务可能就是那次提交建的；'
          + '把 candidates 和 new_task_ids 告诉用户，先用 jubian_video subtasks 核对它们，不要换 key 或新建卡重交。' }
    }
  }

  const legacyRecord = await recordedLegacyKey(ledger, preview)
  if (legacyRecord !== null) {
    return { replayed: false, outcome: legacyRecord.outcome, status: 'reconcile_conflict', put_sent: false,
      task_id: null, preview_path: previewPath, idempotency_key: key, original_idempotency_key: legacyRecord.key,
      next: '相同提交的旧提示词或图片/音频序列化 key 已有记录；outcome 属于旧 key，本次精确格式请求未发送，不能据此声称已生成；本次未发送 PUT，也未新增预约。'
        + '保留原 preview，并用 original_idempotency_key 只读对账；旧文件缺失或远端任务暂未出现不允许换新 key 再付费。' }
  }

  const beforeRecords = await listAllVideoTasks(client, preview.scriptId, { signal })
  const firstIds = preflightRecords.map(taskIdOf).filter((value): value is string => value !== null).sort()
  const secondIds = beforeRecords.map(taskIdOf).filter((value): value is string => value !== null).sort()
  if (beforeRecords.length !== preflightRecords.length || stableJson(firstIds) !== stableJson(secondIds)) {
    return { replayed: false, outcome: 'unknown', status: 'reconcile_required', task_id: null,
      preview_path: previewPath, ...resendNote,
      next: recorded === undefined ? '两次全量任务快照不一致（列表在漂移）：没有发送 PUT。稍后重新 prepare 并在稳定时再提交。'
        : '两次全量任务快照不一致（列表在漂移）：没有重发，也没有扣费；那次余额不足的记录保持不变。稍后用同样的参数再调一次。' }
  }
  const beforeTaskIds = beforeRecords.filter(record => isRelatedTaskCandidate(record, preview.scriptId,
    preview.storyboardId)).map(taskIdOf).filter((value): value is string => value !== null)
  // The two sets answer different questions and must not be swapped: claiming this
  // storyboard's task asks which tasks were already related to it, while naming what
  // appeared asks which tasks the project did not have before the PUT. Diffing the
  // after-list against the related set reported every unrelated task as new.
  const beforeAllTaskIds = new Set(secondIds)

  let refusalRecovery: { actor: string; reconciliationEvidenceSha256: string } | undefined
  if (recorded !== undefined) {
    // Two complete, equal task lists without a new task of this storyboard: the refusal created none.
    const evidence = `sha256:${stableSha256({ key, before: recorded.before_task_ids ?? [], first: firstIds, second: secondIds })}`
    const pending = await ledger.pendingBalanceRefusalClearance(key)
    const clearance = pending ?? { recordId: recorded.record_id, idempotencyKey: key, method: recorded.method,
      requestSha256: recorded.request_sha256, actor: REFUSAL_ACTOR, reconciliationEvidenceSha256: evidence }
    if (pending === undefined) await ledger.clearBalanceRefusal(clearance)
    refusalRecovery = { actor: clearance.actor, reconciliationEvidenceSha256: clearance.reconciliationEvidenceSha256 }
  }

  const state = { putFailed: false, putError: null as { code: string; message: string } | null,
    reconciliationFailed: false, sent: false, appearedIds: [] as string[], balanceRefused: false,
    claim: { status: 'none' } as NativeClaim }
  const result = await writeUnderLedger(client, ledger, key, 'storyboard_native_submit', () => preview.payload,
    async (payload): Promise<JubianResponse & { refusal?: 'insufficient_balance' }> => {
      let response: JubianResponse
      await beforeSend?.(key)
      state.sent = true
      try {
        response = await client.request({ method: 'PUT', path: '/aigc/storyboard',
          body: payload as Record<string, unknown> })
      } catch (error) {
      // Every failed PUT is ambiguous: the provider may have applied it, and a
      // second request is exactly what must never happen. The ledger settle
      // below records `unknown`, which is the honest verdict. An explicit balance
      // refusal keeps its response evidence, so a resend the person asks for can
      // first prove that it created no task.
        state.putFailed = true
        state.putError = submissionFailure(error)
        const evidence = error instanceof JubianError && error.code === 'INSUFFICIENT_BALANCE' ? error.responseEvidence : undefined
        if (evidence !== undefined) {
          state.balanceRefused = true
          return { transport: { http_status: evidence.httpStatus, application_code: evidence.applicationCode },
            response_sha256: evidence.responseSha256, envelope_layout: 'unparsed', data: null, refusal: 'insufficient_balance' }
        }
        return { transport: { http_status: null, application_code: null }, response_sha256: null,
          envelope_layout: 'unparsed', data: null }
      }
      try {
        const afterRecords = await listAllVideoTasks(client, preview.scriptId, { signal })
        // The tasks that appeared across the PUT, whether or not any of them could be
        // claimed. An accepted PUT that claims nothing still created a task and may
        // already have billed it, so these ids are the caller's only handle on it.
        // "Appeared while we were submitting" is not "created by this request": the
        // claim below is what decides attribution, and these ids only say where to look.
        state.appearedIds = afterRecords.map(taskIdOf)
          .filter((value): value is string => value !== null)
          .filter(id => !beforeAllTaskIds.has(id))
        const hydrated = await hydrateRelated(client, afterRecords, preview.scriptId,
          preview.storyboardId, nativeEpisodeScope(preview.payload), signal)
        state.claim = classifyNewNativeCandidates(hydrated, expectationOf(preview, beforeTaskIds))
      } catch {
        state.reconciliationFailed = true
      }
      return response
    }, () => estimatedCostReservation(args), { scriptId: preview.scriptId,
      videoRecovery: { beforeTaskIds, videoPreviewPath: canonicalPreview },
      ...(refusalRecovery === undefined ? {} : { refusalRecovery }),
      async beforeReserve() {
        await assertNoEpisodePaidHold(previewPath, preview)
        assertModel?.(object(JSON.parse(String(preview.payload.modelConfig))))
      } })
  const putSent = state.sent || result.replayed
  const putOutcome = result.outcome
  // An accepted PUT whose task no candidate could claim is not "nothing happened": the
  // task exists and may already be billed. That case gets the verdict which states the PUT
  // happened, and keeps the ambiguous claim in its own field so the caller still knows not
  // to resubmit this preview.
  const acceptedUnclaimed = putOutcome === 'accepted' && state.claim.status === 'reconcile_conflict'
  const report = state.reconciliationFailed
    ? { status: 'reconcile_required', task_id: null, result_urls: [] as string[],
      next: 'PUT 已发出但第二次快照或认领失败：只做对账。用同一个 preview 和同一个 key 再调一次 submit_video。' }
    : claimReport(state.claim)
  await linkClaimedTask(ledger, key, report)
  if (state.balanceRefused) {
    return { ...result, preview_path: previewPath, idempotency_key: key, task_id: null, put_sent: putSent, put_outcome: putOutcome,
      before_task_ids: beforeTaskIds, put_error: state.putError, ...await balanceRefusalReport(client, args, signal) }
  }
  // A resend after a balance refusal that finds more than one new task for this package names them all.
  const doubled = recorded !== undefined && (state.claim.status === 'reconcile_conflict' || state.appearedIds.length > 1)
  const answer = { ...result, preview_path: previewPath, idempotency_key: key,
    ...report,
    status: state.putFailed || acceptedUnclaimed ? 'reconcile_required' : report.status,
    put_sent: putSent,
    put_outcome: putOutcome,
    ...(acceptedUnclaimed ? { claim_status: 'reconcile_conflict' } : {}),
    ...(state.appearedIds.length > 0 ? { new_task_ids: state.appearedIds } : {}),
    put_ambiguous: state.putFailed, before_task_ids: beforeTaskIds,
    put_error: state.putError,
    next: state.putFailed
      ? 'PUT 已尝试提交，put_error 保留了提供方拒绝或连接失败的原因；任务及计费仍需对账。'
        + '这个 key 不会再次发送 PUT：submitted 表示已找到任务，否则只用同一个 key 对账并处理报告的错误。'
      : acceptedUnclaimed
        ? 'PUT 已被提供方受理（很可能已计费），但没有一条候选能被完整认领：不要重新提交这个 preview。'
          + '按 new_task_ids 回读那些新任务（jubian_video subtasks），或人工核对归属。'
        : report.next }
  if (recorded === undefined) return answer
  if (!doubled) return { ...answer, next: `${String(answer.next)}${RESENT_UNWATCHED}` }
  return { ...answer, possible_double_charge: { task_ids: state.appearedIds },
    next: `${String(answer.next)}${RESENT_UNWATCHED}`
      + '这是余额不足后的重交，同一包出现了不止一个新任务，可能重复扣费。先用 jubian_video task 逐个读 new_task_ids 里的任务，'
      + '记下每个任务的实际扣费 real_cost、状态和创建时间；再照这个意思告诉用户，把任务 ID 和金额填进去：'
      + '「这一包剧变那边建了 N 个任务（任务 ID：…，各扣 … 元），可能多扣了一次。请在剧变网页（web.jubianai.net）这个项目的视频任务列表里'
      + '按这些任务 ID 核对；确认重复后，把项目名、这几个任务 ID、扣费金额和时间发给对接剧变的同事或剧变客服，申请退回多扣的那一笔。'
      + 'Muse 不能代为退款。」' }
}

/** What a resend's answer adds: it is not followed by the generation watch, so its result is read back by hand. */
const RESENT_UNWATCHED = '这一包是余额不足后的重交，不进后台出片跟进，出片后不会自动通知：过一会儿用 jubian_video subtasks 回读它的出片结果。'

/** Who resends a package after a balance refusal, as the ledger records it. */
const REFUSAL_ACTOR = 'tool-jubian'

/** How a package 剧变 refused for an insufficient balance is sent again. */
const BALANCE_RESUBMIT = '这一包是剧变以账户余额不足拒绝的。用户充值后明确要求重新提交时，用同一个 preview_path 和 idempotency_key 再调 submit_video，'
  + '带上 resubmit_basis（用户要求重交的原话）和第一次的 estimated_cost_cny、estimate_basis；工具先对账，确认那次没建任务才重发。'
  + '不要换 key、新建卡或改用批量提交绕过。'

function balanceRefused(record: JubianLedgerRecord): boolean {
  return record.method === 'storyboard_native_submit' && record.refusal === 'insufficient_balance'
    && (record.outcome === 'unknown' || record.outcome === 'not_sent')
}

/**
 * What a balance refusal tells the agent: which 剧变 account has no money, read with free GETs and never its token, that
 * the package was not submitted and the project budget is not the cause, and how the person's request resends it.
 * @param client - 剧变 client holding the stored sign-in.
 * @param args - The submission's estimate, repeated on a resend.
 * @param signal - Read cancellation.
 * @returns The refusal fields of the submission result.
 */
async function balanceRefusalReport(client: JubianClient, args: CostEstimate, signal: AbortSignal | undefined):
Promise<Record<string, unknown>> {
  const funds = await readAccountFunds(client, undefined, signal)
  const account = funds.jubian_account.status === 'read'
    ? { user_name: funds.jubian_account.user_name, nick_name: funds.jubian_account.nick_name } : null
  const name = account === null ? '' : `「${account.nick_name ?? account.user_name}」`
  return { status: 'balance_refused', refusal: 'insufficient_balance', account,
    available_cny: funds.jubian.status === 'read' ? funds.jubian.available_cny : null,
    resubmit_estimate: { estimated_cost_cny: args.estimated_cost_cny ?? null, estimate_basis: args.estimate_basis ?? null },
    next: `剧变时代账户（连接器里登录的${name || '那个账户'}）可用余额不足，剧变拒绝了这一包，没有提交成功；这跟 Muse 的项目预算无关。`
      + '停下：不重试、不换 key、不新建卡、不改用批量提交。照这个意思告诉用户，并说明是哪个账户：'
      + '「剧变账户余额不够，这一包没交上去，跟项目预算无关；充值后告诉我，我再提交这一包。」'
      + BALANCE_RESUBMIT }
}

/**
 * Reconcile only the original recorded intent using project-owned frozen evidence.
 * @param client - Authenticated read-only provider transport.
 * @param ledger - Original paid-intent ledger.
 * @param projectDir - Authorized project directory.
 * @param key - Original submission key; never generated by recovery.
 * @param signal - Read cancellation; omitted for a caller without a lifetime.
 * @returns Original-key evidence, or undefined when metadata cannot establish ownership.
 */
export async function recoverVideoSubmission(client: JubianClient, ledger: JubianLedger,
  projectDir: string, key: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
  signal?.throwIfAborted()
  const record = await ledger.find(requireKey(key))
  if (record === undefined) return undefined
  const project = await recoveryProject(resolve(projectDir), signal)
  const preview = await recordedVideoPreview(record, project, signal)
  if (preview === undefined) return undefined
  return submitVideoMethod(client, ledger, { preview_path: preview, idempotency_key: key }, undefined, true, signal)
}

/** One independently keyed preview within an approved video batch. */
export interface VideoBatchItem extends CostEstimate { preview_path: string; idempotency_key: string }

/** Deployment limits for one batch of storyboard-native submissions. */
export interface VideoBatchOptions { concurrency: number; maxItems: number }

/**
 * Resolve bounded video submission settings at plugin mount.
 * @param config - Deployment limits.
 * @returns Validated concurrency and item limit.
 */
export function resolveVideoBatchOptions(config: { videoBatchConcurrency?: number; videoBatchMaxItems?: number } = {}):
VideoBatchOptions {
  const concurrency = config.videoBatchConcurrency ?? 3
  const maxItems = config.videoBatchMaxItems ?? 100
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 8
    || !Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 100) {
    throw new JubianError('INVALID_ARGUMENT', 'videoBatchConcurrency must be 1..8 and videoBatchMaxItems must be 1..100')
  }
  return { concurrency, maxItems }
}

interface FrozenBatchItem extends VideoBatchItem { preview: NativeVideoPreview; beforeTaskIds: string[] }

async function batchPreview(item: VideoBatchItem): Promise<FrozenBatchItem> {
  const key = requireKey(item.idempotency_key)
  const source = resolve(item.preview_path)
  let previewPath: string
  let parsed: unknown
  try {
    const entry = await lstat(source)
    if (!entry.isFile() || entry.isSymbolicLink()) throw new JubianError('CONTRACT_CHANGED')
    previewPath = await realpath(source)
    parsed = JSON.parse(await readFile(previewPath, 'utf8'))
  }
  catch (error) { throw new JubianError('CONTRACT_CHANGED', `Unreadable video preview: ${(error as Error).name}`) }
  const preview = validateNativeVideoPreview(parsed)
  await validateProjectBinding(projectRootOfPreview(previewPath), preview.scriptId)
  if (key !== preview.idempotencyKey) throw new JubianError('CONTRACT_CHANGED', 'Video preview key differs from its fingerprint')
  return { ...item, preview_path: previewPath, idempotency_key: key, preview, beforeTaskIds: [] }
}

/**
 * Check fresh, frozen preview identities before persisting a Host generation watch.
 * Recorded requests retain their existing read-only reconciliation path.
 * @param ledger - Current project's write ledger.
 * @param packs - Preview file paths and original idempotency keys from the tool call.
 * @returns Once every fresh pack is clear of an operator hold.
 */
export async function assertNewNativeDispatchAllowed(ledger: JubianLedger,
  packs: readonly { previewPath: string; key: string }[]): Promise<void> {
  await Promise.all(packs.map(async ({ previewPath, key }) => {
    if (await ledger.find(key) !== undefined) return
    const item = await batchPreview({ preview_path: previewPath, idempotency_key: key })
    await assertNoEpisodePaidHold(item.preview_path, item.preview)
  }))
}

async function batchReadback(client: JubianClient, item: FrozenBatchItem): Promise<NativeClaim | null> {
  try {
    const records = await listAllVideoTasks(client, item.preview.scriptId)
    const hydrated = await hydrateRelated(client, records, item.preview.scriptId,
      item.preview.storyboardId, nativeEpisodeScope(item.preview.payload))
    return classifyNewNativeCandidates(hydrated, expectationOf(item.preview, item.beforeTaskIds))
  } catch (error) {
    // An accepted write still needs reconciliation when a transient read fails.
    void error
    return null
  }
}

/** Keep provider reconciliation reads bounded without occupying the paid PUT worker slots. */
function readLimiter(concurrency: number): <T>(operation: () => Promise<T>) => Promise<T> {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(operation: () => Promise<T>): Promise<T> => {
    if (active < concurrency) active += 1
    else await new Promise<void>((resolve) => { waiting.push(resolve) })
    try { return await operation() }
    finally {
      const next = waiting.shift()
      if (next === undefined) active -= 1
      else next()
    }
  }
}

async function submitReservedVideo(client: JubianClient, ledger: JubianLedger, item: FrozenBatchItem,
  beforeSend?: (key: string) => Promise<void>):
Promise<{ response_sha256: string | null
  outcome: 'accepted' | 'unknown'
  put_sent: boolean
  put_ambiguous: boolean
  put_error: { code: string; message: string } | null }> {
  let response: JubianResponse | undefined
  let errorDetail: { code: string; message: string } | null = null
  let sent = false
  try {
    await beforeSend?.(item.idempotency_key)
    sent = true
    response = await client.request({ method: 'PUT', path: '/aigc/storyboard', body: item.preview.payload })
  }
  catch (error) { errorDetail = submissionFailure(error) }
  const outcome = response !== undefined && acceptedWriteResponse(response.transport) ? 'accepted' : 'unknown'
  try {
    await ledger.settle(item.idempotency_key, { httpStatus: response?.transport.http_status ?? null,
      applicationCode: response?.transport.application_code ?? null,
      responseSha256: response?.response_sha256 ?? null, outcome })
  } catch (error) {
    // The persisted intent is enough to prohibit another send; report the failed settlement.
    void error
  }
  return { response_sha256: response?.response_sha256 ?? null, outcome,
    put_sent: sent, put_ambiguous: sent && outcome === 'unknown', put_error: errorDetail }
}

interface VideoBatchReport {
  total: number
  submitted: number
  reconcile_required: number
  results: Record<string, unknown>[]
}

/** A provider parent task shared across storyboards is not a distinct receipt for either pack. */
function videoBatchReport(claims: Record<string, unknown>[]): VideoBatchReport {
  const taskCounts = new Map<string, number>()
  for (const claim of claims) {
    const taskId = claim.task_id
    if (claim.status !== 'submitted' || typeof taskId !== 'string') continue
    taskCounts.set(taskId, (taskCounts.get(taskId) ?? 0) + 1)
  }
  const results = claims.map((claim) => {
    const taskId = claim.task_id
    if (claim.status !== 'submitted' || typeof taskId !== 'string' || taskCounts.get(taskId) === 1) return claim
    return { ...claim, status: 'reconcile_required', task_id: null, ambiguous_task_id: taskId, result_urls: [],
      next: '不同分镜回读到同一任务 ID，当前不能确认各包的独立归属。保留原 key，只读核对，不要重发 PUT。' }
  })
  const submitted = results.filter(result => result.status === 'submitted').length
  return { total: results.length, submitted, reconcile_required: results.length - submitted, results }
}

/**
 * Preflight every approved preview and the aggregate project budget, then submit distinct storyboards concurrently.
 * Any failed preflight or budget check sends zero PUTs. Every accepted item keeps its own original key;
 * ambiguous writes and shared task IDs require read-only reconciliation and never cause a batch resend.
 * @param client - Authenticated provider transport.
 * @param ledger - Persistent write and budget ledger.
 * @param args - Ordered preview/key pairs for one project.
 * @param options - Bounded deployment concurrency and batch size.
 * @param assertModel - Optional conversation choice check before reserving the complete batch.
 * @param beforeSend - Host watch fence persisted before each paid transport begins.
 * @returns Ordered per-item claims and aggregate status.
 */
export async function submitVideoBatchMethod(client: JubianClient, ledger: JubianLedger,
  args: { items?: VideoBatchItem[] | undefined }, options = resolveVideoBatchOptions(),
  assertModel?: (model: Record<string, unknown>) => void,
  beforeSend?: (key: string) => Promise<void>):
Promise<VideoBatchReport> {
  client.assertHistoryWritable()
  const raw = args.items
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > options.maxItems) {
    throw new JubianError('INVALID_ARGUMENT', 'video batch items must fit the configured item limit')
  }
  const items = await Promise.all(raw.map(batchPreview))
  const keys = items.map(item => item.idempotency_key)
  const boards = items.map(item => item.preview.storyboardId)
  const first = items[0] as FrozenBatchItem
  const root = projectRootOfPreview(first.preview_path)
  if (new Set(keys).size !== items.length || new Set(boards).size !== items.length
    || items.some(item => item.preview.scriptId !== first.preview.scriptId
      || projectRootOfPreview(item.preview_path) !== root)) {
    throw new JubianError('INVALID_ARGUMENT', 'video batch needs distinct keys and storyboards in one project')
  }
  const limitedRead = readLimiter(options.concurrency)
  const recorded = await Promise.all(keys.map(key => ledger.find(key)))
  recorded.forEach((entry, index) => {
    if (entry === undefined) return
    const item = items[index] as FrozenBatchItem
    assertRecordedVideo(entry, item.preview)
  })
  const existing = recorded.filter(entry => entry !== undefined)
  if (existing.length > 0) {
    if (existing.length !== items.length) {
      throw new JubianError('CONTRACT_CHANGED', 'A partially recorded batch needs read-only per-key reconciliation')
    }
    const confirmed = await Promise.all(items.map(async (item, index) => {
      const entry = await ledger.find(item.idempotency_key)
      if (entry === undefined) throw new JubianError('CONTRACT_CHANGED', 'No recorded video submission for this key')
      if (entry.record_id !== existing[index]?.record_id) throw new JubianError('CONTRACT_CHANGED', 'Recorded video submission identity changed')
      assertRecordedVideo(entry, item.preview)
      return entry
    }))
    const results = await Promise.all(confirmed.map((entry, index) => limitedRead(async () => {
      const item = items[index] as FrozenBatchItem
      const result = await reconcileNativePreview(client, ledger, entry, item.preview, item.preview_path)
      const identity = { storyboard_id: item.preview.storyboardId }
      return result.status === 'submitted' ? { ...result, ...identity } : { ...result, ...identity,
        status: 'reconcile_required', next: '批量提交已有原 key 记录，但当前回读不能完整确认归属；只读核对，不要重发 PUT。' }
    })))
    return videoBatchReport(results)
  }

  await Promise.all(items.map(item => assertNoEpisodePaidHold(item.preview_path, item.preview)))

  await Promise.all(items.map(item => limitedRead(async () => {
    const live = await livePreview(client, item.preview.storyboardId, item.preview.createdAt)
    await assertSelectionReady(ledger, live.scriptId, live.storyboardId, object(JSON.parse(String(live.payload.modelConfig))).prompt)
    if (live.idempotencyKey !== item.preview.idempotencyKey) throw stalePreview(item.preview, live)
  })))
  const firstRecords = await listAllVideoTasks(client, first.preview.scriptId)
  await Promise.all(items.map(item => limitedRead(async () => {
    const related = await hydrateRelated(client, firstRecords, item.preview.scriptId,
      item.preview.storyboardId, nativeEpisodeScope(item.preview.payload))
    const existing = classifyExistingNativeMatches(related, expectationOf(item.preview, []))
    if (existing.status !== 'none') {
      throw new JubianError('CONTRACT_CHANGED', `Storyboard ${item.preview.storyboardId} has a prior or ambiguous task`)
    }
    const legacyRecord = await recordedLegacyKey(ledger, item.preview)
    if (legacyRecord !== null) throw new JubianError('CONTRACT_CHANGED',
      `Storyboard ${item.preview.storyboardId} has recorded original key ${legacyRecord.key}; keep its original preview for read-only reconciliation; no new reservation or PUT sent`)
  })))
  const secondRecords = await listAllVideoTasks(client, first.preview.scriptId)
  const firstIds = firstRecords.map(taskIdOf).sort()
  const secondIds = secondRecords.map(taskIdOf).sort()
  if (stableJson(firstIds) !== stableJson(secondIds)) {
    throw new JubianError('CONTRACT_CHANGED', 'Project video tasks changed during batch preflight')
  }
  const beforeAll = new Set(secondIds)
  for (const item of items) {
    item.beforeTaskIds = secondRecords.filter(record => isRelatedTaskCandidate(record, item.preview.scriptId,
      item.preview.storyboardId)).map(taskIdOf).filter((id): id is string => id !== null)
  }
  const budgetReceipts: WriteBudgetReceipt[] = []
  await ledger.beginManyChecked(keys, async () => {
    const decisions = await Promise.all(items.map(item => checkBudget({ ledger,
      method: 'storyboard_native_submit', scriptId: item.preview.scriptId, quote: estimatedCostReservation(item) })))
    const budgets = decisions.map((budget) => {
      if (budget.status === 'refused' || budget.chargedAmount === undefined || budget.chargedUnit === undefined) {
        throw new JubianError('BUDGET_EXCEEDED', budget.reason)
      }
      return { amount: budget.chargedAmount, unit: budget.chargedUnit }
    })
    const total = budgets.reduce((sum, budget) => sum + (centsOf(budget.amount) as number), 0)
    if (!Number.isSafeInteger(total)) throw new JubianError('INVALID_ARGUMENT', 'Batch cost exceeds numeric range')
    const firstBudget = budgets[0] as { amount: string; unit: string }
    const aggregate = await checkBudget({ ledger, method: 'storyboard_native_submit',
      scriptId: first.preview.scriptId, quote: { amount: (total / 100).toFixed(2), unit: firstBudget.unit } })
    if (aggregate.status === 'refused') throw new JubianError('BUDGET_EXCEEDED', aggregate.reason)
    await Promise.all(items.map(item => assertNoEpisodePaidHold(item.preview_path, item.preview)))
    for (const item of items) assertModel?.(object(JSON.parse(String(item.preview.payload.modelConfig))))
    budgetReceipts.push(...decisions.map(decision => checkedWriteBudget('storyboard_native_submit', decision)))
    return items.map((item, index) => {
      const budget = budgets[index] as { amount: string; unit: string }
      return { idempotencyKey: item.idempotency_key,
        method: 'storyboard_native_submit' as const, scriptId: item.preview.scriptId,
        requestSha256: bodyHash(item.preview.payload), beforeTaskIds: item.beforeTaskIds,
        videoPreviewPath: item.preview_path, quotedAmount: budget.amount, quoteUnit: budget.unit }
    })
  })
  let nextIndex = 0
  const sent: Awaited<ReturnType<typeof submitReservedVideo>>[] = []
  const earlyReads: Promise<NativeClaim | null>[] = []
  await Promise.all(Array.from({ length: Math.min(options.concurrency, items.length) }, async () => {
    for (;;) {
      const index = nextIndex++
      const item = items[index]
      if (item === undefined) break
      sent[index] = await submitReservedVideo(client, ledger, item, beforeSend)
      earlyReads[index] = limitedRead(() => batchReadback(client, item))
    }
  }))
  const earlyClaims = await Promise.all(earlyReads)
  let finalRecords: Record<string, unknown>[] | null = null
  try { finalRecords = await listAllVideoTasks(client, first.preview.scriptId) }
  catch (error) { void error /* Per-item results remain unresolved when the final snapshot fails. */ }
  const appeared = finalRecords?.map(taskIdOf).filter((id): id is string => id !== null)
    .filter(id => !beforeAll.has(id)) ?? []
  const results = await Promise.all(items.map((item, index): Promise<Record<string, unknown>> => limitedRead(async () => {
    const write = sent[index] as (typeof sent)[number]
    let claim: NativeClaim | null = null
    if (finalRecords !== null) {
      try {
        const related = await hydrateRelated(client, finalRecords, item.preview.scriptId,
          item.preview.storyboardId, nativeEpisodeScope(item.preview.payload))
        claim = classifyNewNativeCandidates(related, expectationOf(item.preview, item.beforeTaskIds))
      } catch (error) { void error /* Do not turn missing readback into an identity-loss verdict. */ }
    }
    const report = write.outcome === 'accepted' && claim !== null && claim.status === 'matched'
      ? claimReport(claim) : null
    if (report !== null) await linkClaimedTask(ledger, item.idempotency_key, report)
    const submitted = report?.status === 'submitted'
    return { preview_path: item.preview_path, idempotency_key: item.idempotency_key,
      storyboard_id: item.preview.storyboardId, replayed: false, put_sent: write.put_sent,
      budget: budgetReceipts[index] as WriteBudgetReceipt,
      outcome: write.outcome, response_sha256: write.response_sha256,
      status: submitted ? 'submitted' : 'reconcile_required',
      task_id: submitted ? report.task_id : null, put_ambiguous: write.put_ambiguous,
      put_error: write.put_error,
      early_task_id: earlyClaims[index]?.status === 'matched' ? earlyClaims[index].taskId : null,
      project_new_task_ids: appeared,
      next: submitted ? report.next : '该预览已有写入意图，但最终身份未完整确认；按原 key 只读对账，不要重发 PUT。' }
  })))
  return videoBatchReport(results)
}
