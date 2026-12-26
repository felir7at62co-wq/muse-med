/**
 * The account gateway's money ledger (`/api/muse/credit/*`) as the person signed in on this computer sees it, and the
 * ledger's refusal sentence on other paid routes.
 *
 * Amounts are fen. The gateway limits every read and transfer to the signed-in person's reach (oneself, a lead's group, a
 * department head's department, everyone for administrators), so nothing here judges who may see or move what. Calls carry
 * the saved login cookie; it never reaches a result. A transfer whose answer is lost is reported `uncertain` and is never
 * sent again here.
 */
import { z } from 'zod'
import { museGatewayOrigin } from './gateway.ts'
import { readMuseAccountJson, sendMuseAccountJson } from './account-details.ts'
import { museSessionIdentity, readMuseSession } from './session.ts'
import type { MuseCreditMe, MuseCreditSummary, MuseCreditTransferResult, MuseCreditTransfers, MuseCreditWallets } from './types.ts'

/** Fixed failures; response bodies and the login never reach a result. */
export type MuseCreditFailure =
  | 'sign-in-required' | 'login-changed' | 'forbidden' | 'not-enough' | 'conflict' | 'invalid' | 'rate-limited' | 'not-configured'
  | 'invalid-response' | 'unavailable' | 'uncertain'

/** Coded money-ledger failure; `reason` is the gateway's own short Chinese sentence where it gave one. */
export class MuseCreditError extends Error {
  /**
   * @param code - Fixed failure category.
   * @param reason - The gateway's sentence, at most 160 characters.
   */
  constructor(readonly code: MuseCreditFailure, readonly reason?: string) {
    super(`Muse money ledger: ${code}`)
  }
}

/** Product origin, private session file and request deadline. */
export interface MuseCreditOptions {
  readonly baseUrl: string
  readonly sessionFile: string
  readonly requestTimeoutMs: number
  readonly fetcher?: typeof fetch
}

/** A wallet id as the gateway names it: `company`, `d:<department>`, `g:<lead>` or `p:<account>`. */
const WALLET = /^(?:company|[dgp]:[A-Za-z0-9_.:@-]{1,80})$/u
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/u
const REASON_MAX_CHARS = 160
const QUOTA_SENTENCE_MAX_CHARS = 200
const PERSONAL_BALANCE_PATH = '/api/muse/credit/me'

const amount = z.number()
const label = z.string().max(200)
const meAnswer = z.object({
  mode: z.enum(['off', 'record', 'enforce']), total_fen: amount, used_fen: amount, left_fen: amount,
  lead_name: label.nullish().transform(value => value ?? null), admin: z.boolean().optional().transform(value => value === true),
  group: label.nullish().transform(value => value ?? null), dept: label.nullish().transform(value => value ?? null),
  dept_name: label.nullish().transform(value => value ?? null),
  by_kind: z.array(z.object({ kind: z.string().max(32), calls: z.number().int().nonnegative(), fen: amount })).max(64),
  week_fen: amount, days_left: z.number().int().nonnegative().nullish().transform(value => value ?? null),
})
const summaryAnswer = z.object({
  by: z.enum(['kind', 'model', 'bot', 'day', 'account']), from: z.number().int(), to: z.number().int(),
  rows: z.array(z.object({ key: z.union([label, z.number()]).nullable(), name: label.nullish().transform(value => value ?? undefined),
    calls: z.number().int().nonnegative(), fen: amount, held_fen: amount.optional(),
    estimated: z.union([z.boolean(), z.number()]).optional() })).max(5000),
})
const walletView = z.object({ id: label, received_fen: amount, given_fen: amount, spent_fen: amount, held_fen: amount,
  left_fen: amount.nullable() })
const transferAnswer = z.object({
  repeated: z.boolean(), legs: z.array(z.object({ from: label, to: label, fen: amount })).max(8),
  from: walletView.optional(), to: walletView.optional(),
})
const walletsAnswer = z.object({
  mode: z.enum(['off', 'record', 'enforce']),
  items: z.array(walletView.extend({ name: label.nullish().transform(value => value ?? undefined) })).max(5000),
})
const transfersAnswer = z.object({
  wallet: label,
  items: z.array(z.object({ requestKey: z.string().max(200), from: label, to: label, fen: amount, actor_name: label.nullish(),
    via: label, reason: z.string().max(400).nullish(), at: z.number().int() })).max(200),
})

/** Who a summary covers: `me`, one account id, `group:<lead>`, `dept:<department>`, or `all` the viewer may see. */
export type MuseCreditWho = string

