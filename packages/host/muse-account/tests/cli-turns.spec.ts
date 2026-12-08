/** The `muse` command inside a Muse turn: a credential for each shell call, and the same read rule as muse_console_read. */
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountMuseCliTurns } from '../src/cli-turns.ts'
import { runMuseCli } from '../src/cli/run.ts'
import { TURN_REQUEST_MAX_BYTES } from '../src/cli/turn-wire.ts'
import type { ConsoleAsker } from '../src/console-tools.ts'
import { MuseConsoleError, type MuseConsoleAbilities, type MuseConsoleAbility } from '../src/console.ts'

const contexts: Context[] = []
let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'muse-turn-')) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  await rm(home, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const ability = (name: string, over: Partial<MuseConsoleAbility> = {}): MuseConsoleAbility =>
  ({ name, kind: 'read', title: name, summary: '', available: true, ...over })
const LIST = {
  version: 2 as const, at: 1, moneyUnit: 'fen' as const, me: { id: 'acct-ben', name: '本', role: 'lead' as const },
  abilities: [ability('usage.person'), ability('tasks.list'), ability('tasks.candidates', { args: { line: '', day: '' } }),
    ability('data.boards', { args: { platform: '', period: '', date: '', board: '' } }), ability('tasks.edit', { kind: 'change' }),
    ability('records.save')],
}
const CANDIDATES = { day: '2026-12-04', lines: { A: [{ title: '甲', taken: { at: 3, by: 'acct-x', name: '乙', task: 7 } }], B: [], C: [] } }
const AGENT = { id: 's-1', session: { header: { id: 's-1', cwd: '/w' } } }

/** A Host with the shell-env registry and the console tools' turn rule, where `who` is DS Bot's answer for every call. */
async function setup(who?: ConsoleAsker) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(ShellEnv)
  const client = {
    abilities: vi.fn<() => Promise<MuseConsoleAbilities>>(async () => LIST),
    ability: vi.fn(async (name: string, _args: Record<string, unknown>, _labels: unknown) =>
      ({ version: 2, at: 5, do: name, result: name === 'tasks.candidates' ? CANDIDATES : { name } })),
    dispose: () => {},
  }
  const fiber = ctx.plugin({ inject: ['tools'], apply: (scope: Context) => {
    // A stand-in for DS Bot's spending service, which says who each turn belongs to.
    scope.provide('museSpend', { ask: async () => ({ go: true }), ...who === undefined ? {} : { whoAsked: () => who } } as never)
    mountMuseCliTurns(scope, client as never, { directory: join(home, 'cli') })
  } })
  await fiber.await()
  // One shell call's environment, collected inside a call made for an agent (or for none).
  let inside: (env: Record<string, string>) => Promise<string> = async () => ''
  ctx.tools.register(defineTool({
    name: 'shell_call', description: 'Collects the shell environment.', parameters: {},
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(_args, exec) { return await inside({ ...ctx.shellEnv.collect(exec) }) },
  }))
  // `agent: null` makes a call for no agent, like a hook's command.
  const call = async (body: (env: Record<string, string>) => Promise<string>, agent: unknown = AGENT) => {
    inside = body
    return await executeToolFixture(ctx, { name: 'shell_call', callId: ToolCallId(`c-${Math.random()}`), signal: new AbortController().signal,
      arguments: {}, ...agent === null ? {} : { agent } as never })
  }
  await vi.waitFor(async () => {
    let env: Record<string, string> = {}
    await call(async (collected) => { env = collected; return '' })
    expect(env).toHaveProperty('DSH_MUSE_TURN')
  })
  return { ctx, client, fiber, call }
}

/** Run the command in a shell call's environment; the network is never reached inside a turn. */
async function muse(argv: string[], env: Record<string, string>) {
  let out = ''
  const code = await runMuseCli({
    argv, env, home, now: () => new Date('2026-12-04T02:00:00Z'),
    fetcher: async () => { throw new Error('the saved sign-in is never used inside a turn') },
    stdout: { isTTY: false, write: (text) => { out += text } }, stderr: { write: () => {} },
  })
  return { code, json: JSON.parse(out) as Record<string, unknown> }
}

