// @vitest-environment jsdom
/** The rank card a `data_station_rank` result draws: what Muse read, the member's own filters, 再看 10 部, 引用, 让 Muse 看这份 and 在管理台打开. */
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { makeTranslate } from '@deepseek-ai/dsh-client-test-runtime'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { MuseRankCard, MuseRankFilter, MuseRankView } from '@deepseek-ai/dsh-muse-account/types'
import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RankCard, rankCardOf, type RankCardProps } from '../src/client/RankCard.tsx'
import { BotRankCard, ToolRankCard } from '../src/client/rank-card-slots.tsx'
import { en } from '../src/client/locales.ts'
import { OPTIONS, viewOf } from './rank-fixtures.ts'

const COMMAND = 'muse rank --platform 红果 --list 综合热播榜'
const CONSOLE = 'https://muse.example/console/data'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-04T04:00:00Z'))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** A card as the tool writes it: `count` Hongguo works of `total` on the 综合热播榜 board, or on the whole collection. */
function cardOf(filter: Partial<MuseRankFilter> = {}, count = 12, total = count, kind: MuseRankView['kind'] = 'board'): MuseRankCard {
  const board = kind === 'board'
  return { kind: 'muse_rank_card', view: {
    filter: { platform: 'hongguo', list: board ? '综合热播榜' : 'all', category: null, from: null, to: null, q: '', page: 1, limit: 20, ...filter },
    kind, labels: { platform: '红果', list: board ? 'Hot' : 'All collected', category: null }, command: COMMAND,
    period: board ? 'day' : 'all', from: board ? '2026-12-03' : null, to: board ? '2026-12-03' : null, days: board ? 1 : null, covered: board ? 1 : null,
    columns: [{ key: 'heat', label: '热度' }, { key: 'collection', label: '收藏' }], total,
    items: Array.from({ length: count }, (_, n) => ({
      position: board ? n + 1 : null, id: `hongguo:${n + 1}`, title: `Drama ${n + 1}`, category: null, tags: [], values: [n, n], change: null,
      daysOnBoard: null, averageRank: null, firstCollectedAt: null, rising: null,
    })),
  }, consolePage: CONSOLE }
}

function setup(card: MuseRankCard, options: { fail?: boolean; pending?: string[]; found?: number } = {}) {
  const reads: string[] = []
  const useResource = ((address: string) => {
    reads.push(address)
    const url = new URL(address)
    const kind = url.host
    if (url.protocol !== 'dsh-resource:' || options.pending?.includes(kind)) return { status: 'pending', failure: undefined, value: undefined }
    if (kind === 'muse-data-rank-options') return { status: 'live', value: OPTIONS }
    if (options.fail === true) return { status: 'failed', failure: undefined, value: undefined }
    return { status: 'live', value: viewOf(url, options.found) }
  }) as RankCardProps['useResource']
  const compose = { quote: vi.fn(), ask: vi.fn() }
  const props: RankCardProps = { t: makeTranslate(en), useResource, useAccountEpoch: select => select(1), card, compose }
  const ranks = () => reads.filter(address => address.startsWith('dsh-resource://muse-data-rank/')).map(address => new URL(address).searchParams)
  return { props, compose, ranks }
}

/** Data rows of the card's table. */
const rows = (view: ReturnType<typeof render>) => view.getAllByRole('row').slice(1).map(row => row.querySelector('strong')?.textContent)

/** The pressed state of each button in a group. */
function pressed(group: HTMLElement): string[] {
  return [...group.querySelectorAll('button')].map(button => `${button.textContent ?? ''}${button.getAttribute('aria-pressed') === 'true' ? '*' : ''}${button.disabled ? '-' : ''}`)
}

