// Muse: the ring of thoughts around a details avatar, drawn by background-thought-bubbles.js.
// This file owns which tasks have a pill, where each pill stands around the avatar, which
// task takes which place, and how the ring moves when its tasks change. Everything is
// measured in the ring's own box: x from the stage's left edge, y from the avatar's top
// edge, growing downward, so a pill above the avatar has a negative `top`.
import { createSpring } from './team-dock-motion.js'

export const PILL_HEIGHT = 28
/** The size of a pill by how far back it is, the front first. */
export const DEPTH_SCALE = [1, 0.94, 0.89, 0.84]
/** From the avatar's edge to a pill, and how far a pill may reach past the stage into the drawer's padding. */
const RING_GAP = 5
export const RING_BLEED = 8
/** From the details avatar to the name under it, with tasks or without: the ring reaches less far under the avatar. */
export const NAME_GAP = 16
const CARD_WIDTH = 220
/** The widest an open pill grows only to show its label on one line, and the chevron it then shows. */
const CARD_LABEL_WIDTH = 248
const CHEVRON = 18
const STAGGER_MS = 60

/**
 * The places around the avatar: which side of it, and how many rows above (negative) or
 * below its middle. The row two above stands over the avatar: `t` alone, centred on it,
 * or `tl` and `tr` side by side. No place stands under the avatar, where its name is.
 */
export const RING = {
  t: ['middle', -2], tl: ['left', -2], tr: ['right', -2],
  ul: ['left', -1], l: ['left', 0], ll: ['left', 1],
  ur: ['right', -1], r: ['right', 0], lr: ['right', 1],
}
/** The ways to stand around the avatar for each count of pills, the preferred first. */
export const RINGS = {
  1: ['t'],
  2: ['l r', 'ul lr'],
  3: ['t ll lr', 't l r'],
  4: ['ul ur ll lr', 'tl tr ll lr'],
  5: ['t ul ur ll lr', 't l r ll lr'],
  6: ['ul ur l r ll lr', 'tl tr ul ur ll lr'],
  7: ['t ul ur l r ll lr'],
  8: ['tl tr ul ur l r ll lr'],
}
for (const count of Object.keys(RINGS)) RINGS[count] = RINGS[count].map(names => names.split(' '))
/** The most pills a ring holds. */
export const FAN_MAX = 8

const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high))
const round = (value, digits = 1) => Number(value.toFixed(digits))

/**
 * The side of the avatar a place is on.
 * @param {string} name - a place of RING
 * @returns {'left'|'right'|'middle'}
 */
export const sideOf = name => RING[name][0]

// A straight way from one place to the other leads over the avatar.
function across(a, b) {
  const [side, row] = RING[a]
  const [otherSide, otherRow] = RING[b]
  return side === 'middle' ? otherSide === 'middle' && row !== otherRow : otherSide !== 'middle' && side !== otherSide
}

/**
 * How far back each place of a ring is, as a row of DEPTH_SCALE: the ring lies tilted, its
 * lowest row in front.
 * @param {string[]} places
 * @returns {number[]}
 */
export function depthsOf(places) {
  const rows = [...new Set(places.map(name => RING[name][1]))].sort((a, b) => b - a)
  return places.map((name) => {
    const at = rows.indexOf(RING[name][1])
    return Math.min(at, Math.round(at * (DEPTH_SCALE.length - 1) / Math.max(1, rows.length - 1)))
  })
}

/**
 * Where each pill stands. A pill beside the avatar starts at the avatar's edge and runs
 * outward as far as the drawer allows, so the ring is centred on the avatar whatever the
 * labels; `t` over it is centred on it, `tl` and `tr` meet over its middle.
 * @param {number} width - the stage's width
 * @param {{width: number, height: number}} avatar - the avatar's box, centred on the stage
 * @param {string[]} places - the places of one ring, in the pills' order
 * @param {number[]} widths - each pill's width with its whole label
 * @returns {{left: number, top: number, width: number, height: number, scale: number, full: number, depth: number}[]}
 *   One box per pill: the pill as drawn, `scale` its size and `full` its width at full size.
 */
