/** Synthetic official reads. No API server, saved credentials or production content. */
import { describe, expect, it } from 'vitest'
import { describeOfficialRead, officialReadNames, prepareOfficialRead, summarizeOfficialRead } from '../src/official-read.ts'

const page = { pageNum: 1, pageSize: 50 }
const project = { projectId: 44, scriptName: '试片', beginTime: '2024-02-29', endTime: '2024-03-01', ...page }
const org = { companyId: 60, mainDeptId: 62, secondDeptId: 64 }
const modelId = 'example-video-2.5'
const ratio = '9:16'
const resolution = '480p'
const taskId = 88
const scriptId = 44
const episodeId = 55
const storyboardId = 66
const approved = {
  get_balance: {},
  get_quota_user_available: { userId: 4 },
  list_quota_consumption: { dimension: 'user', userId: 4, ...org, ...page },
  list_workflow_projects: project,
  list_canvas_projects: project,
  get_script_detail: { scriptId },
  list_project_shares: { scriptId, shareTargetType: 1 },
  list_episodes: { scriptId, episode: '1', ...page },
  list_assets: { scriptId, source: 'script', assetType: 4, assetName: '素材甲', ...page },
  list_materials: { scriptId, assetId: 101, assetType: 3, isUsed: 0, ...page },
  list_storyboards: { scriptId, episodeId, storyboardName: '开场' },
  list_storyboard_materials: { storyboardId },
  list_charge_standards: { modelId, modelName: 'Example', modelType: 60 },
  list_video_standards: { standardId: 7, modelId, ratio, resolution, ...page },
  query_task: { taskId, taskName: '任务甲', taskStatus: 'no_all_failed', taskType: 50,
    scriptId, episodeId, creatorUserId: 4, ...org, ...page },
  query_task_sub_results: { taskId, taskStatus: 'failed' },
  list_storyboard_generated_videos: { storyboardId, scriptId },
} satisfies Record<typeof officialReadNames[number], object>

