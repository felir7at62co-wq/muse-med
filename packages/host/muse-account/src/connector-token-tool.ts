/**
 * `muse_connector_token`: a connector token stored in the person's own Muse account through the gateway, which tests it
 * first and keeps it encrypted. Its `save` action stores a token the person sent in the conversation; its `card` action
 * shows a fill-in card whose token goes to the gateway without passing the model. Only the person's own typing in this
 * Muse is served, with the Muse login of this computer; the 剧变 account token is written to this computer's 剧变
 * credential when one is configured, which the copy to the gateway then stores. Results name the connector, the state
 * the gateway's test found and the token's last four characters, never the token.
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
import {
  CONNECTOR_CARD_KIND, connectorCardSentence, connectorTokenHowTo, connectorTokenRefusal, MAX_BILLING_USER, MAX_CONNECTOR_TOKEN_LENGTH,
  mountMuseConnectorCards, type ConnectorTokenStore, type ConnectorTokenStored, type MuseConnectorCards,
} from './connector-card.ts'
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

/** What a refused tool call answers; it holds no token. */
export const CONNECTOR_TOKEN_REFUSED = '不能把连接器 token 写进文件、知识库、记忆、技能、消息或别的工具里；它已经用 muse_connector_token 存好了，用 token 的工具会从网关取。'
/** What a connector tool adds to its guidance for a missing or expired token when this tool is offered. */
export const TOKEN_IN_CHAT = '要用户填 token 时，用 muse_connector_token 的 card 在对话里给用户出一张填写卡，并告诉用户别把 token 贴在对话里：贴了会先发给模型提供方，日志里也留着原文。用户已经贴了，才用 save 存，存完提醒一句：这个 token 在对话里出现过，必要时去换一个；只提醒这一次，不用以后再提。'
const NO_REPEAT = '不要在回复里复述 token。'

