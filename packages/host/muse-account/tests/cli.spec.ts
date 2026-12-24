/** `muse`: console reads under the saved sign-in, a table for a person and one JSON object for everything else. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { runMuseCli } from '../src/cli/run.ts'

const TOKEN = 'secret-token-1234567890'
const ORIGIN = 'https://muse.example'
// 2026-12-04 10:00 in Beijing.
const NOW = new Date('2026-12-04T02:00:00Z')

let home: string
let sessionFile: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'muse-cli-'))
  sessionFile = join(home, 'session.json')
  await writeFile(sessionFile, JSON.stringify({ baseUrl: ORIGIN, cookie: `__Host-muse=${TOKEN}`, username: 'ben', revision: 'r1' }))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

interface Ability { name: string; kind: 'read' | 'change'; available?: boolean; reason?: string; args?: Record<string, string> }
const BOARDS: Ability = { name: 'data.boards', kind: 'read', args: { platform: '', period: '', date: '', board: '' } }
const BASE: Ability[] = [
  BOARDS, { name: 'scripts.list', kind: 'read' }, { name: 'tasks.list', kind: 'read' }, { name: 'usage.person', kind: 'read' },
  { name: 'tasks.edit', kind: 'change' }, { name: 'quota.view', kind: 'read', available: false, reason: '只有组长和管理员能看。' },
]

type Reply = { status?: number; body: unknown }
/** A console that answers the ability list and each read from `reads`, and records every request. */
function consoleOf({ abilities = BASE, reads = {}, fail }: { abilities?: Ability[]; reads?: Record<string, unknown>; fail?: Reply } = {}) {
  const seen: { path: string; query: Record<string, string>; token: string | null }[] = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const token = new Headers(init?.headers).get('x-muse-account-token')
    seen.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), token })
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    if (fail !== undefined) return reply(fail.status ?? 200, fail.body)
    if (url.pathname === '/console/api/muse/abilities') {
      return reply(200, { version: 2, at: 1, moneyUnit: 'fen', me: { id: 'acct-ben', name: '本', role: 'lead' },
        abilities: abilities.map(item => ({ title: item.name, summary: '', available: true, ...item })) })
    }
    const name = decodeURIComponent(url.pathname.slice('/console/api/muse/abilities/'.length))
    return reply(200, { version: 2, at: 1764813600000, do: name, result: reads[name] ?? {} })
  }
  return { fetcher, seen }
}

interface Run { tty?: boolean; env?: Record<string, string>; fetcher?: typeof fetch }
async function muse(argv: string[], { tty = false, env = {}, fetcher }: Run = {}) {
  let out = ''
  let err = ''
  const code = await runMuseCli({
    argv, env: { MUSE_SESSION_FILE: sessionFile, ...env }, home, now: () => NOW, ...fetcher === undefined ? {} : { fetcher },
    stdout: { isTTY: tty, write: (text) => { out += text } }, stderr: { write: (text) => { err += text } },
  })
  return { code, out, err, json: out.trim().startsWith('{') ? JSON.parse(out) as Record<string, unknown> : undefined }
}

const reads = <T extends { path: string }>(seen: T[]): T[] => seen.filter(request => request.path !== '/console/api/muse/abilities')

it('reads one board with Chinese values and short dates, and answers the console\'s result unchanged with the arguments it sent', async () => {
  const result = { platform: 'hongguo', period: 'day', board: '漫剧热播', boards: ['漫剧热播'], items: [] }
  const { fetcher, seen } = consoleOf({ reads: { 'data.boards': result } })
  const { code, json } = await muse(['数据榜', '--platform', '红果', '--list', '漫剧热播', '--date', '12-04'], { fetcher })
  expect(code).toBe(0)
  expect(json).toEqual({ ok: true, do: 'data.boards', at: 1764813600000, args: { platform: 'hongguo', board: '漫剧热播', date: '2026-12-04' }, moneyUnit: 'fen', result })
  expect(reads(seen)).toEqual([{ path: '/console/api/muse/abilities/data.boards', query: { platform: 'hongguo', board: '漫剧热播', date: '2026-12-04' }, token: TOKEN }])
})

