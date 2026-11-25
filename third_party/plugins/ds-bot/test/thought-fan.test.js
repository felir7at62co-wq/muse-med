import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEPTH_SCALE, FAN, FAN_MAX, OVERLAP_X, OVERLAP_Y, PILL_HEIGHT, depthOf, fanPills, fanPlaces, placeThoughts, seatFan, sideOf } from '../src/client/thought-fan.js'

// The background tasks fan out over the details avatar, the nearer pills a little over those
// behind, which are smaller. These pin where the pills may stand, how much of one stays in
// view, and which place a task keeps.
const LABELS = {
  short: [70, 80, 90, 75, 85, 72, 88, 95], mixed: [207, 112, 130, 82, 91, 118, 108, 72], long: [400, 330, 320, 300, 290, 280, 310, 305],
}
// The chip's padding and border at each end, the room under the label's characters, and how far
// two pills that float may come nearer.
const LABEL_INSET = 11
const UNDER_LABEL = 8
const FLOAT = 3
const layout = (width, widths, places) => fanPills(width, widths.map((own, index) => ({ width: own, place: places[index] })))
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
      assert.ok(box.top + box.height < 0)
    }
  }
})

test('pills lie over each other only at an edge or an end, so no label is covered', () => {
  for (const { boxes } of everyLayout()) {
    boxes.forEach((a, index) => {
      for (const b of boxes.slice(index + 1)) {
        const [front, behind] = a.top + a.height > b.top + b.height ? [a, b] : [b, a]
        const x = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)
        const y = behind.top + behind.height - front.top
        if (x <= 0 || y <= 0) continue
        assert.ok(y <= OVERLAP_Y * behind.scale + 0.1 || x <= OVERLAP_X * behind.scale + 0.1, `${x} x ${y}`)
      }
    })
  }
  // With the 1px ring around the pill in front, neither reaches the label; the float may touch
  // the last pixel under it.
  for (const scale of DEPTH_SCALE) {
    assert.ok(OVERLAP_Y * scale + 1 + FLOAT <= UNDER_LABEL * scale + 1.5)
    assert.ok(OVERLAP_X * scale + 1 <= LABEL_INSET * scale + 0.1)
  }
})

test('with three or more ordinary labels some pills do lie over others', () => {
  for (let count = 3; count <= FAN_MAX; count += 1) {
    const boxes = layout(288, LABELS.mixed.slice(0, count), fanPlaces(count, false))
    const over = boxes.flatMap((a, index) => boxes.slice(index + 1).filter(b => a.left < b.left + b.width && b.left < a.left + a.width
      && a.top < b.top + b.height && b.top < a.top + a.height))
    assert.ok(over.length >= 1, `${count}: ${over.length}`)
  }
})

test('the further back a row, the smaller its pills', () => {
  assert.deepEqual(DEPTH_SCALE, [...DEPTH_SCALE].sort((a, b) => b - a))
  for (let count = 1; count <= FAN_MAX; count += 1) {
    const places = fanPlaces(count, false)
    const boxes = layout(288, LABELS.short.slice(0, count), places)
    assert.ok(places.some(place => depthOf(place) === 0))
    places.forEach((place, index) => {
      assert.equal(boxes[index].scale, DEPTH_SCALE[depthOf(place)])
      assert.equal(boxes[index].height, PILL_HEIGHT * DEPTH_SCALE[depthOf(place)])
    })
  }
})

test('running tasks stand in front of those that wait', () => {
  for (let count = 3; count <= FAN_MAX; count += 1) {
    const keys = Array.from({ length: count }, (_, index) => `k${index}`)
    const running = new Set([keys[count - 1]])
    const seating = seatFan(null, keys, { width: 288, widths: new Map(keys.map((key, index) => [key, LABELS.short[index]])), centers: new Map(), running })
    assert.equal(depthOf(fanPlaces(count, seating.mirrored)[seating.seats.get(keys[count - 1])]), 0, `${count}`)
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
  for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2]) {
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

test('eight tasks are drawn; of more, seven and a pill that counts the rest', () => {
  const keys = 'abcdefghij'.split('')
  assert.deepEqual(drawn(placeThoughts([], rows(...keys.slice(0, 8)), true)).map(([key]) => key), keys.slice(0, 8))
  assert.deepEqual(drawn(placeThoughts([], rows(...keys), true)).slice(6), [['g', null, false], [null, 3, false]])
})

test('a task that ended keeps its place in the order until its exit has played, unless motion is off', () => {
  const first = placeThoughts([], rows('a', 'b', 'c'), true)
  const second = placeThoughts(first, rows('a', 'c'), true)
  assert.deepEqual(drawn(second), [['a', null, false], ['b', null, true], ['c', null, false]])
  assert.equal(placeThoughts(second, rows('a', 'c'), true), second)
  assert.deepEqual(drawn(placeThoughts(second, rows('a', 'b', 'c'), true)), [['a', null, false], ['b', null, false], ['c', null, false]])
  assert.deepEqual(drawn(placeThoughts(first, rows('a', 'c'), false)), [['a', null, false], ['c', null, false]])
  // A task that only went behind the counting pill has not ended.
  const keys = 'abcdefgh'.split('')
  const eight = placeThoughts([], rows(...keys), true)
  assert.deepEqual(drawn(placeThoughts(eight, rows(...keys, 'i'), true)), [...keys.slice(0, 7).map(key => [key, null, false]), [null, 2, false]])
})
