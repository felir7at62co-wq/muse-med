import { createHash } from 'node:crypto'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { describe, expect, it } from 'vitest'
import { existingUpscaleOrders, readUpscaleBudgetProposal, readUpscaleCharges } from '../src/upscale-orders.ts'

const source = { id: 42, taskType: 1, episodeId: 2, scriptId: 7 }
const sub = { id: 38, aigcVideoTaskId: 42, firstResultId: 71, parentResultId: 72 }
const order = { id: 85, taskType: 20, episodeId: 2, scriptId: 7, parentResultId: 71 }
const selected = { firstResultId: 71, parentResultId: 72 }
const list = (...rows: unknown[]) => ({ rows, total: rows.length })

function inventory(options: {
  pages?: unknown[]
  source?: object
  subs?: object
  outputs?: object
  details?: Record<number, object>
} = {}) {
  return new JubianClient({ credential: async () => 'fixture', baseUrl: 'https://provider.test', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    let data: unknown
    if (url.pathname.endsWith('/task/list')) data = (options.pages ?? [list(order)])[Number(url.searchParams.get('pageNum')) - 1]
    else if (url.pathname.endsWith('/sub/list')) {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON query')
      const body = JSON.parse(init.body) as { aigcVideoTaskId: number }
      data = body.aigcVideoTaskId === 42 ? options.subs ?? list(sub) : options.outputs ?? list()
    }
    else if (url.pathname.endsWith('/42')) data = options.source ?? source
    else data = options.details?.[Number(url.pathname.split('/').at(-1))] ?? order
    return new Response(JSON.stringify({ code: 200, data }), { status: 200 })
  } })
}

