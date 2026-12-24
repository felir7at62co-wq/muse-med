import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import Tools from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import * as Jubian from '../src/index.ts'
import { generationWorkspaceIdentitySchema, type GenerationWorkspaceIdentity } from '../src/generation-binding.ts'

const script = 101
const videoUrl = (card: number) => `https://jubian-aigc.tos-cn-beijing.volces.com/offline/${card}.mp4`
const bytes = (card: number) => Buffer.concat([Buffer.from('000000106674797069736f6d00000000', 'hex'), Buffer.from(String(card))])
const sha = (value: Buffer) => 'sha256:' + createHash('sha256').update(value).digest('hex')

it('downloads two bounded batches through the native registry, with exact receipts and isolated failures', async () => {
  const fixture = await configurationFixture({ hmr: false, rows: [
    { name: 'cordis:prompt' }, { name: 'cordis:tools' }, { name: 'cordis:native-executor' },
    { name: 'cordis:credentials', config: { JUBIANAI_ADMIN_TOKEN: 'offline-fixture' } },
  ], builtins: { prompt: SystemPrompt, tools: Tools, 'native-executor': NativeToolExecutor, credentials: MemoryCredentials, jubian: Jubian } })
  const { ctx } = fixture
  const root = await realpath(fixture.home)
  await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
  const media = [201, 202, 203, 204, 205, 206, 207]
  const network: number[] = []
  const completed: number[] = []
  let peak = 0
  let active = 0
  let fail = 0
  let changeProject = 0
  let failSources = 0
  let owner: GenerationWorkspaceIdentity | undefined
  let detachDuringDownload = 0
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const path = url.pathname.replace('/prod-api', '')
    if (url.origin === 'https://jubian-aigc.tos-cn-beijing.volces.com') {
      expect(init).toMatchObject({ method: 'GET', credentials: 'omit', redirect: 'error' })
      expect(init?.headers).toBeUndefined()
      const card = Number(path.split('/').at(-1)?.replace('.mp4', ''))
      network.push(card)
      active++
      peak = Math.max(peak, active)
      try {
        await delay(card % 2 ? 180 : 90, undefined, { signal: init?.signal ?? undefined })
        if (card === fail) return new Response('unavailable', { status: 503 })
        if (card === changeProject) await writeFile(join(root, 'project_config.json'), JSON.stringify({ jubian_script_id: script + 1 }))
        if (card === detachDuringDownload) owner = undefined
        completed.push(card)
        return new Response(bytes(card))
      } finally { active-- }
    }
    let match = /^\/aigc\/storyboard\/(\d+)$/u.exec(path)
    if (match && init?.method === 'GET') {
      if (Number(match[1]) === failSources) return new Response('unavailable', { status: 503 })
      return Response.json({ code: 200, data: { id: Number(match[1]), scriptId: script, episodeId: 21 } })
    }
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
      if (typeof init.body !== 'string') throw new Error('Expected JSON task query')
      const body: unknown = JSON.parse(init.body)
      if (typeof body !== 'object' || body === null) throw new Error('Expected task query object')
      const rawTask = ('aigcVideoTaskId' in body ? body.aigcVideoTaskId : undefined)
        ?? ('taskId' in body ? body.taskId : undefined)
      if (typeof rawTask !== 'number' && typeof rawTask !== 'string') throw new Error('Expected task identity')
      const task = Number(rawTask)
      const card = task - 100
      expect(media).toContain(card)
      return Response.json({ code: 200, data: { total: 1, rows: [{ id: task + 100, aigcVideoTaskId: task,
        scriptId: script, storyboardId: card, episodeId: 21, taskStatus: 'succeeded',
        resultList: [{ firstResultId: task + 200, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: videoUrl(card),
          lastTaskType: 1, lastResultStatus: 'succeeded', lastTosVideoUrl: videoUrl(card), hdCount: 0 }] }] } })
    }
    throw new Error('Unexpected offline request')
  })
  try {
    await ctx.plugin(Llm)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjections)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(LocalFileSystem, { cwd: root })
    await ctx.plugin(WorkingDirectory)
    await ctx.plugin(AgentLoop, { agents: [] })
    await ctx.loader.create({ name: 'cordis:jubian', config: { ledgerRoot: join(root, 'ledger'), workspaceSecrets: false } })
    await ctx.loader.await()
    for (const entry of ctx.loader.entries()) await entry.fiber?.await()
    const modelScript: ConstructorParameters<typeof MockAdapter>[0] = []
    ctx.llm.registerAdapter(['mock'], new MockAdapter(modelScript))
    const agent = await ctx.agentLoop.create(SessionId('media-batch-owner'), { provider: 'mock', model: 'mock' }, { cwd: root })
    const other = await ctx.agentLoop.create(SessionId('media-batch-other'), { provider: 'mock', model: 'mock' }, { cwd: root })
    let sequence = 0
    const invoke = (name: string, args: Record<string, unknown>, caller = agent, signal = new AbortController().signal) =>
      executeToolFixture(ctx, { agent: caller, name, callId: ToolCallId(`media-test-${++sequence}`), arguments: args, signal })
    for (const card of media) {
      const result = await invoke('jubian_video', { method: 'sources', script_id: script, storyboard_id: card })
      expect(result).toMatchObject({ isError: false, value: { sources: { script_id: script, storyboard_id: card,
        sources: [{ video_url: videoUrl(card) }] } } })
    }
    const downloads = (cards: number[], folder: string) => cards.map(card => ({ storyboard_id: card, media_url: videoUrl(card),
      output_path: join(root, folder, `clip-${card}.mp4`) }))
    for (const folder of ['serial', 'batch', 'other', 'cancel', 'failure', 'shared', 'changed', 'queue', 'queued-cancel']) await mkdir(join(root, folder))
    await symlink(join(root, 'other'), join(root, 'alias'), 'junction')
    const batch = (entries: ReturnType<typeof downloads>) => ({ method: 'download_batch', script_id: script, project_dir: root, downloads: entries })
    const invokeBatch = (entries: ReturnType<typeof downloads>, caller = agent, signal = new AbortController().signal) =>
      invoke('jubian_media', batch(entries), caller, signal)
    const serialStarted = performance.now()
    for (const entry of downloads(media, 'serial')) {
      expect(await invoke('jubian_media', { method: 'download', media_kind: 'video', media_url: entry.media_url, output_path: entry.output_path }))
        .toMatchObject({ isError: false, value: { reused: false } })
    }
    const serialMs = performance.now() - serialStarted
    expect(peak).toBe(1)
    network.length = 0
    completed.length = 0
    peak = 0
    const parallelStarted = performance.now()
    const first = await invokeBatch(downloads(media.slice(0, 4), 'batch'))
    const second = await invokeBatch(downloads(media.slice(4), 'batch'))
    const parallelMs = performance.now() - parallelStarted
    expect(first).toMatchObject({ isError: false, value: { results: media.slice(0, 4).map(card => ({
      storyboard_id: card, status: 'downloaded', bytes: bytes(card).length, sha256: sha(bytes(card)), reused: false,
    })) } })
    expect(second).toMatchObject({ isError: false, value: { results: media.slice(4).map(card => ({
      storyboard_id: card, status: 'downloaded', bytes: bytes(card).length, sha256: sha(bytes(card)), reused: false,
    })) } })
    expect(peak).toBe(2)
    expect([...network].sort()).toEqual(media)
    expect(completed).not.toEqual(media)
    expect(parallelMs).toBeLessThan(serialMs)
    console.log(JSON.stringify({ serialMs: Math.round(serialMs), parallelMs: Math.round(parallelMs), peak }))
    for (const entry of downloads(media, 'batch')) {
      expect(await readFile(entry.output_path)).toEqual(bytes(entry.storyboard_id))
      const reused = await invoke('jubian_media', { method: 'download', media_kind: 'video', media_url: entry.media_url, output_path: entry.output_path })
      expect(reused).toMatchObject({ isError: false, value: { reused: true, sha256: sha(bytes(entry.storyboard_id)) } })
    }
    expect(network).toHaveLength(media.length)
    const before = network.length
    const entries = downloads(media.slice(0, 2), 'other')
    const [entry, nextEntry] = entries
    if (!entry || !nextEntry) throw new Error('Missing fixture')
    const bad = [
      [entry, { ...nextEntry, output_path: entry.output_path.toUpperCase() }],
      [entry, { ...nextEntry, output_path: entry.output_path.replace('.mp4', '.mov') }],
      [entry, { ...nextEntry, media_url: entry.media_url }],
      [entry, { ...nextEntry, media_url: 'https://example.invalid/clip.mp4' }],
      [entry, { ...nextEntry, storyboard_id: 999 }],
      [entry, { ...nextEntry, output_path: join(root, '..', 'foreign.mp4') }],
      [entry, { ...nextEntry, output_path: join(root, 'missing', 'missing.mp4') }],
      [entry, { ...nextEntry, output_path: join(root, 'alias', 'aliased.mp4') }],
      [entry, { ...nextEntry, output_path: join(root, 'other', 'clip-resume-0123456789ab-1.mp4') }],
    ]
    for (const items of bad) expect((await invokeBatch(items)).isError).toBe(true)
    expect((await invokeBatch(entries, other)).isError).toBe(true)
    expect((await invoke('jubian_media', { ...batch(entries), script_id: script + 1 })).isError).toBe(true)
    expect((await invoke('jubian_media', { ...batch(entries), resume: false })).isError).toBe(true)
    expect(network).toHaveLength(before)
    failSources = 202
    await invoke('jubian_video', { method: 'sources', script_id: script, storyboard_id: 202 })
    expect((await invokeBatch(entries)).isError).toBe(true)
    expect(network).toHaveLength(before)
    failSources = 0
    expect((await invoke('jubian_video', { method: 'sources', script_id: script, storyboard_id: 202 })).isError).toBe(false)
    await writeFile(entry.output_path, 'keep original')
    const conflicting = await invokeBatch(entries)
    expect(conflicting).toMatchObject({ isError: false, value: { results: [{ status: 'downloaded', reused: false,
      sha256: sha(bytes(entry.storyboard_id)) }, { status: 'downloaded' }] } })
    expect(await readFile(entry.output_path, 'utf8')).toBe('keep original')
    const shared = downloads(media.slice(0, 2), 'shared')
    const sharedBefore = network.length
    peak = 0
    const [sharedFirst, sharedSecond] = await Promise.all([invokeBatch(shared), invokeBatch(shared)])
    expect(sharedFirst).toMatchObject({ isError: false, value: { results: [{ reused: false }, { reused: false }] } })
    expect(sharedSecond).toMatchObject({ isError: false, value: { results: [{ reused: true }, { reused: true }] } })
    expect(network.length - sharedBefore).toBe(2)
    expect(peak).toBe(2)
    const queuedAbort = new AbortController()
    const beforeQueued = network.length
    const running = invokeBatch(downloads(media.slice(0, 2), 'queue'))
    const queued = invokeBatch(downloads(media.slice(2, 4), 'queued-cancel'), agent, queuedAbort.signal)
    queuedAbort.abort()
    await Promise.all([running, queued])
    expect(network.length - beforeQueued).toBe(2)
    fail = 202
    const failed = await invokeBatch(downloads(media.slice(0, 3), 'failure'))
    expect(failed).toMatchObject({ isError: false, value: { results: [
      { storyboard_id: 201, status: 'downloaded', reused: false },
      { storyboard_id: 202, status: 'failed' },
      { storyboard_id: 203, status: 'downloaded', reused: false },
    ] } })
    fail = 0
    const beforeRetry = network.length
    const retry = await invokeBatch(downloads(media.slice(0, 3), 'failure'))
    expect(retry).toMatchObject({ isError: false, value: { results: [
      { storyboard_id: 201, status: 'downloaded', reused: true },
      { storyboard_id: 202, status: 'downloaded', reused: false },
      { storyboard_id: 203, status: 'downloaded', reused: true },
    ] } })
    expect(network.slice(beforeRetry)).toEqual([202])
    const abort = new AbortController()
    const beforeCancel = network.length
    const pending = invokeBatch(downloads(media.slice(0, 4), 'cancel'), agent, abort.signal)
    await expect.poll(() => network.length - beforeCancel).toBe(2)
    abort.abort()
    await pending
    expect(network.length - beforeCancel).toBe(2)
    expect(active).toBe(0)

    const originalProject = join(root, 'source-project')
    const externalFolder = join(root, 'workspace-output')
    const fallbackFolder = join(root, 'workspace-fallback')
    const agentFallbackFolder = join(root, 'agent-fallback')
    const changedOwnerFolder = join(root, 'changed-owner')
    const cancelledRootFolder = join(root, 'changed-root')
    for (const folder of [originalProject, externalFolder, fallbackFolder, agentFallbackFolder, changedOwnerFolder, cancelledRootFolder]) {
      await mkdir(folder)
    }
    await writeFile(join(originalProject, 'project_config.json'), JSON.stringify({ jubian_script_id: script }))
    const workspaceBatch = (folder: string) => ({ ...batch(downloads(media.slice(0, 2), folder)), project_dir: originalProject })
    const capture = vi.fn(async () => owner)
    const acquire = vi.fn(async () => { throw new Error('No paid execution lease should be acquired') })
    ctx.provide('generationWorkspaceAuthority', { capture, acquire })
    const unverified = workspaceBatch('workspace-fallback')
    const beforeFallback = network.length
    const fallback = await invoke('jubian_media', unverified)
    expect(fallback).toMatchObject({ isError: false, value: { status: 'serial_fallback', downloaded: 0,
      reason: 'output_root_unverified', next: { tool: 'jubian_media', method: 'download', media_kind: 'video', resume: true,
        entry_indices: [0, 1] }, results: [{ status: 'not_started' }, { status: 'not_started' }] } })
    expect(network).toHaveLength(beforeFallback)
    expect(JSON.stringify(fallback.value)).not.toContain('https://')
    const serialExternalStarted = performance.now()
    for (const item of unverified.downloads) {
      await expect(readFile(item.output_path)).rejects.toMatchObject({ code: 'ENOENT' })
      const result = await invoke('jubian_media', { method: 'download', media_kind: 'video', resume: true,
        media_url: item.media_url, output_path: item.output_path })
      expect(result).toMatchObject({ isError: false, value: { sha256: sha(bytes(item.storyboard_id)) } })
    }
    const serialExternalMs = performance.now() - serialExternalStarted
    expect(network.length - beforeFallback).toBe(2)
    const agentFallback = workspaceBatch('agent-fallback')
    const [firstFallback, secondFallback] = agentFallback.downloads
    if (!firstFallback || !secondFallback) throw new Error('Missing fixture')
    modelScript.push(
      toolCallResponse('media-fallback-batch', 'jubian_media', agentFallback),
      (request) => {
        const receipt = request.messages.findLast(message => message.role === 'tool')
        const block = receipt?.content[0]
        if (block?.type !== 'text') throw new Error('Missing fallback instructions')
        expect(JSON.parse(block.text)).toMatchObject({ status: 'serial_fallback', next: { entry_indices: [0, 1] } })
        return toolCallResponse('media-fallback-first', 'jubian_media', { method: 'download', media_kind: 'video',
          resume: true, media_url: firstFallback.media_url, output_path: firstFallback.output_path })
      },
      toolCallResponse('media-fallback-second', 'jubian_media', { method: 'download', media_kind: 'video', resume: true,
        media_url: secondFallback.media_url, output_path: secondFallback.output_path }),
      textResponse('The two files were retrieved.'),
    )
    const beforeAgentFallback = network.length
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Retrieve the two selected clips.' }] }))
    await agent.whenIdle()
    expect(network.length - beforeAgentFallback).toBe(2)
    expect(await readFile(firstFallback.output_path)).toEqual(bytes(firstFallback.storyboard_id))
    expect(await readFile(secondFallback.output_path)).toEqual(bytes(secondFallback.storyboard_id))
    expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(1)
    const owned = generationWorkspaceIdentitySchema.parse({
      version: 1, authorityId: '17074fd3-b99a-468c-98d1-03b3df09218f', workspaceId: 'fixture-workspace',
      workspaceCreatedAt: '2026-01-01T00:00:00.000Z',
      workspacePath: root, membershipEpoch: '52074865-d479-4b15-8336-f7072da0a053', sessionId: agent.session.id,
    })
    owner = owned
    const beforeOwned = network.length
    peak = 0
    const ownedStarted = performance.now()
    const external = await invoke('jubian_media', workspaceBatch('workspace-output'))
    const ownedMs = performance.now() - ownedStarted
    expect(external).toMatchObject({ isError: false, value: { results: [
      { status: 'downloaded', sha256: sha(bytes(201)) }, { status: 'downloaded', sha256: sha(bytes(202)) },
    ] } })
    expect(network.length - beforeOwned).toBe(2)
    expect(peak).toBe(2)
    expect(ownedMs).toBeLessThan(serialExternalMs)
    console.log(JSON.stringify({ serialExternalMs: Math.round(serialExternalMs), ownedExternalMs: Math.round(ownedMs), peak }))
    expect(acquire).not.toHaveBeenCalled()
    owner = { ...owned, sessionId: other.session.id }
    const beforeWrongOwner = network.length
    expect(await invoke('jubian_media', workspaceBatch('changed-owner'))).toMatchObject({
      isError: false, value: { status: 'serial_fallback', downloaded: 0 },
    })
    expect(network).toHaveLength(beforeWrongOwner)
    owner = owned
    await ctx.workingDirectory.set(agent, dirname(root))
    expect(await invoke('jubian_media', workspaceBatch('changed-root'))).toMatchObject({
      isError: false, value: { status: 'serial_fallback', downloaded: 0 },
    })
    expect(network).toHaveLength(beforeWrongOwner)
    await ctx.workingDirectory.set(agent, root)
    detachDuringDownload = 201
    const revoked = workspaceBatch('changed-owner')
    revoked.downloads = revoked.downloads.slice(0, 1)
    const revokedResult = await invoke('jubian_media', revoked)
    expect(revokedResult).toMatchObject({ isError: false, value: { results: [{ status: 'failed' }] } })
    const [revokedEntry] = revoked.downloads
    if (!revokedEntry) throw new Error('Missing fixture')
    await expect(readFile(revokedEntry.output_path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(acquire).not.toHaveBeenCalled()
    expect(capture).toHaveBeenCalled()

    changeProject = 201
    const changed = downloads([201], 'changed')
    const changedResult = await invokeBatch(changed)
    expect(changedResult).toMatchObject({ isError: false, value: { results: [{ status: 'failed' }] } })
    const [changedEntry] = changed
    if (!changedEntry) throw new Error('Missing fixture')
    await expect(readFile(changedEntry.output_path)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    fetcher.mockRestore()
    await ctx.fiber.dispose()
  }
}, 30000)
