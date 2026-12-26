/** Offline CLI runs through the native loop, preset registry, JSONL writer and Session controller. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { setApprovalPolicy } from '@deepseek-ai/dsh-user-approval'
import Questions from '@deepseek-ai/dsh-user-questions'
import { expect, it, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { runMuseTurn, type MuseTurnRequest } from '../src/muse-session.ts'
import { museSessionFixture } from './muse-session-fixture.ts'

/** Only the provider and its explicitly advertised routes are scripted. */
async function fixture(script: ConstructorParameters<typeof MockAdapter>[0], mode: 'workspace-write' | 'danger-full-access' = 'workspace-write') {
  const selection = { provider: 'mock', model: 'standard' }
  const { ctx, cwd, preset, saveDefaultModelSelection } = await museSessionFixture(mode, selection)
  const adapter = new MockAdapter(script)
  const listModels = vi.spyOn(adapter, 'listModels').mockResolvedValue(['standard', 'alt'].map(id => ({ provider: 'mock', id, name: id })))
  ctx.llm.registerAdapter(['mock'], adapter)
  const run = async (extra: Partial<MuseTurnRequest> = {}) => {
    const events: unknown[] = []
    const diagnostics: string[] = []
    let sessionId = ''
    const code = await runMuseTurn(ctx, {
      task: 'first', cwd, preset, owner: 'fixture-member', signal: new AbortController().signal,
      onEvent: (event) => {
        events.push(event)
        if (event && typeof event === 'object' && 'sessionId' in event && typeof event.sessionId === 'string') {
          sessionId = event.sessionId
        }
      },
      onDiagnostic: message => diagnostics.push(message),
      ...extra,
    })
    return { code, events, sessionId, diagnostics }
  }
  return { ctx, cwd, adapter, listModels, selection, saveDefaultModelSelection, run }
}

it('persists and reopens the exact CLI Session with its mounted preset and per-Session model', async () => {
  const { ctx, cwd, adapter, run, saveDefaultModelSelection } = await fixture([textResponse('alpha'), textResponse('beta')])
  const first = await run({ model: 'mock/alt' })
  expect(first.diagnostics).toEqual([])
  expect(first.code).toBe(0)
  const id = first.sessionId
  expect(id).toMatch(/^muse-cli-/u)
  expect(ctx.agents.get(SessionId(id))).toBeUndefined()
  expect(first.events).toEqual([
    { type: 'session', sessionId: id, cwd, preset: 'muse-test', provider: 'mock', model: 'alt' },
    { type: 'status', phase: 'turn_start', turn: 1 },
    { type: 'status', phase: 'step_start', turn: 1, step: 1 },
    { type: 'text', text: 'alpha' },
    { type: 'status', phase: 'step_end', turn: 1, step: 1 },
    { type: 'status', phase: 'turn_end', turn: 1 },
    { type: 'final', sessionId: id, reason: { kind: 'completed' }, text: 'alpha' },
  ])
  const next = await run({ task: 'second', sessionId: id })
  expect(next.diagnostics).toEqual([])
  expect(next.code).toBe(0)
  expect(next.events.at(-1)).toEqual({ type: 'final', sessionId: id, reason: { kind: 'completed' }, text: 'beta' })
  expect(JSON.stringify(next.events)).not.toContain('fixture-member')
  expect(adapter.requests.map(request => request.model)).toEqual(['alt', 'alt'])
  expect(JSON.stringify(adapter.requests[1]?.messages)).toContain('alpha')
  expect(saveDefaultModelSelection).not.toHaveBeenCalled()
  using observation = await ctx.sessionQuery.observeSession(SessionId(id))
  expect(observation.projections?.values.agentPreset).toBe('muse-test')
  expect(observation.events.filter(event => event.type === 'session/title')).toHaveLength(1)
})

it('rejects another account, directory, unknown model or foreign id without starting a turn', async () => {
  const { run, adapter, cwd } = await fixture([textResponse('first')])
  const { sessionId } = await run()
  expect(sessionId).toMatch(/^muse-cli-/u)
  for (const extra of [
    { owner: 'other' }, { sessionId: '../../legacy' }, { sessionId: 'session-abc' },
    { cwd: join(cwd, 'sessions') }, { model: 'missing' }, { model: 'other/alt' }, { preset: 'not-installed' },
  ]) {
    const result = await run({ sessionId, ...extra })
    expect(result.code).toBe(1)
    expect(result.events.at(-1)).toMatchObject({ type: 'final', reason: { kind: 'error' } })
  }
  expect(adapter.requests).toHaveLength(1)
})

