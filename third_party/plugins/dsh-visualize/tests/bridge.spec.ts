import { describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply, boundData, Config, handleDataRequest, UNAVAILABLE, VisualizeBridge, type DataSource } from '../src/bridge.ts'
import { DATA_ROUTE_PATH } from '../src/data-protocol.ts'

const source = (name: string, read: DataSource['read'] = async () => ({ data: { total: 3 }, summary: `${name}: 3` }), extra: Partial<DataSource> = {}): DataSource => ({
  name, label: name, description: `${name} for tests`, freshMs: 1000, read, ...extra,
})
const config = (extra: Partial<Config> = {}): Config => ({ sources: ['library', 'board'], maxSources: 4, maxAnswerBytes: 4096, readTimeoutMs: 1000, ...extra })

describe('the registry', () => {
  it('offers only what the deployment lists and something registered, in the listed order', () => {
    const bridge = new VisualizeBridge(config())
    bridge.register(source('board'))
    bridge.register(source('secret'))
    const withdraw = bridge.register(source('library'))
    expect(bridge.sources().map(entry => entry.name)).toEqual(['library', 'board'])
    expect(bridge.source('secret')).toBeUndefined()
    withdraw()
    withdraw()
    expect(bridge.sources().map(entry => entry.name)).toEqual(['board'])
    expect(bridge.source('library')).toBeUndefined()
  })

  it('refuses a name twice and a name that is none', () => {
    const bridge = new VisualizeBridge(config())
    bridge.register(source('board'))
    expect(() => bridge.register(source('board'))).toThrow('already registered')
    expect(() => bridge.register(source('Board!'))).toThrow('invalid source name')
  })

  it('offers nothing by default', () => {
    const defaults = Config({} as Config)
    expect(defaults.sources).toEqual([])
    const bridge = new VisualizeBridge(defaults)
    bridge.register(source('board'))
    expect(bridge.sources()).toEqual([])
  })
})

describe('reading', () => {
  it('shares one request and gives a young answer again', async () => {
    let now = 1_000
    const read = vi.fn(async () => ({ data: { now }, summary: String(now) }))
    const bridge = new VisualizeBridge(config(), () => now)
    const board = source('board', read)
    bridge.register(board)
    const [first, second] = await Promise.all([bridge.read(board, { params: {} }), bridge.read(board, { params: {} })])
    expect(first).toBe(second)
    expect(first).toEqual({ reading: { at: 1_000, data: { now: 1_000 } }, summary: '1000' })
    now += 999
    await bridge.read(board, { params: {} })
    expect(read).toHaveBeenCalledTimes(1)
    await bridge.read(board, { params: { q: 'x' } })
    await bridge.read(board, { params: {}, sessionId: 's' })
    expect(read).toHaveBeenCalledTimes(3)
    now += 2
    expect((await bridge.read(board, { params: {} })).reading).toEqual({ at: 2_001, data: { now: 2_001 } })
  })

  it('tells the reader why a source failed, in its own words only where it says so, and asks again next time', async () => {
    const read = vi.fn<DataSource['read']>()
      .mockRejectedValueOnce(Object.assign(new Error('没有登录'), { expose: true }))
      .mockRejectedValueOnce(new Error('/Users/someone/private'))
      .mockRejectedValueOnce(undefined)
      .mockResolvedValue({ data: { total: 1 }, summary: 'one' })
    const bridge = new VisualizeBridge(config(), () => 7)
    const board = source('board', read)
    bridge.register(board)
    expect(await bridge.read(board, { params: {} })).toEqual({ reading: { at: 7, failure: '没有登录' }, summary: '没有登录' })
    expect((await bridge.read(board, { params: {} })).reading).toEqual({ at: 7, failure: UNAVAILABLE })
    expect((await bridge.read(board, { params: {} })).reading).toEqual({ at: 7, failure: UNAVAILABLE })
    expect((await bridge.read(board, { params: {} })).reading).toEqual({ at: 7, data: { total: 1 } })
  })

  it('gives a source the parameters, the conversation, the zone and a deadline', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: {}, summary: '' }))
    const bridge = new VisualizeBridge(config())
    const board = source('board', read)
    bridge.register(board)
    await bridge.read(board, { params: { episode: 2 }, sessionId: 's', timeZone: 'Asia/Shanghai' })
    expect(read.mock.calls[0]![0]).toMatchObject({ params: { episode: 2 }, sessionId: 's', timeZone: 'Asia/Shanghai' })
    expect(read.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal)
  })

  it('keeps a bounded number of answers', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: {}, summary: '' }))
    const bridge = new VisualizeBridge(config(), () => 0)
    const board = source('board', read)
    bridge.register(board)
    for (let index = 0; index <= 100; index++) await bridge.read(board, { params: { index } })
    await bridge.read(board, { params: { index: 100 } })
    expect(read).toHaveBeenCalledTimes(101)
    await bridge.read(board, { params: { index: 0 } })
    expect(read).toHaveBeenCalledTimes(102)
  })
})