it('refuses a range, a category or paging by name until the console takes them, and sends them once it does', async () => {
  const before = consoleOf()
  const refused = await muse(['rank', '--last', '7d'], { fetcher: before.fetcher })
  expect(refused.code).toBe(1)
  expect(refused.json).toMatchObject({ ok: false, code: 'not-yet' })
  expect(String(refused.json?.guidance)).toContain('--last 现在还用不了')
  expect(reads(before.seen)).toEqual([])

  const declared = { ...BOARDS, args: { ...BOARDS.args, from: '', to: '', category: '' } }
  const after = consoleOf({ abilities: [declared] })
  await muse(['rank', '--last', '7d', '--category', 'AI 剧'], { fetcher: after.fetcher })
  await muse(['rank', '--month', '2026-11'], { fetcher: after.fetcher })
  await muse(['rank', '--from', '11-28'], { fetcher: after.fetcher })
  expect(reads(after.seen).map(request => request.query)).toEqual([
    { from: '2026-11-28', to: '2026-12-04', category: 'ai' }, { from: '2026-11-01', to: '2026-11-30' }, { from: '2026-11-28', to: '2026-12-04' },
  ])
})

it('reads a month and day without a year as the latest such day that is not after today', async () => {
  const { fetcher, seen } = consoleOf()
  await muse(['rank', '--date', '12-30'], { fetcher })
  expect(reads(seen)[0]?.query.date).toBe('2025-12-30')
})

it.each([
  [['rank', '--platform', '快手'], '--platform 只能是 红果、抖音、绿泡泡、番茄、七猫'],
  [['rank', '--date', '12-04', '--last', '7d'], '只能用一种'],
  [['rank', '--to', '12-04'], '--to 要和 --from 一起写'],
  [['rank', '--date', '02-30'], '没有 02-30 这一天'],
  [['rank', '--colour', 'red'], 'muse rank 没有 --colour'],
  [['scripts', '--free', '--ours'], '只能用一个'],
  [['usage', '--team', '张三'], '--team 看的是总览'],
  [['script'], '要写编号'],
  [['nothing'], '没有「nothing」这条命令'],
])('refuses %j before anything is sent', async (argv, words) => {
  const { fetcher, seen } = consoleOf()
  const { code, json } = await muse(argv, { fetcher })
  expect(code).toBe(2)
  expect(json).toMatchObject({ ok: false, code: 'usage' })
  expect(String(json?.guidance)).toContain(words)
  expect(seen).toEqual([])
})

it('shows a person a plain table in a terminal, numbers in 万, and no control characters from the console', async () => {
  const work = { title: '重生\u001b[31m后我把反派养成了', category: '漫剧', rankChange: 2, tags: ['重生', '逆袭', '甜宠', '多余'],
    metrics: [{ key: 'heat', label: '热度', value: 9_820_000 }] }
  const { fetcher } = consoleOf({ reads: { 'data.boards': { platform: 'hongguo', board: '漫剧热播', items: [{ position: 1, daysOnBoard: 1, work }] } } })
  const { code, out } = await muse(['rank'], { tty: true, fetcher })
  expect(code).toBe(0)
  expect(out).toContain('红果 · 漫剧热播 · 最新一天')
  expect(out).toMatch(/名次 +剧名 +大类 +指标 +变化 +上榜天数 +题材/u)
  expect(out).toContain('重生[31m后我把反派养成了')
  expect(out).not.toContain('\u001b')
  expect(out).toContain('热度 982万')
  expect(out).toContain('↑2')
  expect(out).toContain('重生、逆袭、甜宠')
  expect(out).not.toContain('多余')
})

it('says what the console has when a board has no data', async () => {
  const { fetcher } = consoleOf({ reads: { 'data.boards': { platform: 'douyin', board: null, boards: [], view: null, items: null } } })
  const { out } = await muse(['rank', '--platform', 'douyin'], { tty: true, fetcher })
  expect(out).toContain('能看的榜：没有')
})

it('writes the command line of the next page', async () => {
  const { fetcher } = consoleOf({ reads: { 'scripts.list': { rows: [{ id: 7, title: '雾城旧事', state: 'final', chars: 52_000, hold: null }], next: '50', total: 120 } } })
  const json = await muse(['scripts', '--free', '--q', '雾 城'], { fetcher })
  expect(json.json?.next).toBe('muse scripts --free --q "雾 城" --cursor 50')
  const table = await muse(['剧本库', '--free'], { tty: true, fetcher })
  expect(table.out).toContain('剧本库 · 共 120 本')
  expect(table.out).toContain('已定稿')
  expect(table.out).toContain('5.2万')
  expect(table.out).toContain('下一页：muse scripts --free --cursor 50')
})

it('fills --mine with the signed-in account', async () => {
  const { fetcher, seen } = consoleOf()
  await muse(['tasks', '--mine'], { fetcher })
  expect(reads(seen)[0]?.query).toEqual({ person: 'acct-ben' })
})

