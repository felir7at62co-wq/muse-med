/**
 * `muse_connector_token`: a connector token the person sent in a conversation, stored in their own Muse account through
 * the gateway, which tests it first and keeps it encrypted. Only the person's own typing in this Muse is stored, with the
 * Muse login of this computer; the 剧变 account token is written to this computer's 剧变 credential when one is
 * configured, which the copy to the gateway then stores. The result names the connector, the state the gateway's test
 * found and the token's last four characters, never the token.
 *
 * After a call carries a token, the token leaves the conversation: a `muse-account/connector-token-masked` event hides it in
 * every message already on the surface, so later model requests carry a placeholder instead, and this Host refuses any
 * other tool call whose arguments hold it.
 */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type { Session } from '@deepseek-ai/dsh-session'
import {
  CONNECTOR_NAMES, CONNECTOR_TOKEN_TOOL, connectorTokenOfArguments, connectorTokenTail, holdsConnectorToken,
  MIN_CONNECTOR_TOKEN_LENGTH, MUSE_CONNECTORS, normalizeConnectorToken, type MuseConnectorId,
} from '@deepseek-ai/dsh-muse-connector-token-mask'
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools'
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
export const TOKEN_IN_CHAT = '用户也可以直接在对话里把 token 发给你，用 muse_connector_token 存。'
const NO_REPEAT = '不要在回复里复述 token。'
const MAX_TOKEN_LENGTH = 8192
const MAX_BILLING_USER = 2_147_483_647

const SAVE_FAILURES: Readonly<Record<MuseConnectorFailure, string>> = {
  'sign-in-required': '这台电脑还没登录 Muse，或登录已失效。请用户先在设置里登录 Muse，再发一次。',
  'not-configured': '服务器上还没开这个连接器。请用户找管理员。',
  'rate-limited': '一分钟内存得太多了，等一分钟再试。',
  'invalid-input': '服务器说这个 token 的格式不对。请用户确认复制的是完整的 token。',
  'invalid-response': '服务器的回答认不出来，不能确认存上了没有。请用户到 设置 → 连接器 看一眼。',
  timeout: '服务器没有及时回答，不能确认存上了没有。请用户到 设置 → 连接器 看一眼。',
  unavailable: '暂时连不上服务器。稍后再试。',
  'not-found': '服务器上没有这个连接器。',
  'not-connected': '服务器没有存。稍后再试。',
  expired: '服务器没有存。稍后再试。',
  'upstream-failed': '服务器没有存。稍后再试。',
  forbidden: '服务器没有存。稍后再试。',
  'create-uncertain': '服务器没有存。稍后再试。',
  exam: '服务器没有存。稍后再试。',
}

type Outcome = { readonly status: 'ready' | 'expired' | 'failed'; readonly reason?: string }

/** One result sentence: the connector, what its test found and the tail, without the token. */
function savedMessage(connector: MuseConnectorId, token: string, outcome: Outcome): string {
  const tail = connectorTokenTail(token)
  const end = tail === undefined ? '。' : `，尾号 ${tail}。`
  switch (outcome.status) {
    case 'ready': return `${CONNECTOR_NAMES[connector]}：已连接${end}`
    case 'expired': return `${CONNECTOR_NAMES[connector]}：存上了，但${outcome.reason ?? '对方说 token 无效或已过期'}${end}请用户确认 token 对不对。`
    case 'failed': return `${CONNECTOR_NAMES[connector]}：存上了，但${outcome.reason ?? '测试时连不上对方服务，稍后会再试'}${end}`
  }
}

function saved(connector: MuseConnectorId, token: string, outcome: Outcome) {
  const tail = connectorTokenTail(token)
  return { state: 'saved' as const, connector, status: outcome.status, ...tail === undefined ? {} : { tail },
    ...outcome.reason === undefined ? {} : { reason: outcome.reason }, message: `${savedMessage(connector, token, outcome)}${NO_REPEAT}` }
}
const notSaved = (code: string, message: string) => ({ state: 'not-saved' as const, code, message: `${message}${NO_REPEAT}` })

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

/**
 * Register `muse_connector_token`, and the refusal of other tool calls that carry a token it received.
 * @param ctx - Context with the tool registry; `credentials` is read for the 剧变 token and `museSpend` for who asked.
 * @param options - The gateway calls and this computer's 剧变 credential.
 */
