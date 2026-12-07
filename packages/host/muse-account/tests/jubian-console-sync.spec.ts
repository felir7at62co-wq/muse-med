/** The desktop 剧变 token copied to the gateway's 剧变 connector, and console refreshes after 剧变 writes. */
import { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { HarnessError, ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { afterEach, expect, it, vi } from 'vitest'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { MuseConnectorError, type MuseConnectorState, type MuseJubianRefresh, type MuseConnectorSaved } from '../src/connectors.ts'
import { MuseJubianConsoleSync, type MuseJubianConsoleClient } from '../src/jubian-console-sync.ts'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.restoreAllMocks()
})

const REF = credentialRef('JUBIANAI_ADMIN_TOKEN')
const INTERVAL = 30_000

async function setup(credentials = true) {
  const ctx = new Context(); contexts.push(ctx)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  if (credentials) await ctx.plugin(MemoryCredentials)
  const client = {
    saveToken: vi.fn(async (_connector: string, _token: string): Promise<MuseConnectorSaved> => ({ id: 'jubian', state: 'ready' })),
    jubianRefresh: vi.fn(async (_project: number): Promise<MuseJubianRefresh> => ({ started: true })),
    states: vi.fn(async (): Promise<MuseConnectorState[]> => []),
  } satisfies MuseJubianConsoleClient
  const clock = { now: 0, wall: 0 }
  const warn = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
  const sync = new MuseJubianConsoleSync(ctx, client, { tokenRef: 'JUBIANAI_ADMIN_TOKEN', refreshIntervalMs: INTERVAL, now: () => clock.now, wall: () => clock.wall })
  for (const name of ['jubian_asset', 'jubian_storyboard', 'image_generate']) {
    ctx.tools.register(defineTool({
      name, description: `Stands in for ${name}.`, parameters: {},
      output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute(args: { readonly fail?: boolean; readonly login?: boolean; readonly plain?: boolean }) {
        // The coded form, and the plain error 剧变's own failure is, whose message begins with the code's words.
        if (args.login === true) throw new HarnessError('剧变 refused the login', 'AUTHENTICATION_REQUIRED')
        if (args.plain === true) throw new Error('Jubian login is unavailable or expired. The user saves a token under Settings: 401')
        if (args.fail === true) throw new Error('剧变 refused the write')
        return 'ok'
      },
    }))
  }
  const call = async (name: string, args: Record<string, unknown>) =>
    await executeToolFixture(ctx, { name, callId: ToolCallId(`c-${Math.random()}`), signal: new AbortController().signal, arguments: args })
  const signIn = () => { ctx.emit('muse-account/session-changed') }
  return { ctx, client, clock, warn, sync, call, signIn }
}

it('copies each new value of the token reference to the gateway in the order saved, and leaves the copy when it is cleared', async () => {
  const f = await setup()
  await f.ctx.credentials.set(REF, 'tok-1')
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'ready' })
  expect(f.client.saveToken).toHaveBeenCalledExactlyOnceWith('jubian', 'tok-1')

  await f.ctx.credentials.set(credentialRef('OTHER_TOKEN'), 'other')
  let release: () => void = () => {}
  f.client.saveToken.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => { release = resolve })
    return { id: 'jubian', state: 'expired', reason: '对方说 token 无效或已过期' }
  })
  await f.ctx.credentials.set(REF, 'tok-2')
  await f.ctx.credentials.set(REF, 'tok-3')
  const latest = f.sync.latest()
  await vi.waitFor(() => { expect(f.client.saveToken).toHaveBeenCalledTimes(2) })
  release()
  expect(await latest).toEqual({ state: 'saved', connector: 'ready' })
  expect(f.client.saveToken.mock.calls.map(([, token]) => token)).toEqual(['tok-1', 'tok-2', 'tok-3'])

  await f.ctx.credentials.unset(REF)
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'ready' })
  expect(f.client.saveToken).toHaveBeenCalledTimes(3)
  expect(f.warn).not.toHaveBeenCalled()
})

it('passes on the reason the gateway stored with a token its test refused', async () => {
  const f = await setup()
  f.client.saveToken.mockResolvedValueOnce({ id: 'jubian', state: 'failed', reason: '测试时连不上对方服务，稍后会再试' })
  await f.ctx.credentials.set(REF, 'tok-1')
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'failed', reason: '测试时连不上对方服务，稍后会再试' })
})

