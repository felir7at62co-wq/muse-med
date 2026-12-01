// Muse: the app's link to one computer through the Muse gateway (「我的电脑」), in place of
// DS Bot's encrypted relay. The gateway mounts each computer the person signed in on at
// /desktop/<installation>/ and checks the person on every request. DS Bot on that computer
// answers the same calls the phone link carries, at POST api/bot ({ endpoint, payload }), and
// streams its live feed at GET api/bot/feed (Server-Sent Events). The computer ends each feed
// read after a few seconds and replays `hello` (and any reply being written) at the start of
// the next, so the client reads it again at once; events published in the short gap between two
// reads are not replayed, so each later read also asks the app to re-read the team (`live`).
import type { EventPayload } from '../../../link/src/index.ts'
import { MUSE_ORIGIN, museHeaders, notifySignedOut, refusedSession } from './session.ts'

/** What the team link uses of a link to a computer (link/src RpcClient has the same methods). */
export interface LinkClient {
  connect(): Promise<void>
  rpc<TResult = unknown, TParams = unknown>(method: string, params: TParams, options?: { signal?: AbortSignal; timeoutMs?: number }): Promise<TResult>
  onEvent(handler: (event: EventPayload) => void): () => void
  onClose(handler: () => void): () => void
  probe(timeoutMs?: number): void
  close(): Promise<void>
}

const RPC_TIMEOUT_MS = 30_000
// The computer ends a feed read every 6 s; a read with no end for this long is stuck.
const FEED_STALL_MS = 30_000
// Reads that fail one after another before the link counts as dropped.
const FEED_FAILURES = 3
// The least time between the starts of two feed reads, so a read that ends at once never spins.
const FEED_MIN_GAP_MS = 1000

export class GatewayError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 0) {
    super(message)
    this.code = code
    this.status = status
  }
}

/**
 * The failure a gateway status means.
 * @param status - HTTP status of the gateway's answer.
 * @returns The failure.
 */
export function gatewayFailure(status: number): GatewayError {
  if (status === 401) return new GatewayError('AUTH_EXPIRED', 'Muse 登录已失效，请重新登录。', status)
  if (status === 404) return new GatewayError('COMPUTER_UNKNOWN', '这台电脑不在你的电脑列表里了。', status)
  if (status === 503 || status === 502 || status === 504) return new GatewayError('COMPUTER_OFFLINE', '这台电脑上的 Muse 没有在线。', status)
  if (status === 0) return new GatewayError('MUSE_UNREACHABLE', '连不上 Muse，请检查网络。', status)
  return new GatewayError('GATEWAY_FAILED', `Muse 网关出错了（${status}）。`, status)
}

/**
 * Splits Server-Sent Events text into its complete events.
 * @param text - Text read so far that has not been split yet.
 * @returns The complete events and the unfinished rest.
 */
export function splitEvents(text: string): { events: EventPayload[]; rest: string } {
  const events: EventPayload[] = []
  const blocks = text.replace(/\r\n/gu, '\n').split('\n\n')
  const rest = blocks.pop() ?? ''
  for (const block of blocks) {
    let event = 'message'
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /u, ''))
    }
    if (data.length === 0) continue
    const raw = data.join('\n')
    let value: unknown = raw
    try { value = JSON.parse(raw) } catch { value = raw }
    events.push({ event, data: value })
  }
  return { events, rest }
}

export class GatewayClient implements LinkClient {
  private readonly base: string
  private readonly eventHandlers = new Set<(event: EventPayload) => void>()
  private readonly closeHandlers = new Set<() => void>()
  private feed: XMLHttpRequest | null = null
  private stall: ReturnType<typeof setTimeout> | undefined
  private failures = 0
  private reads = 0
  private closed = false

  /**
   * @param deviceId - The computer's installation id in the gateway's list.
   * @param origin - The gateway.
   */
  constructor(deviceId: string, origin = MUSE_ORIGIN) {
    this.base = `${origin}/desktop/${encodeURIComponent(deviceId)}`
  }

