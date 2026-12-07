import { Context } from '@deepseek-ai/cordis'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import { chatViewDefinition } from '@deepseek-ai/dsh-client-ui-chat/src/client/conversation-nodes/chat-snapshot-builder.ts'
import { ConversationEventRegistry, ConversationNodeAssembler } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq, type SessionEvent } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished } from 'vitest'
import { consoleCardDefinition } from '../src/client/console-card-definition.ts'

it('projects a successful nested Console tool result using only its persisted request', () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const definitions = new ConversationEventRegistry(ctx)
  definitions.register(consoleCardDefinition)
  const assembler = new ConversationNodeAssembler(definitions, { entries: () => [chatViewDefinition] })
  const rootCallId = 'run-code' as SessionEvent<'tool/ptc-dispatch'>['data']['rootCallId']
  const nested: SessionEvent<'tool/ptc-dispatch'> = {
    seq: SessionSeq(3), time: 3, type: 'tool/ptc-dispatch',
    data: {
      rootCallId, parentCallId: rootCallId, subCallId: 'run-code:ptc:1' as typeof rootCallId,
      name: 'muse_console_card', arguments: { board: 'tasks', taskId: 4 }, isError: false, content: [],
      meta: { kind: 'muse-console-card', board: 'tasks', taskId: 4 },
    },
  }
  const turn: SessionEvent<'turn/start'> = { seq: SessionSeq(1), time: 1, type: 'turn/start', data: { turn: 1 } }
  const step: SessionEvent<'step/start'> = { seq: SessionSeq(2), time: 2, type: 'step/start', data: { turn: 1, step: 1 } }
  const failed = { ...nested, seq: SessionSeq(4), data: { ...nested.data, isError: true } }
  const foreign = { ...nested, seq: SessionSeq(5), data: { ...nested.data, name: 'other_tool' } }
  assembler.replaceWindow([turn, step, nested, failed, foreign].map(event => ({ type: 'event', event })), false)
  assembler.activateTarget('chat')
  const snapshot = assembler.snapshot('chat') as ChatSnapshot
  const cards = snapshot.nodes.values().filter(node => node.kind === 'muse-console-card')
  expect(cards).toHaveLength(1)
  expect(cards[0]).toMatchObject({ visibility: 'visible', groupTree: 'turn', anchorSeq: 3, data: { board: 'tasks', taskId: 4 } })
})
