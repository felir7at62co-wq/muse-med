/**
 * Connector calls through the company gateway: 消耗 (nexus drama ad spend) and 剧壳 (the Jubian drama-shell library),
 * including the control calls of a 剧壳 upload (create a drama, presign, register, multipart); file bytes go from this
 * computer straight to the signed storage address, never through the gateway. Each person saves their own connector
 * tokens on the web console, or through this client, which also stores the desktop's 剧变 token in the 剧变 connector;
 * the gateway keeps tokens encrypted, attaches them to the upstream call and records the call. Every other call carries
 * only the signed-in Muse login, and no reply carries a token.
 */
import type { MuseConnectorId } from '@deepseek-ai/dsh-muse-connector-token-mask'
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { museCallLabelHeaders, type MuseCallLabels } from './call-labels.ts'
import { readMuseSession } from './session.ts'

/** Fixed failures; gateway reply bodies are never retained beyond the gateway's own short Chinese reason. `forbidden` also
 * answers a write to a 剧壳 drama of another group; `create-uncertain` answers a 剧壳 create request whose earlier attempt got
 * no answer from 剧壳, so the drama may exist and the gateway did not create another; `exam` answers a read of the script
 * files of a drama on the console's 对照考试名单. */
export type MuseConnectorFailure =
  | 'sign-in-required' | 'not-connected' | 'expired' | 'not-configured' | 'upstream-failed' | 'rate-limited'
  | 'invalid-input' | 'forbidden' | 'not-found' | 'invalid-response' | 'timeout' | 'unavailable' | 'create-uncertain' | 'exam'

/** Coded connector failure with the gateway's reason where it gave one. */
export class MuseConnectorError extends Error {
  /**
   * @param code - Fixed failure category.
   * @param reason - The gateway's short Chinese sentence, when it gave one.
   */
  constructor(readonly code: MuseConnectorFailure, readonly reason?: string) {
    super(`Muse connector: ${code}`)
  }
}

/** Gateway origin, private session file and request bounds. */
export interface MuseConnectorClientOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly maxReplyBytes: number
  readonly fetcher?: typeof fetch
}

const text = (max: number) => z.string().max(max)
const instant = z.union([z.number().int().nonnegative(), z.string().max(40)]).nullish()
const money = z.number()
const state = z.object({ id: text(40), state: z.enum(['none', 'ready', 'expired', 'failed']), checked_at: instant, reason: text(200).nullish() })
const states = z.object({ connectors: z.array(state).max(20) })
const saved = state.extend({ state: z.enum(['ready', 'expired', 'failed']) })
const jubianRefresh = z.object({ started: z.boolean(), queued: z.boolean().optional(), reason: text(40).optional() })
const row = z.object({
  drama: text(200), online: text(200), type: text(200), total: money,
  sphd: money, sphmp: money, sphgx: money, adq: money, jl: money,
})
const day = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u), rows: z.array(row).max(200_000),
  summary: z.object({ matches: z.boolean().nullable(), detail_total: money.nullish(), summary_total: money.nullish() }).nullish(),
  fetched_at: instant, intraday: z.boolean(), cached: z.boolean().nullish(),
})
const id = z.union([z.number().int().nonnegative(), text(64)])
const shellDrama = z.object({ id, name: text(300), episodes: z.number().int().nonnegative().nullish(), status: text(60).nullish(),
  market: text(60).nullish(), summary: text(4000).nullish(), group: text(200).nullish(), exam: text(200).nullish() })
const search = z.object({ items: z.array(shellDrama).max(200), page: z.number().int().positive(), has_more: z.boolean() })
const script = z.object({ id, name: text(300), bytes: z.number().int().nonnegative().nullish(), episode: z.number().int().nullish() })
const scripts = z.object({ items: z.array(script).max(2000) })
const link = z.object({ url: z.url().max(8192), expires_at: instant })
const shellMe = z.object({ name: text(100).nullable(), role: text(40).nullish(), team: text(100).nullish() })
const shellDramaInfo = z.object({ id, title: text(300), episodes: z.number().int().nonnegative().nullable(), can_manage: z.boolean(),
  group: text(200).nullable(), status: text(40).nullable(), writable: z.boolean().optional() })
