import { JubianError } from '@deepseek-ai/dsh-jubian'

/** IDs from one registration of a subject image in a generation channel. */
export interface MaterialChannelIds {
  extAssetId: string
  extGroupId: string
}

function optionalId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new JubianError('CONTRACT_CHANGED', 'Invalid material channel ID')
  return value.trim() || undefined
}

/**
 * Read the stored values independently so an incomplete save can be repaired.
 * @param row - A saved image material.
 * @returns Each nonblank channel ID the row supplies.
 * @throws {JubianError} When a supplied ID is not a string.
 */
export function materialChannelValues(row: Record<string, unknown>): Partial<MaterialChannelIds> {
  const extAssetId = optionalId(row.extAssetId), extGroupId = optionalId(row.extGroupId)
  return { ...(extAssetId === undefined ? {} : { extAssetId }), ...(extGroupId === undefined ? {} : { extGroupId }) }
}

/**
 * Read one complete channel registration.
 * A row carrying only one ID is treated like a row with none, so an incomplete provider
 * record degrades to plain image identity (the 1.3.3 behavior) instead of blocking production.
 * @param row - A channel-capable image material or parent asset.
 * @returns The pair of channel IDs, or undefined when the row does not supply both.
 * @throws {JubianError} When a supplied ID is not text.
 */
export function readMaterialChannelIds(row: Record<string, unknown>): MaterialChannelIds | undefined {
  const { extAssetId, extGroupId } = materialChannelValues(row)
  return extAssetId === undefined || extGroupId === undefined ? undefined : { extAssetId, extGroupId }
}

/**
 * Read the channel registration from the validated current subject and parent asset.
 * Missing or partial IDs never block: the complete pair from the subject, else from the parent, is used,
 * and neither yields plain image identity. Only IDs that both records supply with different values stop.
 * @param subject - The selected active subject row.
 * @param parent - The corresponding official parent asset.
 * @returns A complete pair from one source, or undefined if neither supplies one.
 * @throws {JubianError} When either record is malformed or the two records supply conflicting IDs.
 */
export function resolveMaterialChannelIds(subject: Record<string, unknown>,
  parent: Record<string, unknown>): MaterialChannelIds | undefined {
  const subjectValues = materialChannelValues(subject), parentValues = materialChannelValues(parent)
  for (const field of ['extAssetId', 'extGroupId'] as const) {
    const fromSubject = subjectValues[field], fromParent = parentValues[field]
    if (fromSubject !== undefined && fromParent !== undefined && fromSubject !== fromParent) {
      throw new JubianError('CONTRACT_CHANGED', 'Conflicting material channel IDs on the selected subject and its parent')
    }
  }
  return readMaterialChannelIds(subject) ?? readMaterialChannelIds(parent)
}
