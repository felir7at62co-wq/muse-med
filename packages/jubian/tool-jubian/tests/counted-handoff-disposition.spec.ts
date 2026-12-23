import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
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
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import { boardRequest, countedVideoHandoff } from '../src/board-intent.ts'
import * as Jubian from '../src/index.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 702
const include = [82, 41]
const actions = { operation: 'generate', script_id: scriptId, include }
const baseUrl = 'https://handoff.invalid'

function storyboardTransport() {
  const model = { modelId: 'happywan', platformId: 'YU_DIAN', standardId: 11, videoStandardId: 91,
    modelGenerationTypeId: 7, genType: 3, duration: 8, genNum: 1, ratio: '9:16', resolution: '480p',
    materialList: [], backupModelList: [] }
  const asset = { id: 37, scriptId, name: '庭院', assetUrl: baseUrl + '/yard.png' }
  const rows = include.map((id, sortOrder) => ({
    id, scriptId, sortOrder, episodeId: 808, episodeCount: 8, storyboardName: 'EP08-P' + String(sortOrder + 1), isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: '@[庭院](yard) ' + (sortOrder ? '落叶随风飘落。' : '屋檐下雨滴落下。') }),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: 'yard-image', materialKey: 'yard',
      materialType: 'image', materialUrl: asset.assetUrl, fileName: asset.name, sortOrder: 1 }],
  }))
  const reads = new Map<string, unknown>([
    ['/aigc/storyboard/list', { rows, total: rows.length, hasMore: false }],
    ['/admin/aigc/video/task/list', { rows: [], total: 0 }],
    ['/model/charge/getSelectList', [{ ...model, id: model.standardId, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]],
    ['/aigc/asset/37', asset],
    ['/aigc/material/list', { total: 1, rows: [{ ...asset, assetId: asset.id, hsAssetId: 'yard-image',
      assetName: asset.name, hsAssetStatus: 'Active', isUsed: 1 }] }],
  ])
  for (const row of rows) reads.set('/aigc/storyboard/' + String(row.id), row)
  const sent: number[] = []
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected service')
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard' && typeof init.body === 'string') {
      const order = z.object({ id: z.number(), isGenerate: z.literal(1) }).parse(JSON.parse(init.body))
      sent.push(order.id)
      return Response.json({ code: 200, data: 1 })
    }
    if (!reads.has(url.pathname)) throw new Error('Unexpected route ' + url.pathname)
    return Response.json({ code: 200, data: reads.get(url.pathname) })
  })
  onTestFinished(() => { transport.mockRestore() })
  return sent
}

async function countedTask(instruction: string) {
  const project = await mkdtemp(join(tmpdir(), 'counted-video-'))
  const ledgerRoot = join(project, 'ledger')
  vi.stubEnv('DSH_HOME', project)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(project, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(project, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1,
    projects: { [scriptId]: { unit: 'CNY', limit: '1.00', estimates: { storyboard_native_submit: '0.50' } } } }))
  const sent = storyboardTransport()
  const { ctx } = await configurationFixture({ hmr: false, builtins: {
    credentials: MemoryCredentials, prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, jubian: Jubian,
  }, rows: [
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
    { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true } },
  ] })
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 4 }, () => textResponse('OK'))))
  const agent = await ctx.agentLoop.create(SessionId('counted-video'), { provider: 'mock', model: 'mock' }, { cwd: project })
  const projection = await ctx.sessionProjections.register(paidVideoIntent)
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    return projection.stateOf(agent.session)
  }
  const state = await say(instruction)
  let calls = 0
  const invoke = (method: string, args: Record<string, unknown>) => executeToolFixture(ctx, { name: 'jubian_storyboard',
    callId: ToolCallId('counted-' + String(++calls)), agent, arguments: { method, ...args }, signal: new AbortController().signal })
  const video_previews: { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }[] = []
  for (const storyboard_id of include) {
    const frozen = await invoke('prepare_video', { storyboard_id, project_dir: project })
    expect(frozen.isError, JSON.stringify(frozen.content)).toBe(false)
    const card = z.object({ preview_path: z.string(), idempotencyKey: z.string() }).parse(frozen.value)
    video_previews.push({ preview_path: card.preview_path, idempotency_key: card.idempotencyKey,
      estimated_cost_cny: '0.50', estimate_basis: 'fixture' })
  }
  const checked = await invoke('check_video_scope', { video_previews, actions })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
  const ledger = new JubianLedger({ root: ledgerRoot })
  expect(sent).toEqual([])
  expect(await ledger.records()).toEqual([])
  const submit = (proposal: unknown, previews = video_previews) =>
    invoke('submit_video_batch', { video_previews: previews, actions: proposal })
  return { state, say, checked, submit, video_previews, sent, ledger }
}

const fronted = '第8集的两包视频先交给你制作。'
const trailing = '第8集的两包先交给你制作视频。'

function checkedActions(task: Awaited<ReturnType<typeof countedTask>>) {
  const { value, content } = task.checked
  const keys = task.video_previews.map(item => item.idempotency_key)
  expect(value, JSON.stringify(content)).toMatchObject({ put_sent: false, actions, selection: { idempotency_keys: keys },
    items: keys.map((idempotency_key, index) => ({ storyboard_id: include[index], idempotency_key, status: 'covered' })) })
  expect(value).toHaveProperty('actions.checked_ref', expect.stringMatching(/^[a-f0-9]{64}$/u))
  if (!value || typeof value !== 'object' || !('actions' in value)) throw new Error('Missing original receipt')
  return value.actions
}

