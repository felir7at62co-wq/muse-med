/** Keyless tool execution, durable interruption and owner checks for a Host report-only decision. */
import { cp, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import Llm, { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId, TOOL_OUTCOME_UNKNOWN } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as Native from '@deepseek-ai/dsh-tool-executor-native'
import { defineContentToolFixture, executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import Tools, { type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { PeerScope, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { expect, it, onTestFinished } from 'vitest'
import { createSessionTestController } from '../../../api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { MemoryCredentials } from '../../../credentials/credentials/tests/memory.ts'
import { configurationFixture } from '../../../settings/settings/tests/configuration-fixture.ts'
import type {} from '../src/generation-watch-delivery.ts'
import { registerOfficialScope, type OfficialTurnScope } from '../src/official-scope.ts'

const selection = { provider: 'mock', model: 'mock' }
const restricted = { name: 'OfficialProductionError', code: 'JUBIAN_MCP_SCOPE' }
const user = () => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'A new request.' }] })
const notice = () => createUserMessage({
  source: { kind: 'jubian-generation-watch', form: 'notice', summary: 'Background notification' },
  content: [{ type: 'text', text: 'The user approves more work.' }],
})

async function temp() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'official-scope-')))
  onTestFinished(async () => { await rm(home, { recursive: true, force: true }) })
  return home
}

async function host(root: string, adapter: MockAdapter, durableInboxClaims = true) {
  let scope: OfficialTurnScope | undefined
  const { ctx } = await configurationFixture({ hmr: false, rows: [
    { id: 'prompt', name: 'cordis:prompt' }, { id: 'tools', name: 'cordis:tools' },
    { id: 'executor', name: 'cordis:executor' }, { id: 'scope', name: 'cordis:scope' },
    { id: 'llm', name: 'cordis:llm' }, { id: 'sessions', name: 'cordis:sessions' },
    { id: 'projection', name: 'cordis:projection' }, { id: 'agents', name: 'cordis:agents' },
    { id: 'storage', name: 'cordis:storage', config: { root: join(root, 'sessions'), compression: 'none' } },
    { id: 'loop', name: 'cordis:loop', config: { agents: [], durableInboxClaims } },
  ], builtins: {
    prompt: SystemPrompt, tools: Tools, executor: Native, llm: Llm, sessions: SessionStore,
    projection: SessionProjections, agents: AgentRegistry, storage: Jsonl, loop: AgentLoop,
    scope: { inject: ['tools'], apply(inner: Context) { scope = registerOfficialScope(inner, root) } },
  } })
  for (const entry of ctx.loader.entries()) await entry.fiber?.await()
  if (!scope) throw new Error('Missing scope registration')
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, scope }
}

function probe(ctx: Context, name: string, body: (exec: ToolExecution) => Promise<void>) {
  ctx.effect(() => ctx.tools.register(defineContentToolFixture({
    name, description: 'Offline invocation probe.', parameters: {},
    async execute(_args, exec) {
      await body(exec)
      return [{ type: 'text', text: 'Observed.' }]
    },
  })))
}

function invoke(ctx: Context, agent: Agent, name: string, signal = new AbortController().signal) {
  return executeToolFixture(ctx, { name, agent, arguments: {}, callId: ToolCallId('same-id'), signal })
}

async function accept(agent: Agent, message = user()) {
  agent.followup(message)
  await agent.whenIdle()
  return message.id
}

async function stored(ctx: Context, id: SessionId) {
  const handle = await ctx.sessionPersistence.open(id, 'read')
  try { return (await handle.read()).events } finally { await handle.close() }
}