describe('native conversion-order identity and spend', () => {
  it('joins each cloud child to its own source result and uses terminal actuals and pending provider estimates separately', async () => {
    const other = { ...order, id: 86, parentResultId: 72 }
    const unrelated = { ...order, id: 87, parentResultId: 81 }
    const client = inventory({ pages: [{ total: 3, rows: [order] }, { total: 3, rows: [other, unrelated] }],
      subs: list({ ...sub, resultList: [{ hdCount: 1 }] }, { ...sub, id: 39, firstResultId: 81, parentResultId: 82 }),
      details: { 85: { ...order, taskStatus: 'succeeded', realCost: '0.225' }, 86: { ...other, taskStatus: 'processing', estimatedCost: 2, realCost: 1 },
        87: { ...unrelated, taskStatus: 'unknown' } } })
    const expected = [{ source_task_id: 42, order_id: '85', actual_cny: '0.225' }, { source_task_id: 42, order_id: '86', actual_cny: null, reserved_cny: '2' }]
    expect(await readUpscaleCharges(client, 7, [42], new AbortController().signal, selected)).toEqual(expected)
    expect(await readUpscaleCharges(client, 7, [42])).toEqual([...expected, { source_task_id: 42, order_id: '87', actual_cny: null }])
    const byParent = inventory({ pages: [list(other)], subs: list({ ...sub, resultList: [{ hdCount: 1 }] }), details: { 86: other } })
    expect(await readUpscaleCharges(byParent, 7, [42])).toMatchObject([{ order_id: '86' }])
    expect(await readUpscaleCharges(inventory({ pages: [list()], subs: list({ ...sub, parentResultId: null }) }), 7, [42],
      undefined, { firstResultId: 71, parentResultId: 71 })).toEqual([])
  })

  it.each([
    { pages: [{ rows: [] }] }, { pages: [{ total: 1, rows: [] }] }, { pages: [{ total: 0, rows: [order] }] },
    { pages: [{ total: 2, rows: [order] }, { total: 3, rows: [] }] }, { pages: [list(order, order)] },
    { pages: [list({ ...order, scriptId: 8 })] }, { pages: [list({ ...order, taskType: 1 })] },
    { pages: [list({ ...order, parentResultId: null })] },
    { source: { ...source, id: 99 } }, { source: { ...source, scriptId: 9 } }, { source: { ...source, episodeId: null } },
    { source: { ...source, taskType: 20 } }, { subs: { total: 2, rows: [sub] } }, { subs: list() },
    { subs: list({ ...sub, aigcVideoTaskId: 43 }) }, { subs: list({ ...sub, firstResultId: null }) },
    { pages: [list({ ...order, episodeId: 3 })] }, { pages: [list()], subs: list({ ...sub, resultList: [{ lastTaskType: 20 }] }) },
    { pages: [list()], subs: list({ ...sub, resultList: [{ hdCount: 2 }] }) },
    { details: { 85: { ...order, id: 86 } } }, { details: { 85: { ...order, scriptId: 8 } } },
    { details: { 85: { ...order, taskType: 1 } } }, { details: { 85: { ...order, episodeId: 3 } } },
    { details: { 85: { ...order, parentResultId: 88 } } },
  ])('refuses incomplete or inconsistent inventory %#', async (options) => {
    await expect(readUpscaleCharges(inventory(options), 7, [42])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })

  it('refuses cross-source duplicates and source drift between preview and recovery', async () => {
    await expect(readUpscaleCharges(inventory(), 7, [42, 42])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    await expect(readUpscaleCharges(inventory(), 7, [42], undefined, { ...selected, parentResultId: 99 }))
      .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })

  const done = { id: 61, aigcVideoTaskId: 85, modelId: 'MediaKit', resolution: '1080p', platformId: 'MK', taskStatus: 'succeeded',
    resultList: [{ tosVideoUrl: 'https://media.example.test/hd.mp4' }] }
  const target = { modelId: 'MediaKit', resolution: '1080p', platformId: 'MK' }
  it.each([
    ['succeeded', list(done), 'reusable'],
    ['succeeded', list({ ...done, platformId: 'OTHER' }), 'spec_mismatch'],
    ['succeeded', list({ ...done, resolution: '720p' }), 'spec_mismatch'],
    ['succeeded', list({ ...done, modelId: 'another model' }), 'spec_mismatch'],
    ['succeeded', list({ ...done, platformId: null }), 'needs_verification'],
    ['succeeded', list({ ...done, resolution: null }), 'needs_verification'],
    ['succeeded', list({ ...done, modelId: null }), 'needs_verification'],
    ['succeeded', list({ ...done, taskStatus: 'running' }), 'needs_verification'],
    ['succeeded', list({ ...done, resultList: [] }), 'needs_verification'],
    ['succeeded', list(done, { ...done, id: 62 }), 'needs_verification'],
    ['running', list(done), 'pending'], ['failed', list(), 'terminal_failed'],
    ['succeeded', list({ ...done, taskStatus: 'expired' }), 'terminal_failed'],
  ] as const)('reports %s results against the requested model, platform and standard', async (status, outputs, expected) => {
    const client = inventory({ details: { 85: { ...order, taskStatus: status } }, outputs })
    const orders = await existingUpscaleOrders(client, 7, 42, selected, target, new AbortController().signal)
    expect(orders).toMatchObject([{ reuse_state: expected, provider_status: status }])
    expect(orders[0]?.outputs).toHaveLength(outputs.rows.length)
  })

  it('only requires an explicitly requested platform and rejects a partial or unrelated output page', async () => {
    const detail = { 85: { ...order, taskStatus: 'succeeded' } }
    const client = inventory({ details: detail, outputs: list({ ...done, platformId: undefined }) })
    expect(await existingUpscaleOrders(client, 7, 42, selected, { ...target, platformId: undefined })).toMatchObject([{ reuse_state: 'reusable' }])
    for (const outputs of [{ rows: [done], total: 2 }, list({ ...done, aigcVideoTaskId: 99 })]) {
      await expect(existingUpscaleOrders(inventory({ details: detail, outputs }), 7, 42, selected, target))
        .rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
    }
  })
})

const catalogue = { id: 27, modelId: 'AI MediaKit', platformId: 'AI_MEDIA_KIT', unitPrice: 0.375, unit: '元/分钟(1系数)',
  videoStandards: [{ id: 165, resolution: '1080p', height: 4, width: 0 }] }
const originalUrl = 'https://media.example.test/original.mp4'
const readyTask = { ...source, episodeCount: 11, taskName: 'EP11-P1', taskStatus: 'succeeded' }
const readyResult = { ...sub, taskStatus: 'succeeded', duration: 16, resultList: [{ tosVideoUrl: originalUrl }] }

function budgetInventory(options: {
  tasks?: Record<number, object>
  results?: Record<number, { rows: unknown[]; total: number }>
  existing?: boolean
  unpriced?: boolean
} = {}) {
  const reads: string[] = []
  const client = new JubianClient({ credential: async () => 'fixture', baseUrl: 'https://provider.test', fetch: async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    expect(url.origin).toBe('https://provider.test')
    const method = init?.method ?? 'GET'
    const endpoint = url.pathname
    reads.push(`${method} ${endpoint}`)
    let data: unknown
    if (method === 'GET' && endpoint.endsWith('/task/list')) {
      expect(url.searchParams.get('scriptId')).toBe('7')
      expect(url.searchParams.get('taskType')).toBe('20')
      data = options.existing ? list(order) : list()
    } else if (method === 'POST' && endpoint.endsWith('/task/sub/list')) {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON query')
      const body = JSON.parse(init.body) as { aigcVideoTaskId: number }
      data = options.results?.[body.aigcVideoTaskId] ?? (body.aigcVideoTaskId === source.id ? list(readyResult) : undefined)
    } else if (method === 'GET' && endpoint.endsWith('/model/charge/getSelectList')) {
      expect(url.searchParams.get('taskType')).toBe('20')
      data = [options.unpriced ? { ...catalogue, unitPrice: undefined } : catalogue]
    } else if (method === 'GET' && endpoint.includes('/video/task/')) {
      const taskId = Number(endpoint.split('/').at(-1))
      data = options.tasks?.[taskId] ?? (taskId === source.id ? readyTask : undefined)
        ?? (options.existing && taskId === order.id ? { ...order, taskStatus: 'processing', estimatedCost: 2 } : undefined)
    }
    if (data === undefined) throw new Error(`Unexpected provider request: ${method} ${endpoint}`)
    return Response.json({ code: 200, data })
  } })
  return { client, reads }
}

describe('native HD budget evidence', () => {
  const verify = (client: JubianClient, tasks: number[] = [source.id]) =>
    readUpscaleBudgetProposal(client, source.scriptId, tasks, new AbortController().signal)

  it('quotes exactly the sorted original slots, preserving first and parent result identity', async () => {
    const otherTask = { ...readyTask, id: 43, taskName: 'EP11-P2' }
    const otherUrl = 'https://media.example.test/another-original.mp4'
    const otherResult = { ...readyResult, id: 39, aigcVideoTaskId: 43, firstResultId: 73, parentResultId: null,
      duration: 61, resultList: [{ tosVideoUrl: otherUrl }] }
    const { client } = budgetInventory({ tasks: { 43: otherTask }, results: { 43: list(otherResult) } })
    expect(await verify(client, [43, 42])).toEqual({ status: 'verified', standardId: 27, videoStandardId: 165,
      sources: [
        { task_id: 42, episode: 11, pack: 1, result_id: 71, parent_result_id: 72, duration: 16,
          media_identity: createHash('sha256').update(originalUrl).digest('hex'), quote_cny: '1.50' },
        { task_id: 43, episode: 11, pack: 2, result_id: 73, parent_result_id: 73, duration: 61,
          media_identity: createHash('sha256').update(otherUrl).digest('hex'), quote_cny: '3.00' },
      ] })
  })

  it.each([{ ids: [] }, { ids: [42, 42] }, { ids: [0] }, { ids: [1.5] }])(
    'refuses invalid task set $ids before any provider read', async ({ ids }) => {
      const { client, reads } = budgetInventory()
      await expect(verify(client, ids)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' })
      expect(reads).toEqual([])
    },
  )

  it('returns the existing pending order and its reservation before fetching a new quote', async () => {
    const { client, reads } = budgetInventory({ existing: true })
    expect(await verify(client)).toEqual({ status: 'existing_order', charges: [
      { source_task_id: 42, order_id: '85', actual_cny: null, reserved_cny: '2' },
    ] })
    expect(reads).not.toContain('GET /model/charge/getSelectList')
  })

  it.each([
    { label: 'unfinished generation', options: { tasks: { 42: { ...readyTask, taskStatus: 'running' } } } },
    { label: 'task episode and label disagree', options: { tasks: { 42: { ...readyTask, episodeCount: 12 } } } },
    { label: 'task label has no pack', options: { tasks: { 42: { ...readyTask, taskName: 'episode only' } } } },
    { label: 'selection still has two successful results', options: { results: { 42: list(readyResult,
      { ...readyResult, id: 39, firstResultId: 73, parentResultId: 73 }) } } },
    { label: 'selected result has not returned', options: { results: { 42: list({ ...readyResult, taskStatus: 'running' }) } } },
    { label: 'selected result has no video', options: { results: { 42: list({ ...readyResult, resultList: [] }) } } },
    { label: 'selected source has no duration', options: { results: { 42: list({ ...readyResult, duration: null }) } } },
    { label: 'selected source has zero duration', options: { results: { 42: list({ ...readyResult, duration: 0 }) } } },
    { label: 'catalogue has no live price', options: { unpriced: true } },
  ])('refuses a new budget proposal when $label', async ({ options }) => {
    await expect(verify(budgetInventory(options).client)).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })

  it('rejects two distinct source tasks that both claim the same episode and pack', async () => {
    const { client } = budgetInventory({ tasks: { 43: { ...readyTask, id: 43 } },
      results: { 43: list({ ...readyResult, id: 39, aigcVideoTaskId: 43, firstResultId: 73, parentResultId: 73 }) } })
    await expect(verify(client, [42, 43])).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
  })
})
