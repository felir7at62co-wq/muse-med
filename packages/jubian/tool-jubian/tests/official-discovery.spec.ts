/** Synthetic official task lists omit storyboard links. Only the corresponding video subtasks supply them. */
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { describe, expect, it, vi } from 'vitest'
import { discoverOfficialEpisode, officialDiscoveryFields, validateOfficialDiscovery } from '../src/official-discovery.ts'
import { inspectOfficialEpisode } from '../src/official-episode.ts'
import { prepareOfficialRead } from '../src/official-read.ts'

type Request = ReturnType<typeof prepareOfficialRead>
type Replies = Record<string, unknown>
const location = { scriptId: 10, episodeId: 20 }
const plan = { ...location, storyboardIds: [31] }
const privateText = 'private-business-text'
const url = 'https://example.invalid/recording?signature=' + privateText
const task = { taskId: 41, taskType: 1, taskStatus: 'succeeded', taskName: privateText, realCost: 9 }
const result = { resultId: 61, resultStatus: 'succeeded', tosVideoUrl: url }
const child = { storyboardId: 31, subTaskId: 51, taskType: 1, taskStatus: 'succeeded', results: [result] }
const detail = { taskId: '41', total: 1, subTasks: [child] }
const taskPage = { pageNum: 1, pageSize: 50, pages: 1, total: 1, tasks: [task] }
const episodePage = { scriptId: 10, total: 1, episodes: [{ episodeId: '20' }] }
const card = { ...location, storyboardId: 31, storyboardName: privateText }
const cards = { total: 1, storyboards: [card] }
const answers: Replies = {
  get_script_detail: { projectId: '10', companyId: 9, scriptName: privateText },
  list_episodes: episodePage, list_storyboards: cards, query_task: taskPage, query_task_sub_results: detail,
}
const candidate = { storyboardId: 31, taskId: 41, subTaskId: '51', resultId: '61', status: 'candidate' }

async function discover(change: Replies = {}, params: unknown = plan) {
  const data = { ...answers, ...change }
  const read = vi.fn(async ({ name }: Request) => data[name])
  const report = await discoverOfficialEpisode(params, read)
  expect(report).toMatchObject({ reads: read.mock.calls.length, settlement: 'unverified', submitted: false, fileVerification: 'not_checked' })
  expect(JSON.stringify(report)).not.toMatch(/private-business|https:|signature|realCost|companyId|creatorUserId|receipts_match/u)
  return { report, read }
}

