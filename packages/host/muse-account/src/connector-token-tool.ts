/**
 * Store a connector token only on a Host explicitly configured for its owner's own Session.
 * Legacy card metadata is read-only. Neither restored cards nor unsupported actions can trigger a save.
 *
 * After a `save` call carries a token, the token leaves the conversation: a `muse-account/connector-token-masked` event
 * hides it in every message already on the surface, so later model requests carry a placeholder instead, and this Host
 * refuses any other tool call whose arguments hold it. A Session title that holds the token, which the first message can
 * leave there, is logged again with the token hidden.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  CONNECTOR_NAMES, CONNECTOR_TOKEN_TOOL, connectorTokenOfArguments, connectorTokenTail, hideTokensInTitle, holdsConnectorToken,
  MIN_CONNECTOR_TOKEN_LENGTH, MUSE_CONNECTORS, normalizeConnectorToken, type MuseConnectorId,
} from '@deepseek-ai/dsh-muse-connector-token-mask'
import type { SessionTitleEventData } from '@deepseek-ai/dsh-session-title'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { connectorCardProjection } from './connector-card.ts'
import { MuseConnectorError, type MuseConnectorClient, type MuseConnectorFailure } from './connectors.ts'
import { turnOf } from './console-tools.ts'
import type { MuseJubianConsoleSync } from './jubian-console-sync.ts'

/** Where each token is stored. */
export interface MuseConnectorTokenOptions {
  /** Gateway calls with this computer's Muse login. */
  readonly client: Pick<MuseConnectorClient, 'saveToken'>
  /**
   * This computer's 剧变 credential and its copy to the gateway; without it the 剧变 account token goes straight to the
   * gateway like the others.
   */
  readonly jubian?: { readonly tokenRef: string; readonly copy: Pick<MuseJubianConsoleSync, 'latest'> }
}

/** What storing one token did; it never holds the token. */
type ConnectorTokenStored =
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
type ConnectorTokenStore = (connector: MuseConnectorId, token: string, user: number | undefined) => Promise<ConnectorTokenStored>

/** The longest token stored. */
const MAX_CONNECTOR_TOKEN_LENGTH = 8192
/** The largest 剧变 user id of a `jubian-billing` token. */
const MAX_BILLING_USER = 2_147_483_647
const UNSAFE_TOKEN_CHARACTER = /[\s\x00-\x08\x0e-\x1f\x7f]/u

/**
 * Why a normalized token, or the 剧变 user id that goes with it, cannot be stored.
 * @param connector - The connector.
 * @param token - The normalized token.
 * @param user - The 剧变 user id; read only for `jubian-billing`.
 * @returns `invalid-token`, `invalid-user`, or undefined when both are acceptable.
 */
function connectorTokenRefusal(connector: MuseConnectorId, token: string, user: number | undefined): 'invalid-token' | 'invalid-user' | undefined {
  if (token.length < MIN_CONNECTOR_TOKEN_LENGTH || token.length > MAX_CONNECTOR_TOKEN_LENGTH || UNSAFE_TOKEN_CHARACTER.test(token)) return 'invalid-token'
  if (connector === 'jubian-billing' && (user === undefined || !Number.isInteger(user) || user < 1 || user > MAX_BILLING_USER)) return 'invalid-user'
  return undefined
}

/** What a refused tool call answers; it holds no token. */
export const CONNECTOR_TOKEN_REFUSED = '不能把连接器 token 写进文件、知识库、记忆、技能、消息或别的工具里；它已经用 muse_connector_token 存好了，用 token 的工具会从网关取。'
/** What a connector tool adds to its guidance for a missing or expired token when this tool is offered. */
export const TOKEN_IN_CHAT = '请用户到个人空间打开连接器网页更新令牌，不要让用户在对话里粘贴 token。只有本人已经主动提供并明确要求保存时，才能用 muse_connector_token 的 save。提醒一次原文已发给模型提供方并留在日志中，必要时更换令牌。'
const NO_REPEAT = '不要在回复里复述 token。'

