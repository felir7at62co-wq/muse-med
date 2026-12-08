import { Context } from '@deepseek-ai/cordis'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import { chatViewDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import {
  ConversationEventRegistry, ConversationNodeAssembler, type ConversationMatch, type ConversationNodeContext,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MuseConsoleCardRequest } from '@deepseek-ai/dsh-muse-account/types'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished } from 'vitest'
import { consoleCardDefinition, consoleCardRequest } from '../src/client/console-card-definition.ts'

const opening: SessionEvent[] = [
  { seq: SessionSeq(1), time: 1, type: 'turn/start', data: { turn: 1 } },
  { seq: SessionSeq(2), time: 2, type: 'step/start', data: { turn: 1, step: 1 } },
]

function replay(events: readonly SessionEvent[]) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const definitions = new ConversationEventRegistry(ctx)
  definitions.register(consoleCardDefinition)
  const assembler = new ConversationNodeAssembler(definitions, { entries: () => [chatViewDefinition] })
  assembler.replaceWindow([...opening, ...events].map(event => ({ type: 'event', event })), false)
  assembler.activateTarget('chat')
  const snapshot = assembler.snapshot('chat') as ChatSnapshot
  return snapshot.nodes.values().filter(node => node.kind === 'muse-console-card')
}

function nestedResult(): SessionEvent<'tool/ptc-dispatch'> {
  const rootCallId = 'run-code' as SessionEvent<'tool/ptc-dispatch'>['data']['rootCallId']
  return {
    seq: SessionSeq(3), time: 3, type: 'tool/ptc-dispatch',
    data: {
      rootCallId, parentCallId: rootCallId, subCallId: 'run-code:ptc:1' as typeof rootCallId,
      name: 'muse_console_card', arguments: { board: 'tasks', taskId: 4 }, isError: false, content: [],
      meta: { kind: 'muse-console-card', board: 'tasks', taskId: 4 },
    },
  }
}

it('projects a successful nested Console tool result using only its persisted request', () => {
  const nested = nestedResult()
  const failed = { ...nested, seq: SessionSeq(4), data: { ...nested.data, isError: true } }
  const foreign = { ...nested, seq: SessionSeq(5), data: { ...nested.data, name: 'other_tool' } }
  const malformed = { ...nested, seq: SessionSeq(6), data: { ...nested.data, meta: { kind: 'other-card' } } }
  const cards = replay([nested, failed, foreign, malformed])
  expect(cards).toHaveLength(1)
  expect(cards[0]).toMatchObject({ visibility: 'visible', groupTree: 'turn', anchorSeq: 3, data: { board: 'tasks', taskId: 4 } })
})

const nativeCall = (seq: number, name = 'muse_console_card'): SessionEvent<'tool/call'> => ({
  seq: SessionSeq(seq), time: seq, type: 'tool/call',
  data: { turn: 1, step: 1, callId: `call-${seq}` as SessionEvent<'tool/call'>['data']['callId'], name, arguments: '{}' },
})

function nativeResult(seq: number, call: SessionEvent<'tool/call'>, isError = false): SessionEvent<'tool/result'> {
  const { callId } = call.data
  return {
    type: 'tool/result', seq: SessionSeq(seq), time: seq, surfaceOp: 'append',
    data: { turn: 1, step: 1, meta: { kind: 'muse-console-card', board: 'projects', query: 'Lantern' },
      message: { id: `message-${seq}` as SessionEvent<'tool/result'>['data']['message']['id'], source: { kind: 'tool', callId },
        role: 'tool', toolCallId: callId, content: [], isError } },
  }
}

it('pairs native Console calls with accepted append-origin results only', () => {
  const pending = nativeCall(3)
  const failed = nativeCall(4)
  const replaced = nativeCall(6)
  const malformed = nativeCall(8)
  const foreign = nativeCall(10, 'other_tool')
  const success = nativeCall(12)
  const onlyForModel = { ...nativeResult(7, replaced), surfaceOp: { op: 'replace', startSeq: SessionSeq(3), endSeq: SessionSeq(3) } } as const
  const badResult = nativeResult(9, malformed)
  const cards = replay([pending, failed, nativeResult(5, failed, true), replaced, onlyForModel, malformed,
    { ...badResult, data: { ...badResult.data, meta: { kind: 'other-card' } } },
    foreign, nativeResult(11, foreign), success, nativeResult(13, success)])
  expect(cards).toHaveLength(1)
  expect(cards[0]).toMatchObject({ visibility: 'visible', groupTree: 'turn', anchorSeq: 13, data: { board: 'projects', query: 'Lantern' } })
})

it('preserves accepted data on unrelated reducer input and withholds views without matched evidence', () => {
  const state = { request: { board: 'tasks', taskId: 4 } as MuseConsoleCardRequest, seq: 3 }
  const context: ConversationNodeContext<typeof state> & { state: typeof state } = {
    state, key: 'card', kind: 'muse-console-card', id: 'card', matches: [], start: undefined, current: new Map(),
  }
  const location = { kind: 'unresolved' } as const
  const nested = nestedResult()
  const invalidStart = { ...nested, data: { ...nested.data, meta: null } }
  const nextNative = nativeResult(5, nativeCall(4))
  const missingMetadata = { ...nextNative, data: { ...nextNative.data, meta: null } }
  expect(consoleCardDefinition.start(context, { event: invalidStart, role: 'start', location }, { previous: () => undefined })).toBeNull()
  for (const event of [nativeCall(4), missingMetadata]) {
    const match: ConversationMatch = { event, role: 'update', location }
    expect(consoleCardDefinition.update(context, match)).toBe(state)
  }
  expect(consoleCardDefinition.buildViewNode?.(context)).toBeNull()
})

it.each(['tasks', 'candidates', 'scripts', 'projects', 'usage', 'quota', 'records', 'feedback'])(
  'decodes a board-only %s result', (board) => {
    expect(consoleCardRequest({ kind: 'muse-console-card', board })).toEqual({ board })
  },
)
