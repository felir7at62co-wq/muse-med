/**
 * The console's Muse interface: what this account may do there, and the two-step change.
 *
 * Calls carry this person's saved Muse sign-in as `x-muse-account-token`, so the console applies the same role rule as its
 * pages; nothing here judges who may do what. Responses are validated and the token is refused in a body, so it cannot
 * reach a tool result or a model.
 */
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { museSessionToken } from './session-cookie.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson } from './account-details.ts'
import { museCallLabelHeaders, type MuseCallLabels } from './call-labels.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'

/** Fixed failures; response bodies and the account token are never retained. */
export type MuseConsoleFailure =
  | 'sign-in-required' | 'forbidden' | 'not-found' | 'conflict' | 'rate-limited' | 'invalid' | 'invalid-response' | 'timeout' | 'unavailable'

/** What each console failure means for the person, shared by the console tools and the `muse` command. */
export const CONSOLE_FAILURES: Record<MuseConsoleFailure, string> = {
  'sign-in-required': '这台电脑上的 Muse 登录没有了或过期了。请在 设置 → 账号 里登录 Muse 后再试。',
  invalid: '这一项的参数不对，或者名字同时对上了好几个人。写全名，或者先读一遍现在的样子再试。',
  forbidden: '这一项你的账号没有权限。要别人的数据、或者要改别人的东西，找组长或管理员。',
  'not-found': '没有这一项，或者它已经不在了。先 do:"abilities" 看这个账号能做什么。',
  conflict: '你刚读到的那一份已经被别人改过了，所以这次没有改。重新读一遍现在的样子，再决定要不要改。',
  'rate-limited': '一分钟里调得太多了。等一会儿再试，或者把范围缩小。',
  'invalid-response': '管理台的回答 Muse 看不懂。Muse 可能需要更新。',
  timeout: '管理台没有及时回答。稍后再试。',
  unavailable: '现在连不上管理台。稍后再试。',
}

/** Coded console failure; `reason` is the console's own sentence where it gave one. */
export class MuseConsoleError extends Error {
  /**
   * @param code - Fixed failure category.
   * @param reason - The console's short sentence, when it gave one.
   */
  constructor(readonly code: MuseConsoleFailure, readonly reason?: string) {
    super(`Muse console: ${code}`)
  }
}

/** Product origin, private session file, console route prefix and request deadline. */
export interface MuseConsoleOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  /** Absolute console route prefix joined to the gateway origin, ending before `/muse`. */
  readonly consolePath: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

const text = z.string().max(4000)
const desktopKnowledge = '/api/muse/desktop/knowledge/mcp'
const knowledgeProtocol = '2026-07-28'
const knowledgeAnswer = z.object({
  jsonrpc: z.literal('2.0'), id: z.string(), error: z.never().optional(),
  result: z.object({
    resultType: z.literal('complete'), isError: z.boolean().optional(), structuredContent: z.record(z.string(), z.unknown()),
  }),
})
type KnowledgeMethod = 'company_knowledge_search' | 'company_knowledge_read'
const argument = z.record(z.string(), z.string().max(1000))
const ability = z.object({
  name: z.string().max(80), kind: z.enum(['read', 'change']), title: text, summary: text,
  available: z.boolean(), reason: text.optional(), detachedClaim: z.boolean().optional(),
  asker: z.enum(['owner', 'account']).optional(), args: argument.optional(), confirm: z.enum(['card', 'none']).optional(),
})
const abilitiesAnswer = z.object({
  version: z.literal(2), at: z.number(),
  // Every amount in an ability's answer is in fen; the console states it once, here.
  moneyUnit: z.literal('fen').optional(),
  me: z.object({ id: z.string().max(64), name: text, role: z.enum(['owner', 'admin', 'lead', 'member']) }),
  abilities: z.array(ability).max(200),
})
const prepared = z.object({
  state: z.literal('prepared'), token: z.string().min(1).max(200), ability: z.string().max(80),
  card: text, expiresInMs: z.number().int().positive(), ownerOnly: z.boolean().optional(), detachedClaim: z.boolean().optional(),
})
const committed = z.object({
  state: z.literal('done'), at: z.number(), ability: z.string().max(80), result: z.unknown(),
})

