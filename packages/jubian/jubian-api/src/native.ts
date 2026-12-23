/**
 * The storyboard-native subject-video contract: one preview, one PUT, then only
 * reconciliation.
 *
 * The provider translates subject identity server-side when a storyboard PUT
 * runs with `isGenerate=1`; a direct task `POST` with the same image URLs does
 * not preserve that identity (production task `335470` lost `assetId` and
 * `materialName` and failed, while `335343` from the storyboard PUT kept all
 * seven and succeeded). Everything in this module exists to make the PUT path
 * exact: the payload is derived from the provider's own live snapshot, its
 * fingerprint is a deterministic function of the submission semantics alone, and
 * the claim that a remote task belongs to that submission is only made when the
 * ordered trusted identity, the model signature and the prompt all agree.
 *
 * Two rules decide the shape of the code. Nothing here guesses ownership: a
 * missing or unreadable identity is `subject_identity_lost`, and more than one
 * exact candidate is a conflict, never a pick. And no result is a retry signal —
 * an ambiguous PUT response leaves reconciliation as the only next step.
 */
import { createHash } from 'node:crypto'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { wireInteger as integer, wireHttpsUrl as httpUrl } from './wire.ts'
import { childAudioUrls, referenceAudioUrls, validateAudioMaterial } from './audio.ts'
import { materialChannelValues, readMaterialChannelIds } from './material-channel.ts'
import type { MaterialChannelIds } from './material-channel.ts'

function invalid(detail?: string): never { throw new JubianError('CONTRACT_CHANGED', detail) }

/** Native subject videos require at least one image identity, including when audio is present. */
function requireVideoSubjects(count: number): void {
  if (count === 0) throw new JubianError('INVALID_ARGUMENT',
    '缺少视频主体素材：当前主体视频模式至少需要一张已绑定的图片主体。本次调用尚未进入账本，尚未发出远端付费请求。')
}

/** Provider statuses that mean a task finished successfully. */
export const SUCCESS_STATUSES = ['succeeded', 'completed'] as const

/** Provider statuses that mean a task reached a terminal failure. */
export const FAILED_STATUSES = ['failed', 'no_all_failed', 'cancelled', 'expired'] as const

/** The model-field subset that must agree before a remote task is claimed. */
export const NATIVE_MODEL_FIELDS = ['platformId', 'modelId', 'standardId', 'genType',
  'modelGenerationTypeId', 'videoStandardId', 'duration', 'ratio', 'resolution', 'genNum'] as const

/**
 * Identify only the recorded Seedance model ids whose generation limits are known.
 * @param modelId - Exact id retained from the live catalogue.
 * @returns The known version, or null for every other id; never rewrites request selectors.
 */
export function seedanceVideoVersion(modelId: string): '2.0' | '2.5' | null {
  switch (modelId) {
    case 'doubao-seedance-2-0-260128':
    case 'doubao-seedance-2.0': return '2.0'
    case 'doubao-seedance-2-5-260628':
    case 'doubao-seedance-2.5': return '2.5'
    default: return null
  }
}

/**
 * Get the fixed-duration range for a video model with a verified specification.
 * @param modelId - Exact model ID from the live catalogue.
 * @returns Inclusive range in seconds, or null when the model is not known.
 */
export function videoDurationRange(modelId: string): { minimum: number; maximum: number } | null {
  // https://help.aliyun.com/zh/model-studio/happywan-video-generation-api-reference
  if (modelId === 'happywan') return { minimum: 2, maximum: 45 }
  switch (seedanceVideoVersion(modelId)) {
    case '2.0': return { minimum: 4, maximum: 15 }
    case '2.5': return { minimum: 4, maximum: 30 }
    default: return null
  }
}

/** One ordered trusted subject identity, as the provider records it on a child. */
export interface SubjectIdentityItem extends Partial<MaterialChannelIds> {
  /** The trusted multimedia-library identity (`hsAssetId`), not the numeric parent. */
  assetId: string
  /** The material name the provider persisted, and therefore the one it can re-read. */
  materialName: string
  /** The official HTTPS image URL bound to that identity. */
  imageUrl: string
}

/** The selectors for one exact video model and specification, read from the live catalogue. */
export interface SeedanceVideoModel {
  platformId: string
  modelId: string
  standardId: number
  genType: number
  modelGenerationTypeId: number
  videoStandardId: number
  duration: number
  ratio: string
  resolution: string
  genNum: 1
}

/** One ordered asset summary entry of a prepared preview. */
export interface NativeOrderedAsset extends SubjectIdentityItem {
  /** The numeric parent asset the subject-setting row points at. */
  materialAssetId: number
  /** The prompt's own placeholder key for this material. */
  materialKey: string
}

/** The storyboard-native preview one `prepare_video` writes and `submit_video` reads. */
export interface NativeVideoPreview {
  version: 1
  operation: 'prepare_storyboard_native_video'
  status: 'prepared'
  createdAt: string
  scriptId: number
  storyboardId: number
  /** Deterministic sha256 of the submission semantics; the submission's only key. */
  idempotencyKey: string
  estimatedSubmissions: 1
  warnings?: string[]
  assetSummary: { count: number; orderedAssets: NativeOrderedAsset[] }
  /** The exact one-PUT body, with `isGenerate=1`. */
  payload: Record<string, unknown>
  nextAction: string
}

/** One hydrated remote task: its detail plus the children matching the storyboard. */
export interface HydratedTask {
  taskId: string
  task: Record<string, unknown>
  children: Record<string, unknown>[]
  warnings?: string[]
}

/** The verdict of claiming one remote task for a submission. */
export type NativeClaim =
  | { status: 'matched'; taskId: string; task: Record<string, unknown>; child: Record<string, unknown>; warnings?: string[] }
  | { status: 'subject_identity_lost'
    taskId: string | null
    task: Record<string, unknown> | null
    child: Record<string, unknown> | null }
  | { status: 'reconcile_conflict' }
  | { status: 'none' }

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}

function records(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.map(object)
  if (!value || typeof value !== 'object') return []
  const nested = value as Record<string, unknown>
  if ('rows' in nested) return Array.isArray(nested.rows) ? nested.rows.map(object) : invalid()
  return [nested]
}

/**
 * Read one wire scalar as text, never stringifying an object.
 *
 * Provider payloads mix numbers and numeric strings for the same field, so a
 * reader has to normalize them; an object where a scalar belongs is a contract
 * change, and `String({})` would quietly turn it into `"[object Object]"`.
 * @param value - Any provider value.
 * @returns The text form of a string, finite number or boolean, otherwise null.
 */
export function wireText(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null
  if (typeof value === 'boolean') return String(value)
  return null
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed()) invalid()
  return value
}

/** Parse a storyboard field the provider serializes as JSON on some routes and inline on others. */
function storyboardObject(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return JSON.parse(value) } catch { invalid() }
  }
  return value
}

/**
 * Canonical JSON of a value: keys sorted, no insignificant whitespace.
 *
 * The preview fingerprint is a hash of this form, so it must depend on the
 * submission's semantics and on nothing else — not on key insertion order and
 * not on the platform's default number formatting.
 * @param value - Any JSON value.
 * @returns The canonical JSON text.
 */
export function stableJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value)
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => stableJson(item)).join(',')}]`
  const entries = Object.entries(object(value)).sort(([left], [right]) => (left < right ? -1 : 1))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(',')}}`
}

/**
 * Hash one value with its canonical JSON form.
 * @param value - Any JSON value.
 * @returns The lower-case hex sha256 of {@link stableJson}.
 */
export function stableSha256(value: unknown): string {
  return createHash('sha256').update(stableJson(value), 'utf8').digest('hex')
}

/** Server-owned audit fields that never take part in a submission's identity. */
const SERVER_AUDIT_FIELDS = new Set(['createBy', 'createTime', 'updateBy', 'updateTime'])

