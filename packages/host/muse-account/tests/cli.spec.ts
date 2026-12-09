/** `muse`: console reads under the saved sign-in, a table for a person and one JSON object for everything else. */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as Net from 'node:net'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { runMuseCli } from '../src/cli/run.ts'
import { timeText, yuanText } from '../src/cli/commands.ts'
import { TURN_REPLY_MAX_BYTES } from '../src/cli/turn-wire.ts'
import { MuseTurnClient, MuseTurnRefusal } from '../src/cli/turn.ts'
import { MuseConsoleError } from '../src/console.ts'
import { commandLine, whoamiText, widthOf } from '../src/cli/render.ts'
import { parseMuseCli } from '../src/cli/parse.ts'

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
vi.mock('node:net', async load => ({ ...await load<typeof import('node:net')>() }))

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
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

interface Run { tty?: boolean; env?: NodeJS.ProcessEnv; fetcher?: typeof fetch; now?: () => Date }
async function muse(argv: string[], { tty = false, env = {}, fetcher, now = () => NOW }: Run = {}) {
  let out = ''
  let err = ''
  const code = await runMuseCli({
    argv, env: { MUSE_SESSION_FILE: sessionFile, ...env }, home, now, ...fetcher === undefined ? {} : { fetcher },
    stdout: { isTTY: tty, write: (text) => { out += text } }, stderr: { write: (text) => { err += text } },
  })
  return { code, out, err, json: out.trim().startsWith('{') ? JSON.parse(out) as Record<string, unknown> : undefined }
}

const reads = <T extends { path: string }>(seen: T[]): T[] => seen.filter(request => request.path !== '/console/api/muse/abilities')

it('runs the Muse CLI entry as a process with its release and exact exit code', async () => {
  const launcher = fileURLToPath(new URL('../src/cli/bin.ts', import.meta.url))
  const root = fileURLToPath(new URL('../../../../', import.meta.url))
  const env = { MUSE_VERSION: 'fixture-release', MUSE_SESSION_FILE: sessionFile, SystemRoot: process.env.SystemRoot,
    TEMP: home, TMP: home, TMPDIR: home, TSX_TSCONFIG_PATH: join(root, 'tsconfig.base.json') }
  const execute = promisify(execFile)
  const run = (...args: string[]) => execute(process.execPath, ['--import', 'tsx/esm', launcher, ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 15_000 })
  const version = await run('--version')
  expect(version.stdout.trimEnd()).toBe('muse fixture-release')
  expect(version.stderr).toBe('')
  await expect(run('do')).rejects.toMatchObject({ code: 2, stderr: '' })
}, 30_000)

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
  [['rank', '--page', '0'], '--page 要写 1 或更大'],
  [['rank', '--limit', '101'], '--limit 要写 1 到 100'],
  [['rank', '--limit', '1.5'], '--limit 要写 1 到 100'],
  [['rank', '--q', '  '], '--q 要写 1 到 100 个字'],
  [['rank', '--date', '明天'], '--date 要写日期'],
  [['rank', '--last', 'two weeks'], '--last 要写几天'],
  [['rank', '--last', '0d'], '--last 要写几天'],
  [['rank', '--month', '上个月'], '--month 要写年月'],
  [['rank', '--month', '2026-13'], '--month 要写年月'],
  [['rank', '--month', '2027-01'], '还没到'],
  [['rank', '--from', '12-04', '--to', '12-01'], '起止日期反了'],
  [['rank', 'douyin', '--days', '14'], '--days 只在写了作品编号时用'],
  [['rank', 'douyin', 'hongguo:9', '--limit', '5'], '--limit 只在不写作品编号时用'],
  [['usage', '--team', '--id', 'alice'], '--team 看的是总览'],
  [['usage', '--kind', '出图'], '--kind 只在 --team 时用'],
  [['usage', '阿云', '--id', 'alice'], '人名和 --id 只写一个'],
  [['rank', 'options', '不支持'], '不认「不支持」'],
  [['rank', '--date', '12-01', '--date', '12-02'], '--date 写了两次'],
  [['rank', '--list'], '--list 后面要跟一个值'],
  [['rank', '--list', '--platform', '红果'], '--list 后面要跟一个值'],
  [['script', '3', '4'], '不认「4」'],
  [['scripts', '--mine=true'], '--mine 后面不跟值'],
  [['muse'], '没有「muse」这条命令'],
  [['abilities', 'extra'], 'muse abilities 不带参数'],
  [['do'], '后面先写能力名'],
  [['do', 'DATA'], '后面先写能力名'],
  [['do', 'data.boards', 'platform'], '键=值'],
  [['do', 'data.boards', 'platform=红果', 'platform=抖音'], 'platform 写了两次'],
  [['rank', '--session='], '--session 后面要跟登录文件的路径'],
  [['rank', '--session'], '--session 后面要跟登录文件的路径'],
] as [string[], string][])('rejects invalid options in %j before looking up the account', async (argv, message) => {
  const { fetcher, seen } = consoleOf()
  const result = await muse(argv, { fetcher })
  expect(result).toMatchObject({ code: 2, json: { code: 'usage' } })
  expect(result.json).toHaveProperty('guidance', expect.stringContaining(message))
  expect(seen).toEqual([])
})

