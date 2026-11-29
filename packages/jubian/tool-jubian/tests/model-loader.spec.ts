/** Model settings tool registration, schema, and rendered output through the real Loader. */
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import * as Jubian from '../src/index.ts'

it('loads model preview/apply, renders free outcomes, and disposes registration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-model-loader-'))
  const ctx = new Context()
  const modelConfig = { platformId: 'YU_DIAN', modelId: 'doubao-seedance-2-0-260128', standardId: 11,
    genType: 3, modelGenerationTypeId: 7, videoStandardId: 91, duration: 8, ratio: '9:16', resolution: '720p', genNum: 1,
    prompt: 'keep', materialList: [] }
  let board = { id: 1, scriptId: 2708, episodeId: 9, isGenerate: 1, modelConfig: JSON.stringify(modelConfig) }
  const calls: string[] = []
  const imageWrites: Record<string, unknown>[] = []
  let deleted = false
  let singletonHistory = false
  let unreadableHistory = false
  let projectTaskRows: Record<string, unknown>[] = []
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    calls.push(String(init?.method))
    const path = url instanceof Request ? url.url : url.toString()
    let data: unknown
    if (path.endsWith('/aigc/script/2708')) data = { id: 2708, scriptStyle: 0 }
    else if (path.includes('getSelectList?taskType=2')) data = [{ id: 66, modelId: 'gpt-image-2', platformId: 'KU_AI',
      unitPrice: 0.12, unit: '张', videoStandards: [
        { id: 91, ratio: '16:9', resolution: '1K', width: 1280, height: 720 },
        { id: 94, ratio: '9:16', resolution: '2K', width: 1440, height: 2560 },
      ] }]
    else if (path.endsWith('/aigc/asset') && init?.method === 'POST') {
      if (typeof init.body !== 'string') throw new Error('Expected JSON image request body')
      const body = JSON.parse(init.body) as { modelConfig: string }
      imageWrites.push(JSON.parse(body.modelConfig) as Record<string, unknown>)
      data = null
    }
    else if (path.includes('/aigc/material/list?')) data = { total: 0, rows: [] }
    else if (path.includes('/model/charge/')) data = [{ id: 11, modelId: modelConfig.modelId, platformId: 'YU_DIAN',
      genTypes: [{ id: 7, type: 3 }], videoStandards: [
        { id: 91, ratio: '9:16', resolution: '720p', genNum: 1 },
        { id: 92, ratio: '9:16', resolution: '1080p', genNum: 1 },
      ] }]
    else if (path.includes('/aigc/storyboard/byStoryboard/')) {
      if (unreadableHistory) return new Response('')
      if (singletonHistory) return new Response(JSON.stringify([{ id: 77, taskStatus: 'failed' }]))
      data = []
    }
    else if (path.includes('/admin/aigc/video/task/list?')) data = { total: projectTaskRows.length, rows: projectTaskRows }
    else if (path.endsWith('/admin/aigc/video/task/99')) data = { id: 99, scriptId: 2708, taskStatus: 'succeeded' }
    else if (path.includes('/aigc/storyboard/list?')) data = { rows: [board], total: 1 }
    else if (init?.method === 'DELETE') { deleted = true; data = null }
    else if (init?.method === 'PUT') {
      if (typeof init.body !== 'string') throw new Error('Expected JSON request body')
      board = JSON.parse(init.body) as typeof board; data = null
    } else data = deleted ? null : board
    return new Response(JSON.stringify({ code: 200, data }))
  })
  try {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const config = join(root, 'cordis.yml')
    await writeFile(config, [
      "- name: '@deepseek-ai/dsh-system-prompt'",
      "- name: '@deepseek-ai/dsh-tools'",
      '- name: test:credentials',
      '  config:',
      '    JUBIANAI_ADMIN_TOKEN: mocked-token',
      "- name: '@deepseek-ai/dsh-tool-jubian'",
      '  config:',
      `    ledgerRoot: ${JSON.stringify(join(root, 'ledger'))}`,
      '    workspaceSecrets: false',
      '',
    ].join('\n'))
    ctx.baseUrl = pathToFileURL(root).href + '/'
    await ctx.plugin(Loader)
    ctx.loader.builtins.include = Include
    const modules = new Map<string, unknown>([
      ['@deepseek-ai/dsh-system-prompt', SystemPrompt], ['@deepseek-ai/dsh-tools', Tools],
      ['test:credentials', MemoryCredentials], ['@deepseek-ai/dsh-tool-jubian', Jubian],
    ])
    ctx.loader.internal = { version: 'v2', loadCache: new Map(),
      register() { throw new Error('Unexpected loader hooks') },
      getOrCreateModuleJob() { throw new Error('Unexpected loader job') },
      resolveSync() { throw new Error('Unexpected loader resolution') },
      load() { throw new Error('Unexpected loader load') }, async import(specifier: string) {
        if (!modules.has(specifier)) throw new Error(`Unexpected module ${specifier}`)
        return modules.get(specifier)
      } }
    await ctx.loader.create({ name: 'cordis:include', config: { path: pathToFileURL(config).href } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    await ctx.plugin(NativeToolExecutor)
    const tool = ctx.tools.get('jubian_model')
    expect(tool).toBeDefined()
    if (!tool) throw new Error('Missing jubian_model')
    const args = { method: 'preview', script_id: 2708, project_dir: root, scope: 'storyboards',
      storyboard_ids: [1], changes: { resolution: '1080p' } }
    expect(validateJsonSchemaValue(tool.parameters, args, '')).toEqual([])
    expect(validateJsonSchemaValue(tool.parameters, { ...args, changes: { prompt: 'replace' } }, '')).not.toEqual([])
    const runContext = { signal: new AbortController().signal } as ToolRunContext
    const storyboard = ctx.tools.get('jubian_storyboard')
    if (!storyboard) throw new Error('Missing jubian_storyboard')
    const schemaText = JSON.stringify(storyboard.parameters)
    expect(schemaText).not.toContain('在提示词开头按素材顺序各写一次')
    expect(schemaText).toContain('后续镜头再次提及时继续引用，不能只在顶部集中列出')
    expect(schemaText).toContain('每个图片 key 仅传一次')
    expect(validateJsonSchemaValue(storyboard.output.schema, { original_idempotency_key: 'f'.repeat(64) }, '')).toEqual([])
    expect(validateJsonSchemaValue(storyboard.output.schema, { original_idempotency_key: 1 }, '')).not.toEqual([])
    expect(validateJsonSchemaValue(storyboard.output.schema, { status: 'prepared' }, '')).toEqual([])
    const listArgs = { method: 'list', script_id: 2708 }
    expect(validateJsonSchemaValue(storyboard.parameters, listArgs, '')).toEqual([])
    const listed = await storyboard.execute(listArgs, runContext) as JsonValue
    expect(storyboard.output.render(listArgs, listed)).toMatchSnapshot('read-only storyboard page')
    expect(storyboard.parameters).toMatchSnapshot('storyboard creation and discovery schema')
    const plan = await tool.execute(args, runContext) as Record<string, unknown>
    expect(calls.every(method => method === 'GET')).toBe(true)
    const applyArgs = { method: 'apply', script_id: 2708, project_dir: root,
      preview_path: plan.preview_path, idempotency_key: plan.fingerprint }
    expect(validateJsonSchemaValue(tool.parameters, applyArgs, '')).toEqual([])
    const outcome = await tool.execute(applyArgs, runContext) as JsonValue
    expect(tool.output.render(applyArgs, outcome)).toMatchInlineSnapshot(`
      [
        {
          "text": "{
        \"status\": \"applied\",
        \"replayed\": false,
        \"paid_requests\": 0,
        \"items\": [
          {
            \"storyboard_id\": 1,
            \"status\": \"applied\"
          }
        ],
        \"next\": \"Existing storyboards only; defaults and produced media are unchanged. On partial outcome, reconcile before a new preview; never change keys to retry.\"
      }",
          "type": "text",
        },
      ]
    `)
    expect(calls.filter(method => method === 'PUT')).toHaveLength(1)
    const editArgs = { method: 'edit_preview', script_id: 2708, project_dir: root, storyboard_id: 1,
      changes: { prompt: '改动后的正式镜头', duration: 9 } }
    expect(validateJsonSchemaValue(storyboard.parameters, editArgs, '')).toEqual([])
    const editPlan = await storyboard.execute(editArgs, runContext) as Record<string, unknown>
    const editApply = { method: 'edit_apply', script_id: 2708, project_dir: root,
      preview_path: editPlan.preview_path, idempotency_key: editPlan.fingerprint }
    const edited = await storyboard.execute(editApply, runContext) as JsonValue
    expect(storyboard.output.render(editApply, edited)).toMatchSnapshot('in-place edit outcome')
    expect(calls.filter(method => method === 'PUT')).toHaveLength(2)
    const beforeDenied = calls.length
    const denied = await executeModelToolFixture(ctx, { callId: ToolCallId('unreviewed-delete'), name: 'jubian_storyboard',
      arguments: { method: 'delete_apply', script_id: 2708, project_dir: root, preview_path: 'unreviewed' },
      signal: new AbortController().signal })
    expect(denied).toMatchObject({ isError: true })
    expect(calls).toHaveLength(beforeDenied)
    expect(denied).toMatchSnapshot('deletion inspection hook')
    const deleteArgs = { method: 'delete_preview', script_id: 2708, project_dir: root, storyboard_ids: [1],
      delete_reason: '删除这张已核对的测试卡', authorization_basis: '用户授权删除测试卡 1', include_generated_media: true }
    unreadableHistory = true
    projectTaskRows = [{ id: 99, scriptId: 2708, taskType: 1 }]
    const unverified = await executeModelToolFixture(ctx, { callId: ToolCallId('unverified-history'), name: 'jubian_storyboard',
      arguments: deleteArgs, signal: new AbortController().signal })
    expect(unverified.isError).toBe(true)
    expect(unverified.content).toMatchSnapshot('empty history with unverified task ownership')
    projectTaskRows = []
    const beforeVerifiedEmpty = calls.length
    const verifiedEmpty = await storyboard.execute(deleteArgs, runContext) as Record<string, JsonValue>
    expect(calls.slice(beforeVerifiedEmpty)).toEqual(['GET', 'GET', 'GET', 'GET'])
    const renderPreview = (plan: Record<string, JsonValue>) => {
      const previewPath = plan.preview_path
      if (typeof previewPath !== 'string') throw new Error('Expected a prepared deletion preview path')
      expect(dirname(previewPath)).toBe(join(root, 'video_tasks'))
      return storyboard.output.render(deleteArgs, { ...plan,
        preview_path: `<project>/${relative(root, previewPath).split(sep).join('/')}` })
    }
    expect(renderPreview(verifiedEmpty))
      .toMatchSnapshot('empty history verified against complete project tasks')
    unreadableHistory = false
    singletonHistory = true
    const deletePlan = await storyboard.execute(deleteArgs, runContext) as Record<string, JsonValue>
    expect(renderPreview(deletePlan))
      .toMatchSnapshot('singleton generation history deletion inspection')
    const deleteApply = { method: 'delete_apply', script_id: 2708, project_dir: root,
      preview_path: deletePlan.preview_path, idempotency_key: deletePlan.fingerprint, checked_storyboard_ids: [1] }
    const removed = await storyboard.execute(deleteApply, runContext) as JsonValue
    expect(storyboard.output.render(deleteApply, removed)).toMatchSnapshot('verified deletion outcome')
    expect(calls.filter(method => method === 'DELETE')).toHaveLength(1)
    const video = ctx.tools.get('jubian_video')
    if (!video) throw new Error('Missing jubian_video')
    const batchArgs = { method: 'image_generate_batch', script_id: 2708,
      image_model_id: 'gpt-image-2', image_platform_id: 'KU_AI', image_aspect_ratio: '9:16', image_resolution: '2K',
      items: [
        { idempotency_key: 'loader-portrait', asset_name: 'portrait', asset_type: 2, prompt: '公司大厅', references: [] },
        { idempotency_key: 'loader-landscape', asset_name: 'landscape', asset_type: 2, prompt: '街道', references: [],
          image_aspect_ratio: '16:9', image_resolution: '1K' },
      ] }
    expect(validateJsonSchemaValue(video.parameters, batchArgs, '')).toEqual([])
    expect(validateJsonSchemaValue(video.parameters, { ...batchArgs,
      items: [{ ...batchArgs.items[0], image_aspect_ratio: '4:3' }] }, '')).not.toEqual([])
    await mkdir(join(root, 'ledger'), { recursive: true })
    await writeFile(join(root, 'ledger', 'authorization.json'), JSON.stringify({ version: 1,
      projects: { '2708': { limit: '10', unit: 'CNY', estimates: { image_generate: '1' } } } }))
    expect(await video.execute(batchArgs, runContext)).toMatchObject({ returned: 2, errors: 0 })
    expect(imageWrites).toEqual(expect.arrayContaining([
      expect.objectContaining({ videoStandardId: 94, ratio: '9:16', resolution: '2K' }),
      expect.objectContaining({ videoStandardId: 91, ratio: '16:9', resolution: '1K' }),
    ]))
    expect(imageWrites).toHaveLength(2)
    const entry = [...ctx.loader.entries()].find(row => row.options.name === '@deepseek-ai/dsh-tool-jubian')
    await entry?.fiber?.dispose()
    expect(ctx.tools.get('jubian_model')).toBeUndefined()
  } finally {
    fetch.mockRestore()
    await ctx.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