/**
 * Copy a PUT payload while removing only server-owned audit metadata.
 * @param value - The payload about to be fingerprinted.
 * @returns A deep copy without the audit fields, so two equivalent submissions hash alike.
 */
export function submissionSemantics(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(item => submissionSemantics(item))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SERVER_AUDIT_FIELDS.has(key))
      .map(([key, nested]) => [key, submissionSemantics(nested)]))
  }
  return value
}

/**
 * Normalize a prompt the way the provider's own comparisons do.
 * @param value - The raw prompt.
 * @returns The prompt with every whitespace run collapsed to one space and trimmed.
 * @throws {JubianError} `CONTRACT_CHANGED` when the value is not a string.
 */
export function normalizedPrompt(value: unknown): string {
  if (typeof value !== 'string') invalid()
  return value.replace(/\s+/g, ' ').trim()
}

/**
 * Read one record's stable task identity.
 * @param record - A raw task record.
 * @returns The task id as a string, or null when the record carries none.
 */
export function taskIdOf(record: Record<string, unknown>): string | null {
  for (const field of ['id', 'taskId', 'aigcVideoTaskId']) {
    const value = record[field]
    if (value === undefined || value === null || value === '') continue
    const identity = wireText(value)
    if (identity !== null) return identity
  }
  return null
}

/**
 * Read the storyboard id, prompt and ordered image URLs one task record states.
 * @param record - A raw task record, either a parent task or a child result.
 * @returns The semantic fields a candidate must agree on, with `null` where the record is silent.
 */
export function taskSemanticFields(record: Record<string, unknown>):
{ storyboardId: unknown; prompt: string | null; imageUrls: string[] | null } {
  const subTasks = Array.isArray(record.subTaskList) ? record.subTaskList : []
  const first = subTasks.length && subTasks[0] && typeof subTasks[0] === 'object'
    ? subTasks[0] as Record<string, unknown> : {}
  const storyboardId = record.storyboardId ?? first.storyboardId ?? null
  let prompt: unknown = record.prompt ?? first.prompt ?? null
  if (prompt === null) prompt = parseConfig(record.modelConfig)?.prompt ?? null
  let imageUrls: unknown = record.imageUrls ?? first.imageUrls ?? null
  if (imageUrls === null) {
    const materials = storyboardObject(record.storyboardMaterialList)
    if (Array.isArray(materials)) {
      imageUrls = materials.map(item => (item && typeof item === 'object'
        ? materialUrlOf(item as Record<string, unknown>) : null)).filter((url): url is string => url !== null)
    }
  }
  const urls = Array.isArray(imageUrls)
    ? imageUrls.map(item => wireText(item)).filter((url): url is string => url !== null)
    : null
  return { storyboardId, prompt: typeof prompt === 'string' ? normalizedPrompt(prompt) : null,
    imageUrls: urls }
}

/** Read the image URL one material-shaped record carries, in the provider's own field order. */
function materialUrlOf(material: Record<string, unknown>): string | null {
  for (const field of ['materialUrl', 'assetUrl', 'imageUrl', 'tosVideoUrl', 'url', 'Location']) {
    const value = material[field]
    if (typeof value === 'string' && value) return value
  }
  return null
}

/**
 * Parse a `modelConfig` field the provider sometimes serializes, tolerantly.
 * @param value - A raw `modelConfig`, inline object or JSON text.
 * @returns The config object, or null when it is absent, unparseable or not an object.
 */
function parseConfig(value: unknown): Record<string, unknown> | null {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value) } catch { return null }
  }
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
    ? parsed as Record<string, unknown> : null
}

/**
 * Decide whether one remote task could belong to this storyboard at all.
 * @param record - A raw task record.
 * @param scriptId - The live storyboard's project id.
 * @param storyboardId - The live storyboard id.
 * @returns True only when every field the record does state agrees.
 */
export function isRelatedTaskCandidate(record: Record<string, unknown>, scriptId: number, storyboardId: number): boolean {
  const taskType = wireText(record.taskType)
  if (taskType !== null && taskType !== '1') return false
  const remoteScriptId = wireText(record.scriptId)
  if (remoteScriptId !== null && remoteScriptId !== String(scriptId)) return false
  const semantic = taskSemanticFields(record)
  const remoteStoryboardId = wireText(semantic.storyboardId)
  if (remoteStoryboardId !== null && remoteStoryboardId !== String(storyboardId)) return false
  return true
}

/**
 * Read the ordered trusted subject identity out of a child result.
 *
 * A child that states an asset id without a name or a URL has lost the identity
 * the storyboard PUT was supposed to translate, which is a terminal condition
 * rather than a partial match.
 * @param materials - The child's `imageMaterials` or `storyboardMaterialList`.
 * @returns One identity item per ordered image; uploaded audio is excluded.
 * @throws {JubianError} `CONTRACT_CHANGED` when any item is missing a field or the list is empty.
 */
export function subjectIdentitySignature(materials: unknown): SubjectIdentityItem[] {
  return readSubjectIdentities(materials)
}

function readSubjectIdentities(materials: unknown, expectedChannelAssets?: ReadonlySet<string>): SubjectIdentityItem[] {
  const list = storyboardObject(materials)
  if (!Array.isArray(list) || list.length === 0) invalid()
  const images = list.map(object).filter(material => material.materialType !== 'audio')
  if (images.length === 0) invalid()
  return images.map((material) => {
    const assetId = wireText(material.assetId)
    const name = wireText(material.materialName ?? material.fileName ?? material.assetName)
    const imageUrl = httpUrl(material.imageUrl ?? material.materialUrl)
    if (assetId === null || !assetId.trim()) invalid()
    if (name === null || !name.trim()) invalid()
    if (imageUrl === null) invalid()
    const channel = expectedChannelAssets === undefined ? readMaterialChannelIds(material)
      : expectedChannelAssets.has(assetId) ? materialChannelValues(material) : undefined
    return { assetId, materialName: name, imageUrl, ...channel }
  })
}

/**
 * Read the model evidence a child result carries.
 * @param configValue - A child's model fields, or its inline or JSON-serialized `modelConfig`.
 * @returns One `[field, value]` pair per required model field, in a fixed order.
 * @throws {JubianError} `CONTRACT_CHANGED` when any required field is absent.
 */
export function nativeModelSignature(configValue: unknown): [string, string][] {
  const config = parseConfig(configValue) ?? invalid()
  return NATIVE_MODEL_FIELDS.map((field) => {
    let candidate = config[field]
    if (field === 'videoStandardId' && (candidate === undefined || candidate === null || candidate === '')) {
      candidate = config.modelVideoStandardId
    }
    const value = candidate === undefined || candidate === null || candidate === '' ? null : wireText(candidate)
    if (value === null) invalid()
    return [field, value]
  })
}

/**
 * Read the prompt a child result carries, in its normalized comparable form.
 * @param configValue - A child's prompt fields, or its inline or JSON-serialized `modelConfig`.
 * @returns The fully normalized prompt.
 * @throws {JubianError} `CONTRACT_CHANGED` when no prompt is present.
 */
export function nativeObservablePrompt(configValue: unknown): string {
  const config = parseConfig(configValue) ?? invalid()
  let prompt = config.prompt
  if (prompt === undefined || prompt === null || prompt === '') {
    const nested = config.modelConfig
    if (nested !== undefined && nested !== null && (typeof nested === 'object' || typeof nested === 'string')) {
      prompt = parseConfig(nested)?.prompt
    }
  }
  if (typeof prompt !== 'string' || !prompt) invalid()
  const normalized = normalizedPrompt(prompt)
  if (!normalized) invalid()
  return normalized
}

/**
 * Collect every finished-video URL a task or child record exposes.
 * @param value - A raw task, child result or list of either.
 * @returns The distinct HTTPS URLs, in provider order.
 */
