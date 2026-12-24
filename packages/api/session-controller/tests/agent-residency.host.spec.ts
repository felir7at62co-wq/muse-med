/** Idle eviction of controller-owned Web Agents over the real AgentLoop and JSONL persistence. */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent'
import { createInboxStub, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { agentPresetProjectionDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-subagent'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { provideBrowserCredentials } from '../../gateway/tests/browser-credentials.ts'
import { ApiSessionAgentController } from '../src/agent.ts'
import { AgentResidency, type AgentResidencyPolicy } from '../src/agent-residency.ts'
import SessionController from '../src/index.ts'
import type { SessionRequestId } from '../src/types.ts'
import { createSessionTestController, installSessionReadTestServices } from './test-remote.ts'

const contexts: Context[] = []
const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function host(persistence = true): Promise<{ ctx: Context; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-agent-residency-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  await mountAgentLoopTestDependencies(ctx)
  if (persistence) await ctx.plugin(JsonlSessionPersistence, { root: join(root, 'logs'), compression: 'none' })
  return { ctx, root }
}

/** A direct Agent controller over the real loop; the adapter serves every model request. */
async function harness(policy: AgentResidencyPolicy, script: ConstructorParameters<typeof MockAdapter>[0] = [], persistence = true) {
  const { ctx, root } = await host(persistence)
  await ctx.plugin(TypertRegistry)
  installSessionReadTestServices(ctx)
  await ctx.sessionProjections.register(agentPresetProjectionDefinition)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'mock', model: 'mock' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const adapter = new MockAdapter(script)
  ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
  const agents = new ApiSessionAgentController(ctx, policy)
  agents.initialize()
  await mountAgentLoopTestHarness(ctx)
  const create = async (id: string): Promise<Agent> => (await agents.createSession({
    sessionId: SessionId(id), cwd: root, reusable: () => true,
  })).agent
  return { ctx, root, agents, adapter, create }
}

/** Record a non-conversation event so the blank Session reaches persistence and stays reusable. */
function title(agent: Agent): Agent {
  agent.session.append('session/title', { title: agent.id, messageSeqs: [], source: { kind: 'user' } })
  return agent
}

function say(agent: Agent, text: string): void {
  agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
}

function disposalOf(ctx: Context, id: string): Promise<Agent> {
  return new Promise((resolve) => {
    const stop = ctx.on('agent/disposed', ({ agent }) => {
      if (agent.id !== id) return
      stop()
      resolve(agent)
    })
  })
}

const FAST: AgentResidencyPolicy = { idleTtlMs: 20, sweepIntervalMs: 5 }

describe('idle Agent eviction', () => {
  it('disposes an idle Agent after its idle lifetime and resumes the same log on the next resolve', async () => {
    const { ctx, agents, adapter, create } = await harness({ idleTtlMs: 60, sweepIntervalMs: 5 }, [textResponse('first'), textResponse('second')])
    const agent = await create('evicted')
    say(agent, 'hello')
    await agent.whenIdle()
    const idleAt = Date.now()
    const before = agent.session.snapshotEvents()
    const gone = disposalOf(ctx, 'evicted')

    expect(await gone).toBe(agent)
    expect(Date.now() - idleAt).toBeGreaterThanOrEqual(55)
    expect(ctx.agents.get(SessionId('evicted'))).toBeUndefined()
    expect(ctx.sessions.get(SessionId('evicted'))).toBeUndefined()

    const resolved = await agents.resolveAgent(SessionId('evicted'))
    if ('error' in resolved) throw resolved.error
    expect(resolved.agent).not.toBe(agent)
    // A resume records the end of the replayed seed, as it does after a Host restart.
    const after = resolved.agent.session.snapshotEvents()
    expect(after.slice(0, before.length)).toEqual(before)
    expect(after.slice(before.length).map(event => event.type)).toEqual(['session/end-seed'])
    say(resolved.agent, 'again')
    await resolved.agent.whenIdle()
    expect(adapter.requests).toHaveLength(2)
    expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('hello')
  })

  it('lets a resolve or a named create that arrives during the disposal wait for it and resume the Session', async () => {
    const { ctx, agents, root, create } = await harness(FAST)
    const first = title(await create('rejoined'))
    const second = title(await create('reclaimed'))
    const resolvedDuring = Promise.withResolvers<Agent>()
    const createdDuring = Promise.withResolvers<Agent>()
    ctx.on('agent/disposed', ({ agent }) => {
      if (agent === first) {
        void agents.resolveAgent(first.id).then((result) => {
          if ('error' in result) throw result.error
          resolvedDuring.resolve(result.agent)
        })
      }
      if (agent === second) {
        void agents.createSession({ sessionId: second.id, cwd: root, reusable: () => true })
          .then((created) => { createdDuring.resolve(created.agent) })
      }
    })

    const resumed = await resolvedDuring.promise
    expect(resumed).not.toBe(first)
    expect(resumed.id).toBe(first.id)
    const reclaimed = await createdDuring.promise
    expect(reclaimed).not.toBe(second)
    expect(reclaimed.id).toBe(second.id)
  })

  it('keeps an Agent with an open turn, pending input, delegated work, reported activity, or claimed maintenance', async () => {
    const { ctx, agents, create } = await harness(FAST, ['hang'])
    const running = await create('running')
    say(running, 'work')
    await vi.waitFor(() => { expect(running.status).toBe('running') })
    const pending = title(await create('pending'))
    pending.inject(createUserMessage({ content: [{ type: 'text', text: 'context' }], source: { kind: 'user' } }))
    const delegating = title(await create('delegating'))
    ctx.provide('subagents', { hasTreeWork: (agent: Agent) => agent === delegating } as never)
    const reported = title(await create('reported'))
    ctx.on('workspace/session-activity', async ({ sessionId }, next) => sessionId === reported.id
      ? [{ kind: 'turn' }, ...await next()]
      : next())
    const failing = title(await create('failing'))
    ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      if (sessionId === failing.id) throw new Error('activity unavailable')
      return next()
    })
    const maintained = title(await create('maintained'))
    const release = Promise.withResolvers<undefined>()
    const maintenance = maintained.runMaintenance(() => release.promise)
    const warn = vi.spyOn(ctx.logger, 'warn')
    const blank = await create('blank')
    const marker = title(await create('marker'))
    const gone = disposalOf(ctx, 'marker')

    await gone
    await sleep(40)
    for (const kept of [running, pending, delegating, reported, failing, maintained, blank]) {
      expect(ctx.agents.get(kept.id)).toBe(kept)
    }
    expect(ctx.agents.get(marker.id)).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('activity of "failing" could not be read'))
    release.resolve(undefined)
    await maintenance
    running.cancel({ kind: 'user' })
    await running.whenIdle()
    const reresolved = await agents.resolveAgent(running.id)
    expect(reresolved).toEqual({ agent: running })
  })

  it('keeps the Agent resident until queued model and image admission operations finish', async () => {
    const { ctx, agents, create } = await harness(FAST)
    const agent = title(await create('admitting'))
    const entered = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    const work = agents.serializeImageAdmission(agent, async () => {
      entered.resolve(undefined)
      await release.promise
    })
    await entered.promise
    const selected = { provider: 'mock', model: 'alternate' }
    const selection = agents.serializeImageAdmission(agent, () => {
      agent.model.select(selected)
      return Promise.resolve()
    })
    void selection.catch(() => undefined)
    const gone = disposalOf(ctx, agent.id)
    const sweep = disposalOf(ctx, 'sweep-marker')
    title(await create('sweep-marker'))
    try {
      await sweep
      expect(ctx.agents.get(agent.id)).toBe(agent)
    } finally {
      release.resolve(undefined)
      await work
      await selection
    }

    await gone
    const resolved = await agents.resolveAgent(agent.id)
    if ('error' in resolved) throw resolved.error
    expect(resolved.agent.model.current()).toMatchObject(selected)
  })

  it('evicts the least recently used idle Agent above the resident cap without an idle lifetime', async () => {
    const { ctx, create } = await harness({ idleTtlMs: 0, sweepIntervalMs: 5, maxResident: 1 })
    const older = title(await create('older'))
    await sleep(5)
    const newer = title(await create('newer'))
    const gone = disposalOf(ctx, 'older')

    expect(await gone).toBe(older)
    await sleep(30)
    expect(ctx.agents.get(newer.id)).toBe(newer)
  })

  it('evicts nothing without Session persistence', async () => {
    const { ctx, create } = await harness(FAST, [], false)
    const kept = title(await create('memory-only'))
    await sleep(40)
    expect(ctx.agents.get(kept.id)).toBe(kept)
  })

  it('evicts nothing and starts no sweep without an idle lifetime or a cap', async () => {
    const setTimer = vi.spyOn(globalThis, 'setInterval')
    const { ctx, create } = await harness({ idleTtlMs: 0, sweepIntervalMs: 5 })
    const kept = title(await create('kept'))
    await sleep(30)
    expect(ctx.agents.get(kept.id)).toBe(kept)
    expect(setTimer).not.toHaveBeenCalledWith(expect.any(Function), 5)
  })
})

