/**
 * The `select_assets` contract: reproduce "选择已有资产" without browser clicks.
 *
 * The workbench saves a subject selection and starts generation with the same
 * `PUT /aigc/storyboard`, distinguished only by `isGenerate`. Selection is
 * therefore always forced to `isGenerate=0`, and the caller's ordered pairs must
 * match the prompt's own `@[name](key)` order — the provider reads the prompt to
 * decide which reference is which, so an order mismatch is a silent identity
 * swap rather than a cosmetic error.
 *
 * Every field this module sends is either the provider's own value or a value
 * re-read from the subject-setting picker in the same call: the picker row's
 * numeric `assetId` is the parent to re-fetch, its `hsAssetId` is the trusted
 * identity a video child must carry, and its `assetUrl`/`assetName` are the
 * official URL and name. Those fields are not interchangeable.
 */
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { wireInteger as integer, wireHttpsUrl as httpUrl } from './wire.ts'
import { readPayload } from './reading.ts'
import { referenceAudioUrls } from './audio.ts'
import { normalizedPrompt, audioMarkerName, isAudioMaterial, markerLabel, promptMarkerOccurrences, promptMarkers,
  stableJson, stableSha256, wireText } from './native.ts'
import type { PromptMarker } from './native.ts'
import { materialChannelValues, readMaterialChannelIds, resolveMaterialChannelIds } from './material-channel.ts'

function invalid(): never { throw new JubianError('CONTRACT_CHANGED') }

/** One prompt marker this selection leaves without an audio material. */
export interface PendingAudioMarker {
  /** The marker display name, bounded for tool output. */
  name: string
  /** The marker material key, bounded for tool output. */
  key: string
}

/** One ordered selection: the prompt's material key and the numeric parent asset it names. */
export interface SubjectSelectionRequest {
  /** The prompt placeholder key, e.g. `lead` for `@[陆沉舟](lead)`. */
  material_key: string
  /** The numeric parent asset id of one active subject-setting row. */
  asset_id: number
}

/** The comparable selection state of one storyboard: order, identity and prompt hash. */
export interface SelectionState {
  orderedMaterials: { assetId: unknown; materialKey: unknown; assetName: unknown; sortOrder: unknown }[]
  orderedMaterialsSha256: string
  promptSha256: string
}

/** One planned selection, as `select_assets` reports it before and after its single PUT. */
export interface SubjectSelectionPlan {
  operation: 'select_storyboard_assets'
  status: 'ready' | 'already_applied'
  scriptId: number
  storyboardId: number
  before: SelectionState
  after: SelectionState
  /** The exact PUT body, with `isGenerate=0` and the ordered materials. */
  payload: Record<string, unknown>
  /**
   * Prompt markers that read as audio references and have no saved audio
   * material yet. Selection neither binds nor removes them; the caller must
   * bind each with `audio_preview` → `audio_apply` before preparing video.
   */
  pendingAudioMarkers: PendingAudioMarker[]
  nextAction: string | null
  paidRequests: 0
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid()
  return value as Record<string, unknown>
}

function parseField(value: unknown): { value: unknown; serialized: boolean } {
  if (typeof value !== 'string') return { value, serialized: false }
  try {
    return { value: JSON.parse(value), serialized: true }
  } catch { return invalid() }
}

/**
 * Ignore only an explicitly unused subject row; unknown or in-progress rows remain ambiguous.
 * @param value - Provider use flag.
 * @returns Whether the row is explicitly unused.
 */
export function isExplicitUnusedSubject(value: unknown): boolean {
  return value === 0 || (typeof value === 'string' && value.trim() === '0')
}

/** Whether a picker row states the one confirmed-use value the wire uses. */
function strictlyUsed(value: unknown): boolean {
  return (typeof value === 'number' && Number.isInteger(value) && value === 1)
    || (typeof value === 'string' && value.trim() === '1')
}

/** One selection moved from an asset whose image address is http to the one usable same-name asset with an https address. */
export interface HttpSubstitution {
  material_key: string
  from_asset_id: number
  to_asset_id: number
  name: string
  reason: 'http_address'
}

