/**
 * Asset and material reads: the remote source of truth a shot match selects from.
 *
 * `is_local` mirrors the provider's `isLocal` flag and `status` mirrors
 * `hsAssetStatus`; both are carried through so a caller can apply its own
 * admission rules without re-reading the raw payload.
 *
 * The asset and material endpoints spell the display name `assetName` and the
 * file `assetUrl`; a reader accepts those first and keeps the spelling the
 * earlier captures showed.
 */
import { readPayload } from './reading.ts'
import { invalid, wireObject as object, wireRows as rowsOf, wireTotal as totalOf, wirePositiveId as id, wireNullableText as nullableText } from './wire.ts'

function flag(value: unknown): boolean {
  return value === 1 || value === true
}

/** One asset row as this plugin exposes it. */
export interface AssetRow { asset_id: number; name: string | null; asset_type: number | null }

/** One asset with its local-upload flag and remote status. */
export interface AssetDetail extends AssetRow { is_local: boolean; status: string | null }

/** Failure classes a provider generation message is sorted into; the message itself is never kept. */
export const GENERATION_FAILURE_CODES = ['reference_limit', 'content_refused', 'insufficient_credits', 'provider_failure'] as const

/** Why the provider reported a generation as failed. */
export type GenerationFailureCode = (typeof GENERATION_FAILURE_CODES)[number]

/**
 * Read the reference-image ceiling a failure message names.
 * @param message - Provider failure text, read only here.
 * @returns The ceiling when the message states one as a safe positive integer, otherwise null.
 */
function referenceCeiling(message: string): number | null {
  const maximum = /最多输入([1-9][0-9]*)张图/.exec(message)
  const limit = maximum === null ? null : Number(maximum[1])
  return limit !== null && Number.isSafeInteger(limit) ? limit : null
}

/**
 * Sort one provider failure message into a stable class without copying the message.
 * @param message - The provider's `resultMsg` for a failed image or video result, or an empty string.
 * @returns The matching class; text that matches no known pattern is `provider_failure`.
 */
export function classifyGenerationFailure(message: string): GenerationFailureCode {
  if (referenceCeiling(message) !== null) return 'reference_limit'
  if (/request was rejected by the safety system/i.test(message)) return 'content_refused'
  if (/用户额度不足|余额不足|insufficient (?:credits|balance|quota)/iu.test(message)) return 'insufficient_credits'
  return 'provider_failure'
}

/** Provider image task facts; failure text is classified without copying remote messages. */
export interface ImageGeneration {
  status: 'pending' | 'succeeded' | 'failed' | 'unknown'
  task_id: number | null
  result_id: number | null
  error_code: GenerationFailureCode | null
  max_reference_images: number | null
}

/**
 * Read an image task result independently of whether it has produced a usable image.
 * @param data - Generated-image endpoint data, with provider task status when available.
 * @returns Task identity and classified failure, or null for older URL-only responses.
 */
export function readImageGeneration(data: unknown): ImageGeneration | null {
  return readPayload('readImageGeneration', data, () => {
    const row = Array.isArray(data) ? object(data[0]) : object(data)
    const remoteStatus = nullableText(row.resultStatus)
    if (remoteStatus === null) return null
    const state = remoteStatus.trim().toLowerCase()
    const status = state === 'failed' || state === 'succeeded' ? state
      : ['submit', 'waiting', 'pending', 'running', 'processing'].includes(state) ? 'pending' : 'unknown'
    const message = nullableText(row.resultMsg) ?? ''
    return { status, task_id: row.taskId === undefined || row.taskId === null ? null : id(row.taskId),
      result_id: row.resultId === undefined || row.resultId === null ? null : id(row.resultId),
      error_code: status === 'failed' ? classifyGenerationFailure(message) : null,
      max_reference_images: status === 'failed' ? referenceCeiling(message) : null }
  })
}

/** One material row from the project's subject setting. */
export interface MaterialRow {
  material_id: number
  asset_id: number | null
  name: string | null
  url: string | null
  material_type: number | null
  is_used: boolean
  status: string | null
}

/**
 * Read one page of the project's assets.
 * @param data - Envelope `data` from `/aigc/asset/list`.
 * @returns The page total and its mapped asset rows.
 */
export function readAssetList(data: unknown): { total: number; rows: AssetRow[] } {
  return readPayload('readAssetList', data, () => {
    const rows = rowsOf(data)
    return { total: totalOf(data, rows.length), rows: rows.map(row => ({ asset_id: id(row.id ?? row.assetId),
      name: nullableText(row.assetName ?? row.name), asset_type: typeof row.assetType === 'number' ? row.assetType : null })) }
  })
}

