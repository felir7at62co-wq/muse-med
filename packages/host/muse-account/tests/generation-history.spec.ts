/** Desktop recovery and Cloud owner reads use the product account plugin with an isolated home and fake transport. */
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { apply, Config } from '../src/index.ts'
import type { MuseVideoProjectReader } from '../src/video-project-tools.ts'
import { writeMuseSession } from '../src/session.ts'

const baseUrl = 'https://muse.invalid'
const source = 'muse-history'
const names = ['generation_job', 'video_project', 'video_batch', 'video_settings', 'image_generate', 'video_generate',
  'video_upscale', 'subtitle_erase', 'muse_asset_manifest', 'muse_asset_generate']
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  try { for (const dispose of cleanup.splice(0).reverse()) await dispose() }
  finally { vi.unstubAllGlobals(); vi.unstubAllEnvs() }
})

async function fixture(mode: 'workspace' | 'account' | 'off' = 'workspace',
  options: { readOnly?: boolean; conflict?: boolean; pin?: string } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'muse-history-'))
  cleanup.push(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('DSH_HOME', home)
  const cwd = join(home, 'work'), assets = join(cwd, 'drama', 'assets')
  await mkdir(assets, { recursive: true })
  const sessionFile = join(home, 'session.json')
  const login = (username = 'test') => writeMuseSession(sessionFile, { baseUrl, username, cookie: '__Host-muse=Tk9_Tk9_Tk9_Tk9_x' })
  const ctx = new Context()
  cleanup.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(FsLocal, { cwd })
  await ctx.plugin(SandboxPolicy, { mode: options.readOnly ? 'read-only' : 'workspace-write' })
  const driver = await mountAgentLoopTestHarness(ctx)
  const agent = await driver.create(SessionId('history-session'), {}, { cwd })
  const requests: string[] = []
  let handler: (path: string, init?: RequestInit) => Response | Promise<Response> = () => new Response(null, { status: 403 })
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const path = url.origin === baseUrl ? url.pathname + url.search : url.origin + url.pathname
    requests.push((init?.method ?? 'GET') + ' ' + path)
    return handler(path, init)
  }))
  const subscribed = vi.fn(() => Promise.resolve('subscription'))
  if (options.conflict) {
    for (const name of ['image_generate', 'video_generate']) {
      ctx.tools.register(defineTool({ name, description: 'Subscription', parameters: { prompt: { type: 'string', required: true } },
        output: { schema: { type: 'json' }, render: () => [] }, execute: subscribed }))
    }
  }
  const pinFile = join(home, 'test-pin')
  if (options.pin) await writeFile(pinFile, options.pin)
  await apply(ctx, Config({ baseUrl, accountHome: home, generationHistory: mode, generationTools: false,
    ...(options.pin ? { accountPinFile: pinFile } : {}),
    videoGeneration: false, refreshOnDemand: true }))
  let seq = 0
  const call = async (name: string, args: object) => await executeToolFixture(ctx, {
    name, arguments: args, agent, signal: new AbortController().signal, callId: ToolCallId('history-' + String(++seq)),
  })
  return { home, cwd, assets, ctx, pinFile, requests, login, sessionFile, call, subscribed,
    respond: (next: typeof handler) => { handler = next } }
}

it('registers ten deferred history tools on Desktop without enabling submissions or requiring a login', async () => {
  const { ctx, requests } = await fixture()
  const found = ctx.tools.schemas().filter(tool => names.includes(tool.name))
  expect(found.map(tool => tool.name).sort()).toEqual([...names].sort())
  for (const tool of found) expect(tool.description).toMatch(/history|历史/iu)
  expect(ctx.tools.schemas().map(tool => tool.name)).not.toContain('muse_asset_card')
  expect(requests).toEqual([])
})

it('keeps only the Cloud owner service and leaves an unconfigured host off', async () => {
  for (const mode of ['account', 'off'] as const) {
    const { ctx, requests, login, respond } = await fixture(mode)
    expect(ctx.tools.schemas().filter(tool => names.includes(tool.name))).toEqual([])
    await login()
    respond(() => Response.json({ job_id: 'job-1', kind: 'image', state: 'done', outputs: [] }))
    if (mode === 'account') {
      await expect(ctx.museAccount.generationJob('job-1')).resolves.toMatchObject({ job_id: 'job-1' })
      expect(requests).toEqual(['GET /api/muse/gen/jobs/job-1'])
    } else {
      await expect(ctx.museAccount.generationJob('job-1')).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
      expect(requests).toEqual([])
    }
  }
})

