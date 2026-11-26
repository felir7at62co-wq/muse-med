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

/** Exact route on the host's authenticated `/api` channel that turns output references into links. */
export const MEDIA_ROUTE_PATH = '/api/dsh-visualize/media'

/** Wire type of the frame→card request for links to outputs. */
export const MEDIA_MESSAGE_TYPE = 'dsh-visualize:media'

/** Wire type of the card→frame answer with those links. */
export const MEDIA_REPLY_TYPE = 'dsh-visualize:media-reply'

/** References one media request may carry, and the longest one. */
export const MAX_MEDIA_REFS = 120
export const MAX_MEDIA_REF_CHARS = 200

/** Which file of an output a link is for: a small image or a frame, or the file itself. */
export type MediaSize = 'thumb' | 'full'

/** A link to one output, valid until `expiresAt` (ms), or why there is none. */
export type MediaItem =
  | { ref: string; url: string; expiresAt: number; kind: 'image' | 'video'; w?: number; h?: number; sec?: number }
  | { ref: string; failure: string }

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

/** One source a card declared, and the reading its call recorded. */
export interface CardData {
  source: string
  /** The source's name for the reader, shown in the card header. */
  label: string
  /** Parameters the declaration fixed; the frame may add others, never change these. */
  params: DataParams
  /** What the source answered when the card was made, so replay draws the card as it was. */
  reading: DataReading
  /**
   * Origins the source's output links come from, recorded when the card was
   * made; the card's document lets images and media load from them and from
   * nowhere else. Absent for a source without outputs, and for a refused one.
   */
  mediaHosts?: string[]
}

/** Failure text of an output whose link could not be had. */
export const MEDIA_UNAVAILABLE = '暂时打不开'

/** An origin a card may load outputs from: https, a host name, an optional port, nothing else. */
const MEDIA_HOST = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::[0-9]{1,5})?$/u

/**
 * Narrow recorded media origins.
 * @param value - the raw value.
 * @returns the well-formed origins, at most 4, or undefined where none are.
 */
export function mediaHostsFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const hosts = value.filter((entry): entry is string => typeof entry === 'string' && MEDIA_HOST.test(entry)).slice(0, 4)
  return hosts.length === 0 ? undefined : hosts
}

/**
 * Whether a link is one a card of these origins may show.
 * @param url - the link.
 * @param hosts - the card's media origins.
 * @returns true for an https link whose origin is one of them.
 */
export function isMediaLink(url: string, hosts: readonly string[]): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && hosts.includes(parsed.origin)
  } catch {
    return false
  }
}

/**
 * Narrow one media answer for the references asked, in their order.
 * @param value - the raw items.
 * @param refs - the references asked.
 * @param hosts - origins a link may come from.
 * @returns one item per reference; anything malformed is a failure.
 */
export function mediaItemsFrom(value: unknown, refs: readonly string[], hosts: readonly string[]): MediaItem[] {
  const items = Array.isArray(value) ? value : []
  return refs.map((ref, index): MediaItem => {
    const item = items[index] as Record<string, unknown> | null | undefined
    if (typeof item !== 'object' || item === null || item['ref'] !== ref) return { ref, failure: MEDIA_UNAVAILABLE }
    if (typeof item['failure'] === 'string') return { ref, failure: item['failure'].slice(0, 200) || MEDIA_UNAVAILABLE }
    const { url, expiresAt, kind } = item
    if (typeof url !== 'string' || !isMediaLink(url, hosts) || typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)
      || (kind !== 'image' && kind !== 'video')) return { ref, failure: MEDIA_UNAVAILABLE }
    const measure = (name: 'w' | 'h' | 'sec'): number | undefined => {
      const found = item[name]
      return typeof found === 'number' && Number.isFinite(found) && found > 0 ? found : undefined
    }
    const w = measure('w')
    const h = measure('h')
    const sec = measure('sec')
    return { ref, url, expiresAt, kind, ...w === undefined ? {} : { w }, ...h === undefined ? {} : { h }, ...sec === undefined ? {} : { sec } }
  })
}

/**
 * Narrow output references off the wire.
 * @param value - the raw value.
 * @returns 1–{@link MAX_MEDIA_REFS} distinct short references, or undefined.
 */
export function mediaRefsFrom(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEDIA_REFS) return undefined
  if (!value.every(ref => typeof ref === 'string' && ref !== '' && ref.length <= MAX_MEDIA_REF_CHARS)) return undefined
  const refs = value as string[]
  return new Set(refs).size === refs.length ? refs : undefined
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
    const { source, label, params, reading, mediaHosts } = entry as Record<string, unknown>
    const fixed = dataParamsFrom(params)
    const recorded = dataReadingFrom(reading)
    if (!isDataName(source) || typeof label !== 'string' || fixed === undefined || recorded === undefined) return []
    const hosts = isRefused(recorded) ? undefined : mediaHostsFrom(mediaHosts)
    return [{ source, label, params: fixed, reading: recorded, ...hosts === undefined ? {} : { mediaHosts: hosts } }]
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