export function nativeResultUrls(value: unknown): string[] {
  const urls: string[] = []
  const visit = (current: unknown): void => {
    if (Array.isArray(current)) { current.forEach(visit); return }
    if (!current || typeof current !== 'object') return
    const record = current as Record<string, unknown>
    for (const field of ['tosVideoUrl', 'resultVideoUrl', 'originalVideoUrl', 'resultUrl']) {
      const raw = record[field]
      for (const item of Array.isArray(raw) ? raw : [raw]) {
        for (const part of (wireText(item) ?? '').split(',')) {
          const url = httpUrl(part.trim())
          if (url !== null && !urls.includes(url)) urls.push(url)
        }
      }
    }
    for (const field of ['data', 'rows', 'list', 'resultList', 'subTaskList']) {
      const nested = record[field]
      if (nested && typeof nested === 'object') visit(nested)
    }
  }
  visit(value)
  return urls
}

/**
 * Read the task status one task/child pair states.
 * @param records - The parent task and its claimed child, either may be silent.
 * @returns The lower-cased status, or an empty string when neither states one.
 */
export function taskStatusOf(...records: Record<string, unknown>[]): string {
  for (const record of records) {
    const status = record.taskStatus ?? record.status
    if (typeof status === 'string' && status.trim()) return status.trim().toLowerCase()
  }
  return ''
}

/**
 * Resolve exact live intent without substituting a model, platform or specification.
 * Stale selector ids are ignored; ratio and resolution match case-insensitively.
 * Matching child rows that name a model must name the same model as their parent.
 * Saved decimal duration strings are parsed as safe integers before model-specific bounds apply.
 * @param catalogue - Envelope `data` from `/model/charge/getSelectList?taskType=1`.
 * @param intent - Live modelConfig with modelId, ratio, resolution, genType, duration and genNum;
 * platformId may be omitted only when the catalogue match is unambiguous.
 * @returns Fresh catalogue selectors with the requested duration and one generation.
 * @throws {JubianError} `CONTRACT_CHANGED` for unsupported, ambiguous or malformed settings.
 */
export function resolveVideoModel(catalogue: unknown, intent: unknown): SeedanceVideoModel {
  const config = object(intent)
  const modelId = text(config.modelId)
  const platformId = config.platformId === undefined ? undefined : text(config.platformId)
  const ratio = text(config.ratio).toLowerCase()
  const resolution = text(config.resolution).toLowerCase()
  const genType = integer(config.genType)
  if (integer(config.genNum) !== 1) invalid()
  const duration = validateVideoDuration(modelId, integer(config.duration))
  const rows = Array.isArray(catalogue) ? catalogue.map(object) : invalid()
  const matches: SeedanceVideoModel[] = []
  for (const selected of rows) {
    if (selected.modelId !== modelId || (platformId !== undefined && selected.platformId !== platformId)) continue
    const genTypes = Array.isArray(selected.genTypes) ? selected.genTypes.map(object) : invalid()
    const standards = Array.isArray(selected.videoStandards) ? selected.videoStandards.map(object) : invalid()
    for (const generation of genTypes.filter(item => integer(item.type) === genType)) {
      for (const standard of standards.filter(item => text(item.ratio).toLowerCase() === ratio
        && text(item.resolution).toLowerCase() === resolution
        && integer(item.genNum ?? selected.genNum ?? 1) === 1)) {
        if ((generation.modelId !== undefined && generation.modelId !== modelId)
          || (standard.modelId !== undefined && standard.modelId !== modelId)) invalid()
        matches.push({ platformId: text(selected.platformId), modelId,
          standardId: integer(selected.id ?? selected.standardId), genType,
          modelGenerationTypeId: integer(generation.id), videoStandardId: integer(standard.id),
          duration, ratio: text(standard.ratio), resolution: text(standard.resolution), genNum: 1 })
      }
    }
  }
  const [match] = matches
  if (match === undefined) throw new JubianError('CONTRACT_CHANGED', 'No catalogue row matches video settings')
  if (matches.length !== 1) {
    throw new JubianError('CONTRACT_CHANGED', 'Video settings match multiple catalogue selectors; specify one platform and specification')
  }
  return match
}

/**
 * The required image-reference type when a known route was saved with prompt-only generation.
 * Only this model and channel have been verified. The generation ID comes from the live catalogue.
 * @param config - Saved storyboard model settings.
 * @returns The reference type for a conflicting configuration, or undefined.
 */
export function referenceVideoModeCorrection(config: Record<string, unknown>): number | undefined {
  if (config.modelId === 'doubao-seedance-2.5' && config.platformId === 'FZ_HUAN_CHANG'
    && wireText(config.genType)?.trim() === '4') return 3
  return undefined
}

/**
 * Read the ordered storyboard materials, whatever form the provider used.
 * @param storyboard - A raw storyboard snapshot.
 * @returns The material list and whether the provider had serialized it as JSON.
 * @throws {JubianError} `CONTRACT_CHANGED` when the field is not a list of objects.
 */
export function storyboardMaterials(storyboard: Record<string, unknown>):
{ materials: Record<string, unknown>[]; serialized: boolean } {
  const parsed = storyboardObject(storyboard.storyboardMaterialList)
  if (!Array.isArray(parsed)) invalid('the storyboard returned no readable storyboardMaterialList to prepare from')
  return { materials: parsed.map(object), serialized: typeof storyboard.storyboardMaterialList === 'string' }
}

/**
 * Refuse conflicting saved image references before either source is normalized.
 * A missing/empty config list is a legacy snapshot, not proof of another image
 * version. Physical row order and server-added metadata do not select identity.
 * @param storyboard - The provider snapshot, or a frozen native payload.
 * @param warnings - Optional notices for incomplete channel metadata.
 * @throws {JubianError} `CONTRACT_CHANGED` with source-labelled, URL-redacted differences.
 */
export function assertImageReferenceConsistency(storyboard: Record<string, unknown>, warnings?: Set<string>): void {
  const config = parseConfig(storyboard.modelConfig)
  if (config === null || config.materialList === undefined || config.materialList === null) return
  const baseline = storyboardObject(config.materialList)
  if (!Array.isArray(baseline)) invalid('modelConfig.materialList is not a readable reference list')
  const images = baseline.map(object).filter(material => material.materialType !== 'audio')
  if (images.length === 0) return
  const current = storyboardMaterials(storyboard).materials.filter(material => material.materialType !== 'audio')
  const byKey = (materials: Record<string, unknown>[]): Map<string, Record<string, string | null>> => {
    const result = new Map<string, Record<string, string | null>>()
    for (const material of materials) {
      const key = wireText(material.materialKey)
      if (key === null || !key.trim() || result.has(key)) invalid('Saved image references have missing or duplicate materialKey')
      const channel = materialChannelValues(material)
      result.set(key, {
        materialAssetId: material.materialAssetId === undefined || material.materialAssetId === null
          ? null : String(integer(material.materialAssetId)),
        assetId: wireText(material.assetId),
        materialUrl: httpUrl(material.materialUrl ?? material.imageUrl),
        extAssetId: channel.extAssetId ?? null,
        extGroupId: channel.extGroupId ?? null,
      })
    }
    return result
  }
  const modelReferences = byKey(images), storyboardReferences = byKey(current)
  const differences = [...new Set([...modelReferences.keys(), ...storyboardReferences.keys()])].sort().flatMap((key) => {
    const model = modelReferences.get(key), saved = storyboardReferences.get(key)
    const changedFields = model === undefined || saved === undefined ? ['materialKey']
      : ['materialAssetId', 'assetId', 'materialUrl', 'extAssetId', 'extGroupId'].filter((field) => {
        // Older provider rows sometimes omit only the numeric parent. The trusted
        // identity and URL still have to agree; live parent validation remains required.
        if (field === 'materialAssetId' && (model[field] === null || saved[field] === null)) return false
        if ((field === 'extAssetId' || field === 'extGroupId') && model[field] !== saved[field]
          && (model[field] === null || saved[field] === null)) {
          warnings?.add('两份素材记录中的通道 ID 不齐，已核对资产 ID、官方图片 URL 和当前选用素材。')
          return false
        }
        return model[field] !== saved[field]
      })
    if (changedFields.length === 0) return []
    const safeId = (value: string | null): string | null => value === null || /^[\w.-]{1,128}$/.test(value)
      ? value : `sha256:${stableSha256(value)}`
    const safe = (reference: Record<string, string | null> | undefined): Record<string, unknown> | null =>
      reference === undefined ? null : {
        materialAssetId: reference.materialAssetId,
        assetId: safeId(reference.assetId ?? null),
        materialUrlSha256: reference.materialUrl === null ? null : stableSha256(reference.materialUrl),
      }
    return [{ materialKey: safeId(key), changedFields,
      'modelConfig.materialList': safe(model), storyboardMaterialList: safe(saved) }]
  })
  if (differences.length) invalid(`IMAGE_REFERENCE_CONFLICT: ${JSON.stringify(differences)}; `
    + 'no source was chosen; use select_assets with the intended confirmed assets, then prepare again; paid_request_sent=false')
}

