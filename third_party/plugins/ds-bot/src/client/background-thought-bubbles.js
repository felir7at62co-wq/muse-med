import { createElement as h, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { t } from './i18n.js'
import { ChevronUpIcon } from './icons.js'
import { SPRING_SHAPE, reducedEffects, spring, useLinger } from './motion.js'
import { useEscape } from './overlay-hooks.js'
import { FAN_MAX, NAME_GAP, createFanMotion, placeThoughts, ringRoom } from './thought-fan.js'

const EXIT_MS = 900
// The room the stage keeps until the avatar is measured: the details avatar is 64px.
const ROOM = ringRoom({ width: 64, height: 64 })
// The avatar's top edge under the head's own top padding: the ring's room above it reaches
// up over that padding, as far as the bottom of the round tools, instead of pushing the
// avatar, name and tab row down.
const AVATAR_TOP = 16

function Thought({ item, expanded, panelId, panel, open, close, expire, children }) {
  const { row, overflow, leaving } = item
  const label = row?.label ?? t('and {count} more tasks', { count: overflow })
  const state = row?.state
  const status = state === 'paused' ? t('Paused')
    : state === 'running' ? t('Run in progress')
    : state === 'stopping' ? t('Stopping…') : undefined
  const [body] = useLinger(children, reducedEffects() ? 0 : SPRING_SHAPE.duration)

  useEffect(() => {
    if (!leaving) return undefined
    const timer = setTimeout(() => expire(item), EXIT_MS)
    return () => clearTimeout(timer)
  }, [expire, item, leaving])

  return h('div', { className: 'bt-thoughts-thought', 'data-thought': item.key ?? '', 'data-state': state, 'data-leaving': leaving || undefined },
    h('div', {
      className: 'bt-thoughts-slot',
      'data-open': expanded || undefined, 'data-overlay': Boolean(body) || undefined, 'data-leaving': leaving || undefined,
    },
      h('div', { className: 'bt-thoughts-surface' },
        h('button', {
          type: 'button', className: 'bt-thoughts-chip', 'data-state': state,
          'data-leaving': leaving || undefined, disabled: leaving || undefined, 'aria-hidden': leaving || undefined,
          'aria-expanded': leaving ? undefined : expanded, 'aria-controls': expanded ? panelId : undefined,
          'aria-label': leaving || status === undefined ? undefined : `${label} · ${status}`,
          title: leaving ? undefined : label, onClick: event => open(item.key, event.currentTarget),
        },
        state === undefined ? null : h('span', { className: 'bt-thoughts-dot', 'aria-hidden': true }),
        h('span', { className: 'bt-thoughts-label' }, label),
        expanded ? h(ChevronUpIcon) : null),
        h('div', { className: 'bt-thoughts-reveal' }, body ? h('section', {
          id: expanded ? panelId : undefined, ref: expanded ? panel : undefined, tabIndex: expanded ? -1 : undefined,
          className: 'bt-thoughts-panel', 'aria-label': row?.label ?? t('Background jobs'),
          'aria-hidden': expanded ? undefined : true, inert: expanded ? undefined : '',
          'data-overflow': row === undefined || undefined,
        }, body) : null))),
    expanded ? h(ThoughtEscape, { close }) : null)
}

function ThoughtEscape({ close }) {
  useEscape(close)
  return null
}

/**
 * Stand the current background work around the details avatar, one pill per task, and expand
 * one task or the full list in place. The stage always keeps the room of the fullest ring, so
 * the page below stays where it is when tasks start and end.
 */
export function BackgroundThoughtBubbles({ avatar, children, rows, renderPanel }) {
  const panelId = useId()
  const root = useRef(null)
  const stage = useRef(null)
  const panel = useRef(null)
  const trigger = useRef(null)
  const motion = useRef(null)
  if (motion.current === null) motion.current = createFanMotion({ shape: SPRING_SHAPE, still: reducedEffects })
  const [selected, select] = useState(undefined)
  const [items, setItems] = useState(() => placeThoughts([], rows, false))
  const expanded = selected !== undefined && items.some(item => item.key === selected && !item.leaving)
    && (selected === null ? rows.length > FAN_MAX : rows.some(row => row.key === selected))

  useLayoutEffect(() => {
    const next = placeThoughts(items, rows, !reducedEffects())
    if (next !== items) setItems(next)
  }, [rows, items])

  useLayoutEffect(() => {
    const fan = motion.current
    fan.attach(stage.current)
    return () => fan.detach()
  }, [])
  // The fan is laid out before the browser paints what this render drew.
  useLayoutEffect(() => { motion.current.sync(true) })

  const expire = useCallback(item => setItems(current => current.filter(other => other !== item)), [])

  const close = useCallback(() => {
    select(undefined)
    const previous = trigger.current
    const target = previous?.isConnected && !previous.disabled ? previous : root.current
    target?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (!expanded) return undefined
    const away = (event) => {
      if (!trigger.current?.closest('.bt-thoughts-slot')?.contains(event.target)) select(undefined)
    }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [expanded])

  useEffect(() => {
    if (expanded) panel.current?.focus({ preventScroll: true })
    else if (selected !== undefined) {
      select(undefined)
      const active = document.activeElement
      if (active === document.body || trigger.current?.parentElement?.contains(active)) root.current?.focus({ preventScroll: true })
    }
  }, [expanded, selected])

  const open = (key, button) => {
    if (key !== null && !rows.some(row => row.key === key)) return
    if (expanded && key === selected) {
      close()
      return
    }
    trigger.current = button
    select(key)
  }

  return h('div', { className: 'bt-thoughts', ref: root, tabIndex: -1 },
    h('div', { className: 'bt-thoughts-stage', ref: stage },
      // The avatar comes first in the document: the mark that flies between the panel's
      // strip and this page lands on the first mark it finds here.
      h('div', { className: 'bt-thoughts-avatar' }, avatar),
      items.length === 0 ? null : h('div', { className: 'bt-thoughts-fan' }, items.map((item) => {
        const isOpen = expanded && selected === item.key
        return h(Thought, {
          key: item.key ?? '', item, panelId, panel, open, close, expire, expanded: isOpen,
        }, isOpen ? renderPanel(selected) : null)
      }))),
    children)
}

const FULL_EFFECTS = 'body:not([data-bt-effects=reduced],[data-bt-effects=off])'
const LESS_EFFECTS = 'body:is([data-bt-effects=reduced],[data-bt-effects=off])'

export const BACKGROUND_THOUGHT_CSS = `
.bt-thoughts{display:flex;flex-direction:column;align-items:center;align-self:stretch;min-width:0}
.bt-drawer-id:has(.bt-thoughts-slot[data-overlay]){position:relative;z-index:2}
.bt-thoughts-stage{position:relative;align-self:stretch;display:flex;justify-content:center;padding-block:var(--bt-thought-lift,${ROOM.lift}px) var(--bt-thought-drop,${ROOM.drop}px);margin-block:calc(${AVATAR_TOP}px - var(--bt-thought-lift,${ROOM.lift}px)) calc(${NAME_GAP}px - var(--bt-thought-drop,${ROOM.drop}px))}
.bt-thoughts-avatar{display:flex;align-items:center;justify-content:center;line-height:0}
.bt-thoughts-avatar .bt-spider-detail{margin-bottom:0}
.bt-thoughts-fan{
  --bt-thought-fill:color-mix(in srgb,var(--bt-accent) 5%,var(--bt-hover));
  --bt-thought-edge:color-mix(in srgb,var(--bt-accent) 12%,var(--bt-line));
  position:absolute;left:0;right:0;top:var(--bt-thought-lift,${ROOM.lift}px);height:0;z-index:1;pointer-events:none
}
.bt-thoughts-thought{display:contents}
.bt-thoughts-thought[data-place="0"]{--bt-thought-period:2.9s;--bt-thought-phase:-1.3s}
.bt-thoughts-thought[data-place="1"]{--bt-thought-period:2.5s;--bt-thought-phase:-3.1s}
.bt-thoughts-thought[data-place="2"]{--bt-thought-period:3.2s;--bt-thought-phase:-.4s}
.bt-thoughts-thought[data-place="3"]{--bt-thought-period:2.7s;--bt-thought-phase:-2.2s}
.bt-thoughts-thought[data-place="4"]{--bt-thought-period:3s;--bt-thought-phase:-1.8s}
.bt-thoughts-thought[data-place="5"]{--bt-thought-period:2.6s;--bt-thought-phase:-.9s}
.bt-thoughts-thought[data-place="6"]{--bt-thought-period:3.1s;--bt-thought-phase:-2.6s}
.bt-thoughts-thought[data-place="7"]{--bt-thought-period:2.8s;--bt-thought-phase:-1.6s}
.bt-thoughts-slot{
  --bt-thought-inset:10px;
  position:absolute;left:0;top:0;z-index:var(--bt-thought-z,1);display:grid;grid-template:28px / minmax(0,1fr);
  box-sizing:border-box;width:max-content;max-width:var(--bt-thought-max,100%)
}
.bt-thoughts-surface{
  position:relative;isolation:isolate;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:min-content 0fr;align-self:start;
  min-width:var(--bt-thought-w,0px);box-sizing:border-box;border:1px solid var(--bt-thought-edge);border-radius:16px;corner-shape:round;
  background:var(--bt-main);color:color-mix(in srgb,var(--bt-ink-2) calc(100% - var(--bt-thought-pale,0%)*.35),transparent);box-shadow:0 0 0 1px var(--bt-main);
  scale:var(--bt-thought-scale,1);transform-origin:50% 14px;pointer-events:auto;
  transition:${spring(SPRING_SHAPE, 'grid-template-rows', 'border-radius', 'min-width', 'margin-left', 'scale')},border-color .14s ease,color .14s ease
}
.bt-thoughts-surface::before{content:"";position:absolute;inset:0;z-index:-1;border-radius:inherit;corner-shape:round;background:var(--bt-thought-fill);opacity:calc(100% - var(--bt-thought-pale,0%));transition:background-color .14s ease,opacity .14s ease}
.bt-thoughts-thought[data-depth="1"]{--bt-thought-pale:25%}
.bt-thoughts-thought[data-depth="2"]{--bt-thought-pale:45%}
.bt-thoughts-thought[data-depth="3"]{--bt-thought-pale:60%}
.bt-thoughts-slot:is(:hover,:focus-within,[data-overlay]){--bt-thought-pale:0%}
.bt-thoughts-slot:is(:hover,:focus-within,[data-overlay])>.bt-thoughts-surface{scale:1;margin-left:var(--bt-thought-in,0px)}
.bt-thoughts-surface:has(>.bt-thoughts-chip:is(:hover,:focus-visible)){border-color:var(--bt-line-2);color:var(--bt-ink)}
.bt-thoughts-surface:has(>.bt-thoughts-chip:is(:hover,:focus-visible))::before{background:color-mix(in srgb,var(--bt-accent) 10%,var(--bt-active))}
.bt-thoughts-slot:is(:hover,:focus-within){z-index:10}
.bt-thoughts-slot[data-overlay]{z-index:11}
.bt-thoughts-slot[data-open]{z-index:12}
.bt-thoughts-slot[data-overlay]>.bt-thoughts-surface{background:var(--bt-card);border-color:var(--bt-line-2);color:var(--bt-ink);box-shadow:var(--bt-card-shadow)}
.bt-thoughts-slot[data-overlay]>.bt-thoughts-surface::before{background:color-mix(in srgb,var(--bt-accent) 12%,transparent)}
.bt-thoughts-slot[data-open]>.bt-thoughts-surface{grid-template-rows:min-content 1fr;border-radius:12px;min-width:var(--bt-thought-card-w,100%);max-width:var(--bt-thought-card-w,100%);margin-left:var(--bt-thought-card-x,0px)}
.bt-thoughts-slot[data-overlay]:not([data-open])>.bt-thoughts-surface{pointer-events:none}
.bt-thoughts-slot[data-overlay]:not([data-open],[data-leaving]) .bt-thoughts-chip{pointer-events:auto}
.bt-thoughts-slot[data-leaving]>.bt-thoughts-surface{pointer-events:none}
.bt-thoughts-slot[data-leaving]>.bt-thoughts-surface{animation:bt-thought-leave ${EXIT_MS}ms ease-in both}
.bt-thoughts-chip{
  display:flex;align-items:center;gap:6px;justify-self:start;box-sizing:border-box;min-width:0;max-width:100%;min-height:26px;padding:4px var(--bt-thought-inset);
  border:0;border-radius:inherit;corner-shape:round;background:transparent;color:inherit;cursor:pointer;font:inherit;font-size:12px;line-height:18px;text-align:start
}
.bt-thoughts-slot[data-overlay] .bt-thoughts-chip{justify-self:stretch}
.bt-thoughts-chip:focus-visible{outline:2px solid var(--bt-accent);outline-offset:2px}
.bt-thoughts-chip>svg{flex:none;width:12px;height:12px;margin-inline-start:auto}
.bt-thoughts-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-thoughts-slot[data-open][data-wrap] .bt-thoughts-label{white-space:normal;overflow-wrap:anywhere}
.bt-thoughts-dot{flex:none;width:6px;height:6px;box-sizing:border-box;border-radius:50%;corner-shape:round;background:var(--bt-ink-3)}
.bt-thoughts-chip[data-state=running] .bt-thoughts-dot{background:color-mix(in srgb,var(--bt-green) 66%,var(--bt-ink-3))}
.bt-thoughts-chip[data-state=paused] .bt-thoughts-dot{background:transparent;border:1px solid var(--bt-ink-2)}
.bt-thoughts-reveal{min-height:0;overflow:hidden;contain:inline-size;opacity:0;transition:opacity .16s ease}
.bt-thoughts-slot[data-open] .bt-thoughts-reveal{opacity:1}
.bt-thoughts-panel{
  align-self:stretch;max-height:min(36dvh,240px);overflow-y:auto;overscroll-behavior:contain;
  padding:3px var(--bt-thought-inset) 8px;box-sizing:border-box;color:var(--bt-ink);font-size:12px;line-height:18px;text-align:start
}
.bt-thoughts-panel[data-overflow] .bt-bg-row{align-items:flex-start;flex-direction:column;gap:4px}
.bt-thoughts-panel[data-overflow] .bt-bg-row>.bt-soft-sm{max-width:100%;white-space:normal;overflow-wrap:anywhere}
.bt-thoughts-panel:focus{outline:none}
.bt-thoughts-panel:focus-visible{outline:1px solid var(--bt-accent);outline-offset:-2px;border-radius:8px}
@keyframes bt-thought-float{0%,100%{translate:0 1.5px}50%{translate:0 -1.5px}}
@keyframes bt-thought-leave{to{opacity:0;transform:translate(calc(var(--bt-thought-dx,0)*6px),calc(var(--bt-thought-dy,0)*6px))}}
@media(prefers-reduced-motion:no-preference){
  ${FULL_EFFECTS} .bt-thoughts-thought[data-state=running]>.bt-thoughts-slot{animation:bt-thought-float var(--bt-thought-period,5s) ease-in-out var(--bt-thought-phase,0s) infinite}
  ${FULL_EFFECTS} .bt-thoughts-thought>.bt-thoughts-slot:is(:hover,:focus-within,[data-overlay]){animation-play-state:paused}
}
@media(prefers-reduced-motion:reduce){
  .bt-thoughts-surface,.bt-thoughts-surface::before,.bt-thoughts-reveal{animation:none;transition:none}
  .bt-thoughts-thought[data-leaving]{display:none}
}
${LESS_EFFECTS} :is(.bt-thoughts-surface,.bt-thoughts-reveal),${LESS_EFFECTS} .bt-thoughts-surface::before{animation:none;transition:none}
${LESS_EFFECTS} .bt-thoughts-thought[data-leaving]{display:none}
`
