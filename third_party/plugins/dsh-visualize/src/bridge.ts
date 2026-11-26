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
 * Every source says who may have it, and is asked at each read: when a call
 * makes a card, and whenever a card's browser half reads on. What a page says
 * about itself decides nothing. A page names the call that made its card; the
 * Host finds that call in its own record, reads only what the call declared
 * and was given, and asks the source about the conversation the record names.
 *
 * @module @nagi-ovo/dsh-visualize/bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import {
  actionArgsFrom, dataKey, dataParamsFrom, followable, grantedParams, isDataName, mediaHostsFrom, mediaItemsFrom, mediaRefsFrom, refusedReading,
  ACTION_NOT_SENT, ACTION_ROUTE_PATH, DATA_ROUTE_PATH, MEDIA_ROUTE_PATH, MEDIA_UNAVAILABLE,
  type ActionArgs, type ActionOutcome, type CardData, type DataParams, type DataReading, type DataValue, type MediaItem, type MediaSize,
} from './data-protocol.ts'
import { visualizeMetaFrom } from './fragment.ts'

/** Cordis plugin name. */
export const name = 'dsh-visualize-bridge'

/** Who asks for a reading, as the Host knows it. */
export interface DataCaller {
  /** The conversation the card belongs to. */
  readonly sessionId: string | undefined
  /**
   * The messages of that conversation, newest last, while the call that makes a
   * card runs. A later read has none: the turn that made the card is over, and
   * was asked about when it ran.
   */
  readonly messages?: (() => readonly unknown[]) | undefined
}

/** What one read is for. */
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
  /**
   * An answer younger than this is given again instead of asking the service;
   * a function decides per read, for a source whose parameters ask for things
   * that change at different speeds.
   */
  readonly freshMs: number | ((params: DataParams) => number)
  /** Field of `data` holding rows; rows go from its end until the answer fits, and `more` counts them. */
  readonly rows?: string | undefined
  /**
   * Size ceiling in bytes of one answer a card's browser half reads, where it
   * is above the deployment's. What is recorded with a card stays within the
   * deployment's ceiling.
   */
  readonly maxBytes?: number | undefined
  /** Links to the outputs its rows name, where it has any. */
  readonly media?: DataMedia | undefined
  /** For the model, where a call gets nothing: who may have this source. */
  readonly rule: string
  /**
   * Whether this caller may have the source now. Asked before every read, also
   * one that would be answered from an earlier reading, and again before the
   * answer is given.
   */
  admits(caller: DataCaller): boolean | Promise<boolean>
  /**
   * Read the service now. An error whose `expose` is true has a message for
   * the reader; any other reads as unavailable.
   */
  read(request: DataReadRequest): Promise<DataAnswer>
}

/** The outputs a source's rows name by reference, and how to get links to them. */
export interface DataMedia {
  /** Origins its links come from, such as `https://bucket.example.com`; a card loads images and media from these alone. */
  readonly hosts: readonly string[]
  /**
   * Links for references, in their order: each for one file and short-lived.
   * Who may see which output is the service's to decide; a failure's text is
   * for the reader. The links go to the card's browser half only, never into
   * a record or to the model.
   */
  read(refs: readonly string[], size: MediaSize, request: { readonly sessionId?: string | undefined; readonly signal: AbortSignal }): Promise<readonly MediaItem[]>
}

/** A reader's press on a card's form, for the conversation the card is in. */
export interface CardAction {
  readonly sessionId: string
  /** The tool the form asks for, one the deployment lists. */
  readonly action: string
  /** The form's values, as the reader left them. */
  readonly args: ActionArgs
  /** The pressed button's words. */
  readonly label: string
}

/**
 * Who hands a press to the conversation. A card never calls a tool itself: the
 * actor puts the reader's request into the conversation as the reader's own
 * message, and the conversation's agent makes the call, with every check the
 * tool has.
 */