const SAVE_FAILURES: Readonly<Record<MuseConnectorFailure, string>> = {
  'sign-in-required': '这台电脑还没登录 Muse，或登录已失效。请用户登录 Muse 后到个人空间的连接器网页更新。',
  'not-configured': '服务器上还没开这个连接器。请用户找管理员。',
  'rate-limited': '一分钟内存得太多了，等一分钟再试。',
  'invalid-input': '服务器说这个 token 的格式不对。请用户确认复制的是完整的 token。',
  'invalid-response': '服务器的回答认不出来，不能确认存上了没有。请用户到个人空间的连接器网页核对。',
  timeout: '服务器没有及时回答，不能确认存上了没有。请用户到个人空间的连接器网页核对。',
  unavailable: '暂时连不上服务器。稍后再试。',
  'not-found': '服务器上没有这个连接器。',
  'not-connected': '服务器没有存。稍后再试。',
  expired: '服务器没有存。稍后再试。',
  'upstream-failed': '服务器没有存。稍后再试。',
  forbidden: '服务器没有存。稍后再试。',
  'create-uncertain': '服务器没有存。稍后再试。',
  exam: '服务器没有存。稍后再试。',
}

const failureText = (code: string): string => (Object.hasOwn(SAVE_FAILURES, code) ? SAVE_FAILURES[code as MuseConnectorFailure] : code)
const notSaved = (code: string, message: string) => ({ state: 'not-saved' as const, code, message: `${message}${NO_REPEAT}` })


/** The tool result for one stored token: the connector, what storing it found and the tail, without the token. */
function storedResult(connector: MuseConnectorId, token: string, stored: ConnectorTokenStored) {
  const tail = connectorTokenTail(token)
  const here = tail === undefined ? {} : { tail }
  const end = tail === undefined ? '。' : `，尾号 ${tail}。`
  const name = CONNECTOR_NAMES[connector]
  if (stored.state === 'saved') {
    const message = stored.status === 'ready' ? `${name}：已连接${end}`
      : stored.status === 'expired' ? `${name}：存上了，但${stored.reason ?? '对方说 token 无效或已过期'}${end}请用户到个人空间的连接器网页更新令牌。`
        : `${name}：存上了，但${stored.reason ?? '测试时连不上对方服务，稍后会再试'}${end}`
    return { state: 'saved' as const, connector, status: stored.status, ...here, ...stored.reason === undefined ? {} : { reason: stored.reason },
      message: message + NO_REPEAT }
  }
  if (stored.state === 'not-saved') {
    if (stored.code === 'local-store-failed') return notSaved(stored.code, `${name}：没存上，这台电脑的凭据存储出错了。`)
    if (stored.code === 'owner-only') return notSaved(stored.code, `只有主人能存${CONNECTOR_NAMES['jubian-billing']}，没存。`)
    return notSaved(stored.code, `${name}：没存上。${failureText(stored.code)}${stored.reason === undefined ? '' : `服务器说：「${stored.reason}」。`}`)
  }
  switch (stored.gateway) {
    case 'signed-out': return { state: 'saved-here' as const, connector, ...here, message: `${name}：已存到这台电脑，Muse 登录后再存到服务器${end}${NO_REPEAT}` }
    case 'failed': return { state: 'saved-here' as const, connector, ...here, ...stored.code === undefined ? {} : { code: stored.code },
      message: `${name}：已存到这台电脑，但没能存到服务器上：${(stored.reason ?? failureText(stored.code ?? 'unavailable')).replace(/。$/u, '')}${end}${NO_REPEAT}` }
    case 'idle': return { state: 'saved-here' as const, connector, ...here, message: `${name}：已存到这台电脑${end}${NO_REPEAT}` }
  }
}

/** The tokens of `muse_connector_token` calls in the newest assistant message, which may run beside other calls of it. */
function tokensOfNewestCalls(session: Session): string[] {
  const newest = session.deriveMessages().findLast(message => message.role === 'assistant')
  const tokens: string[] = []
  for (const block of newest?.content ?? []) {
    if (block.type !== 'tool-call' || block.name !== CONNECTOR_TOKEN_TOOL) continue
    const call = connectorTokenOfArguments(block.arguments)
    if (call !== undefined) tokens.push(call.token)
  }
  return tokens
}

