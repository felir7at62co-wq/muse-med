/** The console's Muse interface on this computer: the ability list, a two-step change, and the token never leaving. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleClient, MuseConsoleError, museConsoleFailure, type MuseConsoleOptions } from '../src/console.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>
const urlOf = (input: RequestInfo | URL | undefined): string =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : input ?? ''
/** The text body a request was sent with; the client sends JSON as a string. */
const bodyOf = (init: RequestInit | undefined): string => {
  expect(typeof init?.body).toBe('string')
  return init?.body as string
}

async function fixture(reply: Reply, overrides: Partial<MuseConsoleOptions> = {}, signedIn = true) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-console-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => await reply(urlOf(input), init))
  const client = new MuseConsoleClient({ baseUrl: origin, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000, fetcher, ...overrides })
  return { client, fetcher, sessionFile }
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json; charset=utf-8' } })

const abilities = { version: 2, at: 1, me: { id: 'u1', name: '甲', role: 'admin' }, abilities: [
  { name: 'feedback.list', kind: 'read', title: '意见箱：列表', summary: '列意见', available: true, asker: 'account', args: { status: '状态' } },
  { name: 'feedback.handle', kind: 'change', title: '意见箱：处理', summary: '处理意见', available: true, asker: 'owner', confirm: 'card' },
  { name: 'feedback.submit', kind: 'read', title: '提交', summary: '已有工具', available: false, reason: '由桌面现有的 muse_feedback_* 工具提供。' },
] }

it('reads the ability list with the account token and never puts the token in a result', async () => {
  const { client, fetcher } = await fixture(() => json(abilities))
  await expect(client.abilities()).resolves.toMatchObject({ me: { role: 'admin' } })
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(urlOf(url)).toBe(`${origin}/console/api/muse/abilities`)
  expect((init?.headers as Record<string, string>)['x-muse-account-token']).toBe(token)
  expect(JSON.stringify(await client.abilities())).not.toContain(token)
})

it('sends one read ability with its arguments in the query, numbers and booleans included', async () => {
  const { client, fetcher } = await fixture(url => url.includes('/abilities/feedback.list')
    ? json({ version: 2, at: 1, do: 'feedback.list', result: { items: [], total: 0, next: null } })
    : json({ state: 'failed', error: 'not_found' }, 404))
  await expect(client.ability('feedback.list', { status: 'unresolved', limit: 30, mine: true }))
    .resolves.toMatchObject({ do: 'feedback.list', result: { total: 0 } })
  const [url] = fetcher.mock.calls[0] ?? []
  expect(urlOf(url)).toContain('/console/api/muse/abilities/feedback.list?')
  expect(urlOf(url)).toContain('status=unresolved')
  expect(urlOf(url)).toContain('limit=30')
  expect(urlOf(url)).toContain('mine=true')
  // The Bot the Bot team names for the session goes as a label, so the console knows a grading Bot.
  await client.ability('feedback.list', {}, { bot: { id: 'bot-grader', name: '阅卷' } })
  const [, labelled] = fetcher.mock.calls[1] ?? []
  expect((labelled?.headers as Record<string, string>)['x-muse-bot-id']).toBe('bot-grader')
  expect((fetcher.mock.calls[0]?.[1]?.headers as Record<string, string>)['x-muse-bot-id']).toBeUndefined()
})

it('streams the records export as CSV bytes, and refuses an answer that is not one', async () => {
  const { client, fetcher } = await fixture(url => url.includes('/records/csv')
    ? new Response('时间,人\n甲\n', { headers: { 'content-type': 'text/csv; charset=utf-8' } })
    : new Response(JSON.stringify({ state: 'done' }), { headers: { 'content-type': 'application/json' } }))
  const file = await client.recordsCsv({ range: 'today', limit: undefined, person: null })
  expect(await new Response(file.body).text()).toBe('时间,人\n甲\n')
  const [url, init] = fetcher.mock.calls[0] ?? []
  // The whole file is taken as a body, never read into the answer, and the token still travels only in the header.
  expect(urlOf(url)).toBe(`${origin}/console/api/records/csv?range=today`)
  expect((init?.headers as Record<string, string>).accept).toBe('text/csv')
  expect((init?.headers as Record<string, string>)['x-muse-account-token']).toBe(token)
  const wrong = await fixture(() => new Response('{}', { headers: { 'content-type': 'application/json' } }))
  await expect(wrong.client.recordsCsv({})).rejects.toMatchObject({ code: 'invalid-response' })
})