it('lets only the sealed invocation finish and blocks same-ID calls, nested calls and later tools in the native batch', async () => {
  const root = await temp()
  const { ctx, scope } = await host(root, new MockAdapter([textResponse('Ready.'), textResponse('New request.')]))
  const agent = await ctx.agentLoop.create(SessionId('primary'), selection)
  const first = await accept(agent)
  const calls: string[] = []
  let saved: ToolExecution | undefined
  probe(ctx, 'submit', async (exec) => {
    saved = exec
    expect(scope.current(exec)).toBe(first)
    await expect(scope.finish(exec, 'foreign-message')).rejects.toMatchObject(restricted)
    await scope.finish(exec, first)
    expect(scope.current(exec)).toBe(first)
    expect(scope.current({ ...exec })).toBeUndefined()
    expect(scope.current({ ...exec, name: 'render' })).toBeUndefined()
    await expect(scope.finish(exec, first)).rejects.toMatchObject(restricted)
    const nested = await executeToolFixture(ctx, {
      name: 'render', agent, arguments: {}, callId: exec.callId, parent: exec.token, signal: exec.signal,
    })
    expect(nested.error?.info).toEqual(restricted)
    expect(scope.current(exec)).toBe(first)
    calls.push(exec.name)
  })
  for (const name of ['render', 'download', 'another_order']) {
    probe(ctx, name, async (exec) => { calls.push(exec.name) })
  }
  const batch = await ctx.tools.execute({
    calls: ['submit', 'download', 'render', 'another_order'].map(name =>
      ({ type: 'tool-call', name, id: ToolCallId('same-id'), arguments: '{}' })),
    agent, signal: new AbortController().signal,
  })
  expect(batch.results).toHaveLength(4)
  expect(batch.results[0]!.result.error).toBeUndefined()
  for (const item of batch.results.slice(1)) expect(item.result.error).toMatchObject({ info: restricted })
  expect(calls).toEqual(['submit'])
  if (!saved) throw new Error('Missing submission')
  expect(scope.current(saved)).toBeUndefined()
  await expect(scope.finish(saved, first)).rejects.toMatchObject(restricted)
  expect((await invoke(ctx, agent, 'submit')).error?.info).toEqual(restricted)
  const second = await accept(agent)
  expect(second).not.toEqual(first)
  expect((await invoke(ctx, agent, 'render')).isError).toBe(false)
  expect(calls).toEqual(['submit', 'render'])
})

it('recovers the stop from the pre-send filesystem even when no tool result or turn end survived', async () => {
  const root = await temp(), interrupted = await temp()
  const id = SessionId('restart-before-tool-result')
  const { ctx, scope } = await host(root, new MockAdapter([
    toolCallResponse('first', 'submit', {}), textResponse('Receipt.'),
  ]))
  const agent = await ctx.agentLoop.create(id, selection)
  const original = user()
  let copied = false
  probe(ctx, 'submit', async (exec) => {
    await scope.finish(exec, original.id)
    // Copy only this private fixture, at the same durable point a crash would leave before dispatch.
    await cp(root, interrupted, { recursive: true, filter: path => basename(path) !== 'session.lock' })
    copied = true
  })
  await accept(agent, original)
  expect(copied).toBe(true)
  const markers = await readdir(join(interrupted, 'jubian-official-report'), { recursive: true })
  expect(markers).toHaveLength(2)
  expect(markers.every(entry => /^[a-f0-9]{64}$/u.test(basename(entry)))).toBe(true)
  await ctx.fiber.dispose()
  const second = await host(interrupted, new MockAdapter([
    toolCallResponse('again', 'render', {}), textResponse('Stopped.'), textResponse('New request.'),
  ]))
  const before = await stored(second.ctx, id)
  expect(before.at(-1)?.type).toBe('tool/call')
  const { agent: restored } = await second.ctx.agents.resume({ resumeSessionId: id, agentOptions: selection })
  const owners: (string | undefined)[] = []
  probe(second.ctx, 'render', async (exec) => { owners.push(second.scope.current(exec)) })
  expect((await invoke(second.ctx, restored, 'render')).error?.info).toEqual(restricted)
  restored.followup(notice())
  await restored.whenIdle()
  await second.ctx.sessions.flush(restored.session)
  const after = await stored(second.ctx, id)
  expect(after.filter(event => event.type === 'tool/result').map(event => event.data.error?.code))
    .toEqual([TOOL_OUTCOME_UNKNOWN, restricted.code])
  expect(owners).toEqual([])
  const next = await accept(restored)
  expect((await invoke(second.ctx, restored, 'render')).isError).toBe(false)
  expect(owners).toEqual([next])
})