export interface CardActor {
  /** For the reader, where a press is refused: who may press. */
  readonly rule: string
  /** Whether a press in this conversation may be handed on now. */
  admits(caller: DataCaller): boolean | Promise<boolean>
  /** Hand it on; resolves once the conversation has it. An error whose `expose` is true has a message for the reader. */
  act(action: CardAction): Promise<void>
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
  /** Tools a card's form may ask for, by name. None by default. */
  actions: string[]
}

/** Schemastery configuration validated by the Loader. */
export const Config: z<Config> = z.object({
  sources: z.array(z.string()).default([]),
  maxSources: z.natural().min(1).default(4),
  maxAnswerBytes: z.natural().min(256).default(4096),
  readTimeoutMs: z.natural().min(100).default(25_000),
  actions: z.array(z.string()).default([]),
})

/** Failure text where a source gave none for the reader. */
export const UNAVAILABLE = '暂时读不到'

/** Where a press asks for a tool no card may ask for here. */
export const ACTION_UNOFFERED = '这张卡上的按钮在这里不能用'

/** Readings kept for sharing. */
const KEPT_READINGS = 100

/** Cards whose call is remembered, and how long an unknown one stays unknown. */
const KEPT_CARDS = 500
const UNKNOWN_MS = 30_000

/** What a call declared and was given. */
export type CardUse = Pick<CardData, 'source' | 'params'>