/**
 * Identify the HappyWan option whose subject cards need verified saved selectors.
 * @param config - Saved or requested card settings.
 * @returns Whether the exact channel, model and resolution match.
 */
export function isHappyWan480p(config: { modelId?: unknown; platformId?: unknown; resolution?: unknown }): boolean {
  return config.modelId === 'happywan' && config.platformId === 'JI_MENG'
    && wireText(config.resolution)?.toLowerCase() === '480p'
}

/**
 * Preserve display metadata omitted by one provider list, without synthesizing audio bindings.
 * @param config - Saved model settings controlling which route needs metadata recovery.
 * @param materials - Top-level saved rows with the actual file references.
 * @param configMaterials - Saved model rows, or an empty list for a legacy card.
 * @returns Rows with corroborated audio metadata; conflicting or unmatched model audio fails closed.
 */
export function withSavedAudioMetadata(config: Record<string, unknown>, materials: Record<string, unknown>[],
  configMaterials?: Record<string, unknown>[]): Record<string, unknown>[] {
  if (!isHappyWan480p(config)) return materials
  const rows = configMaterials ?? storyboardMaterials({ storyboardMaterialList: config.materialList ?? [] }).materials
  const audio = rows.filter(row => row.materialType === 'audio')
  if (!audio.length) return materials
  const conflict = (): never => {
    throw new JubianError('CONTRACT_CHANGED',
      'AUDIO_REFERENCE_CONFLICT: 核对两份已存声线的标记、文件和顺序，用 audio_preview 对账后再继续')
  }
  const byKey = new Map(audio.map(row => [row.materialKey, row]))
  if (byKey.size !== audio.length) conflict()
  const result = materials.map((row) => {
    if (row.materialType !== 'audio') return row
    const saved = byKey.get(row.materialKey)
    if (!saved) return row
    byKey.delete(row.materialKey)
    if (row.materialUrl !== saved.materialUrl || wireText(row.sortOrder) !== wireText(saved.sortOrder)) conflict()
    const merged = { ...row }
    for (const field of ['audioDuration', 'materialName']) {
      if (saved[field] === undefined || saved[field] === null) continue
      if (row[field] !== undefined && row[field] !== null && row[field] !== saved[field]) conflict()
      merged[field] = saved[field]
    }
    return merged
  })
  if (byKey.size) conflict()
  return result
}

/** Read material rows by prompt key; physical provider order never selects an identity. */
function promptOrderedVideoMaterials(materials: Record<string, unknown>[], prompt: string): Record<string, unknown>[] {
  const byKey = new Map<string, Record<string, unknown>>()
  for (const material of materials) {
    const key = material.materialKey
    if (typeof key !== 'string' || !key.trim()) invalid('A storyboard material is missing materialKey')
    if (byKey.has(key)) invalid('A storyboard materialKey is duplicated')
    if (material.materialType !== 'image' && material.materialType !== 'audio') invalid('Unsupported materialType')
    byKey.set(key, material)
  }
  const references = [...new Set(promptKeys(prompt))]
  const audioKeys = materials.filter(material => material.materialType === 'audio').map(material => String(material.materialKey))
  const imageKeys = materials.filter(material => material.materialType === 'image').map(material => String(material.materialKey))
  const imageReferences = references.filter(key => !audioKeys.includes(key))
  if (imageReferences.length !== imageKeys.length || imageReferences.some(key => !imageKeys.includes(key))) {
    throw new JubianError('INVALID_ARGUMENT', `PREPARE_VIDEO_IMAGE_MARKER_MISMATCH: prompt keys=${JSON.stringify(imageReferences)}, bound keys=${JSON.stringify(imageKeys)}; no PUT sent`)
  }
  const audioReferences = references.filter(key => audioKeys.includes(key))
  if (audioReferences.length !== audioKeys.length) {
    throw new JubianError('INVALID_ARGUMENT', `PREPARE_VIDEO_AUDIO_MARKER_MISMATCH: prompt keys=${JSON.stringify(audioReferences)}, bound keys=${JSON.stringify(audioKeys)}; no PUT sent`)
  }
  return references.map(key => byKey.get(key) as Record<string, unknown>)
}

function assertSavedAudioAssetIdentity(config: Record<string, unknown>, materials: Record<string, unknown>[]): void {
  if (!materials.some(row => row.materialType === 'audio')) return
  let saved: unknown
  try { saved = storyboardObject(config.materialList) } catch { return }
  if (!Array.isArray(saved)) return
  for (const row of materials) {
    if (row.materialType !== 'audio') continue
    const actual = Number(wireText(row.materialAssetId))
    if (!Number.isSafeInteger(actual) || actual <= 0) continue
    for (const raw of saved) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const model = object(raw)
      if (model.materialType !== 'audio' || model.materialKey !== row.materialKey) continue
      const expected = Number(wireText(model.materialAssetId))
      if (Number.isSafeInteger(expected) && expected > 0 && expected !== actual) {
        throw new JubianError('CONTRACT_CHANGED',
          'AUDIO_REFERENCE_CONFLICT: 同一音频标记的两份已存资产 ID 不一致；仅核对本镜对应角色及时期，用 audio_preview 修正并回读。')
      }
    }
  }
}

/**
 * Read and check the keyed materials one live storyboard already carries.
 *
 * Image materials must already name a trusted identity, a numeric parent and
 * an official URL. Uploaded audio uses its own URL, marker and group order;
 * available duration metadata must be within 15 seconds, while absent metadata
 * remains unverified. Submit re-reads the same saved fields before its paid PUT.
 * @param storyboard - The live storyboard snapshot.
 * @param assets - One parent asset per image, in any provider order.
 * @param warnings - Optional notices from cross-checking the two material lists.
 * @returns The enriched materials in complete prompt order, the exact saved prompt, and model config.
 * @throws {JubianError} `CONTRACT_CHANGED` when a bound identity or material order disagrees.
 * @throws {JubianError} `INVALID_ARGUMENT` when ordered Prompt markers disagree with bound materials.
 */
