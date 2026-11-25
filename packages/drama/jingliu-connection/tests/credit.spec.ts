/** People and balances in scope, and numbered credit transfers. */
import { expect, it, vi } from 'vitest'
import { credit, creditRefusal, JingliuCreditDesk } from '../src/credit.ts'
import { JingliuHttpError } from '../src/http.ts'
import type { JingliuSession } from '../src/index.ts'

const person = (id: number, name: string, fields: object = {}) =>
  ({ user_id: id, name, role: '生成师', balance_fen: 0, active: true, members: [], ...fields })
const org = {
  me: { user_id: 1, role: '管理员', unlimited: true },
  roots: [person(1, '林岸', { role: '管理员', members: [
    person(2, '曾佳', { role: '大组长', balance_fen: 5000, members: [person(3, '周二', { active: false })] }),
    person(1, '林岸'),
  ] })],
  ungrouped: [
    { user_id: 4, name: '无组', in_org: true, active: true, balance_fen: 7 },
    { user_id: 1_000_001, name: '新人', in_org: false, active: true, balance_fen: 0 },
    { user_id: 2, name: '重复', in_org: true, active: true, balance_fen: 0 },
  ],
}
const mine = { available_fen: 12, enforced: false }
const request = { requestId: 'r'.repeat(24), kind: 'grant' as const, userId: 2, amountFen: 200_000 }
const applied = { request_id: request.requestId, kind: 'grant', user_id: 2, amount_fen: 200_000, available_fen: 205_000,
  created_at: 'x', repeated: false }

function desk(reply: (path: string, options?: { method?: string; body?: unknown }) => unknown) {
  const call = vi.fn(async (path: string, options?: object) => reply(path, options))
  const session: JingliuSession = { identity: 'owner', request: call }
  const current = vi.fn(async () => session)
  return { desk: new JingliuCreditDesk(session, current), call, current, session }
}
const signal = new AbortController().signal

it('flattens groups with the direct superior, then people in no group, each person once', () => {
  const value = credit(org, mine)
  expect(value).toMatchObject({ role: '管理员', unlimited: true, availableFen: 12, enforced: false })
  expect(value.people.map(row => [row.userId, row.name, row.role, row.group, row.balanceFen, row.account, row.active, row.self])).toEqual([
    [1, '林岸', '管理员', '', 0, true, true, true], [2, '曾佳', '大组长', '林岸', 5000, true, true, false],
    [3, '周二', '生成师', '曾佳', 0, true, false, false], [4, '无组', '', '', 7, true, true, false], [1_000_001, '新人', '', '', 0, false, true, false],
  ])
  expect(credit(org, { available_fen: 0 }).enforced).toBeNull()
})

it('rejects an organization it does not understand', () => {
  let deep: object = person(9, 'x')
  for (let i = 0; i < 20; i += 1) deep = person(100 + i, 'x', { members: [deep] })
  const bad: [unknown, unknown][] = [
    [null, mine], [{ ...org, me: null }, mine], [{ ...org, ungrouped: 1 }, mine], [org, null],
    [org, { available_fen: 1.5 }],
    [{ ...org, roots: 1 }, mine], [{ ...org, roots: ['x'] }, mine], [{ ...org, ungrouped: ['x'] }, mine], [{ ...org, roots: [deep] }, mine],
    [{ ...org, roots: [person(0, 'x')] }, mine], [{ ...org, roots: [person(5, 'x', { name: 1 })] }, mine],
  ]
  for (const [first, second] of bad) expect(() => credit(first, second)).toThrow('镜流返回的积分数据格式已变更')
})

it('reads the people in scope and names a caller without a management role', async () => {
  const ok = desk(path => path === '/budget/org' ? org : mine)
  expect((await ok.desk.read(signal)).people).toHaveLength(5)
  const member = desk(() => { throw new JingliuHttpError(403, 'X', '没有下辖') })
  await expect(member.desk.read(signal)).rejects.toMatchObject({ code: 'JINGLIU_CREDIT_NOT_MANAGER' })
  const down = desk(() => { throw new JingliuHttpError(502, 'X', '坏了') })
  await expect(down.desk.read(signal)).rejects.toMatchObject({ status: 502 })
})

it('looks a number up and tells a studio without numbered transfers apart', async () => {
  const replies: unknown[] = [{ found: false, transfer: null }, { found: true, transfer: applied }, {},
    { found: true, transfer: { ...applied, kind: 'spend' } }]
  const ok = desk(() => replies.shift())
  expect(await ok.desk.find(request.requestId, signal)).toBeNull()
  expect(await ok.desk.find(request.requestId, signal)).toEqual({ ...request, availableFen: 205_000 })
  await expect(ok.desk.find(request.requestId, signal)).rejects.toMatchObject({ code: 'JINGLIU_INVALID_RESULT' })
  await expect(ok.desk.find(request.requestId, signal)).rejects.toMatchObject({ code: 'JINGLIU_INVALID_RESULT' })
  for (const status of [404, 405]) {
    const old = desk(() => { throw new JingliuHttpError(status, 'X', 'Not Found') })
    await expect(old.desk.find(request.requestId, signal)).rejects.toMatchObject({ code: 'JINGLIU_CREDIT_UNSUPPORTED' })
  }
  const down = desk(() => { throw new JingliuHttpError(500, 'X', '坏了') })
  await expect(down.desk.find(request.requestId, signal)).rejects.toMatchObject({ status: 500 })
})

it('sends one numbered transfer and accepts only an answer about that transfer', async () => {
  const ok = desk(() => applied)
  expect(await ok.desk.send(request)).toEqual({ ...request, availableFen: 205_000 })
  expect(ok.call.mock.calls).toEqual([['/budget/transfers', { method: 'POST',
    body: { request_id: request.requestId, kind: 'grant', user_id: 2, amount_fen: 200_000 } }]])
  for (const other of [{ request_id: 'other' }, { kind: 'revoke' }, { user_id: 3 }, { amount_fen: 1 }]) {
    await expect(desk(() => ({ ...applied, ...other })).desk.send(request)).rejects.toMatchObject({ code: 'JINGLIU_INVALID_RESULT' })
  }
})

it('knows whether the confirmed user is still signed in', async () => {
  const same = desk(() => null)
  expect(await same.desk.unchanged()).toBe(true)
  same.current.mockResolvedValue({ identity: 'other', request: async () => null })
  expect(await same.desk.unchanged()).toBe(false)
})

it('treats only a clear refusal as nothing moved', () => {
  for (const status of [400, 401, 403, 404, 405, 409, 422]) expect(creditRefusal(new JingliuHttpError(status, 'X', '不行'))).toBe('不行')
  for (const error of [...[500, 408, 429].map(status => new JingliuHttpError(status, 'X', 'x')), new Error('socket'), null]) {
    expect(creditRefusal(error)).toBeNull()
  }
})