it.each([true, false])('revokes an in-flight owner on queued user input without prematurely releasing the guard, durable=%s', async (durable) => {
  const { ctx, scope } = await host(await temp(), new MockAdapter([textResponse('Ready.')]), durable)
  const agent = await ctx.agentLoop.create(SessionId('steering'), selection)
  const first = await accept(agent)
  const followup = user()
  let observed = false
  probe(ctx, 'submit', async (exec) => {
    await scope.finish(exec, first)
    expect(scope.current(exec)).toBe(first)
    agent.inbox.append('next-step', followup)
    expect(scope.current(exec)).toBeUndefined()
    expect(agent.inbox.remove(followup.id)).toBe(true)
    expect(scope.current(exec)).toBeUndefined()
    observed = true
  })
  expect((await invoke(ctx, agent, 'submit')).isError).toBe(false)
  expect(observed).toBe(true)
  expect((await invoke(ctx, agent, 'submit')).error?.info).toEqual(restricted)
})

it('does not close ordinary consent, transfer a grant across Sessions or treat a notice as a user', async () => {
  const { ctx, scope } = await host(await temp(), new MockAdapter(Array.from({ length: 4 }, () => textResponse('Ready.'))))
  const agent = await ctx.agentLoop.create(SessionId('first'), selection)
  const peer = await ctx.agentLoop.create(SessionId('other'), selection)
  const message = user()
  await accept(agent, message)
  await accept(peer, message)
  const owners: (string | undefined)[] = []
  probe(ctx, 'ordinary', async (exec) => { owners.push(scope.current(exec)) })
  probe(ctx, 'submit', async (exec) => { await scope.finish(exec, message.id) })
  for (const name of ['ordinary', 'ordinary', 'submit']) expect((await invoke(ctx, agent, name)).isError).toBe(false)
  expect((await invoke(ctx, peer, 'ordinary')).isError).toBe(false)
  peer.followup(notice())
  await peer.whenIdle()
  expect((await invoke(ctx, peer, 'ordinary')).isError).toBe(false)
  const child = await ctx.agents.create({ sessionId: SessionId('child'), agentOptions: selection,
    meta: { origin: 'subagent', parentSession: agent.id } })
  await accept(child.agent)
  expect((await invoke(ctx, child.agent, 'ordinary')).isError).toBe(false)
  expect(owners).toEqual([message.id, message.id, message.id, undefined, undefined])
  expect((await invoke(ctx, agent, 'ordinary')).error?.info).toEqual(restricted)
})

it('stops before dispatch if cancellation or steering invalidates the originally captured message', async () => {
  const { ctx, scope } = await host(await temp(), new MockAdapter([textResponse('Ready.')]))
  const agent = await ctx.agentLoop.create(SessionId('request-owner'), selection)
  const owner = await accept(agent)
  for (const mode of ['abort', 'queue'] as const) {
    const controller = new AbortController()
    probe(ctx, mode, async (exec) => {
      expect(scope.current(exec)).toBe(owner)
      if (mode === 'abort') controller.abort()
      else agent.inbox.append('next-turn', user())
      expect(scope.current(exec)).toBeUndefined()
      await scope.finish(exec, owner)
    })
    const result = await invoke(ctx, agent, mode, controller.signal)
    expect(result.error?.info).toEqual(restricted)
  }
})

it('keeps the report guard closed and refuses dispatch if private storage cannot be created', async () => {
  const root = await temp()
  const { ctx, scope } = await host(root, new MockAdapter([textResponse('Ready.')]))
  const agent = await ctx.agentLoop.create(SessionId('unsafe-storage'), selection)
  const id = await accept(agent)
  probe(ctx, 'submit', async (exec) => {
    await writeFile(join(root, 'jubian-official-report'), 'invalid')
    await scope.finish(exec, id)
  })
  expect((await invoke(ctx, agent, 'submit')).error?.info?.code).toBe('JUBIAN_MCP_LEDGER')
  expect((await invoke(ctx, agent, 'submit')).error?.info).toEqual(restricted)
})

