/** Existing videos remain extractable across model choices; incomplete inventory never establishes absence. */
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { JubianClient, JubianError, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { readVideoSources, resolveVideoSourceOptions } from '../src/video-sources.ts'
import { videoMethod } from '../src/methods.ts'

type Row = Record<string, unknown>
const task = (id = 77, extra: Row = {}): Row => ({ id, scriptId: 5542, storyboardId: 2165139,
  taskType: 1, taskStatus: 'succeeded', ...extra })
const child = (id = 88, extra: Row = {}): Row => ({ id, aigcVideoTaskId: 77, scriptId: 5542,
  storyboardId: 2165139, taskStatus: 'succeeded', modelId: 'old-model', resolution: '720p',
  resultList: [{ firstResultId: 99, tosVideoUrl: 'https://media.example/old.mp4' }], ...extra })
function fixture(overrides: (path: string, body: Row | undefined) => unknown = () => undefined) {
  const calls: { method: string; path: string; body: Row | undefined }[] = []
  const client = new JubianClient({ credential: async () => 'fixture-token', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const path = url.pathname.replace('/prod-api', '') + url.search
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Row : undefined
    calls.push({ method: String(init?.method), path, body })
    const override = overrides(path, body)
    if (override instanceof Error) throw override
    let data = override
    if (data === undefined) {
      if (path === '/aigc/storyboard/2165139') data = { id: 2165139, scriptId: 5542 }
      else if (path === '/aigc/storyboard/byStoryboard/2165139') data = [task()]
      else if (path === '/admin/aigc/video/task/77') data = task()
      else if (path.startsWith('/admin/aigc/video/task/sub/list?')) data = { total: 1, rows: [child()] }
      else throw new Error(`Unexpected fixture read: ${path}`)
    }
    return new Response(JSON.stringify({ code: 200, data }))
  } })
  return { client, calls }
}
const args = { script_id: 5542, storyboard_id: 2165139 }
const defaults = resolveVideoSourceOptions()

it.each([{ id: 1, scriptId: args.script_id }, { id: args.storyboard_id, scriptId: 1 }])(
  'refuses mismatched prepared card identity %j before reading history', async (card) => {
    const { client, calls } = fixture()
    expect(await readVideoSources(client, args, defaults, undefined, undefined, card))
      .toMatchObject({ complete: false, status: 'unknown', issues: ['CARD_IDENTITY_MISMATCH'] })
    expect(calls).toEqual([])
  })

it('always reads the current card for historical evidence, even with a prepared card', async () => {
  const { client, calls } = fixture(path => path === '/aigc/storyboard/2165139' ? { id: 2165139, scriptId: 1 } : undefined)
  const evidence = vi.fn()
  expect(await readVideoSources(client, args, defaults, undefined, evidence, { id: 2165139, scriptId: 5542 }))
    .toMatchObject({ complete: false, issues: ['CARD_IDENTITY_MISMATCH'] })
  expect(calls.map(call => call.path)).toEqual(['/aigc/storyboard/2165139'])
  expect(evidence).toHaveBeenCalledWith([])
})

