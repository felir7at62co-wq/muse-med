/** Offline proposals use only synthetic names, IDs and URLs. No provider or project files are consulted. */
import { describe, expect, it } from 'vitest'
import { describeOfficialChange, officialChangeNames, prepareOfficialChange } from '../src/official-change.ts'
import { officialDraftNames, previewOfficialDraft } from '../src/official-draft.ts'

const project = { scriptName: '  仅供核对  ', scriptStyle: 0, episodeCount: 1, storyboardCountPerEpisode: 0 }
const card = { storyboardName: '起', sortOrder: 1, modelConfig: { prompt: '保留换行\n  细节  ' } }
const shot = { scriptId: 3, storyboardId: 5 }
const settings = { standardId: 90, genType: 3, resolution: '480p', ratio: '9:16', duration: 12, genNum: 1 }
const image = { scriptId: 3, scene: 'workflow', assetName: '人像', assetType: 1,
  standardId: 21, prompt: '纯文本', ratio: '9:16', resolution: '2K' }
const input = {
  create_workflow_project: project,
  create_storyboards: { scriptId: 3, episodeId: 9, storyboards: [card] },
  update_storyboard: { ...shot, ...card },
  batch_update_storyboard_model: { scriptId: 3, storyboardIds: [12, 5], ...settings },
  add_storyboard_materials: { ...shot, materials: [{ assetMaterialId: 123 }] },
  generate_video: { scriptId: 3, storyboardIds: [12, 5] },
  generate_image: image,
} satisfies Record<typeof officialChangeNames[number], object>

