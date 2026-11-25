// Muse: the fan of thoughts over a details avatar, drawn by background-thought-bubbles.js.
// This file owns which tasks have a pill, where each pill stands and how far one may lie
// over another, which task takes which place, and how the fan moves when its tasks
// change. Everything is measured in the fan's own box: x from the stage's left edge, y
// from the avatar's top edge, growing downward, so a pill's `top` is negative.
import { createSpring } from './team-dock-motion.js'

export const PILL_HEIGHT = 28
/**
 * How far two pills may lie over each other: one above the other by OVERLAP_Y, or side by
 * side by OVERLAP_X at their ends. Either leaves both labels uncovered.
 */
export const OVERLAP_Y = 6
export const OVERLAP_X = 9
const CARD_WIDTH = 220
/** The widest an open pill grows only to show its label on one line, and the chevron it then shows. */
const CARD_LABEL_WIDTH = 248
const CHEVRON = 18
const STAGGER_MS = 60

/**
 * The places for each count of pills: the horizontal bias of the pill's centre (-1 the
 * stage's left edge, 1 its right edge) and its tier above the avatar.
 */
export const FAN = {
  1: [[0.3, 0]],
  2: [[-0.8, 0], [0.75, 1]],
  3: [[0.1, 1.1], [-0.92, 0], [0.94, 0.1]],
  4: [[-0.12, 2], [-0.9, 0.85], [0.94, 1], [0.3, 0]],
  5: [[-0.08, 2.1], [-0.94, 1], [0.94, 1.1], [-0.62, 0], [0.66, 0.1]],
}
/** The most pills a fan holds. */
export const FAN_MAX = 5
// From the avatar's top to a pill's bottom edge: the lowest tier, and from one tier to the next.
const TIER_BASE = 8
const TIER_STEP = PILL_HEIGHT - OVERLAP_Y

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high))
const round = (value, digits = 1) => Number(value.toFixed(digits))

/**
 * The places of a fan of `count` pills, as drawn or mirrored left to right.
 * @param {number} count - 1 to FAN_MAX
 * @param {boolean} mirrored
 * @returns {[number, number][]} Each place's bias and tier.
 */
export const fanPlaces = (count, mirrored) => FAN[count].map(([bias, tier]) => [mirrored ? -bias : bias, tier])

/**
 * The side of the avatar a place is on.
 * @param {[number, number]} place
 * @returns {'left'|'right'|'top'}
 */
export const sideOf = ([bias]) => (bias <= -0.5 ? 'left' : bias >= 0.5 ? 'right' : 'top')

const apart = (a, b) => a.left >= b.left + b.width - OVERLAP_X || b.left >= a.left + a.width - OVERLAP_X
  || Math.abs(a.top - b.top) >= PILL_HEIGHT - OVERLAP_Y

/**
 * Where each pill stands. A pill never leaves the stage, whatever its width, and two
 * pills that would lie over each other further than that are parted by raising the upper one.
 * @param {number} width - the stage's width
 * @param {{width: number, place: [number, number]}[]} pills - each pill's width with its whole label, and its place
 * @returns {{left: number, top: number, width: number, raised: number}[]} One box per pill, in the same order;
 *   `raised` is how far the pill stands above its place.
 */
export function fanPills(width, pills) {
  const boxes = pills.map(({ width: wanted, place: [bias, tier] }) => {
    const own = Math.min(width, wanted)
    return { left: Math.round(width / 2 + bias * (width - own) / 2 - own / 2), top: -Math.round(TIER_BASE + tier * TIER_STEP) - PILL_HEIGHT, width: own, raised: 0 }
  })
  const rising = boxes.map((_, index) => index).sort((a, b) => boxes[b].top - boxes[a].top || a - b)
  const settled = []
  for (const index of rising) {
    const box = boxes[index]
    for (let blocker; (blocker = settled.find(other => !apart(box, other))) !== undefined;) {
      const top = blocker.top - PILL_HEIGHT + OVERLAP_Y
      box.raised += box.top - top
      box.top = top
    }
    settled.push(box)
  }
  return boxes
}

// The unit direction from the avatar's middle to a pill's.
function outward(width, avatar, box) {
  const x = box.left + box.width / 2 - width / 2
  const y = box.top + PILL_HEIGHT / 2 - avatar.height / 2
  const length = Math.hypot(x, y) || 1
  return { dx: x / length, dy: y / length }
}

const sameRow = (a, b) => a?.label === b?.label && a?.state === b?.state