export function ringPills(width, avatar, places, widths) {
  const rx = avatar.width / 2 + RING_GAP
  const ry = avatar.height / 2 + RING_GAP
  // The rows a pill's height apart, so the lowest ends just under the avatar, before its name.
  const row = PILL_HEIGHT + 3
  const depths = depthsOf(places)
  return places.map((name, index) => {
    const [side, rows] = RING[name]
    const scale = DEPTH_SCALE[depths[index]]
    const height = PILL_HEIGHT * scale
    // Over the avatar, clear of the row beside it as well as of the avatar.
    const beside = places.some(other => RING[other][1] === Math.sign(rows))
    const y = Math.abs(rows) > 1 ? Math.sign(rows) * Math.max(ry + height / 2, beside ? row + PILL_HEIGHT / 2 + height / 2 - 2 : 0) : rows * row
    const near = Math.max(0, Math.abs(y) - height / 2)
    const inner = side === 'middle' ? 0 : Math.max(4, ry > near ? rx * Math.sqrt(1 - (near / ry) ** 2) : 0)
    const full = Math.min(widths[index], side === 'middle' ? width : Math.floor((width / 2 - inner + RING_BLEED) / scale))
    const own = full * scale
    const left = side === 'middle' ? width / 2 - own / 2 : side === 'left' ? width / 2 - inner - own : width / 2 + inner
    return { left, top: avatar.height / 2 + y - height / 2, width: own, height, scale, full, depth: depths[index] }
  })
}

/**
 * The most room any ring takes over and under an avatar of this size, whatever the count
 * of pills and their labels. The stage keeps this room at all times, so pills that come and
 * go move nothing around the avatar.
 * @param {{width: number, height: number}} avatar
 * @returns {{lift: number, drop: number}}
 */
export function ringRoom(avatar) {
  let lift = 0
  let drop = 0
  for (const rings of Object.values(RINGS)) {
    for (const places of rings) {
      for (const box of ringPills(0, avatar, places, places.map(() => 0))) {
        lift = Math.max(lift, -box.top)
        drop = Math.max(drop, box.top + box.height - avatar.height)
      }
    }
  }
  return { lift: Math.ceil(lift), drop: Math.ceil(drop) }
}

/**
 * How far a pill strays from its place at most: sideways (over the avatar), outward from
 * the avatar (beside it), up or down, and how much smaller it may be.
 */
const STRAY = { x: 22, out: 24, y: 10, shrink: 0.14 }
// How far two pills may lie over each other at an edge, as the regular ring allows.
const TOUCH = 2

/**
 * A task's own stray: three numbers in [0, 1) from its key, the same every time it is drawn.
 * @param {string} key
 * @returns {number[]}
 */
export function strayOf(key) {
  let hash = 2166136261
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return [0, 1, 2].map(() => {
    hash ^= hash >>> 13
    hash = Math.imul(hash, 0x5bd1e995)
    hash ^= hash >>> 15
    return (hash >>> 0) / 4294967296
  })
}

// One pill moved `amount` (0 to 1) of its task's stray off its place. Beside the avatar it
// keeps its edge nearest the avatar as it shrinks, then goes outward; over it, it keeps its middle.
function strayed(box, side, [along, up, small], amount) {
  const scale = box.scale * (1 - STRAY.shrink * small * amount)
  const width = box.full * scale
  const height = PILL_HEIGHT * scale
  const middle = box.top + box.height / 2 + (up * 2 - 1) * STRAY.y * amount
  const left = side === 'middle' ? box.left + box.width / 2 - width / 2 + (along * 2 - 1) * STRAY.x * amount
    : side === 'left' ? box.left + box.width - width - along * STRAY.out * amount
      : box.left + along * STRAY.out * amount
  return { ...box, left, top: middle - height / 2, width, height, scale }
}

/**
 * The ring loosened: each pill strays a little off its place by its task's own stray
 * (`strayOf`), so the pills float around the avatar instead of standing in rows, and a task
 * keeps its stray wherever it stands. A pill strays less, down to not at all, where its
 * stray would take it out of the stage, out of the room the stage keeps (`ringRoom`), onto
 * the avatar or further onto another pill than the regular ring allows.
 * @param {number} width - the stage's width
 * @param {{width: number, height: number}} avatar - the avatar's box, centred on the stage
 * @param {string[]} places - the place of each pill
 * @param {ReturnType<typeof ringPills>} boxes - the pills where the regular ring puts them, in the same order
 * @param {(string | null)[]} keys - each pill's task, null for the pill that counts the rest
 * @returns {ReturnType<typeof ringPills>}
 */
