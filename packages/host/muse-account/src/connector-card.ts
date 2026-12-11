/**
 * Connector token fill-in cards. `muse_connector_token` shows a card with its `card` action; the person types the token
 * into it, and the card's Remote stores it the way a token sent in the conversation is stored. The token goes from the
 * person's screen to the gateway without entering the Session: the Session records the connector, what the gateway's
 * test found and the token's last four characters, and the next model step receives a notice that reports them. When
 * nothing is running, the save itself starts that step, so the work that waited for the token goes on without the person
 * typing anything.
 */

import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, type ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  CONNECTOR_NAMES, connectorTokenTail, MIN_CONNECTOR_TOKEN_LENGTH, MUSE_CONNECTORS, normalizeConnectorToken, type MuseConnectorId,
} from '@deepseek-ai/dsh-muse-connector-token-mask'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import { z } from 'zod'
import type { MuseConnectorCard, MuseConnectorCardFailure, MuseConnectorCardResult } from './types.ts'

/** The `kind` of the presentation metadata of a `muse_connector_token` result that shows a card. */
export const CONNECTOR_CARD_KIND = 'muse_connector_card'
/** Message source of the notice that reports saved cards. */
const NOTICE = 'muse-connector-card'
const NOTICE_SUMMARY = '用户在填写卡里存了连接器 token'
const NOTICE_PREAMBLE = '用户在填写卡里存了连接器 token。token 没有经过你：不要向用户要，也不要复述。'
/** The last paragraph of the notice that starts a turn of its own because nothing was running. */
const RESUME_TEXT = '之前要是有一步因为 token 没填或失效没做成，现在接着做，不用再问用户；上面说 token 还是不能用，就照实告诉用户。'
  + '没有要接着做的事，就简单说一句存好了。'

/** What storing one token did; it never holds the token. */
export type ConnectorTokenStored =
  | { readonly state: 'saved'; readonly status: 'ready' | 'expired' | 'failed'; readonly reason?: string }
  /** A 剧变 account token on this computer's credential; `gateway` says how its copy to the gateway went. */
  | { readonly state: 'saved-here'; readonly gateway: 'signed-out' | 'failed' | 'idle'; readonly code?: string; readonly reason?: string }
  | { readonly state: 'not-saved'; readonly code: string; readonly reason?: string }

/**
 * Store one normalized, validated token in the person's own account.
 * @param connector - The connector it belongs to.
 * @param token - The token.
 * @param user - The 剧变 user id of a `jubian-billing` token.
 * @returns What storing it did.
 */
export type ConnectorTokenStore = (connector: MuseConnectorId, token: string, user: number | undefined) => Promise<ConnectorTokenStored>

/** Saves a token from a fill-in card. */
export interface MuseConnectorCards {
  /**
   * Store the token typed into one open card of a live Session and record what the gateway's test found there. Calls
   * for the same card while one is running share its result; a card already saved answers with its saved state.
   * @param agent - The Session's live Agent.
   * @param callId - The `muse_connector_token` call that showed the card.
   * @param token - What the person typed.
   * @param user - The 剧变 user id; read only for `jubian-billing`.
   * @returns The card as it now reads, or why nothing was saved.
   */
  save(agent: Agent, callId: ToolCallId, token: string, user: number | undefined): Promise<MuseConnectorCardResult>
}

/** The longest token stored. */
export const MAX_CONNECTOR_TOKEN_LENGTH = 8192
/** The largest 剧变 user id of a `jubian-billing` token. */
export const MAX_BILLING_USER = 2_147_483_647
const UNSAFE_TOKEN_CHARACTER = /[\s\x00-\x08\x0e-\x1f\x7f]/u

/**
 * Why a normalized token, or the 剧变 user id that goes with it, cannot be stored.
 * @param connector - The connector.
 * @param token - The normalized token.
 * @param user - The 剧变 user id; read only for `jubian-billing`.
 * @returns `invalid-token`, `invalid-user`, or undefined when both are acceptable.
 */
export function connectorTokenRefusal(connector: MuseConnectorId, token: string, user: number | undefined): 'invalid-token' | 'invalid-user' | undefined {
  if (token.length < MIN_CONNECTOR_TOKEN_LENGTH || token.length > MAX_CONNECTOR_TOKEN_LENGTH || UNSAFE_TOKEN_CHARACTER.test(token)) return 'invalid-token'
  if (connector === 'jubian-billing' && (user === undefined || !Number.isInteger(user) || user < 1 || user > MAX_BILLING_USER)) return 'invalid-user'
  return undefined
}

