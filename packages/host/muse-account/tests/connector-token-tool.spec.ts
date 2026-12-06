import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage, ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import SessionStore, { foldSurface, deriveEventMessage, Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { connectorTokenMaskProjection } from '@deepseek-ai/dsh-muse-connector-token-mask'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { defineTool } from '@deepseek-ai/dsh-tools'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MuseConnectorError, type MuseConnectorSaved } from '../src/connectors.ts'
import { CONNECTOR_TOKEN_REFUSED, mountMuseConnectorTokenTool, TOKEN_IN_CHAT } from '../src/connector-token-tool.ts'
import type { MuseJubianConsoleSave } from '../src/types.ts'

// Fake values only: none of them is a real token.
const TOKEN = 'test-token-0000-1234'
const PLACEHOLDER = '[消耗 token，尾号 1234，已从对话中隐去]'

const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(context => context.fiber.dispose()))
  vi.restoreAllMocks()
})

interface Setup {
  /** Who DS Bot says asked; absent means no DS Bot. */
  who?: string
  /** This computer's 剧变 credential and copy, or none. */
  jubian?: boolean
}

async function setup({ who = 'owner', jubian = false }: Setup = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  ctx.sessions.registerMessageProjection(connectorTokenMaskProjection)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  const client = { saveToken: vi.fn(async (connector: string): Promise<MuseConnectorSaved> => ({ id: connector, state: 'ready' })) }
  const credentials = { set: vi.fn(async (_ref: string, _value: string) => {}) }
  const latest = vi.fn(async (): Promise<MuseJubianConsoleSave> => ({ state: 'saved', connector: 'ready' }))
  const written: unknown[] = []
  const fiber = ctx.plugin({ inject: ['tools', 'sessionProjections'], apply: async (scope: Context) => {
    // Stand-ins for DS Bot's record of who asked and for this computer's credential store.
    if (who !== 'none') scope.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => who } as never)
    scope.provide('credentials', credentials as never)
    scope.tools.register(defineTool({
      name: 'write_file', description: 'Stands in for a file write.', parameters: { path: { type: 'string', required: true }, text: { type: 'string', required: true } },
      output: { schema: { type: 'json' }, render: () => [{ type: 'text', text: 'ok' }] },
      async execute(args) { written.push(args); return 'ok' },
    }))
    await mountMuseConnectorTokenTool(scope, { client,
      ...jubian ? { jubian: { tokenRef: 'JUBIANAI_ADMIN_TOKEN', copy: { latest } } } : {} })
  } })
  await fiber.await()
  return { ctx, client, credentials, latest, written }
}

const session = (id = 'chat') => Session.create(SessionId(id), undefined, undefined, undefined, [connectorTokenMaskProjection])

/** The person's message and the model's step that answers it with one or more tool calls, as the log holds them. */
type Call = { id: string; name: string; args: Record<string, unknown> }
function step(target: Session, said: string, calls: ReadonlyArray<Call>, extra: ContentBlock[] = []) {
  target.append('user/message', createUserMessage({ content: [{ type: 'text', text: said }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  return target.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    content: [...extra, ...calls.map(call => ({ type: 'tool-call' as const, id: ToolCallId(call.id), name: call.name, arguments: JSON.stringify(call.args) }))],
    source: { provider: 'mock', model: 'mock' },
  }) }, { surfaceOp: 'append' })
}

/** `nested` makes the call one that a `run_code` program dispatched, which carries its program's execution as `parent`. */
const run = (ctx: Context, name: string, args: Record<string, unknown>, agentSession?: Session, callId = 'save-1', nested = false) =>
  executeToolFixture(ctx, { name, callId: ToolCallId(callId), signal: new AbortController().signal, arguments: args,
    ...nested ? { parent: Symbol('run_code') as never } : {},
    ...agentSession === undefined ? {} : { agent: { id: 'chat', session: agentSession } as never } })

/** The newest `session/title` event data of a Session. */
const titleOf = (target: Session) => target.snapshotEvents().findLast(event => event.type === 'session/title')?.data as { title: string; source: unknown } | undefined

