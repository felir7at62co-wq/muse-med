/** Connector token fill-in cards through a real Agent turn: the card call, a save from the card, and the next request's notice. */
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { connectorTokenMaskProjection } from '@deepseek-ai/dsh-muse-connector-token-mask'
import { SessionId, SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse, toolCallResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { connectorCardOf, connectorCardProjection, connectorCardSentence, connectorTokenHowTo, type MuseConnectorCards } from '../src/connector-card.ts'
import { mountMuseConnectorTokenTool } from '../src/connector-token-tool.ts'
import { MuseConnectorError, type MuseConnectorSaved } from '../src/connectors.ts'
import type { MuseConnectorCardView, MuseJubianConsoleSave } from '../src/types.ts'

// Fake values only: none of them is a real token.
const TOKEN = 'test-token-0000-1234'
const modelSelection = { provider: 'mock', model: 'mock' }
const CARD = ToolCallId('call-card')

async function fixture({ who = 'owner', jubian = false, replies = [] as ConstructorParameters<typeof MockAdapter>[0] } = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.sessions.registerMessageProjection(connectorTokenMaskProjection)
  const client = { saveToken: vi.fn(async (connector: string): Promise<MuseConnectorSaved> => ({ id: connector, state: 'ready' })) }
  const credentials = { set: vi.fn(async (_ref: string, _value: string) => {}) }
  const latest = vi.fn(async (): Promise<MuseJubianConsoleSave> => ({ state: 'saved', connector: 'ready' }))
  let cards: MuseConnectorCards | undefined
  await ctx.plugin({ inject: ['tools', 'sessionProjections'], apply: async (scope: Context) => {
    // Stand-ins for DS Bot's record of who asked and for this computer's credential store.
    scope.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => who } as never)
    scope.provide('credentials', credentials as never)
    cards = await mountMuseConnectorTokenTool(scope, { client, ...jubian ? { jubian: { tokenRef: 'JUBIANAI_ADMIN_TOKEN', copy: { latest } } } : {} })
  } }).await()
  if (cards === undefined) throw new Error('the cards did not mount')
  const adapter = new MockAdapter(replies)
  ctx.llm.registerAdapter(['mock'], adapter)
  return { ctx, harness, adapter, client, credentials, latest, cards }
}

type Fixture = Awaited<ReturnType<typeof fixture>>

/** One turn in which the model shows a card for `connector`. */
async function showCard(f: Fixture, connector = 'nexus'): Promise<Agent> {
  const agent = await f.harness.create(SessionId('card-chat'), modelSelection)
  agent.followup(createUserMessage({ content: [{ type: 'text', text: '帮我连上消耗' }], source: { kind: 'user' } }))
  await agent.whenIdle()
  expect(f.adapter.requests).toHaveLength(2)
  const result = agent.session.snapshotEvents().find(event => event.type === 'tool/result' && event.data.message.toolCallId === CARD)
  expect(result?.type === 'tool/result' && connectorCardOf(result.data.meta)).toBe(connector)
  return agent
}

const cardTurn = (connector = 'nexus') => [toolCallResponse(CARD, 'muse_connector_token', { action: 'card', connector }), textResponse('请在卡片里填。')]

/** The cards as the client reads them. */
const view = (f: Fixture, agent: Agent) =>
  f.ctx.sessionProjections.snapshot(agent.session, ['museConnectorCards']).values['museConnectorCards'] as MuseConnectorCardView | undefined

