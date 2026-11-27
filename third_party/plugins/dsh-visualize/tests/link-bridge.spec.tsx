// @vitest-environment jsdom

/**
 * A link out of a card opens in a new browser tab. The sandboxed frame may
 * open no tab itself, so in a card without live data the frame hands a click
 * on a link out to the card and never navigates; the card opens an `https:`
 * address, and only one its own frame sends while the reader clicks in it.
 */

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { VisualizeMeta } from '../src/fragment.ts'
import { buildFrameDoc, LINK_MESSAGE_TYPE } from '../src/shell.ts'
import { Frame } from '../src/client/VisualizeCard.tsx'
import { LINK_MAX_CHARS, readLinkMessage } from '../src/client/link-bridge.ts'
import { runFrame, type RunningFrame } from './run-frame.ts'

describe('in the frame', () => {
  const BASE = { title: 'T', themeVars: {}, colorScheme: 'light', reportToken: 'call-1' } as const
  async function show(fragment: string): Promise<RunningFrame> {
    const frame = runFrame(buildFrameDoc({ ...BASE, fragment }))
    await frame.settle()
    return frame
  }
  /** Fire a mouse event at an element; true when the frame cancelled what it would do. */
  const fire = (frame: RunningFrame, selector: string, type = 'click', init: MouseEventInit = {}): boolean => {
    const event = new frame.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })
    frame.document.querySelector(selector)!.dispatchEvent(event)
    return event.defaultPrevented
  }
  const opened = (frame: RunningFrame) => frame.posted.filter(message => (message as { type: string }).type === LINK_MESSAGE_TYPE)

  it('hands a click on an https link out of the card to the card, and goes nowhere', async () => {
    const frame = await show('<a id="go" href="https://hongguoduanju.com/detail?series_id=1" target="_blank" rel="noopener"><b id="label">红果详情页</b></a>')
    expect(fire(frame, '#label')).toBe(true)
    expect(opened(frame)).toEqual([{ type: LINK_MESSAGE_TYPE, token: 'call-1', url: 'https://hongguoduanju.com/detail?series_id=1' }])
    expect(fire(frame, '#go', 'auxclick', { button: 1 })).toBe(true)
    expect(fire(frame, '#go', 'auxclick', { button: 2 })).toBe(true)
    expect(opened(frame)).toHaveLength(2)
    expect(frame.document.URL).toBe('about:blank')
  })

  it('lets a link to a place in the card be, and opens no other kind of address', async () => {
    const frame = await show([
      '<a id="in" href="#top">up</a><a id="none">x</a><area id="area" href="https://example.com/a">',
      '<a id="http" href="http://example.com/">x</a><a id="mail" href="mailto:a@b.c">x</a><a id="rel" href="other.html">x</a><a id="empty" href="">x</a>',
    ].join(''))
    for (const id of ['#in', '#none']) expect(fire(frame, id), id).toBe(false)
    for (const id of ['#http', '#mail', '#rel', '#empty', '#area']) expect(fire(frame, id), id).toBe(true)
    expect(opened(frame).map(message => (message as { url: string }).url)).toEqual(['https://example.com/a'])
  })

  it('shows where an https link goes once the reader points at it', async () => {
    const frame = await show('<a id="a" href="https://example.com/a">x</a><a id="b" title="红果" href="https://example.com/b">y</a><a id="c" href="http://example.com/c">z</a>')
    for (const id of ['#a', '#a', '#b', '#c']) fire(frame, id, 'mouseover')
    const title = (id: string) => frame.document.querySelector(id)!.getAttribute('title')
    expect([title('#a'), title('#b'), title('#c')]).toEqual(['https://example.com/a', '红果\nhttps://example.com/b', null])
  })
})

