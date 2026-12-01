import { JubianError } from '@deepseek-ai/dsh-jubian'

/** IDs from one registration of a subject image in a generation channel. */
export interface MaterialChannelIds {
  extAssetId: string
  extGroupId: string
}

function optionalId(value: unknown, field: keyof MaterialChannelIds): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new JubianError('CONTRACT_CHANGED', `Invalid material channel ID: ${field} is not text`)
  return value.trim() || undefined
}

/**
 * Read the stored values independently so an incomplete save can be repaired.
 * @param row - A saved image material.
 * @returns Each nonblank channel ID the row supplies.
 * @throws {JubianError} When a supplied ID is not a string.
 */
export function materialChannelValues(row: Record<string, unknown>): Partial<MaterialChannelIds> {
  const extAssetId = optionalId(row.extAssetId, 'extAssetId'), extGroupId = optionalId(row.extGroupId, 'extGroupId')
  return { ...(extAssetId === undefined ? {} : { extAssetId }), ...(extGroupId === undefined ? {} : { extGroupId }) }
}

/**
 * Read one complete channel registration.
 * @param row - A channel-capable image material or parent asset.
 * @returns The pair of channel IDs, or undefined when both IDs are absent.
 * @throws {JubianError} When a row supplies only one ID or a nontext ID.
 */
export function readMaterialChannelIds(row: Record<string, unknown>): MaterialChannelIds | undefined {
  const { extAssetId, extGroupId } = materialChannelValues(row)
  if (extAssetId === undefined && extGroupId === undefined) return undefined
  if (extAssetId === undefined || extGroupId === undefined) {
    throw new JubianError('CONTRACT_CHANGED', extAssetId === undefined
      ? 'Incomplete material channel IDs: extGroupId is set without extAssetId'
      : 'Incomplete material channel IDs: extAssetId is set without extGroupId')
  }
  return { extAssetId, extGroupId }
}

/**
 * Read the channel registration from the validated current subject and parent asset.
 *
 * The subject row is the registration: when it carries a complete pair, the
 * parent asset only has to agree on the IDs it states. The provider's asset
 * endpoint returns `extGroupId` without `extAssetId`, so a parent carrying only
 * the group ID is not malformed. Without a subject pair, the parent must supply
 * a complete pair or none.
 * @param subject - The selected active subject row.
 * @param parent - The corresponding official parent asset.
 * @returns The subject's complete pair, else the parent's, or undefined if neither supplies one.
 * @throws {JubianError} When a source is malformed, or the parent states an ID that differs from the subject's pair.
 */
export function resolveMaterialChannelIds(subject: Record<string, unknown>,
  parent: Record<string, unknown>): MaterialChannelIds | undefined {
  const subjectIds = readMaterialChannelIds(subject)
  if (subjectIds === undefined) return readMaterialChannelIds(parent)
  const parentValues = materialChannelValues(parent)
  const conflicts = (['extAssetId', 'extGroupId'] as const)
    .filter(field => parentValues[field] !== undefined && parentValues[field] !== subjectIds[field])
  if (conflicts.length) {
    throw new JubianError('CONTRACT_CHANGED', `Conflicting material channel IDs on the selected subject and its parent: ${conflicts.join(', ')}`)
  }
  return subjectIds
}
