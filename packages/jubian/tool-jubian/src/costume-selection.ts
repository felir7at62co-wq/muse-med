/** Check registered character looks against the live cards the caller is continuing. */
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { assertImageReferenceConsistency, storyboardMaterials, wireText } from '@deepseek-ai/dsh-jubian-api'
import type { SubjectSelectionRequest } from '@deepseek-ai/dsh-jubian-api'

type Row = Record<string, unknown>

const rolePrefix = /^(?:全剧\|)?角色\|/u
const compact = (name: string) => name.normalize('NFKC').replace(/\s+/gu, '')

/**
 * Compare explicit image markers with current picker identities before selection or preparation.
 * Hyphenated names can match in full but do not establish a role for continuity.
 * @param scriptId - Project of the live card.
 * @param rows - Complete subject picker for the project.
 * @param prompt - Saved card prompt, including repeated markers.
 * @param selections - Proposed or persisted image bindings by marker key.
 * @returns Confirmed explicit keys and roles from qualified character names.
 * @throws {JubianError} If a registered look on a key contradicts the bound parent.
 */
export function checkCostumeMarkers(scriptId: number, rows: Row[], prompt: string,
  selections: SubjectSelectionRequest[]): { roles: Map<number, string>; explicit: Set<string> } {
  const roles = new Map<number, string>()
  const parents = new Map<string, Set<number>>()
  for (const row of rows) {
    if (wireText(row.scriptId)?.trim() !== String(scriptId) || wireText(row.isUsed)?.trim() !== '1'
      || wireText(row.hsAssetStatus)?.trim().toLowerCase() !== 'active'
      || (row.assetType !== undefined && wireText(row.assetType)?.trim() !== '1')
      || typeof row.assetName !== 'string') continue
    const rawId = wireText(row.assetId)?.trim()
    const id = Number(rawId)
    if (!rawId || !/^\d+$/u.test(rawId) || !Number.isSafeInteger(id) || id < 1) continue
    const name = compact(row.assetName)
    const label = name.replace(rolePrefix, '')
    const role = /^(?:全剧\|)?角色\|([^·|]+)·.+$/u.exec(name)
    if (role) roles.set(id, String(role[1]))
    else if (!/^[^|]+[-·][^|]+$/u.test(label)) continue
    const ids = parents.get(label) ?? new Set<number>()
    ids.add(id)
    parents.set(label, ids)
  }
  const explicit = new Set<string>()
  const bindings = new Map(selections.map(choice => [choice.material_key.trim(), choice.asset_id]))
  for (const match of prompt.matchAll(/@\[([^\]]+)\]\(([^()\s]+)\)/gu)) {
    const key = String(match[2])
    const chosen = bindings.get(key)
    if (chosen === undefined) continue
    const label = compact(String(match[1])).replace(/^图片\d*/u, '').replace(rolePrefix, '')
    const ids = parents.get(label)
    if (!ids) continue
    if (ids.size !== 1 || !ids.has(chosen)) {
      throw new JubianError('INVALID_ARGUMENT', '服装标记与所选父资产不一致。请核对本镜的完整造型名与父资产 ID，再用 select_assets 重新绑定。')
    }
    explicit.add(key)
  }
  return { roles, explicit }
}

/**
 * Compare a selection with existing local-card choices and an explicitly linked same-project scene.
 * Candidate names identify possible versions. Only a saved card or a specific prompt identifies a choice.
 * @param card - Live target storyboard.
 * @param selections - Ordered caller-specified image parents.
 * @param rows - Current project's subject picker.
 * @param prompt - Current saved prompt, with the original marker labels.
 * @param previous - Live storyboard from the same ongoing scene, if specified.
 * @returns Warnings for unresolved generic references; other shots can proceed.
 */
export function reviewCostumeSelection(card: Row, selections: SubjectSelectionRequest[], rows: Row[],
  prompt: string, previous?: Row): { costume_review?: { status: 'needs_review'; candidates: { role: string; asset_ids: number[] }[] } } {
  if (previous) {
    if (Number(previous.scriptId) !== Number(card.scriptId) || Number(previous.id) === Number(card.id)) {
      throw new JubianError('INVALID_ARGUMENT', '服装连续性参考必须是同一项目的另一张已核对分镜。')
    }
    assertImageReferenceConsistency(previous)
  }
  const { roles, explicit } = checkCostumeMarkers(Number(card.scriptId), rows, prompt, selections)
  const existing = storyboardMaterials(card).materials
  const anchor = previous ? storyboardMaterials(previous).materials : []
  const pending: { role: string; asset_ids: number[] }[] = []
  for (const choice of selections) {
    const chosenId = choice.asset_id
    const role = roles.get(chosenId)
    if (!role || explicit.has(choice.material_key.trim())) continue
    const versions = [...roles].filter(([, name]) => name === role)
    if (versions.length <= 1) continue
    const idsIn = (materials: Row[]) => materials.filter(m => m.materialType === 'image')
      .map(m => Number(m.materialAssetId)).filter(id => roles.get(id) === role)
    const savedSets = [idsIn(existing), idsIn(anchor)]
    for (const saved of savedSets) {
      if (saved.length && !saved.includes(chosenId)) {
        throw new JubianError('INVALID_ARGUMENT', `服装连续性待核：${role} 当前卡或同场参考卡已选 ${saved.join('、')}，本次通名选了 ${choice.asset_id}。沿用已确认 ID；如原文明确换装，写明本镜的具体造型后再绑定。`)
      }
    }
    if (!savedSets.some(ids => ids.includes(chosenId))) pending.push({ role, asset_ids: versions.map(([id]) => id) })
  }
  return pending.length ? { costume_review: { status: 'needs_review', candidates: pending } } : {}
}
