/** Read-only replay of retired connector card records without saving credentials or starting a turn. */
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { connectorTokenMaskProjection } from '@deepseek-ai/dsh-muse-connector-token-mask'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { connectorCardProjection } from '../src/connector-card.ts'
import { mountMuseConnectorTokenTool } from '../src/connector-token-tool.ts'

const TOKEN = 'test-token-0000-1234'

it('reads a saved historical card without adding notices to the next turn or writing credentials', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.sessions.registerMessageProjection(connectorTokenMaskProjection)
  const client = { saveToken: vi.fn(async (): Promise<never> => { throw new Error('unexpected write') }) }
  await ctx.plugin({ inject: ['tools', 'sessionProjections'], apply: async (scope: Context) => {
    await mountMuseConnectorTokenTool(scope, { client })
  } }).await()
  const adapter = new MockAdapter([textResponse('好的')])
  ctx.llm.registerAdapter(['mock'], adapter)
  const agent = await harness.create(SessionId('legacy-card'), { provider: 'mock', model: 'mock' })
  agent.session.append('muse-account/connector-card', { callId: ToolCallId('old'), connector: 'nexus', status: 'ready', tail: '1234' })
  const view = ctx.sessionProjections.snapshot(agent.session, ['museConnectorCards']).values['museConnectorCards']
  expect(view).toEqual({ cards: { old: { connector: 'nexus', status: 'ready', tail: '1234' } } })
  agent.followup(createUserMessage({ content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(adapter.requests).toHaveLength(1)
  expect(JSON.stringify(adapter.requests[0]?.messages)).not.toMatch(/填写卡|1234/u)
  expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message')).toHaveLength(1)
  expect(client.saveToken).not.toHaveBeenCalled()
})

describe('connector card projection', () => {
  const card = (seq: number, data: unknown): SessionEvent => ({ type: 'muse-account/connector-card', seq: SessionSeq(seq), time: 0, data } as never)
  const apply = connectorCardProjection.apply
  const empty = connectorCardProjection.init(undefined as never, 0 as never)

  it('reads an open card only from a successful historical result, and skips a malformed record', () => {
    const result = (meta: unknown, isError = false): SessionEvent => ({ type: 'tool/result', seq: SessionSeq(1), time: 0, surfaceOp: 'append',
      data: { turn: 1, step: 1, message: { role: 'tool', toolCallId: 'c1', content: [], isError }, meta } } as never)
    expect(apply(empty, result(undefined))).toBe(empty)
    expect(apply(empty, result({ kind: 'muse_connector_card', connector: 'github' }))).toBe(empty)
    expect(apply(empty, result({ kind: 'muse_rank_card', connector: 'nexus' }))).toBe(empty)
    expect(apply(empty, result({ kind: 'muse_connector_card', connector: 'nexus' }, true))).toBe(empty)
    const open = apply(empty, result({ kind: 'muse_connector_card', connector: 'nexus' }))
    expect(open.view.cards).toEqual({ c1: { connector: 'nexus', status: 'open' } })
    expect(apply(open, result({ kind: 'muse_connector_card', connector: 'drama-shell' }))).toBe(open)
    expect(apply(open, card(2, { callId: 'c1', connector: 'nexus', status: 'open' }))).toBe(open)
    expect(apply(open, card(2, { callId: 'c1', connector: 'nexus', status: 'ready', token: TOKEN }))).toBe(open)
    const saved = apply(open, card(2, { callId: 'c1', connector: 'nexus', status: 'ready', tail: '1234' }))
    expect(saved).toEqual({ view: { cards: { c1: { connector: 'nexus', status: 'ready', tail: '1234' } } }, pending: { c1: 2 } })
  })

  it('clears pending cards up to the notice that reported them', () => {
    const notice = (through: number): SessionEvent => ({ type: 'user/message', seq: SessionSeq(9), time: 0, surfaceOp: 'append',
      data: createUserMessage({ content: [], source: { kind: 'muse-connector-card', through: SessionSeq(through), form: 'notice', summary: 's' } }) } as never)
    const other: SessionEvent = { type: 'user/message', seq: SessionSeq(9), time: 0, surfaceOp: 'append', data: createUserMessage({ content: [], source: { kind: 'user' } }) } as never
    const two = apply(apply(empty, card(2, { callId: 'a', connector: 'nexus', status: 'ready' })), card(5, { callId: 'b', connector: 'drama-shell', status: 'failed', reason: '连不上' }))
    expect(apply(two, other)).toBe(two)
    expect(apply(two, notice(1))).toBe(two)
    expect(apply(two, notice(2)).pending).toEqual({ b: 5 })
    expect(apply(two, notice(5)).pending).toEqual({})
  })
})