it('keeps the current month within today and converts explicit calendar dates', async () => {
  const { fetcher, seen } = consoleOf({ abilities: [{ ...BOARDS, args: { ...BOARDS.args, from: '', to: '' } }] })
  expect((await muse(['rank', '--month=2026/12'], { fetcher })).code).toBe(0)
  expect((await muse(['rank', '--from', '2026/12/01', '--to', '2026-12-03'], { fetcher })).code).toBe(0)
  expect(reads(seen).map(call => call.query)).toEqual([
    { from: '2026-12-01', to: '2026-12-04' },
    { from: '2026-12-01', to: '2026-12-03' },
  ])
})

it.each([
  { argv: ['rank', 'options'], ability: 'data.boards',
    result: { platform: 'fanqie', boards: ['阅读榜', null, '收藏榜'] },
    lines: ['番茄的榜', '阅读榜', '收藏榜'] },
  { argv: ['rank', 'douyin'], ability: 'data.douyin',
    result: { items: [{ workId: 'hongguo:319', viewCount: 130_000_000, gain: 2400, rising: true },
      { workId: 'hongguo:320', viewCount: 3000, rising: false }] },
    lines: ['抖音话题 · 最新一天', 'hongguo:319', '1.3亿', '2400', '是'] },
  { argv: ['rank', 'douyin', 'hongguo:319'], ability: 'data.douyin',
    result: { id: 'hongguo:319', topic: '雾城', days: 7, points: [{ day: '2026-12-04', viewCount: 3000 }] },
    lines: ['抖音话题 · 雾城 · 7 天', '2026-12-04', '3000'] },
  { argv: ['rank', 'reserve', '--limit', '1'], ability: 'data.reserve',
    result: { filter: 'queued', page: 2, total: 4, items: [{ work: { title: '雾城旧事', id: 'hongguo:319', episodeCount: 34 },
      job: { state: 'queued' }, script: {} }] },
    lines: ['储备 · queued · 第 2 页 · 共 4 部', '雾城旧事', '34', '有', '下一页：muse rank reserve --page 3 --limit 1'] },
  { argv: ['scripts', '--ours', '--status', '待查'], ability: 'scripts.list',
    result: { rows: [{ id: 3, title: '城'.repeat(25), state: 'new_status', chars: 400, hold: { who: '阿云', nextStep: { label: '审稿' } } }] },
    lines: ['剧本库', '城'.repeat(19) + '…', 'new_status', '阿云', '审稿'] },
  { argv: ['script', '42'], ability: 'scripts.read',
    result: { script: { id: 42, title: '旧事', status: 'checking', episodes: 2, chars: 52_000, hold: { who: '阿云', nextStep: { label: '审稿' } } },
      episodes: { episodes: [{ order: 1, title: '回家', han: 380, content: '门开了。\r\n她来了。' }, { order: 2, han: 88, content: '天亮了。' }] } },
    lines: ['剧本 42 · 旧事', '状态：checking', '谁在做：阿云 · 下一步：审稿', '第 1 集 回家', '门开了。\n她来了。', '第 2 集\n天亮了。'] },
  { argv: ['script', '43'], ability: 'scripts.read',
    result: { script: { id: 43, title: '夜雨', state: 'final', hold: null }, exam: { reason: 'held' } },
    lines: ['剧本 43 · 夜雨', '状态：final', '谁在做：没人', '这本在对照考试里，正文不给。'] },
  { argv: ['tasks'], ability: 'tasks.list',
    result: { rows: [{ id: 3, title: '雾城', editor: 'uid-li', group: 'dept-a', stage: { name: '转写', done: 2, total: 3 }, due: '12-04' },
      { id: 4, title: '远山', editor: '阿先', group: 'dept-b', stage: { name: '精修' } }],
    names: { 'uid-li': '李明', 'dept-b': '旧分组' }, groups: [{ lead: 'dept-a', name: '制作组' }] },
    lines: ['任务表 · 2 行', '李明', '制作组', '转写 2/3', '12-04', '阿先', '旧分组', '精修'] },
  { argv: ['tasks', 'candidates'], ability: 'tasks.candidates',
    result: { day: '2026-12-04', gaps: ['B'], lines: { A: [
      { title: '海边', data: { marks: { score: 98 } }, taken: { name: '阿云' } }, { title: '远山', taken: {} }, { title: '新稿' },
    ] } },
    lines: ['候选 · 2026-12-04', '今天没拿到：B', '海边', '98', '阿云', '远山', '有', '新稿'] },
  { argv: ['tasks', 'history', '--tags'], ability: 'tasks.history',
    result: { entries: [{ at: '2026-12-04T02:00:00Z', who: '阿云', task: 3, changes: [{ field: '题材', before: '', after: '科幻' }], undone: true },
      { at: '既往', who: '阿先', task: 4 }] },
    lines: ['任务表 · 改动记录', '12-04 10:00', '阿云', '题材： → 科幻', '撤回了', '既往'] },
  { argv: ['usage', '--team', '--kind', '出图'], ability: 'usage.overview',
    result: { range: 'today', totals: { tokens: 12_000, videos: 1, totalFen: 250, fen: 100, unpriced: 'unknown' },
      people: [{ name: '阿云', department: '制作组', images: 5, totalFen: 250 }] },
    lines: ['用量 · 总览 · 今天', '字数（token）：1.2万', '出片：1', '花费：¥2.50', '没有价格的：0', '阿云', '制作组'] },
  { argv: ['usage', '阿云'], ability: 'usage.person',
    result: { range: 'month', person: { name: '阿云', department: '制作组' }, totals: { images: 5, videos: null, fen: 150 },
      projects: [{ project: '雾城', fen: 100 }, { key: '其余', fen: 50 }] },
    lines: ['用量 · 阿云 · 制作组 · 本月', '出图：5', '花费：¥1.50', '雾城', '¥1.00', '其余', '¥0.50'] },
])('formats $ability in a terminal', async ({ argv, ability, result, lines }) => {
  const { fetcher } = consoleOf({ abilities: [{ name: ability, kind: 'read' }], reads: { [ability]: result } })
  const rendered = await muse(argv, { tty: true, fetcher })
  expect(rendered.code, rendered.err).toBe(0)
  for (const part of lines) expect(rendered.out).toContain(part)
})

