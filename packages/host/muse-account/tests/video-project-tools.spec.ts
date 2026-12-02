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
  expect(route({ action: 'media', kind: 'clip', id: C })).toEqual({ method: 'GET', path: `clips/${C}/media` })
  expect(route({ action: 'create', kind: 'clip', project_id: P, episode_id: E, fields: { shot_ids: [S], jubian: { task_id: 1 } } }))
    .toEqual({ method: 'POST', path: 'clips', body: { entrance: 'jubian', shot_ids: [S], jubian: { task_id: 1 }, project_id: P, episode_id: E } })
  const refusal = (args: Partial<VideoProjectArgs>) => {
    try { route(args) } catch (error) { return error instanceof MuseGenerationError ? [error.code, error.reason] : error }
    return undefined
  }
  expect(refusal({ action: 'update', kind: 'shot', id: S })).toEqual(['invalid-input', 'update 和 delete 要带上读到的 rev。'])
  expect(refusal({ action: 'delete', kind: 'clip', id: C })).toEqual(['invalid-input', '片子不能删；重新生成的会记着它替换了哪一条。'])
  expect(refusal({ kind: 'shot', id: S })).toEqual(['invalid-input', '镜头用 get episode 看。'])
  expect(refusal({ id: '../projects' })).toEqual(['invalid-input', '需要 id。'])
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

it('reads projects, episodes and clip links for the cut card, and turns a refusal into a coded error with the gateway reason', async () => {
  const videoProject = vi.fn(async (_method: string, path: string) => path.startsWith('episodes/')
    ? { status: 200, body: { id: E, shots: [] } }
    : { status: 403, body: { code: 'forbidden', reason: '你不能改这个项目' } })
  const reader = videoProjectReader({ videoProject })
  expect(await reader.episode(E)).toEqual({ id: E, shots: [] })
  await expect(reader.project(P)).rejects.toMatchObject({ code: 'forbidden', reason: '你不能改这个项目' })
  await expect(reader.media('../x')).rejects.toMatchObject({ code: 'invalid-input' })
  expect(videoProject.mock.calls.map(call => call[1])).toEqual([`episodes/${E}`, `projects/${P}`])
})