describe('native historical source proof', () => {
  const original = 'https://media.example/original.mp4'
  const latest = 'https://media.example/processed.mp4'
  const base = { firstResultId: 99, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: original }
  const processed = { ...base, lastTaskType: 20, lastResultId: 100, lastTosVideoUrl: latest, lastResultStatus: 'succeeded' }

  it.each([
    { reason: 'the baseline original', result: base },
    { reason: 'an original also identified by its child row', result: base, childFields: { firstResultId: 99 } },
    { reason: 'ownership confirmed only by its child row', result: base, detailFields: { storyboardId: undefined } },
    { reason: 'the original field alone', result: { ...base, tosVideoUrl: undefined, originalVideoUrl: original } },
    { reason: 'empty latest URL with equivalent original fields', result: { ...base, lastTosVideoUrl: '', originalVideoUrl: original } },
    { reason: 'matching generation mirrors without a latest URL', result: { ...base, lastTaskType: 1, lastResultId: 99 } },
    { reason: 'an upscaled derivative with independent identity', result: processed, selected: latest },
    { reason: 'an erased derivative with an older missing result ID', result: { ...processed, lastTaskType: 10, lastResultId: undefined }, selected: latest },
  ])('records the original URL digest for $reason', async ({ result, childFields, detailFields, selected }) => {
    const { client } = fixture(path => path.endsWith('/task/77') ? task(77, { episodeId: 12, ...detailFields })
      : path.includes('/sub/list?') ? { total: 1, rows: [child(88, { ...childFields, resultList: [result] })] } : undefined)
    const evidence = vi.fn()
    expect(await readVideoSources(client, args, defaults, undefined, evidence)).toMatchObject({ complete: true,
      status: 'available', sources: [{ base_video_url: original, video_url: selected ?? original }] })
    expect(evidence).toHaveBeenCalledExactlyOnceWith([{ scriptId: args.script_id, storyboardId: args.storyboard_id,
      episodeId: 12, taskId: 77, subtaskId: 88, firstResultId: 99,
      originalUrlSha256: createHash('sha256').update(original).digest('hex') }])
  })

  it.each([{ entry: null }, { entry: [] }, { entry: 'not a result' }])('rejects malformed result rows: $entry', async ({ entry }) => {
    const { client } = fixture(path => path.endsWith('/task/77') ? task(77, { episodeId: 12 })
      : path.includes('/sub/list?') ? { total: 1, rows: [child(88, { resultList: [entry] })] } : undefined)
    const evidence = vi.fn()
    expect(await readVideoSources(client, args, defaults, undefined, evidence)).toMatchObject({ complete: false,
      status: 'unknown', sources: [], issues: includesIssues(['UNREADABLE_CHILD']) })
    expect(evidence).toHaveBeenCalledExactlyOnceWith([])
  })

  it.each([
    { reason: 'an inconclusive original URL', result: { ...base, tosVideoUrl: undefined, lastTosVideoUrl: latest } },
    { reason: 'multiple competing result records', result: base, another: { ...base, firstResultId: 100 } },
    { reason: 'a mismatched child and result identity', result: base, childFields: { firstResultId: 100 } },
    { reason: 'an invalid result identity', result: { ...base, firstResultId: null }, childFields: { firstResultId: 99 } },
    { reason: 'an explicitly failed generation result', result: { ...base, resultStatus: 'failed' } },
    { reason: 'a failed original mirror', result: { ...base, lastTaskType: 1, lastTosVideoUrl: original, lastResultStatus: 'failed' } },
    { reason: 'a mismatched original mirror identity', result: { ...base, lastTaskType: 1, lastResultId: 100 } },
    { reason: 'a result status with no mirror URL', result: { ...base, lastTaskType: 1, lastResultStatus: 'succeeded' } },
    { reason: 'a result status with no mirror type', result: { ...base, lastResultStatus: 'succeeded' } },
    { reason: 'a URL with no mirror type', result: { ...base, lastTosVideoUrl: original } },
    { reason: 'an identity with no mirror type', result: { ...base, lastResultId: 99 } },
    { reason: 'an unexpected mirror type', result: { ...base, lastTaskType: 2 } },
    { reason: 'conflicting original URL fields', result: { ...base, originalVideoUrl: latest } },
    { reason: 'a derivative that recycles the original ID', result: { ...processed, lastResultId: 99 } },
    { reason: 'a derivative that names an invalid result', result: { ...processed, lastResultId: 'wrong' } },
    { reason: 'an original URL with credentials', result: { ...processed, tosVideoUrl: 'https://name:secret@media.example/source' } },
    { reason: 'an original URL with only a password', result: { ...processed, tosVideoUrl: 'https://:secret@media.example/source' } },
    { reason: 'an original URL with a fragment', result: { ...processed, tosVideoUrl: `${original}#fragment` } },
    { reason: 'an original URL with a backslash', result: { ...processed, tosVideoUrl: 'https://media.example\\source' } },
    { reason: 'an invalid but nonempty original URL', result: { ...processed, tosVideoUrl: 'https://%' } },
    { reason: 'a result with no identity', result: { ...base, firstResultId: undefined } },
  ])('keeps the video discoverable while refusing proof for $reason', async ({ result, another, childFields }) => {
    const { client } = fixture(path => path.endsWith('/task/77') ? task(77, { episodeId: 12 })
      : path.includes('/sub/list?') ? { total: 1, rows: [child(88, { ...childFields,
        resultList: another === undefined ? [result] : [result, another] })] } : undefined)
    const evidence = vi.fn()
    expect(await readVideoSources(client, args, defaults, undefined, evidence)).toMatchObject({ complete: true, status: 'available' })
    expect(evidence).toHaveBeenCalledExactlyOnceWith([])
  })

  it('refuses proof for a task history that names the same card in two different episodes', async () => {
    const { client } = fixture((path, body) => {
      if (path.includes('/byStoryboard/')) return [task(77, { episodeId: 12 }), task(78, { episodeId: 13 })]
      if (path.endsWith('/task/77')) return task(77, { episodeId: 12 })
      if (path.endsWith('/task/78')) return task(78, { episodeId: 13 })
      if (path.includes('/sub/list?')) return { total: 1, rows: [child(88, { aigcVideoTaskId: body?.aigcVideoTaskId,
        resultList: [base] })] }
      return undefined
    })
    const evidence = vi.fn()
    expect(await readVideoSources(client, args, defaults, undefined, evidence)).toMatchObject({ complete: true,
      status: 'available', coverage: { results_found: 2 } })
    expect(evidence).toHaveBeenCalledExactlyOnceWith([])
  })
})

/** Keep Vitest asymmetric values unknown-typed inside partial result assertions. */
function includesIssues(values: string[]): unknown {
  return expect.arrayContaining(values)
}

/** Match advisory wording without weakening the surrounding typed fixture. */
function includesText(value: string): unknown {
  return expect.stringContaining(value)
}

