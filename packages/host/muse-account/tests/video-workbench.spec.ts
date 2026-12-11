/** Workbench places of video batch shots: the drama's project, the numbered episode, a new or earlier shot, and why a shot has none. */
import { expect, it, vi } from 'vitest'
import { MuseGenerationError, type MuseGenerationClient } from '../src/generation.ts'
import { MuseVideoWorkbench, type MuseWorkbenchShot } from '../src/video-workbench.ts'
import { videoProjects } from './video-gateway-fixture.ts'

const PARAMS = { model: 'seedance-2.0', resolution: '720p', ratio: '9:16' } as const
const shot = (fields: Partial<MuseWorkbenchShot> = {}): MuseWorkbenchShot =>
  ({ project: '雨夜', episode: 1, seconds: 5, prompt: '雨里的街口', params: PARAMS, ...fields })
const signal = new AbortController().signal
const placeOf = (result: Awaited<ReturnType<MuseVideoWorkbench['place']>>) => {
  if (!('place' in result)) throw new Error(result.skipped)
  return result.place
}

it('makes the project, the numbered episode and a shot at its end on first use, and looks neither up again in the same run', async () => {
  const fake = videoProjects()
  const workbench = new MuseVideoWorkbench(fake.call)
  const first = placeOf(await workbench.place(shot({ project: ' 雨夜 ', prompt: ' 雨里的街口 ' }), signal))
  const second = placeOf(await workbench.place(shot({ seconds: 4, params: { model: 'seedance-2.5', resolution: null, ratio: null } }), signal))
  expect(first).toEqual({ project_id: 'pj_0000000000000001', episode_id: 'ep_0000000000000002', shot_ids: ['sh_0000000000000003'] })
  expect(second).toEqual({ ...first, shot_ids: ['sh_0000000000000004'] })
  expect(fake.call.mock.calls.map(call => [call[0], call[1], call[2]])).toEqual([
    ['POST', 'projects', { name: '雨夜' }],
    ['GET', 'projects/pj_0000000000000001', undefined],
    ['POST', 'episodes', { project_id: 'pj_0000000000000001', number: 1 }],
    ['POST', 'shots', { episode_id: 'ep_0000000000000002', seconds: 5, prompt: '雨里的街口', params: PARAMS }],
    ['POST', 'shots', { episode_id: 'ep_0000000000000002', seconds: 4, prompt: '雨里的街口', params: { model: 'seedance-2.5' } }],
  ])
})

it('uses the person\'s existing project and episode of a later run, and lands a shot on the earlier shot while it is still there', async () => {
  const fake = videoProjects()
  const first = placeOf(await new MuseVideoWorkbench(fake.call).place(shot(), signal))
  const later = new MuseVideoWorkbench(fake.call)
  expect(placeOf(await later.place(shot({ earlier: first }), signal))).toEqual(first)
  expect(placeOf(await later.place(shot({ earlier: first }), signal))).toEqual(first)
  expect(fake.call.mock.calls.slice(4).map(call => `${call[0]} ${call[1]}`)).toEqual(
    ['POST projects', 'GET projects/pj_0000000000000001', 'GET episodes/ep_0000000000000002'])
  // The earlier shot was deleted on the console, or belongs to another episode: a new shot is made.
  fake.projects.get(first.project_id)!.episodes.get(1)!.shots.splice(0)
  const fresh = new MuseVideoWorkbench(fake.call)
  expect(placeOf(await fresh.place(shot({ earlier: first }), signal)).shot_ids).toEqual(['sh_0000000000000004'])
  expect(placeOf(await fresh.place(shot({ earlier: { ...first, episode_id: 'ep_00000000000000ff' } }), signal)).shot_ids).toEqual(['sh_0000000000000005'])
  expect(placeOf(await fresh.place(shot({ episode: 2, earlier: first }), signal)).episode_id).toBe('ep_0000000000000006')
})