it.each([
  [401, { error: 'signin' }, 4, 'sign-in-required'],
  [403, { error: 'own_page_only' }, 1, 'forbidden'],
  [429, { error: 'rate_limited' }, 3, 'rate-limited'],
  [502, { error: 'unavailable' }, 3, 'unavailable'],
  [200, { version: 2, at: 1, me: { id: 'a', name: TOKEN, role: 'member' }, abilities: [] }, 1, 'invalid-response'],
])('answers a console status %i with exit %i and never shows the token', async (status, body, exit, code) => {
  const { fetcher } = consoleOf({ fail: { status, body } })
  for (const tty of [false, true]) {
    const run = await muse(['usage'], { tty, fetcher })
    expect(run.code).toBe(exit)
    expect(run.out + run.err).not.toContain(TOKEN)
    if (!tty) expect(run.json).toMatchObject({ ok: false, code })
  }
})

it('answers an unreachable console with exit 3, and a missing or broken sign-in with exit 4, never quoting the file', async () => {
  const down = (async () => { throw new TypeError('fetch failed') }) as typeof fetch
  expect((await muse(['usage'], { fetcher: down })).code).toBe(3)
  const missing = await muse(['usage'], { env: { MUSE_SESSION_FILE: join(home, 'none.json') }, fetcher: consoleOf().fetcher })
  expect(missing.code).toBe(4)
  await writeFile(sessionFile, `cookie=__Host-muse=${TOKEN}`)
  const broken = await muse(['usage'], { fetcher: consoleOf().fetcher })
  expect(broken.code).toBe(4)
  expect(broken.out).not.toContain(TOKEN)
})

it('refuses an ability the account lacks, one it may not use, and any change, sending nothing', async () => {
  const { fetcher, seen } = consoleOf()
  const lacking = await muse(['usage', '--team'], { fetcher })
  expect(lacking).toMatchObject({ code: 1, json: { code: 'not-found' } })
  const unavailable = await muse(['do', 'quota.view'], { fetcher })
  expect(unavailable).toMatchObject({ code: 1, json: { code: 'not-available', guidance: '只有组长和管理员能看。' } })
  const change = await muse(['do', 'tasks.edit', 'id=3', 'due=2026-12-31'], { fetcher })
  expect(change).toMatchObject({ code: 5, json: { code: 'change-not-in-v1' } })
  expect(reads(seen)).toEqual([])
})

it('passes muse do arguments as written', async () => {
  const { fetcher, seen } = consoleOf()
  const { code, json } = await muse(['do', 'data.boards', 'platform=hongguo', 'period=week'], { fetcher })
  expect(code).toBe(0)
  expect(json).toMatchObject({ do: 'data.boards', args: { platform: 'hongguo', period: 'week' } })
  expect(reads(seen)[0]?.query).toEqual({ platform: 'hongguo', period: 'week' })
})

it('never reads the saved sign-in inside a Harness shell, with or without a complete Muse credential', async () => {
  const { fetcher, seen } = consoleOf()
  const bare = await muse(['usage', '--session', sessionFile], { env: { DSH_SESSION_ID: 's-1' }, fetcher })
  expect(bare.code).toBe(4)
  expect(String(bare.json?.guidance)).toContain('不读这台电脑上的登录')
  const half = await muse(['usage'], { env: { DSH_MUSE_TURN: 'turn-1' }, fetcher })
  expect(half.code).toBe(4)
  expect(String(half.json?.guidance)).toContain('DSH_MUSE_SOCKET')
  const gone = await muse(['usage'], { env: { DSH_MUSE_TURN: 'turn-1', DSH_MUSE_SOCKET: join(home, 'missing.sock') }, fetcher })
  expect(gone.code).toBe(3)
  expect(String(gone.json?.guidance)).toContain('连不上 Muse 的本机口子')
  expect(seen).toEqual([])
})

it('never reads a sign-in file in a copy that answers only inside a Muse turn, and rejects any other switch value', async () => {
  const { fetcher, seen } = consoleOf()
  const named = await muse(['usage', '--session', sessionFile], { env: { MUSE_CLI_TURN_ONLY: '1' }, fetcher })
  expect(named.code).toBe(4)
  expect(String(named.json?.guidance)).toContain('只在 Muse 的一轮里用')
  const wrong = await muse(['usage'], { env: { MUSE_CLI_TURN_ONLY: 'yes' }, fetcher })
  expect(wrong.code).toBe(2)
  expect(String(wrong.json?.guidance)).toContain('MUSE_CLI_TURN_ONLY')
  expect((await muse(['--version'], { env: { MUSE_CLI_TURN_ONLY: '1', MUSE_VERSION: 'cloud 0123456789' }, tty: true })).out).toBe('muse cloud 0123456789\n')
  expect(seen).toEqual([])
})