/** One transfer as Muse asks for it; `requestId` gives the money once however often it is sent. */
export interface MuseCreditTransferRequest {
  readonly requestId: string
  readonly from: string
  readonly to: string
  readonly fen: number
  readonly reason?: string
  /** Private identifier of the login that authorized the transfer. */
  readonly expectedLogin: string
}

/**
 * Whether a refusal sentence reads as the money ledger's own: at most 200 characters, naming 「额度」, without control
 * characters. Anything else is replaced by fixed text before a person or a model sees it.
 * @param sentence - Candidate sentence.
 * @returns True when it can be shown as written.
 */
export function readableQuotaSentence(sentence: string): boolean {
  return sentence.length > 0 && sentence.length <= QUOTA_SENTENCE_MAX_CHARS && sentence.includes('额度')
    && !/[\u0000-\u001f\u007f]/u.test(sentence)
}

/**
 * The money ledger's refusal sentence from a transcription or search answer (`{error, error_code: "quota_exhausted"}`).
 * @param body - Decoded answer.
 * @returns The sentence when the answer is the ledger's refusal and reads as its own, else undefined.
 */
export function ledgerRefusalSentence(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null || Reflect.get(body, 'error_code') !== 'quota_exhausted') return undefined
  const sentence: unknown = Reflect.get(body, 'error')
  return typeof sentence === 'string' && readableQuotaSentence(sentence.trim()) ? sentence.trim() : undefined
}

function failureOf(status: number, code: string | undefined): MuseCreditFailure {
  if (status === 401 || status === 303) return 'sign-in-required'
  if (status === 403) return 'forbidden'
  if (status === 429) return 'rate-limited'
  if (code === 'not_enough') return 'not-enough'
  if (code === 'request_conflict') return 'conflict'
  if (code === 'credit_not_configured') return 'not-configured'
  if (status === 400 || status === 404 || status === 409 || status === 413) return 'invalid'
  return 'unavailable'
}

/** Reads the money ledger and moves money as the person whose Muse login is saved on this computer. */
export class MuseCreditClient {
  private readonly origin: string
  private readonly stop = new AbortController()

  /** @param options - Product origin, private account file and request deadline. */
  constructor(private readonly options: MuseCreditOptions) {
    this.origin = museGatewayOrigin(options.baseUrl)
  }

  /** Abort requests in flight; a transfer stopped after sending is reported `uncertain`. */
  dispose(): void {
    this.stop.abort()
  }

  /**
   * The signed-in person's money. A login replaced or removed before the balance arrives rejects with `login-changed`.
   * @param signal - Caller cancellation.
   * @returns Total, used (with holds) and left in fen, the lead to ask, spending by kind, the last 7 days and days left at that pace.
   */
  async me(signal?: AbortSignal): Promise<MuseCreditMe> {
    return await this.request('GET', PERSONAL_BALANCE_PATH, undefined, meAnswer, signal)
  }

  /**
   * Spending totals within the person's reach.
   * @param query - Grouping, whom it covers and an optional time range in ms.
   * @param signal - Caller cancellation.
   * @returns One row per kind, model, Bot, day or account.
   */
  async summary(query: { readonly by: MuseCreditSummary['by']; readonly who?: MuseCreditWho; readonly from?: number; readonly to?: number },
    signal?: AbortSignal): Promise<MuseCreditSummary> {
    const params = new URLSearchParams({ by: query.by, who: query.who ?? 'me' })
    if (query.from !== undefined) params.set('from', String(query.from))
    if (query.to !== undefined) params.set('to', String(query.to))
    return await this.request('GET', `/api/muse/credit/summary?${params}`, undefined, summaryAnswer, signal)
  }

  /**
   * The wallets the person may move money between: every wallet for administrators, the department's for its head, the
   * group's for its lead, and the people within reach.
   * @param signal - Caller cancellation.
   * @returns The ledger mode and each wallet with what it has received, given, spent, holds and has left.
   */
  async wallets(signal?: AbortSignal): Promise<MuseCreditWallets> {
    return await this.request('GET', '/api/muse/credit/wallets', undefined, walletsAnswer, signal)
  }

  /**
   * The newest transfers into or out of one wallet the person may read.
   * @param wallet - Wallet id; omission reads the person's own.
   * @param signal - Caller cancellation.
   * @param expectedLogin - Original login identifier when recovering a transfer receipt.
   * @returns Up to 50 transfers, newest first.
   */
  async transfers(wallet: string | undefined, signal?: AbortSignal, expectedLogin?: string): Promise<MuseCreditTransfers> {
    if (wallet !== undefined && !WALLET.test(wallet)) throw new MuseCreditError('invalid')
    const query = wallet === undefined ? '' : `?${new URLSearchParams({ wallet })}`
    const answer = await this.request('GET', `/api/muse/credit/transfers${query}`, undefined, transfersAnswer, signal, expectedLogin)
    return { wallet: answer.wallet, items: answer.items.map(item => ({ request_key: item.requestKey, from: item.from, to: item.to,
      fen: item.fen, actor: item.actor_name ?? null, via: item.via, reason: item.reason ?? null, at: item.at })) }
  }