const image = { job_id: 'job-1', request_id: 'first', kind: 'image', state: 'done',
  outputs: [{ ref: 'out-1', kind: 'image' }], cost: { state: 'exact', fen: 39 } }
const link = { ref: 'out-1', kind: 'image', mime: 'image/png', ok: true, bytes: 4,
  url: 'https://storage.invalid/file.png?signature=temporary', expires_at: 4_000_000_000 }
const get = { source, action: 'get', job_id: 'job-1' }
const save = { ...get, action: 'save', dir: 'retrieved' }
const project = 'pj_0000000000000001', episode = 'ep_0000000000000002'
const shot = 'sh_0000000000000003', clip = 'cl_0000000000000004'
const batchId = 'vb0123456789'
const at = '2026-01-01T00:00:00Z'

it('keeps history disjoint from explicit production flags and connector mirroring', async () => {
  const { home } = await fixture('off')
  for (const options of [{ generationTools: true }, { videoGeneration: true }, { jubianConsoleTokenRef: 'legacy' }]) {
    const ctx = new Context()
    cleanup.push(async () => { await ctx.fiber.dispose() })
    await expect(apply(ctx, Config({ baseUrl, accountHome: home, generationHistory: 'workspace', ...options })))
      .rejects.toThrow('generationHistory cannot enable')
  }
})

it('distinguishes subscription names and never dispatches to them for a historical lookup', async () => {
  const { ctx, login, respond, call, subscribed } = await fixture('workspace', { conflict: true })
  expect(ctx.tools.schemas().map(tool => tool.name)).toEqual(expect.arrayContaining([...names, 'muse_image_history', 'muse_video_history']))
  await login()
  respond(() => Response.json(image))
  expect(await call('muse_image_history', get)).toMatchObject({ value: { state: 'ok', source,
    job: { ...image, outputs: [{ ref: 'out-1', type: 'image' }] } } })
  expect(await call('muse_video_history', get)).toMatchObject({ value: { state: 'failed', code: 'invalid-response' } })
  expect(subscribed).not.toHaveBeenCalled()
})

it('reads local versions, selection, prompt, portrait and original request links without login, actions or file changes', async () => {
  const { assets, requests, call } = await fixture()
  const file = join(assets, 'asset-card.json')
  const versions = [{ n: 1, at, state: 'done', file: 'assets/hero.png', job_id: 'job-1', request_id: 'first',
    quote_fen: 42, cost_fen: 39, portrait: { char_id: 'c_alpha', status: 'pending', checked_at: at } },
  { n: 2, at, state: 'making', quote_fen: null, job_id: 'unsettled', request_id: 'again', batch: 'second', redo_of: 1 }]
  const original = JSON.stringify({ version: 1, read: { done: 3, of: 5 },
    items: ['character', 'scene', 'prop'].map((category, n) => ({ id: 'a' + String(n), category, prompt: '雾中', name: '素材' + String(n),
      ...(n === 0 ? { picked: 1, versions } : { versions: [] }) })) })
  await writeFile(file, original)
  const manifest = await call('muse_asset_manifest', { project: 'drama' })
  expect(manifest).toMatchObject({ value: { source: 'workspace', read_only: true, read: { done: 3, of: 5 }, items: [
    { id: 'a0', category: 'character', picked: 1, prompt: '雾中', version_list: [
      { n: 1, file: 'assets/hero.png', portrait: 'c_alpha', job_id: 'job-1', cost_fen: 39 }, { n: 2, state: 'making', redo_of: 1 }] },
    { id: 'a1', category: 'scene' }, { id: 'a2', category: 'prop' }] } })
  const args = { action: 'history', project: 'drama', ids: ['a0'], request_id: 'second' }
  for (let i = 0; i < 2; i++) {
    expect(await call('muse_asset_generate', args)).toMatchObject({ value: { items: [
      { id: 'a0', picked: 1, version_list: [{ n: 2, request_id: 'again', redo_of: 1, job_id: 'unsettled' }] }] } })
  }
  expect(await call('muse_asset_generate', { ...args, request_id: 'new' })).toMatchObject({ value: { code: 'not-found' } })
  expect(await readFile(file, 'utf8')).toBe(original)
  expect(requests).toEqual([])
})

