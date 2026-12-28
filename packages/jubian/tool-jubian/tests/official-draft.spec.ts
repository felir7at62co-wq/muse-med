/** Verify offline Jubian parameter previews using only synthetic inputs. */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { describeOfficialDraft, officialDraftNames, previewOfficialDraft } from '../src/official-draft.ts'

const model = { standardId: 7, genType: 3, resolution: '720p', ratio: '9:16', duration: 5, genNum: 1 }
const project = { scriptName: '示例名称', scriptStyle: 0, episodeCount: 1, storyboardCountPerEpisode: 0 }
const prompt = '示例提示\n镜头移动'
const card = { storyboardName: '示例镜头', sortOrder: 0, modelConfig: { prompt } }
const episode = { scriptId: 3, episodeId: 5 }
const ids = [21, 22]
const materials = [{ assetMaterialId: 31 }, { assetMaterialId: 32 }]
const drafts = {
  create_workflow_project: { ...project, ...model, prompt },
  create_storyboards: { ...episode, storyboards: [card, { sortOrder: 1 }] },
  update_storyboard: { scriptId: 3, storyboardId: 21, ...card },
  batch_update_storyboard_model: { storyboardIds: ids, ...model },
  add_storyboard_materials: { storyboardId: 21, materials },
  generate_video: { storyboardIds: ids, scriptId: 3 },
} satisfies Record<typeof officialDraftNames[number], object>

