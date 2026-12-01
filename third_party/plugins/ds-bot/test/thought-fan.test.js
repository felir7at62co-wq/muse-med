import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEPTH_SCALE, FAN_MAX, NAME_GAP, PILL_HEIGHT, RING, RINGS, RING_BLEED, createFanMotion, depthsOf, loosen, placeThoughts, ringPills, ringRoom, seatFan, sideOf, strayOf } from '../src/client/thought-fan.js'

// The background tasks stand around the details avatar. These pin that the avatar stays the
// ring's middle, that no pill leaves the drawer or covers another, and which place a task keeps.
const AVATAR = { width: 64, height: 64 }
const LABELS = {
  short: [70, 80, 90, 75, 85, 72, 88, 95], mixed: [207, 112, 130, 82, 91, 118, 108, 72], long: [400, 330, 320, 300, 290, 280, 310, 305],
}
// The room over and under a label's characters in its pill, and how far two floating pills may near each other.
const UNDER_LABEL = 8
const FLOAT = 3
const everyRing = function* () {
  for (const avatar of [AVATAR, { width: 96, height: 56 }]) {
    for (const width of [260, 288, 400]) {
      for (const widths of Object.values(LABELS)) {
        for (let count = 1; count <= FAN_MAX; count += 1) {
          for (const places of RINGS[count]) yield { avatar, width, places, boxes: ringPills(width, avatar, places, widths.slice(0, count)) }
        }
      }
    }
  }
}

test('each ring has as many places as pills, each place once', () => {
  for (let count = 1; count <= FAN_MAX; count += 1) {
    for (const places of RINGS[count]) {
      assert.equal(places.length, count)
      assert.equal(new Set(places).size, count)
      assert.ok(places.every(name => RING[name]))
    }
  }
})

test('the ring is centred on the avatar whatever the labels', () => {
  for (const { avatar, width, places, boxes } of everyRing()) {
    const inner = {}
    boxes.forEach((box, index) => {
      const [side, row] = RING[places[index]]
      if (side === 'middle') assert.ok(Math.abs(box.left + box.width / 2 - width / 2) < 0.01)
      else inner[`${side}${row}`] = side === 'left' ? width / 2 - box.left - box.width : box.left - width / 2
      const middle = box.top + box.height / 2 - avatar.height / 2
      assert.equal(Math.sign(Math.round(middle)), Math.sign(row))
    })
    for (const row of [-1, 0, 1]) {
      if (inner[`left${row}`] === undefined || inner[`right${row}`] === undefined) continue
      assert.ok(Math.abs(inner[`left${row}`] - inner[`right${row}`]) < 0.01)
    }
  }
})

test('no pill leaves the drawer or reaches the avatar', () => {
  for (const { avatar, width, boxes } of everyRing()) {
    for (const box of boxes) {
      assert.ok(box.left >= -RING_BLEED - 1 && box.left + box.width <= width + RING_BLEED + 1, `${box.left}+${box.width} of ${width}`)
      const x = Math.max(box.left - width / 2, 0, width / 2 - box.left - box.width) / (avatar.width / 2)
      const y = Math.max(box.top - avatar.height / 2, 0, avatar.height / 2 - box.top - box.height) / (avatar.height / 2)
      assert.ok(Math.hypot(x, y) >= 1, `${Math.hypot(x, y)}`)
    }
  }
})

test('pills lie over each other at an edge at most, so no label is covered', () => {
  for (const { boxes } of everyRing()) {
    boxes.forEach((a, index) => {
      for (const b of boxes.slice(index + 1)) {
        const x = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)
        const y = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
        if (x <= 0 || y <= 0) continue
        const behind = a.top + a.height < b.top + b.height ? a : b
        assert.ok(y + 1 + FLOAT <= UNDER_LABEL * behind.scale + 1, `${x} x ${y}`)
      }
    })
  }
})

test('the further back, the smaller: the top of the ring is the back, the bottom the front', () => {
  assert.deepEqual(DEPTH_SCALE, [...DEPTH_SCALE].sort((a, b) => b - a))
  for (let count = 1; count <= FAN_MAX; count += 1) {
    for (const places of RINGS[count]) {
      const depths = depthsOf(places)
      const boxes = ringPills(288, AVATAR, places, LABELS.short.slice(0, count))
      assert.ok(depths.includes(0))
      places.forEach((name, index) => {
        assert.equal(boxes[index].height, PILL_HEIGHT * DEPTH_SCALE[depths[index]])
        places.forEach((other, at) => { if (RING[other][1] > RING[name][1]) assert.ok(depths[at] <= depths[index]) })
      })
    }
  }
})