const shellCreated = z.object({ request_id: text(64), created: z.boolean(), drama: shellDramaInfo })
const shellCreateState = z.object({ request_id: text(64), state: z.enum(['none', 'uncertain', 'created']), drama_id: text(64).nullable() })
const shellFile = z.object({ id, name: text(300), resource_type: text(40), episode: z.number().int().nullable(),
  bytes: z.number().int().nonnegative().nullable(),
  md5: text(64).nullable(), status: text(40).nullable() })
const shellFiles = z.object({ items: z.array(shellFile).max(5000) })
const presigned = z.object({ upload_url: z.url().max(8192).nullable(), headers: z.record(z.string(), text(1000)), object_key: text(1000),
  demo: z.boolean() })
const instantAnswer = z.object({ hit: z.boolean(), file: shellFile.nullable() })
const multipart = z.object({ object_key: text(1000), upload_id: text(1000), part_urls: z.array(z.url().max(8192)).min(1).max(10000) })

/** One connector's state for this person. */
export type MuseConnectorState = z.infer<typeof state>
/** A connector as the gateway stored it after testing a token: `ready`, or `expired` or `failed` with its reason. */
export type MuseConnectorSaved = z.infer<typeof saved>
/**
 * What the gateway did with one 剧变 project refresh: `started`, `queued` behind a read of the last two minutes, or not read
 * for `reason`, such as `paused` or `not-ready`.
 */
export type MuseJubianRefresh = z.infer<typeof jubianRefresh>
/** One day of nexus drama spend. */
export type MuseNexusDay = z.infer<typeof day>
/** One drama in the 剧壳 library; `exam`, the gateway's sentence, marks a drama under exam, whose files are not served. */
export type MuseShellDrama = z.infer<typeof shellDrama>
/** One 剧壳 search page. */
export type MuseShellSearch = z.infer<typeof search>
/** Script files of one 剧壳 drama. */
export type MuseShellScripts = z.infer<typeof scripts>
/** A signed link to one script file. */
export type MuseShellLink = z.infer<typeof link>
/** The signed-in person in 剧壳: name, role and team. 剧壳 names no group here; a drama's `group` is its 所属组. */
export type MuseShellMe = z.infer<typeof shellMe>
/**
 * One 剧壳 drama as the upload routes describe it: `group` is its 所属组 and `can_manage` what 剧壳 answered; `writable`,
 * absent from older gateways, is the gateway's decision, true also for a drama this person created through it.
 */
export type MuseShellDramaInfo = z.infer<typeof shellDramaInfo>
/** A drama made, or found made, for one create request. */
export type MuseShellCreated = z.infer<typeof shellCreated>
/** What became of one create request: never sent to 剧壳, sent without an answer, or created. */
export type MuseShellCreateState = z.infer<typeof shellCreateState>
/** One file of a 剧壳 drama. */
export type MuseShellFile = z.infer<typeof shellFile>
/** A signed address to PUT one small file to, with the headers 剧壳 asks for. */
export type MuseShellPresigned = z.infer<typeof presigned>
/** A started multipart upload with one signed address per part. */
export type MuseShellMultipart = z.infer<typeof multipart>
/** Fields of a new 剧壳 drama. */
export interface MuseShellNewDrama { readonly title: string; readonly episode_count: number; readonly drama_type?: 'anime' | 'live_comic' | 'digital_human'; readonly market?: 'domestic' | 'overseas' }
/** The name, kind and media type of a file about to be uploaded. */
export interface MuseShellFileType { readonly file_name: string; readonly resource_type: string; readonly content_type: string }
/** One uploaded file as 剧壳 registers it. */
export interface MuseShellFileFields {
  readonly file_name: string
  readonly resource_type: string
  readonly size: number
  readonly file_md5: string
  readonly episode_no?: number
}

