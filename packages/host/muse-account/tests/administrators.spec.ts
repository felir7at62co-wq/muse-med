/** Full administrator grants and removals through the account gateway with the saved account token. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { MuseAdministratorsClient, museAdministratorFailure, type MuseAdministratorsOptions } from '../src/administrators.ts'
import { writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const token = 'T'.repeat(43)
const directories: string[] = []
const owner = 'a'.repeat(16), li = 'b'.repeat(16)
const listed = { version: 1, self: owner, ownerId: owner, available: true, administrators: [{ id: owner, name: '主人' }] }
const prepared = { version: 1, confirmation: 'c'.repeat(48), expiresAt: 120_000, to: true,
  account: { id: li, name: '李保刚', admin: false, disabled: false, createdAt: '2026-10-12T02:00:00.000Z', lastLoginAt: null, departments: ['公司 / 制作部'], phone: 'dropped' } }

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

type Reply = (url: string, init?: RequestInit) => Response | Promise<Response>
const urlOf = (input: RequestInfo | URL | undefined) =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : String(input)

async function fixture(reply: Reply, overrides: Partial<MuseAdministratorsOptions> = {}, signedIn = true) {
  const directory = await mkdtemp(join(tmpdir(), 'muse-administrators-'))
  directories.push(directory)
  const sessionFile = join(directory, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'owner', cookie: `__Host-muse=${token}` })
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => await reply(urlOf(input), init))
  const client = new MuseAdministratorsClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 60_000, fetcher, ...overrides })
  return { client, fetcher, sessionFile }
}

const code = async (promise: Promise<unknown>) => await promise.then(() => 'resolved', (error: unknown) => museAdministratorFailure(error).code)

it('lists, prepares and confirms with the account token as a Bearer credential and drops fields it does not know', async () => {
  const replies: Record<string, unknown> = {
    administrators: listed, prepare: prepared, confirm: { version: 1, account: { id: li, admin: true } },
  }
  const { client, fetcher } = await fixture(url => Response.json(replies[new URL(url).pathname.split('/').at(-1) ?? '']))
  expect(await client.list()).toEqual({ self: owner, ownerId: owner, available: true, administrators: [{ id: owner, name: '主人' }] })
  const confirmation = await client.prepare({ id: li, admin: true, expected: false })
  expect(confirmation.account).not.toHaveProperty('phone')
  expect(confirmation.account.departments).toEqual(['公司 / 制作部'])
  expect(await client.confirm({ confirmation: confirmation.confirmation, password: 'secret' })).toEqual({ id: li, admin: true })
  const calls = fetcher.mock.calls.map(([input, init]) => ({
    url: urlOf(input), method: init?.method, headers: init?.headers as Record<string, string>, body: init?.body as string | undefined,
  }))
  expect(calls.map(call => [call.method, call.url])).toEqual([
    ['GET', `${origin}/api/muse/administrators`], ['POST', `${origin}/api/muse/administrators/prepare`], ['POST', `${origin}/api/muse/administrators/confirm`],
  ])
  for (const call of calls) {
    expect(call.headers.authorization).toBe(`Bearer ${token}`)
    expect(call.headers).not.toHaveProperty('cookie')
  }
  expect(calls[0]?.headers).not.toHaveProperty('origin')
  expect(calls[1]?.headers.origin).toBe(origin)
  expect(JSON.parse(calls[1]?.body ?? '')).toEqual({ id: li, admin: true, expected: false })
  expect(JSON.parse(calls[2]?.body ?? '')).toEqual({ confirmation: 'c'.repeat(48), password: 'secret' })
})

it('turns gateway refusals into fixed codes and never passes their bodies on', async () => {
  const refuse = (status: number, gatewayCode: string) => async () => (await fixture(() => Response.json({ error: { code: gatewayCode, detail: 'x' } }, { status }))).client
  const cases: [number, string, string][] = [
    [401, 'account_session_expired', 'sign-in-required'], [403, 'host_token_required', 'administrator-required'],
    [403, 'administrator_required', 'administrator-required'], [503, 'not_configured', 'not-configured'],
    [401, 'password_incorrect', 'password-incorrect'], [429, 'password_locked', 'password-locked'],
    [409, 'confirmation_expired', 'confirmation-expired'], [409, 'role_changed', 'role-changed'], [409, 'own_role', 'own-role'],
    [409, 'owner_protected', 'owner-protected'], [409, 'last_administrator', 'last-administrator'],
    [409, 'feishu_company_required', 'company-sign-in-required'], [409, 'account_disabled', 'account-disabled'],
    [404, 'account_not_found', 'account-not-found'], [503, 'record_unavailable', 'record-unavailable'], [429, 'rate_limited', 'rate-limited'],
    [500, 'something_new', 'unavailable'],
  ]
  for (const [status, gatewayCode, expected] of cases) {
    const client = await refuse(status, gatewayCode)()
    expect(await code(client.confirm({ confirmation: 'c'.repeat(48), password: 'secret' }))).toBe(expected)
  }
})

it('refuses without a saved login, on a reply that is not JSON, that echoes the token or that does not match', async () => {
  expect(await code((await fixture(() => Response.json(listed), {}, false)).client.list())).toBe('sign-in-required')
  expect(await code((await fixture(() => new Response('<html>', { headers: { 'content-type': 'text/html' } }))).client.list())).toBe('invalid-response')
  expect(await code((await fixture(() => new Response('<html>', { status: 502, headers: { 'content-type': 'text/html' } }))).client.list())).toBe('unavailable')
  expect(await code((await fixture(() => Response.json({ ...listed, self: token }))).client.list())).toBe('invalid-response')
  expect(await code((await fixture(() => Response.json({ ...listed, available: 'yes' }))).client.list())).toBe('invalid-response')
  expect(await code((await fixture(() => { throw new TypeError('network down') })).client.list())).toBe('unavailable')
})

it('reports a corrupt stored session and a non-JSON sign-in response distinctly', async () => {
  const { client, fetcher, sessionFile } = await fixture(() => new Response('Sign in', { status: 401 }))
  expect(await code(client.list())).toBe('sign-in-required')
  fetcher.mockResolvedValueOnce(Response.json({ message: 'Service unavailable' }, { status: 503 }))
  expect(await code(client.list())).toBe('unavailable')
  await writeFile(sessionFile, '{')
  expect(await code(client.list())).toBe('unavailable')
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(museAdministratorFailure(new Error('Internal failure')).code).toBe('unavailable')
})

it('uses platform fetch when no adapter is supplied', async () => {
  const { fetcher, sessionFile } = await fixture(() => Response.json(listed))
  vi.stubGlobal('fetch', fetcher)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const client = new MuseAdministratorsClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 1000 })
  await expect(client.list()).resolves.toMatchObject({ self: owner })
  expect(fetcher).toHaveBeenCalledOnce()
})

it('stops at its deadline and when disposed', async () => {
  const hang: Reply = async (_url, init) => await new Promise((_resolve, reject) => {
    const stopped = () => { reject(new Error('aborted')) }
    if (init?.signal?.aborted === true) stopped()
    init?.signal?.addEventListener('abort', stopped)
  })
  expect(await code((await fixture(hang, { requestTimeoutMs: 20 })).client.list())).toBe('timeout')
  const { client } = await fixture(hang)
  const pending = client.list()
  client.dispose()
  expect(await code(pending)).toBe('unavailable')
})

it('uses the platform fetcher and refuses to send a request if the saved login is unreadable', async () => {
  const f = await fixture(() => Response.json(listed))
  vi.stubGlobal('fetch', f.fetcher)
  const client = new MuseAdministratorsClient({ baseUrl: origin, sessionFile: f.sessionFile, requestTimeoutMs: 60_000 })
  expect(await client.list()).toMatchObject({ self: owner, available: true })
  await writeFile(f.sessionFile, '{')
  expect(await code(client.list())).toBe('unavailable')
  expect(f.fetcher).toHaveBeenCalledOnce()
})

it('handles an HTTP sign-in refusal and an unrecognized JSON error', async () => {
  const denied = await fixture(() => new Response('sign in', { status: 401 }))
  const unknown = await fixture(() => Response.json({ error: 'unavailable details' }, { status: 503 }))
  expect(await code(denied.client.list())).toBe('sign-in-required')
  expect(await code(unknown.client.list())).toBe('unavailable')
  expect(museAdministratorFailure(new Error('unexpected')).code).toBe('unavailable')
})
