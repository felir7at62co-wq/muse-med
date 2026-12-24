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
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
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

async function fixture(episode: number) {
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
  ctx.llm.registerAdapter(['fixture'], new MockAdapter([textResponse('OK'), textResponse('OK')]))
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

it.each([
  { label: 'separate episode and existing source', text: '生成第11集的视频，把第13集现有的视频转高清。', episode: 13, allowed: true },
  { label: 'same episode and expressly existing source', text: '生成第11集的视频，第11集已有的原片再转高清。', episode: 11, allowed: true },
  { label: 'same episode and an existing pack', text: '生成第11集的视频，把第11集第一包的原片转高清。', episode: 11, allowed: true, pack: 1 },
  { label: 'same episode and exact historical task and result',
    text: '生成第11集的视频，把第11集原任务1501的原结果2501转高清。', episode: 11, allowed: true, identified: true },
  { label: 'exact task with the wrong result',
    text: '生成第11集的视频，把第11集原任务1501的原结果2502转高清。', episode: 11, allowed: false },
  { label: 'the wrong historical task',
    text: '生成第11集的视频，把第11集原任务1502的原结果2501转高清。', episode: 11, allowed: false },
  { label: 'conflicting explicit delegation',
    text: '第11集的视频交给你生成，第11集现有的视频帮我转高清。', episode: 11, allowed: false, noChoice: true },
  { label: 'same episode and pause', text: '生成第11集的视频，第11集已有的原片再转高清。',
    followup: '全部暂停，不要再提交。', episode: 11, allowed: false, noChoice: true },
])('MED-537 original-source checks for $label', async ({ text, episode, allowed, identified, pack, noChoice, followup }) => {
  const host = await fixture(episode)
  const source = await host.say(text)
  if (followup) await host.say(followup)
  const choice = host.state().choice
  const result = await host.upscale('initial-hd')
  expect(host.asked).not.toHaveBeenCalled()
  expect(result.isError, JSON.stringify(result.value ?? result.content)).toBe(!allowed)
  if (allowed) {
    expect(choice).toMatchObject({ source, slots: [{ episodes: [episode], packs: pack ? [pack] : [],
      ...(identified ? { task: taskId, result: resultId } : {}) }] })
    expect(result.value).toMatchObject({ accepted_task_id: '7001', replayed: false, outcome: 'accepted' })
    expect(await host.upscale('replay-hd')).toMatchObject({ isError: false, value: { replayed: true } })
    expect(host.writes).toEqual([7001])
    expect(await host.ledger.find(ledgerKey)).toMatchObject({
      script_id: projectId, upscale_source_task_id: taskId, quoted_amount: '1.50', outcome: 'accepted',
    })
  } else {
    if (noChoice) expect(choice).toBeFalsy()
    expect(host.writes).toEqual([])
    expect(await host.ledger.find(ledgerKey)).toBeUndefined()
  }
})
