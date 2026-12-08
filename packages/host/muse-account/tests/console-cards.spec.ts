/** The card path uses the current user, the page's edit grant, and the saved task version. */

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Peer, type RemoteInvocation } from '@deepseek-ai/dsh-client-connection'
import { MuseConsoleCards } from '../src/console-cards.ts'
import { consolePageItems, consoleTaskRows } from '../src/console-card-data.ts'
import { writeMuseSession } from '../src/session.ts'
import type { MuseConsoleTaskUpdate } from '../src/types.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface PrincipalMap {
    'console-card-test-viewer': { readonly kind: 'console-card-test-viewer' }
  }
}

const baseUrl = 'https://muse.example'
const credential = 'test-account-session-3cH01_pH'
const token = 'test_action_token_f3c035'
let directory: string, sessionFile: string, cards: MuseConsoleCards, ctx: Context
const fetcher = vi.fn<typeof fetch>()
const json = (body: unknown): Response => Response.json(body)
const prepared = () => json({ state: 'prepared', ability: 'tasks.edit', token })
const done = () => json({ state: 'done', ability: 'tasks.edit', result: { version: 4 } })
const row = { id: 31, version: 3, title: '夜灯', stage: { name: '出片' }, note: '初稿', due: '2026-12-09', canEdit: true }
const tasks = (rows: unknown[] = [row]): Response => json({ version: 2, do: 'tasks.list', result: { rows } })
const call = (index: number): readonly [URL, RequestInit | undefined] => {
  const found = fetcher.mock.calls[index]
  if (!found || !(found[0] instanceof URL)) throw new Error('Expected Console request')
  return [found[0], found[1]]
}

async function signIn(username = 'editor'): Promise<void> {
  await writeMuseSession(sessionFile, { baseUrl, username, cookie: `__Host-muse=${credential}` })
}

async function loadUpdate(fields: MuseConsoleTaskUpdate['fields'] = { note: '复核通过', due: null }): Promise<MuseConsoleTaskUpdate> {
  fetcher.mockResolvedValueOnce(tasks())
  const card = await cards.consoleCard({ board: 'tasks', taskId: 31 })
  if (card.board !== 'tasks') throw new Error('Expected task table')
  return { viewer: card.viewer, id: row.id, version: row.version, fields }
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'muse-console-cards-'))
  sessionFile = join(directory, 'session.json')
  fetcher.mockReset()
  ctx = new Context()
  cards = new MuseConsoleCards(ctx, { baseUrl, sessionFile, fetcher, requestTimeoutMs: 1000 })
})

afterEach(async () => {
  await ctx.fiber.dispose()
  await rm(directory, { recursive: true, force: true })
})

it('uses the saved user on the same origin and emits only the fields shown by the card', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, internal: 'not in the card' }, { ...row, id: 99, title: '另一个任务' }]))
  const card = await cards.consoleCard({ board: 'tasks', taskId: 31 })
  expect(card).toMatchObject({
    board: 'tasks', pageUrl: `${baseUrl}/console/tasks?open=31#t31`, total: 1,
    rows: [{ id: 31, version: 3, title: '夜灯', stage: '出片', due: '2026-12-09', note: '初稿', canEdit: true }],
  })
  expect(card).not.toHaveProperty('rows.0.internal')
  const [url, init] = call(0)
  expect(url.href).toBe(`${baseUrl}/console/api/muse/abilities/tasks.list`)
  expect(init?.redirect).toBe('manual')
  const headers = new Headers(init?.headers)
  expect(headers.get('x-muse-account-token')).toBe(credential)
  expect(headers.has('origin')).toBe(false)
  expect(headers.has('cookie')).toBe(false)
  expect(JSON.stringify(card)).not.toContain(credential)
})

