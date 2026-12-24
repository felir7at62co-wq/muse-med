import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import * as Persist from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import Storage from '@deepseek-ai/dsh-storage'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import ProjectionCache from '../../../session/session-projection-cache/src/index.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const scriptId = 17
const cards = [92, 24]
const quote = '0.50'
const originals = [
  '场景：庭院。时间：白天。@[男主](lead)在石阶旁等待，无对白。',
  '场景：林间。时间：月夜。@[小猫](cat)在树下等待，无对白。',
] as const
const readbackSchema = z.object({
  storyboardId: z.number(),
  submission_ref: z.object({ preview_path: z.string(), idempotency_key: z.string() }),
})

type Readback = z.infer<typeof readbackSchema>

async function workspace(instruction: string, observe = false) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'prepare-guidance-'))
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
    videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1, materialList: [], backupModelList: [] }
  const assets = cards.map((id, index) => {
    const label = index ? '小猫' : '男主'
    return { id, scriptId, assetId: id, hsAssetId: `asset-${id}`, assetUrl: `https://fixtures.invalid/${id}.png`,
      name: label, assetName: label, hsAssetStatus: 'Active', isUsed: 1 }
  })
  const rows = cards.map((id, sortOrder) => ({
    id, scriptId, episodeId: 308, episodeCount: 8, sortOrder, storyboardName: `EP08-P${sortOrder + 1}`, isGenerate: 0,
    modelConfig: JSON.stringify({ ...model, prompt: originals[sortOrder] }),
    storyboardMaterialList: [{ materialAssetId: id, assetId: `asset-${id}`, fileName: sortOrder ? '小猫' : '男主',
      materialKey: sortOrder ? 'cat' : 'lead', materialType: 'image', materialUrl: `https://fixtures.invalid/${id}.png`, sortOrder: 1 }],
  }))
  const writes: { id: number; prompt: string }[] = []
  const baseUrl = 'https://prepare-guidance.invalid'
  const task = { id: 620, scriptId, storyboardId: 92, episodeId: 308, taskType: 1, taskStatus: 'succeeded' }
  const media = 'https://jubian-aigc.tos-cn-beijing.volces.com/offline/fixture.mp4'
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('External traffic forbidden')
    let data: unknown
    if (init?.method === 'PUT' && url.pathname === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected native JSON submission')
      const { id, modelConfig } = z.object({
        id: z.number(), scriptId: z.literal(scriptId), isGenerate: z.literal(1),
        modelConfig: z.string(), storyboardMaterialList: z.array(z.unknown()),
      }).parse(JSON.parse(init.body))
      const { prompt } = z.object({ prompt: z.string() }).parse(JSON.parse(modelConfig))
      writes.push({ id, prompt })
      data = 1
    } else if (url.pathname === '/aigc/storyboard/list') data = { rows, total: rows.length, hasMore: false }
    else if (url.pathname === '/aigc/episode/list') data = { rows: [{ id: 308, scriptId, episodeCount: 8 }], total: 1 }
    else if (url.pathname.startsWith('/aigc/storyboard/byStoryboard/')) data = observe ? [task] : { rows: [], total: 0 }
    else if (url.pathname.startsWith('/aigc/storyboard/')) data = rows.find(row => url.pathname === `/aigc/storyboard/${row.id}`)
    else if (url.pathname === '/model/charge/getSelectList') data = [{ ...model, id: 11, genTypes: [{ id: 7, type: 3 }],
      videoStandards: [{ id: 91, ratio: model.ratio, resolution: model.resolution, genNum: 1 }] }]
    else if (url.pathname.startsWith('/aigc/asset/')) data = assets.find(asset => url.pathname === `/aigc/asset/${asset.id}`)
    else if (url.pathname === '/aigc/material/list') data = { total: assets.length, rows: assets }
    else if (url.pathname === '/admin/aigc/video/task/list') data = observe ? { rows: [task], total: 1 } : { rows: [], total: 0 }
    else if (observe && url.pathname === '/admin/aigc/video/task/620') data = task
    else if (observe && url.pathname === '/admin/aigc/video/task/sub/list') data = { total: 1, rows: [{
      id: 701, aigcVideoTaskId: task.id, scriptId, storyboardId: 92, episodeId: 308, taskStatus: 'succeeded',
      resultList: [{ firstResultId: 801, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: media,
        lastTaskType: 1, lastResultStatus: 'succeeded', lastTosVideoUrl: media, hdCount: 0 }],
    }] }
    else throw new Error('Unexpected fixture request: ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const ask = vi.fn(async () => { throw new Error('Unexpected user question') })
  const sessionId = SessionId('hd-checkpoint-546')
  const mount = async (resume = false) => {
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'storage', name: 'cordis:storage' },
      { id: 'json', name: 'cordis:json', config: { root: join(cwd, 'storage') } },
      { id: 'domain', name: 'cordis:domain', config: { backend: 'json' } },
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, workspaceSecrets: false, ledgerRoot,
        requireVideoIntent: true, generationWatch: false, generationWatchRoot: join(cwd, 'watch'), videoBatchMaxItems: 4 } },
    ], builtins: { storage: Storage, json: JsonStorage, domain: StorageDomain,
      prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, jubian: Jubian } })
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(Persist, { root: join(cwd, 'sessions'), compression: 'none' })
    await ctx.plugin(ProjectionCache, { writeEveryEvents: 200, writeIntervalMs: 5000 })
    await ctx.plugin(AgentLoop, { agents: [] })
    const read = toolCallResponse('observed-source', 'jubian_video', { method: 'sources', script_id: scriptId, storyboard_id: 92 })
    ctx.llm.registerAdapter(['mock'], new MockAdapter([observe && !resume ? read : textResponse('OK'), textResponse('OK')]))
    ctx.provide('userQuestions', { ask })
    const agent = resume ? (await ctx.agents.resume({ resumeSessionId: sessionId })).agent
      : await ctx.agentLoop.create(sessionId, { provider: 'mock', model: 'mock' }, { cwd })
    return { ctx, agent }
  }
  let host = await mount()
  onTestFinished(async () => { await host.ctx.fiber.dispose() })
  const tell = async (text: string) => {
    host.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
    await host.agent.whenIdle()
  }
  await tell(instruction)
  const snapshot = () => host.ctx.sessionProjections.checkpoint(host.agent.session).jubianUpscaleIntent
  const restart = async () => {
    const previous = host.agent.session
    expect(previous.snapshotEvents().filter(event => event.type === 'turn/end').at(-1)?.data.reason.kind).toBe('completed')
    const before = snapshot()
    await host.ctx.sessions.flush(previous)
    await host.ctx.sessionProjectionCache.write(previous)
    const path = join(cwd, 'storage', 'session_projcache', 'sessions', sessionId + '.json')
    const cache = z.object({
      record: z.object({ rows: z.object({ jubianUpscaleIntent: z.unknown() }) }),
    }).parse(JSON.parse(await readFile(path, 'utf8')))
    expect(cache.record.rows.jubianUpscaleIntent).toStrictEqual(before)
    await host.ctx.fiber.dispose()
    host = await mount(true)
    expect(host.agent.session).not.toBe(previous)
    const events = host.agent.session.snapshotEvents()
    const prepared = Session.create(sessionId, events, previous.header, previous.inheritedEventCount)
    const hydrate = vi.spyOn(host.ctx.sessionProjections, 'hydrate')
    host.ctx.sessionProjectionCache.hydratePrepared(prepared, events)
    expect(hydrate).toHaveBeenCalledTimes(1)
    expect(hydrate.mock.calls[0]?.[1].jubianUpscaleIntent).toStrictEqual(before)
    hydrate.mockRestore()
    expect(host.ctx.sessionProjections.checkpoint(prepared).jubianUpscaleIntent).toStrictEqual(snapshot())
    expect(snapshot()).toStrictEqual({ ...before, seq: host.agent.session.snapshotEvents().at(-1)?.seq })
  }
  let calls = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(host.ctx, { callId: ToolCallId(`guidance-${++calls}`),
    name: 'jubian_storyboard', arguments: args, agent: host.agent, signal: new AbortController().signal })
  const prepare = async (id: number, directory = cwd) => {
    const result = await invoke({ method: 'prepare_video', storyboard_id: id, project_dir: directory })
    expect(result.isError).toBe(false)
    const receipt = readbackSchema.parse(result.value)
    expect(receipt.storyboardId).toBe(id)
    expect(result.value).toHaveProperty('idempotencyKey', receipt.submission_ref.idempotency_key)
    expect(result.value).toHaveProperty('preview_path', receipt.submission_ref.preview_path)
    return receipt
  }
  const check = async (readbacks: Readback[]) => {
    const video_previews = readbacks.map(receipt => ({ ...receipt.submission_ref, estimated_cost_cny: quote, estimate_basis: 'fixture' }))
    const proposal = { operation: 'generate', script_id: scriptId, include: readbacks.map(receipt => receipt.storyboardId), exclude: [] }
    const result = await invoke({ method: 'check_video_scope', video_previews, actions: proposal })
    const value: unknown = result.value
    const actions = value && typeof value === 'object' && 'actions' in value ? value.actions : undefined
    const submit = () => invoke({ method: 'submit_video_batch', video_previews, actions: actions ?? proposal })
    return { result, submit, keys: video_previews.map(preview => preview.idempotency_key) }
  }
  return { prepare, check, restart, ledger, writes, ask, tell, snapshot }
}