/** Whether a call is a model's own `muse_connector_token` call on the Session's surface, not one nested in another. */
function ownCall(session: Session, callId: ToolCallId): boolean {
  return session.deriveMessages().some(message => message.role === 'assistant'
    && message.content.some(block => block.type === 'tool-call' && block.id === callId && block.name === CONNECTOR_TOKEN_TOOL))
}

/**
 * Store tokens in the person's own account: the 剧变 account token in this computer's credential when one is configured,
 * every other token through the gateway.
 * @param ctx - Context whose `credentials` service holds the 剧变 token.
 * @param options - The gateway calls and this computer's 剧变 credential.
 * @returns The store for the explicitly enabled owner-only save action.
 */
function connectorTokenStore(ctx: Context, options: MuseConnectorTokenOptions): ConnectorTokenStore {
  return async (connector, token, user) => {
    const jubian = options.jubian
    if (connector === 'jubian' && jubian !== undefined) {
      const credentials = ctx.get('credentials')
      try {
        if (credentials === undefined) throw new Error('credentials service missing')
        await credentials.set(credentialRef(jubian.tokenRef), token)
      } catch (_error) {
        // The store's error text may quote the value, so only the fact that it failed is reported.
        return { state: 'not-saved', code: 'local-store-failed' }
      }
      const copy = await jubian.copy.latest()
      switch (copy.state) {
        case 'saved': return { state: 'saved', status: copy.connector, ...copy.reason === undefined ? {} : { reason: copy.reason } }
        case 'signed-out': return { state: 'saved-here', gateway: 'signed-out' }
        case 'failed': return { state: 'saved-here', gateway: 'failed', code: copy.code, ...copy.reason === undefined ? {} : { reason: copy.reason } }
        case 'idle': return { state: 'saved-here', gateway: 'idle' }
      }
    }
    try {
      const value = await options.client.saveToken(connector, token, user)
      return { state: 'saved', status: value.state, ...value.reason == null ? {} : { reason: value.reason } }
    } catch (error) {
      const code: MuseConnectorFailure = error instanceof MuseConnectorError ? error.code : 'unavailable'
      if (connector === 'jubian-billing' && code === 'not-found') return { state: 'not-saved', code: 'owner-only' }
      return { state: 'not-saved', code, ...error instanceof MuseConnectorError && error.reason !== undefined ? { reason: error.reason } : {} }
    }
  }
}

/**
 * Mount the opt-in owner save tool, token leak prevention and read-only historical projection.
 * @param ctx - Host context with the tool registry and Session projections.
 * @param options - Gateway and optional local credential store for this Host.
 */