export function validatedVideoMaterials(storyboard: Record<string, unknown>, assets: Record<string, unknown>[], warnings?: Set<string>):
{ materials: Record<string, unknown>[]; prompt: string; config: Record<string, unknown> } {
  assertImageReferenceConsistency(storyboard, warnings)
  const { materials } = storyboardMaterials(storyboard)
  const config = parseConfig(storyboard.modelConfig)
    ?? invalid('the storyboard has no saved modelConfig to prepare from')
  if (typeof config.prompt !== 'string') {
    invalid('modelConfig.prompt is absent, so the ordered materials cannot be matched to it')
  }
  const prompt = config.prompt
  const scriptId = integer(storyboard.scriptId)
  assertSavedAudioAssetIdentity(config, materials)
  const orderedMaterials = promptOrderedVideoMaterials(withSavedAudioMetadata(config, materials), prompt)
  const imageMaterials = orderedMaterials.filter(material => material.materialType === 'image')
  const assetsByParent = new Map<number, Record<string, unknown>>()
  for (const asset of assets) {
    const parentId = integer(asset.id ?? asset.assetId)
    if (assetsByParent.has(parentId)) invalid('Image parent assets do not have unique IDs')
    assetsByParent.set(parentId, asset)
  }
  if (assetsByParent.size !== imageMaterials.length) invalid('Image material and parent-asset counts disagree')
  const usedParents = new Set<number>()
  const enriched = imageMaterials.map((material, index) => {
    const parentId = integer(material.materialAssetId)
    if (usedParents.has(parentId)) invalid('Image materials do not have unique parent IDs')
    const asset = assetsByParent.get(parentId)
    if (asset === undefined) invalid('Image material parent is missing')
    usedParents.add(parentId)
    if (Number(asset.assetType) === 4) invalid('An image material points to an audio parent asset')
    if (integer(asset.scriptId) !== scriptId) invalid()
    const hsStatus = wireText(asset.hsAssetStatus)
    if (hsStatus !== null && !['active', ...SUCCESS_STATUSES].includes(hsStatus.trim().toLowerCase())) invalid()
    for (const field of ['deleted', 'delFlag']) {
      const flag = asset[field]
      if (flag !== undefined && flag !== null && Number(flag) === 1) invalid()
    }
    for (const field of ['resultStatus', 'taskStatus', 'assetStatus']) {
      const status = wireText(asset[field])
      if (status === null || !status) continue
      const normalized = status.trim().toLowerCase()
      if ([...FAILED_STATUSES, '-1', '0', 'deleted', 'disabled', 'inactive', 'rejected', 'unverified']
        .includes(normalized)) invalid()
    }
    if (asset.official === false) invalid()
    if (asset.isUsed !== undefined && asset.isUsed !== null && Number(asset.isUsed) !== 1) invalid()
    const officialUrl = httpUrl(asset.assetUrl ?? asset.url)
    if (officialUrl === null) invalid()
    if (material.materialUrl !== officialUrl) invalid()
    if (Number(material.sortOrder) !== index + 1) invalid('Image material sortOrder conflicts with prompt group order')
    const savedChannel = readMaterialChannelIds(material), currentChannel = readMaterialChannelIds(asset)
    if (savedChannel !== undefined && currentChannel !== undefined && stableJson(savedChannel) !== stableJson(currentChannel)) {
      invalid('Saved image channel IDs are not confirmed by the active asset. Verify the replacement, then prepare again.')
    }
    // A saved pair the live asset no longer reports may be an older registration of the same image URL:
    // generate with plain image identity (the 1.3.3 behavior) instead of reusing it or blocking.
    const verified: Record<string, unknown> = { ...currentChannel }
    for (const field of ['assetId', 'materialAssetId', 'assetName', 'fileName', 'materialKey',
      'materialType', 'materialUrl', 'sortOrder']) {
      if (field in material) verified[field] = material[field]
    }
    verified.materialUrl = officialUrl
    verified.official = true
    verified.asset_status = 'confirmed'
    const trusted = wireText(asset.hsAssetId)
    if (trusted !== null && trusted.trim() !== '') {
      if (wireText(material.assetId) !== trusted) invalid('Image material assetId conflicts with its official parent')
      verified.assetId = trusted
    } else if (Number(asset.isLocal) === 1) invalid()
    return verified
  })

  const audioMaterials = orderedMaterials.filter(material => material.materialType === 'audio')
    .map(material => ({ ...validateAudioMaterial(material) }))
  referenceAudioUrls(audioMaterials)
  const maximumAudio = typeof config.modelId === 'string' && seedanceVideoVersion(config.modelId) === '2.0' ? 3 : 10
  if (audioMaterials.length > maximumAudio) invalid(`The selected SD model accepts at most ${maximumAudio} audio references`)
  const verifiedByKey = new Map([...enriched, ...audioMaterials].map(material => [String(material.materialKey), material]))
  return { materials: orderedMaterials.map(material =>
    verifiedByKey.get(String(material.materialKey)) as Record<string, unknown>), prompt, config }
}

/** Read the prompt's ordered `@[name](key)` placeholder keys. */
function promptKeys(prompt: string): string[] {
  return [...prompt.matchAll(/@\[([^\]]+)\]\(([^()\s]+)\)/g)]
    .map(match => match[0].slice(match[0].lastIndexOf('(') + 1, -1))
}

/** Everything one preview is built from. */
export interface NativePreviewInput {
  /** The live storyboard snapshot the PUT will echo. */
  storyboard: Record<string, unknown>
  /** The image parent assets in any provider order; uploaded audio has no parent. */
  assets: Record<string, unknown>[]
  /** The live `taskType=1` catalogue. */
  models: unknown
  /** Creation timestamp recorded in the preview. */
  createdAt: string
}

/**
 * Build the exact, deterministic storyboard PUT preview without any I/O.
 * @param input - Live storyboard, ordered parent assets, live catalogue and a timestamp.
 * @returns The preview, including its one-PUT payload, explicit backup-model list and semantic fingerprint.
 * @throws {JubianError} `INVALID_ARGUMENT` when no image subject is selected; no preview is produced.
 * @throws {JubianError} `CONTRACT_CHANGED` when any identity, setting or model rule fails.
 */
export function buildNativeVideoPreview(input: NativePreviewInput): NativeVideoPreview {
  requireVideoSubjects(storyboardMaterials(input.storyboard).materials.filter(material => material.materialType !== 'audio').length)
  for (const asset of input.assets) {
    if (asset.official !== true) invalid()
    if (asset.asset_status !== 'confirmed') invalid()
    if (Number(asset.isUsed) !== 1) invalid()
  }
  const warnings = new Set<string>()
  const { materials, prompt, config } = validatedVideoMaterials(input.storyboard, input.assets, warnings)
  const model = resolveVideoModel(input.models, config)
  const referenceType = referenceVideoModeCorrection({ ...model })
  if (referenceType !== undefined) throw new JubianError('INVALID_ARGUMENT',
    'VIDEO_REFERENCE_MODE_REQUIRED: 这张卡已绑定图片，但欢畅 Seedance 2.5 保存的是提示词模式。'
    + `请通过 jubian_storyboard edit_preview → edit_apply 将 changes.genType 改为 ${referenceType}，`
    + '重新预览并核对素材后再提交。本次没有发送付费请求。')
  const payload: Record<string, unknown> = { ...input.storyboard }
  payload.storyboardMaterialList = materials.map(material => ({ ...material }))
  payload.isGenerate = 1
  const modelConfig: Record<string, unknown> = { ...config }
  for (const field of ['platformId', 'modelId', 'standardId', 'genType', 'modelGenerationTypeId',
    'videoStandardId', 'duration', 'ratio', 'resolution', 'genNum'] as const) {
    modelConfig[field] = model[field]
  }
  modelConfig.prompt = prompt
  modelConfig.materialList = materials.map(material => ({ ...material }))
  if (config.backupModelList !== undefined && config.backupModelList !== null && !Array.isArray(config.backupModelList)) {
    invalid('modelConfig.backupModelList must be a list when supplied')
  }
  modelConfig.backupModelList = config.backupModelList === undefined || config.backupModelList === null
    ? [] : config.backupModelList
  payload.modelConfig = JSON.stringify(modelConfig)

  const storyboardId = integer(payload.id ?? payload.storyboardId)
  const orderedAssets: NativeOrderedAsset[] = materials.filter(material => material.materialType !== 'audio').map((material) => {
    const assetId = wireText(material.assetId)
    const materialAssetId = material.materialAssetId
    const materialName = wireText(material.fileName ?? material.assetName)
    const imageUrl = String(material.materialUrl)
    if (assetId === null || !assetId.trim()) invalid()
    if (materialName === null || !materialName.trim()) invalid()
    return { assetId, materialAssetId: integer(materialAssetId),
      materialKey: String(material.materialKey), materialName, imageUrl, ...readMaterialChannelIds(material) }
  })
  return {
    version: 1,
    operation: 'prepare_storyboard_native_video',
    status: 'prepared',
    createdAt: input.createdAt,
    scriptId: integer(input.storyboard.scriptId),
    storyboardId,
    idempotencyKey: stableSha256(submissionSemantics(payload)),
    estimatedSubmissions: 1,
    ...(warnings.size ? { warnings: [...warnings] } : {}),
    assetSummary: { count: orderedAssets.length, orderedAssets },
    payload,
    nextAction: '核对 preview 的项目、主体、配置、预计费用与已有任务。用户最新请求若为只预览或先看，到此展示结果，不沿用此前制作授权提交；本次请求包含已授权生成时才调用 submit_video。prepare 本身不 PUT、不创建任务、不收费。',
  }
}

