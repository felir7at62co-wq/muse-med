import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import Sessions, { SessionId } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import Query from '@deepseek-ai/dsh-session-query'
import * as Persistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import LocalFs from '@deepseek-ai/dsh-fs-local'
import Attachments from '@deepseek-ai/dsh-attachment-local'
import Subprocess from '@deepseek-ai/dsh-subprocess-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../../../jubian/tool-jubian/src/index.ts'
import { generationWorkspaceIdentitySchema } from '../../../jubian/tool-jubian/src/generation-binding.ts'
import SessionVideo from '../src/index.ts'
import { foldVideoSources, type VideoSourceState } from '../src/sources.ts'

const script = 101
const cards = [201, 202, 203]
const url = (card: number) => `https://jubian-aigc.tos-cn-beijing.volces.com/offline/${card}.mp4`
const bytes = (card: number) => Buffer.concat([Buffer.from('000000106674797069736f6d00000000', 'hex'), Buffer.from(String(card))])
const signal = new AbortController().signal

async function open(root: string): Promise<Context> {
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { name: 'cordis:prompt' }, { name: 'cordis:tools' }, { name: 'cordis:native' },
    { name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline-fixture' } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, native: Native, credentials: MemoryCredentials, jubian: Jubian, query: Query } })
  try {
    ctx.provide('connection', { fetch: { register: () => () => undefined } } as never)
    await ctx.plugin(Llm)
    await ctx.plugin(Sessions)
    await ctx.plugin(Projections)
    await ctx.plugin(Persistence, { root: join(root, 'sessions'), compression: 'none' })
    await ctx.loader.create({ name: 'cordis:query' })
    await ctx.loader.await()
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalFs, { cwd: root })
    await ctx.plugin(Attachments, { dshHome: root })
    await ctx.plugin(Subprocess)
    await ctx.plugin(SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: root })
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.plugin(SessionVideo).await()
    await ctx.loader.create({ name: 'cordis:jubian', config: { ledgerRoot: join(root, 'ledger'), workspaceSecrets: false } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    return ctx
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}

it('replays actual complete, partial and resumed batch files as exact local Session sources', async () => {
  const externalRoot = process.env.MUSE_AUDIT_WORKER
  const restoring = process.env.MED_STAGE === 'restore'
  if (restoring && !externalRoot) throw new Error('External batch restore requires MUSE_AUDIT_WORKER')
  const parent = externalRoot
    ? await realpath(externalRoot)
    : await mkdtemp(join(await realpath(tmpdir()), 'muse-batch-inventory-'))
  if (!externalRoot) onTestFinished(() => rm(parent, { recursive: true, force: true }))
  const root = join(parent, 'inventory-project')
  if (restoring) {
    const reopened = await open(root)
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('Cold playback must be local') })
    try {
      const inventory = await reopened.sessionVideo.list(SessionId('batch-inventory-fixture'), signal)
      expect(inventory.sources.filter(source => source.path !== null)).toHaveLength(9)
      expect(inventory.sources.find(source => source.path === join(root, 'partial', '201.mp4'))).toMatchObject({ status: 'unsupported' })
      expect(inventory.sources.find(source => source.path === join(root, 'partial', '202.mp4'))).toMatchObject({
        status: 'local', production: { scriptId: script, storyboardId: 202, taskId: 302, subtaskId: 402 },
      })
      expect(inventory.sources.find(source => source.path === join(root, 'owned', '203.mp4'))).toMatchObject({
        status: 'local', production: { scriptId: script, storyboardId: 203, taskId: 303, subtaskId: 403 },
      })
      expect(transport).not.toHaveBeenCalled()
    } finally {
      transport.mockRestore()
      await reopened.fiber.dispose()
    }
    return
  }
  await mkdir(root)
  await mkdir(join(root, 'full'))
  await mkdir(join(root, 'partial'))
  await mkdir(join(root, 'owned'))
  await mkdir(join(root, 'source-project'))
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  await writeFile(join(root, 'source-project', 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  let fail = 0
  const transfers: number[] = []
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : input.toString())
    const path = address.pathname.replace('/prod-api', '')
    if (address.origin === 'https://jubian-aigc.tos-cn-beijing.volces.com') {
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' })
      const card = Number(path.split('/').at(-1)?.replace('.mp4',''))
      transfers.push(card)
      return card === fail ? new Response('unavailable', { status: 503 }) : new Response(bytes(card))
    }
    let match = /^\/aigc\/storyboard\/(\d+)$/u.exec(path)
    if (match && init?.method === 'GET') return Response.json({ code: 200, data: { id: Number(match[1]), scriptId: script, episodeId: 21 } })
    match = /^\/aigc\/storyboard\/byStoryboard\/(\d+)$/u.exec(path)
    if (match && init?.method === 'GET') {
      const card = Number(match[1])
      return Response.json({ code: 200, data: [{ id: card + 100, storyboardId: card, scriptId: script, episodeId: 21,
        taskType: 1, taskStatus: 'succeeded' }] })
    }
    match = /^\/admin\/aigc\/video\/task\/(\d+)$/u.exec(path)
    if (match && init?.method === 'GET') {
      const task = Number(match[1])
      return Response.json({ code: 200, data: { id: task, storyboardId: task - 100, scriptId: script, episodeId: 21,
        taskType: 1, taskStatus: 'succeeded' } })
    }
    if (path === '/admin/aigc/video/task/sub/list' && init?.method === 'POST') {
      if (typeof init.body !== 'string') throw new Error('Expected query')
      const body = JSON.parse(init.body) as { aigcVideoTaskId: number }
      const task = body.aigcVideoTaskId, card = task - 100
      expect(cards).toContain(card)
      return Response.json({ code: 200, data: { total: 1, rows: [{ id: task + 100, aigcVideoTaskId: task,
        scriptId: script, storyboardId: card, episodeId: 21, taskStatus: 'succeeded',
        resultList: [{ firstResultId: task + 200, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: url(card),
          lastTaskType: 1, lastResultStatus: 'succeeded', lastTosVideoUrl: url(card), hdCount: 0 }] }] } })
    }
    throw new Error('Unexpected offline request')
  })
  let ctx: Context | undefined
  try {
    ctx = await open(root)
    const model: ConstructorParameters<typeof MockAdapter>[0] = []
    ctx.llm.registerAdapter(['mock'], new MockAdapter(model))
    const id = SessionId('batch-inventory-fixture')
    const agent = await ctx.agentLoop.create(id, { provider: 'mock', model: 'mock' }, { cwd: root })
    const batch = (folder: string) => ({ method: 'download_batch', script_id: script, project_dir: root,
      downloads: cards.map(card => ({ storyboard_id: card, media_url: url(card), output_path: join(root,folder,`${card}.mp4`) })) })
    const ask = async () => {
      agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Retrieve the selected clips.' }] }))
      await agent.whenIdle()
    }
    model.push(...cards.map(card => toolCallResponse(`sources-${card}`, 'jubian_video', {
      method: 'sources', script_id: script, storyboard_id: card,
    })), toolCallResponse('full-download', 'jubian_media', batch('full')), textResponse('Retrieved.'))
    await ask()
    expect([...transfers].sort()).toEqual(cards)
    for (const card of cards) expect(await readFile(join(root, 'full', `${card}.mp4`))).toEqual(bytes(card))
    const fullResult = agent.session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.message.toolCallId === ToolCallId('full-download'))
    expect(fullResult?.type === 'tool/result' && fullResult.data.message.isError).toBe(false)
    const live = ctx
    const rangeRead = vi.spyOn(live.fs, 'readByteRange')
    const local = async () => (await live.sessionVideo.list(id, signal)).sources.filter(source => source.path !== null)
    const full = await local()
    expect(full).toHaveLength(3)
    for(const [index, source] of full.entries()) {
      const card = cards[index]
      if (card === undefined) throw new Error('Missing card fixture')
      expect(source).toMatchObject({ status: 'local', path: join(root, 'full', `${card}.mp4`),
        production: { scriptId: script, storyboardId: card, taskId: card + 100, subtaskId: card + 200 } })
    }
    const hashed = rangeRead.mock.calls.length
    expect(hashed).toBe(3)
    expect(await local()).toEqual(full)
    expect(rangeRead).toHaveBeenCalledTimes(hashed)
    fail=202
    model.push(toolCallResponse('partial-download', 'jubian_media', batch('partial')), textResponse('Partial.'))
    await ask()
    const partial = await local()
    expect(partial).toHaveLength(5)
    expect(partial.some(source => source.path === join(root,'partial','202.mp4'))).toBe(false)
    fail=0
    const beforeRetry=transfers.length
    model.push(toolCallResponse('retry-download', 'jubian_media', batch('partial')), textResponse('Retrieved.'))
    await ask()
    expect(transfers.slice(beforeRetry)).toEqual([202])
    const retried = await local()
    expect(retried).toHaveLength(6)
    expect(new Set(retried.map(source => source.path)).size).toBe(6)
    expect(retried.filter(source => source.path?.includes('partial')).map(source => source.production?.storyboardId).sort()).toEqual(cards)
    const ownership = generationWorkspaceIdentitySchema.parse({
      version: 1, authorityId: '17074fd3-b99a-468c-98d1-03b3df09218f', workspaceId: 'fixture-workspace',
      workspaceCreatedAt: '2026-01-01T00:00:00.000Z', workspacePath: root,
      membershipEpoch: '52074865-d479-4b15-8336-f7072da0a053', sessionId: agent.session.id,
    })
    live.provide('generationWorkspaceAuthority', {
      capture: async () => ownership,
      acquire: async () => { throw new Error('Free batch must not acquire a generation lease') },
    })
    model.push(toolCallResponse('owned-download', 'jubian_media', {
      ...batch('owned'), project_dir: join(root,'source-project'),
    }), textResponse('Retrieved to the existing workspace.'))
    await ask()
    const owned = await local()
    expect(owned).toHaveLength(9)
    expect(owned.filter(source => source.path?.includes('owned')).map(source => source.production?.storyboardId)).toEqual(cards)
    const events = agent.session.snapshotEvents()
    const genuine = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === ToolCallId('full-download'))
    expect(genuine?.type === 'tool/result' && genuine.data.meta).toMatchObject({ [TOOL_BODY_META_KEY]: {
      media_batch_downloads: { script_id: script, items: cards.map((card,index) => ({ index, storyboard_id: card,
        task_id: card + 100, subtask_id: card + 200 })) } } })
    let state: VideoSourceState = { sources: [], calls: [], complete: true, issues: [] }
    const limits = { maxSources: 500, maxResultBytes: 4 * 1024 * 1024 }
    for(const event of events) state = foldVideoSources(state, event, limits)
    expect(state.sources.filter(source => source.nativeDownload)).toHaveLength(9)
    const badCall = { seq: 10000, type: 'tool/call', data: { callId: 'fake', name: 'jubian_media', arguments: batch('full') } }
    const pending = foldVideoSources(state, badCall, limits)
    const badResult = { seq: 10001, type: 'tool/result', data: { message: {
      toolCallId: 'fake', isError: false, content: [{ type: 'text', text: JSON.stringify({
        results: [{ storyboard_id: 201, path: join(root,'outside.mp4'), status: 'downloaded' }],
      }) }],
    } } }
    expect(foldVideoSources(pending, badResult, limits).sources).toEqual(state.sources)
    if (genuine?.type !== 'tool/result') throw new Error('Missing genuine receipt')
    const changed = z.object({ [TOOL_BODY_META_KEY]: z.object({
      media_batch_downloads: z.object({ items: z.array(z.object({ path: z.string(), task_id: z.number() }).loose()) }).loose(),
    }).loose() }).loose().parse(genuine.data.meta)
    const [changedItem] = changed[TOOL_BODY_META_KEY].media_batch_downloads.items
    if (!changedItem) throw new Error('Missing receipt')
    changedItem.task_id = 9999
    expect(foldVideoSources(pending, { ...badResult, data: { ...badResult.data, meta: changed } }, limits).sources).toEqual(state.sources)
    changedItem.task_id = 301
    changedItem.path = join(root,'outside.mp4')
    expect(foldVideoSources(pending, { ...badResult, data: { ...badResult.data, meta: changed } }, limits).sources).toEqual(state.sources)
    const failed = { ...badResult, data: { ...badResult.data, meta: genuine.data.meta,
      message: { ...badResult.data.message, isError: true } } }
    expect(foldVideoSources(pending, failed, limits).sources).toEqual(state.sources)
    const quoted = { seq: 10002, type: 'user/message', data: { source: { kind: 'user' },
      content: [{ type: 'text', text: JSON.stringify(genuine.data.meta) }] } }
    expect(foldVideoSources(state, quoted, limits).sources).toEqual(state.sources)
    await writeFile(join(root,'partial','201.mp4'), bytes(202))
    const changedSource = (await local()).find(source=>source.path===join(root,'partial','201.mp4'))
    expect(changedSource).toMatchObject({ status:'unsupported', playbackUrl:null })
    expect(changedSource?.production).toBeUndefined()
    expect(await ctx.sessions.flush(agent.session)).toBe(true)
    await ctx.fiber.dispose()
    ctx = await open(root)
    const count = transfers.length
    const recovered = await ctx.sessionVideo.list(id, signal)
    expect(recovered.sources.filter(source => source.path !== null)).toHaveLength(9)
    expect(recovered.sources.find(source=>source.path===join(root,'partial','201.mp4'))).toMatchObject({ status:'unsupported' })
    expect(recovered.sources.find(source=>source.path===join(root,'partial','202.mp4'))).toMatchObject({ status:'local',
      production:{ scriptId:script, storyboardId:202, taskId:302, subtaskId:402 } })
    expect(transfers).toHaveLength(count)
  } finally {
    fetcher.mockRestore()
    await ctx?.fiber.dispose()
  }
}, 30000)
