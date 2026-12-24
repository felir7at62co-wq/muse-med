/** Read-only storyboard membership: provider pages only, with no inferred card positions. */
import { expect, it } from 'vitest'
import { JubianClient } from '@deepseek-ai/dsh-jubian'
import { orderedCards, readUnpositionedEpisodes } from '../src/ordered-cards.ts'
import { productionRows } from '../src/project-inventory.ts'

const first = Object.freeze({ id: 91, scriptId: 7, episodeId: 410, episodeCount: 2, sortOrder: 0,
  storyboardName: 'EP02-P1', modelConfig: JSON.stringify({ prompt: 'A courier waits.' }) })
const second = Object.freeze({ ...first, id: 24, storyboardName: 'EP02-P2' })
const third = Object.freeze({ ...first, id: 60, storyboardName: 'EP02-P3' })
const other = Object.freeze({ ...first, id: 41, episodeId: 511, episodeCount: 3, storyboardName: 'EP3-P1' })
const last = Object.freeze({ ...other, id: 84, storyboardName: 'EP3-P2' })
const pair = { episodeId: 410, labels: { 91: 'EP02-P1', 24: 'EP02-P2' } }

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

function read(rows: readonly Record<string, unknown>[]) {
  const { client } = provider([{ total: rows.length, rows }])
  return readUnpositionedEpisodes(client, 7, 100, 1)
}

it('records both complete episode maps from one paginated read, not an ordering or a selection', async () => {
  const rows = [second, last, first, other]
  const { client, calls } = provider([
    { total: 4, pageNum: 1, pageSize: 2, hasMore: true, nextPage: 2, rows: rows.slice(0, 2) },
    { total: 4, pageNum: 2, pageSize: 2, hasMore: false, isLastPage: true, nextPage: null, rows: rows.slice(2) },
  ])
  const result = await readUnpositionedEpisodes(client, 7, 2, 2)
  expect(calls).toEqual(['/aigc/storyboard/list?scriptId=7&pageNum=1&pageSize=2',
    '/aigc/storyboard/list?scriptId=7&pageNum=2&pageSize=2'])
  expect(result).toEqual({ scriptId: 7, total: 4, episodes: {
    2: pair, 3: { episodeId: 511, labels: { 41: 'EP3-P1', 84: 'EP3-P2' } },
  } })
  expect(await read(rows.toReversed())).toEqual(result)
  expect(orderedCards(rows, 7, 2)).toBeUndefined()
  expect(orderedCards(rows, 7, 3, 511)).toBeUndefined()
  expect(orderedCards([first, { ...second, sortOrder: 1 }], 7, 2)).toEqual([91, 24])
})

it('keeps independent episode facts without treating a single card or mixed ties as a complete set', async () => {
  const multi = await read([first, other, { ...second, sortOrder: '0', id: '24', scriptId: '7' },
    { ...third, modelConfig: undefined, prompt: 'The courier leaves.' }])
  expect(multi.episodes).toEqual({ 2: { episodeId: 410, labels: { ...pair.labels, 60: 'EP02-P3' } } })
  expect((await read([first, second, { ...third, sortOrder: 1 }, other, last])).episodes).toEqual({
    3: { episodeId: 511, labels: { 41: 'EP3-P1', 84: 'EP3-P2' } },
  })
  expect((await read([{ ...first, sortOrder: 1 }, { ...second, sortOrder: 1 }])).episodes).toEqual({})
  expect((await read([first, second, { ...third, storyboardName: '分镜1', sortOrder: 1, prompt: null,
    modelConfig: null, scriptUrl: null, storyboardMaterialList: [] }])).episodes).toEqual({})
})

it.each([
  { sortOrder: 1 }, { sortOrder: undefined }, { sortOrder: '00' }, { sort_order: 1 },
  { storyboardName: 'EP02-P1' }, { storyboardName: 'EP02-P3' }, { storyboardName: 'EP2-P2' },
  { storyboardName: 'EP02-P02' }, { storyboardName: 'EP02-P2R' }, { storyboardName: 'EP02-P2 场景' },
  { storyboardName: 'EP02-G2' }, { storyboardName: '分镜2' }, { storyboardName: null },
  { modelConfig: null }, { modelConfig: '{' }, { modelConfig: 'null' }, { modelConfig: '{}' },
  { modelConfig: '{"prompt":" "}' }, { modelConfig: undefined, prompt: '' },
])('withholds the whole episode on an ambiguous or empty native card: %j', async (change) => {
  const result = await read([first, { ...second, ...change }])
  expect(result.episodes).toEqual({})
})

it.each([
  { id: '91' }, { id: 0 }, { id: -1 }, { id: '024' }, { id: Number.MAX_SAFE_INTEGER + 1 },
  { storyboard_id: 91 }, { storyboardId: 91 }, { storyboard_name: 'EP02-P1' },
  { scriptId: 8 }, { script_id: 8 }, { episodeId: null }, { episodeCount: undefined },
  { episodeId: undefined, episode_id: 410 }, { episodeCount: null, episode_count: 2 },
  { episodeId: 511 }, { episodeCount: 3 }, { episode_id: 511 }, { episode_count: 3 },
  { storyboardName: 'EP03-P2' },
])('rejects a contradictory project, episode or card identity: %j', async (change) => {
  await expect(read([first, { ...second, ...change }])).rejects.toThrow()
})

it('rejects conflicting identity even on a different episode', async () => {
  await expect(read([first, second, { ...other, episodeId: 410 }])).rejects.toThrow()
  await expect(read([first, second, { ...other, storyboardName: 'EP02-P3' }])).rejects.toThrow()
  await expect(read([first, second, { ...other, script_id: 9 }])).rejects.toThrow()
})

it('applies terminal-page checks to the ordinary storyboard reader as well', async () => {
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
  ]) await expect(readUnpositionedEpisodes(provider(pages).client, 7, 1, 2)).rejects.toThrow()
  await expect(readUnpositionedEpisodes(provider([start, end]).client, 7, 2, 2)).rejects.toThrow()
  await expect(readUnpositionedEpisodes(provider([start, end]).client, 7, 1, 1)).rejects.toThrow()
})