/**
 * Validate whole-second duration against an exact model's recorded capability.
 * The catalogue does not expose duration bounds. Recorded Seedance 2.0 ids use
 * 4–15 seconds and recorded 2.5 ids use 4–30 seconds, including Huan Chang aliases.
 * HappyWan supports 2–45 fixed seconds. Other models require positive whole seconds;
 * model, platform, generation type and specification still resolve against the live catalogue.
 * @param modelId - Exact catalogue model id.
 * @param duration - Requested numeric duration in seconds.
 * @returns The validated integer duration.
 * @throws {JubianError} `CONTRACT_CHANGED` for nonnumeric, fractional or out-of-range duration.
 */
export function validateVideoDuration(modelId: string, duration: unknown): number {
  const range = videoDurationRange(modelId)
  if (typeof duration !== 'number' || !Number.isSafeInteger(duration) || duration < (range?.minimum ?? 1)
    || (range !== null && duration > range.maximum)) {
    throw new JubianError('CONTRACT_CHANGED', range === null
      ? 'Duration must be a positive integer; consult the selected provider for its supported range'
      : `Duration must be an integer from ${range.minimum} to ${range.maximum} seconds`)
  }
  return duration
}

/**
 * Re-validate a preview file before it is allowed to cause a paid PUT.
 *
 * A preview freezes the request required for submission, not the user's authorization, so it is checked in
 * full — operation, project binding, fingerprint, absence of any secret field,
 * and the ordered identity it claims — rather than trusted because it parsed.
 * @param value - The parsed preview file.
 * @returns The preview, once every invariant holds.
 * @throws {JubianError} `INVALID_ARGUMENT` for an empty subject preview, before submission ledger or HTTP access.
 * @throws {JubianError} `CONTRACT_CHANGED` when the artifact is not exactly this plugin's own preview.
 */
export function validateNativeVideoPreview(value: unknown): NativeVideoPreview {
  const preview = object(value)
  if (preview.operation !== 'prepare_storyboard_native_video') invalid()
  if (preview.status !== 'prepared') invalid()
  const payload = object(preview.payload)
  if (Number(payload.isGenerate) !== 1) invalid()
  const config = parseConfig(payload.modelConfig) ?? invalid()
  validateVideoDuration(text(config.modelId), config.duration)
  if (integer(config.genNum) !== 1) invalid()
  for (const field of ['standardId', 'genType', 'modelGenerationTypeId', 'videoStandardId']) integer(config[field])
  for (const field of ['platformId', 'ratio', 'resolution']) text(config[field])
  const storyboardId = integer(preview.storyboardId)
  if (integer(payload.id) !== storyboardId) invalid()
  const scriptId = integer(preview.scriptId)
  if (integer(payload.scriptId) !== scriptId) invalid()
  const key = preview.idempotencyKey
  if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key)) invalid()
  if (key !== stableSha256(submissionSemantics(payload))) invalid()
  if (hasSecretField(preview)) invalid()
  const summary = object(preview.assetSummary)
  const ordered = Array.isArray(summary.orderedAssets) ? summary.orderedAssets.map((item) => {
    const asset = object(item)
    return { assetId: text(asset.assetId), materialName: text(asset.materialName), imageUrl: text(asset.imageUrl),
      materialAssetId: integer(asset.materialAssetId), materialKey: text(asset.materialKey), ...readMaterialChannelIds(asset) }
  }) : invalid()
  requireVideoSubjects(ordered.length)
  const expected = subjectIdentitySignature(ordered)
  if (Number(summary.count) !== expected.length) invalid()
  const { materials } = storyboardMaterials(payload)
  assertImageReferenceConsistency(payload)
  referenceAudioUrls(materials)
  const actual = subjectIdentitySignature(materials)
  if (stableJson(actual) !== stableJson(expected)) invalid()
  if (preview.version !== 1 || preview.estimatedSubmissions !== 1) invalid()
  return { ...preview, version: 1, operation: 'prepare_storyboard_native_video', status: 'prepared',
    createdAt: text(preview.createdAt), scriptId, storyboardId, idempotencyKey: key, estimatedSubmissions: 1,
    assetSummary: { count: ordered.length, orderedAssets: ordered }, payload, nextAction: text(preview.nextAction) }
}

/** Whether any key at any depth looks like a credential field a preview must never carry. */
function hasSecretField(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(item => hasSecretField(item))
  if (!value || typeof value !== 'object') return false
  return Object.entries(value as Record<string, unknown>).some(([key, nested]) => {
    const normalized = key.toLowerCase().replace(/[^a-z]/g, '')
    return ['secret', 'token', 'password', 'authorization'].some(word => normalized.includes(word))
      || ['apikey', 'accesskey', 'privatekey'].includes(normalized)
      || hasSecretField(nested)
  })
}

/** Explicit provider episode identity; missing axes cannot exclude a task. */
export interface NativeEpisodeScope {
  /** Positive provider episode ID, or null when absent. */
  episodeId: number | null
  /** Positive episode number; independent of the provider ID. */
  episodeCount?: number | null
}

/** Read one positive provider episode field without converting an absent value to zero. */
function episodeAxis(record: Record<string, unknown>, camel: string, snake: string, historicalWarnings?: Set<string>): number | null {
  const values = [record[camel], record[snake]].map((value) => {
    if (value === undefined || value === null || value === '') return null
    const parsed = typeof value === 'string' && /^[0-9]+$/.test(value.trim()) ? Number(value.trim()) : value
    if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < 1) {
      if (historicalWarnings) {
        historicalWarnings.add(`历史任务的 ${camel} 缺少有效正整数，已按未知处理，并继续核对分镜及子任务归属。`)
        return null
      }
      throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID', `VIDEO_EPISODE_INVALID: ${camel} must be a positive integer or absent. Read the episode and storyboard before submitting.`)
    }
    return parsed
  })
  const [first, second] = values
  if (first !== null && second !== null && first !== second) {
    throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID', `VIDEO_EPISODE_CONFLICT: ${camel} and ${snake} disagree. Read the episode and storyboard before submitting.`)
  }
  return first ?? second ?? null
}

/**
 * Read explicit episode ID and number from provider or frozen-preview fields.
 * @param record - Provider fields in camelCase or snake_case.
 * @param historicalWarnings - For historical task reads, record malformed axes as unknown. Frozen previews stay strict.
 * @returns Positive episode axes, preserving absence as null.
 * @throws JubianError when a supplied axis is invalid or aliases disagree.
 */
