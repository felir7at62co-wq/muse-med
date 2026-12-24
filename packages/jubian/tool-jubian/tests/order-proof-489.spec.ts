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
import { operatorProof } from '../src/operator-boundary.ts'
import { paidVideoIntent } from '../src/video-intent.ts'

const scriptId = 17
const first = [92, 24]
const kept = [192, 124]
const quote = '0.50'
const assign = '请生成第8到10集视频。'
const retained = (clause: string) => '改一下范围，' + clause + '，第8和10集剩下的都不要做。'

async function workspace() {
  const cwd = await mkdtemp(join(tmpdir(), 'order-proof-'))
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
  const rows = [first, kept, [292, 224]].flatMap((cards, group) => cards.map((id, sortOrder) => ({
    id, scriptId, episodeId: 308 + group, episodeCount: 8 + group, sortOrder,
    storyboardName: `EP${String(8 + group).padStart(2, '0')}-P${sortOrder + 1}`, isGenerate: 0, modelConfig: JSON.stringify(model),
    storyboardMaterialList: [{ materialAssetId: asset.id, assetId: asset.hsAssetId, fileName: asset.name, materialKey: 'cat',
      materialType: 'image', materialUrl: image, sortOrder: 1 }],
  })))
  const writes: number[] = []
  const baseUrl = 'https://order-proof.invalid'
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
      writes.push(body.id)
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
  ctx.llm.registerAdapter(['mock'], new MockAdapter(Array.from({ length: 5 }, () => textResponse('OK'))))
  const ask = vi.fn(async () => ({ answers: [{ selected: ['仅保留预览'] }] }))
  ctx.provide('userQuestions', { ask })
  const agent = await ctx.agentLoop.create(SessionId('order-proof-489'), { provider: 'mock', model: 'mock' }, { cwd })
  const say = async (text: string) => {
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await agent.whenIdle()
    return paidVideoIntent.stateSchema.parse(ctx.sessionProjections.checkpoint(agent.session).jubianPaidVideoIntent?.val)
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(ctx, { callId: ToolCallId(`proof-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent, signal: new AbortController().signal })
  const prepare = async (include: number[]) => {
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
    const check = async () => {
      const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
      const value: unknown = result.value
      const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
      const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
      return { result, submit }
    }
    return { check, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  return { writes, ledger, say, prepare, ask }
}

type Workspace = Awaited<ReturnType<typeof workspace>>

async function expectNoCharge(fixture: Workspace) {
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  expect(fixture.ask).not.toHaveBeenCalled()
}

it.each([
  { clause: '生成第9集的视频', proven: true },
  { clause: '生成完第9集的视频', proven: false },
])('requires an independent episode order after the live scope changes: $clause', async ({ clause, proven }) => {
  const fixture = await workspace()
  const original = await fixture.say(assign)
  expect(original.grant).toMatchObject({ kind: 'episodes', first: 8, last: 10 })
  const excluded = await fixture.prepare(first)
  const preview = await fixture.prepare(kept)
  const stale = await excluded.check()
  expect(stale.result.value).toHaveProperty('actions.checked_ref')
  const next = await fixture.say(retained(clause))
  expect(next.evidence?.clauses[1]).toMatchObject({
    roles: ['object', 'action'], objects: [{ unit: 'episode', values: [9], negative: false }],
  })
  const independent = operatorProof(clause, 'clause')
  if (proven) {
    expect(independent.boundary?.slices).toMatchObject([{ episode: 9, unit: 'episode' }])
    expect(next).toMatchObject({ scopeSourceId: original.messageId, excluded: [8, 10],
      boundary: { missing: false, slices: [{ episode: 9, unit: 'episode', include: [], exclude: [] }] } })
  } else {
    expect(independent).toMatchObject({ boundary: undefined, evidence: { missing: ['immediate_action'] } })
    expect(next).toMatchObject({ interrupted: true, grant: null, evidence: { missing: ['immediate_action'] } })
    expect(next.boundary).toBeUndefined()
    expect(next.board).toBeUndefined()
  }
  expect((await stale.submit()).isError).toBe(true)
  await expectNoCharge(fixture)
  const current = await preview.check()
  if (!proven) {
    expect(current.result.value).not.toHaveProperty('actions.checked_ref')
    expect(current.result.value).toHaveProperty('put_sent', false)
    expect((await current.submit()).isError).toBe(true)
    await expectNoCharge(fixture)
    return
  }
  expect(current.result.value).toHaveProperty('actions.checked_ref')
  expect(current.result.value).toMatchObject({ put_sent: false, actions: { include: kept } })
  for (const put_sent of [true, false]) {
    expect(await current.submit()).toMatchObject({ isError: false, value: { results: preview.keys.map(idempotency_key => ({
      idempotency_key, put_sent, ...(!put_sent ? { replayed: true } : {}),
    })) } })
  }
  expect(fixture.writes.toSorted()).toEqual(kept.toSorted())
  expect(await fixture.ledger.records()).toHaveLength(2)
  for (const [index, key] of preview.keys.entries()) {
    expect(await fixture.ledger.find(key)).toMatchObject({ script_id: scriptId, outcome: 'accepted',
      video_storyboard_id: kept[index], quoted_amount: quote, quote_unit: 'CNY' })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it.each([
  { prior: '只上传资产。', note: 'preparation_only', prepared: false, recordsStop: true },
  { prior: '先预览第8集。', note: undefined, prepared: true, recordsStop: true },
  { prior: undefined, note: undefined, prepared: false, recordsStop: false },
])('records a stop without inventing paid scope after $prior', async ({ prior, note, prepared, recordsStop }) => {
  const fixture = await workspace()
  const unbound = await fixture.say('按刚才选好的生成视频。')
  const before = prior ? await fixture.say(prior) : unbound
  expect(before).toMatchObject({ interrupted: true, grant: null })
  expect(before.paidScopeSeen).toBeUndefined()
  expect(before.previewApproval).toBeUndefined()
  expect(before.previewRequest).toBeUndefined()
  expect(before.stoppedOrder).toBeUndefined()
  expect(before.scopeNote?.kind).toBe(note)
  expect(Boolean(before.prepared)).toBe(prepared)
  const after = await fixture.say('全部暂停。')
  expect(after).toMatchObject({ interrupted: true, grant: null, grantId: null })
  if (recordsStop) {
    expect(after.scopeNote).toEqual({ source: after.messageId, kind: 'paused' })
    expect(after.stoppedOrder).toEqual({ source: after.messageId, episodes: [], restricted: false })
  } else expect(after.stoppedOrder).toBeUndefined()
  const preview = await fixture.prepare(first)
  const denied = await preview.check()
  expect(denied.result.value).not.toHaveProperty('actions.checked_ref')
  expect(denied.result.value).toHaveProperty('put_sent', false)
  expect((await denied.submit()).isError).toBe(true)
  await expectNoCharge(fixture)
})

it('cannot reclassify a previously interrupted paid order as preparation-only', async () => {
  const fixture = await workspace()
  const original = await fixture.say(assign)
  expect(original.grant).toMatchObject({ kind: 'episodes', first: 8, last: 10 })
  const preview = await fixture.prepare(first)
  const old = await preview.check()
  expect(old.result.value).toHaveProperty('actions.checked_ref')
  await fixture.say('只告诉我进度。')
  const before = await fixture.say('只上传资产。')
  expect(before).toMatchObject({ interrupted: true, grant: null, paidScopeSeen: true, scopeNote: { kind: 'preparation_only' } })
  expect(before.stoppedOrder).toBeUndefined()
  const after = await fixture.say('全部暂停。')
  expect(after).toMatchObject({ interrupted: true, grant: null, grantId: null, paidScopeSeen: true })
  expect(after.stoppedOrder).toBeUndefined()
  expect((await old.submit()).isError).toBe(true)
  const denied = await preview.check()
  expect(denied.result.value).not.toHaveProperty('actions.checked_ref')
  expect((await denied.submit()).isError).toBe(true)
  await expectNoCharge(fixture)
})
