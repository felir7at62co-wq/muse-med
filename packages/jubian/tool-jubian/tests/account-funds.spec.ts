import { describe, expect, it } from 'vitest'
import { JubianClient, JubianError } from '@deepseek-ai/dsh-jubian'
import type { MuseCreditMe } from '@deepseek-ai/dsh-muse-account'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { readAccountFunds } from '../src/account-funds.ts'

type Route = (path: string) => { status?: number; body: unknown } | undefined

function provider(route: Route): { client: JubianClient; sent: string[] } {
  const sent: string[] = []
  const client = new JubianClient({ credential: async () => 'test-token', fetch: async (url, init) => {
    const target = new URL(url instanceof Request ? url.url : url.toString())
    const path = target.pathname.replace(/^\/prod-api/u, '') + target.search
    expect(init?.method).toBe('GET')
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-token')
    sent.push(path)
    const answer = route(path)
    if (answer === undefined) throw new Error(`unexpected ${path}`)
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 })
  } })
  return { client, sent }
}

const info = { body: { code: 200, msg: '操作成功', user: { userId: '91', userName: 'editor-a', nickName: '编辑甲' }, permissions: [] } }
const credit: MuseCreditMe = { mode: 'record', total_fen: 50_000, used_fen: 12_345, left_fen: 37_655, lead_name: '组长乙', admin: false,
  group: 'g:lead', dept: 'd:drama', dept_name: '短剧部', by_kind: [], week_fen: 2_000, days_left: 131 }