it('prepares a change, keeps the card text, then performs exactly that plan', async () => {
  const { client, fetcher } = await fixture((url) => {
    if (url.endsWith('/muse/prepare')) return json({ state: 'prepared', token: 'plan-1', ability: 'feedback.handle',
      card: '处理意见：导出太慢\n状态：new → resolved', expiresInMs: 600_000 })
    if (url.endsWith('/muse/commit')) return json({ state: 'done', at: 2, ability: 'feedback.handle', result: { id: 'a'.repeat(32) } })
    return json({})
  })
  const prepared = await client.prepare('feedback.handle', { id: 'a'.repeat(32), status: 'resolved', reply: '修好了' })
  expect(prepared.card).toContain('导出太慢')
  const [, prepareInit] = fetcher.mock.calls[0] ?? []
  expect(prepareInit?.method).toBe('POST')
  expect(JSON.parse(bodyOf(prepareInit))).toEqual({ ability: 'feedback.handle', id: 'a'.repeat(32), status: 'resolved', reply: '修好了' })
  await expect(client.commit('plan-1')).resolves.toMatchObject({ state: 'done' })
  const [commitUrl, commitInit] = fetcher.mock.calls[1] ?? []
  expect(urlOf(commitUrl)).toBe(`${origin}/console/api/muse/commit`)
  expect(JSON.parse(bodyOf(commitInit))).toEqual({ token: 'plan-1' })
})

it('reads the console\'s own failure code and says a stale version was stale', async () => {
  const { client } = await fixture(() => json({ error: 'conflict' }, 409))
  await expect(client.commit('plan-1')).rejects.toMatchObject({ code: 'conflict' })
  const none = await fixture(() => json({ error: 'forbidden' }, 403))
  await expect(none.client.abilities()).rejects.toMatchObject({ code: 'forbidden' })
  // Bad parameters are the person's to change, not an answer Muse could not read.
  const bad = await fixture(() => json({ error: 'invalid' }, 400))
  await expect(bad.client.prepare('feedback.handle', { id: 'x' })).rejects.toMatchObject({ code: 'invalid' })
})