it('names the two lists the data station knows by id and passes any other board name as written', async () => {
  const { fetcher, seen } = consoleOf()
  await muse(['rank', '--list', '全部收录'], { fetcher })
  await muse(['rank', '--platform', '抖音', '--list', '抖音日增榜'], { fetcher })
  await muse(['rank', '--platform', '绿泡泡', '--list', '绿泡泡 · 口碑榜'], { fetcher })
  expect(reads(seen).map(request => request.query.board)).toEqual(['all', 'douyin-gain', '绿泡泡 · 口碑榜'])
})

it('says who is signed in and what the account may do', async () => {
  const { fetcher } = consoleOf()
  expect((await muse(['whoami'], { fetcher })).json).toMatchObject({ ok: true, do: 'whoami', result: { me: { id: 'acct-ben' }, origin: ORIGIN } })
  expect((await muse(['whoami'], { tty: true, fetcher })).out).toBe(`本（组长）· 账号 acct-ben · ${ORIGIN}\n`)
  const table = await muse(['abilities'], { tty: true, fetcher })
  expect(table.out).toMatch(/quota\.view +读 +只有组长和管理员能看。/u)
})

it('helps in Chinese and names the flags that wait for the console', async () => {
  const all = await muse(['help'])
  expect(all.out).toContain('muse rank options')
  expect(all.out).toContain('退出码')
  const rank = await muse(['help', '数据榜'])
  expect(rank.out).toContain('--category <值>')
  expect(rank.out).toContain('（*）要等数据榜改版')
  expect((await muse(['rank', '--help'])).out).toBe(rank.out)
  expect((await muse(['--version'], { env: { MUSE_VERSION: '0.31.0' } })).out).toBe('muse 0.31.0\n')
})

it.each([
  { DSH_MUSE_TURN: 'test-turn' },
  { DSH_SESSION_ID: 's-1' },
  { DSH_SESSION_ID: 's-1', DSH_MUSE_TURN: 'test-turn', DSH_MUSE_SOCKET: 'unused' },
])('shows only native reads and candidate examples in desktop help without connecting (%o)', async (env) => {
  const { fetcher, seen } = consoleOf()
  const help = async (argv: string[]) => {
    const { code, out } = await muse(argv, { env, fetcher })
    expect(code).toBe(0)
    expect(out).not.toMatch(/任务表|改动记录|tasks history|tasks --mine|--task\b|--session|MUSE_SESSION_FILE|能看的和网页上一样|管理台新加的当天就能用/u)
    return out
  }
  const all = await help(['--help'])
  expect(all).toContain('选题候选')
  expect(all).toContain('muse tasks candidates')
  expect(all).toContain('本轮可用的查询')
  expect(all).toContain('muse rank options')
  expect(await help([])).toBe(all)
  const candidates = await help(['tasks', 'candidates', '--help'])
  expect(candidates).toContain('muse tasks candidates --line A')
  expect(candidates).toContain('muse tasks candidates --q 重生')
  for (const argv of [['tasks', '--help'], ['help', 'tasks'], ['任务表', '-h'], ['帮助', '任务表', '候选'],
    ['tasks', 'history', '--help'], ['帮助', '任务表', '改动记录']]) expect(await help(argv)).toBe(candidates)
  expect(await help(['rank', '--help'])).toContain('--category <值>')
  expect(seen).toEqual([])
})

it('keeps task table and history help for standalone and cloud commands', async () => {
  const { fetcher, seen } = consoleOf()
  const all = await muse(['--help'], { fetcher })
  expect(all.out).toContain('任务表的每一行')
  expect(all.out).toContain('muse tasks history')
  expect(all.out).toContain('MUSE_SESSION_FILE')
  expect((await muse(['help', 'tasks'], { fetcher })).out).toContain('muse tasks --mine')
  expect((await muse(['任务表', '改动记录', '--help'], { fetcher })).out).toContain('muse tasks history --task 42')
  const cloud = { MUSE_CLI_TURN_ONLY: '1', DSH_SESSION_ID: 's-1', DSH_MUSE_TURN: 'test-turn' }
  expect((await muse(['--help'], { env: cloud, fetcher })).out).toBe(all.out)
  expect(seen).toEqual([])
})
