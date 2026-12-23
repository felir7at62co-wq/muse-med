import { expect, it, vi } from 'vitest'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { readEpisodeStoryboards } from '../src/project-inventory.ts'
import { videoScopeRecovery } from '../src/video-scope-recovery.ts'
import { readVideoSources, resolveVideoSourceOptions } from '../src/video-sources.ts'

function transport(reply: (url: URL) => unknown) {
  const calls: string[] = []
  const client = new JubianClient({ baseUrl: 'https://inventory.invalid', credential: async () => 'offline',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== 'https://inventory.invalid') throw new Error('Unexpected inventory provider')
      const body = typeof init?.body === 'string' ? ' ' + init.body : ''
      calls.push(String(init?.method) + ' ' + url.pathname + url.search + body)
      return Response.json({ code: 200, data: reply(url) })
    } })
  return { calls, client }
}

const selection = { script_id: 23, storyboard_id: 204 }
const limits = resolveVideoSourceOptions({ videoSourceTaskLimit: 1 })

it.each([
  { field: 'task_id', value: 0 },
  { field: 'task_id', value: 1.5 },
  { field: 'page_num', value: -1 },
  { field: 'page_num', value: 1.5 },
  { field: 'page_num', value: Number.MAX_SAFE_INTEGER + 1 },
])('does not widen invalid $field=$value into a card scan', async ({ field, value }) => {
  const { client, calls } = transport(() => [])
  const record = vi.fn()
  await expect(readVideoSources(client, { ...selection, [field]: value }, limits, undefined, record))
    .rejects.toMatchObject({ code: 'INVALID_ARGUMENT', detail: field + ' must be a positive integer' })
  expect(calls).toEqual([])
  expect(record).not.toHaveBeenCalled()
})

const card = { id: 204, scriptId: 23, episodeId: 32 }
const task = { id: 61, scriptId: 23, storyboardId: 204, taskStatus: 'failed' }
const detail = 'GET /admin/aigc/video/task/61'
const children = 'POST /admin/aigc/video/task/sub/list?pageNum=1&pageSize=100&orderByColumn=createTime&orderBy=desc {"aigcVideoTaskId":61}'

function history(parent: string, child: string) {
  const rows = [{ id: 91, scriptId: 23, storyboardId: 204, aigcVideoTaskId: task.id, taskStatus: child }]
  return transport((url) => {
    switch (url.pathname) {
      case '/aigc/storyboard/204': return card
      case '/aigc/storyboard/byStoryboard/204': return { total: 2, rows: [task, { ...task, id: 62 }] }
      case '/admin/aigc/video/task/61': return { ...task, taskStatus: parent }
      case '/admin/aigc/video/task/sub/list': return { total: 1, rows }
      default: throw new Error('Unexpected history lookup: ' + url.pathname)
    }
  })
}

it('limits a failed task finding to that task without declaring the whole card empty', async () => {
  const { client, calls } = history('failed', 'failed')
  const { queried_at, ...result } = await readVideoSources(client, { ...selection, task_id: task.id }, limits)
  expect(new Date(queried_at).toISOString()).toBe(queried_at)
  expect(result).toEqual({ ...selection, status: 'none_found', complete: true,
    sources: [], tasks: [{ task_id: task.id, status: 'failed' }], issues: [],
    coverage: { history: 'task', pages_read: 1, tasks_found: 1, tasks_checked: 1, results_found: 0 },
    next: '本次只核对指定任务，未扫描整卡历史。本次指定任务未找到成功视频；这不是新生成授权，可继续查其他已知来源或报告缺少来源。' })
  expect(calls).toEqual(['GET /aigc/storyboard/204', detail, children])
})

it.each([
  { parent: 'running', child: 'failed' },
  { parent: 'succeeded', child: 'running' },
])('retains pending work at the history limit: parent=$parent, child=$child', async ({ parent, child }) => {
  const { client, calls } = history(parent, child)
  const record = vi.fn()
  const result = await readVideoSources(client, selection, limits, undefined, record)
  expect(result).toMatchObject({ status: 'unknown', complete: false, issues: ['TASK_LIMIT'], sources: [],
    tasks: [{ task_id: task.id, status: parent }],
    coverage: { history: 'card', pages_read: 1, tasks_found: 2, tasks_checked: 1, results_found: 0 } })
  expect(result.next).toContain('本卡仍有未完成任务，只读回查原任务，不重新提交。')
  expect(result.next).toContain('保持原 script_id、storyboard_id，只读续查 page_num=2')
  expect(record).toHaveBeenCalledTimes(1)
  expect(record).toHaveBeenCalledWith([])
  expect(calls).toEqual(['GET /aigc/storyboard/204', 'GET /aigc/storyboard/byStoryboard/204', detail, children])
})

