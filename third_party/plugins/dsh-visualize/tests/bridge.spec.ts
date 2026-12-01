import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply, boundData, Config, handleDataRequest, recordedCard, UNAVAILABLE, VisualizeBridge, type CardLookup, type DataCaller, type DataSource } from '../src/bridge.ts'
import { DATA_ROUTE_PATH, MEDIA_ROUTE_PATH, REFUSED_TEXT, type CardData } from '../src/data-protocol.ts'

const source = (name: string, read: DataSource['read'] = async () => ({ data: { total: 3 }, summary: `${name}: 3` }), extra: Partial<DataSource> = {}): DataSource => ({
  name, label: name, description: `${name} for tests`, freshMs: 1000, rule: `only for friends of ${name}`, admits: () => true, read, ...extra,
})
/** The conversation most reads are for. */
const caller: DataCaller = { sessionId: 's' }
const config = (extra: Partial<Config> = {}): Config => ({ sources: ['library', 'board'], maxSources: 4, maxAnswerBytes: 4096, readTimeoutMs: 1000, actions: [], ...extra })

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

  it('says when a source is offered or withdrawn, to whoever still listens', () => {
    const bridge = new VisualizeBridge(config())
    const heard: string[][] = []
    const stop = bridge.watch(() => { heard.push(bridge.sources().map(entry => entry.name)) })
    const withdraw = bridge.register(source('board'))
    bridge.register(source('library'))
    withdraw()
    // A second withdrawal changes nothing, so it says nothing.
    withdraw()
    expect(heard).toEqual([['board'], ['library', 'board'], ['library']])
    stop()
    bridge.register(source('board'))
    expect(heard).toHaveLength(3)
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
    const [first, second] = await Promise.all([bridge.read(board, { caller, params: {} }), bridge.read(board, { caller, params: {} })])
    expect(first).toEqual(second)
    expect(first).toEqual({ reading: { at: 1_000, data: { now: 1_000 } }, summary: '1000' })
    now += 999
    await bridge.read(board, { caller, params: {} })
    expect(read).toHaveBeenCalledTimes(1)
    await bridge.read(board, { caller, params: { q: 'x' } })
    await bridge.read(board, { caller: { sessionId: 'other' }, params: {} })
    expect(read).toHaveBeenCalledTimes(3)
    now += 2
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 2_001, data: { now: 2_001 } })
  })

  it('keeps an answer as long as the source says for those parameters', async () => {
    let now = 1_000
    const read = vi.fn(async () => ({ data: { now }, summary: String(now) }))
    const bridge = new VisualizeBridge(config(), () => now)
    const board = source('board', read, { freshMs: params => (params['job_id'] === undefined ? 30_000 : 3_000) })
    bridge.register(board)
    await bridge.read(board, { caller, params: {} })
    await bridge.read(board, { caller, params: { job_id: 'j' } })
    now += 3_000
    await bridge.read(board, { caller, params: {} })
    await bridge.read(board, { caller, params: { job_id: 'j' } })
    expect(read).toHaveBeenCalledTimes(3)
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
    expect(await bridge.read(board, { caller, params: {} })).toEqual({ reading: { at: 7, failure: '没有登录' }, summary: '没有登录' })
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 7, failure: UNAVAILABLE })
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 7, failure: UNAVAILABLE })
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 7, data: { total: 1 } })
  })

  it('gives a source the parameters, the conversation, the zone and a deadline', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: {}, summary: '' }))
    const bridge = new VisualizeBridge(config())
    const board = source('board', read)
    bridge.register(board)
    await bridge.read(board, { caller, params: { episode: 2 }, timeZone: 'Asia/Shanghai' })
    expect(read.mock.calls[0]![0]).toMatchObject({ params: { episode: 2 }, sessionId: 's', timeZone: 'Asia/Shanghai' })
    expect(read.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal)
  })

  it('keeps a bounded number of answers', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: {}, summary: '' }))
    const bridge = new VisualizeBridge(config(), () => 0)
    const board = source('board', read)
    bridge.register(board)
    for (let index = 0; index <= 100; index++) await bridge.read(board, { caller, params: { index } })
    await bridge.read(board, { caller, params: { index: 100 } })
    expect(read).toHaveBeenCalledTimes(101)
    await bridge.read(board, { caller, params: { index: 0 } })
    expect(read).toHaveBeenCalledTimes(102)
  })
})