describe('AgentResidency lifecycle', () => {
  it('clears its sweep timer when its plugin is disposed', async () => {
    const { ctx } = await host()
    const setTimer = vi.spyOn(globalThis, 'setInterval')
    const clearTimer = vi.spyOn(globalThis, 'clearInterval')
    const fiber = ctx.plugin({
      name: 'residency-under-test',
      apply: (sub: Context) => { new AgentResidency(sub, { idleTtlMs: 1_000, sweepIntervalMs: 777 }, () => false).install() },
    })
    await fiber.await()
    const call = setTimer.mock.calls.findIndex(([, delay]) => delay === 777)
    expect(call).toBeGreaterThanOrEqual(0)
    const timer = setTimer.mock.results[call]!.value as ReturnType<typeof setInterval>
    expect(clearTimer).not.toHaveBeenCalledWith(timer)

    await fiber.dispose()
    expect(clearTimer).toHaveBeenCalledWith(timer)
  })

  it('logs a failed disposal, forgets the Agent, and skips pinned, unpublished, or otherwise disposed handles', async () => {
    const { ctx } = await host()
    const meta = { version: SESSION_FORMAT_VERSION, id: SessionId('stub'), createdAt: 1, isSeeded: false, cwd: '/workspace' }
    const session = ctx.sessions.create(meta.id, { meta })
    session.append('session/title', { title: 'stub', messageSeqs: [], source: { kind: 'user' } })
    const fields: Partial<Agent> = {
      id: meta.id,
      session,
      status: 'idle',
      ctx,
      inbox: createInboxStub(),
      runMaintenance: task => task(new AbortController().signal),
    }
    const stub = fields as Agent
    await ctx.agents.register(stub)
    let pinned = true
    const residency = new AgentResidency(ctx, { idleTtlMs: 1, sweepIntervalMs: 5 }, () => pinned)
    residency.install()
    const failure = Promise.withResolvers<undefined>()
    const dispose = vi.fn(() => {
      failure.resolve(undefined)
      return Promise.reject(new Error('teardown failed'))
    })
    const handle: AgentHandle = { agent: stub, dispose }
    expect(residency.adopt(handle)).toBe(stub)
    const unpublished = { ...stub, id: SessionId('unpublished') } as Agent
    residency.touch(unpublished)
    expect(residency.adopt({ agent: unpublished, dispose: () => Promise.resolve() })).toBe(unpublished)
    const otherMeta = { ...meta, id: SessionId('detached') }
    const otherSession = ctx.sessions.create(otherMeta.id, { meta: otherMeta })
    otherSession.append('session/title', { title: 'detached', messageSeqs: [], source: { kind: 'user' } })
    const other = { ...stub, id: otherMeta.id, session: otherSession } as Agent
    const detach = ctx.agents.register(other)
    await detach
    const otherDispose = vi.fn(() => Promise.resolve())
    residency.adopt({ agent: other, dispose: otherDispose })
    await detach()
    const warn = vi.spyOn(ctx.logger, 'warn')

    await sleep(30)
    expect(dispose).not.toHaveBeenCalled()
    pinned = false
    await failure.promise
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('disposing idle Agent "stub" failed'))
    })
    expect(residency.settled(stub.id)).toBeUndefined()
    await sleep(30)
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(otherDispose).not.toHaveBeenCalled()
  })
})

