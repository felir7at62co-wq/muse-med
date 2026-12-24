/** Native console tools use the current login, the actual server offer and one live Desktop approval. */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import { afterEach, expect, it, vi } from 'vitest'
import { MuseConsoleClient, type MuseConsoleAbility } from '../src/console.ts'
import { abilitiesInTurn, mountMuseConsoleTools } from '../src/console-tools.ts'
import { mountMuseKnowledgeTool } from '../src/knowledge-tool.ts'
import { writeMuseSession } from '../src/session.ts'

const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const clean of cleanup.splice(0)) await clean()
  vi.restoreAllMocks()
})

const nameOf = (input: RequestInfo | URL) => new URL(input instanceof Request ? input.url : input)
type Ask = { reason: string; desktopOnly: boolean; signal: AbortSignal; toolName: string }
const entry = (name: string, kind: 'read' | 'change', fields: Partial<MuseConsoleAbility> = {}): MuseConsoleAbility =>
  ({ name, kind, title: name, summary: name, available: true, confirm: 'none', ...fields })

/** The proof and HTTP service are fixtures. The tool registrations, dispatch, transport and account file are real. */
async function fixture(approval = true) {
  const cwd = await mkdtemp(join(tmpdir(), 'muse-native-console-'))
  const sessionFile = join(cwd, 'session.json')
  const baseUrl = 'https://muse.test'
  const login = () => writeMuseSession(sessionFile, { baseUrl, username: 'test-user', cookie: '__Host-muse=' + 'A'.repeat(43) })
  const ctx = new Context()
  cleanup.push(async () => { await ctx.fiber.dispose(); await rm(cwd, { recursive: true, force: true }) })
  await login()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const source = { verified: true }
  const entries = [
    entry('usage.person', 'read'), entry('records.save', 'read'), entry('knowledge.links', 'read'),
    entry('scripts.finalize', 'change'), entry('feedback.handle', 'change'), entry('data.reserve.add', 'change'),
    entry('knowledge.suggest', 'change', { confirm: 'card' }),
    entry('scripts.lineage', 'change', { confirm: 'card' }),
    ...['scripts.claim', 'scripts.release', 'scripts.assign'].map(name => entry(name, 'change', { detachedClaim: true })),
    entry('tasks.list', 'read'), entry('projects.add', 'change'), entry('scripts.hand_in', 'change'),
    entry('people.list', 'read', { available: false }), entry('data.settings', 'change', { available: false }),
    entry('usage.overview', 'change'), entry('scripts.save', 'read'),
  ]
  const permissions = { version: 2, at: 1, me: { id: 'one', name: 'test-user', role: 'member' }, abilities: entries }
  const plan: Record<string, unknown> = { state: 'prepared', card: '核对所选剧本的当前版本', token: 'private-plan', expiresInMs: 60_000, detachedClaim: true }
  const paths: string[] = []
  let prepared: string | undefined
  const hook = {
    afterRead: async () => {},
    prepare: async () => Response.json({ ability: prepared, ...plan }),
    commit: async () => Response.json({ state: 'done', at: 2, ability: prepared, result: { changed: true } }),
  }
  const fetcher: typeof fetch = async (input, init) => {
    const url = nameOf(input)
    const path = url.pathname.replace(/^\/console\/api\/(?:muse\/)?/u, '')
    paths.push(path)
    if (path === 'abilities') return Response.json(permissions)
    if (path === 'prepare') {
      if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body')
      prepared = (JSON.parse(init.body) as { ability: string }).ability
      return hook.prepare()
    }
    if (path === 'commit') {
      if (init?.body !== JSON.stringify({ token: plan.token })) throw new Error('Wrong plan')
      return hook.commit()
    }
    await hook.afterRead()
    if (path === 'records/csv') return new Response('column\nrecord\n', { headers: { 'content-type': 'text/csv' } })
    return Response.json({ version: 2, result: { subject: 'private-result', audience: url.searchParams.get('audience') } })
  }
  const client = new MuseConsoleClient({ baseUrl, sessionFile, consolePath: '/console/api', requestTimeoutMs: 5000, fetcher })
  const ask = vi.fn(async (_request: Ask) => 'allowed-once')
  const money = vi.fn(async (_request: Ask) => 'allowed-once')
  const bot = vi.fn(() => 'owner')
  await ctx.plugin({ inject: ['tools'], apply(scope: Context) {
    scope.provide('sessionController', { isDesktopOwnerTurn: () => source.verified } as never)
    scope.provide('connection', { desktopPeer: 'this-desktop' } as never)
    scope.provide('museSpend', { whoAsked: bot } as never)
    if (approval) scope.provide('approval', { requestAsk: ask, requestMoney: money, allowAsks: () => () => {},
      allowMoneyAsks: () => () => {} } as never)
    scope.effect(() => () => { client.dispose() }, 'dispose native console fixture')
    mountMuseConsoleTools(scope, client)
    mountMuseKnowledgeTool(scope, client)
  } })
  const agent = { id: 'root', session: { header: { cwd } } }
  let call = 0
  const run = async (name: string, args: Record<string, unknown>) => {
    const result = await executeToolFixture(ctx, { name, callId: ToolCallId('tool-' + String(++call)),
      signal: new AbortController().signal, arguments: args, agent: agent as never })
    const text = (result as { content: { text: string }[] }).content[0]?.text ?? '{}'
    expect(text).not.toContain('private-plan')
    expect(text).not.toContain('A'.repeat(43))
    return JSON.parse(text) as Record<string, unknown>
  }
  const read = (name: string) => run('muse_console_read', { do: name })
  const write = (name: string, args: Record<string, unknown> = {}) => run('muse_console_change', { do: name, args })
  return { cwd, login, source, client, paths, plan, entries, hook, ask, money, bot, run, read, write }
}