test('a running task stands in front of those that wait', () => {
  for (let count = 3; count <= FAN_MAX; count += 1) {
    const keys = Array.from({ length: count }, (_, index) => `k${index}`)
    const seating = seatFan(null, keys, { ...world(keys.map((key, index) => [key, LABELS.short[index]])), running: new Set([keys[count - 1]]) })
    assert.equal(depthsOf(RINGS[count][seating.ring])[seating.seats.get(keys[count - 1])], 0, `${count}`)
  }
})

const world = (entries, centers = new Map()) => ({ width: 288, avatar: AVATAR, widths: new Map(entries), centers })

test('a label too long for the side goes over the avatar, and a task keeps its place until the count changes', () => {
  const tasks = [['a', 207], ['b', 112], ['c', 90]]
  const first = seatFan(null, ['a', 'b', 'c'], world(tasks))
  assert.equal(sideOf(RINGS[3][first.ring][first.seats.get('a')]), 'middle')
  assert.equal(seatFan(first, ['a', 'b', 'c'], world([['a', 60], ['b', 260], ['c', 130]])), first)
  // One ends as another starts: the newcomer takes the free place.
  const second = seatFan(first, ['a', 'c', 'd'], world([...tasks, ['d', 90]]))
  assert.equal(second.ring, first.ring)
  assert.equal(second.seats.get('a'), first.seats.get('a'))
  assert.equal(second.seats.get('c'), first.seats.get('c'))
  assert.equal(second.seats.get('d'), first.seats.get('b'))
  assert.equal(seatFan(second, [], world([])), null)
})