const valueOf = (result: Awaited<ReturnType<typeof run>>) => {
  if (result.isError) throw new Error(`tool failed: ${result.error.message}`)
  return result.value as Record<string, unknown>
}

describe('muse_connector_token', () => {
  it('stores the token in the named connector and answers its name, state and tail without the token', async () => {
    const f = await setup()
    const results: unknown[] = []
    for (const [connector, name] of [['nexus', '消耗'], ['drama-shell', '剧壳'], ['jubian', '剧变账号令牌']] as const) {
      const value = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector, token: ` Bearer ${TOKEN};` }))
      results.push(value)
      expect(value).toEqual({ state: 'saved', connector, status: 'ready', tail: '1234', message: `${name}：已连接，尾号 1234。不要在回复里复述 token。` })
      expect(f.client.saveToken).toHaveBeenLastCalledWith(connector, TOKEN, undefined)
    }
    f.client.saveToken.mockResolvedValueOnce({ id: 'drama-shell', state: 'expired', reason: '对方说 token 无效或已过期' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'drama-shell', token: TOKEN }))).toMatchObject({ status: 'expired',
      reason: '对方说 token 无效或已过期', message: '剧壳：存上了，但对方说 token 无效或已过期，尾号 1234。请用户确认 token 对不对。不要在回复里复述 token。' })
    f.client.saveToken.mockResolvedValueOnce({ id: 'nexus', state: 'failed', reason: null })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }))).toMatchObject({ status: 'failed',
      message: '消耗：存上了，但测试时连不上对方服务，稍后会再试，尾号 1234。不要在回复里复述 token。' })
    f.client.saveToken.mockResolvedValueOnce({ id: 'nexus', state: 'expired' })
    const short = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: 'short-01' }))
    expect(short).toEqual({ state: 'saved', connector: 'nexus', status: 'expired',
      message: '消耗：存上了，但对方说 token 无效或已过期。请用户确认 token 对不对。不要在回复里复述 token。' })
    expect(JSON.stringify(results)).not.toContain('0000')
    expect(f.ctx.tools.get('muse_connector_token')?.presentCall?.({ action: 'save', connector: 'jubian-billing', token: TOKEN }))
      .toEqual({ card: 'generic', title: '剧变对账令牌', kind: 'execute' })
  })

  it('stores the 剧变 billing token only with a 剧变 user id, and says when only the owner may', async () => {
    const f = await setup()
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian-billing', token: TOKEN }))).toMatchObject({ state: 'not-saved', code: 'invalid-input' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian-billing', token: TOKEN, user: 0 }))).toMatchObject({ code: 'invalid-input' })
    expect(f.client.saveToken).not.toHaveBeenCalled()
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian-billing', token: TOKEN, user: 77 }))).toMatchObject({ state: 'saved', status: 'ready' })
    expect(f.client.saveToken).toHaveBeenLastCalledWith('jubian-billing', TOKEN, 77)
    await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN, user: 77 })
    expect(f.client.saveToken).toHaveBeenLastCalledWith('nexus', TOKEN, undefined)
    f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('not-found'))
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian-billing', token: TOKEN, user: 77 })))
      .toEqual({ state: 'not-saved', code: 'owner-only', message: '只有主人能存剧变对账令牌，没存。不要在回复里复述 token。' })
  })

  it('refuses a malformed token or connector, and a gateway failure keeps its code and the gateway reason', async () => {
    const f = await setup()
    expect(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'github', token: TOKEN })).toMatchObject({ isError: true })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: 'short' }))).toMatchObject({ code: 'invalid-input' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: 'test token with spaces' }))).toMatchObject({ code: 'invalid-input' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: 'x'.repeat(8193) }))).toMatchObject({ code: 'invalid-input' })
    expect(f.client.saveToken).not.toHaveBeenCalled()
    f.client.saveToken.mockRejectedValueOnce(new MuseConnectorError('rate-limited', '太频繁了'))
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN })))
      .toEqual({ state: 'not-saved', code: 'rate-limited', message: '消耗：没存上。一分钟内存得太多了，等一分钟再试。服务器说：「太频繁了」。不要在回复里复述 token。' })
    f.client.saveToken.mockRejectedValueOnce(new Error(`socket closed while sending ${TOKEN}`))
    const unknown = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }))
    expect(unknown).toMatchObject({ code: 'unavailable' })
    expect(JSON.stringify(unknown)).not.toContain(TOKEN)
  })

  it('stores only the signed-in person\'s own typing in this Muse', async () => {
    for (const who of ['chat', 'room', 'elsewhere', 'account', 'own-schedule', 'none']) {
      const f = await setup({ who })
      expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN })), who).toEqual({ state: 'not-saved', code: 'not-owner',
        message: '没存：这里只能存这台电脑登录的人自己在 Muse 里发的 token。请发 token 的人在自己的 Muse 里填。不要在回复里复述 token。' })
      expect(f.client.saveToken).not.toHaveBeenCalled()
    }
  })

  it('writes the 剧变 account token to this computer\'s credential and answers what its copy to the gateway found', async () => {
    const f = await setup({ jubian: true })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toMatchObject({ state: 'saved', connector: 'jubian', status: 'ready' })
    expect(f.credentials.set).toHaveBeenCalledExactlyOnceWith('JUBIANAI_ADMIN_TOKEN', TOKEN)
    expect(f.client.saveToken).not.toHaveBeenCalled()
    f.latest.mockResolvedValueOnce({ state: 'saved', connector: 'expired', reason: '对方说 token 无效或已过期' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toMatchObject({ status: 'expired', reason: '对方说 token 无效或已过期' })
    f.latest.mockResolvedValueOnce({ state: 'signed-out' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toEqual({ state: 'saved-here', connector: 'jubian', tail: '1234',
      message: '剧变账号令牌：已存到这台电脑，Muse 登录后再存到服务器，尾号 1234。不要在回复里复述 token。' })
    f.latest.mockResolvedValueOnce({ state: 'failed', code: 'rate-limited' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toMatchObject({ state: 'saved-here', code: 'rate-limited',
      message: '剧变账号令牌：已存到这台电脑，但没能存到服务器上：一分钟内存得太多了，等一分钟再试，尾号 1234。不要在回复里复述 token。' })
    f.latest.mockResolvedValueOnce({ state: 'failed', code: 'gateway-gone', reason: '网关停了' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: 'jubian-01' }))).toMatchObject({
      message: '剧变账号令牌：已存到这台电脑，但没能存到服务器上：网关停了。不要在回复里复述 token。' })
    f.latest.mockResolvedValueOnce({ state: 'failed', code: 'gateway-gone' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN })).message).toContain('服务器上：gateway-gone，')
    f.latest.mockResolvedValueOnce({ state: 'idle' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toMatchObject({ state: 'saved-here', message: '剧变账号令牌：已存到这台电脑，尾号 1234。不要在回复里复述 token。' })
    f.credentials.set.mockRejectedValueOnce(new Error(`keychain refused ${TOKEN}`))
    const refused = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))
    expect(refused).toEqual({ state: 'not-saved', code: 'local-store-failed', message: '剧变账号令牌：没存上，这台电脑的凭据存储出错了。不要在回复里复述 token。' })
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }))).toMatchObject({ state: 'saved' })
    expect(f.client.saveToken).toHaveBeenCalledExactlyOnceWith('nexus', TOKEN, undefined)
  })

  it('answers that the 剧变 token was not stored when this Host has no credential store', async () => {
    const f = await setup({ jubian: true })
    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin({ inject: ['tools', 'sessionProjections'], apply: async (scope: Context) => {
      scope.provide('museSpend', { ask: async () => ({ go: true }), whoAsked: () => 'owner' } as never)
      await mountMuseConnectorTokenTool(scope, { client: f.client, jubian: { tokenRef: 'JUBIANAI_ADMIN_TOKEN', copy: { latest: f.latest } } })
    } }).await()
    expect(valueOf(await run(ctx, 'muse_connector_token', { action: 'save', connector: 'jubian', token: TOKEN }))).toMatchObject({ code: 'local-store-failed' })
    expect(f.latest).not.toHaveBeenCalled()
  })

  it('hides the token from every message already in the conversation, in the log replay too, and leaves the logged events as they were', async () => {
    const f = await setup()
    const chat = session()
    // The attachment id is a branded string owned by the attachment package; this test only needs an image beside the text.
    const image = { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } } as never
    chat.append('user/message', createUserMessage({ content: [{ type: 'text', text: '先看这张图' }, image], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const earlier = chat.deriveMessages()[0]
    step(chat, `这是我的消耗 token：Bearer ${TOKEN}`, [
      { id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: TOKEN } }, { id: 'look-1', name: 'write_file', args: { path: 'a.txt', text: 'a' } },
    ], [{ type: 'reasoning', text: `用户给了 ${TOKEN}` }, { type: 'text', text: `好的，存 ${TOKEN}` }])
    const before = chat.snapshotEvents()
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat))).toMatchObject({ state: 'saved' })
    const events = chat.snapshotEvents()
    expect(events.slice(before.length)).toEqual([expect.objectContaining({ type: 'muse-account/connector-token-masked', data: { callId: 'save-1' } })])
    expect(JSON.stringify(events.slice(before.length))).not.toContain(TOKEN)
    expect(JSON.stringify(before)).toContain(TOKEN)
    const all = chat.deriveMessages()
    // A message without the token keeps its identity.
    expect(all[0]).toBe(earlier)
    const messages = all.slice(1)
    expect(JSON.stringify(messages)).not.toContain(TOKEN)
    expect(messages[0]?.content).toEqual([{ type: 'text', text: `这是我的消耗 token：Bearer ${PLACEHOLDER}` }])
    expect(messages[1]?.content).toEqual([
      { type: 'reasoning', text: `用户给了 ${PLACEHOLDER}` }, { type: 'text', text: `好的，存 ${PLACEHOLDER}` },
      { type: 'tool-call', id: 'save-1', name: 'muse_connector_token', arguments: JSON.stringify({ connector: 'nexus', token: PLACEHOLDER }) },
      { type: 'tool-call', id: 'look-1', name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', text: 'a' }) },
    ])
    expect(Object.isFrozen(messages[1])).toBe(true)
    // A restarted Host rebuilds the same messages from the log.
    expect(Session.fromRestore(chat.id, events, chat.header, SessionLogOffset(0), 'shared-frozen', [connectorTokenMaskProjection]).deriveMessages()).toEqual(all)
    const fold = foldSurface(events, [connectorTokenMaskProjection])
    expect(fold.nodes.map(seq => deriveEventMessage(events[seq]!, fold.projectedMessages))).toEqual(all)
    // A later message is not changed.
    chat.append('user/message', createUserMessage({ content: [{ type: 'text', text: `again ${TOKEN}` }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    expect(JSON.stringify(chat.deriveMessages().at(-1))).toContain(TOKEN)
  })

  it('hides a token the arguments escape, and hides it however the call ends', async () => {
    const f = await setup({ who: 'chat' })
    const quoted = 'test"token\\0000-5678'
    const chat = session()
    step(chat, `token: ${quoted}`, [{ id: 'save-1', name: 'muse_connector_token', args: { connector: 'drama-shell', token: quoted } }])
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'drama-shell', token: quoted }, chat))).toMatchObject({ code: 'not-owner' })
    const messages = JSON.stringify(chat.deriveMessages())
    expect(messages).not.toContain(JSON.stringify(quoted).slice(1, -1))
    expect(chat.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'token: [剧壳 token，尾号 5678，已从对话中隐去]' }])
  })

  it('adds no masking event for a too-short token, or for a call that is not the model\'s own', async () => {
    const f = await setup()
    const chat = session()
    step(chat, 'token: short', [{ id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: 'short' } }])
    const count = chat.snapshotEvents().length
    await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: 'short' }, chat)
    // A call that is on no model call and has no program above it has nothing to hide, but its token is still refused elsewhere.
    await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat, 'nested-1')
    expect(chat.snapshotEvents()).toHaveLength(count)
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: TOKEN }, chat, 'write-1')).toMatchObject({ isError: true })
    // A call for no agent has no conversation to hide the token from.
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }))).toMatchObject({ state: 'saved' })
  })

  it('hides the token of a call a run_code program made, in the program\'s own call too, from the dispatch the log records', async () => {
    const f = await setup()
    const chat = session()
    const code = `await muse_connector_token({ action: 'save', connector: 'nexus', token: '${TOKEN}' })`
    step(chat, `存一下 ${TOKEN}`, [{ id: 'run-1', name: 'run_code', args: { code } }])
    const dispatch = (subCallId: string, name: string, args: Record<string, unknown>) =>
      chat.append([['tool/ptc-dispatch-start', { rootCallId: 'run-1', parentCallId: 'run-1', subCallId, name, arguments: args }]] as never)
    const save = { action: 'save', connector: 'nexus', token: TOKEN }
    // A program call whose dispatch the log does not record cannot be hidden, and the save is refused rather than left visible.
    expect(await run(f.ctx, 'muse_connector_token', save, chat, 'run-1:ptc:0', true)).toMatchObject({ isError: true })
    expect(f.client.saveToken).not.toHaveBeenCalled()
    dispatch('run-1:ptc:0', 'muse_connector_token', save)
    const before = chat.snapshotEvents().length
    expect(valueOf(await run(f.ctx, 'muse_connector_token', save, chat, 'run-1:ptc:0', true))).toMatchObject({ state: 'saved' })
    expect(chat.snapshotEvents().slice(before)).toEqual([expect.objectContaining({ type: 'muse-account/connector-token-masked', data: { callId: 'run-1:ptc:0' } })])
    const messages = chat.deriveMessages()
    expect(JSON.stringify(messages)).not.toContain(TOKEN)
    expect(messages[0]?.content).toEqual([{ type: 'text', text: `存一下 ${PLACEHOLDER}` }])
    expect(messages[1]?.content).toEqual([{ type: 'tool-call', id: 'run-1', name: 'run_code', arguments: JSON.stringify({ code: code.replace(TOKEN, PLACEHOLDER) }) }])
    // The dispatch must be this tool's and must hold a token.
    dispatch('run-1:ptc:1', 'write_file', { path: 'a.txt', text: TOKEN })
    dispatch('run-1:ptc:2', 'muse_connector_token', { action: 'card', connector: 'nexus' })
    expect(await run(f.ctx, 'muse_connector_token', save, chat, 'run-1:ptc:1', true)).toMatchObject({ isError: true })
    expect(await run(f.ctx, 'muse_connector_token', save, chat, 'run-1:ptc:2', true)).toMatchObject({ isError: true })
  })

  it('tells the model how to get a 剧变 account token with its card, and says nothing of the kind for another connector', async () => {
    const f = await setup()
    const chat = session()
    step(chat, '换一个剧变令牌', [{ id: 'card-1', name: 'muse_connector_token', args: { action: 'card', connector: 'jubian' } },
      { id: 'card-2', name: 'muse_connector_token', args: { action: 'card', connector: 'nexus' } }])
    const jubian = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'card', connector: 'jubian' }, chat, 'card-1'))
    expect(jubian).toMatchObject({ state: 'card', connector: 'jubian' })
    expect(String(jubian['message'])).toContain('Admin-Token')
    const nexus = valueOf(await run(f.ctx, 'muse_connector_token', { action: 'card', connector: 'nexus' }, chat, 'card-2'))
    expect(nexus).toMatchObject({ state: 'card', connector: 'nexus' })
    expect(String(nexus['message'])).not.toContain('Admin-Token')
  })

  it('tells the model to offer the card and to tell the person not to paste a token into the conversation', async () => {
    const f = await setup()
    const advice = '别把 token 贴在对话里'
    const description = f.ctx.tools.get('muse_connector_token')?.description ?? ''
    expect(description).toContain(advice)
    expect(description).toContain('只在用户已经把 token 贴在对话里时用')
    expect(description).toContain('这个 token 在对话里出现过，必要时去换一个；只提醒这一次')
    expect(TOKEN_IN_CHAT).toContain(advice)
    expect(TOKEN_IN_CHAT).toContain('用户已经贴了，才用 save 存')
    const chat = session()
    step(chat, '换一个消耗令牌', [{ id: 'card-1', name: 'muse_connector_token', args: { action: 'card', connector: 'nexus' } }])
    expect(String(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'card', connector: 'nexus' }, chat, 'card-1'))['message'])).toContain(advice)
  })

  it('hides a token in the Session title, whether the title was accepted before the save or comes after it', async () => {
    const f = await setup()
    const chat = f.ctx.sessions.create(SessionId('titled'))
    const flush = async () => { await new Promise<void>((resolve) => { setTimeout(resolve, 0) }) }
    const title = (text: string, kind = 'fallback') => chat.append([['session/title', { title: text, messageSeqs: [], source: { kind } }]] as never)
    step(chat, `${TOKEN} 存一下`, [{ id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: TOKEN } }])
    title(`${TOKEN} 存一下`)
    await flush()
    // A title without a token is left as it is, and a token the Host has not received is not a token to hide.
    expect(titleOf(chat)?.title).toBe(`${TOKEN} 存一下`)
    expect(valueOf(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat))).toMatchObject({ state: 'saved' })
    expect(titleOf(chat)).toEqual({ title: '[token，已隐去] 存一下', messageSeqs: [], source: { kind: 'fallback' } })
    // A title accepted later, here one cut inside the token, is replaced when it is logged.
    title(`看一下 ${TOKEN.slice(0, 14)}`, 'user')
    await flush()
    expect(titleOf(chat)).toEqual({ title: '看一下 [token，已隐去]', messageSeqs: [], source: { kind: 'user' } })
    title('剧变令牌')
    await flush()
    expect(titleOf(chat)?.title).toBe('剧变令牌')
  })

  it('keeps going when the Session cannot take the replacement title', async () => {
    const f = await setup()
    const chat = f.ctx.sessions.create(SessionId('titled'))
    const warn = vi.spyOn(f.ctx.logger, 'warn').mockImplementation(() => {})
    step(chat, `存 ${TOKEN}`, [{ id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: TOKEN } }])
    await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat)
    chat.append([['session/title', { title: TOKEN, messageSeqs: [], source: { kind: 'fallback' } }]] as never)
    // The Session ends before the microtask that appends the replacement runs.
    chat.append = () => { throw new Error('session closed') }
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('hiding a connector token in the title failed'))
    expect(JSON.stringify(warn.mock.calls)).not.toContain(TOKEN)
  })

  it('refuses another tool call that carries a stored token, also beside the save call before it ran', async () => {
    const f = await setup()
    const chat = session()
    step(chat, `存一下 ${TOKEN}，再写进文件`, [
      { id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: TOKEN } },
      { id: 'write-1', name: 'write_file', args: { path: '.env', text: `NEXUS=${TOKEN}` } },
    ])
    const sibling = await run(f.ctx, 'write_file', { path: '.env', text: `NEXUS=${TOKEN}` }, chat, 'write-1')
    expect(sibling).toMatchObject({ isError: true })
    expect(JSON.stringify(sibling)).toContain(CONNECTOR_TOKEN_REFUSED)
    expect(JSON.stringify(sibling)).not.toContain(TOKEN)
    await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat)
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: `x ${TOKEN} y` }, chat, 'write-2')).toMatchObject({ isError: true })
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: JSON.stringify({ token: TOKEN }) }, chat, 'write-3')).toMatchObject({ isError: true })
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: 'no secret here' }, chat, 'write-4')).toMatchObject({ isError: false })
    // Another conversation, and a call for no agent, are not refused.
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: TOKEN }, session('other'), 'write-5')).toMatchObject({ isError: false })
    expect(await run(f.ctx, 'write_file', { path: 'a.txt', text: TOKEN }, undefined, 'write-6')).toMatchObject({ isError: false })
    expect(f.written).toEqual([{ path: 'a.txt', text: 'no secret here' }, { path: 'a.txt', text: TOKEN }, { path: 'a.txt', text: TOKEN }])
    // A call of the tool itself carries the token by design.
    expect(await run(f.ctx, 'muse_connector_token', { action: 'save', connector: 'nexus', token: TOKEN }, chat, 'save-2')).toMatchObject({ isError: false })
  })
})
