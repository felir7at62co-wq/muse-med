import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { ToolCallId, createUserMessage, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalTools from '@deepseek-ai/dsh-tool-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import * as WorkspaceOwned from '../../../../apps/desktop-host/src/workspace-owned-storage.ts'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { bodyHash } from '../src/write.ts'

const scriptId = 17
const baseUrl = 'https://storyboards.invalid'
const model = { modelId: 'happywan', platformId: 'YU_DIAN', resolution: '480p' }
const image = 'https://images.invalid/lead.png'

async function fixture(instruction: string, dialogue = false, goalReplies?: ConstructorParameters<typeof MockAdapter>[0]) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'storyboard-receipts-'))
  const ledgerRoot = join(root, 'ledger')
  const ledger = new JubianLedger({ root: ledgerRoot })
  const calls: number[] = []
  const tasks: { id: number; storyboardId: number; taskType: number; scriptId: number; taskStatus: string }[] = []
  const children = new Map<number, Record<string, unknown>>()
  const cards = [401, 402, 403, 404, 405, 406, 501].map((id, index) => {
    const episodeCount = id === 501 ? 5 : 4
    const prompt = '@[Lead](lead) waits.' + (dialogue && index < 2 ? '\n【配音指令】\nLead：“回来了。”' : '')
    return { scriptId, id, episodeCount, episodeId: episodeCount + 40, sortOrder: index, isGenerate: 0,
      storyboardName: `EP0${episodeCount}-P${id % 100}`,
      modelConfig: JSON.stringify({ ...model, standardId: 11, genType: 3, modelGenerationTypeId: 7, videoStandardId: 91,
        duration: 8, ratio: '9:16', genNum: 1, materialList: [], backupModelList: [], prompt }),
      storyboardMaterialList: [{ materialAssetId: 31, assetId: 'asset-lead', fileName: 'Lead',
        materialKey: 'lead', materialType: 'image', materialUrl: image, sortOrder: 1 }] }
  })
  const ask = vi.fn(async () => { throw new Error('No approval supplied') })
  vi.stubEnv('DSH_HOME', root)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  })
  await mkdir(ledgerRoot)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId }))
  await writeFile(join(ledgerRoot, 'authorization.json'), JSON.stringify({ version: 1, projects: {
    [scriptId]: { limit: '10', unit: 'CNY', estimates: { storyboard_native_submit: '1' } } } }))
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== baseUrl) throw new Error('Unexpected destination')
    const path = url.pathname
    let data: unknown
    if (init?.method === 'PUT' && path === '/aigc/storyboard') {
      if (typeof init.body !== 'string') throw new Error('Expected a JSON storyboard body')
      const body = JSON.parse(init.body) as { id: number; isGenerate: number; storyboardMaterialList: unknown; modelConfig: string }
      if (body.isGenerate !== 1) throw new Error('Unexpected edit')
      calls.push(body.id)
      const task = { id: body.id + 1000, scriptId, storyboardId: body.id, taskType: 1, taskStatus: 'submit' }
      tasks.push(task)
      children.set(task.id, { ...task, id: task.id + 1000, aigcVideoTaskId: task.id,
        imageMaterials: body.storyboardMaterialList, modelConfig: body.modelConfig })
      data = 1
    } else if (path === '/admin/aigc/video/task/sub/list') {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON task query')
      const query = JSON.parse(init.body) as { aigcVideoTaskId: number | string }
      const child = children.get(Number(query.aigcVideoTaskId))
      data = child ? { rows: [child], total: 1 } : { rows: [], total: 0 }
    } else if (init?.method !== 'GET') throw new Error('Unexpected write')
    else if (path === '/aigc/episode/list') data = { rows: [{ id: 44, episodeCount: 4 }, { id: 45, episodeCount: 5 }], total: 2 }
    else if (path === '/aigc/storyboard/list') data = { rows: cards, total: cards.length }
    else if (path.startsWith('/aigc/storyboard/')) data = cards.find(card => path.endsWith(`/${card.id}`))
    else if (path === '/model/charge/getSelectList') data = [{ ...model, id: 11, standardId: 11, duration: 8,
      genTypes: [{ id: 7, type: 3 }], videoStandards: [{ id: 91, ratio: '9:16', resolution: model.resolution, genNum: 1 }] }]
    else if (path === '/aigc/asset/31') data = { id: 31, scriptId, assetUrl: image, name: 'Lead' }
    else if (path === '/aigc/material/list') data = { total: 1,
      rows: [{ id: 31, scriptId, assetId: 31, hsAssetId: 'asset-lead', assetUrl: image, assetName: 'Lead', hsAssetStatus: 'Active', isUsed: 1 }] }
    else if (path === '/admin/aigc/video/task/list') data = { rows: tasks, total: tasks.length }
    else if (path.startsWith('/admin/aigc/video/task/')) data = tasks.find(task => path.endsWith(`/${task.id}`))
    else throw new Error('Unexpected request: ' + path)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const mount = async (cold = false) => {
    const selection = { provider: 'mock', model: 'mock' }
    const { ctx } = await configurationFixture({ hmr: false, rows: [
      { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' }, { id: 'executor', name: 'cordis:executor' },
      { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline' } },
      { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
      { id: 'projections', name: 'cordis:projections' }, { id: 'agents', name: 'cordis:agents' },
      { id: 'persistence', name: 'cordis:persistence', config: { root: join(root, 'sessions'), compression: 'none' } },
      { id: 'loop', name: 'cordis:loop', config: { agents: [] } }, { id: 'controller', name: 'cordis:controller' },
      { id: 'jubian', name: 'cordis:jubian', config: { baseUrl, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true,
        generationWatch: true, sessionVideoSelection: true, defaultVideoModel: model, videoBatchMaxItems: 8, videoBatchConcurrency: 1,
        watchPollIntervalMs: 60_000, watchTimeoutMs: 60_000 } },
    ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials, llm: Llm,
      sessions: SessionStore, projections: SessionProjections, agents: AgentRegistry, persistence: Persistence, loop: AgentLoop,
      controller: { inject: ['llm', 'sessions', 'sessionProjections', 'agents'], apply: async (scope: Context) => {
        await createSessionTestController(scope, { cwd: root, defaultModelSelection: () => selection })
      } }, jubian: Jubian } })
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const adapter = new MockAdapter(goalReplies ?? Array.from({ length: 5 }, () => textResponse('OK')))
    ctx.llm.registerAdapter(['mock'], adapter)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory)
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storage') })
    await ctx.plugin(WorkspaceOwned, { sourceBackend: 'json', root: join(root, 'storage', 'workspace-owned-v1') })
    await ctx.plugin(StorageDomain, { backend: 'json', routes: { workspace: 'muse-workspace-owned' } })
    await ctx.plugin(WorkspaceRegistry)
    if (goalReplies) {
      await ctx.plugin(GoalService)
      await ctx.plugin(GoalTools)
      if (cold) await ctx.plugin(GoalRoundDriver)
    }
    const sessionId = SessionId('recovery')
    const agent = cold ? (await ctx.agents.resume({ resumeSessionId: sessionId })).agent
      : (await ctx.agents.create({ sessionId, agentOptions: selection, meta: { cwd: root } })).agent
    if (!cold) await (await ctx.workspaceRegistry.create(root)).attachSession(agent.id)
    ctx.provide('userQuestions', { ask })
    return { ctx, agent, adapter }
  }
  let owner = await mount()
  onTestFinished(async () => { await owner.ctx.fiber.dispose() })
  const restart = async () => {
    await owner.ctx.sessions.flush(owner.agent.session)
    await owner.ctx.fiber.dispose()
    owner = await mount(true)
  }
  const say = async (text: string) => {
    owner.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
    await owner.agent.whenIdle()
  }
  await say(instruction)
  let count = 0
  const invoke = (args: Record<string, unknown>) => executeToolFixture(owner.ctx, { callId: ToolCallId('call-' + String(++count)),
    name: 'jubian_storyboard', arguments: args, agent: owner.agent, signal: new AbortController().signal })
  const prepare = async (storyboard_id: number) => {
    const answer = await invoke({ method: 'prepare_video', storyboard_id, project_dir: root })
    expect(answer.isError, JSON.stringify(answer.content)).toBe(false)
    const preview = answer.value as { submission_ref: { preview_path: string; idempotency_key: string } }
    return { ...preview.submission_ref, estimated_cost_cny: '0.50', estimate_basis: 'fixture' }
  }
  const definition = () => owner.ctx.tools.get('jubian_storyboard')
  return { invoke, prepare, restart, say, definition, ask, calls, ledger, root, transport, current: () => owner }
}

function lastNativeResult(options: GenerateOptions): Record<string, unknown> {
  const message = options.messages.findLast(candidate => candidate.role === 'tool')
  const content = message?.content[0]
  if (content?.type !== 'text' || message?.isError) throw new Error('Expected a successful native tool result')
  return JSON.parse(content.text) as Record<string, unknown>
}

it.each(['retained-inventory', 'project-page', 'withdrawn', 'edited', 'unsettled'] as const)(
  'reads the original work at most once after restarting a blocked goal: %s', async (mode) => {
    const replies: ConstructorParameters<typeof MockAdapter>[0] = [textResponse('Opened the existing project.')]
    const host = await fixture('打开现有项目。', true, replies)
    const { ctx, agent } = host.current()
    const picker = ctx.get('jubianVideoSelection')
    const option = (await picker?.catalogue())?.[0]
    if (!picker || !option) throw new Error('Expected the original model in the fixture catalogue')
    const selection = await picker.select(agent, option.key, 0)
    replies.push(textResponse('Using the existing episode range.'))
    await host.say('第1到34集按剧本做成视频，全部转高清。')
    await writeFile(join(host.root, 'project_config.json'), JSON.stringify({ jubian_script_id: scriptId,
      project_bible: { characters: [{ name: 'Lead', character_id: 'lead', asset_id: 31,
        voice_profiles: [{ voice_period_id: 'adult' }] }] } }))
    const waiting = await host.prepare(401)
    const existing = await host.prepare(402)
    const preview = JSON.parse(await readFile(existing.preview_path, 'utf8')) as { payload: Record<string, unknown> }
    await host.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: existing.idempotency_key,
      requestSha256: bodyHash(preview.payload), scriptId, videoPreviewPath: existing.preview_path,
      videoStoryboardId: 402, videoEpisodeId: 44, beforeTaskIds: [], quotedAmount: '0.50', quoteUnit: 'CNY',
      voiceSampleSlots: ['asset:31/adult'] })
    await host.ledger.settle(existing.idempotency_key, {
      outcome: 'accepted', httpStatus: 200, applicationCode: 200, responseSha256: null,
    })

    const inventoryCall = ToolCallId('retained-episode-inventory')
    if (mode !== 'project-page') {
      const result = await host.invoke({ method: 'list', script_id: scriptId })
      expect(result.isError).toBe(false)
      const page = result.value as { storyboards: {
        total: number
        rows: { script_id: number; episode_id: number; storyboard_id: number }[]
      } }
      expect(page.storyboards).toMatchObject({ total: 7 })
      expect(page.storyboards.rows).toHaveLength(page.storyboards.total)
      const storyboards = page.storyboards.rows.filter(row => row.script_id === scriptId && row.episode_id === 45)
      expect(storyboards.map(row => row.storyboard_id)).toEqual([501])
    }

    const block = () => {
      const current = ctx.goals.get(agent)
      if (!current) throw new Error('Expected a running original goal')
      return toolCallResponse('block-' + current.roundsStarted.toString(), 'update_goal', {
        goal_id: current.id, revision: current.revision, action: 'blocked', blocked_reason: 'The original card has no voice reference.',
      })
    }
    replies.push(
      toolCallResponse('check-original-card', 'jubian_storyboard', { method: 'check_video_scope', ...waiting,
        actions: { operation: 'generate', script_id: scriptId, include: [401] } }),
      (options) => {
        const scope = lastNativeResult(options)
        expect(scope).toMatchObject({ items: [{ status: 'covered' }] })
        return toolCallResponse('try-original-card', 'jubian_storyboard', { method: 'submit_video', ...waiting, actions: scope.actions })
      },
      (options) => {
        expect(lastNativeResult(options)).toMatchObject({ status: 'waiting_for_voice_reference', put_sent: false })
        return textResponse('The original card is still waiting.')
      },
      toolCallResponse('read-episode-map', 'jubian_catalog', { method: 'episodes', script_id: scriptId }),
      (options) => {
        expect(lastNativeResult(options)).toMatchObject({ episodes: { rows: [{ episode_id: 44 }, { episode_id: 45 }] } })
        return mode === 'project-page'
          ? toolCallResponse('read-project-page', 'jubian_storyboard', { method: 'list', script_id: scriptId })
          : toolCallResponse(inventoryCall, 'jubian_storyboard', { method: 'list', script_id: scriptId, episode_ids: [45] })
      },
      (options) => {
        const result = lastNativeResult(options)
        if (mode === 'project-page') {
          expect(result).toMatchObject({ storyboards: { total: 7 } })
          expect(result).not.toHaveProperty('complete')
        } else expect(result).toMatchObject({ script_id: scriptId, complete: true,
          episodes: [{ episode_id: 45, total: 1, storyboards: [{ script_id: scriptId, episode_id: 45, storyboard_id: 501 }] }] })
        return textResponse('The existing inventory was read.')
      },
      block, textResponse('The goal still needs attention.'), block, textResponse('The goal is blocked.'),
    )
    await ctx.plugin(GoalRoundDriver)
    const goal = ctx.goals.create(agent, { objective: 'Continue the original series.', maxGoalRounds: 12 })
    ctx.goals.edit(agent, goal, { objective: 'Finish the selected series.' })
    await vi.waitFor(() => { expect(ctx.goals.get(agent)?.phase).toBe('blocked') }, { timeout: 5000 })
    await agent.whenIdle()
    replies.length = 0

    if (mode === 'edited') ctx.goals.edit(agent, ctx.goals.get(agent)!, { objective: 'Work on a different delivery.' })
    if (mode === 'withdrawn') {
      replies.push(textResponse('The production request was withdrawn.'))
      await host.say('撤回刚才的制作委托，全部停止。')
    }
    if (mode === 'unsettled') {
      await host.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: 'a'.repeat(64),
        requestSha256: 'b'.repeat(64), scriptId, quotedAmount: '0.50', quoteUnit: 'CNY', videoStoryboardId: 501 })
    }
    const orders = await host.ledger.records()
    const blocked = ctx.goals.get(agent)
    if (!blocked) throw new Error('Expected the original blocked goal')
    await host.restart()
    const fresh = host.current()
    expect(fresh.ctx.goals.get(fresh.agent)).toMatchObject({ id: goal.id, phase: 'blocked', activation: 'disarmed' })
    expect(fresh.ctx.get('jubianVideoSelection')?.current(fresh.agent)).toEqual(selection)
    expect(fresh.adapter.requests).toHaveLength(0)
    host.transport.mockClear()
    const outputs: Record<string, unknown>[] = []
    replies.push(
      toolCallResponse('read-after-restart', 'get_goal', {}),
      (options) => {
        outputs.push(lastNativeResult(options))
        return toolCallResponse('read-again-after-restart', 'get_goal', {})
      },
      (options) => {
        outputs.push(lastNativeResult(options))
        return textResponse('Finished the read-only check.')
      },
    )
    fresh.ctx.goals.resume(fresh.agent, blocked)
    await vi.waitFor(() => { expect(outputs).toHaveLength(2) }, { timeout: 5000 })
    await fresh.agent.whenIdle()
    if (mode === 'retained-inventory') {
      expect(outputs[0]?.next_work).toMatch(/原卡 401.*未重试.*重新核对声线绑定.*第5集.*501.*已受理.*只读/u)
    } else expect(outputs[0]).not.toHaveProperty('next_work')
    expect(outputs[1]).not.toHaveProperty('next_work')
    expect(await host.ledger.records()).toEqual(orders)
    expect(host.transport).not.toHaveBeenCalled()
    expect(host.calls).toEqual([])
    expect(host.ask).not.toHaveBeenCalled()
  }, 20_000)

