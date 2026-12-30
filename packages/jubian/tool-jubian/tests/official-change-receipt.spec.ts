/** Provider replies are synthetic replicas of the business fields, with unrelated private details as negative controls. */
import { describe, expect, it } from 'vitest'
import { prepareOfficialChange, summarizeOfficialChange } from '../src/official-change.ts'

const marker = 'untrusted_private_value'
const ignored = { hint: marker, token: marker, prompt: marker, resultUrl: 'https://example.invalid/' + marker }
const project = { projectId: 8, scriptName: '示例项目' }
const created = {
  createdCount: 2,
  storyboards: [{ storyboardId: 3, storyboardName: '一', sortOrder: 1 }, { storyboardId: '4', storyboardName: '二', sortOrder: 2 }],
}
const saved = { scriptId: 8, storyboardId: 3, success: true }
const model = { updatedCount: 2, storyboardIds: [3, '4'], standardId: 5, scriptId: 8 }
const material = { materialKey: 'image_1', materialType: 'image', materialUrl: ignored.resultUrl, fileName: marker }
const linked = { storyboardId: 3, addedCount: 1, materials: [material] }
const video = { taskId: 18, scriptId: 8, storyboardIds: [3, 4] }
const image = { taskId: '1223334444555556666677777888', assetId: 11, scriptId: 8 }
describe('minimal, positive, operation-specific receipts', () => {
  it.each<[string, object, object]>([
    ['create_workflow_project', project, { projectId: '8' }],
    ['create_storyboards', created, { storyboardIds: ['3', '4'] }],
    ['update_storyboard', saved, { scriptId: '8', storyboardId: '3' }],
    ['batch_update_storyboard_model', model, { scriptId: '8', standardId: '5', storyboardIds: ['3', '4'] }],
    ['add_storyboard_materials', linked, { storyboardId: '3', addedCount: 1 }],
    ['generate_video', video, { taskId: '18', scriptId: '8', storyboardIds: ['3', '4'] }],
    ['generate_video', { taskId: 18 }, { taskId: '18' }],
    ['generate_image', image, { taskId: image.taskId, assetId: '11', scriptId: '8' }],
    ['generate_image', { taskId: 32, storyboardId: 3 }, { taskId: '32', storyboardId: '3' }],
  ])('returns only the retained fields for %s %#', (name, raw, summary) => {
    const result = summarizeOfficialChange(name, { ...raw, ...ignored })
    expect(result).toEqual(summary)
    expect(JSON.stringify(result)).not.toContain(marker)
    expect(() => summarizeOfficialChange(name, { ...raw, code: 409 })).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
    expect(() => summarizeOfficialChange(name, { ...raw, success: false })).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
  })

  it.each<[string, unknown]>([
    ['create_workflow_project', { success: true }], ['create_workflow_project', { projectId: 0 }],
    ['create_workflow_project', { projectId: '01' }], ['create_workflow_project', { projectId: 1, scriptId: 2 }],
    ['create_workflow_project', { ...project, taskId: 1 }],
    ['create_storyboards', { ...created, createdCount: 1 }],
    ['create_storyboards', { ...created, storyboards: [{ storyboardId: 2 }, { storyboardId: '2' }] }],
    ['create_storyboards', { ...created, storyboards: [{ storyboardId: 2 }, { storyboardId: '3', error: marker }] }],
    ['update_storyboard', { scriptId: 8, storyboardId: 3 }], ['update_storyboard', { success: true }],
    ['batch_update_storyboard_model', { ...model, updatedCount: 0 }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: [3, 3] }],
    ['add_storyboard_materials', { ...linked, addedCount: 2 }],
    ['add_storyboard_materials', { ...linked, materials: [{ ...material, isError: true }] }],
    ['add_storyboard_materials', { ...linked, materials: [{ ...material, materialKey: '' }] }],
    ['generate_video', { taskId: 'sk-test' }], ['generate_video', { taskId: -1 }],
    ['generate_video', { taskId: Number.MAX_SAFE_INTEGER + 1 }], ['generate_video', { taskId: '9'.repeat(41) }],
    ['generate_video', { taskId: 1, taskStatus: 'failed' }], ['generate_video', { taskId: 1, data: { taskId: 2 } }],
    ['generate_video', { tasks: [{ taskId: 1 }] }], ['generate_video', { taskId: 1, storyboardIds: [] }],
    ['generate_video', { ...video, storyboardId: 1 }], ['generate_video', { ...video, taskIds: [18, 20] }],
    ['generate_video', { ...video, taskStatus: ['queued'] }], ['generate_video', { ...video, failedCount: 1 }],
    ['generate_image', { ...image, storyboardIds: [3] }],
    ['generate_image', { assetId: 1 }], ['generate_image', { ...image, storyboardId: 4 }],
    ['generate_image', { taskId: 6, assetId: 'https://example.invalid' }], ['generate_image', null],
    ['generate_image', { get taskId() { throw new Error(marker) } }],
  ])('keeps a missing, conflicting or ambiguous %s receipt unresolved %#', (name, raw) => {
    expect(() => summarizeOfficialChange(name, raw)).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
    expect(() => summarizeOfficialChange(name, raw)).not.toThrow(marker)
  })

  it('requires response IDs, cardinality, and order to match the exact dispatched proposal', () => {
    const proposals: [string, object, object, object][] = [
      ['create_workflow_project', { scriptName: '示例项目', scriptStyle: 0, episodeCount: 0, storyboardCountPerEpisode: 0 },
        project, { scriptName: '其他' }],
      ['create_storyboards', { scriptId: 8, episodeId: 9, storyboards: [{ storyboardName: '一' }, { storyboardName: '二' }] },
        created, { storyboards: [...created.storyboards].reverse() }],
      ['update_storyboard', { storyboardId: 3, scriptId: 8, sortOrder: 1 }, saved, { storyboardId: 4 }],
      ['batch_update_storyboard_model', { scriptId: 8, storyboardIds: [3, 4], standardId: 5, genType: 4,
        ratio: '9:16', resolution: '480p' }, model, { standardId: 6 }],
      ['add_storyboard_materials', { storyboardId: 3, scriptId: 8, materials: [{ assetMaterialId: 72 }] }, linked, { storyboardId: 7 }],
      ['generate_video', { scriptId: 8, storyboardIds: [3, 4] }, video, { storyboardIds: [4, 3] }],
      ['generate_image', { scriptId: 8, scene: 'workflow', assetName: '示例', assetType: 1, standardId: 6, ratio: '9:16',
        resolution: '2K', prompt: '测试' }, image, { assetId: undefined }],
    ]
    for (const [name, args, good, patch] of proposals) {
      const proposal = prepareOfficialChange(name, args)
      expect(summarizeOfficialChange(name, good, proposal)).toEqual(summarizeOfficialChange(name, good))
      expect(() => summarizeOfficialChange(name, { ...good, ...patch }, proposal)).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
      expect(() => summarizeOfficialChange(name, { ...good, scriptId: 99 }, proposal)).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
    }
  })

  it('rejects unknown methods even with a plausible receipt', () => {
    expect(() => summarizeOfficialChange('retry_task', video)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it('rejects an explicit material version outside the approved set', () => {
    const proposal = prepareOfficialChange('add_storyboard_materials', {
      scriptId: 8, storyboardId: 3, materials: [{ assetMaterialId: 72 }],
    })
    const wrong = { ...linked, materials: [{ ...material, assetMaterialId: 73 }] }
    expect(() => summarizeOfficialChange(proposal.name, wrong, proposal)).toThrow(expect.objectContaining({ code: 'JUBIAN_MCP_PROTOCOL' }))
  })
})
