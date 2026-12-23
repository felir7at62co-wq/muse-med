import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persist from '@deepseek-ai/dsh-session-persistence-jsonl'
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
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 17
const request = '请生成第8到10集视频。'
const revision = (part: string) => `改一下范围，${part}，第8和10集剩下的都不要做。`
const originalCards = [92, 24]
const retainedCards = [192, 124]
const budget = '0.50'

async function task(initial?: string) {
  const cwd = await mkdtemp(join(tmpdir(), 'narrowed-episodes-'))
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
  const rows = [8, 9, 10].flatMap((episode, episodeIndex) => originalCards.map((id, orderIndex) => ({
    id: id + episodeIndex * 100, scriptId, episodeId: 300 + episode, episodeCount: episode, sortOrder: orderIndex,
    storyboardName: `EP${String(episode).padStart(2, '0')}-P${orderIndex + 1}`, isGenerate: 0, modelConfig: JSON.stringify(model),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
      materialType: 'image', materialUrl: image, sortOrder: 1 }],
  })))
  const sent: number[] = []
  const baseUrl = 'https://narrowed-episodes.invalid'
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
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
        requireVideoIntent: true, generationWatch: false, videoBatchMaxItems: 4 } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persist, { root: join(cwd, 'sessions'), compression: 'none' })
    await ctx.plugin(AgentLoop, { agents: [] })
    ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 6 }, () => textResponse('OK'))))
    ctx.provide('userQuestions', { ask })
    const session = SessionId('narrowed-episodes')
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: session })).agent
      : await ctx.agentLoop.create(session, { provider: 'mock', model: 'mock' }, { cwd })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const restart = async () => {
    const previous = host.agent.session
    await host.ctx.sessions.flush(previous)
    await host.ctx.fiber.dispose()
    host = await mount(true)
    expect(host.agent.session).not.toBe(previous)
  }
  const say = async (text: string) => {
    host.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await host.agent.whenIdle()
  }
  const scope = () => paidVideoIntent.stateSchema.parse(
    host.ctx.sessionProjections.checkpoint(host.agent.session).jubianPaidVideoIntent?.val,
  )
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId(`narrowed-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  if (initial) await say(initial)
  const previews = new Map<number, { preview_path: string; idempotency_key: string; estimated_cost_cny: string; estimate_basis: string }>()
  const prepare = async (ids: readonly number[]) => {
    for (const id of ids) {
      const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: cwd })
      expect(result.isError).toBe(false)
      const value: unknown = result.value
      if (!value || typeof value !== 'object' || !('preview_path' in value) || typeof value.preview_path !== 'string'
        || !('idempotencyKey' in value) || typeof value.idempotencyKey !== 'string') throw new Error('Missing generated preview')
      previews.set(id, { preview_path: value.preview_path, idempotency_key: value.idempotencyKey,
        estimated_cost_cny: budget, estimate_basis: 'fixture' })
    }
  }
  const check = async (include: number[]) => {
    const video_previews = include.map((id) => {
      const preview = previews.get(id)
      if (!preview) throw new Error(`No original preview for storyboard ${id}`)
      return preview
    })
    const proposal = { operation: 'generate', script_id: scriptId, include, exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const value: unknown = result.value
    const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    return { result, submit, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  return { sent, prepare, check, scope, restart, say, ledger, ask }
}

async function expectPaid(fixture: Awaited<ReturnType<typeof task>>, ids: number[], keys: string[]) {
  const records = await fixture.ledger.records()
  expect(fixture.sent.toSorted((left, right) => left - right)).toEqual(ids.toSorted((left, right) => left - right))
  expect(records).toHaveLength(ids.length)
  for (const [index, key] of keys.entries()) {
    expect(await fixture.ledger.find(key)).toMatchObject({ idempotency_key: key, script_id: scriptId, outcome: 'accepted',
      video_storyboard_id: ids[index], quoted_amount: budget, quote_unit: 'CNY' })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
}

it.each(['生成第9集的视频', '只做第9集视频', '第9集只做视频', '只做第9集的视频'])(
  'preserves only the expressly retained episode and its original keys: %s', async (part) => {
    const fixture = await task(request)
    const original = fixture.scope()
    expect(original.grant).toMatchObject({ kind: 'episodes', first: 8, last: 10 })
    await fixture.prepare([...originalCards, ...retainedCards])
    const previous = await fixture.check(originalCards)
    expect(previous.result.value).toHaveProperty('actions.checked_ref')
    await fixture.say(revision(part))
    await fixture.restart()
    expect((await previous.submit()).isError).toBe(true)
    await expectPaid(fixture, [], [])
    const current = fixture.scope()
    const ready = await fixture.check(retainedCards)
    const submitted = await ready.submit()
    await fixture.restart()
    const repeated = await ready.submit()
    await expectPaid(fixture, retainedCards, ready.keys)
    expect(submitted).toMatchObject({ isError: false, value: { results: ready.keys.map(idempotency_key => ({
      idempotency_key, put_sent: true,
    })) } })
    expect(repeated).toMatchObject({ isError: false, value: { results: ready.keys.map(idempotency_key => ({
      idempotency_key, put_sent: false, replayed: true,
    })) } })
    expect(current).toMatchObject({ scopeSourceId: original.messageId, excluded: [8, 10],
      boundary: { slices: [{ episode: 9, unit: 'episode', include: [], exclude: [] }] } })
    expect(ready.result.value).toMatchObject({ put_sent: false, actions: { include: retainedCards },
      selection: { idempotency_keys: ready.keys } })
  },
)

it.each([
  { label: 'generation relative clause', part: '第9集生成的视频' },
  { label: 'making relative clause', part: '第9集做的视频' },
  { label: 'other completed product', part: '第9集做的成片' },
  { label: 'existing cut only', part: '第9集只看现有成片' },
  { label: 'no explicit video object', part: '请制作第9集' },
  { label: 'competing action clauses', part: '', text: '改一下范围，请生成第9集视频，请生成第10集视频，第8集剩下的都不要做。' },
  { label: 'question', part: '第9集要不要生成视频？' },
  { label: 'negation', part: '第9集也不要生成视频' },
  { label: 'not originally assigned', part: '只做第9集视频', absent: true },
  { label: 'already paused', part: '只做第9集视频', paused: true },
  { label: 'new ceiling below each original quote', part: '只做第9集视频', ceiling: true },
])('does not pass an unrelated or unaffordable production proposal: $label', async ({ part, text, absent, paused, ceiling }) => {
  const fixture = await task(absent ? undefined : request)
  await fixture.prepare(retainedCards)
  if (paused) await fixture.say('全部暂停。')
  const change = text ?? revision(part)
  await fixture.say(ceiling ? change + '本集预算不超过0.25元。' : change)
  await fixture.restart()
  const denied = await fixture.check(retainedCards)
  await denied.submit()
  await expectPaid(fixture, [], [])
  expect(denied.result.value).not.toHaveProperty('actions.checked_ref')
  expect(denied.result.value).toHaveProperty('put_sent', false)
})