it('shows the list Muse read ten works at a time without reading it again, and quotes a work or the whole request', () => {
  const { props, compose, ranks } = setup(cardOf())
  const view = render(<RankCard {...props} />)
  expect(view.getByText('Data for 1 of 1 days · 12 works')).toBeTruthy()
  expect(['Category: All categories', 'Platform: Hongguo dramas', 'Ranking: Hot', 'Dates: Latest day']
    .every(name => view.queryByRole('button', { name }) !== null)).toBe(true)
  expect(rows(view)).toHaveLength(10)
  expect(view.queryByText(en.cardEdited)).toBeNull()
  expect(view.queryByRole('button', { name: en.transcribe })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: en.cardMore }))
  expect(rows(view)).toHaveLength(12)
  expect(view.queryByRole('button', { name: en.cardMore })).toBeNull()
  expect(ranks()).toEqual([])
  fireEvent.click(view.getByRole('button', { name: 'Quote Drama 2 in the chat' }))
  expect(compose.quote).toHaveBeenCalledWith('Drama 2 (#2 on Hongguo dramas Hot, hongguo:2)',
    { label: 'Data rankings', title: 'Hongguo dramas · Hot', detail: '#2', body: 'Drama 2' })
  fireEvent.click(view.getByRole('button', { name: en.cardAsk }))
  expect(compose.ask).toHaveBeenCalledWith(COMMAND, { label: 'Data rankings', title: 'Hongguo dramas · Hot', body: COMMAND })
})

it('reads the station again for works past the result, and stops at 50', () => {
  const { props, ranks } = setup(cardOf({}, 20, 60), { found: 60 })
  const view = render(<RankCard {...props} />)
  fireEvent.click(view.getByRole('button', { name: en.cardMore }))
  expect(ranks()).toEqual([])
  for (let n = 0; n < 3; n++) fireEvent.click(view.getByRole('button', { name: en.cardMore }))
  expect(ranks().map(read => `${read.get('page')}/${read.get('limit')}`)).toEqual(['1/30', '1/40', '1/50'])
  expect(view.queryByRole('button', { name: en.cardMore })).toBeNull()
})

it('changes list, platform, category and dates on the card only, and restores what Muse read', () => {
  const { props, ranks } = setup(cardOf())
  const view = render(<RankCard {...props} />)
  fireEvent.click(view.getByRole('button', { name: 'Ranking: Hot' }))
  expect(pressed(view.getByRole('group', { name: en.rankList }))).toEqual(['All collected', 'Hot*', 'AI chart', 'Comic chart'])
  fireEvent.click(view.getByRole('button', { name: 'AI chart' }))
  expect(ranks().at(-1)?.get('list')).toBe('AI剧榜')
  expect(view.getByText(en.cardEdited)).toBeTruthy()
  expect(rows(view)).toEqual(['Spoiled Daughter', 'Quiet Home'])
  expect(view.getByRole('table', { name: 'AI chart' }).textContent).toContain('1Spoiled DaughterAI · ↑289.6M1.4M2Quiet Home↓1——')
  fireEvent.click(view.getByRole('button', { name: en.cardRestore }))
  expect(view.queryByText(en.cardEdited)).toBeNull()
  expect(rows(view)).toHaveLength(10)

  fireEvent.click(view.getByRole('button', { name: 'Platform: Hongguo dramas' }))
  fireEvent.click(within(view.getByRole('group', { name: en.rankPlatform })).getByRole('button', { name: 'Douyin' }))
  expect(view.getByRole('button', { name: 'Ranking: Daily gain' })).toBeTruthy()
  const gain = view.getByRole('table', { name: 'Daily gain' })
  expect(gain.querySelector('[role="row"]')?.textContent).toBe('Daily gainPlays')
  expect(gain.textContent).toContain('1Office Swap1.2M13M')
  fireEvent.click(view.getByRole('button', { name: 'Category: All categories' }))
  fireEvent.click(view.getByRole('button', { name: 'Category: All categories' }))
  expect(view.queryByRole('group', { name: en.rankCategory })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'Category: All categories' }))
  expect(pressed(view.getByRole('group', { name: en.rankCategory }))).toEqual(['All categories*', 'Comic', 'AI', 'Live action'])
  fireEvent.click(view.getByRole('button', { name: 'AI' }))
  fireEvent.click(view.getByRole('button', { name: 'Dates: Latest day' }))
  fireEvent.click(view.getByRole('button', { name: en.dateWeek }))
  expect(Object.fromEntries(ranks().at(-1)!)).toMatchObject({ platform: 'douyin', list: 'douyin-gain', category: 'ai', from: '2026-11-28', to: '2026-12-04',
    page: '1', limit: '10' })
  expect(view.getByRole('button', { name: 'Dates: 11-28 to 12-04' })).toBeTruthy()

  fireEvent.click(view.getByRole('button', { name: 'Platform: Douyin' }))
  fireEvent.click(view.getByRole('button', { name: 'Lvpaopao dramas' }))
  expect(view.getByRole('button', { name: 'Dates: 11-28 to 12-04' })).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Dates: 11-28 to 12-04' }))
  fireEvent.click(view.getByRole('button', { name: en.dateAll }))
  expect(view.getByRole('button', { name: 'Dates: All dates' })).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Category: All categories' }))
  expect(pressed(view.getByRole('group', { name: en.rankCategory }))).toEqual(['All categories*-', 'Comic-', 'AI-', 'Live action-'])
  fireEvent.click(view.getByRole('button', { name: 'Platform: Lvpaopao dramas' }))
  fireEvent.click(view.getByRole('button', { name: 'Fanqie novels' }))
  const novels = view.getByRole('table', { name: 'All collected' })
  expect(novels.querySelector('[role="row"]')?.textContent).toBe('Words评分')
  expect(novels.textContent).toContain('Handed to the StateUrban1.1M chars9.1')
})