it.each([fronted, trailing, '第8集的两包成片现在交由Muse负责生成，剪辑交给同事。',
  '第8集的两包视频先交给你拍摄。', '第8集的两包视频由你来拍摄。'])(
  'MED-467 keeps both original keys through a production handoff and replay: %s', async (text) => {
    const task = await countedTask(text)
    const receipt = checkedActions(task)
    expect(task.state.board).toMatchObject({ mode: 'execute', source: task.state.messageId, numberedInventory: true, objects: {
      points: [{ unit: 'episode', values: [8], negative: false, whole: true }], counts: [{ unit: 'selected', value: 2 }],
    } })
    for (const replayed of [false, true]) {
      const result = await task.submit(receipt)
      expect(result.value, JSON.stringify(result.content)).toMatchObject({
        results: task.video_previews.map(({ idempotency_key }) => ({ idempotency_key, put_sent: !replayed, replayed })),
      })
      expect(task.sent.toSorted()).toEqual(include.toSorted())
      const records = await task.ledger.records()
      expect(records).toHaveLength(2)
      for (const [index, card] of task.video_previews.entries()) {
        expect(records.find(record => record.idempotency_key === card.idempotency_key)).toMatchObject({
          video_storyboard_id: include[index], outcome: 'accepted', quoted_amount: '0.50', quote_unit: 'CNY',
        })
      }
    }
  })

it.each([
  ['第8集的2包视频先交给你制作', '先第8集的2包视频你来制作', true],
  ['第8集的2包视频仅限由你制作', '第8集的2包视频仅限你来制作', false],
  ['第8集的2包先交给你制作视频', '先第8集的2包你来制作视频', false],
  ['第8集的2包视频先交给你生成视频', '先第8集的2包视频你来生成视频', false],
])('MED-480 distinguishes a complete fronted handoff from a request rewrite: %s', (clause, request, direct) => {
  expect(countedVideoHandoff(clause)).toBe(request)
  expect(countedVideoHandoff(clause, 'direct')).toBe(direct ? request : undefined)
})

it('MED-467 keeps the original projection request for a fronted video object', () => {
  expect(countedVideoHandoff('第8集的2包视频先交给你制作')).toBe('先第8集的2包视频你来制作')
})

it.each([
  ['第8集的2包视频仅限由你制作', '第8集的2包视频仅限你来制作'],
  ['第8集的2包交给你的制作团队剪视频', undefined],
  ['第8集的2包交给你做后期视频剪辑', undefined],
  ['请给第8集的2包出图', undefined],
  ['第8集的0包交给你制作视频', undefined],
])('MED-467 distinguishes assignment facts from a video order: %s', (clause, recipient) => {
  expect(countedVideoHandoff(clause)).toBe(recipient)
  expect(boardRequest(clause, 'operator', { round: null })).toBeUndefined()
})

it.each([
  ['第8集的两包夜景视频先交给你制作。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作夜景。', 'scope_unresolved'],
  ['第8集的两包视频先交给你只制作落叶的那包。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作再交给同事拍摄。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作并提交。', 'scope_unresolved'],
  ['第8集的两包视频先不要交给你制作。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，只选有落叶的那包。', 'scope_unresolved'],
  ['第8集的两包视频仅限由你制作。', 'scope_unresolved'],
  ['第8集的两包视频仅限先交给你制作。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作吗？', 'scope_unresolved'],
  ['第8集的两包视频先交给你出。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，报价多少？', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，报价合适再下单。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，等我看完预览再做。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，先不要执行。', 'scope_unresolved'],
  ['第8集的两包视频交给同事制作，后期剪辑交给你。', 'scope_unresolved'],
  ['第8集的两包交给你做后期视频剪辑。', 'scope_unresolved'],
  ['请你转告同事“第8集的两包视频先交给你制作”。', 'scope_unresolved'],
  ['第8集的三包视频先交给你制作。', 'inventory_unverified'],
  ['第9集的两包视频先交给你制作。', 'inventory_unverified'],
  ['第8集的两包视频先交给你制作，第二包不要做。', 'scope_unresolved'],
  ['第8集的两包视频先交给你制作，本集最多0.99元。', undefined],
])('MED-467 cannot use an incomplete or restricted handoff to pay for two cards: %s', async (text, reason) => {
  const task = await countedTask(text)
  expect(task.checked.value, JSON.stringify(task.checked.content)).toMatchObject({ put_sent: false,
    items: include.map(storyboard_id => ({ storyboard_id, status: reason ? 'not_covered' : 'unavailable' })),
    ...(reason ? { scope_recovery: { reason, grants_approval: false } } : {}),
  })
  expect(task.checked.value).not.toHaveProperty('actions')
  expect((await task.submit(actions)).isError).toBe(true)
  expect(task.sent).toEqual([])
  expect(await task.ledger.records()).toEqual([])
})

it('MED-467 rejects swapped original card keys before any reservation', async () => {
  const task = await countedTask(fronted)
  const receipt = checkedActions(task)
  const [first, second] = task.video_previews
  if (!first || !second) throw new Error('Missing card pair')
  expect(first.idempotency_key).not.toBe(second.idempotency_key)
  const swapped = [{ ...first, idempotency_key: second.idempotency_key }, { ...second, idempotency_key: first.idempotency_key }]
  expect((await task.submit(receipt, swapped)).isError).toBe(true)
  expect(task.sent).toEqual([])
  expect(await task.ledger.records()).toEqual([])
})

it.each([
  ['先暂停制作。', '进度怎样了？'],
  ['拍摄改交给同事，你只做剪辑。'],
  ['本批预算改为0.99元。'],
])('MED-467 invalidates the original two-card receipt after %s', async (...changes) => {
  const task = await countedTask(fronted)
  const receipt = checkedActions(task)
  for (const text of changes) await task.say(text)
  expect((await task.submit(receipt)).isError).toBe(true)
  expect(task.sent).toEqual([])
  expect(await task.ledger.records()).toEqual([])
})
