/** Check registered character looks against the live cards the caller is continuing. */
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { assertImageReferenceConsistency, storyboardMaterials } from '@deepseek-ai/dsh-jubian-api'
import type { SubjectSelectionRequest } from '@deepseek-ai/dsh-jubian-api'

type Row = Record<string, unknown>

function costumeName(name: unknown): { role: string; look: string } | undefined {
  if (typeof name !== 'string') return undefined
  const match = /^(?:全剧\|)?角色\|([^·|]+)·(.+)$/u.exec(name.normalize('NFKC').replace(/\s+/gu, ''))
  return match ? { role: String(match[1]), look: String(match[2]) } : undefined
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
  const looks = new Map<number, { role: string; look: string }>()
  for (const row of rows) {
    const name = costumeName(row.assetName)
    if (name && Number(row.scriptId) === Number(card.scriptId) && Number(row.isUsed) === 1
      && String(row.hsAssetStatus).toLowerCase() === 'active') looks.set(Number(row.assetId), name)
  }
  const existing = storyboardMaterials(card).materials
  const anchor = previous ? storyboardMaterials(previous).materials : []
  const markers = [...prompt.matchAll(/@\[([^\]]+)\]\(([^()\s]+)\)/gu)]
  const pending: { role: string; asset_ids: number[] }[] = []
  for (const choice of selections) {
    const chosenId = choice.asset_id
    const chosen = looks.get(chosenId)
    if (!chosen) continue
    const versions = [...looks].filter(([, value]) => value.role === chosen.role)
    if (versions.length <= 1) continue
    const labels = markers.filter(m => m[2] === choice.material_key)
      .map(m => String(m[1]).normalize('NFKC').replace(/^图片\d*\s*/u, '').replace(/\s+/gu, '').replace(/^(?:全剧\|)?角色\|/u, ''))
    const specified = versions.filter(([, value]) => labels.includes(value.role + '·' + value.look))
    if (specified.length) {
      if (specified.every(([id]) => id === chosenId)) continue
      throw new JubianError('INVALID_ARGUMENT', `服装标记与所选父资产不一致：${chosen.role}。请核对这个镜头的资产 ID。`)
    }
    const idsIn = (materials: Row[]) => materials.filter(m => m.materialType === 'image')
      .map(m => Number(m.materialAssetId)).filter(id => looks.get(id)?.role === chosen.role)
    const savedSets = [idsIn(existing), idsIn(anchor)]
    for (const saved of savedSets) {
      if (saved.length && !saved.includes(chosenId)) {
        throw new JubianError('INVALID_ARGUMENT', `服装连续性待核：${chosen.role} 当前卡或同场参考卡已选 ${saved.join('、')}，本次通名选了 ${choice.asset_id}。沿用已确认 ID；如原文明确换装，写明本镜的具体造型后再绑定。`)
      }
    }
    if (!savedSets.some(ids => ids.includes(chosenId))) pending.push({ role: chosen.role, asset_ids: versions.map(([id]) => id) })
  }
  return pending.length ? { costume_review: { status: 'needs_review', candidates: pending } } : {}
}
