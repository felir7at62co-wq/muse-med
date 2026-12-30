/** Synthetic official reads and transfer. The mixed list contains nine target orders and fourteen unrelated namesakes. */
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { MEDIA_ALLOWED_ORIGINS } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import { describe, expect, it, vi } from 'vitest'
import { discoverOfficialEpisode } from '../src/official-discovery.ts'
import {
  inspectOfficialEpisode, officialEpisodeFields, resolveOfficialPackage, validateOfficialEpisode, validateOfficialPackage,
} from '../src/official-episode.ts'
import { recoverOfficialFile } from '../src/official-file.ts'
import { prepareOfficialRead } from '../src/official-read.ts'
import { offlineClip } from './fixtures/official-clip.ts'

const location = { scriptId: 10, episodeId: 20 }
const account = { companyId: 9, userId: 15 }
const external = 'private-provider-message'
const url = 'https://example.invalid/video?signature=' + external
const shot = { storyboardId: 31, taskId: 41 }
const plan = { ...location, packages: [shot] }
const common = { ...location, ...account, taskStatus: 'succeeded', taskType: 1, taskName: external }
const result = { resultStatus: 'succeeded', resultId: 61, resultUrl: url }
const parent = { ...common, taskId: 41, results: [result] }
const child = { ...common, storyboardId: 31, subTaskId: 51, results: [result] }
const episode = { scriptId: 10, total: 1, episodes: [{ episodeId: '20' }] }
const card = { ...location, storyboardId: 31, storyboardName: external }
const cards = { total: 1, storyboards: [card] }
const detail = { taskId: '41', total: 1, subTasks: [child] }
const answers: Record<string, unknown> = {
  get_script_detail: { projectId: '10', ...account, scriptName: external },
  list_episodes: episode, list_storyboards: cards, query_task: parent, query_task_sub_results: detail,
}
type Request = ReturnType<typeof prepareOfficialRead>
type Overrides = Record<string, unknown>

async function inspect(change: Overrides = {}, params: unknown = plan) {
  const data = { ...answers, ...change }
  const read = vi.fn(async ({ name }: Request) => data[name])
  const report = await inspectOfficialEpisode(params, read)
  expect(JSON.stringify(report)).not.toMatch(/provider-message|https:|signature|realCost|companyId|userId|prompt/u)
  expect(report).toMatchObject({ settlement: 'unverified', fileVerification: 'not_checked', submitted: false, reads: read.mock.calls.length })
  return { report, read }
}