it.each([
  { argv: ['rank', 'options'], ability: 'data.boards', result: {}, message: '这个平台现在没有榜' },
  { argv: ['rank', '--date', '12-04'], ability: 'data.boards',
    result: { platform: 'future', board: '自定义榜', boards: ['自定义榜'] }, message: 'future · 自定义榜 · 12-04' },
  { argv: ['rank', 'douyin', 'hongguo:319'], ability: 'data.douyin',
    result: { id: 'hongguo:319' }, message: '数据站还没有读到抖音话题的播放量' },
  { argv: ['rank', 'reserve'], ability: 'data.reserve', result: { page: 1, items: [] }, message: '这一档没有作品' },
  { argv: ['scripts', '--cursor', 'end'], ability: 'scripts.list', result: { rows: [], next: '' }, message: '没有对得上的剧本' },
  { argv: ['script', '13'], ability: 'scripts.read', result: { script: { id: 13, title: '夜雨' } }, message: '这一段没有正文' },
  { argv: ['tasks'], ability: 'tasks.list', result: {}, message: '任务表里没有这个账号能看的行' },
  { argv: ['tasks', 'candidates'], ability: 'tasks.candidates', result: {}, message: '没有对得上的候选' },
  { argv: ['tasks', 'history'], ability: 'tasks.history', result: {}, message: '没有改动记录' },
  { argv: ['usage', '--team'], ability: 'usage.overview', result: {}, message: '这段时间没有用量' },
  { argv: ['usage'], ability: 'usage.person', result: { person: { name: '阿云' }, projects: [] }, message: '这段时间没有分项目的用量' },
])('tells the terminal what is missing from $argv', async ({ argv, ability, result, message }) => {
  const { fetcher } = consoleOf({ abilities: [{ name: ability, kind: 'read' }], reads: { [ability]: result } })
  const rendered = await muse(argv, { tty: true, fetcher })
  expect(rendered.code, rendered.err).toBe(0)
  expect(rendered.out).toContain(message)
  expect(rendered.out).not.toContain('下一页')
})