/**
 * The pills to draw for a Bot's background work: every task up to FAN_MAX; past that, one
 * fewer and a last pill (`key` null) whose `overflow` counts the tasks it stands for.
 * @param {{key: string | null, row?: {key: string, label: string, state: string}, overflow?: number, leaving?: boolean}[]} previous
 *   the pills as last drawn
 * @param {{key: string, label: string, state: string}[]} rows - the tasks, in their order
 * @param {boolean} animate - true keeps a task that ended where it was, marked `leaving`,
 *   while the fan has room for it; the caller removes it once its exit has played
 * @returns {typeof previous} `previous` itself when nothing changes.
 */
export function placeThoughts(previous, rows, animate) {
  const shown = rows.length > FAN_MAX ? rows.slice(0, FAN_MAX - 1) : rows
  const wanted = shown.map(row => ({ key: row.key, row }))
  if (shown.length < rows.length) wanted.push({ key: null, overflow: rows.length - shown.length })
  const next = wanted.map((item) => {
    const old = previous.find(other => other.key === item.key)
    return old && !old.leaving && old.overflow === item.overflow && sameRow(old.row, item.row) ? old : item
  })
  // A task that only went behind the last pill has not ended.
  const ended = animate ? previous.filter(old => old.key !== null && !rows.some(row => row.key === old.key)) : []
  const room = Math.min(ended.length, Math.max(0, FAN_MAX - next.length))
  for (const old of ended.slice(ended.length - room)) {
    const ahead = previous.slice(0, previous.indexOf(old)).reverse().find(other => next.some(item => item.key === other.key))
    next.splice(ahead ? next.findIndex(item => item.key === ahead.key) + 1 : 0, 0, old.leaving ? old : { ...old, leaving: true })
  }
  return next.length === previous.length && next.every((item, index) => item === previous[index]) ? previous : next
}

function* orders(items) {
  if (items.length <= 1) {
    yield items
    return
  }
  for (let index = 0; index < items.length; index += 1) {
    for (const rest of orders(items.filter((_, at) => at !== index))) yield [items[index], ...rest]
  }
}

const cheaper = (a, b) => {
  const at = a.findIndex((value, index) => value !== b[index])
  return at !== -1 && a[at] < b[at]
}

/**
 * Which task takes which place. While the count of pills is unchanged every task keeps
 * its place and a new task takes a free one. When the count changes, the fan (as drawn or
 * mirrored) and the places are the ones that, in this order: move no task from the left
 * of the avatar to the right or back, raise pills the least, move the tasks that stay the
 * shortest way, put the widest label in the highest place, and follow the tasks' own order.
 * @param {{count: number, mirrored: boolean, seats: Map<string, number>} | null} before - the last result
 * @param {string[]} keys - the tasks drawn now, at most FAN_MAX
 * @param {{width: number, widths: Map<string, number>,
 *   centers: Map<string, {x: number, y: number}>}} world - the stage's width, each
 *   pill's width with its whole label, and where the pills that stay stand now
 * @returns {{count: number, mirrored: boolean, seats: Map<string, number>} | null} `before` itself
 *   when nothing changes; null without tasks.
 */
export function seatFan(before, keys, world) {
  const count = keys.length
  if (count === 0) return null
  const stays = before?.count === count
  if (stays && keys.every(key => before.seats.has(key))) return before
  const kept = new Map(stays ? keys.filter(key => before.seats.has(key)).map(key => [key, before.seats.get(key)]) : [])
  const fresh = keys.filter(key => !kept.has(key))
  const taken = new Set(kept.values())
  const free = FAN[count].map((_, seat) => seat).filter(seat => !taken.has(seat))
  const was = before ? fanPlaces(before.count, before.mirrored) : []
  const widest = keys.reduce((a, b) => (world.widths.get(b) > world.widths.get(a) ? b : a))
  let best = null
  for (const mirrored of stays ? [before.mirrored] : [false, true]) {
    const places = fanPlaces(count, mirrored)
    const highest = places.reduce((top, place, seat) => (place[1] > places[top][1] ? seat : top), 0)
    for (const order of orders(free)) {
      const seats = new Map(kept)
      fresh.forEach((key, index) => seats.set(key, order[index]))
      const boxes = fanPills(world.width, keys.map(key => ({ width: world.widths.get(key), place: places[seats.get(key)] })))
      const cost = [
        keys.filter((key) => {
          const side = before?.seats.has(key) ? sideOf(was[before.seats.get(key)]) : 'top'
          const next = sideOf(places[seats.get(key)])
          return side !== 'top' && next !== 'top' && side !== next
        }).length,
        boxes.reduce((sum, box) => sum + box.raised, 0),
        Math.round(keys.reduce((sum, key, index) => {
          const from = world.centers.get(key)
          return from ? sum + Math.hypot(boxes[index].left + boxes[index].width / 2 - from.x, boxes[index].top + PILL_HEIGHT / 2 - from.y) : sum
        }, 0)),
        seats.get(widest) === highest ? 0 : 1,
        mirrored ? 1 : 0,
      ]
      if (best === null || cheaper(cost, best.cost)) best = { count, mirrored, seats, cost }
    }
  }
  return { count, mirrored: best.mirrored, seats: best.seats }
}

