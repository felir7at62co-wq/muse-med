import { JubianError } from '@deepseek-ai/dsh-jubian'

/**
 * IDs from one registration of a subject image in a generation channel.
 *
 * 剧变 keeps one registration per channel under `channelChecks` and states at most these two IDs on a row. Its own web
 * page binds a card material with `extAssetId` alone, often empty, and never sends `extGroupId`; either ID may therefore
 * be absent, and a row stating one without the other is ordinary.
 */
export interface MaterialChannelIds {
  extAssetId: string
  extGroupId: string
}

const FIELDS = ['extAssetId', 'extGroupId'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function optionalId(value: unknown, field: keyof MaterialChannelIds): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') throw new JubianError('CONTRACT_CHANGED', `Invalid material channel ID: ${field} is not text`)
  return value.trim() || undefined
}

/**
 * Read the channel IDs a row states.
 * @param row - A saved image material, subject row or parent asset.
 * @returns Each nonblank channel ID the row supplies.
 * @throws {JubianError} When a supplied ID is neither text nor a number.
 */
export function materialChannelValues(row: Record<string, unknown>): Partial<MaterialChannelIds> {
  const extAssetId = optionalId(row.extAssetId, 'extAssetId'), extGroupId = optionalId(row.extGroupId, 'extGroupId')
  return { ...(extAssetId === undefined ? {} : { extAssetId }), ...(extGroupId === undefined ? {} : { extGroupId }) }
}

/**
 * Read the channel IDs a row states, or nothing when it states none.
 * @param row - A channel-capable image material or parent asset.
 * @returns The stated IDs, one or both, or undefined when both are absent.
 * @throws {JubianError} When a supplied ID is neither text nor a number.
 */
export function readMaterialChannelIds(row: Record<string, unknown>): Partial<MaterialChannelIds> | undefined {
  const values = materialChannelValues(row)
  return values.extAssetId === undefined && values.extGroupId === undefined ? undefined : values
}

/**
 * Describe a row's per-channel registrations as 剧变 reports them, for a refusal about its channel IDs.
 * @param row - A subject row or material that may carry `channelChecks`.
 * @returns `；通道：名字 状态、…`, or an empty string when the row lists none.
 */
export function channelCheckSummary(row: Record<string, unknown>): string {
  const checks = Array.isArray(row.channelChecks) ? row.channelChecks : []
  const parts = checks.flatMap((check: unknown) => {
    if (!isRecord(check)) return []
    const name = check.name, status = check.status
    if (typeof name !== 'string' || !name.trim()) return []
    return [`${name.trim()} ${typeof status === 'string' && status.trim() ? status.trim() : '未校验'}`]
  })
  return parts.length ? `；通道：${parts.join('、')}` : ''
}

/**
 * Read the channel IDs of the validated current subject and its parent asset.
 *
 * Either source may state either ID. The subject row is the registration and wins; the parent fills an ID the subject
 * leaves out. Both stating one ID with different values is the only refusal.
 * @param subject - The selected active subject row.
 * @param parent - The corresponding official parent asset.
 * @param label - How a refusal names the material, such as `素材 lead（资产 292685「陈山」）`.
 * @returns The combined IDs, or undefined if neither source states one.
 * @throws {JubianError} When a source is malformed, or both state one ID with different values.
 */
export function resolveMaterialChannelIds(subject: Record<string, unknown>,
  parent: Record<string, unknown>, label = '所选素材'): Partial<MaterialChannelIds> | undefined {
  const subjectValues = materialChannelValues(subject), parentValues = materialChannelValues(parent)
  const conflicts = FIELDS.filter(field => subjectValues[field] !== undefined && parentValues[field] !== undefined
    && subjectValues[field] !== parentValues[field])
  if (conflicts.length) {
    throw new JubianError('CONTRACT_CHANGED', `${label}的素材行和父资产给出的通道 ID 不一致（${conflicts.join('、')}）`
      + `${channelCheckSummary(subject)}；没有写入。请在剧变网页确认这条素材的通道校验，或换一个资产`)
  }
  return readMaterialChannelIds({ ...parentValues, ...subjectValues })
}
