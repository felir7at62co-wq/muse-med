/** Host-only Console access for conversation cards. The gateway account token and prepared writes stay in this process. */

import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { principalOf, Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import { CONSOLE_PREVIEW_ROWS, consolePageItems, consoleTaskRows } from './console-card-data.ts'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseSession, type MuseStoredSession } from './session.ts'
import type { MuseConsoleBoard, MuseConsoleCardRequest, MuseConsoleCardValue, MuseConsoleTaskUpdate, MuseConsoleViewer } from './types.ts'

/** Console page keys accepted from a tool call or the renderer. */
export const MUSE_CONSOLE_BOARDS = ['tasks', 'candidates', 'scripts', 'projects', 'usage', 'quota', 'records', 'feedback'] as const

const pages: Record<MuseConsoleBoard, { ability: string; page: string; query?: string }> = {
  tasks: { ability: 'tasks.list', page: '/console/tasks' },
  candidates: { ability: 'tasks.candidates', page: '/console/tasks?view=candidates' },
  scripts: { ability: 'scripts.list', page: '/console/scripts' },
  projects: { ability: 'projects.list', page: '/console/projects' },
  usage: { ability: 'usage.person', page: '/console/usage/person' },
  quota: { ability: 'quota.view', page: '/console/quota' },
  records: { ability: 'records.list', page: '/console/records?kind=video', query: '?kind=video&limit=5' },
  feedback: { ability: 'feedback.list', page: '/console/feedback', query: '?limit=5' },
}

const safeId = z.number().int().positive()
const cardRequest = z.strictObject({
  board: z.enum(MUSE_CONSOLE_BOARDS), taskId: safeId.optional(), query: z.string().trim().min(1).max(120).optional(),
}).refine(request => request.taskId === undefined || request.board === 'tasks')
const dates = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)
const update = z.strictObject({ viewer: z.string().regex(/^[a-f0-9]{64}$/u), id: safeId, version: safeId,
  fields: z.strictObject({ note: z.string().refine(value => Array.from(value).length <= 500).optional(), due: dates.nullable().optional() })
    .refine(fields => fields.note !== undefined || fields.due !== undefined) })
const prepared = z.object({
  state: z.literal('prepared'), ability: z.literal('tasks.edit'), token: z.string().regex(/^[A-Za-z0-9_-]{24}$/u),
})
const committed = z.object({ state: z.literal('done'), ability: z.literal('tasks.edit'), result: z.object({ version: safeId }) })

// A compromised response cannot make the card allocate an unbounded body or forward a credential.
const MAX_REPLY_BYTES = 8 * 1024 * 1024
const API = '/console/api/muse/'

/** Failure categories exposed by the account Remote methods. */
export type MuseConsoleCardFailure =
  | 'sign-in-required' | 'forbidden' | 'conflict' | 'invalid' | 'unavailable' | 'unconfirmed' | 'account-changed'

/** A Console error with a fixed code and no upstream detail. */
export class MuseConsoleCardError extends RemoteError {
  /** @param code - Browser-safe failure category. */
  constructor(code: MuseConsoleCardFailure) { super(`muse-console/${code}`, `Muse Console: ${code}`, {}) }
}

/** Product gateway and private account session for one Host. */
export interface MuseConsoleCardOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

const viewerOf = (session: MuseStoredSession): MuseConsoleViewer => brandString<MuseConsoleViewer>(
  createHash('sha256').update('muse-console-view\0').update(session.revision).digest('hex'),
)

function statusCode(status: number, commit: boolean): MuseConsoleCardFailure {
  switch (status) {
    case 400: return 'invalid'
    case 401: return 'sign-in-required'
    case 403:
    case 404: return 'forbidden'
    case 409: return 'conflict'
    default: return commit ? 'unconfirmed' : 'unavailable'
  }
}

const matches = (label: string, query: string | undefined): boolean =>
  query === undefined || label.toLowerCase().includes(query.toLowerCase())

/** Reads fresh cards and saves explicitly authored task fields in the Console. */
export class MuseConsoleCards extends TypertRemoteService {
  private readonly origin: string
  private readonly closed = new AbortController()

  /**
   * @param ctx - Host that owns the signed-in account.
   * @param options - Account origin, private session file, and request deadline.
   */
  constructor(ctx: Context, private readonly options: MuseConsoleCardOptions) {
    super(ctx, 'museConsoleCards')
    this.origin = museGatewayOrigin(options.baseUrl)
    ctx.effect(() => () => { this.closed.abort() }, 'muse-account: Console requests')
  }

