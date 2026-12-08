/** The money ledger client reads within the gateway's answer fields and never sends a transfer twice. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { ledgerRefusalSentence, MuseCreditClient, readableQuotaSentence } from '../src/credit.ts'
import { museSessionIdentity, readMuseSession, writeMuseSession } from '../src/session.ts'

const origin = 'https://muse.test'
const cookie = '__Host-muse=credit-session-private'
const homes: string[] = []
afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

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

it('uses the session with the default transport and preserves a ledger response without group metadata', async () => {
  const { sessionFile, fetcher } = await fixture(() => Response.json({
    mode: 'off', total_fen: 0, used_fen: 0, left_fen: 0, by_kind: [], week_fen: 0, admin: true,
  }))
  vi.stubGlobal('fetch', fetcher)
  const client = new MuseCreditClient({ baseUrl: origin, sessionFile, requestTimeoutMs: 5_000 })
  expect(await client.me()).toEqual({ mode: 'off', total_fen: 0, used_fen: 0, left_fen: 0, by_kind: [], week_fen: 0,
    admin: true, lead_name: null, group: null, dept: null, dept_name: null, days_left: null })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('defaults to a personal summary and reads wallet names and receipts when the gateway has them', async () => {
  const wallet = { id: 'p:li', received_fen: 100, given_fen: 0, spent_fen: 20, held_fen: 5, left_fen: 75 }
  const { client, request, fetcher } = await fixture((url) => {
    if (url.pathname.endsWith('/summary')) return Response.json({ by: 'account', from: 1, to: 2, rows: [{ key: 'li', name: '小李', calls: 1, fen: 20 }] })
    if (url.pathname.endsWith('/wallets')) return Response.json({ mode: 'enforce', items: [wallet, { ...wallet, id: 'g:wang', name: '王组' }] })
    return Response.json({ wallet: url.searchParams.get('wallet') ?? 'p:li', items: [
      { from: 'g:wang', to: 'p:li', requestKey: request.requestId, fen: 100, actor_name: '小王', reason: '制作预算', via: 'muse', at: 80 },
      { from: 'd:7', to: 'p:li', requestKey: 'mt-1234567890', fen: 70, via: 'console', at: 70 },
    ] })
  })
  expect((await client.summary({ by: 'account' })).rows).toEqual([{ key: 'li', name: '小李', calls: 1, fen: 20 }])
  expect((await client.wallets()).items).toMatchObject([{ id: 'p:li', left_fen: 75 }, { id: 'g:wang', name: '王组', left_fen: 75 }])
  const personal = await client.transfers(undefined)
  expect(personal).toMatchObject({ wallet: 'p:li', items: [
    { request_key: request.requestId, actor: '小王', reason: '制作预算', fen: 100 },
    { request_key: 'mt-1234567890', actor: null, reason: null, fen: 70 },
  ] })
  expect((await client.transfers('g:wang', undefined, request.expectedLogin)).wallet).toBe('g:wang')
  expect(fetcher.mock.calls.map(([url]) => (url instanceof URL ? url.search : ''))).toEqual([
    '?by=account&who=me', '', '', '?wallet=g%3Awang',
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
  { status: 401, answer: null, code: 'sign-in-required' },
  { status: 303, answer: null, code: 'sign-in-required' },
  { status: 429, answer: { reason: '' }, code: 'rate-limited' },
  { status: 404, answer: {}, code: 'invalid' },
  { status: 409, answer: { reason: '原因'.repeat(100) }, code: 'invalid' },
  { status: 413, answer: {}, code: 'invalid' },
])('reports a ledger refusal with HTTP $status during a read', async ({ status, answer, code }) => {
  const { client } = await fixture(() => Response.json(answer, { status }))
  await expect(client.me()).rejects.toMatchObject({ code, reason: answer?.reason ? answer.reason.slice(0, 160) : undefined })
})

it.each([
  { name: 'an HTTP outage with no JSON', answer: () => new Response('down', { status: 502 }), code: 'unavailable' },
  { name: 'a transport error', answer: () => { throw new Error('private network error') }, code: 'unavailable' },
  { name: 'a success response with invalid JSON', answer: () => new Response('{'), code: 'invalid-response' },
  { name: 'a success response with invalid fields', answer: () => Response.json({ mode: 'legacy' }), code: 'invalid-response' },
])('returns a safe read error for $name', async ({ answer, code }) => {
  const { client, fetcher } = await fixture(answer)
  await expect(client.me()).rejects.toMatchObject({ code, reason: undefined })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('aborts a pending read on caller cancellation and refuses reads after disposal', async () => {
  const entered = Promise.withResolvers<undefined>()
  const { client, fetcher } = await fixture((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { reject(new DOMException('Ledger read cancelled', 'AbortError')) }, { once: true })
    entered.resolve(undefined)
  }))
  const stop = new AbortController()
  const read = expect(client.me(stop.signal)).rejects.toMatchObject({ name: 'AbortError' })
  await entered.promise
  stop.abort()
  await read
  client.dispose()
  await expect(client.me()).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetcher).toHaveBeenCalledTimes(1)
})

it('refuses what the gateway would refuse before sending, and needs a saved login', async () => {
  const { client, fetcher, request } = await fixture(() => Response.json(me))
  for (const invalid of [{ requestId: 'short' }, { from: 'bank' }, { to: 'bank' }, { fen: 1.5 }, { fen: 0 }]) {
    await expect(client.transfer({ ...request, ...invalid })).rejects.toMatchObject({ code: 'invalid' })
  }
  await expect(client.transfers('bank')).rejects.toMatchObject({ code: 'invalid' })
  expect(fetcher).not.toHaveBeenCalled()
  const signedOut = await fixture(() => Response.json(me), false)
  await expect(signedOut.client.me()).rejects.toMatchObject({ code: 'sign-in-required' })
})

it('reads the ledger refusal of other routes only when it reads as the gateway\'s own sentence', () => {
  expect(ledgerRefusalSentence({ error: ' 你的额度用完了 ', error_code: 'quota_exhausted' })).toBe('你的额度用完了')
  expect(ledgerRefusalSentence({ error: 'Insufficient Balance', error_code: 'quota_exhausted' })).toBeUndefined()
  expect(ledgerRefusalSentence({ error: '你的额度用完了', error_code: 'daily_quota' })).toBeUndefined()
  expect(ledgerRefusalSentence('额度')).toBeUndefined()
  expect(ledgerRefusalSentence(null)).toBeUndefined()
  expect(ledgerRefusalSentence({ error_code: 'quota_exhausted' })).toBeUndefined()
  expect(readableQuotaSentence('')).toBe(false)
  expect(readableQuotaSentence('额度\n已用完')).toBe(false)
  expect(readableQuotaSentence(`${'额度'.repeat(100)}了`)).toBe(false)
})