describe('discover original official video orders', () => {
  it('validates an independent plan and sends only the fixed scope and each listed video task ID', async () => {
    expect(officialDiscoveryFields).toMatchObject({ name: 'discover_episode', required: ['scriptId', 'episodeId', 'storyboardIds'] })
    const input = structuredClone(plan)
    const copy = validateOfficialDiscovery(input)
    input.storyboardIds.length = 0
    expect(copy).toEqual(plan)
    const { report, read } = await discover({}, copy)
    expect(read.mock.calls.map(([request]) => request)).toEqual([
      { name: 'get_script_detail', args: { scriptId: 10 } },
      { name: 'list_episodes', args: { scriptId: 10, pageNum: 1, pageSize: 50 } },
      { name: 'list_storyboards', args: location },
      { name: 'query_task', args: { ...location, taskType: 1, pageNum: 1, pageSize: 50 } },
      { name: 'query_task_sub_results', args: { taskId: 41 } },
    ])
    expect(report).toEqual({
      name: 'discover_episode', ...location, status: 'candidates_only', expected: 1, candidates: 1, packages: [candidate],
      reads: 5, pages: {
        episodes: { read: 1, records: 1, total: 1, pageSize: 50 }, tasks: { read: 1, records: 1, total: 1, pageSize: 50 },
      },
      additionalStoryboardIds: [], additionalStoryboardCount: 0, subtaskReads: 1,
      submitted: false, settlement: 'unverified', fileVerification: 'not_checked',
    })
  })

  it.each([
    undefined, null, {}, { ...plan, storyboardIds: [] }, { ...plan, scriptId: '10' }, { ...plan, episodeId: 0 },
    ...['31', 0, -1, 2.3, Number.MAX_SAFE_INTEGER + 1, url, { storyboardId: 31 }].map(value => ({ ...plan, storyboardIds: [value] })),
    ...['taskId', 'episode', 'source', 'pageSize', 'taskType', 'taskStatus', 'creatorUserId', 'url', 'accountId']
      .map(key => ({ ...plan, [key]: 1 })),
    { ...plan, storyboardIds: [31, 32, 31] }, { ...plan, storyboardIds: Array.from({ length: 51 }, (_, i) => i + 1) },
  ])('refuses unsupported input before the first read (%#)', async (input) => {
    const read = vi.fn()
    await expect(discoverOfficialEpisode(input, read)).rejects.toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()
  })

  it('finds nine candidates in a mixed list of 23 without assigning a purpose to the first card or claiming the episode', async () => {
    const storyboardIds = Array.from({ length: 9 }, (_, i) => 102 + i)
    const storyboards = [101, ...storyboardIds].map(storyboardId => ({ ...card, storyboardId, sortOrder: storyboardId - 100 }))
    const tasks = Array.from({ length: 23 }, (_, i) => ({
      ...task, taskId: String(202 + i), taskType: i < 9 ? 1 : 2, taskName: privateText,
    })).reverse()
    const read = vi.fn(async ({ name, args }: Request) => {
      if (name === 'list_storyboards') return { total: 10, storyboards: [...storyboards].reverse() }
      if (name === 'query_task') return { ...taskPage, total: 23, tasks }
      if (name === 'query_task_sub_results') {
        const taskId = Number(args.taskId)
        return { taskId, total: 1, subTasks: [{
          ...child, storyboardId: taskId - 100, subTaskId: String(taskId + 100),
          results: [{ ...result, resultId: taskId + 200 }],
        }] }
      }
      return answers[name]
    })
    const report = await discoverOfficialEpisode({ ...location, storyboardIds }, read)
    expect(report).toMatchObject({
      status: 'candidates_only', candidates: 9, expected: 9, reads: 13, subtaskReads: 9,
      pages: { tasks: { read: 1, total: 23, records: 23 } }, additionalStoryboardIds: [101], additionalStoryboardCount: 1,
      packages: storyboardIds.map(id => ({
        storyboardId: id, taskId: id + 100, subTaskId: String(id + 200), resultId: String(id + 300), status: 'candidate',
      })),
    })
    expect(read.mock.calls.slice(4).map(([request]) => request.args.taskId)).toEqual(storyboardIds.map(id => id + 100).reverse())
    expect(JSON.stringify(report)).not.toMatch(/private-business|https:|signature|realCost|companyId|receipts_match|succeeded/u)
    const packages = storyboardIds.map(storyboardId => ({ storyboardId, taskId: storyboardId + 100 }))
    expect(await inspectOfficialEpisode({ ...location, packages }, read))
      .toMatchObject({ status: 'incomplete', matched: 0, reason: 'storyboards_mismatch' })
  })

  it('scans both paged lists and ignores unrelated IDs even if the provider ignores the filters', async () => {
    const read = vi.fn(async ({ name, args }: Request) => {
      const page = { pageNum: args.pageNum, pageSize: 1, hasMore: args.pageNum === 1, pages: 2, total: 2 }
      if (name === 'list_episodes') return { ...page, scriptId: 10, episodes: [{ episodeId: args.pageNum === 1 ? 20 : 21 }] }
      if (name === 'query_task') return { ...page, tasks: [args.pageNum === 1 ? { ...task, taskId: 42, episodeId: 21 } : task] }
      if (name === 'list_storyboards') return { total: 2, storyboards: [card, { ...card, episodeId: 21, storyboardId: 32 }] }
      return answers[name]
    })
    expect(await discoverOfficialEpisode(plan, read)).toMatchObject({
      status: 'candidates_only', reads: 7, subtaskReads: 1, additionalStoryboardIds: [], packages: [candidate],
      pages: { tasks: { read: 2, total: 2, records: 2 }, episodes: { read: 2, total: 2, records: 2 } },
    })
    expect(read.mock.calls.map(([request]) => request.args.pageSize)).toEqual([undefined, 50, 1, undefined, 50, 1, undefined])
  })

  it('joins a single batch once and preserves the requested order and exact long decimal IDs', async () => {
    const other = { ...child, storyboardId: '32', subTaskId: '9'.repeat(40), results: [{ ...result, resultId: '8'.repeat(40) }] }
    const { read, report } = await discover({
      list_storyboards: { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] },
      query_task_sub_results: { taskId: 41, total: 2, subTasks: [child, other] },
    }, { ...plan, storyboardIds: [32, 31] })
    expect(read).toHaveBeenCalledTimes(5)
    expect(report).toMatchObject({ status: 'candidates_only', packages: [
      { storyboardId: 32, taskId: 41, subTaskId: other.subTaskId, resultId: '8'.repeat(40), status: 'candidate' }, candidate,
    ] })
  })

  it.each(['failed', 'running', 'succeeded'])('never chooses the latest %s order over another for the same storyboard', async (state) => {
    const read = vi.fn(async ({ name, args }: Request) => {
      if (name === 'query_task') return { ...taskPage, total: 2, tasks: [{ ...task, taskId: 42, taskStatus: state }, task] }
      if (name === 'query_task_sub_results' && args.taskId === 42) return { taskId: 42, total: 1, subTasks: [{
        ...child, taskStatus: state, subTaskId: 52, results: state === 'succeeded' ? [{ ...result, resultId: 62 }] : [],
      }] }
      return answers[name]
    })
    const report = await discoverOfficialEpisode(plan, read)
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, reads: 6, packages: [
      { storyboardId: 31, status: 'ambiguous', alternatives: 2, taskIds: [42, 41] },
    ] })
    expect(report).not.toHaveProperty('packages.0.taskId')
  })

  it.each([
    ['queued', 'pending'], ['running', 'pending'], ['submit', 'pending'], ['noSubmit', 'pending'], ['expired', 'expired'],
    ['cancelled', 'cancelled'], ['failed', 'failed'], ['no_all_failed', 'partial_failure'], [privateText, 'unknown'],
  ])('reports %s as limited order evidence (%#)', async (taskStatus, status) => {
    const { report } = await discover({
      query_task: { ...taskPage, tasks: [{ ...task, taskStatus }] },
      query_task_sub_results: { ...detail, subTasks: [{ ...child, taskStatus, results: [] }] },
    })
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, packages: [{ status, storyboardId: 31, taskId: 41 }] })
    expect(report).not.toHaveProperty('packages.0.resultId')
  })

  it.each([
    [{ ...child, taskStatus: 'failed' }, 'failed'], [{ ...child, results: [] }, 'unknown'],
    [{ ...child, resultStatus: 'failed' }, 'failed'],
    [{ ...child, results: [{ ...result, resultStatus: 'running' }] }, 'pending'],
    [{ ...child, results: [{ ...result, resultStatus: privateText }] }, 'unknown'],
    [{ ...child, results: [result, { ...result, resultId: 62 }] }, 'ambiguous'],
  ] as const)('does not promote an incomplete or ambiguous result (%#)', async (item, status) => {
    const { report } = await discover({ query_task_sub_results: { ...detail, subTasks: [item] } })
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, packages: [{ status }] })
    if (status === 'ambiguous') expect(report).not.toHaveProperty('packages.0.resultId')
  })

  it('distinguishes an empty list from an unreadable list and from another storyboard', async () => {
    for (const change of [
      { query_task: { ...taskPage, tasks: [], total: 0, pages: 0 } },
      { query_task: { ...taskPage, tasks: [{ ...task, taskType: 2 }] } },
      { query_task_sub_results: { ...detail, subTasks: [{ ...child, storyboardId: 32 }] } },
    ]) {
      const { report } = await discover(change)
      expect(report).toMatchObject({ status: 'incomplete', candidates: 0, packages: [{ storyboardId: 31, status: 'missing' }] })
      expect(report).not.toHaveProperty('packages.0.taskId')
    }
  })

  it.each([
    { get_script_detail: {} }, { get_script_detail: { scriptId: 10, projectId: 11 } }, { get_script_detail: { scriptId: 10, id: 11 } },
    { list_episodes: { ...episodePage, total: 2 } }, { list_episodes: { ...episodePage, episodes: [{ episodeId: 21 }] } },
    { list_episodes: { ...episodePage, episodes: [{ episodeId: 20, companyId: 7 }] } },
    { list_episodes: { ...episodePage, total: 2, episodes: [{ episodeId: 20 }, { episodeId: '20' }] } },
    { list_storyboards: { ...cards, pages: 2 } }, { list_storyboards: { ...cards, hasMore: true } },
    { list_storyboards: { ...cards, total: 2 } }, { list_storyboards: { ...cards, storyboardId: 32 } },
    { list_storyboards: { total: 2, storyboards: [card, { ...card, storyboardId: '31' }] } },
    ...[{ episodeId: 21 }, { scriptId: 11 }, { storyboardId: 32 }, { id: 32 }, { code: 403 }]
      .map(change => ({ list_storyboards: { ...cards, storyboards: [{ ...card, ...change }] } })),
  ])('refuses to look up orders outside the verified episode (%#)', async (change) => {
    const { read, report } = await discover(change)
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, packages: [{ status: 'not_checked' }] })
    expect(read.mock.calls.some(([request]) => request.name.startsWith('query_task'))).toBe(false)
  })

  it.each([
    { ...taskPage, total: 2 }, { ...taskPage, total: undefined }, { ...taskPage, pageSize: 0 }, { ...taskPage, pageSize: null },
    { ...taskPage, pages: 2 },
    { ...taskPage, pageNum: 2 }, { ...taskPage, hasMore: true }, { ...taskPage, taskId: 41 }, { ...taskPage, taskCount: 4 },
    { ...taskPage, total: 2, tasks: [task, { ...task, taskId: '41' }] },
    ...[{ id: 42 }, { taskId: '041' }, { taskId: '9007199254740992' }, { taskType: undefined }, { taskType: 777 },
      { success: false }, { companyId: 8 }].map(change => ({ ...taskPage, tasks: [{ ...task, ...change }] })),
  ])('rejects incomplete task pages before following any listed number (%#)', async (page) => {
    const { read, report } = await discover({ query_task: page })
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, subtaskReads: 0 })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it.each([{ pageNum: 1 }, { pageSize: 2 }, { total: 3 }, { tasks: [task] }, { hasMore: true }])(
    'withholds a provisional task on page drift (%#)', async (change) => {
      const read = vi.fn(async ({ name, args }: Request) => name === 'query_task' ? {
        total: 2, pageSize: 1, pageNum: args.pageNum, pages: 2, tasks: [task],
        ...args.pageNum === 2 ? { tasks: [{ ...task, taskId: 42 }], ...change } : {},
      } : answers[name])
      expect(await discoverOfficialEpisode(plan, read)).toMatchObject({
        status: 'incomplete', candidates: 0, subtaskReads: 0, pages: { tasks: { read: 1, records: 1, total: 2 } },
      })
      expect(read).toHaveBeenCalledTimes(5)
    })

  it.each([
    { ...detail, total: 0 }, { ...detail, total: 0, subTasks: [] }, { ...detail, hasMore: true }, { ...detail, pages: 2 },
    { ...detail, taskId: 42 }, { ...detail, taskStatus: 'failed' }, { ...detail, subResults: [] }, { ...detail, resultCount: 0 },
    { ...detail, subTaskCount: 2 }, { ...detail, companyId: 7 }, { ...detail, success: false },
    ...[{ taskId: 42 }, { taskType: 2 }, { scriptId: 11 }, { subTaskId: null }, { subTaskId: '005' }, { episodeId: 21 },
      { storyboardId: 0 }, { resultId: 62 }, { resultCount: 0 }, { results: [result, result] }, { code: 403 }]
      .map(change => ({ ...detail, subTasks: [{ ...child, ...change }] })),
    ...[{ taskId: 42 }, { storyboardId: 32 }, { subTaskId: 52 }, { resultId: null }, { resultId: '2'.repeat(41) },
      { userId: -1 }, { episodeId: 21 }, { error: privateText }].map(change => ({
      ...detail, subTasks: [{ ...child, results: [{ ...result, ...change }] }],
    })),
  ])('rejects missing, conflicting or rejected child evidence (%#)', async (change) => {
    const { report } = await discover({ query_task_sub_results: change })
    expect(report).toMatchObject({ status: 'incomplete', candidates: 0, packages: [{ storyboardId: 31, status: 'not_checked' }] })
    expect(report).not.toHaveProperty('packages.0.taskId')
  })

  it.each(['subTaskId', 'resultId'])('withdraws a provisional candidate if another order reuses its %s', async (duplicate) => {
    const read = vi.fn(async ({ name, args }: Request) => {
      if (name === 'query_task') return { ...taskPage, total: 2, tasks: [task, { ...task, taskId: 42 }] }
      if (name === 'query_task_sub_results' && args.taskId === 42) return { taskId: 42, total: 1, subTasks: [{
        ...child, subTaskId: duplicate === 'subTaskId' ? '51' : 52, results: [{ ...result, resultId: duplicate === 'resultId' ? '61' : 62 }],
      }] }
      return answers[name]
    })
    const report = await discoverOfficialEpisode(plan, read)
    expect(report).toMatchObject({ status: 'incomplete', reason: 'duplicate_id', candidates: 0, reads: 6 })
    expect(report).not.toHaveProperty('packages.0.taskId')
  })

  it.each(['ABORTED', 'JUBIAN_MCP_AUTH', 'JUBIAN_MCP_RATE_LIMIT', 'JUBIAN_MCP_OWNER_CHANGED', 'JUBIAN_MCP_TIMEOUT'])(
    'stops at the first %s without following more orders or retrying', async (code) => {
      const error = new HarnessError('Read stopped.', code)
      const read = vi.fn(async ({ name }: Request) => {
        if (name === 'query_task') return { ...taskPage, total: 2, tasks: [task, { ...task, taskId: 42 }] }
        if (name === 'query_task_sub_results') throw error
        return answers[name]
      })
      await expect(discoverOfficialEpisode(plan, read)).rejects.toBe(error)
      expect(read).toHaveBeenCalledTimes(5)
    })

  it('shares a single extra-page limit between episodes and orders', async () => {
    const read = vi.fn(async ({ name, args }: Request) => {
      if (name === 'list_episodes') return {
        total: 11, pageNum: args.pageNum, pageSize: 1, scriptId: 10, episodes: [{ episodeId: 19 + Number(args.pageNum) }],
      }
      if (name === 'query_task') return { total: 12, pageNum: args.pageNum, pageSize: 1, tasks: [{ ...task, taskId: args.pageNum }] }
      return answers[name]
    })
    expect(await discoverOfficialEpisode(plan, read)).toMatchObject({
      status: 'incomplete', reason: 'read_limit', reads: 24, subtaskReads: 0, pages: { tasks: { read: 11, records: 11, total: 12 } },
    })
    expect(read).toHaveBeenCalledTimes(24)
  })

  it('withholds all candidates when more than 100 video orders would require inspection', async () => {
    const tasks = Array.from({ length: 101 }, (_, index) => ({ ...task, taskId: index + 1 }))
    const read = vi.fn(async ({ name, args }: Request) => {
      const n = Number(args.pageNum)
      if (name === 'query_task') return { total: 101, pageNum: n, pages: 3, pageSize: 50, tasks: tasks.slice((n - 1) * 50, n * 50) }
      return answers[name]
    })
    expect(await discoverOfficialEpisode(plan, read)).toMatchObject({ status: 'incomplete', reason: 'read_limit', reads: 6, subtaskReads: 0 })
    expect(read).toHaveBeenCalledTimes(6)
  })

  it('bounds evidence for the largest supported plan, 100 tasks, additional cards and long original identifiers', async () => {
    const base = Number.MAX_SAFE_INTEGER
    const storyboards = Array.from({ length: 110 }, (_, index) => ({ ...card, storyboardId: base - index }))
    const storyboardIds = storyboards.slice(0, 50).map(item => item.storyboardId)
    const tasks = Array.from({ length: 100 }, (_, index) => ({ ...task, taskId: base - 200 - index }))
    const read = vi.fn(async ({ name, args }: Request) => {
      const n = Number(args.pageNum)
      if (name === 'list_storyboards') return { total: 110, storyboards }
      if (name === 'query_task') return { total: 100, pageNum: n, pages: 2, pageSize: 50, tasks: tasks.slice((n - 1) * 50, n * 50) }
      if (name === 'query_task_sub_results') return { taskId: args.taskId, total: 1, subTasks: [{
        ...child, storyboardId: Number(args.taskId) + 200, subTaskId: String(args.taskId).padStart(40, '9'),
        results: [{ ...result, resultId: String(args.taskId).padStart(40, '8'), description: privateText.repeat(500) }],
      }] }
      return answers[name]
    })
    const report = await discoverOfficialEpisode({ ...location, storyboardIds }, read)
    expect(report).toMatchObject({ status: 'candidates_only', candidates: 50, subtaskReads: 100, reads: 105, additionalStoryboardCount: 60 })
    const text = JSON.stringify({ channel: 'jubian-official', ...report })
    expect(Buffer.byteLength(text)).toBeLessThan(16_384)
    expect(text).not.toMatch(/private-business|https:|signature|realCost|companyId/u)
  })
})