  /** Opens the live feed; resolves once the computer answers the first read. */
  async connect(): Promise<void> {
    if (this.closed) throw new GatewayError('CLIENT_CLOSED', 'link closed')
    let off: (() => void) | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        off = this.onClose(() => reject(new GatewayError('CLIENT_CLOSED', 'link closed')))
        void this.read(resolve, reject).catch(reject)
      })
    } catch (error) {
      await this.close()
      throw error
    } finally {
      off?.()
    }
  }

  async rpc<TResult = unknown, TParams = unknown>(method: string, params: TParams, options: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<TResult> {
    if (method !== 'bot') throw new GatewayError('UNSUPPORTED', `${method} is not a DS Bot call`)
    if (this.closed) throw new GatewayError('CLIENT_CLOSED', 'link closed')
    const { endpoint, payload, state } = (params ?? {}) as { endpoint?: string; payload?: unknown; state?: unknown }
    const result = await this.post(String(endpoint ?? ''), payload, options) as { ok?: boolean; state?: unknown }
    // The phone link answers a write with the new team in the same reply; over HTTP the
    // team is a second call to `state` with the same payload the app would send it.
    if (state !== undefined && result?.ok === true) {
      const team = await this.post('state', state, options).catch(() => undefined) as { ok?: boolean; value?: unknown } | undefined
      if (team?.ok === true) return { ...result, state: team.value } as TResult
    }
    return result as TResult
  }

  onEvent(handler: (event: EventPayload) => void): () => void {
    this.eventHandlers.add(handler)
    return () => { this.eventHandlers.delete(handler) }
  }

  onClose(handler: () => void): () => void {
    this.closeHandlers.add(handler)
    if (this.closed) queueMicrotask(() => { if (this.closeHandlers.has(handler)) handler() })
    return () => { this.closeHandlers.delete(handler) }
  }

  /** Checks the computer still answers; a link that does not answer in time is closed. */
  probe(timeoutMs = 2_500): void {
    void this.post('hello', {}, { timeoutMs }).catch(() => { void this.close() })
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.stall)
    const feed = this.feed
    this.feed = null
    feed?.abort()
    for (const handler of [...this.closeHandlers]) handler()
  }

  private async post(endpoint: string, payload: unknown, options: { signal?: AbortSignal; timeoutMs?: number }): Promise<unknown> {
    if (this.closed) throw new GatewayError('CLIENT_CLOSED', 'link closed')
    if (options.signal?.aborted) throw new GatewayError('RPC_ABORTED', `${endpoint} aborted`)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? RPC_TIMEOUT_MS)
    const onAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    const off = this.onClose(onAbort)
    try {
      const response = await fetch(`${this.base}/api/bot`, {
        method: 'POST',
        credentials: 'include',
        headers: await museHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ endpoint, payload: payload ?? {} }),
        signal: controller.signal,
      })
      if (this.closed) throw new GatewayError('CLIENT_CLOSED', 'link closed')
      if (refusedSession(response.status, response.url)) {
        notifySignedOut()
        throw gatewayFailure(401)
      }
      if (!response.ok) throw gatewayFailure(response.status)
      return await response.json()
    } catch (error) {
      if (error instanceof GatewayError) throw error
      if (this.closed) throw new GatewayError('CLIENT_CLOSED', 'link closed')
      if (options.signal?.aborted) throw new GatewayError('RPC_ABORTED', `${endpoint} aborted`)
      if (controller.signal.aborted) throw new GatewayError('RPC_TIMEOUT', `${endpoint} timed out`)
      if (error instanceof SyntaxError) throw error
      throw Object.assign(gatewayFailure(0), { cause: error })
    } finally {
      off()
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
    }
  }

  private nextRead(delay: number): void {
    setTimeout(() => { void this.read().catch(() => this.close()) }, delay)
  }

  // One feed read. `opened`/`failed` settle connect() for the first read only.
  private async read(opened?: () => void, failed?: (error: Error) => void): Promise<void> {
    if (this.closed) return
    const headers = await museHeaders({ accept: 'text/event-stream' })
    if (this.closed) return
    const xhr = new XMLHttpRequest()
    this.feed = xhr
    this.reads += 1
    const startedAt = Date.now()
    const later = this.reads > 1
    let seen = 0
    let pending = ''
    let started = false
    const take = () => {
      const text = xhr.responseText ?? ''
      if (text.length <= seen) return
      pending += text.slice(seen)
      seen = text.length
      const { events, rest } = splitEvents(pending)
      pending = rest
      for (const event of events) this.emit(event)
    }
    const armStall = () => {
      clearTimeout(this.stall)
      this.stall = setTimeout(() => { if (this.feed === xhr) xhr.abort() }, FEED_STALL_MS)
    }
    const settle = (error: GatewayError | null) => {
      clearTimeout(this.stall)
      if (this.feed !== xhr || this.closed) return
      this.feed = null
      if (error === null) {
        this.failures = 0
        this.nextRead(Math.max(0, FEED_MIN_GAP_MS - (Date.now() - startedAt)))
        return
      }
      if (error.code === 'AUTH_EXPIRED') notifySignedOut()
      if (!started && failed !== undefined) { failed(error); return }
      this.failures += 1
      if (error.code === 'AUTH_EXPIRED' || error.code === 'COMPUTER_UNKNOWN' || this.failures >= FEED_FAILURES) { void this.close(); return }
      this.nextRead(1000 * this.failures)
    }
    xhr.open('GET', `${this.base}/api/bot/feed`)
    xhr.withCredentials = true
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value)
    // A feed answer is an event stream; the gateway's sign-in page (a refused session) is not.
    const refused = () => refusedSession(xhr.status, xhr.responseURL)
    const streaming = () => xhr.status === 200 && !refused() && (xhr.getResponseHeader('content-type') ?? '').includes('text/event-stream')
    xhr.onreadystatechange = () => {
      if (xhr.readyState < 2 || started) return
      if (!streaming()) return
      started = true
      this.failures = 0
      opened?.()
      // Events published between two reads are not replayed: ask the app to read the team again.
      if (later) this.emit({ event: 'live', data: { gateway: true } })
    }
    xhr.onprogress = () => { armStall(); take() }
    xhr.onload = () => {
      if (refused()) { settle(gatewayFailure(401)); return }
      if (!streaming()) { settle(gatewayFailure(xhr.status === 200 ? 502 : xhr.status)); return }
      take()
      settle(null)
    }
    xhr.onerror = () => settle(gatewayFailure(0))
    xhr.onabort = () => settle(started ? null : gatewayFailure(0))
    armStall()
    xhr.send()
  }

  private emit(event: EventPayload): void {
    if (this.closed) return
    for (const handler of [...this.eventHandlers]) {
      try { handler(event) } catch { /* one handler's failure stays with it */ }
    }
  }
}