/** One asset row as the asset list reports it, with the preview and status 剧变's own asset library shows. */
export interface AssetListEntry extends AssetRow {
  /** The asset's current media URL, for a preview. */
  preview_url: string | null
  /**
   * Status derived as 剧变's page derives it: `hsAssetStatus`, else `Processing` while a hosting ID exists, else `Failed`
   * when the row carries a failure reason.
   */
  status: string | null
  /** Whether {@link status} marks the version failed. The provider's failure text is never kept. */
  failed: boolean
  /** Whether the asset was uploaded locally rather than generated. */
  is_local: boolean
}

/**
 * Read one page of the project's assets with each row's preview and status.
 * @param data - Envelope `data` from `/aigc/asset/list`.
 * @returns The page total and its rows; identity fields match {@link readAssetList}.
 */
export function readAssetListEntries(data: unknown): { total: number; rows: AssetListEntry[] } {
  return readPayload('readAssetListEntries', data, () => {
    const rows = rowsOf(data)
    return { total: totalOf(data, rows.length), rows: rows.map((row) => {
      const status = nullableText(row.hsAssetStatus)
        ?? (row.hsAssetId ? 'Processing' : nullableText(row.failReason) !== null ? 'Failed' : null)
      return { asset_id: id(row.id ?? row.assetId), name: nullableText(row.assetName ?? row.name),
        asset_type: typeof row.assetType === 'number' ? row.assetType : null,
        preview_url: nullableText(row.assetUrl), status, failed: status?.toLowerCase() === 'failed', is_local: flag(row.isLocal) }
    }) }
  })
}

/**
 * Read one asset, keeping the flags an admission rule needs.
 * @param data - Envelope `data` from `/aigc/asset/{assetId}`.
 * @returns The asset's identity plus its local and Hosting status flags.
 */
export function readAssetPage(data: unknown): AssetDetail {
  return readPayload('readAssetPage', data, () => {
    const row = object(data)
    return { asset_id: id(row.id ?? row.assetId), name: nullableText(row.assetName ?? row.name),
      asset_type: typeof row.assetType === 'number' ? row.assetType : null,
      is_local: flag(row.isLocal), status: nullableText(row.hsAssetStatus) }
  })
}

/**
 * Read the project's subject-setting materials.
 * @param data - Envelope `data` from `/aigc/material/list`.
 * @returns The page total and its mapped material rows.
 */
export function readMaterialList(data: unknown): { total: number; rows: MaterialRow[] } {
  return readPayload('readMaterialList', data, () => {
    const rows = rowsOf(data)
    return { total: totalOf(data, rows.length), rows: rows.map(row => ({
      material_id: id(row.id ?? row.materialId),
      asset_id: row.assetId === undefined || row.assetId === null ? null : id(row.assetId),
      name: nullableText(row.assetName ?? row.materialName ?? row.name),
      url: nullableText(row.assetUrl ?? row.materialUrl ?? row.url),
      material_type: typeof row.materialType === 'number' ? row.materialType
        : typeof row.assetType === 'number' ? row.assetType : null,
      is_used: flag(row.isUsed), status: nullableText(row.hsAssetStatus) })) }
  })
}

/**
 * Read the generated image reference for one asset.
 *
 * The endpoint answers with the asset's generated images as a list, and each row
 * carries the material id as `id` and the file as `assetUrl`. Both the list and
 * the single-object form are accepted; other observed spellings (`url`,
 * `materialUrl`, `materialId`) still read, because the same endpoint answered
 * with them before. A list must contain exactly one row: provider order cannot
 * establish which of several generated images belongs to the requested task.
 * @param data - Envelope `data` from `/aigc/material/getGeneratedImageByAssetId`.
 * @returns The reference URL and its material id when the provider sent one.
 * @throws {JubianError} `CONTRACT_CHANGED` when a list is empty or ambiguous, or the row has no usable URL.
 */
export function readGeneratedImage(data: unknown): { url: string; material_id: number | null } {
  return readPayload('readGeneratedImage', data, () => {
    const row = Array.isArray(data)
      ? data.length === 1 ? object(data[0]) : invalid()
      : object(data)
    const url = row.assetUrl ?? row.url ?? row.materialUrl
    if (typeof url !== 'string' || !url.trim()) invalid()
    const materialId = row.id ?? row.materialId
    return { url, material_id: materialId === undefined || materialId === null ? null : id(materialId) }
  })
}