/** Find a call in the Host's record of its conversation; undefined when it made no card. */
export type CardLookup = (sessionId: string, callId: string) => Promise<readonly CardData[] | undefined>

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
  private readonly watchers = new Set<() => void>()
  private readonly readings = new Map<string, { at: number; value?: BridgeReading; pending?: Promise<BridgeReading> }>()
  private readonly cards = new Map<string, { at: number; uses: Promise<readonly CardUse[] | undefined>; known: boolean }>()
  private actor: CardActor | undefined

  /**
   * @param config - validated deployment configuration.
   * @param now - the clock.
   * @param lookup - the Host's record of calls; without one, only the calls of this run are known.
   */
  constructor(
    private readonly config: Config, private readonly now: () => number = Date.now,
    private readonly lookup: CardLookup = () => Promise.resolve(undefined),
  ) {}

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
    this.changed()
    return () => {
      if (this.registered.get(source.name) !== source) return
      this.registered.delete(source.name)
      for (const key of this.readings.keys()) if (key.startsWith(`${source.name}\n`)) this.readings.delete(key)
      this.changed()
    }
  }

  /**
   * Take presses on cards' forms. One actor at a time.
   * @param actor - who hands a press to its conversation.
   * @returns its removal.
   */
  registerActor(actor: CardActor): () => void {
    if (this.actor !== undefined) throw new Error('dsh-visualize: a card actor is already registered')
    this.actor = actor
    this.changed()
    return () => {
      if (this.actor !== actor) return
      this.actor = undefined
      this.changed()
    }
  }

  /**
   * The tools a card's form may ask for now.
   * @returns the deployment's list where an actor takes presses, else none.
   */
  actions(): string[] {
    return this.actor === undefined ? [] : this.config.actions.filter(isDataName)
  }

  /**
   * Hand a reader's press to its conversation, for a caller the actor admits.
   * @param caller - the conversation of the card.
   * @param action - the tool asked for, with the form's values and the button's words.
   * @returns whether it was handed on, or why not.
   */
  async act(caller: DataCaller, { action, args, label }: Omit<CardAction, 'sessionId'>): Promise<ActionOutcome> {
    const actor = this.actor
    if (actor === undefined || !this.actions().includes(action) || caller.sessionId === undefined) return { outcome: 'refused', text: ACTION_UNOFFERED }
    let admitted = false
    try {
      admitted = await actor.admits(caller)
    } catch {
      admitted = false
    }
    if (!admitted) return { outcome: 'refused', text: actor.rule }
    try {
      await actor.act({ sessionId: caller.sessionId, action, args, label })
      return { outcome: 'sent' }
    } catch (error) {
      return { outcome: 'failed', text: failureText(error) === UNAVAILABLE ? ACTION_NOT_SENT : failureText(error) }
    }
  }

  /**
   * Hear when a source is offered or withdrawn, so that what tells the model
   * about the sources is said again.
   * @param listener - called after each change; it reads {@link sources} itself.
   * @returns its removal.
   */
  watch(listener: () => void): () => void {
    this.watchers.add(listener)
    return () => { this.watchers.delete(listener) }
  }

  private changed(): void {
    for (const listener of [...this.watchers]) listener()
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
   * Remember what a call that just made a card declared, for its later reads.
   * @param sessionId - the conversation of the call.
   * @param callId - the call.
   * @param data - what it declared, with the readings it was given.
   */
  noteCard(sessionId: string, callId: string, data: readonly CardData[]): void {
    this.remember(`${sessionId}\n${callId}`, Promise.resolve(followable(data)), true)
  }

  /**
   * What a recorded call declared and was given.
   * @param sessionId - the conversation the call is said to belong to.
   * @param callId - the call.
   * @returns its declared sources, or undefined when that conversation has no such card.
   */
  card(sessionId: string, callId: string): Promise<readonly CardUse[] | undefined> {
    const key = `${sessionId}\n${callId}`
    const held = this.cards.get(key)
    if (held !== undefined && (held.known || this.now() - held.at < UNKNOWN_MS)) return held.uses
    const uses = this.lookup(sessionId, callId).then(data => data === undefined ? undefined : followable(data), () => undefined)
    const entry = this.remember(key, uses, false)
    void uses.then((found) => { entry.known = found !== undefined })
    return uses
  }

  private remember(key: string, uses: Promise<readonly CardUse[] | undefined>, known: boolean): { known: boolean } {
    const entry = { at: this.now(), uses, known }
    this.cards.delete(key)
    this.cards.set(key, entry)
    while (this.cards.size > KEPT_CARDS) this.cards.delete(this.cards.keys().next().value as string)
    return entry
  }

  /**
   * Read one source for a caller, or give the reading that is young enough. A
   * failure is a reading too, so a card and the model can say what is missing;
   * a refusal says nothing of the source.
   * @param source - a source from {@link sources}.
   * @param request - caller, parameters and zone.
   * @returns the reading and the model's line.
   */
  async read(
    source: DataSource,
    { caller, params, timeZone }: { readonly caller: DataCaller; readonly params: DataParams; readonly timeZone?: string | undefined },
  ): Promise<BridgeReading> {
    if (!await this.admits(source, caller)) return this.refuse(source)
    const value = await this.shared(source, { params, sessionId: caller.sessionId, timeZone })
    // Who may have it can change while the service answers.
    return await this.admits(source, caller) ? value : this.refuse(source)
  }

  /**
   * A reading as a card's record keeps it: within the deployment's size
   * ceiling, rows dropped from the end, whatever the source's own ceiling
   * for the reads that follow.
   * @param source - the source read.
   * @param reading - the reading.
   * @returns the reading to record.
   */
  recorded(source: DataSource, reading: DataReading): DataReading {
    if (!('data' in reading)) return reading
    const data = boundData(reading.data, source.rows, this.config.maxAnswerBytes)
    return data === undefined ? { at: reading.at, failure: UNAVAILABLE } : { at: reading.at, data }
  }

  /**
   * Links to outputs of a source, for a caller it admits. Nothing is shared or
   * kept: each link is fresh, and is never recorded.
   * @param source - a source from {@link sources} that has media.
   * @param request - caller, references and size.
   * @returns one item per reference, in order; a refusal or failure is a failure item for each.
   */
  async media(
    source: DataSource,
    { caller, refs, size }: { readonly caller: DataCaller; readonly refs: readonly string[]; readonly size: MediaSize },
  ): Promise<MediaItem[]> {
    const media = source.media
    const hosts = mediaHostsFrom(media?.hosts) ?? []
    const failed = (failure: string): MediaItem[] => refs.map(ref => ({ ref, failure }))
    if (media === undefined || hosts.length === 0) return failed(MEDIA_UNAVAILABLE)
    if (!await this.admits(source, caller)) return failed(source.rule)
    let items: readonly MediaItem[]
    try {
      items = await media.read(refs, size, { sessionId: caller.sessionId, signal: AbortSignal.timeout(this.config.readTimeoutMs) })
    } catch (error) {
      return failed(failureText(error) === UNAVAILABLE ? MEDIA_UNAVAILABLE : failureText(error))
    }
    if (!await this.admits(source, caller)) return failed(source.rule)
    return mediaItemsFrom(items, refs, hosts)
  }

  private async admits(source: DataSource, caller: DataCaller): Promise<boolean> {
    try {
      return await source.admits(caller)
    } catch {
      return false
    }
  }

  private refuse(source: DataSource): BridgeReading {
    return { reading: refusedReading(this.now()), summary: source.rule }
  }

  private shared(source: DataSource, request: Omit<DataReadRequest, 'signal'>): Promise<BridgeReading> {
    const key = `${source.name}\n${dataKey(source.name, request.params)}\n${request.sessionId ?? ''}\n${request.timeZone ?? ''}`
    const known = this.readings.get(key)
    if (known?.pending !== undefined) return known.pending
    const freshMs = typeof source.freshMs === 'function' ? source.freshMs(request.params) : source.freshMs
    if (known?.value !== undefined && this.now() - known.at < freshMs) return Promise.resolve(known.value)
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
      const maxBytes = Math.max(source.maxBytes ?? 0, this.config.maxAnswerBytes)
      const data = boundData(answer.data, source.rows, maxBytes)
      if (data === undefined) throw new Error(`dsh-visualize: source "${source.name}" answered more than ${String(maxBytes)} bytes`)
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
 * Answer one read from a card's browser half. The page names a call; what it
 * may read is what the Host recorded for that call in that conversation.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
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
  const sessionId = short(body['sessionId'])
  const callId = short(body['callId'])
  if (sessionId === undefined || callId === undefined) return reply({ code: 'invalid' }, 400)
  const uses = await bridge.card(sessionId, callId)
  const granted = uses === undefined ? undefined : grantedParams(uses, source.name, params)
  if (granted === undefined) return reply({ code: uses === undefined ? 'no-card' : 'not-declared' }, 403)
  const { reading } = await bridge.read(source, { caller: { sessionId }, params: granted, timeZone: short(body['timeZone']) })
  return reply({ reading })
}

const MAX_PARAM_TEXT = 200

/**
 * Answer one request for links from a card's browser half. The page names a
 * call; links are given only for a source that call declared and was not refused.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
 * @returns `{ items }`, or an error status.
 */
export async function handleMediaRequest(bridge: VisualizeBridge, request: Request): Promise<Response> {
  const text = await request.text()
  if (text.length > MAX_MEDIA_REQUEST_CHARS) return reply({ code: 'invalid' }, 400)
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return reply({ code: 'invalid' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return reply({ code: 'invalid' }, 400)
  }
  const refs = mediaRefsFrom(body['refs'])
  const size = body['size']
  if (!isDataName(body['source']) || refs === undefined || (size !== 'thumb' && size !== 'full')) return reply({ code: 'invalid' }, 400)
  const source = bridge.source(body['source'])
  if (source?.media === undefined) return reply({ code: 'not-offered' }, 404)
  const short = (value: unknown): string | undefined => typeof value === 'string' && value !== '' && value.length <= MAX_PARAM_TEXT ? value : undefined
  const sessionId = short(body['sessionId'])
  const callId = short(body['callId'])
  if (sessionId === undefined || callId === undefined) return reply({ code: 'invalid' }, 400)
  const uses = await bridge.card(sessionId, callId)
  if (uses === undefined || !uses.some(use => use.source === source.name)) return reply({ code: uses === undefined ? 'no-card' : 'not-declared' }, 403)
  return reply({ items: await bridge.media(source, { caller: { sessionId }, refs, size }) })
}

/** Largest media request body the route reads: 120 references of 200 characters, and the rest. */
const MAX_MEDIA_REQUEST_CHARS = 32_768

/** Largest press body the route reads: the form's values, and the rest. */
const MAX_ACTION_REQUEST_CHARS = 12_288

/**
 * Hand one press from a card's browser half to its conversation. The page
 * names a call; a press counts only for a card the Host recorded in that
 * conversation, for a tool the deployment lists.
 * @param bridge - the registry.
 * @param request - an authenticated request from the owner's dsh web page.
 * @returns the outcome, or an error status.
 */
export async function handleActionRequest(bridge: VisualizeBridge, request: Request): Promise<Response> {
  const text = await request.text()
  if (text.length > MAX_ACTION_REQUEST_CHARS) return reply({ code: 'invalid' }, 400)
  let body: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null) return reply({ code: 'invalid' }, 400)
    body = parsed as Record<string, unknown>
  } catch {
    return reply({ code: 'invalid' }, 400)
  }
  const args = actionArgsFrom(body['args'])
  const label = typeof body['label'] === 'string' ? body['label'].slice(0, 40) : ''
  if (!isDataName(body['action']) || args === undefined) return reply({ code: 'invalid' }, 400)
  if (!bridge.actions().includes(body['action'])) return reply({ code: 'not-offered' }, 404)
  const short = (value: unknown): string | undefined => typeof value === 'string' && value !== '' && value.length <= MAX_PARAM_TEXT ? value : undefined
  const sessionId = short(body['sessionId'])
  const callId = short(body['callId'])
  if (sessionId === undefined || callId === undefined) return reply({ code: 'invalid' }, 400)
  if (await bridge.card(sessionId, callId) === undefined) return reply({ code: 'no-card' }, 403)
  return reply(await bridge.act({ sessionId }, { action: body['action'], args, label }))
}