describe('who may have a source', () => {
  it('reads nothing for a caller the source does not admit, and says only who may have it', async () => {
    const read = vi.fn<DataSource['read']>(async () => ({ data: { balance: 87 }, summary: 'balance 87' }))
    const admits = vi.fn<DataSource['admits']>(async ({ sessionId }) => sessionId === 's')
    const bridge = new VisualizeBridge(config(), () => 5)
    const board = source('board', read, { admits })
    bridge.register(board)
    const stranger: DataCaller = { sessionId: 'stranger', messages: () => [{ role: 'user' }] }
    expect(await bridge.read(board, { caller: stranger, params: {} })).toEqual({ reading: { at: 5, failure: REFUSED_TEXT, refused: true }, summary: 'only for friends of board' })
    expect(admits).toHaveBeenLastCalledWith(stranger)
    expect(read).not.toHaveBeenCalled()
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 5, data: { balance: 87 } })
  })

  it('asks before an earlier reading is given again', async () => {
    let open = true
    const bridge = new VisualizeBridge(config(), () => 5)
    const board = source('board', undefined, { admits: () => open })
    bridge.register(board)
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 5, data: { total: 3 } })
    open = false
    expect((await bridge.read(board, { caller, params: {} })).reading).toEqual({ at: 5, failure: REFUSED_TEXT, refused: true })
  })

  it('asks again before it answers, because the conversation can change while a service does', async () => {
    let open = true
    const bridge = new VisualizeBridge(config(), () => 5)
    const board = source('board', async () => { open = false; return { data: { balance: 87 }, summary: 'balance 87' } }, { admits: () => open })
    bridge.register(board)
    expect(await bridge.read(board, { caller, params: {} })).toEqual({ reading: { at: 5, failure: REFUSED_TEXT, refused: true }, summary: 'only for friends of board' })
  })

  it('takes a source that cannot tell for a refusal', async () => {
    const bridge = new VisualizeBridge(config(), () => 5)
    for (const admits of [() => { throw new Error('no team yet') }, async () => { throw new Error('no team yet') }]) {
      const board = source('board', undefined, { admits })
      const withdraw = bridge.register(board)
      expect((await bridge.read(board, { caller, params: {} })).reading).toMatchObject({ refused: true })
      withdraw()
    }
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
    expect((await bridge.read(board, { caller, params: {} })).reading).toMatchObject({ failure: UNAVAILABLE })
  })
})

describe('a source that answers more than the deployment\'s ceiling', () => {
  const rows = Array.from({ length: 200 }, (_, index) => ({ index, title: '一部名字很长的短剧' }))

  it('gives a card\'s browser half up to its own ceiling, and records only what fits the deployment\'s', async () => {
    const bridge = new VisualizeBridge(config())
    const board = source('board', async () => ({ data: { rows }, summary: '' }), { rows: 'rows', maxBytes: 16_384 })
    bridge.register(board)
    const { reading } = await bridge.read(board, { caller, params: {} })
    const live = 'data' in reading ? reading.data : {}
    expect(Buffer.byteLength(JSON.stringify(live))).toBeGreaterThan(4096)
    expect(Buffer.byteLength(JSON.stringify(live))).toBeLessThanOrEqual(16_384)
    const kept = bridge.recorded(board, reading)
    const data = 'data' in kept ? kept.data : {}
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThanOrEqual(4096)
    expect((data['rows'] as unknown[]).length + (data['more'] as number)).toBe(200)
    expect(kept.at).toBe(reading.at)
  })

  it('records a failure as it is, and one that cannot fit as unavailable', () => {
    const bridge = new VisualizeBridge(config())
    const board = source('board')
    expect(bridge.recorded(board, { at: 1, failure: '没有登录' })).toEqual({ at: 1, failure: '没有登录' })
    expect(bridge.recorded(board, { at: 1, data: { text: 'x'.repeat(5000) } })).toEqual({ at: 1, failure: UNAVAILABLE })
  })
})