const CODES: Record<string, MuseConnectorFailure> = {
  connector_expired: 'expired', connector_not_connected: 'not-connected', connector_upstream_failed: 'upstream-failed',
  rate_limited: 'rate-limited', connector_not_configured: 'not-configured', invalid_request: 'invalid-input', forbidden: 'forbidden', not_found: 'not-found',
  create_uncertain: 'create-uncertain', exam_held: 'exam',
}

function byStatus(status: number): MuseConnectorFailure {
  if (status === 401 || status === 303) return 'sign-in-required'
  if (status === 400) return 'invalid-input'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  if (status === 429) return 'rate-limited'
  if (status === 503) return 'not-configured'
  return 'unavailable'
}

/** Reads of the gateway's connector proxy as the account whose Muse login is saved on this computer. */
export class MuseConnectorClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file and request bounds. */
  constructor(private readonly options: MuseConnectorClientOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /**
   * The web console page where this person saves a connector's token.
   * @param connector - Connector to open, or all of them.
   * @returns Absolute page address on the product origin.
   */
  pageUrl(connector?: MuseConnectorId): string {
    return `${this.origin}/console/connectors${connector === undefined ? '' : `?c=${connector}`}`
  }

  /**
   * Whether each connector holds a working token for this person.
   * @returns One state per connector the gateway offers.
   */
  async states(): Promise<MuseConnectorState[]> {
    return (await this.read('/api/muse/connectors', states)).connectors
  }

  /**
   * Store this person's token in one connector. The gateway tests it with the connector's upstream, then stores it in
   * every outcome and answers the state it stored; `jubian-billing` is stored only for the owner, and the gateway answers
   * `not-found` to anyone else. A reply or failure reason that quotes the token is refused without it.
   * @param connector - Connector to store the token in.
   * @param token - The token; the gateway strips a leading `Bearer `.
   * @param user - The 剧变 user id the `jubian-billing` token belongs to, which the gateway checks; sent only for it.
   * @returns The connector state the gateway stored.
   */
  async saveToken(connector: MuseConnectorId, token: string, user?: number): Promise<MuseConnectorSaved> {
    let value: MuseConnectorSaved
    try {
      value = await this.read(`/api/muse/connectors/${connector}/token`, saved, user === undefined ? { token } : { token, user }, 'PUT')
    } catch (error) {
      if (error instanceof MuseConnectorError && error.reason?.includes(token) === true) throw new MuseConnectorError(error.code)
      throw error
    }
    if (value.id !== connector || JSON.stringify(value).includes(token)) throw new MuseConnectorError('invalid-response')
    return value
  }

  /**
   * Ask the gateway to read one 剧变 project of this person again, so the company console's copy follows a change made
   * here. The gateway reads one project at most once in two minutes and queues a request inside that window.
   * @param project - 剧变 project id (scriptId), a positive integer.
   * @returns Whether a read started, was queued, or why none runs.
   */
  async jubianRefresh(project: number): Promise<MuseJubianRefresh> {
    return await this.read('/api/muse/connectors/jubian/refresh', jubianRefresh, { project })
  }

  /**
   * Every drama's spend on one Beijing date.
   * @param date - `YYYY-MM-DD`.
   * @returns The day's rows, nexus' own summary check and when it was fetched.
   */
  async nexusDay(date: string): Promise<MuseNexusDay> {
    const value = await this.read(`/api/muse/connectors/nexus/day?${new URLSearchParams({ date })}`, day)
    if (value.date !== date) throw new MuseConnectorError('invalid-response')
    return value
  }

  /**
   * Search the 剧壳 library by drama name.
   * @param keyword - Words in the drama name.
   * @param page - Page from 1.
   * @param labels - The Bot the call is for, so a grading Bot sees dramas under exam unmarked.
   * @returns One page of dramas.
   */
  async shellSearch(keyword: string, page: number, labels: MuseCallLabels = {}): Promise<MuseShellSearch> {
    return await this.read(`/api/muse/connectors/drama-shell/search?${new URLSearchParams({ keyword, page: String(page) })}`, search, undefined, 'POST', labels)
  }

  /**
   * Script files of one 剧壳 drama.
   * @param dramaId - 剧壳 drama id.
   * @param labels - The Bot the call is for, so a grading Bot lists the files of a drama under exam.
   * @returns The drama's script files.
   */
  async shellScripts(dramaId: string, labels: MuseCallLabels = {}): Promise<MuseShellScripts> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/scripts`, scripts, undefined, 'POST', labels)
  }

  /**
   * A short-lived signed link to one script file; the gateway refuses files that are not scripts.
   * @param fileId - 剧壳 file id.
   * @param labels - The Bot the call is for, so a grading Bot links a script file of a drama under exam.
   * @returns The link and when it expires.
   */
  async shellFileUrl(fileId: string, labels: MuseCallLabels = {}): Promise<MuseShellLink> {
    return await this.read(`/api/muse/connectors/drama-shell/files/${encodeURIComponent(fileId)}/url`, link, undefined, 'POST', labels)
  }

  /**
   * Who the signed-in person is in 剧壳.
   * @returns Their 剧壳 name, role and team.
   */
  async shellMe(): Promise<MuseShellMe> {
    return await this.read('/api/muse/connectors/drama-shell/me', shellMe)
  }

  /**
   * Create a 剧壳 drama under one request id; 剧壳 places it in the signed-in person's own group. Asking again with the same
   * id and fields answers the drama that request made; a request whose earlier attempt got no answer from 剧壳 fails with
   * `create-uncertain` and is never sent again.
   * @param requestId - Caller-chosen id of this one create, 16–64 of `A-Za-z0-9_-`.
   * @param drama - Title, episode count and kind.
   * @returns The drama and whether this call created it.
   */
  async shellCreate(requestId: string, drama: MuseShellNewDrama): Promise<MuseShellCreated> {
    return await this.read(`/api/muse/connectors/drama-shell/creates/${encodeURIComponent(requestId)}`, shellCreated, drama, 'PUT')
  }

  /**
   * What became of one create request, without calling 剧壳.
   * @param requestId - The id given to {@link shellCreate}.
   * @returns `none` (it never reached 剧壳), `uncertain` (no answer came back) or `created` with the drama id.
   */
  async shellCreateStatus(requestId: string): Promise<MuseShellCreateState> {
    return await this.read(`/api/muse/connectors/drama-shell/creates/${encodeURIComponent(requestId)}`, shellCreateState)
  }

  /**
   * One 剧壳 drama as the upload routes see it.
   * @param dramaId - 剧壳 drama id.
   * @returns The drama, its 所属组, and whether this person may add files to it.
   */
  async shellDrama(dramaId: string): Promise<MuseShellDramaInfo> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}`, shellDramaInfo)
  }

  /**
   * Every file of one 剧壳 drama, of every kind.
   * @param dramaId - 剧壳 drama id.
   * @returns The files with their names, kinds, episodes, sizes and md5 where 剧壳 lists one.
   */
  async shellFiles(dramaId: string): Promise<MuseShellFile[]> {
    return (await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files`, shellFiles)).items
  }

  /**
   * Ask for a signed address to PUT one file of at most 5 MiB.
   * @param dramaId - 剧壳 drama id.
   * @param file - Name, kind and content type.
   * @returns The address, its headers and the storage key to register.
   */
  async shellPresign(dramaId: string, file: MuseShellFileType): Promise<MuseShellPresigned> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files/presign`, presigned, file)
  }

  /**
   * Register a file whose bytes were PUT to its signed address.
   * @param dramaId - 剧壳 drama id.
   * @param file - The storage key and the file's fields.
   * @returns The registered file.
   */
  async shellRegister(dramaId: string, file: MuseShellFileFields & { object_key: string }): Promise<MuseShellFile> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files`, shellFile, file)
  }

  /**
   * Register a file 剧壳 already holds with the same md5, without sending its bytes.
   * @param dramaId - 剧壳 drama id.
   * @param file - The file's fields.
   * @returns Whether 剧壳 had it, and the registered file when it did.
   */
  async shellInstant(dramaId: string, file: MuseShellFileFields): Promise<z.infer<typeof instantAnswer>> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files/instant`, instantAnswer, file)
  }

  /**
   * Start a multipart upload.
   * @param dramaId - 剧壳 drama id.
   * @param file - Name, kind, content type, part count and episode.
   * @returns One signed address per part and the ids to complete or abort.
   */
  async shellMultipartInit(dramaId: string,
    file: MuseShellFileType & { part_count: number; episode_no?: number }): Promise<MuseShellMultipart> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files/multipart/init`, multipart, file)
  }

  /**
   * Finish a multipart upload and register the file.
   * @param dramaId - 剧壳 drama id.
   * @param file - The upload ids, each part's ETag and the file's fields.
   * @returns The registered file.
   */
  async shellMultipartComplete(dramaId: string,
    file: MuseShellFileFields & { object_key: string; upload_id: string; parts: Array<{ part_number: number; etag: string }> },
  ): Promise<MuseShellFile> {
    return await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files/multipart/complete`, shellFile, file)
  }

  /**
   * Give up a multipart upload.
   * @param dramaId - 剧壳 drama id.
   * @param upload - The upload ids.
   */
  async shellMultipartAbort(dramaId: string, upload: { object_key: string; upload_id: string }): Promise<void> {
    await this.read(`/api/muse/connectors/drama-shell/dramas/${encodeURIComponent(dramaId)}/files/multipart/abort`, z.object({ aborted: z.boolean() }), upload)
  }

  /** Abort requests still running. */
  dispose(): void {
    this.stop.abort()
  }

  // A GET, or `body` as JSON by POST or the given method; `labels` become the call-label headers.
  private async read<T>(path: string, schema: z.ZodType<T>, body?: object, method: 'POST' | 'PUT' = 'POST', labels: MuseCallLabels = {}): Promise<T> {
    let session
    try { session = await readMuseSession(this.options.sessionFile, this.origin) }
    catch (_error) { throw new MuseConnectorError('unavailable') }
    if (session === null) throw new MuseConnectorError('sign-in-required')
    const timeout = AbortSignal.timeout(this.options.requestTimeoutMs)
    let response: Response
    try {
      response = await (this.options.fetcher ?? fetch)(new URL(path, this.origin), {
        redirect: 'manual', signal: AbortSignal.any([this.stop.signal, timeout]),
        headers: { cookie: session.cookie, origin: this.origin, accept: 'application/json', ...museCallLabelHeaders(labels), ...body === undefined ? {} : { 'content-type': 'application/json' } },
        ...body === undefined ? {} : { method, body: JSON.stringify(body) },
      })
    } catch (_error) {
      throw new MuseConnectorError(timeout.aborted ? 'timeout' : 'unavailable')
    }
    let value: unknown
    try {
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > this.options.maxReplyBytes) throw new MuseConnectorError('invalid-response')
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength > this.options.maxReplyBytes) throw new MuseConnectorError('invalid-response')
      value = bytes.byteLength === 0 ? undefined : JSON.parse(new TextDecoder().decode(bytes))
    } catch (error) {
      if (!response.ok) throw new MuseConnectorError(byStatus(response.status))
      if (error instanceof MuseConnectorError) throw error
      throw new MuseConnectorError(timeout.aborted ? 'timeout' : 'invalid-response')
    }
    if (!response.ok) {
      const body = value as { code?: unknown; reason?: unknown } | undefined
      const named = typeof body?.code === 'string' ? CODES[body.code] : undefined
      const reason = typeof body?.reason === 'string' && body.reason.length <= 200 ? body.reason : undefined
      throw new MuseConnectorError(named ?? byStatus(response.status), reason)
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new MuseConnectorError('invalid-response')
    if (JSON.stringify(parsed.data).includes(session.cookie.slice(session.cookie.indexOf('=') + 1))) throw new MuseConnectorError('invalid-response')
    return parsed.data
  }
}
