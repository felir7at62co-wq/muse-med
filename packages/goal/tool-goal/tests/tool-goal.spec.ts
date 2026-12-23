import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import AgentRegistry, { agentEvents } from '@deepseek-ai/dsh-agent'
import type { Agent, AgentStatus, Inbox } from '@deepseek-ai/dsh-agent'
import GoalService, { GoalId } from '@deepseek-ai/dsh-goal'
import type { GoalRef } from '@deepseek-ai/dsh-goal'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { MessageSource } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
import SessionStore, {
  SESSION_FORMAT_VERSION,
  Session,
  SessionId,
  SessionLogOffset,
} from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import type { ToolExecutionResult } from '@deepseek-ai/dsh-tools'
import * as toolGoal from '@deepseek-ai/dsh-tool-goal'
import { unsupportedModel, createInboxStub } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import type { JobOutcome } from '@deepseek-ai/dsh-jobs'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'test': { kind: 'test' } & ContextFormed
    'goal-test-peer': { kind: 'user'; principal: { kind: 'fixture-peer' } }
  }
}

const testToolSignal = new AbortController().signal
const testContexts: Context[] = []

function testContext(): Context {
  const ctx = new Context()
  testContexts.push(ctx)
  return ctx
}

afterEach(async () => {
  for (const ctx of testContexts.splice(0).reverse()) await ctx.fiber.dispose()
})

interface StubAgent {
  readonly agent: Agent
  readonly session: Session
  readonly inbox: Inbox
  setStatus(status: AgentStatus): void
}

const isolatedInboxCtx = new Context()
afterAll(async () => { await isolatedInboxCtx.fiber.dispose() })
await isolatedInboxCtx.plugin(SessionStore)
await isolatedInboxCtx.plugin(SessionProjectionRegistry)
await isolatedInboxCtx.plugin(AgentRegistry)

/** Build one registry-compatible live agent whose injections enter its test Inbox. */
function stubAgent(rawId: string, supplied?: Session, suppliedCtx?: Context): StubAgent {
  const agentCtx = suppliedCtx ?? isolatedInboxCtx
  const session = supplied ?? (suppliedCtx === undefined
    ? agentCtx.sessions.create(SessionId(rawId))
    : suppliedCtx.sessions.create(SessionId(rawId)))
  if (suppliedCtx === undefined) {
    if (agentCtx.sessions.get(session.id) !== session) {
      agentCtx.sessions.enter(session)
      agentCtx.sessions.announce(session)
    }
  }
  const inbox = createInboxStub()
  let status: AgentStatus = 'running'
  const agent: Agent = {
    id: session.id,
    options: {},
    session,
    model: unsupportedModel(),
    inbox,
    get status() { return status },
    ctx: agentCtx,
    send: () => {},
    followup: () => {},
    steer: () => ({ outcome: Promise.resolve({ status: 'rejected' as const }) }),
    inject(input) {
      this.inbox.append('next-step', input)
    },
    cancel() {},
    runMaintenance: task => task(new AbortController().signal),
    whenIdle() { return Promise.resolve() },
  }
  return { agent, session, inbox, setStatus(value) { status = value } }
}

/** Open one message-triggered turn with its accepted model-visible input. */
function openTurn(stub: StubAgent, source: MessageSource, text = 'prompt'): number {
  const turn = stub.session.snapshotEvents()
    .filter(event => event.type === 'turn/start')
    .reduce((max, event) => Math.max(max, event.data.turn), 0) + 1
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    source,
  })
  stub.agent.inbox.append('next-turn', message)
  const claimed = stub.inbox.splice('next-turn', 0, 1, [])
  if (claimed.length === 0) throw new Error('expected queued turn input')
  stub.session.append('turn/start', { turn })
  for (const admitted of claimed) {
    stub.session.append('user/message', admitted, { surfaceOp: 'append' })
  }
  return turn
}

/** Close the currently open test turn. */
function closeTurn(stub: StubAgent, turn: number): void {
  stub.session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

async function harness(config: toolGoal.Config = {}) {
  const ctx = testContext()
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolExecutor)
  await ctx.plugin(GoalService)
  const fiber = await ctx.plugin(toolGoal, config)
  const root = stubAgent(`goal-tool-root-${Math.random()}`, undefined, ctx)
  await ctx.agents.register(root.agent)
  return { ctx, fiber, root }
}

/** Execute one registered tool under an optional driver initiator. */
async function execute(
  ctx: Context,
  name: string,
  args: unknown,
  agent?: Agent,
  initiator: Agent | undefined = agent,
  signal = testToolSignal,
): Promise<ToolExecutionResult> {
  const run = () => executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(`call-${Math.random()}`),
    name,
    arguments: args,
    ...agent === undefined ? {} : { agent },
  })
  return initiator === undefined ? run() : ctx.agents.withInitiator(initiator, run)
}

/** Parse the compact JSON returned by a successful goal tool. */
function resultJson(result: ToolExecutionResult): Record<string, unknown> {
  expect(result.isError).toBe(false)
  if (result.isError) throw new Error('expected goal tool success')
  const block = result.content[0]
  if (block?.type !== 'text') throw new Error('expected text tool result')
  const parsed = JSON.parse(block.text) as Record<string, unknown>
  expect(result.value).toEqual(parsed)
  return parsed
}

/** Read the returned goal sub-object. */
function resultGoal(result: ToolExecutionResult): Record<string, unknown> {
  const goal = resultJson(result)['goal']
  if (typeof goal !== 'object' || goal === null) throw new Error('expected returned goal')
  return goal as Record<string, unknown>
}

