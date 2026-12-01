/** End reasons and latch release for desktop input ownership. */
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { humanTurnSource, installComputerControl, type ComputerControlState } from '../src/computer-control.ts'
import type { PhysicalInputMonitor, PhysicalInputSnapshot } from '../src/computer-input-monitor.ts'

const CLICK = 'mcp__muse-computer__click'
const END_SESSION = 'mcp__muse-computer__end_session'

const agent = { id: 'agent-1' } as Agent

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(async ctx => ctx.fiber.dispose()))
})

/** One claimed message the desktop host only reads `source` from. */
function claimed(agent: Agent, source: unknown): { agent: Agent; message: UserMessage; turn: number } {
  return { agent, message: { source } as UserMessage, turn: 1 }
}

interface Harness {
  ctx: Context
  state: PhysicalInputSnapshot
  poll: () => void
  states: ComputerControlState[]
  dispose: () => void
}

/** Install the control against a monitor and a publisher this test drives. */
function harness(publish: (state: ComputerControlState) => Promise<void> = async () => {}): Harness {
  const ctx = new Context()
  contexts.push(ctx)
  const state: PhysicalInputSnapshot = { available: true, epoch: 0, escapeEpoch: 0, idleMs: 10_000 }
  const listeners = new Set<() => void>()
  const monitor: PhysicalInputMonitor = {
    sample: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    close: () => Promise.resolve(),
  }
  const states: ComputerControlState[] = []
  const dispose = installComputerControl(ctx, monitor, async (next) => {
    states.push(next)
    await publish(next)
  })
  return {
    ctx, state, states, dispose,
    poll: () => { for (const listener of listeners) listener() },
  }
}

/** One model call into the computer-use tool namespace. */
function execution(name = CLICK): ToolExecution {
  const signal = new AbortController().signal
  return { callId: 'call-1', rootCallId: 'call-1', name, arguments: {}, agent, signal, token: Symbol('token') } as ToolExecution
}

type Decision = { kind: string; reason?: string }

const preExecute = (ctx: Context, exec: ToolExecution): Promise<Decision> =>
  ctx.waterfall('tools/pre-execute', exec, () => Promise.resolve({ kind: 'allow' as const }))

const runSessionEnd = async (ctx: Context): Promise<void> => {
  await ctx.waterfall('tools/execute', execution(END_SESSION),
    () => Promise.resolve({ isError: false as const, value: null, content: [] }))
}

describe('computer control end reasons', () => {
  it('names Escape, end_session, and an unavailable indicator separately and keeps the first reason', async () => {
    const escaped = harness()
    expect(await preExecute(escaped.ctx, execution())).toEqual({ kind: 'allow' })
    expect(escaped.states).toEqual(['active'])

    escaped.state.escapeEpoch = 1
    escaped.poll()
    const afterEscape = await preExecute(escaped.ctx, execution())
    expect(afterEscape).toMatchObject({ kind: 'deny' })
    expect(afterEscape.reason).toContain('COMPUTER_USE_ESCAPED')
    expect(escaped.states).toEqual(['active', 'idle'])

    // A later end_session keeps the reason that first took the desktop back.
    await runSessionEnd(escaped.ctx)
    expect((await preExecute(escaped.ctx, execution())).reason).toContain('COMPUTER_USE_ESCAPED')

    const ended = harness()
    expect(await preExecute(ended.ctx, execution())).toEqual({ kind: 'allow' })
    await runSessionEnd(ended.ctx)
    const afterEnd = await preExecute(ended.ctx, execution())
    expect(afterEnd.reason).toContain('COMPUTER_USE_ENDED')
    expect(afterEnd.reason).not.toContain('COMPUTER_USE_ESCAPED')

    const unavailable = harness(async (state) => {
      if (state === 'active') throw new Error('no indicator')
    })
    const afterFailure = await preExecute(unavailable.ctx, execution())
    expect(afterFailure).toMatchObject({ kind: 'deny' })
    expect(afterFailure.reason).toContain('COMPUTER_USE_OBSERVER_UNAVAILABLE')
    expect(unavailable.states).toEqual(['active', 'paused'])
  })

  it('releases the latch for a turn a person started after an Escape', async () => {
    const { ctx, state, poll, states } = harness()
    expect(await preExecute(ctx, execution())).toEqual({ kind: 'allow' })
    state.escapeEpoch = 1
    poll()
    expect((await preExecute(ctx, execution())).reason).toContain('COMPUTER_USE_ESCAPED')

    const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'continue' }] })
    ctx.emit('agent/inbox/claimed', { agent, message, turn: 2 })
    expect(await preExecute(ctx, execution())).toEqual({ kind: 'allow' })
    expect(states.at(-1)).toBe('active')

    state.escapeEpoch = 2
    poll()
    expect((await preExecute(ctx, execution())).reason).toContain('COMPUTER_USE_ESCAPED')
    // A Bot conversation delivers the person's message as the application's own relay.
    ctx.emit('agent/inbox/claimed', claimed(agent, { kind: 'bot', form: 'relay', role: 'kickoff', senderName: 'You' }))
    expect(await preExecute(ctx, execution())).toEqual({ kind: 'allow' })
  })

  it('keeps the latch for input nobody asked for at that moment', async () => {
    const { ctx, state, poll } = harness()
    expect(await preExecute(ctx, execution())).toEqual({ kind: 'allow' })
    state.escapeEpoch = 1
    poll()

    for (const source of [
      { kind: 'bot', form: 'relay', role: 'post', senderName: 'Muse Bot', senderSessionId: 'bot-1' },
      { kind: 'muse-manuscript', form: 'notice', summary: '已保存正文' },
      { kind: 'schedule' },
      { kind: 'goal', goalId: 'goal-1', revision: 1, round: 2 },
      { kind: 'subagent-settled', form: 'notice', summary: 'child finished', stopReason: 'completed', senderSessionId: 'child-1' },
    ]) {
      ctx.emit('agent/inbox/claimed', claimed(agent, source))
      expect((await preExecute(ctx, execution())).reason).toContain('COMPUTER_USE_ESCAPED')
    }
  })
})

describe('humanTurnSource', () => {
  it('recognizes the person on every client and nothing generated', () => {
    expect(humanTurnSource({ kind: 'user' })).toBe(true)
    expect(humanTurnSource({ kind: 'retry' })).toBe(true)
    expect(humanTurnSource({ kind: 'bot', senderName: 'You' })).toBe(true)
    expect(humanTurnSource({ kind: 'bot', senderName: 'Muse Bot' })).toBe(false)
    expect(humanTurnSource({ kind: 'bot' })).toBe(false)
    expect(humanTurnSource({ kind: 'schedule' })).toBe(false)
    expect(humanTurnSource({ kind: 'goal' })).toBe(false)
  })
})
