import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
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
const baseUrl = 'https://recipient.invalid'
const quote = '0.50'
const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
  videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [] }
const asset = { id: 44, scriptId, assetId: 44, hsAssetId: 'court-subject', assetUrl: baseUrl + '/court.png',
  name: '庭院', assetName: '庭院', hsAssetStatus: 'Active', isUsed: 1 }
const rows = [92, 24].map((id, sortOrder) => ({
  id, scriptId, episodeId: 308, episodeCount: 8, sortOrder, storyboardName: `EP08-P${sortOrder + 1}`, isGenerate: 0,
  storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name,
    materialKey: 'court', materialType: 'image', materialUrl: asset.assetUrl, sortOrder: 1 }],
  modelConfig: JSON.stringify({ ...model, prompt: '@[庭院](court) 无对白。' }),
}))
const previewRef = z.object({
  submission_ref: z.object({ preview_path: z.string(), idempotency_key: z.string() }),
})
const checkedActions = z.object({ actions: z.looseObject({ include: z.array(z.number()), checked_ref: z.string().min(1) }) })

async function workspace(uncertainWrite = false) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'recipient-539-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const writes: number[] = []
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
      writes.push(z.object({ id: z.number(), scriptId: z.literal(scriptId), isGenerate: z.literal(1) }).parse(JSON.parse(init.body)).id)
      if (uncertainWrite) return Response.json({ code: 502, message: 'Ambiguous provider response' }, { status: 502 })
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname === '/aigc/episode/list') data = { rows: [{ id: 308, scriptId, episodeCount: 8 }], total: 1 }
    else if (url.pathname.startsWith('/aigc/storyboard/byStoryboard/')) data = { rows: [], total: 0 }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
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
  const agent = await ctx.agentLoop.create(SessionId('med539-recipient'), { provider: 'mock', model: 'mock' }, { cwd })
  let calls = 0
  const invoke = (parameters: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`recipient-${++calls}`),
    name: 'jubian_storyboard', arguments: parameters, agent, signal: new AbortController().signal })
  const tell = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
  }
  const prepareBatch = async (ids: number[]) => {
    const video_previews = await Promise.all(ids.map(async (id) => {
      const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: cwd })
      expect(result).toMatchObject({ isError: false, value: { storyboardId: id } })
      return { ...previewRef.parse(result.value).submission_ref, estimated_cost_cny: quote, estimate_basis: 'fixture' }
    }))
    return { video_previews, proposal: { operation: 'generate', script_id: scriptId, include: ids, exclude: [] } }
  }
  const check = async (ids: number[]) => {
    const { video_previews, proposal } = await prepareBatch(ids)
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const submit = (actions: unknown = proposal) => invoke({ method: 'submit_video_batch', video_previews, actions })
    return { result, submit, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  const noCharge = async () => {
    expect(writes).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    expect(await ledger.records()).toEqual([])
  }
  return { tell, check, noCharge, writes, ledger, ask }
}

const order = '第8集的第二包视频都交给你来制作。'

it.each([
  { text: order, ids: [24] },
  { text: '第8集第2包的视频都交给你做。', ids: [24] },
  { text: '第8集的第二包视频交给你来制作。', ids: [24] },
  { text: '第8集的两包都交给你来制作视频。', ids: [92, 24] },
])('binds delegated video only to the original cards: $text', async ({ text, ids }) => {
  const fixture = await workspace()
  await fixture.tell(text)
  const checked = await fixture.check(ids)
  expect(checked.result.value).toHaveProperty('actions.checked_ref')
  await fixture.noCharge()
  const { actions } = checkedActions.parse(checked.result.value)
  expect(actions.include).toEqual(ids)
  for (const replayed of [false, true]) {
    expect(await checked.submit(actions)).toMatchObject({ isError: false, value: { results: checked.keys.map(idempotency_key => ({
      idempotency_key, replayed, put_sent: !replayed, outcome: 'accepted', status: 'reconcile_required',
    })) } })
    expect(fixture.writes).toEqual(ids)
    expect(await fixture.ledger.records()).toHaveLength(ids.length)
    for (const [index, key] of checked.keys.entries()) {
      expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: ids[index],
        outcome: 'accepted', quoted_amount: quote, quote_unit: 'CNY' })
    }
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  { text: order, id: 92 },
  { text: '第8集的第二包视频都交给同事制作，你负责剪辑。', id: 24 },
  { text: '第8集的第二包成片都交给你转交给后期，不生成。', id: 24 },
  { text: '第8集的第二包视频如果定稿，都交给你来制作。', id: 24 },
  { text: '第8集的第二包视频都交给你来准备预览，不生成。', id: 24 },
  { text: '第8集的第二包视频都制作好了吗？', id: 24 },
  { text: '把“第8集的第二包视频都交给你来制作”当作转述，不下单。', id: 24 },
  { text: '项目18的第8集的第二包视频都交给你来制作。', id: 24 },
  { text: '第8集的第二包视频整集交给你来制作。', id: 92 },
  { text: '第8集的第二包视频都交给你来制作，但第二包先不做。', id: 24 },
])('does not sign or charge outside the active delegation: $text / $id', async ({ text, id }) => {
  const fixture = await workspace()
  await fixture.tell(text)
  const checked = await fixture.check([id])
  expect(checked.result).not.toHaveProperty('value.actions.checked_ref')
  expect((await checked.submit()).isError).toBe(true)
  await fixture.noCharge()
})

it('keeps the original cost ceiling for the delegated pack', async () => {
  const fixture = await workspace()
  await fixture.tell('第8集的第二包视频都交给你来制作，整批不超过0.40元。')
  const checked = await fixture.check([24])
  expect(checked.result).not.toHaveProperty('value.actions.checked_ref')
  expect(JSON.stringify({ value: checked.result.value, content: checked.result.content })).toContain('超出用户指定金额')
  expect((await checked.submit()).isError).toBe(true)
  await fixture.noCharge()
})

it('does not resend a delegated card when its first original write has an unknown outcome', async () => {
  const fixture = await workspace(true)
  await fixture.tell(order)
  const checked = await fixture.check([24])
  const { actions } = checkedActions.parse(checked.result.value)
  const [key] = checked.keys
  if (!key) throw new Error('Expected the original prepared key')
  for (const replayed of [false, true]) {
    expect(await checked.submit(actions)).toMatchObject({ isError: false, value: { results: [{
      idempotency_key: key, replayed, put_sent: !replayed, outcome: 'unknown', status: 'reconcile_required',
    }] } })
    expect(fixture.writes).toEqual([24])
    expect(await fixture.ledger.records()).toHaveLength(1)
    expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: 24,
      outcome: 'unknown', quoted_amount: quote })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it('does not send the checked original key after the user pauses', async () => {
  const fixture = await workspace()
  await fixture.tell(order)
  const checked = await fixture.check([24])
  const { actions } = checkedActions.parse(checked.result.value)
  await fixture.tell('先暂停，别提交。')
  expect((await checked.submit(actions)).isError).toBe(true)
  await fixture.noCharge()
})