it('keeps a mixed replay read-only after restart without asking for known card IDs or splitting the order', async () => {
  const host = await fixture('改好的四张卡生成视频')
  const recorded = await host.prepare(401)
  const missing = await host.prepare(402)
  const preview = JSON.parse(await readFile(recorded.preview_path, 'utf8')) as { payload: Record<string, unknown> }
  await host.ledger.begin({ method: 'storyboard_native_submit', idempotencyKey: recorded.idempotency_key,
    scriptId, requestSha256: bodyHash(preview.payload), videoPreviewPath: recorded.preview_path, beforeTaskIds: [] })
  await host.ledger.settle(recorded.idempotency_key, { outcome: 'unknown', httpStatus: null,
    applicationCode: null, responseSha256: null })
  await host.restart()
  const response = await host.invoke({ method: 'submit_video_batch', video_previews: [missing, recorded] })
  expect(response.isError).toBe(false)
  expect(response.value).toMatchObject({ status: 'reconcile_required', submitted: 0, results: [
    { storyboard_id: 402, idempotency_key: missing.idempotency_key, put_sent: false, recorded: false },
    { storyboard_id: 401, idempotency_key: recorded.idempotency_key, put_sent: false, status: 'reconcile_required' },
  ] })
  expect(await host.ledger.find(missing.idempotency_key)).toBeUndefined()
  expect(host.calls).toEqual([])
  expect(host.ask).not.toHaveBeenCalled()
  expect(JSON.stringify(response.content)).not.toMatch(/指定剩余卡号|单独提交|一条消息/u)
  const next: unknown = expect.stringMatching(/402.*reconcile_video/u)
  expect(response.value).toMatchObject({ next })
})