// A transcription release row as the console keeps it: the caller's fields, plus the console's own sequence, account and
// receive time. Unknown fields pass through, so a row reads back as it was appended.
const releaseRow = z.looseObject({
  id: z.string().min(1).max(64), action: z.enum(['grant', 'revoke', 'unreleased']), scope: z.enum(['transcribe', 'publish']),
  seq: z.number().int().optional(), account: z.string().max(64).optional(), receivedAt: z.string().max(40).optional(),
})
const releasePage = z.object({ rows: z.array(releaseRow).max(2000), next: z.number().int().nullable() })
const releaseAppended = z.object({ row: releaseRow })
/** One transcription release row (`/console/api/releases`). */
export type MuseReleaseRow = z.infer<typeof releaseRow>
const handedIn = z.object({
  version: z.literal(2), at: z.number(),
  script: z.object({
    id: z.number().int().positive(), version: z.number().int().positive(), created: z.boolean(), kind: z.string().max(20).nullish(),
    lineage: z.object({ source: z.string().max(40).nullish(), method: z.string().max(40).nullish() }).nullish(),
    parent: z.object({ scriptId: z.number().int(), version: z.number().int(), inferred: z.boolean().optional() }).nullable(),
    claimed: z.boolean().optional(),
  }),
})

/** Where a script's first version came from (剧本来源, design `.artifacts/web-console/剧本来源溯源-设计-1130.md` §6). */
export type MuseScriptSource = 'douyin_video' | 'hongguo_video' | 'lvpaopao_video' | 'qimao_novel' | 'fanqie_novel' | 'shell' | 'jubian' | 'original'
/** Sources a hand-in names; 剧壳 and 剧变 scripts arrive through their own imports. */
export type MuseScriptHandInSource = Exclude<MuseScriptSource, 'shell' | 'jubian'>

/** One script handed in to the library, as `POST /console/api/scripts` takes it. */
export interface MuseScriptHandIn {
  readonly title: string
  readonly episodes: readonly { readonly order: number; readonly title?: string; readonly content: string }[]
  /** A new script's first version without a `method`: where it came from. */
  readonly source?: MuseScriptHandInSource
  /** The data-station work a transcription or a novel conversion came from. */
  readonly work?: { readonly platform: string; readonly workId: string; readonly title?: string }
  /** How a script made from another was made: 换梗 `swap`, 改编 `adapt`, 精修 `refine`, or a name of Muse's own. */
  readonly method?: string
  /** The library script and version a `method` worked on. */
  readonly parent?: { readonly scriptId: number; readonly version: number }
  readonly bot?: string
  readonly scriptId?: number
  readonly status?: 'checking' | 'final'
  readonly scope?: 'whole' | 'episodes'
  readonly tags?: { readonly genre?: readonly string[]; readonly audience?: readonly string[]; readonly custom?: readonly string[] }
  /** What the reviews of the episode files said when it was handed in, kept with the version; absent when nothing was said. */
  readonly reminders?: readonly string[]
  /** Who in the conversation said it could go in with those reminders. */
  readonly allowedBy?: string
}

/** What the library stored. */
export type MuseScriptHandedIn = z.infer<typeof handedIn>['script']

/** What the console says this account may do. */
export type MuseConsoleAbilities = z.infer<typeof abilitiesAnswer>
/** One ability as the console describes it. */
export type MuseConsoleAbility = z.infer<typeof ability>
/** A change the console prepared and the owner has not yet confirmed. */
export type MuseConsolePrepared = z.infer<typeof prepared>

