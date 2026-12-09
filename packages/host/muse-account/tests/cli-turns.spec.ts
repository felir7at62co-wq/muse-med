/** The `muse` command inside a Muse turn: a credential for each shell call, and the same read rule as muse_console_read. */
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises'
import * as Fs from 'node:fs/promises'
import { once } from 'node:events'
import { connect, Server, Socket } from 'node:net'
import { tmpdir } from 'node:os'
import * as Os from 'node:os'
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

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, platform: vi.fn(actual.platform) }
})
vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof Fs>() }))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof Os>()
  return { ...actual, platform: vi.fn(actual.platform) }
})
vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof Fs>() }))

const contexts: Context[] = []
let home: string
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'muse-turn-')) })
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  await rm(home, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.mocked(Os.platform).mockReturnValue(process.platform)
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
async function setup(who?: ConsoleAsker, waitForSocket = true) {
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
    const result = await executeToolFixture(ctx, { name: 'shell_call', callId: ToolCallId(`c-${Math.random()}`), signal: new AbortController().signal,
      arguments: {}, ...agent === null ? {} : { agent } as never })
    expect(result.isError, JSON.stringify(result.content)).toBe(false)
    return result
  }
  if (waitForSocket) {
    await vi.waitFor(async () => {
      let env: Record<string, string> = {}
      await call(async (collected) => { env = collected; return '' })
      expect(env).toHaveProperty('DSH_MUSE_TURN')
    })
  }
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
async function raw(socket: string, line: string, halfClose = false): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    let text = ''
    const connection = connect(socket, () => {
      if (halfClose) connection.end(line)
      else connection.write(line)
    })
    connection.on('data', (chunk) => { text += chunk.toString('utf8') })
    connection.on('end', () => {
      try {
        resolve(JSON.parse(text) as Record<string, unknown>)
      } catch (error: unknown) {
        reject(new Error('The command did not return a JSON reply', { cause: error }))
      }
    })
    connection.on('error', reject)
  })
}

/** Observe a real accepted connection when the command host starts its request timer. */
async function observeRequestSocket(): Promise<Socket> {
  const timer = vi.spyOn(Socket.prototype, 'setTimeout')
  return await vi.waitFor(() => {
    const index = timer.mock.calls.findIndex(([ms]) => ms === 10_000)
    const connection: unknown = timer.mock.contexts[index]
    if (!(connection instanceof Socket)) throw new Error('Expected the command host to start its request timer')
    return connection
  })
}

async function posixDirectory(): Promise<{ directory: string; restore: () => void }> {
  vi.mocked(Os.platform).mockReturnValue('linux')
  const directory = join(home, 'cli')
  await mkdir(directory)
  if (Object.hasOwn(process, 'getuid')) return { directory, restore: () => {} }
  const uid = (await stat(directory)).uid
  Object.defineProperty(process, 'getuid', { configurable: true, value: () => uid })
  return { directory, restore: () => { Reflect.deleteProperty(process, 'getuid') } }
}

it('gives each shell call made for an agent its own credential and the socket, and none to a call without an agent', async () => {
  const { call } = await setup('owner')
  const seen: Record<string, string>[] = []
  await call(async (env) => { seen.push(env); return '' })
  await call(async (env) => { seen.push(env); return '' })
  await call(async (env) => { seen.push(env); return '' }, null)
  expect(seen[0]?.DSH_MUSE_TURN).not.toBe(seen[1]?.DSH_MUSE_TURN)
  const socket = seen[0]?.DSH_MUSE_SOCKET
  if (process.platform === 'win32') expect(socket).toMatch(/^\\\\\.\\pipe\\muse-cli-[0-9a-f]{32}$/u)
  else expect(socket).toBe(join(home, 'cli', `${process.pid}.sock`))
  expect(seen[1]?.DSH_MUSE_SOCKET).toBe(socket)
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
    return ''
  })
  expect(replies.map(reply => reply.code)).toEqual(['change-not-in-v1', 'not-in-v1', 'turn-ended', 'invalid-request'])
  expect(client.ability).not.toHaveBeenCalled()
})

