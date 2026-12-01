// Cards another plugin draws for a tool call (the slot `bot.tool.card`, keyed by the tool's
// name), inside the bubble of the words they go with: one bubble, not a message and a card.
import { Fragment, createElement as h, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from './i18n.js'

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

const FullIcon = ({ full }) => h('svg', { width: 15, height: 15, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('path', { d: full ? 'M8 3.5v4.5H3.5M12 3.5v4.5h4.5M8 16.5V12H3.5M12 16.5V12h4.5' : 'M3.5 8V3.5H8M16.5 8V3.5H12M3.5 12v4.5H8M16.5 12v4.5H12' }))

// A card whose tool `actions.cardIsBlock` names stands as its own block across the conversation's width, not in a bubble, and
// can fill the window. Full screen only changes the block's style: the card's element stays where it is, so a card that
// is a document of its own does not load again, and what is done in full screen is done on the same card.
function CardBlock({ holder, children }) {
  const box = useRef(null)
  const [full, setFull] = useState(false)
  useLayoutEffect(() => {
    box.current?.append(holder)
    return () => holder.remove()
  }, [holder])
  useEffect(() => {
    if (!full) return undefined
    const leave = (event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); setFull(false) } }
    document.addEventListener('keydown', leave)
    document.body.setAttribute('data-bt-card-full', '')
    return () => { document.removeEventListener('keydown', leave); document.body.removeAttribute('data-bt-card-full') }
  }, [full])
  const label = full ? t('Exit full screen') : t('Full screen')
  return h('div', { className: 'bt-card-row' },
    h('div', { className: `bt-card-block${full ? ' full' : ''}`, 'data-text-interaction-exclude': '', role: full ? 'dialog' : undefined, 'aria-modal': full ? true : undefined, 'aria-label': full ? t('Card') : undefined },
      h('button', { type: 'button', className: 'bt-card-full', onClick: () => setFull(value => !value), 'aria-label': label, title: label, 'aria-pressed': full }, h(FullIcon, { full })),
      h('div', { ref: box, className: 'bt-card-block-body' }),
      children(full, setFull)))
}

// A call's card. It is drawn into one element that stands in its bubble, so the card, which
// may be a document of its own, is not built again when the bubble is.
export function CardCall({ call, tool, place, sessionId, actions, useBubbleCards, renderSlot, empty }) {
  const { callId } = call
  const [holder] = useState(() => document.createElement('div'))
  if (actions.cardIsBlock?.(tool) === true) {
    return h(CardBlock, { holder }, (full, setFull) => createPortal(renderSlot(CARD_SLOT, { callId, turn: place.turn, block: call, hold: noHold, full, setFull }, { entryKey: tool }), holder))
  }
  return h(BubbleCard, { call, tool, place, sessionId, actions, useBubbleCards, renderSlot, empty, holder })
}

// A block card never joins a bubble.
const noHold = () => undefined

function BubbleCard({ call, tool, place, sessionId, actions, useBubbleCards, renderSlot, empty, holder }) {
  const { callId } = call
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
.bt-card-row{width:100%;padding:4px 0}
.bt-card-block{position:relative;width:100%}
.bt-card-full{position:absolute;top:8px;right:8px;z-index:2;display:grid;place-items:center;width:28px;height:28px;padding:0;border:0;border-radius:8px;background:var(--bt-glass-bg);color:var(--bt-ink-2);cursor:pointer;box-shadow:0 0 0 .5px var(--bt-glass-rim)}
.bt-card-full:hover{color:var(--bt-ink);background:var(--bt-hover)}
.bt-card-block.full{--bt-card-band:0px;position:fixed;inset:0;width:auto;height:auto;box-sizing:border-box;z-index:900;display:flex;flex-direction:column;padding:calc(12px + var(--bt-card-band)) 12px 12px;background:var(--bt-main);overflow:hidden;-webkit-app-region:no-drag;app-region:no-drag}
.bt-card-block.full .bt-card-full{top:calc(20px + var(--bt-card-band));right:20px;-webkit-app-region:no-drag;app-region:no-drag}
/* The window's drag region is built from the page's boxes in document order, whatever is drawn on top: the full block
   clears it over its own box, and the drag rows mounted after the block stand down while it is up. On macOS the block
   keeps a drag band of its own where the traffic lights sit (they are at y 18); on Windows it starts below the caption
   row, so the window's own buttons and caption drag stay. */
body[data-bt-card-full] :is([data-window-drag],[data-window-drag] *,.bt-head,.bt-head *){-webkit-app-region:initial!important;app-region:initial!important}
html[data-platform=darwin]:not([data-fullscreen]) .bt-card-block.full{--bt-card-band:28px}
html[data-platform=darwin]:not([data-fullscreen]) .bt-card-block.full::before{content:"";position:absolute;inset:0 0 auto;height:calc(12px + var(--bt-card-band));-webkit-app-region:drag;app-region:drag}
html[data-windows-titlebar]:not([data-fullscreen]) .bt-card-block.full{top:var(--dsh-windows-titlebar-height,0px)}
.bt-card-block.full>.bt-card-block-body,.bt-card-block.full>.bt-card-block-body>div{flex:1;min-height:0;height:100%}
.bt-card-block.full .bt-cut-frame{height:100%!important}
body[data-bt-card-full]{overflow:hidden}
`
