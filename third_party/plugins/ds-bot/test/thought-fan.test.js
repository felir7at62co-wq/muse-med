import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FAN, FAN_MAX, OVERLAP_X, OVERLAP_Y, PILL_HEIGHT, fanPills, fanPlaces, placeThoughts, seatFan, sideOf } from '../src/client/thought-fan.js'

// The background tasks fan out over the details avatar, the nearer pills a little over those
// behind. These pin where the pills may stand, how much of one stays in view, and which place
// a task keeps.
const LABELS = { short: [70, 80, 90, 75, 85], mixed: [207, 112, 130, 82, 91], long: [400, 330, 320, 300, 290] }
// The chip's padding and border at each end, and the least room over and under the label's line.
const LABEL_INSET = 11
const LINE_INSET = 5
const layout = (width, widths, places) => fanPills(width, widths.map((own, index) => ({ width: own, place: places[index] })))
const shared = (a, b) => ({
  x: Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left),
  y: Math.min(a.top, b.top) + PILL_HEIGHT - Math.max(a.top, b.top),
})
const everyLayout = function* () {
  for (const width of [200, 288, 400]) {
    for (const widths of Object.values(LABELS)) {
      for (let count = 1; count <= FAN_MAX; count += 1) {
        for (const mirrored of [false, true]) yield { width, count, boxes: layout(width, widths.slice(0, count), fanPlaces(count, mirrored)) }
      }
    }
  }
}

test('no pill leaves the stage or reaches the avatar, whatever its label or the drawer is wide', () => {
  for (const { width, boxes } of everyLayout()) {
    for (const box of boxes) {
      assert.ok(box.left >= -1 && box.left + box.width <= width + 1, `${box.left}+${box.width} of ${width}`)
      assert.ok(box.top + PILL_HEIGHT < 0)
    }
  }
})

test('pills lie over each other only at an edge or an end, so no label is covered', () => {
  for (const { boxes } of everyLayout()) {
    boxes.forEach((a, index) => {
      for (const b of boxes.slice(index + 1)) {
        const { x, y } = shared(a, b)
        if (x <= 0 || y <= 0) continue
        assert.ok(y <= OVERLAP_Y || x <= OVERLAP_X, `${x} x ${y}`)
      }
    })
  }
  // With the 1px ring around the pill in front, neither reaches the label.
  assert.ok(OVERLAP_Y + 1 <= PILL_HEIGHT - LINE_INSET - 12)
  assert.ok(OVERLAP_X + 1 <= LABEL_INSET)
})

test('with three or more ordinary labels some pills do lie over others', () => {
  for (const count of [3, 4, 5]) {
    const boxes = layout(288, LABELS.mixed.slice(0, count), fanPlaces(count, false))
    const over = boxes.flatMap((a, index) => boxes.slice(index + 1).map(b => shared(a, b))).filter(({ x, y }) => x > 0 && y > 0)
    assert.ok(over.length >= 2)
  }
})

const world = (entries, centers = new Map()) => ({ width: 288, widths: new Map(entries), centers })

test('the widest label takes the top, and a task keeps its place until the count changes', () => {
  const tasks = [['a', 207], ['b', 112], ['c', 130]]
  const first = seatFan(null, ['a', 'b', 'c'], world(tasks))
  const top = fanPlaces(3, first.mirrored).findIndex(place => sideOf(place) === 'top')
  assert.equal(first.seats.get('a'), top)
  assert.equal(seatFan(first, ['a', 'b', 'c'], world([['a', 60], ['b', 260], ['c', 130]])), first)
  // One ends as another starts: the newcomer takes the free place.
  const second = seatFan(first, ['a', 'c', 'd'], world([...tasks, ['d', 90]]))
  assert.equal(second.seats.get('a'), first.seats.get('a'))
  assert.equal(second.seats.get('c'), first.seats.get('c'))
  assert.equal(second.seats.get('d'), first.seats.get('b'))
  assert.equal(seatFan(second, [], world([])), null)
})

test('a task does not cross the avatar when others arrive or leave', () => {
  const entries = LABELS.mixed.map((width, index) => [`t${index}`, width])
  const side = (seating, key) => sideOf(fanPlaces(seating.count, seating.mirrored)[seating.seats.get(key)])
  const opposite = { left: 'right', right: 'left' }
  let seating = null
  for (const count of [1, 2, 3, 4, 5, 4, 3, 2]) {
    const keys = entries.slice(0, count).map(([key]) => key)
    const next = seatFan(seating, keys, world(entries))
    assert.equal(new Set(next.seats.values()).size, count)
    assert.ok([...next.seats.values()].every(seat => seat < FAN[count].length))
    for (const key of seating ? keys.filter(key => seating.seats.has(key)) : []) {
      assert.notEqual(side(next, key), opposite[side(seating, key)])
    }
    seating = next
  }
})

const rows = (...keys) => keys.map(key => ({ key, label: key, state: 'running' }))
const drawn = items => items.map(item => [item.key, item.overflow ?? null, item.leaving === true])

test('five tasks are drawn; of more, four and a pill that counts the rest', () => {
  assert.deepEqual(drawn(placeThoughts([], rows('a', 'b', 'c', 'd', 'e'), true)).map(([key]) => key), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(drawn(placeThoughts([], rows('a', 'b', 'c', 'd', 'e', 'f'), true)).at(-1), [null, 2, false])
})

test('a task that ended keeps its place in the order until its exit has played, unless motion is off', () => {
  const first = placeThoughts([], rows('a', 'b', 'c'), true)
  const second = placeThoughts(first, rows('a', 'c'), true)
  assert.deepEqual(drawn(second), [['a', null, false], ['b', null, true], ['c', null, false]])
  assert.equal(placeThoughts(second, rows('a', 'c'), true), second)
  assert.deepEqual(drawn(placeThoughts(second, rows('a', 'b', 'c'), true)), [['a', null, false], ['b', null, false], ['c', null, false]])
  assert.deepEqual(drawn(placeThoughts(first, rows('a', 'c'), false)), [['a', null, false], ['c', null, false]])
  // A task that only went behind the counting pill has not ended.
  const five = placeThoughts([], rows('a', 'b', 'c', 'd', 'e'), true)
  assert.deepEqual(drawn(placeThoughts(five, rows('a', 'b', 'c', 'd', 'e', 'f'), true)), [['a', null, false], ['b', null, false], ['c', null, false], ['d', null, false], [null, 2, false]])
})