/**
 * The connector of a `muse_connector_token` result that shows a card.
 * @param meta - The result's presentation metadata.
 * @returns The connector, or undefined when the result shows no card.
 */
export function connectorCardOf(meta: unknown): MuseConnectorId | undefined {
  if (typeof meta !== 'object' || meta === null || !('kind' in meta) || meta.kind !== CONNECTOR_CARD_KIND || !('connector' in meta)) return undefined
  const connector = meta.connector
  return MUSE_CONNECTORS.find(id => id === connector)
}

/** How the person gets a new 剧变 account token: it is the `Admin-Token` cookie of the browser's 剧变 sign-in. */
const JUBIAN_TOKEN_HOW_TO = '取令牌的办法：在浏览器里登录剧变，按 F12 打开开发者工具，到「应用程序」→「Cookie」里找到 Admin-Token，复制它的值；令牌会过期，过期后照同样的办法重新取。'

/**
 * How the person gets a new token, for the connectors where it is not obvious.
 * @param connector - The connector the token is for.
 * @returns A sentence to tell the person, or an empty string for a connector with nothing to add.
 */
export function connectorTokenHowTo(connector: MuseConnectorId): string {
  return connector === 'jubian' ? JUBIAN_TOKEN_HOW_TO : ''
}

/**
 * One sentence on a saved card, without the token.
 * @param card - The saved card.
 * @returns The connector, what saving found and the tail.
 */
export function connectorCardSentence(card: MuseConnectorCard): string {
  const name = CONNECTOR_NAMES[card.connector]
  const end = card.tail === undefined ? '。' : `，尾号 ${card.tail}。`
  switch (card.status) {
    case 'open': return `${name}：还没填。`
    case 'ready': return `${name}：已连接${end}`
    case 'expired': return `${name}：存上了，但${card.reason ?? '对方说 token 无效或已过期'}${end}请用户确认 token 对不对。${connectorTokenHowTo(card.connector)}`
    case 'failed': return `${name}：存上了，但${card.reason ?? '测试时连不上对方服务，稍后会再试'}${end}`
    case 'saved-here': return `${name}：已存到这台电脑，还没存到服务器上${card.reason === undefined ? '' : `：${card.reason.replace(/。$/u, '')}`}${end}`
  }
}

const cardSchema = z.object({
  connector: z.enum(MUSE_CONNECTORS),
  status: z.enum(['open', 'ready', 'expired', 'failed', 'saved-here']),
  reason: z.string().optional(),
  tail: z.string().optional(),
}).strict()
const viewSchema = z.object({ cards: z.record(z.string(), cardSchema) })
const stateSchema = z.object({
  view: viewSchema,
  /** Saved cards the model has not been told about, by call id, with the sequence number of their event. */
  pending: z.record(z.string(), z.number().int().nonnegative()),
})
const savedSchema = cardSchema.extend({ callId: z.string().min(1), status: z.enum(['ready', 'expired', 'failed', 'saved-here']) })

/** Fold state; `view` is also the Client wire value. */
export type ConnectorCardState = z.infer<typeof stateSchema>

const EMPTY: ConnectorCardState = { view: { cards: {} }, pending: {} }

/**
 * Cards from `muse_connector_token` results whose presentation metadata shows one, saved states from
 * `muse-account/connector-card` events, and the saved cards no notice has reported yet.
 */
export const connectorCardProjection: Omit<ProjectionDefinition<'museConnectorCards', ConnectorCardState>, 'wire'> & {
  readonly wire: NonNullable<ProjectionDefinition<'museConnectorCards', ConnectorCardState>['wire']>
} = {
  key: 'museConnectorCards', stateVersion: 1, stateSchema,
  init: () => EMPTY,
  apply: (state, event) => {
    switch (event.type) {
      case 'tool/result': {
        const connector = connectorCardOf(event.data.meta)
        const callId = event.data.message.toolCallId
        if (connector === undefined || event.data.message.isError === true || Object.hasOwn(state.view.cards, callId)) return state
        return { ...state, view: { cards: { ...state.view.cards, [callId]: { connector, status: 'open' } } } }
      }
      case 'muse-account/connector-card': {
        // A malformed record is skipped; throwing here would fail every later read of this Session.
        const saved = savedSchema.safeParse(event.data)
        if (!saved.success) return state
        const { callId, ...card } = saved.data
        return { view: { cards: { ...state.view.cards, [callId]: card } }, pending: { ...state.pending, [callId]: event.seq } }
      }
      case 'user/message': {
        if (event.data.source.kind !== NOTICE) return state
        const through = event.data.source.through
        const left = Object.entries(state.pending).filter(([, seq]) => seq > through)
        return left.length === Object.keys(state.pending).length ? state : { ...state, pending: Object.fromEntries(left) }
      }
      default:
        return state
    }
  },
  wire: { summary: false, viewSchema, view: state => state.view },
}

