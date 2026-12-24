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
import type { AssertVideoPaymentIntent, VideoPaymentTarget } from './video-intent.ts'
import { sameVideoProjectDirectory } from './video-submit-paths.ts'
import { increasedVideoEstimate, noteVideoEstimate, videoEstimate, type CheckVideoQuote } from './video-quote.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { hasPromptSpeech, matchesAttachedVoice, readVoiceCharacters, speakingVoices } from './video-voice-continuity.ts'
import { assertAudioNotHeld } from './audio-source.ts'
import { referenceAudioWarnings } from './audio-readback.ts'
import { lstat, mkdir, readFile, readdir, realpath } from 'node:fs/promises'
import { promptRiskReview } from './prompt-risk.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'
import { readVideoSources, resolveVideoSourceOptions } from './video-sources.ts'
import type { VideoSourceOptions } from './video-sources.ts'
import { checkCostumeMarkers, reviewCostumeSelection } from './costume-selection.ts'
import { basename, join, resolve, sep } from 'node:path'
import type { JubianClient, JubianLedger, JubianLedgerRecord, JubianResponse } from '@deepseek-ai/dsh-jubian'
import { centsOf, checkBudget, JubianError, readEpisodeVideoLimits, readEpisodeVideoReservations } from '@deepseek-ai/dsh-jubian'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import {
  assertImageReferenceConsistency, buildNativeVideoPreview, buildSubjectSelection, childrenOf, classifyExistingNativeMatches,
  classifyNewNativeCandidates, isExplicitUnusedSubject, isHappyWan480p, isRelatedTaskCandidate, matchesNativeEpisode,
  nativeEpisodeScope, nativeResultUrls,
  responseRecords, selectionState, stableJson, stableSha256, submissionSemantics, storyboardMaterials,
  taskIdOf, taskSemanticFields, taskStatusOf,
  terminalOutcome, validateNativeVideoPreview, verifySubjectSelection, wireText,
  referenceAudioUrls, normalizedPrompt, referenceVideoModeCorrection, resolveMaterialChannelIds, resolveVideoModel,
  subjectIdentitySignature,
} from '@deepseek-ai/dsh-jubian-api'
import type { HydratedTask, NativeClaim, NativeClaimExpectation, NativeEpisodeScope, NativeVideoPreview, SeedanceVideoModel,
  SubjectIdentityItem, SubjectSelectionRequest } from '@deepseek-ai/dsh-jubian-api'
import { acceptedWriteResponse, bodyHash, checkedWriteBudget, estimatedCostReservation, need, recordedWriteBudget, requireKey, writeUnderLedger } from './write.ts'
import type { CostEstimate, WriteBudgetReceipt } from './write.ts'
import type { VideoModelOption } from './video-session-types.ts'
import { atomicWriteJson } from './json-file.ts'
import { assertSelectionReady, clearReselection } from './reselection.ts'
import { assertAssetReferencesSettled, reviewAssetReferences } from './asset-reference-review.ts'
export { atomicWriteJson } from './json-file.ts'

/** The provider's page cap for task and material listings. */
const MAX_PAGES = 20
/** Rows requested per task-list page. */
const TASK_PAGE_SIZE = 100
const MAX_TASK_PAGES = 100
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
  return error instanceof JubianError ? { code: error.code, message: error.message }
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
    genType: wireText(modelConfig.genType),
    modelGenerationTypeId: wireText(modelConfig.modelGenerationTypeId),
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

const replacementTitle = /^EP(\d+)[-_]P(\d+)(?:R|[-_]FIX)$/iu

function revisedVideoPack(name: string) {
  return replacementTitle.exec(name) ?? /^EP(\d+)[-_]P(\d+)[-_][vr][1-9]\d*$/iu.exec(name)
    ?? /^EP(\d+)[-_][vr][1-9]\d*[-_]P(\d+)$/iu.exec(name)
}

/** Read the logical pack from the provider's numbered title. A canvas can contain several episodes.
 * @param name - Saved storyboard or task name read from the provider.
 * @returns Verified logical episode and pack when the provider names them unambiguously.
 */
export function namedVideoPack(name: unknown): Pick<VideoPaymentTarget, 'episode' | 'pack'> {
  if (typeof name !== 'string') return { episode: null }
  const title = /^EP(\d+)[-_]P(\d+)$/iu.exec(name) ?? revisedVideoPack(name)
    ?? /^第(\d+)集[-_ ]?(?:分镜|第)(\d+)镜?$/u.exec(name)
  const group = /^EP(\d+)[-_]G\d+$/iu.exec(name)
  // Group titles identify the episode. They do not satisfy a P-pack or shot-specific grant.
  const episode = Number(title?.[1] ?? group?.[1])
  if (!Number.isSafeInteger(episode) || episode < 1) return { episode: null }
  if (!title) return { episode }
  const pack = Number(title[2])
  return Number.isSafeInteger(pack) && pack > 0 ? { episode, pack } : { episode: null }
}

function titledVideoPack(name: string) {
  const prefix = /^(EP\d+[-_]P\d+)/iu.exec(name)
  if (!prefix) return
  const label = name.slice(prefix[0].length)
  const scene = /^[\p{Zs}\t]+场[\p{Zs}\t]*[1-9]\d*[\p{Zs}\t]*\p{Pd}[\p{Zs}\t]*[1-9]\d*/u.exec(label)
  const suffix = scene ? label.slice(scene[0].length) : label
  const boundary = scene ? /^[\p{Zs}\t]*[·•:：\p{Pd}][\p{Zs}\t]*|^[\p{Zs}\t]+/u : /^[ \t]+/u
  const caption = suffix.replace(boundary, '')
  if (caption === suffix || !/^\p{Script=Han}[\p{Script=Han}\p{P} ]{0,127}$/u.test(caption)) return
  if (/[零〇一二两三四五六七八九十百千万][\p{P} ]*(?:集|分?包|卡)/u.test(caption)) return
  if (scene && /[零〇一二两三四五六七八九十百千万][\p{P} ]*(?:组|版)/u.test(caption)) return
  return namedVideoPack(prefix[1])
}

/**
 * Read a card label in a full provider inventory whose episode axes are checked separately.
 * @param name - Provider storyboard name.
 * @returns The claimed episode and optional pack, or a null episode when the label is ambiguous.
 */
export function inventoryVideoPack(name: unknown): { episode: number | null; pack?: number } {
  return (typeof name === 'string' ? titledVideoPack(name.trim()) : undefined) ?? namedVideoPack(name)
}

/**
 * Read the episode without treating a pack number as an episode or a physical shot.
 * @param payload - Frozen provider storyboard.
 * @returns Episode identity and optional pack number, or a null episode when unresolved.
 */
export function previewEpisode(payload: Record<string, unknown>): { episode: number | null; pack?: number } {
  const name = payload.storyboardName
  const slot = typeof name === 'string' ? titledVideoPack(name.trim()) : undefined
  if (slot) {
    const { episodeCount, episodeId } = nativeEpisodeScope(payload)
    return episodeId && episodeCount && slot.episode === episodeCount ? slot : { episode: null }
  }
  if (typeof name !== 'string' || !/^分镜\s*0*[1-9]\d*$/u.test(name)) return namedVideoPack(name)
  const { episodeCount, episodeId } = nativeEpisodeScope(payload)
  return { episode: episodeId && episodeCount ? episodeCount : null }
}

/** Inspect numbered physical shots, not the pack suffix on a card title.
 * @param prompt - Prompt read from a storyboard version.
 * @returns The markers in the order they occur.
 */