it('writes JSON in a terminal when requested and uses the default login location', async () => {
  const directory = join(home, '.muse', 'muse-account')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'session.json'), JSON.stringify({ baseUrl: ORIGIN, cookie: '__Host-muse=' + TOKEN, username: 'ben', revision: 'r1' }))
  const { fetcher } = consoleOf()
  vi.stubGlobal('fetch', fetcher)
  expect((await muse(['--json', 'tasks'], { tty: true, env: { MUSE_SESSION_FILE: undefined } })).json).toMatchObject({ ok: true, do: 'tasks.list' })
  expect((await muse(['usage', '--session=' + home], { fetcher })).json).toHaveProperty('guidance', expect.stringContaining('读不了登录文件'))
  for (const value of [42, {}, { baseUrl: null }]) {
    await writeFile(sessionFile, JSON.stringify(value))
    const refused = await muse(['usage'], { fetcher })
    expect(refused).toMatchObject({ code: 4, json: { code: 'sign-in-required' } })
    expect(refused.json).toHaveProperty('guidance', expect.stringContaining('没有可用的主站地址'))
  }
  expect((await muse(['--version'])).out).toContain('不知道版本')
  expect((await muse(['help', 'script'])).out).toContain('编号：剧本编号')
  expect((await muse(['help', 'tasks'])).out).toMatch(/--mine\s+只看分给我的行/u)
  const { request } = parseMuseCli(['script', '14', '--count', '10'], { today: '2026-12-04' })
  if (request.kind !== 'read') throw new Error('Expected a script query')
  expect(commandLine(request.line, { count: '5' })).toBe('muse script 14 --count 5')
})

it.each([new TypeError('private error text'), 'private thrown value'])('redacts an unexpected command failure', async (error) => {
  const result = await muse(['usage'], { now: () => { throw error } })
  expect(result).toMatchObject({ code: 3, json: { code: 'unavailable' } })
  expect(result.json).toHaveProperty('guidance', expect.stringContaining(error instanceof Error ? 'TypeError' : 'unknown'))
  expect(result.out).not.toContain('private')
})

it('uses the server fallback for an unavailable ability without a reason', async () => {
  const { fetcher } = consoleOf({ abilities: [{ name: 'tasks.list', kind: 'read', available: false }] })
  expect((await muse(['tasks'], { fetcher })).json).toHaveProperty('guidance', 'tasks.list 现在不能用。')
  expect((await muse(['abilities'], { fetcher, tty: true })).out).toMatch(/tasks\.list +读 +不能/u)
})

