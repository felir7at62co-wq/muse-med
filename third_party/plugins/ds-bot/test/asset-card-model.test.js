import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aspectOf, generateText, money, pickedOf, quoteOf, requestIdOf, spentOf, stateOf, summaryOf } from '../src/client/asset-card-model.js'

const done = (n, extra = {}) => ({ n, state: 'done', at: '2026-11-30T00:00:00Z', quote_fen: 60, file: `assets/角色/陈山-v${n}.png`, ...extra })
const card = {
  version: 1,
  items: [
    { id: 'a1', category: 'character', name: '陈山', prompt: 'p', quote_fen: 60, picked: 1, versions: [done(1, { cost_fen: 55 }), done(2)] },
    { id: 'a2', category: 'scene', name: '山神庙', prompt: 'p', quote_fen: 80, versions: [{ n: 1, state: 'failed', at: 'x', quote_fen: 80, reason: '违规' }] },
    { id: 'a3', category: 'prop', name: '钢夹', prompt: 'p', quote_fen: 40, versions: [] },
    { id: 'a4', category: 'poster', name: '竖版', prompt: 'p', ratio: '9:16', quote_fen: 90, versions: [{ n: 1, state: 'making', at: 'x', quote_fen: 90, job_id: 'j' }] },
  ],
}

test('an asset is making while any version is, done once one is made, failed when its last try failed', () => {
  assert.deepEqual(card.items.map(stateOf), ['done', 'failed', 'not-made', 'making'])
})

test('the version in use is the picked one, else the newest made one', () => {
  assert.equal(pickedOf(card.items[0]).n, 1)
  assert.equal(pickedOf({ ...card.items[0], picked: undefined }).n, 2)
  assert.equal(pickedOf(card.items[2]), undefined)
})

test('the card counts made assets, what they cost and what is left with its quote', () => {
  assert.equal(spentOf(card.items[0]), 55 + 60)
  const sum = summaryOf(card)
  assert.equal(sum.total, 4)
  assert.equal(sum.done, 1)
  assert.equal(sum.spent, 115)
  assert.deepEqual(sum.open.map(item => item.id), ['a2', 'a3'])
  assert.equal(sum.openFen, 120)
  assert.deepEqual(sum.byCategory.character, { total: 1, done: 1 })
  assert.equal(summaryOf({ items: [{ ...card.items[2], quote_fen: null }] }).openFen, null)
})

test('amounts and picture ratios for the screen', () => {
  assert.equal(money(120), '¥1.20')
  assert.equal(money(null), null)
  assert.equal(aspectOf(card.items[3]), '9 / 16')
  assert.equal(aspectOf(card.items[0]), '16 / 9')
  assert.equal(aspectOf({ category: 'poster' }), '9 / 16')
})

test('the message to the Bot names the tool, the ids and a stable request key', () => {
  const id = requestIdOf(1_700_000_000_000)
  assert.match(id, /^asset-[a-z0-9]+$/)
  const text = generateText({ project: '/w/drama', items: card.items.slice(1, 3), fen: 120, requestId: id })
  assert.match(text, /muse_asset_generate/)
  assert.match(text, /ids=\["a2","a3"\]/)
  assert.match(text, new RegExp(`request_id=${id}`))
  assert.match(text, /场景「山神庙」、道具「钢夹」/)
  assert.match(text, /¥1\.20/)
})

test('quoting an asset names its version file and id', () => {
  const quoted = quoteOf(card.items[0], pickedOf(card.items[0]))
  assert.equal(quoted.text, '资产卡里的角色「陈山」 第 1 版（assets/角色/陈山-v1.png），资产编号 a1')
  assert.deepEqual(quoted.summary, { label: '角色', title: '陈山', body: '陈山 v1' })
  assert.match(quoteOf(card.items[2], undefined).text, /还没出图/)
})