it('MED-546 checkpoints an ordinary completed video turn and replays the original keys after resume', async () => {
  const fixture = await workspace('把第8集的两包生成视频。')
  const previews = [await fixture.prepare(92), await fixture.prepare(24)]
  await fixture.restart()
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
  const batch = await fixture.check(previews)
  expect(batch.result.value).toHaveProperty('actions.checked_ref')
  for (const replayed of [false, true]) {
    if (replayed) await fixture.restart()
    const current = replayed ? await fixture.check(previews) : batch
    expect(current.keys).toEqual(batch.keys)
    expect((await current.submit()).value).toMatchObject({ results: batch.keys.map(idempotency_key => ({
      idempotency_key, replayed, put_sent: !replayed, outcome: 'accepted',
    })) })
    expect(fixture.writes.toSorted((left, right) => right.id - left.id))
      .toEqual(cards.map((id, index) => ({ id, prompt: originals[index] })))
    expect(await fixture.ledger.records()).toHaveLength(2)
    for (const key of batch.keys) expect(await fixture.ledger.find(key)).toMatchObject({ outcome: 'accepted', quoted_amount: quote })
  }
  expect(fixture.ask).not.toHaveBeenCalled()
})

it('MED-546 retains a pause after a completed turn and refuses the previously checked previews', async () => {
  const fixture = await workspace('把第8集的两包生成视频。')
  const ready = await fixture.check([await fixture.prepare(92), await fixture.prepare(24)])
  expect(ready.result.value).toHaveProperty('actions.checked_ref')
  await fixture.tell('全部暂停，不再提交。')
  await fixture.restart()
  expect((await ready.submit()).isError).toBe(true)
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-546 keeps an explicit HD choice through a closed turn with the project supplied', async () => {
  const fixture = await workspace('生成项目17的第13到14集的视频，全部转高清。')
  expect(fixture.snapshot()?.val).toMatchObject({ choice: { project: 17, output: true } })
  await fixture.restart()
  await fixture.tell('全部暂停，不再提交。')
  expect(fixture.snapshot()?.val).toMatchObject({ choice: null })
  await fixture.restart()
})