it('does not follow manifest or project links escaping the Session or create an absent manifest', async () => {
  const { home, cwd, assets, requests, call } = await fixture()
  const external = join(home, 'outside.json')
  await writeFile(external, JSON.stringify({ version: 1, title: 'OUTSIDE', items: [] }))
  await symlink(external, join(assets, 'asset-card.json'))
  await symlink(home, join(cwd, 'outside'))
  for (const folder of ['drama', 'outside', '..', '.']) {
    const result = await call('muse_asset_manifest', { project: folder })
    expect(result).toMatchObject({ value: { state: 'failed' } })
    expect(JSON.stringify(result)).not.toContain('OUTSIDE')
  }
  await expect(readFile(join(cwd, 'assets', 'asset-card.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(requests).toEqual([])
})

it('accepts no legacy submission, setting change, selection, use of another channel or unscoped receipt even when signed in', async () => {
  const { requests, call, login } = await fixture()
  await login()
  for (const [name, args] of [
    ['image_generate', { request_id: 'new', items: [{ prompt: 'new' }] }],
    ['video_generate', { request_id: 'new', episodes: [] }],
    ['subtitle_erase', { request_id: 'new', file: 'shot.mp4' }],
    ['video_upscale', { ...get, action: 'submit' }],
    ['video_project', { source, action: 'choose', kind: 'shot', id: shot, clip_id: clip }],
    ['video_project', { source, action: 'create', kind: 'project' }],
    ['video_settings', { source, action: 'set', model: 'new' }],
    ['video_batch', { source, action: 'resume', batch_id: batchId }],
    ['video_batch', { source, action: 'stop', batch_id: batchId }],
    ['muse_asset_manifest', { project: 'drama', pick: { id: 'a', n: 2 } }],
    ['muse_asset_generate', { project: 'drama', request_id: 'new' }],
    ['generation_job', { ...get, source: 'jubian-official' }],
    ['generation_job', { ...get, source: 'jubian-direct' }],
    ['generation_job', { action: 'get', job_id: 'job-1' }],
    ['generation_job', { source, action: 'list', who: 'other' }],
  ] as const) expect(await call(name, args), name).toMatchObject({ isError: true })
  expect(requests).toEqual([])
})

it.each([['image_generate', 'image'], ['video_generate', 'video'], ['video_upscale', 'upscale'], ['subtitle_erase', 'erase']])(
  'retains %s receipts as their actual kind and never spends on lookup', async (name, kind) => {
    const { call, requests, login, respond } = await fixture()
    await login()
    respond(() => Response.json({ ...image, kind, state: 'uncertain', cost: { state: 'unpriced', fen: null }, outputs: [] }))
    expect(await call(name, get)).toMatchObject({ value: { source, state: 'ok',
      job: { kind, job_id: 'job-1', state: 'uncertain', cost: { fen: null, state: 'unpriced' } } } })
    expect(requests).toEqual(['GET /api/muse/gen/jobs/job-1'])
  })

it('reads projects, episodes, chosen shots, clip candidates and task identities with no writable project method', async () => {
  const { ctx, login, call, requests, respond } = await fixture()
  await login()
  const replacement = 'cl_0000000000000005'
  const oldClip = { id: clip, job_id: 'original', shots: [shot], episode_id: episode, project_id: project,
    media: { url: link.url, tos_key: 'hidden-object' } }
  const replies = new Map<string, object>([
    ['projects', { projects: [{ id: project }] }],
    ['projects/' + project, { id: project, rev: 6, episodes: [{ id: episode }] }],
    ['episodes/' + episode + '/shots', { episode_id: episode, number: 1,
      shots: [{ id: shot, chosen_clip: clip, chosen: { id: clip } }], next_cursor: null }],
    ['clips?shot=' + shot, { clips: [oldClip, { ...oldClip, id: replacement, replaces: clip }] }],
  ])
  respond(path => Response.json(replies.get(path.slice('/api/muse/video-projects/'.length)) ?? {}, { status: 200 }))
  const read = (args: object) => call('video_project', { source, ...args })
  expect(await read({ action: 'list', kind: 'project' })).toMatchObject({ value: { value: { projects: [{ id: project }] } } })
  expect(await read({ action: 'get', kind: 'project', id: project }))
    .toMatchObject({ value: { value: { rev: 6, episodes: [{ id: episode }] } } })
  expect(await read({ action: 'list', kind: 'shot', episode_id: episode }))
    .toMatchObject({ value: { value: { shots: [{ id: shot, chosen_clip: clip, chosen: { id: clip } }] } } })
  const clips = await read({ action: 'list', kind: 'clip', shot_id: shot })
  expect(clips).toMatchObject({ value: { value: { clips: [{ id: clip, job_id: 'original' }, { id: replacement, replaces: clip }] } } })
  expect(JSON.stringify(clips)).not.toMatch(/signature|hidden-object/iu)
  const reader = ctx.get('museVideoProjects') as MuseVideoProjectReader
  expect(await reader.episode(episode)).toMatchObject({ id: episode, shots: [{ id: shot, chosen_clip: clip, chosen: { id: clip } }] })
  await expect(reader.choose(shot, clip)).rejects.toMatchObject({ code: 'forbidden' })
  expect(requests).toHaveLength(5)
  expect(requests.every(route => route.startsWith('GET /api/muse/video-projects/'))).toBe(true)
})

it('stops on unavailable shot pagination instead of trying the legacy full episode route', async () => {
  const { ctx, requests, respond, login } = await fixture()
  await login()
  respond(() => Response.json({ code: 'not_found', reason: '没有这个地址' }, { status: 404 }))
  const reader = ctx.get('museVideoProjects') as MuseVideoProjectReader
  await expect(reader.episode(episode)).rejects.toMatchObject({ code: 'invalid-input' })
  expect(requests).toEqual(['GET /api/muse/video-projects/episodes/' + episode + '/shots'])
})

it('rejects mismatched project, shot page and clip scopes, stops on stale cursors and never broadens the search', async () => {
  const { call, login, requests, respond } = await fixture()
  await login()
  respond(() => Response.json({ id: 'pj_0000000000000009', episodes: [], private: 'wrong project' }))
  const read = (args: object) => call('video_project', { source, ...args })
  const failed = { value: { state: 'failed', code: 'invalid-response' } }
  expect(await read({ action: 'get', kind: 'project', id: project })).toMatchObject(failed)
  respond(() => Response.json({ episode_id: 'ep_0000000000000009', number: 1, shots: [], next_cursor: null }))
  expect(await read({ action: 'list', kind: 'shot', episode_id: episode })).toMatchObject(failed)
  respond(() => Response.json({ clips: [{ id: clip, shots: ['sh_0000000000000009'],
    project_id: project, episode_id: episode }] }))
  expect(await read({ action: 'list', kind: 'clip', shot_id: shot })).toMatchObject(failed)
  respond(() => Response.json({ code: 'stale' }, { status: 409 }))
  expect(await read({ action: 'list', kind: 'shot', episode_id: episode, cursor: 'prev' }))
    .toMatchObject({ value: { state: 'refused', status: 409 } })
  expect(requests).toEqual(['GET /api/muse/video-projects/projects/' + project,
    'GET /api/muse/video-projects/episodes/' + episode + '/shots', 'GET /api/muse/video-projects/clips?shot=' + shot,
    'GET /api/muse/video-projects/episodes/' + episode + '/shots?cursor=prev'])
})

it('retains an unavailable saved model and its exact durations without selecting a replacement', async () => {
  const { ctx, call, login, requests, respond } = await fixture()
  const set = vi.fn()
  ctx.provide('museBotSettings', { get: async () => ({ model: 'old', seconds: 4, saved_at: at }), set })
  await login()
  respond(() => Response.json({ image: { models: [] }, video: { models: [{ id: 'old', durations: [4, 6],
    status: 'unavailable', reason: 'archived' }] }, erase: null, upscale: null }))
  expect(await call('video_settings', { source, action: 'get' })).toMatchObject({ value: {
    settings: { model: 'old', seconds: 4 }, models: [{ id: 'old', durations: [4, 6] }] } })
  expect(set).not.toHaveBeenCalled()
  expect(requests).toEqual(['GET /api/muse/gen/models'])
})

it('shows exact and unknown prices and failure reasons separately on one page', async () => {
  const { call, requests, respond, login } = await fixture()
  await login()
  respond(() => Response.json({ next: 'next-page', items: [image, { job_id: 'job-2', kind: 'image', state: 'failed',
    error: { kind: 'denied', text: '找不到素材', hint: 'try another channel' }, cost: { fen: null, state: 'unpriced' } }] }))
  const answer = await call('generation_job', { source, action: 'list', project: 'A', kind: 'image', limit: 2 })
  expect(answer).toMatchObject({ value: { next: 'next-page', items: [
    { cost: { fen: 39, state: 'exact' } }, { state: 'failed', error: { text: '找不到素材' }, cost: { fen: null, state: 'unpriced' } }] } })
  expect(JSON.stringify(answer)).not.toContain('try another')
  expect(requests).toHaveLength(1)
  expect(requests[0]).toContain('project=A')
})

it('refuses foreign principals, missing login, server denial, throttling, unknown acceptance and mismatched ids', async () => {
  const { ctx, call, login, respond, requests } = await fixture()
  expect(await call('generation_job', get)).toMatchObject({ value: { state: 'failed', code: 'sign-in-required' } })
  await login()
  const other = ctx.extend({ invocation: { peer: { principal: { kind: 'guest' } } } }).museAccount
  await expect(other.generationJob('job-1')).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  await expect(other.generationMedia(['out-1'], 'full')).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  await expect(other.videoBatch(batchId)).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  expect(requests).toEqual([])
  for (const status of [401, 403, 404, 429, 503]) {
    respond(() => Response.json({ reason: 'private' }, { status }))
    const outcome = await call('generation_job', save)
    expect(outcome).toMatchObject({ value: { state: 'failed' } })
    expect(JSON.stringify(outcome)).not.toContain('private')
  }
  respond(() => { throw new Error('connection closed') })
  expect(await call('generation_job', save)).toMatchObject({ value: { state: 'failed' } })
  respond(() => Response.json({ ...image, job_id: 'job-2' }))
  expect(await call('generation_job', save)).toMatchObject({ value: { state: 'failed', code: 'invalid-response' } })
  expect(requests).toEqual(Array(7).fill('GET /api/muse/gen/jobs/job-1'))
})

it('downloads only original bytes with a separate unauthenticated file request and never overwrites existing files', async () => {
  const { cwd, call, login, respond, requests } = await fixture()
  await login()
  respond((path, init) => {
    if (path === '/api/muse/gen/jobs/job-1') return Response.json(image)
    if (path === '/api/muse/gen/media') {
      if (typeof init?.body !== 'string') throw new Error('Media signing must send JSON')
      expect(JSON.parse(init.body)).toEqual({ refs: ['out-1'], size: 'full' })
      return Response.json({ items: [link] })
    }
    expect(path).toBe('https://storage.invalid/file.png')
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).has('cookie')).toBe(false)
    return new Response('data')
  })
  const answer = await call('generation_job', save)
  expect(answer).toMatchObject({ value: { source, state: 'saved', job_id: 'job-1',
    files: [{ path: join('retrieved', 'job-1', '1.png'), bytes: 4 }] } })
  expect(JSON.stringify(answer)).not.toMatch(/signature|storage\.invalid|cookie/iu)
  const file = join(cwd, 'retrieved', 'job-1', '1.png')
  expect(await readFile(file, 'utf8')).toBe('data')
  await writeFile(file, 'existing')
  expect(await call('generation_job', save)).toMatchObject({ value: { state: 'failed', files: [{ code: 'exists' }] } })
  expect(await readFile(file, 'utf8')).toBe('existing')
  expect(requests).toEqual(['GET /api/muse/gen/jobs/job-1', 'POST /api/muse/gen/media', 'GET https://storage.invalid/file.png',
    'GET /api/muse/gen/jobs/job-1', 'POST /api/muse/gen/media'])
})

it('reports partial jobs per file, keeps a missing output missing and does not repeat a transfer', async () => {
  const { call, login, respond, requests } = await fixture()
  await login()
  respond((path) => {
    if (path.endsWith('job-1')) return Response.json({ ...image, outputs: [...image.outputs, { kind: 'image', ref: 'out-2' }] })
    if (path.endsWith('/media')) return Response.json({ items: [link, { ref: 'out-2', ok: false, code: 'gone' }] })
    return new Response('data')
  })
  expect(await call('generation_job', save)).toMatchObject({ value: { state: 'partial',
    files: [{ index: 1, bytes: 4 }, { index: 2, code: 'gone' }] } })
  expect(requests).toHaveLength(3)
})

it('rejects read-only or escaping destinations before requesting storage links', async () => {
  for (const readOnly of [true, false]) {
    const { cwd, home, call, login, respond, requests } = await fixture('workspace', { readOnly })
    await login()
    respond(() => Response.json(image))
    if (!readOnly) await symlink(home, join(cwd, 'retrieved'))
    expect(await call('generation_job', save)).toMatchObject({ value: { state: 'failed' } })
    expect(await call('generation_job', { ...save, dir: '../elsewhere' })).toMatchObject({ value: { state: 'failed' } })
    expect(requests.every(path => path === 'GET /api/muse/gen/jobs/job-1')).toBe(true)
    await expect(readFile(join(home, 'job-1', '1.png'))).rejects.toMatchObject({ code: 'ENOENT' })
  }
})

it.each(['metadata', 'signing', 'bytes'] as const)('refuses a changed login during %s without publishing data', async (stage) => {
  const { cwd, login, call, respond, requests } = await fixture()
  await login('first')
  respond(async (path) => {
    const step = path.endsWith('job-1') ? 'metadata' : path.endsWith('/media') ? 'signing' : 'bytes'
    if (stage === step) await login('other')
    if (step === 'metadata') return Response.json({ ...image, prompt: 'private' })
    if (step === 'signing') return Response.json({ items: [link] })
    return new Response('data')
  })
  const result = await call('generation_job', save)
  expect(result).toMatchObject({ value: { state: 'failed', code: 'forbidden' } })
  expect(JSON.stringify(result)).not.toMatch(/private|signature|storage\.invalid/iu)
  await expect(readFile(join(cwd, 'retrieved', 'job-1', '1.png'))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(requests).toHaveLength(stage === 'metadata' ? 1 : stage === 'signing' ? 2 : 3)
})

it('checks the entire project read under one login and refuses a stale page before asking for another', async () => {
  const { ctx, requests, respond, login } = await fixture()
  await login()
  respond(async () => {
    await login('other')
    return Response.json({ episode_id: episode, number: 1, shots: [{ id: shot }], next_cursor: 'after' })
  })
  const reader = ctx.get('museVideoProjects') as MuseVideoProjectReader
  await expect(reader.episode(episode)).rejects.toMatchObject({ code: 'forbidden' })
  expect(requests).toEqual(['GET /api/muse/video-projects/episodes/' + episode + '/shots'])
})

async function saveBatch(home: string, session = 'history-session', authorized = true) {
  const folder = join(home, 'generation', 'batches')
  await mkdir(folder, { recursive: true })
  const file = join(folder, batchId + '.json')
  const part = { prompt: 'private', refs: [], files: [], duration_sec: 5, estimate_fen: 32, retries: 0, earlier_fen: 0 }
  const raw = JSON.stringify({ version: 1, revision: 4, batch_id: batchId, state: 'running', session_id: session, cwd: null,
    project: 'project', params: { model: 'old', resolution: null, ratio: null }, notified: false, created_at: at,
    started_at: at, finished_at: null, episodes: [{ episode: '1', shots: [
      { ...part, seq: 1, shot: '1', state: 'done', ...(authorized ? { job_id: 'job-1' } : {}),
        outputs: [{ ref: 'out-1' }], cost: { fen: 31, state: 'exact' } },
      { ...part, seq: 2, shot: '2', state: 'queued', sent: { key: 'pending', carded: true,
        body: { model: 'old', duration_sec: 5, prompt: part.prompt } } },
    ] }] })
  await writeFile(file, raw)
  return { file, raw }
}

it('reads a local batch only in its original Session with corroborating jobs, never marks a run interrupted or resubmits', async () => {
  const { home, call, login, respond, requests } = await fixture()
  await login()
  const args = { source, action: 'get', batch_id: batchId, episode: '1' }
  await saveBatch(home, 'foreign')
  expect(await call('video_batch', args)).toMatchObject({ value: { code: 'forbidden' } })
  await saveBatch(home, 'history-session', false)
  expect(await call('video_batch', args)).toMatchObject({ value: { code: 'forbidden' } })
  expect(requests).toEqual([])
  const { file, raw } = await saveBatch(home)
  respond(() => Response.json({ ...image, kind: 'video' }))
  const answer = await call('video_batch', args)
  expect(answer).toMatchObject({ value: { snapshot: true, batch: { state: 'running',
    spent: { fen: 31, state: 'partly-unpriced' }, shots: [{ job_id: 'job-1' }, { state: 'uncertain', possibly_charged: true }] } } })
  expect(JSON.stringify(answer)).not.toContain('private')
  expect(await readFile(file, 'utf8')).toBe(raw)
  expect(requests).toEqual(['GET /api/muse/gen/jobs/job-1'])
})

it('supports owner-only Cloud job, media and batch reads without exposing a producer, project workspace or batch runner', async () => {
  const { ctx, requests, login, home, respond } = await fixture('account')
  await login()
  const { file, raw } = await saveBatch(home)
  respond(path => path.endsWith('job-1') ? Response.json({ ...image, kind: 'video' })
    : Response.json({ items: [link] }))
  expect(await ctx.museAccount.generationMedia(['out-1'], 'full')).toMatchObject([{ ref: 'out-1', url: link.url }])
  expect(await ctx.museAccount.videoBatch(batchId, '1'))
    .toMatchObject({ batch_id: batchId, shots: [{ job_id: 'job-1' }, { state: 'uncertain' }] })
  expect(ctx.get('museVideoProjects')).toBeUndefined()
  await expect(ctx.museAccount.videoBatchStop(batchId)).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
  await expect(ctx.museAccount.videoEstimate(batchId, {})).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
  await expect(ctx.museAccount.videoBatchActivity([])).rejects.toMatchObject({ code: 'muse-gen/not-offered' })
  await login('second')
  respond(() => new Response(null, { status: 403 }))
  await expect(ctx.museAccount.videoBatch(batchId, '1')).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  expect(await readFile(file, 'utf8')).toBe(raw)
  expect(requests).toEqual(['POST /api/muse/gen/media', 'GET /api/muse/gen/jobs/job-1', 'GET /api/muse/gen/jobs/job-1'])
})

it('requires the stable pinned user, rechecks the pin after a reply and never clears the saved login', async () => {
  const valid = 'a'.repeat(16)
  const { ctx, login, respond, requests, pinFile, sessionFile } = await fixture('account', { pin: valid })
  await login()
  const before = await readFile(sessionFile)
  for (const response of [{ username: 'same' }, { username: 'same', accountId: 'b'.repeat(16) }]) {
    respond(() => Response.json(response))
    await expect(ctx.museAccount.generationJob('job-1')).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  }
  expect(requests).toEqual(['GET /api/muse.account', 'GET /api/muse.account'])
  respond(async (path) => {
    if (path === '/api/muse.account') return Response.json({ username: 'same', accountId: valid })
    await writeFile(pinFile, 'c'.repeat(16))
    return Response.json(image)
  })
  await expect(ctx.museAccount.generationJob('job-1')).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  expect(requests.slice(2)).toEqual(['GET /api/muse.account', 'GET /api/muse/gen/jobs/job-1'])
  expect(await readFile(sessionFile)).toEqual(before)
})

it('withholds the Cloud list after a login revision changes, including a replacement with the same username', async () => {
  const { ctx, login, respond, requests } = await fixture('account')
  await login()
  respond(async () => {
    await login()
    return Response.json({ items: [], next: null, window: { from: '2026-01-01', to: '2026-01-02' } })
  })
  await expect(ctx.museAccount.generationJobs({})).rejects.toMatchObject({ code: 'muse-gen/forbidden' })
  expect(requests).toHaveLength(1)
})

it('returns only an authorized owner page on Cloud without calling native or official production operations', async () => {
  const { ctx, login, respond, requests } = await fixture('account')
  await login()
  const page = { items: [], next: null, window: { from: '2026-01-01', to: '2026-01-02' } }
  respond(() => Response.json(page))
  await expect(ctx.museAccount.generationJobs({})).resolves.toEqual(page)
  expect(requests).toEqual(['GET /console/api/generations'])
})

it('cleans up interrupted downloads and leaves no outstanding job or temporary file on sign-out', async () => {
  const { ctx, cwd, call, login, respond, requests } = await fixture()
  await login()
  let ready!: () => void
  const started = new Promise<void>((resolve) => { ready = resolve })
  respond((path, init) => {
    if (path.endsWith('job-1')) return Response.json(image)
    if (path.endsWith('/media')) return Response.json({ items: [link] })
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array([1]))
        init?.signal?.addEventListener('abort', () => { controller.error(new Error('stopped')) }, { once: true })
        ready()
      },
    }))
  })
  const pending = call('generation_job', save)
  await started
  ctx.emit('muse-account/session-changed')
  expect(await pending).toMatchObject({ value: { state: 'failed', code: 'forbidden' } })
  expect(await readdir(join(cwd, 'retrieved', 'job-1'))).toEqual([])
  expect(requests).toHaveLength(3)
})
