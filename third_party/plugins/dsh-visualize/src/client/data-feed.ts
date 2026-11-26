/**
 * What the live cards on the page read: one request per source and
 * parameters, however many cards show it. A reading that just changed is
 * asked again soon, an unchanged one later, and one nobody sees (the page is
 * hidden, or every card of it has scrolled away) rarely.
 */

import {
  ACTION_NOT_SENT, ACTION_ROUTE_PATH, DATA_ROUTE_PATH, MEDIA_ROUTE_PATH, MEDIA_UNAVAILABLE, REFUSED_TEXT, dataKey, dataReadingFrom, mediaItemsFrom, refusedReading,
  type ActionArgs, type ActionOutcome, type DataParams, type DataReading, type MediaItem, type MediaSize,
} from '../data-protocol.ts'

/** Wait after a reading that changed, one that did not, and one nobody sees. */
export const FAST_MS = 5_000
export const STILL_MS = 30_000
export const HIDDEN_MS = 60_000

/** One thing to follow. */
export interface DataWatch {
  readonly source: string
  readonly params: DataParams
  /** The call that made the card; the Host reads only what it recorded for that call. */
  readonly sessionId: string
  readonly callId: string
}

/** A follower's hold on the feed. */
export interface DataHold {
  /** Say whether the follower is on screen. */
  seen(visible: boolean): void
  release(): void
}

/** What the feed runs on; tests give their own. */
export interface DataFeedHost {
  read(watch: DataWatch): Promise<DataReading>
  hidden(): boolean
  onVisibility(listener: () => void): () => void
  now(): number
  later(run: () => void, ms: number): unknown
  cancel(timer: unknown): void
}

interface Entry {
  readonly watch: DataWatch
  readonly holders: Set<{ visible: boolean; show: (reading: DataReading) => void }>
  reading: DataReading | undefined
  json: string | undefined
  changed: boolean
  at: number
  busy: boolean
  timer: unknown
}

/** Every live request of the page. */
export interface DataFeed {
  watch(watch: DataWatch, show: (reading: DataReading) => void): DataHold
  dispose(): void
}

/**
 * Build a feed.
 * @param host - how it reads and waits.
 * @returns the feed.
 */
export function createDataFeed(host: DataFeedHost): DataFeed {
  const entries = new Map<string, Entry>()
  let live = true

  const schedule = (entry: Entry): void => {
    host.cancel(entry.timer)
    if (!live || entry.holders.size === 0 || entry.busy) return
    const unseen = host.hidden() || ![...entry.holders].some(holder => holder.visible)
    const wait = unseen ? HIDDEN_MS : entry.changed ? FAST_MS : STILL_MS
    entry.timer = host.later(() => { void tick(entry) }, Math.max(0, entry.at + wait - host.now()))
  }
  const tick = async (entry: Entry): Promise<void> => {
    if (entry.busy) return
    entry.busy = true
    const reading = await host.read(entry.watch)
    entry.busy = false
    entry.at = host.now()
    // The time of a reading is not a change.
    const json = JSON.stringify('data' in reading ? reading.data : { failure: reading.failure })
    entry.changed = json !== entry.json && 'data' in reading
    if (json !== entry.json) {
      entry.json = json
      entry.reading = reading
      for (const holder of [...entry.holders]) holder.show(reading)
    }
    schedule(entry)
  }
  const offVisibility = host.onVisibility(() => { for (const entry of entries.values()) schedule(entry) })

  return {
    watch(watch, show) {
      const key = `${watch.sessionId}\n${watch.callId}\n${dataKey(watch.source, watch.params)}`
      let entry = entries.get(key)
      if (entry === undefined) {
        entry = { watch, holders: new Set(), reading: undefined, json: undefined, changed: true, at: Number.NEGATIVE_INFINITY, busy: false, timer: undefined }
        entries.set(key, entry)
      }
      const held = entry
      const holder = { visible: false, show }
      held.holders.add(holder)
      if (held.reading !== undefined) show(held.reading)
      schedule(held)
      return {
        seen(visible) {
          if (holder.visible === visible) return
          holder.visible = visible
          if (visible) schedule(held)
        },
        release() {
          held.holders.delete(holder)
          if (held.holders.size > 0) return schedule(held)
          host.cancel(held.timer)
          if (entries.get(key) === held) entries.delete(key)
        },
      }
    },
    dispose() {
      live = false
      offVisibility()
      for (const entry of entries.values()) host.cancel(entry.timer)
      entries.clear()
    },
  }
}