describe('the size of an answer', () => {
  const rows = Array.from({ length: 200 }, (_, index) => ({ index, title: '一部名字很长的短剧' }))

  it('drops rows from the end and counts them', () => {
    const bounded = boundData({ total: 200, rows }, 'rows', 4096)!
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(4096)
    expect((bounded['rows'] as unknown[]).length + (bounded['more'] as number)).toBe(200)
    expect((bounded['rows'] as unknown[])[0]).toEqual(rows[0])
  })

  it('leaves a small one alone and gives up on one that cannot fit', async () => {
    const small = { rows: rows.slice(0, 2) }
    expect(boundData(small, 'rows', 4096)).toBe(small)
    expect(boundData({ text: 'x'.repeat(5000) }, undefined, 4096)).toBeUndefined()
    expect(boundData({ text: 'x'.repeat(5000), rows }, 'rows', 4096)).toBeUndefined()
    const bridge = new VisualizeBridge(config())
    const board = source('board', async () => ({ data: { text: 'x'.repeat(5000) }, summary: '' }))
    bridge.register(board)
    expect((await bridge.read(board, { params: {} })).reading).toMatchObject({ failure: UNAVAILABLE })
  })
})

describe('the route', () => {
  const post = (body: unknown) => new Request('http://dsh.test' + DATA_ROUTE_PATH, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
  const bridge = new VisualizeBridge(config(), () => 9)
  const read = vi.fn<DataSource['read']>(async ({ params, sessionId, timeZone }) => ({ data: { ...params, sessionId: sessionId ?? null, timeZone: timeZone ?? null }, summary: '' }))
  bridge.register(source('board', read))
  bridge.register(source('secret'))

  it('answers a listed source and is never cached', async () => {
    const response = await handleDataRequest(bridge, post({ source: 'board', params: { q: 'x' }, sessionId: 's', timeZone: 'UTC' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ reading: { at: 9, data: { q: 'x', sessionId: 's', timeZone: 'UTC' } } })
    const bare = await handleDataRequest(bridge, post({ source: 'board', sessionId: 7, timeZone: 'x'.repeat(201) }))
    expect(await bare.json()).toEqual({ reading: { at: 9, data: { sessionId: null, timeZone: null } } })
  })

  it('refuses an unlisted source and anything malformed', async () => {
    expect((await handleDataRequest(bridge, post({ source: 'secret' }))).status).toBe(404)
    expect((await handleDataRequest(bridge, post({ source: 'library' }))).status).toBe(404)
    for (const body of ['', 'null', '[', { source: 'Board' }, { source: 'board', params: 'x' }, { source: 'board', pad: 'x'.repeat(5000) }]) {
      expect((await handleDataRequest(bridge, post(body))).status).toBe(400)
    }
  })
})

describe('the plugin', () => {
  it('provides the registry, and the route where the host has the channel', async () => {
    const provided: Record<string, unknown> = {}
    const routes: { path: string; methods: readonly string[]; fetch: (request: Request) => Promise<Response> }[] = []
    const undo: (() => unknown)[] = []
    const host = (fetch: unknown) => ({
      provide: (name: string, value: unknown) => { provided[name] = value },
      inject: (_names: string[], attach: (scope: unknown) => void) => attach({
        get: () => fetch === undefined ? undefined : { fetch },
        effect: (run: () => () => unknown) => { undo.push(run()) },
      }),
    }) as unknown as Context
    apply(host(undefined), config())
    expect(routes).toEqual([])
    apply(host({}), config())
    expect(routes).toEqual([])
    apply(host({ register: (route: typeof routes[number]) => { routes.push(route); return () => { routes.length = 0 } } }), config())
    expect(provided['visualizeBridge']).toBeInstanceOf(VisualizeBridge)
    expect(routes.map(route => [route.path, route.methods])).toEqual([[DATA_ROUTE_PATH, ['POST']]])
    expect((await routes[0]!.fetch(new Request('http://dsh.test/', { method: 'POST', body: '{}' }))).status).toBe(400)
    for (const stop of undo) stop()
    expect(routes).toEqual([])
  })
})