export function nativeEpisodeScope(record: Record<string, unknown>, historicalWarnings?: Set<string>): NativeEpisodeScope {
  return { episodeId: episodeAxis(record, 'episodeId', 'episode_id', historicalWarnings),
    episodeCount: episodeAxis(record, 'episodeCount', 'episode_count', historicalWarnings) }
}

/**
 * Exclude only tasks whose explicit episode axes disagree with the frozen preview.
 * @param record - Provider task row or detail.
 * @param expected - Frozen episode axes; silence is not evidence of another episode.
 * @returns False for a proven different episode, true for matching or missing evidence.
 * @throws JubianError when the ID agrees but number differs, or the number agrees but ID differs.
 */
export function matchesNativeEpisode(record: Record<string, unknown>, expected: NativeEpisodeScope): boolean {
  const actual = nativeEpisodeScope(record, new Set())
  const idKnown = actual.episodeId !== null && expected.episodeId !== null
  const countKnown = actual.episodeCount != null && expected.episodeCount != null
  const idMatches = actual.episodeId === expected.episodeId
  const countMatches = actual.episodeCount === expected.episodeCount
  if (idKnown && countKnown && idMatches !== countMatches) {
    throw new JubianError('VIDEO_TASK_EVIDENCE_INVALID', 'VIDEO_EPISODE_CONFLICT: task episode ID and number contradict the frozen storyboard. Reconcile episode ownership; do not resubmit.')
  }
  return (!idKnown || idMatches) && (!countKnown || countMatches)
}

/** What one claim attempt is checked against. */
export interface NativeClaimExpectation extends NativeEpisodeScope {
  scriptId: number
  storyboardId: number
  /** Ordered trusted identity the submission claimed. */
  expectedIdentity: SubjectIdentityItem[]
  /** Ordered uploaded audio URLs, separate from character image identities. */
  expectedAudioUrls?: string[]
  /** Model evidence the child must repeat. */
  expectedModel: [string, string][]
  /** Prompt the child must repeat, already normalized. */
  expectedPrompt: string
  /** Task ids that already existed before the PUT. */
  beforeTaskIds: string[]
}

/**
 * The evidence a processed child result states in its own fields.
 *
 * The provider strips a result down once it has run: the structured materials the
 * submission answered with are replaced by an ordered `image_urls` list, and the model is
 * recorded as `modelId`/`standardId`/`resolution` rather than a `modelConfig`. Those axes
 * still answer the preflight's only question — could this child be the submission about to
 * be sent — by contradicting it.
 * @param child - One child result.
 * @returns Each axis as read, or null where the child is silent.
 */
function childReadableEvidence(child: Record<string, unknown>): {
  urls: string[] | null
  modelId: string | null
  standardId: string | null
  resolution: string | null
} {
  const rawUrls = child.image_urls ?? child.imageUrls
  const urls = Array.isArray(rawUrls)
    ? rawUrls.map(item => wireText(item)).filter((url): url is string => url !== null)
    : []
  return { urls: urls.length > 0 ? urls : null,
    modelId: wireText(child.modelId ?? child.model_id),
    standardId: wireText(child.standardId ?? child.standard_id),
    resolution: wireText(child.resolution) }
}

/** Look one model axis up in the signature the preview froze. */
function expectedAxis(expectation: NativeClaimExpectation, field: string): string | null {
  return expectation.expectedModel.find(([name]) => name === field)?.[1] ?? null
}

/** Compare JSON values independently of order while retaining duplicate counts. */
function sameUnorderedValues(left: readonly unknown[], right: readonly unknown[]): boolean {
  return stableJson(left.map(stableJson).sort()) === stableJson(right.map(stableJson).sort())
}

/**
 * Whether a child's readable evidence disproves that it is the submission being checked.
 *
 * Only a readable disagreement counts. Silence never disqualifies: an axis the child does
 * not state leaves the candidate exactly as undecidable as before, which is what keeps
 * "unreadable evidence is a conflict, not a miss" — and the second charge it prevents.
 * @param child - One child result.
 * @param expectation - The submission's frozen identity.
 * @returns True when at least one readable axis disagrees with the submission.
 */
function contradictsExpectation(child: Record<string, unknown>, expectation: NativeClaimExpectation): boolean {
  const evidence = childReadableEvidence(child)
  if (evidence.urls !== null
    && !sameUnorderedValues(evidence.urls, expectation.expectedIdentity.map(item => item.imageUrl))) return true
  const axes: [string, string | null][] = [['modelId', evidence.modelId],
    ['standardId', evidence.standardId], ['resolution', evidence.resolution]]
  for (const [field, read] of axes) {
    const expected = expectedAxis(expectation, field)
    if (read !== null && expected !== null && read !== expected) return true
  }
  return false
}

function baseSubjectIdentity({ assetId, materialName, imageUrl }: SubjectIdentityItem): SubjectIdentityItem {
  return { assetId, materialName, imageUrl }
}

const MISSING_CHILD_CHANNEL = '子项缺少部分通道 ID，已按分镜、有序资产 ID、名称、官方图片 URL、模型、提示词和音频核对原任务。'

function matchesOrderedSubjects(actual: SubjectIdentityItem[], expected: SubjectIdentityItem[]): boolean {
  return actual.length === expected.length && actual.every((row, index) => {
    const original = expected[index] as SubjectIdentityItem
    return row.assetId === original.assetId && row.materialName === original.materialName && row.imageUrl === original.imageUrl
      && (row.extAssetId === undefined || row.extAssetId === original.extAssetId)
      && (row.extGroupId === undefined || row.extGroupId === original.extGroupId)
  })
}

function childIdentity(child: Record<string, unknown>, expected: SubjectIdentityItem[]): SubjectIdentityItem[] | null {
  const materials = child.imageMaterials ?? child.storyboardMaterialList
  const channelAssets = new Set(expected.filter(item => item.extAssetId !== undefined).map(item => item.assetId))
  try { return readSubjectIdentities(materials, channelAssets) } catch { return null }
}

function childModel(child: Record<string, unknown>): [string, string][] | null {
  try { return nativeModelSignature(child.modelConfig ?? child) } catch { return null }
}

function childPrompt(child: Record<string, unknown>): string | null {
  try { return nativeObservablePrompt(child.modelConfig ?? child) } catch { return null }
}

/** A child must repeat every frozen audio URL before its submission can be claimed. */
function audioMatches(child: Record<string, unknown>, expectation: NativeClaimExpectation): boolean {
  const expected = expectation.expectedAudioUrls ?? []
  if (expected.length === 0) return true
  const actual = childAudioUrls(child)
  return actual !== null && stableJson(actual) === stableJson(expected)
}

/** Whether one hydrated candidate names this storyboard, using the detail's own fields first. */
function candidateBelongsTo(candidate: HydratedTask, expectation: NativeClaimExpectation): boolean {
  if (!isRelatedTaskCandidate(candidate.task, expectation.scriptId, expectation.storyboardId)) return false
  if (!matchesNativeEpisode(candidate.task, expectation)) return false
  const semantic = taskSemanticFields(candidate.task)
  const remoteStoryboard = wireText(semantic.storyboardId ?? candidate.task.storyboardId)
  if (remoteStoryboard === null) return true
  return remoteStoryboard === String(expectation.storyboardId)
}

/**
 * Claim one new task created by the single PUT, using only complete evidence.
 *
 * The before/after task-id set is the reconciliation boundary. A task that lost
 * its child identity is `subject_identity_lost` — terminal, because the provider
 * cannot be asked to re-translate it and a second PUT is not allowed. Anything
 * that cannot be decided from complete evidence is a conflict.
 * @param candidates - Every task that appeared after the PUT, already hydrated with its children.
 * @param expectation - The submission's ordered identity, model, prompt and before-set.
 * @returns The claim verdict, with the matched task and child when it is `matched`.
 */