const episodeRoute = 'GET /aigc/episode/list?scriptId=23&pageNum=1&pageSize=100'
const boardsRoute = 'GET /aigc/storyboard/list?scriptId=23&pageNum=1&pageSize=100'
const unstable = { code: 'CONTRACT_CHANGED', detail: '分集分镜清单未核全或已变化；保留待核，不把缺项当成无卡。' }

function inventory(count: number, name: string) {
  const rows = Array.from({ length: count }, (_, index) => ({ ...card, id: 204 + index, storyboardName: name }))
  return transport((url) => {
    if (url.pathname === '/aigc/episode/list') return { total: 1, rows: [{ id: 32, scriptId: 23, episodeCount: 2 }] }
    const start = (Number(url.searchParams.get('pageNum')) - 1) * 100
    return { total: rows.length, rows: rows.slice(start, start + 100) }
  })
}

it.each([100, 101])('checks the per-episode bound after both stable scans of %i cards', async (count) => {
  const { client, calls } = inventory(count, '交接')
  const result = readEpisodeStoryboards(client, 23, [32])
  if (count === 100) {
    expect((await result).episodes).toEqual([{ episode_id: 32, total: count,
      storyboards: Array.from({ length: count }, (_, index) => ({ ...selection, storyboard_id: 204 + index, episode_id: 32, name: '交接' })) }])
  } else await expect(result).rejects.toMatchObject(unstable)
  const scan = [episodeRoute, boardsRoute]
  if (count === 101) scan.push(boardsRoute.replace('pageNum=1', 'pageNum=2'))
  expect(calls).toEqual([...scan, ...scan])
})

it.each([0, 1])('counts UTF-8 bytes including the episode result wrapper at 64 KiB + %i', async (extra) => {
  const summary = (name: string) => ({ script_id: 23, complete: true, paid_requests: 0,
    episodes: [{ episode_id: 32, total: 1, storyboards: [{ ...selection, episode_id: 32, name }] }] })
  const budget = 64 * 1024 + extra
  const remaining = budget - Buffer.byteLength(JSON.stringify(summary('')))
  const name = '镜'.repeat(Math.floor(remaining / 3)) + 'a'.repeat(remaining % 3)
  expect(Buffer.byteLength(JSON.stringify(summary(name)))).toBe(budget)
  const { client, calls } = inventory(1, name)
  const result = readEpisodeStoryboards(client, 23, [32])
  if (extra) await expect(result).rejects.toMatchObject(unstable)
  else expect(await result).toEqual(summary(name))
  expect(calls).toEqual([episodeRoute, boardsRoute, episodeRoute, boardsRoute])
})

it('reports an expired inventory deadline as pending verification, not a complete empty episode', async () => {
  const deadline = new AbortController()
  const { client, calls } = transport(() => {
    deadline.abort(new DOMException('Inventory expired', 'TimeoutError'))
    return { total: 1, rows: [{ id: 32, scriptId: 23, episodeCount: 2 }] }
  })
  const clock = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal)
  try {
    await expect(readEpisodeStoryboards(client, 23, [32])).rejects.toMatchObject({
      code: 'NETWORK_ERROR', detail: '分集分镜清单读取超时；仍待核对。' })
    expect(clock).toHaveBeenNthCalledWith(1, 30_000)
    expect(calls).toEqual([episodeRoute])
  } finally {
    clock.mockRestore()
  }
})

it('asks only for the fill-only operation and preserves the excluded pack without granting a new order', () => {
  const objects = [{ unit: 'episode' as const, values: [2], negative: false },
    { unit: 'pack' as const, values: [4], negative: true }]
  const result = videoScopeRecovery({ issue: 'fill_missing_required', evidence: { source: 'episode-fill',
    clauses: [{ index: 2, roles: ['object', 'action', 'restriction'], objects }], missing: [] } })
  expect(result).toMatchObject({ instruction_id: 'episode-fill', layer: 'muse_local', grants_approval: false,
    paid_provider_decision: 'not_requested', reason: 'fill_missing_required', unresolved: ['actions.operation'],
    recognized: { actions: [2], restrictions: [2], objects: [2], coordinates: objects.map(item => ({ clause: 2, ...item })) },
    clarification: 'none_from_this_result', retry: 'only_after_evidence_changes' })
  expect(result.next).toContain('保留同项目、同卡和原预览、原键、逐卡报价，改用 actions.operation=fill_missing 免费核对一次')
  expect(result.next).toContain('已有、在途或状态不明的卡只查原单')
})