describe('readLinkMessage', () => {
  const message = (url: unknown, extra: Record<string, unknown> = {}) => ({ type: LINK_MESSAGE_TYPE, token: 't', url, ...extra })

  it('takes an https address for this frame, normalized', () => {
    expect(readLinkMessage(message('HTTPS://Hongguoduanju.com/player/1?x=红果'), 't')).toBe('https://hongguoduanju.com/player/1?x=%E7%BA%A2%E6%9E%9C')
  })

  it('refuses other types and tokens, other kinds of address, a user name, and an overlong address', () => {
    expect(readLinkMessage(message('https://a.b/', { type: 'dsh-visualize:prompt' }), 't')).toBeUndefined()
    expect(readLinkMessage(message('https://a.b/'), 'other')).toBeUndefined()
    for (const url of [42, '', '/player/1', 'http://a.b/', 'javascript:alert(1)', 'data:text/html,x', 'blob:https://a.b/1', 'https://u:p@a.b/', 'https://u@a.b/']) {
      expect(readLinkMessage(message(url), 't'), String(url)).toBeUndefined()
    }
    expect(readLinkMessage(message(`https://a.b/${'x'.repeat(LINK_MAX_CHARS)}`), 't')).toBeUndefined()
  })
})

describe('card relay', () => {
  const META: VisualizeMeta = {
    kind: 'visualize', fragment: '<a href="https://hongguoduanju.com/player/1">看片</a>', title: 'Shows', mode: 'inline', path: '', style: 'whale',
  }

  beforeAll(() => {
    window.matchMedia ??= (() => ({ addEventListener() {}, removeEventListener() {} })) as never
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  afterEach(() => {
    vi.restoreAllMocks()
    document.body.innerHTML = ''
  })

  function mount() {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const root = document.createElement('div')
    document.body.append(root)
    act(() => { createRoot(root).render(<Frame meta={META} callId="call-1" />) })
    const frame = root.querySelector('iframe')!
    // A click inside the frame makes it the page's active element.
    frame.focus()
    return { frame, open }
  }
  function post(source: MessageEventSource | null, url = 'https://hongguoduanju.com/player/1') {
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: LINK_MESSAGE_TYPE, token: 'call-1', url }, source }))
    })
  }

  it('opens its own frame’s https link in a new tab, with no opener and no referrer', () => {
    const { frame, open } = mount()
    expect(frame.getAttribute('srcdoc')).toContain('var LINK_TOKEN = "call-1";')
    post(frame.contentWindow)
    expect(open.mock.calls).toEqual([['https://hongguoduanju.com/player/1', '_blank', 'noopener,noreferrer']])
  })

  it('opens nothing for another window, another kind of address, or a reader elsewhere on the page', () => {
    const { frame, open } = mount()
    post(window)
    post(null)
    post(frame.contentWindow, 'http://hongguoduanju.com/player/1')
    document.body.appendChild(document.createElement('button')).focus()
    post(frame.contentWindow)
    expect(open).not.toHaveBeenCalled()
  })

  it('opens nothing without a user activation', () => {
    const { frame, open } = mount()
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: false }, configurable: true })
    try {
      post(frame.contentWindow)
    } finally {
      delete (navigator as { userActivation?: unknown }).userActivation
    }
    expect(open).not.toHaveBeenCalled()
  })

  it('opens one link per interval', () => {
    const { frame, open } = mount()
    const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
    post(frame.contentWindow, 'https://a.b/1')
    post(frame.contentWindow, 'https://a.b/2')
    now.mockReturnValue(11_000)
    post(frame.contentWindow, 'https://a.b/3')
    expect(open.mock.calls.map(call => call[0])).toEqual(['https://a.b/1', 'https://a.b/3'])
  })

  it('opens nothing once the frame shows a page the card did not make', () => {
    const { frame, open } = mount()
    act(() => { for (let n = 0; n < 2; n++) frame.dispatchEvent(new Event('load')) })
    post(frame.contentWindow)
    expect(open).not.toHaveBeenCalled()
  })
})