const px = value => `${round(value)}px`
// Sizes as laid out, whatever transform an entrance has on the node.
const styleOf = node => node.ownerDocument.defaultView.getComputedStyle(node)
const laidWidth = node => parseFloat(styleOf(node).width) || 0
const edges = node => (parseFloat(styleOf(node).borderLeftWidth) || 0) + (parseFloat(styleOf(node).borderRightWidth) || 0)

/**
 * Drives one fan. `attach` takes the stage once it is in the page, `sync` lays the fan
 * out again after a change, `detach` lets go of it.
 *
 * The stage holds the avatar (`.bt-thoughts-avatar`) and, while it has tasks, the fan
 * (`.bt-thoughts-fan`) with one `.bt-thoughts-thought[data-thought]` per task, holding the
 * `.bt-thoughts-slot` whose `.bt-thoughts-chip` is measured. This file writes each pill's
 * `left`/`top`, the offset it glides by and which pill lies in front (`--bt-thought-z`, the
 * nearest to the avatar first), the stage's `--bt-thought-lift` (the room over the avatar),
 * and on each thought `data-place`, `data-side` and its direction from the avatar
 * (`--bt-thought-dx`/`-dy`).
 *
 * A task that arrives, leaves or changes place moves every pill on one spring from where
 * it stands, with the speed it has; a change of size alone (the drawer's width, a label)
 * moves the pills at once.
 * @param {{shape: {stiffness: number, damping: number, duration: number, easing: string},
 *   still?: () => boolean,
 *   frame?: ((run: (now: number) => void) => unknown) | null, unframe?: (id: unknown) => void, now?: () => number,
 *   observe?: (run: () => void) => {observe: (node: Element) => void, unobserve: (node: Element) => void, disconnect: () => void} | null}} env
 *   `shape` moves pills and the avatar; `still` answers whether motion is off; the rest are the browser's clock and size observer, swapped in tests.
 */