test('a task keeps to its side of the avatar when others arrive or leave', () => {
  const entries = LABELS.mixed.map((width, index) => [`t${index}`, width])
  const side = (seating, key) => {
    const name = RINGS[seating.count][seating.ring][seating.seats.get(key)]
    return sideOf(name) === 'middle' ? name : sideOf(name)
  }
  const opposite = { left: 'right', right: 'left', t: 'b', b: 't' }
  let seating = null
  for (const count of [1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2]) {
    const keys = entries.slice(0, count).map(([key]) => key)
    const next = seatFan(seating, keys, world(entries))
    assert.equal(new Set(next.seats.values()).size, count)
    assert.ok([...next.seats.values()].every(seat => seat < count))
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

// The stage reserves the same room over and under the avatar whether it has eight tasks or
// none: tasks that start and end used to grow and shrink it, which moved the whole page below.
test('the room around the avatar holds every ring, so it is the same with any tasks or none', () => {
  for (const avatar of [AVATAR, { width: 96, height: 56 }]) {
    const room = ringRoom(avatar)
    for (let count = 1; count <= FAN_MAX; count += 1) {
      for (const places of RINGS[count]) {
        for (const box of ringPills(288, avatar, places, LABELS.long.slice(0, count))) {
          assert.ok(-box.top <= room.lift, `${places.join(' ')} rises ${-box.top} over ${room.lift}`)
          assert.ok(box.top + box.height - avatar.height <= room.drop, `${places.join(' ')} drops past ${room.drop}`)
        }
      }
    }
    // No more than the fullest ring needs.
    assert.ok(room.lift < PILL_HEIGHT * 2 && room.drop < PILL_HEIGHT * 2)
  }
})

// The Bot's name stands under the details avatar, as close with eight tasks as with none.
test('no pill stands under the avatar, and the ring reaches under it less far than its name', () => {
  for (const [side, row] of Object.values(RING)) assert.ok(side === 'middle' ? row < 0 : row <= 1, `${side} ${row}`)
  for (let count = 1; count <= FAN_MAX; count += 1) {
    for (const places of RINGS[count]) {
      for (const box of ringPills(288, AVATAR, places, LABELS.long.slice(0, count))) assert.ok(box.top + box.height - AVATAR.height < NAME_GAP)
    }
  }
  assert.ok(ringRoom(AVATAR).drop < NAME_GAP)
})

test('the stage is given that room before any task arrives, and keeps it when one does', () => {
  const written = new Map()
  const face = { offsetWidth: 64, offsetHeight: 64 }
  const stage = {
    clientWidth: 288, querySelector: selector => (selector === '.bt-thoughts-avatar' ? face : null), querySelectorAll: () => [],
    style: { setProperty: (name, value) => written.set(name, value), removeProperty: name => written.delete(name) },
  }
  const fan = createFanMotion({ shape: { stiffness: 300, damping: 30, duration: 300, easing: 'linear' }, frame: null, observe: () => null })
  fan.attach(stage)
  fan.sync(true)
  const room = ringRoom(AVATAR)
  assert.deepEqual([written.get('--bt-thought-lift'), written.get('--bt-thought-drop')], [`${room.lift}px`, `${room.drop}px`])
  fan.sync(false)
  assert.deepEqual([written.get('--bt-thought-lift'), written.get('--bt-thought-drop')], [`${room.lift}px`, `${room.drop}px`])
  fan.detach()
})

// Muse: the pills float around the avatar like thoughts rather than stand in rows, each task
// off its place its own way, and still inside the room, off the avatar and off each other.
const KEY_SETS = [['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], ['job-1', 'job-2', 'job-3', 'job-4', 'job-5', 'job-6', 'job-7', ''], ['x9', 'build', 'test', 'poster', 'sync', 'q', 'zz', 'k']]

test('a task strays from its place its own way, the same each time it is drawn', () => {
  assert.deepEqual(strayOf('job-1'), strayOf('job-1'))
  assert.notDeepEqual(strayOf('job-1'), strayOf('job-2'))
  for (const key of KEY_SETS.flat()) assert.ok(strayOf(key).every(value => value >= 0 && value < 1))
  const ring = RINGS[6][0]
  const boxes = ringPills(288, AVATAR, ring, LABELS.short.slice(0, 6))
  assert.deepEqual(loosen(288, AVATAR, ring, boxes, KEY_SETS[0].slice(0, 6)), loosen(288, AVATAR, ring, boxes, KEY_SETS[0].slice(0, 6)))
})

test('loose pills stay in the stage and its room, off the avatar and further off each other than an edge', () => {
  for (const { avatar, width, places, boxes } of everyRing()) {
    for (const keys of KEY_SETS) {
      const room = ringRoom(avatar)
      const loose = loosen(width, avatar, places, boxes, keys.slice(0, places.length))
      loose.forEach((box, index) => {
        assert.ok(box.left >= -RING_BLEED && box.left + box.width <= width + RING_BLEED)
        assert.ok(box.top >= -room.lift && box.top + box.height <= avatar.height + room.drop)
        const x = Math.max(box.left - width / 2, 0, width / 2 - box.left - box.width) / (avatar.width / 2)
        const y = Math.max(box.top - avatar.height / 2, 0, avatar.height / 2 - box.top - box.height) / (avatar.height / 2)
        assert.ok(Math.hypot(x, y) >= 1)
        for (const other of loose.slice(index + 1)) {
          const across = Math.min(box.left + box.width, other.left + other.width) - Math.max(box.left, other.left)
          const over = Math.min(box.top + box.height, other.top + other.height) - Math.max(box.top, other.top)
          assert.ok(across <= 0 || over <= 2, `${places.join(' ')}: ${across} x ${over}`)
        }
      })
    }
  }
})

test('the loose ring does not stand in rows: most pills leave their place, and a row\'s two sides differ', () => {
  const ring = RINGS[6][0]
  const boxes = ringPills(288, AVATAR, ring, LABELS.short.slice(0, 6))
  for (const keys of KEY_SETS) {
    const loose = loosen(288, AVATAR, ring, boxes, keys.slice(0, 6))
    const moved = loose.filter((box, index) => Math.abs(box.left - boxes[index].left) + Math.abs(box.top - boxes[index].top) > 1)
    assert.ok(moved.length >= 4, `${moved.length}`)
    const tops = name => loose[ring.indexOf(name)].top
    assert.ok([['ul', 'ur'], ['l', 'r'], ['ll', 'lr']].some(([left, right]) => Math.abs(tops(left) - tops(right)) > 1))
  }
})