export function classifyNewNativeCandidates(candidates: HydratedTask[],
  expectation: NativeClaimExpectation): NativeClaim {
  const exact: HydratedTask[] = []
  const identityLost: HydratedTask[] = []
  const mismatched: HydratedTask[] = []
  const terminalMismatched: HydratedTask[] = []
  const pending: HydratedTask[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    if (expectation.beforeTaskIds.includes(candidate.taskId) || seen.has(candidate.taskId)) continue
    seen.add(candidate.taskId)
    if (!candidateBelongsTo(candidate, expectation)) continue
    if (candidate.children.length === 0) { pending.push(candidate); continue }
    if (candidate.children.length !== 1) { mismatched.push(candidate); continue }
    const child = candidate.children[0] as Record<string, unknown>
    const identity = childIdentity(child, expectation.expectedIdentity)
    if (identity === null) { identityLost.push(candidate); continue }
    if (!matchesOrderedSubjects(identity, expectation.expectedIdentity)) {
      // A settled task that carries a different identity is as much a conflict as
      // an unsettled one; only the unresolved case may still converge by itself.
      const status = taskStatusOf(candidate.task, child)
      if (terminalOutcome(status) === 'pending') mismatched.push(candidate)
      else terminalMismatched.push(candidate)
      continue
    }
    const model = childModel(child)
    const prompt = childPrompt(child)
    if (model === null || prompt === null) { mismatched.push(candidate); continue }
    if (stableJson(model) === stableJson(expectation.expectedModel) && prompt === expectation.expectedPrompt
      && audioMatches(child, expectation)) {
      exact.push({ ...candidate, children: [child], ...(stableJson(identity) === stableJson(expectation.expectedIdentity)
        ? {} : { warnings: [MISSING_CHILD_CHANNEL] }) })
    } else {
      mismatched.push(candidate)
    }
  }
  if (exact.length > 1 || (exact.length > 0 && mismatched.length > 0)) return { status: 'reconcile_conflict' }
  if (exact.length > 0 && pending.length > 0) return { status: 'none' }
  if (exact.length === 1) {
    const matched = exact[0] as HydratedTask
    return { status: 'matched', taskId: matched.taskId, task: matched.task,
      child: matched.children[0] as Record<string, unknown>, ...(matched.warnings ? { warnings: matched.warnings } : {}) }
  }
  if (pending.length > 0) return { status: 'none' }
  if (identityLost.length > 0) {
    if (identityLost.length === 1 && mismatched.length === 0) {
      const lost = identityLost[0] as HydratedTask
      return { status: 'subject_identity_lost', taskId: lost.taskId, task: lost.task,
        child: lost.children[0] as Record<string, unknown> }
    }
    return { status: 'reconcile_conflict' }
  }
  if (mismatched.length > 0 || terminalMismatched.length > 0) return { status: 'reconcile_conflict' }
  return { status: 'none' }
}

/**
 * Find an already-existing exact submission for this preview, if there is one.
 *
 * This answers the only safe question after an ambiguous PUT response: did this
 * exact submission already reach the provider? Unreadable evidence is a conflict
 * rather than a miss, so an unresolvable state can never be read as "nothing was
 * submitted" and become a second charge.
 * @param candidates - Every related task, already hydrated with its children.
 * @param expectation - The submission's ordered identity, model and prompt.
 * @returns The claim verdict, restricted to `matched`, `none` and `reconcile_conflict`.
 */
export function classifyExistingNativeMatches(candidates: HydratedTask[],
  expectation: NativeClaimExpectation): NativeClaim {
  const matches: HydratedTask[] = []
  let unsafe = false
  for (const candidate of candidates) {
    if (!candidateBelongsTo(candidate, expectation)) continue
    if (candidate.children.length !== 1) { unsafe = true; continue }
    const child = candidate.children[0] as Record<string, unknown>
    const identity = childIdentity(child, expectation.expectedIdentity)
    if (identity === null) {
      // A processed child keeps only the provider's own fields. When those contradict the
      // submission they prove it is a different one and the candidate is dropped; when they
      // are silent the candidate stays undecidable and the conflict stands.
      if (contradictsExpectation(child, expectation)) continue
      unsafe = true
      continue
    }
    if (!matchesOrderedSubjects(identity, expectation.expectedIdentity)) {
      if (sameUnorderedValues(identity, expectation.expectedIdentity)
        || sameUnorderedValues(identity.map(baseSubjectIdentity), expectation.expectedIdentity.map(baseSubjectIdentity))
          && identity.some(row => expectation.expectedIdentity.some(original => original.extAssetId !== undefined
            && (row.extAssetId === undefined || row.extGroupId === undefined) && matchesOrderedSubjects([row], [original])))) {
        const model = childModel(child), prompt = childPrompt(child)
        if (model !== null && stableJson(model) !== stableJson(expectation.expectedModel)) continue
        if (prompt !== null && prompt !== expectation.expectedPrompt) continue
        unsafe = true
      }
      continue
    }
    const model = childModel(child)
    const prompt = childPrompt(child)
    if (model === null || prompt === null) { unsafe = true; continue }
    if (stableJson(model) !== stableJson(expectation.expectedModel) || prompt !== expectation.expectedPrompt) continue
    if (!audioMatches(child, expectation)) { unsafe = true; continue }
    matches.push({ ...candidate, children: [child], ...(stableJson(identity) === stableJson(expectation.expectedIdentity)
      ? {} : { warnings: [MISSING_CHILD_CHANNEL] }) })
  }
  if (matches.length > 1 || unsafe) return { status: 'reconcile_conflict' }
  if (matches.length === 1) {
    const matched = matches[0] as HydratedTask
    return { status: 'matched', taskId: matched.taskId, task: matched.task,
      child: matched.children[0] as Record<string, unknown>, ...(matched.warnings ? { warnings: matched.warnings } : {}) }
  }
  return { status: 'none' }
}

/**
 * Read whether one claimed child still carries the whole ordered identity.
 * @param child - The child result read back after submission.
 * @param expected - The ordered identity the preview claimed.
 * @returns `ok` when every field is present and ordered identically, otherwise the first failure.
 */
export function readBackIdentity(child: Record<string, unknown>, expected: SubjectIdentityItem[]):
{ status: 'ok' } | { status: 'subject_identity_lost'; reason: string } {
  const identity = childIdentity(child, expected)
  if (identity === null) {
    return { status: 'subject_identity_lost', reason: '子项缺少 assetId/materialName/imageUrl 中的至少一项' }
  }
  if (!matchesOrderedSubjects(identity, expected)) {
    return { status: 'subject_identity_lost', reason: '子项身份与提交顺序或取值不一致' }
  }
  return { status: 'ok' }
}

/**
 * Read the ordered child results of one task that belong to this storyboard.
 * @param children - Every child row of the task.
 * @param storyboardId - The storyboard the child must name.
 * @returns The children whose `storyboardId` matches, in provider order.
 */
export function childrenOf(children: Record<string, unknown>[], storyboardId: number): Record<string, unknown>[] {
  return children.filter(child => wireText(child.storyboardId) === String(storyboardId))
}

/**
 * Read one response's records, accepting the list and envelope shapes this provider uses.
 * @param value - Envelope `data` from a task, subtask or material endpoint.
 * @returns The records the body carries, in provider order.
 */
export function responseRecords(value: unknown): Record<string, unknown>[] {
  return records(value)
}

/**
 * Read whether a task has reached a terminal state.
 * @param status - A status read from {@link taskStatusOf}.
 * @returns `succeeded`, `failed` or `pending`, so a caller never invents a fourth state.
 */
export function terminalOutcome(status: string): 'succeeded' | 'failed' | 'pending' {
  if ((SUCCESS_STATUSES as readonly string[]).includes(status)) return 'succeeded'
  if ((FAILED_STATUSES as readonly string[]).includes(status)) return 'failed'
  return 'pending'
}
