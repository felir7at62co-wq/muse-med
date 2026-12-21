/** Registered tools preserve the original card through audio registration, binding and removal. */
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import Tools, { validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

it('registers, binds, detaches and deletes audio through the original card and inspected tools', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jubian-audio-chain-'))
  let ctx: Context | undefined
  const url = 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/zhou.wav'
  const image = { materialType: 'image', materialKey: 'zhou', materialUrl: url.replace('.wav', '.jpg'),
    materialAssetId: 142, assetId: 'zhou-hs', fileName: '周海生', sortOrder: 1 }
  let asset: Record<string, unknown> | null = null
  let board: Record<string, unknown> = { id: 1745324, scriptId: 2708, episodeId: 13,
    storyboardName: 'EP13-P1', isGenerate: 0, storyboardMaterialList: [image],
    modelConfig: JSON.stringify({ modelId: 'doubao-seedance-2-5-260628', platformId: 'YU_DIAN',
      duration: 8, ratio: '9:16', resolution: '480p', prompt: '@[周海生](zhou)走到门口', materialList: [image] }) }
  const calls: { method: string; path: string; body: Record<string, unknown> | null }[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
    const path = new URL(target instanceof Request ? target.url : target.toString()).pathname.replace('/prod-api', '')
    const method = String(init?.method)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : null
    calls.push({ method, path, body })
    const answer = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
    if (method === 'GET' && path === '/aigc/asset/list') return answer({ total: asset ? 1 : 0, rows: asset ? [asset] : [] })
    if (method === 'GET' && path === '/aigc/asset/7') return answer(asset)
    if (method === 'GET' && path === '/aigc/material/selectNoPage') return answer([])
    if (method === 'POST' && path === '/aigc/asset') {
      asset = { id: 7, ...body, assetUrl: body?.url }
      return answer({ id: 7 })
    }
    if (method === 'GET' && path === '/aigc/storyboard/1745324') return answer(board)
    if (method === 'GET' && path === '/aigc/storyboard/list') return answer({ total: 1, rows: [board] })
    if (method === 'PUT' && path === '/aigc/storyboard' && body) {
      board = structuredClone(body)
      board.storyboardMaterialList = (board.storyboardMaterialList as Record<string, unknown>[]).map((row) => {
        if (row.materialType !== 'audio') return row
        const saved = { ...row }
        delete saved.materialName
        return saved
      })
      return answer(null)
    }
    if (method === 'DELETE' && path === '/aigc/asset/removeAsset/7') { asset = null; return answer(null) }
    throw new Error(`Unexpected request ${method} ${path}`)
  })
  try {
    await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: 2708 }))
    const configured = await configurationFixture({ hmr: false, rows: [
      { id: 'tool-executor-native', name: 'cordis:native-executor' },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'mocked-token' } },
      { id: 'jubian', name: 'cordis:jubian', config: { ledgerRoot: join(root, 'ledger'), workspaceSecrets: false } },
    ], builtins: { 'native-executor': NativeToolExecutor, prompt: SystemPrompt, tools: Tools, credentials: MemoryCredentials, jubian: Jubian } })
    ctx = configured.ctx
    const boundContext = ctx
    const invoke = async (name: string, args: Record<string, unknown>) => {
      const tool = boundContext.tools.get(name)
      if (!tool) throw new Error(`Missing ${name}`)
      expect(validateJsonSchemaValue(tool.parameters, args, '')).toEqual([])
      const result = await executeModelToolFixture(boundContext, { callId: ToolCallId(`audio-chain-${calls.length}`), name,
        arguments: args, signal: new AbortController().signal })
      return result
    }
    const registered = await invoke('jubian_asset', { method: 'register', script_id: 2708,
      asset_name: '周海生声线 v1', asset_type: 4, asset_url: url, idempotency_key: 'register-voice' })
    expect(registered.isError).not.toBe(true)
    expect(registered.value).toMatchObject({ created_asset_id: 7 })
    const voice = { materialType: 'audio', materialKey: 'zhou-voice', materialUrl: url,
      materialName: '周海生声线', sortOrder: 1, audioDuration: 2, audio_asset_id: 7 }
    const originalModel = board.modelConfig
    board.modelConfig = JSON.stringify({ ...JSON.parse(String(originalModel)) as Record<string, unknown>,
      modelId: 'happywan', platformId: 'HH', resolution: '480p' })
    const short = await invoke('jubian_storyboard', { method: 'audio_preview', script_id: 2708, project_dir: root,
      storyboard_id: 1745324, prompt: '@[周海生](zhou)走到门口，声音参照@[周海生声线](zhou-voice)',
      audio_references: [{ ...voice, audioDuration: 1.85 }] })
    expect(short.value).toMatchObject({ status: 'ready', paid_requests: 0,
      warnings: [expect.stringContaining('删除标记'), expect.stringContaining('REFERENCE_AUDIO_DURATION_RISK')] })
    expect(JSON.stringify(short.content)).toContain('第1条标注1.85秒')
    expect(calls.some(call => call.method === 'PUT')).toBe(false)
    board.modelConfig = originalModel
    const edit = await invoke('jubian_storyboard', { method: 'audio_preview', script_id: 2708, project_dir: root,
      storyboard_id: 1745324, prompt: '@[周海生](zhou)走到门口，声音参照@[周海生声线](zhou-voice)', audio_references: [voice] })
    expect(edit.isError).not.toBe(true)
    expect(JSON.stringify(edit.content)).not.toContain('REFERENCE_AUDIO_DURATION_RISK')
    const plan = edit.value as Record<string, unknown>
    const edited = await invoke('jubian_storyboard', { method: 'audio_apply', script_id: 2708, project_dir: root,
      storyboard_id: 1745324,
      preview_path: plan.preview_path, expected_fingerprint: plan.fingerprint, idempotency_key: plan.fingerprint })
    expect(edited.isError, JSON.stringify(edited.content)).not.toBe(true)
    expect(edited.value).toMatchObject({ status: 'applied', verified_readback: true, mismatched_fields: [] })
    expect((edited.value as Record<string, unknown>).next).toContain('listening review')
    expect(board).toMatchObject({ id: 1745324, episodeId: 13, isGenerate: 0, storyboardMaterialList: [image, {
      materialType: 'audio', materialKey: 'zhou-voice', materialUrl: url, audioDuration: 2, fileName: '周海生声线',
    }] })
    expect(JSON.parse(String(board.modelConfig))).toMatchObject({ duration: 8, modelId: 'doubao-seedance-2-5-260628',
      materialList: [image, { materialName: '周海生声线', audioDuration: 2 }] })
    const blocked = await invoke('jubian_asset', { method: 'audio_delete_apply', script_id: 2708, project_dir: root, asset_id: 7 })
    expect(blocked.isError).toBe(true)
    expect(blocked.content).toMatchSnapshot('unreviewed audio deletion')
    const referenceCheck = await invoke('jubian_asset', { method: 'audio_delete_preview', script_id: 2708,
      project_dir: root, asset_id: 7, delete_reason: '移除旧声音', authorization_basis: '用户要求删除资产7' })
    expect(referenceCheck.value).toMatchObject({ references: { storyboards: [{ storyboard_id: 1745324 }] } })
    const cleared = await invoke('jubian_storyboard', { method: 'audio_preview', script_id: 2708, project_dir: root,
      storyboard_id: 1745324, prompt: '@[周海生](zhou)走到门口', audio_references: [] })
    const clearPlan = cleared.value as Record<string, unknown>
    expect((await invoke('jubian_storyboard', { method: 'audio_apply', script_id: 2708, project_dir: root,
      storyboard_id: 1745324,
      preview_path: clearPlan.preview_path, expected_fingerprint: clearPlan.fingerprint,
      idempotency_key: clearPlan.fingerprint })).isError).not.toBe(true)
    const removal = await invoke('jubian_asset', { method: 'audio_delete_preview', script_id: 2708, project_dir: root,
      asset_id: 7, delete_reason: '移除未使用旧声音', authorization_basis: '用户要求删除资产7' })
    const removalPlan = removal.value as Record<string, unknown>
    expect((await invoke('jubian_asset', { method: 'audio_delete_apply', script_id: 2708, project_dir: root,
      asset_id: 7, checked_audio_asset_id: 7, preview_path: removalPlan.preview_path, idempotency_key: removalPlan.fingerprint })).value)
      .toMatchObject({ status: 'deleted', verified_readback: true })
    expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/aigc/asset'])
    expect(calls.filter(call => call.method === 'PUT')).toHaveLength(2)
    expect(calls.filter(call => call.method === 'PUT').every(call => call.body?.isGenerate === 0 && call.body.id === 1745324)).toBe(true)
  } finally {
    transport.mockRestore()
    await ctx?.fiber.dispose()
    await rm(root, { recursive: true, force: true })
  }
})