it('asks a signed-in person: no saved sign-in is its own failure', async () => {
  const { client, fetcher } = await fixture(() => json(abilities), {}, false)
  await expect(client.abilities()).rejects.toMatchObject({ code: 'sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('refuses a reply that carries the token, and a non-JSON answer', async () => {
  const leaked = await fixture(() => json({ ...abilities, echo: token }))
  await expect(leaked.client.abilities()).rejects.toMatchObject({ code: 'invalid-response' })
  const html = await fixture(() => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  await expect(html.client.abilities()).rejects.toMatchObject({ code: 'invalid-response' })
})

it('refuses a reply that is not the shape the console promises', async () => {
  const { client } = await fixture(() => json({ version: 2, at: 1, me: { id: 'u1' }, abilities: [] }))
  await expect(client.abilities()).rejects.toBeInstanceOf(Error)
  await expect(client.abilities()).rejects.not.toBeInstanceOf(MuseConsoleError)
})

it('maps failures for the person, keeping the client\'s own categories', async () => {
  expect(museConsoleFailure(new MuseConsoleError('conflict')).code).toBe('conflict')
  expect(museConsoleFailure(new Error('boom')).code).toBe('unavailable')
  const invalid = await fixture(() => json({ abilities: [] }))
  expect((await invalid.client.abilities().catch(museConsoleFailure))).toMatchObject({ code: 'invalid-response' })
})

it('sets the declared CSV size and sends the saved account through the default HTTP transport', async () => {
  const { sessionFile, fetcher } = await fixture(url => url.endsWith('/csv')
    ? new Response('a,b\n', { headers: { 'content-type': 'text/csv', 'content-length': '4' } })
    : json(abilities))
  vi.stubGlobal('fetch', fetcher)
  const client = new MuseConsoleClient({ baseUrl: origin, sessionFile, consolePath: '/console/api', requestTimeoutMs: 60_000 })
  expect(await client.abilities()).toMatchObject({ me: { role: 'admin' } })
  const records = await client.recordsCsv({})
  expect(records.declared).toBe(4)
  expect(await new Response(records.body).text()).toBe('a,b\n')
  expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('x-muse-account-token')).toBe(token)
})

it.each([403, 200])('handles a stream cancellation failure for a refused CSV with status %i', async (status) => {
  const cancel = vi.fn(() => { throw new Error('Stream already interrupted') })
  const { client } = await fixture(() => new Response(new ReadableStream({ cancel }), {
    status, headers: { 'content-type': 'text/html' },
  }))
  await expect(client.recordsCsv({})).rejects.toMatchObject({ code: status === 403 ? 'forbidden' : 'invalid-response' })
  expect(cancel).toHaveBeenCalledTimes(1)
})

it('reports a CSV response with no body as unavailable', async () => {
  const { client } = await fixture(() => new Response(null, { status: 204 }))
  await expect(client.recordsCsv({})).rejects.toMatchObject({ code: 'unavailable' })
})

it.each(['TimeoutError', 'TypeError'])('reports a CSV transport failure named %s', async (name) => {
  const { client } = await fixture(() => { throw Object.assign(new Error('private transport detail'), { name }) })
  await expect(client.recordsCsv({})).rejects.toMatchObject({ code: name === 'TimeoutError' ? 'timeout' : 'unavailable', reason: undefined })
})

it.each([
  { status: 401, code: 'sign-in-required' },
  { status: 429, code: 'rate-limited' },
  { status: 501, code: 'unavailable' },
])('preserves status $status when a console refusal has no JSON body', async ({ status, code }) => {
  const { client } = await fixture(() => new Response('private gateway error text', { status }))
  await expect(client.abilities()).rejects.toMatchObject({ code, reason: undefined })
})

it('keeps a missing-page error when the refusal stream is interrupted', async () => {
  const { client } = await fixture(() => new Response(new ReadableStream({
    pull: (stream) => { stream.error(new Error('Connection closed before the body arrived')) },
  }), { status: 404 }))
  await expect(client.abilities()).rejects.toMatchObject({ code: 'not-found', reason: undefined })
})

it('does not expose credentials inside a syntactically valid refusal code', async () => {
  const { client, sessionFile } = await fixture(() => json({ error: 'bad_testcredential' }, 400))
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: '__Host-muse=testcredential' })
  const failure = await client.abilities().catch(museConsoleFailure)
  expect(failure).toMatchObject({ code: 'unavailable', reason: undefined })
  expect(JSON.stringify(failure)).not.toContain('testcredential')
})

it('reports locally unreadable account state before contacting the console', async () => {
  const { client, fetcher, sessionFile } = await fixture(() => json(abilities))
  await writeFile(sessionFile, '{')
  await expect(client.abilities()).rejects.toMatchObject({ code: 'unavailable' })
  expect(fetcher).not.toHaveBeenCalled()
})

it.each(['timeout', 'dispose'] as const)('ends a pending JSON request on %s', async (which) => {
  const timer = new AbortController()
  const entered = Promise.withResolvers<undefined>()
  const { client } = await fixture(async (_url, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error('Console response aborted')) }, { once: true })
    entered.resolve(undefined)
  }))
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timer.signal)
  const request = expect(client.abilities()).rejects.toMatchObject({ code: which === 'timeout' ? 'timeout' : 'unavailable' })
  await entered.promise
  if (which === 'timeout') timer.abort()
  else client.dispose()
  await request
})

it('posts a project asset card with the account token at the console asset route', async () => {
  const { client, fetcher } = await fixture(() => json({ saved: true }))
  const card = { project: '春山', items: [{ id: 'a1', name: '远山', category: 'character' }] }
  await expect(client.putAssetCard(card)).resolves.toBeUndefined()
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(urlOf(url)).toBe(`${origin}/console/api/asset-cards`)
  expect(init?.method).toBe('POST')
  expect(JSON.parse(bodyOf(init))).toEqual(card)
  expect(new Headers(init?.headers).get('x-muse-account-token')).toBe(token)
})