describe('original official episode receipts', () => {
  it('describes the manifest, detaches input, and uses only the exact existing order', async () => {
    expect(officialEpisodeFields).toMatchObject({
      name: 'inspect_episode', required: ['scriptId', 'episodeId', 'packages'],
      packageRequired: ['storyboardId', 'taskId'], packageOptional: ['subTaskId', 'resultId'],
    })
    const input = structuredClone(plan)
    const copy = validateOfficialEpisode(input)
    input.packages.length = 0
    expect(copy).toEqual(plan)
    const { read, report } = await inspect({}, { ...copy, packages: [{ ...shot, subTaskId: 51, resultId: 61 }] })
    expect(read.mock.calls.map(([request]) => request)).toEqual([
      { name: 'get_script_detail', args: { scriptId: 10 } },
      { name: 'list_episodes', args: { scriptId: 10, pageNum: 1, pageSize: 50 } },
      { name: 'list_storyboards', args: location },
      { name: 'query_task', args: { ...location, taskType: 1, taskId: 41, pageNum: 1, pageSize: 50 } },
      { name: 'query_task_sub_results', args: { taskId: 41 } },
    ])
    expect(report).toEqual({
      name: 'inspect_episode', ...location, status: 'receipts_match', expected: 1, matched: 1, reads: 5,
      packages: [{ ...shot, status: 'matched', subTaskId: '51', resultId: '61', taskStatus: 'succeeded', subTaskStatus: 'succeeded' }],
      submitted: false, fileVerification: 'not_checked', settlement: 'unverified',
    })
  })

  it.each([
    {}, { ...plan, packages: [] }, { ...plan, packages: [{ storyboardId: 31 }] }, { ...plan, packages: [{ taskId: 41 }] },
    { ...plan, scriptId: '10' }, { ...plan, episodeId: 0 }, { ...plan, creatorUserId: 1 },
    { ...plan, packages: [{ ...shot, taskId: Number.MAX_SAFE_INTEGER + 1 }] },
    { ...plan, packages: [{ ...shot, taskId: -1 }] }, { ...plan, packages: [{ ...shot, url }] },
    { ...plan, packages: [shot, { ...shot, taskId: 42 }] },
    { ...plan, packages: [31, 32].map(storyboardId => ({ ...shot, storyboardId, subTaskId: 51 })) },
    { ...plan, packages: [31, 32].map(storyboardId => ({ ...shot, storyboardId, resultId: 61 })) },
    { ...plan, packages: Array.from({ length: 51 }, (_, index) => ({ ...shot, storyboardId: index + 1 })) },
  ])('refuses a partial, ambiguous or unbounded manifest before a read (%#)', async (params) => {
    const read = vi.fn()
    await expect(inspectOfficialEpisode(params, read)).rejects.toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()
  })

  it('isolates nine originals in 23 mixed tasks, with later pages and matching names across projects and episodes', async () => {
    const packages = Array.from({ length: 9 }, (_, i) => ({ storyboardId: 100 + i, taskId: 200 + i }))
    const tasks = Array.from({ length: 23 }, (_, i) => ({
      ...common, taskId: 200 + i, scriptId: i >= 15 ? 11 : 10, episodeId: i >= 9 && i < 15 ? 21 : 20,
      userId: i < 9 ? 15 : 999, realCost: 88, results: [{ ...result, resultId: String(400 + i) }],
    })).reverse()
    const storyboards = tasks.map(row => ({
      ...card, scriptId: row.scriptId, episodeId: row.episodeId, storyboardId: row.taskId - 100, userId: row.userId,
    }))
    const read = vi.fn(async ({ name, args }: Request) => {
      const n = Number(args.pageNum)
      switch (name) {
        case 'get_script_detail': return answers.get_script_detail
        case 'list_episodes': return { scriptId: '10', pageNum: n, pageSize: 1, total: 2, pages: 2, episodes: [{ episodeId: n === 1 ? 21 : 20 }] }
        case 'list_storyboards': return { total: storyboards.length, storyboards }
        case 'query_task': return { tasks: tasks.slice((n - 1) * 15, n * 15), pageNum: n, pages: 2, total: 23, pageSize: 15 }
        case 'query_task_sub_results': {
          const id = Number(args.taskId)
          return { taskId: id, total: 1, subTasks: [{
            ...common, storyboardId: id - 100, subTaskId: id + 100,
            results: [{ resultStatus: 'succeeded', resultId: id + 200, tosVideoUrl: url }],
          }] }
        }
        default: throw new Error('unexpected read')
      }
    })
    const report = await inspectOfficialEpisode({ ...location, packages }, read)
    expect(report).toMatchObject({
      status: 'receipts_match', reads: 31, matched: 9, expected: 9,
      packages: packages.map((item, i) => ({ ...item, status: 'matched', subTaskId: String(300 + i), resultId: String(400 + i) })),
    })
    expect(JSON.stringify(report)).not.toMatch(/https:|message|signature|realCost|999|accountId|taskName|userId/u)
    for (const [request] of read.mock.calls) {
      expect(prepareOfficialRead(request.name, request.args)).toEqual(request)
      if (request.name.startsWith('query_task')) expect(packages.some(item => item.taskId === request.args.taskId)).toBe(true)
    }
  })

  it('joins a shared original exactly once by board and result IDs, independent of row order', async () => {
    const second = { ...shot, storyboardId: 32 }
    const other = { ...result, resultId: '9007199254740995' }
    const { report, read } = await inspect({
      list_storyboards: { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] },
      query_task: { ...parent, results: [result, other] },
      query_task_sub_results: { taskId: 41, total: 2, subTasks: [
        { ...child, storyboardId: 32, subTaskId: '52', results: [other] }, child,
      ] },
    }, { ...location, packages: [second, shot] })
    expect(report).toMatchObject({ status: 'receipts_match', matched: 2, packages: [
      { ...second, status: 'matched', resultId: other.resultId }, { ...shot, status: 'matched', resultId: '61' },
    ] })
    expect(read).toHaveBeenCalledTimes(5)
  })

  it.each([
    { get_script_detail: {} }, { get_script_detail: { scriptId: 10, projectId: 11 } },
    { list_episodes: { ...episode, scriptId: 11 } }, { list_episodes: { ...episode, total: 2 } },
    { list_episodes: { ...episode, pageNum: 2 } }, { list_episodes: { ...episode, pages: 2 } },
    { list_episodes: { ...episode, hasMore: true } }, { list_episodes: { ...episode, episodes: [{ episodeId: 22 }] } },
    { list_episodes: { ...episode, total: 2, episodes: [{ episodeId: 20 }, { episodeId: '20' }] } },
    { list_storyboards: { ...cards, total: 2 } }, { list_storyboards: { ...cards, pages: 2 } },
    { list_storyboards: { ...cards, storyboardId: '32' } },
    { list_storyboards: { ...cards, storyboards: [{ ...card, episodeId: 21 }] } },
    { list_storyboards: { ...cards, storyboards: [{ ...card, scriptId: 11 }] } },
    { list_storyboards: { total: 2, storyboards: [card, card] } },
    { list_storyboards: { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] } },
  ])('never looks up orders for an incomplete or mismatched episode (%#)', async (overrides) => {
    const { read, report } = await inspect(overrides)
    expect(report).toMatchObject({ status: 'incomplete', matched: 0, packages: [{ status: 'not_checked' }] })
    expect(read.mock.calls.some(([request]) => request.name.startsWith('query_task'))).toBe(false)
  })

  it.each([
    { query_task: { ...parent, taskId: 42 } }, { query_task: { ...parent, taskType: 2 } },
    { query_task: { ...parent, resultCount: 2 } }, { query_task: { ...parent, subTaskCount: 3 } },
    { query_task: { ...parent, creatorUserId: 1 }, query_task_sub_results: { ...detail, creatorUserId: 2 } },
    { query_task: { ...parent, userId: 2 } }, { query_task: { ...parent, companyId: 1 } },
    { query_task: { ...parent, taskStatus: external } }, { query_task: { ...parent, episodeId: 21 } },
    { query_task: { ...parent, results: [] } }, { query_task: { ...parent, results: [result, result] } },
    { query_task: { ...parent, results: [result, { ...result, resultId: 62 }] } },
    { query_task: { ...parent, total: 2 } }, { query_task: { tasks: [parent], total: 2, pageSize: 1 } },
    { query_task: { tasks: [parent, parent], total: 2 } }, { query_task: { ...parent, tasks: [parent], total: 1 } },
    { query_task_sub_results: { ...detail, taskId: '42' } }, { query_task_sub_results: { ...detail, total: 0 } },
    { query_task_sub_results: { ...detail, resultCount: 2 } }, { query_task_sub_results: { ...detail, subTaskCount: 0 } },
    { query_task_sub_results: { ...detail, subResults: [child] } }, { query_task_sub_results: { ...detail, pageNum: 2 } },
    { query_task_sub_results: { ...detail, subTasks: [{ ...child, taskId: 42 }] } },
    { query_task_sub_results: { ...detail, subTasks: [{ ...child, storyboardId: 32 }] } },
    { query_task_sub_results: { ...detail, subTasks: [{ ...child, userId: 999 }] } },
    { query_task_sub_results: { ...detail, subTasks: [{ ...child, success: false }] } },
    { query_task_sub_results: { ...detail, subTasks: [{ ...child, results: [result, result] }] } },
    ...[{ resultId: 62 }, { resultId: null }, { taskId: 42 }, { scriptId: 11 }, { episodeId: 21 }, { subTaskId: 52 },
      { accountId: -1 }, { taskStatus: 'failed' }, { resultStatus: 'failed' }, { code: 403 }, { resultUrl: '' },
      { resultUrl: 'http://example.invalid/video' }, { resultUrl: 'https://example.invalid/video?authorization=private' },
      { resultUrl: 'https://u@example.invalid/video' }, { resultUrl: 'https://example.invalid/' }]
      .map(change => ({ query_task_sub_results: { ...detail, subTasks: [{ ...child, results: [{ ...result, ...change }] }] } })),
  ])('withholds a match for contradictory, missing or ambiguous evidence (%#)', async (overrides) => {
    expect((await inspect(overrides)).report).toMatchObject({ status: 'incomplete', matched: 0 })
  })

  it.each([{ resultId: 62 }, { subTaskId: 52 }])('honors optional original IDs (%#)', async (ids) => {
    const { report } = await inspect({}, { ...location, packages: [{ ...shot, ...ids }] })
    expect(report).toMatchObject({ status: 'incomplete', matched: 0 })
  })

  it('accepts the exact decimal IDs from discovery without promoting the candidate status to a receipt', async () => {
    const subTaskId = '9'.repeat(40)
    const resultId = '8'.repeat(40)
    const output = { ...result, resultId, subTaskId }
    const data = {
      query_task: { total: 1, tasks: [{ ...parent, results: [output] }] },
      query_task_sub_results: { ...detail, subTasks: [{ ...child, subTaskId, results: [output] }] },
    }
    const found = await discoverOfficialEpisode({ ...location, storyboardIds: [31] }, packageReader(data))
    expect(found).toMatchObject({ status: 'candidates_only', packages: [{ ...shot, subTaskId, resultId, status: 'candidate' }] })
    if (!('packages' in found) || !Array.isArray(found.packages)) throw new Error('Missing discovery output.')
    const candidate: unknown = found.packages[0]
    if (!candidate || typeof candidate !== 'object' || !('status' in candidate)) throw new Error('Missing candidate.')
    const { status, ...ids } = candidate
    expect(status).toBe('candidate')
    const { report } = await inspect(data, { ...location, packages: [ids] })
    expect(report).toMatchObject({ status: 'receipts_match', matched: 1, packages: [{ ...shot, subTaskId, resultId }] })
    expect((await inspect(data, { ...location, packages: [{ ...ids, resultId: '8'.repeat(39) + '7' }] })).report)
      .toMatchObject({ status: 'incomplete', matched: 0, reason: 'results_mismatch' })
  })

  it.each([{ subTaskId: '51' }, { resultId: '61' }, { subTaskId: 51, resultId: '61' }, { subTaskId: '51', resultId: 61 }])(
    'retains existing integer inputs alongside optional decimal strings (%#)', async (ids) => {
      const input = { ...location, packages: [{ ...shot, ...ids }] }
      expect(validateOfficialEpisode(input)).toStrictEqual(input)
      expect((await inspect({}, input)).report).toMatchObject({ status: 'receipts_match', matched: 1 })
    })

  it.each(['subTaskId', 'resultId'])('rejects mixed number and string duplicates for %s before reading', async (field) => {
    const packages = [{ ...shot, [field]: 51 }, { ...shot, storyboardId: 32, [field]: '51' }]
    const read = vi.fn()
    await expect(inspectOfficialEpisode({ ...location, packages }, read)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()
  })

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '0', '01', '', ' 51', '51 ', '51\n', '+51', '1.0', '1e5', '５１', '1'.repeat(41)])(
    'refuses malformed optional decimal IDs for either field (%#)', async (value) => {
      const read = vi.fn()
      for (const field of ['subTaskId', 'resultId']) {
        const packages = [{ ...shot, [field]: value }]
        await expect(inspectOfficialEpisode({ ...location, packages }, read)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
      }
      expect(read).not.toHaveBeenCalled()
    })

  it.each([
    { ...plan, scriptId: '10' }, { ...plan, episodeId: '20' },
    { ...location, packages: [{ ...shot, storyboardId: '31' }] }, { ...location, packages: [{ ...shot, taskId: '41' }] },
  ])('continues to require numeric request IDs (%#)', async (input) => {
    const read = vi.fn()
    await expect(inspectOfficialEpisode(input, read)).rejects.toMatchObject({ code: 'INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()
  })

  it('does not query any child for a missing task or a namesake with a different ID', async () => {
    const { report, read } = await inspect({ query_task: { total: 1, tasks: [{ ...parent, taskId: 42 }] } })
    expect(report).toMatchObject({ status: 'incomplete', matched: 0, packages: [{ status: 'missing_task' }] })
    expect(read).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['running', 'pending'], ['queued', 'pending'], ['failed', 'failed'], ['cancelled', 'cancelled'],
    ['expired', 'expired'], ['no_all_failed', 'partial_failure'],
  ])('reports %s without treating it as a completed video or a charge', async (taskStatus, state) => {
    const { report } = await inspect({
      query_task: { ...parent, taskStatus, results: [], realCost: '5' },
      query_task_sub_results: { ...detail, subTasks: [{ ...child, taskStatus, results: [], resultMsg: external }] },
    })
    expect(report).toMatchObject({ status: 'incomplete', matched: 0, packages: [{ status: state, taskStatus, subTaskStatus: taskStatus }] })
  })

  it.each(['subTaskId', 'resultId'])('does not credit the same %s to two different orders', async (duplicate) => {
    const packages = [shot, { storyboardId: 32, taskId: 42 }]
    const read = async ({ name, args }: Request) => {
      const output = { ...result, resultId: duplicate === 'resultId' ? 61 : Number(args.taskId) + 20 }
      if (name === 'list_storyboards') return { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] }
      if (name === 'query_task') return { ...parent, taskId: args.taskId, results: [output] }
      if (name === 'query_task_sub_results') return { ...detail, taskId: args.taskId, subTasks: [{
        ...child, storyboardId: Number(args.taskId) - 10, subTaskId: duplicate === 'subTaskId' ? 51 : Number(args.taskId) + 10,
        results: [output],
      }] }
      return answers[name]
    }
    expect(await inspectOfficialEpisode({ ...location, packages }, read))
      .toMatchObject({ status: 'incomplete', matched: 0, reason: 'duplicate_id' })
  })

  it.each([{ pageNum: 1 }, { total: 3 }, { pageSize: 2 }, { episodes: [{ episodeId: '20' }] }])(
    'rejects drift or overlap after a first-page match (%#)', async (change) => {
      const read = vi.fn(async ({ name, args }: Request) => name !== 'list_episodes' ? answers[name] : {
        ...episode, total: 2, pageNum: args.pageNum, pageSize: 1, ...args.pageNum === 2 ? { episodes: [{ episodeId: 21 }], ...change } : {},
      })
      expect(await inspectOfficialEpisode(plan, read)).toMatchObject({ status: 'incomplete', matched: 0 })
      expect(read).toHaveBeenCalledTimes(3)
    })

  it('bounds a continuing list without treating its first page as complete', async () => {
    const read = vi.fn(async ({ name, args }: Request) => name !== 'list_episodes' ? answers[name]
      : { ...episode, total: 40, pageNum: args.pageNum, pageSize: 1, episodes: [{ episodeId: args.pageNum }] })
    expect(await inspectOfficialEpisode(plan, read)).toMatchObject({ status: 'incomplete', reason: 'incomplete_page' })
    expect(read).toHaveBeenCalledTimes(22)
  })

  it('does not follow an unrelated creator into a second order or disclose the account', async () => {
    const packages = [shot, { storyboardId: 32, taskId: 42 }]
    const read = vi.fn(async ({ name, args }: Request) => {
      if (name === 'list_storyboards') return { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] }
      if (name === 'query_task') return { ...parent, taskId: args.taskId, creatorUserId: Number(args.taskId) + 1 }
      return answers[name]
    })
    const report = await inspectOfficialEpisode({ ...location, packages }, read)
    expect(report).toMatchObject({
      status: 'incomplete', matched: 1, reason: 'account_mismatch', packages: [{ status: 'matched' }, { status: 'account_mismatch' }],
    })
    expect(JSON.stringify(report)).not.toContain('creatorUserId')
    expect(read).toHaveBeenCalledTimes(6)
  })

  it('bounds the report for 50 original orders with the largest supported IDs and only emits known fields', async () => {
    const packages = Array.from({ length: 50 }, (_, index) => ({
      storyboardId: Number.MAX_SAFE_INTEGER - index, taskId: Number.MAX_SAFE_INTEGER - 100 - index,
    }))
    const read = vi.fn(async ({ name, args }: Request) => {
      const id = String(args.taskId)
      const output = { ...result, resultId: id.padStart(40, '8'), resultMsg: external.repeat(1000) }
      if (name === 'list_storyboards') return { total: 50, storyboards: packages.map(({ storyboardId }) => ({ ...card, storyboardId })) }
      if (name === 'query_task') return { ...parent, taskId: id, results: [output] }
      if (name === 'query_task_sub_results') return { ...detail, taskId: id, subTasks: [{
        ...child, storyboardId: Number(id) + 100, subTaskId: id.padStart(40, '9'), results: [output],
      }] }
      return answers[name]
    })
    const report = await inspectOfficialEpisode({ ...location, packages }, read)
    expect(report).toMatchObject({ status: 'receipts_match', matched: 50, expected: 50, reads: 103 })
    const json = JSON.stringify({ channel: 'jubian-official', ...report })
    expect(Buffer.byteLength(json)).toBeLessThan(16_384)
    expect(json).not.toMatch(/provider-message|signature|resultMsg|https:/u)
  })

  it.each(['ABORTED', 'JUBIAN_MCP_AUTH', 'JUBIAN_MCP_OWNER_CHANGED', 'JUBIAN_MCP_RATE_LIMIT', 'JUBIAN_MCP_TIMEOUT'])(
    'stops immediately on %s without retrying or moving to another original', async (code) => {
      const error = new HarnessError('Read stopped.', code)
      const packages = [shot, { storyboardId: 32, taskId: 42 }]
      const read = vi.fn(async ({ name }: Request) => {
        if (name === 'list_storyboards') return { total: 2, storyboards: [card, { ...card, storyboardId: 32 }] }
        if (name === 'query_task_sub_results') throw error
        return answers[name]
      })
      await expect(inspectOfficialEpisode({ ...location, packages }, read)).rejects.toBe(error)
      expect(read).toHaveBeenCalledTimes(5)
    })
})