export function createFanMotion(env) {
  const { shape, still = () => false, now = () => performance.now() } = env
  const frame = env.frame === undefined ? (typeof requestAnimationFrame === 'function' ? run => requestAnimationFrame(run) : null) : env.frame
  const unframe = env.unframe ?? (id => cancelAnimationFrame(id))
  const observe = env.observe ?? (run => (typeof ResizeObserver === 'function' ? new ResizeObserver(run) : null))
  const lift = createSpring(shape)
  const pills = new Map()
  let stage = null
  let observer = null
  let seating = null
  let drawn = []
  let world = { width: 0, avatar: { width: 0, height: 0 } }
  let watched = new Set()
  let laid = false
  let tick = null
  let last = 0

  function paint() {
    if (lift.value === 0 && drawn.length === 0) stage.style.removeProperty('--bt-thought-lift')
    else stage.style.setProperty('--bt-thought-lift', px(lift.value))
    for (const { key, slot } of drawn) {
      const { x, y } = pills.get(key)
      slot.style.transform = x.moving || y.moving ? `translate(${round(x.value)}px,${round(y.value)}px)` : ''
    }
  }

  function step(time) {
    tick = null
    if (!stage) return
    const seconds = Math.min(0.5, Math.max(0.001, (time - last) / 1000))
    last = time
    let moving = lift.step(seconds)
    for (const pill of pills.values()) moving = [pill.x.step(seconds), pill.y.step(seconds)].some(Boolean) || moving
    paint()
    if (moving) tick = frame(step)
  }

  // A new task's pill grows out of the avatar's head; several at once come one after another.
  function enter({ slot }, box, order) {
    const back = { x: (world.width / 2 - box.left - box.width / 2) * 0.8, y: (-box.top - PILL_HEIGHT / 2) * 0.8 }
    slot.firstElementChild?.animate?.([
      { opacity: 0, transform: `translate(${round(back.x)}px,${round(back.y)}px) scale(.3)` },
      { opacity: 1, offset: 0.45 },
      { opacity: 1, transform: 'none' },
    ], { duration: shape.duration, easing: shape.easing, delay: order * STAGGER_MS, fill: 'backwards' })
  }

  /** @param {boolean} glide - true after the tasks changed, false after a change of size alone */
  function sync(glide) {
    if (!stage) return
    const face = stage.querySelector('.bt-thoughts-avatar')
    drawn = [...stage.querySelectorAll('.bt-thoughts-thought')].map(node => ({
      key: node.dataset.thought, node, slot: node.querySelector('.bt-thoughts-slot'), chip: node.querySelector('.bt-thoughts-chip'),
      label: node.querySelector('.bt-thoughts-label'),
    }))
    world = { width: stage.clientWidth, avatar: { width: face?.offsetWidth ?? 0, height: face?.offsetHeight ?? 0 } }
    const keys = drawn.map(entry => entry.key)
    // An open pill's chip spans its card: the pill keeps the width it had closed.
    const widths = new Map(drawn.map(({ key, slot, chip, label }) => {
      const open = slot.dataset.overlay !== undefined && pills.has(key)
      return [key, open ? pills.get(key).width : laidWidth(chip) + edges(slot.firstElementChild) + Math.max(0, label.scrollWidth - label.clientWidth)]
    }))
    const centers = new Map([...pills].map(([key, pill]) => [key, { x: pill.box.left + pill.box.width / 2, y: pill.box.top + PILL_HEIGHT / 2 }]))
    seating = seatFan(seating, keys, { width: world.width, widths, centers })
    const places = seating ? fanPlaces(seating.count, seating.mirrored) : []
    const boxes = fanPills(world.width, keys.map(key => ({ width: widths.get(key), place: places[seating.seats.get(key)] })))
    const quiet = still() || frame === null
    const moving = glide && laid && !quiet
    const entering = []
    for (const key of [...pills.keys()]) if (!keys.includes(key)) pills.delete(key)
    drawn.forEach((entry, index) => {
      const box = boxes[index]
      const pill = pills.get(entry.key)
      if (pill === undefined) {
        pills.set(entry.key, { x: createSpring(shape), y: createSpring(shape), box, width: widths.get(entry.key) })
        if (moving) entering.push(index)
      } else {
        if (moving) {
          pill.x.value += pill.box.left - box.left
          pill.y.value += pill.box.top - box.top
        } else if (quiet) {
          pill.x.jump(0)
          pill.y.jump(0)
        }
        Object.assign(pill, { box, width: widths.get(entry.key) })
      }
      const place = places[seating.seats.get(entry.key)]
      entry.node.dataset.place = String(seating.seats.get(entry.key))
      entry.node.dataset.side = sideOf(place)
      const { dx, dy } = outward(world.width, world.avatar, box)
      entry.node.style.setProperty('--bt-thought-dx', String(round(dx, 3)))
      entry.node.style.setProperty('--bt-thought-dy', String(round(dy, 3)))
      entry.slot.style.setProperty('--bt-thought-z', String(1 + boxes.filter(other => other.top < box.top).length))
      const card = Math.min(world.width, Math.max(box.width, CARD_WIDTH, Math.min(widths.get(entry.key) + CHEVRON, CARD_LABEL_WIDTH)))
      entry.slot.toggleAttribute('data-wrap', widths.get(entry.key) + CHEVRON > card)
      Object.assign(entry.slot.style, { left: px(box.left), top: px(box.top) })
      entry.slot.style.setProperty('--bt-thought-w', px(box.width))
      entry.slot.style.setProperty('--bt-thought-card-w', px(card))
      entry.slot.style.setProperty('--bt-thought-card-x', px(clamp(box.left + box.width / 2 - card / 2, 0, world.width - card) - box.left))
    })
    const room = boxes.reduce((most, box) => Math.max(most, -box.top), 0)
    if (moving) lift.target = room
    else if (!laid || quiet) lift.jump(room)
    else Object.assign(lift, { value: lift.value + room - lift.target, target: room })
    laid = true
    paint()
    entering.forEach((index, order) => enter(drawn[index], boxes[index], order))
    const sized = new Set([stage, face, ...drawn.map(entry => entry.chip)].filter(Boolean))
    for (const node of watched) if (!sized.has(node)) observer?.unobserve(node)
    for (const node of sized) if (!watched.has(node)) observer?.observe(node)
    watched = sized
    const going = lift.moving || [...pills.values()].some(pill => pill.x.moving || pill.y.moving)
    if (going && !quiet && tick === null) {
      last = now()
      tick = frame(step)
    }
  }

  return {
    /** @param {HTMLElement} node - the stage */
    attach(node) {
      stage = node
      laid = false
      observer = observe(() => sync(false))
    },
    detach() {
      if (tick !== null) unframe(tick)
      tick = null
      observer?.disconnect()
      observer = null
      watched = new Set()
      stage = null
      seating = null
      drawn = []
      pills.clear()
      lift.jump(0)
    },
    sync,
  }
}