it('shows a negative rank change, accepts partial rows and treats an old page without a number as page one', async () => {
  const { fetcher } = consoleOf({ abilities: [BOARDS, { name: 'data.reserve', kind: 'read' }], reads: {
    'data.boards': { items: [{ position: 2, work: { title: '雾城', rankChange: -3 } }, { position: false, work: { title: '山外', rankChange: 0 } }, { position: { data: 'unexpected' } }] },
    'data.reserve': { total: 6, items: [{ work: { title: '远山' }, script: null }] },
  } })
  expect((await muse(['rank'], { fetcher, tty: true })).out).toContain('↓3')
  expect((await muse(['rank', 'reserve'], { fetcher })).json).toHaveProperty('next', 'muse rank reserve --page 2 --limit 1')
  const partial = await muse(['rank', 'reserve'], { tty: true, fetcher })
  expect(partial.out).not.toContain('剧本')
  expect(yuanText(null)).toBe('')
  expect(timeText(Date.parse('2026-12-04T02:00:00Z'))).toBe('12-04 10:00')
  expect(timeText(undefined)).toBe('')
  expect(widthOf('A￥𠀀')).toBe(5)
  expect(whoamiText({ id: 'account-a', name: '新人', role: 'observer' }, ORIGIN)).toContain('新人（observer）')
})

it('keeps a non-object console result in JSON and shows the terminal empty text', async () => {
  const { fetcher } = consoleOf({ reads: { 'scripts.list': ['legacy rows'] } })
  expect((await muse(['scripts'], { fetcher })).json).toHaveProperty('result', ['legacy rows'])
  expect((await muse(['scripts'], { tty: true, fetcher })).out).toContain('没有对得上的剧本')
})

/** Run a local fixture Host. Every peer and its pathname belong to this test. */
async function turnServer(reply: (peer: Socket, request: unknown) => void) {
  const socket = process.platform === 'win32' ? '\\\\.\\pipe\\muse-cli-test-' + randomUUID() : join(home, 'turn.sock')
  const peers = new Set<Socket>()
  const server = createServer((peer) => {
    peers.add(peer)
    peer.on('close', () => { peers.delete(peer) })
    peer.on('error', () => {})
    peer.setEncoding('utf8')
    let text = ''
    const receive = (chunk: string) => {
      text += chunk
      const newline = text.indexOf('\n')
      if (newline < 0) return
      peer.off('data', receive)
      reply(peer, JSON.parse(text.slice(0, newline)))
    }
    peer.on('data', receive)
  })
  const listening = once(server, 'listening')
  server.listen(socket)
  onTestFinished(async () => {
    for (const peer of peers) peer.destroy()
    await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  })
  await listening
  return { socket, env: { DSH_MUSE_SOCKET: socket, DSH_MUSE_TURN: 'fixture-turn' } }
}

it.each([
  { reply: '{opaque user data', error: 'invalid-response' },
  { reply: '{"ok":true}', error: 'invalid-response' },
  { reply: '{"ok":true,"answer":{"version":2,"at":1,"do":"tasks.list","result":[]}}', error: 'invalid-response' },
  { reply: '{"ok":true,"abilities":{"at":1,"outside":false,"abilities":[]}}', error: 'invalid-response', read: true },
  { reply: undefined, error: 'timeout' },
])('classifies an invalid or interrupted turn reply as $error', async ({ reply, error, read }) => {
  const { socket } = await turnServer((peer) => { if (reply !== undefined) peer.end(reply) })
  const client = new MuseTurnClient(socket, 'fixture-turn', reply === undefined ? 30 : 4000)
  const result = read === true ? client.ability('tasks.list', {}) : client.abilities()
  await expect(result).rejects.toMatchObject({ code: error })
})

it('keeps a completed turn reply when the socket reports a late error', async () => {
  const abilities = { outside: true, at: 2, abilities: [] }
  const { socket } = await turnServer(peer => peer.end(JSON.stringify({ ok: true, abilities })))
  const dial = Net.createConnection
  let client: Socket | undefined
  vi.spyOn(Net, 'createConnection').mockImplementation((...args) => {
    client = dial(...args)
    return client
  })
  await expect(new MuseTurnClient(socket, 'fixture-turn', 4000).abilities()).resolves.toEqual(abilities)
  if (client === undefined) throw new Error('Expected the fixture connection')
  const destroyed = vi.spyOn(client, 'destroy')
  client.emit('error', new Error('late socket error'))
  expect(destroyed).not.toHaveBeenCalled()
})