it('returns the catalog, preserves the console refusal reason, and handles a half-closed command', async () => {
  const { call, client } = await setup('owner')
  const checked = await call(async (env) => {
    const socket = env.DSH_MUSE_SOCKET ?? ''
    const request = (operation: string) => JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: operation, args: {} })
    const catalog = process.platform === 'win32'
      ? await raw(socket, request('abilities') + '\n')
      : await raw(socket, request('abilities'), true)
    expect(catalog).toMatchObject({ ok: true, abilities: { me: LIST.me } })
    client.abilities.mockResolvedValueOnce({ version: LIST.version, at: LIST.at, me: LIST.me, abilities: LIST.abilities })
    const catalogWithoutMoneyUnit = await raw(socket, request('abilities') + '\n')
    expect(catalogWithoutMoneyUnit.abilities).not.toHaveProperty('moneyUnit')
    client.abilities.mockRejectedValueOnce(new MuseConsoleError('sign-in-required', 'Sign in on the account page.'))
    expect(await raw(socket, request('abilities') + '\n')).toMatchObject({
      ok: false, code: 'sign-in-required', reason: 'Sign in on the account page.',
    })
    client.abilities.mockRejectedValueOnce(new Error('Local fixture connection ended.'))
    expect(await raw(socket, request('abilities') + '\n')).toMatchObject({ ok: false, code: 'unavailable' })
    expect(await raw(socket, request('scripts.missing') + '\n')).toMatchObject({ ok: false, code: 'not-found' })
    client.abilities.mockResolvedValueOnce({ ...LIST,
      abilities: [ability('usage.person', { available: false, reason: 'Temporarily offline.' })] })
    expect(await raw(socket, request('usage.person') + '\n')).toMatchObject({ ok: false, code: 'not-available', guidance: 'Temporarily offline.' })
    client.abilities.mockResolvedValueOnce({ ...LIST, abilities: [ability('usage.person', { available: false })] })
    expect(await raw(socket, request('usage.person') + '\n')).toMatchObject({ ok: false, code: 'not-available' })
    client.ability.mockRejectedValueOnce(new MuseConsoleError('forbidden', 'This view requires a lead.'))
    expect(await raw(socket, request('usage.person') + '\n')).toMatchObject({
      ok: false, code: 'forbidden', reason: 'This view requires a lead.',
    })
    expect(await raw(socket, '{"version":2}\n')).toMatchObject({ ok: false, code: 'invalid-request' })
    return ''
  })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
})

it('gives an outside turn guidance when the console candidate result cannot be projected', async () => {
  const { call, client } = await setup('elsewhere')
  client.ability.mockResolvedValueOnce({ version: 2, at: 5, do: 'tasks.candidates', result: { name: 'incomplete response' } })
  const checked = await call(async (env) => {
    const request = { version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.candidates', args: {} }
    expect(await raw(env.DSH_MUSE_SOCKET ?? '', JSON.stringify(request) + '\n')).toMatchObject({ ok: false, code: 'unreadable' })
    return ''
  })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
})

it('ends a request exceeding the configured byte limit without consulting the console', async () => {
  const { call, client } = await setup('owner')
  const checked = await call(async (env) => {
    const bytes = await new Promise<number>((resolve, reject) => {
      const socket = connect(env.DSH_MUSE_SOCKET ?? '', () => { socket.end(' '.repeat(TURN_REQUEST_MAX_BYTES + 1)) })
      let received = 0
      socket.on('data', (chunk) => { received += Buffer.byteLength(chunk) })
      socket.on('error', reject)
      socket.on('close', () => { resolve(received) })
    })
    expect(bytes).toBe(0)
    return ''
  })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
  expect(client.ability).not.toHaveBeenCalled()
  expect(client.abilities).not.toHaveBeenCalled()
})

it('closes an incomplete command when its request timer expires', async () => {
  const { call, client } = await setup('owner')
  const accepted = observeRequestSocket()
  const checked = await call(async (env) => {
    const command = connect(env.DSH_MUSE_SOCKET ?? '')
    const closed = once(command, 'close')
    const connection = await accepted
    connection.emit('error', new Error('Fixture command transport failed'))
    connection.emit('timeout')
    await closed
    expect(connection.destroyed).toBe(true)
    return ''
  })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
  expect(client.abilities).not.toHaveBeenCalled()
})

it('issues no shell credentials when the Host cannot bind its command socket', async () => {
  const refusal = new Error('Fixture socket cannot listen')
  const binding = Promise.withResolvers<Server>()
  vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server) {
    binding.resolve(this)
    return this
  })
  const { ctx, call, fiber } = await setup('owner', false)
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => {})
  const server = await binding.promise
  server.emit('error', refusal)
  await vi.waitFor(() => {
    expect(warn.mock.calls.some(([message, cause]) => String(message).includes('socket is unavailable') && cause === refusal)).toBe(true)
  })
  const result = await call(async env => JSON.stringify(env))
  expect(JSON.stringify(result)).not.toContain('DSH_MUSE_TURN')
  expect(JSON.stringify(result)).not.toContain('DSH_MUSE_SOCKET')
  await fiber.dispose()
})