/** An idle Agent stub the residency can evict: a live Session with one event, an idle status, nothing pending. */
async function stubAgent(ctx: Context, id: string): Promise<Agent> {
  const meta = { version: SESSION_FORMAT_VERSION, id: SessionId(id), createdAt: 1, isSeeded: false, cwd: '/workspace' }
  const session = ctx.sessions.create(meta.id, { meta })
  session.append('session/title', { title: id, messageSeqs: [], source: { kind: 'user' } })
  const fields: Partial<Agent> = {
    id: meta.id, session, status: 'idle', ctx, inbox: createInboxStub(), runMaintenance: task => task(new AbortController().signal),
  }
  const stub = fields as Agent
  await ctx.agents.register(stub)
  return stub
}

/** Poll with real timers until `check` stops throwing; `vi.waitFor` would advance the fake sweep clock on each poll. */
async function until(check: () => void): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    try { check(); return } catch (_error) { await sleep(5) }
  }
  check()
}

describe('a sweep that evicts several Agents', () => {
  it('gives the event loop a turn after each disposal and evicts the least recently used first', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx } = await host()
    const residency = new AgentResidency(ctx, { idleTtlMs: 1, sweepIntervalMs: 50 }, () => false)
    residency.install()
    const turns = { count: 0, stop: false }
    const spin = (): void => { if (turns.stop) return; turns.count++; setImmediate(spin) }
    spin()
    const disposed: { id: string; turn: number }[] = []
    const clock = vi.spyOn(Date, 'now')
    for (const [index, id] of ['oldest', 'middle', 'newest', 'latest'].entries()) {
      const agent = await stubAgent(ctx, id)
      clock.mockReturnValue(1_000 + index)
      residency.adopt({ agent, dispose: () => { disposed.push({ id, turn: turns.count }); return Promise.resolve() } })
    }
    clock.mockReturnValue(2_000)

    vi.advanceTimersByTime(50)
    await until(() => { expect(disposed).toHaveLength(4) })
    turns.stop = true
    expect(disposed.map(entry => entry.id)).toEqual(['oldest', 'middle', 'newest', 'latest'])
    // The event loop ran between every two disposals, not only after the last.
    for (let index = 1; index < disposed.length; index++) expect(disposed[index]!.turn).toBeGreaterThan(disposed[index - 1]!.turn)
  })

  it('disposes at most the configured number for idleness per sweep, oldest first, and all of them over the sweeps', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx } = await host()
    const residency = new AgentResidency(ctx, { idleTtlMs: 1, sweepIntervalMs: 50, maxIdleEvictions: 2 }, () => false)
    residency.install()
    const disposed: string[] = []
    const clock = vi.spyOn(Date, 'now')
    const ids = ['a', 'b', 'c', 'd', 'e']
    for (const [index, id] of ids.entries()) {
      const agent = await stubAgent(ctx, id)
      clock.mockReturnValue(1_000 + index)
      residency.adopt({ agent, dispose: () => { disposed.push(id); return Promise.resolve() } })
    }
    clock.mockReturnValue(2_000)

    for (const expected of [['a', 'b'], ['a', 'b', 'c', 'd'], ['a', 'b', 'c', 'd', 'e']]) {
      vi.advanceTimersByTime(50)
      await until(() => { expect(disposed).toEqual(expected) })
      // Nothing more arrives until the next sweep.
      await sleep(20)
      expect(disposed).toEqual(expected)
    }
  })

  it('does not cap the evictions the resident limit asks for', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const { ctx } = await host()
    const residency = new AgentResidency(ctx, { idleTtlMs: 0, sweepIntervalMs: 50, maxResident: 1, maxIdleEvictions: 1 }, () => false)
    residency.install()
    const disposed: string[] = []
    const clock = vi.spyOn(Date, 'now')
    for (const [index, id] of ['a', 'b', 'c', 'd'].entries()) {
      const agent = await stubAgent(ctx, id)
      clock.mockReturnValue(1_000 + index)
      residency.adopt({ agent, dispose: () => { disposed.push(id); return Promise.resolve() } })
    }
    vi.advanceTimersByTime(50)
    await until(() => { expect(disposed).toEqual(['a', 'b', 'c']) })
  })
})

