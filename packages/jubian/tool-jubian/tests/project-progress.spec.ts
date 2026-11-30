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
  taskPages?: (page: number) => unknown
  children?: Record<number, unknown[]>
  project?: number
  boards?: Record<string, unknown>[]
  taskLimit?: number
  onCredential?: () => void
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
    credential: async () => { credentialReads++; options.onCredential?.(); return 'fixture' },
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const body = typeof init?.body === 'string' ? init.body : undefined
      requests.push({ method: init?.method ?? 'GET', path: url.pathname, project: url.searchParams.get('scriptId'),
        ...(body === undefined ? {} : { body }) })
      if (options.error !== undefined) return Response.json({ code: options.error })
      if (url.pathname === '/aigc/script/4543') {
        return Response.json({ code: 200, data: { id: options.project ?? projectId, scriptName: 'Test project' } })
      }
      if (url.pathname === '/aigc/storyboard/list') {
        const rows = options.boards ?? [1, 2, 3, 4].map(storyboard)
        return Response.json({ code: 200, total: rows.length, rows })
      }
      if (url.pathname === '/admin/aigc/video/task/list') {
        if (options.taskPages) {
          return Response.json({ code: 200, data: options.taskPages(Number(url.searchParams.get('pageNum'))) })
        }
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
  const service = new JubianProjectProgressService(ctx, { client, pageSize: 100, pageLimit: 2, taskLimit: options.taskLimit ?? 5,
    resultLimit: options.resultLimit ?? 20, concurrency: 2 })
  const read = (includeCompletedClips?: boolean, id = projectId, signal = new AbortController().signal) => service.read(
    includeCompletedClips === undefined ? { projectId: id } : { projectId: id, includeCompletedClips }, signal)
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

it('checks the project selection before provider access and discards a foreign detail result', async () => {
  const test = fixture({ project: projectId + 1 })
  await expect(test.read(false, 0)).rejects.toMatchObject({ code: 'gateway/bad-request' })
  expect(test.requests).toHaveLength(0)
  await expect(test.read()).rejects.toMatchObject({ code: 'jubian-project-progress/incomplete' })
  expect(test.requests).toHaveLength(1)
})

it('preserves cancellation when the originating resource has already closed', async () => {
  const test = fixture()
  const reason = new DOMException('Conversation closed', 'AbortError')
  await expect(test.read(false, projectId, AbortSignal.abort(reason))).rejects.toBe(reason)
  expect(test.credentialReads()).toBe(0)
  expect(test.requests).toHaveLength(0)
})

it('abandons the project read when the conversation closes during credential resolution', async () => {
  const controller = new AbortController()
  const reason = new DOMException('Conversation closed', 'AbortError')
  const test = fixture({ onCredential: () => { controller.abort(reason) } })
  await expect(test.read(false, projectId, controller.signal)).rejects.toBe(reason)
  expect(test.credentialReads()).toBe(1)
  expect(test.requests).toHaveLength(0)
})

it('reads all task pages and resolves equal timestamps in favor of a pending retry', async () => {
  const stamp = '2026-11-30T01:00:00Z'
  const test = fixture({
    taskPages: page => page === 1
      ? { total: 4, list: [{ ...task(101, 1, 'running', stamp), id: undefined, taskId: '101', storyboardId: '1' },
        task(103, 8, 'failed', stamp)] }
      : { total: 4, rows: [task(102, 1, 'failed', stamp), task(104, 2, 'queued', stamp)] },
  })
  expect(await test.read()).toEqual({ projectId, name: 'Test project', completed: 0, generating: 2, failed: 0, latestCompleted: null })
  expect(test.requests.filter(request => request.path === '/admin/aigc/video/task/list')).toHaveLength(2)
})

const datedTask = task(101, 1, 'queued', '2026-11-30 10:00:00')

it.each([
  { name: 'array as the page', page: () => [datedTask] },
  { name: 'invalid total', page: () => ({ total: -1, rows: [] }) },
  { name: 'invalid row', page: () => ({ total: 1, rows: [9] }) },
  { name: 'foreign project', page: () => ({ total: 1, rows: [{ ...datedTask, scriptId: projectId + 1 }] }) },
  { name: 'invalid task identifier', page: () => ({ total: 1, rows: [{ ...datedTask, id: 0 }] }) },
  { name: 'duplicate task', page: () => ({ total: 2, rows: [datedTask] }) },
  { name: 'more tasks than the reported total', page: () => ({ total: 0, rows: [datedTask] }) },
  { name: 'changed total', page: (n: number) => ({ total: n + 1, rows: [datedTask] }) },
  { name: 'outstanding pages after the limit', page: (n: number) => ({ total: 3, rows: [{ ...datedTask, id: 100 + n }] }) },
  { name: 'unknown status', page: () => ({ total: 1, rows: [{ ...datedTask, taskStatus: 'unexpected' }] }) },
])('refuses an incomplete inventory with $name', async ({ page }) => {
  const test = fixture({ taskPages: page })
  await expect(test.read()).rejects.toMatchObject({ code: 'jubian-project-progress/incomplete' })
})

it('refuses to report counts when complete child inspection exceeds the configured task limit', async () => {
  const test = fixture({ taskLimit: 1, tasks: [{ ...datedTask, storyboardId: null }, { ...datedTask, id: 102, storyboardId: null }] })
  await expect(test.read()).rejects.toMatchObject({ code: 'jubian-project-progress/incomplete' })
  expect(test.requests.some(request => request.method === 'POST')).toBe(false)
})

it.each([
  { name: 'foreign child project', row: { ...child(401, 101, 1, video), scriptId: projectId + 1 } },
  { name: 'foreign child task', row: child(401, 102, 1, video) },
  { name: 'conflicting child shot', row: child(401, 101, 2, video) },
])('rejects a project scan with a $name instead of publishing partial counts', async ({ row }) => {
  const test = fixture({ tasks: [{ ...datedTask, taskStatus: 'no_all_failed' }], children: { 101: [row] } })
  await expect(test.read()).rejects.toMatchObject({ code: 'jubian-project-progress/incomplete' })
  expect(test.requests.filter(request => request.method === 'POST')).toHaveLength(1)
})

it('ignores unbound and removed child shots and retains the successful current shot without a display name', async () => {
  const test = fixture({
    tasks: [{ ...datedTask, storyboardId: null }, task(102, 1, 'completed', '2026-11-30 10:00:00')],
    boards: [{ id: 1, scriptId: projectId }],
    children: {
      101: [{ ...child(401, 101, 1, video), storyboardId: null }, child(402, 101, 4, video)],
      102: [{ ...child(0, 102, 1, video), id: undefined, subTaskId: 403, storyboardId: null, taskStatus: undefined }],
    },
  })
  const clip = { projectId, storyboardId: 1, taskId: 102, subtaskId: 403, name: null, playbackUrl: video }
  expect(await test.read(true)).toMatchObject({ completed: 1, generating: 0, failed: 0, completedClips: [clip], latestCompleted: clip })
})

it('counts a pending current shot without exposing its premature result URL', async () => {
  const test = fixture({ tasks: [{ ...datedTask, storyboardId: null }],
    children: { 101: [{ ...child(401, 101, 1, video), taskStatus: 'processing' }] } })
  expect(await test.read(true)).toMatchObject({ completed: 0, generating: 1, failed: 0, completedClips: [] })
})

it.each(['invalid relative URL', 'rejected#hash', 'parse-failure'])('does not expose the non-playable value %s', async (playback) => {
  const source = playback === 'rejected#hash' ? `${video}#fragment` : playback
  const test = fixture({ tasks: [{ ...datedTask, taskStatus: 'completed' }], children: { 101: [child(401, 101, 1, source)] } })
  expect(await test.read()).toMatchObject({ completed: 1, latestCompleted: null })
})

it('keeps clip ordering deterministic when both provider timestamps and a child alias tie', async () => {
  const newer = 'https://jubian-aigc.tos-cn-beijing.volces.com/newer.mp4'
  const stamp = '2026-11-30 10:00:00'
  const test = fixture({
    tasks: [task(103, null, 'completed', stamp), task(102, 1, 'completed', stamp), task(101, 1, 'completed', stamp)],
    children: {
      103: [{ ...child(401, 103, 1, video), finishTime: stamp }],
      102: [{ ...child(401, 102, 1, video), finishTime: stamp }],
      101: [{ ...child(402, 101, 1, newer), finishTime: stamp }],
    },
  })
  expect(await test.read()).toMatchObject({ latestCompleted: { taskId: 101, playbackUrl: newer } })
  expect(await test.read(true)).toMatchObject({
    completedClips: [{ taskId: 101, playbackUrl: newer }, { taskId: 103, playbackUrl: video }],
  })
})