const target = { ...location, ...shot, subTaskId: 51, resultId: 61 }
const origin = MEDIA_ALLOWED_ORIGINS[0]
const firstUrl = origin + '/clips/one.mp4?version=5&X-Tos-Signature=earlier&quality=full'
const lastUrl = origin + '/clips/one.mp4?quality=full&version=5&X-Tos-Signature=later'
const mainResult = { ...result, resultUrl: firstUrl, subTaskId: 51 }
const childResult = { resultId: '61', resultStatus: 'succeeded', tosVideoUrl: lastUrl }
const mainOrder = { ...parent, results: [mainResult] }
const childOrder = { ...child, results: [childResult] }
const children = { ...detail, subTasks: [childOrder] }
const anotherCard = { ...card, storyboardId: 32 }
const episodeCards = { total: 3, storyboards: [anotherCard, card, { ...card, storyboardId: 33 }] }
const otherLink = origin + '/clips/two.mp4'
const sibling = { ...childOrder, storyboardId: 32, subTaskId: 52, results: [{ ...childResult, resultId: 62, tosVideoUrl: otherLink }] }
const otherResult = { ...mainResult, subTaskId: '52', resultId: 62, resultUrl: otherLink }
const batch = {
  list_storyboards: episodeCards,
  query_task: { ...mainOrder, results: [otherResult, mainResult] },
  query_task_sub_results: { ...children, total: 2, subTasks: [childOrder, sibling] },
}