describe('Session Controller idle eviction configuration', () => {
  it('applies validated defaults and rejects invalid values', () => {
    expect(SessionController.Config({}))
      .toMatchObject({ idleAgentTtlMs: 1_800_000, idleSweepIntervalMs: 60_000, maxIdleEvictionsPerSweep: 8 })
    expect(SessionController.Config({}).maxResidentAgents).toBeUndefined()
    expect(SessionController.Config({ idleAgentTtlMs: 0, idleSweepIntervalMs: 1, maxResidentAgents: 8 }))
      .toMatchObject({ idleAgentTtlMs: 0, idleSweepIntervalMs: 1, maxResidentAgents: 8 })
    for (const idleAgentTtlMs of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => SessionController.Config({ idleAgentTtlMs })).toThrow()
    }
    for (const idleSweepIntervalMs of [0, -1, 0.5]) {
      expect(() => SessionController.Config({ idleSweepIntervalMs })).toThrow()
    }
    for (const maxResidentAgents of [0, -1, 0.5]) {
      expect(() => SessionController.Config({ maxResidentAgents })).toThrow()
    }
    for (const maxIdleEvictionsPerSweep of [0, -1, 0.5]) {
      expect(() => SessionController.Config({ maxIdleEvictionsPerSweep })).toThrow()
    }
  })

  it('requires a fresh desktop admission after a genuine loop eviction and JSONL resume', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { ctx, root } = await host()
    await ctx.plugin(TypertRegistry)
    const adapter = new MockAdapter([textResponse('one'), textResponse('two'), textResponse('three')])
    ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
      cwd: root,
    })
    provideBrowserCredentials(ctx)
    await ctx.plugin(Connection)
    const origin = 'http://127.0.0.1:4321'
    const exchange = (url: string): string => {
      const target = new URL(url)
      let cookie: string | undefined
      ctx.connection.authorizeIndex({
        method: 'GET', url: target.pathname + target.search, headers: { host: target.host },
      }, {
        writeHead(_status, headers) { cookie = headers?.['set-cookie']?.split(';', 1)[0] },
        end() {},
      })
      if (cookie === undefined) throw new Error('missing authentication')
      return cookie
    }
    const native = exchange(ctx.connection.authenticatedDesktopUrl(origin))
    const browser = exchange(ctx.connection.authenticatedUrl(origin))
    await ctx.plugin(TypertGatewayService)
    await mountAgentLoopTestHarness(ctx)
    const { sessionId } = await controller.create({ cwd: root })
    const seen: boolean[] = []
    ctx.on('session/event', (session, event) => {
      if (session.id === sessionId && event.type === 'assistant/message') {
        seen.push(controller.isDesktopOwnerTurn(ctx.agents.get(sessionId)!))
      }
    })
    const send = async (cookie: string, requestId: string) => {
      const admission = ctx.connection.admit({ headers: { host: new URL(origin).host, cookie } })
      if ('rejection' in admission) throw new Error('peer not admitted')
      await ctx.typertGateway.invoke({ peer: admission.peer, namespace: 'session', method: 'prompt', args: { request: {
        sessionId, requestId, mode: 'queue', content: [{ type: 'text', text: requestId }],
      } } })
      await ctx.agents.get(sessionId)!.whenIdle()
    }
    await send(native, 'first')
    const gone = disposalOf(ctx, sessionId)
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    await gone
    expect(ctx.agents.get(sessionId)).toBeUndefined()
    await send(native, 'first')
    expect(adapter.requests).toHaveLength(1)
    expect(controller.isDesktopOwnerTurn(ctx.agents.get(sessionId)!)).toBe(false)
    await send(browser, 'browser')
    await send(native, 'fresh')
    expect(seen).toEqual([true, false, true])
    expect(JSON.stringify(adapter.requests)).not.toContain(ctx.connection.desktopPeer!.id)
    expect(JSON.stringify(adapter.requests)).not.toContain(native)
  })

  it('keeps the Session listed through the default idle sweep and resumes it once on the next prompt', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { ctx, root } = await host()
    const adapter = new MockAdapter([textResponse('one'), textResponse('two')])
    ctx.effect(() => ctx.llm.registerAdapter(['mock'], adapter))
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
      cwd: root,
    })
    await mountAgentLoopTestHarness(ctx)
    const { sessionId } = await controller.create({ cwd: root })
    const prompt = (requestId: string) => controller.prompt({
      sessionId, requestId: requestId as SessionRequestId, mode: 'queue', content: [{ type: 'text', text: requestId }],
    }, new AbortController().signal)
    const first = ctx.agents.get(sessionId)!
    const selection = { provider: 'mock', model: 'saved-selection' }
    first.model.select(selection)
    await prompt('first')
    await first.whenIdle()
    const updates: (boolean | 'removed')[] = []
    ctx.on('api-session/added', (summary) => {
      if (summary.sessionId === sessionId) updates.push(summary.agentAvailable)
    })
    ctx.on('api-session/removed', (id) => {
      if (id === sessionId) updates.push('removed')
    })
    const gone = disposalOf(ctx, sessionId)
    await vi.advanceTimersByTimeAsync(30 * 60_000 - 1)
    expect(ctx.agents.get(sessionId)).toBe(first)
    await vi.advanceTimersByTimeAsync(1)
    expect(await gone).toBe(first)
    expect(ctx.sessions.get(sessionId)).toBeUndefined()
    expect(updates).toEqual([false])
    expect(adapter.requests).toHaveLength(1)

    await prompt('second')
    const second = ctx.agents.get(sessionId)!
    expect(second).not.toBe(first)
    await second.whenIdle()
    expect(updates.at(-1)).toBe(true)
    expect(second.model.current()).toMatchObject(selection)
    const events = second.session.snapshotEvents()
    expect(events.filter(event => event.type === 'session/end-seed')).toHaveLength(1)
    expect(events.filter(event => event.type === 'user/message' && event.data.source.kind === 'user')).toHaveLength(2)
    expect(adapter.requests.map(request => request.model)).toEqual([selection.model, selection.model])
    expect(JSON.stringify(adapter.requests[1]!.messages)).toContain('first')
  })

  it('publishes a real removal even when a replacement leaves during eviction of the same id', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const { ctx, root } = await host()
    const controller = await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
      cwd: root,
      idleAgentTtlMs: 0,
      idleSweepIntervalMs: 5,
      maxResidentAgents: 1,
    })
    await mountAgentLoopTestHarness(ctx)
    const { sessionId } = await controller.create({ cwd: root })
    const original = title(ctx.agents.get(sessionId)!)
    await controller.create({ cwd: root })
    const removals: SessionId[] = []
    ctx.on('api-session/removed', (id) => { removals.push(id) })
    ctx.on('session/disposed', (session) => {
      if (session !== original.session) return
      const replacement = ctx.sessions.prepare(sessionId, { meta: { cwd: root } })
      const detach = ctx.sessions.enter(replacement)
      ctx.sessions.announce(replacement)
      detach()
    })
    const gone = disposalOf(ctx, sessionId)
    await vi.advanceTimersByTimeAsync(5)
    await gone
    expect(removals).toEqual([sessionId])
  })
})