describe('goal tool registration and presentation', () => {
  it('declares ongoing work only on a populated goal read and preserves native replies', async () => {
    const { ctx, root } = await harness()
    const createSchema = ctx.tools.get('create_goal')?.output.schema
    const updateSchema = ctx.tools.get('update_goal')?.output.schema
    const readSchema = ctx.tools.get('get_goal')?.output.schema
    expect(createSchema).toEqual(updateSchema)
    expect(createSchema).not.toHaveProperty('oneOf.1.properties.next_work')
    expect(readSchema).not.toHaveProperty('oneOf.0.properties.next_work')
    expect(readSchema).toHaveProperty('oneOf.1.properties.next_work', { type: 'string' })

    const nextWork = 'Read the next available item.'
    ctx.provide('goalReadProgressNote', async () => nextWork)
    openTurn(root, { kind: 'user' })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ goal: null })

    const created = resultJson(await execute(ctx, 'create_goal', { objective: 'Finish the queued items.' }, root.agent))
    expect(created).not.toHaveProperty('next_work')
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ ...created, next_work: nextWork })

    const goal = ctx.goals.get(root.agent)
    if (goal === undefined) throw new Error('expected the newly created goal')
    const paused = resultJson(await execute(ctx, 'update_goal', {
      goal_id: goal.id, revision: goal.revision, action: 'pause',
    }, root.agent))
    expect(paused).toMatchObject({ goal: { phase: 'paused' }, activation: 'disarmed' })
    expect(paused).not.toHaveProperty('next_work')
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual(paused)
  })

  it('registers three exclusive tools plus configured guidance and disposes all contributions', async () => {
    const { ctx, fiber } = await harness({ blockedAfterConsecutiveRounds: 5 })
    expect(['create_goal', 'get_goal', 'update_goal'].map(name => ctx.tools.get(name)?.name))
      .toEqual(['create_goal', 'get_goal', 'update_goal'])
    const pipeline = new ToolExecutionPipeline(ctx)
    for (const name of ['create_goal', 'get_goal', 'update_goal']) {
      expect(pipeline.executionMode({ signal: testToolSignal, callId: ToolCallId(name), name, arguments: {} }))
        .toEqual({ kind: 'exclusive' })
    }
    const section = (await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')
    expect(section?.text).toContain('infer goal intent')
    expect(section?.text).toContain('at least 5 consecutive goal rounds')

    await fiber.dispose()
    expect(ctx.tools.get('get_goal')).toBeUndefined()
    expect((await ctx.systemPrompt.assemble()).sections.some(item => item.name === 'tool:goal')).toBe(false)
  })

  it('uses args-only generic render intent and soft-fails malformed replay args', async () => {
    const { ctx } = await harness()
    expect(ctx.tools.get('get_goal')?.presentCall?.({})).toEqual({
      card: 'generic', title: 'Read current goal', kind: 'read',
    })
    expect(ctx.tools.get('create_goal')?.presentCall?.({ objective: 'ship' })).toEqual({
      card: 'generic', title: 'Create goal', kind: 'other', rawInput: 'ship',
    })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'blocked', blocked_reason: 'Waiting for a human choice.',
    })).toEqual({ card: 'generic', title: 'Mark goal', kind: 'other', rawInput: 'Waiting for a human choice.' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: 'ship', max_goal_rounds: 0, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 'ship' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: '', max_goal_rounds: 8, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 8 })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'resume',
      objective: '', max_goal_rounds: 0, blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Resume goal', kind: 'other', rawInput: 'goal-1' })
    for (const action of ['pause', 'resume', 'complete']) {
      expect(ctx.tools.get('update_goal')?.presentCall?.({
        goal_id: 'goal-1', revision: 2, action,
        objective: 'ignored objective', max_goal_rounds: 12, blocked_reason: 'ignored reason',
      })).toEqual({ card: 'generic', title: `${action.charAt(0).toUpperCase() + action.slice(1)} goal`, kind: 'other', rawInput: 'goal-1' })
    }
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'edit',
      objective: '', max_goal_rounds: 0, blocked_reason: 'ignored reason',
    })).toEqual({ card: 'generic', title: 'Edit goal', kind: 'other', rawInput: 'goal-1' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({
      goal_id: 'goal-1', revision: 2, action: 'blocked', blocked_reason: '',
    })).toEqual({ card: 'generic', title: 'Mark goal', kind: 'other', rawInput: 'goal-1' })
    expect(ctx.tools.get('update_goal')?.presentCall?.({ wrong: true })).toBeUndefined()
  })

  it('has the Loader-safe namespace export shape', () => {
    expect('default' in toolGoal).toBe(false)
    expect(toolGoal.name).toBe('tool-goal')
    expect(toolGoal.inject).toEqual(['agents', 'goals', 'tools', 'systemPrompt'])
    const loader = Object.create(Loader.prototype) as Loader
    expect(loader.unwrapExports(toolGoal)).toBe(toolGoal)
  })

  it('fails invalid direct config before registering anything', async () => {
    const ctx = testContext()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(GoalService)
    expect(() => { toolGoal.apply(ctx, { blockedAfterConsecutiveRounds: 1.5 }) }).toThrow(
      'blockedAfterConsecutiveRounds must be a positive safe integer',
    )
    expect(ctx.tools.get('get_goal')).toBeUndefined()
  })

  it('resolves the direct-apply default before registration', async () => {
    const ctx = testContext()
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(AgentRegistry)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(GoalService)
    toolGoal.apply(ctx, {})
    const section = (await ctx.systemPrompt.assemble()).sections.find(item => item.name === 'tool:goal')
    expect(section?.text).toContain('at least 3 consecutive goal rounds')
  })
})

