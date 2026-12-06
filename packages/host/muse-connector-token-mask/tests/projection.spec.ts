import { createAssistantMessage, createUserMessage, ToolCallId, type ContentBlock } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, foldSurface, Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { describe, expect, it } from 'vitest'
import {
  CONNECTOR_NAMES, connectorTokenMaskProjection, connectorTokenOfArguments, connectorTokenPlaceholder, connectorTokenTail,
  hideTokensInTitle, holdsConnectorToken, MUSE_CONNECTORS, normalizeConnectorToken, TITLE_TOKEN_PLACEHOLDER,
} from '../src/index.ts'

// Fake values only: none of them is a real token.
const TOKEN = 'test-token-0000-1234'
const PLACEHOLDER = '[消耗 token，尾号 1234，已从对话中隐去]'

const session = () => Session.create(SessionId('chat'), undefined, undefined, undefined, [connectorTokenMaskProjection])

type Call = { id: string; name: string; args: Record<string, unknown> | string }
/** The person's message and the model's step that answers it, as the log holds them. */
function step(target: Session, said: string, calls: readonly Call[], extra: ContentBlock[] = []) {
  target.append('user/message', createUserMessage({ content: [{ type: 'text', text: said }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  target.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    content: [...extra, ...calls.map(call => ({ type: 'tool-call' as const, id: ToolCallId(call.id), name: call.name,
      arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args) }))],
    source: { provider: 'mock', model: 'mock' },
  }) }, { surfaceOp: 'append' })
}