  /**
   * Read one card under the current account's Console permissions.
   * @param input - Page, optional task number, and optional title filter.
   * @returns A bounded preview and a link on the configured Console origin.
   */
  @Remote('consoleCard')
  async consoleCard(input: MuseConsoleCardRequest): Promise<MuseConsoleCardValue> {
    this.assertOwner()
    const parsed = cardRequest.safeParse(input)
    if (!parsed.success) throw new MuseConsoleCardError('invalid')
    const request = parsed.data
    const session = await this.session()
    const page = pages[request.board]
    const url = new URL(page.page, this.origin)
    const raw = await this.readAbility(session, request.board, request.query)
    try {
      if (request.board === 'tasks') {
        if (request.taskId !== undefined) {
          url.searchParams.set('open', String(request.taskId))
          url.hash = `t${request.taskId}`
        }
        const rows = consoleTaskRows(raw).filter(row => (request.taskId === undefined || row.id === request.taskId)
          && (matches(row.title, request.query) || (row.rename !== undefined && matches(row.rename, request.query))))
        const preview = rows.slice(0, CONSOLE_PREVIEW_ROWS)
          .map(({ rename, ...row }) => ({ ...row, title: rename ? `${row.title} · ${rename}` : row.title }))
        return { board: 'tasks', pageUrl: url.href, viewer: viewerOf(session), rows: preview, total: rows.length }
      }
      if (request.board === 'scripts' && request.query !== undefined) url.searchParams.set('q', request.query)
      const titleFilter = request.board === 'projects' || request.board === 'candidates' ? request.query : undefined
      const items = consolePageItems(request.board, raw).filter(row => matches(row.label, titleFilter))
      return { board: request.board, pageUrl: url.href, items: items.slice(0, CONSOLE_PREVIEW_ROWS), total: items.length }
    } catch (_error) { throw new MuseConsoleCardError('unavailable') }
  }

  /**
   * Check permission and the seen version before preparing and committing exactly the user's fields.
   * @param input - Login-bound task, version and explicitly saved fields.
   * @returns The version recorded by the Console. An ambiguous commit is never retried automatically.
   */
  @Remote('saveConsoleTask')
  async saveConsoleTask(input: MuseConsoleTaskUpdate): Promise<{ version: number }> {
    this.assertOwner()
    const parsed = update.safeParse(input)
    if (!parsed.success) throw new MuseConsoleCardError('invalid')
    const { viewer, id, version, fields } = parsed.data
    const session = await this.session()
    if (viewerOf(session) !== viewer) throw new MuseConsoleCardError('account-changed')
    const raw = await this.readAbility(session, 'tasks')
    let row: ReturnType<typeof consoleTaskRows>[number] | undefined
    try { row = consoleTaskRows(raw).find(found => found.id === id) }
    catch (_error) { throw new MuseConsoleCardError('unavailable') }
    if (!row?.canEdit) throw new MuseConsoleCardError('forbidden')
    if (row.version !== version) throw new MuseConsoleCardError('conflict')
    const plan = prepared.safeParse(await this.request(session, 'prepare', { ability: 'tasks.edit', id, version, fields }))
    if (!plan.success) throw new MuseConsoleCardError('unavailable')
    const receipt = committed.safeParse(await this.request(session, 'commit', { token: plan.data.token }))
    if (!receipt.success) throw new MuseConsoleCardError('unconfirmed')
    return receipt.data.result
  }

  private assertOwner(): void {
    // Shared-conversation peers cannot use the credential signed in on the host computer.
    if (principalOf(this.ctx.invocation) !== undefined) throw new MuseConsoleCardError('forbidden')
  }

  private async session(): Promise<MuseStoredSession> {
    let session: MuseStoredSession | null
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseConsoleCardError('unavailable') }
    if (session === null) throw new MuseConsoleCardError('sign-in-required')
    return session
  }

  private async assertCurrent(session: MuseStoredSession): Promise<void> {
    let current: MuseStoredSession | null
    try { current = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseConsoleCardError('account-changed') }
    if (session.revision !== current?.revision) throw new MuseConsoleCardError('account-changed')
  }

  private async readAbility(session: MuseStoredSession, board: MuseConsoleBoard, title?: string): Promise<unknown> {
    const { ability, query } = pages[board]
    const params = new URLSearchParams(query)
    if (title !== undefined && board === 'scripts') params.set('q', title)
    if (title !== undefined && board === 'candidates') params.set('query', title)
    const raw = await this.request(session, `abilities/${ability}${params.size === 0 ? '' : `?${params}`}`)
    const answer = z.object({ version: z.literal(2), do: z.literal(ability), result: z.unknown() }).safeParse(raw)
    if (!answer.success) throw new MuseConsoleCardError('unavailable')
    return answer.data.result
  }

  private async request(session: MuseStoredSession, path: string, body?: object): Promise<unknown> {
    await this.assertCurrent(session)
    const token = session.cookie.slice('__Host-muse='.length)
    const failure = path === 'commit' ? 'unconfirmed' : 'unavailable'
    const signal = AbortSignal.any([this.closed.signal, AbortSignal.timeout(this.options.requestTimeoutMs)])
    let value: unknown
    try {
      const response = await (this.options.fetcher ?? fetch)(new URL(`${API}${path}`, this.origin), {
        redirect: 'manual', signal, method: body === undefined ? 'GET' : 'POST',
        headers: {
          accept: 'application/json', 'x-muse-account-token': token,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') {
        await response.body?.cancel()
        throw new MuseConsoleCardError(response.ok ? failure : statusCode(response.status, path === 'commit'))
      }
      value = await boundedAnswer(response, token)
    } catch (error) {
      // A transport failure may follow a successful commit. Never issue a second commit automatically.
      if (error instanceof MuseConsoleCardError) throw error
      throw new MuseConsoleCardError(failure)
    }
    await this.assertCurrent(session)
    return value
  }
}

async function boundedAnswer(response: Response, token: string): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing Console response body')
  const chunks: Uint8Array[] = []
  let bytes = 0
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    bytes += next.value.byteLength
    if (bytes > MAX_REPLY_BYTES) { await reader.cancel(); throw new Error('Console response exceeds the byte limit') }
    chunks.push(next.value)
  }
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes))
  if (raw.includes(token)) throw new Error('Console response contains the account credential')
  return JSON.parse(raw)
}