/** Map a store failure to what a card tells the person. */
function cardFailure(code: string): MuseConnectorCardFailure {
  switch (code) {
    case 'owner-only':
    case 'local-store-failed':
    case 'sign-in-required':
    case 'rate-limited':
    case 'not-configured':
      return code
    case 'invalid-input': return 'invalid-token'
    case 'not-found': return 'not-configured'
    case 'timeout':
    case 'invalid-response':
      return 'uncertain'
    default: return 'unavailable'
  }
}

/**
 * The notice of saved cards the model has not heard about yet.
 * @param state - The card projection of one Session.
 * @param close - A last paragraph, for a notice that starts a turn of its own.
 * @returns The notice, or undefined when every saved card was already reported.
 */
function savedCardsNotice(state: ConnectorCardState, close?: string): UserMessage | undefined {
  const pending = Object.entries(state.pending)
  if (pending.length === 0) return undefined
  const lines = pending.flatMap(([callId]) => {
    const card = Object.hasOwn(state.view.cards, callId) ? state.view.cards[callId] : undefined
    return card === undefined ? [] : [connectorCardSentence(card)]
  })
  return createUserMessage({
    source: { kind: NOTICE, through: SessionSeq(Math.max(...pending.map(([, seq]) => seq))), form: 'notice', summary: NOTICE_SUMMARY },
    content: [{ type: 'text', text: [NOTICE_PREAMBLE, ...lines, ...close === undefined ? [] : [close]].join('\n') }],
  })
}

/**
 * Register the card projection and the notice of saved cards before each model step.
 * @param ctx - Host context with `sessionProjections`.
 * @param store - Where a token is stored, shared with the conversation path.
 * @returns The save used by the card's Remote.
 */
export async function mountMuseConnectorCards(ctx: Context, store: ConnectorTokenStore): Promise<MuseConnectorCards> {
  const handle = await ctx.sessionProjections.register(connectorCardProjection)

  ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const notice = savedCardsNotice(handle.stateOf(agent.session))
    // A notice that started this turn is already among the step's messages; a card saved since then waits for the next step.
    if (notice === undefined || decision.messages.some(message => message.source.kind === NOTICE)) return decision
    return { ...decision, messages: [...decision.messages, notice] }
  }, { prepend: true })

  const save = async (agent: Agent, callId: ToolCallId, token: string, user: number | undefined): Promise<MuseConnectorCardResult> => {
    const cards = handle.stateOf(agent.session).view.cards
    const card = Object.hasOwn(cards, callId) ? cards[callId] : undefined
    if (card === undefined) return { status: 'not-saved', code: 'unknown-card' }
    if (card.status !== 'open') return { status: 'saved', card }
    const value = normalizeConnectorToken(token)
    const refusal = connectorTokenRefusal(card.connector, value, user)
    if (refusal !== undefined) return { status: 'not-saved', code: refusal }
    const stored = await store(card.connector, value, card.connector === 'jubian-billing' ? user : undefined)
    const reason = stored.reason === undefined ? {} : { reason: stored.reason }
    if (stored.state === 'not-saved') return { status: 'not-saved', code: cardFailure(stored.code), ...reason }
    const tail = connectorTokenTail(value)
    const saved = { connector: card.connector, status: stored.state === 'saved' ? stored.status : 'saved-here' as const,
      ...reason, ...tail === undefined ? {} : { tail } }
    agent.session.append('muse-account/connector-card', { callId, ...saved })
    // Nothing running: the notice itself starts the next turn and asks for the step that waited. Mid-turn, the notice
    // reaches the next step as it is.
    const notice = agent.status === 'idle' ? savedCardsNotice(handle.stateOf(agent.session), RESUME_TEXT) : undefined
    if (notice !== undefined) agent.followup(notice)
    return { status: 'saved', card: saved }
  }

  const running = new Map<string, Promise<MuseConnectorCardResult>>()
  return {
    save: (agent, callId, token, user) => {
      const key = JSON.stringify([agent.id, callId])
      const existing = running.get(key)
      if (existing !== undefined) return existing
      const operation = save(agent, callId, token, user).finally(() => { running.delete(key) })
      running.set(key, operation)
      return operation
    },
  }
}