function failure(status: number): MuseConsoleFailure {
  switch (status) {
    case 401: return 'sign-in-required'
    case 403: return 'forbidden'
    case 404: return 'not-found'
    case 409: return 'conflict'
    case 429: return 'rate-limited'
    default: return 'unavailable'
  }
}

/** The console's own error code, when it gave one in a short body. */
async function reasonOf(response: Response, token: string): Promise<string | undefined> {
  try {
    const body: unknown = await response.clone().json()
    const code = (body as { error?: unknown } | null)?.error
    return typeof code === 'string' && /^[a-z_]{1,40}$/u.test(code) && !code.includes(token) ? code : undefined
  } catch (_error) { return undefined }
}

/** A read's arguments as a query string: strings as they are, other values as JSON, absent ones left out. */
const queryOf = (args: Record<string, unknown>): string => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined || value === null) continue
    query.set(key, typeof value === 'string' ? value : JSON.stringify(value))
  }
  return query.size === 0 ? '' : `?${query}`
}

/** Reads and changes the console as the person whose Muse login is saved on this computer. */
export class MuseConsoleClient {
  private readonly origin: string
  private readonly stop = new AbortController()
  private login = new AbortController()
  private binding?: { identity: string; signal: AbortSignal }
  private taskPage?: (page: string) => boolean