it('looks the project and episode up again once when the console deleted them during the run', async () => {
  const fake = videoProjects()
  const workbench = new MuseVideoWorkbench(fake.call)
  const first = placeOf(await workbench.place(shot(), signal))
  const other = placeOf(await workbench.place(shot({ project: '晴天' }), signal))
  fake.projects.delete(first.project_id)
  const again = placeOf(await workbench.place(shot(), signal))
  expect(again.project_id).not.toBe(first.project_id)
  // The other drama's project and episode stay known.
  const calls = fake.call.mock.calls.length
  expect(placeOf(await workbench.place(shot({ project: '晴天' }), signal)).episode_id).toBe(other.episode_id)
  expect(fake.call.mock.calls.slice(calls).map(call => `${call[0]} ${call[1]}`)).toEqual(['POST shots'])
  const twice = vi.fn<MuseGenerationClient['videoProject']>(async method =>
    method === 'POST' ? { status: 404, body: { code: 'not_found', reason: '没有这个项目' } } : { status: 200, body: {} })
  expect(await new MuseVideoWorkbench(twice).place(shot(), signal)).toEqual({ skipped: '没记进工作台：没有这个项目' })
  expect(twice).toHaveBeenCalledTimes(2)
})

it('reads the episode another batch made a moment ago, and says when it still cannot find or make one', async () => {
  const answers = (episodes: unknown[], made: { status: number; body: unknown }) => vi.fn<MuseGenerationClient['videoProject']>(async (method, path) => {
    if (path === 'projects') return { status: 201, body: { id: 'pj_0000000000000001' } }
    if (method === 'GET') return { status: 200, body: { episodes: episodes.splice(0, 1).flat() } }
    if (path === 'episodes') return made
    return { status: 201, body: { id: 'sh_0000000000000003' } }
  })
  const raced = answers([[], [{ id: 'ep_0000000000000002', number: 1 }]], { status: 409, body: { code: 'episode_taken' } })
  expect(placeOf(await new MuseVideoWorkbench(raced).place(shot(), signal)).episode_id).toBe('ep_0000000000000002')
  const gone = answers([[], [{ id: 'ep_0000000000000002', number: 2 }]], { status: 409, body: { code: 'episode_taken' } })
  expect(await new MuseVideoWorkbench(gone).place(shot(), signal)).toEqual({ skipped: '没记进工作台：第 1 集建不出来' })
  const full = answers([[]], { status: 422, body: { code: 'too_many', reason: '一个项目最多 2000 集' } })
  expect(await new MuseVideoWorkbench(full).place(shot(), signal)).toEqual({ skipped: '没记进工作台：一个项目最多 2000 集' })
  // A project read without an episode list has no episodes yet.
  const bare = vi.fn<MuseGenerationClient['videoProject']>(async (method, path) =>
    method === 'GET' ? { status: 200, body: { id: 'pj_0000000000000001' } }
      : { status: 201, body: { id: { projects: 'pj_0000000000000001', episodes: 'ep_0000000000000002' }[path] ?? 'sh_0000000000000003' } })
  expect(placeOf(await new MuseVideoWorkbench(bare).place(shot(), signal)))
    .toEqual({ project_id: 'pj_0000000000000001', episode_id: 'ep_0000000000000002', shot_ids: ['sh_0000000000000003'] })
})

it('leaves a shot without a place when its label, name or prompt cannot go on the workbench, without asking the gateway', async () => {
  const fake = videoProjects()
  const workbench = new MuseVideoWorkbench(fake.call)
  expect(await workbench.place(shot({ episode: undefined }), signal)).toEqual({ skipped: '集名里读不出 1–9999 的集数，没记进工作台。' })
  expect(await workbench.place(shot({ episode: 10_000 }), signal)).toEqual({ skipped: '集名里读不出 1–9999 的集数，没记进工作台。' })
  expect(await workbench.place(shot({ project: ' ' }), signal)).toEqual({ skipped: '剧名要在 1–80 字之间，没记进工作台。' })
  expect(await workbench.place(shot({ project: '剧'.repeat(81) }), signal)).toEqual({ skipped: '剧名要在 1–80 字之间，没记进工作台。' })
  expect(await workbench.place(shot({ prompt: '字'.repeat(8001) }), signal)).toEqual({ skipped: '提示词超过 8000 字，工作台不收，没记进去。' })
  expect(fake.call).not.toHaveBeenCalled()
})