it('intersects the offer before advertising, reading or changing anything, including the read-only CLI', async () => {
  const { read, write, client, paths } = await fixture()
  const list = await read('abilities')
  expect((list.abilities as MuseConsoleAbility[]).map(item => item.name)).toEqual([
    'usage.person', 'records.save', 'knowledge.links', 'scripts.finalize', 'feedback.handle', 'data.reserve.add',
    'scripts.lineage', 'scripts.claim', 'scripts.release', 'scripts.assign',
  ])
  expect(list.abilities).toContainEqual(expect.objectContaining({ name: 'scripts.finalize', confirm: 'once' }))
  expect(list.abilities).toContainEqual(expect.objectContaining({ name: 'feedback.handle', confirm: 'when-replying-or-archiving' }))
  expect(JSON.stringify(list)).not.toContain('"card"')
  expect((await abilitiesInTurn(client, 'desktop')).abilities.map(item => item.name)).toEqual(['usage.person', 'knowledge.links'])
  expect(await read('usage.person')).toMatchObject({ state: 'done', result: { result: { subject: 'private-result' } } })
  paths.length = 0
  for (const action of ['tasks.list', 'scripts.save', 'unknown', 'scripts.finalize']) expect(await read(action)).toMatchObject({ state: 'refused' })
  for (const action of ['projects.add', 'scripts.hand_in', 'knowledge.suggest', 'usage.overview', 'unknown']) expect(await write(action)).toMatchObject({ state: 'unavailable' })
  expect(paths).toEqual([])
  expect(await write('data.settings')).toMatchObject({ state: 'unavailable' })
  expect(await read('people.list')).toMatchObject({ state: 'refused' })
  expect(paths).toEqual(['abilities', 'abilities'])
})

it('never falls back to a Bot owner on a remote or unproven Desktop turn', async () => {
  const { source, read, write, run, paths, bot } = await fixture()
  source.verified = false
  expect(await read('usage.person')).toMatchObject({ state: 'refused' })
  expect(await write('scripts.finalize')).toMatchObject({ state: 'refused' })
  expect(await run('muse_kb', { do: 'links', node: 'drama:1' })).toMatchObject({ state: 'refused' })
  expect(bot).not.toHaveBeenCalled()
  expect(paths).toEqual([])
  expect(await run('muse_kb', { do: 'search', q: 'test' })).toMatchObject({ state: 'done', audience: 'company' })
  source.verified = true
  expect(await run('muse_kb', { do: 'links', node: 'drama:1' })).toMatchObject({ state: 'done', result: { result: { audience: null } } })
})

