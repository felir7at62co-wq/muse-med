import assert from 'node:assert/strict'
import { test } from 'node:test'
import { consolePageOf, createLiveSeats, embeddedUrl, framesHere } from '../src/client/console-card-model.js'

test('a console card names an https console page, or a loopback one, and nothing else', () => {
  assert.deepEqual(consolePageOf({ kind: 'muse_console_card', url: 'https://muse.example/console/tasks', title: '任务表', board: 'tasks' }),
    { url: 'https://muse.example/console/tasks', title: '任务表', board: 'tasks' })
  assert.equal(consolePageOf({ kind: 'muse_console_card', url: 'http://muse.example/console/tasks' }), undefined)
  assert.equal(consolePageOf({ kind: 'muse_console_card', url: 'https://a:b@muse.example/console' }), undefined)
  assert.equal(consolePageOf({ kind: 'muse_console_card', url: 'javascript:alert(1)' }), undefined)
  assert.equal(consolePageOf({ kind: 'muse_asset_card', url: 'https://muse.example/console' }), undefined)
  assert.equal(consolePageOf({ kind: 'muse_console_card', url: 'http://127.0.0.1:8080/console/scripts' })?.board, '')
})

test('the live page is the console\'s embedded view, keeping the place in the page', () => {
  assert.equal(embeddedUrl('https://muse.example/console/scripts/12?version=3#e4'), 'https://muse.example/console/scripts/12?version=3&embed=card#e4')
  assert.equal(embeddedUrl('https://muse.example/console/tasks?view=candidates'), 'https://muse.example/console/tasks?view=candidates&embed=card')
})

test('a card that takes a seat when all are held folds the one held longest', () => {
  const folded = []
  const seats = createLiveSeats(3)
  for (const id of ['a', 'b', 'c']) seats.take(id, () => folded.push(id))
  seats.take('a', () => folded.push('a'))
  seats.take('d', () => folded.push('d'))
  assert.deepEqual(folded, ['b'])
  assert.deepEqual(seats.held(), ['c', 'a', 'd'])
  seats.leave('c')
  seats.take('e', () => folded.push('e'))
  assert.deepEqual(folded, ['b'])
})

test('a seat that is left opens the card folded last again', () => {
  const opened = []
  const seats = createLiveSeats(2)
  seats.take('page', () => {}, () => opened.push('page'))
  seats.take('other', () => {})
  seats.take('figures', () => {})
  assert.deepEqual(seats.held(), ['other', 'figures'])
  seats.leave('figures')
  assert.deepEqual(opened, ['page'])
  seats.leave('unknown')
  assert.deepEqual(opened, ['page'])
})

test('the web client frames a console page only from its own origin', () => {
  assert.equal(framesHere('https://muse.example.cn/console/projects', 'https://muse.example.cn'), true)
  assert.equal(framesHere('https://muse.example.cn/console/projects', 'https://other.example.cn'), false)
  assert.equal(framesHere('http://muse.example.cn/console/projects', 'https://muse.example.cn'), false)
  assert.equal(framesHere('not a url', 'https://muse.example.cn'), false)
})