describe('the route', () => {
  const post = (body: unknown) => new Request('http://dsh.test' + DATA_ROUTE_PATH, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })
  const use = (name: string, params: CardData['params'] = {}, reading: CardData['reading'] = { at: 1, data: {} }): CardData => ({ source: name, label: name, params, reading })
  const card = { sessionId: 's', callId: 'call-1' }
  function setup({ lookup, admits = () => true, now = () => 9 }: { lookup?: CardLookup; admits?: DataSource['admits']; now?: () => number } = {}) {
    const read = vi.fn<DataSource['read']>(async ({ params, sessionId, timeZone }) => ({ data: { ...params, sessionId: sessionId ?? null, timeZone: timeZone ?? null }, summary: '' }))
    const bridge = new VisualizeBridge(config(), now, lookup)
    bridge.register(source('board', read, { admits }))
    bridge.register(source('library', read))
    bridge.register(source('secret'))
    const ask = async (body: unknown) => {
      const response = await handleDataRequest(bridge, post(body))
      const payload: unknown = await response.json()
      return { status: response.status, cache: response.headers.get('cache-control'), body: payload }
    }
    return { bridge, read, ask }
  }

  it('answers what a recorded call declared, for the conversation of the record, and is never cached', async () => {
    const { bridge, ask } = setup()
    bridge.noteCard('s', 'call-1', [use('board', { project: 'p1' }), use('library')])
    expect(await ask({ ...card, source: 'board', params: { episode: 2 }, timeZone: 'UTC' })).toEqual({
      status: 200, cache: 'no-store', body: { reading: { at: 9, data: { project: 'p1', episode: 2, sessionId: 's', timeZone: 'UTC' } } },
    })
    expect((await ask({ ...card, source: 'library', timeZone: 'x'.repeat(201) })).body).toEqual({ reading: { at: 9, data: { sessionId: 's', timeZone: null } } })
  })

  it('believes nothing a page says about its card', async () => {
    const { bridge, ask, read } = setup()
    bridge.noteCard('s', 'call-1', [use('board', { project: 'p1' }), use('library', {}, { at: 1, failure: REFUSED_TEXT, refused: true })])
    bridge.noteCard('other', 'call-2', [use('library')])
    for (const forged of [
      { sessionId: 'other', callId: 'call-1' }, { sessionId: 's', callId: 'call-2' }, { sessionId: 's', callId: 'call-9' }, { sessionId: 'a\ncall', callId: 'x' },
    ]) expect(await ask({ ...forged, source: 'board' })).toMatchObject({ status: 403, body: { code: 'no-card' } })
    // Not what the call declared, or something it was refused.
    expect(await ask({ ...card, source: 'board', params: { project: 'p2' } })).toMatchObject({ status: 403, body: { code: 'not-declared' } })
    expect(await ask({ ...card, source: 'library' })).toMatchObject({ status: 403, body: { code: 'not-declared' } })
    expect(await ask({ source: 'board' })).toMatchObject({ status: 400 })
    expect(await ask({ sessionId: 's', source: 'board' })).toMatchObject({ status: 400 })
    expect(read).not.toHaveBeenCalled()
  })

  it('asks the source about the recorded conversation at every read, so a page left open gets no more once it may not', async () => {
    let shared = false
    const admits = vi.fn<DataSource['admits']>(() => !shared)
    const { bridge, ask, read } = setup({ admits })
    bridge.noteCard('s', 'call-1', [use('board')])
    expect((await ask({ ...card, source: 'board' })).body).toMatchObject({ reading: { data: { sessionId: 's' } } })
    expect(admits).toHaveBeenLastCalledWith({ sessionId: 's' })
    shared = true
    expect((await ask({ ...card, source: 'board' })).body).toEqual({ reading: { at: 9, failure: REFUSED_TEXT, refused: true } })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('finds a card of an earlier run in the record, once', async () => {
    const lookup = vi.fn<CardLookup>(async (sessionId, callId) => sessionId === 's' && callId === 'call-1' ? [use('board')] : undefined)
    const { ask } = setup({ lookup })
    const both = await Promise.all([ask({ ...card, source: 'board' }), ask({ ...card, source: 'board', params: { q: 'x' } })])
    expect(both.map(answer => answer.status)).toEqual([200, 200])
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 200 })
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it('keeps an unknown card unknown for a while, also when the record cannot be read', async () => {
    let at = 0
    const lookup = vi.fn<CardLookup>().mockRejectedValueOnce(new Error('gone')).mockResolvedValueOnce(undefined).mockResolvedValue([use('board')])
    const { ask } = setup({ lookup, now: () => at })
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 403 })
    at = 29_999
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 403 })
    expect(lookup).toHaveBeenCalledTimes(1)
    at = 30_000
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 403 })
    at = 60_000
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 200 })
    expect(lookup).toHaveBeenCalledTimes(3)
  })

  it('remembers a bounded number of cards', async () => {
    const lookup = vi.fn<CardLookup>(async () => undefined)
    const { bridge, ask } = setup({ lookup })
    bridge.noteCard('s', 'call-1', [use('board')])
    for (let index = 0; index < 500; index++) bridge.noteCard('s', `later-${index}`, [use('board')])
    expect(await ask({ ...card, callId: 'later-499', source: 'board' })).toMatchObject({ status: 200 })
    expect(lookup).not.toHaveBeenCalled()
    expect(await ask({ ...card, source: 'board' })).toMatchObject({ status: 403 })
    expect(lookup).toHaveBeenCalledWith('s', 'call-1')
  })

  it('refuses an unlisted source and anything malformed', async () => {
    const { bridge, ask } = setup()
    bridge.noteCard('s', 'call-1', [use('secret')])
    expect(await ask({ ...card, source: 'secret' })).toMatchObject({ status: 404 })
    expect(await ask({ ...card, source: 'absent' })).toMatchObject({ status: 404 })
    for (const body of ['', 'null', '[', { ...card, source: 'Board' }, { ...card, source: 'board', params: 'x' }, { ...card, source: 'board', pad: 'x'.repeat(5000) }]) {
      expect(await ask(body)).toMatchObject({ status: 400 })
    }
  })
})