describe('card-bound existing source discovery', () => {
  it('finds a legacy task in the unfiltered project fallback when the generation filter would omit it', async () => {
    const legacy = task(749810, { taskType: undefined })
    const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? { total: 1, rows: [] }
      : path.includes('/task/list?') ? { total: path.includes('taskType=') ? 0 : 1,
        rows: path.includes('taskType=') ? [] : [legacy] }
        : path.endsWith('/task/749810') ? legacy
          : path.includes('/sub/list?') ? { total: 1, rows: [child(1305331, { aigcVideoTaskId: 749810 })] }
            : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true,
      sources: [{ task_id: 749810, subtask_id: 1305331 }], coverage: { history: 'project', tasks_checked: 1 } })
    expect(calls.find(call => call.path.includes('/task/list?'))?.path)
      .toBe('/admin/aigc/video/task/list?scriptId=5542&pageNum=1&pageSize=100&orderByColumn=createTime&orderBy=desc')
    expect(calls.every(call => call.method === 'GET' || call.path.includes('/task/sub/list?'))).toBe(true)
  })

  it('returns a verified old-model source without any generation or write', async () => {
    const { client, calls } = fixture()
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ ...args, status: 'available', complete: true,
      sources: [{ task_id: 77, subtask_id: 88, first_result_id: 99, model_id: 'old-model', resolution: '720p',
        video_url: 'https://media.example/old.mp4' }] })
    expect(calls.every(call => call.method === 'GET'
      || (call.method === 'POST' && call.path.startsWith('/admin/aigc/video/task/sub/list?')))).toBe(true)
    expect(calls.at(-1)?.body).toEqual({ aigcVideoTaskId: 77 })
  })
  it('finds the original card on a later task page and reports complete coverage', async () => {
    const { client, calls } = fixture((path) => {
      if (path.includes('/byStoryboard/')) return { total: 2, rows: [] }
      if (path.includes('/task/list?')) return { total: 2, rows: path.includes('pageNum=1')
        ? [task(76, { storyboardId: 2165140 })] : [task()] }
      return undefined
    })
    const result = await readVideoSources(client, args, { ...defaults, pageSize: 1 })
    expect(result).toMatchObject({ status: 'available', complete: true, coverage: { history: 'project', tasks_checked: 1 } })
    expect(calls.filter(call => call.path.includes('/task/list?')).map(call => call.path)).toEqual([
      expect.stringContaining('pageNum=1&pageSize=1'), expect.stringContaining('pageNum=2&pageSize=1') ])
    expect(calls.some(call => call.path.endsWith('/task/76'))).toBe(false)
  })
  it('continues when the provider returns fewer rows than requested but has additional pages', async () => {
    const { client } = fixture((path) => {
      if (path.includes('/byStoryboard/')) return { total: 2, rows: [] }
      if (path.includes('/task/list?')) return { total: 2, rows: path.includes('pageNum=1')
        ? [task(76, { storyboardId: 2165140 })] : [task()] }
      return undefined
    })
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true })
  })
  it.each([
    { total: 0, rows: [] },
    { total: 1, rows: [task(76, { storyboardId: 2165140 })] },
  ])('retains a linked task absent from the complete project inventory with $total rows', async (inventory) => {
    const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task()] }
      : path.includes('/task/list?') ? inventory : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: false,
      sources: [{ task_id: 77, subtask_id: 88, video_url: 'https://media.example/old.mp4' }],
      issues: ['HISTORY_TASK_MISMATCH'], coverage: { history: 'project', tasks_checked: 1, results_found: 1 } })
    expect(calls.some(call => call.path.endsWith('/task/77'))).toBe(true)
    expect(calls.some(call => call.path.endsWith('/task/76'))).toBe(false)
  })
  it('hydrates matching linked and project tasks only once', async () => {
    const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task()] }
      : path.includes('/task/list?') ? { total: 1, rows: [task()] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true,
      sources: [{ task_id: 77 }], issues: [], coverage: { tasks_found: 1, tasks_checked: 1 } })
    expect(calls.filter(call => call.path.endsWith('/task/77'))).toHaveLength(1)
  })
  it.each([
    { listing: 'project', linked: [], tail: task(), found: true },
    { listing: 'linked', linked: [task()], tail: task(77, { storyboardId: null }), found: true },
    { listing: 'neither', linked: [], tail: task(77, { storyboardId: null }), found: false },
    { listing: 'project with conflicting child', linked: [], tail: task(), found: false, conflict: true },
  ])('counts candidates and prioritizes explicit card links within the limit: $listing', async ({ linked, tail, found, conflict }) => {
    const unowned = Array.from({ length: 50 }, (_, index) => task(100 + index, { storyboardId: null }))
    const rows = [...unowned, tail, task(150, { storyboardId: null })]
    const resultRow = child(88, { storyboardId: conflict ? args.storyboard_id + 1 : args.storyboard_id,
      resultList: [{ firstResultId: 99, taskType: 1, resultStatus: 'succeeded', tosVideoUrl: 'https://media.example/old.mp4' }] })
    const { client, calls } = fixture((path, body) => {
      if (path.includes('/byStoryboard/')) return { total: 2, rows: linked }
      if (path.includes('/task/list?')) return { total: rows.length, rows }
      if (path.endsWith('/task/77')) return task(77, { episodeId: 12 })
      if (path.includes('/sub/list?')) {
        const parent = body?.aigcVideoTaskId
        return { total: 1, rows: [parent === 77 ? resultRow
          : child(1000 + Number(parent), { aigcVideoTaskId: parent, storyboardId: null })] }
      }
      return rows.find(row => path.endsWith(`/task/${String(row.id)}`))
    })
    const evidence = vi.fn()
    const result = await readVideoSources(client, args, defaults, undefined, evidence)
    expect(result).toMatchObject({ status: found ? 'available' : 'unknown', complete: false,
      coverage: { history: 'project', tasks_found: 52, tasks_checked: 50, results_found: found ? 1 : 0 },
      sources: found ? [{ task_id: 77, subtask_id: 88 }] : [],
      issues: includesIssues(['CHILD_CARD_UNKNOWN', 'TASK_CARD_UNKNOWN', 'TASK_LIMIT']) })
    if (conflict) expect(result.issues).toContain('CHILD_CARD_MISMATCH')
    expect(evidence).toHaveBeenCalledExactlyOnceWith([])
    const details = calls.filter(call => /\/task\/\d+$/.test(call.path))
    expect(details).toHaveLength(50)
    expect(details.filter(call => call.path.endsWith('/task/77'))).toHaveLength(found || conflict ? 1 : 0)
    expect(calls.filter(call => call.path.includes('/sub/list?'))).toHaveLength(50)
  })
  it('retains a nonconflicting linked card identity when the project task omits it', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task()] }
      : path.includes('/task/list?') ? { total: 1, rows: [task(77, { storyboardId: undefined })] }
        : path.endsWith('/task/77') ? task(77, { storyboardId: undefined })
          : path.includes('/sub/list?') ? { total: 1, rows: [child(88, { storyboardId: undefined })] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true,
      sources: [{ task_id: 77, subtask_id: 88 }], issues: [] })
  })
  it.each([task(), { id: 77 }])('reconciles same-task owner conflicts through independent detail and child reads: %j', async (linkedTask) => {
    const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [linkedTask] }
      : path.includes('/task/list?') ? { total: 1, rows: [task(77, { storyboardId: 2165140 })] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: false,
      sources: [{ task_id: 77, subtask_id: 88 }], issues: ['HISTORY_TASK_MISMATCH'] })
    expect(calls.filter(call => call.path.endsWith('/task/77'))).toHaveLength(1)
  })
  it('keeps same-task owner conflicts unknown when the independent detail belongs to another card', async () => {
    const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task()] }
      : path.includes('/task/list?') ? { total: 1, rows: [task(77, { storyboardId: 2165140 })] }
        : path.endsWith('/task/77') ? task(77, { storyboardId: 2165140 }) : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
      sources: [], issues: ['HISTORY_TASK_MISMATCH'] })
    expect(calls.filter(call => call.path.endsWith('/task/77'))).toHaveLength(1)
    expect(calls.some(call => call.path.includes('/sub/list?'))).toBe(false)
  })
  it.each([
    child(88, { storyboardId: 2165140 }), child(88, { aigcVideoTaskId: 123 }), child(88, { scriptId: 9 }),
  ])('rejects mismatched children after reconciling same-task owner conflicts: %j', async (result) => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task()] }
      : path.includes('/task/list?') ? { total: 1, rows: [task(77, { storyboardId: 2165140 })] }
        : path.includes('/sub/list?') ? { total: 1, rows: [result] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
      sources: [], issues: includesIssues(['HISTORY_TASK_MISMATCH']) })
  })
  it('recovers complete coverage from a verified project inventory after unreadable linked history', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? null
      : path.includes('/task/list?') ? { total: 1, rows: [task()] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true,
      sources: [{ task_id: 77 }], issues: [], coverage: { history: 'project', tasks_checked: 1 } })
  })
  it('keeps original running task identity and never asks for a new generation', async () => {
    const { client } = fixture(path => path.endsWith('/task/77') ? task(77, { taskStatus: 'running' })
      : path.includes('/sub/list?') ? { total: 0, rows: [] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'pending', complete: true,
      sources: [], tasks: [{ task_id: 77, status: 'running' }], next: includesText('继续查询原 task_id') })
  })
  it('keeps waiting for an independently running child even when the parent reports success', async () => {
    const { client } = fixture(path => path.includes('/sub/list?')
      ? { total: 1, rows: [child(88, { taskStatus: 'running', resultList: [] })] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'pending', complete: true, sources: [] })
  })
  it('marks a linked history that names another card unknown', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? [task(77, { storyboardId: 2165140 })] : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
      issues: ['LINKED_CARD_MISMATCH'], sources: [] })
  })
  it('stops a repeated child page without exhausting every configured page', async () => {
    const { client, calls } = fixture(path => path.includes('/sub/list?') ? { total: 2, rows: [child()] } : undefined)
    expect(await readVideoSources(client, args, { ...defaults, pageSize: 1 })).toMatchObject({ status: 'available', complete: false,
      issues: includesIssues(['CHILD_IDENTITY_MISMATCH', 'CHILD_SCAN_INCOMPLETE']) })
    expect(calls.filter(call => call.path.includes('/sub/list?'))).toHaveLength(2)
  })
  it('reports unknown after an unreadable lookup instead of declaring absence', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') || path.includes('/task/list?') ? null : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false, sources: [] })
  })
  it('does not treat a bare project task page as the complete project history', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [] }
      : path.includes('/task/list?') ? [task(76, { storyboardId: 2165140 })] : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
      sources: [], issues: includesIssues(['TASK_SCAN_INCOMPLETE']) })
  })
  it('does not treat a bare child page as the complete task result history', async () => {
    const { client } = fixture(path => path.includes('/sub/list?') ? [child()] : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
      sources: [], issues: includesIssues(['CHILD_SCAN_INCOMPLETE']) })
  })
  it('only reports none_found after an explicit complete empty original-card history', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? [] : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'none_found', complete: true,
      next: includesText('不是新生成授权') })
  })
  it.each([
    ['card', { id: 2165139, scriptId: 9 }],
    ['task', task(77, { scriptId: 9 })],
    ['task', task(77, { storyboardId: 2165140 })],
    ['child', child(88, { aigcVideoTaskId: 123 })],
    ['child', child(88, { scriptId: 9 })],
    ['child', child(88, { storyboardId: 2165140 })],
    ['child', child(88, { resultList: [{ tosVideoUrl: 'https://user:secret@media.example/old.mp4' }] })],
  ])('does not return media with mismatched %s evidence', async (kind, value) => {
    const { client } = fixture(path => kind === 'card' && path === '/aigc/storyboard/2165139' ? value
      : kind === 'task' && path.endsWith('/task/77') ? value
        : kind === 'child' && path.includes('/sub/list?') ? { total: 1, rows: [value] } : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false, sources: [] })
  })
  it('keeps verified sources while marking a bounded result list incomplete', async () => {
    const { client } = fixture(path => path.includes('/sub/list?') ? { total: 2, rows: [child(), child(89)] } : undefined)
    expect(await readVideoSources(client, args, { ...defaults, resultLimit: 1 })).toMatchObject({ status: 'available', complete: false,
      sources: [{ subtask_id: 88 }], issues: ['RESULT_LIMIT'], coverage: { results_found: 2 } })
  })
  it('keeps verified sources if a later task read fails', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? [task(), task(78)]
      : path.endsWith('/task/78') ? new JubianError('NETWORK_ERROR') : undefined)
    expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: false,
      sources: [{ task_id: 77 }], issues: ['NETWORK_ERROR'] })
  })
  it('marks a repeated paginated task inventory unknown without looping indefinitely', async () => {
    const { client } = fixture(path => path.includes('/byStoryboard/') ? null
      : path.includes('/task/list?') ? { total: 2, rows: [task()] } : undefined)
    expect(await readVideoSources(client, args, { ...defaults, pageSize: 1 })).toMatchObject({ status: 'available', complete: false,
      issues: includesIssues(['TASK_IDENTITY_MISMATCH', 'TASK_SCAN_INCOMPLETE']) })
  })
  it('propagates cancellation before issuing a read', async () => {
    const { client, calls } = fixture()
    const controller = new AbortController(); controller.abort()
    await expect(readVideoSources(client, args, defaults, controller.signal)).rejects.toThrow()
    expect(calls).toEqual([])
  })
  it.each(['https://media.example/' + 'a'.repeat(10000) + '.mp4', 'https://media.example/old.mp4'])(
    'omits complete source rows when a URL or model makes the complete JSON too long', async (url) => {
      const { client } = fixture(path => path.includes('/sub/list?') ? { total: 1, rows: [child(88, {
        modelId: '模型'.repeat(5000), resultList: [{ tosVideoUrl: url }],
      })] } : undefined)
      const result = await readVideoSources(client, args, { ...defaults, maxResultChars: 2048 })
      expect(JSON.stringify(result).length).toBeLessThanOrEqual(2048)
      expect(result).toMatchObject({ status: 'unknown', complete: false, sources: [], issues: ['OUTPUT_LIMIT'],
        coverage: { results_found: 1, tasks_found: 1, tasks_checked: 1 } })
    })
  it('retains complete source rows at the exact complete-result limit and omits them one character below', async () => {
    const { client } = fixture(path => path.includes('/sub/list?') ? { total: 1, rows: [child(88, {
      modelId: '中'.repeat(2400),
    })] } : undefined)
    const full = await readVideoSources(client, args, { ...defaults, maxResultChars: 1000000 })
    const length = JSON.stringify(full).length
    expect(length).toBeGreaterThanOrEqual(2048)
    expect(Buffer.byteLength(JSON.stringify(full), 'utf8')).toBeGreaterThan(length)
    const exact = await readVideoSources(client, args, { ...defaults, maxResultChars: length })
    expect(exact).toMatchObject({ status: 'available', complete: true, sources: [{ model_id: '中'.repeat(2400) }] })
    expect(JSON.stringify(exact).length).toBe(length)
    const under = await readVideoSources(client, args, { ...defaults, maxResultChars: length - 1 })
    expect(under).toMatchObject({ status: 'unknown', complete: false, sources: [], issues: ['OUTPUT_LIMIT'] })
    expect(JSON.stringify(under).length).toBeLessThanOrEqual(length - 1)
  })
  it('omits task rows when their status text exceeds the full result budget', async () => {
    const { client } = fixture(path => path.endsWith('/task/77') ? task(77, { taskStatus: '待处理'.repeat(3000) })
      : path.includes('/sub/list?') ? { total: 0, rows: [] } : undefined)
    const result = await readVideoSources(client, args, { ...defaults, maxResultChars: 2048 })
    expect(result).toMatchObject({ status: 'unknown', complete: false, tasks: [], sources: [], issues: ['OUTPUT_LIMIT'],
      coverage: { tasks_found: 1, tasks_checked: 1 } })
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(2048)
  })
  it.each([true, false])('uses the same read-only reader through the public method dispatcher, configured=%s', async (configured) => {
    const { client } = fixture()
    const ledger = new JubianLedger({ root: '/unused-video-sources-fixture' })
    expect(await videoMethod(client, ledger, { method: 'sources', ...args }, configured ? { videoSources: defaults } : {}))
      .toMatchObject({ sources: { status: 'available', sources: [{ task_id: 77 }] } })
  })
})

