import { createHash } from 'node:crypto'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { expect, it, vi } from 'vitest'
import { readVideoSources, resolveVideoSourceOptions } from '../src/video-sources.ts'

const selected = { scriptId: 17, storyboardId: 401, episodeId: 44, taskId: 701, subtaskId: 801, firstResultId: 901 }
const args = { script_id: selected.scriptId, storyboard_id: selected.storyboardId, task_id: selected.taskId }
const originalUrl = 'https://clips.invalid/original.mp4'
const defaults = resolveVideoSourceOptions()
const signal = new AbortController().signal
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex')

function child(subtaskId = 801, firstResultId = 901, url = originalUrl) {
  return { id: subtaskId, scriptId: 17, storyboardId: 401, episodeId: 44, episodeCount: 4,
    aigcVideoTaskId: 701, taskStatus: 'succeeded', firstResultId, parentResultId: firstResultId + 100, duration: 8,
    resultList: [{ firstResultId, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: url }] }
}

function fixture() {
  const task: Record<string, unknown> = {
    id: 701, scriptId: 17, storyboardId: 401, episodeId: 44, episodeCount: 4, taskType: 1, taskStatus: 'succeeded',
  }
  const first: Record<string, unknown> = child()
  const state = { task, first, rows: [first, child(802, 902, 'https://clips.invalid/alternate.mp4')] as Record<string, unknown>[],
    reportedTotal: undefined as number | undefined, quoteUpdate: undefined as (() => void) | undefined,
    onChildRead: undefined as (() => void) | undefined }
  const requests: string[] = []
  const client = new JubianClient({ credential: async () => 'fixture-only', baseUrl: 'https://jubian.invalid',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input.toString())
      const path = url.pathname.replace('/prod-api', '')
      requests.push(`${init?.method} ${path}`)
      let data: unknown
      if (path === '/aigc/storyboard/401' && init?.method === 'GET') data = { id: 401, scriptId: 17, episodeId: 44 }
      else if (path === '/admin/aigc/video/task/701' && init?.method === 'GET') data = state.task
      else if (path === '/admin/aigc/video/task/sub/list' && init?.method === 'POST') {
        if (typeof init.body !== 'string') throw new Error('Expected a structured child-list read')
        expect(JSON.parse(init.body)).toEqual({ aigcVideoTaskId: 701 })
        data = { total: state.reportedTotal ?? state.rows.length, rows: state.rows }
        state.onChildRead?.()
      } else if (path === '/model/charge/getSelectList' && init?.method === 'GET') {
        state.quoteUpdate?.()
        data = []
      } else throw new Error('Unexpected provider operation: ' + path)
      return Response.json({ code: 200, data })
    } })
  return { state, client, requests }
}

type RetainedSink = Exclude<NonNullable<Parameters<typeof readVideoSources>[4]>, (...args: never[]) => unknown>
const reread = async (client: JubianClient, source = selected) => {
  const record = vi.fn<RetainedSink['record']>()
  await readVideoSources(client, args, defaults, signal, { selected: source, record })
  expect(record).toHaveBeenCalledTimes(1)
  return record.mock.calls[0]?.[0]
}

it('retains the exact original across reordered child results and repeated reads', async () => {
  const { client, state, requests } = fixture()
  const frozen = await reread(client)
  expect(frozen).toEqual({ ...selected, episodeCount: 4, parentResultId: 1001, durationSeconds: 8,
    originalUrlSha256: fingerprint(originalUrl) })
  state.rows.reverse()
  expect(await reread(client)).toEqual(frozen)
  expect(await reread(client)).toEqual(frozen)
  expect(requests).toEqual(Array.from({ length: 3 }, () => [
    'GET /aigc/storyboard/401', 'GET /admin/aigc/video/task/701', 'POST /admin/aigc/video/task/sub/list',
  ]).flat())
})

it('reports a replaced result only for a separately identified new pick', async () => {
  const { client, state } = fixture()
  const frozen = await reread(client)
  Object.assign(state.first, child(801, 1901, 'https://clips.invalid/replaced.mp4'))
  expect(await reread(client)).toBeUndefined()
  const newlySelected = await reread(client, { ...selected, firstResultId: 1901 })
  expect(newlySelected).toMatchObject({ firstResultId: 1901, parentResultId: 2001 })
  expect(newlySelected).not.toEqual(frozen)
})