export function physicalShots(prompt: unknown): number[] {
  return typeof prompt === 'string'
    ? Array.from(prompt.matchAll(/(?:第\s*(\d+)\s*镜(?:头)?|(?:镜头|shot)\s*#?\s*(\d+))/giu),
      marker => Number(marker[1] ?? marker[2])) : []
}

/** Read the addressed video job identity from a validated frozen preview.
 * @param path - Canonical preview path in the project.
 * @param preview - Validated preview.
 * @param suppliedPath - Original locator when physically normalizing a fresh paid preview.
 * @returns Project, episode and available shot identifiers.
 */
export function paymentTarget(path: string, preview: NativeVideoPreview, suppliedPath = path): VideoPaymentTarget {
  const projectDir = projectRootOfPreview(path)
  if (path !== suppliedPath && !sameVideoProjectDirectory(projectDir, projectRootOfPreview(suppliedPath))) {
    throw new JubianError('INVALID_ARGUMENT', '预览所在的实际项目与提交路径指向的项目不同。')
  }
  const config = typeof preview.payload.modelConfig === 'string' ? object(JSON.parse(preview.payload.modelConfig)) : {}
  const model = typeof config.modelId === 'string' && typeof config.resolution === 'string'
    ? { modelId: config.modelId, resolution: config.resolution,
      ...(typeof config.platformId === 'string' ? { platformId: config.platformId } : {}) } : undefined
  const shot = /^(?:第\d+集[-_ ]?第(\d+)镜|分镜\s*(\d+))$/u.exec(String(preview.payload.storyboardName))
  const label = shot && Number(shot[1] ?? shot[2])
  const markers = physicalShots(config.prompt)
  const episode = previewEpisode(preview.payload)
  const provider = nativeEpisodeScope(preview.payload)
  return { projectDir, previewPath: path, scriptId: preview.scriptId, key: preview.idempotencyKey,
    verifyVoice: async (name, receipt) => matchesAttachedVoice(preview, await readVoiceCharacters(projectDir), name, receipt),
    providerEpisodeId: provider.episodeCount === episode.episode ? provider.episodeId : null,
    ...(label ? { shotLabel: label, singleShot: markers.length === 1 && markers[0] === label } : {}),
    ...(markers.length ? { shotMarkers: markers } : {}),
    ...(replacementTitle.test(String(preview.payload.storyboardName)) ? { replacement: true } : {}),
    ...(typeof preview.payload.scriptName === 'string' ? { scriptName: preview.payload.scriptName } : {}),
    storyboardId: preview.storyboardId, ...episode, ...(model ? { model } : {}) }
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
  options: { signal?: AbortSignal | undefined; selectionAudit?: true; requireTotal?: true } = {}): Promise<Record<string, unknown>[]> {
  const { signal, selectionAudit } = options
  const collected: Record<string, unknown>[] = []
  const taskPages = new Map<string, number | null>()
  let knownTotal: number | null = null
  for (let pageNum = 1; pageNum <= MAX_TASK_PAGES; pageNum += 1) {
    signal?.throwIfAborted()
    const response = await client.request({ method: 'GET',
      path: `/admin/aigc/video/task/list?scriptId=${scriptId}&pageNum=${pageNum}&pageSize=${TASK_PAGE_SIZE}`
        + '&orderByColumn=createTime&orderBy=desc', ...(signal === undefined ? {} : { signal }) })
    const { page, knownTotal: pageTotal } = checkedInventoryPage(response, knownTotal)
    if (options.requireTotal && page.total === null) throw new JubianError('CONTRACT_CHANGED')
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
    if (pageNum === MAX_PAGES && knownTotal === null) break
  }
  throw new JubianError('CONTRACT_CHANGED', '视频任务历史未能完整读取，已停止写入。请保留原卡和订单，核对分页及总数，不要删除分镜。')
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
    const applicationCode = error.responseEvidence?.applicationCode ?? /unmapped envelope code ([0-9]+)/u.exec(error.detail ?? '')?.[1]
    const httpStatus = error.responseEvidence?.httpStatus ?? /^HTTP ([0-9]+)$/u.exec(error.detail ?? '')?.[1]
    let guidance = 'free read failed; address the reported read error before continuing'
    if (error.code === 'NETWORK_ERROR' && httpStatus === undefined) {
      if (error.detail === 'request aborted') guidance = 'free read cancelled; stop this operation'
      else if (error.detail?.startsWith('TLS certificate rejected (')) guidance = 'free read failed certificate verification; resolve the trust error'
      else guidance = 'free read failed due to a network error; once connectivity recovers, recheck only the failed read-only step'
    }
    throw new JubianError(error.code, `prepare_video stage=${stage}`
      + (applicationCode === undefined ? '' : `; remote_code=${applicationCode}`)
      + (httpStatus === undefined ? '' : `; http_status=${httpStatus}`)
      + `; paid_request_sent=false; ${guidance}; keep any existing preview and original key`
      + '; if an order exists or payment is uncertain, reconcile the original order'
      + '; do not resubmit, change assets, or request new paid authorization because of this read failure')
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
 * @returns The live storyboard, its verified parents and the project picker used to check named looks.
 */
async function loadLiveInputs(client: JubianClient, storyboardId: number):
Promise<{ storyboard: Record<string, unknown>; assets: Record<string, unknown>[]; rows: Record<string, unknown>[] }> {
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
    Object.assign(asset, resolveMaterialChannelIds(row, asset))
  }
  return { storyboard: resolved ? { ...storyboard, storyboardMaterialList: orderedMaterials } : storyboard,
    assets: [...byId.values()], rows }
}

/**
 * Read the live video catalogue without treating a single model as a list envelope.
 * @param client - Provider transport for the current account.
 * @returns The task-type 1 catalogue for exact selector resolution.
 */
export async function videoCatalogue(client: JubianClient): Promise<unknown> {
  const response = await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=1' })
  if (response.envelope_layout !== 'array-single') return response.data
  const record = object(response.data)
  return Object.hasOwn(record, 'rows') || Object.hasOwn(record, 'list') ? record : [record]
}

/** Compare a proposed shot with a fresh native read, without changing the board.
 * @param client - Project client.
 * @param target - Validated frozen target.
 * @param checkQuote - Optional verification that the live price still agrees with the current preview.
 * @param inspected - Reuse the native read for a same-call comparison with the full inventory.
 * @returns Whether the live preview has the same identity, project and full version.
 */
export async function currentShotVersion(client: JubianClient, target: VideoPaymentTarget, checkQuote?: CheckVideoQuote,
  inspected?: (row: Record<string, unknown>, parents: Record<string, unknown>[]) => void): Promise<boolean> {
  if (!target.storyboardId || !target.key) return false
  const { preview: live, storyboard, assets } = await livePreview(client, target.storyboardId, new Date().toISOString(), checkQuote)
  if (live.scriptId !== target.scriptId || live.storyboardId !== target.storyboardId || live.idempotencyKey !== target.key) return false
  inspected?.(storyboard, assets)
  return true
}

function selectionModel(catalogue: unknown, config: Record<string, unknown>, imageCount: number, emptyCard: boolean): SeedanceVideoModel {
  const current = resolveVideoModel(catalogue, config)
  if (imageCount < 2 || current.ratio !== '9:16' || current.genType !== 1) return current
  const missingSelector = !wireText(config.modelGenerationTypeId)?.trim()
    && wireText(config.videoStandardId)?.trim() === String(current.standardId)
  if (!emptyCard && !missingSelector) return current
  const reference = resolveVideoModel(catalogue, { ...config, genType: 3 })
  const options = responseRecords(catalogue).filter(row => row.platformId === current.platformId
    && row.modelId === current.modelId && Number(row.id ?? row.standardId) === current.standardId)
  if (options.length !== 1 || reference.standardId !== current.standardId || reference.videoStandardId !== current.videoStandardId
    || reference.modelGenerationTypeId === current.modelGenerationTypeId) {
    throw new JubianError('CONTRACT_CHANGED', '目录中的生成方式与视频规格无法唯一对应，未改动卡片。')
  }
  return reference
}

function matchesVideoSettings(saved: Record<string, unknown>, expected: Partial<SeedanceVideoModel>): boolean {
  return Object.entries(expected).every(([field, value]) => {
    const actual = wireText(saved[field])?.trim()
    return typeof value === 'number' ? actual !== undefined && /^\d+$/.test(actual) && Number(actual) === value
      : actual === value
  })
}

/**
 * Require both saved binding lists before changing or preparing a HappyWan subject card.
 * @param storyboard - The card before any write, including both material sources.
 * @param model - Exact target model resolved from the current catalogue.
 */
export function assertStoryboardBindings(storyboard: Record<string, unknown>, model: SeedanceVideoModel): void {
  if (!isHappyWan480p(model)) return
  const raw = storyboard.modelConfig
  const saved = raw === undefined || raw === null || raw === '' ? {} : object(typeof raw === 'string' ? JSON.parse(raw) : raw)
  const configRows = storyboardMaterials({ storyboardMaterialList: saved.materialList ?? [] }).materials
  const rows = storyboardMaterials({ storyboardMaterialList: storyboard.storyboardMaterialList ?? [] }).materials
  if (!rows.length && !configRows.length) return
  if (!rows.length || !configRows.length || typeof saved.prompt !== 'string'
    || !verifySubjectSelection(storyboard, selectionState(configRows, normalizedPrompt(saved.prompt), saved)).matches) {
    throw new JubianError('CONTRACT_CHANGED',
      'REFERENCE_BINDINGS_UNVERIFIED: 卡片与模型的已绑定素材不一致。先 get 核对图片和声音，用 select_assets 重新绑定图片并回读。')
  }
}

/** Build a read-only preview, retaining the pure builder's package-authored validation details. */
async function assertCurrentEstimate(ledger: JubianLedger, key: string, amount: string | undefined,
  estimate: ReturnType<typeof videoEstimate>) {
  const changed = await increasedVideoEstimate(ledger.root, key, amount, estimate)
  if (changed) throw new JubianError('INVALID_ARGUMENT', changed.reason)
}

async function livePreview(client: JubianClient, storyboardId: number, createdAt: string, checkQuote?: CheckVideoQuote) {
  let inputs: Awaited<ReturnType<typeof loadLiveInputs>>
  try { inputs = await loadLiveInputs(client, storyboardId) }
  catch (error) {
    if (!(error instanceof JubianError) || error.detail?.includes('stage=')
      || error.detail?.startsWith('IMAGE_REFERENCE_CONFLICT:')) throw error
    throw new JubianError(error.code, 'prepare_video stage=subject_validation; paid_request_sent=false; '
      + 'check subject identity, project, active status and official image URL')
  }
  const { storyboard, assets } = inputs
  const models = await preflightRead('model_catalogue_read', () => videoCatalogue(client))
  try {
    const preview = buildNativeVideoPreview({ storyboard, assets, models, createdAt })
    const saved = object(typeof storyboard.modelConfig === 'string' ? JSON.parse(storyboard.modelConfig) : storyboard.modelConfig)
    checkCostumeMarkers(preview.scriptId, inputs.rows, String(saved.prompt), preview.assetSummary.orderedAssets
      .map(asset => ({ material_key: asset.materialKey, asset_id: asset.materialAssetId })))
    if (isHappyWan480p(saved)) {
      const model = resolveVideoModel(models, saved)
      assertStoryboardBindings(storyboard, model)
      if (!matchesVideoSettings(saved, model)) throw new JubianError('CONTRACT_CHANGED',
        'VIDEO_SELECTORS_UNVERIFIED: 卡片生成方式或规格与当前目录不符。先 select_assets 核对并回读，不要沿用旧预览。')
    }
    const estimate = () => videoEstimate(preview, models, previewEpisode(preview.payload).episode)
    checkQuote?.(preview.idempotencyKey, estimate())
    return { preview, estimate, storyboard, assets }
  }
  catch (error) {
    if (!(error instanceof JubianError) || error.code === 'INVALID_ARGUMENT'
      || error.detail?.startsWith('IMAGE_REFERENCE_CONFLICT:')) throw error
    throw new JubianError(error.code, 'prepare_video stage=preview_validation; paid_request_sent=false; '
      + (error.detail ?? 'check official materials and the saved ratio, model and duration'))
  }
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

async function taskWithChildren(client: JubianClient, taskId: string, signal?: AbortSignal) {
  const task = await taskDetail(client, taskId, signal)
  return { task, allChildren: await listSubtasks(client, taskId, signal) }
}

type ReadTaskWithChildren = (id: string) => ReturnType<typeof taskWithChildren>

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
 * @param warnings - Notices from reconciling historical episode fields.
 * @param requireUnused - Reject potential ownership that the provider cannot verify.
 * @param readTask - Optional read shared within one immutable task inventory check.
 * @returns One hydrated entry per provably related task, each with its storyboard-matching children.
 */
async function hydrateRelated(client: JubianClient, records: Record<string, unknown>[],
  scriptId: number, storyboardId: number, episode: NativeEpisodeScope, signal?: AbortSignal,
  warnings = new Set<string>(), requireUnused = false, readTask?: ReadTaskWithChildren): Promise<HydratedTask[]> {
  const related = records.filter(record => isRelatedTaskCandidate(record, scriptId, storyboardId)).flatMap((record) => {
    const scope = nativeEpisodeScope(record, warnings), conflict = conflictingEpisode(scope, episode)
    return statesStoryboard(record, storyboardId) || conflict || matchesNativeEpisode({ ...scope }, episode)
      ? [{ record, scope, conflict }] : []
  })
  if (related.length > MAX_HYDRATED_TASKS) throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID',
    `VIDEO_TASK_SCAN_LIMIT: storyboard ${storyboardId} has ${related.length} candidate tasks after episode filtering (limit ${MAX_HYDRATED_TASKS}; episodeId=${episode.episodeId}, episodeCount=${episode.episodeCount ?? null}). Reconcile task ownership or repair missing episode fields before submitting. This check is read-only; keep the original preview and key.`)
  const hydrated: HydratedTask[] = []
  for (const { record, scope, conflict } of related) {
    const taskId = taskIdOf(record) as string
    signal?.throwIfAborted()
    const { task, allChildren } = await (readTask ? readTask(taskId) : taskWithChildren(client, taskId, signal))
    const children = childrenOf(allChildren, storyboardId)
    if (children.length === 0 && !statesStoryboard(record, storyboardId) && !statesStoryboard(task, storyboardId)) {
      if ((conflict || requireUnused) && !belongsToAnotherStoryboard(task, allChildren, taskId, scriptId, storyboardId)) {
        if (conflict) episodeConflict(taskId, storyboardId, scope, episode, 'unverified')
        throw new JubianError('INVALID_ARGUMENT', `无法排除分镜卡 ${storyboardId} 已有生成任务。请只读核对原任务 ${taskId}，不要重投。`)
      }
      continue
    }
    for (const actual of [scope, nativeEpisodeScope(task, warnings)]) {
      if (conflictingEpisode(actual, episode) || !matchesNativeEpisode({ ...actual }, episode)) {
        episodeConflict(taskId, storyboardId, actual, episode, 'same_storyboard')
      }
    }
    hydrated.push({ taskId, task, children })
  }
  return hydrated
}

function priorCard(card: number, detail: string): HarnessError {
  return new HarnessError('分镜卡 ' + String(card) + ' 已有生成记录。' + detail
    + ' 本次未发送生成请求，保留预览。请先查原单，不要换键重投；其他无关分镜可继续。', 'VIDEO_PRIOR_TASK')
}

function localCard(record: JubianLedgerRecord): number {
  return record.video_storyboard_id ?? Number(/^storyboard-(\d+)-/u.exec(basename(record.video_preview_path ?? ''))?.[1])
}

async function checkCardReservations(ledger: JubianLedger, project: number, cards: Set<number>, reviewed?: Set<string>) {
  for (const record of await ledger.records()) {
    if (record.script_id !== project || record.method !== 'storyboard_native_submit' || record.outcome === 'not_sent') continue
    const card = localCard(record)
    if (cards.has(card) && !reviewed?.has(record.record_id)) {
      throw priorCard(card, '本地已有其他版本的付费预留或待核订单。')
    }
  }
}

async function submissionHistory(client: JubianClient, records: Record<string, unknown>[], preview: NativeVideoPreview,
  signal?: AbortSignal, warnings = new Set<string>(), shared = new Map<string, ReturnType<typeof listSubtasks>>()) {
  const episode = nativeEpisodeScope(preview.payload)
  const inEpisode = (row: Record<string, unknown>) => {
    const scope = nativeEpisodeScope(row, warnings)
    return episode.episodeId !== null && scope.episodeId === episode.episodeId && !conflictingEpisode(scope, episode)
  }
  const compatibleEpisode = (row: Record<string, unknown>) => {
    const scope = nativeEpisodeScope(row, warnings)
    return !conflictingEpisode(scope, episode) && matchesNativeEpisode({ ...scope }, episode)
  }
  const readChildren = (taskId: string) => {
    const pending = shared.get(taskId) ?? listSubtasks(client, taskId, signal)
    shared.set(taskId, pending)
    return pending
  }
  let checked = 0
  const { scriptId, storyboardId } = preview
  const candidates = records.map((record) => {
    if (!Array.isArray(record.subTaskList) || !record.subTaskList.length || statesStoryboard(record, storyboardId)
      || !isRelatedTaskCandidate({ scriptId: record.scriptId, taskType: record.taskType }, scriptId, storyboardId)) return record
    if (record.subTaskList.some((child: unknown) => child && typeof child === 'object' && 'storyboardId' in child
      && wireText(child.storyboardId) === String(storyboardId))) {
      throw priorCard(storyboardId, '同一任务的子项列出了本卡，请先按原任务核对子结果。')
    }
    return { ...record, subTaskList: undefined }
  })
  const checkUnassigned = (taskId: string, task: Record<string, unknown>, children: Record<string, unknown>[]) => {
    const peer = task.storyboardId != null
    for (const child of children) {
      if (child.storyboardId != null || wireText(child.aigcVideoTaskId) !== taskId || wireText(child.scriptId) !== String(scriptId)
        || !(peer ? inEpisode(child) : compatibleEpisode(child))) continue
      const claim = classifyExistingNativeMatches([{ taskId, task: peer ? child : task, children: [child] }], expectationOf(preview, []))
      if (claim.status === 'matched' && (inEpisode(task) && inEpisode(child) || !claim.warnings?.length)) {
        throw new HarnessError('分镜卡 ' + String(storyboardId) + ' 与同项目原任务 ' + taskId
          + ' 的素材和生成配置一致，但归属未核清。只用 jubian_video subtasks 核对原任务，不认领、不重投；其他卡可继续。', 'VIDEO_PRIOR_TASK')
      }
    }
  }
  const unassigned = new Set<string>()
  const history = await hydrateRelated(client, candidates, scriptId, storyboardId, nativeEpisodeScope(preview.payload),
    signal, warnings, false, async (taskId) => {
      const entry = { task: await taskDetail(client, taskId, signal), allChildren: await readChildren(taskId) }
      checked++
      if (entry.task.storyboardId == null && taskIdOf(entry.task) === taskId && wireText(entry.task.scriptId) === String(scriptId)
        && (!entry.allChildren.length || entry.allChildren.some(child => child.storyboardId == null))) {
        unassigned.add(taskId)
        if (wireText(entry.task.taskType) === '1' && compatibleEpisode(entry.task)) {
          checkUnassigned(taskId, entry.task, entry.allChildren)
        }
      }
      return entry
    })
  for (const match of history) unassigned.delete(match.taskId)
  if (unassigned.size) {
    const { data } = await client.request({ method: 'GET', path: `/aigc/storyboard/byStoryboard/${storyboardId}`,
      ...(signal === undefined ? {} : { signal }) })
    const links = responseRecords(data && typeof data === 'object' && !('rows' in data) && 'list' in data ? data.list : data)
    if (links.some(link => unassigned.has(taskIdOf(link) ?? '') && wireText(link.storyboardId) === String(storyboardId)
      && wireText(link.scriptId) === String(scriptId))) throw priorCard(storyboardId, '原卡关联了尚未核清子项归属的任务。')
  }
  const peers = records.filter(record => record.storyboardId != null && !statesStoryboard(record, storyboardId)
    && wireText(record.scriptId) === String(scriptId) && wireText(record.taskType) === '1' && inEpisode(record))
  if (checked + peers.length > MAX_HYDRATED_TASKS) throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID',
    'VIDEO_TASK_SCAN_LIMIT: 同集候选超出核验上限，保留原预览和原键，不重投。')
  for (const peer of peers) {
    signal?.throwIfAborted()
    const taskId = taskIdOf(peer) as string
    const children = await readChildren(taskId)
    const named = childrenOf(children, storyboardId).filter(child => wireText(child.scriptId) === String(scriptId) && inEpisode(child))
    if (named.length) {
      const detail = named.every(child => wireText(child.aigcVideoTaskId) === taskId) ? '子项列出了本卡' : '子项列出了本卡但父号未核实'
      throw priorCard(storyboardId, '同集任务 ' + taskId + ' 的' + detail + '，请用 jubian_video subtasks 只读核对。')
    }
    checkUnassigned(taskId, peer, children)
  }
  return history
}

async function reviewCardHistory(ledger: JubianLedger, preview: NativeVideoPreview, history: HydratedTask[],
  target: VideoPaymentTarget | undefined, amount: string | undefined, intent?: AssertVideoPaymentIntent) {
  if (!history.length) return
  const { scriptId, storyboardId } = preview
  const previous: string[] = []
  for (const { taskId, task, children } of history) {
    const child = children[0]
    if (!/^[1-9]\d*$/u.test(taskId) || taskIdOf(task) !== taskId || wireText(task.scriptId) !== String(scriptId) || task.taskType !== 1
      || children.length !== 1 || !child || wireText(child.aigcVideoTaskId) !== taskId
      || (task.storyboardId != null && !statesStoryboard(task, storyboardId))
      || (child.scriptId != null && wireText(child.scriptId) !== String(scriptId))
      || !Number.isSafeInteger(child.id) || Number(child.id) < 1
      || terminalOutcome(taskStatusOf(task)) !== 'succeeded' || terminalOutcome(taskStatusOf(child)) !== 'succeeded'
      || !nativeResultUrls(child).length) {
      throw priorCard(storyboardId, '旧任务在途、未成功或来源证据不完整。')
    }
    previous.push(taskId + '/' + String(child.id))
  }
  const decline = () => priorCard(storyboardId, '请优先复用成功回片；确需重新付费时，单独核对该卡的新预览和费用。')
  if (!target || !amount || !intent?.reviewRetake) throw decline()
  const reviewed = new Set<string>(), claimed = new Set<string>()
  let project: ReturnType<typeof recoveryProject> | undefined
  for (const record of await ledger.records()) {
    if (record.script_id !== scriptId || record.method !== 'storyboard_native_submit'
      || record.outcome === 'not_sent' || localCard(record) !== storyboardId) continue
    const unresolved = () => priorCard(storyboardId, '尚有未核实的本地预留。')
    if (record.outcome !== 'accepted' || !record.before_task_ids) throw unresolved()
    const path = await recordedVideoPreview(record, await (project ??= recoveryProject(target.projectDir)))
    if (!path) throw unresolved()
    let original: NativeVideoPreview
    try { original = validateNativeVideoPreview(JSON.parse(await readFile(path, 'utf8'))) }
    catch { throw unresolved() }
    if (original.idempotencyKey !== record.idempotency_key || original.storyboardId !== storyboardId
      || original.scriptId !== scriptId || bodyHash(original.payload) !== record.request_sha256) throw unresolved()
    const match = classifyExistingNativeMatches(history.filter(item => !record.before_task_ids?.includes(item.taskId)),
      expectationOf(original, []))
    if (match.status !== 'matched' || claimed.has(match.taskId)) throw unresolved()
    claimed.add(match.taskId)
    reviewed.add(record.record_id)
  }
  if (!await intent.reviewRetake(target, previous, amount)) throw decline()
  return reviewed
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

function linkedClaim(claim: NativeClaim, scriptId: number): NativeClaim {
  if (claim.status === 'matched' && (taskIdOf(claim.task) !== claim.taskId
    || wireText(claim.child.aigcVideoTaskId) !== claim.taskId
    || claim.child.scriptId != null && wireText(claim.child.scriptId) !== String(scriptId))) return { status: 'reconcile_conflict' }
  return claim
}

const reconcileOriginalVideo = '用 jubian_storyboard reconcile_video 传项目目录和原 idempotency_key 只读对账，不要重发 PUT。'

/** Turn one claim into the model-facing status plus the reconciliation guidance it earns. */
function claimReport(claim: NativeClaim): VideoClaimReport {
  if (claim.status === 'matched') {
    const urls = nativeResultUrls([claim.task, claim.child])
    return { status: 'submitted', task_id: claim.taskId, ...(claim.warnings ? { warnings: claim.warnings } : {}), task_status: taskStatusOf(claim.task, claim.child) || null,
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
      next: '出现多个候选或证据不完整：只做对账。不要再次提交同一个 preview。' }
  }
  return { status: 'reconcile_required', task_id: null,
    next: '待对账：尚未核实该分镜的任务号。' + reconcileOriginalVideo }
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
async function assertNoEpisodePaidHold(previewPath: string, preview: NativeVideoPreview, warnings?: Set<string>): Promise<void> {
  const requestedRoot = projectRootOfPreview(previewPath)
  await assertProjectNoEpisodePaidHold(requestedRoot, preview, warnings)
  const physicalRoot = projectRootOfPreview(await realpath(previewPath))
  if (physicalRoot !== requestedRoot) {
    await validateProjectBinding(physicalRoot, preview.scriptId)
    await assertProjectNoEpisodePaidHold(physicalRoot, preview, warnings)
  }
}

async function readEpisodeState(projectRoot: string, allowMissing: boolean): Promise<Record<string, unknown>> {
  let raw: string
  try { raw = await readFile(join(projectRoot, 'pipeline_state.json'), 'utf8') }
  catch (error) {
    if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  const state = stateRecord(JSON.parse(raw.replace(/^\uFEFF/u, '')))
  if (!state || (state.episodes !== undefined && !stateRecord(state.episodes))) throw new Error('Invalid episode state')
  return state
}

async function assertProjectNoEpisodePaidHold(projectRoot: string, preview: NativeVideoPreview, warnings?: Set<string>): Promise<void> {
  let state: Record<string, unknown>
  try { state = await readEpisodeState(projectRoot, true) }
  catch {
    warnings?.add('项目状态首次读取失败，正在重新读取；已有任务仍可使用原键查询。')
    await new Promise<void>((resolve) => { setTimeout(resolve, 100) })
    try { state = await readEpisodeState(projectRoot, false) } catch {
      throw new JubianError('CONTRACT_CHANGED', 'EPISODE_STATE_UNREADABLE：无法核对本项目的 pipeline_state.json。请先恢复状态文件，再提交新付费视频。')
    }
  }
  const episodes = stateRecord(state.episodes)
  if (!episodes) return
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

/**
 * Prepare one storyboard-native video package without any remote write.
 * @param client - Jubian transport.
 * @param ledger - Account-local selection requirements from in-place edits.
 * @param args - `storyboard_id`, `project_dir` and an optional `content_duration_ms` cross-check.
 * @param review - Resolved optional literal-term review settings.
 * @param sourceOptions - Optional bounded existing-video scan settings, resolved before reading history.
 * @param signal - Foreground cancellation for advisory history reads.
 * @param onPrepared - Optional Host recorder of the successfully frozen native selection.
 * @returns The persisted preview, its path and advisory findings; existing-video evidence is not part of its fingerprint.
 * @throws {JubianError} When a live identity or setting fails.
 * @throws {JubianProjectBindingError} When the local project binding fails.
 */
export async function prepareVideoMethod(client: JubianClient, ledger: JubianLedger, args: {
  storyboard_id?: number | undefined
  project_dir?: string | undefined
  content_duration_ms?: number | undefined
}, review?: PromptRiskReviewOptions, sourceOptions?: VideoSourceOptions,
signal?: AbortSignal, onPrepared?: (target: VideoPaymentTarget) => true | void): Promise<Record<string, unknown>> {
  const storyboardId = positiveInteger(need(args.storyboard_id))
  const { preview, estimate } = await livePreview(client, storyboardId, new Date().toISOString())
  const binding = await validateProjectBinding(need(args.project_dir), preview.scriptId)
  const project = await realpath(binding.project_root)
  const modelConfig = JSON.parse(String(preview.payload.modelConfig)) as Record<string, unknown>
  await assertSelectionReady(ledger, preview.scriptId, storyboardId, modelConfig.prompt)
  const duration = positiveInteger(modelConfig.duration)
  const contentDurationMs = (duration - 1) * 1000
  if (args.content_duration_ms !== undefined && args.content_duration_ms !== contentDurationMs) {
    throw new JubianError('CONTRACT_CHANGED')
  }
  const root = join(project, 'video_tasks')
  const destination = resolve(root, `storyboard-${storyboardId}-${preview.idempotencyKey.slice(0, 12)}`
    + '.storyboard-native.prepared.json')
  const previewEntry = async (path: string, kind: 'directory' | 'file') => {
    const entry = await lstat(path, { bigint: true })
    if (kind === 'directory' ? !entry.isDirectory() : !entry.isFile()) throw new JubianError('CONTRACT_CHANGED')
    const identity = `${entry.dev}:${entry.ino}`
    return kind === 'directory' ? identity : `${identity}:${entry.size}:${entry.mtimeNs}`
  }
  await mkdir(root, { recursive: true })
  const directory = await previewEntry(root, 'directory')
  await atomicWriteJson(destination, preview)
  const written = await previewEntry(destination, 'file')
  const audio = storyboardMaterials(preview.payload).materials.filter(material => material.materialType === 'audio')
  const speakers = speakingVoices(preview, await readVoiceCharacters(project))
  const hasDialogue = speakers.length > 0 || hasPromptSpeech(String(modelConfig.prompt))
  const sceneVoiceOnly = speakers.some(speaker => speaker.scene_voice_only)
  const existingVideoSources = await readVideoSources(client,
    { script_id: preview.scriptId, storyboard_id: storyboardId }, sourceOptions ?? resolveVideoSourceOptions(), signal,
    undefined, preview.payload)
  const voiceContinuityReview = hasDialogue
    ? audio.length === 0
      ? { status: 'dialogue_without_voice_reference',
        message: '本卡有对白，但未绑定任何声线参考。首包可作为取样来源；若同一角色还会在后续包说话，先核对首包实际声线并绑定同一角色的认可参考，再提交后续包。仅重复文字描述不能保证跨包同音色。' }
      : { status: 'voice_reference_present_unverified',
        message: '本卡有音频参考，仍须逐角色核对实际说话人、引用身份及生成后的听感；存在参考不保证同音色。' }
    : { status: 'no_dialogue_detected', message: '未从本卡提示词识别到明确对白；若原剧本本镜有对白，仅核对本镜说话人与声线。' }
  const assetReferenceReview = await reviewAssetReferences(project, String(modelConfig.prompt),
    () => nativeEpisodeScope(preview.payload).episodeCount, preview)
  const preparedEstimate = estimate()
  if (preparedEstimate && !client.isHistoryReadOnly()) await noteVideoEstimate(ledger.root, preview.idempotencyKey, preparedEstimate)
  if (await realpath(binding.project_root) !== project || await previewEntry(root, 'directory') !== directory
    || await previewEntry(destination, 'file') !== written) {
    throw new JubianError('CONTRACT_CHANGED', 'Video preview location changed during preparation')
  }
  const quoted = onPrepared?.(paymentTarget(destination, preview))
  return { ...preview, preview_path: destination, content_duration_ms: contentDurationMs,
    ...(quoted ? { video_estimate: preparedEstimate ?? null } : {}),
    submission_ref: { preview_path: destination, idempotency_key: preview.idempotencyKey },
    existing_video_sources: existingVideoSources,
    storyboard_duration_seconds: duration,
    voice_continuity_review: { ...(sceneVoiceOnly ? { status: 'scene_voice_without_sample',
      message: '该角色的独立画外对白可随本卡生成；仅用于本镜，不是可登记的清晰样本，不替代已绑定角色的声线。' }
      : voiceContinuityReview), ...(speakers.length ? { speakers } : {}) },
    asset_reference_review: assetReferenceReview,
    ...promptRiskReview([{ storyboard_id: storyboardId,
      card_name: typeof preview.payload.storyboardName === 'string' ? preview.payload.storyboardName : null,
      prompt: String(modelConfig.prompt) }], review),
    ...referenceAudioWarnings(modelConfig, audio, preview.warnings),
    audio_references: audio.map(material => ({ material_key: material.materialKey, material_url: material.materialUrl,
      duration_seconds: material.audioDuration ?? null,
      duration_basis: material.audioDuration === undefined || material.audioDuration === null
        ? 'unavailable' : 'saved_metadata', duration_verified: false })),
    next: (speakers.some(speaker => speaker.status === 'bind_existing' || speaker.status === 'identify_period')
      ? 'voice_continuity_review.speakers 列出了需要核实或重新绑定的角色；保留其他角色的已确认绑定。' : '')
      + (speakers.some(speaker => speaker.unverified_material_keys?.length)
        ? 'unverified_material_keys 指明当前说话人的未核实引用；仅核对该角色同时期已采用的原素材，用 audio_preview/audio_apply 修正并回读，勿新建声线或修改其他角色。' : '')
      + (speakers.some(speaker => speaker.status === 'identify_speaker')
        ? 'voice_continuity_review.speakers 存在未登记身份的画外说话人。先按剧本登记角色及声线时期，无须补人物图。' : '')
      + (!sceneVoiceOnly && voiceContinuityReview.status === 'dialogue_without_voice_reference'
        ? '本卡有对白但没有声线参考；跨包角色请先核对首包声音并绑定后续包。' : '')
      + (sceneVoiceOnly ? 'scene_voice_without_sample 只说明本镜不必等待取样。按原预览核对已有声线和原单；不要截取此对白登记长期声线。' : '')
      + (assetReferenceReview.status === 'review' || assetReferenceReview.status === 'project_mismatch'
        ? `asset_reference_review：${assetReferenceReview.message}` : '')
      + 'existing_video_sources 保留原卡历史成片；提取或复用时先采用已核实来源，查询未完成不等于没有成片。'
      + 'prepare 只写 preview：不 PUT、不创建任务、不收费。用户最新请求若为只预览或先看，到此展示结果，'
      + '不沿用此前制作授权进入付费提交，也不因缺素材额外生图。'
      + '仅当本次请求包含已授权生成时，按系统提示词中的固定自检清单核对后调用 submit_video 或 submit_video_batch，'
       + '原样使用 submission_ref 中配对的预览路径和原键，批量时逐项放入 video_previews。预算和预览指纹不代表提交授权。' }
}

async function selectionStage<T>(stage: string, recovery: string, run: () => Promise<T> | T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!(error instanceof JubianError) || error.code === 'INVALID_ARGUMENT') throw error
    const detail = [`select_assets stage=${stage}.`, recovery]
    if (error.responseEvidence !== undefined) detail.push(`HTTP ${String(error.responseEvidence.httpStatus)}.`)
    if (error.detail !== undefined) detail.push(error.detail)
    throw new JubianError(error.code, detail.join(' '), error.responseEvidence)
  }
}

/**
 * Select the storyboard's subject assets and save them with generation disabled.
 * @param client - Jubian transport.
 * @param ledger - Write-path ledger.
 * @param args - `storyboard_id`, ordered `selections` and the caller's `idempotency_key`.
 * @param expectedModel - The invoking conversation's selected video model, if present.
 * @returns The before/after state, the read-back verification and the task audit.
 * @throws {JubianError} `CONTRACT_CHANGED` when an identity, order or readback rule fails. Diagnostics
 * distinguish a task audit before any save from an unverified save response or a failed audit after the write.
 */
export async function selectAssetsMethod(client: JubianClient, ledger: JubianLedger, args: {
  storyboard_id?: number | undefined
  continuity_storyboard_id?: number | undefined
  selections?: SubjectSelectionRequest[] | undefined
  idempotency_key?: string | undefined
}, expectedModel?: SelectedVideoOption): Promise<Record<string, unknown>> {
  const explicitKey = args.idempotency_key === undefined && Array.isArray(args.selections) && args.selections.length > 0
    ? undefined : requireKey(args.idempotency_key)
  const storyboardId = positiveInteger(need(args.storyboard_id))
  const beforeSave = 'No selection PUT was sent by this call.'
  const { storyboard, scriptId } = await selectionStage('storyboard_read', beforeSave, async () => {
    const board = await storyboardSnapshot(client, storyboardId)
    return { storyboard: board, scriptId: positiveInteger(board.scriptId) }
  })
  const selections = need(args.selections)
  if (!Array.isArray(selections)) throw new JubianError('CONTRACT_CHANGED')
  const subjectRows = await selectionStage('subject_list_read', beforeSave, () => listAllSubjectMaterials(client, scriptId))
  const parents: Record<string, unknown>[] = []
  for (const assetId of [...new Set(selections.map(selection => String(selection.asset_id)))]) {
    parents.push(await selectionStage('parent_asset_read', beforeSave, () => parentAsset(client, assetId)))
  }
  const plan = await selectionStage('selection_validation', beforeSave,
    () => buildSubjectSelection({ storyboard, selections, subjectRows, parentAssets: parents }))
  const key = explicitKey ?? stableSha256({ operation: 'storyboard_select_assets', scriptId, storyboardId, payload: plan.payload })
  const rawConfig = plan.payload.modelConfig
  const config = object(typeof rawConfig === 'string' ? JSON.parse(rawConfig) : rawConfig)
  const continuity = args.continuity_storyboard_id === undefined ? undefined
    : await storyboardSnapshot(client, positiveInteger(args.continuity_storyboard_id))
  const review = reviewCostumeSelection(storyboard, selections, subjectRows, String(config.prompt), continuity)
  if (review.costume_review) return { ...review, operation: plan.operation, status: 'costume_review_required',
    applied: false, paid_requests: 0, scriptId, storyboardId,
    next: '本卡通名对应多套造型，尚未写入。请用 list/get 免费回读同段剧情已核卡，传 continuity_storyboard_id 并沿用父资产 ID；独立新场可依剧本或已确认的造型设定写全素材标记后重试。其他镜头继续。' }
  const referenceType = selections.length === 0 ? undefined : referenceVideoModeCorrection(config)
  const resolveReference = (select: (catalogue: unknown) => SeedanceVideoModel) => selectionStage('reference_mode_catalogue',
    'No selection PUT was sent. Read the current catalogue and use a supported reference type.',
    async () => select(await videoCatalogue(client)))
  const subjectModel = selections.length > 0 && isHappyWan480p(config)
    ? await resolveReference(catalogue => selectionModel(catalogue, config, selections.length, plan.before.orderedMaterials.length === 0))
    : undefined
  const repairSelectors = subjectModel !== undefined && !matchesVideoSettings(config, subjectModel)
  if (repairSelectors && expectedModel !== undefined && (subjectModel.modelId !== expectedModel.modelId
    || subjectModel.platformId !== expectedModel.platformId || subjectModel.standardId !== expectedModel.standardId
    || subjectModel.resolution !== expectedModel.resolution)) {
    throw new JubianError('CONTRACT_CHANGED',
      'REFERENCE_MODEL_MISMATCH: 当前目录与会话选择不同，未改动卡片。先核对模型、通道和分辨率。')
  }
  const auditBeforeSave = () => selectionStage('before_save_task_audit', 'No selection PUT was sent by this call.',
    () => listAllVideoTasks(client, scriptId, { selectionAudit: true }))
  // A mode change makes a new generation fingerprint. Keep cards with earlier tasks
  // on their original mode until the user explicitly reviews the existing results.
  const correctionAudit = (referenceType !== undefined || repairSelectors) && await ledger.find(key) === undefined
    ? await auditBeforeSave() : undefined
  const canCorrect = correctionAudit?.every(record => !isRelatedTaskCandidate(record, scriptId, storyboardId)) === true
  if (repairSelectors && !canCorrect) throw new JubianError('CONTRACT_CHANGED',
    'REFERENCE_MODE_REVIEW_REQUIRED: 已有任务或已记录原键，未改动卡片。先核对任务和原键，再预览模型设置与素材。')
  let referenceMode: Partial<SeedanceVideoModel> | undefined
  if (repairSelectors) {
    await checkCardReservations(ledger, scriptId, new Set([storyboardId]))
    referenceMode = subjectModel
  }
  if (referenceType !== undefined && canCorrect) {
    const { genType, modelGenerationTypeId } = await resolveReference(catalogue =>
      resolveVideoModel(catalogue, { ...config, genType: referenceType }))
    referenceMode = { genType, modelGenerationTypeId }
  }
  if (referenceMode !== undefined) {
    const corrected = { ...config, ...referenceMode }
    plan.payload.modelConfig = typeof rawConfig === 'string' ? JSON.stringify(corrected) : corrected
  }
  const modelMismatch = '卡片回读的模型设置与本次会话选择不一致。查看 video_model_readback，先准备并核对模型设置，再决定是否生成。'
  const referenceReview = '这张卡仍是提示词模式。先核对已有任务和原键；如需重新生成，先预览并保存参考图模式，再重新预览视频。'
  if (plan.status === 'already_applied' && referenceMode === undefined) {
    await clearReselection(ledger, scriptId, storyboardId, (typeof storyboard.modelConfig === 'string'
      ? JSON.parse(storyboard.modelConfig) as Record<string, unknown> : object(storyboard.modelConfig)).prompt)
    const modelReadback = selectedModelReadback(storyboard, expectedModel)
    return { operation: plan.operation, status: 'already_applied', applied: false,
      scriptId: plan.scriptId, storyboardId: plan.storyboardId, before: plan.before, after: plan.after,
      verified_readback: verifySubjectSelection(storyboard, plan.after).verified_readback,
      ...(modelReadback === undefined ? {} : { video_model_readback: modelReadback }),
      next: '分镜已经保存的就是这个选择：没有发送 PUT，也没有收费。'
        + (referenceType === undefined ? '' : referenceReview)
        + (modelReadback?.status === 'differs_from_session' ? modelMismatch : '') }
  }
  const beforeRecords = correctionAudit ?? await auditBeforeSave()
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
  const verified = await selectionStage('storyboard_readback',
    'Keep the original key. A recorded selection needs readback, not another PUT.', () => storyboardSnapshot(client, storyboardId))
  // No `is_generate` check here: the provider stores 1 on every storyboard, so it proves nothing. The
  // billing-safe signal is `newRelated` above — a selection-only save must not create a task.
  const verification = verifySubjectSelection(verified, plan.after)
  if (!verification.matches) throw new JubianError('CONTRACT_CHANGED',
    `POST_PUT_VERIFY_MISMATCH: selection PUT accepted; expected=${JSON.stringify(plan.after.orderedMaterials)}, actual=${JSON.stringify(verification.verified_readback)}; referenceSources=${JSON.stringify(verification.source_matches)}; materialHashChanged=${plan.after.orderedMaterialsSha256 !== verification.state.orderedMaterialsSha256}; promptChanged=${plan.after.promptSha256 !== verification.state.promptSha256}. Read the storyboard to reconcile; do not submit video or assume the write failed.`)
  const savedConfig = object(typeof verified.modelConfig === 'string' ? JSON.parse(verified.modelConfig) : verified.modelConfig)
  const expectedSettings = subjectModel ?? referenceMode
  if (newRelated.length === 0 && expectedSettings !== undefined
    && ((subjectModel !== undefined && positiveInteger(verified.scriptId) !== scriptId)
      || !matchesVideoSettings(savedConfig, expectedSettings))) {
    throw new JubianError('CONTRACT_CHANGED',
      'POST_PUT_REFERENCE_MODE_MISMATCH: 剧变回读的参考图模式与提交值不一致。保留原键对账，暂停生成。')
  }
  if (newRelated.length === 0) await clearReselection(ledger, scriptId, storyboardId, savedConfig.prompt)
  const modelReadback = selectedModelReadback(verified, expectedModel)
  const nextForVerifiedSelection = referenceType !== undefined && referenceVideoModeCorrection(savedConfig) !== undefined
    ? '选择已保存并回读一致（isGenerate=0，未收费）。' + referenceReview
    : '选择已保存并回读一致（isGenerate=0，未收费）。下一步是 prepare_video。'
  return { ...result, operation: plan.operation, scriptId, storyboardId,
    before: plan.before, after: plan.after, verification, verified_readback: verification.verified_readback,
    ...(modelReadback === undefined ? {} : { video_model_readback: modelReadback }),
    status: newRelated.length > 0 ? 'billing_safety_violation' : 'applied',
    applied: true, paid_requests: 0,
    next: newRelated.length > 0
      ? `选择保存（isGenerate=0）不应创建任务，但出现了新任务 ${newRelated.join(', ')}：立即停机人工核对，`
        + '不要再调用 prepare_video/submit_video。'
      : modelReadback?.status === 'differs_from_session'
        ? '素材已保存并回读一致（isGenerate=0，未收费）。' + modelMismatch
        : nextForVerifiedSelection }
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

function missingVideoPreview(error: unknown): JubianError | undefined {
  if (!(error instanceof Error) || !('code' in error) || (error.code !== 'ENOENT' && error.code !== 'ENOTDIR')) return
  return new JubianError('CONTRACT_CHANGED',
    'Unreadable video preview: 找不到指定预览，本次未发送 PUT。请原样使用该项 prepare_video 返回的 submission_ref。'
      + '如曾尝试提交，先按原键只读查单。确认未发单且原预览丢失时，才重新准备免费预览，不要手拼文件名。')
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
        episode_id: nativeEpisodeScope(candidate.task, new Set()).episodeId,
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
  /** Roles and periods for which this original order was started as a voice sample. */
  voice_sample_slots?: readonly string[]
  /** Original reservation without a repeated authorization check or current project totals. */
  budget: WriteBudgetReceipt
}

function assertRecordedVideo(recorded: JubianLedgerRecord, preview: NativeVideoPreview): void {
  if (recorded.method !== 'storyboard_native_submit' || recorded.script_id !== preview.scriptId
    || recorded.request_sha256 !== bodyHash(preview.payload)) {
    throw new JubianError('CONTRACT_CHANGED', 'Recorded key belongs to a different video submission')
  }
}

async function reconcileNativePreview(client: JubianClient, recorded: JubianLedgerRecord,
  preview: NativeVideoPreview, previewPath: string, signal?: AbortSignal, warnings?: Set<string>): Promise<RecordedVideoReconciliation> {
  assertRecordedVideo(recorded, preview)
  const records = await listAllVideoTasks(client, preview.scriptId, { signal })
  const hydrated = await hydrateRelated(client, records, preview.scriptId, preview.storyboardId,
    nativeEpisodeScope(preview.payload), signal, warnings)
  const claim = recorded.before_task_ids === undefined
    ? classifyExistingNativeMatches(hydrated, expectationOf(preview, []))
    : classifyNewNativeCandidates(hydrated, expectationOf(preview, recorded.before_task_ids))
  const report = claimReport(linkedClaim(claim, preview.scriptId))
  return { replayed: true, put_sent: false, outcome: recorded.outcome ?? 'unknown', response_sha256: recorded.response_sha256,
    budget: recordedWriteBudget(recorded),
    ...(recorded.voice_sample_slots?.length ? { voice_sample_slots: recorded.voice_sample_slots } : {}),
    preview_path: previewPath, idempotency_key: preview.idempotencyKey, ...report,
    next: report.status === 'submitted'
      ? `同一个 idempotency_key 已有一条记录（outcome=${recorded.outcome ?? 'unknown'}），`
        + '因此不会再发送任何 PUT。上面是对账结果：submitted 表示这次提交确实已经创建了任务；'
        + 'reconcile_required 表示暂时看不到新任务，继续用同一个 key 对账即可。'
      : report.next }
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
  return reconcileNativePreview(client, recorded, frozen.preview, frozen.preview_path, signal)
}

/**
 * Recover provider candidates when an independent send checkpoint survives loss of the paid ledger.
 * @param client - Provider client used only for reads.
 * @param item - Original key and frozen preview.
 * @param signal - Cancellation for provider reads.
 * @returns Read-only evidence. Missing before-task IDs cannot establish a unique original charge.
 */
export async function reconcileFencedVideo(client: JubianClient, item: Pick<VideoBatchItem, 'preview_path' | 'idempotency_key'>,
  signal: AbortSignal): Promise<Record<string, unknown>> {
  const { preview, preview_path } = await batchPreview(item)
  const tasks = await listAllVideoTasks(client, preview.scriptId, { signal })
  const rows = await hydrateRelated(client, tasks, preview.scriptId, preview.storyboardId, nativeEpisodeScope(preview.payload), signal)
  return { replayed: true, status: 'reconcile_required', outcome: 'unknown', put_sent: false, task_id: null,
    idempotency_key: item.idempotency_key, storyboard_id: preview.storyboardId, preview_path,
    candidates: conflictEvidence(rows, expectationOf(preview, [])),
    next: '原键保有独立发送记录，付费账本缺失。保留该键只读查询，候选记录须核实归属。' }
}

interface EpisodeVideoClaim {
  episodeId: number | null
  amount: string | undefined
  unit: string | undefined
  requestedLimit?: number | void
}

function assertUnchangedEpisodeCeiling(reserved: number | void, current: number | void): void {
  if (typeof current === 'number' && (typeof reserved !== 'number' || current < reserved)) {
    throw new JubianError('BUDGET_EXCEEDED', '本集的制作额度在提交前收紧。没有发送新请求，请使用原键核对后按当前额度处理。')
  }
}

/**
 * Check proposed base videos and repeat under the ledger writer lock before claiming new keys.
 * @param ledger - Shared project ledger including outstanding reservations.
 * @param scriptId - Verified project ID.
 * @param directory - Bound project for recovering untagged original previews.
 * @param claims - Fresh costs grouped by provider episode, with any operator ceiling.
 * @param signal - Cancellation for historical preview reads.
 * @returns Provider episode IDs whose reservations need an episode tag.
 */
export async function checkNativeEpisodeBudget(ledger: JubianLedger, scriptId: number, directory: string,
  claims: readonly EpisodeVideoClaim[], signal?: AbortSignal): Promise<ReadonlySet<number>> {
  const limits = (await readEpisodeVideoLimits(ledger))?.[String(scriptId)]
  const budgeted = new Map<number, number>()
  const newReservations = new Map<number, number>()
  if ((!limits || !Object.keys(limits).length) && !claims.some(claim => typeof claim.requestedLimit === 'number')) return new Set()

  for (const { episodeId, requestedLimit } of claims) {
    if (episodeId === null) {
      throw new JubianError('BUDGET_EXCEEDED', '新视频的剧变分集归属未核实。保留预览，先回读原分镜。')
    }
    const configured = limits?.[String(episodeId)]
    const ceiling = typeof requestedLimit === 'number' ? Math.min(requestedLimit, configured ?? Infinity) : configured
    if (ceiling !== undefined) budgeted.set(episodeId, Math.min(ceiling, budgeted.get(episodeId) ?? Infinity))
  }
  for (const { episodeId, amount, unit } of claims) {
    if (episodeId === null || !budgeted.has(episodeId)) continue
    const cents = unit === 'CNY' ? centsOf(amount) : null
    if (cents === null) throw new JubianError('BUDGET_EXCEEDED', '缺少本集的有效人民币报价。保留预览，先核对当前价格。')
    newReservations.set(episodeId, (newReservations.get(episodeId) ?? 0) + cents)
  }
  if (!newReservations.size) return new Set()

  const existing = await readEpisodeVideoReservations(ledger, scriptId, newReservations.keys(),
    recordedBudgetEpisode(directory, signal), signal)
  for (const [episodeId, amount] of newReservations) {
    const limit = need(budgeted.get(episodeId))
    const total = amount + need(existing.get(episodeId))
    if (!Number.isSafeInteger(total) || total > limit) {
      throw new JubianError('BUDGET_EXCEEDED',
        '本集已占账与本次报价合计超出基础视频额度 ' + (limit / 100).toFixed(2) + ' CNY。没有新提交，请保留原订单和预览。')
    }
  }
  return new Set(newReservations.keys())
}

/**
 * Resolve an untagged order from its original, verified local preview.
 * @param directory - Workspace of the bound Jubian project.
 * @param signal - Cancellation for the workspace and preview reads.
 * @returns A resolver that returns the verified provider episode ID, or undefined if the evidence is incomplete.
 */
export function recordedBudgetEpisode(directory: string, signal?: AbortSignal):
(record: JubianLedgerRecord) => Promise<number | undefined> {
  let project: ReturnType<typeof recoveryProject> | undefined
  return async (record) => {
    const binding = await (project ??= recoveryProject(directory, signal))
    const path = await recordedVideoPreview(record, binding, signal)
    if (path === undefined) return undefined
    try {
      const preview = validateNativeVideoPreview(JSON.parse(await readFile(path, { encoding: 'utf8', signal })))
      if (preview.scriptId === binding.scriptId && preview.idempotencyKey === record.idempotency_key
        && bodyHash(preview.payload) === record.request_sha256) return nativeEpisodeScope(preview.payload).episodeId ?? undefined
    } catch (error) {
      signal?.throwIfAborted()
      if (!(error instanceof SyntaxError) && !(error instanceof JubianError)
        && !(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    }
    return undefined
  }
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
 * @param assertIntent - Current operator scope for a new job; recorded work stays readable.
 * @param warnings - Notices from reconciling historical provider data.
 * @param historicalVideoSourceVerification - Host opt-in for reconciling unusable samples in the configured voice project.
 * @returns Submission or reconciliation evidence, including unresolved outcomes without automatic resubmission.
 */
export async function submitVideoMethod(client: JubianClient, ledger: JubianLedger, args: CostEstimate & {
  preview_path?: string | undefined
  project_dir?: string | undefined
  storyboard_id?: number | undefined
  idempotency_key?: string | undefined
}, assertModel?: (model: Record<string, unknown>) => void,
reconcileOnly = false, signal?: AbortSignal, beforeSend?: (key: string) => Promise<void>,
warnings?: Set<string>, assertIntent?: AssertVideoPaymentIntent,
historicalVideoSourceVerification = false): Promise<Record<string, unknown>> {
  const key = need(args.idempotency_key)
  if (!key.trim()) throw new JubianError('CONTRACT_CHANGED')
  signal?.throwIfAborted()
  const previewPath = await resolvePreviewPath(args)
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(previewPath, 'utf8'))
  } catch (error) { throw missingVideoPreview(error) ?? new JubianError('CONTRACT_CHANGED') }
  const preview = validateNativeVideoPreview(parsed)
  await validateProjectBinding(projectRootOfPreview(previewPath), preview.scriptId)
  if (key !== preview.idempotencyKey) throw new JubianError('CONTRACT_CHANGED')

  // The record is consulted before the live rebuild on purpose: a key that
  // already caused a PUT may only ever be reconciled, and reconciliation must
  // still work after the operator has moved the storyboard on.
  const recorded = await ledger.find(key)
  if (recorded !== undefined) return reconcileNativePreview(client, recorded, preview, previewPath, signal, warnings)

  if (reconcileOnly) throw new JubianError('CONTRACT_CHANGED', 'No recorded video submission for this key')
  const canonicalPreview = await realpath(previewPath)
  const target = assertIntent ? paymentTarget(canonicalPreview, preview, previewPath) : undefined
  if (target) await assertIntent?.(target)
  client.assertHistoryWritable()
  await assertNoEpisodePaidHold(previewPath, preview, warnings)
  const previewEntry = await lstat(previewPath)
  if (!previewEntry.isFile() || previewEntry.isSymbolicLink()) throw new JubianError('CONTRACT_CHANGED')
  const { preview: live, estimate } = await livePreview(client, preview.storyboardId, preview.createdAt, assertIntent?.checkQuote)
  await assertSelectionReady(ledger, live.scriptId, live.storyboardId, object(JSON.parse(String(live.payload.modelConfig))).prompt)
  if (live.idempotencyKey !== preview.idempotencyKey) throw new JubianError('CONTRACT_CHANGED')
  await assertAssetReferencesSettled(projectRootOfPreview(previewPath), live.storyboardId,
    String(object(JSON.parse(String(live.payload.modelConfig))).prompt), () => nativeEpisodeScope(live.payload).episodeCount, live)

  const preflightRecords = await listAllVideoTasks(client, preview.scriptId, { signal })
  const preflight = await submissionHistory(client, preflightRecords, preview, signal, warnings)
  const expectation = expectationOf(preview, [])
  const existing = classifyExistingNativeMatches(preflight, expectation)
  const listed = existing.status === 'matched' ? preflightRecords.find(record => taskIdOf(record) === existing.taskId) : undefined
  if (existing.status === 'reconcile_conflict' || existing.status === 'matched'
    && (existing.child.scriptId != null && wireText(existing.child.scriptId) !== String(preview.scriptId)
      || (nativeResultUrls(existing.child).length > 0 || Array.isArray(listed?.subTaskList) && listed.subTaskList.length > 0)
        && wireText(existing.child.aigcVideoTaskId) !== existing.taskId)) {
    return { replayed: false, outcome: 'unknown', status: 'reconcile_conflict', task_id: null,
      preview_path: previewPath,
      candidates: conflictEvidence(preflight, expectation),
      next: '提交前对账发现多个候选或证据不完整：没有发送 PUT。人工核对远端任务后再说。'
        + '上面的 candidates 是判定时实际读到的字段；storyboard_id_read 为 null 表示那条任务的归属读不出来，'
        + '它因此被当成可能属于本分镜。' }
  }
  if (existing.status === 'matched') {
    if (linkedClaim(existing, preview.scriptId).status === 'reconcile_conflict') {
      return { replayed: false, outcome: 'unknown', status: 'already_submitted', task_id: existing.taskId,
        put_sent: false, claim_status: 'reconcile_conflict', candidates: conflictEvidence(preflight, expectation),
        preview_path: previewPath,
        next: '原任务与子项的父号未核实。本次未发生成请求，不能认定已提交或出片。只用 jubian_video subtasks 核对候选任务，不换键重投。' }
    }
    return { replayed: false, outcome: 'unknown', status: 'already_submitted', task_id: existing.taskId,
      ...(existing.warnings ? { warnings: existing.warnings } : {}),
      preview_path: previewPath,
      next: '提交前对账发现这次提交在远端已经存在完全一致的任务：没有发送 PUT。'
        + '后续用 jubian_video subtasks 回读该任务即可。' }
  }

  const legacyRecord = await recordedLegacyKey(ledger, preview)
  if (legacyRecord !== null) {
    return { replayed: false, outcome: legacyRecord.outcome, status: 'reconcile_conflict', put_sent: false,
      task_id: null, preview_path: previewPath, idempotency_key: key, original_idempotency_key: legacyRecord.key,
      next: '相同提交的旧提示词或图片/音频序列化 key 已有记录；outcome 属于旧 key，本次精确格式请求未发送，不能据此声称已生成；本次未发送 PUT，也未新增预约。'
        + '保留原 preview，并用 original_idempotency_key 只读对账；旧文件缺失或远端任务暂未出现不允许换新 key 再付费。' }
  }

  const quote = estimatedCostReservation(args)
  const reviewed = await reviewCardHistory(ledger, preview, preflight, target, quote?.amount, assertIntent)
  const rechecked = reviewed ? await livePreview(client, preview.storyboardId, preview.createdAt, assertIntent?.checkQuote) : undefined
  if (rechecked && rechecked.preview.idempotencyKey !== key) {
    throw priorCard(preview.storyboardId, '核对期间分镜内容已变更，请重新准备预览。')
  }
  const beforeRecords = await listAllVideoTasks(client, preview.scriptId, { signal })
  const firstIds = preflightRecords.map(taskIdOf).filter((value): value is string => value !== null).sort()
  const secondIds = beforeRecords.map(taskIdOf).filter((value): value is string => value !== null).sort()
  if (beforeRecords.length !== preflightRecords.length || stableJson(firstIds) !== stableJson(secondIds)) {
    return { replayed: false, outcome: 'unknown', status: 'reconcile_required', task_id: null,
      preview_path: previewPath,
      next: '两次全量任务快照不一致（列表在漂移）：没有发送 PUT。稍后重新 prepare 并在稳定时再提交。' }
  }
  const beforeTaskIds = beforeRecords.filter(record => isRelatedTaskCandidate(record, preview.scriptId,
    preview.storyboardId)).map(taskIdOf).filter((value): value is string => value !== null)
  // The two sets answer different questions and must not be swapped: claiming this
  // storyboard's task asks which tasks were already related to it, while naming what
  // appeared asks which tasks the project did not have before the PUT. Diffing the
  // after-list against the related set reported every unrelated task as new.
  const beforeAllTaskIds = new Set(secondIds)
  const voiceItems = [{ preview_path: canonicalPreview, idempotency_key: key, preview }]
  const excluded = await unusableSamples(ledger, voiceItems, { client, signal, tasks: beforeRecords, historicalVideoSourceVerification })

  const state = { putFailed: false, putError: null as { code: string; message: string } | null,
    reconciliationFailed: false, sent: false, appearedIds: [] as string[],
    claim: { status: 'none' } as NativeClaim }
  let voiceSampleSlots: string[] = []
  let requestedLimit: number | void
  const result = await writeUnderLedger(client, ledger, key, 'storyboard_native_submit', () => preview.payload,
    async (payload): Promise<JubianResponse> => {
      let response: JubianResponse
      if (target) assertUnchangedEpisodeCeiling(requestedLimit, await assertIntent?.(target))
      if (beforeSend) {
        await beforeSend(key)
        // The operator may stop or narrow the order while the watch fence is being persisted.
        if (target) assertUnchangedEpisodeCeiling(requestedLimit, await assertIntent?.(target))
      }
      signal?.throwIfAborted()
      state.sent = true
      try {
        response = await client.request({ method: 'PUT', path: '/aigc/storyboard',
          body: payload as Record<string, unknown> })
      } catch (error) {
      // Every failed PUT is ambiguous: the provider may have applied it, and a
      // second request is exactly what must never happen. The ledger settle
      // below records `unknown`, which is the honest verdict.
        state.putFailed = true
        state.putError = submissionFailure(error)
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
          preview.storyboardId, nativeEpisodeScope(preview.payload), signal, warnings)
        state.claim = linkedClaim(classifyNewNativeCandidates(hydrated, expectationOf(preview, beforeTaskIds)), preview.scriptId)
      } catch {
        state.reconciliationFailed = true
      }
      return response
    }, () => quote, { scriptId: preview.scriptId,
      videoRecovery: { beforeTaskIds, videoPreviewPath: canonicalPreview, videoStoryboardId: preview.storyboardId },
      async beforeReserve(intent, budget) {
        await checkCardReservations(ledger, preview.scriptId, new Set([preview.storyboardId]), reviewed)
        await assertNoEpisodePaidHold(previewPath, preview, warnings)
        const voicePlan = await voiceDispatchPlan(ledger, voiceItems, excluded)
        if (voicePlan.waits.size) throw new VoicePaused(voicePlan.waits)
        await assertCurrentEstimate(ledger, key, intent.quotedAmount, (rechecked?.estimate ?? estimate)())
        requestedLimit = target ? await assertIntent?.({ ...target, reservation: budget }) : undefined
        assertModel?.(object(JSON.parse(String(preview.payload.modelConfig))))
        const episodeId = nativeEpisodeScope(live.payload).episodeId
        const budgeted = await checkNativeEpisodeBudget(ledger, live.scriptId, projectRootOfPreview(canonicalPreview),
          [{ episodeId, amount: intent.quotedAmount, unit: intent.quoteUnit, requestedLimit }], signal)
        signal?.throwIfAborted()
        voiceSampleSlots = voicePlan.samples.get(key) ?? []
        return { voiceSampleSlots,
          ...(episodeId !== null && budgeted.has(episodeId) ? { videoEpisodeId: episodeId } : {}) }
      } }).catch((error: unknown) => {
    if (error instanceof VoicePaused) return { voiceWait: need(error.waits.get(key)) }
    throw error
  })
  if ('voiceWait' in result) return result.voiceWait
  if (result.replayed) {
    const original = need(await ledger.find(key), 'original video submission record')
    return reconcileNativePreview(client, original, preview, previewPath, signal)
  }
  const putOutcome = result.outcome
  const acceptedUnclaimed = putOutcome === 'accepted' && state.claim.status === 'reconcile_conflict'
  const report = state.reconciliationFailed
    ? { status: 'reconcile_required', task_id: null, result_urls: [] as string[],
      next: '待对账：PUT 已发出，但回读失败，任务号尚未核实。' + reconcileOriginalVideo }
    : claimReport(state.claim)
  return { ...result, preview_path: previewPath, idempotency_key: key,
    ...report,
    ...(voiceSampleSlots.length ? { voice_sample_slots: voiceSampleSlots } : {}),
    status: state.putFailed || acceptedUnclaimed ? 'reconcile_required' : report.status,
    put_sent: state.sent,
    put_outcome: putOutcome,
    ...(acceptedUnclaimed ? { claim_status: 'reconcile_conflict' } : {}),
    ...(state.appearedIds.length > 0 ? { new_task_ids: state.appearedIds } : {}),
    put_ambiguous: state.putFailed, before_task_ids: beforeTaskIds,
    put_error: state.putError,
    next: state.putFailed
      ? '待对账：PUT 已尝试发送，put_error 记录失败原因，任务及计费仍需核实。' + reconcileOriginalVideo
      : acceptedUnclaimed
        ? '待对账：写请求已被提供方受理，任务号和分镜归属尚未核实。' + reconcileOriginalVideo
        : report.next }
}

/**
 * Reconcile only the original recorded intent using project-owned frozen evidence.
 * @param client - Authenticated read-only provider transport.
 * @param ledger - Original paid-intent ledger.
 * @param projectDir - Authorized project directory.
 * @param key - Original submission key; never generated by recovery.
 * @param signal - Read cancellation; omitted for a caller without a lifetime.
 * @param warnings - Notices when independent provider metadata resolves incomplete historical records.
 * @returns Original-key evidence, or undefined when metadata cannot establish ownership.
 */
export async function recoverVideoSubmission(client: JubianClient, ledger: JubianLedger,
  projectDir: string, key: string, signal?: AbortSignal, warnings?: Set<string>): Promise<Record<string, unknown> | undefined> {
  signal?.throwIfAborted()
  const record = await ledger.find(requireKey(key))
  if (record === undefined) return undefined
  const project = await recoveryProject(resolve(projectDir), signal)
  const preview = await recordedVideoPreview(record, project, signal)
  if (preview === undefined) return undefined
  return submitVideoMethod(client, ledger, { preview_path: preview, idempotency_key: key }, undefined, true, signal, undefined, warnings)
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

/** A canonical batch entry after validating the physical file, project and original key. */
export interface FrozenBatchItem extends VideoBatchItem { preview: NativeVideoPreview; beforeTaskIds: string[] }

/**
 * Exclude any card with local exposure or related platform history, including inconclusive orders.
 * @param client - Current provider connection.
 * @param ledger - Original local write ledger.
 * @param items - Distinct validated previews from one project.
 * @param signal - Active read-only check.
 * @param concurrency - Configured bound for task detail reads.
 * @returns Occupied card IDs; absence here never replaces the final preflight.
 */
export async function occupiedVideoCards(client: JubianClient, ledger: JubianLedger, items: readonly FrozenBatchItem[],
  signal: AbortSignal, concurrency: number): Promise<ReadonlySet<number>> {
  const scriptId = need(items[0]).preview.scriptId
  const occupied = new Set<number>()
  for (const row of await ledger.records()) {
    if (row.script_id !== scriptId || row.method !== 'storyboard_native_submit' || row.outcome === 'not_sent') continue
    const card = localCard(row)
    if (!Number.isSafeInteger(card) || card < 1) {
      throw new JubianError('INVALID_ARGUMENT', '有原单尚不能归到具体分镜卡。先核对原单，再确定缺项；不把未知当作未生成。')
    }
    occupied.add(card)
  }
  const history = await listAllVideoTasks(client, scriptId, { signal })
  const limited = readLimiter(concurrency)
  await Promise.all(items.map(({ preview }) => limited(async () => {
    if (occupied.has(preview.storyboardId)) return
    const related = await hydrateRelated(client, history, scriptId, preview.storyboardId,
      nativeEpisodeScope(preview.payload), signal, undefined, true)
    if (related.length || await recordedLegacyKey(ledger, preview)) occupied.add(preview.storyboardId)
  })))
  return occupied
}

/**
 * Prove default rows have neither local exposure nor related platform orders.
 * @param client - Provider client for read-only card and task checks.
 * @param ledger - Local ledger used to rule out prior submission.
 * @param scriptId - Independently bound provider project.
 * @param rows - Candidate card identities and episode metadata.
 * @param signal - Cancellation for the inventory checks.
 * @param concurrency - Maximum simultaneous provider reads.
 * @returns Whether every supplied card is an unused placeholder.
 */
export async function unusedCanvasPlaceholders(client: JubianClient, ledger: JubianLedger, scriptId: number,
  rows: readonly (NativeEpisodeScope & { id: number })[], signal: AbortSignal, concurrency: number): Promise<boolean> {
  const ids = new Set(rows.map(row => row.id))
  for (const record of await ledger.records()) {
    if (record.script_id !== scriptId || record.method !== 'storyboard_native_submit' || record.outcome === 'not_sent') continue
    const card = localCard(record)
    if (!Number.isSafeInteger(card) || card < 1 || ids.has(card)) return false
  }
  const history = await listAllVideoTasks(client, scriptId, { signal, requireTotal: true })
  if (history.some(task => wireText(task.scriptId) !== String(scriptId))) return false
  const limited = readLimiter(concurrency)
  const details = new Map<string, ReturnType<ReadTaskWithChildren>>()
  const readTask: ReadTaskWithChildren = (id) => {
    const pending = details.get(id) ?? taskWithChildren(client, id, signal)
    details.set(id, pending)
    return pending
  }
  const used = await Promise.all(rows.map(row => limited(async () =>
    (await hydrateRelated(client, history, scriptId, row.id, row, signal, undefined, true, readTask)).length > 0)))
  return !used.includes(true)
}

type VoiceItem = Pick<FrozenBatchItem, 'preview_path' | 'idempotency_key' | 'preview'>
interface VoiceWait extends Record<string, unknown> {
  status: 'waiting_for_voice_reference'
  put_sent: false
  idempotency_key: string
}
class VoicePaused extends Error {
  constructor(readonly waits: Map<string, VoiceWait>) { super('Waiting for the original dialogue sample or its verified binding') }
}

interface VoiceHistoryRead {
  client: JubianClient
  historicalVideoSourceVerification?: boolean
  signal?: AbortSignal | undefined
  tasks?: Record<string, unknown>[]
}

// Verify outside the ledger lock. An accepted PUT alone says nothing about a running
// task, and a missing archive, a rejected clip or a missing approval cannot retire it.
async function unusableSamples(ledger: JubianLedger, items: readonly VoiceItem[], read?: VoiceHistoryRead) {
  const excluded = new Map<string, Set<string>>()
  const first = items[0]
  if (read?.historicalVideoSourceVerification !== true || !first
    || process.env.MUSE_GENERATED_VOICE_PROJECT_ID !== String(first.preview.scriptId)) return excluded
  const project = await recoveryProject(projectRootOfPreview(first.preview_path), read.signal)
  const characters = await readVoiceCharacters(project.directory)
  const targets = new Map<string, string>()
  for (const item of items) {
    const speakers = speakingVoices(item.preview, characters)
    const [speaker] = speakers
    if (speakers.length !== 1 || !speaker || speaker.status !== 'missing' || !speaker.clear_dialogue
      || speaker.slot.endsWith('/') || storyboardMaterials(item.preview.payload).materials.some(row => row.materialType === 'audio')) continue
    targets.set(speaker.slot, speaker.slot.slice(0, speaker.slot.lastIndexOf('/') + 1))
  }
  if (!targets.size) return excluded
  let tasks = read.tasks
  for (const record of await ledger.records()) {
    const slots = record.voice_sample_slots
    if (record.script_id !== project.scriptId || record.method !== 'storyboard_native_submit'
      || record.outcome !== 'accepted' || !record.before_task_ids || !slots?.length) continue
    const requested = [...targets].filter(([slot, base]) => slots.includes(slot) || slots.includes(base))
    if (!requested.length) continue
    try {
      const path = await recordedVideoPreview(record, project, read.signal)
      if (!path) continue
      const { preview } = await batchPreview({ preview_path: path, idempotency_key: record.idempotency_key })
      assertRecordedVideo(record, preview)
      const episode = nativeEpisodeScope(preview.payload)
      if (record.video_episode_id !== undefined && episode.episodeId !== record.video_episode_id) continue
      const speakers = speakingVoices(preview, characters)
      if (speakers.length !== slots.length || speakers.some(({ slot }, i) =>
        slots[i] !== slot && slots[i] !== slot.slice(0, slot.lastIndexOf('/') + 1))) continue
      tasks ??= await listAllVideoTasks(read.client, project.scriptId, { signal: read.signal })
      const related = await hydrateRelated(read.client, tasks, project.scriptId, preview.storyboardId, episode, read.signal)
      const claim = classifyNewNativeCandidates(related, expectationOf(preview, record.before_task_ids))
      if (claim.status !== 'matched' || claim.warnings?.length) continue
      const state = taskStatusOf(claim.task)
      if (state !== taskStatusOf(claim.child)) continue
      const urls = nativeResultUrls([claim.task, claim.child])
      const failed = terminalOutcome(state) === 'failed' && !urls.length
      if (!failed && (terminalOutcome(state) !== 'succeeded' || !urls.length)) continue
      const conditioned = storyboardMaterials(preview.payload).materials.some(row => row.materialType === 'audio')
      for (const [slot, base] of requested) {
        // A frozen multi-role order without the requested period cannot satisfy
        // generatedVoice's exact slot contract, even after the bible is updated.
        if (failed || conditioned || (slots.length > 1 && slots.includes(base))) {
          const keys = excluded.get(slot) ?? new Set<string>()
          keys.add(record.idempotency_key)
          excluded.set(slot, keys)
        }
      }
    } catch {
      read.signal?.throwIfAborted()
      // Unreadable or conflicting evidence retains this reservation only.
    }
  }
  return excluded
}

async function voiceDispatchPlan(ledger: JubianLedger, items: readonly VoiceItem[], excluded = new Map<string, Set<string>>()) {
  const waits = new Map<string, VoiceWait>()
  const samples = new Map<string, string[]>()
  const first = items[0]
  if (!first) return { waits, samples }
  const root = projectRootOfPreview(first.preview_path)
  for (const item of items) {
    for (const material of storyboardMaterials(item.preview.payload).materials) {
      if (material.materialType === 'audio') assertAudioNotHeld(material.materialUrl)
    }
  }
  const characters = await readVoiceCharacters(root)
  const shots = items.map(item => ({ item, speakers: speakingVoices(item.preview, characters) }))
  if (!shots.some(shot => shot.speakers.some(voice => voice.status !== 'bound'))) return { waits, samples }
  const claims = new Map<string, string[]>()
  const records = (await ledger.records()).filter(record => record.script_id === first.preview.scriptId
    && record.method === 'storyboard_native_submit' && record.outcome !== 'not_sent')
  const alreadyRecorded = new Set(records.map(record => record.idempotency_key))
  const project = await recoveryProject(root)
  for (const record of records) {
    let slots = record.voice_sample_slots
    if (!slots) {
      const path = await recordedVideoPreview(record, project)
      if (!path) continue
      const archive = await readFile(path, 'utf8')
      let historical: NativeVideoPreview
      try { historical = validateNativeVideoPreview(JSON.parse(archive)) }
      catch { continue } // An unverifiable legacy archive cannot identify a role or its audio.
      if (historical.idempotencyKey !== record.idempotency_key || bodyHash(historical.payload) !== record.request_sha256) continue
      slots = speakingVoices(historical, characters).filter(voice => voice.status !== 'bound' && !voice.scene_voice_only)
        .map(voice => voice.slot)
    }
    for (const slot of slots) {
      const keys = claims.get(slot) ?? []
      keys.push(record.idempotency_key)
      claims.set(slot, keys)
    }
  }
  for (const { item, speakers } of shots) {
    if (alreadyRecorded.has(item.idempotency_key)) continue
    const unbound = speakers.filter(voice => voice.status !== 'bound')
    const waiting = unbound.flatMap((voice) => {
      const retired = speakers.length === 1 && !storyboardMaterials(item.preview.payload).materials.some(row => row.materialType === 'audio')
        ? excluded.get(voice.slot) : undefined
      const keep = (key: string) => !retired?.has(key)
      const original = claims.get(voice.slot)?.find(keep) ?? claims.get(voice.slot.slice(0, voice.slot.lastIndexOf('/') + 1))?.find(keep)
      if (voice.status === 'missing' && (voice.clear_dialogue || voice.scene_voice_only) && !original) return []
      return [{ speaker: voice.name, slot: voice.slot, reason: voice.status === 'missing'
        ? original ? 'retrieve_existing_sample' : 'need_clear_dialogue' : voice.status,
      ...(voice.existing_material_keys ? { existing_material_keys: voice.existing_material_keys } : {}),
      ...(voice.unverified_material_keys ? { unverified_material_keys: voice.unverified_material_keys } : {}),
      ...(original ? { original_idempotency_key: original } : {}) }]
    })
    if (waiting.length) {
      waits.set(item.idempotency_key, { status: 'waiting_for_voice_reference', put_sent: false, replayed: false,
        task_id: null, storyboard_id: item.preview.storyboardId, preview_path: item.preview_path,
        idempotency_key: item.idempotency_key, waiting_speakers: waiting,
        next: (waiting.some(voice => voice.reason === 'identify_speaker')
          ? 'identify_speaker 表示先按剧本补登记画外角色身份及时期，无须人物图片。' : '')
          + (waiting.some(voice => voice.unverified_material_keys?.length)
            ? 'unverified_material_keys 指明未核实的对白引用；先仅修正该说话人同时期已核原声线，回读确认后重新预览，不动其他角色及原单。' : '')
          + '有原卡音频时先保留原绑定，用项目音频清单和 existing_material_keys 核实匹配的素材、角色、时期，采纳已有声线并回读，不再上传。确无可用声线时，从原键的清晰对白截样，在同项目登记并绑定。刷新预览后提交；独立镜头继续。' })
    } else {
      const slots = unbound.filter(voice => !voice.scene_voice_only).map(voice => voice.slot)
      samples.set(item.idempotency_key, slots)
      for (const slot of slots) claims.set(slot, [item.idempotency_key])
    }
  }
  return { waits, samples }
}

/** Preview which fresh shots need their original sample or verified character voice first.
 * @param ledger - Account-local paid submissions; original keys keep their reconciliation path.
 * @param items - Frozen previews in the same project, ordered as requested.
 * @returns Deferred receipts keyed by original preview fingerprint; free and read-only.
 */
export async function planFreshVideoVoices(ledger: JubianLedger, items: readonly VoiceItem[]): Promise<Map<string, VoiceWait>> {
  return (await voiceDispatchPlan(ledger, items)).waits
}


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
  catch (error) {
    throw missingVideoPreview(error) ?? new JubianError('CONTRACT_CHANGED', `Unreadable video preview: ${(error as Error).name}`)
  }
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
 * @param warnings - Notices for retried project-state reads.
 * @param assertIntent - Active operator permission for a fresh pack.
 * @param history - Read-only provider access and Host opt-in. Without both, historical samples remain reserved.
 * @returns The voice-dependent fresh packs to defer before enrolling the other Host watches.
 */
export async function assertNewNativeDispatchAllowed(ledger: JubianLedger,
  packs: readonly { previewPath: string; key: string }[], warnings?: Set<string>,
  assertIntent?: AssertVideoPaymentIntent, history?: VoiceHistoryRead): Promise<Map<string, VoiceWait>> {
  const fresh: FrozenBatchItem[] = []
  const targets: VideoPaymentTarget[] = []
  for (const { previewPath, key } of packs) {
    if (await ledger.find(key) !== undefined) continue
    const item = await batchPreview({ preview_path: previewPath, idempotency_key: key })
    await assertNoEpisodePaidHold(item.preview_path, item.preview, warnings)
    const preview = item.preview
    await assertAssetReferencesSettled(projectRootOfPreview(item.preview_path), preview.storyboardId,
      String(object(JSON.parse(String(preview.payload.modelConfig))).prompt),
      () => nativeEpisodeScope(preview.payload).episodeCount, preview)
    if (assertIntent) targets.push(paymentTarget(item.preview_path, preview, previewPath))
    fresh.push(item)
  }
  assertDistinctVideoSlots(fresh, false)
  if (assertIntent) for (const target of targets) await assertIntent(target)
  return (await voiceDispatchPlan(ledger, fresh, await unusableSamples(ledger, fresh, history))).waits
}

async function batchReadback(client: JubianClient, item: FrozenBatchItem, warnings?: Set<string>): Promise<NativeClaim | null> {
  try {
    const records = await listAllVideoTasks(client, item.preview.scriptId)
    const hydrated = await hydrateRelated(client, records, item.preview.scriptId,
      item.preview.storyboardId, nativeEpisodeScope(item.preview.payload), undefined, warnings)
    return linkedClaim(classifyNewNativeCandidates(hydrated, expectationOf(item.preview, item.beforeTaskIds)), item.preview.scriptId)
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
  reservedLimit: number | void, beforeSend?: (key: string) => Promise<void>, assertIntent?: AssertVideoPaymentIntent,
  signal?: AbortSignal):
Promise<{ response_sha256: string | null
  put_sent: boolean
  outcome: 'accepted' | 'unknown'
  put_ambiguous: boolean
  put_error: { code: string; message: string } | null }> {
  let response: JubianResponse | undefined
  let errorDetail: { code: string; message: string } | null = null
  let putSent = false
  try {
    signal?.throwIfAborted()
    const target = assertIntent && paymentTarget(item.preview_path, item.preview)
    if (target) assertUnchangedEpisodeCeiling(reservedLimit, await assertIntent(target))
    if (beforeSend) {
      await beforeSend(item.idempotency_key)
      if (target) assertUnchangedEpisodeCeiling(reservedLimit, await assertIntent(target))
    }
    signal?.throwIfAborted()
    putSent = true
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
  return { response_sha256: response?.response_sha256 ?? null, outcome, put_sent: putSent,
    put_ambiguous: putSent && outcome === 'unknown', put_error: errorDetail }
}

interface VideoBatchReport {
  status: 'submitted' | 'reconcile_required' | 'waiting_for_voice_reference' | 'not_sent'
  total: number
  submitted: number
  reconcile_required: number
  waiting_for_voice_reference?: number
  next: string
  results: Record<string, unknown>[]
}

/** Count independently verified packages and retain ambiguous parent IDs for readback.
 * @param claims - Provider claims in the caller's original package order.
 * @returns Per-package receipts with shared parent IDs marked for reconciliation.
 */
export function videoBatchReport(claims: Record<string, unknown>[]): VideoBatchReport {
  const taskCounts = new Map<string, number>()
  for (const claim of claims) {
    const taskId = claim.task_id
    if (claim.status !== 'submitted' || typeof taskId !== 'string' || !taskId.trim()) continue
    taskCounts.set(taskId, (taskCounts.get(taskId) ?? 0) + 1)
  }
  const results = claims.map((claim) => {
    const taskId = claim.task_id
    if (claim.status !== 'submitted') return claim
    if (typeof taskId !== 'string' || !taskId.trim()) {
      return { ...claim, status: 'reconcile_required', task_id: null, result_urls: [],
        next: '待对账：尚未核实该分镜的任务号。' + reconcileOriginalVideo }
    }
    if (taskCounts.get(taskId) === 1) return claim
    return { ...claim, status: 'reconcile_required', task_id: null, ambiguous_task_id: taskId, result_urls: [],
      next: '待对账：不同分镜回读到同一任务号，当前不能确认各包的独立归属。' + reconcileOriginalVideo }
  })
  const submitted = results.filter(result => result.status === 'submitted').length
  const waiting = results.filter(result => result.status === 'waiting_for_voice_reference').length
  const pending = results.length - submitted - waiting
  const status = pending > 0 ? 'reconcile_required'
    : waiting > 0 ? 'waiting_for_voice_reference' : submitted > 0 ? 'submitted' : 'not_sent'
  const counts = `已核实 ${submitted} 项，待对账 ${pending} 项，等待声线 ${waiting} 项。`
  const next = pending > 0
    ? '批次待对账。' + counts + '只把已核实任务号的分镜报为提交成功。供应商接受写请求也需要核对任务号。' + reconcileOriginalVideo
    : counts + '按各项回执继续。'
  return { status, total: results.length, submitted, reconcile_required: pending,
    ...(waiting ? { waiting_for_voice_reference: waiting } : {}), next, results }
}

async function reconcileFrozenBatch(client: JubianClient, ledger: JubianLedger, items: FrozenBatchItem[],
  recorded: (JubianLedgerRecord | undefined)[], options: VideoBatchOptions, signal?: AbortSignal,
  warnings?: Set<string>): Promise<VideoBatchReport> {
  const limitedRead = readLimiter(options.concurrency)
  recorded.forEach((entry, index) => {
    if (entry === undefined) return
    const item = items[index] as FrozenBatchItem
    assertRecordedVideo(entry, item.preview)
  })
  const confirmed = await Promise.all(items.map(async (item, index) => {
    const original = recorded[index]
    if (original === undefined) return undefined
    const entry = await ledger.find(item.idempotency_key)
    if (entry === undefined) throw new JubianError('CONTRACT_CHANGED', 'No recorded video submission for this key')
    if (entry.record_id !== original.record_id) throw new JubianError('CONTRACT_CHANGED', 'Recorded video submission identity changed')
    assertRecordedVideo(entry, item.preview)
    return entry
  }))
  const results = await Promise.all(confirmed.map((entry, index) => limitedRead(async () => {
    const item = items[index] as FrozenBatchItem
    const identity = { storyboard_id: item.preview.storyboardId }
    if (entry === undefined) return { ...identity, idempotency_key: item.idempotency_key,
      status: 'reconcile_required', task_id: null, put_sent: false, recorded: false,
      next: '本批次只做对账，此包尚未读到原 key 的预约。本次未发送 PUT，继续免费工作；确需生成时按原预览和原 key 单独提交。' }
    const result = await reconcileNativePreview(client, entry, item.preview, item.preview_path, signal, warnings)
    return result.status === 'submitted' ? { ...result, ...identity } : { ...result, ...identity,
      status: 'reconcile_required', next: '待对账：已有原键记录，当前尚未核实任务号和分镜归属。' + reconcileOriginalVideo }
  })))
  return videoBatchReport(results)
}

/**
 * Recover a mixed batch before model selection or watch enrollment. Recorded packs retain their
 * original identity and unrecorded packs cannot reserve or dispatch.
 * @param client - Provider used to reconcile original tasks.
 * @param ledger - Host's durable write ledger.
 * @param raw - Requested preview and key pairs.
 * @param options - Deployment limits shared with the paid submission path.
 * @param signal - Cancellation of the caller's provider reads.
 * @param warnings - Non-blocking observations to include in the original task's readback.
 * @returns Per-pack readbacks for a mixed batch, otherwise ordinary dispatch continues.
 */
export async function reconcileMixedVideoBatch(client: JubianClient, ledger: JubianLedger,
  raw: VideoBatchItem[] | undefined, options: VideoBatchOptions, signal?: AbortSignal,
  warnings?: Set<string>): Promise<VideoBatchReport | undefined> {
  if (!raw?.length || raw.length > options.maxItems) return undefined
  const recorded = await Promise.all(raw.map(item => ledger.find(requireKey(item.idempotency_key))))
  if (recorded.every(entry => entry === undefined) || recorded.every(entry => entry !== undefined)) return undefined
  // The Host has a separate per-key recovery path when the primary payment journal has disappeared.
  if (recorded.some(entry => entry?.retained_video_reservation)) return undefined
  return reconcileFrozenBatch(client, ledger, await readVideoBatchPreviews(raw, options.maxItems), recorded, options, signal, warnings)
}

function assertDistinctVideoSlots(items: FrozenBatchItem[], reviewAll: boolean) {
  const slots = new Map<string, boolean>()
  for (const { preview } of items) {
    const name = String(preview.payload.storyboardName)
    const { episode, pack } = previewEpisode(preview.payload)
    const label = name.toUpperCase().replace('_', '-').replace(/\d+/gu, token => String(Number(token)))
    const slot = pack === undefined ? String(episode) + '/' + label
      : `EP${episode}-P${pack}`
    const revised = revisedVideoPack(name) !== null || (pack !== undefined && name.includes('场'))
    const prior = slots.get(slot)
    if (prior !== undefined && (reviewAll || revised || prior)) {
      throw new JubianError('INVALID_ARGUMENT', '同一分镜包含多版候选：' + slot + '。请只保留已核实版本，不要按卡号猜测新旧。')
    }
    slots.set(slot, revised)
  }
}

/**
 * Verify the original batch shape and project before dispatching any independent subset.
 * @param raw - Caller-approved list of frozen previews.
 * @param maxItems - Deployment limit on total items.
 * @param review - Check versions before splitting a dispatch, or also verify inventory and bindings for a filtered proposal.
 * @returns Validated frozen previews in input order.
 */
export async function readVideoBatchPreviews(raw: VideoBatchItem[] | undefined, maxItems: number,
  review?: 'dispatch' | { client: JubianClient; signal: AbortSignal; filter: { voice: boolean; sceneAndCast: boolean }; concurrency: number }):
Promise<FrozenBatchItem[]> {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > maxItems) {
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
  if (review) assertDistinctVideoSlots(items, review !== 'dispatch')
  if (review && review !== 'dispatch') {
    for (const { preview } of items) {
      const { materials } = storyboardMaterials(preview.payload)
      const config = object(JSON.parse(String(preview.payload.modelConfig)))
      const prompt = String(config.prompt)
      const references = materials.filter(row => wireText(row.materialUrl)?.trim() && typeof row.materialKey === 'string'
        && row.materialKey.length > 0 && prompt.includes('](' + row.materialKey + ')'))
      const images = references.filter(row => row.materialType === 'image').length
      if (images < (review.filter.sceneAndCast ? 2 : 1)
        || review.filter.voice && !references.some(row => row.materialType === 'audio')) {
        throw new JubianError('INVALID_ARGUMENT', `分镜卡 ${preview.storyboardId} 未能核实用户指定的图像或声线绑定。保留预览，先核对素材。`)
      }
    }
    const history = await listAllVideoTasks(review.client, first.preview.scriptId, { signal: review.signal })
    const limitedRead = readLimiter(review.concurrency)
    await Promise.all(items.map(({ preview }) => limitedRead(async () => {
      const related = await hydrateRelated(review.client, history, preview.scriptId, preview.storyboardId,
        nativeEpisodeScope(preview.payload), review.signal, undefined, true)
      if (related.length) throw priorCard(preview.storyboardId, '已有任务，请查原单，勿重复生成。')
    })))
  }
  return items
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
 * @param assertIntent - Active operator permission for each new job.
 * @param warnings - Notices from reconciling historical provider data.
 * @param historicalVideoSourceVerification - Host opt-in for reconciling unusable samples in the configured voice project.
 * @returns Ordered per-item claims and aggregate status.
 */
export async function submitVideoBatchMethod(client: JubianClient, ledger: JubianLedger,
  args: { items?: VideoBatchItem[] | undefined; signal?: AbortSignal | undefined }, options = resolveVideoBatchOptions(),
  assertModel?: (model: Record<string, unknown>) => void,
  beforeSend?: (key: string) => Promise<void>, warnings?: Set<string>, assertIntent?: AssertVideoPaymentIntent,
  historicalVideoSourceVerification = false):
Promise<VideoBatchReport> {
  client.assertHistoryWritable()
  const items = await readVideoBatchPreviews(args.items, options.maxItems)
  const keys = items.map(item => item.idempotency_key)
  const first = items[0] as FrozenBatchItem
  const recorded = await Promise.all(keys.map(key => ledger.find(key)))
  if (recorded.some(entry => entry !== undefined)) {
    return reconcileFrozenBatch(client, ledger, items, recorded, options, undefined, warnings)
  }

  assertDistinctVideoSlots(items, false)
  args.signal?.throwIfAborted()
  for (const item of items) await assertIntent?.(paymentTarget(item.preview_path, item.preview))
  const limitedRead = readLimiter(options.concurrency)
  await Promise.all(items.map(item => assertNoEpisodePaidHold(item.preview_path, item.preview, warnings)))

  const liveCards = await Promise.all(items.map(item => limitedRead(async () => {
    const { preview: live, estimate } = await livePreview(
      client, item.preview.storyboardId, item.preview.createdAt, assertIntent?.checkQuote,
    )
    await assertSelectionReady(ledger, live.scriptId, live.storyboardId, object(JSON.parse(String(live.payload.modelConfig))).prompt)
    if (live.idempotencyKey !== item.preview.idempotencyKey) {
      throw new JubianError('CONTRACT_CHANGED', 'A video preview is stale')
    }
    const episode = nativeEpisodeScope(live.payload)
    await assertAssetReferencesSettled(projectRootOfPreview(item.preview_path), live.storyboardId,
      String(object(JSON.parse(String(live.payload.modelConfig))).prompt), () => episode.episodeCount, live)
    return { episodeId: episode.episodeId, estimate: estimate() }
  })))
  const rates = new Map<string, string>()
  for (const { estimate } of liveCards) {
    if (!estimate) continue
    const identity = JSON.stringify([estimate.modelId, estimate.platformId, estimate.standardId, estimate.videoStandardId,
      estimate.ratio, estimate.resolution])
    const rate = JSON.stringify([estimate.price, estimate.unit])
    if (rates.has(identity) && rates.get(identity) !== rate) {
      const models = await preflightRead('model_catalogue_read', () => videoCatalogue(client))
      for (const [index, card] of liveCards.entries()) {
        if (!card.estimate) continue
        const { preview } = need(items[index])
        const current = videoEstimate(preview, models, card.estimate.episode)
        if (!current) throw new JubianError('INVALID_ARGUMENT',
          '同批同规格目录价格不一致，未提交。请先查原单，保留原键和限额，免费核对整组报价。')
        assertIntent?.checkQuote?.(preview.idempotencyKey, current)
        card.estimate = current
      }
      break
    }
    rates.set(identity, rate)
  }
  const liveEpisodeIds = liveCards.map(card => card.episodeId)
  const firstRecords = await listAllVideoTasks(client, first.preview.scriptId)
  const shared = new Map<string, ReturnType<typeof listSubtasks>>()
  await Promise.all(items.map(item => limitedRead(async () => {
    const related = await submissionHistory(client, firstRecords, item.preview, args.signal, warnings, shared)
    const existing = classifyExistingNativeMatches(related, expectationOf(item.preview, []))
    if (existing.status !== 'none') {
      const receipt = { status: 'not_sent', put_sent: false, reason: 'prior_or_ambiguous_task',
        results: keys.map(idempotency_key => ({ idempotency_key, task_id: null })),
        next: '本次批量预检未提交付费生成，等待不会启动本次出片。保留各自原预览和原键，先只读核对已有或归属不明的任务。' }
      throw priorCard(item.preview.storyboardId, '本批未提交。' + JSON.stringify(receipt))
    }
    await reviewCardHistory(ledger, item.preview, related, undefined, undefined)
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
  const requestedLimits = new Map<string, number | void>()
  const excluded = await unusableSamples(ledger, items,
    { client, signal: args.signal, tasks: secondRecords, historicalVideoSourceVerification })
  const reservation = await ledger.beginManyChecked(keys, async () => {
    await checkCardReservations(ledger, first.preview.scriptId, new Set(items.map(item => item.preview.storyboardId)))
    const voicePlan = await voiceDispatchPlan(ledger, items, excluded)
    if (voicePlan.waits.size) throw new VoicePaused(voicePlan.waits)
    const decisions = await Promise.all(items.map(item => checkBudget({ ledger,
      method: 'storyboard_native_submit', scriptId: item.preview.scriptId, quote: estimatedCostReservation(item) })))
    const budgets = decisions.map((budget) => {
      if (budget.status === 'refused' || budget.chargedAmount === undefined || budget.chargedUnit === undefined) {
        throw new JubianError('BUDGET_EXCEEDED', budget.reason)
      }
      return { amount: budget.chargedAmount, unit: budget.chargedUnit }
    })
    await Promise.all(liveCards.map((card, index) =>
      assertCurrentEstimate(ledger, need(keys[index]), need(budgets[index]).amount, card.estimate)))
    const total = budgets.reduce((sum, budget) => sum + (centsOf(budget.amount) as number), 0)
    if (!Number.isSafeInteger(total)) throw new JubianError('INVALID_ARGUMENT', 'Batch cost exceeds numeric range')
    const firstBudget = budgets[0] as { amount: string; unit: string }
    const aggregate = await checkBudget({ ledger, method: 'storyboard_native_submit',
      scriptId: first.preview.scriptId, quote: { amount: (total / 100).toFixed(2), unit: firstBudget.unit } })
    if (aggregate.status === 'refused') throw new JubianError('BUDGET_EXCEEDED', aggregate.reason)
    await Promise.all(items.map(item => assertNoEpisodePaidHold(item.preview_path, item.preview, warnings)))
    const reservedCards = items.map(item => item.preview.storyboardId)
    const reservedPacks = items.map(item => previewEpisode(item.preview.payload).pack)
    for (const item of items) {
      requestedLimits.set(item.idempotency_key, await assertIntent?.({
        ...paymentTarget(item.preview_path, item.preview), reservation: aggregate, reservedCards, reservedPacks,
      }))
      assertModel?.(object(JSON.parse(String(item.preview.payload.modelConfig))))
    }
    const episodeClaims = liveEpisodeIds.map((episodeId, index) => ({
      episodeId, ...need(budgets[index]), requestedLimit: requestedLimits.get(need(items[index]).idempotency_key),
    }))
    const budgeted = await checkNativeEpisodeBudget(ledger, first.preview.scriptId,
      projectRootOfPreview(first.preview_path), episodeClaims)
    args.signal?.throwIfAborted()
    budgetReceipts.push(...decisions.map(decision => checkedWriteBudget('storyboard_native_submit', decision)))
    return items.map((item, index) => {
      const budget = budgets[index] as { amount: string; unit: string }
      const episodeId = liveEpisodeIds[index]
      return { idempotencyKey: item.idempotency_key,
        method: 'storyboard_native_submit' as const, scriptId: item.preview.scriptId,
        requestSha256: bodyHash(item.preview.payload), beforeTaskIds: item.beforeTaskIds,
        ...(episodeId != null && budgeted.has(episodeId) ? { videoEpisodeId: episodeId } : {}),
        videoPreviewPath: item.preview_path, videoStoryboardId: item.preview.storyboardId,
        voiceSampleSlots: voicePlan.samples.get(item.idempotency_key) ?? [],
        quotedAmount: budget.amount, quoteUnit: budget.unit }
    })
  }).catch(async (error: unknown) => {
    if (error instanceof VoicePaused) {
      const ready = items.filter(item => !error.waits.has(item.idempotency_key))
      const continued = ready.length
        ? await submitVideoBatchMethod(client, ledger, { items: ready, signal: args.signal }, options,
          assertModel, beforeSend, warnings, assertIntent, historicalVideoSourceVerification)
        : undefined
      const results = new Map(continued?.results.map(result => [result.idempotency_key, result]))
      return videoBatchReport(items.map(item => need(error.waits.get(item.idempotency_key) ?? results.get(item.idempotency_key))))
    }
    // A competing worker, or a lost response from the ledger append, can leave original intents.
    // Check their identity before allowing this caller to send any PUT.
    const originals = await Promise.all(keys.map(key => ledger.find(key)))
    if (originals.every(entry => entry === undefined)) throw error
    return reconcileFrozenBatch(client, ledger, items, originals, options, undefined, warnings)
  })
  if (!Array.isArray(reservation)) return reservation
  let nextIndex = 0
  const sent: Awaited<ReturnType<typeof submitReservedVideo>>[] = []
  const earlyReads: Promise<NativeClaim | null>[] = []
  await Promise.all(Array.from({ length: Math.min(options.concurrency, items.length) }, async () => {
    for (;;) {
      const index = nextIndex++
      const item = items[index]
      if (item === undefined) break
      sent[index] = await submitReservedVideo(client, ledger, item, requestedLimits.get(item.idempotency_key),
        beforeSend, assertIntent, args.signal)
      earlyReads[index] = limitedRead(() => batchReadback(client, item, warnings))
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
    const voiceSampleSlots = reservation[index]?.voice_sample_slots
    let claim: NativeClaim | null = null
    if (finalRecords !== null) {
      try {
        const related = await hydrateRelated(client, finalRecords, item.preview.scriptId,
          item.preview.storyboardId, nativeEpisodeScope(item.preview.payload), undefined, warnings)
        claim = linkedClaim(classifyNewNativeCandidates(related, expectationOf(item.preview, item.beforeTaskIds)), item.preview.scriptId)
      } catch (error) { void error /* Do not turn missing readback into an identity-loss verdict. */ }
    }
    const report = write.outcome === 'accepted' && claim !== null && claim.status === 'matched'
      ? claimReport(claim) : null
    const submitted = report?.status === 'submitted'
    return { preview_path: item.preview_path, idempotency_key: item.idempotency_key,
      storyboard_id: item.preview.storyboardId, replayed: false, put_sent: write.put_sent,
      ...(voiceSampleSlots?.length ? { voice_sample_slots: voiceSampleSlots } : {}),
      budget: budgetReceipts[index] as WriteBudgetReceipt,
      outcome: write.outcome, response_sha256: write.response_sha256,
      status: submitted ? 'submitted' : 'reconcile_required',
      task_id: submitted ? report.task_id : null, put_ambiguous: write.put_ambiguous,
      put_error: write.put_error,
      early_task_id: earlyClaims[index]?.status === 'matched' ? earlyClaims[index].taskId : null,
      project_new_task_ids: appeared,
      next: submitted ? report.next : '待对账：尚未核实任务号和分镜归属。' + reconcileOriginalVideo }
  })))
  return videoBatchReport(results)
}