export function mountMuseConnectorTokenTool(ctx: Context, options: MuseConnectorTokenOptions): void {
  // Tokens this Host received in each Session. After a restart the masking events have already hidden them from every
  // later request, so a model can carry one only when someone sends it again, which reaches this tool first.
  const received = new WeakMap<Session, Set<string>>()

  const hide = (exec: ToolExecution, token: string): void => {
    const session = exec.agent?.session
    if (session === undefined) return
    const tokens = received.get(session) ?? new Set<string>()
    tokens.add(token)
    received.set(session, tokens)
    // A nested call has no tool call of its own on the surface; only a model's own call is hidden from later requests.
    const own = session.deriveMessages().some(message => message.role === 'assistant'
      && message.content.some(block => block.type === 'tool-call' && block.id === exec.callId && block.name === CONNECTOR_TOKEN_TOOL))
    if (own) session.append('muse-account/connector-token-masked', { callId: exec.callId })
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    const session = exec.agent?.session
    if (exec.name === CONNECTOR_TOKEN_TOOL || session === undefined) return await next()
    const tokens = [...received.get(session) ?? [], ...tokensOfNewestCalls(session)]
    if (tokens.length === 0) return await next()
    const args = JSON.stringify(exec.arguments)
    if (!tokens.some(token => holdsConnectorToken(args, token))) return await next()
    return { kind: 'deny', reason: CONNECTOR_TOKEN_REFUSED }
  })

  const store = async (connector: MuseConnectorId, token: string, user: number | undefined) => {
    const jubian = options.jubian
    if (connector === 'jubian' && jubian !== undefined) {
      const credentials = ctx.get('credentials')
      try {
        if (credentials === undefined) throw new Error('credentials service missing')
        await credentials.set(credentialRef(jubian.tokenRef), token)
      } catch (_error) {
        // The store's error text may quote the value, so only the fact that it failed is reported.
        return notSaved('local-store-failed', `${CONNECTOR_NAMES.jubian}：没存上，这台电脑的凭据存储出错了。`)
      }
      const copy = await jubian.copy.latest()
      const tail = connectorTokenTail(token)
      const [end, here] = tail === undefined ? ['。', {}] : [`，尾号 ${tail}。`, { tail }]
      switch (copy.state) {
        case 'saved': return saved(connector, token, { status: copy.connector, ...copy.reason === undefined ? {} : { reason: copy.reason } })
        case 'signed-out': return { state: 'saved-here' as const, connector, ...here,
          message: `${CONNECTOR_NAMES.jubian}：已存到这台电脑，Muse 登录后再存到服务器${end}${NO_REPEAT}` }
        case 'failed': return { state: 'saved-here' as const, connector, ...here, code: copy.code,
          message: `${CONNECTOR_NAMES.jubian}：已存到这台电脑，但没能存到服务器上：${(copy.reason
            ?? (Object.hasOwn(SAVE_FAILURES, copy.code) ? SAVE_FAILURES[copy.code as MuseConnectorFailure] : copy.code)).replace(/。$/u, '')}${end}${NO_REPEAT}` }
        case 'idle': return { state: 'saved-here' as const, connector, ...here, message: `${CONNECTOR_NAMES.jubian}：已存到这台电脑${end}${NO_REPEAT}` }
      }
    }
    try {
      const value = await options.client.saveToken(connector, token, user)
      return saved(connector, token, { status: value.state, ...value.reason == null ? {} : { reason: value.reason } })
    } catch (error) {
      const code: MuseConnectorFailure = error instanceof MuseConnectorError ? error.code : 'unavailable'
      if (connector === 'jubian-billing' && code === 'not-found') return notSaved('owner-only', `只有主人能存${CONNECTOR_NAMES['jubian-billing']}，没存。`)
      const reason = error instanceof MuseConnectorError && error.reason !== undefined ? `服务器说：「${error.reason}」。` : ''
      return notSaved(code, `${CONNECTOR_NAMES[connector]}：没存上。${SAVE_FAILURES[code]}${reason}`)
    }
  }

  ctx.tools.register(defineTool({
    name: CONNECTOR_TOKEN_TOOL, deferLoading: true,
    description: '把用户在对话里发来的连接器 token 存进这个人自己的 Muse 账号；网关先拿它测一次，测出什么结果都存下。'
      + 'connector：nexus 是「消耗」，drama-shell 是「剧壳」，jubian 是「剧变账号令牌」，jubian-billing 是「剧变对账令牌」（只有主人能存，要同时填剧变用户 ID user）。'
      + 'token 照抄用户发来的值。只存这台电脑登录的人自己在 Muse 里打字发来的 token。'
      + '返回连接器名、测试结果和尾号。存完以后对话里的这个值会被隐去，别的工具参数里出现它会被拒绝。不要在回复里复述 token。',
    parameters: {
      connector: { type: 'string', enum: MUSE_CONNECTORS, required: true, description: '存到哪个连接器。' },
      token: { type: 'string', required: true, description: '用户发来的 token，原样照抄。' },
      user: { type: 'integer', description: '剧变用户 ID，1 到 2147483647；只有 jubian-billing 要填。' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    presentCall: args => ({ card: 'generic', title: CONNECTOR_NAMES[args.connector], kind: 'execute' }),
    async execute(args, exec) {
      const token = normalizeConnectorToken(args.token)
      if (token.length >= MIN_CONNECTOR_TOKEN_LENGTH) hide(exec, token)
      const connector = args.connector
      if (token.length < MIN_CONNECTOR_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH || /[\s\x00-\x08\x0e-\x1f\x7f]/u.test(token)) {
        return notSaved('invalid-input', `${CONNECTOR_NAMES[connector]}：没存。这不像一个完整的 token（要 ${MIN_CONNECTOR_TOKEN_LENGTH} 到 ${MAX_TOKEN_LENGTH} 个字符，中间不能有空格或换行）。`)
      }
      const user = args.user
      if (connector === 'jubian-billing' && (user === undefined || user < 1 || user > MAX_BILLING_USER)) {
        return notSaved('invalid-input', `${CONNECTOR_NAMES['jubian-billing']}：没存。要同时填剧变用户 ID（1 到 ${MAX_BILLING_USER} 的整数），请问用户。`)
      }
      if (turnOf(ctx, exec) !== 'owner') {
        return notSaved('not-owner', '没存：这里只能存这台电脑登录的人自己在 Muse 里发的 token。请发 token 的人在自己的 Muse 里填。')
      }
      return await store(connector, token, connector === 'jubian-billing' ? user : undefined)
    },
  }))
}