describe('connector fill-in cards', () => {
  it('shows a card, saves the token typed into it without the token entering the Session, and tells the next request once', async () => {
    const f = await fixture({ replies: [...cardTurn(), textResponse('好的，消耗已经连上了。'), textResponse('还有什么？')] })
    const agent = await showCard(f)
    const shown = f.adapter.requests[1]!.messages.at(-1)
    expect(JSON.stringify(shown)).toContain('已经在对话里给用户出了一张消耗填写卡')
    expect(JSON.stringify(shown)).not.toContain(CONNECTOR_CARD_META)
    expect(view(f, agent)).toEqual({ cards: { [CARD]: { connector: 'nexus', status: 'open' } } })

    expect(await f.cards.save(agent, CARD, ` Bearer ${TOKEN};`, 7)).toEqual({ status: 'saved', card: { connector: 'nexus', status: 'ready', tail: '1234' } })
    expect(f.client.saveToken).toHaveBeenCalledExactlyOnceWith('nexus', TOKEN, undefined)
    expect(view(f, agent)).toEqual({ cards: { [CARD]: { connector: 'nexus', status: 'ready', tail: '1234' } } })
    // A second save of the same card stores nothing and answers its saved state.
    expect(await f.cards.save(agent, CARD, 'another-token-5678', undefined)).toMatchObject({ status: 'saved', card: { tail: '1234' } })
    expect(f.client.saveToken).toHaveBeenCalledOnce()

    // Nothing was running, so the save started the next turn itself: the person types nothing to go on.
    await agent.whenIdle()
    expect(f.adapter.requests).toHaveLength(3)
    // The notice itself started that turn, so the step adds no second one.
    expect(JSON.stringify(f.adapter.requests[2]!.messages)).toContain('之前要是有一步因为 token 没填或失效没做成，现在接着做')
    expect(agent.session.snapshotEvents().filter(event => event.type === 'user/message' && event.data.source.kind === 'muse-connector-card'))
      .toHaveLength(1)
    agent.followup(createUserMessage({ content: [{ type: 'text', text: '谢谢' }], source: { kind: 'user' } }))
    await agent.whenIdle()
    const notices = f.adapter.requests.map(request => request.messages.filter(message => message.role === 'user'
      && message.content.some(block => block.type === 'text' && block.text.startsWith('用户在填写卡里存了连接器 token'))).length)
    expect(notices).toEqual([0, 0, 1, 1])
    const notice = agent.session.snapshotEvents().find((event): event is SessionEvent<'user/message'> => event.type === 'user/message'
      && event.data.source.kind === 'muse-connector-card')
    expect(notice?.data.source).toMatchObject({ form: 'notice', summary: '用户在填写卡里存了连接器 token' })
    expect(notice?.data.content).toEqual([{ type: 'text', text: '用户在填写卡里存了连接器 token。token 没有经过你：不要向用户要，也不要复述。\n消耗：已连接，尾号 1234。\n'
      + '之前要是有一步因为 token 没填或失效没做成，现在接着做，不用再问用户；上面说 token 还是不能用，就照实告诉用户。没有要接着做的事，就简单说一句存好了。' }])
    expect(JSON.stringify(agent.session.snapshotEvents())).not.toContain(TOKEN)
    expect(JSON.stringify(f.adapter.requests)).not.toContain(TOKEN)
  })

  it('refuses a card it cannot save and keeps the card open', async () => {
    const f = await fixture({ replies: cardTurn('jubian-billing') })
    const agent = await showCard(f, 'jubian-billing')
    expect(await f.cards.save(agent, ToolCallId('call-other'), TOKEN, 7)).toEqual({ status: 'not-saved', code: 'unknown-card' })
    expect(await f.cards.save(agent, CARD, 'short', 7)).toEqual({ status: 'not-saved', code: 'invalid-token' })
    expect(await f.cards.save(agent, CARD, 'with space-0000-1234', 7)).toEqual({ status: 'not-saved', code: 'invalid-token' })
    expect(await f.cards.save(agent, CARD, TOKEN, undefined)).toEqual({ status: 'not-saved', code: 'invalid-user' })
    expect(await f.cards.save(agent, CARD, TOKEN, 1.5)).toEqual({ status: 'not-saved', code: 'invalid-user' })
    expect(f.client.saveToken).not.toHaveBeenCalled()
    f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('not-found'))
    expect(await f.cards.save(agent, CARD, TOKEN, 7)).toEqual({ status: 'not-saved', code: 'owner-only' })
    expect(f.client.saveToken).toHaveBeenLastCalledWith('jubian-billing', TOKEN, 7)
    const failures = [
      [new MuseConnectorError('rate-limited', '太频繁了'), { code: 'rate-limited', reason: '太频繁了' }],
      [new MuseConnectorError('sign-in-required'), { code: 'sign-in-required' }],
      [new MuseConnectorError('not-configured'), { code: 'not-configured' }],
      [new MuseConnectorError('timeout'), { code: 'uncertain' }],
      [new MuseConnectorError('invalid-response'), { code: 'uncertain' }],
      [new MuseConnectorError('invalid-input'), { code: 'invalid-token' }],
      [new MuseConnectorError('upstream-failed'), { code: 'unavailable' }],
      [new Error(`socket closed while sending ${TOKEN}`), { code: 'unavailable' }],
    ] as const
    for (const [error, expected] of failures) {
      f.client.saveToken.mockRejectedValueOnce(error)
      const result = await f.cards.save(agent, CARD, TOKEN, 7)
      expect(result, expected.code).toEqual({ status: 'not-saved', ...expected })
      expect(JSON.stringify(result)).not.toContain(TOKEN)
    }
    expect(view(f, agent)?.cards[CARD]).toEqual({ connector: 'jubian-billing', status: 'open' })
    expect(agent.session.snapshotEvents().some(event => event.type === 'muse-account/connector-card')).toBe(false)
  })

  it('shares one save between calls for the same card while it runs', async () => {
    const f = await fixture({ replies: [...cardTurn(), textResponse('这个 token 不能用，请换一个。')] })
    const agent = await showCard(f)
    let release!: () => void
    f.client.saveToken.mockImplementationOnce(async (connector) => { await new Promise<void>((resolve) => { release = resolve }); return { id: connector, state: 'expired', reason: '对方说 token 无效或已过期' } })
    const first = f.cards.save(agent, CARD, TOKEN, undefined)
    const second = f.cards.save(agent, CARD, 'another-token-5678', undefined)
    await vi.waitFor(() => { expect(release).toBeTypeOf('function') })
    release()
    expect(await second).toBe(await first)
    expect(await first).toEqual({ status: 'saved', card: { connector: 'nexus', status: 'expired', reason: '对方说 token 无效或已过期', tail: '1234' } })
    expect(f.client.saveToken).toHaveBeenCalledOnce()
    // One save, one turn: the model hears at once that the token it was given does not work.
    await agent.whenIdle()
    expect(f.adapter.requests).toHaveLength(3)
    expect(JSON.stringify(f.adapter.requests[2]!.messages)).toContain('消耗：存上了，但对方说 token 无效或已过期')
  })

  it('keeps a 剧变 account token on this computer and records what its copy to the gateway found', async () => {
    const f = await fixture({ jubian: true, replies: [...cardTurn('jubian'), textResponse('剧变 token 存好了，我接着做。')] })
    const agent = await showCard(f, 'jubian')
    f.latest.mockResolvedValueOnce({ state: 'failed', code: 'unavailable', reason: '网关停了' })
    expect(await f.cards.save(agent, CARD, TOKEN, undefined)).toEqual({ status: 'saved', card: { connector: 'jubian', status: 'saved-here', reason: '网关停了', tail: '1234' } })
    expect(f.credentials.set).toHaveBeenCalledExactlyOnceWith('JUBIANAI_ADMIN_TOKEN', TOKEN)
    expect(f.client.saveToken).not.toHaveBeenCalled()
    const event = agent.session.snapshotEvents().find(entry => entry.type === 'muse-account/connector-card')
    expect(event?.data).toEqual({ callId: CARD, connector: 'jubian', status: 'saved-here', reason: '网关停了', tail: '1234' })
    await agent.whenIdle()
  })

  it('leaves a running turn to hear about the card at its next step instead of starting another', async () => {
    const f = await fixture({ replies: cardTurn() })
    const agent = await showCard(f)
    vi.spyOn(agent, 'status', 'get').mockReturnValue('running')
    expect(await f.cards.save(agent, CARD, TOKEN, undefined)).toMatchObject({ status: 'saved', card: { status: 'ready' } })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(f.adapter.requests).toHaveLength(2)
    expect(agent.session.snapshotEvents().some(event => event.type === 'user/message' && event.data.source.kind === 'muse-connector-card')).toBe(false)
    expect(f.ctx.sessionProjections.snapshot(agent.session, ['museConnectorCards'])).toBeDefined()
  })

  it('reports the local store failing without the token', async () => {
    const f = await fixture({ jubian: true, replies: cardTurn('jubian') })
    const agent = await showCard(f, 'jubian')
    f.credentials.set.mockRejectedValueOnce(new Error(`keychain refused ${TOKEN}`))
    expect(await f.cards.save(agent, CARD, TOKEN, undefined)).toEqual({ status: 'not-saved', code: 'local-store-failed' })
  })

  it('shows no card for someone else\'s turn, for a nested call or for a subagent', async () => {
    const f = await fixture({ who: 'chat' })
    const agent = await f.harness.create(SessionId('other-chat'), modelSelection)
    const run = (callId: string, target: Agent = agent) => executeToolFixture(f.ctx, { name: 'muse_connector_token', callId: ToolCallId(callId),
      arguments: { action: 'card', connector: 'nexus' }, signal: new AbortController().signal, agent: target })
    const refused = await run('card-1')
    expect(refused).toMatchObject({ isError: false, value: { state: 'no-card', code: 'not-owner' } })
    expect(JSON.stringify(refused)).not.toContain('muse_connector_card')
    const owner = await fixture()
    const own = await owner.harness.create(SessionId('owner-chat'), modelSelection)
    const nested = await executeToolFixture(owner.ctx, { name: 'muse_connector_token', callId: ToolCallId('nested-1'),
      arguments: { action: 'card', connector: 'nexus' }, signal: new AbortController().signal, agent: own })
    expect(nested).toMatchObject({ value: { state: 'no-card', code: 'not-shown' } })
    const helper = await owner.harness.create(SessionId('helper'), modelSelection)
    vi.spyOn(helper.session, 'header', 'get').mockReturnValue({ ...helper.session.header, origin: 'subagent' })
    helper.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: { role: 'assistant', id: 'm' as never, time: 0, source: { provider: 'mock', model: 'mock' },
      content: [{ type: 'tool-call', id: ToolCallId('sub-1'), name: 'muse_connector_token', arguments: '{"action":"card","connector":"nexus"}' }] } as never }, { surfaceOp: 'append' })
    expect(await executeToolFixture(owner.ctx, { name: 'muse_connector_token', callId: ToolCallId('sub-1'),
      arguments: { action: 'card', connector: 'nexus' }, signal: new AbortController().signal, agent: helper })).toMatchObject({ value: { code: 'not-shown' } })
    expect(await executeToolFixture(owner.ctx, { name: 'muse_connector_token', callId: ToolCallId('save-1'),
      arguments: { action: 'save', connector: 'nexus' }, signal: new AbortController().signal, agent: own })).toMatchObject({ value: { state: 'not-saved', code: 'invalid-input' } })
  })

  it('reports a notice only while a step enters, and not after a rejection or cancellation', async () => {
    const f = await fixture({ replies: cardTurn() })
    const agent = await showCard(f)
    // A card saved while a turn runs: it waits for the next step's notice.
    agent.session.append('muse-account/connector-card', { callId: CARD, connector: 'nexus', status: 'ready', tail: '1234' })
    const prepare = (signal = new AbortController().signal, decision: PreStepDecision = { kind: 'enter', messages: [] }) =>
      agentEvents(f.ctx, agent).waterfall('agent/pre-step', { messages: [], turn: 3, step: 1, signal, modelSelection }, async () => decision)
    expect(await prepare(undefined, { kind: 'reject' })).toEqual({ kind: 'reject' })
    const cancelled = new AbortController()
    cancelled.abort()
    expect(await prepare(cancelled.signal)).toEqual({ kind: 'enter', messages: [] })
    const entered = await prepare()
    expect(entered.kind === 'enter' && entered.messages).toHaveLength(1)
  })
})

