/** `video_project`: each call maps to one gateway route, and the gateway's answers, refusals included, reach the model as sent. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import { mountMuseVideoProjectTools, videoProjectReader, videoProjectRoute, type VideoProjectArgs } from '../src/video-project-tools.ts'

const P = 'pj_0123456789abcdef', E = 'ep_0123456789abcdef', S = 'sh_0123456789abcdef', C = 'cl_0123456789abcdef'
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

async function fixture(answer: MuseGenerationClient['videoProject']) {
  const ctx = new Context(); contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  const videoProject = vi.fn(answer)
  const client: Pick<MuseGenerationClient, 'videoProject'> = { videoProject }
  await ctx.plugin({ inject: ['tools'], apply: (scope: Context) => { mountMuseVideoProjectTools(scope, client) } }).await()
  let next = 0
  const call = async (args: object) => {
    const result = await executeToolFixture(ctx, { name: 'video_project', arguments: args, callId: ToolCallId(`vp-${++next}`), signal: new AbortController().signal })
    return JSON.parse(JSON.stringify((result as { value: unknown }).value)) as Record<string, unknown>
  }
  return { ctx, call, videoProject }
}

it('maps each action and kind to one gateway route', () => {
  const route = (args: Partial<VideoProjectArgs>) => videoProjectRoute({ action: 'get', kind: 'project', ...args })
  expect(route({ action: 'list' })).toEqual({ method: 'GET', path: 'projects' })
  expect(route({ id: P })).toEqual({ method: 'GET', path: `projects/${P}` })
  expect(route({ kind: 'episode', id: E })).toEqual({ method: 'GET', path: `episodes/${E}` })
  expect(route({ action: 'create', kind: 'shot', episode_id: E, fields: { seconds: 5.2, prompt: '新婚夜' } }))
    .toEqual({ method: 'POST', path: 'shots', body: { seconds: 5.2, prompt: '新婚夜', episode_id: E } })
  expect(route({ action: 'update', kind: 'shot', id: S, rev: 3, fields: { prompt: '改' } }))
    .toEqual({ method: 'PATCH', path: `shots/${S}`, body: { prompt: '改', rev: 3 } })
  expect(route({ action: 'delete', kind: 'episode', id: E, rev: 2 })).toEqual({ method: 'DELETE', path: `episodes/${E}?rev=2` })
  expect(route({ action: 'choose', kind: 'shot', id: S, clip_id: C })).toEqual({ method: 'POST', path: `shots/${S}/choose`, body: { clip_id: C } })
  expect(route({ action: 'list', kind: 'clip', shot_id: S })).toEqual({ method: 'GET', path: `clips?shot=${S}` })
  expect(route({ action: 'list', kind: 'clip', episode_id: E })).toEqual({ method: 'GET', path: `clips?episode=${E}` })
  expect(route({ action: 'list', kind: 'clip', project_id: P })).toEqual({ method: 'GET', path: `clips?project=${P}` })
  expect(route({ action: 'create', fields: { name: '新剧' } })).toEqual({ method: 'POST', path: 'projects', body: { name: '新剧' } })
  expect(route({ action: 'create', kind: 'episode', project_id: P, fields: { number: 1 } }))
    .toEqual({ method: 'POST', path: 'episodes', body: { project_id: P, number: 1 } })
  expect(route({ action: 'update', kind: 'clip', id: C, fields: { reason: '保留版本' } }))
    .toEqual({ method: 'PATCH', path: `clips/${C}`, body: { reason: '保留版本' } })
  expect(route({ action: 'media', kind: 'clip', id: C })).toEqual({ method: 'GET', path: `clips/${C}/media` })
  expect(route({ action: 'create', kind: 'clip', project_id: P, episode_id: E, fields: { shot_ids: [S], jubian: { task_id: 1 } } }))
    .toEqual({ method: 'POST', path: 'clips', body: { entrance: 'jubian', shot_ids: [S], jubian: { task_id: 1 }, project_id: P, episode_id: E } })
  const refusal = (args: Partial<VideoProjectArgs>) => {
    try { route(args) } catch (error) { return error instanceof MuseGenerationError ? [error.code, error.reason] : error }
    return undefined
  }
  expect(refusal({ action: 'update', kind: 'shot', id: S })).toEqual(['invalid-input', 'update 和 delete 要带上读到的 rev。'])
  expect(refusal({ action: 'delete', kind: 'clip', id: C })).toEqual(['invalid-input', '片子不能删；重新生成的会记着它替换了哪一条。'])
  expect(refusal({ kind: 'shot', id: S })).toEqual(['invalid-input', '镜头用 list shot 按集分页读取，也可以用 get episode 读整集。'])
  expect(refusal({ id: '../projects' })).toEqual(['invalid-input', '需要 id。'])
  expect(refusal({ action: 'list', kind: 'episode' })).toEqual(['invalid-input', '集数用 get project 看。'])
  expect(refusal({ action: 'choose', id: P, clip_id: C })).toEqual(['invalid-input', 'choose 用在 shot 上，配 clip_id。'])
  expect(refusal({ action: 'media', id: P })).toEqual(['invalid-input', 'media 用在 clip 上。'])
})

it('passes answers on, keeps a refusal with its reason and current object, and reports a missing login', async () => {
  const current = { id: S, rev: 4, prompt: '别人改过的' }
  const f = await fixture(async (method, path) => {
    if (path === `episodes/${E}`) return { status: 200, body: { id: E, shots: [] } }
    if (method === 'PATCH') return { status: 409, body: { code: 'stale', reason: '别人刚改过，这是现在的样子', current } }
    throw new MuseGenerationError('sign-in-required')
  })
  expect(await f.call({ action: 'get', kind: 'episode', id: E })).toEqual({ state: 'ok', value: { id: E, shots: [] } })
  expect(await f.call({ action: 'update', kind: 'shot', id: S, rev: 3, fields: { prompt: '改' } }))
    .toEqual({ state: 'refused', status: 409, code: 'stale', reason: '别人刚改过，这是现在的样子', current })
  expect(f.videoProject).toHaveBeenLastCalledWith('PATCH', `shots/${S}`, { prompt: '改', rev: 3 }, expect.any(AbortSignal))
  expect((await f.call({ action: 'list', kind: 'project' })).state).toBe('failed')
  const wrong = await f.call({ action: 'delete', kind: 'clip', id: C })
  expect(wrong).toMatchObject({ state: 'failed', code: 'invalid-input', reason: '片子不能删；重新生成的会记着它替换了哪一条。' })
  expect(f.videoProject).toHaveBeenCalledTimes(3)
})

it('tells the agent after a shot changes that the shot script in the working folder is its to change, and nothing after other changes', async () => {
  const f = await fixture(async () => ({ status: 200, body: { id: S, rev: 4 } }))
  for (const args of [{ action: 'update', kind: 'shot', id: S, rev: 3, fields: { prompt: '先看到湿透的袖口' } },
    { action: 'create', kind: 'shot', episode_id: E, fields: { prompt: '新镜头' } }, { action: 'delete', kind: 'shot', id: S, rev: 4 }]) {
    const result = await f.call(args)
    expect(result).toMatchObject({ state: 'ok', value: { id: S, rev: 4 } })
    expect(String(result['guidance'])).toContain('change it there to match in this turn without asking the person again')
  }
  expect(await f.call({ action: 'update', kind: 'episode', id: E, rev: 1, fields: { title: '雨夜' } })).toEqual({ state: 'ok', value: { id: S, rev: 4 } })
})

it('reads projects, episodes and clip links for the cut card, and turns a refusal into a coded error with the gateway reason', async () => {
  const videoProject = vi.fn(async (_method: string, path: string) => path.startsWith('episodes/')
    ? { status: 200, body: { episode_id: E, number: 3, shots: [], next_cursor: null } }
    : { status: 403, body: { code: 'forbidden', reason: '你不能改这个项目' } })
  const reader = videoProjectReader({ videoProject })
  expect(await reader.episode(E)).toEqual({ id: E, number: 3, shots: [] })
  await expect(reader.project(P)).rejects.toMatchObject({ code: 'forbidden', reason: '你不能改这个项目' })
  await expect(reader.media('../x')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(videoProject.mock.calls.map(call => call[1])).toEqual([`episodes/${E}/shots`, `projects/${P}`])
})

it('guides oversized episode reads to shot pages and passes the continuation cursor', async () => {
  const cursor = `${E}.9.8`
  const page = { episode_id: E, number: 1, shots: [{ id: S }], next_cursor: cursor }
  const f = await fixture(async (_method, path) => {
    if (path === `episodes/${E}`) throw new MuseGenerationError('invalid-response')
    return { status: 200, body: page }
  })
  expect(await f.call({ action: 'get', kind: 'episode', id: E })).toMatchObject({
    state: 'failed', code: 'invalid-response', guidance: 'Read the shots in pages with list shot and episode_id.',
  })
  expect(await f.call({ action: 'list', kind: 'shot', episode_id: E })).toEqual({ state: 'ok', value: page })
  await f.call({ action: 'list', kind: 'shot', episode_id: E, cursor, limit: 3 })
  expect(f.videoProject.mock.calls.at(-1)?.slice(0, 3)).toEqual(['GET', `episodes/${E}/shots?cursor=${cursor}&limit=3`, undefined])
})

it('reads every page for the cut card and falls back on a gateway without the shot route', async () => {
  const cursor = `${E}.9.1`
  const second = { id: 'sh_1111111111111111' }
  const videoProject = vi.fn(async (_method: string, path: string) => ({
    status: 200,
    body: { episode_id: E, number: 3, shots: path.endsWith('/shots') ? [{ id: S }] : [second],
      next_cursor: path.endsWith('/shots') ? cursor : null },
  }))
  const reader = videoProjectReader({ videoProject })
  expect(await reader.episode(E)).toEqual({ id: E, number: 3, shots: [{ id: S }, second] })
  expect(videoProject.mock.calls.map(call => call[1])).toEqual([`episodes/${E}/shots`, `episodes/${E}/shots?cursor=${cursor}`])
  const legacy = { id: E, number: 3, shots: [second] }
  const oldReader = videoProjectReader({ videoProject: async (_method, path) => path.endsWith('/shots')
    ? { status: 404, body: { code: 'not_found', reason: '没有这个地址' } }
    : { status: 200, body: legacy } })
  expect(await oldReader.episode(E)).toEqual(legacy)
})

it('shows a read or edit card and preserves only structured gateway refusal fields', async () => {
  const f = await fixture(async () => ({ status: 502, body: 'Connection closed' }))
  const tool = f.ctx.tools.get('video_project')
  for (const action of ['get', 'list', 'media']) {
    expect(tool?.presentCall?.({ action, kind: 'clip' })).toEqual({ card: 'generic', title: `Video project: ${action} clip`, kind: 'read' })
  }
  expect(tool?.presentCall?.({ action: 'update', kind: 'clip' }))
    .toEqual({ card: 'generic', title: 'Video project: update clip', kind: 'edit' })
  expect(await f.call({ action: 'media', kind: 'clip', id: C })).toEqual({ state: 'refused', status: 502 })
})

it.each([
  [404, 'invalid-input'],
  [503, 'server-not-configured'],
  [502, 'unavailable'],
] as const)('keeps a %s refusal from the first shot page without falling back to another route', async (status, code) => {
  const videoProject = vi.fn<MuseGenerationClient['videoProject']>(async () => ({ status, body: null }))
  await expect(videoProjectReader({ videoProject }).episode(E)).rejects.toMatchObject({ code })
  expect(videoProject).toHaveBeenCalledExactlyOnceWith('GET', `episodes/${E}/shots`, undefined, undefined)
})

it.each([
  ['another episode', { episode_id: 'ep_0000000000000000', number: 3, shots: [], next_cursor: null }],
  ['a malformed shot list', { episode_id: E, number: 3, shots: 'unavailable', next_cursor: null }],
  ['a changed episode number', { episode_id: E, number: 4, shots: [{ id: S }], next_cursor: null }],
  ['an empty page with a cursor', { episode_id: E, number: 3, shots: [], next_cursor: `${E}.9.2` }],
  ['a repeated cursor', { episode_id: E, number: 3, shots: [{ id: S }], next_cursor: `${E}.9.1` }],
] as const)('refuses %s during an episode read', async (_label, second) => {
  const videoProject = vi.fn<MuseGenerationClient['videoProject']>()
    .mockResolvedValueOnce({ status: 200, body: { episode_id: E, number: 3, shots: [{ id: S }], next_cursor: `${E}.9.1` } })
    .mockResolvedValueOnce({ status: 200, body: { ...second, shots: Array.isArray(second.shots) ? [...second.shots] : second.shots } })
  await expect(videoProjectReader({ videoProject }).episode(E)).rejects.toMatchObject({ code: 'invalid-response' })
  expect(videoProject).toHaveBeenCalledTimes(2)
})

it('bounds a long episode while each gateway shot page is valid', async () => {
  let page = 0
  const videoProject = vi.fn<MuseGenerationClient['videoProject']>(async () => {
    page += 1
    return { status: 200, body: { episode_id: E, number: 3, shots: Array.from({ length: 8 }, () => ({ id: S })),
      next_cursor: `${E}.9.${page}` } }
  })
  await expect(videoProjectReader({ videoProject }).episode(E)).rejects.toMatchObject({ code: 'invalid-response' })
  expect(videoProject).toHaveBeenCalledTimes(63)
})