const alternateId = '9'.repeat(40)
const alternateUrl = origin + '/clips/alternate.mp4?signature=later'
const alternateParent = { ...mainResult, resultId: alternateId, resultUrl: alternateUrl.replace('later', 'earlier') }
const alternateChild = { ...childResult, resultId: alternateId, tosVideoUrl: alternateUrl }
const twoOutputs = { ...childOrder, resultCount: 2, results: [childResult, alternateChild] }
const alternatives = {
  query_task: { ...mainOrder, resultCount: 2, results: [alternateParent, mainResult] },
  query_task_sub_results: { ...children, resultCount: 2, subTasks: [twoOutputs] },
}

function packageReader(overrides: Overrides = {}) {
  const data: Overrides = { ...answers, query_task: mainOrder, query_task_sub_results: children, ...overrides }
  return vi.fn(async ({ name }: Request) => data[name])
}

async function refusesPackage(overrides: Overrides, input: unknown = target) {
  const read = packageReader(overrides)
  const error: unknown = await resolveOfficialPackage(input, read).catch((reason: unknown) => reason)
  expect(error).toBeInstanceOf(HarnessError)
  expect(error).toMatchObject({ code: 'JUBIAN_MCP_FILE_RECEIPT' })
  expect(error).not.toHaveProperty('cause')
  expect(String(error) + JSON.stringify(error)).not.toMatch(/https:|signature|provider-message|earlier|later/iu)
  expect(read.mock.calls.length).toBeLessThanOrEqual(5)
}