/** The slice of the Host's session query a lookup needs. */
interface SessionQuery {
  observeSession(sessionId: string, options: { readonly signal: AbortSignal; readonly projectionMode: 'none' }): Promise<{
    readonly events: readonly { readonly type: string; readonly data: unknown }[]
    [Symbol.dispose](): void
  }>
}

/**
 * Find a call's card in the record of its conversation.
 * @param events - the conversation's events, in log order.
 * @param callId - the call.
 * @returns its declared sources with the readings it was given, or undefined when the call made no card.
 */
export function recordedCard(events: readonly { readonly type: string; readonly data: unknown }[], callId: string): readonly CardData[] | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const { type, data } = events[index]!
    if (type !== 'tool/result') continue
    const { message, meta: recorded } = data as { message?: { isError?: unknown; source?: { callId?: unknown } }; meta?: unknown }
    if (message?.source?.callId !== callId) continue
    const meta = message.isError === true ? undefined : visualizeMetaFrom(recorded)
    return meta === undefined ? undefined : meta.data ?? []
  }
  return undefined
}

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
 * the cards read through. The channel authenticates the browser, checks Host
 * and Origin, and lets only the owner reach the route.
 * @param ctx - registrant context.
 * @param config - validated deployment configuration.
 */
export function apply(ctx: Context, config: Config): void {
  const bridge = new VisualizeBridge(config, Date.now, async (sessionId, callId) => {
    const query = ctx.get('sessionQuery') as Partial<SessionQuery> | undefined
    if (typeof query?.observeSession !== 'function') return undefined
    const observation = await query.observeSession(sessionId, { signal: AbortSignal.timeout(config.readTimeoutMs), projectionMode: 'none' })
    try {
      return recordedCard(observation.events, callId)
    } finally {
      observation[Symbol.dispose]()
    }
  })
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
    scope.effect(() => register({
      path: MEDIA_ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => await handleMediaRequest(bridge, request),
    }), 'dsh-visualize: output links route')
    scope.effect(() => register({
      path: ACTION_ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async request => await handleActionRequest(bridge, request),
    }), 'dsh-visualize: card press route')
  })
}
