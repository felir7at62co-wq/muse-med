/**
 * What a card, the card's browser half and the Host agree on about live data:
 * the declared uses persisted with a card, the readings behind them, and the
 * messages between a frame and the card around it. Pure, so the node half,
 * the browser half and the specs load it unchanged.
 *
 * A frame never reaches a service. It asks the card around it for a source
 * the call declared; the card reads it through the Host and posts the
 * readings in. Everything here is read-only.
 *
 * @module @nagi-ovo/dsh-visualize/data-protocol
 */

/** Exact route on the host's authenticated `/api` channel that reads one source. */
export const DATA_ROUTE_PATH = '/api/dsh-visualize/data'

/** Wire type of the frame→card request to open or close one subscription. */
export const DATA_MESSAGE_TYPE = 'dsh-visualize:data'

/** Wire type of the card→frame reading of one subscription. */
export const READING_MESSAGE_TYPE = 'dsh-visualize:reading'

/** Subscriptions one frame may hold at a time. */
export const MAX_SUBSCRIPTIONS = 8

/** Parameters one request may carry, and the longest text of one. */
export const MAX_PARAMS = 8
export const MAX_PARAM_CHARS = 200

/** Parameters of one read: names the source knows, scalar values. */
export type DataParams = Record<string, string | number | boolean>

/** Any JSON. */
export type DataJson = string | number | boolean | null | DataJson[] | { [key: string]: DataJson }

/** JSON a source answers with. */
export type DataValue = Record<string, DataJson>

/** One reading of a source: its data, or why there is none. */
export type DataReading =
  | { at: number; data: DataValue }
  | { at: number; failure: string; refused?: true }

/** Failure text of a source this conversation may not have. */
export const REFUSED_TEXT = '这段对话里看不到'

/**
 * The reading of a source the asking conversation may not have. It says only that.
 * @param at - when it was refused.
 * @returns the reading.
 */
export function refusedReading(at: number): DataReading {
  return { at, failure: REFUSED_TEXT, refused: true }
}

/**
 * Whether a reading says the conversation may not have the source.
 * @param reading - the reading.
 * @returns true for a refusal, false for data and for any other failure.
 */
export function isRefused(reading: DataReading): boolean {
  return 'failure' in reading && reading.refused === true
}

/**
 * The declared sources a card may go on reading: not the ones its call was refused.
 * @param data - the sources as recorded.
 * @returns the rest, in order.
 */
export function followable<Use extends Pick<CardData, 'reading'>>(data: readonly Use[]): Use[] {
  return data.filter(entry => !isRefused(entry.reading))
}

/** Failure text in a browser that cannot keep a card's document from the network. */
export const UNCONFINED_TEXT = '这个浏览器太旧，看不到实时数据'

/** One source a card declared, and the reading its call recorded. */
export interface CardData {
  source: string
  /** The source's name for the reader, shown in the card header. */
  label: string
  /** Parameters the declaration fixed; the frame may add others, never change these. */
  params: DataParams
  /** What the source answered when the card was made, so replay draws the card as it was. */
  reading: DataReading
}

const NAME = /^[a-z][a-z0-9_]{0,39}$/u

/**
 * Whether a value names a source or a parameter.
 * @param value - the raw value.
 * @returns true for a lowercase identifier.
 */
export function isDataName(value: unknown): value is string {
  return typeof value === 'string' && NAME.test(value)
}

/**
 * Narrow raw parameters.
 * @param value - the raw value; absent reads as none.
 * @returns the parameters, or undefined when one is malformed.
 */
export function dataParamsFrom(value: unknown): DataParams | undefined {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length > MAX_PARAMS) return undefined
  const params: Record<string, string | number | boolean> = {}
  for (const [name, entry] of entries) {
    if (!isDataName(name)) return undefined
    if (entry === undefined || entry === null || entry === '') continue
    if (typeof entry === 'string' ? entry.length > MAX_PARAM_CHARS : typeof entry === 'number' ? !Number.isFinite(entry) : typeof entry !== 'boolean') return undefined
    params[name] = entry as string | number | boolean
  }
  return params
}

/**
 * One text for one read, whatever order its parameters were given in.
 * @param source - the source name.
 * @param params - its parameters.
 * @returns the key.
 */
export function dataKey(source: string, params: DataParams): string {
  return JSON.stringify([source, ...Object.keys(params).sort().map(name => [name, params[name]])])
}

/**
 * What a frame may read for one request: the declared parameters, plus what
 * the request adds to them.
 * @param uses - the card's declared sources.
 * @param source - the source asked for.
 * @param params - the parameters asked for.
 * @returns the parameters to read with, or undefined when the card declared no such read.
 */
export function grantedParams(uses: readonly Pick<CardData, 'source' | 'params'>[], source: string, params: DataParams): DataParams | undefined {
  for (const use of uses) {
    if (use.source !== source) continue
    if (Object.entries(use.params).some(([name, value]) => Object.hasOwn(params, name) && params[name] !== value)) continue
    return { ...params, ...use.params }
  }
  return undefined
}

/**
 * Narrow one reading off the wire or out of persisted meta.
 * @param value - the raw value.
 * @returns the reading, or undefined when malformed.
 */
export function dataReadingFrom(value: unknown): DataReading | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { at, data, failure, refused } = value as Record<string, unknown>
  if (typeof at !== 'number' || !Number.isFinite(at)) return undefined
  if (refused === true) return refusedReading(at)
  if (typeof failure === 'string') return { at, failure }
  return typeof data === 'object' && data !== null && !Array.isArray(data) ? { at, data: data as DataValue } : undefined
}

/**
 * Narrow the declared sources in persisted meta. A malformed entry is dropped
 * on its own: that source answers nothing, the card still renders.
 * @param value - the raw value.
 * @returns every well-formed entry.
 */
export function cardDataFrom(value: unknown): CardData[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry: unknown) => {
    if (typeof entry !== 'object' || entry === null) return []
    const { source, label, params, reading } = entry as Record<string, unknown>
    const fixed = dataParamsFrom(params)
    const recorded = dataReadingFrom(reading)
    if (!isDataName(source) || typeof label !== 'string' || fixed === undefined || recorded === undefined) return []
    return [{ source, label, params: fixed, reading: recorded }]
  })
}

/** A frame's request, checked. */
export type DataRequest =
  | { readonly op: 'open'; readonly id: number; readonly source: string; readonly params: DataParams }
  | { readonly op: 'close'; readonly id: number }

/**
 * Read one frame message as a data request.
 * @param data - the message payload.
 * @param token - this frame's data token.
 * @returns the request, or undefined when the message is not one.
 */
export function readDataMessage(data: unknown, token: string): DataRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = data as Record<string, unknown>
  if (message['type'] !== DATA_MESSAGE_TYPE || message['token'] !== token) return undefined
  const id = message['id']
  if (!Number.isSafeInteger(id)) return undefined
  if (message['op'] === 'close') return { op: 'close', id: id as number }
  const params = dataParamsFrom(message['params'])
  if (message['op'] !== 'open' || !isDataName(message['source']) || params === undefined) return undefined
  return { op: 'open', id: id as number, source: message['source'], params }
}