describe('task page coverage', () => {
  it('keeps legacy and mixed task types in an unfiltered provider list', async () => {
    const rows = [task(70, { taskType: undefined }), task(71), task(72, { taskType: 10 }), task(73, { taskType: 20 })]
    const { client, calls } = fixture(path => path.includes('/task/list?') ? { total: 4, rows } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542 }))
      .toMatchObject({ tasks: { rows: rows.map(row => ({ task_id: row.id })), total: 4,
        scope: { script_id: 5542, task_type: null }, project_complete: true } })
    expect(calls[0]?.path).not.toContain('taskType=')
  })
  it.each([
    { reason: 'duplicate task IDs', rows: [task(70), task(70)] },
    { reason: 'a different project', rows: [task(70), task(71, { scriptId: 99 })] },
    { reason: 'an unknown project', rows: [task(70, { scriptId: undefined })] },
    { reason: 'a mismatched filter', rows: [task(70)], task_type: 20 },
    { reason: 'an unknown filtered type', rows: [task(70, { taskType: undefined })], task_type: 1 },
    { reason: 'more rows than requested', rows: [task(70), task(71)], page_size: 1 },
  ])('preserves rows but denies coverage for $reason', async ({ rows, reason: _reason, ...options }) => {
    const { client, calls } = fixture(() => ({ total: rows.length, rows }))
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    const result = await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, ...options })
    expect(result).toMatchObject({
      tasks: { rows: rows.map(row => ({ task_id: row.id })), total: rows.length, returned: rows.length,
        total_verified: true, complete: false, project_complete: false },
      guidance: includesText('本页任务清单可能不完整'),
    })
    expect(calls).toHaveLength(1)
  })
  it('confirms a matching filtered page without claiming full project coverage', async () => {
    const { client } = fixture(() => ({ total: 1, rows: [task(70, { taskType: 20 })] }))
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    const result = await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, task_type: 20 })
    expect(result.tasks).toMatchObject({ complete: true, project_complete: false })
    expect(result.guidance).not.toContain('本页任务清单可能不完整')
  })
  it.each([1, 10, 20, 777])('sends the explicit provider task type %s without claiming project coverage', async (task_type) => {
    const { client, calls } = fixture(path => path.includes('/task/list?') ? { total: 0, rows: [] } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, task_type }))
      .toMatchObject({ tasks: { complete: true, scope: { script_id: 5542, task_type }, project_complete: false } })
    expect(calls[0]?.path).toBe(`/admin/aigc/video/task/list?scriptId=5542&taskType=${task_type}&pageNum=1&pageSize=20`)
  })
  it('keeps a directly readable legacy task in the default list and marks an empty explicit filter as partial project coverage', async () => {
    const legacy = task(749810, { taskType: undefined })
    const { client, calls } = fixture(path => path.endsWith('/task/749810') ? legacy
      : path.includes('/task/list?') ? { total: path.includes('taskType=1') ? 0 : 1,
        rows: path.includes('taskType=1') ? [] : [legacy] } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    const direct = await videoMethod(client, ledger, { method: 'task', task_id: 749810 })
    const all = await videoMethod(client, ledger, { method: 'tasks', script_id: 5542 })
    expect(all).toMatchObject({ tasks: { rows: [direct.task], total: 1, complete: true, total_verified: true,
      scope: { script_id: 5542, task_type: null }, project_complete: true } })
    const filtered = await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, task_type: 1 })
    expect(filtered).toMatchObject({ tasks: { rows: [], total: 0, complete: true, total_verified: true,
      scope: { script_id: 5542, task_type: 1 }, project_complete: false } })
    expect(filtered.guidance).toContain('该类型为空不能说明项目没有任务')
    expect(calls.map(call => call.path)).toEqual(['/admin/aigc/video/task/749810',
      '/admin/aigc/video/task/list?scriptId=5542&pageNum=1&pageSize=20',
      '/admin/aigc/video/task/list?scriptId=5542&taskType=1&pageNum=1&pageSize=20'])
  })

  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('refuses invalid task type %s before any provider read', async (taskType) => {
    const { client, calls } = fixture()
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    await expect(videoMethod(client, ledger, { method: 'tasks', script_id: 5542, task_type: taskType }))
      .rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toEqual([])
  })

  it('sends page_size and explicitly reports a partial project page', async () => {
    const { client, calls } = fixture(path => path.includes('/task/list?') ? { total: 26, rows: [task()] } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, page_num: 1, page_size: 50 }))
      .toMatchObject({ tasks: { total: 26, returned: 1, page_num: 1, page_size: 50, complete: false,
        has_more: true, next_page: 2, total_verified: true }, guidance: includesText('仅是本页') })
    expect(calls[0]?.path).toBe('/admin/aigc/video/task/list?scriptId=5542&pageNum=1&pageSize=50')
  })
  it('keeps a next page when the provider may have clamped a later page below the requested size', async () => {
    const { client } = fixture(path => path.includes('/task/list?')
      ? { total: 26, rows: Array.from({ length: 10 }, (_, index) => task(77 + index)) } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, page_num: 2, page_size: 50 }))
      .toMatchObject({ tasks: { total: 26, returned: 10, page_num: 2, page_size: 50, complete: false,
        has_more: null, next_page: 3 } })
  })
  it('uses an explicit valid provider page size to identify a final page without claiming full coverage', async () => {
    const { client } = fixture(path => path.includes('/task/list?')
      ? { total: 26, pageSize: 10, rows: Array.from({ length: 6 }, (_, index) => task(77 + index)) } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542, page_num: 3, page_size: 50 }))
      .toMatchObject({ tasks: { complete: false, has_more: false, next_page: null } })
  })
  it('does not infer complete history when the provider omits total', async () => {
    const { client } = fixture(path => path.includes('/task/list?') ? { rows: [] } : undefined)
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    expect(await videoMethod(client, ledger, { method: 'tasks', script_id: 5542 }))
      .toMatchObject({ tasks: { complete: false, total_verified: false, has_more: null } })
  })
  it.each([{ page_num: 0 }, { page_size: 0 }, { page_num: 1.5 }, { page_size: 1001 }])('rejects invalid page selection %j', async (extra) => {
    const { client, calls } = fixture()
    const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
    await expect(videoMethod(client, ledger, { method: 'tasks', script_id: 5542, ...extra })).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
    expect(calls).toEqual([])
  })
})

