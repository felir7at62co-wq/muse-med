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
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { paidVideoIntent, productionInstruction } from '../src/video-intent.ts'

const scriptId = 17
const episodeCards = [92, 24]
const otherCard = 192
const quote = '0.50'

async function task(instruction: string) {
  const cwd = await mkdtemp(join(tmpdir(), 'coordinate-boundary-'))
  const ledgerRoot = join(cwd, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  vi.stubEnv('DSH_HOME', cwd)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(cwd, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3, modelGenerationTypeId: 7,
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [],
    prompt: '@[Cat](cat) waits in the courtyard without dialogue.' }
  const image = 'https://fixtures.invalid/cat.png'
  const asset = { id: 31, scriptId, assetId: 31, hsAssetId: 'asset-cat', assetUrl: image, name: 'Cat', assetName: 'Cat',
    hsAssetStatus: 'Active', isUsed: 1 }
  const rows = [...episodeCards, otherCard].map((id, index) => {
    const episode = id === otherCard ? 9 : 8
    const sortOrder = id === otherCard ? 0 : index
    return { id, scriptId, episodeId: 300 + episode, episodeCount: episode, sortOrder,
      storyboardName: `EP0${episode}-P${sortOrder + 1}`, isGenerate: 0, modelConfig: JSON.stringify(model),
      storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
        materialType: 'image', materialUrl: image, sortOrder: 1 }] }
  })
  const sent: number[] = []
  const baseUrl = 'https://coordinate-boundary.invalid'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const body: unknown = JSON.parse(init.body)
      if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'number'
        || !('isGenerate' in body) || body.isGenerate !== 1 || !('scriptId' in body) || body.scriptId !== scriptId) {
        throw new Error('Expected exact video generation')
      }
      sent.push(body.id)
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname === '/aigc/asset/31') data = asset
    else if (url.pathname === '/aigc/material/list') data = { total: 1, rows: [asset] }
    else if (url.pathname === '/admin/aigc/video/task/list') data = { rows: [], total: 0 }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
      requireVideoIntent: true, generationWatch: false, videoBatchMaxItems: 4 } },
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
  const agent = await ctx.agentLoop.create(SessionId('coordinate-boundary'), { provider: 'mock', model: 'mock' }, { cwd })
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: instruction }] }))
  await agent.whenIdle()
  const state = paidVideoIntent.stateSchema.parse(ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`coordinate-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  const check = async (include: number[]) => {
    const video_previews: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }[] = []
    for (const id of include) {
      const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: cwd })
      expect(result.isError).toBe(false)
      const value: unknown = result.value
      if (!value || typeof value !== 'object' || !('preview_path' in value) || typeof value.preview_path !== 'string'
        || !('idempotencyKey' in value) || typeof value.idempotencyKey !== 'string') throw new Error('Missing generated preview')
      video_previews.push({ preview_path: value.preview_path, idempotency_key: value.idempotencyKey,
        estimated_cost_cny: quote, estimate_basis: 'fixture' })
    }
    const proposal = { operation: 'generate', script_id: scriptId, include, exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const value: unknown = result.value
    const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    return { result, submit, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  return { sent, state, check, ledger, ask }
}

it.each(['把第8集的分镜一口气都生成视频。', '请把第八集的分镜一鼓作气全部生成视频。'])(
  'MED-503 keeps the whole episode and charges each original key once for a production adverb: %s', async (instruction) => {
    const fixture = await task(instruction)
    const attempt = await fixture.check(episodeCards)
    expect(fixture.state.board).toMatchObject({ mode: 'execute', source: fixture.state.messageId,
      objects: { points: [{ values: [8], unit: 'episode', negative: false, whole: true }], counts: [] } })
    expect(attempt.result.isError).toBe(false)
    expect(attempt.result.value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
    expect(attempt.result.value).not.toHaveProperty('actions.exclude')
    expect(attempt.result.value).toMatchObject({ put_sent: false,
      actions: { operation: 'generate', script_id: scriptId, include: episodeCards },
      selection: { idempotency_keys: attempt.keys },
      items: attempt.keys.map((idempotency_key, index) => ({
        storyboard_id: episodeCards[index], idempotency_key, status: 'covered',
      })),
    })
    expect(new Set(attempt.keys).size).toBe(2)
    expect(fixture.sent).toEqual([])
    expect(await fixture.ledger.records()).toEqual([])
    for (const replayed of [false, true]) {
      expect(await attempt.submit()).toMatchObject({ isError: false, value: {
        results: attempt.keys.map(idempotency_key => ({ idempotency_key, put_sent: !replayed, replayed })),
      } })
      expect(fixture.sent.toSorted()).toEqual(episodeCards.toSorted())
      expect(await fixture.ledger.records()).toHaveLength(2)
      for (const [index, key] of attempt.keys.entries()) {
        expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, video_storyboard_id: episodeCards[index],
          outcome: 'accepted', quoted_amount: quote, quote_unit: 'CNY' })
      }
    }
    expect(fixture.ask).not.toHaveBeenCalled()
  },
)

it('submits the unchanged original selection and never resends its checked keys', async () => {
  const fixture = await task('把第八集的分镜都生成视频。')
  const attempt = await fixture.check(episodeCards)
  expect(attempt.result.value).toHaveProperty('actions.checked_ref')
  expect(attempt.result.value).toMatchObject({ put_sent: false, actions: { include: episodeCards } })
  const submitted = await attempt.submit()
  expect(submitted).toMatchObject({ isError: false, value: { results: attempt.keys.map(idempotency_key => ({
    idempotency_key, put_sent: true,
  })) } })
  const repeated = await attempt.submit()
  expect(repeated).toMatchObject({ isError: false, value: { results: attempt.keys.map(idempotency_key => ({
    idempotency_key, put_sent: false, replayed: true,
  })) } })
  expect(fixture.sent.toSorted()).toEqual(episodeCards.toSorted())
  expect(await fixture.ledger.records()).toHaveLength(2)
  for (const [index, key] of attempt.keys.entries()) {
    expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, outcome: 'accepted',
      video_storyboard_id: episodeCards[index], quoted_amount: quote, quote_unit: 'CNY' })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  { instruction: '把第8集的分镜一口气都生成视频。', cards: [otherCard] },
  { instruction: '把第8集的分镜先做一个。', cards: episodeCards },
  { instruction: '把第8集第一包生成视频。', cards: [24] },
  { instruction: '把五六集的分镜都生成视频。', cards: episodeCards },
  { instruction: '把第8集的分镜只要一半生成视频。', cards: episodeCards },
  { instruction: '把第8集的分镜一包夜景都生成视频。', cards: episodeCards },
  { instruction: '把第8集的分镜一组夜景都生成视频。', cards: episodeCards },
  { instruction: '把第8集的分镜一换场景就都生成视频。', cards: episodeCards },
  { instruction: '把第8集的分镜一律只预览，暂停生成。', cards: episodeCards },
  { instruction: '如果有报价，才把第8集的分镜一口气都生成视频。', cards: episodeCards },
])('does not enlarge an unverified selection: $instruction / $cards', async ({ instruction, cards }) => {
  const fixture = await task(instruction)
  const attempt = await fixture.check(cards)
  await attempt.submit()
  expect(attempt.result.value).not.toHaveProperty('actions.checked_ref')
  expect(attempt.result.value).toHaveProperty('put_sent', false)
  expect(fixture.sent).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('keeps a recognized episode ceiling below even one original quote', async () => {
  const fixture = await task('把第8集的分镜都生成视频，本集预算最多0.25元。')
  const attempt = await fixture.check(episodeCards)
  await attempt.submit()
  expect(fixture.state.board?.terms.episodeCeiling ?? fixture.state.boundary?.episodeCeiling).toBe(25)
  expect(attempt.result.value).not.toHaveProperty('actions.checked_ref')
  expect(fixture.sent).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  ['《一千零一夜》第八集', '《1001夜》第8集'],
  ['第八集第一包', '第8集第1包'],
  ['五六集', '五六集'],
  ['预算一百元', '预算100元'],
  ['预算零点二五元', '预算零点二五元'],
  ['第8集的分镜一包夜景都生成视频', '第8集的分镜1包夜景都生成视频'],
  ['第8集的分镜一组夜景都生成视频', '第8集的分镜1组夜景都生成视频'],
  ['第8集的分镜一半都生成视频', '第8集的分镜1半都生成视频'],
  ['第8集到第九集的分镜一并都生成视频', '第8集到第9集的分镜1并都生成视频'],
  ['第8集和第9集的分镜一并都生成视频', '第8集和第9集的分镜1并都生成视频'],
  ['第8集的分镜留给同事一并都生成视频', '第8集的分镜留给同事1并都生成视频'],
  ['把第8集的正片一并都生成视频', '把第8集的正片1并都生成视频'],
  ['把第8集和第9集的第一包分镜一并都生成视频', '把第8集和第9集的第1包分镜1并都生成视频'],
  ['第8集第一包分镜一并都生成视频', '第8集第1包分镜1并都生成视频'],
  ['第8集的分镜一并都核对', '第8集的分镜1并都核对'],
  ['第8集的分镜一并都生成视频标题', '第8集的分镜1并都生成视频标题'],
  ['第8集的分镜都生成视频', '第8集的分镜都生成视频'],
  ['第8集的分镜一万元都生成视频', '第8集的分镜1万元都生成视频'],
])('does not change normalization of explicit counts, titles or limits: %s', (instruction, normalized) => {
  expect(productionInstruction(instruction)).toBe(normalized)
})