describe('host-only official package reference', () => {
  it('selects either exact result by lossless ID, independently of both list orders and rotating signatures', async () => {
    for (const [resultId, expected] of [['61', lastUrl], [alternateId, alternateUrl]] as const) {
      const read = packageReader(alternatives)
      expect(await resolveOfficialPackage({ ...target, resultId }, read) === expected).toBe(true)
      expect(read).toHaveBeenCalledTimes(5)
      expect(JSON.stringify(read.mock.calls)).not.toMatch(/https:|signature|provider-message|earlier|later/iu)
    }
    await refusesPackage(alternatives, { ...target, resultId: '9'.repeat(39) + '8' })
  })

  it('transfers only the selected alternative and decodes the local file without publishing its link', async () => {
    const ctx = new Context()
    const base = await mkdtemp(join(tmpdir(), 'official-result-'))
    try {
      const root = await realpath(base)
      await ctx.plugin(SubprocessLocal)
      const executable = process.env.MUSE_RECOVERY_TEST_FFMPEG ?? process.env.DSH_FFMPEG_PATH ?? 'ffmpeg'
      const ffmpegPath = await ctx.subprocess.resolveExecutable(executable)
      const decoder = { subprocess: ctx.subprocess, ffmpegPath, timeoutMs: 5000, graceMs: 100, maxOutputBytes: 4096 }
      const clip = await offlineClip(ctx, root, decoder)
      const verifiedResult = await resolveOfficialPackage({ ...target, resultId: alternateId }, packageReader(alternatives))
      const http = vi.spyOn(globalThis, 'fetch').mockImplementation(async requested =>
        requested === alternateUrl ? new Response(clip) : new Response(null, { status: 404 }))
      try {
        const receipt = await recoverOfficialFile({
          root, decoder, owner: 'a'.repeat(64), scriptId: '10', storyboardId: '31', taskId: '41',
          verifiedResult, revalidate: async () => {},
        })
        expect(http).toHaveBeenCalledTimes(1)
        expect(receipt).toMatchObject({ playback: 'decoded', audio: 'decoded', reused: false })
        expect(JSON.stringify(receipt)).not.toMatch(/https:|signature|provider-message|earlier|later/iu)
        expect(await readFile(join(root, receipt.path))).toEqual(clip)
      } finally { http.mockRestore() }
    } finally {
      try { await ctx.fiber.dispose() }
      finally { await rm(base, { recursive: true, force: true }) }
    }
  })

  it('checks every result in a mixed batch without borrowing one from a different child', async () => {
    const mixed = {
      ...batch, query_task: { ...parent, results: [otherResult, alternateParent, mainResult] },
      query_task_sub_results: { ...children, total: 2, subTasks: [twoOutputs, sibling] },
    }
    expect(await resolveOfficialPackage({ ...target, resultId: alternateId }, packageReader(mixed)) === alternateUrl).toBe(true)
    const second = { ...target, storyboardId: 32, subTaskId: 52, resultId: 62 }
    expect(await resolveOfficialPackage(second, packageReader(mixed)) === otherLink).toBe(true)
    await refusesPackage(mixed, { ...target, resultId: 62 })
    await refusesPackage(mixed, { ...second, resultId: alternateId })
    await refusesPackage({ ...mixed, query_task_sub_results: {
      ...children, total: 2, subTasks: [twoOutputs, { ...sibling, taskStatus: 'running' }],
    } }, { ...target, resultId: alternateId })
  })

  it('keeps discovery ambiguous and episode inspection incomplete for a child with multiple results', async () => {
    const read = packageReader({ ...alternatives, query_task: { total: 1, tasks: [alternatives.query_task] } })
    const discovered = await discoverOfficialEpisode({ ...location, storyboardIds: [31] }, read)
    expect(discovered).toMatchObject({ status: 'incomplete', packages: [{ status: 'ambiguous' }] })
    expect(discovered).not.toHaveProperty('packages.0.resultId')
    for (const item of [shot, { ...shot, subTaskId: 51, resultId: alternateId }]) {
      const { report } = await inspect(alternatives, { ...location, packages: [item] })
      expect(report).toMatchObject({ status: 'incomplete', matched: 0, reason: 'results_mismatch' })
    }
  })

  it('never fills a gap with a result from a namesake order in the same task page', async () => {
    await refusesPackage({
      query_task: { total: 2, tasks: [mainOrder, { ...alternatives.query_task, taskId: 42 }] },
      query_task_sub_results: { ...children, subTasks: [twoOutputs] },
    }, { ...target, resultId: alternateId })
  })

  it.each([
    { resultId: 61 }, { resultId: undefined }, { resultId: 'bad' }, { id: 61 }, { taskId: 42 }, { subTaskId: 52 },
    { storyboardId: 32 }, { episodeId: 21 }, { scriptId: 11 }, { userId: 16 }, { taskType: 2 }, { code: 403 },
    { resultStatus: 'running' }, { resultStatus: 'failed' }, { resultStatus: undefined }, { taskStatus: 'failed' },
    { tosVideoUrl: undefined }, { tosVideoUrl: url }, { tosVideoUrl: otherLink }, { resultUrl: lastUrl },
  ])('withholds the selected file if a later alternative is unverified (%#)', async (change) => {
    await refusesPackage({ ...alternatives, query_task_sub_results: {
      ...children, subTasks: [{ ...twoOutputs, results: [childResult, { ...alternateChild, ...change }] }],
    } })
  })

  it.each([
    { resultId: '61' }, { id: 61 }, { subTaskId: undefined }, { subTaskId: '52' }, { taskId: 42 },
    { storyboardId: 32 }, { resultStatus: 'queued' }, { resultStatus: undefined }, { resultUrl: undefined },
    { resultUrl: url }, { success: false }, { companyId: 88 },
  ])('requires a separate successful parent receipt for every alternative (%#)', async (change) => {
    await refusesPackage({ ...alternatives, query_task: { ...parent, results: [mainResult, { ...alternateParent, ...change }] } })
  })

  it('rejects two IDs for the same media object even with different signatures in both views', async () => {
    await refusesPackage({
      query_task: { ...parent, results: [mainResult, { ...alternateParent, resultUrl: firstUrl + '&expires=2' }] },
      query_task_sub_results: { ...children, subTasks: [{ ...twoOutputs, results: [
        childResult, { ...alternateChild, tosVideoUrl: lastUrl + '&expires=3' },
      ] }] },
    })
  })

  it.each([
    { query_task: { ...alternatives.query_task, resultCount: 1 } },
    { query_task: { ...alternatives.query_task, resultId: 61 } },
    { query_task: { ...alternatives.query_task, subTasks: [childOrder] } },
    { query_task: { ...alternatives.query_task, subResults: [childOrder] } },
    { query_task: { ...parent, results: [mainResult] }, query_task_sub_results: { ...children, subTasks: [twoOutputs] } },
    { query_task: { ...parent, results: [mainResult, alternateParent, { ...otherResult, subTaskId: 51 }] },
      query_task_sub_results: { ...children, subTasks: [twoOutputs] } },
    { query_task_sub_results: { ...alternatives.query_task_sub_results, resultCount: 1 } },
    { query_task_sub_results: { ...alternatives.query_task_sub_results, results: [otherResult] } },
    { query_task_sub_results: { taskId: 41, total: 1, subResults: [twoOutputs] } },
    ...[{ resultId: 61 }, { resultCount: 3 }, { hasMore: true }, { subResults: [] }, { subTasks: [] }].map(change => ({
      query_task_sub_results: { ...children, subTasks: [{ ...twoOutputs, ...change }] },
    })),
  ])('requires complete, unambiguous collections for exact multi-result recovery (%#)', async (change) => {
    await refusesPackage({ ...alternatives, ...change })
  })

  it('validates six IDs locally and keeps both long decimal IDs intact through the official reads', async () => {
    const subTaskId = '9'.repeat(40)
    const resultId = '8'.repeat(40)
    const input = { ...target, subTaskId, resultId }
    expect(validateOfficialPackage(target)).toEqual({ ...target, subTaskId: '51', resultId: '61' })
    expect(validateOfficialPackage(input)).toEqual(input)
    const read = packageReader({
      query_task: { ...mainOrder, results: [{ ...mainResult, subTaskId, resultId }] },
      query_task_sub_results: { ...children, subTasks: [{ ...childOrder, subTaskId, results: [{ ...childResult, resultId }] }] },
    })
    expect(await resolveOfficialPackage(input, read) === lastUrl).toBe(true)
    expect(read.mock.calls.map(([request]) => request.name)).toEqual([
      'get_script_detail', 'list_episodes', 'list_storyboards', 'query_task', 'query_task_sub_results',
    ])
    expect(JSON.stringify(read.mock.calls)).not.toMatch(/https:|signature|provider-message|earlier|later/iu)
  })

  it.each([
    ...Object.keys(target).map(key => ({ ...target, [key]: undefined })),
    { ...target, scriptId: '10' }, { ...target, storyboardId: 0 }, { ...target, taskId: Number.MAX_SAFE_INTEGER + 1 },
    { ...target, resultId: '0' }, { ...target, subTaskId: '051' }, { ...target, resultId: 4.5 },
    { ...target, subTaskId: '1'.repeat(41) }, { ...target, resultId: Number.MAX_SAFE_INTEGER + 1 },
    { ...target, resultUrl: firstUrl }, { ...target, path: '/fixture' }, { ...target, source: 'official' },
  ])('refuses unsafe or incomplete targets before accessing the reader (%#)', async (input) => {
    const read = packageReader()
    await expect(resolveOfficialPackage(input, read)).rejects.toMatchObject({ name: 'ToolArgsError', code: 'INVALID_ARGS' })
    expect(read).not.toHaveBeenCalled()
  })

  it('allows extra cards when recovering one result and never credits them to a partial manifest', async () => {
    const read = packageReader(batch)
    expect(await resolveOfficialPackage(target, read) === lastUrl).toBe(true)
    expect(read).toHaveBeenCalledTimes(5)
    const report = await inspectOfficialEpisode(plan, packageReader(batch))
    expect(report).toMatchObject({ status: 'incomplete', matched: 0, reason: 'storyboards_mismatch' })
    const checked = await inspectOfficialEpisode(plan, packageReader())
    expect(checked).toMatchObject({ status: 'receipts_match', matched: 1 })
    expect(JSON.stringify([report, checked])).not.toMatch(/https:|signature|provider-message|earlier|later/iu)
  })

  it.each(MEDIA_ALLOWED_ORIGINS)('keeps the original latest signature for the same allowed object (%#)', async (allowed) => {
    const root = allowed + '/video.mp4?v=1&resize=fit'
    const latest = root + '&X-Amz-Signature=new&X-Amz-Date=20261228'
    const read = packageReader({
      query_task: { ...parent, results: [{ ...mainResult, resultUrl: null, tosUrl: root + '&signature=old&expires=5' }] },
      query_task_sub_results: { ...children, subTasks: [{
        ...child, results: [{ ...childResult, tosVideoUrl: latest, videoUrl: root }],
      }] },
    })
    expect(await resolveOfficialPackage(target, read) === latest).toBe(true)
  })

  it.each([
    { ...target, subTaskId: 52 }, { ...target, resultId: 62 }, { ...target, storyboardId: 32 },
    { ...target, scriptId: 11 }, { ...target, episodeId: 21 }, { ...target, taskId: 42 },
  ])('refuses each independently changed identifier (%#)', async (input) => {
    await refusesPackage(batch, input)
  })

  it.each([
    { get_script_detail: { scriptId: 10, id: 11 } },
    { list_episodes: { ...episode, pages: 2 } }, { list_storyboards: { ...cards, storyboards: [{ ...card, episodeId: 21 }] } },
    { list_storyboards: { ...cards, storyboards: [{ ...card, id: 99 }] } },
    { query_task: { total: 0, tasks: [] } }, { query_task: { ...mainOrder, id: 42 } },
    { query_task: { ...mainOrder, taskStatus: 'failed' } }, { query_task: { ...mainOrder, taskStatus: undefined } },
    { query_task: { ...mainOrder, taskType: 2 } }, { query_task: { ...mainOrder, userId: 555 } },
    { query_task_sub_results: { ...children, total: 2 } }, { query_task_sub_results: { ...children, taskId: 42 } },
    { query_task_sub_results: { ...children, subResults: [childOrder] } },
    ...[{ subTaskId: 52 }, { subTaskId: undefined }, { id: 42 }, { resultStatus: undefined }, { resultStatus: 'failed' },
      { resultUrl: undefined }, { resultUrl: url }, { tosUrl: otherLink }, { storyboardId: 32 }]
      .map(change => ({ query_task: { ...parent, results: [{ ...mainResult, ...change }] } })),
    ...[{ taskStatus: undefined }, { taskStatus: 'running' }, { subTaskId: 52 }, { id: 52 }, { taskId: 42 },
      { results: [] }, { results: [childResult, childResult] }]
      .map(change => ({ query_task_sub_results: { ...children, subTasks: [{ ...childOrder, ...change }] } })),
    ...[{ taskId: 42 }, { resultId: 62 }, { resultStatus: undefined }, { resultStatus: 'failed' }, { subTaskId: 52 }, { id: 62 }]
      .map(change => ({ query_task_sub_results: {
        ...children, subTasks: [{ ...childOrder, results: [{ ...childResult, ...change }] }],
      } })),
  ])('rejects conflicting ownership, missing evidence and incomplete outcomes (%#)', async (change) => {
    await refusesPackage(change)
  })

  it.each([
    { storyboardId: 31 }, { storyboardId: 35 }, { subTaskId: 51 }, { taskId: 42 }, { episodeId: 21 }, { taskStatus: 'failed' },
    { results: [{ ...childResult, resultId: 61 }] }, { results: [{ ...childResult, resultId: 62, subTaskId: 99 }] },
  ])('rejects a contradictory later sibling even after locating the requested URL (%#)', async (change) => {
    await refusesPackage({ ...batch, query_task_sub_results: { ...children, total: 2, subTasks: [childOrder, { ...sibling, ...change }] } })
  })

  it('does not let siblings claim one file through two result IDs', async () => {
    const duplicate = { ...sibling, results: [{ ...childResult, resultId: 62 }] }
    await refusesPackage({
      ...batch, query_task: { ...parent, results: [mainResult, { ...otherResult, resultUrl: firstUrl }] },
      query_task_sub_results: { ...children, total: 2, subTasks: [childOrder, duplicate] },
    })
  })

  it.each([
    lastUrl.replace('version=5', 'version=6'), lastUrl.replace('quality=full', 'quality=low'),
    lastUrl.replace(origin, MEDIA_ALLOWED_ORIGINS[1]), otherLink, lastUrl + '&version=6', lastUrl + '&x-tos-version-id=other',
    lastUrl + '&unknown-signature=other', lastUrl + '&x-tos-process=other',
  ])('requires identical origin, path and business query parameters (%#)', async (tosVideoUrl) => {
    await refusesPackage({ query_task_sub_results: {
      ...children, subTasks: [{ ...childOrder, results: [{ ...childResult, tosVideoUrl }] }],
    } })
  })

  it.each([
    '', null, origin, origin + '/', url, firstUrl.replace('https:', 'http:'), firstUrl.replace('https://', 'https://u@'),
    firstUrl.replace('https://', 'https://@'), firstUrl.replace(origin, origin + ':8443'), lastUrl + '#frag', origin + '/test\\bad',
    origin + '/a/%2e%2e/b', origin + '/video%0a.mp4', origin + '/video%2F.mp4', origin + '/a b', origin + '/bad%ZZ',
    lastUrl + '&x-api-key=secret', lastUrl + '&%61uthorization=secret', lastUrl + '&access_token=secret',
    origin + '/' + 'A'.repeat(16384),
  ])('rejects unsafe references even when both receipts repeat the same value (%#)', async (value) => {
    await refusesPackage({
      query_task: { ...parent, results: [{ ...mainResult, resultUrl: value }] },
      query_task_sub_results: { ...children, subTasks: [{ ...childOrder, results: [{ ...childResult, tosVideoUrl: value }] }] },
    })
  })

  it('redacts foreign reader errors and never retries the interrupted read', async () => {
    const read = vi.fn(async ({ name }: Request) => {
      if (name === 'query_task') throw new Error(lastUrl)
      return answers[name]
    })
    const error: unknown = await resolveOfficialPackage(target, read).catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 'JUBIAN_MCP_FILE_RECEIPT' })
    expect(error).not.toHaveProperty('cause')
    expect(String(error) + JSON.stringify(error)).not.toMatch(/https:|signature|later/iu)
    expect(read).toHaveBeenCalledTimes(4)
  })
})
