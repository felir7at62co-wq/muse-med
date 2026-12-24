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
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools from '@deepseek-ai/dsh-tools'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { upscaleIntent } from '../src/upscale-intent.ts'

const origin = 'https://upscale-overlap.invalid'
const projectId = 2713
const sourceUrl = origin + '/fixtures/original'
const cardId = 1101
const taskId = 1501
const resultId = 2501
const ledgerKey = 'hd-original-1101'
const model = [{ id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unit: '元/分钟(1系数)', unitPrice: 0.375,
  genTypes: [], videoStandards: [{ id: 165, modelId: 'AI MediaKit', resolution: '1080p', height: 4, width: 0 }] }]

async function fixture(episode: number, readHistorical = false) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'jubian-upscale-object-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const ledgerRoot = join(root, 'ledger')
  await mkdir(ledgerRoot)
  await writeFile(join(ledgerRoot, 'authorization.json'),
    JSON.stringify({ version: 1, projects: { [projectId]: { limit: '35', unit: 'CNY' } } }))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: projectId }))
  const ledger = new JubianLedger({ root: ledgerRoot })
  const writes: number[] = []
  const shot = { scriptId: projectId, episodeId: 400 + episode, episodeCount: episode }
  const title = 'EP' + String(episode) + '-P1'
  const requestBody = (body: BodyInit | null | undefined): unknown => typeof body === 'string' ? JSON.parse(body) : undefined
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input instanceof URL ? input.href : input)
    expect(url.origin).toBe(origin)
    const method = init?.method ?? 'GET'
    let data: unknown
    if (method === 'GET' && url.pathname === '/admin/aigc/video/task/list') {
      expect(url.searchParams.get('scriptId')).toBe(String(projectId))
      data = { rows: [], total: 0 }
    } else if (method === 'GET' && url.pathname === '/admin/aigc/video/task/' + String(taskId)) {
      data = { ...shot, id: taskId, taskType: 1, taskStatus: 'succeeded', storyboardId: cardId, taskName: title }
    } else if (method === 'POST' && url.pathname === '/admin/aigc/video/task/sub/list') {
      expect(requestBody(init?.body)).toMatchObject({ aigcVideoTaskId: taskId })
      data = { total: 1, rows: [{ ...shot, id: 3501, aigcVideoTaskId: taskId, taskStatus: 'succeeded', storyboardId: cardId,
        duration: 13.5, firstResultId: resultId, parentResultId: resultId,
        resultList: [{ firstResultId: resultId, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: sourceUrl }] }] }
    } else if (method === 'GET' && url.pathname === '/aigc/storyboard/byStoryboard/' + String(cardId)) {
      data = { total: 1, rows: [{ id: taskId, scriptId: projectId, storyboardId: cardId }] }
    } else if (method === 'GET' && url.pathname === '/aigc/storyboard/' + String(cardId)) {
      data = { ...shot, id: cardId, storyboardName: title }
    } else if (method === 'GET' && url.pathname === '/model/charge/getSelectList') {
      data = model
    } else if (method === 'POST' && url.pathname === '/aigc/storyboard/hdConversion') {
      expect(requestBody(init?.body)).toMatchObject({ scriptId: projectId, episodeId: shot.episodeId,
        firstResultId: resultId, parentResultId: resultId, videoUrl: sourceUrl, taskType: 20 })
      expect(await ledger.find(ledgerKey)).toMatchObject({ quoted_amount: '1.50', quote_unit: 'CNY', script_id: projectId })
      writes.push(7001)
      data = 7001
    } else throw new Error('Unexpected offline request: ' + method + ' ' + url.pathname)
    return Response.json({ code: 200, data })
  })
  onTestFinished(() => { transport.mockRestore() })
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' },
    { id: 'credentials', name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'fixture' } },
    { id: 'jubian', name: 'cordis:jubian',
      config: { baseUrl: origin, ledgerRoot, workspaceSecrets: false, requireVideoIntent: true, generationWatch: false } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeToolExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(Llm)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjections)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(AgentLoop, { agents: [] })
  const asked = vi.fn(() => { throw new Error('Unexpected approval request') })
  ctx.provide('userQuestions', { ask: asked })
  const reads = readHistorical ? [toolCallResponse('old-source', 'jubian_video',
    { method: 'sources', script_id: projectId, storyboard_id: cardId })] : []
  ctx.llm.registerAdapter(['fixture'], new MockAdapter([...reads, textResponse('OK'), textResponse('OK')]))
  const agent = await ctx.agentLoop.create(SessionId('upscale-overlap'), { provider: 'fixture', model: 'fixture' }, { cwd: root })
  return {
    ledger, writes, asked,
    async say(text: string) {
      const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
      agent.followup(message)
      await agent.whenIdle()
      return message.id
    },
    state: () => upscaleIntent.stateSchema.parse(ctx.sessionProjections.checkpoint(agent.session).jubianUpscaleIntent?.val),
    upscale: (call: string) => executeToolFixture(ctx, { agent, callId: ToolCallId(call), name: 'jubian_video',
      arguments: { method: 'upscale', script_id: projectId, task_id: taskId, resolution: '1080p', idempotency_key: ledgerKey },
      signal: new AbortController().signal }),
  }
}

it('MED-541 does not buy HD for an older output just because it was read after the new batch instruction', async () => {
  const host = await fixture(11, true)
  await host.say('第11集请你按照剧本制作视频，做好以后都要转高清。')
  const state = host.state()
  expect(state.choice).toMatchObject({ output: true, readback: true, slots: [{ episodes: [11] }] })
  expect(state.seen).toMatchObject([{ task: taskId, card: cardId }])
  expect(state.choice?.submitted).toBeUndefined()
  const result = await host.upscale('historical-hd')
  expect(result.isError, JSON.stringify({ writes: host.writes, result: result.value ?? result.content })).toBe(true)
  expect(host.asked).not.toHaveBeenCalled()
  expect(host.writes).toEqual([])
  expect(await host.ledger.find(ledgerKey)).toBeUndefined()
})

it.each([
  '生成第11集的视频，把第11集的视频转高清。',
  '生成第11集的视频，把第11集的原片转高清。',
  '生成第11集第1包的视频，把第11集第1包的视频转高清。',
])(
  'MED-541 does not infer the old source when the same-episode version is unspecified: %s', async (request) => {
    const host = await fixture(11)
    await host.say(request)
    const result = await host.upscale('ambiguous-hd')
    expect(result.isError, JSON.stringify({ writes: host.writes, choice: host.state().choice, result: result.value })).toBe(true)
    expect(host.asked).not.toHaveBeenCalled()
    expect(host.writes).toEqual([])
    expect(await host.ledger.find(ledgerKey)).toBeUndefined()
  },
)

it('MED-541 does not treat a separately selected pack as the output of another pack', async () => {
  const host = await fixture(11)
  await host.say('生成第11集第2包的视频，把第11集第1包的视频转高清。')
  expect(host.state().choice?.slots).toMatchObject([{ episodes: [11], packs: [1] }])
  const first = await host.upscale('selected-pack')
  expect(first).toMatchObject({ isError: false, value: { accepted_task_id: '7001', replayed: false } })
  expect(await host.upscale('selected-pack-replay')).toMatchObject({ isError: false, value: { replayed: true } })
  expect(await host.ledger.find(ledgerKey)).toMatchObject({ script_id: projectId, outcome: 'accepted', upscale_source_task_id: taskId })
  expect(host.writes).toEqual([7001])
  expect(host.asked).not.toHaveBeenCalled()
})