export async function mountMuseConnectorTokenTool(ctx: Context, options: MuseConnectorTokenOptions): Promise<void> {
  const store = connectorTokenStore(ctx, options)
  await ctx.sessionProjections.register(connectorCardProjection)
  // Tokens this Host received in each Session. After a restart the masking events have already hidden them from every
  // later request, so a model can carry one only when someone sends it again, which reaches this tool first.
  const received = new WeakMap<Session, Set<string>>()
  // The newest title each Session accepted. A title cut from a first message that starts with a token holds the token, and
  // no masking event reaches it: the title is log-only.
  const titles = new WeakMap<Session, SessionTitleEventData>()

  // Append the newest title again with the received tokens hidden, when it holds one.
  const hideInTitle = (session: Session): void => {
    const title = titles.get(session)
    const hidden = title === undefined ? undefined : hideTokensInTitle(title.title, received.get(session) ?? [])
    if (title !== undefined && hidden !== undefined) session.append('session/title', { ...title, title: hidden })
  }

  const hide = (exec: ToolExecution, token: string): void => {
    const session = exec.agent?.session
    if (session === undefined) return
    const tokens = received.get(session) ?? new Set<string>()
    tokens.add(token)
    received.set(session, tokens)
    // A call a `run_code` program made (it has a parent) is on the surface only inside that program's arguments; the log
    // records it in a dispatch event that precedes the call. Any other call that is not the model's own has no record to hide.
    if (exec.parent !== undefined || ownCall(session, exec.callId)) session.append('muse-account/connector-token-masked', { callId: exec.callId })
    hideInTitle(session)
  }

  ctx.on('session/event', (session, event) => {
    if (event.type !== 'session/title') return
    titles.set(session, event.data)
    if (hideTokensInTitle(event.data.title, received.get(session) ?? []) === undefined) return
    // An observer cannot append while the event is published, and the Session may be gone by then.
    queueMicrotask(() => {
      try { hideInTitle(session) } catch (error) { ctx.logger.warn(`session "${session.id}": hiding a connector token in the title failed: ${error instanceof Error ? error.name : 'error'}`) }
    })
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    const session = exec.agent?.session
    if (exec.name === CONNECTOR_TOKEN_TOOL || session === undefined) return await next()
    const tokens = [...received.get(session) ?? [], ...tokensOfNewestCalls(session)]
    if (tokens.length === 0) return await next()
    const args = JSON.stringify(exec.arguments)
    if (!tokens.some(token => holdsConnectorToken(args, token))) return await next()
    return { kind: 'deny', reason: CONNECTOR_TOKEN_REFUSED }
  })

  ctx.tools.register(defineTool({
    name: CONNECTOR_TOKEN_TOOL, deferLoading: true,
    description: '只为当前登录的本人保存已主动提供的连接器 token。'
      + 'nexus 指消耗，drama-shell 指剧壳，jubian 指剧变账号，jubian-billing 指剧变对账，后者限主人并须填剧变用户 ID。'
      + '网关会测试并保存令牌，返回状态和尾号。不要在回复里复述 token。' + TOKEN_IN_CHAT,
    parameters: {
      action: { type: 'string', enum: ['save'], required: true, description: 'save 保存本人已主动提供的 token。' },
      connector: { type: 'string', enum: MUSE_CONNECTORS, required: true, description: '哪个连接器。' },
      token: { type: 'string', description: '保存所需的原始 token。不要在对话里索要。' },
      user: { type: 'integer', description: `剧变用户 ID，1 到 ${MAX_BILLING_USER}，仅 jubian-billing 需要。` },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: CONNECTOR_NAMES[args.connector], kind: 'execute' }),
    async execute(args, exec) {
      const connector = args.connector
      // Restored calls and direct callers may bypass the current tool schema.
      const action: string = args.action
      if (action !== 'save' || args.token === undefined) {
        return notSaved('invalid-input', '没有保存令牌。请到个人空间打开连接器网页更新。')
      }
      const token = normalizeConnectorToken(args.token)
      if (token.length >= MIN_CONNECTOR_TOKEN_LENGTH) hide(exec, token)
      const refusal = connectorTokenRefusal(connector, token, args.user)
      if (refusal === 'invalid-token') {
        return notSaved('invalid-input', `${CONNECTOR_NAMES[connector]}：没存。这不像一个完整的 token（要 ${MIN_CONNECTOR_TOKEN_LENGTH} 到 ${MAX_CONNECTOR_TOKEN_LENGTH} 个字符，中间不能有空格或换行）。`)
      }
      if (refusal === 'invalid-user') {
        return notSaved('invalid-input', `${CONNECTOR_NAMES['jubian-billing']}：没存。要同时填剧变用户 ID（1 到 ${MAX_BILLING_USER} 的整数），请问用户。`)
      }
      if (turnOf(ctx, exec) !== 'owner') {
        return notSaved('not-owner', '没存：这里只能存这台电脑登录的人自己在 Muse 里发的 token。请本人在个人空间的连接器网页更新令牌。')
      }
      return storedResult(connector, token, await store(connector, token, connector === 'jubian-billing' ? args.user : undefined))
    },
  }))
}
