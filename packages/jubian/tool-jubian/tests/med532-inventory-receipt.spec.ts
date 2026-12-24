import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const scriptId = 17
const quote = '0.50'
const baseUrl = 'https://inventory-receipt.invalid'
const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
  videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [] }
const asset = { id: 44, scriptId, assetId: 44, hsAssetId: 'inventory-subject', assetUrl: 'https://inventory-receipt.invalid/court.png',
  name: '庭院', assetName: '庭院', hsAssetStatus: 'Active', isUsed: 1 }
const material = { materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name,
  materialKey: 'court', materialType: 'image', materialUrl: asset.assetUrl, sortOrder: 1 }
const previews = [{ id: 91, episode: 8 }, { id: 72, episode: 10 }].map(({ id, episode }) => ({
  id, scriptId, episodeId: episode + 300, episodeCount: episode, sortOrder: 0, storyboardName: `EP${String(episode).padStart(2, '0')}-P1`,
  isGenerate: 0, storyboardMaterialList: [material], modelConfig: JSON.stringify({ ...model, prompt: '@[庭院](court) 无对白。' }),
}))

async function setup(count: number) {
  const cwd = await mkdtemp(join(tmpdir(), 'inventory-receipt-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const writes: number[] = []
  let inventory = previews
  vi.stubEnv('DSH_HOME', cwd)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(cwd, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { limit: '2', unit: 'CNY', estimates: { storyboard_native_submit: quote } } } }))
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const payload = z.object({ id: z.number(), scriptId: z.literal(scriptId), isGenerate: z.literal(1) }).parse(JSON.parse(init.body))
      writes.push(payload.id)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows: inventory, total: inventory.length, hasMore: false }
    else if (url.pathname === '/aigc/episode/list') data = { rows: previews.map(row => ({
      id: row.episodeId, scriptId, episodeCount: row.episodeCount,
    })), total: previews.length }
    else if (url.pathname.startsWith('/aigc/storyboard/byStoryboard/')) data = { rows: [], total: 0 }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = previews.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname === `/aigc/asset/${asset.id}`) data = asset
    else if (url.pathname === '/aigc/material/list') data = { rows: [asset], total: 1 }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true,
      generationWatch: false, videoBatchMaxItems: 4, videoBatchConcurrency: 1 } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter([textResponse('OK')]))
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ctx.provide('userQuestions', { ask })
  const agent = await ctx.agentLoop.create(SessionId('med532-inventory'), { provider: 'mock', model: 'mock' }, { cwd })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: `第8集、第10集，加起来${count}张分镜卡，全部生成视频。` },
  ] }))
  await agent.whenIdle()
  let calls = 0
  const invoke = (parameters: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`inventory-${++calls}`),
    name: 'jubian_storyboard', arguments: parameters, agent, signal: new AbortController().signal })
  const video_previews = await Promise.all(previews.map(async ({ id }) => {
    const prepared = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: cwd })
    expect(prepared).toMatchObject({ isError: false })
    const { submission_ref } = z.object({
      submission_ref: z.object({ preview_path: z.string(), idempotency_key: z.string() }),
    }).parse(prepared.value)
    return { ...submission_ref, estimated_cost_cny: quote, estimate_basis: 'fixture' }
  }))
  const proposal = { operation: 'generate', script_id: scriptId, include: previews.map(row => row.id), exclude: [] }
  return { ledger, writes, ask, proposal, video_previews, invoke, setInventory: (rows: typeof previews) => { inventory = rows } }
}

it('checks two episodes together and accounts once for each original preview key', async () => {
  const fixture = await setup(2)
  const { invoke, proposal, video_previews } = fixture
  const checked = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  expect(checked).toMatchObject({ isError: false, value: { actions: { script_id: scriptId, include: [91, 72] } } })
  expect(checked.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/\S/u))
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const { actions } = z.object({ actions: z.record(z.string(), z.unknown()) }).parse(checked.value)
  for (const replayed of [false, true]) {
    const result = await invoke({ method: 'submit_video_batch', video_previews, actions })
    expect(result).toMatchObject({ isError: false, value: { results: video_previews.map(({ idempotency_key }) => ({
      idempotency_key, replayed, put_sent: !replayed, outcome: 'accepted',
    })) } })
    expect(fixture.writes).toEqual([91, 72])
    expect(await fixture.ledger.records()).toHaveLength(2)
    for (const [index, preview] of video_previews.entries()) {
      expect(await fixture.ledger.find(preview.idempotency_key)).toMatchObject({ outcome: 'accepted', script_id: scriptId,
        video_storyboard_id: [91, 72][index], quoted_amount: quote, quote_unit: 'CNY' })
    }
    expect(fixture.ask).not.toHaveBeenCalled()
  }
})

it.each([
  { discrepancy: 'count', count: 3, rows: previews, reason: '当前卡片清单与指定集或总数不符' },
  { discrepancy: 'member', count: 2, rows: previews.map(row => row.id === 91 ? { ...row, id: 93 } : row),
    reason: '当前卡片清单与指定集或总数不符' },
  { discrepancy: 'missing episode', count: 2, rows: previews.slice(0, 1), reason: '无法核实指定集的完整卡数' },
])('does not sign or charge an inconsistent inventory ($discrepancy)', async ({ count, rows, reason }) => {
  const fixture = await setup(count)
  fixture.setInventory(rows)
  const { invoke, proposal, video_previews } = fixture
  const denied = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  expect(denied.value).toMatchObject({ put_sent: false })
  expect(denied.value).not.toHaveProperty('actions.checked_ref')
  expect(JSON.stringify(denied.value)).toContain(reason)
  expect(fixture.writes).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toEqual([])
})

it('rejects a repeated inventory identity without a paid request or a receipt', async () => {
  const fixture = await setup(2)
  fixture.setInventory([...previews, ...previews.slice(0, 1)])
  const { invoke, proposal, video_previews } = fixture
  const denied = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  expect(denied.isError).toBe(true)
  expect(denied.value).toBeUndefined()
  expect(JSON.stringify(denied.content)).toContain('Duplicate or invalid project inventory identity')
  expect(fixture.writes).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toEqual([])
})

it('checks a changed episode assignment again before sending the original checked batch', async () => {
  const fixture = await setup(2)
  const { invoke, proposal, video_previews } = fixture
  const checked = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
  expect(checked.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/\S/u))
  const { actions } = z.object({ actions: z.record(z.string(), z.unknown()) }).parse(checked.value)
  fixture.setInventory(previews.map(row => ({ ...row, id: row.id === 91 ? 72 : 91 })))
  const denied = await invoke({ method: 'submit_video_batch', video_previews, actions })
  expect(JSON.stringify({ value: denied.value, content: denied.content })).toContain('当前卡片清单与指定集或总数不符')
  expect(fixture.writes).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
  expect(await fixture.ledger.records()).toEqual([])
})