/**
 * Move each selection whose in-use image address is http to the single other asset of the same name and type whose in-use
 * version is cast, `Active`, hosted and on https. 剧变 only accepts https image addresses for video, and a same-name https
 * asset is what a person would choose by hand.
 * @param selections - The requested prompt keys and asset IDs.
 * @param subjectRows - The project's subject rows.
 * @returns The selections to bind and each move made.
 * @throws {JubianError} `INVALID_ARGUMENT` naming the asset when its address is http and no single usable https asset of
 *   the same name and type exists; nothing has been written.
 */
export function substituteHttpSubjects(selections: readonly SubjectSelectionRequest[], subjectRows: readonly Record<string, unknown>[]):
{ selections: SubjectSelectionRequest[]; substituted: HttpSubstitution[] } {
  const substituted: HttpSubstitution[] = []
  const typeOf = (row: Record<string, unknown>): string | null => wireText(row.assetType ?? row.materialType)
  const chosen = selections.map((selection) => {
    const rows = subjectRows.filter(row => wireText(row.assetId) === String(selection.asset_id) && !isExplicitUnusedSubject(row.isUsed))
    const [row] = rows
    const address = row === undefined ? null : wireText(row.assetUrl)
    if (row === undefined || rows.length !== 1 || address === null || !/^http:\/\//iu.test(address.trim())) return selection
    const name = (wireText(row.assetName) ?? '').trim(), type = typeOf(row)
    const usable = new Map<string, number>()
    for (const other of subjectRows) {
      const id = Number(wireText(other.assetId))
      if (!Number.isSafeInteger(id) || id <= 0 || id === selection.asset_id || (wireText(other.assetName) ?? '').trim() !== name || type === null || typeOf(other) !== type) continue
      if (!strictlyUsed(other.isUsed) || (wireText(other.hsAssetStatus) ?? '').trim().toLowerCase() !== 'active'
        || trustedSubjectId(other.hsAssetId) === null || httpUrl(other.assetUrl) === null) continue
      usable.set(String(id), id)
    }
    const [only, ...more] = [...usable.values()]
    if (only === undefined || more.length > 0) {
      const options = [...usable.values()]
      throw new JubianError('INVALID_ARGUMENT', `素材「${name}」（资产 ${String(selection.asset_id)}）在用的图片地址是 http，剧变出视频只接受 https；`
        + (options.length > 1 ? `同名同类别、地址是 https 的资产有 ${options.join('、')}，请在 selections 里指定其中一个；`
          : '没有同名同类别、地址是 https 的可用资产，先用 jubian_asset publish 给它发布一张 https 的图；') + '没有发送 PUT')
    }
    substituted.push({ material_key: selection.material_key, from_asset_id: selection.asset_id, to_asset_id: only, name, reason: 'http_address' })
    return { ...selection, asset_id: only }
  })
  return { selections: chosen, substituted }
}

/**
 * Canonicalize a trusted subject identity for duplicate detection.
 * @param value - A picker row's `hsAssetId`, as a string or a number.
 * @returns A key that treats `12` and `"12"` as the same subject and `"asset-1"` as a different one.
 */
export function trustedSubjectKey(value: string | number): string {
  if (typeof value === 'number') return `number:${value}`
  return /^[0-9]+$/.test(value) && Number(value) > 0 ? `number:${Number(value)}` : `string:${value}`
}

/**
 * Read a trusted subject identity without coercing booleans or floats.
 * @param value - A picker row's `hsAssetId`.
 * @returns The identity as the provider typed it, or null when it is absent.
 */
export function trustedSubjectId(value: unknown): string | number | null {
  if (typeof value === 'string') return value.trim() ? value.trim() : null
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  return null
}

/** Compare rows by their prompt keys, retaining every identity and group-order field. */
function promptOrderedMaterials(materials: Record<string, unknown>[], prompt: string): Record<string, unknown>[] {
  const order = new Map(promptMarkers(prompt).map((marker, index) => [marker.key, index]))
  return [...materials].sort((left, right) => {
    const leftKey = wireText(left.materialKey), rightKey = wireText(right.materialKey)
    return (order.get(leftKey ?? '') ?? Number.MAX_SAFE_INTEGER)
      - (order.get(rightKey ?? '') ?? Number.MAX_SAFE_INTEGER)
  })
}

/** Identity fields one project material row can expose for a prompt key. */
function materialIdentities(row: Record<string, unknown>): string[] {
  return ['materialKey', 'hsAssetId', 'assetId'].flatMap((field) => {
    const value = wireText(row[field])
    return value === null || !value.trim() ? [] : [value]
  })
}

/** Every key this project already holds as an audio asset, from its material list and its saved audio rows. */
function projectAudioKeys(materials: Record<string, unknown>[], subjectRows: Record<string, unknown>[]): Set<string> {
  const keys = new Set<string>()
  for (const row of [...materials, ...subjectRows]) {
    if (!isAudioMaterial(row)) continue
    for (const identity of materialIdentities(row)) keys.add(identity)
  }
  return keys
}

/** Render markers as bounded `"name"("key")` labels, each key once. */
function markerList(markers: PromptMarker[]): string {
  return markers.map(marker => `${JSON.stringify(markerLabel(marker.name))}(${JSON.stringify(markerLabel(marker.key))})`)
    .join(', ')
}

function rejectAudioSelection(markers: PromptMarker[]): never {
  throw new JubianError('INVALID_ARGUMENT',
    `AUDIO_MARKER_NOT_ALLOWED_IN_SELECT_ASSETS: audio markers=${markerList(markers)}; `
    + 'bind them with audio_preview/audio_apply; no PUT sent')
}

/**
 * Reduce one keyed material list to the state that must survive the PUT.
 * @param materials - The storyboard's ordered materials.
 * @param prompt - The already normalized prompt.
 * @returns The ordered identity, a hash of the server-independent material content, and the prompt hash.
 */
export function selectionState(materials: Record<string, unknown>[], prompt: string): SelectionState {
  const canonical = promptOrderedMaterials(materials, prompt).map(material => ({
    assetId: wireText(material.assetId), materialKey: wireText(material.materialKey),
    assetName: material.assetName ?? material.fileName ?? material.materialName ?? null,
    materialAssetId: wireText(material.materialAssetId),
    materialUrl: material.materialUrl ?? material.imageUrl ?? null,
    materialType: material.materialType ?? null,
    sortOrder: material.sortOrder === undefined || material.sortOrder === null ? null : Number(material.sortOrder),
    ...(material.materialType !== 'audio' ? materialChannelValues(material) : undefined),
  }))
  return {
    orderedMaterials: canonical.map(material => ({ assetId: material.assetId, materialKey: material.materialKey,
      assetName: material.assetName, sortOrder: material.sortOrder })),
    orderedMaterialsSha256: stableSha256(canonical),
    promptSha256: stableSha256(prompt),
  }
}

/** Everything one selection plan is built from. */
export interface SubjectSelectionInput {
  /** The live storyboard snapshot read immediately before planning. */
  storyboard: Record<string, unknown>
  /** The caller's ordered `material_key`/parent `asset_id` pairs. */
  selections: SubjectSelectionRequest[]
  /** Every active subject-setting row for the project, from `/aigc/material/list?isUsed=1`. */
  subjectRows: Record<string, unknown>[]
  /** The parent assets fetched for the requested ids, one per id, in first-seen order. */
  parentAssets: Record<string, unknown>[]
}

/**
 * Plan one ordered selection, or report that the storyboard already holds it.
 *
 * The prompt's own key order is the contract: a selection whose order disagrees
 * with the prompt is refused before anything is sent, because the provider would
 * otherwise bind the wrong reference to a named subject and still report success.
 * @param input - Live storyboard, ordered selections, active subject rows and their parent assets.
 * @returns The before/after state and the exact `isGenerate=0` PUT body.
 * @throws {JubianError} `CONTRACT_CHANGED` when any identity, order or status rule fails.
 * @throws {JubianError} `INVALID_ARGUMENT` for an audio marker or the first difference from the prompt's image key order.
 */
export function buildSubjectSelection(input: SubjectSelectionInput): SubjectSelectionPlan {
  const storyboard = input.storyboard
  const scriptId = integer(storyboard.scriptId)
  const storyboardId = integer(storyboard.id)
  const ordered = input.selections
  const keys = ordered.map(item => item.material_key.trim())
  const parentIds = ordered.map(item => String(item.asset_id).trim())
  if (keys.some(key => !key) || parentIds.some(id => !id || !/^[0-9]+$/.test(id))) invalid()
  if (new Set(keys).size !== keys.length || new Set(parentIds).size !== parentIds.length) invalid()

  const materialsField = parseField(storyboard.storyboardMaterialList)
  const configField = parseField(storyboard.modelConfig)
  if (!Array.isArray(materialsField.value)) invalid()
  const materials = materialsField.value.map(object)
  const config = object(configField.value)
  const configValue = config.materialList === undefined || config.materialList === null
    ? [] : parseField(config.materialList).value
  if (!Array.isArray(configValue)) invalid()
  const configMaterials = configValue.map(object)
  if (typeof config.prompt !== 'string') invalid()
  const prompt = normalizedPrompt(config.prompt)
  const markers = promptMarkers(prompt)
  const preservedByKey = new Map<string, Record<string, unknown>>()
  for (const material of materials.filter(material => material.materialType === 'audio')) {
    const key = wireText(material.materialKey)
    if (key === null || !key.trim() || preservedByKey.has(key)) invalid()
    preservedByKey.set(key, material)
  }
  const preserved = markers.flatMap((marker) => {
    const material = preservedByKey.get(marker.key)
    return material === undefined ? [] : [material]
  })
  if (preserved.length !== preservedByKey.size) invalid()
  referenceAudioUrls(preserved)
  const preservedKeys = preserved.map(material => String(material.materialKey))
  // Existing audio collisions retain the established provider-field diagnostic.
  if (preservedKeys.some(key => keys.includes(key))) invalid()
  const audioKeys = projectAudioKeys(materials, input.subjectRows)
  const audioNamesByKey = new Map<string, string>()
  for (const marker of promptMarkerOccurrences(prompt)) {
    if (!audioMarkerName(marker.name) && !audioKeys.has(marker.key)) continue
    if (!audioNamesByKey.has(marker.key)) audioNamesByKey.set(marker.key, marker.name)
  }
  // An image selection may never re-purpose a marker that reads as audio at any
  // occurrence; every such key is listed once so the caller can bind it through
  // its own channel.
  const collisions = markers.filter(marker => audioNamesByKey.has(marker.key) && keys.includes(marker.key))
    .map(marker => ({ name: audioNamesByKey.get(marker.key) ?? marker.name, key: marker.key }))
  if (collisions.length) rejectAudioSelection(collisions)
  // Audio markers with no saved audio material yet stay out of the image key
  // comparison: selection neither binds nor removes them, and audio_preview/audio_apply does.
  const pendingAudioMarkers = markers.filter(marker => audioNamesByKey.has(marker.key)
    && !preservedKeys.includes(marker.key))
    .map(marker => ({ name: markerLabel(audioNamesByKey.get(marker.key) ?? marker.name), key: markerLabel(marker.key) }))
  const promptKeys = markers.map(marker => marker.key)
    .filter(key => !preservedKeys.includes(key) && !audioNamesByKey.has(key))
  const difference = promptKeys.findIndex((key, index) => key !== keys[index])
  if (difference !== -1 || promptKeys.length !== keys.length) {
    const index = difference === -1 ? promptKeys.length : difference
    const expected = promptKeys[index] === undefined ? 'end of list' : JSON.stringify(promptKeys[index])
    const actual = keys[index] === undefined ? 'end of list' : JSON.stringify(keys[index])
    throw new JubianError('INVALID_ARGUMENT',
      `PRE_PUT_MARKER_MISMATCH: prompt keys=${JSON.stringify(promptKeys)}, selection keys=${JSON.stringify(keys)}. `
      + `Image selections must follow the keys’ first appearance in the saved prompt. At position ${index + 1}: expected ${expected}, received ${actual}; no PUT sent`)
  }

  const rowsByParent = new Map<string, Record<string, unknown>[]>()
  for (const row of input.subjectRows) {
    if (isExplicitUnusedSubject(row.isUsed)) continue
    const parent = wireText(row.assetId)
    if (parent === null || parent === '') continue
    rowsByParent.set(parent, [...(rowsByParent.get(parent) ?? []), row])
  }
  const assetsById = new Map<string, Record<string, unknown>[]>()
  for (const asset of input.parentAssets) {
    const id = wireText(asset.id)
    if (id === null || id === '') continue
    assetsById.set(id, [...(assetsById.get(id) ?? []), asset])
  }
  const existingByKey = new Map<string, Record<string, unknown>[]>()
  for (const material of materials) {
    const key = wireText(material.materialKey)
    if (key === null || key === '') continue
    existingByKey.set(key, [...(existingByKey.get(key) ?? []), material])
  }

  const selected: Record<string, unknown>[] = []
  const parentByTrusted = new Map<string, string>()
  ordered.forEach((selection, index) => {
    const key = selection.material_key.trim()
    const parentKey = String(selection.asset_id)
    const rows = rowsByParent.get(parentKey) ?? []
    const assets = assetsById.get(parentKey) ?? []
    const [row] = rows
    const [asset] = assets
    if (asset === undefined || assets.length !== 1) invalid()
    if (wireText(asset.delFlag) === '1') {
      throw new JubianError('CONTRACT_CHANGED',
        `PRE_PUT_ASSET_REMOVED: parent asset ${parentKey} was removed remotely; choose an existing active project asset; no PUT sent`)
    }
    if (row === undefined || rows.length !== 1) {
      throw new JubianError('CONTRACT_CHANGED',
        `PRE_PUT_SUBJECT_UNAVAILABLE: parent asset ${parentKey} has ${rows.length} active confirmed materials; refresh the project selection; no PUT sent`)
    }
    if (isAudioMaterial(row) || isAudioMaterial(asset)) {
      rejectAudioSelection([{ name: markers.find(marker => marker.key === key)?.name ?? '', key }])
    }
    if (integer(row.scriptId) !== scriptId || integer(asset.scriptId) !== scriptId) invalid()
    if (!strictlyUsed(row.isUsed)) invalid()
    if ((wireText(row.hsAssetStatus) ?? '').trim().toLowerCase() !== 'active') invalid()
    const trusted = trustedSubjectId(row.hsAssetId)
    if (trusted === null) invalid()
    const trustedKey = trustedSubjectKey(trusted)
    const existingParent = parentByTrusted.get(trustedKey)
    if (existingParent !== undefined && existingParent !== parentKey) invalid()
    parentByTrusted.set(trustedKey, parentKey)
    const officialUrl = httpUrl(row.assetUrl)
    if (officialUrl === null) invalid()
    if (httpUrl(asset.url ?? asset.assetUrl) !== officialUrl) invalid()
    const existing = existingByKey.get(key) ?? []
    if (existing.length > 1) invalid()
    const previous = existing[0] ?? {}
    // The asset endpoint states `extGroupId` alone; without a subject pair that group is checked against the saved pair.
    const parentValues = materialChannelValues(asset)
    const parentGroupOnly = readMaterialChannelIds(row) === undefined && parentValues.extAssetId === undefined
      && parentValues.extGroupId !== undefined
    let channelIds = parentGroupOnly ? undefined : resolveMaterialChannelIds(row, asset)
    if (channelIds === undefined) {
      const previousIds = readMaterialChannelIds(previous)
      const configRows = configMaterials.filter(material => wireText(material.materialKey) === key)
      const [configRow] = configRows
      const configIds = configRows.map(readMaterialChannelIds)
      if (previousIds !== undefined || configIds.some(ids => ids !== undefined) || parentGroupOnly) {
        const subjectFields = (reference: Record<string, unknown>) => [
          ...(wireText(reference.assetId) === wireText(trusted) ? [] : ['assetId']),
          ...(wireText(reference.materialAssetId) === parentKey ? [] : ['materialAssetId']),
          ...(httpUrl(reference.materialUrl ?? reference.imageUrl) === officialUrl ? [] : ['materialUrl']),
        ]
        const unconfirmed = (reason: string) => new JubianError('CONTRACT_CHANGED',
          `Replacement subject has no confirmed material channel IDs for material ${key}: ${reason}; no PUT sent`)
        const savedFields = subjectFields(previous)
        if (previousIds === undefined) {
          throw unconfirmed(parentGroupOnly ? 'the parent asset states extGroupId without extAssetId and no saved pair exists'
            : 'only modelConfig.materialList holds a pair')
        }
        if (savedFields.length) throw unconfirmed(`the saved material is another subject (${savedFields.join(', ')} differ)`)
        if (configRows.length > 1) throw unconfirmed('modelConfig.materialList holds this key more than once')
        if (configRow !== undefined) {
          const configFields = subjectFields(configRow)
          if (configFields.length) throw unconfirmed(`modelConfig.materialList names another subject (${configFields.join(', ')} differ)`)
          const differing = (['extAssetId', 'extGroupId'] as const).filter(field => configIds[0]?.[field] !== previousIds[field])
          if (differing.length) {
            throw unconfirmed(`storyboardMaterialList and modelConfig.materialList disagree on ${differing.join(', ')}`)
          }
        }
        if (parentGroupOnly && parentValues.extGroupId !== previousIds.extGroupId) {
          throw unconfirmed('the parent asset states another extGroupId than the saved pair')
        }
        channelIds = previousIds
      }
    }
    const material: Record<string, unknown> = { ...previous, ...channelIds }
    material.assetId = trusted
    if ('hsAssetId' in material) material.hsAssetId = trusted
    material.materialAssetId = row.assetId
    material.fileName = row.assetName
    for (const field of ['assetName', 'materialName']) {
      if (field in material) material[field] = row.assetName
    }
    material.materialKey = key
    material.materialType = 'image'
    material.materialUrl = officialUrl
    material.sortOrder = index + 1
    selected.push(material)
  })
  const selectedByKey = new Map([...selected, ...preserved].map(material => [String(material.materialKey), material]))
  const orderedMaterials = markers.flatMap((marker) => {
    const material = selectedByKey.get(marker.key)
    return material === undefined ? [] : [{ ...material }]
  })

  const before = selectionState(materials, prompt)
  const after = selectionState(orderedMaterials, prompt)
  const payload: Record<string, unknown> = { ...storyboard }
  payload.isGenerate = 0
  payload.storyboardMaterialList = materialsField.serialized
    ? JSON.stringify(orderedMaterials) : orderedMaterials
  // Explicit selection is the one place that deliberately replaces both saved
  // reference sources. Keep the provider's model fields and serialization form.
  const selectedConfig = { ...config, materialList: orderedMaterials }
  payload.modelConfig = configField.serialized ? JSON.stringify(selectedConfig) : selectedConfig
  // `is_generate` is not part of this test: the provider stores 1 on every storyboard, so requiring 0
  // would make `already_applied` unreachable and turn every call into a PUT.
  const alreadyApplied = stableJson(before) === stableJson(after)
    && config.materialList !== undefined && config.materialList !== null
    && stableJson(selectionState(configMaterials, prompt)) === stableJson(after)
  return {
    operation: 'select_storyboard_assets',
    status: alreadyApplied ? 'already_applied' : 'ready',
    scriptId,
    storyboardId,
    before,
    after,
    payload,
    pendingAudioMarkers,
    nextAction: alreadyApplied ? null : '本方法会在 --apply 等价的调用中执行一次 PUT；它固定 isGenerate=0，不创建任务、不收费。',
    paidRequests: 0,
  }
}

/**
 * Re-read one saved storyboard and compare it with the planned state.
 * @param storyboard - The storyboard read back after the PUT.
 * @param expected - The planned `after` state.
 * @returns The read-back state and whether it equals the plan.
 * @throws {JubianError} `CONTRACT_CHANGED` when the snapshot cannot be read at all.
 */
export function verifySubjectSelection(storyboard: Record<string, unknown>, expected: SelectionState):
{
  state: SelectionState
  matches: boolean
  source_matches: { storyboardMaterialList: boolean; 'modelConfig.materialList': boolean }
  is_generate: number
  verified_readback: { materialKey: string | null; materialAssetId: string | null; assetId: string | null; sortOrder: number }[]
} {
  return readPayload('verifySubjectSelection', storyboard, () => {
    const materials = parseField(storyboard.storyboardMaterialList).value
    if (!Array.isArray(materials)) invalid()
    const config = object(parseField(storyboard.modelConfig).value)
    if (typeof config.prompt !== 'string') invalid()
    const state = selectionState(materials.map(object), normalizedPrompt(config.prompt))
    const configMaterials = config.materialList === undefined || config.materialList === null
      ? null : parseField(config.materialList).value
    if (configMaterials !== null && !Array.isArray(configMaterials)) invalid()
    const configMatches = Array.isArray(configMaterials)
      && stableJson(selectionState(configMaterials.map(object), normalizedPrompt(config.prompt))) === stableJson(expected)
    const storyboardMatches = stableJson(state) === stableJson(expected)
    return { state, matches: storyboardMatches && configMatches,
      source_matches: { storyboardMaterialList: storyboardMatches, 'modelConfig.materialList': configMatches },
      is_generate: Number(storyboard.isGenerate),
      verified_readback: promptOrderedMaterials(materials.map(object), normalizedPrompt(config.prompt)).map((item) => {
        const material = object(item)
        return { materialKey: wireText(material.materialKey), materialAssetId: wireText(material.materialAssetId),
          assetId: wireText(material.assetId), sortOrder: Number(material.sortOrder) }
      }) }
  })
}