/** One raw request line on the socket and its reply. */
async function raw(socket: string, line: string): Promise<Record<string, unknown>> {
  return JSON.parse(await exchange(socket, line)) as Record<string, unknown>
}

async function exchange(socket: string, line: string, halfClose = false): Promise<string> {
  return await new Promise((resolve, reject) => {
    let text = ''
    const connection = connect(socket, () => {
      if (halfClose) connection.end(line)
      else connection.write(line)
    })
    connection.setEncoding('utf8')
    connection.setTimeout(5_000, () => { connection.destroy(new Error('fixture socket did not close')) })
    connection.on('data', (chunk: string) => { text += chunk })
    connection.on('close', () => { resolve(text) })
    connection.on('error', reject)
  })
}

it('gives each shell call made for an agent its own credential and the socket, and none to a call without an agent', async () => {
  const { call } = await setup('owner')
  const seen: Record<string, string>[] = []
  await call(async (env) => { seen.push(env); return '' })
  await call(async (env) => { seen.push(env); return '' })
  await call(async (env) => { seen.push(env); return '' }, null)
  expect(seen[0]?.DSH_MUSE_TURN).not.toBe(seen[1]?.DSH_MUSE_TURN)
  if (process.platform === 'win32') expect(seen[0]?.DSH_MUSE_SOCKET).toMatch(/^\\\\\.\\pipe\\muse-cli-[a-f0-9]{32}$/u)
  else expect(seen[0]?.DSH_MUSE_SOCKET).toBe(join(home, 'cli', `${process.pid}.sock`))
  expect(seen[1]?.DSH_MUSE_SOCKET).toBe(seen[0]?.DSH_MUSE_SOCKET)
  expect(seen[2]).not.toHaveProperty('DSH_MUSE_TURN')
})