describe('goal tool execution authority', () => {
  it('lets a root model infer create intent from its accepted human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' }, '请持续工作直到这个功能完成')
    const result = await execute(ctx, 'create_goal', {
      objective: 'Finish the feature', max_goal_rounds: 9,
    }, root.agent)
    expect(resultGoal(result)).toMatchObject({
      objective: 'Finish the feature', revision: 1, phase: 'active', maxGoalRounds: 9,
    })
    expect(resultJson(result)['activation']).toBe('armed')
    expect(ctx.goals.get(root.agent)?.objective).toBe('Finish the feature')
  })

  it('rejects agentless, driverless, non-human, and live-child creation', async () => {
    const { ctx, root } = await harness()
    const agentless = await execute(ctx, 'get_goal', {})
    expect(agentless.error?.info?.code).toBe('GOAL_TOOL_AGENT_REQUIRED')

    openTurn(root, { kind: 'user' })
    const driverless = await executeToolFixture(ctx, {
      signal: testToolSignal,
      callId: ToolCallId('call-driverless'),
      name: 'get_goal',
      arguments: {},
      agent: root.agent,
    })
    expect(driverless.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
    closeTurn(root, 1)

    openTurn(root, { kind: 'test' })
    const nonHuman = await execute(ctx, 'create_goal', { objective: 'forged' }, root.agent)
    expect(nonHuman.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    closeTurn(root, 2)

    const child = stubAgent('goal-tool-child', ctx.sessions.create(SessionId('goal-tool-child'), { meta: { origin: 'subagent' } }), ctx)
    ctx.agents.enter(child.agent)
    await ctx.agents.announce(child.agent, 'startup')
    openTurn(child, { kind: 'user' })
    const childResult = await execute(ctx, 'create_goal', { objective: 'child goal' }, child.agent)
    expect(childResult.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
  })

  it('rejects stale agent objects and agents outside running status through the executor', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    // A distinct agent object over root's exact session: same id, not the live
    // registered instance, so the executor must reject it.
    const stale = stubAgent('goal-tool-stale', root.agent.session, ctx).agent
    const staleResult = await execute(ctx, 'get_goal', {}, stale, stale)
    expect(staleResult.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')

    root.setStatus('idle')
    const idleResult = await execute(ctx, 'get_goal', {}, root.agent)
    expect(idleResult.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })

  it('treats a fork resumed as a runtime root as direct-human authority', async () => {
    const { ctx, root } = await harness()
    const originalTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'resume the fork' })
    closeTurn(root, originalTurn)
    const forkId = SessionId('goal-tool-resumed-fork')
    const forkSession = Session.create(forkId, root.session.snapshotEvents(), {
      version: SESSION_FORMAT_VERSION,
      id: forkId,
      createdAt: Date.now(),
      parentSession: root.session.id,
      isSeeded: true,
    }, SessionLogOffset(root.session.seq))
    const fork = stubAgent(forkId, forkSession)
    await ctx.agents.register(fork.agent)
    expect(ctx.goals.get(fork.agent)).toMatchObject({ id: created.id, activation: 'disarmed' })

    openTurn(fork, { kind: 'user' }, '继续这个目标')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, fork.agent)
    expect(resultGoal(resumed)).toMatchObject({ id: created.id, revision: 2, phase: 'active' })
  })

  it('rejects calls before a turn and after its end boundary', async () => {
    const { ctx, root } = await harness()
    const before = await execute(ctx, 'get_goal', {}, root.agent)
    expect(before.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')

    const turn = openTurn(root, { kind: 'user' })
    closeTurn(root, turn)
    const after = await execute(ctx, 'get_goal', {}, root.agent)
    expect(after.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })

  it('rejects terminal reporting without human input or a current goal round', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'test' })
    const result = await execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'complete',
    }, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    const malformed = await execute(ctx, 'update_goal', {
      goal_id: 'goal-missing', revision: 1, action: 'pause', objective: 'probe',
    }, root.agent)
    expect(malformed.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
  })

  it('does not carry human authority into a later non-human turn', async () => {
    const { ctx, root } = await harness()
    const turn = openTurn(root, { kind: 'user' })
    await execute(ctx, 'get_goal', {}, root.agent)
    closeTurn(root, turn)
    openTurn(root, { kind: 'test' })
    const result = await execute(ctx, 'create_goal', { objective: 'unauthorized' }, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    expect(ctx.goals.get(root.agent)).toBeUndefined()
  })

  it('reconstructs current-turn authority when the tools mount after input was committed', async () => {
    const { ctx, root, fiber } = await harness()
    await fiber.dispose()
    openTurn(root, { kind: 'user' })
    await ctx.plugin(toolGoal, {})
    const result = await execute(ctx, 'create_goal', { objective: 'accepted before tool load' }, root.agent)
    expect(resultGoal(result)).toMatchObject({ objective: 'accepted before tool load' })
  })

  it('accepts direct human steering in a goal-sourced root turn', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'steer me' })
    closeTurn(root, humanTurn)
    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: created.revision, round: 1,
    })
    root.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'pause now' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', revision: 2 })
  })

  it('rejects an initiator different from exec.agent', async () => {
    const { ctx, root } = await harness()
    const other = stubAgent('goal-tool-other')
    await ctx.agents.register(other.agent)
    openTurn(other, { kind: 'user' })
    const result = await execute(ctx, 'get_goal', {}, other.agent, root.agent)
    expect(result.error?.info?.code).toBe('GOAL_TOOL_DRIVER_REQUIRED')
  })
})

