/** Restore a historical P4 processing chain through native Loader tools. */
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { JubianLedger } from '@deepseek-ai/dsh-jubian'
import Llm, { createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import Storage from '@deepseek-ai/dsh-storage'
import * as StorageDomain from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import WorkspaceRegistry from '@deepseek-ai/dsh-workspace'
import { expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import * as JsonlSessionPersistence from '../../../session/session-persistence-jsonl/src/index.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'

const scriptId = 101
const episode = 10
const episodeId = 201
const storyboardId = 301
const token = 'offline-fixture'
const mediaOrigin = 'https://jubian-aigc.tos-cn-beijing.volces.com'
const stages = [
  { name: 'original', task: 401, subtask: 501, result: 601, type: 1 },
  { name: 'erased', task: 402, subtask: 502, result: 602, type: 10 },
  { name: 'hd', task: 403, subtask: 503, result: 603, type: 20 },
] as const
const [original, erased, hd] = stages
type Stage = typeof stages[number]

function mediaUrl(stage: Stage): string { return mediaOrigin + '/offline/history/' + stage.name + '.mp4' }

function mediaBytes(stage: Stage): Buffer {
  return Buffer.concat([Buffer.from('000000106674797069736f6d00000000', 'hex'), Buffer.of(stage.type)])
}

function digest(value: string | Uint8Array): string { return createHash('sha256').update(value).digest('hex') }

const card = { id: storyboardId, scriptId, episodeId }
const originalTask = { id: original.task, storyboardId, scriptId, episodeId, episodeCount: episode,
  taskType: 1, taskStatus: 'succeeded' }

function child(base: Stage, latest: Stage) {
  return { id: base.subtask, aigcVideoTaskId: base.task, scriptId, storyboardId, episodeId, taskStatus: 'succeeded',
    firstResultId: base.result, resultList: [{ firstResultId: base.result, taskType: base.type, resultStatus: 'succeeded',
      tosVideoUrl: mediaUrl(base), lastResultId: latest.result, lastTaskType: latest.type, lastResultStatus: 'succeeded',
      lastTosVideoUrl: mediaUrl(latest), hdCount: latest.type === 20 ? 1 : 0 }] }
}

function processingTask(stage: Stage, parent: Stage) {
  return { id: stage.task, scriptId, episodeId, episodeCount: episode, taskType: stage.type,
    taskStatus: 'succeeded', firstResultId: parent.result, parentResultId: parent.result, realCost: '0.21' }
}

const page = (rows: unknown[]) => ({ total: rows.length, rows })
const envelope = (data: unknown) => Response.json({ code: 200, data })

it('finds a historical erase and HD chain from native reads and fresh download receipts without submitting an order', async () => {
  const { ctx, home } = await configurationFixture({ hmr: false, rows: [
    { name: 'cordis:prompt' }, { name: 'cordis:tools' }, { name: 'cordis:executor' },
    { name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: token } },
    { name: 'cordis:llm' }, { name: 'cordis:sessions' }, { name: 'cordis:projections' },
    { name: 'cordis:agents' }, { name: 'cordis:loop', config: { agents: [] } },
    { name: 'cordis:storage' }, { name: 'cordis:store-domain', config: { backend: 'json' } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, executor: NativeExecutor, credentials: MemoryCredentials,
    llm: Llm, sessions: SessionStore, projections: SessionProjections, agents: AgentRegistry, loop: AgentLoop,
    storage: Storage, 'store-domain': StorageDomain, 'store-json': JsonStorage,
    persistence: JsonlSessionPersistence, workspaces: WorkspaceRegistry, jubian: Jubian } })

  const project = await realpath(home)
  const ledgerRoot = join(project, 'ledger')
  const providerCalls: { method: string; route: string; requestedTask?: number; filter?: string }[] = []
  const downloads: string[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : input.toString())
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const media = stages.find(stage => address.href === mediaUrl(stage))
    if (media !== undefined) {
      expect(method).toBe('GET')
      expect(headers.has('authorization')).toBe(false)
      downloads.push(media.name)
      return new Response(new Uint8Array(mediaBytes(media)))
    }

    const route = address.pathname.replace(/^\/prod-api/u, '')
    expect(headers.get('authorization')).toBe('Bearer ' + token)
    if (method === 'POST' && route === '/admin/aigc/video/task/sub/list') {
      if (typeof init?.body !== 'string') throw Error('Missing subtask query body')
      const query: unknown = JSON.parse(init.body)
      for (const row of [child(original, erased), child(erased, hd), child(hd, hd)]) {
        if (JSON.stringify(query) !== JSON.stringify({ aigcVideoTaskId: row.aigcVideoTaskId })) continue
        providerCalls.push({ method, route, requestedTask: row.aigcVideoTaskId })
        return envelope(page([row]))
      }
      throw Error('Unexpected subtask query')
    }
    providerCalls.push({ method, route,
      ...(route === '/admin/aigc/video/task/list' ? { filter: address.searchParams.get('taskType') ?? '' } : {}) })
    if (method !== 'GET') throw Error('Historical recovery may only read provider state')
    switch (route) {
      case '/aigc/storyboard/' + String(storyboardId): return envelope(card)
      case '/aigc/storyboard/byStoryboard/' + String(storyboardId): return envelope([originalTask])
      case '/admin/aigc/video/task/' + String(original.task): return envelope(originalTask)
      case '/admin/aigc/video/task/list':
        expect(address.searchParams.get('scriptId')).toBe(String(scriptId))
        if (address.searchParams.get('taskType') === '10') {
          const accepted = processingTask(erased, original)
          return envelope(page([accepted, { ...accepted, id: 404, taskStatus: 'failed', realCost: '0' }]))
        }
        if (address.searchParams.get('taskType') === '20') return envelope(page([processingTask(hd, erased)]))
        break
    }
    throw Error('Unexpected history fixture request: ' + method + ' ' + route)
  })

  try {
    await ctx.loader.create({ name: 'cordis:store-json', config: { root: join(project, 'storage') } })
    await ctx.loader.create({ name: 'cordis:persistence', config: { root: join(project, 'sessions'), compression: 'none' } })
    await ctx.loader.create({ name: 'cordis:workspaces' })
    await ctx.loader.create({ name: 'cordis:jubian', config: { ledgerRoot, workspaceSecrets: false } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    await expect.poll(() => typeof ctx.get('jubianEraseUpscaleSource')).toBe('function')

    const packDirectory = join(project, 'episode_packages', '10')
    await mkdir(packDirectory, { recursive: true })
    await writeFile(join(project, 'project_config.json'), JSON.stringify({ script_id: scriptId }))
    await writeFile(join(packDirectory, 'package.json'), JSON.stringify({
      episode: '10', script_id: scriptId, video_tasks: [{ storyboard_id: storyboardId, task_id: original.task }],
    }))
    const previous = Buffer.from('leave this existing file in place')
    const requested = (stage: Stage) => join(project, stage.name + '.mp4')
    const paths = stages.map(requested)
    for (const path of paths) await writeFile(path, previous)

    const owner = SessionId('history-native-owner')
    const lookup = { method: 'find_local_erased_upscale', script_id: scriptId, storyboard_id: storyboardId,
      task_id: original.task, project_dir: project, episode: String(episode), evidence_session_id: owner }
    const adapter = new MockAdapter([
      toolCallResponse('original-card', 'jubian_video', { method: 'sources', script_id: scriptId, storyboard_id: storyboardId }),
      toolCallResponse('historical-erasures', 'jubian_video', { method: 'tasks', script_id: scriptId,
        task_type: 10, parent_result_id: original.result }),
      toolCallResponse('historical-hd', 'jubian_video', { method: 'tasks', script_id: scriptId,
        task_type: 20, parent_result_id: erased.result }),
      ...stages.map(stage => toolCallResponse('read-' + stage.name, 'jubian_video', {
        method: 'subtasks', script_id: scriptId, task_id: stage.task,
      })),
      ...stages.map(stage => toolCallResponse('download-' + stage.name, 'jubian_media', {
        method: 'download', media_kind: 'video', media_url: mediaUrl(stage), output_path: requested(stage), resume: true,
      })),
      toolCallResponse('resolve-history', 'jubian_video', lookup),
      toolCallResponse('deny-other-workspace', 'jubian_video', { ...lookup,
        evidence_session_id: SessionId('unattached-history-owner') }),
      textResponse('The existing history is available.'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    const agent = await ctx.agentLoop.create(owner, { provider: 'mock', model: 'mock' }, { cwd: project })
    const workspace = await ctx.workspaceRegistry.create(project)
    await workspace.attachSession(agent.session.id)
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text',
      text: 'Recover the existing processed source for this episode.' }] }))
    await agent.whenIdle()

    const results = agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(11)
    expect(results.slice(0, -1).filter(event => event.data.message.isError !== false)
      .map(event => event.data.message.content)).toEqual([])
    const denied = results.at(-1)?.data.message
    expect(denied?.isError).toBe(true)
    const denial = denied?.content[0]
    expect(denial?.type === 'text' ? denial.text : undefined).toContain('SOURCE_ERASE_UPSCALE_OWNER')
    const content = results.at(-2)?.data.message.content[0]
    if (content?.type !== 'text') throw Error('Expected the native history result')
    const result: unknown = JSON.parse(content.text)
    const expected = stages.map((stage) => {
      const urlSha256 = digest(mediaUrl(stage))
      return { taskId: stage.task, subtaskId: stage.subtask, resultId: stage.result,
        sha256: digest(mediaBytes(stage)), urlSha256,
        path: join(project, stage.name + '-resume-' + urlSha256.slice(0, 12) + '-1.mp4'),
        receiptPath: requested(stage) + '.jubian-video-' + urlSha256.slice(0, 16) + '.json' }
    })
    expect(result).toEqual({ local_erased_upscale: { status: 'found', chain: {
      projectDir: project, scriptId, storyboardId, episode, evidenceSessionId: owner,
      original: expected[0], erasure: expected[1], upscaled: expected[2],
    } } })
    expect(content.text).not.toContain(mediaOrigin)
    expect(downloads).toEqual(['original', 'erased', 'hd'])
    expect(providerCalls).toEqual([
      { method: 'GET', route: '/aigc/storyboard/' + String(storyboardId) },
      { method: 'GET', route: '/aigc/storyboard/byStoryboard/' + String(storyboardId) },
      { method: 'GET', route: '/admin/aigc/video/task/' + String(original.task) },
      { method: 'POST', route: '/admin/aigc/video/task/sub/list', requestedTask: original.task },
      { method: 'GET', route: '/admin/aigc/video/task/list', filter: '10' },
      { method: 'GET', route: '/admin/aigc/video/task/list', filter: '20' },
      ...stages.map(stage => ({ method: 'POST', route: '/admin/aigc/video/task/sub/list', requestedTask: stage.task })),
    ])
    expect(await Promise.all(paths.map(path => readFile(path)))).toEqual([previous, previous, previous])
    expect(await new JubianLedger({ root: ledgerRoot }).records()).toEqual([])
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
})