it('narrows lists by category and gives way to the list of the chosen category or the platform\'s default list', () => {
  const { props, ranks } = setup(cardOf())
  const view = render(<RankCard {...props} />)
  const category = (current: string, next: string) => {
    fireEvent.click(view.getByRole('button', { name: `Category: ${current}` }))
    fireEvent.click(view.getByRole('button', { name: next }))
    return Object.fromEntries(ranks().at(-1)!)
  }
  expect(category('All categories', 'Comic')).toMatchObject({ list: '综合热播榜', category: 'manju' })
  fireEvent.click(view.getByRole('button', { name: 'Ranking: Hot' }))
  expect(pressed(view.getByRole('group', { name: en.rankList }))).toEqual(['All collected', 'Hot*', 'Comic chart'])
  fireEvent.click(view.getByRole('button', { name: 'Comic chart' }))
  expect(category('Comic', 'AI')).toMatchObject({ list: 'AI剧榜', category: 'ai' })
  expect(category('AI', 'Live action')).toMatchObject({ list: 'all', category: 'real' })
  expect(view.getByRole('table', { name: 'All collected' }).textContent).toContain('Spoiled DaughterAI89.6M')
})

it('offers each date choice, lists a range\'s days and mean rank, and shows dates of another year in full', () => {
  const { props, ranks } = setup(cardOf())
  const view = render(<RankCard {...props} />)
  fireEvent.click(view.getByRole('button', { name: 'Dates: Latest day' }))
  expect(pressed(view.getByRole('group', { name: en.datePanel }))).toEqual(['Latest day*', 'Last 7 days', 'Last 30 days', 'This month', 'Pick dates'])
  fireEvent.click(view.getByRole('button', { name: 'Last 30 days' }))
  expect(view.queryByRole('group', { name: en.datePanel })).toBeNull()
  expect(Object.fromEntries(ranks().at(-1)!)).toMatchObject({ from: '2026-11-05', to: '2026-12-04' })
  expect(view.getByText('Data for 6 of 7 days · 2 works')).toBeTruthy()
  expect(view.getByRole('table', { name: 'Hot' }).textContent).toContain('Spoiled DaughterAI · Listed 5/7 days · Avg. rank 2.4')
  fireEvent.click(view.getByRole('button', { name: 'Dates: 11-05 to 12-04' }))
  expect(pressed(view.getByRole('group', { name: en.datePanel }))).toContain('Last 30 days*')
  fireEvent.click(view.getByRole('button', { name: 'This month' }))
  fireEvent.click(view.getByRole('button', { name: 'Dates: 12-01 to 12-04' }))
  expect(pressed(view.getByRole('group', { name: en.datePanel }))).toContain('This month*')
  fireEvent.click(view.getByRole('button', { name: 'Latest day' }))
  expect(view.getByRole('button', { name: 'Dates: Latest day' })).toBeTruthy()
  expect(view.queryByText(en.cardEdited)).toBeNull()
  cleanup()
  const old = render(<RankCard {...setup(cardOf({ from: '2025-12-30', to: '2025-12-31' })).props} />)
  fireEvent.click(old.getByRole('button', { name: 'Dates: 2025-12-30 to 2025-12-31' }))
  expect(pressed(old.getByRole('group', { name: en.datePanel }))).toContain('Pick dates*')
  expect(old.getByRole('group', { name: 'December 2025' })).toBeTruthy()
})