  /** @param options - Product origin, private account file, route prefix and request deadline. */
  constructor(private readonly options: MuseConsoleOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * Reserve versioned method bodies for the task-aware desktop provider. The general console
   * reader and CLI have no task reference with which to authorize one of these reads.
   * @param matches - The enabled provider's canonical page identifier check.
   */
  protectDesktopMethods(matches: (page: string) => boolean): void {
    this.taskPage = matches
  }

  /** Revoke outstanding desktop operations, including approvals, when the saved account changes. */
  loginChanged(): void {
    this.login.abort()
    this.login = new AbortController()
  }

  /**
   * Bind one desktop tool invocation to a login revision, its parent lifetime and the calling turn.
   * @param caller - Cancellation of the current execution.
   * @returns A private client that cannot follow a login replacement, even for the same username.
   */
  async forDesktop(caller: AbortSignal): Promise<MuseConsoleClient> {
    const signal = AbortSignal.any([this.stop.signal, this.login.signal, caller])
    signal.throwIfAborted()
    const session = await this.readLogin()
    signal.throwIfAborted()
    const client = new MuseConsoleClient(this.options)
    client.binding = { identity: museSessionIdentity(session), signal }
    if (this.taskPage) client.taskPage = this.taskPage
    return client
  }

  /** Cancellation for an approval waiting between prepare and commit. */
  get signal(): AbortSignal {
    return this.binding?.signal ?? this.stop.signal
  }

  /** Check the login again before publishing a result or retaining a completed file. */
  async checkLogin(): Promise<void> {
    if (!this.binding) return
    await this.readLogin()
    this.signal.throwIfAborted()
  }

  /**
   * Match two bound operations without making a login identifier available to the caller.
   * @param other - Earlier operation associated with an in-memory knowledge catalog.
   * @returns Whether both operations were bound to the same saved sign-in.
   */
  sameLogin(other: MuseConsoleClient): boolean {
    return this.binding !== undefined && this.binding.identity === other.binding?.identity
  }

  /**
   * Probe the desktop-only route without sending credentials. A missing protocol marker cannot
   * establish that the gateway will honor the task's saved edition.
   * @returns True for a recognized desktop endpoint. Unsupported endpoints reject the probe.
   */
  async hasDesktopKnowledge(): Promise<boolean> {
    return this.knowledgeHead(false)
  }

  /**
   * Check the current member before reusing a directory from this login.
   * @param catalogEpoch - Visibility stamp supplied by the directory, when supported by the console.
   * @returns True for an authenticated membership check, or false when the recognized gateway
   * requires a fresh directory read. A refusal or missing marker rejects the check.
   */
  async revalidateKnowledgeMember(catalogEpoch?: string): Promise<boolean> {
    return this.knowledgeHead(true, catalogEpoch)
  }

  private async knowledgeHead(revalidate: boolean, catalogEpoch?: string): Promise<boolean> {
    if (!this.binding) throw new MuseConsoleError('sign-in-required')
    const token = revalidate ? museSessionToken((await this.readLogin()).cookie) : undefined
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    try {
      const response = await (this.options.fetcher ?? fetch)(new URL(desktopKnowledge, this.origin), {
        method: 'HEAD', credentials: 'omit', redirect: 'error', signal: AbortSignal.any([this.signal, timeout]),
        ...token !== undefined ? { headers: { 'x-muse-account-token': token, 'x-muse-knowledge-revalidate': '1' } } : {},
      })
      await response.body?.cancel()
      await this.checkLogin()
      const marker = response.headers.get('x-muse-desktop-knowledge')
      if (marker === '1') {
        if (response.status === 405) return !revalidate
        if (!revalidate && response.ok) return true
        if (revalidate && response.status === 204) {
          const stamp = response.headers.get('x-muse-knowledge-epoch')
          return stamp === (catalogEpoch ?? null)
        }
      }
      if (response.status === 404) throw new MuseConsoleError('not-found', 'knowledge_protocol')
      if (response.ok || response.status === 405) throw new MuseConsoleError('unavailable', 'knowledge_protocol')
      throw new MuseConsoleError(failure(response.status))
    } catch (error) {
      if (this.signal.aborted) throw this.signal.reason
      if (error instanceof MuseConsoleError) throw error
      throw new MuseConsoleError(timeout.aborted ? 'timeout' : 'unavailable')
    }
  }

  /**
   * Invoke one stateless read with the gateway's desktop login. The tool name, origin and transport are fixed by the Host.
   * @param name - One of the two company knowledge tools.
   * @param args - Validated company query or page locator.
   * @returns The tool's structured result, after checking the login and matching the response to this call.
   */
  async knowledgeMcp(name: KnowledgeMethod, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.binding) throw new MuseConsoleError('sign-in-required')
    const id = randomUUID()
    const envelope = knowledgeAnswer.safeParse(await this.call(desktopKnowledge, {
      jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: {
        'io.modelcontextprotocol/protocolVersion': knowledgeProtocol, 'io.modelcontextprotocol/clientCapabilities': {},
      } },
    }, '', {}, this.signal, name))
    if (!envelope.success || envelope.data.id !== id) throw new MuseConsoleError('invalid-response')
    const { isError, structuredContent: result } = envelope.data.result
    if (isError) {
      switch (result.code) {
        case 'rate_limited': throw new MuseConsoleError('rate-limited')
        case 'not_found': throw new MuseConsoleError('not-found', args.expected_release ? 'knowledge_task_document' : undefined)
        case 'knowledge_changed':
        case 'skill_release_changed':
        case 'skill_release_unavailable': throw new MuseConsoleError('conflict')
        case 'forbidden':
        case 'identity_unavailable':
        case 'skill_unavailable': throw new MuseConsoleError('forbidden')
        default: throw new MuseConsoleError('unavailable')
      }
    }
    if (result.audience !== 'company') throw new MuseConsoleError('invalid-response')
    return result
  }

  /**
   * What this account may read and change on the console.
   * @returns Viewer, role, and every ability with whether it is available.
   */
  async abilities(): Promise<MuseConsoleAbilities> {
    return abilitiesAnswer.parse(await this.call('abilities', undefined))
  }

  /**
   * Perform one read ability.
   * @param name - Ability name from the list.
   * @param args - Its arguments.
   * @param labels - The Bot the read is for, so a grading Bot reads scripts under exam.
   * @param signal - Optional caller cancellation, in addition to the account deadline and disposal.
   * @returns The console's own answer.
   */
  async ability(name: string, args: Record<string, unknown>, labels: MuseCallLabels = {}, signal?: AbortSignal): Promise<unknown> {
    if (this.binding && !labels.bot && name === 'knowledge.read' && typeof args.page === 'string' && this.taskPage?.(args.page.trim())) {
      throw new MuseConsoleError('conflict', 'knowledge_task_required')
    }
    const found = queryOf(args)
    return this.call(`abilities/${encodeURIComponent(name)}${found}`, undefined, 'muse/', labels, signal)
  }

  /**
   * Ask the console what a change would do, without changing anything.
   * @param name - Change ability name.
   * @param args - Its arguments.
   * @returns The approval text and the one-time token for this plan.
   */
  async prepare(name: string, args: Record<string, unknown>): Promise<MuseConsolePrepared> {
    if (Object.hasOwn(args, 'ability')) throw new MuseConsoleError('invalid')
    const plan = prepared.parse(await this.call('prepare', { ...args, ability: name }))
    if (plan.ability !== name) throw new MuseConsoleError('invalid-response')
    return plan
  }

  /**
   * The records export as a stream of CSV bytes, read as the page's CSV route writes it.
   * @param args - The same filters a records read takes.
   * @returns The response body, already checked to be a CSV answer, and its byte length when it declared one.
   */
  async recordsCsv(args: Record<string, unknown>): Promise<{ body: ReadableStream<Uint8Array>; declared?: number }> {
    const found = queryOf(args)
    const { token, signal } = await this.signedIn()
    let response: Response
    try {
      // The route streams rows, so this call takes the body instead of reading it; `accept` asks for the CSV itself.
      response = await (this.options.fetcher ?? fetch)(new URL(`${this.options.consolePath}/records/csv${found}`, this.origin), {
        redirect: 'manual', signal,
        headers: { 'x-muse-account-token': token, accept: 'text/csv' },
      })
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      throw new MuseConsoleError(timedOut ? 'timeout' : 'unavailable')
    }
    if (!response.ok || response.body === null) {
      await response.body?.cancel().catch(() => {})
      throw new MuseConsoleError(failure(response.status))
    }
    if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/csv') {
      await response.body.cancel().catch(() => {})
      throw new MuseConsoleError('invalid-response')
    }
    const declared = Number(response.headers.get('content-length'))
    return { body: response.body, ...Number.isSafeInteger(declared) && declared > 0 ? { declared } : {} }
  }

  /**
   * Perform the plan a preparation returned, after all required approvals.
   * @param token - Token from the preparation.
   * @returns What the console did.
   */
  async commit(token: string): Promise<z.infer<typeof committed>> {
    return committed.parse(await this.call('commit', { token }))
  }

  /**
   * Hand one script in to the library: a new script, or a new version of `scriptId`. Nothing is deleted there.
   * @param body - The script, its episodes and where it came from.
   * @returns What the library stored, with the parent it recorded (`inferred` when the console found it from the drama).
   */
  async handIn(body: MuseScriptHandIn): Promise<MuseScriptHandedIn> {
    return handedIn.parse(await this.call('scripts', { ...body }, '')).script
  }

  /**
   * Append one transcription release row to the console's append-only record. The same id with the same fields answers the
   * row already kept, so a retry is safe; the same id with other fields is refused as `conflict`.
   * @param row - The row as DS Bot's releases write it.
   * @returns The row as the console kept it, with its sequence, account and receive time.
   */
  async appendRelease(row: Record<string, unknown>): Promise<MuseReleaseRow> {
    return releaseAppended.parse(await this.call('releases', row, '')).row
  }

  /**
   * One page of this account's transcription release rows, oldest first.
   * @param since - The `next` of the page before; omitted, the first page.
   * @returns The rows and the `since` of the next page, or null after the last.
   */
  async releases(since?: number): Promise<{ rows: MuseReleaseRow[]; next: number | null }> {
    return releasePage.parse(await this.call(`releases${since === undefined ? '' : `?since=${since}`}`, undefined, ''))
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  private async readLogin() {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseConsoleError('unavailable') }
    if (this.binding && (session === null || this.binding.identity !== museSessionIdentity(session) || this.signal.aborted)) {
      throw new MuseConsoleError('sign-in-required', 'login_changed')
    }
    if (session === null) throw new MuseConsoleError('sign-in-required')
    return session
  }

  /** Read and validate the same login revision that supplies this request's credentials. */
  private async signedIn(): Promise<{ token: string; timeout: AbortSignal; signal: AbortSignal }> {
    const session = await this.readLogin()
    const token = museSessionToken(session.cookie)
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    return { token, timeout, signal: AbortSignal.any([this.signal, timeout]) }
  }

  private async call(path: string, body: Record<string, unknown> | undefined, prefix = 'muse/', labels: MuseCallLabels = {},
    callerSignal?: AbortSignal, method?: KnowledgeMethod): Promise<unknown> {
    callerSignal?.throwIfAborted()
    const { token, timeout, signal: accountSignal } = await this.signedIn()
    callerSignal?.throwIfAborted()
    const signal = callerSignal === undefined ? accountSignal : AbortSignal.any([accountSignal, callerSignal])
    try {
      // Node fetch adds no Origin header, which the console refuses on account-token requests.
      const target = method === undefined ? `${this.options.consolePath}/${prefix}${path}` : desktopKnowledge
      const response = await (this.options.fetcher ?? fetch)(new URL(target, this.origin), {
        method: body === undefined ? 'GET' : 'POST', redirect: 'manual', credentials: 'omit', signal,
        headers: { 'x-muse-account-token': token, accept: 'application/json', ...museCallLabelHeaders(labels),
          ...body === undefined ? {} : { 'content-type': 'application/json' },
          ...method === undefined ? {} : { 'mcp-protocol-version': knowledgeProtocol, 'mcp-method': 'tools/call', 'mcp-name': method } },
        ...body === undefined ? {} : { body: JSON.stringify(body) },
      })
      if (method !== undefined && (response.headers.get('x-muse-desktop-knowledge') !== '1' || !response.ok)) {
        await response.body?.cancel().catch(() => {})
        throw new MuseConsoleError(response.ok ? 'invalid-response' : failure(response.status))
      }
      if (!response.ok) {
        const reason = await reasonOf(response, token)
        await response.body?.cancel().catch(() => {})
        // A 400 the console marks `invalid`, or one naming a field it does not know, is bad parameters, not an answer it
        // could not read: the two are told apart so a person knows whether to change what they asked for or to update Muse.
        const badParameters = reason === 'invalid' || response.status === 400 && /^(?:invalid|too_many|unknown)_/u.test(reason ?? '')
        const code = badParameters ? 'invalid' : failure(response.status)
        throw new MuseConsoleError(code, reason)
      }
      if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
        await response.body?.cancel()
        throw new MuseConsoleError('invalid-response')
      }
      // A body that is not JSON is a bad answer, not a failure to reach the console.
      const value = await readMuseAccountJson(response).catch(() => { throw new MuseConsoleError('invalid-response') })
      await this.checkLogin()
      if (JSON.stringify(value).includes(token)) throw new MuseConsoleError('invalid-response')
      return value
    } catch (error) {
      if (callerSignal?.aborted) throw callerSignal.reason
      if (timeout.aborted) throw new MuseConsoleError('timeout')
      if (error instanceof MuseConsoleError) throw error
      throw new MuseConsoleError('unavailable')
    }
  }
}

/**
 * Read a reply schema failure as a coded failure.
 * @param error - Thrown value from a client call.
 * @returns The coded failure for the person.
 */
export function museConsoleFailure(error: unknown): MuseConsoleError {
  if (error instanceof MuseConsoleError) return error
  if (error instanceof z.ZodError) return new MuseConsoleError('invalid-response')
  return new MuseConsoleError('unavailable')
}