describe('account funds', () => {
  it('queries only the connected 剧变 account in direct mode, including when that sign-in fails', async () => {
    let signedIn = true
    const { client, sent } = provider(path => path === '/getInfo'
      ? signedIn ? info : { body: { code: 401, msg: '认证失败' } }
      : { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: '5.10', withholdAmount: '1.05' }] } })
    let creditReads = 0
    const read = async () => await readAccountFunds(client, async () => { creditReads += 1; return credit }, undefined, true)
    await expect(read()).resolves.toMatchObject({
      jubian: { status: 'read', available_cny: 4.05 },
      muse: { status: 'unavailable', code: 'direct-only', reason: '直连剧变，仅查询剧变余额' },
    })
    signedIn = false
    await expect(read()).resolves.toMatchObject({ jubian: { status: 'unavailable', code: 'AUTHENTICATION_REQUIRED' } })
    expect(sent).toEqual(['/getInfo', '/quota/account/listUser?userId=91&pageNum=1&pageSize=10', '/getInfo'])
    expect(creditReads).toBe(0)
  })

  it('reads the 剧变 quota row and the Muse ledger with fixed read-only requests', async () => {
    const { client, sent } = provider(path => path === '/getInfo' ? info
      : path === '/quota/account/listUser?userId=91&pageNum=1&pageSize=10'
        ? { body: { code: 200, total: 3, rows: [null, { userId: 7, remainingAmount: 1 },
          { userId: 91, totalAmount: '1000.5', remainingAmount: '800.25', withholdAmount: 50.1 }] } }
        : undefined)
    await expect(readAccountFunds(client, async () => credit)).resolves.toEqual({
      jubian_account: { status: 'read', user_id: 91, user_name: 'editor-a', nick_name: '编辑甲' },
      jubian: { status: 'read', source: 'quota-row', available_cny: 750.15, remaining_cny: 800.25, withheld_cny: 50.1, total_cny: 1000.5 },
      muse: { status: 'read', mode: 'record', left_cny: 376.55, used_cny: 123.45, total_cny: 500, week_cny: 20, days_left: 131, lead_name: '组长乙' },
    })
    expect(sent).toEqual(['/getInfo', '/quota/account/listUser?userId=91&pageNum=1&pageSize=10'])
  })

  it('treats a missing withheld amount as nothing withheld and reports unknown totals as null', async () => {
    const { client } = provider(path => path === '/getInfo' ? info
      : { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 12 }] } })
    await expect(readAccountFunds(client, undefined)).resolves.toMatchObject({
      jubian: { source: 'quota-row', available_cny: 12, remaining_cny: 12, withheld_cny: null, total_cny: null },
      muse: { status: 'unavailable', code: 'not-installed', reason: '当前环境没有 Muse 账号服务' },
    })
  })

  it.each([
    ['a refused quota row', { body: { code: 403, msg: '没有权限' } }],
    ['a list without rows', { body: { code: 200, total: 0 } }],
    ['no row for this account', { body: { code: 200, total: 1, rows: [{ userId: 7, remainingAmount: 5 }] } }],
    ['a row without a remaining amount', { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: '多' }] } }],
  ])('falls back to the single available amount after %s', async (_name, row) => {
    const { client, sent } = provider(path => path === '/getInfo' ? info
      : path.startsWith('/quota/account/listUser') ? row
        : path === '/quota/account/userAvailable?userId=91' ? { body: { code: 200, msg: 'ok', data: '123.456' } } : undefined)
    await expect(readAccountFunds(client, async () => credit)).resolves.toMatchObject({
      jubian: { status: 'read', source: 'available-only', available_cny: 123.46, remaining_cny: null, withheld_cny: null, total_cny: null },
    })
    expect(sent.at(-1)).toBe('/quota/account/userAvailable?userId=91')
  })

  it('stops at a lapsed 剧变 login without trying the available amount', async () => {
    const { client, sent } = provider(path => path === '/getInfo' ? info : { body: { code: 401, msg: '认证失败' } })
    await expect(readAccountFunds(client, async () => credit)).resolves.toMatchObject({
      jubian: { status: 'unavailable', code: 'AUTHENTICATION_REQUIRED', reason: '剧变未登录或登录已失效' },
      muse: { status: 'read', left_cny: 376.55 },
    })
    expect(sent).toHaveLength(2)
  })

  it.each([
    ['an unidentified account', (path: string) => path === '/getInfo' ? { body: { code: 200, user: { userName: '无编号' } } } : undefined],
    ['an unreadable available amount', (path: string) => path === '/getInfo' ? info
      : path.startsWith('/quota/account/listUser') ? { body: { code: 200, total: 0, rows: [] } } : { body: { code: 200, data: null } }],
  ])('reports %s as an unrecognized balance', async (_name, route: Route) => {
    const { client } = provider(route)
    await expect(readAccountFunds(client, async () => credit)).resolves.toMatchObject({
      jubian: { status: 'unavailable', code: 'CONTRACT_CHANGED', reason: '剧变返回的余额无法识别' },
    })
  })

  it('reports a failure outside the 剧变 client as unreachable', async () => {
    const client = { request: async () => { throw new TypeError('socket closed') } }
    await expect(readAccountFunds(client, async () => credit)).resolves.toMatchObject({
      jubian_account: { status: 'unavailable', code: 'NETWORK_ERROR', reason: '剧变暂时连不上' },
      jubian: { status: 'unavailable', code: 'NETWORK_ERROR', reason: '剧变暂时连不上' },
    })
  })

  it('names an account without a nickname, and reports an unnamed account while still reading its balance', async () => {
    const balance = { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 1 }] } }
    const named = provider(path => path === '/getInfo'
      ? { body: { code: 200, user: { userId: 91, userName: 'editor-a', nickName: ' ' } } } : balance)
    await expect(readAccountFunds(named.client, undefined)).resolves.toMatchObject({
      jubian_account: { status: 'read', user_id: 91, user_name: 'editor-a', nick_name: null },
    })
    const unnamed = provider(path => path === '/getInfo' ? { body: { code: 200, user: { userId: 91, userName: '' } } } : balance)
    await expect(readAccountFunds(unnamed.client, undefined)).resolves.toMatchObject({
      jubian_account: { status: 'unavailable', code: 'CONTRACT_CHANGED', reason: '剧变返回的账号信息无法识别' },
      jubian: { status: 'read', available_cny: 1 },
    })
  })

  it.each([
    ['AUTHENTICATION_REQUIRED', '剧变未登录或登录已失效', '剧变未登录或登录已失效'],
    ['PERMISSION_DENIED', '当前剧变账号无权读取账号信息', '当前剧变账号无权读取余额'],
    ['RATE_LIMITED', '剧变请求过频，稍后再读', '剧变请求过频，稍后再读'],
  ] as const)('reports a %s account read for both 剧变 parts', async (code, account, balance) => {
    const client = { request: async () => { throw new JubianError(code) } }
    await expect(readAccountFunds(client, undefined)).resolves.toMatchObject({
      jubian_account: { status: 'unavailable', code, reason: account },
      jubian: { status: 'unavailable', code, reason: balance },
    })
  })

  it.each([
    ['sign-in-required', '需要先登录 Muse'],
    ['not-configured', 'Muse 额度账本未开启'],
    ['rate-limited', 'Muse 请求过频，稍后再读'],
    ['invalid-response', 'Muse 返回的额度无法识别'],
    ['unavailable', 'Muse 额度暂时读不到'],
  ] as const)('reports the Muse ledger failure %s', async (code, reason) => {
    const { client } = provider(path => path === '/getInfo' ? info
      : { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 1 }] } })
    const failed = async (): Promise<MuseCreditMe> => { throw new RemoteError(`muse-credit/${code}`, `Muse money ledger: ${code}`, {}) }
    await expect(readAccountFunds(client, failed)).resolves.toMatchObject({
      jubian: { status: 'read', available_cny: 1 }, muse: { status: 'unavailable', code, reason },
    })
  })

  it('reports a Muse failure without a ledger code as unavailable', async () => {
    const { client } = provider(path => path === '/getInfo' ? info
      : { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 1 }] } })
    await expect(readAccountFunds(client, async () => { throw new Error('closed') })).resolves.toMatchObject({
      muse: { status: 'unavailable', code: 'unavailable', reason: 'Muse 额度暂时读不到' },
    })
  })

  it('rethrows cancellation instead of reporting unavailable money', async () => {
    const stop = new AbortController()
    const client = { request: async ({ path }: { path: string }) => {
      if (path === '/getInfo') return { data: { user: { userId: 91 } } } as Awaited<ReturnType<JubianClient['request']>>
      stop.abort(new Error('stopped'))
      throw stop.signal.reason
    } }
    await expect(readAccountFunds(client, async () => credit, stop.signal)).rejects.toThrow('stopped')
  })

  it('rethrows cancellation that arrives after both reads settle', async () => {
    const stop = new AbortController()
    const { client } = provider(path => path === '/getInfo' ? info
      : { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 1 }] } })
    await expect(readAccountFunds(client, async () => { stop.abort(new Error('late stop')); return credit }, stop.signal))
      .rejects.toThrow('late stop')
  })
})

it.each([403, 429])('direct funds stops at a quota refusal %i', async (code) => {
  const { client, sent } = provider(path => path === '/getInfo' ? info : { body: { code } })
  expect((await readAccountFunds(client, undefined, undefined, true)).jubian.status).toBe('unavailable')
  expect(sent).toHaveLength(2)
})

it('direct funds reads explicit availability when withheld is unknown', async () => {
  const { client } = provider(path => path === '/getInfo' ? info
    : path.startsWith('/quota/account/listUser') ? { body: { code: 200, total: 1, rows: [{ userId: 91, remainingAmount: 12 }] } }
      : { body: { code: 200, data: 5 } })
  expect((await readAccountFunds(client, undefined, undefined, true)).jubian).toMatchObject({
    source: 'available-only', available_cny: 5, withheld_cny: null,
  })
})