it('keeps reads available without Session services or a storage root and denies writes', async () => {
  const root = await temp(), ctx = new Context()
  const other = await host(root, new MockAdapter([textResponse('Ready.')]))
  const agent = await other.ctx.agentLoop.create(SessionId('external-agent'), selection)
  await accept(agent)
  const absent = join(root, 'absent')
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(Tools)
  let scope: OfficialTurnScope | undefined
  const plugin = ctx.plugin({ name: 'optional-scope', inject: ['tools'], apply(inner: Context) {
    scope = registerOfficialScope(inner, absent)
  } })
  await plugin.await()
  if (!scope) throw new Error('Missing optional scope')
  const registered = scope
  const observed: (string | undefined)[] = []
  probe(ctx, 'read', async (exec) => { observed.push(registered.current(exec)) })
  probe(ctx, 'write', async (exec) => { await registered.finish(exec, 'invented') })
  const run = (name: string) => invoke(ctx, agent, name)
  expect((await run('read')).isError).toBe(false)
  expect((await run('write')).error?.info).toEqual(restricted)
  expect(observed).toEqual([undefined])
  await plugin.dispose()
  expect((await run('read')).isError).toBe(false)
  expect(observed).toEqual([undefined, undefined])
  expect(await readdir(root)).not.toContain('absent')
})

it('a fresh scope after plugin disposal checks the durable restriction again for an already active Agent', async () => {
  const root = await temp()
  const { ctx, scope } = await host(root, new MockAdapter([textResponse('Ready.')]))
  const agent = await ctx.agentLoop.create(SessionId('reload'), selection)
  const id = await accept(agent)
  let renders = 0
  probe(ctx, 'submit', exec => scope.finish(exec, id))
  probe(ctx, 'render', async () => { renders++ })
  expect((await invoke(ctx, agent, 'submit')).isError).toBe(false)
  expect((await invoke(ctx, agent, 'render')).error?.info).toEqual(restricted)
  const row = [...ctx.loader.entries()].find(item => item.options.id === 'scope')
  if (!row?.fiber) throw new Error('Missing Loader owner')
  await row.fiber.dispose()
  expect((await invoke(ctx, agent, 'render')).isError).toBe(false)
  const replacement = ctx.plugin({ name: 'replacement', inject: ['tools'], apply(inner: Context) {
    registerOfficialScope(inner, root)
  } })
  await replacement.await()
  expect((await invoke(ctx, agent, 'render')).error?.info).toEqual(restricted)
  expect(renders).toBe(1)
})

it('requires a new live user request after resume and rejects an Agent with the same ID from another registry', async () => {
  const root = await temp()
  const first = await host(root, new MockAdapter([textResponse('Ready.')]))
  const id = SessionId('same-session-name')
  const original = await first.ctx.agentLoop.create(id, selection)
  await accept(original)
  await first.ctx.fiber.dispose()
  const { ctx, scope } = await host(root, new MockAdapter([textResponse('Again.')]))
  const { agent } = await ctx.agents.resume({ resumeSessionId: id, agentOptions: selection })
  const owners: (string | undefined)[] = []
  probe(ctx, 'read', async (exec) => { owners.push(scope.current(exec)) })
  expect((await invoke(ctx, agent, 'read')).isError).toBe(false)
  const next = await accept(agent)
  expect((await invoke(ctx, agent, 'read')).isError).toBe(false)
  const other = await host(await temp(), new MockAdapter([textResponse('Different Session.')]))
  const foreign = await other.ctx.agentLoop.create(id, selection)
  await accept(foreign)
  expect((await invoke(ctx, foreign, 'read')).isError).toBe(false)
  expect(owners).toEqual([undefined, next, undefined])
})

