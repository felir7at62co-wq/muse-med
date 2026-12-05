/**
 * The durable decision that hides one connector token from every later model request: the `muse-account/connector-token-masked`
 * Session event and its pure message projection. The event names only the `muse_connector_token` call that carried the
 * token; the projection reads the token from that call's own arguments in the log and replaces it, in every message on
 * the surface at that point, with a placeholder naming the connector and the token's last four characters. Messages
 * keep their identity and the original events stay unchanged. The module is browser-safe, so detached readers assemble
 * the same projection.
 */

import type { ContentBlock, Message, ToolCallId } from '@deepseek-ai/dsh-llm'
import { deriveEventMessage, type SessionMessageProjection } from '@deepseek-ai/dsh-session/surface'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'

/**
 * Connectors the gateway keeps a token for: 消耗 (`nexus`), 剧壳 (`drama-shell`), the person's 剧变 account token
 * (`jubian`) and the owner's 剧变 billing token (`jubian-billing`), which the gateway lists and stores only for the owner.
 */
export const MUSE_CONNECTORS = ['nexus', 'drama-shell', 'jubian', 'jubian-billing'] as const
/** One connector id. */
export type MuseConnectorId = typeof MUSE_CONNECTORS[number]

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Hide the token of one `muse_connector_token` call in every message on the surface before this event: user text,
     * reasoning, assistant text and tool-call arguments, including that call's own. The named call is an assistant
     * tool call on the current surface whose arguments hold a `token` of at least eight characters after the gateway's
     * normalization. Later messages are not changed.
     * @messageProjection
     */
    'muse-account/connector-token-masked': {
      /** The `muse_connector_token` call whose `token` argument is hidden. */
      callId: ToolCallId
    }
  }
}

/** The tool whose `token` argument a masking event hides. */
export const CONNECTOR_TOKEN_TOOL = 'muse_connector_token'
/** Shortest token the tool accepts and hides; a shorter string would also replace ordinary words. */
export const MIN_CONNECTOR_TOKEN_LENGTH = 8
/** Shortest token whose last four characters are shown, so a short token is not half disclosed. */
const MIN_TAIL_TOKEN_LENGTH = 12

/** Each connector's name in Chinese, as the console's connector page shows it. */
export const CONNECTOR_NAMES: Readonly<Record<MuseConnectorId, string>> = {
  nexus: '消耗', 'drama-shell': '剧壳', jubian: '剧变账号令牌', 'jubian-billing': '剧变对账令牌',
}
// What a placeholder calls the hidden value.
const TOKEN_LABELS: Readonly<Record<MuseConnectorId, string>> = {
  nexus: '消耗 token', 'drama-shell': '剧壳 token', jubian: '剧变账号令牌', 'jubian-billing': '剧变对账令牌',
}

/**
 * The token as the gateway stores it: surrounding blanks, a leading `Bearer ` and trailing semicolons removed.
 * @param raw - The value as the person sent it.
 * @returns The token the gateway receives and the masking hides.
 */
export function normalizeConnectorToken(raw: string): string {
  return raw.trim().replace(/^Bearer\s+/iu, '').replace(/;+$/u, '')
}

/**
 * The last four characters of a token of at least twelve, which results and placeholders show.
 * @param token - A normalized token.
 * @returns The tail, or undefined for a shorter token.
 */
export function connectorTokenTail(token: string): string | undefined {
  return token.length >= MIN_TAIL_TOKEN_LENGTH ? token.slice(-4) : undefined
}

/**
 * Whether a value is one of the gateway's connector ids.
 * @param value - A value from tool arguments.
 * @returns True for `nexus`, `drama-shell`, `jubian` and `jubian-billing`.
 */
function isMuseConnectorId(value: unknown): value is MuseConnectorId {
  return typeof value === 'string' && (MUSE_CONNECTORS as readonly string[]).includes(value)
}

/**
 * The text that stands where a hidden token was.
 * @param connector - The connector the call named, or any other value for an unnamed one.
 * @param token - The normalized token.
 * @returns The placeholder, without the token.
 */