it('rejects invalid local inputs, archived Sessions and a native writer lease before checking the account', async () => {
  const { ctx, run, cwd, adapter } = await fixture([textResponse('saved')])
  const { sessionId } = await run()
  const id = SessionId(sessionId)
  const owner = vi.fn(async () => 'fixture-member')
  const file = join(cwd, 'regular-file')
  await writeFile(file, '')
  const unknown = sessionId.slice(0, -1) + (sessionId.endsWith('0') ? '1' : '0')
  for (const extra of [
    { cwd: file }, { cwd: join(cwd, 'missing') }, { sessionId: '../../bad' }, { sessionId: unknown },
    { sessionId, cwd: join(cwd, 'sessions') }, { sessionId, preset: 'not-installed' },
  ]) expect((await run({ ...extra, owner })).code).toBe(1)
  expect((await run({ owner, signal: AbortSignal.abort() })).code).toBe(130)
  const lease = await ctx.sessionPersistence.open(id, 'write')
  try {
    expect((await run({ sessionId, owner })).code).toBe(1)
  } finally {
    await lease.close()
  }
  await ctx.workspaceRegistry.archiveSession(id)
  expect((await run({ sessionId, owner })).code).toBe(1)
  expect(owner).not.toHaveBeenCalled()
  expect(adapter.requests).toHaveLength(1)
})

it('checks durable approval policy before checking the account or publishing a resumed Session', async () => {
  const { ctx, run, adapter } = await fixture([textResponse('saved')])
  const { sessionId } = await run()
  const handle = await ctx.agents.resume({ resumeSessionId: SessionId(sessionId) })
  try {
    setApprovalPolicy(handle.agent.session, 'never')
    await ctx.sessions.flush(handle.agent.session)
  } finally {
    await handle.dispose()
  }
  const owner = vi.fn(async () => 'fixture-member')
  const created = vi.fn()
  ctx.on('session/created', created)
  const result = await run({ sessionId, owner })
  expect(result.events.at(-1)).toMatchObject({ reason: { error: { code: 'MUSE_CLI_PERMISSION' } } })
  expect(owner).not.toHaveBeenCalled()
  expect(created).not.toHaveBeenCalled()
  expect(adapter.requests).toHaveLength(1)
})

it('waits for identity before creation and model selection, and leaves a denied resume unchanged', async () => {
  const { ctx, run, adapter, selection } = await fixture([textResponse('first'), textResponse('next')])
  const created = vi.fn()
  ctx.on('session/created', created)
  const denied = vi.fn(async () => { throw new Error('private-account-diagnostic') })
  const refused = await run({ owner: denied })
  expect(refused.code).toBe(1)
  expect(refused.events).toMatchObject([
    { type: 'error', code: 'MUSE_CLI_ACCOUNT' },
    { type: 'final', text: '', reason: { error: { code: 'MUSE_CLI_ACCOUNT' } } },
  ])
  expect(JSON.stringify(refused)).not.toContain('private-account-diagnostic')
  expect(denied).toHaveBeenCalledOnce()
  expect(ctx.workspaceRegistry.list()).toHaveLength(0)
  expect(created).not.toHaveBeenCalled()
  const stop = new AbortController()
  const cancelled = await run({ signal: stop.signal, owner: async () => {
    stop.abort()
    return 'fixture-member'
  } })
  expect(cancelled.code).toBe(130)
  expect(created).not.toHaveBeenCalled()
  const owner = vi.fn(async () => {
    selection.model = 'alt'
    return 'fixture-member'
  })
  const { sessionId } = await run({ owner })
  expect(owner).toHaveBeenCalledOnce()
  expect(adapter.requests[0]?.model).toBe('alt')
  const id = SessionId(sessionId)
  const before = await ctx.sessionPersistence.stat(id)
  expect(before).toBeDefined()
  const deniedResume = await run({ sessionId, owner: denied })
  expect(deniedResume.events.at(-1)).toMatchObject({ reason: { error: { code: 'MUSE_CLI_ACCOUNT' } } })
  expect(denied).toHaveBeenCalledTimes(2)
  expect((await run({ sessionId, owner: async () => 'another-member' })).code).toBe(1)
  expect(created).toHaveBeenCalledOnce()
  expect(await ctx.sessionPersistence.stat(id)).toEqual(before)
  expect((await run({ sessionId, owner })).code).toBe(0)
  expect(owner).toHaveBeenCalledTimes(2)
  expect(created).toHaveBeenCalledTimes(2)
  expect(adapter.requests).toHaveLength(2)
})

