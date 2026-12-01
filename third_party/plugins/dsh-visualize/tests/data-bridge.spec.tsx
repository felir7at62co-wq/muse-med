// @vitest-environment jsdom

/**
 * Live data: what the card around a frame lets through. The card reads only
 * what its own call declared, only for its own frame, and only while it is the
 * newest card of its conversation. What the frame does with a reading is in
 * bind.spec.ts.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ACTION_MESSAGE_TYPE, ACTION_REPLY_TYPE, DATA_MESSAGE_TYPE, MAX_SUBSCRIPTIONS, READING_MESSAGE_TYPE, REFUSED_TEXT, type CardData, type DataReading } from '../src/data-protocol.ts'
import type { VisualizeMeta } from '../src/fragment.ts'
import { createLiveCards, pressValues, type LiveData } from '../src/client/data-bridge.ts'
import { translator } from '../src/client/settings-locale.ts'
import type { DataWatch } from '../src/client/data-feed.ts'
import { Frame, openInWindow } from '../src/client/VisualizeCard.tsx'
import type { PromptSink } from '../src/client/prompt-bridge.ts'

const DATA: CardData[] = [
  { source: 'board', label: '转写', params: {}, reading: { at: 1_764_000_000_000, data: { n: 3 } } },
  { source: 'shots', label: '镜头', params: { project: 'p1' }, reading: { at: 1_764_000_000_500, failure: '没有登录' } },
]

describe('around the frame', () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.matchMedia = (query: string): MediaQueryList => ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
    })
  })
  const roots: Root[] = []
  let watched: { watch: DataWatch; show: (reading: DataReading) => void; open: boolean; seen: boolean[] }[]
  let live: LiveData
  beforeEach(() => {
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
  function mount(data: CardData[] | undefined, seq: number, { session = 's', path = `card-${seq}`, prompt }: { session?: string | null; path?: string; prompt?: PromptSink } = {}) {
    const at = document.body.appendChild(document.createElement('div'))
    const root = createRoot(at)
    roots.push(root)
    const draw = () => act(() => root.render(<Frame meta={meta(data, path)} callId={`call-${seq}`} prompt={prompt} place={{ live, sessionId: session ?? undefined, seq, callId: `call-${seq}` }} lang="zh" />))
    draw()
    const frame = () => at.querySelector('iframe')!
    const token = () => /var DATA_TOKEN = "([^"]+)"/u.exec(frame().getAttribute('srcdoc')!)?.[1]
    const posted: unknown[] = []
    const listen = () => vi.spyOn(frame().contentWindow!, 'postMessage').mockImplementation(((message: unknown) => { posted.push(message) }) as never)
    const send = (message: object, source: unknown = frame().contentWindow) => act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: DATA_MESSAGE_TYPE, token: token(), op: 'open', id: 1, source: 'board', params: {}, ...message }, source: source as Window }))
    })
    return { at, frame, token, send, posted, listen, draw, sources: () => at.querySelector('[data-visualize-sources]') }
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

  it('drafts a press into the composer only while the reader presses inside the frame, and not twice in a moment', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const drafts: string[] = []
    const card = mount(DATA, 1, { prompt: (text) => { drafts.push(text); return 'drafted' } })
    card.listen()
    const press = { type: ACTION_MESSAGE_TYPE, id: 5, action: 'video_generate', args: { prompt: '雨夜' }, label: '生成' }
    card.send(press)
    expect(card.posted).toEqual([{ type: ACTION_REPLY_TYPE, token: card.token(), id: 5, outcome: 'refused', text: '要在卡上亲手按一下' }])
    card.frame().focus()
    card.send({ ...press, id: 6 })
    card.send({ ...press, id: 7 })
    expect(drafts).toEqual(['（在卡片上按了「生成」）请用这些值调用 video_generate，值不要改：\n- prompt：雨夜'])
    expect(card.posted.slice(1)).toEqual([
      { type: ACTION_REPLY_TYPE, token: card.token(), id: 6, outcome: 'drafted', text: '已放进输入框' },
      { type: ACTION_REPLY_TYPE, token: card.token(), id: 7, outcome: 'refused', text: '稍等再按' },
    ])
    // Nothing reaches the Host or the conversation from the card.
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('keeps the reader\'s own draft, and says so where it cannot fill the composer', () => {
    const kept = mount(DATA, 1, { prompt: () => 'kept-draft' })
    kept.listen()
    kept.frame().focus()
    kept.send({ type: ACTION_MESSAGE_TYPE, id: 1, action: 'video_generate', args: {}, label: '' })
    expect(kept.posted).toEqual([{ type: ACTION_REPLY_TYPE, token: kept.token(), id: 1, outcome: 'refused', text: '输入框里已有草稿、引用或附件，卡片的内容没有写入' }])
    const none = mount(DATA, 2)
    none.listen()
    none.frame().focus()
    none.send({ type: ACTION_MESSAGE_TYPE, id: 1, action: 'video_generate', args: {}, label: '' })
    expect(none.posted).toEqual([{ type: ACTION_REPLY_TYPE, token: none.token(), id: 1, outcome: 'failed', text: '这里的卡没法往输入框放字' }])
  })

  it('writes every value of a press as a plain line the reader can read', () => {
    expect(pressValues({ prompt: '雨夜街头\n女主回头', duration_sec: 5, audio: true, hd: false, refs: ['o1', 'o2'] }, translator('zh'))).toBe(
      '- prompt："雨夜街头\\n女主回头"\n- duration_sec：5\n- audio：是\n- hd：否\n- refs：o1、o2')
    expect(pressValues({}, translator('zh'))).toBe('（没有填值）')
    expect(pressValues({ refs: ['甲、乙', '丙'] }, translator('zh'))).toBe('- refs：["甲、乙","丙"]')
    expect(pressValues({ ratio: '9:16' }, translator('en'))).toBe('- ratio: 9:16')
  })

  it('gives each document a token no frame can guess', () => {
    const one = mount(DATA, 1)
    const two = mount(DATA, 2)
    expect(one.token()).toMatch(/^data:[0-9a-f-]{36}$/u)
    expect(one.token()).not.toBe(two.token())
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
      window.dispatchEvent(new MessageEvent('message', { data: { type: DATA_MESSAGE_TYPE, token: /var DATA_TOKEN = "([^"]+)"/u.exec(frame.getAttribute('srcdoc')!)?.[1], op: 'open', id: 1, source: 'board', params: {} }, source: frame.contentWindow }))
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
    expect(older.frame().getAttribute('srcdoc')).not.toContain('"n":41')
    const token = older.token()
    await act(async () => {
      document.body.style.colorScheme = 'dark'
      await Promise.resolve()
    })
    expect(older.frame().getAttribute('srcdoc')).toContain('"n":41')
    expect(older.token()).not.toBe(token)
    document.body.style.colorScheme = ''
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
    expect(card.frame().getAttribute('srcdoc')).toContain('<html lang="en" data-viz-still>')
    await act(async () => {
      document.body.dataset['btEffects'] = 'full'
      await Promise.resolve()
    })
    expect(card.frame().getAttribute('srcdoc')).toContain('<html lang="en">')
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
