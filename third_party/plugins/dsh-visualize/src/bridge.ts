/**
 * The Host half of live cards: which services a card may read, and the reads
 * themselves. Plugins that own a service register it here as a *source*; the
 * deployment's `sources` list says which of them cards may use; the
 * `visualize` tool records one reading of each source a card declares, and
 * the card's browser half reads on through the route.
 *
 * A source is read as the person signed in on this Host, read-only, and its
 * answer is bounded. Readings are shared: however many cards and windows ask
 * for the same thing, one request is under way, and an answer younger than
 * the source's own `freshMs` is given again.
 *
 * @module @nagi-ovo/dsh-visualize/bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { dataKey, dataParamsFrom, isDataName, DATA_ROUTE_PATH, type DataParams, type DataReading, type DataValue } from './data-protocol.ts'

/** Cordis plugin name. */
export const name = 'dsh-visualize-bridge'

/** Who and what one read is for. */
export interface DataReadRequest {
  readonly params: DataParams
  /** The conversation the card belongs to, for sources that mean something inside one. */
  readonly sessionId?: string | undefined
  /** The reader's time zone, for sources that group by day. */
  readonly timeZone?: string | undefined
  readonly signal: AbortSignal
}

/** What a source answers. */
export interface DataAnswer {
  /** JSON for the card; bounded by the bridge. */
  readonly data: DataValue
  /** One line for the model, with the numbers that matter. */
  readonly summary: string
}

/** A service a card can read. */
export interface DataSource {
  /** Name a card declares, a lowercase identifier. */
  readonly name: string
  /** Name for the reader, shown in the card header. */
  readonly label: string
  /** For the model: what it reports, its parameters, and its fields. */
  readonly description: string
  /** An answer younger than this is given again instead of asking the service. */
  readonly freshMs: number
  /** Field of `data` holding rows; rows go from its end until the answer fits, and `more` counts them. */
  readonly rows?: string | undefined
  /**
   * Read the service now. An error whose `expose` is true has a message for
   * the reader; any other reads as unavailable.
   */
  read(request: DataReadRequest): Promise<DataAnswer>
}

/** One read through the bridge: what the card gets, and the model's line. */
export interface BridgeReading {
  readonly reading: DataReading
  readonly summary: string
}

/** Deployment configuration. */
export interface Config {
  /** Sources cards may use, by name, in the order the skill lists them. None by default. */
  sources: string[]
  /** Sources one card may declare. */
  maxSources: number
  /** Size ceiling in bytes of one answer, as recorded with the card. */
  maxAnswerBytes: number
  /** How long one read may take. */
  readTimeoutMs: number
}

/** Schemastery configuration validated by the Loader. */
export const Config: z<Config> = z.object({
  sources: z.array(z.string()).default([]),
  maxSources: z.natural().min(1).default(4),
  maxAnswerBytes: z.natural().min(256).default(4096),
  readTimeoutMs: z.natural().min(100).default(25_000),
})

/** Failure text where a source gave none for the reader. */
export const UNAVAILABLE = '暂时读不到'

/** Readings kept for sharing. */
const KEPT_READINGS = 100

const bytesOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value) ?? '')

/**
 * Fit an answer into the size ceiling by dropping rows from its end.
 * @param data - the answer.
 * @param rows - the field holding its rows, if any.
 * @param maxBytes - the ceiling.
 * @returns the answer, or undefined when it does not fit without rows either.
 */
export function boundData(data: DataValue, rows: string | undefined, maxBytes: number): DataValue | undefined {
  const all = rows === undefined ? undefined : data[rows]
  if (bytesOf(data) <= maxBytes) return data
  if (rows === undefined || !Array.isArray(all)) return undefined
  const kept = [...all]
  while (kept.length > 0) {
    kept.pop()
    const bounded: DataValue = { ...data, [rows]: kept, more: all.length - kept.length }
    if (bytesOf(bounded) <= maxBytes) return bounded
  }
  return undefined
}

const failureText = (error: unknown): string => {
  const { expose, message } = (error ?? {}) as { expose?: unknown; message?: unknown }
  return expose === true && typeof message === 'string' && message !== '' ? message.slice(0, 200) : UNAVAILABLE
}

/** The registry of sources and the reads of them. */
export class VisualizeBridge {
  private readonly registered = new Map<string, DataSource>()
  private readonly readings = new Map<string, { at: number; value?: BridgeReading; pending?: Promise<BridgeReading> }>()

  constructor(private readonly config: Config, private readonly now: () => number = Date.now) {}

  /** Sources one card may declare. */
  get maxSources(): number { return this.config.maxSources }

  /**
   * Offer a service to cards. It is readable only when the deployment lists it.
   * @param source - the source.
   * @returns its removal.
   */
  register(source: DataSource): () => void {
    if (!isDataName(source.name)) throw new Error(`dsh-visualize: invalid source name ${JSON.stringify(source.name)}`)
    if (this.registered.has(source.name)) throw new Error(`dsh-visualize: source "${source.name}" is already registered`)
    this.registered.set(source.name, source)
    return () => {
      if (this.registered.get(source.name) !== source) return
      this.registered.delete(source.name)
      for (const key of this.readings.keys()) if (key.startsWith(`${source.name}\n`)) this.readings.delete(key)
    }
  }

