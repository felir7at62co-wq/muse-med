// Cards another plugin draws for a tool call (the slot `bot.tool.card`, keyed by the tool's
// name), inside the bubble of the words they go with: one bubble, not a message and a card.
import { Fragment, createElement as h, useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

export const CARD_SLOT = 'bot.tool.card'
// `calls`: the calls whose card is drawn, with their place. `words`: the bubbles on screen.
// `boxes`: the element that holds a call's card.
export const EMPTY_CARDS = { calls: {}, words: {}, boxes: {} }

const put = (state, part, scope, key, value, same) => {
  const own = state[part][scope] ?? {}
  if (value === null ? own[key] === undefined : same(own[key], value)) return state
  const next = { ...own }
  if (value === null) delete next[key]
  else next[key] = value
  return { ...state, [part]: { ...state[part], [scope]: next } }
}
const alike = (a, b) => JSON.stringify(a) === JSON.stringify(b)

export function cardActions(source) {
  return {
    noteCard: (sessionId, callId, place) => source.set(state => put(state, 'calls', sessionId, callId, place, alike)),
    noteWords: (sessionId, key, place) => source.set(state => put(state, 'words', sessionId, key, place, alike)),
    noteCardBox: (sessionId, callId, box) => source.set(state => put(state, 'boxes', sessionId, callId, box, Object.is)),
  }
}

// The bubble a card joins: the words of its own step, else the first words that follow it in
// its turn. Undefined: no words yet, the card is a bubble of its own.
export function hostOf(place, words) {
  let next
  for (const [key, host] of Object.entries(words ?? {})) {
    if (host.turn !== place.turn) continue
    if (host.step === place.step) return key
    if (host.step > place.step && (next === undefined || host.step < next.step)) next = { key, step: host.step }
  }
  return next?.key
}

// The calls whose cards a bubble holds, in the order they were made.
export function cardsOf(state, sessionId, key) {
  const words = state.words[sessionId]
  return Object.entries(state.calls[sessionId] ?? {})
    .filter(([, place]) => hostOf(place, words) === key)
    .sort(([, a], [, b]) => a.step - b.step || a.order - b.order)
    .map(([callId]) => callId)
}

// The calls whose cards go into the bubble of these words.
export function useBubbleCalls({ useBubbleCards, actions, sessionId, turn, step, hosting }) {
  const key = `${turn}:${step}`
  useLayoutEffect(() => {
    if (!hosting || actions.noteWords === undefined) return undefined
    actions.noteWords(sessionId, key, { turn, step })
    return () => actions.noteWords(sessionId, key, null)
  }, [hosting, sessionId, key])
  const ids = useBubbleCards?.(state => (hosting ? cardsOf(state, sessionId, key).join('\n') : '')) ?? ''
  return ids === '' ? [] : ids.split('\n')
}

// Where a bubble keeps a call's card.
export function CardBox({ sessionId, callId, actions }) {
  const box = useRef(null)
  useLayoutEffect(() => {
    actions.noteCardBox(sessionId, callId, box.current)
    return () => actions.noteCardBox(sessionId, callId, null)
  }, [sessionId, callId])
  return h('div', { ref: box, className: 'bt-card-box', 'data-text-interaction-exclude': '' })
}

// A call's card. It is drawn into one element that stands in its bubble, so the card, which
// may be a document of its own, is not built again when the bubble is.
export function CardCall({ call, tool, place, sessionId, actions, useBubbleCards, renderSlot, empty }) {
  const { callId } = call
  const [holder] = useState(() => document.createElement('div'))
  const drawn = useBubbleCards(state => state.calls[sessionId]?.[callId] !== undefined)
  const hosted = useBubbleCards(state => hostOf(place, state.words[sessionId]) !== undefined)
  const box = useBubbleCards(state => state.boxes[sessionId]?.[callId] ?? null)
  const hold = useCallback(draws => actions.noteCard(sessionId, callId, draws ? place : null), [sessionId, callId, place.turn, place.step, place.order])
  useLayoutEffect(() => {
    if (box === null) return undefined
    box.append(holder)
    return () => holder.remove()
  }, [box, holder])
  return h(Fragment, null,
    createPortal(renderSlot(CARD_SLOT, { callId, turn: place.turn, block: call, hold }, { entryKey: tool }), holder),
    drawn && !hosted
      ? h('div', { className: 'bt-q-inline' }, h('div', { className: 'bt-astack' },
        h('div', { className: 'bt-msg', 'data-cards': '' },
          h('div', { className: 'bt-msg-line' }, h('div', { className: 'bt-bubble bt-card-bubble' }, h(CardBox, { sessionId, callId, actions }))))))
      : empty)
}

export const CARD_CSS = `
.bt-msg[data-cards]{width:min(100%,max(calc(var(--bt-msg-w,.8) * 100%),560px));max-width:100%}
.bt-msg[data-cards]>.bt-msg-line,.bt-msg[data-cards]>.bt-msg-line>.bt-bubble{width:100%}
.bt-card-bubble{padding:10px 14px 14px}
.bt-card-bubble>*+.bt-card-box{margin-top:8px}
@media (max-width:640px){.bt-msg[data-cards]{width:100%}}
body[data-bt-layout=flat] .bt-card-bubble{background:var(--bt-bubble);padding:10px 14px 14px;border-radius:18px}
body[data-bt-layout=flat] .bt-msg[data-cards]{max-width:calc(var(--bt-flat-w) * 100%)}
`
