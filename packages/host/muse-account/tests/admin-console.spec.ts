/** Account-token reads of company systems, people, spend and generation records for administrators. */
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
const systems = { version: 1, at: 1, exportedAt: 2,
  services: [{ id: 'gateway', name: '账号网关', state: 'running', since: 'Fri', restarts: 0, version: 'r36' }],
  routes: [{ provider: 'deepseek-official', requests: 3, people: 1, failed: 0, averageMs: 900 }] }
const people = { version: 1, at: 1, organization: 'ready', departments: [{ id: 'd1', name: '制作部' }], total: 1, online: 1,
  members: [{ id: 'u1', name: '甲', department: '制作部', admin: true, disabled: false, requestsToday: 3, phone: 'dropped',
    devices: [{ name: '甲的电脑', role: 'local', platform: 'macOS', botStatus: 'running', mainBot: 'Muse', activeTasks: 0 }] }] }
const spend = { version: 1, at: 1, exportedAt: 2, range: '7d', group: 'person',
  totals: { requests: 2, people: 1, failed: 0, yuan: 1.5, unpricedRequests: 0 },
  days: [{ dayStart: 0, requests: 2, yuan: 1.5 }],
  ranking: [{ key: 'u1', label: '甲', sub: '制作部', requests: 2, yuan: 1.5 }], ranked: 1, estimated: true }
const records = { version: 1, at: 1, exportedAt: 2, range: 'today', next: '5.r1', rows: [{ id: 'r1', startedAt: 5, name: '甲',
  department: '制作部', provider: 'p', model: 'm', state: 'completed', httpStatus: 200, inputTokens: 1, cacheReadTokens: 0, outputTokens: 2, durationMs: 500, yuan: null }] }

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
  const replies: Record<string, unknown> = { systems, people, spend, records }
  const { client, fetcher } = await fixture(url => Response.json(replies[new URL(url).pathname.split('/').at(-1) ?? '']))
  expect((await client.systems()).services[0]?.name).toBe('账号网关')
  expect((await client.people()).members[0]).not.toHaveProperty('phone')
  expect((await client.spend({ range: '7d', group: 'person' })).ranking[0]?.label).toBe('甲')
  const page = await client.records({ range: 'today', limit: 20, status: 'failed', account: 'u1', before: '9.r2', model: '' })
  expect(page.next).toBe('5.r1')
  expect(fetcher.mock.calls.map(([input]) => urlOf(input))).toEqual([
    `${origin}/console/api/systems`, `${origin}/console/api/people`,
    `${origin}/console/api/spend?range=7d&group=person`,
    `${origin}/console/api/records?range=today&limit=20&account=u1&status=failed&before=9.r2`,
  ])
  const headers = new Headers(fetcher.mock.calls[0]?.[1]?.headers)
  expect([headers.get('x-muse-account-token'), headers.get('origin'), headers.get('cookie')]).toEqual([token, null, null])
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
  expect(await code((await fixture(() => Response.json({ ...systems, version: 2 }))).client.systems())).toBe('invalid-response')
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
  expect((await client.systems()).exportedAt).toBe(2)
  expect(global).toHaveBeenCalledOnce()
})

it('keeps coded failures and reads schema and unknown failures as fixed codes', () => {
  expect(museAdminFailure(new MuseAdminError('timeout')).code).toBe('timeout')
  expect(museAdminFailure(z.string().safeParse(1).error).code).toBe('invalid-response')
  expect(museAdminFailure(new Error('other')).code).toBe('unavailable')
})