  /**
   * The sources cards may use now.
   * @returns the registered ones the deployment lists, in its order.
   */
  sources(): DataSource[] {
    return this.config.sources.flatMap((entry) => {
      const source = this.registered.get(entry)
      return source === undefined ? [] : [source]
    })
  }

  /**
   * A source cards may use.
   * @param source - its name.
   * @returns the source, or undefined when the deployment does not list it or nothing registered it.
   */
  source(source: string): DataSource | undefined {
    return this.config.sources.includes(source) ? this.registered.get(source) : undefined
  }

  /**
   * Read one source, or give the reading that is young enough. A failure is a
   * reading too, so a card and the model can say what is missing.
   * @param source - a source from {@link sources}.
   * @param request - parameters, conversation and zone.
   * @returns the reading and the model's line.
   */
  read(source: DataSource, request: Omit<DataReadRequest, 'signal'>): Promise<BridgeReading> {
    const key = `${source.name}\n${dataKey(source.name, request.params)}\n${request.sessionId ?? ''}\n${request.timeZone ?? ''}`
    const known = this.readings.get(key)
    if (known?.pending !== undefined) return known.pending
    if (known?.value !== undefined && this.now() - known.at < source.freshMs) return Promise.resolve(known.value)
    // The read is shared, so one caller that stops waiting does not cancel it for the others.
    const pending = this.ask(source, request).then((value) => {
      this.readings.delete(key)
      // A failure is not kept: the next one to ask tries again.
      if ('data' in value.reading && this.registered.get(source.name) === source) this.readings.set(key, { at: this.now(), value })
      while (this.readings.size > KEPT_READINGS) this.readings.delete(this.readings.keys().next().value as string)
      return value
    })
    this.readings.set(key, { ...known, at: known?.at ?? 0, pending })
    return pending
  }

  private async ask(source: DataSource, request: Omit<DataReadRequest, 'signal'>): Promise<BridgeReading> {
    try {
      const answer = await source.read({ ...request, signal: AbortSignal.timeout(this.config.readTimeoutMs) })
      const data = boundData(answer.data, source.rows, this.config.maxAnswerBytes)
      if (data === undefined) throw new Error(`dsh-visualize: source "${source.name}" answered more than ${String(this.config.maxAnswerBytes)} bytes`)
      return { reading: { at: this.now(), data }, summary: answer.summary }
    } catch (error) {
      const failure = failureText(error)
      return { reading: { at: this.now(), failure }, summary: failure }
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Services generated cards may read. */
    visualizeBridge: VisualizeBridge
  }
}

/** Largest request body the route reads. */
const MAX_REQUEST_CHARS = 4096

const reply = (value: unknown, status = 200): Response => Response.json(value, { status, headers: { 'cache-control': 'no-store' } })

/**
 * Answer one read from a card's browser half.
 * @param bridge - the registry.
 * @param request - an authenticated request from the dsh web page.
 * @returns `{ reading }`, or an error status.
 */
export async function handleDataRequest(bridge: VisualizeBridge, request: Request): Promise<Response> {
  const text = await request.text()
  if (text.length > MAX_REQUEST_CHARS) return reply({ code: 'invalid' }, 400)
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return reply({ code: 'invalid' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return reply({ code: 'invalid' }, 400)
  }
  const params = dataParamsFrom(body['params'])
  if (!isDataName(body['source']) || params === undefined) return reply({ code: 'invalid' }, 400)
  const source = bridge.source(body['source'])
  if (source === undefined) return reply({ code: 'not-offered' }, 404)
  const short = (value: unknown): string | undefined => typeof value === 'string' && value !== '' && value.length <= MAX_PARAM_TEXT ? value : undefined
  const { reading } = await bridge.read(source, { params, sessionId: short(body['sessionId']), timeZone: short(body['timeZone']) })
  return reply({ reading })
}

const MAX_PARAM_TEXT = 200

/** The exact-route registry on the host's authenticated `/api` channel (dsh 0.1.7+). */
interface ConnectionFetch {
  register(route: {
    path: string
    methods: readonly ('GET' | 'HEAD' | 'POST')[]
    requestBody: 'buffered' | 'streaming'
    fetch: (request: Request) => Promise<Response>
  }): () => unknown
}

/**
 * Provide the registry and, where the Host has the `/api` channel, the route
 * the cards read through. The channel authenticates the browser and checks
 * Host and Origin before the route runs.
 * @param ctx - registrant context.
 * @param config - validated deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const bridge = new VisualizeBridge(config)
  ctx.provide('visualizeBridge', bridge)
  ctx.inject(['connection'], (scope) => {
    const fetch = (scope.get('connection') as { fetch?: Partial<ConnectionFetch> } | undefined)?.fetch
    if (typeof fetch?.register !== 'function') return
    const register = fetch.register.bind(fetch) as ConnectionFetch['register']
    scope.effect(() => register({
      path: DATA_ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => await handleDataRequest(bridge, request),
    }), 'dsh-visualize: live data route')
  })
}