it('picks days on the calendar, refuses a range longer than the station allows and never a later day', () => {
  const { props, ranks } = setup(cardOf())
  const view = render(<RankCard {...props} />)
  fireEvent.click(view.getByRole('button', { name: 'Dates: Latest day' }))
  fireEvent.click(view.getByRole('button', { name: 'Pick dates' }))
  const month = view.getByRole('group', { name: 'December 2026' })
  expect(month.querySelectorAll('[aria-hidden="true"]')).toHaveLength(7)
  expect(view.getByRole('button', { name: en.monthNext }).hasAttribute('disabled')).toBe(true)
  expect(view.getByRole('button', { name: '2026-12-05' }).hasAttribute('disabled')).toBe(true)
  expect(view.getByText(en.dateHint)).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: '2026-12-03' }))
  fireEvent.click(view.getByRole('button', { name: '2026-12-01' }))
  expect(view.getByText('2026-12-01 to 2026-12-03')).toBeTruthy()
  expect(view.getByRole('button', { name: '2026-12-02' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(view.getByRole('button', { name: en.dateDone }))
  expect(Object.fromEntries(ranks().at(-1)!)).toMatchObject({ from: '2026-12-01', to: '2026-12-03' })
  fireEvent.click(view.getByRole('button', { name: 'Dates: 12-01 to 12-03' }))
  expect(pressed(view.getByRole('group', { name: en.datePanel }))).toContain('Pick dates*')
  for (let step = 0; step < 4; step++) fireEvent.click(view.getByRole('button', { name: en.monthPrevious }))
  fireEvent.click(view.getByRole('group', { name: 'August 2026' }).querySelector('[aria-label="2026-08-01"]')!)
  for (let step = 0; step < 4; step++) fireEvent.click(view.getByRole('button', { name: en.monthNext }))
  fireEvent.click(view.getByRole('button', { name: '2026-12-04' }))
  expect(view.getByText('A range can span at most 92 days')).toBeTruthy()
  expect(view.getByRole('button', { name: en.dateDone }).hasAttribute('disabled')).toBe(true)
  fireEvent.click(view.getByRole('button', { name: '2026-12-04' }))
  fireEvent.click(view.getByRole('button', { name: en.dateDone }))
  expect(Object.fromEntries(ranks().at(-1)!)).toMatchObject({ from: '2026-12-04', to: '2026-12-04' })
  expect(view.getByRole('button', { name: 'Dates: 12-04' })).toBeTruthy()
})

it('opens the web console\'s 数据榜 page at the filter the card shows', () => {
  const view = render(<RankCard {...setup(cardOf({ q: 'love' })).props} />)
  const link = () => view.getByRole('link', { name: en.cardOpen })
  expect(link().getAttribute('href')).toBe(`${CONSOLE}?platform=hongguo&list=${encodeURIComponent('综合热播榜')}&q=love`)
  expect([link().getAttribute('target'), link().getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer'])
  fireEvent.click(view.getByRole('button', { name: 'Category: All categories' }))
  fireEvent.click(view.getByRole('button', { name: 'AI' }))
  fireEvent.click(view.getByRole('button', { name: 'Dates: Latest day' }))
  fireEvent.click(view.getByRole('button', { name: en.dateWeek }))
  expect(link().getAttribute('href')).toBe(`${CONSOLE}?platform=hongguo&category=ai&list=${encodeURIComponent('综合热播榜')}&from=2026-11-28&to=2026-12-04&q=love`)
  cleanup()
  const pages = [['http://localhost:4300/console/data', true], ['http://127.0.0.1/console/data', true], ['http://[::1]:8080/console/data', true],
    ['http://muse.example/console/data', false], ['https://who@muse.example/console/data', false], ['https://:secret@muse.example/console/data', false],
    ['ftp://muse.example/console/data', false], ['', false]] as const
  for (const [page, shown] of pages) {
    const card = render(<RankCard {...setup({ ...cardOf(), consolePage: page }).props} />)
    expect(card.queryByRole('link') !== null).toBe(shown)
    card.unmount()
  }
})

it('names the filter by its IDs, opens no menu until the options load, and reads a platform the station does not list as its first', () => {
  const card = cardOf({ category: 'ai', platform: 'qimao' }, 12, 30)
  const { props } = setup({ ...card, view: { ...card.view, items: card.view.items.map(item => ({ ...item, category: 'ai' })) } },
    { pending: ['muse-data-rank-options', 'muse-data-rank'] })
  const view = render(<RankCard {...props} />)
  expect(view.getByRole('button', { name: 'Category: ai' })).toBeTruthy()
  expect(view.getByRole('button', { name: 'Platform: Qimao novels' })).toBeTruthy()
  expect(rows(view)[0]).toBe('Drama 1')
  fireEvent.click(view.getByRole('button', { name: 'Ranking: 综合热播榜' }))
  expect(view.getAllByText(en.loading)).toHaveLength(1)
  fireEvent.click(view.getByRole('button', { name: en.cardMore }))
  expect(view.getAllByText(en.loading)).toHaveLength(2)
  expect(view.getByRole('button', { name: 'Dates: Latest day' })).toBeTruthy()
  expect(view.queryByRole('button', { name: en.cardAsk })).toBeNull()
  expect(view.queryByRole('button', { name: en.cardMore })).toBeNull()
  cleanup()
  const other = render(<RankCard {...setup(cardOf({ platform: 'qimao' })).props} />)
  fireEvent.click(other.getByRole('button', { name: 'Ranking: Hot' }))
  expect(pressed(other.getByRole('group', { name: en.rankList }))).toEqual(['All collected', 'Hot*', 'AI chart', 'Comic chart'])
})

it('retries a failed read, and shows an empty list as empty', () => {
  const failing = setup(cardOf({}, 12, 30), { fail: true })
  const view = render(<RankCard {...failing.props} />)
  fireEvent.click(view.getByRole('button', { name: en.cardMore }))
  expect(view.getByRole('alert').textContent).toContain(en.dataFailed)
  fireEvent.click(view.getByRole('button', { name: en.refresh }))
  expect(failing.ranks().at(-1)?.get('revision')).toBe('1')
  cleanup()
  const empty = render(<RankCard {...setup(cardOf({}, 0)).props} />)
  expect(empty.getByText(en.nothingHere)).toBeTruthy()
  expect(empty.getByRole('button', { name: en.cardAsk })).toBeTruthy()
})

it('keeps a later page Muse read whole until the filters change', () => {
  const { props, ranks } = setup(cardOf({ page: 2, limit: 12 }, 12, 40))
  const view = render(<RankCard {...props} />)
  expect(rows(view)).toHaveLength(12)
  expect(view.queryByRole('button', { name: en.cardMore })).toBeNull()
  fireEvent.click(view.getByRole('button', { name: 'Ranking: Hot' }))
  fireEvent.click(view.getByRole('button', { name: 'Comic chart' }))
  expect(Object.fromEntries(ranks().at(-1)!)).toMatchObject({ list: '漫剧榜', page: '1', limit: '10' })
})

it('quotes a work of a whole collection without a rank', () => {
  const { props, compose } = setup(cardOf({}, 3, 3, 'collected'))
  const view = render(<RankCard {...props} />)
  expect(view.getByRole('button', { name: 'Dates: All dates' })).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Quote Drama 1 in the chat' }))
  expect(compose.quote).toHaveBeenCalledWith('Drama 1 on Hongguo dramas (hongguo:1)', { label: 'Data rankings', title: 'Hongguo dramas · All collected', body: 'Drama 1' })
})

it('reads a card only from rank card metadata', () => {
  const { view } = cardOf()
  for (const meta of [null, 'card', {}, { kind: 'other', view }, { kind: 'muse_rank_card' }, { kind: 'muse_rank_card', view: null },
    { kind: 'muse_rank_card', view: 1 },
    { kind: 'muse_rank_card', view: { ...view, items: {} } }, { kind: 'muse_rank_card', view: { ...view, filter: 'x' } },
    { kind: 'muse_rank_card', view: { ...view, labels: 'x' } }, { kind: 'muse_rank_card', view: { ...view, command: 1 } },
    { kind: 'muse_rank_card', view }, { kind: 'muse_rank_card', view, consolePage: 1 }]) {
    expect(rankCardOf(meta)).toBeUndefined()
  }
  const { filter: _filter, ...noFilter } = view
  const { labels: _labels, ...noLabels } = view
  const { command: _command, ...noCommand } = view
  const { items: _items, ...noItems } = view
  for (const bare of [noItems, noFilter, noLabels, noCommand]) expect(rankCardOf({ kind: 'muse_rank_card', view: bare, consolePage: CONSOLE })).toBeUndefined()
  expect(rankCardOf({ kind: 'muse_rank_card', view, consolePage: CONSOLE })).toEqual({ kind: 'muse_rank_card', view, consolePage: CONSOLE })
})

type Block = Extract<ToolCallViewProps, { phase: 'result' }>['block']
const result = (meta: unknown, isError = false, text = 'The station is down'): Block => ({
  kind: 'tool-result', seq: 1, time: 1, callId: 'call-1', name: 'data_station_rank', args: PartialArguments.EMPTY,
  call: { name: 'data_station_rank', argsRaw: '{}' }, callTime: 0, content: text === '' ? [] : [{ type: 'text', text }], isError, meta, subCalls: [],
})

/** The session input a slot receives: a draft and the actions 引用 and 让 Muse 看这份 use. */
function input(draft: string) {
  const inputActions = { insertQuote: vi.fn(() => true), setDraft: vi.fn() }
  return { inputActions, useInput: <T,>(select: (state: { draft: string }) => T) => select({ draft }) }
}

it('draws the card in a Bot bubble only for a result that carries one, and fills an empty draft with the request', () => {
  const { props } = setup(cardOf())
  const hold = vi.fn()
  const session = input('  ')
  const owner: Partial<Parameters<typeof BotRankCard>[0]> = { callId: 'call-1', turn: 1, hold }
  const bot = (block: Block) => <BotRankCard {...{ ...props, ...session, ...owner, block } as Parameters<typeof BotRankCard>[0]} />
  const view = render(bot(result(cardOf())))
  expect(view.getByRole('region', { name: 'Data rankings' })).toBeTruthy()
  expect(hold).toHaveBeenLastCalledWith(true)
  fireEvent.click(view.getByRole('button', { name: en.cardAsk }))
  expect(session.inputActions.setDraft).toHaveBeenCalledWith(COMMAND)
  fireEvent.click(view.getByRole('button', { name: 'Quote Drama 1 in the chat' }))
  expect(session.inputActions.insertQuote).toHaveBeenCalledWith('Drama 1 (#1 on Hongguo dramas Hot, hongguo:1)', expect.objectContaining({ body: 'Drama 1' }))
  view.rerender(bot(result(cardOf(), true)))
  expect(view.queryByRole('region')).toBeNull()
  expect(hold).toHaveBeenLastCalledWith(false)
  view.rerender(bot(result({ kind: 'other' })))
  expect(view.queryByRole('region')).toBeNull()
})

it('draws a running row, then the card or a row that opens to the result text, and quotes the request after a draft', () => {
  const { props } = setup(cardOf())
  const session = input('Compare these')
  const tool = (phase: Partial<ToolCallViewProps>) => <ToolRankCard {...{ ...props, ...session, callId: 'call-1', toolName: 'data_station_rank',
    openFile: vi.fn(), loadImage: vi.fn(), ...phase } as Parameters<typeof ToolRankCard>[0]} />
  const view = render(tool({ phase: 'start', block: { phase: 'start', args: PartialArguments.EMPTY, callId: 'call-1', name: 'data_station_rank',
    argsRaw: '{}', turn: 1, step: 1, time: 0, subCalls: [] } }))
  expect(view.getAllByText(en.loading).length).toBeGreaterThan(0)
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(tool({ phase: 'result', block: { ...result(undefined, true), content: [{ type: 'reasoning', text: 'Not shown' }, { type: 'text', text: 'The station is down' }] } }))
  fireEvent.click(view.getByRole('button', { name: /Data rankings/u }))
  expect(view.getByText('The station is down')).toBeTruthy()
  expect(view.queryByText(/Not shown/u)).toBeNull()
  view.rerender(tool({ phase: 'result', block: result(undefined, false, '') }))
  expect(view.getAllByText(en.dataFailed).length).toBeGreaterThan(0)
  expect(view.queryByRole('button')).toBeNull()
  view.rerender(tool({ phase: 'result', block: result(cardOf()) }))
  fireEvent.click(view.getByRole('button', { name: en.cardAsk }))
  expect(session.inputActions.setDraft).not.toHaveBeenCalled()
  expect(session.inputActions.insertQuote).toHaveBeenCalledWith(COMMAND, { label: 'Data rankings', title: 'Hongguo dramas · Hot', body: COMMAND })
})