describe('the record', () => {
  const meta = (data: unknown) => ({ kind: 'visualize', fragment: '<p>x</p>', title: 'T', mode: 'inline', path: 'a.html', style: 'whale', ...data === undefined ? {} : { data } })
  const result = (callId: string, cardMeta: unknown, isError = false) => ({ type: 'tool/result', data: { turn: 1, meta: cardMeta, message: { isError, source: { kind: 'tool', callId } } } })
  const declared = [{ source: 'board', label: 'Board', params: {}, reading: { at: 1, data: { total: 3 } } }]

  it('names the sources of a successful card, and nothing for any other call', () => {
    const events = [
      { type: 'user/message', data: { source: { callId: 'call-1' } } }, { type: 'tool/result', data: {} },
      result('call-1', meta(declared)), result('call-2', meta(undefined)), result('call-3', meta(declared), true), result('call-4', { kind: 'other', data: declared }),
    ]
    expect(recordedCard(events, 'call-1')).toEqual(declared)
    expect(recordedCard(events, 'call-2')).toEqual([])
    for (const call of ['call-3', 'call-4', 'call-5']) expect(recordedCard(events, call)).toBeUndefined()
  })

  it('is read from the host where it keeps one, and let go', async () => {
    const provided: Record<string, unknown> = {}
    const dispose = vi.fn()
    const observeSession = vi.fn(async () => ({ events: [result('call-1', meta(declared))], [Symbol.dispose]: dispose }))
    // A real context underneath; the plugin only reads, provides and injects what is given here.
    const host = (query: unknown) => Object.assign(new Context(), { provide: (name: string, value: unknown) => { provided[name] = value }, get: () => query, inject: () => undefined })
    apply(host({ observeSession }), config())
    expect(await (provided['visualizeBridge'] as VisualizeBridge).card('s', 'call-1')).toEqual(declared)
    expect(observeSession).toHaveBeenCalledWith('s', { signal: expect.any(AbortSignal), projectionMode: 'none' })
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(await (provided['visualizeBridge'] as VisualizeBridge).card('s', 'call-2')).toBeUndefined()
    apply(host(undefined), config())
    expect(await (provided['visualizeBridge'] as VisualizeBridge).card('s', 'call-1')).toBeUndefined()
  })
})

describe('the plugin', () => {
  it('provides the registry, and the route where the host has the channel', async () => {
    const provided: Record<string, unknown> = {}
    const routes: { path: string; methods: readonly string[]; fetch: (request: Request) => Promise<Response> }[] = []
    const undo: (() => unknown)[] = []
    // A real context underneath; the plugin only reads, provides and injects what is given here.
    const host = (fetch: unknown) => Object.assign(new Context(), {
      provide: (name: string, value: unknown) => { provided[name] = value },
      inject: (_names: string[], attach: (scope: unknown) => void) => attach({
        get: () => fetch === undefined ? undefined : { fetch },
        effect: (run: () => () => unknown) => { undo.push(run()) },
      }),
    })
    apply(host(undefined), config())
    expect(routes).toEqual([])
    apply(host({}), config())
    expect(routes).toEqual([])
    apply(host({ register: (route: typeof routes[number]) => { routes.push(route); return () => { routes.length = 0 } } }), config())
    expect(provided['visualizeBridge']).toBeInstanceOf(VisualizeBridge)
    expect(routes.map(route => [route.path, route.methods])).toEqual([[DATA_ROUTE_PATH, ['POST']], [MEDIA_ROUTE_PATH, ['POST']]])
    for (const route of routes) expect((await route.fetch(new Request('http://dsh.test/', { method: 'POST', body: '{}' }))).status).toBe(400)
    for (const stop of undo) stop()
    expect(routes).toEqual([])
  })
})
