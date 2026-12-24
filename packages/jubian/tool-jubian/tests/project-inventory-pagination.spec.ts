import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { expect, it } from 'vitest'
import { productionRows } from '../src/project-inventory.ts'

const first = { id: 91, scriptId: 7, episodeId: 410, episodeCount: 2, sortOrder: 0, storyboardName: 'EP02-P1' }
const second = { ...first, id: 24, storyboardName: 'EP02-P2' }
const third = { ...first, id: 60, storyboardName: 'EP02-P3' }

function provider(pages: unknown[]) {
  const calls: string[] = []
  const client = new JubianClient({ baseUrl: 'https://storyboard.invalid', credential: async () => 'offline',
    fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.origin !== 'https://storyboard.invalid' || init?.method !== 'GET') throw new Error('Not a fixture read')
      calls.push(url.pathname + url.search)
      return Response.json({ code: 200, data: pages[Number(url.searchParams.get('pageNum')) - 1] })
    } })
  return { client, calls }
}

it('returns complete storyboard pages without changing row order or assigning positions', async () => {
  const { client, calls } = provider([
    { total: 3, pageNum: 1, pageSize: 2, hasMore: true, nextPage: 2, rows: [second, third] },
    { total: 3, pageNum: 2, pageSize: 2, hasMore: false, isLastPage: true, nextPage: null, rows: [first] },
  ])
  await expect(productionRows(client, 7, 'storyboard', 2, 2)).resolves.toEqual([second, third, first])
  expect(calls).toEqual(['/aigc/storyboard/list?scriptId=7&pageNum=1&pageSize=2',
    '/aigc/storyboard/list?scriptId=7&pageNum=2&pageSize=2'])
})

it('rejects a contradictory continuation flag on a complete first page', async () => {
  const { client } = provider([{ total: 2, rows: [first, second], hasMore: true }])
  await expect(productionRows(client, 7, 'storyboard', 100, 2)).rejects.toThrow('pagination')
})

it('rejects a short page, inconsistent total, repeated ID, page overflow or conflicting continuation', async () => {
  const start = { pageNum: 1, total: 2, rows: [second], hasMore: true }
  const end = { pageNum: 2, total: 2, rows: [first], hasMore: false }
  for (const pages of [
    [{ ...start, hasMore: false }, end], [{ ...start, nextPage: null }, end],
    [start, { ...end, hasMore: true }], [start, { ...end, has_more: true }], [start, { ...end, hasMore: 'false' }],
    [start, { ...end, isLastPage: false }], [start, { ...end, hasNextPage: true }], [start, { ...end, next_page: 3 }],
    [start, { ...end, hasNext: true }], [start, { ...end, isLast: false }], [start, { ...end, list: [third] }],
    [start, { ...end, pageNo: 1 }],
    [start, { ...end, pageNum: 1 }], [start, { ...end, pageSize: 2 }], [start, { ...end, totalPages: 3 }],
    [start, { ...end, total: 3 }], [start, { ...end, rows: [second] }], [start, { ...end, rows: [] }],
    [{ rows: [first] }, end], [{ total: 2, rows: [first, second] }],
  ]) await expect(productionRows(provider(pages).client, 7, 'storyboard', 1, 2)).rejects.toThrow()
  await expect(productionRows(provider([start, end]).client, 7, 'storyboard', 2, 2)).rejects.toThrow()
  await expect(productionRows(provider([start, end]).client, 7, 'storyboard', 1, 1)).rejects.toThrow()
})