it('defers durable crash recovery until the owner matches and never replays an interrupted turn', async () => {
  const { ctx, run, adapter } = await fixture([textResponse('saved'), textResponse('new task')])
  const { sessionId } = await run()
  const id = SessionId(sessionId)
  // Simulate losing the original writer immediately after starting the second turn.
  const writer = await ctx.sessionPersistence.open(id, 'write')
  try {
    const { events } = await writer.read()
    await writer.append([{ type: 'turn/start', seq: SessionSeq(events.length), time: Date.now(), data: { turn: 2 } }])
  } finally {
    await writer.close()
  }
  const readLog = async () => {
    const reader = await ctx.sessionPersistence.open(id, 'read')
    try {
      return (await reader.read()).events
    } finally {
      await reader.close()
    }
  }
  const before = await readLog()
  expect(before.at(-1)).toMatchObject({ type: 'turn/start', data: { turn: 2 } })
  const wrongOwner = vi.fn(async () => 'other-member')
  expect((await run({ sessionId, owner: wrongOwner })).code).toBe(1)
  expect(wrongOwner).toHaveBeenCalledOnce()
  expect(await readLog()).toEqual(before)
  expect(adapter.requests).toHaveLength(1)
  const next = await run({ sessionId, task: 'new task', owner: async () => 'fixture-member' })
  expect(next.code).toBe(0)
  expect(next.events).toContainEqual({ type: 'status', phase: 'turn_start', turn: 3 })
  expect((await readLog())[before.length]).toMatchObject({
    type: 'turn/end', data: { turn: 2, reason: { kind: 'interrupted' } },
  })
  expect(adapter.requests).toHaveLength(2)
})

it('reads defaults without polling model catalogs and refuses to replay a parked inbox item', async () => {
  const { ctx, adapter, listModels, run } = await fixture([textResponse('saved')])
  const first = await run()
  expect(first.code).toBe(0)
  expect(listModels).not.toHaveBeenCalled()
  const id = SessionId(first.sessionId)
  const handle = await ctx.agents.resume({ resumeSessionId: id })
  try {
    handle.agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'parked' }] }), 'next-turn', false)
    await ctx.sessions.flush(handle.agent.session)
  } finally {
    await handle.dispose()
  }
  const owner = vi.fn(async () => 'fixture-member')
  const followup = await run({ sessionId: id, owner })
  expect(owner).not.toHaveBeenCalled()
  expect(followup.events.at(-1)).toMatchObject({ reason: { error: { code: 'MUSE_CLI_SESSION' } } })
  expect(adapter.requests).toHaveLength(1)
  using observation = await ctx.sessionQuery.observeSession(id)
  expect(observation.projections?.values.inbox?.['next-turn']).toHaveLength(1)
})

it('shows tool status after a real execution and keeps arguments, results and reasoning private', async () => {
  const { run, ctx, cwd } = await fixture([
    toolCallResponse('call-a', 'save_fixture', { value: 'private-argument' }),
    [
      { type: 'block-start', index: 0, blockType: 'reasoning' },
      { type: 'reasoning-delta', index: 0, text: 'private-thought' },
      { type: 'block-end', index: 0, block: { type: 'reasoning', text: 'private-thought' } },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 1, text: 'done' },
      { type: 'block-end', index: 1, block: { type: 'text', text: 'done' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ],
  ])
  ctx.tools.register(defineTool({
    name: 'save_fixture', description: 'Write a test artifact.',
    parameters: { value: { type: 'string', required: true } },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async ({ value }, { agent }) => {
      if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== 'muse-test') throw new Error('wrong preset')
      await writeFile(join(cwd, 'artifact.txt'), value)
      return 'private-result'
    },
  }))
  const { code, events } = await run()
  expect(code).toBe(0)
  expect(await readFile(join(cwd, 'artifact.txt'), 'utf8')).toBe('private-argument')
  expect(events).toContainEqual({ type: 'tool_call', tool: 'save_fixture', callId: 'call-a' })
  expect(events).toContainEqual({ type: 'tool_result', status: 'completed', callId: 'call-a' })
  expect(events.at(-1)).toMatchObject({ type: 'final', text: 'done' })
  expect(JSON.stringify(events)).not.toContain('private-')
})

it('stops at an approval even when another answerer would allow it, without a follow-up request', async () => {
  const { ctx, run, adapter } = await fixture([toolCallResponse('ask', 'needs_approval', {}), textResponse('unexpected')])
  const approved = vi.fn()
  ctx.on('approval/request', async () => 'allowed-once' as const)
  ctx.tools.register(defineTool({
    name: 'needs_approval', description: 'Ask before acting.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, { agent, signal }) => {
      if (!agent) throw new Error('missing agent')
      const outcome = await ctx.approval.request({ agent, toolName: 'needs_approval', signal })
      if (outcome === 'allowed-once') approved()
      return outcome
    },
  }))
  const result = await run()
  expect(result.code).toBe(1)
  expect(result.events).toContainEqual(expect.objectContaining({ type: 'error', code: 'MUSE_CLI_INPUT_REQUIRED' }))
  expect(result.diagnostics[0]).toContain('请本人另在 Muse 桌面端发起')
  expect(approved).not.toHaveBeenCalled()
  expect(adapter.requests).toHaveLength(1)
})