export function loosen(width, avatar, places, boxes, keys) {
  const room = ringRoom(avatar)
  const strays = keys.map(key => strayOf(key ?? '+'))
  const amounts = boxes.map(() => 1)
  const fits = box => box.left >= -RING_BLEED && box.left + box.width <= width + RING_BLEED
    && box.top >= -room.lift && box.top + box.height <= avatar.height + room.drop
    && Math.hypot(
      Math.max(box.left - width / 2, 0, width / 2 - box.left - box.width) / (avatar.width / 2),
      Math.max(box.top - avatar.height / 2, 0, avatar.height / 2 - box.top - box.height) / (avatar.height / 2),
    ) >= 1
  const clash = (a, b) => Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 0
    && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > TOUCH
  // Halve the stray of every pill in the way, a few times, then take it away: a pill with
  // none stands where the regular ring puts it, which always fits.
  for (let round = 0; round <= 4 + boxes.length * 2; round += 1) {
    const moved = boxes.map((box, index) => strayed(box, sideOf(places[index]), strays[index], amounts[index]))
    const wrong = new Set(moved.flatMap((box, index) => (fits(box) ? [] : [index])))
    moved.forEach((box, index) => moved.slice(index + 1).forEach((other, at) => {
      if (clash(box, other)) wrong.add(index).add(index + 1 + at)
    }))
    if (wrong.size === 0) return moved
    for (const index of wrong) amounts[index] = round < 4 ? amounts[index] / 2 : 0
  }
  return boxes
}