it('keeps the gateway\'s sentence, or says what else went wrong, when placing fails', async () => {
  const failing = (answer: MuseGenerationClient['videoProject']) =>
    new MuseVideoWorkbench(vi.fn<MuseGenerationClient['videoProject']>(answer)).place(shot(), signal)
  expect(await failing(async () => ({ status: 429, body: { reason: ` 请稍后再试${'。'.repeat(300)}` } })))
    .toEqual({ skipped: `没记进工作台：请稍后再试${'。'.repeat(195)}` })
  expect(await failing(async () => ({ status: 409, body: { code: 'conflict', reason: '别的冲突' } }))).toEqual({ skipped: '没记进工作台：别的冲突' })
  expect(await failing(async method => (method === 'POST' ? { status: 201, body: { id: 'pj_0000000000000001' } } : { status: 503, body: { reason: '维护中' } })))
    .toEqual({ skipped: '没记进工作台：维护中' })
  expect(await failing(async () => ({ status: 500, body: { reason: ' ' } }))).toEqual({ skipped: '没记进工作台：网关回了 500' })
  expect(await failing(async () => ({ status: 502, body: null }))).toEqual({ skipped: '没记进工作台：网关回了 502' })
  expect(await failing(async () => ({ status: 201, body: { id: 'pj_x' } }))).toEqual({ skipped: '没记进工作台：网关回的编号读不懂' })
  expect(await failing(async () => { throw new MuseGenerationError('sign-in-required') })).toEqual({ skipped: '没记进工作台：没有登录' })
  expect(await failing(async () => { throw new MuseGenerationError('unavailable') })).toEqual({ skipped: '没记进工作台：连不上网关的视频项目' })
  expect(await failing(async () => { throw new TypeError('boom') })).toEqual({ skipped: '没记进工作台：出了意外：TypeError: boom' })
})

it('reads an episode\'s live shots once, ignoring entries without an ID', async () => {
  const call = vi.fn<MuseGenerationClient['videoProject']>(async (method, path) => {
    if (path === 'projects') return { status: 201, body: { id: 'pj_0000000000000001' } }
    if (path.startsWith('projects/')) return { status: 200, body: { episodes: [{ id: 'ep_0000000000000002', number: 1 }] } }
    if (method === 'GET') return { status: 200, body: { shots: [{ id: 'sh_0000000000000003' }, { name: '没有编号' }, 'x'] } }
    return { status: 201, body: { id: 'sh_0000000000000009' } }
  })
  const earlier = { project_id: 'pj_0000000000000001', episode_id: 'ep_0000000000000002', shot_ids: ['sh_0000000000000003'] } as const
  const workbench = new MuseVideoWorkbench(call)
  expect(placeOf(await workbench.place(shot({ earlier }), signal))).toEqual(earlier)
  expect(placeOf(await workbench.place(shot(), signal)).shot_ids).toEqual(['sh_0000000000000009'])
  expect(placeOf(await workbench.place(shot({ earlier: { ...earlier, shot_ids: ['sh_0000000000000009'] } }), signal)).shot_ids).toEqual(['sh_0000000000000009'])
  expect(call.mock.calls.filter(each => each[1] === 'episodes/ep_0000000000000002')).toHaveLength(1)
})

it('stops at the runner\'s cancellation instead of keeping a reason', async () => {
  const controller = new AbortController()
  const call = vi.fn<MuseGenerationClient['videoProject']>(async () => {
    controller.abort(new Error('runner stopped'))
    throw new MuseGenerationError('unavailable')
  })
  await expect(new MuseVideoWorkbench(call).place(shot(), controller.signal)).rejects.toThrow('runner stopped')
})