it('uses a single desktop approval for a sensitive change even when the server says none', async () => {
  const { ask, money, paths, write } = await fixture()
  expect(await write('scripts.finalize')).toMatchObject({ state: 'done', confirmed: 'allowed-once' })
  expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    desktopOnly: true, reason: '核对所选剧本的当前版本', toolName: 'muse_console_change',
  }))
  expect(money).not.toHaveBeenCalled()
  expect(paths).toEqual(['abilities', 'prepare', 'commit'])
})

it('keeps stricter server requirements and distinguishes internal feedback updates from sending a reply', async () => {
  const { ask, money, plan, write } = await fixture()
  for (const args of [{ status: 'read' }, { reply: '答复' }, { archive: true }]) {
    expect(await write('feedback.handle', args)).toMatchObject({ state: 'done' })
  }
  expect(await write('knowledge.suggest')).toMatchObject({ state: 'unavailable' })
  expect(ask).toHaveBeenCalledTimes(2)
  expect(await write('scripts.lineage')).toMatchObject({ confirmed: 'allowed-once' })
  expect(ask).toHaveBeenCalledTimes(3)
  plan.ownerOnly = true
  expect(await write('data.reserve.add')).toMatchObject({ confirmed: 'allowed-once' })
  expect(money).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ desktopOnly: true }))
})

it('preserves multiline reply text even on a server with a shortened preview', async () => {
  const { write, ask, plan } = await fixture()
  const reply = '请先核实。\n' + '验证原文'.repeat(80) + '\n这是最后一行。'
  plan.card = '处理意见\n回复：请先核实。…'
  await write('feedback.handle', { reply })
  expect(ask).toHaveBeenCalledWith(expect.objectContaining({ reason: `${plan.card}\n完整回复：${reply}` }))
  plan.card = `处理意见\n回复：${reply}`
  await write('feedback.handle', { reply })
  expect(ask).toHaveBeenLastCalledWith(expect.objectContaining({ reason: plan.card }))
})

it('explains a rejected status update without losing an existing reply or submitting again', async () => {
  const { hook, write, paths, ask } = await fixture()
  hook.prepare = async () => Response.json({ error: 'feedback_reply_required' }, { status: 409 })
  const guidance: unknown = expect.stringContaining('原意见已有答复')
  expect(await write('feedback.handle', { status: 'resolved' })).toMatchObject({ state: 'failed', guidance })
  expect(ask).not.toHaveBeenCalled()
  expect(paths).toEqual(['abilities', 'prepare'])
})

it('measures the full JSON request in bytes and never truncates a large episode', async () => {
  const { entries, write, paths, ask, read } = await fixture()
  entries.push(entry('scripts.save', 'change', { args: { order: '集数', content: '最多 200 万字符' } }))
  const list = await read('abilities')
  const sizeLimit: unknown = expect.stringContaining('64 KiB')
  expect(list.abilities).toContainEqual(expect.objectContaining({
    name: 'scripts.save', args: { order: '集数', content: sizeLimit },
  }))
  paths.length = 0
  const args = { id: 1, order: 2, version: 3, content: '字'.repeat(22000) }
  expect(await write('scripts.save', args)).toMatchObject({ state: 'failed', guidance: sizeLimit })
  expect(paths).toEqual(['abilities'])
  expect(ask).not.toHaveBeenCalled()
  const overhead = Buffer.byteLength(JSON.stringify({ ...args, content: '', ability: 'scripts.save' }))
  const content = 'a'.repeat(64 * 1024 - overhead)
  expect(await write('scripts.save', { ...args, content })).toMatchObject({ state: 'done', confirmed: 'allowed-once' })
})

