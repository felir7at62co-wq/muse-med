// @vitest-environment jsdom

/**
 * A Bot's chat shows no tool rows; its plugin declares `bot.tool.card` and
 * keeps the card inside the bubble of the words it goes with. The card says
 * whether it draws, and the turn tail leaves a card shown there out.
 */

import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { BotCard, createBubbleCalls } from '../src/client/BotCard.tsx'
import { createLiveCards, type LiveData } from '../src/client/data-bridge.ts'
import { apply } from '../src/client/index.tsx'
import { TurnCards, TURN_CARDS_KEY } from '../src/client/TurnCards.tsx'

const meta = (path = 'a', fragment = '<p>x</p>') => ({ kind: 'visualize', fragment, title: 'Board', mode: 'inline', path, style: 'whale' })

describe('a card in a bubble', () => {
  const roots: Root[] = []
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    window.matchMedia = (query: string): MediaQueryList => ({
      matches: false, media: query, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false,
    })
  })
  afterEach(() => {
    act(() => { for (const root of roots.splice(0)) root.unmount() })
    document.body.innerHTML = ''
  })
  function render(element: ReactElement) {
    const at = document.body.appendChild(document.createElement('div'))
    const root = createRoot(at)
    roots.push(root)
    act(() => root.render(element))
    return { at, root, frames: () => at.querySelectorAll('iframe').length }
  }
  const live = (): LiveData => ({ feed: { watch: () => ({ seen() {}, release() {} }), dispose() {} }, cards: createLiveCards(), paths: createLiveCards() })
  const card = (props: { callId?: string; turn?: number; seq?: number; meta?: unknown; hold?: (draws: boolean) => void; visualizeLive?: LiveData; visualizeBubbles?: ReturnType<typeof createBubbleCalls> }) => (
    <BotCard {...{ callId: props.callId ?? 'c1', turn: props.turn ?? 1, block: { seq: props.seq ?? 1, meta: 'meta' in props ? props.meta : meta() }, hold: props.hold ?? (() => {}), visualizeSession: 's', visualizeLive: props.visualizeLive, visualizeBubbles: props.visualizeBubbles } as never} />
  )
  const tail = (bubbles: ReturnType<typeof createBubbleCalls> | undefined) => (
    <TurnCards {...{
      turn: { data: { get: (key: string) => key === TURN_CARDS_KEY ? { cards: [{ callId: 'c1', seq: 1, meta: meta() }, { callId: 'c2', seq: 2, meta: meta('b') }] } : undefined } },
      seq: 9, useVisualizeFolds: (select: (value: boolean) => unknown) => select(true), visualizeBubbles: bubbles,
    } as never} />
  )

  it('draws, says so, and takes it back when it goes', () => {
    const hold = vi.fn()
    const { root, frames } = render(card({ hold }))
    expect(frames()).toBe(1)
    expect(hold.mock.calls).toEqual([[true]])
    act(() => root.unmount())
    expect(hold).toHaveBeenLastCalledWith(false)
    roots.length = 0
  })

  it('draws nothing for a result that is no card', () => {
    const hold = vi.fn()
    expect(render(card({ meta: undefined, hold })).frames()).toBe(0)
    expect(hold.mock.calls).toEqual([[false]])
  })

  it('leaves a card to the later call that patched it', () => {
    const shared = live(), holds = [vi.fn(), vi.fn()]
    const first = render(card({ visualizeLive: shared, hold: holds[0]! }))
    expect(first.frames()).toBe(1)
    const patched = render(card({ callId: 'c2', seq: 5, visualizeLive: shared, hold: holds[1]! }))
    expect([first.frames(), patched.frames()]).toEqual([0, 1])
    expect(holds[0]).toHaveBeenLastCalledWith(false)
    render(card({ callId: 'c3', seq: 8, meta: meta('other'), visualizeLive: shared }))
    expect(patched.frames()).toBe(1)
    act(() => roots[1]!.unmount())
    expect(first.frames()).toBe(1)
  })

  it('keeps its place when a later turn draws the same card again', () => {
    const shared = live()
    const first = render(card({ visualizeLive: shared }))
    const again = render(card({ callId: 'c2', turn: 2, seq: 9, visualizeLive: shared }))
    expect([first.frames(), again.frames()]).toEqual([1, 1])
  })

  it('keeps a card without a path apart from any other', () => {
    const shared = live()
    const first = render(card({ meta: meta(''), visualizeLive: shared }))
    render(card({ callId: 'c2', seq: 5, meta: meta(''), visualizeLive: shared }))
    expect(first.frames()).toBe(1)
  })

  it('is left out of the turn tail while a bubble shows it', () => {
    const bubbles = createBubbleCalls()
    const below = render(tail(bubbles))
    expect(below.frames()).toBe(2)
    render(card({ visualizeBubbles: bubbles }))
    expect(below.frames()).toBe(1)
    render(card({ visualizeBubbles: bubbles }))
    act(() => roots[1]!.unmount())
    expect(below.frames()).toBe(1)
    act(() => roots[2]!.unmount())
    expect(below.frames()).toBe(2)
    expect(render(tail(undefined)).frames()).toBe(2)
  })

  it('takes the hole where a Bot team plugin declares it', () => {
    const registered: { name: string; key?: string; inject?: (id: unknown) => object }[] = []
    const undo: (() => void)[] = []
    apply({
      effect: (run: () => () => void) => { undo.push(run()) }, get: () => undefined, inject: () => undefined,
      slots: { inject: (_name: string, attach: () => unknown) => { attach() }, register: (options: typeof registered[number]) => { registered.push(options); return () => undefined } },
    } as never)
    const entry = registered.find(item => item.name === 'bot.tool.card')!
    expect(entry.key).toBe('visualize')
    const tailEntry = registered.find(item => item.name === 'conversation.chat.turnTail')
    expect(tailEntry).toBeUndefined()
    expect(Object.keys(entry.inject!('s'))).toEqual(expect.arrayContaining(['visualizeBubbles', 'visualizeLive', 'visualizeSession']))
    for (const stop of undo) stop()
  })
})
