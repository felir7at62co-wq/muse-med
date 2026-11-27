/**
 * The card's side of `dshViz.data`. A frame runs model-written script, so the
 * card decides: only messages from its own frame window count, only a source
 * the call declared and was given is read (the persisted meta says which,
 * never the message), and a frame holds a bounded number of subscriptions. Reads change
 * nothing, so they need no gesture.
 *
 * Only the newest card of a conversation follows its sources. An older one,
 * and every card of a conversation no one has open, shows the readings
 * recorded with it.
 *
 * A frame may also ask for links to outputs a declared source named; the
 * card asks the Host for them whether or not it follows, a few requests at a
 * time, and only for a source the call declared with media origins.
 *
 * A press of a form that asks for a tool never reaches the Host or the
 * conversation from here: while the reader is pressing inside this very frame,
 * the card writes the request (the tool and every value) into the composer as
 * a draft, which the reader reads and sends or not. It never replaces a draft
 * of the reader's own, and the frame is told what became of the press.
 *
 * The token a frame's messages carry is random, and a frame whose document
 * loaded a second page is answered no more.
 */

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react'
import {
  ACTION_REPLY_TYPE, dataKey, followable, grantedParams, MAX_SUBSCRIPTIONS, MEDIA_REPLY_TYPE, MEDIA_UNAVAILABLE, READING_MESSAGE_TYPE, readActionMessage,
  readDataMessage, readMediaMessage, type ActionArgs, type ActionOutcome, type ActionRequest, type ActionValue, type CardData, type DataParams,
  type DataReading, type MediaRequest,
} from '../data-protocol.ts'
import { readMediaThroughRoute, type DataFeed, type DataHold } from './data-feed.ts'
import { readerIsInFrame, type PromptSink } from './prompt-bridge.ts'
import { translator, type SettingsLang } from './settings-locale.ts'

/** Where a card stands among the mounted cards of its group. */
export interface LiveCards {
  /** Note a mounted card; the returned function forgets it. */
  note(group: string, token: string, seq: number): () => void
  /** Whether no mounted card of the group is newer. */
  newest(group: string, seq: number): boolean
  subscribe(listener: () => void): () => void
}

/**
 * Build a register of mounted cards by group.
 * @returns the register.
 */