it('discards a console reply after the waiting command socket closes', async () => {
  const { call, client, fiber } = await setup('owner')
  const accepted = observeRequestSocket()
  const reading = Promise.withResolvers<undefined>()
  const result = Promise.withResolvers<typeof LIST>()
  client.abilities.mockImplementationOnce(async () => { reading.resolve(undefined); return await result.promise })
  const checked = await call(async (env) => {
    const request = { version: 1, turn: env.DSH_MUSE_TURN, do: 'abilities', args: {} }
    const command = connect(env.DSH_MUSE_SOCKET ?? '', () => { command.write(JSON.stringify(request) + '\n') })
    const closed = once(command, 'close')
    const connection = await accepted
    const end = vi.spyOn(connection, 'end')
    await reading.promise
    try {
      await fiber.dispose()
      await closed
    } finally { result.resolve(LIST) }
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(end).not.toHaveBeenCalled()
    return ''
  })
  expect(checked.isError, JSON.stringify(checked.content)).toBe(false)
  expect(client.abilities).toHaveBeenCalledTimes(1)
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

it('reports an expired credential after the originating turn ends', async () => {
  const { call, client } = await setup('owner')
  let collected: Record<string, string> = {}
  await call(async (env) => { collected = env; return '' })
  const ended = await muse(['tasks'], collected)
  expect(ended).toMatchObject({ code: 4, json: { ok: false, code: 'turn-ended' } })
  expect(client.ability).not.toHaveBeenCalled()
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

it('reads the final request when a command ends without a line break', async () => {
  const { call, client } = await setup('owner')
  const accepted = observeRequestSocket()
  await call(async (env) => {
    const command = connect(env.DSH_MUSE_SOCKET!)
    command.setEncoding('utf8')
    const chunks: string[] = []
    command.on('data', (chunk: string) => { chunks.push(chunk) })
    const reply = once(command, 'end')
    try {
      const connection = await accepted
      const received = once(connection, 'data')
      command.write(JSON.stringify({ version: 1, turn: env.DSH_MUSE_TURN, do: 'tasks.list', args: {} }))
      await received
      connection.emit('end')
      await reply
      expect(JSON.parse(chunks.join(''))).toMatchObject({ ok: true, answer: { do: 'tasks.list' } })
    } finally { command.destroy() }
    return ''
  })
  expect(client.ability).toHaveBeenCalledTimes(1)
})

it('refuses a linked socket directory without exposing shell credentials', async () => {
  vi.mocked(Os.platform).mockReturnValue('linux')
  const target = join(home, 'fixture-directory')
  await mkdir(target)
  await symlink(target, join(home, 'cli'), process.platform === 'win32' ? 'junction' : 'dir')
  const listen = vi.spyOn(Server.prototype, 'listen')
  const { call, fiber } = await setup('owner', false)
  try {
    const result = await call(async env => JSON.stringify(env))
    expect(JSON.stringify(result)).not.toContain('DSH_MUSE_SOCKET')
  } finally { await fiber.dispose() }
  expect(listen).not.toHaveBeenCalled()
})

it('does not start listening when the Host unloads during socket directory preparation', async () => {
  const { directory, restore } = await posixDirectory()
  const directoryInfo = await stat(directory)
  const checked = Promise.withResolvers<undefined>()
  const release = Promise.withResolvers<undefined>()
  const permissions = vi.spyOn(Fs, 'lstat').mockImplementationOnce(async () => {
    checked.resolve(undefined)
    await release.promise
    return directoryInfo
  })
  const listen = vi.spyOn(Server.prototype, 'listen')
  let shutdown: Promise<unknown> | undefined
  try {
    const { fiber } = await setup('owner', false)
    await checked.promise
    shutdown = fiber.dispose()
    await new Promise<void>(resolve => setImmediate(resolve))
    release.resolve(undefined)
    await shutdown
    expect(listen).not.toHaveBeenCalled()
  } finally {
    release.resolve(undefined)
    await shutdown
    permissions.mockRestore()
    restore()
  }
})

it('does not expose credentials when the Host unloads while waiting for its listener', async () => {
  const binding = Promise.withResolvers<() => void>()
  vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server, ...args: unknown[]) {
    const ready = args.find((arg): arg is () => void => typeof arg === 'function')
    if (ready === undefined) throw new Error('Expected the command listener callback')
    binding.resolve(ready)
    return this
  })
  vi.mocked(Os.platform).mockReturnValue('win32')
  const { call, fiber } = await setup('owner', false)
  const ready = await binding.promise
  const shutdown = fiber.dispose()
  try { await new Promise<void>(resolve => setImmediate(resolve)) }
  finally { ready(); await shutdown }
  const result = await call(async env => JSON.stringify(env))
  expect(JSON.stringify(result)).not.toContain('DSH_MUSE_SOCKET')
})

it('prepares a private POSIX socket directory, replaces a stale endpoint, and removes the new endpoint on unload', async () => {
  const { directory, restore } = await posixDirectory()
  const endpoint = join(directory, `${process.pid}.sock`)
  await writeFile(endpoint, 'stale fixture endpoint')
  const binding = Promise.withResolvers<{ server: Server; ready: () => void }>()
  const listen = vi.spyOn(Server.prototype, 'listen').mockImplementationOnce(function (this: Server, ...args: unknown[]) {
    const ready = args.find((arg): arg is () => void => typeof arg === 'function')
    if (ready === undefined) throw new Error('Expected the Host to wait for its socket to listen')
    binding.resolve({ server: this, ready })
    return this
  })
  let owner: Awaited<ReturnType<typeof setup>> | undefined
  let ready: (() => void) | undefined
  try {
    owner = await setup('owner', false)
    const accepted = await binding.promise
    const { server } = accepted
    ready = accepted.ready
    expect(listen.mock.calls[0]?.[0]).toBe(endpoint)
    await expect(stat(endpoint)).rejects.toMatchObject({ code: 'ENOENT' })
    await writeFile(endpoint, 'current fixture endpoint')
    ready()
    ready = undefined
    let socket: string | undefined
    await vi.waitFor(async () => {
      await owner?.call(async (env) => { socket = env.DSH_MUSE_SOCKET; return '' })
      expect(socket).toBe(endpoint)
    })
    const failure = new Error('fixture listener failed')
    const warn = vi.spyOn(owner.ctx.logger, 'warn').mockImplementation(() => {})
    server.emit('error', failure)
    expect(warn).toHaveBeenCalledWith('Muse command socket failed', failure)
    await owner.fiber.dispose()
    await expect(stat(endpoint)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    ready?.()
    await owner?.fiber.dispose()
    listen.mockRestore()
    restore()
  }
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