describe('official changes are a distinct, locally validated allowlist', () => {
  it('keeps the six previews offline and never promotes one to an approved request', () => {
    expect(officialChangeNames).toEqual([...officialDraftNames, 'generate_image'])
    const draft = previewOfficialDraft('generate_video', { storyboardIds: [1] })
    expect(draft).toMatchObject({ localOnly: true, submitted: false, spendingAuthorized: false, remoteCompared: false })
    expect(() => prepareOfficialChange('generate_video', { storyboardIds: [1] })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => prepareOfficialChange('generate_video', draft)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => previewOfficialDraft('generate_image', image)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each(officialChangeNames)('describes and validates %s without trusting authority fields', (name) => {
    const change = prepareOfficialChange(name, input[name])
    const description = describeOfficialChange(name)
    expect(change).toMatchObject({ name, paid: ['generate_video', 'generate_image'].includes(name) })
    expect(description).toMatchObject({ name, paid: change.paid, label: change.label })
    expect(description.constraints.join(' ')).toContain('确认')
    expect(JSON.stringify(description)).not.toMatch(/仅本地预览|imageUrls|私密内容/u)
    for (const [field, spec] of Object.entries(description.fields)) {
      if (!spec.required) continue
      const partial = Object.fromEntries(Object.entries(input[name]).filter(([key]) => key !== field))
      expect(() => prepareOfficialChange(name, partial)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    }
    expect(() => prepareOfficialChange(name, { ...input[name], approved: true })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => prepareOfficialChange(name, { ...input[name], token: 'secret-input' })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it('copies nested arrays and trims titles while preserving the exact text and order', () => {
    const source = structuredClone(input.create_storyboards)
    const change = prepareOfficialChange('create_storyboards', source)
    source.storyboards[0]!.modelConfig.prompt = '另一版'
    expect(change.args).toEqual(input.create_storyboards)
    expect(prepareOfficialChange('create_workflow_project', project).args.scriptName).toBe('仅供核对')
    expect(prepareOfficialChange('generate_video', input.generate_video).args.storyboardIds).toEqual([12, 5])
  })

  it.each(['retry_task', 'share_project', 'upload_asset', 'delete_storyboard_materials', 'delete_asset',
    'create_canvas_project', 'generate_audio', 'constructor', '__proto__', 'generate_image '])('rejects %s', (name) => {
    expect(() => describeOfficialChange(name)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => prepareOfficialChange(name, {})).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each<[string, unknown]>([
    ['create_workflow_project', { ...project, episodeCount: -1 }],
    ['create_workflow_project', { ...project, prompt: '@[图片1]' }],
    ['create_storyboards', { ...input.create_storyboards, storyboards: [JSON.stringify(card)] }],
    ['create_storyboards', { ...input.create_storyboards, storyboards: [{ modelConfig: { prompt: '@[图片1]' } }] }],
    ['create_storyboards', { ...input.create_storyboards, storyboards: [{ ...card, materials: [] }] }],
    ['create_storyboards', { ...input.create_storyboards, storyboards: [{ ...card, modelConfig: { ...settings, prompt: '文本' } }] }],
    ['create_storyboards', { ...input.create_storyboards, storyboards: [card, card] }],
    ['update_storyboard', { ...shot, modelConfig: { prompt: '提示词', backupModelIds: [1] } }],
    ['update_storyboard', { ...shot, modelConfig: JSON.stringify(card.modelConfig) }],
    ['update_storyboard', { storyboardId: 2, sortOrder: 1 }],
    ['batch_update_storyboard_model', { ...settings, storyboardIds: [5] }],
    ['batch_update_storyboard_model', { ...input.batch_update_storyboard_model, storyboardIds: [5, 5] }],
    ['add_storyboard_materials', { ...shot, materials: ['{"assetMaterialId":23}'] }],
    ['add_storyboard_materials', { ...shot, materials: [{ assetId: 1 }] }],
    ['add_storyboard_materials', { ...shot, materials: [{ materialUrl: 'https://example.invalid/preview.png' }] }],
    ['add_storyboard_materials', { ...shot, materials: [{ fileName: 'x.png', base64: 'AAAA' }] }],
    ['generate_video', { scriptId: 3, storyboardIds: ['5'] }],
    ['generate_video', { scriptId: 3, storyboardIds: [1, 1] }],
    ['generate_video', { scriptId: 3, storyboardIds: [1], modelConfig: settings }],
    ['generate_video', { scriptId: 3, storyboardIds: [Number.MAX_SAFE_INTEGER + 1] }],
    ['generate_image', { ...image, scene: 'canvas' }],
    ['generate_image', { ...image, scene: 'storyboard', storyboardId: 1 }],
    ['generate_image', { ...image, episodeId: 1 }],
    ['generate_image', { ...image, assetType: 4 }],
    ['generate_image', { ...image, quality: 'premium' }],
    ['generate_image', { ...image, genNum: 16 }],
    ['generate_image', { ...image, genNum: 0 }],
    ['generate_image', { ...image, style: 7 }],
    ['generate_image', { ...image, imageUrls: ['https://jubian-aigc.tos-cn-beijing.volces.com/asset.png'] }],
    ['generate_image', { ...image, referenceAssetMaterialIds: [] }],
    ['generate_image', { ...image, referenceAssetMaterialIds: [1, 1] }],
    ['generate_image', { ...image, referenceAssetMaterialIds: ['1'] }],
    ['generate_image', { ...image, referenceAssetMaterialIds: Array.from({ length: 13 }, (_, i) => i + 1) }],
    ['generate_image', { ...image, referenceAssetMaterialIds: [1], imageUrls: ['https://example.invalid/a'] }],
    ['generate_image', { ...image, assetName: undefined }],
    ['generate_image', { ...image, prompt: 'a'.repeat(4097) }],
    ['generate_image', { ...image, prompt: '密钥：私密内容' }],
    ['generate_image', { ...image, prompt: 'file:///local/私密内容' }],
    ['generate_image', { ...image, prompt: '／／example.invalid/私密内容' }],
    ['generate_image', { ...image, prompt: 'data:image/png;base64,AAAA' }],
    ['generate_image', { ...image, prompt: 'token=私密内容' }],
    ['generate_image', { ...image, prompt: '/Users/test/私密内容' }],
    ['generate_image', { ...image, prompt: 'https%3A%2F%2Fexample.invalid' }],
  ])('rejects unsupported local %s fields %#', (name, args) => {
    expect(() => prepareOfficialChange(name, args)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => prepareOfficialChange(name, args)).not.toThrow(/私密内容/u)
  })

  it('keeps workflow and storyboard image fields separate, including exact resolution case', () => {
    const withRef = { ...image, referenceAssetMaterialIds: [12, 6], quality: 'high', style: 0, genNum: 15, resolution: '1.5K' }
    expect(prepareOfficialChange('generate_image', withRef).args).toEqual(withRef)
    const { assetName: _name, assetType: _type, ...common } = image
    expect(() => prepareOfficialChange('generate_image', common)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    const board = { ...common, scene: 'storyboard', episodeId: 8, storyboardId: 2 }
    expect(prepareOfficialChange('generate_image', board).args).toEqual(board)
    const { scriptId: _project, ...missing } = board
    expect(() => prepareOfficialChange('generate_image', missing)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })
})