const SAVE_FAILURES: Readonly<Record<MuseConnectorFailure, string>> = {
  'sign-in-required': '这台电脑还没登录 Muse，或登录已失效。请用户先在设置里登录 Muse，再发一次。',
  'not-configured': '服务器上还没开这个连接器。请用户找管理员。',
  'rate-limited': '一分钟内存得太多了，等一分钟再试。',
  'invalid-input': '服务器说这个 token 的格式不对。请用户确认复制的是完整的 token。',
  'invalid-response': '服务器的回答认不出来，不能确认存上了没有。请用户到 设置 → 连接 → 连接器 看一眼。',
  timeout: '服务器没有及时回答，不能确认存上了没有。请用户到 设置 → 连接 → 连接器 看一眼。',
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
const noCard = (code: string, message: string) => ({ state: 'no-card' as const, code, message })

/** The tool result for one stored token: the connector, what storing it found and the tail, without the token. */
function storedResult(connector: MuseConnectorId, token: string, stored: ConnectorTokenStored) {
  const tail = connectorTokenTail(token)
  const here = tail === undefined ? {} : { tail }
  const end = tail === undefined ? '。' : `，尾号 ${tail}。`
  const name = CONNECTOR_NAMES[connector]
  if (stored.state === 'saved') {
    return { state: 'saved' as const, connector, status: stored.status, ...here, ...stored.reason === undefined ? {} : { reason: stored.reason },
      message: `${connectorCardSentence({ connector, status: stored.status, reason: stored.reason, tail })}${NO_REPEAT}` }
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
 * @returns The store shared by the conversation and the fill-in cards.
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
 * Register `muse_connector_token`, the fill-in cards it shows, and the refusal of other tool calls that carry a token it
 * received.
 * @param ctx - Context with the tool registry and `sessionProjections`; `credentials` is read for the 剧变 token and
 *   `museSpend` for who asked.
 * @param options - The gateway calls and this computer's 剧变 credential.
 * @returns The save that the fill-in card's Remote uses.
 */
export async function mountMuseConnectorTokenTool(ctx: Context, options: MuseConnectorTokenOptions): Promise<MuseConnectorCards> {
  const store = connectorTokenStore(ctx, options)
  const cards = await mountMuseConnectorCards(ctx, store)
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

  const showCard = (connector: MuseConnectorId, exec: ToolExecution) => {
    if (turnOf(ctx, exec) !== 'owner') {
      return noCard('not-owner', '没出卡：填写卡只给这台电脑登录的人自己在 Muse 里用。请要填 token 的人在自己的 Muse 里填。')
    }
    const session = exec.agent?.session
    if (session === undefined || session.header.origin === 'subagent' || !ownCall(session, exec.callId)) {
      return noCard('not-shown', '没出卡：只有你在对话里直接调用时，卡片才会出现在用户面前。')
    }
    return { state: 'card' as const, connector, card: { kind: CONNECTOR_CARD_KIND, connector },
      message: `已经在对话里给用户出了一张${CONNECTOR_NAMES[connector]}填写卡。请用户在卡片里填，别把 token 贴在对话里；填的 token 不经过你，直接存进网关，存好后会告诉你结果。${connectorTokenHowTo(connector)}` }
  }

  ctx.tools.register(defineTool({
    name: CONNECTOR_TOKEN_TOOL, deferLoading: true,
    description: '存连接器 token，或者给用户出一张填写卡。'
      + 'connector：nexus 是「消耗」，drama-shell 是「剧壳」，jubian 是「剧变账号令牌」，jubian-billing 是「剧变对账令牌」（只有主人能存，要同时有剧变用户 ID）。'
      + 'action=save：只在用户已经把 token 贴在对话里时用，把它存进这个人自己的 Muse 账号，token 照抄用户发来的值，jubian-billing 同时填 user；贴出来的原文已经发给了模型提供方，日志里也留着，存完提醒一句：这个 token 在对话里出现过，必要时去换一个；只提醒这一次，不用以后再提。'
      + '网关先拿它测一次，测出什么结果都存下；返回连接器名、测试结果和尾号。存完以后对话里的这个值会被隐去，别的工具参数里出现它会被拒绝。'
      + 'action=card：不填 token，在对话里给用户出一张填写卡，用户填的 token 不经过你，直接存进网关，存好后会告诉你结果。要用户给 token 时优先出卡，并告诉用户别把 token 贴在对话里。'
      + '用户要填、要换 token，或者别的工具说连接器没填、已过期时出卡；快到期了不出卡。'
      + '只为这台电脑登录的人自己在 Muse 里的对话存 token 或出卡。不要在回复里复述 token。',
    parameters: {
      action: { type: 'string', enum: ['save', 'card'], required: true, description: 'save 存用户发来的 token；card 给用户出填写卡。' },
      connector: { type: 'string', enum: MUSE_CONNECTORS, required: true, description: '哪个连接器。' },
      token: { type: 'string', description: 'save 时必填：用户发来的 token，原样照抄。card 不填。' },
      user: { type: 'integer', description: `剧变用户 ID，1 到 ${MAX_BILLING_USER}；只有 jubian-billing 的 save 要填。` },
    },
    output: {
      schema: { type: 'json' },
      // The card is for the person's screen; the model reads the result without it.
      render: (_args, value) => {
        if (typeof value !== 'object' || value === null || Array.isArray(value)) return [{ type: 'text', text: JSON.stringify(value) }]
        const { card: _card, ...result } = value
        return [{ type: 'text', text: JSON.stringify(result) }]
      },
      presentationMeta: (_args, value) => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value['card'] : undefined),
    },
    presentCall: args => ({ card: 'generic', title: CONNECTOR_NAMES[args.connector], kind: 'execute' }),
    async execute(args, exec) {
      const connector = args.connector
      if (args.action === 'card') return showCard(connector, exec)
      if (args.token === undefined) {
        return notSaved('invalid-input', `${CONNECTOR_NAMES[connector]}：没存。save 要带上用户发来的 token；要用户自己填，就用 card。`)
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
        return notSaved('not-owner', '没存：这里只能存这台电脑登录的人自己在 Muse 里发的 token。请发 token 的人在自己的 Muse 里填。')
      }
      return storedResult(connector, token, await store(connector, token, connector === 'jubian-billing' ? args.user : undefined))
    },
  }))
  return cards
}