it.each([0, -1, 1001, 1.5])('rejects invalid source bounds before querying: %s', (value) => {
  expect(() => resolveVideoSourceOptions({ videoSourcePageSize: value })).toThrow()
})

it.each([0, 2047, 1000001, 2048.5])('rejects invalid complete-result character bounds: %s', (value) => {
  expect(() => resolveVideoSourceOptions({ videoSourceMaxResultChars: value })).toThrow()
})


it.each([
  { label: 'missing card', path: '/aigc/storyboard/2165139', value: null, issue: 'UNREADABLE_CARD' },
  { label: 'array card', path: '/aigc/storyboard/2165139', value: [], issue: 'UNREADABLE_CARD' },
  { label: 'bad task detail', path: '/admin/aigc/video/task/77', value: null, issue: 'UNREADABLE_TASK' },
  { label: 'missing child total', path: '/admin/aigc/video/task/sub/list?', value: { rows: [child()] }, issue: 'UNSTABLE_CHILD_TOTAL' },
  { label: 'invalid task id', path: '/aigc/storyboard/byStoryboard/', value: [{ id: -1 }], issue: 'TASK_IDENTITY_MISMATCH' },
  { label: 'duplicate task', path: '/aigc/storyboard/byStoryboard/', value: [task(), task()], issue: 'TASK_IDENTITY_MISMATCH' },
  { label: 'task project mismatch', path: '/aigc/storyboard/byStoryboard/', value: [task(77, { scriptId: 9 })], issue: 'TASK_IDENTITY_MISMATCH' },
  { label: 'missing parent status', path: '/admin/aigc/video/task/77', value: task(77, { taskStatus: null }), issue: 'TASK_STATUS_UNKNOWN' },
  { label: 'missing child status', path: '/admin/aigc/video/task/sub/list?', value: { total: 1, rows: [child(88, { taskStatus: null })] }, issue: 'CHILD_STATUS_UNKNOWN' },
  { label: 'empty successful media', path: '/admin/aigc/video/task/sub/list?', value: { total: 1, rows: [child(88, { resultList: [] })] }, issue: 'SUCCESS_WITHOUT_MEDIA' },
  { label: 'invalid media address', path: '/admin/aigc/video/task/sub/list?', value: { total: 1, rows: [child(88, { resultList: [{ tosVideoUrl: 'not a url' }] })] }, issue: 'UNREADABLE_MEDIA_URL' },
  { label: 'insecure media address', path: '/admin/aigc/video/task/sub/list?', value: { total: 1, rows: [child(88, { resultList: [{ tosVideoUrl: 'http://media.example/a.mp4' }] })] }, issue: 'UNREADABLE_MEDIA_URL' },
])('retains an explicit diagnostic for $label', async ({ label, path, value, issue }) => {
  const { client } = fixture(current => label === 'missing parent status' && current.includes('/byStoryboard/')
    ? [task(77, { taskStatus: null })] : current.startsWith(path) ? value : undefined)
  const result = await readVideoSources(client, args, defaults)
  expect(result.complete).toBe(false)
  expect(result.issues).toContain(issue)
})