describe('connector card projection', () => {
  const card = (seq: number, data: unknown): SessionEvent => ({ type: 'muse-account/connector-card', seq: SessionSeq(seq), time: 0, data } as never)
  const apply = connectorCardProjection.apply
  const empty = connectorCardProjection.init(undefined as never, 0 as never)

  it('opens a card only from a successful result that shows one, and skips a malformed record', () => {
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

  it('says what each saved state found without a token', () => {
    expect(connectorCardSentence({ connector: 'nexus', status: 'open' })).toBe('消耗：还没填。')
    expect(connectorCardSentence({ connector: 'drama-shell', status: 'expired' })).toBe('剧壳：存上了，但对方说 token 无效或已过期。请用户确认 token 对不对。')
    expect(connectorCardSentence({ connector: 'nexus', status: 'failed', tail: '1234' })).toBe('消耗：存上了，但测试时连不上对方服务，稍后会再试，尾号 1234。')
    expect(connectorCardSentence({ connector: 'jubian', status: 'saved-here' })).toBe('剧变账号令牌：已存到这台电脑，还没存到服务器上。')
    expect(connectorCardSentence({ connector: 'jubian', status: 'saved-here', reason: '网关停了。', tail: '1234' })).toBe('剧变账号令牌：已存到这台电脑，还没存到服务器上：网关停了，尾号 1234。')
  })

  it('tells the model how to get a new 剧变 account token when the saved one is expired or the card is shown, and no other connector', () => {
    const how = connectorTokenHowTo('jubian')
    expect(how).toContain('Admin-Token')
    expect(how).toContain('开发者工具')
    expect(connectorCardSentence({ connector: 'jubian', status: 'expired', tail: '1234' })).toBe(`剧变账号令牌：存上了，但对方说 token 无效或已过期，尾号 1234。请用户确认 token 对不对。${how}`)
    for (const connector of ['nexus', 'drama-shell', 'jubian-billing'] as const) {
      expect(connectorTokenHowTo(connector)).toBe('')
      expect(connectorCardSentence({ connector, status: 'expired' })).not.toContain('Admin-Token')
    }
    expect(connectorCardSentence({ connector: 'jubian', status: 'ready' })).not.toContain('Admin-Token')
  })
})

const CONNECTOR_CARD_META = 'muse_connector_card'