it('uses Node fetch to reach the account origin without browser credentials or headers', async () => {
  const observed = Promise.withResolvers<{ path: string | undefined; token: string | string[] | undefined; origin: string | undefined }>()
  const server = createServer((request, response) => {
    observed.resolve({ path: request.url, token: request.headers['x-muse-account-token'], origin: request.headers.origin })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ version: 2, do: 'tasks.list', result: { rows: [row] } }))
  })
  const scope = new Context()
  try {
    const listening = once(server, 'listening')
    server.listen(0, '127.0.0.1')
    await listening
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing Console fixture port')
    const origin = `http://127.0.0.1:${address.port}`
    await writeMuseSession(sessionFile, { baseUrl: origin, username: 'editor', cookie: `__Host-muse=${credential}` })
    const transport = new MuseConsoleCards(scope, { baseUrl: origin, sessionFile, requestTimeoutMs: 10_000 })
    await expect(transport.consoleCard({ board: 'tasks' })).resolves.toMatchObject({ rows: [{ id: row.id }] })
    await expect(observed.promise).resolves.toEqual({
      path: '/console/api/muse/abilities/tasks.list', token: credential, origin: undefined,
    })
  } finally {
    await scope.fiber.dispose()
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      await closed
    }
  }
})

it('loads a bounded current list from each Console ability', async () => {
  await signIn()
  const table = [
    ['candidates', 'tasks.candidates', { lines: { A: [{ title: '候选' }] } }, '候选'],
    ['scripts', 'scripts.list', { rows: [{ title: '剧本' }] }, '剧本'],
    ['projects', 'projects.list', { projects: [{ name: '项目' }] }, '项目'],
    ['usage', 'usage.person', { person: { name: '账号' }, status: { usedFen: 200 } }, '账号'],
    ['quota', 'quota.view', { view: 'lead', rows: [{ name: '账号', usedFen: 200, quotaFen: 1000 }] }, '账号'],
    ['records', 'records.list', { rows: [{ model: '视频模型', state: 'completed' }] }, '视频模型'],
    ['feedback', 'feedback.list', { items: [{ title: '建议' }] }, '建议'],
  ] as const
  for (const [index, [board, ability, result, label]] of table.entries()) {
    fetcher.mockResolvedValueOnce(json({ version: 2, do: ability, result }))
    await expect(cards.consoleCard({ board })).resolves.toMatchObject({ board, items: [{ label }] })
    expect(call(index)[0].pathname).toBe(`/console/api/muse/abilities/${ability}`)
  }
})

it('keeps the newest five visible rows while reporting the full task count', async () => {
  await signIn()
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...row, id: i + 1, note: null, title: `夜灯 ${i + 1}` }))
  fetcher.mockResolvedValueOnce(tasks(rows))
  const card = await cards.consoleCard({ board: 'tasks', query: '夜灯' })
  if (card.board !== 'tasks') throw new Error('Expected task table')
  expect(card.total).toBe(7)
  expect(card.rows.map(item => item.id)).toEqual([7, 6, 5, 4, 3])
  expect(card.rows[0]?.note).toBe('')
  expect(consoleTaskRows({ rows: [row, { ...row, title: '并列的任务' }] })).toHaveLength(2)
})

it('displays recorded project spend and names generation models under their projects', () => {
  expect(consolePageItems('projects', { projects: [{ name: '初稿', fen: 205 }] })).toEqual([{ label: '初稿', detail: '¥2.05' }])
  expect(consolePageItems('records', { rows: [{ model: 'Render', project: '夜灯', state: 'completed' }] }))
    .toEqual([{ label: '夜灯 · Render', detail: 'completed' }])
})

it('summarizes quota contracts without converting an unknown wallet into a zero balance', () => {
  const holder = { name: '组员', usedFen: 200, quotaFen: null }
  expect(consolePageItems('quota', { groups: [{ members: [holder] }], others: [{ ...holder, name: '组外', quotaFen: 800 }] }))
    .toEqual([{ label: '组员', detail: '¥2.00' }, { label: '组外', detail: '¥2.00 / ¥8.00' }])
  expect(consolePageItems('quota', { people: [
    { name: '未分配', leftFen: null, receivedFen: null, label: '无额度' },
    { name: '已领取', leftFen: -100, receivedFen: 1000 },
    { name: '未知额度', leftFen: 0, receivedFen: null },
  ] })).toEqual([
    { label: '未分配', detail: '无额度' }, { label: '已领取', detail: '-¥1.00 / ¥10.00' }, { label: '未知额度' },
  ])
})

