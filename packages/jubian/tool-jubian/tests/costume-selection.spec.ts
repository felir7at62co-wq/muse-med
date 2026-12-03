import { describe, expect, it } from 'vitest'
import { reviewCostumeSelection } from '../src/costume-selection.ts'

// Minimal wire projections of adjacent cards in the reported phone-call scene; character names are anonymized.
const card = { id: 3164924, scriptId: 7331, storyboardMaterialList: [], modelConfig: {} }
const rows = [[380974, '角色甲·宴会版'], [379719, '角色甲· 渔市版'], [380976, '角色乙·何家版'], [379780, '角色乙· 沈家版']]
  .map(([id, name]) => ({ assetId: id, assetName: '全剧｜角色｜' + String(name), scriptId: 7331, hsAssetStatus: 'Active', isUsed: 1 }))
const materials = (ids: number[]) => ids.map(id => ({ materialAssetId: id, materialType: 'image' }))
const previous = { ...card, id: 3164923, storyboardMaterialList: materials([380976, 380974]) }
const choices = (ids: number[]) => ids.map((id, index) => ({ asset_id: id, material_key: String(index) }))
const generic = '@[图片 角色甲](0) 和 @[角色乙](1)'

describe('storyboard costume choices', () => {
  it('carries both previously bound parents across an episode boundary without depending on material keys or order', () => {
    const checked = reviewCostumeSelection(card, choices([380974, 380976]), rows, generic, previous)
    expect(checked).toEqual({})
    expect(() => reviewCostumeSelection(card, choices([379719, 379780]), rows, generic, previous)).toThrow('380974')
    expect(() => reviewCostumeSelection(card, choices([380974, 379780]), rows, generic, previous)).toThrow('380976')
  })
  it('leaves a standalone generic selection payable only according to the existing workflow and reports missing wardrobe evidence', () => {
    expect(reviewCostumeSelection(card, choices([379719, 379780]), rows, generic)).toEqual({
      costume_review: { status: 'needs_review', candidates: [
        { role: '角色甲', asset_ids: [380974, 379719] }, { role: '角色乙', asset_ids: [380976, 379780] },
      ] },
    })
    expect(reviewCostumeSelection(card, choices([379719]), rows, '@[全剧｜角色｜角色甲·渔市版](0)', previous)).toEqual({})
    expect(() => reviewCostumeSelection(card, choices([380974]), rows, '@[角色甲·渔市版](0)')).toThrow('标记')
  })
  it('keeps a manually selected look when the caller proposes a different look under a generic marker', () => {
    expect(() => reviewCostumeSelection({ ...card, storyboardMaterialList: materials([380974]) }, choices([379719]),
      rows, generic)).toThrow('380974')
  })
  it('rejects invalid anchors and excludes props, inactive rows, unrelated projects and incomplete entries', () => {
    for (const invalid of [card, { ...previous, scriptId: 1 }]) {
      expect(() => reviewCostumeSelection(card, [], rows, generic, invalid)).toThrow('同一项目')
    }
    const alternatives = [rows[0]!, { ...rows[1]!, isUsed: 0 }, { ...rows[1]!, hsAssetStatus: 'Pending' },
      { ...rows[1]!, scriptId: 1 }, { ...rows[1]!, assetName: null }, { ...rows[1]!, assetName: '全剧｜道具｜角色甲·雨伞' }]
    expect(reviewCostumeSelection(card, choices([380974, 99]), alternatives, generic)).toEqual({})
    expect(reviewCostumeSelection(card, choices([379719]), rows, generic,
      { ...previous, storyboardMaterialList: [{ materialAssetId: 380974, materialType: 'audio' }] }).costume_review).toBeDefined()
  })
})