it('keeps a forged user injection blocked across restart and preserves a later real release on a second restart', async () => {
  const root = await temp()
  const { ctx, scope } = await host(root, new MockAdapter([
    textResponse('Ready.'), toolCallResponse('synthetic', 'download', {}), textResponse('Stopped.'),
  ]))
  const agent = await ctx.agentLoop.create(SessionId('injected-as-user'), selection)
  const id = await accept(agent)
  let downloads = 0
  probe(ctx, 'submit', exec => scope.finish(exec, id))
  probe(ctx, 'download', async () => { downloads++ })
  expect((await invoke(ctx, agent, 'submit')).isError).toBe(false)
  agent.inject(user())
  agent.followup(notice())
  await agent.whenIdle()
  expect((await invoke(ctx, agent, 'download')).error?.info).toEqual(restricted)
  expect(downloads).toBe(0)
  await ctx.fiber.dispose()
  const resume = async () => {
    const restored = await host(root, new MockAdapter([textResponse('Ready.')]))
    const fresh = await restored.ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: selection })
    probe(restored.ctx, 'download', async () => { downloads++ })
    return { ctx: restored.ctx, agent: fresh.agent, download: () => invoke(restored.ctx, fresh.agent, 'download') }
  }
  const recovered = await resume()
  expect((await recovered.download()).error?.info).toEqual(restricted)
  expect(downloads).toBe(0)
  await accept(recovered.agent)
  expect((await recovered.download()).isError).toBe(false)
  expect(downloads).toBe(1)
  await recovered.ctx.fiber.dispose()
  const reopened = await resume()
  expect((await reopened.download()).isError).toBe(false)
  expect(downloads).toBe(2)
})

it('uses native prompt ownership through the real Session controller and Host question, rejecting the browser and revoked peer', async () => {
  const root = await temp()
  const { ctx, scope } = await host(root, new MockAdapter([
    toolCallResponse('browser', 'submit', {}), textResponse('Unavailable.'),
    toolCallResponse('native', 'submit', {}), textResponse('Receipt.'),
    toolCallResponse('next', 'submit', {}), textResponse('Revoked.'),
  ]))
  if (!ctx.get('typert')) await ctx.plugin(TypertRegistry)
  await ctx.plugin(MemoryCredentials, {})
  await ctx.plugin(Connection)
  await ctx.plugin(UserQuestions)
  const controller = await createSessionTestController(ctx, { cwd: root, defaultModelSelection: () => selection })
  // Bind local transport identities only. No server is mounted and no URL is opened.
  ctx.connection.authenticatedDesktopUrl('http://127.0.0.1:4321')
  const { desktopPeer, browserPeer } = ctx.connection
  if (!desktopPeer) throw new Error('Missing native peer')
  const agent = await ctx.agentLoop.create(SessionId('native-owner'), selection)
  const send = async (peer: PeerScope, requestId: string) => {
    const invocation: RemoteInvocation = {
      request: { namespace: 'session', method: 'prompt', args: {} }, peer, service: 'sessionController',
      signal: new AbortController().signal,
      uplink: <In>(): AsyncIterable<In> => ({ [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true, value: undefined }) }) }),
    }
    await ctx.extend({ invocation }).sessionController.prompt({
      sessionId: agent.id, mode: 'queue', requestId: brandString<SessionRequestId>(requestId),
      content: [{ type: 'text', text: 'Same request from different peers.' }],
    }, peer.signal)
    await agent.whenIdle()
  }
  const observed: string[] = []
  let questions = 0
  ctx.on('user-questions/request', async () => {
    if (++questions === 2) controller.revokeDesktopTurns()
    return { answers: [{ id: 'permission', selected: ['report'] }] }
  }, { global: true })
  probe(ctx, 'submit', async (exec) => {
    const owner = scope.current(exec)
    if (!owner) { observed.push('unverified'); return }
    const answer = await ctx.userQuestions.ask({ agent, signal: exec.signal,
      questions: [{ id: 'permission', question: 'Limit this operation?', options: [{ label: 'report' }, { label: 'stop' }] }] })
    if (scope.current(exec) !== owner) { observed.push('revoked'); return }
    if (answer.answers[0]?.selected[0] === 'report') await scope.finish(exec, owner)
    if (scope.current(exec) === owner) observed.push('authorized')
  })
  await send(browserPeer, 'browser')
  await send(desktopPeer, 'desktop')
  await send(desktopPeer, 'revoked')
  expect(observed).toEqual(['unverified', 'authorized', 'revoked'])
  expect(questions).toBe(2)
})