/** A frame's request for links, checked. */
export interface MediaRequest {
  readonly id: number
  readonly source: string
  readonly refs: string[]
  readonly size: MediaSize
}

/**
 * Read one frame message as a media request.
 * @param data - the message payload.
 * @param token - this frame's data token.
 * @returns the request, or undefined when the message is not one.
 */
export function readMediaMessage(data: unknown, token: string): MediaRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = data as Record<string, unknown>
  if (message['type'] !== MEDIA_MESSAGE_TYPE || message['token'] !== token) return undefined
  const id = message['id']
  const refs = mediaRefsFrom(message['refs'])
  const size = message['size']
  if (!Number.isSafeInteger(id) || !isDataName(message['source']) || refs === undefined || (size !== 'thumb' && size !== 'full')) return undefined
  return { id: id as number, source: message['source'], refs, size }
}

/**
 * The media origins of a card's declared sources that were not refused.
 * @param data - the declared sources.
 * @returns each origin once.
 */
export function mediaHostsOf(data: readonly CardData[] | undefined): string[] {
  return [...new Set(followable(data ?? []).flatMap(entry => entry.mediaHosts ?? []))]
}

/** Exact route on the host's authenticated `/api` channel that hands a reader's press on a card to its conversation. */
export const ACTION_ROUTE_PATH = '/api/dsh-visualize/act'

/** Wire type of the frame→card press of a form that asks for a tool. */
export const ACTION_MESSAGE_TYPE = 'dsh-visualize:act'

/** Wire type of the card→frame answer to that press. */
export const ACTION_REPLY_TYPE = 'dsh-visualize:act-reply'

/** Values one press may carry, the longest text of one, the longest list, and the whole as JSON. */
export const MAX_ACTION_ARGS = 16
export const MAX_ACTION_TEXT = 4000
export const MAX_ACTION_LIST = 12
export const MAX_ACTION_JSON = 8000

/** Where a press was not handed on, or no answer came, and nothing more is known. */
export const ACTION_NOT_SENT = '没有送出，请再按一次'

/** One value of a form: text, a number, a switch, or several choices. */
export type ActionValue = string | number | boolean | string[]

/** The values of a form, by control name. */
export type ActionArgs = Record<string, ActionValue>

/** What became of a press: handed to the conversation, or why not. */
export type ActionOutcome = { outcome: 'sent' } | { outcome: 'refused' | 'failed'; text: string }

/**
 * Narrow a form's values.
 * @param value - the raw value.
 * @returns the values, or undefined when one is malformed or they are too many or too long.
 */
export function actionArgsFrom(value: unknown): ActionArgs | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length > MAX_ACTION_ARGS) return undefined
  const args: ActionArgs = {}
  for (const [name, entry] of entries) {
    if (!isDataName(name)) return undefined
    if (typeof entry === 'string') {
      if (entry.length > MAX_ACTION_TEXT) return undefined
    } else if (typeof entry === 'number') {
      if (!Number.isFinite(entry)) return undefined
    } else if (Array.isArray(entry)) {
      if (entry.length > MAX_ACTION_LIST || !entry.every(item => typeof item === 'string' && item.length <= MAX_PARAM_CHARS)) return undefined
    } else if (typeof entry !== 'boolean') {
      return undefined
    }
    args[name] = entry as ActionValue
  }
  return JSON.stringify(args).length <= MAX_ACTION_JSON ? args : undefined
}

/** A frame's press, checked. */
export interface ActionRequest {
  readonly id: number
  readonly action: string
  readonly args: ActionArgs
  /** The pressed button's words, for the message the conversation gets. */
  readonly label: string
}

/**
 * Read one frame message as a press.
 * @param data - the message payload.
 * @param token - this frame's data token.
 * @returns the press, or undefined when the message is not one.
 */
export function readActionMessage(data: unknown, token: string): ActionRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const message = data as Record<string, unknown>
  if (message['type'] !== ACTION_MESSAGE_TYPE || message['token'] !== token) return undefined
  const id = message['id']
  const args = actionArgsFrom(message['args'])
  const label = typeof message['label'] === 'string' ? message['label'].replace(/\s+/gu, ' ').trim().slice(0, 40) : ''
  if (!Number.isSafeInteger(id) || !isDataName(message['action']) || args === undefined) return undefined
  return { id: id as number, action: message['action'], args, label }
}

/**
 * The tools a card's forms ask for, by their `data-viz-call` attribute.
 * @param fragment - the card's markup.
 * @returns each name once, in order; a value that is not a name is kept as it is, for the caller to refuse.
 */
export function actionsOf(fragment: string): string[] {
  const found = [...fragment.matchAll(/(?<![A-Za-z0-9_-])data-viz-call\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>]+))/gu)]
  return [...new Set(found.map(match => (match[1] ?? match[2] ?? match[3] ?? '').trim()))]
}