it.each(['scripts.claim', 'scripts.release', 'scripts.assign'])('requires detached %s at both stages', async (name) => {
  const { entries, plan, paths, read, write, ask } = await fixture()
  const index = entries.findIndex(item => item.name === name)
  entries[index] = entry(name, 'change')
  expect(JSON.stringify((await read('abilities')).abilities)).not.toContain(name)
  expect(await write(name)).toMatchObject({ state: 'unavailable' })
  expect(paths).not.toContain('prepare')
  entries[index] = entry(name, 'change', { detachedClaim: true })
  delete plan.detachedClaim
  expect(await write(name, { detachedClaim: true })).toMatchObject({ state: 'unavailable' })
  expect(paths).not.toContain('commit')
  expect(ask).not.toHaveBeenCalled()
  plan.detachedClaim = true
  expect(await write(name)).toMatchObject({ state: 'done', confirmed: name === 'scripts.claim' ? 'direct' : 'allowed-once' })
})

it.each(['rejected', 'allowed', 'unavailable', 'cancelled'])('does not submit on %s', async (answer) => {
  const { ask, paths, write } = await fixture()
  ask.mockResolvedValueOnce(answer)
  expect(await write('scripts.finalize')).toMatchObject({ state: 'not-confirmed' })
  expect(paths).toEqual(['abilities', 'prepare'])
})

it('does not silently approve without the desktop approval service', async () => {
  const { paths, write } = await fixture(false)
  expect(await write('scripts.finalize')).toMatchObject({ state: 'not-confirmed' })
  expect(paths).toEqual(['abilities', 'prepare'])
})

it.each(['revision', 'event', 'turn', 'expiry'])('rechecks %s after the answer, before committing', async (caseName) => {
  const { login, source, client, paths, ask, write } = await fixture()
  const time = performance.now()
  const clock = vi.spyOn(performance, 'now').mockReturnValue(time)
  ask.mockImplementationOnce(async ({ signal }) => {
    if (caseName === 'revision') await login()
    if (caseName === 'turn') source.verified = false
    if (caseName === 'event') {
      client.loginChanged()
      expect(signal.aborted).toBe(true)
    }
    if (caseName === 'expiry') clock.mockReturnValue(time + 61_000)
    return 'allowed-once'
  })
  expect(await write('scripts.finalize')).toMatchObject({ state: 'not-confirmed' })
  expect(paths).toEqual(['abilities', 'prepare'])
})

it('rejects substituted or unreadable plans without exposing tokens or displaying an unrelated prompt', async () => {
  const { ask, plan, paths, write } = await fixture()
  expect(await write('scripts.finalize', { ability: 'projects.add' })).toMatchObject({ state: 'refused' })
  expect(paths).toEqual([])
  plan.ability = 'other'
  expect(await write('scripts.finalize')).toMatchObject({ state: 'failed', code: 'invalid-response' })
  delete plan.ability
  plan.card = ' '
  expect(await write('scripts.finalize')).toMatchObject({ state: 'failed', code: 'invalid-response' })
  plan.expiresInMs = 0
  expect(await write('scripts.finalize')).toMatchObject({ state: 'failed', code: 'invalid-response' })
  expect(ask).not.toHaveBeenCalled()
  expect(paths).not.toContain('commit')
})

it.each(['disconnect', 'wrong-action', 'login'])('does not retry on an uncertain receipt after %s', async (reason) => {
  const { hook, login, paths, write } = await fixture()
  hook.commit = async () => {
    if (reason === 'disconnect') throw new Error('lost response')
    if (reason === 'login') await login()
    return Response.json({ state: 'done', at: 2, ability: reason === 'login' ? 'scripts.finalize' : 'other', result: {} })
  }
  expect(await write('scripts.finalize')).toMatchObject({ state: 'unknown' })
  expect(paths).toEqual(['abilities', 'prepare', 'commit'])
})

it('discards stale reads and cleans up only its own export file on a login change', async () => {
  const { cwd, hook, login, read } = await fixture()
  await writeFile(join(cwd, 'muse-records.csv'), 'existing')
  hook.afterRead = login
  expect(JSON.stringify(await read('usage.person'))).not.toContain('private-result')
  expect(await read('records.save')).toMatchObject({ state: 'failed' })
  expect(await readdir(cwd)).toEqual(['muse-records.csv', 'session.json'])
  expect(await readFile(join(cwd, 'muse-records.csv'), 'utf8')).toBe('existing')
  hook.afterRead = async () => {}
  expect(await read('records.save')).toMatchObject({ state: 'done', file: 'muse-records-2.csv', rows: 1 })
})