it('does not send a paused mixed replay or direct an unrecorded card to retry a prior order', async () => {
  const host = await fixture('生成第4集。')
  const original = await host.prepare(401)
  const missing = await host.prepare(402)
  const submit = (video_previews: typeof original[]) => host.invoke({ method: 'submit_video_batch', video_previews })
  expect((await submit([original])).value).toMatchObject({ submitted: 1 })
  await host.say('全部暂停。')
  await host.restart()
  const response = await submit([original, missing])
  expect(response.value).toMatchObject({ submitted: 1, reconcile_required: 1, results: [
    { storyboard_id: 401, task_id: '1401', put_sent: false },
    { storyboard_id: 402, recorded: false, put_sent: false },
  ] })
  expect(host.calls).toEqual([401])
  expect(await host.ledger.find(missing.idempotency_key)).toBeUndefined()
  expect(host.ask).not.toHaveBeenCalled()
  expect(JSON.stringify(response.content)).not.toContain('单独提交')
  const report = response.value as { next: string }
  expect(report.next).toMatch(/402.*本机.*预约/u)
  expect(report.next).not.toContain('reconcile_video')
})

it('distinguishes one unbound speaker from five verified task IDs in the rendered batch', async () => {
  const host = await fixture('生成第4集。', true)
  const sample = await host.prepare(402)
  const dependent = await host.prepare(401)
  const previews = [sample, dependent]
  for (const card of [403, 404, 405, 406]) previews.push(await host.prepare(card))
  const response = await host.invoke({ method: 'submit_video_batch', video_previews: previews })
  expect(response.isError).toBe(false)
  expect(response.value).toMatchObject({ status: 'waiting_for_voice_reference', submitted: 5, reconcile_required: 0,
    waiting_for_voice_reference: 1, results: [
      { storyboard_id: 402, task_id: '1402', put_sent: true },
      { storyboard_id: 401, task_id: null, put_sent: false, waiting_speakers: [
        { reason: 'retrieve_existing_sample', original_idempotency_key: sample.idempotency_key },
      ] },
      ...[403, 404, 405, 406].map(id => ({ storyboard_id: id, task_id: String(id + 1000), put_sent: true })),
    ] })
  expect(await host.ledger.find(dependent.idempotency_key)).toBeUndefined()
  expect(host.calls).toEqual([402, 403, 404, 405, 406])
  expect(host.ask).not.toHaveBeenCalled()
  const result = response.value as { next: string }
  expect(result.next).toMatch(/401.*声线/u)
  expect(result.next).toContain('waiting_speakers')
  expect(result.next).toMatch(/5.*任务号.*subtasks/u)
  expect(JSON.stringify(response.content)).toContain(result.next)
})