it('validates project and card identities before any network request', async () => {
  const { client, calls } = fixture()
  await expect(readVideoSources(client, { ...args, script_id: 0 }, defaults)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  await expect(readVideoSources(client, { ...args, storyboard_id: 0 }, defaults)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
  expect(calls).toEqual([])
})

it('accepts numeric-string identities and the alternate original-card id field', async () => {
  const { client } = fixture(path => path === '/aigc/storyboard/2165139' ? { storyboardId: '2165139', scriptId: '5542' }
    : path.includes('/byStoryboard/') ? [task(77, { id: '77', scriptId: '5542' })] : undefined)
  expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'available', complete: true })
})

it('stops task hydration at its explicit limit while retaining verified sources', async () => {
  const { client, calls } = fixture(path => path.includes('/byStoryboard/') ? [task(), task(78)] : undefined)
  expect(await readVideoSources(client, args, { ...defaults, taskLimit: 1 })).toMatchObject({
    status: 'available', complete: false, issues: ['TASK_LIMIT'], coverage: { tasks_checked: 1 },
  })
  expect(calls.some(call => call.path.endsWith('/task/78'))).toBe(false)
})

it('propagates cancellation without converting it to incomplete evidence', async () => {
  const { client, calls } = fixture()
  const controller = new AbortController()
  controller.abort(new Error('cancel source read'))
  await expect(readVideoSources(client, args, defaults, controller.signal)).rejects.toThrow('cancel source read')
  expect(calls).toEqual([])
})


