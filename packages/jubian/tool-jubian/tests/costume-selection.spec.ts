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
  const alternate = ['角色甲-居家西装-深色', '角色甲-居家西装-浅色'].map((assetName, index) => ({
    assetName, assetId: 101 + index, scriptId: 7331, assetType: 1, hsAssetStatus: 'Active', isUsed: '1',
  }))
  const saved = { ...card, storyboardMaterialList: materials([101]) }
  const change = '@[图片２ 角色甲-居家西装-浅色](0)'

  it('checks every label on the selected key against the exact registered look, not a shared costume word', () => {
    const select = (id: number, prompt: string) => reviewCostumeSelection(saved, choices([id]), alternate, prompt)
    expect(() => select(101, change)).toThrow('服装标记')
    expect(() => reviewCostumeSelection(saved, [{ material_key: ' 0 ', asset_id: 101 }], alternate, change))
      .toThrow('服装标记')
    expect(() => select(101, '@[角色甲](0) ' + change)).toThrow('服装标记')
    expect(() => select(102, '@[角色甲-居家西装-深色](0) ' + change)).toThrow('服装标记')
    expect(select(102, change + change)).toEqual({})
    expect(select(101, '@[角色甲](0) 说：“你换上角色甲-居家西装-浅色。”')).toEqual({})
    expect(select(101, '@[角色甲-居家西装](0) ' + change.replace('(0)', '(other)'))).toEqual({})
  })

  it('does not let a different role or an unclassified selection bypass an explicit marker', () => {
    for (const id of [380976, 101]) {
      expect(() => reviewCostumeSelection(card, choices([id]), [rows[0]!], '@[角色甲·宴会版](0)')).toThrow('服装标记')
    }
    expect(() => reviewCostumeSelection(saved, choices([101]), alternate.map(row => ({ ...row, assetType: undefined })),
      change)).toThrow('服装标记')
    expect(() => reviewCostumeSelection(saved, choices([102]), [...alternate, { ...alternate[1], assetId: 103 }],
      change)).toThrow('服装标记')
  })

  it('does not infer an available alternative from another project, non-character, inactive or malformed rows', () => {
    const other = alternate[1]!
    const ignored = [
      { ...other, scriptId: 11 }, { ...other, assetType: 2 }, { ...other, assetType: 3 },
      { ...other, isUsed: '0' }, { ...other, hsAssetStatus: 'Pending' },
      { ...other, assetId: 0 }, { ...other, assetId: false }, { ...other, assetId: '1e2' },
      { ...other, assetId: Number.MAX_SAFE_INTEGER + 1 }, { ...other, assetName: '全剧｜道具｜角色甲-居家西装-浅色' },
    ]
    expect(reviewCostumeSelection(saved, choices([101]), [alternate[0]!, ...ignored], change)).toEqual({})
  })

  it('carries both previously bound parents across an episode boundary without depending on material keys or order', () => {
    const checked = reviewCostumeSelection(card, choices([380974, 380976]), rows, generic, previous)
    expect(checked).toEqual({})
    expect(() => reviewCostumeSelection(card, choices([379719, 379780]), rows, generic, previous)).toThrow('380974')
    expect(() => reviewCostumeSelection(card, choices([380974, 379780]), rows, generic, previous)).toThrow('380976')
  })
  it('identifies both unconfirmed choices in the original request without a continuity parameter', () => {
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
