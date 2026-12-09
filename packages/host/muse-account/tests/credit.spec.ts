/** The money ledger client reads within the gateway's answer fields and never sends a transfer twice. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { ledgerRefusalSentence, MuseCreditClient, readableQuotaSentence } from '../src/credit.ts'
import { museSessionIdentity, readMuseSession, writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const cookie = '__Host-muse=credit-session-private'
const homes: string[] = []
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))) })

const href = (input: RequestInfo | URL | undefined) => input instanceof Request ? input.url : input instanceof URL ? input.href : input

async function fixture(answer: (url: URL, init: RequestInit | undefined) => Response | Promise<Response>, signedIn = true) {
  const home = await mkdtemp(join(tmpdir(), 'muse-credit-')); homes.push(home)
  const sessionFile = join(home, 'session.json')
  if (signedIn) await writeMuseSession(sessionFile, { baseUrl: origin, username: 'editor', cookie })
  const stored = await readMuseSession(sessionFile, origin)
  const request = { requestId: 'mt-0123456789', from: 'g:wang', to: 'p:li', fen: 1, expectedLogin: stored === null ? '' : museSessionIdentity(stored) }
  const fetcher = vi.fn<typeof fetch>(async (input, init) => answer(new URL(input instanceof Request ? input.url : input), init))
  return { sessionFile, request, fetcher, client: new MuseCreditClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5_000, fetcher }) }
}

const me = { mode: 'enforce', total_fen: 500_000, used_fen: 400_000, left_fen: 100_000, lead_name: '王五', admin: false,
  group: 'g:wang', dept: 'd:7', dept_name: '内容部', by_kind: [{ kind: 'chat', calls: 3, fen: 1200 }], week_fen: 7000, days_left: 100,
  spent_micros: 12 }

it('reads the person\'s money with the saved login and keeps only the answer fields', async () => {
  const { client, fetcher } = await fixture(() => Response.json(me))
  const answer = await client.me()
  const { spent_micros: _micros, ...shown } = me
  expect(answer).toEqual(shown)
  const [url, init] = fetcher.mock.calls[0] ?? []
  expect(url instanceof URL ? url.href : url).toBe(`${origin}/api/muse/credit/me`)
  expect(new Headers(init?.headers).get('cookie')).toBe(cookie)
  expect(JSON.stringify(answer)).not.toContain('credit-session-private')
})

it('asks for a summary with its grouping, whom it covers and its range', async () => {
  const { client, fetcher } = await fixture(() => Response.json({ by: 'bot', from: 1, to: 2, rows: [{ key: 'b1', calls: 2, micros: 300_000, fen: 30, held_fen: 0, estimated: 0 }] }))
  expect((await client.summary({ by: 'bot', who: 'group:wang', from: 1, to: 2 })).rows).toEqual([{ key: 'b1', calls: 2, fen: 30, held_fen: 0, estimated: 0 }])
  const summaryUrl = fetcher.mock.calls[0]?.[0]
  expect(summaryUrl instanceof URL ? summaryUrl.href : summaryUrl).toBe(`${origin}/api/muse/credit/summary?by=bot&who=group%3Awang&from=1&to=2`)
})

it('reads older account totals and defaults to the signed-in person when there is no summary filter', async () => {
  const { fetcher, sessionFile } = await fixture(url => url.pathname.endsWith('/me')
    ? Response.json({ mode: 'record', total_fen: 500, used_fen: 100, left_fen: 400, by_kind: [], week_fen: 100 })
    : Response.json({ by: 'kind', from: 1, to: 2, rows: [{ key: 'chat', name: '对话', fen: 100, calls: 1 }] }))
  vi.stubGlobal('fetch', fetcher)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const client = new MuseCreditClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5_000 })
  await expect(client.me()).resolves.toMatchObject({
    lead_name: null, admin: false, group: null, dept: null, dept_name: null, days_left: null,
  })
  await expect(client.summary({ by: 'kind' })).resolves.toMatchObject({ rows: [{ name: '对话', fen: 100 }] })
  expect(href(fetcher.mock.calls[1]?.[0])).toBe(`${origin}/api/muse/credit/summary?by=kind&who=me`)
})

it('reads authorized wallets and transfer receipts with or without a selected wallet', async () => {
  const wallet = { id: 'g:wang', received_fen: 100, given_fen: 10, spent_fen: 20, held_fen: 5, left_fen: 65 }
  const item = { requestKey: 'recovered-transfer', from: 'g:wang', to: 'p:li', fen: 10, via: 'muse', at: 1 }
  const { client, fetcher, request } = await fixture(url => url.pathname.endsWith('/wallets')
    ? Response.json({ mode: 'enforce', items: [{ ...wallet, name: '王五' }, { ...wallet, id: 'p:li', name: null }] })
    : Response.json({ wallet: url.searchParams.get('wallet') ?? 'p:editor', items: [
      { ...item, actor_name: '王五', reason: '分配额度' }, { ...item, requestKey: 'earlier-transfer' },
    ] }))
  await expect(client.wallets()).resolves.toMatchObject({ mode: 'enforce', items: [{ ...wallet, name: '王五' }, { id: 'p:li', name: undefined }] })
  await expect(client.transfers('bank')).rejects.toMatchObject({ code: 'invalid' })
  await expect(client.transfers(undefined)).resolves.toMatchObject({ wallet: 'p:editor', items: [
    { request_key: 'recovered-transfer', actor: '王五', reason: '分配额度' },
    { request_key: 'earlier-transfer', actor: null, reason: null },
  ] })
  await expect(client.transfers('g:wang', undefined, request.expectedLogin)).resolves.toMatchObject({ wallet: 'g:wang' })
  expect(fetcher.mock.calls.map(([url]) => href(url))).toEqual([
    `${origin}/api/muse/credit/wallets`, `${origin}/api/muse/credit/transfers`, `${origin}/api/muse/credit/transfers?wallet=g%3Awang`,
  ])
})

it('sends one transfer as Muse and reports what it booked', async () => {
  const booked = { repeated: false, legs: [{ from: 'g:wang', to: 'p:li', fen: 5000 }],
    from: { id: 'g:wang', kind: 'group', received_fen: 0, given_fen: 5000, spent_fen: 0, held_fen: 0, left_fen: 1000 } }
  const { client, fetcher, request } = await fixture(() => Response.json(booked, { status: 201 }))
  expect(await client.transfer({ ...request, fen: 5000, reason: '剧本组加额度' }))
    .toMatchObject({ repeated: false, legs: [{ fen: 5000 }], from: { left_fen: 1000 } })
  const init = fetcher.mock.calls[0]?.[1]
  expect(init?.method).toBe('POST')
  expect(JSON.parse(typeof init?.body === 'string' ? init.body : '')).toEqual({ request_id: 'mt-0123456789', from: 'g:wang', to: 'p:li', fen: 5000, via: 'muse', reason: '剧本组加额度' })
})

it.each([
  ['a lost connection', () => { throw new TypeError('socket closed') }],
  ['an unnamed server failure', () => new Response('proxy', { status: 502 })],
  ['a gateway failure after booking', () => Response.json({ code: 'credit_failed' }, { status: 500 })],
  ['an unrecognized gateway failure', () => Response.json({ code: 'unavailable' }, { status: 503 })],
  ['an unreadable answer', () => new Response('{', { status: 201 })],
  ['an answer without its fields', () => Response.json({ booked: true }, { status: 201 })],
])('leaves a transfer uncertain after %s and sends it only once', async (_name, answer) => {
  const { client, fetcher, request } = await fixture(answer)
  await expect(client.transfer(request)).rejects.toMatchObject({ code: 'uncertain' })
  expect(fetcher).toHaveBeenCalledOnce()
})

it.each(['request', 'response'] as const)('keeps a dispatched transfer uncertain when the caller cancels during the %s', async (phase) => {
  const started = Promise.withResolvers<undefined>()
  const aborter = new AbortController()
  const canceled = new DOMException('The caller canceled the transfer', 'AbortError')
  const { client, fetcher, request } = await fixture((_url, init) => {
    const signal = init?.signal
    if (phase === 'request') {
      return new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => { reject(canceled) }, { once: true })
        started.resolve(undefined)
      })
    }
    const body = new ReadableStream({
      pull: () => { started.resolve(undefined) },
      start(controller) {
        signal?.addEventListener('abort', () => { controller.error(canceled) }, { once: true })
      },
    })
    return new Response(body, { status: 201 })
  })
  const outcome = expect(client.transfer(request, aborter.signal)).rejects.toMatchObject({ code: 'uncertain' })
  await started.promise
  aborter.abort(canceled)
  await outcome
  expect(fetcher).toHaveBeenCalledOnce()
})

it('cancels a transfer before sending when the caller has already stopped', async () => {
  const { client, fetcher, request } = await fixture(() => Response.json(me))
  await expect(client.transfer(request, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('refuses to send a transfer or read its receipt if the stored login changed', async () => {
  const { client, fetcher, sessionFile, request } = await fixture(() => Response.json({ repeated: false, legs: [] }, { status: 201 }))
  await writeMuseSession(sessionFile, { baseUrl: origin, username: 'helper', cookie: '__Host-muse=other-test-login' })
  await expect(client.transfer(request)).rejects.toMatchObject({ code: 'login-changed' })
  await expect(client.transfers(request.from, undefined, request.expectedLogin)).rejects.toMatchObject({ code: 'login-changed' })
  expect(fetcher).not.toHaveBeenCalled()
})

it('names a refusal the gateway gave with its own sentence', async () => {
  const answers = [
    [403, { code: 'forbidden', reason: '你不能动这笔钱（只能分你管得着的额度）' }, 'forbidden'],
    [409, { code: 'not_enough', reason: '这个池子里剩的钱不够' }, 'not-enough'],
    [409, { code: 'request_conflict', reason: '这个 request_id 已经用过，内容不一样' }, 'conflict'],
    [400, { code: 'invalid_amount', reason: '金额要是正整数（分）' }, 'invalid'],
    [503, { code: 'credit_not_configured', reason: '额度服务还没配置好' }, 'not-configured'],
  ] as const
  for (const [status, body, code] of answers) {
    const { client, request } = await fixture(() => Response.json(body, { status }))
    await expect(client.transfer(request)).rejects.toMatchObject({ code, reason: body.reason })
  }
})

it.each([
  { status: 401, body: null, code: 'sign-in-required' },
  { status: 303, body: { code: 'sign_in_required' }, code: 'sign-in-required' },
  { status: 429, body: 'retry later', code: 'rate-limited' },
  { status: 500, body: { code: 17, reason: '' }, code: 'unavailable' },
] as const)('maps an HTTP $status ledger refusal with no displayable sentence', async ({ status, body, code }) => {
  const { client } = await fixture(() => Response.json(body, { status }))
  await expect(client.me()).rejects.toMatchObject({ code, reason: undefined })
})

it('rejects a transport failure, unreadable reply and malformed ledger totals as read errors', async () => {
  const { client, fetcher } = await fixture(() => { throw new Error('connection closed') })
  await expect(client.me()).rejects.toMatchObject({ code: 'unavailable' })
  fetcher.mockResolvedValueOnce(new Response('{'))
  await expect(client.me()).rejects.toMatchObject({ code: 'invalid-response' })
  fetcher.mockResolvedValueOnce(new Response('service page', { status: 403 }))
  await expect(client.me()).rejects.toMatchObject({ code: 'forbidden' })
  fetcher.mockResolvedValueOnce(Response.json({ mode: 'unknown' }))
  await expect(client.me()).rejects.toMatchObject({ code: 'invalid-response' })
  client.dispose()
  await expect(client.me()).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).toHaveBeenCalledTimes(4)
})

it('refuses what the gateway would refuse before sending, and needs a saved login', async () => {
  const { client, fetcher, request } = await fixture(() => Response.json(me))
  for (const invalid of [{ requestId: 'short' }, { from: 'bank' }, { fen: 1.5 }, { fen: 0 }]) {
    await expect(client.transfer({ ...request, ...invalid })).rejects.toMatchObject({ code: 'invalid' })
  }
  expect(fetcher).not.toHaveBeenCalled()
  const signedOut = await fixture(() => Response.json(me), false)
  await expect(signedOut.client.me()).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('reads the ledger refusal of other routes only when it reads as the gateway\'s own sentence', () => {
  expect(ledgerRefusalSentence({ error: ' 你的额度用完了 ', error_code: 'quota_exhausted' })).toBe('你的额度用完了')
  expect(ledgerRefusalSentence({ error: 'Insufficient Balance', error_code: 'quota_exhausted' })).toBeUndefined()
  expect(ledgerRefusalSentence({ error: '你的额度用完了', error_code: 'daily_quota' })).toBeUndefined()
  expect(ledgerRefusalSentence('额度')).toBeUndefined()
  expect(readableQuotaSentence(`${'额度'.repeat(100)}了`)).toBe(false)
})