it('waits for the next sign-in when signed out, and copies then only if the gateway holds no 剧变 token', async () => {
  const f = await setup()
  f.signIn()
  await f.sync.latest()
  expect(f.client.states).not.toHaveBeenCalled()
  f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await f.ctx.credentials.set(REF, 'tok-1')
  expect(await f.sync.latest()).toEqual({ state: 'signed-out' })

  f.client.states.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  f.signIn()
  expect(await f.sync.latest()).toEqual({ state: 'signed-out' })
  expect(f.warn).not.toHaveBeenCalled()
  f.client.states.mockRejectedValueOnce(new Error('socket closed'))
  f.signIn()
  expect(await f.sync.latest()).toEqual({ state: 'signed-out' })
  expect(f.warn).toHaveBeenCalledExactlyOnceWith('Muse could not check the console\'s 剧变 connector at sign-in: unavailable')

  f.client.states.mockResolvedValueOnce([{ id: 'nexus', state: 'ready' }, { id: 'jubian', state: 'none' }])
  f.signIn()
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'ready' })
  expect(f.client.saveToken).toHaveBeenLastCalledWith('jubian', 'tok-1')
  f.signIn()
  await f.sync.latest()
  expect(f.client.states).toHaveBeenCalledTimes(3)

  // A sign-in announced while the refused copy is still running is checked after it.
  f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await f.ctx.credentials.set(REF, 'tok-2')
  f.client.states.mockResolvedValueOnce([{ id: 'jubian', state: 'expired' }])
  f.signIn()
  expect(await f.sync.latest()).toEqual({ state: 'idle' })
  expect(f.client.saveToken).toHaveBeenCalledTimes(3)
})

it('drops a copy still waiting for a sign-in when the token is cleared', async () => {
  const f = await setup()
  f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await f.ctx.credentials.set(REF, 'tok-1')
  await f.ctx.credentials.unset(REF)
  expect(await f.sync.latest()).toEqual({ state: 'idle' })
  f.signIn()
  await f.sync.latest()
  expect(f.client.states).not.toHaveBeenCalled()
})

it('reports a refused copy with the gateway\'s reason and logs only its code', async () => {
  const f = await setup()
  f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('invalid-input', '令牌格式不对'))
  await f.ctx.credentials.set(REF, 'tok-secret-1')
  expect(await f.sync.latest()).toEqual({ state: 'failed', code: 'invalid-input', reason: '令牌格式不对' })
  f.client.saveToken.mockRejectedValueOnce(new Error('tok-secret-2 leaked into a message'))
  await f.ctx.credentials.set(REF, 'tok-secret-2')
  expect(await f.sync.latest()).toEqual({ state: 'failed', code: 'unavailable' })
  vi.spyOn(f.ctx.credentials, 'resolve').mockRejectedValueOnce(new Error('store locked'))
  await f.ctx.credentials.set(REF, 'tok-secret-3')
  expect(await f.sync.latest()).toEqual({ state: 'failed', code: 'unavailable' })
  expect(f.warn.mock.calls).toEqual([
    ['Muse could not store the 剧变 token for the console: invalid-input'],
    ['Muse could not store the 剧变 token for the console: unavailable'],
    ['Muse could not store the 剧变 token for the console: unavailable'],
  ])
})

it('copies nothing when no credential service holds the token', async () => {
  const f = await setup(false)
  f.ctx.emit('credentials/reference-updated', REF)
  expect(await f.sync.latest()).toEqual({ state: 'idle' })
  expect(f.client.saveToken).not.toHaveBeenCalled()
})

it('asks the gateway to read a project again after a successful 剧变 write, at most once per project per interval', async () => {
  const f = await setup()
  await f.call('jubian_asset', { method: 'register', script_id: 7 })
  await f.call('jubian_asset', { method: 'publish', script_id: 7 })
  await f.call('jubian_storyboard', { method: 'create_batch', script_id: 8 })
  expect(f.client.jubianRefresh.mock.calls).toEqual([[7], [8]])

  for (const [name, args] of [
    ['jubian_asset', { method: 'list', script_id: 9 }],
    ['jubian_storyboard', { method: 'create', script_id: 9, fail: true }],
    ['jubian_storyboard', { method: 'edit_apply' }],
    ['jubian_asset', { method: 'remove', script_id: 0 }],
    ['jubian_asset', { method: 'remove', script_id: '9' }],
    ['jubian_asset', { script_id: 9 }],
    ['image_generate', { method: 'register', script_id: 9 }],
  ] as const) await f.call(name, args)
  expect(f.client.jubianRefresh).toHaveBeenCalledTimes(2)

  f.clock.now = INTERVAL - 1
  await f.call('jubian_asset', { method: 'remove', script_id: 7 })
  expect(f.client.jubianRefresh).toHaveBeenCalledTimes(2)
  f.clock.now = INTERVAL
  await f.call('jubian_asset', { method: 'remove', script_id: 7 })
  expect(f.client.jubianRefresh).toHaveBeenLastCalledWith(7)
})

