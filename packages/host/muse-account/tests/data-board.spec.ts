import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MuseDataBoardClient } from '../src/data-board.ts'
import { MuseAccountService } from '../src/service.ts'
import { writeMuseSession } from '../src/session.ts'

const baseUrl = 'https://muse.example'
const token = 'fixture-private-session'
const day = '2026-11-23'
const board = '综合热播榜'
const member = '/data/api/muse-client/data/'
const directory = { boards: ['漫剧热播榜', board], defaultBoard: board }
const entries = [
  { id: 'hongguo:alpha', position: 1, title: '榜单样例甲' },
  { id: 'hongguo:beta', position: 4, title: null },
  { id: 'hongguo:gamma', position: null, title: '榜单样例丙' },
  { id: 'hongguo:delta', position: null, title: '榜单样例丁' },
]
const period = { platform: 'hongguo', board, period: 'day', origin: 'live', date: day, days: [{ date: day }],
  items: entries.map(({ id, position, title }) => ({ position, work: { id, origin: 'live', title } })),
}

function authenticated(data: unknown): Response {
  return Response.json(data, { headers: { 'x-muse-data-authenticated': '1' } })
}

async function fixture(fetcher?: typeof fetch, signedIn = true) {
  const home = await mkdtemp(join(tmpdir(), 'muse-account-data-board-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  const sessionFile = join(home, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl, cookie: `__Host-muse=${token}`, username: 'member' })
  const provider = new MuseDataBoardClient({
    baseUrl, sessionFile, requestTimeoutMs: 10_000, ...(fetcher === undefined ? {} : { fetcher }),
  })
  const context = new Context()
  await context.plugin(MuseAccountService, { controller: {
    status: async () => ({ state: 'signed-out' as const }), logout: async () => ({ state: 'signed-out' as const }),
    login: async () => { throw Error('Unused login') }, details: async () => { throw Error('Unused details') },
  }, dataBoard: provider })
  onTestFinished(async () => { await provider.dispose(); await context.fiber.dispose() })
  return { sessionFile, service: context.museAccount }
}

it('reads the newest collected daily board over the verified member API and returns the first three published ranks', async () => {
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    if (input instanceof Request) throw Error('Expected a fixed member URL')
    const url = new URL(input)
    expect(url.origin).toBe(baseUrl)
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store',
      headers: { accept: 'application/json', 'x-muse-account-token': token },
    })
    if (url.pathname === member + 'boards') {
      expect(Object.fromEntries(url.searchParams)).toEqual({ platform: 'hongguo', origin: 'live' })
      return authenticated(directory)
    }
    expect(url.pathname).toBe(member + 'boards/period')
    expect(Object.fromEntries(url.searchParams)).toEqual({ platform: 'hongguo', board, period: 'day', origin: 'live' })
    return authenticated(period)
  })
  const { service } = await fixture(fetcher)
  expect(await service.dataBoardPreview(new AbortController().signal)).toEqual({ boardName: board, date: day, rows: entries.slice(0, 3) })
  expect(fetcher).toHaveBeenCalledTimes(2)
})

it.each([
  { choice: 'comprehensive', boardName: board },
  { choice: 'comic', boardName: '漫剧热播榜' },
] as const)('loads the first three published entries on the selected $boardName', async ({ choice, boardName }) => {
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    if (input instanceof Request) throw Error('Expected a fixed member URL')
    const url = new URL(input)
    expect(url.origin).toBe(baseUrl)
    expect(url.pathname).toBe(member + 'boards/period')
    expect(Object.fromEntries(url.searchParams)).toEqual({ platform: 'hongguo', board: boardName, period: 'day', origin: 'live' })
    expect(options).toMatchObject({ method: 'GET', redirect: 'error', headers: { 'x-muse-account-token': token } })
    return authenticated({ ...period, board: boardName })
  })
  const { service } = await fixture(fetcher)
  const ranking = await service.dataBoardRanking({ board: choice }, new AbortController().signal)
  expect(ranking).toEqual({ boardName, date: day, rows: entries.slice(0, 3) })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('rejects a valid board response that does not match the requested ranking', async () => {
  const { service } = await fixture(async () => authenticated(period))
  await expect(service.dataBoardRanking({ board: 'comic' }, new AbortController().signal))
    .rejects.toMatchObject({ code: 'muse-data-board/unavailable' })
})