it('shows separate ledger services and handles older usage replies with optional totals', () => {
  const person = { name: '本人' }
  expect(consolePageItems('usage', { person, ledger: { error: null, services: [{ label: '文本', fen: 79 }, { label: '视频' }] } }))
    .toEqual([{ label: '文本', detail: '¥0.79' }, { label: '视频' }])
  expect(consolePageItems('usage', { person, totals: { fen: 200 } })).toEqual([{ label: '本人', detail: '¥2.00' }])
  expect(consolePageItems('usage', { person, totals: { costFen: 349 }, ledger: { error: null, services: [] } }))
    .toEqual([{ label: '本人', detail: '¥3.49' }])
  expect(consolePageItems('usage', { person, ledger: { error: 'unavailable', services: [] } })).toEqual([{ label: '本人' }])
})

it('sends library and candidate searches to the Console and matches both names of a renamed task', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(json({ version: 2, do: 'scripts.list', result: { rows: [{ title: '查询到的剧本' }] } }))
    .mockResolvedValueOnce(json({ version: 2, do: 'tasks.candidates', result: { lines: { A: [{ title: '夜灯续篇' }] } } }))
    .mockResolvedValueOnce(tasks([{ ...row, rename: '山灯' }, { ...row, id: 19, title: '山雪' }]))
    .mockResolvedValueOnce(tasks([{ ...row, rename: '山灯' }]))
  await expect(cards.consoleCard({ board: 'scripts', query: '作者' })).resolves.toMatchObject({ items: [{ label: '查询到的剧本' }] })
  await expect(cards.consoleCard({ board: 'candidates', query: '夜灯' })).resolves.toMatchObject({ items: [{ label: '夜灯续篇' }] })
  await expect(cards.consoleCard({ board: 'tasks', query: '夜灯' })).resolves.toMatchObject({ rows: [{ title: '夜灯 · 山灯' }] })
  await expect(cards.consoleCard({ board: 'tasks', query: '山灯' })).resolves.toMatchObject({ rows: [{ title: '夜灯 · 山灯' }] })
  expect(call(0)[0].searchParams.get('q')).toBe('作者')
  expect(call(1)[0].searchParams.get('query')).toBe('夜灯')
})

it('keeps tasks read-only when the Console does not issue the edit capability', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, canEdit: undefined }]))
  await expect(cards.consoleCard({ board: 'tasks' })).resolves.toMatchObject({ rows: [{ canEdit: false }] })
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks([{ ...row, canEdit: false }]))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/forbidden' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('prepares exactly the explicit fields and commits the one-time plan', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(done())
  await expect(cards.saveConsoleTask(update)).resolves.toEqual({ version: 4 })
  const [prepareUrl, prepareInit] = call(2)
  const [commitUrl, commitInit] = call(3)
  expect(prepareUrl.pathname).toBe('/console/api/muse/prepare')
  expect(prepareInit?.body).toBe(JSON.stringify({ ability: 'tasks.edit', id: 31, version: 3, fields: update.fields }))
  expect(commitUrl.pathname).toBe('/console/api/muse/commit')
  expect(commitInit?.body).toBe(JSON.stringify({ token }))
})

it('does not prepare an invisible row or a row that changed since the card read it', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks([])).mockResolvedValueOnce(tasks([{ ...row, version: 4 }]))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/forbidden' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/conflict' })
  expect(fetcher).toHaveBeenCalledTimes(3)
})

it('reports a stale commit and never retries an ambiguous commit', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockRejectedValueOnce(new Error('lost response'))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/conflict' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unconfirmed' })
  expect(fetcher).toHaveBeenCalledTimes(7)
})

it('keeps an old card from writing after account replacement', async () => {
  await signIn()
  const update = await loadUpdate()
  await signIn('next-editor')
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/account-changed' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('discards a read that finishes after the login changes', async () => {
  await signIn()
  fetcher.mockImplementationOnce(async () => {
    await signIn('next-editor')
    return tasks()
  })
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/account-changed' })
})