it('cancels an active request and waits for disposal before the caller can continue', async () => {
  const { ctx, run, adapter } = await fixture(['hang-slow'])
  const controller = new AbortController()
  let wakeups = 0
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end' || event.data.reason.kind !== 'aborted' || wakeups > 0) return
    wakeups++
    ctx.agents.get(session.id)?.followup(createUserMessage({
      source: { kind: 'user' }, content: [{ type: 'text', text: 'late delivery during cancellation' }],
    }))
  })
  const pending = run({ signal: controller.signal })
  await vi.waitFor(() => { expect(adapter.requests).toHaveLength(1) }, { timeout: 5000 })
  const active = ctx.agents.list()[0]
  if (!active) throw new Error('expected active Agent')
  const owner = vi.fn(async () => 'fixture-member')
  expect((await run({ sessionId: active.id, owner })).code).toBe(1)
  expect(owner).not.toHaveBeenCalled()
  expect(active.status).toBe('running')
  controller.abort()
  const result = await pending
  expect(result.code).toBe(130)
  expect(wakeups).toBe(1)
  expect(ctx.agents.get(SessionId(result.sessionId))).toBeUndefined()
  expect(JSON.stringify(result.events)).not.toContain('partial')
  expect(adapter.requests).toHaveLength(1)
})

it.each([
  ['TIMEOUT', 'MUSE_CLI_TIMEOUT'],
  ['RATE_LIMIT', 'MUSE_CLI_RATE_LIMIT'],
  ['AUTH', 'MUSE_CLI_CREDENTIAL'],
  ['QUOTA', 'MUSE_CLI_QUOTA'],
  ['INVALID_CREDENTIAL', 'MUSE_CLI_CREDENTIAL'],
  ['UNKNOWN', 'MUSE_CLI_INCOMPLETE'],
] as const)('does not retry or leak provider diagnostics on %s', async (code, expected) => {
  const { ctx, run, adapter } = await fixture([
    [{ type: 'finish', reason: { kind: 'error', failure: { message: 'private-reason', code } } }],
    textResponse('unexpected retry'),
  ])
  ctx.on('agent/request-error', async () => ({ kind: 'retry' as const }))
  const result = await run()
  expect(result.code).toBe(1)
  expect(result.events.at(-1)).toMatchObject({ type: 'final', text: '', reason: { kind: 'error', error: { code: expected } } })
  expect(adapter.requests).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain('private-reason')
})

it('never treats an idle loop and a rejected pre-step as an answered message', async () => {
  const { ctx, run, adapter } = await fixture([])
  ctx.on('agent/pre-step', async () => ({ kind: 'reject' as const }))
  const result = await run()
  expect(result.code).toBe(1)
  expect(adapter.requests).toHaveLength(0)
  expect(result.events.at(-1)).toMatchObject({ type: 'final', reason: { kind: 'error' } })
})

it('refuses a wider file policy even when the profile offers the requested model', async () => {
  const { run, adapter } = await fixture([], 'danger-full-access')
  const owner = vi.fn(async () => 'fixture-member')
  const result = await run({ owner })
  expect(owner).not.toHaveBeenCalled()
  expect(result.code).toBe(1)
  expect(result.events.at(-1)).toMatchObject({ reason: { error: { code: 'MUSE_CLI_PERMISSION' } } })
  expect(adapter.requests).toHaveLength(0)
})

it('does not invent an answer to a question requiring human input', async () => {
  const { ctx, run, adapter } = await fixture([toolCallResponse('confirm', 'ask_fixture', {})])
  await ctx.plugin(Questions)
  const answered = vi.fn()
  ctx.tools.register(defineTool({
    name: 'ask_fixture', description: 'Request human input.', parameters: {},
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    execute: async (_args, { agent, signal }) => {
      if (!agent) throw new Error('missing agent')
      await ctx.userQuestions.ask({ agent, signal, questions: [{ id: 'test', question: 'Choose?' }] })
      answered()
      return 'unexpected answer'
    },
  }))
  const result = await run()
  expect(result.code).toBe(1)
  expect(result.events.at(-1)).toMatchObject({ reason: { error: { code: 'MUSE_CLI_INPUT_REQUIRED' } } })
  expect(answered).not.toHaveBeenCalled()
  expect(adapter.requests).toHaveLength(1)
})
