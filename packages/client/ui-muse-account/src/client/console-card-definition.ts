/** Publish a live Console card from the durable result of its read-only tool. */
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ConversationNodeDefinitionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { MuseConsoleCardRequest } from '@deepseek-ai/dsh-muse-account/types'
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface'
import type {} from '@deepseek-ai/dsh-tool-executor-ptc/types'

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {
    /** Console read request carried by a successful tool result. */
    'muse-console-card': MuseConsoleCardRequest
  }
}

/**
 * Validate the tool's durable presentation metadata before allowing a new Console read.
 * @param value - Recorded metadata independent of model-facing text.
 * @returns The allowed fields of a card request, or null for another or malformed result.
 */
export function consoleCardRequest(value: unknown): MuseConsoleCardRequest | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const { kind, board, taskId, query } = value as Record<string, unknown>
  if (kind !== 'muse-console-card') return null
  if (board !== 'tasks' && board !== 'candidates' && board !== 'scripts' && board !== 'projects'
    && board !== 'usage' && board !== 'quota' && board !== 'records' && board !== 'feedback') return null
  if (taskId !== undefined && (board !== 'tasks' || typeof taskId !== 'number' || !Number.isSafeInteger(taskId) || taskId < 1)) return null
  if (query !== undefined && (typeof query !== 'string' || query.trim() === '' || query.length > 120)) return null
  return { board, ...(taskId === undefined ? {} : { taskId }), ...(query === undefined ? {} : { query }) }
}

type ConsoleCardState = {
  readonly request: MuseConsoleCardRequest
  readonly seq: ChatNode<'muse-console-card'>['anchorSeq']
} | null

/** Expose successful native and PTC tool results outside the chat process disclosure. */
export const consoleCardDefinition: ConversationNodeDefinitionInput<ConsoleCardState> = {
  kind: 'muse-console-card',
  target: 'chat',
  match: {
    'tool/call': event => event.type === 'tool/call' && event.data.name === 'muse_console_card'
      ? { id: `${event.data.turn}:${event.data.callId}`, role: 'start' } : null,
    'tool/result': event => event.type === 'tool/result' && event.data.message.isError !== true
      && isAppendSurfaceEvent(event) && consoleCardRequest(event.data.meta) !== null
      ? { id: `${event.data.turn}:${event.data.message.source.callId}`, role: 'update' } : null,
    'tool/ptc-dispatch': event => event.type === 'tool/ptc-dispatch' && event.data.name === 'muse_console_card'
      && !event.data.isError && consoleCardRequest(event.data.meta) !== null
      ? { id: `ptc:${event.seq}`, role: 'start' } : null,
  },
  start: (_context, { event }) => {
    if (event.type !== 'tool/ptc-dispatch') return null
    const request = consoleCardRequest(event.data.meta)
    return request === null ? null : { request, seq: event.seq }
  },
  update: ({ state }, { event }) => {
    if (event.type !== 'tool/result') return state
    const request = consoleCardRequest(event.data.meta)
    return request === null ? state : { request, seq: event.seq }
  },
  buildViewNode: ({ key, id, matches, state }) => {
    const match = state == null ? undefined : matches.findLast(item => item.event.seq === state.seq)
    if (state == null || match === undefined) return null
    return { key, id, kind: 'muse-console-card', target: 'chat', anchorSeq: state.seq,
      location: match.location, groupTree: 'turn', visibility: 'visible', data: state.request } satisfies ChatNode<'muse-console-card'>
  },
}