  /**
   * Move money between two wallets within the person's reach, booked as done through Muse. Sent once: a lost answer is
   * `uncertain` and the caller reads the transfers before anything else.
   * @param request - Request id, original login, wallets, whole fen and an optional reason.
   * @param signal - Caller cancellation.
   * @returns The legs booked and both wallets afterwards; `repeated` when the request id was already used for this transfer.
   * @throws {MuseCreditError} `uncertain` when the gateway may have booked it; other codes when it did not.
   */
  async transfer(request: MuseCreditTransferRequest, signal?: AbortSignal): Promise<MuseCreditTransferResult> {
    if (!REQUEST_ID.test(request.requestId) || !WALLET.test(request.from) || !WALLET.test(request.to)
      || !Number.isSafeInteger(request.fen) || request.fen <= 0) throw new MuseCreditError('invalid')
    const body = { request_id: request.requestId, from: request.from, to: request.to, fen: request.fen, via: 'muse',
      ...(request.reason === undefined ? {} : { reason: request.reason.slice(0, 200) }) }
    return await this.request('POST', '/api/muse/credit/transfer', body, transferAnswer, signal, request.expectedLogin)
  }

  /**
   * A POST may book a transfer before cancellation, an unclassified server failure or an unreadable success.
   * @param expectedLogin - The request may use only the credentials from this saved login.
   */
  private async request<T>(method: 'GET' | 'POST', path: string, body: object | undefined, schema: z.ZodType<T>,
    signal: AbortSignal | undefined, expectedLogin?: string): Promise<T> {
    signal?.throwIfAborted()
    const session = await readMuseSession(this.options.sessionFile, this.origin)
    signal?.throwIfAborted()
    if (session === null) throw new MuseCreditError('sign-in-required')
    const moves = method === 'POST'
    if ((moves || expectedLogin !== undefined) && expectedLogin !== museSessionIdentity(session)) {
      throw new MuseCreditError('login-changed')
    }
    const ceiling = AbortSignal.timeout(this.options.requestTimeoutMs)
    const requestSignal = AbortSignal.any([ceiling, this.stop.signal, ...(signal === undefined ? [] : [signal])])
    requestSignal.throwIfAborted()
    let response: Response
    try {
      response = await sendMuseAccountJson(this.options.fetcher ?? fetch, new URL(path, this.origin),
        { method, signal: requestSignal, cookie: session.cookie, origin: this.origin, body })
    } catch (_error) {
      if (moves) throw new MuseCreditError('uncertain')
      signal?.throwIfAborted()
      throw new MuseCreditError('unavailable')
    }
    let value: unknown
    try { value = await readMuseAccountJson(response) }
    catch (_error) {
      // A transfer the gateway answered without a readable body may have been booked.
      if (moves && (response.ok || response.status >= 500)) throw new MuseCreditError('uncertain')
      signal?.throwIfAborted()
      throw new MuseCreditError(response.ok ? 'invalid-response' : failureOf(response.status, undefined))
    }
    if (!response.ok) {
      const code: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'code') : undefined
      const reason: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, 'reason') : undefined
      const failure = failureOf(response.status, typeof code === 'string' ? code : undefined)
      // The gateway can fail while preparing the receipt after it has already booked a transfer.
      if (moves && response.status >= 500 && !(response.status === 503 && code === 'credit_not_configured')) {
        throw new MuseCreditError('uncertain')
      }
      throw new MuseCreditError(failure, typeof reason === 'string' && reason.length > 0 ? reason.slice(0, REASON_MAX_CHARS) : undefined)
    }
    const parsed = schema.safeParse(value)
    if (!parsed.success) throw new MuseCreditError(moves ? 'uncertain' : 'invalid-response')
    if (path === PERSONAL_BALANCE_PATH) {
      // Another Host can replace the saved login while the gateway is answering, even for the same username.
      const current = await readMuseSession(this.options.sessionFile, this.origin)
      signal?.throwIfAborted()
      if (requestSignal.aborted) throw new MuseCreditError('unavailable')
      if (current === null || museSessionIdentity(current) !== museSessionIdentity(session)) throw new MuseCreditError('login-changed')
    }
    return parsed.data
  }
}