it('caps the size of a turn reply', async () => {
  const { socket } = await turnServer((peer) => { peer.end(Buffer.alloc(TURN_REPLY_MAX_BYTES + 1, 65)) })
  await expect(new MuseTurnClient(socket, 'fixture-turn', 10_000).abilities()).rejects.toMatchObject({ code: 'invalid-response' })
}, 15_000)

it('keeps turn-specific refusal details and maps known or newer Host errors', async () => {
  let response: { code: string; reason?: string } = { code: 'not-your-turn', reason: 'fixture reason' }
  const { env } = await turnServer((peer, request) => {
    expect(request).toMatchObject({ version: 1, turn: 'fixture-turn', do: 'abilities' })
    peer.end(JSON.stringify({ ok: false, guidance: 'fixture guidance', ...response }))
  })
  expect(await muse(['usage'], { env })).toMatchObject({ code: 1, json: { code: 'not-your-turn', reason: 'fixture reason', guidance: 'fixture guidance' } })
  response = { code: 'rate-limited' }
  const limited = await muse(['usage'], { env })
  expect(limited).toMatchObject({ code: 3, json: { code: 'rate-limited' } })
  expect(limited.json).not.toHaveProperty('reason')
  expect(limited.json).not.toHaveProperty('guidance', 'fixture guidance')
  response = { code: 'newer-host-refusal' }
  expect(await muse(['usage'], { env })).toMatchObject({ code: 3, json: { code: 'newer-host-refusal', guidance: 'fixture guidance' } })
})

it('keeps the outer read permissions when a turn has no signed-in identity or money unit', async () => {
  const { env } = await turnServer(peer => peer.end(JSON.stringify({
    ok: true, abilities: { outside: true, at: 2, abilities: [] },
  })))
  const result = await muse(['abilities'], { env })
  expect(result.json).toMatchObject({ ok: true, result: { outside: true } })
  expect(result.json).not.toHaveProperty('moneyUnit')
  expect((await muse(['whoami'], { env })).json).toHaveProperty('code', 'not-your-turn')
})

it('explains an unreadable or missing session origin without exposing its saved contents', async () => {
  const { fetcher, seen } = consoleOf()
  const unreadable = await muse(['whoami'], { env: { MUSE_SESSION_FILE: home }, fetcher })
  expect(unreadable).toMatchObject({ code: 4, json: { code: 'sign-in-required' } })
  expect(unreadable.json?.guidance).toContain('读不了登录文件')
  for (const data of [null, { cookie: TOKEN }, { baseUrl: 'https://muse.example/console', cookie: TOKEN }]) {
    await writeFile(sessionFile, JSON.stringify(data))
    const bad = await muse(['whoami'], { fetcher })
    expect(bad).toMatchObject({ code: 4, json: { code: 'sign-in-required' } })
    expect(bad.json?.guidance).toContain('没有可用的主站地址')
    expect(bad.out).not.toContain(TOKEN)
  }
  expect(seen).toHaveLength(0)
})

it.each([
  { error: new MuseConsoleError('invalid-response'), code: 'invalid-response', exit: 1, guidance: '管理台' },
  { error: new MuseTurnRefusal('future-code', '请在新版本里重试'), code: 'future-code', exit: 3, guidance: '请在新版本里重试' },
  { error: new TypeError(TOKEN), code: 'unavailable', exit: 3, guidance: 'TypeError' },
  { error: TOKEN, code: 'unavailable', exit: 3, guidance: 'unknown' },
])('keeps the CLI diagnostic bounded when the environment fails with $code', async ({ error, code, exit, guidance }) => {
  let out = ''
  const actual = await runMuseCli({
    argv: ['whoami'], env: {}, home, now: () => { throw error },
    stdout: { write: (text) => { out += text } }, stderr: { write: () => {} },
  })
  expect(actual).toBe(exit)
  const result = JSON.parse(out) as Record<string, unknown>
  expect(result).toMatchObject({ ok: false, code })
  expect(result.guidance).toContain(guidance)
  expect(out).not.toContain(TOKEN)
})
