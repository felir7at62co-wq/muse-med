// @vitest-environment jsdom

/**
 * `dshViz.data`: what a frame gets, and what the card around it lets
 * through. The frame runs model-written script, so the card reads only what
 * its own call declared, only for its own frame, and only while it is the
 * newest card of its conversation.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATA_MESSAGE_TYPE, MAX_SUBSCRIPTIONS, READING_MESSAGE_TYPE, REFUSED_TEXT, UNCONFINED_TEXT, type CardData, type DataReading } from '../src/data-protocol.ts'
import type { VisualizeMeta } from '../src/fragment.ts'
import { buildFrameDoc } from '../src/shell.ts'
import { createLiveCards, type LiveData } from '../src/client/data-bridge.ts'
import type { DataWatch } from '../src/client/data-feed.ts'
import { Frame, openInWindow } from '../src/client/VisualizeCard.tsx'
import { innerDoc, runFrame } from './run-frame.ts'

const DATA: CardData[] = [
  { source: 'board', label: '转写', params: {}, reading: { at: 1_764_000_000_000, data: { n: 3 } } },
  { source: 'shots', label: '镜头', params: { project: 'p1' }, reading: { at: 1_764_000_000_500, failure: '没有登录' } },
]
const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1' } as const

describe('in the frame', () => {
  const run = (script: string, options: { dataToken?: string } = { dataToken: 'data:1' }) => runFrame(buildFrameDoc({
    ...BASE, data: DATA, ...options, fragment: `<p id="x"></p><script>window.got = []; var show = function (data, info) { window.got.push([data, info]) };${script}</script>`,
  }))
  const deliver = (frame: ReturnType<typeof run>, message: object, source: unknown = frame.window) => {
    frame.window.dispatchEvent(new (frame.window as unknown as { MessageEvent: typeof MessageEvent }).MessageEvent('message', { data: message, source: source as Window }))
  }
  const got = (frame: ReturnType<typeof run>) => JSON.parse(JSON.stringify(frame.window['got'])) as unknown[]

  it('starts from the recorded reading and asks the card for more', () => {
    const frame = run("dshViz.data('board', show)")
    expect(got(frame)).toEqual([[{ n: 3 }, { at: 1_764_000_000_000, live: false }]])
    expect(frame.posted).toContainEqual({ type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'open', id: 1, source: 'board', params: {} })
    deliver(frame, { type: READING_MESSAGE_TYPE, token: 'data:1', id: 1, reading: { at: 2, data: { n: 4 } } })
    deliver(frame, { type: READING_MESSAGE_TYPE, token: 'data:1', id: 1, reading: { at: 3, failure: '暂时读不到' } })
    expect(got(frame).slice(1)).toEqual([[{ n: 4 }, { at: 2, live: true }], [{ n: 4 }, { at: 3, live: true, failure: '暂时读不到' }]])
  })

  it('takes readings only from the page around it, for its own document and subscription', () => {
    const frame = run("dshViz.data('board', show)")
    const reading = { type: READING_MESSAGE_TYPE, token: 'data:1', id: 1, reading: { at: 2, data: { n: 4 } } }
    deliver(frame, reading, null)
    deliver(frame, { ...reading, token: 'data:0' })
    deliver(frame, { ...reading, id: 2 })
    deliver(frame, { ...reading, type: 'other' })
    expect(got(frame)).toHaveLength(1)
  })

  it('keeps the declared parameters, and has no recorded reading for added ones', () => {
    const frame = run("dshViz.data('shots', { episode: 2, q: '' }, show); dshViz.data('shots', show)")
    expect(got(frame)).toEqual([[null, { at: 1_764_000_000_500, live: false, failure: '没有登录' }]])
    expect(frame.posted.filter(message => (message as { type: string }).type === DATA_MESSAGE_TYPE)).toEqual([
      { type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'open', id: 1, source: 'shots', params: { episode: 2, project: 'p1' } },
      { type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'open', id: 2, source: 'shots', params: { project: 'p1' } },
    ])
  })

  it('answers nothing for an undeclared source or a changed parameter', () => {
    const warn = vi.fn()
    const frame = runFrame(buildFrameDoc({ ...BASE, data: DATA, dataToken: 'data:1', fragment: "<script>dshViz.data('spending', function () {}); dshViz.data('shots', { project: 'p2' }, function () {}); dshViz.data('board')()</script>" }),
      (window) => { window.console.warn = warn })
    expect(warn).toHaveBeenCalledTimes(3)
    expect(frame.posted.filter(message => (message as { type: string }).type === DATA_MESSAGE_TYPE)).toEqual([])
  })

  it('stops when asked, once', () => {
    const frame = run("var stop = dshViz.data('board', show); stop(); stop()")
    expect(frame.posted.filter(message => (message as { op?: string }).op === 'close')).toEqual([{ type: DATA_MESSAGE_TYPE, token: 'data:1', op: 'close', id: 1 }])
    deliver(frame, { type: READING_MESSAGE_TYPE, token: 'data:1', id: 1, reading: { at: 2, data: { n: 4 } } })
    expect(got(frame)).toHaveLength(1)
  })

  it('shows the recorded readings alone where nothing answers', () => {
    const frame = run("var stop = dshViz.data('board', show); stop()", {})
    expect(got(frame)).toHaveLength(1)
    expect(frame.posted.filter(message => (message as { type: string }).type === DATA_MESSAGE_TYPE)).toEqual([])
  })

  it('cannot be broken out of by what a service says', () => {
    const doc = buildFrameDoc({ ...BASE, fragment: '', data: [{ ...DATA[0]!, reading: { at: 1, data: { title: '</script><script>alert(1)</script>' } } }] })
    expect(doc).not.toContain('</script><script>alert(1)')
  })
})

describe('around the frame', () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  })
  const roots: Root[] = []
  let watched: { watch: DataWatch; show: (reading: DataReading) => void; open: boolean; seen: boolean[] }[]
  let live: LiveData
  beforeEach(() => {
    vi.stubGlobal('trustedTypes', {})
    watched = []
    live = {
      cards: createLiveCards(),
      paths: createLiveCards(),
      feed: {
        watch(watch, show) {
          const entry = { watch, show, open: true, seen: [] as boolean[] }
          watched.push(entry)
          return { seen: visible => { entry.seen.push(visible) }, release: () => { entry.open = false } }
        },
        dispose() {},
      },
    }
  })
  afterEach(() => {
    act(() => { for (const root of roots.splice(0)) root.unmount() })
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  const meta = (data: CardData[] | undefined, path = 'a'): VisualizeMeta => ({ kind: 'visualize', fragment: '<p>x</p>', title: 'Board', mode: 'inline', path, style: 'whale', ...data === undefined ? {} : { data } })
  function mount(data: CardData[] | undefined, seq: number, { session = 's', path = `card-${seq}` }: { session?: string | null; path?: string } = {}) {
    const at = document.body.appendChild(document.createElement('div'))
    const root = createRoot(at)
    roots.push(root)
    const draw = () => act(() => root.render(<Frame meta={meta(data, path)} callId={`call-${seq}`} place={{ live, sessionId: session ?? undefined, seq, callId: `call-${seq}` }} lang="zh" />))
    draw()
    const frame = () => at.querySelector('iframe')!
    const doc = () => innerDoc(frame().getAttribute('srcdoc')!)
    const token = () => /var DATA_TOKEN = "([^"]+)"/u.exec(doc())?.[1]
    const posted: unknown[] = []
    const listen = () => vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(((message: unknown) => { posted.push(message) }) as never)
    const send = (message: object, source: unknown = frame().contentWindow) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: DATA_MESSAGE_TYPE, token: token(), op: 'open', id: 1, source: 'board', params: {}, ...message }, source: source as Window }))
    })
    return { at, frame, doc, token, send, posted, listen, draw, sources: () => at.querySelector('[data-visualize-sources]') }
  }

  it('reads a declared source for its own frame and hands the readings in', () => {
    const card = mount(DATA, 1)
    card.listen()
    card.send({})
    expect(watched.map(entry => entry.watch)).toEqual([{ source: 'board', params: {}, sessionId: 's', callId: 'call-1' }])
    expect(watched[0]!.seen).toEqual([true])
    watched[0]!.show({ at: 2, data: { n: 4 } })
    expect(card.posted).toEqual([{ type: READING_MESSAGE_TYPE, token: card.token(), id: 1, reading: { at: 2, data: { n: 4 } } }])
    card.send({ id: 2, source: 'shots', params: { episode: 3 } })
    expect(watched[1]!.watch.params).toEqual({ episode: 3, project: 'p1' })
    card.send({ op: 'close' })
    expect(watched.map(entry => entry.open)).toEqual([false, true])
  })

  it('refuses another frame, another document, an undeclared source, a changed parameter and one too many', () => {
    const card = mount(DATA, 1)
    card.send({}, window)
    card.send({}, null)
    card.send({ token: 'data:0' })
    card.send({ source: 'spending' })
    card.send({ source: 'shots', params: { project: 'p2' } })
    card.send({ op: 'close', id: 9 })
    expect(watched).toEqual([])
    for (let id = 1; id <= MAX_SUBSCRIPTIONS + 1; id++) card.send({ id, params: { q: String(id) } })
    card.send({ id: 1 })
    expect(watched).toHaveLength(MAX_SUBSCRIPTIONS)
  })

  it('asks nothing more of a source its call was refused, and nothing without the call', () => {
    const card = mount([{ ...DATA[0]!, reading: { at: 1, failure: REFUSED_TEXT, refused: true } }, DATA[1]!], 1)
    card.send({})
    expect(watched).toEqual([])
    card.send({ id: 2, source: 'shots' })
    expect(watched.map(entry => entry.watch.source)).toEqual(['shots'])
    const loose = document.body.appendChild(document.createElement('div'))
    const root = createRoot(loose)
    roots.push(root)
    act(() => root.render(<Frame meta={meta(DATA, 'loose')} callId="loose" place={{ live, sessionId: 's', seq: 9 }} lang="zh" />))
    const frame = loose.querySelector('iframe')!
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: DATA_MESSAGE_TYPE, token: /var DATA_TOKEN = "([^"]+)"/u.exec(innerDoc(frame.getAttribute('srcdoc')!))?.[1], op: 'open', id: 1, source: 'board', params: {} }, source: frame.contentWindow }))
    })
    expect(watched).toHaveLength(1)
  })

  it('does not reload the frame or forget its subscriptions when it is drawn again', () => {
    const card = mount(DATA, 1)
    const before = card.frame().getAttribute('srcdoc')
    card.send({})
    card.draw()
    expect(card.frame().getAttribute('srcdoc')).toBe(before)
    expect(watched.map(entry => entry.open)).toEqual([true])
  })

  it('follows with the newest card of a conversation alone, and lets an older one keep what it has', () => {
    const older = mount(DATA, 1)
    older.send({})
    expect(older.sources()!.textContent).toBe('转写 · 镜头')
    expect(older.sources()!.hasAttribute('data-live')).toBe(true)
    const before = older.frame().getAttribute('srcdoc')
    const newer = mount(DATA, 5)
    expect(watched[0]!.open).toBe(false)
    expect(older.frame().getAttribute('srcdoc')).toBe(before)
    expect(older.sources()!.textContent).toMatch(/^转写 · 镜头 · .*\d/u)
    expect(older.sources()!.hasAttribute('data-live')).toBe(false)
    newer.send({})
    expect(watched.map(entry => entry.open)).toEqual([false, true])
    older.send({ id: 2 })
    expect(watched).toHaveLength(2)
    mount(DATA, 9, { session: 'another' })
    mount(undefined, 12)
    expect(watched[1]!.open).toBe(true)
    act(() => roots[1]!.unmount())
    expect(watched.map(entry => [entry.watch.source, entry.open])).toEqual([['board', false], ['board', false], ['board', true], ['board', true]])
    expect(older.sources()!.hasAttribute('data-live')).toBe(true)
  })

  it('starts again from what it last got, and says when that was', async () => {
    const older = mount(DATA, 1)
    older.send({})
    watched[0]!.show({ at: 1_764_000_900_000, data: { n: 41 } })
    watched[0]!.show({ at: 1_764_000_930_000, failure: '暂时读不到' })
    mount(DATA, 5)
    const time = new Date(1_764_000_900_000).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    expect(older.sources()!.textContent).toBe(`转写 · 镜头 · ${time}`)
    expect(older.doc()).not.toContain('"n":41')
    const token = older.token()
    await act(async () => {
      document.body.style.colorScheme = 'dark'
      await Promise.resolve()
    })
    expect(older.doc()).toContain('"n":41')
    expect(older.token()).not.toBe(token)
    document.body.style.colorScheme = ''
  })

  it('gives a frame no reading, and asks for none, in a browser that cannot confine it', () => {
    vi.unstubAllGlobals()
    const card = mount(DATA, 1)
    expect(card.doc()).toContain(UNCONFINED_TEXT)
    expect(card.doc()).not.toContain('"n":3')
    expect(card.token()).toBeUndefined()
    let page: Blob | undefined
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => { page = blob; return 'blob:x' } }))
    vi.spyOn(window, 'open').mockReturnValue(null)
    openInWindow(meta(DATA), 'call-1')
    return new Promise<void>((done) => {
      const reader = new FileReader()
      reader.onload = () => { expect(String(reader.result)).toContain(UNCONFINED_TEXT); expect(String(reader.result)).not.toContain('n&amp;quot;:3'); done() }
      reader.readAsText(page!)
    })
  })

  it('answers nothing outside a conversation, and shows no sources on a card without any', () => {
    const loose = mount(DATA, 1, { session: null })
    loose.send({})
    expect(watched).toEqual([])
    expect(mount(undefined, 2).sources()).toBeNull()
    expect(mount(undefined, 3).at.textContent).toContain('card-3')
  })

  it('reads rarely what has scrolled away', () => {
    const observers: { run: IntersectionObserverCallback }[] = []
    vi.stubGlobal('IntersectionObserver', class { constructor(run: IntersectionObserverCallback) { observers.push({ run }) } observe() {} disconnect() {} })
    const card = mount(DATA, 1)
    card.send({})
    observers.at(-1)!.run([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
    card.send({ id: 2, params: { q: 'x' } })
    expect(watched.map(entry => entry.seen)).toEqual([[true, false], [false]])
  })

  it('draws without motion while the team asks for none', async () => {
    document.body.dataset['btEffects'] = 'off'
    const card = mount(DATA, 1)
    expect(card.doc()).toContain('<html lang="en" data-viz-still>')
    await act(async () => {
      document.body.dataset['btEffects'] = 'full'
      await Promise.resolve()
    })
    expect(card.doc()).toContain('<html lang="en">')
    delete document.body.dataset['btEffects']
  })

  it('opens in its own tab with the recorded readings and nothing to follow', async () => {
    let page: Blob | undefined
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => { page = blob; return 'blob:x' } }))
    vi.spyOn(window, 'open').mockReturnValue(null)
    openInWindow(meta(DATA), 'call-1')
    const text = await new Promise<string>((done) => { const reader = new FileReader(); reader.onload = () => { done(String(reader.result)) }; reader.readAsText(page!) })
    expect(text).toContain('var DATA_TOKEN = null')
    expect(text).toContain('board')
  })
})