it.each([
  { label: 'original card unavailable', select: (path: string) => path === '/aigc/storyboard/2165139', data: null, error: new Error('offline'), issue: 'READ_FAILED' },
  { label: 'task history unavailable', select: (path: string) => path.includes('/byStoryboard/') || path.includes('/task/list?'), data: null, error: new JubianError('NETWORK_ERROR'), issue: 'TASK_SCAN_INCOMPLETE' },
  { label: 'task details unavailable', select: (path: string) => path.endsWith('/task/77'), data: null, error: new Error('offline'), issue: 'READ_FAILED' },
  { label: 'child history unavailable', select: (path: string) => path.includes('/sub/list?'), data: null, error: new Error('offline'), issue: 'CHILD_SCAN_INCOMPLETE' },
])('preserves incomplete coverage when $label', async ({ select, error, issue }) => {
  const { client } = fixture()
  const request = client.request.bind(client)
  const spy = vi.spyOn(client, 'request').mockImplementation(async (input) => {
    if (select(input.path)) throw error
    return request(input)
  })
  try {
    const result = await readVideoSources(client, args, defaults)
    expect(result.complete).toBe(false)
    expect(result.issues).toContain(issue)
  } finally { spy.mockRestore() }
})

it.each([
  { label: 'single-envelope history', select: (path: string) => path.includes('/byStoryboard/'), data: task(), layout: 'array-single' as const, issue: null },
  { label: 'invalid child list', select: (path: string) => path.includes('/sub/list?'), data: {}, layout: 'object-data' as const, issue: 'UNREADABLE_HISTORY' },
  { label: 'list alias', select: (path: string) => path.includes('/sub/list?'), data: { total: 1, list: [child()] }, layout: 'object-data' as const, issue: null },
  { label: 'missing child media', select: (path: string) => path.includes('/sub/list?'), data: { total: 1, rows: [child(88, { resultList: [] })] }, layout: 'object-data' as const, issue: 'SUCCESS_WITHOUT_MEDIA' },
])('reads $label without inventing missing evidence', async ({ select, data, layout, issue }) => {
  const { client } = fixture()
  const request = client.request.bind(client)
  const spy = vi.spyOn(client, 'request').mockImplementation(async input => select(input.path)
    ? { data, envelope_layout: layout, transport: { http_status: 200, application_code: 200 }, response_sha256: null }
    : request(input))
  try {
    const result = await readVideoSources(client, args, defaults)
    if (issue === null) expect(result).toMatchObject({ status: 'available', complete: true })
    else expect(result.issues).toContain(issue)
  } finally { spy.mockRestore() }
})

it.each([
  { label: 'parent and child lack card ownership', parent: task(77, { storyboardId: null }), linked: task(77, { storyboardId: null }), result: child(88, { storyboardId: null }), issue: 'CHILD_CARD_UNKNOWN' },
  { label: 'child is missing its status', parent: task(), linked: task(), result: child(88, { taskStatus: null }), issue: 'CHILD_STATUS_UNKNOWN' },
  { label: 'child schema is invalid', parent: task(), linked: task(), result: child(88, { resultList: [null] }), issue: 'UNREADABLE_CHILD' },
])('does not reuse media when $label', async ({ parent, linked, result, issue }) => {
  const { client } = fixture(path => path.includes('/byStoryboard/') ? [linked]
    : path.endsWith('/task/77') ? parent : path.includes('/sub/list?') ? { total: 1, rows: [result] } : undefined)
  const evidence = await readVideoSources(client, args, defaults)
  expect(evidence.sources).toEqual([])
  expect(evidence.issues).toContain(issue)
})

it('rejects a changing child total after retaining the first verified result', async () => {
  const { client } = fixture(path => path.includes('/sub/list?')
    ? { total: path.includes('pageNum=1') ? 2 : 3, rows: [child()] } : undefined)
  const result = await readVideoSources(client, args, defaults)
  expect(result).toMatchObject({ status: 'available', complete: false, issues: includesIssues(['UNSTABLE_CHILD_TOTAL']) })
})

it('rejects an empty project page before its declared total is reached', async () => {
  const { client } = fixture(path => path.includes('/byStoryboard/') ? { total: 1, rows: [] }
    : path.includes('/task/list?') ? { total: 1, rows: [] } : undefined)
  const result = await readVideoSources(client, args, defaults)
  expect(result.issues).toContain('INCOMPLETE_TASK_PAGE')
})

it('passes a live cancellation signal through every source request', async () => {
  const { client } = fixture(path => path.includes('/task/list?') ? { total: 1, rows: [task()] } : undefined)
  const controller = new AbortController()
  const request = vi.spyOn(client, 'request')
  expect(await readVideoSources(client, args, defaults, controller.signal)).toMatchObject({ complete: true })
  expect(request.mock.calls.every(([input]) => input.signal === controller.signal)).toBe(true)
  const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
  expect(await videoMethod(client, ledger, { method: 'sources', ...args }, { videoSources: defaults, signal: controller.signal }))
    .toMatchObject({ sources: { complete: true } })
  expect(await videoMethod(client, ledger, { method: 'sources', ...args }))
    .toMatchObject({ sources: { complete: true } })
  expect(await videoMethod(client, ledger, { method: 'tasks', script_id: args.script_id }, { signal: controller.signal }))
    .toHaveProperty('tasks')
})