describe('official draft descriptions and privacy', () => {
  it.each(officialDraftNames)('describes %s without authorizing, submitting or disclosing text', (name) => {
    const args = drafts[name]
    const definition = describeOfficialDraft(name)
    expect(definition).toMatchObject({ name, localOnly: true })
    expect(Object.keys(definition.fields).sort()).toEqual(Object.keys(args).sort())
    for (const [field, rule] of Object.entries(definition.fields)) {
      if (!rule.required) continue
      const partial = Object.fromEntries(Object.entries(args).filter(([key]) => key !== field))
      expect(() => previewOfficialDraft(name, partial)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    }
    const view = previewOfficialDraft(name, args)
    expect(view).toMatchObject({ name, localOnly: true, submitted: false, spendingAuthorized: false, remoteCompared: false })
    expect(view.requestDigest).toMatch(/^sha256:[0-9a-f]{64}$/u)
    expect(view.unverified.length).toBeGreaterThan(0)
    expect(JSON.stringify(view)).not.toMatch(/示例|镜头移动|taskId|idempotency|apiKey/u)
    expect(() => previewOfficialDraft(name, { ...args, approved: true })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it('keeps official required flags separate from local restrictions', () => {
    const descriptions = officialDraftNames.map(name => describeOfficialDraft(name))
    const fields = descriptions.flatMap(draft => Object.values(draft.fields))
    expect(fields).toHaveLength(30)
    expect(fields.filter(field => field.required)).toHaveLength(16)
    expect(describeOfficialDraft('generate_video').fields).toEqual({
      storyboardIds: { type: 'array', required: true }, scriptId: { type: 'integer', required: false },
    })
    expect(describeOfficialDraft('batch_update_storyboard_model').fields.genType).toStrictEqual({
      type: 'integer', required: true, values: [1, 2, 3, 4],
    })
    expect(describeOfficialDraft('create_storyboards').constraints.join(' ')).toContain('prompt')
    expect(describeOfficialDraft('add_storyboard_materials').constraints.join(' ')).toContain('assetMaterialId')
  })

  it.each(['upload_asset', 'share_project', 'get_balance', 'retry_task', '__proto__', 'constructor',
    'generate_video ', 'unknown-secret'])('rejects %s in both local operations', (name) => {
    expect(() => describeOfficialDraft(name)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => previewOfficialDraft(name, {})).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => describeOfficialDraft(name)).not.toThrow(/unknown-secret/u)
  })

  it('binds the operation, normalized fields, private prompt and exact list order without exposing them', () => {
    const draft = previewOfficialDraft('generate_video', { storyboardIds: ids, scriptId: 3 })
    const canonical = '{"args":{"scriptId":3,"storyboardIds":[21,22]},"name":"generate_video"}'
    expect(draft.requestDigest).toBe('sha256:' + createHash('sha256').update(canonical).digest('hex'))
    expect(previewOfficialDraft('generate_video', { scriptId: 3, storyboardIds: [22, 21] }).requestDigest)
      .not.toBe(draft.requestDigest)
    const first = previewOfficialDraft('create_workflow_project', { ...project, prompt })
    const second = previewOfficialDraft('create_workflow_project', { prompt, ...project, scriptName: '  示例名称  ' })
    expect(first).toEqual(second)
    expect(previewOfficialDraft('create_workflow_project', { ...project, prompt: prompt + '。' }).requestDigest)
      .not.toBe(first.requestDigest)
    expect(previewOfficialDraft('create_workflow_project', { ...project, scriptName: '另一名称', prompt }).requestDigest)
      .not.toBe(first.requestDigest)
  })
})

describe('official draft evidence', () => {
  it('rejects ambiguous arrays and accessors without inspecting a caller-controlled getter', () => {
    let accessed = false
    const unsafe = { get storyboardIds() { accessed = true; return [1] } }
    expect(() => previewOfficialDraft('generate_video', unsafe)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(accessed).toBe(false)
    const extra = Object.assign([1], { token: 'private' })
    expect(() => previewOfficialDraft('generate_video', { storyboardIds: extra })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => previewOfficialDraft('generate_video', { storyboardIds: new Array(1) })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it('keeps missing defaults, unknown ownership and absent generation settings visible', () => {
    expect(previewOfficialDraft('create_workflow_project', { ...project, episodeCount: 0 }).summary)
      .toMatchObject({ episodeCount: 0, prebuiltCards: 0, standardId: null, resolution: null, genNum: null, hasPrompt: false })
    expect(previewOfficialDraft('create_workflow_project', drafts.create_workflow_project).summary)
      .toMatchObject({ ...model, hasPrompt: true })
    expect(previewOfficialDraft('create_storyboards', drafts.create_storyboards).summary)
      .toEqual({ ...episode, cardCount: 2, cardsWithPrompt: 1, explicitOrder: [0, 1] })
    expect(previewOfficialDraft('update_storyboard', { storyboardId: 9, sortOrder: 0 }).summary)
      .toEqual({ scriptId: null, storyboardId: 9, sortOrder: 0, edits: ['sortOrder'] })
    expect(previewOfficialDraft('batch_update_storyboard_model', {
      storyboardIds: ids, standardId: 7, genType: 2, ratio: '16:9', resolution: '1080p',
    }).summary).toMatchObject({ duration: null, genNum: null })
    expect(previewOfficialDraft('add_storyboard_materials', drafts.add_storyboard_materials).summary)
      .toEqual({ storyboardId: 21, assetMaterialIds: [31, 32] })
    expect(previewOfficialDraft('generate_video', { storyboardIds: ids }).summary)
      .toEqual({ scriptId: null, storyboardIds: ids, cardCount: 2 })
  })

  it('accepts 50 distinct cards and rejects extra or repeated entries', () => {
    const storyboards = Array.from({ length: 50 }, (_, index) => ({ storyboardName: '镜头' + String(index) }))
    expect(previewOfficialDraft('create_storyboards', { ...episode, storyboards }).summary)
      .toMatchObject({ cardCount: 50, explicitOrder: Array.from({ length: 50 }, () => null) })
    storyboards.push({ storyboardName: '另一个镜头' })
    expect(() => previewOfficialDraft('create_storyboards', { ...episode, storyboards })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each<[string, unknown]>([
    ['generate_video', null], ['generate_video', false], ['generate_video', { storyboardIds: [] }],
    ['generate_video', { storyboardIds: ['12'] }], ['generate_video', { storyboardIds: [1, 1] }],
    ['generate_video', { storyboardIds: [Number.MAX_SAFE_INTEGER + 1] }], ['generate_video', { storyboardIds: ids, modelId: 2 }],
    ['generate_video', { storyboardIds: [1.5] }], ['generate_video', { storyboardIds: ids, scriptId: 0 }],
    ['generate_video', { storyboardIds: ids, scriptId: undefined }],
    ['generate_video', JSON.parse('{"__proto__":{},"storyboardIds":[9]}')],
    ['create_workflow_project', { ...project, scriptStyle: 7 }], ['create_workflow_project', { ...project, scriptName: '  ' }],
    ['create_workflow_project', { ...project, episodeCount: -1 }], ['create_workflow_project', { ...project, genNum: 0 }],
    ['create_workflow_project', { ...project, episodeCount: 0, storyboardCountPerEpisode: 1 }],
    ['create_workflow_project', { ...project, episodeCount: Number.MAX_SAFE_INTEGER, storyboardCountPerEpisode: 2 }],
    ['create_storyboards', { ...episode, storyboards: [{}] }], ['create_storyboards', { ...episode, storyboards: [] }],
    ['create_storyboards', { ...episode, storyboards: [card, { sortOrder: 0 }] }],
    ['create_storyboards', { ...episode, storyboards: [card, { storyboardName: ' 示例镜头 ' }] }],
    ['create_storyboards', { ...episode, storyboards: [{ modelConfig: { prompt } }, { modelConfig: { prompt } }] }],
    ['create_storyboards', { ...episode, storyboards: [{ ...card, materials }] }],
    ['update_storyboard', { storyboardId: 2 }], ['update_storyboard', { storyboardId: 2, modelConfig: { modelId: 'guess' } }],
    ['update_storyboard', { storyboardId: 2, modelConfig: { prompt, materialUrl: 'https://example.invalid' } }],
    ['update_storyboard', { storyboardId: 2, modelConfig: { prompt: 'a'.repeat(4097) } }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: ids, genType: 5 }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: ids, ratio: '5:4' }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: ids, resolution: 'unlisted' }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: ids, duration: 0 }],
    ['batch_update_storyboard_model', { ...model, storyboardIds: [21, 21] }],
    ['add_storyboard_materials', { storyboardId: 4, materials: [materials[0], materials[0]] }],
    ['add_storyboard_materials', { storyboardId: 4, materials: [{ assetId: 2 }] }],
    ['add_storyboard_materials', { storyboardId: 4, materials: [{ assetMaterialId: 1, fileName: 'x.png', base64: 'AAAA' }] }],
    ['add_storyboard_materials', { storyboardId: 4, materials: [{ materialUrl: 'https://example.invalid' }] }],
  ])('rejects an unsupported, ambiguous or out-of-range %s draft', (name, args) => {
    expect(() => previewOfficialDraft(name, args)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each(['https://example.invalid/video', 'base64,AAAA', 'data:text/plain,private', 'Bearer fake', 'apiKey=example',
    'sk-example', '\u0000', '\u200b', ' '.repeat(4)])('rejects embedded payloads without echoing the input', (value) => {
    const run = () => previewOfficialDraft('update_storyboard', { storyboardId: 1, modelConfig: { prompt: value } })
    expect(run).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(run).not.toThrow(value)
  })
})