// The unit direction from the avatar's middle to a pill's.
function outward(width, avatar, box) {
  const x = box.left + box.width / 2 - width / 2
  const y = box.top + box.height / 2 - avatar.height / 2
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

const cheaper = (a, b) => {
  const at = a.findIndex((value, index) => value !== b[index])
  return at !== -1 && a[at] < b[at]
}

/**
 * Which task takes which place. While the count of pills is unchanged every task keeps
 * its place and a new task takes a free one. When the count changes, the ring and the
 * places are the ones that, in this order: move no task across the avatar, cut labels the least, keep running tasks in front, come first in RINGS,
 * move the tasks that stay the shortest way, and follow the tasks' own order.
 * @param {{count: number, ring: number, seats: Map<string, number>} | null} before - the last result
 * @param {string[]} keys - the tasks drawn now, at most FAN_MAX
 * @param {{width: number, avatar: {width: number, height: number}, widths: Map<string, number>, running?: Set<string>,
 *   centers: Map<string, {x: number, y: number}>}} world - the stage's width, the avatar's box, each
 *   pill's width with its whole label, the tasks that run, and where the pills that stay stand now
 * @returns {{count: number, ring: number, seats: Map<string, number>} | null} `before` itself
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
  const free = RINGS[count][0].map((_, seat) => seat).filter(seat => !taken.has(seat))
  const was = before ? RINGS[before.count][before.ring] : []
  const running = world.running ?? new Set()
  let best = null
  for (const ring of stays ? [before.ring] : RINGS[count].keys()) {
    const places = RINGS[count][ring]
    const depths = depthsOf(places)
    const seated = (order) => {
      const seats = new Map(kept)
      fresh.forEach((key, index) => seats.set(key, order[index]))
      const widths = places.map(() => 0)
      for (const [key, seat] of seats) widths[seat] = world.widths.get(key)
      const boxes = ringPills(world.width, world.avatar, places, widths)
      const sum = value => keys.reduce((total, key) => total + value(key, seats.get(key)), 0)
      const cost = [
        sum((key, seat) => (before?.seats.has(key) && across(was[before.seats.get(key)], places[seat]) ? 1 : 0)),
        sum((key, seat) => {
          const lost = Math.min(world.width, world.widths.get(key)) - boxes[seat].full
          return lost >= 1 ? 1 + Math.round(lost / 8) : 0
        }),
        sum((key, seat) => (running.has(key) ? depths[seat] : 0)),
        ring,
        Math.round(sum((key, seat) => {
          const from = world.centers.get(key)
          return from ? Math.hypot(boxes[seat].left + boxes[seat].width / 2 - from.x, boxes[seat].top + boxes[seat].height / 2 - from.y) : 0
        })),
      ]
      return { count, ring, seats, cost, order }
    }
    // Every order of eight is too many to lay out: from two starts, take the swap that helps most.
    const eager = fresh.map((_, index) => index).sort((i, j) => running.has(fresh[j]) - running.has(fresh[i]) || i - j)
    const nearest = [...free].sort((a, b) => depths[a] - depths[b] || a - b)
    const start = []
    eager.forEach((index, at) => { start[index] = nearest[at] })
    for (const first of [free.slice(0, fresh.length), start]) {
      let here = seated(first)
      for (let better = here; better !== null;) {
        here = better
        better = null
        for (let a = 0; a < here.order.length; a += 1) {
          for (let b = a + 1; b < here.order.length; b += 1) {
            const order = [...here.order]
            order[a] = here.order[b]
            order[b] = here.order[a]
            const next = seated(order)
            if (cheaper(next.cost, (better ?? here).cost)) better = next
          }
        }
      }
      if (best === null || cheaper(here.cost, best.cost)) best = here
    }
  }
  return { count, ring: best.ring, seats: best.seats }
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
 * nearest to the avatar first), the stage's `--bt-thought-lift` and
 * `--bt-thought-drop` (the room over and under the avatar: always what the fullest ring
 * takes, see `ringRoom`, so the page around the stage never moves with the tasks),
 * and on each thought `data-place`, `data-side` and `data-depth`, with its size
 * (`--bt-thought-scale`) and its direction from the avatar (`--bt-thought-dx`/`-dy`). A slot has the pill's full size; the pill is scaled about its middle.
 *
 * A task that arrives, leaves or changes place moves every pill on one spring from where
 * it stands, with the speed it has; a change of size alone (the drawer's width, a label)
 * moves the pills at once.
 * @param {{shape: {stiffness: number, damping: number, duration: number, easing: string},
 *   still?: () => boolean,
 *   frame?: ((run: (now: number) => void) => unknown) | null, unframe?: (id: unknown) => void, now?: () => number,
 *   observe?: (run: () => void) => {observe: (node: Element) => void, unobserve: (node: Element) => void, disconnect: () => void} | null}} env
 *   `shape` moves the pills; `still` answers whether motion is off; the rest are the browser's clock and size observer, swapped in tests.
 */
export function createFanMotion(env) {
  const { shape, still = () => false, now = () => performance.now() } = env
  const frame = env.frame === undefined ? (typeof requestAnimationFrame === 'function' ? run => requestAnimationFrame(run) : null) : env.frame
  const unframe = env.unframe ?? (id => cancelAnimationFrame(id))
  const observe = env.observe ?? (run => (typeof ResizeObserver === 'function' ? new ResizeObserver(run) : null))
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
    let moving = false
    for (const pill of pills.values()) moving = [pill.x.step(seconds), pill.y.step(seconds)].some(Boolean) || moving
    paint()
    if (moving) tick = frame(step)
  }

  // A new task's pill grows out of the avatar; several at once come one after another.
  function enter({ slot }, box, order) {
    const back = { x: (world.width / 2 - box.x - box.full / 2) * 0.8, y: (world.avatar.height / 2 - box.y - PILL_HEIGHT / 2) * 0.8 }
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
    if (world.avatar.height > 0) {
      const room = ringRoom(world.avatar)
      stage.style.setProperty('--bt-thought-lift', px(room.lift))
      stage.style.setProperty('--bt-thought-drop', px(room.drop))
    }
    const keys = drawn.map(entry => entry.key)
    // An open pill's chip spans its card: the pill keeps the width it had closed.
    const widths = new Map(drawn.map(({ key, slot, chip, label }) => {
      const open = slot.dataset.overlay !== undefined && pills.has(key)
      return [key, open ? pills.get(key).width : laidWidth(chip) + edges(slot.firstElementChild) + Math.max(0, label.scrollWidth - label.clientWidth)]
    }))
    const centers = new Map([...pills].map(([key, pill]) => [key, { x: pill.box.left + pill.box.width / 2, y: pill.box.top + pill.box.height / 2 }]))
    seating = seatFan(seating, keys, { ...world, widths, centers, running: new Set(drawn.filter(entry => entry.node.dataset.state === 'running').map(entry => entry.key)) })
    const places = seating ? RINGS[seating.count][seating.ring] : []
    const seats = places.map(() => 0)
    for (const key of keys) seats[seating.seats.get(key)] = widths.get(key)
    const rings = ringPills(world.width, world.avatar, places, seats)
    const loose = loosen(world.width, world.avatar, places, rings, places.map((_, seat) => keys.find(key => seating.seats.get(key) === seat) ?? null))
    const boxes = keys.map(key => loose[seating.seats.get(key)])
    const quiet = still() || frame === null
    const moving = glide && laid && !quiet
    const entering = []
    for (const key of [...pills.keys()]) if (!keys.includes(key)) pills.delete(key)
    drawn.forEach((entry, index) => {
      const box = boxes[index]
      // The slot at full size, about the pill's middle.
      Object.assign(box, { x: box.left + box.width / 2 - box.full / 2, y: box.top + box.height / 2 - PILL_HEIGHT / 2 })
      const pill = pills.get(entry.key)
      if (pill === undefined) {
        pills.set(entry.key, { x: createSpring(shape), y: createSpring(shape), box, width: widths.get(entry.key) })
        if (moving) entering.push(index)
      } else {
        if (moving) {
          pill.x.value += pill.box.x - box.x
          pill.y.value += pill.box.y - box.y
        } else if (quiet) {
          pill.x.jump(0)
          pill.y.jump(0)
        }
        Object.assign(pill, { box, width: widths.get(entry.key) })
      }
      const place = places[seating.seats.get(entry.key)]
      entry.node.dataset.place = String(seating.seats.get(entry.key))
      entry.node.dataset.side = sideOf(place)
      entry.node.dataset.depth = String(box.depth)
      const { dx, dy } = outward(world.width, world.avatar, box)
      entry.node.style.setProperty('--bt-thought-dx', String(round(dx, 3)))
      entry.node.style.setProperty('--bt-thought-dy', String(round(dy, 3)))
      entry.slot.style.setProperty('--bt-thought-scale', String(box.scale))
      entry.slot.style.setProperty('--bt-thought-z', String(1 + boxes.filter(other => other.top + other.height < box.top + box.height).length))
      const card = Math.min(world.width, Math.max(box.full, CARD_WIDTH, Math.min(widths.get(entry.key) + CHEVRON, CARD_LABEL_WIDTH)))
      entry.slot.toggleAttribute('data-wrap', widths.get(entry.key) + CHEVRON > card)
      Object.assign(entry.slot.style, { left: px(box.x), top: px(box.y) })
      if (box.full < widths.get(entry.key)) entry.slot.style.setProperty('--bt-thought-max', px(box.full))
      else entry.slot.style.removeProperty('--bt-thought-max')
      entry.slot.style.setProperty('--bt-thought-w', px(box.full))
      // At full size, under the pointer, it stays inside the stage.
      entry.slot.style.setProperty('--bt-thought-in', px(clamp(box.x, -RING_BLEED, world.width + RING_BLEED - box.full) - box.x))
      entry.slot.style.setProperty('--bt-thought-card-w', px(card))
      entry.slot.style.setProperty('--bt-thought-card-x', px(clamp(box.x + box.full / 2 - card / 2, 0, world.width - card) - box.x))
    })
    laid = true
    paint()
    entering.forEach((index, order) => enter(drawn[index], boxes[index], order))
    const sized = new Set([stage, face, ...drawn.map(entry => entry.chip)].filter(Boolean))
    for (const node of watched) if (!sized.has(node)) observer?.unobserve(node)
    for (const node of sized) if (!watched.has(node)) observer?.observe(node)
    watched = sized
    const going = [...pills.values()].some(pill => pill.x.moving || pill.y.moving)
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
    },
    sync,
  }
}