it.each(['parent result', 'episode sequence'] as const)('shows a changed %s on a fresh read after quoting', async (field) => {
  const { client, state, requests } = fixture()
  const frozen = await reread(client)
  state.quoteUpdate = () => {
    if (field === 'parent result') state.first.parentResultId = 3001
    else {
      state.task.episodeCount = 5
      state.first.episodeCount = 5
    }
  }
  await client.request({ method: 'GET', path: '/model/charge/getSelectList?taskType=20', signal })
  const current = await reread(client)
  expect(current).toMatchObject(field === 'parent result' ? { parentResultId: 3001, episodeCount: 4 }
    : { parentResultId: 1001, episodeCount: 5 })
  expect(current?.firstResultId).toBe(frozen?.firstResultId)
  expect(current).not.toEqual(frozen)
  expect(requests).toContain('GET /model/charge/getSelectList')
})

it.each([
  { title: 'missing episode ID', taskFields: { episodeId: undefined } },
  { title: 'missing episode sequence', taskFields: { episodeCount: undefined } },
  { title: 'another episode', taskFields: { episodeId: 45 } },
  { title: 'wrong project', taskFields: { scriptId: 18 } },
  { title: 'conflicting child episode sequence', childFields: { episodeCount: 6 } },
  { title: 'missing parent result', childFields: { parentResultId: undefined } },
  { title: 'missing video duration', childFields: { duration: undefined } },
  { title: 'nested competing results', childFields: { resultList: [...child().resultList, ...child(801, 1901).resultList] } },
  { title: 'incomplete provider page', reported: 3 },
])('keeps $title unverified', async ({ taskFields, childFields, reported }) => {
  const { client, state } = fixture()
  Object.assign(state.task, taskFields)
  Object.assign(state.first, childFields)
  state.reportedTotal = reported
  expect(await reread(client)).toBeUndefined()
})

it.each([401, 402])('keeps a pair shared by two child rows unverified when the other card is %s', async (card) => {
  const { client, state } = fixture()
  delete state.task.storyboardId
  state.rows.push({ ...child(803), storyboardId: card })
  expect(await reread(client)).toBeUndefined()
})

it('does not confuse a processed media link with a different selected original', async () => {
  const { client, state } = fixture()
  const frozen = await reread(client)
  state.first.resultList = child().resultList.map(version => ({ ...version, lastTaskType: 20, lastResultId: 1902,
    lastTosVideoUrl: 'https://clips.invalid/upscaled.mp4', lastResultStatus: 'succeeded', hdCount: 1 }))
  expect(await reread(client)).toEqual(frozen)
})

it('keeps the same result identities separately from a changed original URL fingerprint', async () => {
  const { client, state } = fixture()
  const frozen = await reread(client)
  const refreshed = 'https://clips.invalid/original.mp4?different-ticket'
  Object.assign(state.first, child(801, 901, refreshed))
  expect(await reread(client)).toEqual({ ...frozen, originalUrlSha256: fingerprint(refreshed) })
})

it('refuses an exact selection that does not belong to the requested task before any provider read', async () => {
  const { client, requests } = fixture()
  const record = vi.fn<RetainedSink['record']>()
  await expect(readVideoSources(client, args, defaults, signal, {
    selected: { ...selected, taskId: 702 }, record,
  })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(requests).toEqual([])
  expect(record).not.toHaveBeenCalled()
})

it.each([{ storyboardId: 402 }, { id: 702 }])('rejects an exact task with conflicting identity %j without any history scan', async (fields) => {
  const { client, state, requests } = fixture()
  Object.assign(state.task, fields)
  const record = vi.fn<RetainedSink['record']>()
  const result = await readVideoSources(client, args, defaults, signal, { selected, record })
  expect(result).toMatchObject({ complete: false, coverage: { history: 'task' }, sources: [] })
  expect(record).toHaveBeenCalledExactlyOnceWith(undefined)
  expect(requests).toEqual(['GET /aigc/storyboard/401', 'GET /admin/aigc/video/task/701'])
})

it('does not retain evidence when the exact child read is interrupted', async () => {
  const { client, state, requests } = fixture()
  const controller = new AbortController()
  state.onChildRead = () => { controller.abort() }
  const record = vi.fn<RetainedSink['record']>()
  await expect(readVideoSources(client, args, defaults, controller.signal, { selected, record })).rejects.toMatchObject({ name: 'AbortError' })
  expect(record).not.toHaveBeenCalled()
  expect(requests).toEqual(['GET /aigc/storyboard/401', 'GET /admin/aigc/video/task/701', 'POST /admin/aigc/video/task/sub/list'])
})