it('logs one warning without retrying when a refresh request fails', async () => {
  const f = await setup()
  f.client.jubianRefresh.mockRejectedValueOnce(new MuseConnectorError('not-connected')).mockRejectedValueOnce(new Error('socket closed'))
  await f.call('jubian_asset', { method: 'register', script_id: 7 })
  await f.call('jubian_storyboard', { method: 'submit_video', script_id: 8 })
  await vi.waitFor(() => { expect(f.warn).toHaveBeenCalledTimes(2) })
  expect(f.warn.mock.calls).toEqual([
    ['Muse could not ask the console to read 剧变 project 7 again: not-connected'],
    ['Muse could not ask the console to read 剧变 project 8 again: unavailable'],
  ])
  expect(f.client.jubianRefresh).toHaveBeenCalledTimes(2)
})

const HELD = [{ id: 'jubian', state: 'ready' }] as MuseConnectorState[]

it('remembers a 剧变 call its saved login failed and, when the gateway holds the token, has it tested again', async () => {
  const f = await setup()
  await f.ctx.credentials.set(REF, 'tok-1')
  await f.sync.latest()
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(1)
  f.client.states.mockResolvedValue(HELD)
  f.clock.wall = 1000
  f.client.jubianSaveToken.mockResolvedValueOnce({ id: 'jubian', state: 'expired', reason: '对方说 token 无效或已过期' })
  await f.call('jubian_asset', { login: true })
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'expired', reason: '对方说 token 无效或已过期', lastUseFailed: { at: 1000 } })
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(2)
  expect(f.client.jubianSaveToken).toHaveBeenLastCalledWith('tok-1')
  // Later refusals of the same run only move the time; another kind of failure and a tool that is no 剧变 tool change nothing.
  f.clock.wall = 2000
  await f.call('jubian_storyboard', { script_id: 8, login: true })
  await f.call('jubian_asset', { script_id: 7, fail: true })
  await f.call('image_generate', { login: true })
  expect((await f.sync.latest())).toMatchObject({ lastUseFailed: { at: 2000 } })
  // The plain error 剧变 raises is told by its words.
  f.clock.wall = 2500
  await f.call('jubian_asset', { script_id: 7, plain: true })
  expect((await f.sync.latest())).toMatchObject({ lastUseFailed: { at: 2500 } })
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(2)
  // A call that works clears it, and a refusal after that has the token tested again.
  await f.call('jubian_asset', { script_id: 7 })
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'expired', reason: '对方说 token 无效或已过期' })
  f.clock.wall = 3000
  await f.call('jubian_asset', { login: true })
  await f.sync.latest()
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(3)
  // A new token starts again.
  await f.ctx.credentials.set(REF, 'tok-2')
  expect(await f.sync.latest()).toEqual({ state: 'saved', connector: 'ready' })
})

it('never sends a token to the gateway because a call failed, when the gateway does not hold one', async () => {
  const f = await setup()
  // Saved only on this computer: the person's token never went to the gateway.
  f.client.jubianSaveToken.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await f.ctx.credentials.set(REF, 'tok-1')
  await f.sync.latest()
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(1)
  for (const held of [[], [{ id: 'jubian', state: 'none' }], [{ id: 'nexus', state: 'ready' }]] as MuseConnectorState[][]) {
    f.client.states.mockResolvedValueOnce(held)
    f.clock.wall += 1
    await f.call('jubian_asset', { login: true })
    await f.call('jubian_asset', { script_id: 7 })
  }
  f.client.states.mockRejectedValueOnce(new MuseConnectorError('sign-in-required'))
  await f.call('jubian_asset', { login: true })
  await f.call('jubian_asset', { script_id: 7 })
  f.client.states.mockRejectedValueOnce(new Error('socket closed'))
  f.clock.wall = 77
  await f.call('jubian_asset', { login: true })
  expect(await f.sync.latest()).toMatchObject({ lastUseFailed: { at: 77 } })
  expect(f.client.jubianSaveToken).toHaveBeenCalledTimes(1)
  expect(f.warn).toHaveBeenCalledExactlyOnceWith('Muse could not check the console\'s 剧变 connector after a refused call: unavailable')
})

it('keeps the time of a refusal when no token is saved at all', async () => {
  const f = await setup()
  f.clock.wall = 5
  await f.call('jubian_asset', { login: true })
  expect(await f.sync.latest()).toEqual({ state: 'idle', lastUseFailed: { at: 5 } })
  expect(f.client.jubianSaveToken).not.toHaveBeenCalled()
})