it('keeps a missing quote in tool preflight and directs unknown submissions to read-only reconciliation', async () => {
  const host = await fixture('生成第4集。')
  const cards = [await host.prepare(401), await host.prepare(402)]
  const actions = { operation: 'generate', script_id: scriptId, include: [401, 402], exclude: [] }
  const response = await host.invoke({ method: 'check_video_scope', actions,
    video_previews: cards.map(({ preview_path, idempotency_key }) => ({ preview_path, idempotency_key })) })
  expect(response.value).toMatchObject({ status: 'unavailable', put_sent: false,
    scope_recovery: { reason: 'quote_missing' }, required_fields: ['estimated_cost_cny', 'estimate_basis'] })
  const priced = await host.invoke({ method: 'check_video_scope', actions, video_previews: cards })
  const checkedRef: unknown = expect.any(String)
  expect(priced.value).toMatchObject({ actions: { checked_ref: checkedRef },
    items: [{ storyboard_id: 401, status: 'covered' }, { storyboard_id: 402, status: 'covered' }] })
  expect(host.calls).toEqual([])
  expect(host.ask).not.toHaveBeenCalled()
  const tool = host.definition()
  const instructions = JSON.stringify([tool?.description, tool?.parameters])
  expect(instructions).toContain('reconcile_video')
  expect(instructions).not.toMatch(/先用同一个 key 再调一次|任一失败则零 PUT/u)
})

it.each(['全部暂停。', '第4集我自己来，只做第5集。'])('does not revive old previews after %s and restart', async (change) => {
  const host = await fixture('生成第4集。')
  const previews = [await host.prepare(401), await host.prepare(402)]
  await host.say(change)
  await host.restart()
  const response = await host.invoke({ method: 'submit_video_batch', video_previews: previews })
  if (change === '全部暂停。') {
    expect(response.isError).toBe(true)
    expect(JSON.stringify(response.content)).toContain('暂停')
  } else {
    expect(response.value).toMatchObject({ status: 'needs_inventory', put_sent: false })
  }
  expect(host.calls).toEqual([])
  expect(host.ask).not.toHaveBeenCalled()
})