describe('muse-account/connector-token-masked', () => {
  it('replaces the token in every earlier message, keeps other messages as they were, and replays the same way', () => {
    const chat = session()
    // The attachment id is a branded string owned by the attachment package; this test only needs an image beside the text.
    const image = { type: 'image', attachment: { attachmentId: 'att-1', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } } as never
    chat.append('user/message', createUserMessage({ content: [{ type: 'text', text: '先看这张图' }, image], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const earlier = chat.deriveMessages()[0]
    step(chat, `这是我的消耗 token：Bearer ${TOKEN}`, [
      { id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: ` Bearer ${TOKEN};` } },
      { id: 'look-1', name: 'write_file', args: { path: 'a.txt', text: 'a' } },
    ], [{ type: 'reasoning', text: `用户给了 ${TOKEN}` }, { type: 'text', text: `好的，存 ${TOKEN}` }])
    const before = chat.snapshotEvents()
    chat.append('muse-account/connector-token-masked', { callId: ToolCallId('save-1') })
    const events = chat.snapshotEvents()
    expect(JSON.stringify(before)).toContain(TOKEN)
    const all = chat.deriveMessages()
    expect(all[0]).toBe(earlier)
    expect(JSON.stringify(all)).not.toContain(TOKEN)
    expect(all[1]?.content).toEqual([{ type: 'text', text: `这是我的消耗 token：Bearer ${PLACEHOLDER}` }])
    expect(all[2]?.content).toEqual([
      { type: 'reasoning', text: `用户给了 ${PLACEHOLDER}` }, { type: 'text', text: `好的，存 ${PLACEHOLDER}` },
      { type: 'tool-call', id: 'save-1', name: 'muse_connector_token', arguments: JSON.stringify({ connector: 'nexus', token: ` Bearer ${PLACEHOLDER};` }) },
      { type: 'tool-call', id: 'look-1', name: 'write_file', arguments: JSON.stringify({ path: 'a.txt', text: 'a' }) },
    ])
    expect(Object.isFrozen(all[2])).toBe(true)
    expect(Session.fromRestore(chat.id, events, chat.header, SessionLogOffset(0), 'shared-frozen', [connectorTokenMaskProjection]).deriveMessages()).toEqual(all)
    const fold = foldSurface(events, [connectorTokenMaskProjection])
    expect(fold.nodes.map(seq => deriveEventMessage(events[seq]!, fold.projectedMessages))).toEqual(all)
    // A later message is not changed.
    chat.append('user/message', createUserMessage({ content: [{ type: 'text', text: `again ${TOKEN}` }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    expect(JSON.stringify(chat.deriveMessages().at(-1))).toContain(TOKEN)
  })

  it('replaces the token as a JSON string escapes it in tool-call arguments', () => {
    const quoted = 'test"token\\0000-5678'
    const chat = session()
    step(chat, `token: ${quoted}`, [{ id: 'save-1', name: 'muse_connector_token', args: { connector: 'drama-shell', token: quoted } }])
    chat.append('muse-account/connector-token-masked', { callId: ToolCallId('save-1') })
    const messages = chat.deriveMessages()
    expect(JSON.stringify(messages)).not.toContain(JSON.stringify(quoted).slice(1, -1))
    expect(messages[0]?.content).toEqual([{ type: 'text', text: 'token: [剧壳 token，尾号 5678，已从对话中隐去]' }])
  })

  it('refuses an event without exactly a callId, or for a call with no token on the surface', () => {
    const chat = session()
    step(chat, 'hi', [{ id: 'other-1', name: 'write_file', args: { path: 'a', text: TOKEN } }, { id: 'save-1', name: 'muse_connector_token', args: { connector: 'nexus', token: 'short' } }])
    chat.append('assistant/message', { turn: 1, step: 2, stream: [], message: createAssistantMessage({ content: [], source: { provider: 'mock', model: 'mock' } }) }, { surfaceOp: 'append' })
    const append = (data: unknown) => () => chat.append('muse-account/connector-token-masked', data as never)
    expect(append({})).toThrow(/only a nonempty callId/)
    expect(append({ callId: '' })).toThrow(/only a nonempty callId/)
    expect(append({ callId: 'save-1', extra: 1 })).toThrow(/only a nonempty callId/)
    expect(append(null)).toThrow(/only a nonempty callId/)
    expect(append({ callId: 'other-1' })).toThrow(/no muse_connector_token call other-1/)
    expect(append({ callId: 'save-1' })).toThrow(/no muse_connector_token call save-1/)
    expect(append({ callId: 'missing' })).toThrow(/no muse_connector_token call missing/)
  })

  it('reads no token from arguments that are not a JSON object with a token string', () => {
    for (const args of ['not json', '[]', 'null', JSON.stringify({ token: 7 })]) {
      const chat = session()
      step(chat, 'hi', [{ id: 'save-1', name: 'muse_connector_token', args }])
      expect(() => chat.append('muse-account/connector-token-masked', { callId: ToolCallId('save-1') }), args).toThrow(/no muse_connector_token call/)
      expect(connectorTokenOfArguments(args), args).toBeUndefined()
    }
    expect(connectorTokenOfArguments(JSON.stringify({ connector: 'nexus', token: ' Bearer short; ' }))).toBeUndefined()
    expect(connectorTokenOfArguments(JSON.stringify({ connector: 'jubian', token: `Bearer ${TOKEN};;` }))).toEqual({ connector: 'jubian', token: TOKEN })
  })

  it('hides the token of a call a run_code program made, which the log records as a dispatch', () => {
    const code = `await muse_connector_token({ connector: 'nexus', token: '${TOKEN}' })`
    const chat = session()
    step(chat, `存 ${TOKEN}`, [{ id: 'run-1', name: 'run_code', args: { code } }])
    const dispatch = (subCallId: string, name: string, args: unknown) =>
      chat.append([['tool/ptc-dispatch-start', { rootCallId: 'run-1', parentCallId: 'run-1', subCallId, name, arguments: args }]] as never)
    const append = (callId: string) => () => chat.append('muse-account/connector-token-masked', { callId: ToolCallId(callId) })
    expect(append('run-1:ptc:0')).toThrow(/no muse_connector_token call run-1:ptc:0 with a token is on the surface or in a run_code program/)
    dispatch('run-1:ptc:1', 'write_file', { path: 'a', text: TOKEN })
    dispatch('run-1:ptc:2', 'muse_connector_token', { connector: 'nexus', token: 'short' })
    dispatch('run-1:ptc:3', 'muse_connector_token', { connector: 'nexus', token: ` Bearer ${TOKEN};` })
    dispatch('run-1:ptc:4', 'muse_connector_token', null)
    expect(append('run-1:ptc:1')).toThrow(/no muse_connector_token call/)
    expect(append('run-1:ptc:2')).toThrow(/no muse_connector_token call/)
    expect(append('run-1:ptc:4')).toThrow(/no muse_connector_token call/)
    append('run-1:ptc:3')()
    const messages = chat.deriveMessages()
    expect(JSON.stringify(messages)).not.toContain(TOKEN)
    expect(messages[0]?.content).toEqual([{ type: 'text', text: `存 ${PLACEHOLDER}` }])
    expect(messages[1]?.content).toEqual([{ type: 'tool-call', id: 'run-1', name: 'run_code', arguments: JSON.stringify({ code: code.replace(TOKEN, PLACEHOLDER) }) }])
    const events = chat.snapshotEvents()
    expect(Session.fromRestore(chat.id, events, chat.header, SessionLogOffset(0), 'shared-frozen', [connectorTokenMaskProjection]).deriveMessages()).toEqual(messages)
  })

  it('reads no dispatch the masking event does not follow', () => {
    const dispatch = { type: 'tool/ptc-dispatch-start', seq: 4, time: 0, data: { subCallId: 'run-1:ptc:0', name: 'muse_connector_token', arguments: { connector: 'nexus', token: TOKEN } } }
    const project = (events: readonly unknown[]) => () => connectorTokenMaskProjection.project(
      { type: 'muse-account/connector-token-masked', seq: 3, time: 0, data: { callId: ToolCallId('run-1:ptc:0') } } as never,
      { nodes: [], events: events as never, baseSeq: SessionLogOffset(0), messages: new Map() })
    expect(project([dispatch])).toThrow(/no muse_connector_token call/)
    expect(project([{ ...dispatch, seq: 2 }])()).toEqual(new Map())
    // Logged events that carry no object data are skipped, not trusted.
    expect(project([{ ...dispatch, seq: 1, data: null }, { ...dispatch, seq: 2, type: 'tool/call' }])).toThrow(/no muse_connector_token call/)
  })

  it('refuses a surface node outside its event window', () => {
    expect(() => connectorTokenMaskProjection.project({ type: 'muse-account/connector-token-masked', seq: 3, time: 0, data: { callId: ToolCallId('save-1') } } as never,
      { nodes: [0 as never], events: [], baseSeq: SessionLogOffset(0), messages: new Map() })).toThrow(/outside the event window/)
  })
})

describe('hideTokensInTitle', () => {
  it('hides a token in a title, also one the title was cut inside of', () => {
    expect(hideTokensInTitle(`Bearer ${TOKEN} 存一下`, [TOKEN])).toBe(`Bearer ${TITLE_TOKEN_PLACEHOLDER} 存一下`)
    expect(hideTokensInTitle(`${TOKEN} ${TOKEN}`, [TOKEN])).toBe(`${TITLE_TOKEN_PLACEHOLDER} ${TITLE_TOKEN_PLACEHOLDER}`)
    expect(hideTokensInTitle(TOKEN.slice(0, 14), [TOKEN])).toBe(TITLE_TOKEN_PLACEHOLDER)
    expect(hideTokensInTitle(`看 ${TOKEN.slice(0, 8)}`, [TOKEN])).toBe(`看 ${TITLE_TOKEN_PLACEHOLDER}`)
    expect(hideTokensInTitle(`${TOKEN} 和 other-token-9999`, [TOKEN, 'other-token-9999'])).toBe(`${TITLE_TOKEN_PLACEHOLDER} 和 ${TITLE_TOKEN_PLACEHOLDER}`)
  })

  it('leaves a title that holds no token, or only a part too short to be one, as it is', () => {
    expect(hideTokensInTitle('剧变令牌', [TOKEN])).toBeUndefined()
    expect(hideTokensInTitle(`看 ${TOKEN.slice(0, 7)}`, [TOKEN])).toBeUndefined()
    expect(hideTokensInTitle(`看 ${TOKEN}`, [])).toBeUndefined()
    expect(hideTokensInTitle(TITLE_TOKEN_PLACEHOLDER, [TOKEN])).toBeUndefined()
  })
})

describe('connector token text', () => {
  it('normalizes a token as the gateway stores it and shows the tail only of a long token', () => {
    expect(normalizeConnectorToken(`  bearer   ${TOKEN};;  `)).toBe(TOKEN)
    expect(connectorTokenTail(TOKEN)).toBe('1234')
    expect(connectorTokenTail('eleven-char')).toBeUndefined()
  })

  it('finds a token as written and as a JSON string carries it', () => {
    expect(holdsConnectorToken(`x ${TOKEN} y`, TOKEN)).toBe(true)
    expect(holdsConnectorToken(JSON.stringify({ text: 'a"b\\c-token' }), 'a"b\\c-token')).toBe(true)
    expect(holdsConnectorToken('nothing here', TOKEN)).toBe(false)
  })

  it('names every connector, an unknown connector plainly, and leaves out the tail of a short token', () => {
    expect(MUSE_CONNECTORS.map(id => CONNECTOR_NAMES[id])).toEqual(['消耗', '剧壳', '剧变账号令牌', '剧变对账令牌'])
    expect(connectorTokenPlaceholder('github', TOKEN)).toBe('[连接器 token，尾号 1234，已从对话中隐去]')
    expect(connectorTokenPlaceholder('jubian-billing', 'short-01')).toBe('[剧变对账令牌，已从对话中隐去]')
    expect(connectorTokenPlaceholder('jubian', TOKEN)).toBe('[剧变账号令牌，尾号 1234，已从对话中隐去]')
  })
})