it('returns an empty preview when the Data Station has no collected board', async () => {
  const fetcher = vi.fn<typeof fetch>(async () => authenticated({ boards: [], defaultBoard: null }))
  const { service } = await fixture(fetcher)
  expect(await service.dataBoardPreview(new AbortController().signal)).toEqual({ boardName: '', date: null, rows: [] })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('returns the selected board without a date when there are no recorded days', async () => {
  const { service } = await fixture()
  const fetcher = vi.fn<typeof fetch>(async () => authenticated({ ...period, days: [], items: [] }))
  vi.stubGlobal('fetch', fetcher)
  try {
    await expect(service.dataBoardRanking({ board: 'comprehensive' }, new AbortController().signal))
      .resolves.toEqual({ boardName: board, date: null, rows: [] })
    expect(fetcher).toHaveBeenCalledOnce()
  } finally { vi.unstubAllGlobals() }
})

it('requires a current Muse login before sending a member request', async () => {
  const fetcher = vi.fn<typeof fetch>()
  const { service } = await fixture(fetcher, false)
  await expect(service.dataBoardPreview(new AbortController().signal)).rejects.toMatchObject({ code: 'muse-data-board/sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
})

it.each([
  ['expired', () => new Response(token, { status: 401 }), 'sign-in-required'],
  ['forbidden', () => new Response(token, { status: 403 }), 'unavailable'],
  ['redirected', () => Response.redirect('https://other.example/'), 'unavailable'],
  ['missing verification header', () => Response.json(directory), 'unavailable'],
  ['unexpected final URL', () => Object.defineProperty(authenticated(directory), 'url', { value: 'https://other.example/boards' }), 'unavailable'],
  ['non-JSON response', () => new Response('not JSON', { headers: { 'x-muse-data-authenticated': '1' } }), 'unavailable'],
  ['reflected credential', () => authenticated({ boards: [token], defaultBoard: token }), 'unavailable'],
] as const)('reports a fixed failure for a %s directory', async (_scenario, response, code) => {
  const { service } = await fixture(async () => response())
  await expect(service.dataBoardPreview(new AbortController().signal)).rejects.toMatchObject({
    code: `muse-data-board/${code}`, message: `Muse Data Board: ${code}`, details: {},
  })
})

it.each([
  { ...period, board: '另一份榜单' },
  { ...period, origin: 'demo' },
  { ...period, days: [] },
  { ...period, items: [{ position: 1, work: { id: 'hongguo:demo', origin: 'demo', title: '演示作品' } }] },
])('rejects ranking rows when the response does not establish the requested live day', async (reply) => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(authenticated(directory)).mockResolvedValueOnce(authenticated(reply))
  const { service } = await fixture(fetcher)
  await expect(service.dataBoardPreview(new AbortController().signal)).rejects.toMatchObject({ code: 'muse-data-board/unavailable' })
})

it('drops the original account result if its saved login changes during the period read', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(authenticated(directory))
  const { service, sessionFile } = await fixture(fetcher)
  fetcher.mockImplementationOnce(async () => {
    await writeMuseSession(sessionFile, { baseUrl, cookie: '__Host-muse=other', username: 'other' })
    return authenticated(period)
  })
  await expect(service.dataBoardPreview(new AbortController().signal)).rejects.toMatchObject({ code: 'muse-data-board/unavailable' })
  expect(fetcher).toHaveBeenCalledTimes(2)
})