it('propagates provider cancellation before the caller aborts', async () => {
  const { client } = fixture()
  const error = new Error('provider cancelled')
  error.name = 'AbortError'
  vi.spyOn(client, 'request').mockRejectedValueOnce(error)
  await expect(readVideoSources(client, args, defaults)).rejects.toBe(error)
})

it('keeps an invalid linked identity unresolved even when the project list is empty', async () => {
  const { client } = fixture(path => path.includes('/byStoryboard/') ? { total: 2, rows: [task(-1)] }
    : path.includes('/task/list?') ? { total: 0, rows: [] } : undefined)
  expect(await readVideoSources(client, args, defaults)).toMatchObject({ status: 'unknown', complete: false,
    issues: ['TASK_IDENTITY_MISMATCH'], sources: [], coverage: { history: 'project', tasks_checked: 0 } })
})

it.each([
  { label: 'incomplete project scan', linked: { total: 2, rows: [task()] }, project: { total: 2, rows: [] } },
  { label: 'repeated linked ownership', linked: { total: 3, rows: [task(), task()] }, project: { total: 1, rows: [task()] } },
])('retains incomplete evidence for $label', async ({ linked, project }) => {
  const { client } = fixture(path => path.includes('/byStoryboard/') ? linked
    : path.includes('/task/list?') ? project : undefined)
  const result = await readVideoSources(client, args, defaults)
  expect(result.coverage.history).toBe('project')
  expect(result.coverage.tasks_checked).toBeLessThanOrEqual(1)
})

it('retains a failed linked-history read after a complete project fallback', async () => {
  const { client } = fixture(path => path.includes('/task/list?') ? { total: 1, rows: [task()] } : undefined)
  const request = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementation(async (input) => {
    if (input.path.includes('/byStoryboard/')) throw new JubianError('NETWORK_ERROR')
    return request(input)
  })
  expect(await readVideoSources(client, args, defaults)).toMatchObject({ complete: false, issues: ['NETWORK_ERROR'] })
})

it('requires a total on singleton child history envelopes', async () => {
  const { client } = fixture()
  const request = client.request.bind(client)
  vi.spyOn(client, 'request').mockImplementation(async input => input.path.includes('/sub/list?')
    ? { data: child(), envelope_layout: 'array-single', transport: { http_status: 200, application_code: 200 }, response_sha256: null }
    : request(input))
  expect((await readVideoSources(client, args, defaults)).issues).toContain('UNSTABLE_CHILD_TOTAL')
})

it.each([
  { label: 'foreign parent detail', parent: task(77, { storyboardId: 12 }), result: child(), issue: 'LINKED_CARD_MISMATCH' },
  { label: 'foreign child without known parent ownership', parent: task(77, { storyboardId: null }), result: child(88, { storyboardId: 12 }), issue: 'TASK_CARD_UNKNOWN' },
  { label: 'alternate child identifier', parent: task(), result: child(88, { id: null, subTaskId: 88 }), issue: null },
])('checks $label independently of an unowned listing', async ({ parent, result, issue }) => {
  const { client } = fixture(path => path.includes('/byStoryboard/') ? [task(77, { storyboardId: null })]
    : path.endsWith('/task/77') ? parent : path.includes('/sub/list?') ? { total: 1, rows: [result] } : undefined)
  const evidence = await readVideoSources(client, args, defaults)
  if (issue === null) expect(evidence.sources).toHaveLength(1)
  else expect(evidence.issues).toContain(issue)
})

it.each([
  { label: 'second child', owner: args.storyboard_id, project: args.script_id, available: true },
  { label: 'foreign project', owner: args.storyboard_id, project: 77, available: false },
  { label: 'missing owner', owner: null, project: args.script_id, available: false },
])('continues a bounded card history without claiming full coverage: $label', async ({ owner, project, available }) => {
  const tasks = Array.from({ length: 51 }, (_, index) => task(100 + index, { storyboardId: null }))
  const { client, calls } = fixture((path, body) => {
    if (path.includes('/byStoryboard/')) return { total: 2, rows: [] }
    if (path.includes('/task/list?')) return { total: tasks.length, rows: tasks }
    if (path.includes('/sub/list?')) {
      const parent = body?.aigcVideoTaskId
      const rows = parent === 150 ? [child(91, { aigcVideoTaskId: parent, storyboardId: args.storyboard_id + 1 }),
        child(92, { aigcVideoTaskId: parent, scriptId: project, storyboardId: owner })]
        : [child(90, { aigcVideoTaskId: parent, storyboardId: null })]
      return { total: rows.length, rows }
    }
    return tasks.find(row => path.endsWith('/task/' + String(row.id)))
  })
  const ledger = new JubianLedger({ root: '/unused-video-page-fixture' })
  const request = { ...args, method: 'sources' } as const
  const first = await videoMethod(client, ledger, request)
  expect(first).toMatchObject({ sources: { status: 'unknown', complete: false,
    coverage: { tasks_found: 51, tasks_checked: 50 }, next: includesText('page_num=2') } })
  calls.length = 0
  const evidence = vi.fn()
  const last = await videoMethod(client, ledger, { ...request, page_num: 2 }, { recordHistoricalVideoSources: evidence })
  expect(last).toMatchObject({ sources: { complete: false, status: available ? 'available' : 'unknown',
    coverage: { history: 'project', tasks_found: 51, tasks_checked: 1 }, issues: includesIssues(['TASK_LIMIT']),
    sources: available ? [{ task_id: 150, subtask_id: 92 }] : [] } })
  expect(JSON.stringify(last)).not.toContain('page_num=3')
  expect(calls.filter(call => call.path.includes('/sub/list?')).map(call => call.body)).toEqual([{ aigcVideoTaskId: 150 }])
  expect(evidence).toHaveBeenCalledWith([])
})