describe('official read permissions', () => {
  it.each(officialReadNames)('accepts the declared filters and rejects extra arguments for %s', (name) => {
    const args = approved[name]
    const operation = prepareOfficialRead(name, args)
    expect(operation).toStrictEqual({ name, args })
    expect(operation.args).not.toBe(args)
    expect(() => prepareOfficialRead(name, { ...args, upload: true })).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it.each(['generate_video', 'retry_task', 'share_project', 'upload_file_to_tos', 'delete_episode', 'query_task ',
    '__proto__', 'constructor', 'new_remote_read'])('rejects %s before dispatch and on readback', (name) => {
    expect(() => describeOfficialRead(name)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => prepareOfficialRead(name, {})).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
    expect(() => summarizeOfficialRead(name, {})).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })

  it('accepts single-card and library lookups, and uses only supported dimension filters', () => {
    expect(prepareOfficialRead('list_storyboards', { scriptId, storyboardId }).args).toEqual({ scriptId, storyboardId })
    expect(prepareOfficialRead('list_assets', { source: 'library' }).args).toEqual({ source: 'library' })
    expect(prepareOfficialRead('list_quota_consumption', { dimension: 'mainDept' }).args).toEqual({ dimension: 'mainDept' })
  })

  it.each<[string, unknown]>([
    ['get_balance', null], ['get_balance', []], ['get_balance', JSON.parse('{"__proto__":{}}')],
    ['list_storyboards', { scriptId, storyboardId, episodeId }], ['list_storyboards', { episodeId }],
    ['list_assets', {}], ['list_assets', { source: 'library', scriptId }], ['list_materials', { assetType: 4 }],
    ['list_quota_consumption', { dimension: 'company', pageNum: 1 }], ['list_quota_consumption', { dimension: 'other' }],
    ['list_video_standards', {}], ['list_video_standards', { standardId: 1, ratio: '3:99' }],
    ['list_charge_standards', { modelType: 8 }], ['list_workflow_projects', { beginTime: '2025-02-29' }],
    ['list_workflow_projects', { ...project, endTime: '2023-01-01' }], ['list_episodes', { scriptId, pageSize: 51 }],
    ['query_task', { taskId: '42' }], ['query_task', { taskId: Number.MAX_SAFE_INTEGER + 1 }], ['query_task', { taskId: -3 }],
    ['query_task', { taskStatus: 'OK' }], ['query_task_sub_results', {}], ['query_task_sub_results', { taskId: 0.2 }],
    ['query_task', { taskName: 'https://example.invalid' }], ['get_balance', { key: 'not-a-real-key' }],
  ])('rejects invalid filters for %s', (name, args) => {
    expect(() => prepareOfficialRead(name, args)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
  })
})

describe('local field discovery', () => {
  it('describes only supported inputs, with the same mandatory fields and discrete choices as the reader', () => {
    let total = 0
    for (const name of officialReadNames) {
      const description = describeOfficialRead(name)
      expect(description.name).toBe(name)
      const filters = Object.keys(approved[name])
      if (name === 'list_storyboards') filters.push('storyboardId')
      expect(Object.keys(description.fields).sort()).toEqual(filters.sort())
      total += filters.length
      for (const [key, field] of Object.entries(description.fields)) {
        if (field.required) {
          const omitted = Object.fromEntries(Object.entries(approved[name]).filter(([k]) => key !== k))
          expect(() => prepareOfficialRead(name, omitted)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS' }))
        }
        for (const value of field.values ?? []) {
          const otherFilters = name === 'list_assets' && value === 'library'
            || name === 'list_quota_consumption' && key === 'dimension' ? {} : approved[name]
          const args = { ...otherFilters, [key]: value }
          expect(prepareOfficialRead(name, args).args).toStrictEqual(args)
        }
      }
    }
    expect(total).toBe(69)
  })

  it('explains the conditional fields where requests need a choice', () => {
    expect(describeOfficialRead('get_balance')).toStrictEqual({ name: 'get_balance', fields: {}, constraints: [] })
    expect(describeOfficialRead('list_assets')).toStrictEqual({
      name: 'list_assets',
      fields: {
        scriptId: { type: 'integer', required: false }, source: { type: 'string', required: false, values: ['script', 'library'] },
        assetType: { type: 'integer', required: false }, assetName: { type: 'string', required: false },
        pageNum: { type: 'integer', required: false }, pageSize: { type: 'integer', required: false },
      },
      constraints: ['For source=library omit scriptId. Otherwise scriptId is required.',
        'Use 1 to 4 for assetType.', 'Use 1 to 50 for pageSize.'],
    })
    expect(describeOfficialRead('list_quota_consumption').constraints[0]).toBe('Only dimension=user accepts userId, pageNum or pageSize.')
    expect(describeOfficialRead('list_storyboards').constraints[0])
      .toBe('For a single card supply storyboardId without episodeId or storyboardName.')
    expect(describeOfficialRead('list_video_standards').constraints[0])
      .toBe('Supply modelId or standardId. When both are present, standardId takes precedence.')
    for (const name of ['list_workflow_projects', 'list_canvas_projects']) {
      expect(describeOfficialRead(name).constraints[0]).toBe('Dates use YYYY-MM-DD. beginTime cannot follow endTime.')
    }
    const first = describeOfficialRead('list_project_shares')
    first.fields.shareTargetType?.values?.push(3)
    expect(describeOfficialRead('list_project_shares').fields).toStrictEqual({
      scriptId: { type: 'integer', required: true }, shareTargetType: { type: 'integer', required: false, values: [1, 2] },
    })
  })

  it('keeps untrusted names out of diagnostics', () => {
    const unknown = 'private-filter-value'
    expect(() => describeOfficialRead(unknown)).toThrow(expect.objectContaining({ code: 'INVALID_ARGS',
      message: 'Choose a supported read-only Jubian operation.' }))
  })
})

describe('official evidence for the model', () => {
  it('separates prices, balance, aggregated quotas and unconfirmed settlement', () => {
    const balance = { remainingAmount: '5.0000', availableAmount: 0, withholdAmount: 5 }
    expect(summarizeOfficialRead('get_balance', { ...balance, projectId: 94, userName: 'hidden', phone: 'private' }))
      .toStrictEqual({ name: 'get_balance', state: 'observed', pricing: 'balance_snapshot', rows: [balance] })
    expect(summarizeOfficialRead('get_quota_user_available', { availableAmount: 0, userId: 8 }, { userId: 4 }))
      .toMatchObject({ state: 'unrecognized', rows: [] })
    expect(summarizeOfficialRead('get_quota_user_available', { availableAmount: '1.01' }))
      .toMatchObject({ state: 'observed', rows: [{ availableAmount: '1.01' }] })
    expect(summarizeOfficialRead('list_quota_consumption', { rows: [{ userId: 1, ...balance }] }))
      .toStrictEqual({ name: 'list_quota_consumption', state: 'observed', pricing: 'quota_aggregate', rows: [balance] })
    const rate = { standardId: 3, modelId, unitPrice: '0.0025', unit: '秒', unitDivisor: 1 }
    expect(summarizeOfficialRead('list_charge_standards', { models: [{ ...rate, realCost: 5 }] }))
      .toStrictEqual({ name: 'list_charge_standards', state: 'observed', pricing: 'catalog_only', rows: [rate] })
    expect(summarizeOfficialRead('list_charge_standards', { models: [{ ...rate, unitDivisor: 0 }] }))
      .toMatchObject({ state: 'partial' })
    const spec = { modelId, videoStandardId: '90071992547409937', ratio, resolution }
    expect(summarizeOfficialRead('list_video_standards', { standards: [spec] })).toMatchObject({ state: 'observed', rows: [spec] })
    expect(summarizeOfficialRead('list_video_standards', { standards: [spec] }, { modelId, ratio: '1:1' }))
      .toMatchObject({ state: 'unrecognized', rows: [] })
    expect(summarizeOfficialRead('list_charge_standards', { models: [rate] }, { modelId: 'unrelated' }))
      .toMatchObject({ state: 'unrecognized', rows: [] })
  })

  it('keeps project and episode IDs but withholds owner details and share recipients', () => {
    for (const name of ['list_workflow_projects', 'list_canvas_projects']) {
      expect(summarizeOfficialRead(name, { projects: [{ projectId: 44, scriptName: '试片', creator: 'hidden' }], total: 1 }))
        .toStrictEqual({ name, total: 1, state: 'observed', rows: [{ projectId: 44, scriptName: '试片' }] })
    }
    expect(summarizeOfficialRead('get_script_detail', { projectId: 43 }, { scriptId })).toMatchObject({ state: 'unrecognized' })
    expect(summarizeOfficialRead('get_script_detail', { scriptId, content: 'hidden' }, { scriptId }))
      .toStrictEqual({ name: 'get_script_detail', state: 'observed', rows: [{ scriptId }] })
    const share = { shareType: 2, shareTargetType: 1 }
    expect(summarizeOfficialRead('list_project_shares', { shares: [{ ...share, userId: 4, nickName: 'hidden' }] }))
      .toStrictEqual({ name: 'list_project_shares', state: 'observed', rows: [share] })
    expect(summarizeOfficialRead('list_episodes', { scriptId, episodes: [{ episodeId }] }, { scriptId }))
      .toMatchObject({ state: 'observed', scriptId, rows: [{ episodeId }] })
  })

  it('distinguishes project versions, bound materials and saved settings without exposing the prompt or links', () => {
    const binding = { assetId: 5, assetMaterialId: '1234567890123456789', storyboardMaterialId: 17, sortOrder: 1 }
    const item = { ...binding, materialUrl: 'https://example.invalid/private' }
    expect(summarizeOfficialRead('list_assets', { assets: [{ assetId: 5, materials: [item] }] }))
      .toStrictEqual({ name: 'list_assets', state: 'observed', rows: [{ assetId: 5, materialCount: 1, materials: [binding] }] })
    expect(summarizeOfficialRead('list_materials', { materials: [item] }))
      .toStrictEqual({ name: 'list_materials', state: 'observed', rows: [binding] })
    expect(summarizeOfficialRead('list_storyboard_materials', { storyboardId, materials: [item] }))
      .toStrictEqual({ name: 'list_storyboard_materials', state: 'observed', storyboardId, rows: [binding] })
    const config = { modelId, genType: 1, ratio, resolution, genNum: 2, duration: 6 }
    const card = { scriptId, episodeId, storyboardId, materials: [item], modelConfig: JSON.stringify({ ...config, prompt: 'hidden' }) }
    expect(summarizeOfficialRead('list_storyboards', { storyboards: [card] }, { scriptId, storyboardId }))
      .toStrictEqual({ name: 'list_storyboards', state: 'observed', rows: [{ scriptId, episodeId, storyboardId, materialCount: 1,
        materials: [binding], modelConfig: { ...config, hasPrompt: true } }] })
    const backup = { ...config, duration: '6', backupModelList: [{ prompt: 'hidden' }] }
    expect(summarizeOfficialRead('list_storyboards', { storyboards: [{ ...card, modelConfig: backup }] }))
      .toMatchObject({ state: 'partial', rows: [{ modelConfig: { duration: '6', backupModelCount: 1 } }] })
    for (const modelConfig of [null, '{', '{}', []]) {
      expect(summarizeOfficialRead('list_storyboards', { storyboards: [{ ...card, modelConfig, materials: [] }] }))
        .toMatchObject({ state: 'partial', rows: [{ modelConfig: null, materialCount: 0 }] })
    }
    expect(summarizeOfficialRead('list_storyboards', { storyboards: [{ ...card, materials: [null, {}] }] }))
      .toMatchObject({ state: 'partial', rows: [{ materials: [] }] })
    expect(summarizeOfficialRead('list_assets', { assets: [{ assetId: 6 }] })).toMatchObject({ state: 'partial' })
    expect(summarizeOfficialRead('list_assets', { assets: [{ assetId: 5, materials: [{ assetId: 5 }] }] }))
      .toMatchObject({ state: 'partial' })
    expect(summarizeOfficialRead('list_storyboard_materials', { materials: [{ assetId: 5 }] }))
      .toMatchObject({ state: 'partial' })
  })

  it('retains the exact original task ID, filtered failures and reference presence separately from local verification', () => {
    const url = 'https://example.invalid/private.mp4?token=hidden'
    const raw = { taskId, taskStatus: 'no_all_failed', realCost: '5', results: [
      { storyboardId, resultStatus: 'succeeded', resultUrl: url }, { storyboardId: 67, resultStatus: 'failed', resultMsg: 'private' },
    ] }
    const summary = summarizeOfficialRead('query_task', { tasks: [raw] }, { taskId })
    expect(summary).toStrictEqual({ name: 'query_task', state: 'observed', requestedTaskId: taskId,
      fileVerification: 'not_checked', settlement: 'unverified', rows: [
        { taskId, taskStatus: 'no_all_failed', resultCount: 2, hasFileReference: true,
          results: [{ storyboardId, resultStatus: 'succeeded', hasFileReference: true },
            { storyboardId: 67, resultStatus: 'failed', hasFileReference: false }] },
      ] })
    const child = { storyboardId, taskStatus: 'succeeded', results: [{ resultStatus: 'succeeded', tosVideoUrl: url }] }
    expect(summarizeOfficialRead('query_task_sub_results', { subResults: [child] }, { taskId }))
      .toMatchObject({ state: 'observed', requestedTaskId: taskId, rows: [{ storyboardId, hasFileReference: true }] })
    expect(summarizeOfficialRead('list_storyboard_generated_videos', { storyboardId, videos: [
      { taskId, taskStatus: 'succeeded', resultVideoUrl: url },
    ] })).toMatchObject({ state: 'observed', storyboardId, fileVerification: 'not_checked', rows: [{ taskId, hasFileReference: true }] })
    expect(summarizeOfficialRead('query_task', { taskId: '9007199254740995', taskStatus: 'running' }))
      .toMatchObject({ state: 'observed', rows: [{ taskId: '9007199254740995' }] })
  })

  it('withholds malformed, absent, conflicting and untrusted evidence', () => {
    for (const data of [null, [], {}, { code: 200 }, { taskId, code: 403 }, { taskId, success: false },
      { taskId: 89 }, { tasks: [{ taskId: 89 }] },
      { tasks: [{ taskId: Number.MAX_SAFE_INTEGER + 1 }] }, { tasks: [null] }, { tasks: [false] }]) {
      expect(summarizeOfficialRead('query_task', data, { taskId }))
        .toMatchObject({ state: Array.isArray(data) ? 'empty' : 'unrecognized', requestedTaskId: taskId, rows: [] })
    }
    expect(summarizeOfficialRead('list_storyboard_generated_videos', { storyboardId, taskCount: 0, resultCount: 0, videos: [] }))
      .toMatchObject({ state: 'empty', rows: [], taskCount: 0, resultCount: 0 })
    const inconsistent = { taskId, taskStatus: 'succeeded', resultStatus: 'failed', resultVideoUrl: 'https://example.invalid/v' }
    expect(summarizeOfficialRead('list_storyboard_generated_videos', { videos: [inconsistent] }))
      .toMatchObject({ state: 'partial', rows: [{ taskId, resultStatus: 'failed' }] })
    for (const results of [[], [null], {}, [{ taskId: 90 }], [{ resultStatus: 'failed', tosUrl: 'https://example.invalid/v' }],
      [{ resultStatus: 'succeeded', tosUrl: '' }],
      [{ tosUrl: 'https://example.invalid/preview' }], [{ resultStatus: 'succeeded', tosUrl: 'https://user@example.invalid/v' }]]) {
      expect(summarizeOfficialRead('query_task', { taskId, taskStatus: 'succeeded', results }, { taskId }))
        .toMatchObject({ state: 'partial', rows: [{ taskId }] })
    }
    for (const scriptName of ['https://example.invalid', 'sk-fake-key', 'Bearer private', '口令保密', 'bad\nname']) {
      expect(summarizeOfficialRead('list_workflow_projects', [{ projectId: 44, scriptName }]))
        .toStrictEqual({ name: 'list_workflow_projects', state: 'observed', rows: [{ projectId: 44 }] })
    }
  })

  it('keeps specifications tied to the model resolved by the selected charge standard', () => {
    const request = prepareOfficialRead('list_video_standards', { standardId: 11 })
    const detail = { videoStandardId: 22, modelId, ratio, resolution }
    const conflict = { ...detail, modelId: 'unrelated' }
    const view = (standards: object[]) => summarizeOfficialRead(request.name, { modelId, standards }, request.args)
    expect(view([conflict])).toMatchObject({ state: 'unrecognized', rows: [] })
    expect(view([conflict, detail])).toMatchObject({ state: 'partial', rows: [detail], omitted: 1 })
    expect(view([detail])).toMatchObject({ state: 'observed', modelId, rows: [detail] })
    expect(summarizeOfficialRead(request.name, { modelId: null, standards: [detail] }, request.args))
      .toMatchObject({ state: 'unrecognized', rows: [] })
    expect(summarizeOfficialRead(request.name, { standardId: 12, standards: [detail] }, request.args))
      .toMatchObject({ state: 'unrecognized', rows: [] })
  })

  it('reads official subTasks only for the requested task and with a single complete collection', () => {
    const child = { subTaskId: 27, storyboardId, taskType: 1, taskStatus: 'succeeded', prompt: 'fixture-private',
      results: [{ resultId: 38, resultStatus: 'succeeded', videoUrl: 'https://example.invalid/fixture-private' }] }
    const data = { taskId, total: 1, subTasks: [child] }
    const read = (value: object) => summarizeOfficialRead('query_task_sub_results', value, { taskId })
    expect(read(data)).toMatchObject({ requestedTaskId: taskId, state: 'observed', fileVerification: 'not_checked',
      settlement: 'unverified', rows: [{ subTaskId: 27, storyboardId, hasFileReference: true }] })
    expect(JSON.stringify(read(data))).not.toContain('fixture-private')
    for (const change of [{ taskId: taskId + 1 }, { taskId: undefined }, { total: 0 }, { subResults: [child] }]) {
      expect(read({ ...data, ...change })).toMatchObject({ state: 'unrecognized', rows: [] })
    }
  })

  it('cannot credit a file reference to a different subtask', () => {
    const request = prepareOfficialRead('query_task_sub_results', { taskId })
    const view = (subTaskId: number | string) => summarizeOfficialRead(request.name, { taskId, subResults: [{
      storyboardId, subTaskId: 4, taskStatus: 'succeeded',
      results: [{ subTaskId, resultStatus: 'succeeded', resultUrl: 'https://example.invalid/video' }],
    }] }, request.args)
    expect(view(5)).toMatchObject({ state: 'partial', rows: [{ subTaskId: 4, results: [], hasFileReference: false }] })
    expect(view('4')).toMatchObject({ state: 'observed', rows: [{ subTaskId: 4, hasFileReference: true }] })
  })

  it('does not report a task as a match when the type or status conflicts', () => {
    const request = prepareOfficialRead('query_task', { taskId, taskType: 1, taskStatus: 'succeeded' })
    const exact = { taskId, taskType: 1, taskStatus: 'succeeded', resultUrl: 'https://example.invalid/video' }
    const view = (task: object) => summarizeOfficialRead(request.name, { tasks: [task] }, request.args)
    for (const mismatch of [{ taskType: 2 }, { taskStatus: 'failed' }, { taskType: 2, taskStatus: 'failed' }]) {
      expect(view({ ...exact, ...mismatch })).toMatchObject({ requestedTaskId: taskId, state: 'unrecognized', rows: [] })
    }
    expect(view(exact)).toMatchObject({ state: 'observed', rows: [{ taskId, taskStatus: 'succeeded' }] })
  })

  it('rejects library and mismatched asset types in a request for project characters', () => {
    const request = prepareOfficialRead('list_assets', { scriptId, source: 'script', assetType: 1 })
    const view = (source: string, assetType: number) => summarizeOfficialRead(request.name, { source,
      assets: [{ assetId: 2, assetType, materials: [] }] }, request.args)
    expect(view('library', 1)).toMatchObject({ state: 'unrecognized', rows: [] })
    expect(summarizeOfficialRead(request.name, { source: 'library', assets: [{ assetId: 2, materials: [] }] }, { scriptId }))
      .toMatchObject({ state: 'unrecognized', rows: [] })
    expect(view('script', 4)).toMatchObject({ state: 'unrecognized', rows: [] })
    expect(view('library', 4)).toMatchObject({ state: 'unrecognized', rows: [] })
    expect(view('script', 1)).toMatchObject({ state: 'observed', rows: [{ assetId: 2 }] })
  })

  it('keeps conflicting history counts distinct from an empty history or a complete page', () => {
    const request = prepareOfficialRead('list_storyboard_generated_videos', { scriptId, storyboardId })
    const view = (taskCount: number, resultCount: number, videos: object[]) =>
      summarizeOfficialRead(request.name, { scriptId, storyboardId, taskCount, resultCount, videos }, request.args)
    const row = { taskId, taskStatus: 'succeeded', resultVideoUrl: 'https://example.invalid/video' }
    expect(view(2, 3, [])).toMatchObject({ state: 'unrecognized', taskCount: 2, resultCount: 3, rows: [] })
    expect(view(0, 0, [])).toMatchObject({ state: 'empty' })
    expect(view(1, 2, [row])).toMatchObject({ state: 'partial' })
    expect(view(2, 2, [row, row])).toMatchObject({ state: 'partial' })
    expect(view(1, 2, [row, row])).toMatchObject({ state: 'observed' })
  })

  it('bounds multibyte lists and reports truncation', () => {
    const assets = Array.from({ length: 100 }, (_, index) => ({
      assetId: index + 1, assetName: '测'.repeat(72), materials: Array.from({ length: 20 }, () => ({ assetMaterialId: 1 })),
    }))
    const summary = summarizeOfficialRead('list_assets', { assets })
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(16_384)
    expect(summary).toMatchObject({ state: 'partial' })
    expect('omitted' in summary && summary.omitted).toBeGreaterThan(0)
  })
})

describe('provider charge evidence for one original generation task', () => {
  const request = prepareOfficialRead('query_task', { scriptId, taskId })
  const read = (data: object) => summarizeOfficialRead(request.name, data, request.args)
  const parent = { scriptId, taskId, taskType: 1, taskStatus: 'succeeded', realCost: '0.14290',
    estimatedCost: '9.90', discountCost: '8.20', availableAmount: '44.00', prompt: 'fixture-private' }

  it('separates exact decimal parent evidence from estimates, result links, child amounts and settlement', () => {
    const data = { total: 1, pageNum: 1, tasks: [{ ...parent, scriptId: String(scriptId), taskId: String(taskId), results: [
      { resultStatus: 'succeeded', resultUrl: 'https://example.invalid/video', realCost: '12.00' },
      { resultStatus: 'succeeded', resultUrl: 'https://example.invalid/video2', realCost: '14.00' },
    ] }] }
    const view = read(data)
    expect(view).toMatchObject({ state: 'observed', requestedTaskId: taskId, providerCostStatus: 'reported',
      providerCostSource: 'query_task.realCost', providerReportedCostCny: '0.14290', settlement: 'unverified',
      fileVerification: 'not_checked', rows: [{ taskStatus: 'succeeded', hasFileReference: true, resultCount: 2 }] })
    expect(JSON.stringify(view)).not.toMatch(/9\.90|8\.20|44\.00|12\.00|14\.00|fixture-private|https:/u)
    // A parent cost can be present without any proof that a local file exists.
    expect(read({ ...parent, taskType: 2, realCost: 2.4567 })).toMatchObject({ state: 'partial', providerCostStatus: 'reported',
      providerReportedCostCny: '2.4567', fileVerification: 'not_checked', settlement: 'unverified' })
  })

  it.each(['failed', 'cancelled', 'expired', 'no_all_failed'])('does not assume a terminal %s task was free', (taskStatus) => {
    expect(read({ ...parent, taskStatus, realCost: '0.1200' })).toMatchObject({ providerCostStatus: 'reported',
      providerReportedCostCny: '0.1200', settlement: 'unverified', rows: [{ taskStatus }] })
    for (const realCost of [0, '0.0000', undefined]) {
      const view = read({ ...parent, taskStatus, realCost })
      expect(view).toMatchObject({ providerCostStatus: 'unknown', settlement: 'unverified' })
      expect(view).not.toHaveProperty('providerReportedCostCny')
    }
  })

  it.each([3, '3', '3.0000', '0.0000000000000001', '9007199254740993.1429000000000000'])(
    'keeps the exact parent amount %s without rounding through a number', (realCost) => {
      expect(read({ ...parent, id: taskId, realCost })).toMatchObject({ providerCostStatus: 'reported',
        providerReportedCostCny: String(realCost), settlement: 'unverified' })
    })

  it.each(['queued', 'submit', 'noSubmit', 'running', 'downgrade', 'retry'])('marks %s charges as pending', (taskStatus) => {
    for (const realCost of [0, '0.00', '3.00']) {
      const view = read({ ...parent, taskStatus, realCost })
      expect(view).toMatchObject({ providerCostStatus: 'pending', settlement: 'unverified' })
      expect(view).not.toHaveProperty('providerReportedCostCny')
      expect(view).not.toHaveProperty('providerCostSource')
    }
  })

  it.each([null, undefined, 0, '0.000', -1, '1e4', '0.5 CNY', '0.12345678901234567', true, {}, Infinity, NaN])(
    'does not reconstruct absent or invalid realCost from any other fields (%#)', (realCost) => {
      const view = read({ ...parent, realCost, providerReportedCostCny: '5.00', results: [{ realCost: 1 }] })
      expect(view).toMatchObject({ providerCostStatus: 'unknown', settlement: 'unverified' })
      expect(view).not.toHaveProperty('providerReportedCostCny')
      expect(view).not.toHaveProperty('providerCostSource')
    })

  it('withholds cost for an ambiguous, mismatched, rejected or non-generation parent', () => {
    for (const data of [
      { tasks: [parent, parent] }, { tasks: [parent, { taskId: 3 }] }, { tasks: [parent], total: 3 },
      { tasks: [parent], hasMore: true }, { tasks: [parent], pageSize: 0 }, { tasks: [parent], taskType: 2 },
      { tasks: [{ ...parent, companyId: 4 }], companyId: 3 }, { ...parent, id: { toString: 1 } },
      { tasks: [parent], pageNum: 2 }, { tasks: [parent], taskStatus: 'running' }, { tasks: [parent], realCost: 1 },
      { tasks: [parent], projectId: scriptId + 1 }, { tasks: [parent], code: 403 }, { ...parent, taskId: taskId + 1 },
      { ...parent, scriptId: scriptId + 1 }, { ...parent, scriptId: undefined }, { ...parent, id: taskId + 1 },
      { ...parent, taskType: 3 }, { ...parent, taskStatus: 'other' }, { ...parent, resultId: 5 }, { ...parent, subTaskId: 8 },
      { ...parent, currency: 'USD' }, { ...parent, unit: '分' }, { ...parent, success: false },
    ]) {
      const view = read(data)
      expect(view).toMatchObject({ providerCostStatus: 'unknown', settlement: 'unverified' })
      expect(view).not.toHaveProperty('providerReportedCostCny')
    }
  })

  it('preserves ordinary lists and subtask views without publishing any amounts', () => {
    for (const view of [
      summarizeOfficialRead('query_task', parent), summarizeOfficialRead('query_task', { tasks: [parent] }, { scriptId }),
      summarizeOfficialRead('query_task', parent, { taskId }),
      summarizeOfficialRead('query_task_sub_results', { taskId, subTasks: [{ ...parent, storyboardId }] }, { taskId }),
      summarizeOfficialRead('list_storyboard_generated_videos', { videos: [{ ...parent, storyboardId }] }, { storyboardId }),
    ]) {
      expect(view).toMatchObject({ settlement: 'unverified' })
      expect(JSON.stringify(view)).not.toMatch(/providerCost|providerReportedCostCny|realCost|0\.14290/u)
    }
  })
})

describe('explicit row failures inside otherwise successful envelopes', () => {
  it.each([{ code: 403 }, { isError: true }, { success: false }, { error: 'unavailable' }])('drops failed rows (%#)', (flags) => {
    const good = { standardId: 8, modelId, unit: '秒', unitPrice: 1, unitDivisor: 1 }
    const failed = { ...good, standardId: 9, ...flags }
    expect(summarizeOfficialRead('list_charge_standards', { models: [failed] })).toMatchObject({ state: 'unrecognized', rows: [] })
    expect(summarizeOfficialRead('list_charge_standards', { models: [good, failed] }))
      .toMatchObject({ state: 'partial', omitted: 1, rows: [good] })
    const task = { taskId: 1, taskStatus: 'succeeded', results: [{ ...flags, resultStatus: 'succeeded', resultId: 7 }] }
    expect(summarizeOfficialRead('query_task', task)).toMatchObject({ state: 'partial', rows: [{ results: [] }] })
  })
})