it('MED-546 keeps observed sources separate from submitted orders across a narrower HD assignment', async () => {
  const fixture = await workspace('生成项目17的第8到9集的视频，全部转高清。', true)
  expect(fixture.snapshot()?.val).toMatchObject({ seen: [{ task: 620, card: 92 }] })
  await fixture.restart()
  await fixture.tell('第9集我自己转高清。')
  const reduced = fixture.snapshot()?.val
  expect(reduced).toMatchObject({ choice: { slots: [{ episodes: [8] }] }, seen: [{ task: 620, card: 92 }] })
  expect(reduced).not.toHaveProperty('choice.submitted')
  await fixture.restart()
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it.each([
  ['生成第13到14集的视频，全部转高清。', { output: true, slots: [{ episodes: [13, 14], packs: [] }] }],
  ['请把第13集和第14集的原片转高清。', { slots: [{ episodes: [13, 14], packs: [] }] }],
  ['把第12集原任务630的原结果955转高清。', { slots: [{ episodes: [12], packs: [], task: 630, result: 955 }] }],
] as const)('MED-555 restores the original HD scope without inventing a project for %s', async (instruction, selection) => {
  const fixture = await workspace(instruction)
  expect(fixture.snapshot()?.val).toMatchObject({ choice: selection })
  await fixture.restart()
  expect(fixture.snapshot()?.val).not.toHaveProperty('choice.project')
  await fixture.tell('全部暂停，不再提交。')
  expect(fixture.snapshot()?.val).toMatchObject({ choice: null })
  await fixture.restart()
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-555 refuses a checked generation after a project change across a cold start', async () => {
  const fixture = await workspace('生成第8集的视频，全部转高清。')
  const ready = await fixture.check([await fixture.prepare(92), await fixture.prepare(24)])
  expect(ready.result.value).toHaveProperty('actions.checked_ref')
  await fixture.restart()
  const { cwd } = z.object({ cwd: z.string() }).parse(fixture.snapshot()?.val)
  expect(cwd).toMatch(/^.+prepare-guidance-[^\\/]+$/u)
  expect(await realpath(join(cwd, '..'))).toBe(await realpath(tmpdir()))
  await writeFile(join(cwd, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId + 1 }))
  const refused = await ready.submit()
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused.content)).toContain('project_config.json 的 jubian_script_id 与目标剧变项目不符')
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})

it('MED-555 preserves the explicit project and the original task without inferring a result', async () => {
  const fixture = await workspace('剧变项目17，把第12集原任务630转高清。')
  expect(fixture.snapshot()?.val).toMatchObject({ choice: { project: 17, slots: [{ episodes: [12], task: 630 }] } })
  await fixture.restart()
  expect(fixture.snapshot()?.val).not.toHaveProperty('choice.slots.0.result')
  expect(fixture.writes).toEqual([])
  expect(await fixture.ledger.records()).toEqual([])
})
