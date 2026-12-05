/** Account-token reads of company systems, people, usage and model-request records for administrators. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { MuseAdminConsoleClient, MuseAdminError, museAdminFailure, type MuseAdminConsoleOptions } from '../src/admin-console.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const directories: string[] = []
const systems = { version: 2, at: 1,
  services: [{ id: 'gateway', name: '账号网关', state: 'running', since: 'Fri', restarts: 0, version: 'r36' }],
  routes: [{ provider: 'deepseek-official', requests: 3, people: 1, failed: 0, averageMs: 900 }] }
const people = { version: 2, at: 1, organizationAt: 3,
  members: [{ id: 'u1', name: '甲', department: '制作部', disabled: false, lead: ['u9'], phone: 'dropped' }] }
const usage = { version: 2, at: 1, range: '7d', ranges: [{ id: '7d', label: '7 天' }], kind: 'all', coverage: null, exportedAt: 2,
  scope: { role: 'lead', everyone: false },
  mediaConnected: true,
  totals: { tokens: { input: 900, output: 100, cacheRead: 600 }, chatCalls: 4,
    imageFen: 120, videoFen: 300, images: 3, videos: 1, unpriced: 0, totalFen: 420 },
  series: [{ dayStart: 0, tokens: 1000, image: 120, video: 300 }],
  people: [{ account: 'u1', name: '甲', department: '制作部', split: { image: 120, video: 300 }, totalFen: 420, tokens: 1000, calls: 4, images: 3, videos: 1, unpriced: 0 }],
  models: [{ kind: 'video', provider: 'jubian', model: 'seedance', fen: 300, count: 1, unit: '条', unpriced: 0 },
    { kind: 'language', provider: 'deepseek', model: 'deepseek-v4', tokens: 1000, count: 4, unit: '次' }] }
const records = { version: 2, at: 1, exportedAt: 2, range: 'today', next: '5.r1', priceVersion: 'p1', estimated: true,
  rows: [{ id: 'r1', startedAt: 5, account: 'u1', name: '甲', department: '制作部', provider: 'p', model: 'm', state: 'completed', httpStatus: 200,
    inputTokens: 1, cacheReadTokens: 0, outputTokens: 2, durationMs: 500, yuan: null }] }

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>
const urlOf = (input: RequestInfo | URL | undefined) =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : String(input)

async function fixture(reply: Reply, overrides: Partial<MuseAdminConsoleOptions> = {}, signedIn = true) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-admin-console-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'alice', cookie: `__Host-muse=${token}` })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => await reply(urlOf(input), init))
  const client = new MuseAdminConsoleClient({ baseUrl: origin, sessionFile, path: '/console/api', requestTimeoutMs: 60_000, fetcher,
    ...overrides })
  return { client, fetcher, sessionFile }
}

const code = async (promise: Promise<unknown>) => await promise.then(() => 'resolved', (error: unknown) => museAdminFailure(error).code)

it('reads every view with the account token, without an Origin, and drops fields it does not know', async () => {
  const replies: Record<string, unknown> = { systems, people, usage, records }
  const { client, fetcher } = await fixture(url => Response.json(replies[new URL(url).pathname.split('/').at(-1) ?? '']))
  expect((await client.systems()).services[0]?.name).toBe('账号网关')
  expect((await client.people()).members[0]).toEqual({ id: 'u1', name: '甲', department: '制作部', disabled: false, lead: ['u9'] })
  const read = await client.usage({ range: '7d' })
  expect(read.totals).toMatchObject({ tokens: { input: 900, output: 100, cacheRead: 600 }, totalFen: 420 })
  expect(read.people[0]).toMatchObject({ name: '甲', tokens: 1000, totalFen: 420 })
  expect(read.models.map(model => model.kind)).toEqual(['video', 'language'])
  expect(read).not.toHaveProperty('ranges')
  const page = await client.records({ range: 'today', limit: 20, status: 'failed', account: 'u1', before: '9.r2', model: '' })
  expect(page.next).toBe('5.r1')
  // Chat is not priced: a row carries tokens and no cost.
  expect(page.rows[0]).not.toHaveProperty('yuan')
  expect(page.rows[0]).not.toHaveProperty('account')
  expect(fetcher.mock.calls.map(([input]) => urlOf(input))).toEqual([
    `${origin}/console/api/systems`, `${origin}/console/api/people`,
    `${origin}/console/api/usage?range=7d`,
    `${origin}/console/api/records?range=today&limit=20&account=u1&status=failed&before=9.r2`,
  ])
  const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers)
  expect([headers.get('x-muse-account-token'), headers.get('origin'), headers.get('cookie')]).toEqual([token, null, null])
})

it('keeps the money ledger\'s spend by service and reads an unusable ledger as none', async () => {
  const ledger = { range: '7d', from: 0, to: 1, error: null, rows: [], focus: null,
    services: [{ key: 'chat', calls: 4, fen: 2345, held: 0, label: '语言模型' }, { key: 'image', calls: 3, fen: 120, held: 0, label: '生图' }] }
  const answers = [{ ...usage, ledger }, { ...usage, ledger: { error: '额度服务连不上，请稍后再试', services: [] } },
    { ...usage, ledger: { error: null, services: 'odd' } }]
  const { client } = await fixture(() => Response.json(answers.shift()))
  expect((await client.usage({ range: '7d' })).ledger).toEqual({ error: null, services: [{ key: 'chat', fen: 2345 }, { key: 'image', fen: 120 }] })
  expect((await client.usage({ range: '7d' })).ledger).toEqual({ error: '额度服务连不上，请稍后再试', services: [] })
  const odd = await client.usage({ range: '7d' })
  expect(odd.ledger).toBeUndefined()
  expect(odd.totals.totalFen).toBe(420)
})

it.each([[401, 'sign-in-required'], [403, 'administrator-required'], [404, 'console-unavailable'], [502, 'console-unavailable'], [500, 'unavailable']])(
  'maps HTTP %i to %s', async (status, expected) => {
    const { client } = await fixture(() => new Response('{}', { status, headers: { 'content-type': 'application/json' } }))
    expect(await code(client.systems())).toBe(expected)
  })

it('reports a missing login, an unreadable login file, odd replies, timeouts and disposal', async () => {
  expect(await code((await fixture(() => Response.json(systems), {}, false)).client.systems())).toBe('sign-in-required')
  const broken = await fixture(() => Response.json(systems))
  await writeFile(broken.sessionFile, '[]')
  expect(await code(broken.client.systems())).toBe('unavailable')
  const page = await fixture(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }))
  expect(await code(page.client.systems())).toBe('invalid-response')
  // The first console's answers (version 1) and its spend route are gone; such an answer is not understood.
  expect(await code((await fixture(() => Response.json({ ...systems, version: 1 }))).client.systems())).toBe('invalid-response')
  expect(await code((await fixture(() => Response.json({ ...systems, leaked: token }))).client.systems())).toBe('invalid-response')
  const hang = async (_url: string, init?: RequestInit) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
  })
  expect(await code((await fixture(hang, { requestTimeoutMs: 20 })).client.systems())).toBe('timeout')
  const disposed = await fixture(hang)
  const pending = code(disposed.client.systems())
  await vi.waitFor(() => { expect(disposed.fetcher).toHaveBeenCalledOnce() })
  disposed.client.dispose()
  expect(await pending).toBe('unavailable')
})

it('uses the global fetch when none is given', async () => {
  const { sessionFile } = await fixture(() => Response.json(systems))
  const global = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(systems))
  const client = new MuseAdminConsoleClient({ baseUrl: origin, sessionFile, path: '/console/api', requestTimeoutMs: 60_000 })
  expect((await client.systems()).routes[0]?.provider).toBe('deepseek-official')
  expect(global).toHaveBeenCalledOnce()
})

it('keeps coded failures and reads schema and unknown failures as fixed codes', () => {
  expect(museAdminFailure(new MuseAdminError('timeout')).code).toBe('timeout')
  expect(museAdminFailure(z.string().safeParse(1).error).code).toBe('invalid-response')
  expect(museAdminFailure(new Error('other')).code).toBe('unavailable')
})