it.each(['owner', 'chat'] as const)('reads with the account\'s rights in a %s turn, and the credential ends with the call', async (who) => {
  const { call, client } = await setup(who)
  let env: Record<string, string> = {}
  let during: Awaited<ReturnType<typeof muse>> | undefined
  // The cloud Bots' copy sets MUSE_CLI_TURN_ONLY; with the credential it reads the same way.
  await call(async (collected) => { env = collected; during = await muse(['usage', '张三'], { ...collected, MUSE_CLI_TURN_ONLY: '1' }); return '' })
  expect(during?.code).toBe(0)
  expect(during?.json).toMatchObject({ ok: true, do: 'usage.person', args: { person: '张三' }, result: { name: 'usage.person' } })
  expect(client.ability).toHaveBeenCalledWith('usage.person', { person: '张三' }, { bot: undefined })
  const after = await muse(['usage', '张三'], env)
  expect(after.code).toBe(4)
  expect(after.json).toMatchObject({ ok: false, code: 'turn-ended' })
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('answers a turn this account did not ask only the outside reads, through their outside views, and never who is signed in', async () => {
  const { call, client } = await setup('elsewhere')
  const runs: Record<string, Awaited<ReturnType<typeof muse>>> = {}
  await call(async (env) => {
    runs.tasks = await muse(['tasks'], env)
    runs.mine = await muse(['tasks', '--mine'], env)
    runs.candidates = await muse(['tasks', 'candidates'], env)
    runs.whoami = await muse(['whoami'], env)
    runs.abilities = await muse(['abilities'], env)
    return ''
  })
  expect(runs.tasks?.code).toBe(1)
  expect(runs.tasks?.json).toMatchObject({ ok: false, code: 'not-your-turn' })
  expect(String(runs.tasks?.json.guidance)).toContain('muse rank')
  expect(runs.mine?.json).toMatchObject({ ok: false, code: 'not-your-turn' })
  expect(client.ability.mock.calls.map(([name]) => name)).toEqual(['tasks.candidates'])
  expect(runs.candidates?.json).toMatchObject({ ok: true, result: { lines: { A: [{ title: '甲', taken: { at: 3 } }] } } })
  expect(JSON.stringify(runs.candidates?.json)).not.toContain('acct-x')
  expect(runs.whoami?.code).toBe(1)
  const listed = runs.abilities?.json.result as { me?: unknown; abilities: { name: string }[] }
  expect(listed.me).toBeUndefined()
  expect(listed.abilities.map(item => item.name)).toEqual(['tasks.candidates', 'data.boards'])
  expect(JSON.stringify(runs.abilities?.json)).not.toContain('acct-ben')
})

it('refuses a change, an export, an unknown credential and a malformed request on the socket itself', async () => {
  const { call, client } = await setup('owner')
  const replies: Record<string, unknown>[] = []
  await call(async (env) => {
    const socket = env.DSH_MUSE_SOCKET ?? ''
    const ask = async (body: unknown) => await raw(socket, `${JSON.stringify(body)}\n`)
    replies.push(await ask({ version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.edit', args: { id: 1 } }))
    replies.push(await ask({ version: 1, turn: env.DSH_MUSE_TURN, do: 'records.save', args: {} }))
    replies.push(await ask({ version: 1, turn: 'not-a-credential', do: 'usage.person', args: {} }))
    replies.push(await raw(socket, 'not json\n'))
    replies.push(await ask({ version: 1, turn: env.DSH_MUSE_TURN, do: 'usage.person', args: [] }))
    return ''
  })
  expect(replies.map(reply => reply.code)).toEqual(['change-not-in-v1', 'not-in-v1', 'turn-ended', 'invalid-request', 'invalid-request'])
  expect(client.ability).not.toHaveBeenCalled()
})

it('answers a read when the command closes its write side without a trailing line break', async () => {
  const { call, client } = await setup('owner')
  await call(async (env) => {
    const request = JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.list', args: {} })
    const text = await exchange(env.DSH_MUSE_SOCKET!, request, true)
    expect(JSON.parse(text)).toMatchObject({ ok: true })
    return ''
  })
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('uses only the first request line in a connection', async () => {
  const { call, client } = await setup('owner')
  await call(async (env) => {
    const request = { version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.list', args: {} }
    const second = { ...request, do: 'usage.person' }
    expect(await raw(env.DSH_MUSE_SOCKET!, `${JSON.stringify(request)}\n${JSON.stringify(second)}\n`)).toMatchObject({
      ok: true, answer: { do: 'tasks.list' },
    })
    return ''
  })
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('closes a request above the line limit without dispatching a console read', async () => {
  const { call, client } = await setup('owner')
  await call(async (env) => {
    const request = JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.list',
      args: { note: 'x'.repeat(TURN_REQUEST_MAX_BYTES) } })
    expect(await exchange(env.DSH_MUSE_SOCKET!, request)).toBe('')
    return ''
  })
  expect(client.abilities).not.toHaveBeenCalled()
  expect(client.ability).not.toHaveBeenCalled()
})

it('ends an in-flight console connection when its Host scope unloads', async () => {
  const { call, client, fiber } = await setup('owner')
  const arrived = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<Awaited<ReturnType<typeof client.ability>>>()
  client.ability.mockImplementationOnce(async () => {
    arrived.resolve(undefined)
    return await finish.promise
  })
  try {
    await call(async (env) => {
      const request = JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.list', args: {} })
      const connection = exchange(env.DSH_MUSE_SOCKET!, `${request}\n`)
      await Promise.race([arrived.promise, connection.then(() => { throw new Error('fixture read never reached the console') })])
      await fiber.dispose()
      expect(await connection).toBe('')
      return ''
    })
  } finally {
    finish.resolve({ version: 2, at: 5, do: 'tasks.list', result: { name: 'tasks.list' } })
  }
})

it('keeps the socket private to this user, and unloading removes it and the variables', async () => {
  const { ctx, fiber, call } = await setup('owner')
  const socket = join(home, 'cli', `${process.pid}.sock`)
  if (process.platform !== 'win32') {
    expect((await stat(join(home, 'cli'))).mode & 0o777).toBe(0o700)
    expect((await stat(socket)).mode & 0o777).toBe(0o600)
  }
  expect(ctx.shellEnv.list().map(variable => variable.key)).toEqual(['DSH_MUSE_SOCKET', 'DSH_MUSE_TURN'])
  await fiber.dispose()
  expect(ctx.shellEnv.list()).toEqual([])
  await expect(stat(socket)).rejects.toThrow()
  let env: Record<string, string> = {}
  await call(async (collected) => { env = collected; return '' })
  expect(env).not.toHaveProperty('DSH_MUSE_TURN')
})

it('reports a console denial passed through the turn connection and keeps safe reason codes', async () => {
  const { call, client } = await setup('owner')
  client.ability.mockRejectedValueOnce(new MuseConsoleError('forbidden', 'own_page_only'))
  await call(async (env) => {
    const result = await muse(['tasks'], env)
    expect(result).toMatchObject({ code: 1, json: { ok: false, code: 'forbidden', reason: 'own_page_only' } })
    return ''
  })
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('reports a failed ability lookup without the transport details', async () => {
  const { call, client } = await setup('owner')
  client.abilities.mockRejectedValueOnce(new Error('fixture transport details'))
  await call(async (env) => {
    const reply = await raw(env.DSH_MUSE_SOCKET!, `${JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'abilities', args: {} })}\n`)
    expect(reply).toMatchObject({ ok: false, code: 'unavailable' })
    expect(reply).not.toHaveProperty('reason')
    expect(JSON.stringify(reply)).not.toContain('fixture transport details')
    return ''
  })
  expect(client.ability).not.toHaveBeenCalled()
})

it('accepts the ability list when an older console omits its money unit', async () => {
  const { call, client } = await setup('owner')
  const { moneyUnit: _moneyUnit, ...older } = LIST
  client.abilities.mockResolvedValueOnce(older)
  await call(async (env) => {
    const reply = await raw(env.DSH_MUSE_SOCKET!, `${JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'abilities', args: {} })}\n`)
    expect(reply).toMatchObject({ ok: true, abilities: { outside: false, me: older.me, abilities: older.abilities } })
    expect(reply).not.toHaveProperty(['abilities', 'moneyUnit'])
    return ''
  })
})

it('reports absent and unavailable reads with their own guidance', async () => {
  const { call, client } = await setup('owner')
  client.abilities.mockResolvedValue({ ...LIST, abilities: [
    ability('tasks.list', { available: false, reason: '任务表维护中' }),
    ability('usage.person', { available: false }),
  ] })
  await call(async (env) => {
    const ask = (name: string) => raw(env.DSH_MUSE_SOCKET!, `${JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: name, args: {} })}\n`)
    expect(await ask('tasks.past')).toMatchObject({ ok: false, code: 'not-found' })
    expect(await ask('tasks.list')).toMatchObject({ ok: false, code: 'not-available', guidance: '任务表维护中' })
    expect(await ask('usage.person')).toMatchObject({ ok: false, code: 'not-available', guidance: 'usage.person 现在不能用。' })
    return ''
  })
  expect(client.ability).not.toHaveBeenCalled()
})

it('withholds an outside result that has no supported redacted view', async () => {
  const { call, client } = await setup('elsewhere')
  await call(async (env) => {
    const reply = await raw(env.DSH_MUSE_SOCKET!, `${JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'data.boards', args: {} })}\n`)
    expect(reply).toMatchObject({ ok: false, code: 'unreadable' })
    expect(reply).not.toHaveProperty('answer')
    return ''
  })
  expect(client.ability).toHaveBeenCalledWith('data.boards', {}, { bot: undefined })
})

it('reports an expired credential after the originating turn ends', async () => {
  const { call, client } = await setup('owner')
  let collected: Record<string, string> = {}
  await call(async (env) => { collected = env; return '' })
  const ended = await muse(['tasks'], collected)
  expect(ended).toMatchObject({ code: 4, json: { ok: false, code: 'turn-ended' } })
  expect(client.ability).not.toHaveBeenCalled()
})
