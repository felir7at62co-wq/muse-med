// DOM helpers, icons and the springs DS Bot moves on (third_party/plugins/ds-bot/src/client/motion.js).

export const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T

export function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', content = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className !== '') node.className = className
  if (content !== '') node.textContent = content
  return node
}

export const still = (): boolean => matchMedia('(prefers-reduced-motion: reduce)').matches
export const noHover = (): boolean => matchMedia('(hover: none)').matches

/** Whether a key press belongs to a text field. */
export const typing = (target: EventTarget | null): boolean => target instanceof HTMLElement && target.closest('textarea,input') !== null

const PATHS: Record<string, string> = {
  undo: '<path d="M7.500 4 4 7.500 7.500 11"/><path d="M4 7.500h7.200a4.300 4.300 0 0 1 0 8.600H8"/>',
  redo: '<path d="M12.500 4 16 7.500 12.500 11"/><path d="M16 7.500H8.800a4.300 4.300 0 0 0 0 8.600H12"/>',
  play: '<path class="solid" d="M6.500 3.600v12.800a.6.600 0 0 0 .920.500l9.900-6.400a.6.600 0 0 0 0-1l-9.900-6.400a.6.600 0 0 0-.920.500Z"/>',
  pause: '<path class="solid" d="M5.500 4h3v12h-3zM11.500 4h3v12h-3z"/>',
  single: '<rect x="3" y="4" width="14" height="12" rx="2.500"/><path class="solid" d="M8.300 7.300v5.400l4.200-2.700z"/>',
  split: '<path d="M10 3v14"/><path d="M6.500 6.500 3 10l3.500 3.500M13.500 6.500 17 10l-3.500 3.500"/>',
  join: '<path d="M2.500 10H8M17.500 10H12"/><path d="M5 7l3 3-3 3M15 7l-3 3 3 3"/>',
  remove: '<path d="M4 5.500h12M8 5.500V4h4v1.500M5.500 5.500l.7 9.300A1.300 1.300 0 0 0 7.500 16h5a1.300 1.300 0 0 0 1.300-1.200l.7-9.300M8.500 8.500v4.500M11.500 8.500v4.500"/>',
  mute: '<path d="M4 8v4h2.500L10 15V5L6.500 8z"/><path d="m13 8 4 4M17 8l-4 4"/>',
  cite: '<path d="M7 5.500 3.500 9 7 12.500"/><path d="M3.500 9h8a5 5 0 0 1 5 5v1"/>',
  again: '<path d="M15.800 8.200A6 6 0 1 0 16 11.500"/><path d="M16.300 4.300v4h-4"/>',
  check: '<path d="m4.500 10.500 3.600 3.500 7.400-8"/>',
  close: '<path d="m5.500 5.500 9 9M14.500 5.500l-9 9"/>',
  compare: '<rect x="3" y="4.500" width="6" height="11" rx="1.500"/><rect x="11" y="4.500" width="6" height="11" rx="1.500"/>',
  send: '<path d="M10 16V4.500M5.200 9.300 10 4.500l4.800 4.800"/>',
  plus: '<path d="M10 4v12M4 10h12"/>',
  alert: '<path d="M10 6v4.800M10 13.800v.1"/><circle cx="10" cy="10" r="7"/>',
}
export const icon = (name: string): string => `<svg viewBox="0 0 20 20" aria-hidden="true">${PATHS[name] ?? ''}</svg>`

export interface Curve { readonly duration: number; readonly easing: string }

/** A damped spring (mass 1) as a CSS linear() easing. */
export function springEasing(stiffness: number, damping: number): Curve {
  const w0 = Math.sqrt(stiffness)
  const zeta = damping / (2 * w0)
  const at = (t: number): number => {
    if (zeta >= 1) return 1 - (1 + w0 * t) * Math.exp(-w0 * t)
    const wd = w0 * Math.sqrt(1 - zeta * zeta)
    return 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + (zeta * w0 / wd) * Math.sin(wd * t))
  }
  let end = 0.05
  while (end < 2 && Math.abs(1 - at(end)) > 0.001) end += 0.01
  const points = Array.from({ length: 25 }, (_value, index) => (index === 24 ? 1 : at(end * index / 24)).toFixed(4))
  return { duration: Math.round(end * 1000), easing: `linear(${points.join(',')})` }
}
/** Reshapes a surface, answers a press, moves list rows, pops a mark in, glides without overshoot. */
export const SHAPE = springEasing(400, 31.2)
export const TAP = springEasing(900, 48)
export const LIST = springEasing(484, 35.2)
export const POP = springEasing(500, 22)
export const GLIDE = springEasing(1000, 63)

/** Play keyframes, or nothing where the reader asks for less motion. */
export function play(node: Element, frames: Keyframe[], curve: Curve, options: KeyframeAnimationOptions = {}): Animation | undefined {
  if (still()) return undefined
  return node.animate(frames, { duration: curve.duration, easing: curve.easing, fill: 'backwards', ...options })
}

/** Move nodes from where they were to where a change puts them. */
export function flip(nodes: () => Iterable<HTMLElement>, change: () => void, curve: Curve = LIST): void {
  if (still()) { change(); return }
  const before = new Map<HTMLElement, DOMRect>()
  for (const node of nodes()) before.set(node, node.getBoundingClientRect())
  change()
  for (const node of nodes()) {
    const was = before.get(node)
    if (was === undefined) continue
    const now = node.getBoundingClientRect()
    const dx = was.left - now.left, dy = was.top - now.top
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue
    node.animate([{ transform: `translate(${String(dx)}px,${String(dy)}px)` }, { transform: 'none' }], { duration: curve.duration, easing: curve.easing })
  }
}

export const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(high, value))

/** 0:04.1 */
export function clock(ms: number): string {
  const tenths = Math.floor(ms / 100 + 1e-6)
  return `${String(Math.floor(tenths / 600))}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${String(tenths % 10)}`
}
export const seconds = (ms: number): string => (ms / 1000).toFixed(1)

export function happened(el: EventTarget, name: string): Promise<void> {
  return new Promise((resolve) => { el.addEventListener(name, () => { resolve() }, { once: true }) })
}

/** Announce a change to screen readers. */
export function say(message: string): void {
  $('say').textContent = message
}

/** Set a list of children without touching those that stay. */
export function arrange(parent: HTMLElement, children: readonly HTMLElement[]): void {
  const keep = new Set<Element>(children)
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove()
  children.forEach((child, index) => { if (parent.children[index] !== child) parent.insertBefore(child, parent.children[index] ?? null) })
}