it('refuses a reply that simply is not JSON, without hanging', async () => {
  const { client } = await fixture(() => new Response('not json', { status: 200, headers: { 'content-type': 'application/json; charset=utf-8' } }))
  await expect(client.abilities()).rejects.toMatchObject({ code: 'invalid-response' })
})

it('hands a script in to the library at the scripts route, as JSON with the account token', async () => {
  const stored = { version: 2, at: 3, script: { id: 41, version: 1, created: true, kind: 'refine', parent: { scriptId: 7, version: 2, inferred: false }, claimed: false } }
  const { client, fetcher } = await fixture(() => json(stored, 201))
  const body = { title: '剧名', kind: 'refine' as const, episodes: [{ order: 1, content: '第一集' }], parent: { scriptId: 7, version: 2 } }
  await expect(client.handIn(body)).resolves.toEqual(stored.script)
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(urlOf(url)).toBe(`${origin}/console/api/scripts`)
  expect(init?.method).toBe('POST')
  expect(new Headers(init?.headers).get('x-muse-account-token')).toBe(token)
  expect(new Headers(init?.headers).get('content-type')).toBe('application/json')
  expect(JSON.parse(bodyOf(init))).toEqual(body)
  // The library's field refusals are the person's to change; its 409s keep their own code.
  const bad = await fixture(() => json({ error: 'invalid_episodes' }, 400))
  await expect(bad.client.handIn(body)).rejects.toMatchObject({ code: 'invalid', reason: 'invalid_episodes' })
  const locked = await fixture(() => json({ error: 'final_locked' }, 409))
  await expect(locked.client.handIn(body)).rejects.toMatchObject({ code: 'conflict', reason: 'final_locked' })
})

it('appends a release row at the releases route and reads every page of this account\'s rows', async () => {
  const row = { id: 'r-1a2b3c4d', at: '2026-11-30T10:00:00+08:00', action: 'grant', scope: 'transcribe', episodes: [[1, 12]], by: { kind: 'bot', name: '主编1' } }
  const { client, fetcher } = await fixture((url, init) => {
    if (init?.method === 'POST') return json({ row: { ...JSON.parse(bodyOf(init)) as object, seq: 7, account: 'u1', receivedAt: '2026-11-30T02:00:01Z' } }, 201)
    return url.includes('since=7') ? json({ rows: [{ ...row, id: 'x-2', action: 'revoke', seq: 8 }], next: null }) : json({ rows: [{ ...row, seq: 7 }], next: 7 })
  })
  await expect(client.appendRelease(row)).resolves.toMatchObject({ id: 'r-1a2b3c4d', seq: 7, account: 'u1', episodes: [[1, 12]] })
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(urlOf(url)).toBe(`${origin}/console/api/releases`)
  expect(JSON.parse(bodyOf(init))).toEqual(row)
  expect((await client.releases()).next).toBe(7)
  expect((await client.releases(7)).rows.map(found => found.id)).toEqual(['x-2'])
  expect(urlOf(fetcher.mock.calls.at(-1)?.[0])).toBe(`${origin}/console/api/releases?since=7`)
})

it('reads an id already kept with other fields as a conflict, and an answer without a row as invalid', async () => {
  const taken = await fixture(() => json({ error: 'id_taken' }, 409))
  await expect(taken.client.appendRelease({ id: 'r-1', action: 'grant', scope: 'transcribe' })).rejects.toMatchObject({ code: 'conflict' })
  const unknown = await fixture(() => json({ error: 'unknown_field', field: 'extra' }, 400))
  await expect(unknown.client.appendRelease({ id: 'r-1', action: 'grant', scope: 'transcribe', extra: 1 })).rejects.toMatchObject({ code: 'invalid', reason: 'unknown_field' })
  const empty = await fixture(() => json({ rows: 'none' }))
  await expect(empty.client.releases()).rejects.toThrow()
})