/** How long one read may take on this side. */
const READ_TIMEOUT_MS = 30_000

/** Text shown where the Host could not be asked at all. */
const UNREACHABLE = '暂时读不到'

/** The Host's status where it has no such card, or the card never got the source. */
const REFUSED_STATUS = 403

/**
 * Read one source through the plugin's route.
 * @param watch - what to read.
 * @param fetchImpl - the fetch to use.
 * @returns the reading; an unreachable Host is a failed reading.
 */
export async function readThroughRoute(watch: DataWatch, fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<DataReading> {
  try {
    const response = await fetchImpl(new URL(DATA_ROUTE_PATH.slice(1), document.baseURI).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...watch, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (response.ok) {
      const reading = dataReadingFrom((await response.json() as { reading?: unknown }).reading)
      if (reading !== undefined) return reading
    } else if (response.status === REFUSED_STATUS) {
      return refusedReading(Date.now())
    }
  } catch {
    // Offline, timed out, or not JSON: the card keeps what it has.
  }
  return { at: Date.now(), failure: UNREACHABLE }
}

/** One request for links to outputs. */
export interface MediaWatch {
  readonly sessionId: string
  readonly callId: string
  readonly source: string
  readonly refs: readonly string[]
  readonly size: MediaSize
}

/**
 * Ask the plugin's route for links to outputs.
 * @param request - the call that made the card, the source, the references and the size.
 * @param hosts - origins the card may load outputs from; a link from anywhere else is a failure.
 * @param fetchImpl - the fetch to use.
 * @returns one item per reference, in order; an unreachable Host fails each.
 */
export async function readMediaThroughRoute(request: MediaWatch, hosts: readonly string[], fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<MediaItem[]> {
  try {
    const response = await fetchImpl(new URL(MEDIA_ROUTE_PATH.slice(1), document.baseURI).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (response.ok) return mediaItemsFrom((await response.json() as { items?: unknown }).items, request.refs, hosts)
    if (response.status === REFUSED_STATUS) return request.refs.map(ref => ({ ref, failure: REFUSED_TEXT }))
  } catch {
    // Offline, timed out, or not JSON: each output says it cannot be opened now.
  }
  return request.refs.map(ref => ({ ref, failure: MEDIA_UNAVAILABLE }))
}

/** One press to hand to the conversation. */
export interface ActionPress {
  readonly sessionId: string
  readonly callId: string
  readonly action: string
  readonly args: ActionArgs
  readonly label: string
}

/** Text where the Host has no such card, or the tool is not offered. */
const PRESS_REFUSED = '这张卡上的按钮在这里不能用'

/**
 * Hand a press to the plugin's route.
 * @param press - the call that made the card, the tool, the form's values and the button's words.
 * @param fetchImpl - the fetch to use.
 * @returns what became of it; an unreachable Host is a failure.
 */
export async function pressThroughRoute(press: ActionPress, fetchImpl: typeof fetch = (...args) => fetch(...args)): Promise<ActionOutcome> {
  try {
    const response = await fetchImpl(new URL(ACTION_ROUTE_PATH.slice(1), document.baseURI).href, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(press),
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (response.ok) {
      const answer = await response.json() as { outcome?: unknown; text?: unknown }
      if (answer.outcome === 'sent') return { outcome: 'sent' }
      if ((answer.outcome === 'refused' || answer.outcome === 'failed') && typeof answer.text === 'string') return { outcome: answer.outcome, text: answer.text.slice(0, 200) }
    } else if (response.status === REFUSED_STATUS || response.status === 404) {
      return { outcome: 'refused', text: PRESS_REFUSED }
    }
  } catch {
    // Offline, timed out, or not JSON: the reader may press again.
  }
  return { outcome: 'failed', text: ACTION_NOT_SENT }
}

/**
 * The feed of one plugin activation on this page.
 * @returns the feed.
 */
export function pageDataFeed(): DataFeed {
  return createDataFeed({
    read: watch => readThroughRoute(watch),
    hidden: () => document.hidden,
    onVisibility: (listener) => {
      document.addEventListener('visibilitychange', listener)
      return () => document.removeEventListener('visibilitychange', listener)
    },
    now: () => Date.now(),
    later: (run, ms) => setTimeout(run, ms),
    cancel: timer => clearTimeout(timer as ReturnType<typeof setTimeout> | undefined),
  })
}