it('refuses unsigned requests and a Console redirect', async () => {
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/sign-in-required' })
  expect(fetcher).not.toHaveBeenCalled()
  await signIn()
  fetcher.mockResolvedValueOnce(Response.redirect('https://other.example/tasks'))
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/unavailable' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('refuses to use the Host account for a shared conversation peer', async () => {
  await signIn()
  const peer = new Peer(ctx, { principal: { kind: 'console-card-test-viewer' } })
  try {
    const invocation: RemoteInvocation = {
      request: { namespace: 'museConsoleCards', method: 'consoleCard', args: {} },
      service: 'museConsoleCards', peer, signal: peer.signal,
      uplink: <In>(): AsyncIterable<In> => ({
        [Symbol.asyncIterator]: () => ({ next: () => Promise.resolve({ done: true, value: undefined }) }),
      }),
    }
    const scoped: unknown = ctx.extend({ invocation }).get('museConsoleCards')
    if (!(scoped instanceof MuseConsoleCards)) throw new Error('Missing Console service')
    await expect(scoped.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/forbidden' })
    expect(fetcher).not.toHaveBeenCalled()
  } finally { await peer.dispose() }
})

it.each([
  [400, 'invalid'], [401, 'sign-in-required'], [403, 'forbidden'], [404, 'forbidden'], [503, 'unavailable'],
] as const)('maps upstream HTTP %s to %s without returning detail', async (status, code) => {
  await signIn()
  fetcher.mockResolvedValueOnce(Response.json({ private: 'upstream detail' }, { status }))
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: `muse-console/${code}` })
})

it('validates inputs before making any network request', async () => {
  await signIn()
  const { viewer, id, version } = await loadUpdate()
  fetcher.mockClear()
  await expect(cards.consoleCard({ board: 'projects', taskId: id })).rejects.toMatchObject({ code: 'muse-console/invalid' })
  for (const fields of [{}, { note: '字'.repeat(501) }, { due: 'tomorrow' }]) {
    await expect(cards.saveConsoleTask({ viewer, id, version, fields })).rejects.toMatchObject({ code: 'muse-console/invalid' })
  }
  expect(fetcher).not.toHaveBeenCalled()
})

it('treats an unreadable saved login as unavailable and discards an interrupted identity check', async () => {
  await writeFile(sessionFile, '{broken')
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/unavailable' })
  expect(fetcher).not.toHaveBeenCalled()
  await signIn()
  fetcher.mockImplementationOnce(async () => {
    await writeFile(sessionFile, '{broken')
    return tasks()
  })
  await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({ code: 'muse-console/account-changed' })
})

it('declines unexpected replies and never forwards the credential from an echoed response', async () => {
  await signIn()
  fetcher.mockResolvedValueOnce(new Response('not JSON'))
    .mockResolvedValueOnce(new Response(new Uint8Array([123, 125])))
    .mockResolvedValueOnce(new Response(null, { headers: { 'content-type': 'application/json' } }))
    .mockResolvedValueOnce(json({ version: 1, do: 'tasks.list', result: { rows: [row] } }))
    .mockResolvedValueOnce(tasks([{ id: row.id }]))
    .mockResolvedValueOnce(tasks([{ ...row, note: credential }]))
    .mockResolvedValueOnce(new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers: { 'content-type': 'application/json' } }))
  for (let response = 0; response < 7; response++) {
    await expect(cards.consoleCard({ board: 'tasks' })).rejects.toMatchObject({
      code: 'muse-console/unavailable', message: 'Muse Console: unavailable',
    })
  }
})

it('does not issue invalid plans and reports ambiguous write acknowledgements without retrying', async () => {
  await signIn()
  const update = await loadUpdate()
  fetcher.mockResolvedValueOnce(tasks([{ id: row.id }]))
    .mockResolvedValueOnce(tasks()).mockResolvedValueOnce(json({ state: 'prepared', token: 'bad plan' }))
    .mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(json({ state: 'unknown' }))
    .mockResolvedValueOnce(tasks()).mockResolvedValueOnce(prepared()).mockResolvedValueOnce(new Response(null, { status: 500 }))
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unavailable' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unavailable' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unconfirmed' })
  await expect(cards.saveConsoleTask(update)).rejects.toMatchObject({ code: 'muse-console/unconfirmed' })
  expect(fetcher).toHaveBeenCalledTimes(10)
})