export function connectorTokenPlaceholder(connector: unknown, token: string): string {
  const tail = connectorTokenTail(token)
  return `[${isMuseConnectorId(connector) ? TOKEN_LABELS[connector] : '连接器 token'}${tail === undefined ? '' : `，尾号 ${tail}`}，已从对话中隐去]`
}

/**
 * The token of one `muse_connector_token` call's raw arguments.
 * @param raw - The call's arguments as the model wrote them.
 * @returns The connector named and the normalized token, or undefined when the arguments hold no token to hide.
 */
export function connectorTokenOfArguments(raw: string): { readonly connector: unknown; readonly token: string } | undefined {
  let args: unknown
  try { args = JSON.parse(raw) } catch (_error) { return undefined /* Unparsable arguments carry no token the tool used. */ }
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return undefined
  const { connector, token } = args as { readonly connector?: unknown; readonly token?: unknown }
  if (typeof token !== 'string') return undefined
  const normalized = normalizeConnectorToken(token)
  return normalized.length < MIN_CONNECTOR_TOKEN_LENGTH ? undefined : { connector, token: normalized }
}

/**
 * Whether a text holds a token, as written or as it reads inside a JSON string.
 * @param text - Text to search, such as serialized tool arguments.
 * @param token - A normalized token.
 * @returns True when either form occurs.
 */
export function holdsConnectorToken(text: string, token: string): boolean {
  return text.includes(token) || text.includes(JSON.stringify(token).slice(1, -1))
}

// Replace both the plain token and its JSON-escaped form, which tool-call arguments carry.
const replaced = (text: string, token: string, placeholder: string): string =>
  text.split(JSON.stringify(token).slice(1, -1)).join(placeholder).split(token).join(placeholder)

/** Hide the token in one message's text, reasoning and tool-call arguments; the same message when it holds none. */
function maskMessage(message: Message, token: string, placeholder: string): Message {
  const content = message.content.map((block): ContentBlock => {
    switch (block.type) {
      case 'text':
      case 'reasoning': {
        const text = replaced(block.text, token, placeholder)
        return text === block.text ? block : { ...block, text }
      }
      case 'tool-call': {
        const args = replaced(block.arguments, token, placeholder)
        return args === block.arguments ? block : { ...block, arguments: args }
      }
      default:
        // Images, files and tool-list changes carry no text a person typed.
        return block
    }
  })
  return content.every((block, index) => block === message.content[index]) ? message : deepFreeze({ ...message, content })
}

/** Atomic validation and reconstruction shared by live Sessions and detached replay. */
export const connectorTokenMaskProjection: SessionMessageProjection<'muse-account/connector-token-masked'> = {
  type: 'muse-account/connector-token-masked',
  project(event, context) {
    const data: unknown = event.data
    if (typeof data !== 'object' || data === null || Array.isArray(data) || Object.keys(data).length !== 1
      || typeof (data as { callId?: unknown }).callId !== 'string' || (data as { callId: string }).callId === '') {
      throw new Error('muse-account/connector-token-masked: data must contain only a nonempty callId')
    }
    const callId = (data as { callId: string }).callId
    const current = new Map<SessionSeq, Message>()
    for (const seq of context.nodes) {
      const source = context.events[seq - context.baseSeq]
      if (source === undefined) throw new Error(`muse-account/connector-token-masked: surface node ${seq} is outside the event window`)
      const message = deriveEventMessage(source, context.messages)
      if (message !== null) current.set(seq, message)
    }
    let call: { readonly connector: unknown; readonly token: string } | undefined
    for (const message of current.values()) {
      if (message.role !== 'assistant') continue
      for (const block of message.content) {
        if (block.type === 'tool-call' && block.id === callId && block.name === CONNECTOR_TOKEN_TOOL) call = connectorTokenOfArguments(block.arguments)
      }
    }
    if (call === undefined) throw new Error(`muse-account/connector-token-masked: no ${CONNECTOR_TOKEN_TOOL} call ${callId} with a token is on the surface`)
    const placeholder = connectorTokenPlaceholder(call.connector, call.token)
    const messages = new Map<SessionSeq, Message>()
    for (const [seq, message] of current) {
      const masked = maskMessage(message, call.token, placeholder)
      if (masked !== message) messages.set(seq, masked)
    }
    return messages
  },
}