describe('goal tool state transitions', () => {
  it.each(['eligible', 'paused', 'human-blocked', 'late-edit', 'other-goal', 'interrupted-read', 'disconnected'] as const)(
    'offers one read-only handoff after an unchanged model-blocked goal resumes: %s', async (mode) => {
      const { ctx, root } = await harness()
      const firstTurn = openTurn(root, { kind: 'user' })
      const created = ctx.goals.create(root.agent, { objective: 'Continue the original production.' })
      closeTurn(root, firstTurn)
      const edited = ctx.goals.edit(root.agent, created, { objective: 'Finish the original production.' })
      const previousTurn = openTurn(root, mode === 'human-blocked' ? { kind: 'user' }
        : { kind: 'goal', goalId: edited.id, revision: edited.revision, round: 1 })
      let stopped = mode === 'paused' ? ctx.goals.pause(root.agent, edited)
        : ctx.goals.block(root.agent, edited, { code: 'model-reported', message: 'One storyboard needs review.' })
      closeTurn(root, previousTurn)
      if (mode === 'late-edit') stopped = ctx.goals.edit(root.agent, stopped, { objective: 'Change the target.' })
      if (mode === 'other-goal') {
        ctx.goals.clear(root.agent, stopped)
        const other = ctx.goals.create(root.agent, { objective: 'A different production.' })
        stopped = ctx.goals.block(root.agent, other, { code: 'model-reported', message: 'Unrelated wait.' })
      }

      const resumed = ctx.goals.resume(root.agent, stopped)
      const progress = 'Read the original orders without submitting.'
      const attempts: string[] = []
      const controller = new AbortController()
      ctx.provide('goalReadProgressNote', async () => undefined)
      ctx.provide('goalLocalReadHandoff', async (_agent, _owner, events, _signal, recovery) => {
        expect(recovery).toBe('goal-resume')
        expect(events.some(event => event.type === 'goal/change' && event.data.operation === 'block')).toBe(true)
        attempts.push(progress)
        if (mode === 'interrupted-read') ctx.goals.pause(root.agent, resumed)
        if (mode === 'disconnected') controller.abort()
        return { text: progress, actionable: true }
      })
      openTurn(root, { kind: 'goal', goalId: resumed.id, revision: resumed.revision, round: resumed.roundsStarted + 1 })
      const response = await execute(ctx, 'get_goal', {}, root.agent, root.agent, controller.signal)
      if (mode === 'eligible') expect(resultJson(response)).toHaveProperty('next_work', progress)
      else if (mode === 'disconnected') {
        expect(response.isError).toBe(true)
        expect(response.value).toBeUndefined()
      } else expect(resultJson(response)).not.toHaveProperty('next_work')
      expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).not.toHaveProperty('next_work')
      expect(attempts).toHaveLength(['eligible', 'interrupted-read', 'disconnected'].includes(mode) ? 1 : 0)
    })

  it.each(['actionable', 'advisory', 'read-failed', 'stopped', 'no-owner'] as const)(
    'settles a proposed goal block after checking local work once: %s', async (mode) => {
      const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 1 })
      const ownerTurn = mode === 'no-owner' ? undefined : openTurn(root, { kind: 'user' }, 'Review the existing boards.')
      const created = ctx.goals.create(root.agent, { objective: 'Review the existing boards.' })
      if (ownerTurn !== undefined) closeTurn(root, ownerTurn)
      let goal = created
      if (mode === 'advisory') goal = ctx.goals.edit(root.agent, created, { objective: 'Check the original order first.' })
      if (mode === 'actionable') goal = ctx.goals.resume(root.agent, ctx.goals.pause(root.agent, created))
      openTurn(root, { kind: 'goal', goalId: goal.id, revision: goal.revision, round: 1 })
      const originalOrder = 'Read accepted storyboard 24 and leave its original order untouched.'
      const reads: string[] = []
      ctx.provide('goalLocalReadHandoff', async (agent, owner, _events, _signal, recovery) => {
        expect(agent).toBe(root.agent)
        expect(recovery).toBeUndefined()
        reads.push(owner)
        if (mode === 'stopped') ctx.goals.pause(root.agent, goal)
        if (mode === 'read-failed') throw new Error('Local inventory could not be read')
        return { text: originalOrder, actionable: mode === 'actionable' || mode === 'stopped' }
      })
      const block = () => execute(ctx, 'update_goal', {
        goal_id: goal.id, revision: goal.revision, action: 'blocked', blocked_reason: 'One board still needs a voice.',
      }, root.agent)

      const first = await block()
      expect(resultGoal(first)).toMatchObject({
        id: goal.id,
        phase: mode === 'actionable' ? 'active' : mode === 'stopped' ? 'paused' : 'blocked',
      })
      const notice = JSON.stringify(first.additionalContexts ?? [])
      if (mode === 'actionable') {
        expect(notice).toContain('read_only_handoff')
        expect(notice).toContain(originalOrder)
        const second = await block()
        expect(resultGoal(second)).toMatchObject({ phase: 'blocked' })
        expect(JSON.stringify(second.additionalContexts)).not.toContain(originalOrder)
      } else if (mode === 'advisory') {
        expect(notice).toContain('read_only_note')
        expect(notice).toContain(originalOrder)
        expect(notice).not.toContain('read_only_handoff')
      } else {
        expect(notice).not.toContain(originalOrder)
      }
      expect(reads).toHaveLength(mode === 'no-owner' ? 0 : 1)
    })

  it.each(['driver-block', 'interrupted-history', 'new-owner-before-block', 'unreadable'] as const)(
    'uses only eligible original evidence when reading a resumed goal: %s', async (mode) => {
      const { ctx, root } = await harness()
      const first = openTurn(root, { kind: 'user' })
      const goal = ctx.goals.create(root.agent, { objective: 'Review the original order.' })
      closeTurn(root, first)
      if (mode === 'new-owner-before-block') {
        const ownerTurn = openTurn(root, { kind: 'user' }, 'Read the same original order.')
        closeTurn(root, ownerTurn)
      }
      const prior = openTurn(root, { kind: 'goal', goalId: goal.id, revision: goal.revision, round: 1 })
      const stopped = ctx.goals.block(root.agent, goal, {
        code: mode === 'driver-block' ? 'dependency-failed' : 'model-reported',
        message: 'One item is still waiting.',
      })
      if (mode === 'interrupted-history') {
        root.session.append('turn/end', { turn: prior, reason: { kind: 'interrupted' } })
      } else closeTurn(root, prior)
      const resumed = ctx.goals.resume(root.agent, stopped)
      const progress = 'Read the accepted original order.'
      const reads: string[] = []
      ctx.provide('goalReadProgressNote', async () => {
        if (mode === 'unreadable') throw new Error('Current evidence is unavailable')
        return undefined
      })
      ctx.provide('goalLocalReadHandoff', async (_agent, owner, _events, _signal, recovery) => {
        expect(recovery).toBe('goal-resume')
        reads.push(owner)
        if (mode === 'unreadable') throw new Error('Original evidence is unavailable')
        return { text: progress, actionable: true }
      })
      openTurn(root, { kind: 'goal', goalId: resumed.id, revision: resumed.revision, round: resumed.roundsStarted + 1 })

      const read = async () => resultJson(await execute(ctx, 'get_goal', {}, root.agent))
      const response = await read()
      if (mode === 'new-owner-before-block') expect(response).toHaveProperty('next_work', progress)
      else expect(response).not.toHaveProperty('next_work')
      expect(await read()).not.toHaveProperty('next_work')
      expect(reads).toHaveLength(mode === 'new-owner-before-block' || mode === 'unreadable' ? 1 : 0)
    })

  it.each(['preserved', 'unproved', 'source-error', 'peer', 'paused', 'interrupted', 'other-goal', 'same-time'] as const)(
    'MED-247 reads the original blocked turn after a verified supplementary message: %s', async (mode) => {
      const { ctx, root } = await harness()
      const initial = openTurn(root, { kind: 'user' }, 'Make the original selection.')
      const original = root.session.snapshotEvents().find(event => event.type === 'user/message')
      if (original?.type !== 'user/message') throw new Error('Missing owner source')
      const created = ctx.goals.create(root.agent, { objective: 'Finish the original project.' })
      closeTurn(root, initial)
      const previous = openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
      const stopped = mode === 'paused' ? ctx.goals.pause(root.agent, created)
        : ctx.goals.block(root.agent, created, { code: 'model-reported', message: 'A local card needs evidence.' })
      if (mode === 'interrupted') root.session.append('turn/end', { turn: previous, reason: { kind: 'interrupted' } })
      else closeTurn(root, previous)
      const supplementary = openTurn(root, mode === 'peer' ? { kind: 'user', principal: { kind: 'fixture-peer' } }
        : { kind: 'user' }, 'Supplement the original workflow.')
      closeTurn(root, supplementary)
      let active
      if (mode === 'other-goal') {
        ctx.goals.clear(root.agent, stopped)
        active = ctx.goals.create(root.agent, { objective: 'An unrelated goal.' })
      } else active = ctx.goals.resume(root.agent, stopped)
      const text = 'Read the verified original orders; do not submit.'
      const read = vi.fn(async () => undefined)
      const recover = vi.fn(async (_agent: Agent, owner: string, events: readonly import('@deepseek-ai/dsh-session').SessionEvent[]) => {
        expect(owner).toBe(original.data.id)
        expect(events.some(event => event.type === 'goal/change' && event.data.operation === 'block')).toBe(true)
        return { actionable: true, text }
      })
      ctx.provide('goalReadProgressNote', read)
      ctx.provide('goalLocalReadHandoff', recover)
      ctx.provide('goalReadObservationSource', () => {
        if (mode === 'source-error') throw new Error('Unavailable owner history')
        return mode === 'unproved' ? undefined : original.data.id
      })
      openTurn(root, { kind: 'goal', goalId: active.id, revision: active.revision, round: active.roundsStarted + 1 })
      const before = ctx.goals.get(root.agent)
      const events = root.session.snapshotEvents()
      const fixedTime = mode === 'same-time' ? vi.spyOn(root.session, 'snapshotEvents')
        .mockReturnValue(events.map(event => ({ ...event, time: 1 }))) : undefined
      try {
        const result = resultJson(await execute(ctx, 'get_goal', {}, root.agent))
        const allowed = mode === 'preserved' || mode === 'same-time'
        if (allowed) expect(result).toHaveProperty('next_work', text)
        else expect(result).not.toHaveProperty('next_work')
        expect(recover).toHaveBeenCalledTimes(allowed ? 1 : 0)
        expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).not.toHaveProperty('next_work')
        expect(ctx.goals.get(root.agent)).toEqual(before)
      } finally {
        fixedTime?.mockRestore()
      }
      expect(root.session.snapshotEvents()).toEqual(events)
    })

  it('reads an automatic goal without suggesting work when there is no direct owner input', async () => {
    const { ctx, root } = await harness()
    const goal = ctx.goals.create(root.agent, { objective: 'Review the original order.' })
    openTurn(root, { kind: 'goal', goalId: goal.id, revision: goal.revision, round: 1 })
    const reads: unknown[] = []
    ctx.provide('goalReadProgressNote', async (...input) => { reads.push(input); return undefined })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toMatchObject({
      activation: 'armed',
      goal: { id: goal.id, phase: 'active' },
    })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).not.toHaveProperty('next_work')
    expect(reads).toHaveLength(0)
  })

  it.each(['matching history', 'paused predecessor', 'unrelated predecessor'] as const)(
    'returns work only with a compatible prior goal in its history read: %s', async (history) => {
      const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 1 })
      const ownerTurn = openTurn(root, { kind: 'user' }, 'Read the earlier work for this project.')
      const initial = ctx.goals.create(root.agent, { objective: 'Check earlier work.' })
      const paused = ctx.goals.pause(root.agent, initial)
      const resumed = ctx.goals.resume(root.agent, paused)
      const edited = ctx.goals.edit(root.agent, resumed, { objective: 'Check the same original work.' })
      closeTurn(root, ownerTurn)

      const blockedTurn = openTurn(root, { kind: 'goal', goalId: edited.id, revision: edited.revision, round: 1 })
      const block = await execute(ctx, 'update_goal', {
        goal_id: edited.id, revision: edited.revision, action: 'blocked', blocked_reason: 'Waiting on an original item.',
      }, root.agent)
      expect(resultGoal(block)).toMatchObject({ phase: 'blocked' })
      closeTurn(root, blockedTurn)
      const stopped = ctx.goals.get(root.agent)
      if (!stopped) throw new Error('Expected the original blocked goal')
      const current = ctx.goals.resume(root.agent, stopped)
      openTurn(root, { kind: 'goal', goalId: current.id, revision: current.revision, round: current.roundsStarted + 1 })

      const other = stubAgent('goal-history-other', undefined, ctx)
      await ctx.agents.register(other.agent)
      ctx.goals.create(other.agent, { objective: 'Check a different project.' })
      const liveGoal = ctx.goals.get(root.agent)
      const events = root.session.snapshotEvents()
      const predecessor = events.find(event => event.type === 'goal/change' && event.data.operation === 'edit')
      const oldPause = events.find(event => event.type === 'goal/change' && event.data.operation === 'pause')
      const otherGoal = other.session.snapshotEvents().find(event => event.type === 'goal/change')
      if (!predecessor || !oldPause || !otherGoal) throw new Error('Expected the fixture goal transitions')
      const previous = history === 'paused predecessor' ? oldPause : history === 'unrelated predecessor' ? otherGoal : predecessor
      const supplied = Object.freeze(events.map(event =>
        event === predecessor ? Object.freeze({ ...previous, seq: predecessor.seq }) : event))

      const text = 'Read the already recorded work.'
      const readWork = vi.fn(async () => ({ actionable: true, text }))
      ctx.provide('goalReadProgressNote', async () => undefined)
      ctx.provide('goalLocalReadHandoff', readWork)
      const snapshot = vi.spyOn(root.session, 'snapshotEvents').mockReturnValue(supplied)
      try {
        const response = resultJson(await execute(ctx, 'get_goal', {}, root.agent))
        expect(response).toMatchObject({ goal: { id: current.id, revision: current.revision, phase: 'active' } })
        if (history === 'matching history') expect(response).toHaveProperty('next_work', text)
        else expect(response).not.toHaveProperty('next_work')
        expect(readWork).toHaveBeenCalledTimes(history === 'matching history' ? 1 : 0)
      } finally {
        snapshot.mockRestore()
      }
      expect(root.session.snapshotEvents()).toEqual(events)
      expect(ctx.goals.get(root.agent)).toEqual(liveGoal)
    })

  it('waits for input or an accessible job and refuses another session job', async () => {
    const { ctx, root } = await harness()
    await ctx.plugin(LocalJobRegistry)
    ctx.effect(() => ctx.jobs.attachController('goal-wait-test'))
    openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'monitor' })
    const input = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: 1, action: 'wait',
    }, root.agent)
    expect(input.value).toMatchObject({ wait: { reason: 'input' } })
    let settle: ((outcome: JobOutcome) => void) | undefined
    const done = new Promise<JobOutcome>((resolve) => { settle = resolve })
    const job = ctx.jobs.start({ kind: 'bash', label: 'owned job', owner: root.agent.id, run: () => ({ done, cancel() { settle!({ status: 'killed' }) } }) })
    for (const extra of [{}, { wake_after_seconds: 60 }]) {
      const waiting = await execute(ctx, 'update_goal', {
        goal_id: created.id, revision: 1, action: 'wait', job_id: job, ...extra,
      }, root.agent)
      expect(waiting.value).toMatchObject({ wait: { reason: 'job', jobId: job } })
    }
    const foreign = stubAgent('foreign-job', undefined, ctx)
    await ctx.agents.register(foreign.agent)
    const foreignId = ctx.jobs.start({ kind: 'bash', label: 'foreign', owner: foreign.agent.id, run: () => ({ done, cancel() { settle!({ status: 'killed' }) } }) })
    const denied = await execute(ctx, 'update_goal', { goal_id: created.id, revision: 1, action: 'wait', job_id: foreignId }, root.agent)
    expect(denied.isError).toBe(true)
    expect(ctx.goals.get(root.agent)?.wait?.job?.id).toBe(job)
    await ctx.fiber.dispose()
  })

  it('lets an admitted goal round yield with a timer and reports the durable wait', async () => {
    const { ctx, root } = await harness()
    const created = ctx.goals.create(root.agent, { objective: 'monitor' })
    openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
    const result = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'wait',
      wait_reason: 'check again later', wake_after_seconds: 60,
    }, root.agent)
    expect(result.isError).toBe(false)
    expect(result.value).toMatchObject({ goal: { phase: 'active', roundsStarted: 1 }, wait: { reason: 'timer', message: 'check again later' } })
    expect(root.inbox.nextStep).toHaveLength(0)
    await ctx.fiber.dispose()
  })

  it('rejects wait arguments on lifecycle actions and invalid timers without changing the goal', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const goal = ctx.goals.create(root.agent, { objective: 'monitor' })
    for (const fields of [
      { action: 'complete', wake_after_seconds: 1 },
      { action: 'wait', wake_after_seconds: -1 },
      { action: 'wait', wake_after_seconds: 0.5 },
      { action: 'wait', objective: 'replace' },
      { action: 'wait', job_id: 'missing' },
    ]) {
      const result = await execute(ctx, 'update_goal', { goal_id: goal.id, revision: goal.revision, ...fields }, root.agent)
      expect(result.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
      expect(ctx.goals.get(root.agent)?.wait).toBeUndefined()
    }
    await ctx.fiber.dispose()
  })

  it('reads null, then edits and pauses by exact revision in one human turn', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    expect(resultJson(await execute(ctx, 'get_goal', {}, root.agent))).toEqual({ goal: null })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'old' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'edit',
      objective: 'new', max_goal_rounds: 8,
    }, root.agent))
    expect(goal).toMatchObject({ objective: 'new', revision: 2, maxGoalRounds: 8 })
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    expect(goal).toMatchObject({ phase: 'paused', revision: 3 })
    const rejected = await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)
    expect(rejected.error?.info?.code).toBe('GOAL_TOOL_RESUME_PAUSED')
    const resumed = ctx.goals.resume(root.agent, {
      id: GoalId(goal['id'] as string), revision: goal['revision'] as number,
    })
    expect(resumed).toMatchObject({ phase: 'active', revision: 4 })
  })

  it('rejects update_goal resume of a durable paused goal in a later human turn', async () => {
    const { ctx, root } = await harness()
    const firstTurn = openTurn(root, { kind: 'user' })
    let goal = resultGoal(await execute(ctx, 'create_goal', { objective: 'pause me' }, root.agent))
    goal = resultGoal(await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'pause',
    }, root.agent))
    closeTurn(root, firstTurn)

    openTurn(root, { kind: 'user' }, 'later unrelated request')
    const rejected = await execute(ctx, 'update_goal', {
      goal_id: goal['id'], revision: goal['revision'], action: 'resume',
    }, root.agent)
    expect(rejected.error?.info?.code).toBe('GOAL_TOOL_RESUME_PAUSED')
    expect(ctx.goals.get(root.agent)).toMatchObject({ phase: 'paused', activation: 'disarmed' })
  })

  it('injects one wrap-up instruction for an autonomous completion but leaves a human pause interactive', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'pause cleanly' })
    const paused = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'pause',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused' })
    expect(paused.concludesTurn).toBeUndefined()
    expect(paused.additionalContexts).toBeUndefined()
    const resumed = ctx.goals.resume(root.agent, { id: created.id, revision: 2 })
    closeTurn(root, humanTurn)

    openTurn(root, {
      kind: 'goal', goalId: created.id, revision: resumed['revision'], round: 1,
    })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: resumed['revision'], action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    const contexts = complete.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    expect(contexts[0]?.source).toEqual({
      kind: 'tool-goal',
      form: 'notice',
      summary: 'complete: pause cleanly',
    })
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_complete>')
    expect(block.text).toContain('"pause cleanly"')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('completes without a wrap-up instruction under direct human authority', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'finish now' })
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete' })
    expect(complete.concludesTurn).toBeUndefined()
    expect(complete.additionalContexts).toBeUndefined()
  })

  it('rearms a restored active goal only after a new direct human prompt', async () => {
    const { ctx, root } = await harness()
    let turn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'continue later' })
    closeTurn(root, turn)
    await agentEvents(ctx, root.agent).serial('agent/created', { source: 'resume' })
    expect(ctx.goals.get(root.agent)?.activation).toBe('disarmed')
    turn = openTurn(root, { kind: 'user' }, '继续')
    const resumed = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'resume',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', revision: 2 })
    expect(resultJson(resumed)['activation']).toBe('armed')
    closeTurn(root, turn)
  })

  it('returns structured domain and conditional-argument failures', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    const invalidCreate = await execute(ctx, 'create_goal', { objective: ' ' }, root.agent)
    expect(invalidCreate.error?.info?.code).toBe('GOAL_INVALID_OBJECTIVE')
    const created = ctx.goals.create(root.agent, { objective: 'valid' })
    const invalidEdit = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', objective: ' ',
      blocked_reason: 'ignored',
    }, root.agent)
    expect(invalidEdit.error?.info?.code).toBe('GOAL_INVALID_OBJECTIVE')
    const invalidCap = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', max_goal_rounds: -1,
      blocked_reason: 'ignored',
    }, root.agent)
    expect(invalidCap.error?.info?.code).toBe('GOAL_INVALID_MAX_ROUNDS')
    const stale = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision + 1, action: 'complete',
      objective: 'ignored', max_goal_rounds: 12, blocked_reason: 'ignored',
    }, root.agent)
    expect(stale.error?.info?.code).toBe('GOAL_STALE_REVISION')
    const wrongType = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete', max_goal_rounds: '12',
    }, root.agent)
    expect(wrongType.isError).toBe(true)
    expect(ctx.goals.get(root.agent)).toMatchObject({ objective: 'valid', revision: created.revision, phase: 'active' })
    const blockedWithoutReason = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked',
    }, root.agent)
    expect(blockedWithoutReason.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
    const blockedWithEmptyReason = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'blocked', blocked_reason: ' ',
    }, root.agent)
    expect(blockedWithEmptyReason.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
    const malformedRef = await execute(ctx, 'update_goal', {
      goal_id: '', revision: 0, action: 'edit', objective: 'x',
    }, root.agent)
    expect(malformedRef.error?.info?.code).toBe('GOAL_TOOL_INVALID_UPDATE')
  })

  it.each(['edit', 'pause', 'resume', 'complete', 'blocked'] as const)(
    'ignores populated fields unused by action %s without changing other goal values',
    async (action) => {
      const { ctx, root } = await harness()
      openTurn(root, { kind: 'user' })
      const goal = ctx.goals.create(root.agent, { objective: 'keep this objective', maxGoalRounds: 4 })
      if (action === 'resume') ctx.goals.disarm(root.agent)
      const changesBefore = root.session.snapshotEvents().filter(event => event.type === 'goal/change').length
      const result = await execute(ctx, 'update_goal', {
        goal_id: goal.id,
        revision: goal.revision,
        action,
        objective: 'replacement objective',
        max_goal_rounds: 12,
        blocked_reason: 'a concrete blocker',
      }, root.agent)
      const expected = {
        objective: action === 'edit' ? 'replacement objective' : 'keep this objective',
        maxGoalRounds: action === 'edit' ? 12 : 4,
        revision: goal.revision + 1,
        phase: action === 'pause' ? 'paused' : action === 'complete' || action === 'blocked' ? action : 'active',
      }
      expect(resultGoal(result)).toMatchObject(expected)
      expect(ctx.goals.get(root.agent)).toMatchObject(expected)
      expect(ctx.goals.get(root.agent)?.blockedReason).toEqual(action === 'blocked'
        ? { code: 'model-reported', message: 'a concrete blocker' }
        : undefined)
      expect(root.session.snapshotEvents().filter(event => event.type === 'goal/change')).toHaveLength(changesBefore + 1)
    },
  )

  it('accepts empty fillers in fields unused by the selected action', async () => {
    const { ctx, root } = await harness()
    openTurn(root, { kind: 'user' })
    let goal = ctx.goals.create(root.agent, { objective: 'valid' })

    const edited = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: 'edited',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(edited)).toMatchObject({ objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const capped = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'edit',
      objective: '',
      max_goal_rounds: 8,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(capped)).toMatchObject({ objective: 'edited', maxGoalRounds: 8 })
    goal = ctx.goals.get(root.agent)!

    const paused = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'pause',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(paused)).toMatchObject({ phase: 'paused', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!
    goal = ctx.goals.resume(root.agent, { id: goal.id, revision: goal.revision })
    goal = ctx.goals.disarm(root.agent)!

    const resumed = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'resume',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(resumed)).toMatchObject({ phase: 'active', objective: 'edited' })
    goal = ctx.goals.get(root.agent)!

    const blocked = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'blocked',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: 'actual blocker',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({ phase: 'blocked' })
    goal = ctx.goals.resume(root.agent, { id: goal.id, revision: goal.revision + 1 })

    const complete = await execute(ctx, 'update_goal', {
      goal_id: goal.id,
      revision: goal.revision,
      action: 'complete',
      objective: '',
      max_goal_rounds: 0,
      blocked_reason: '',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({ phase: 'complete', objective: 'edited' })
  })

  it('allows exact goal rounds to complete but not edit or pause', async () => {
    const { ctx, root } = await harness()
    const humanTurn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'round-owned' })
    closeTurn(root, humanTurn)
    openTurn(root, { kind: 'goal', goalId: created.id, revision: created.revision, round: 1 })
    const edit = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'edit', objective: 'forbidden',
    }, root.agent)
    expect(edit.error?.info?.code).toBe('GOAL_TOOL_AUTHORITY_REQUIRED')
    const complete = await execute(ctx, 'update_goal', {
      goal_id: created.id, revision: created.revision, action: 'complete',
      objective: 'ignored', max_goal_rounds: 12, blocked_reason: 'ignored',
    }, root.agent)
    expect(resultGoal(complete)).toMatchObject({
      phase: 'complete', revision: 2, roundsStarted: 1,
      objective: 'round-owned', maxGoalRounds: created.maxGoalRounds,
    })
  })

  it('enforces the configured model self-block lower bound across admitted rounds', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 3 })
    let turn = openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'blocked eventually' })
    closeTurn(root, turn)
    const ref: GoalRef = { id: GoalId(created.id), revision: created.revision }

    for (let round = 1; round <= 2; round += 1) {
      turn = openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round })
      const result = await execute(ctx, 'update_goal', {
        goal_id: ref.id,
        revision: ref.revision,
        action: 'blocked',
        blocked_reason: 'The required credential is still unavailable.',
      }, root.agent)
      expect(result.error?.info?.code).toBe('GOAL_TOOL_BLOCK_THRESHOLD')
      closeTurn(root, turn)
    }
    openTurn(root, { kind: 'goal', goalId: ref.id, revision: ref.revision, round: 3 })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: ref.id,
      revision: ref.revision,
      action: 'blocked',
      blocked_reason: 'The required credential is still unavailable.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: { code: 'model-reported', message: 'The required credential is still unavailable.' },
      roundsStarted: 3,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    const contexts = blocked.additionalContexts ?? []
    expect(contexts).toHaveLength(1)
    const block = contexts[0]?.content[0]
    if (block?.type !== 'text') throw new Error('expected one text wrap-up block')
    expect(block.text).toContain('<goal_blocked>')
    expect(block.text).toContain('The required credential is still unavailable.')
    expect(block.text).toContain("Do not call any more tools in this run; further work waits for the user's next instruction.")
  })

  it('lets direct human authority block before the model threshold', async () => {
    const { ctx, root } = await harness({ blockedAfterConsecutiveRounds: 9 })
    openTurn(root, { kind: 'user' })
    const created = ctx.goals.create(root.agent, { objective: 'human stop' })
    const blocked = await execute(ctx, 'update_goal', {
      goal_id: created.id,
      revision: created.revision,
      action: 'blocked',
      blocked_reason: 'The user asked to stop until a prerequisite is available.',
    }, root.agent)
    expect(resultGoal(blocked)).toMatchObject({
      phase: 'blocked',
      blockedReason: {
        code: 'model-reported',
        message: 'The user asked to stop until a prerequisite is available.',
      },
      roundsStarted: 0,
    })
    expect(blocked.concludesTurn).toBeUndefined()
    expect(blocked.additionalContexts).toBeUndefined()
  })
})