export function createLiveCards(): LiveCards {
  const cards = new Map<string, Map<string, number>>()
  const listeners = new Set<() => void>()
  const changed = (): void => { for (const listener of [...listeners]) listener() }
  return {
    note(group, token, seq) {
      const own = cards.get(group) ?? new Map<string, number>()
      cards.set(group, own)
      own.set(token, seq)
      changed()
      return () => {
        own.delete(token)
        if (own.size === 0 && cards.get(group) === own) cards.delete(group)
        changed()
      }
    },
    newest: (group, seq) => [...cards.get(group)?.values() ?? []].every(other => other <= seq),
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** What a slot registration injects so cards can follow their sources. */
export interface LiveData {
  readonly feed: DataFeed
  /** Mounted cards with live sources, by conversation. */
  readonly cards: LiveCards
  /** Mounted cards in bubbles, by conversation, turn and path. */
  readonly paths: LiveCards
}

/** What a card last got, by source and parameters; its frame starts from it when it loads again. */
export type LatestReadings = Map<string, DataReading>

/** A card's place, for deciding whether it follows its sources. */
export interface LivePlace {
  readonly live: LiveData | undefined
  readonly sessionId: string | undefined
  readonly seq: number | undefined
  /** The call that made the card. */
  readonly callId?: string | undefined
}

const NEVER = (): (() => void) => () => undefined

/**
 * Whether this card follows its declared sources now.
 * @param place - the card's conversation and position.
 * @param data - its declared sources.
 * @returns true for the newest card of its conversation that declared any.
 */
export function useFollowing({ live, sessionId, seq }: LivePlace, data: readonly CardData[] | undefined): boolean {
  const token = useId()
  const placed = live !== undefined && sessionId !== undefined && seq !== undefined && data !== undefined
  useLayoutEffect(() => placed ? live.cards.note(sessionId, token, seq) : undefined, [placed, live, sessionId, token, seq])
  return useSyncExternalStore(live?.cards.subscribe ?? NEVER, () => placed && live.cards.newest(sessionId, seq))
}

/**
 * Whether no later call of the turn drew the same card: a patch keeps its
 * card's path, and the patched card stands where it was patched. A later turn
 * that draws the card again leaves the earlier one where it was.
 * @param live - the register of mounted cards.
 * @param sessionId - the conversation.
 * @param turn - the call's turn.
 * @param path - the card's path.
 * @param seq - the call's position.
 * @returns true for the latest call of its card.
 */
export function useFollowingPath(live: LiveData | undefined, sessionId: string | undefined, turn: number, path: string | undefined, seq: number): boolean {
  const token = useId()
  const key = live === undefined || sessionId === undefined || path === undefined || path === '' ? undefined : `${sessionId}\n${String(turn)}\n${path}`
  useLayoutEffect(() => key === undefined ? undefined : live?.paths.note(key, token, seq), [live, key, token, seq])
  return useSyncExternalStore(live?.paths.subscribe ?? NEVER, () => key === undefined || live === undefined || live.paths.newest(key, seq))
}

/**
 * A token for one frame document. A reloaded frame numbers its subscriptions
 * from one again, so requests and readings name the document they belong to.
 * @param deps - what makes a new document.
 * @param answered - whether the card answers data requests at all.
 * @returns the token, or undefined where nothing answers.
 */
export function useDataToken(deps: readonly unknown[], answered: boolean): string | undefined {
  return useMemo(() => answered ? `data:${globalThis.crypto.randomUUID()}` : undefined, [...deps, answered])
}

/**
 * The declared sources with the newest reading of each.
 * @param data - the sources as recorded.
 * @param latest - what the card got since.
 * @returns the sources a frame starts from.
 */
export function withLatest(data: readonly CardData[] | undefined, latest: LatestReadings): CardData[] | undefined {
  return data?.map(entry => ({ ...entry, reading: latest.get(dataKey(entry.source, entry.params)) ?? entry.reading }))
}

/** Shortest gap between two presses of one card that are drafted. */
export const PRESS_INTERVAL_MS = 1500

/** What a press may draft into the composer, and how. */
export interface PressDrafting {
  /** The session's composer sink, or undefined where this card fills no composer. */
  readonly prompt: PromptSink | undefined
  /** The language of the draft and of what the frame is told. */
  readonly lang: SettingsLang
  /** Whether the frame's document has loaded a page other than its own. */
  readonly navigated: () => boolean
}

/**
 * Every value of a press, one plain line each, as the reader will read it in
 * the draft: text as typed (quoted where it spans lines, so the lines stay the
 * draft's own), numbers, yes or no, and choices joined (a quoted list where a
 * choice holds the joiner or a line break, so the reader can still count them).
 * @param args - the form's values.
 * @param t - the reader's language.
 * @returns the lines.
 */
export function pressValues(args: ActionArgs, t: ReturnType<typeof translator>): string {
  const entries = Object.entries(args)
  if (entries.length === 0) return t('pressNone')
  const joiner = t('pressListJoin')
  const listed = (items: readonly string[]): string =>
    items.some(item => item.includes(joiner.trim()) || /[\r\n]/u.test(item)) ? JSON.stringify(items) : items.join(joiner)
  const shown = (value: ActionValue): string => typeof value === 'boolean' ? t(value ? 'pressYes' : 'pressNo')
    : Array.isArray(value) ? listed(value)
      : typeof value === 'string' && /[\r\n]/u.test(value) ? JSON.stringify(value) : String(value)
  return entries.map(([name, value]) => t('pressLine', { name, value: shown(value) })).join('\n')
}

/** Media requests of one frame under way at once, and waiting behind them. */
const MEDIA_AT_ONCE = 2
const MEDIA_WAITING = 16

/** One subscription a frame opened, and the read behind it while the card follows. */
interface Subscription {
  readonly source: string
  readonly params: DataParams
  hold: DataHold | undefined
}

/**
 * Answer this frame's `dshViz.data` requests while the card follows its
 * sources. A card that stops following keeps showing what it last got, and
 * goes on from there if it becomes the newest again.
 * @param frameRef - the card's iframe.
 * @param token - the token of the document in it, or undefined to answer nothing.
 * @param place - the card's conversation.
 * @param following - whether the card follows its sources now.
 * @param data - the sources the card declared.
 * @param latest - where readings are kept.
 * @param pressing - where a press of a form that asks for a tool is drafted, and whether the frame left its document.
 */
export function useDataRelay(
  frameRef: RefObject<HTMLIFrameElement | null>, token: string | undefined, { live, sessionId, callId }: LivePlace,
  following: boolean, data: readonly CardData[] | undefined, latest: LatestReadings,
  pressing: PressDrafting = { prompt: undefined, lang: 'zh', navigated: () => false },
): void {
  // Read at the moment of a press: the sink and the language arrive as new objects on renders.
  const drafting = useRef(pressing)
  drafting.current = pressing
  // The same declaration arrives as a new object on every render.
  const declared = useRef(data)
  declared.current = data
  const active = useRef(following)
  const sync = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (token === undefined || live === undefined || sessionId === undefined || callId === undefined) return
    const subscriptions = new Map<number, Subscription>()
    let visible = true
    const run = (): void => {
      for (const [id, held] of subscriptions) {
        if (!active.current) {
          held.hold?.release()
          held.hold = undefined
        } else if (held.hold === undefined) {
          held.hold = live.feed.watch({ source: held.source, params: held.params, sessionId, callId }, (reading) => {
            if ('data' in reading) latest.set(dataKey(held.source, held.params), reading)
            // The frame has an opaque origin, which no target origin can name.
            frameRef.current?.contentWindow?.postMessage({ type: READING_MESSAGE_TYPE, token, id, reading }, '*')
          })
          held.hold.seen(visible)
        }
      }
    }
    sync.current = run
    let mediaRunning = 0
    const mediaWaiting: MediaRequest[] = []
    let stopped = false
    const answerMedia = (request: MediaRequest, items: readonly { readonly ref: string }[]): void => {
      frameRef.current?.contentWindow?.postMessage({ type: MEDIA_REPLY_TYPE, token, id: request.id, source: request.source, size: request.size, refs: request.refs, items }, '*')
    }
    const nextMedia = (): void => {
      while (!stopped && mediaRunning < MEDIA_AT_ONCE) {
        const request = mediaWaiting.shift()
        if (request === undefined) return
        const hosts = followable(declared.current ?? []).find(entry => entry.source === request.source)?.mediaHosts ?? []
        mediaRunning += 1
        void readMediaThroughRoute({ sessionId, callId, source: request.source, refs: request.refs, size: request.size }, hosts).then((items) => {
          mediaRunning -= 1
          if (!stopped) answerMedia(request, items)
          nextMedia()
        })
      }
    }
    let lastPress = -Infinity
    const answerPress = (press: ActionRequest, outcome: ActionOutcome): void => {
      frameRef.current?.contentWindow?.postMessage({ type: ACTION_REPLY_TYPE, token, id: press.id, ...outcome }, '*')
    }
    const onMessage = (event: MessageEvent): void => {
      const frame = frameRef.current
      if (frame === null || event.source !== frame.contentWindow || drafting.current.navigated()) return
      const press = readActionMessage(event.data, token)
      if (press !== undefined) {
        const { prompt, lang } = drafting.current
        const t = translator(lang)
        if (!readerIsInFrame(frame)) { answerPress(press, { outcome: 'refused', text: t('pressNotPressed') }); return }
        const now = performance.now()
        if (now - lastPress < PRESS_INTERVAL_MS) { answerPress(press, { outcome: 'refused', text: t('pressTooSoon') }); return }
        lastPress = now
        const text = t('pressDraft', { label: press.label === '' ? t('pressButton') : press.label, tool: press.action, values: pressValues(press.args, t) })
        const drafted = prompt === undefined ? 'unavailable' : prompt(text)
        answerPress(press, drafted === 'drafted'
          ? { outcome: 'drafted', text: t('pressDrafted') }
          : drafted === 'kept-draft' ? { outcome: 'refused', text: t('keptDraft') } : { outcome: 'failed', text: t('pressUnavailable') })
        return
      }
      const asked = readMediaMessage(event.data, token)
      if (asked !== undefined) {
        const declaresMedia = followable(declared.current ?? []).some(entry => entry.source === asked.source && (entry.mediaHosts ?? []).length > 0)
        if (!declaresMedia) return
        if (mediaWaiting.length >= MEDIA_WAITING) { answerMedia(asked, asked.refs.map(ref => ({ ref, failure: MEDIA_UNAVAILABLE }))); return }
        mediaWaiting.push(asked)
        nextMedia()
        return
      }
      const request = readDataMessage(event.data, token)
      if (request === undefined) return
      if (request.op === 'close') {
        subscriptions.get(request.id)?.hold?.release()
        subscriptions.delete(request.id)
        return
      }
      if (subscriptions.has(request.id) || subscriptions.size >= MAX_SUBSCRIPTIONS) return
      const params = grantedParams(followable(declared.current ?? []), request.source, request.params)
      if (params === undefined) return
      subscriptions.set(request.id, { source: request.source, params, hold: undefined })
      run()
    }
    addEventListener('message', onMessage)
    const frame = frameRef.current
    const observer = frame === null || typeof IntersectionObserver !== 'function'
      ? undefined
      : new IntersectionObserver((entries) => {
        visible = entries.some(entry => entry.isIntersecting)
        for (const { hold } of subscriptions.values()) hold?.seen(visible)
      }, { rootMargin: '200px 0px' })
    if (frame !== null) observer?.observe(frame)
    return () => {
      stopped = true
      removeEventListener('message', onMessage)
      observer?.disconnect()
      sync.current = () => undefined
      for (const { hold } of subscriptions.values()) hold?.release()
    }
  }, [frameRef, token, live, sessionId, callId, latest])
  useEffect(() => {
    active.current = following
    sync.current()
  }, [following])
}

/**
 * Whether the host asks for no motion: DS Bot's own effects setting marks the
 * page body, beside the reader's system preference the frame sees itself.
 * @returns true when the kit should jump to its end states.
 */
export function useStill(): boolean {
  const [still, setStill] = useState(readStill)
  useEffect(() => {
    const observer = new MutationObserver(() => setStill(readStill()))
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-bt-effects'] })
    return () => observer.disconnect()
  }, [])
  return still
}

function readStill(): boolean {
  return document.body.dataset['btEffects'] === 'off' || document.body.dataset['btEffects'] === 'reduced'
}
