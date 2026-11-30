import { Context } from '@deepseek-ai/cordis'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { expect, it, onTestFinished } from 'vitest'
import { JubianProjectProgressService } from '../src/project-progress.ts'

const projectId = 4543
const video = 'https://jubian-aigc.tos-cn-beijing.volces.com/finished.mp4'
const storyboard = (id: number) => ({ id, scriptId: projectId, storyboardName: `Shot ${id}` })
const task = (id: number, storyboardId: number | null, taskStatus: string, updateTime: string) => ({
  id, storyboardId, scriptId: projectId, taskStatus, taskType: 1, updateTime,
})
const child = (id: number, parent: number, storyboardId: number, url: string) => ({
  id, storyboardId, scriptId: projectId, aigcVideoTaskId: parent, taskStatus: 'succeeded',
  resultList: [{ tosVideoUrl: url }],
})

interface FixtureOptions {
  tasks?: Record<string, unknown>[]
  children?: Record<number, unknown[]>
  resultLimit?: number
  total?: number
  error?: 401 | 403
}

function fixture(options: FixtureOptions = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const requests: { method: string; path: string; project?: string | null; body?: string }[] = []
  let credentialReads = 0
  const client = new JubianClient({
    baseUrl: 'https://jubian.example',
    credential: async () => { credentialReads++; return 'fixture' },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const body = typeof init?.body === 'string' ? init.body : undefined
      requests.push({ method: init?.method ?? 'GET', path: url.pathname, project: url.searchParams.get('scriptId'),
        ...(body === undefined ? {} : { body }) })
      if (options.error !== undefined) return Response.json({ code: options.error })
      if (url.pathname === '/aigc/script/4543') return Response.json({ code: 200, data: { id: projectId, scriptName: 'Test project' } })
      if (url.pathname === '/aigc/storyboard/list') return Response.json({ code: 200, total: 4, rows: [1, 2, 3, 4].map(storyboard) })
      if (url.pathname === '/admin/aigc/video/task/list') {
        const rows = options.tasks ?? []
        return Response.json({ code: 200, total: options.total ?? rows.length, rows })
      }
      if (url.pathname === '/admin/aigc/video/task/sub/list') {
        const entry = Object.entries(options.children ?? {}).find(([id]) => body === JSON.stringify({ aigcVideoTaskId: Number(id) }))
        const rows = entry?.[1] ?? []
        return Response.json({ code: 200, total: rows.length, rows })
      }
      throw new Error('Unexpected fetch')
    },
  })
  const service = new JubianProjectProgressService(ctx, { client, pageSize: 100, pageLimit: 2, taskLimit: 5,
    resultLimit: options.resultLimit ?? 20, concurrency: 2 })
  const read = (includeCompletedClips?: boolean) => service.read(
    includeCompletedClips === undefined ? { projectId } : { projectId, includeCompletedClips }, new AbortController().signal)
  return { read, requests, credentialReads: () => credentialReads }
}

it('counts each current shot once and returns the latest verified project clip', async () => {
  const test = fixture({
    tasks: [task(109, 1, 'failed', '2026-11-30 10:00:00'), task(108, 2, 'running', '2026-11-30 09:50:00'),
      task(107, 3, 'failed', '2026-11-30 09:40:00'), task(106, 1, 'completed', '2026-11-30 09:30:00'),
      { ...task(105, 4, 'completed', '2026-11-30 09:00:00'), taskType: 2 },
      task(104, 1, 'completed', '2026-11-29 09:00:00'), task(103, 2, 'failed', '2026-11-29 08:00:00')],
    children: { 106: [child(401, 106, 1, video)], 104: [child(402, 104, 1, video)] },
  })
  expect(await test.read()).toEqual({ projectId, name: 'Test project', completed: 1, generating: 1, failed: 1,
    latestCompleted: { projectId, storyboardId: 1, taskId: 106, subtaskId: 401, name: 'Shot 1', playbackUrl: video } })
  expect(test.credentialReads()).toBe(1)
  expect(test.requests.filter(request => request.path.endsWith('/list') && request.method === 'GET')
    .map(request => request.project)).toEqual(['4543', '4543'])
  expect(test.requests.filter(request => request.method === 'POST').map(request => request.body)).toEqual(['{"aigcVideoTaskId":106}'])
})

it('keeps known counts but excludes a result on a foreign origin from playback', async () => {
  const test = fixture({ tasks: [task(106, null, 'completed', '2026-11-30 09:30:00')],
    children: { 106: [child(401, 106, 1, 'https://untrusted.example/finished.mp4')] } })
  expect(await test.read()).toMatchObject({ completed: 1, latestCompleted: null })
  expect(await test.read(true)).toMatchObject({ completed: 1, latestCompleted: null, completedClips: [] })
})

it('offers bounded distinct project clips in completion order when requested', async () => {
  const second = 'https://jubian-aigc.tos-cn-beijing.volces.com/second.mp4'
  const older = 'https://jubian-aigc.tos-cn-beijing.volces.com/older.mp4'
  const test = fixture({ resultLimit: 2, tasks: [
    task(109, 4, 'completed', '2026-11-30 10:00:00'), task(108, 2, 'completed', '2026-11-30 09:50:00'),
    task(107, 2, 'completed', '2026-11-30 09:40:00'), task(106, 1, 'completed', '2026-11-30 09:30:00'),
    task(105, 3, 'completed', '2026-11-30 09:20:00'),
  ], children: {
    109: [child(405, 109, 4, 'https://untrusted.example/finished.mp4')],
    108: [child(404, 108, 2, video)], 107: [child(403, 107, 2, video)],
    106: [child(402, 106, 1, second)], 105: [child(401, 105, 3, older)],
  } })
  const result = await test.read(true)
  expect(result).toMatchObject({ completed: 4, generating: 0, failed: 0, completedClips: [
    { projectId, storyboardId: 2, taskId: 108, playbackUrl: video },
    { projectId, storyboardId: 1, taskId: 106, playbackUrl: second },
  ] })
  expect(result.latestCompleted).toEqual(result.completedClips?.[0])
  expect(test.credentialReads()).toBe(1)
})

it('reports incomplete inventory without returning zero counts when pages drift', async () => {
  const test = fixture({ tasks: [task(106, 1, 'completed', '2026-11-30 09:30:00')], total: 2 })
  await expect(test.read()).rejects.toMatchObject({ code: 'jubian-project-progress/incomplete' })
})

it.each([[401, 'authentication'], [403, 'project-unavailable']] as const)('maps remote refusal %s without response data', async (error, code) => {
  const test = fixture({ error })
  await expect(test.read()).rejects.toMatchObject({ code: `jubian-project-progress/${code}`, details: {} })
  expect(test.requests).toHaveLength(1)
})
