import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TeamState } from '../connection.ts'
import { pendingItemsOf } from '../nav/pending.ts'
import { MONEY_CARD_TITLE, MONEY_REASON_LINES, MONEY_UNPRICED, moneyAmountText, moneyCardLayout, moneySummary } from './money.ts'

const COST = '生成第 1–20 集：312 个镜头。预计 ¥1,240，达到了确认门槛 ¥1,000。'

test('a money card reads as one in Needs you, by its cost line and not the asking tool', () => {
  assert.equal(moneySummary(COST), `${MONEY_CARD_TITLE} · ${COST}`)
  assert.equal(moneySummary(COST, '出片'), `出片 · ${MONEY_CARD_TITLE} · ${COST}`)

  const bots = [{ id: 'b1', name: 'Writer', sessionId: 's1' }]
  // A host that sends its inbox.
  const inbox = { revision: 1, bots, inbox: { items: [
    { id: 'approval:m1', kind: 'approval', group: 'decide', ref: 'm1', at: 1, botId: 'b1', sessionId: 's1', tool: 'video_generate', text: COST, money: true },
    { id: 'approval:a1', kind: 'approval', group: 'decide', ref: 'a1', at: 2, botId: 'b1', sessionId: 's1', tool: 'run_command', text: 'npm test' },
  ] } } as TeamState
  assert.deepEqual(pendingItemsOf(inbox).map(item => [item.ref, item.summary]), [['m1', `${MONEY_CARD_TITLE} · ${COST}`], ['a1', 'run_command: npm test']])

  // An older host's team.
  const team = { revision: 1, bots, work: { approvals: [
    { id: 'm1', sessionId: 's1', botId: 'b1', tool: 'video_generate', reason: COST, answerable: true, money: true },
  ] } } as TeamState
  assert.deepEqual(pendingItemsOf(team).map(item => [item.ref, item.summary]), [['m1', `${MONEY_CARD_TITLE} · ${COST}`]])
})

test('a money card shows its sum on its own line: yuan with cents, or that the studio did not price it', () => {
  assert.equal(moneyAmountText({ fen: 124_000 }), '¥1,240.00')
  assert.equal(moneyAmountText({ fen: 240 }), '¥2.40')
  assert.equal(moneyAmountText({ fen: 123_456_789 }), '¥1,234,567.89')
  assert.equal(moneyAmountText({ fen: Number.MAX_SAFE_INTEGER - 1 }), '¥90,071,992,547,409.90')
  assert.equal(moneyAmountText({ fen: null }), MONEY_UNPRICED)
  assert.equal(moneyAmountText(undefined), null, 'a computer that names no sum gets no sum line')
})

test('the confirmation button shows the price even when the reason is expanded', () => {
  const long = Array.from({ length: 12 }, (_, index) => `第 ${index + 1} 行：镜头说明`).join('\n') + '\n预计 ¥1,240，达到了确认门槛 ¥1,000。'
  const named = moneyCardLayout({ amount: { fen: 124_000 }, reason: long }, false)
  assert.deepEqual(named, { amountText: '¥1,240.00', reasonLines: MONEY_REASON_LINES, foldable: true, confirmAmountText: '¥1,240.00' })
  assert.deepEqual(moneyCardLayout({ amount: { fen: 124_000 }, reason: long }, true), { ...named, reasonLines: undefined })
  assert.deepEqual(moneyCardLayout({ amount: { fen: 240 }, reason: '生成一张图，约 ¥2.40' }, false), { amountText: '¥2.40', reasonLines: undefined, foldable: false, confirmAmountText: '¥2.40' })
  assert.equal(moneyCardLayout({ amount: { fen: 0 }, reason: '' }, false).confirmAmountText, '¥0.00')
})

test('a missing, unpriced or invalid amount disables confirmation even if the reason contains a number', () => {
  const reason = '达到了确认门槛 ¥1,000。'
  const unnamed = moneyCardLayout({ reason }, false)
  assert.deepEqual(unnamed, { amountText: null, reasonLines: undefined, foldable: false, confirmAmountText: null })
  for (const fen of [null, Number.NaN, Number.POSITIVE_INFINITY, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.deepEqual(moneyCardLayout({ amount: { fen }, reason }, false), { ...unnamed, amountText: MONEY_UNPRICED })
  }
})

test("Needs you carries a money card's sum from either kind of host", () => {
  const bots = [{ id: 'b1', name: 'Writer', sessionId: 's1' }]
  const fromInbox = pendingItemsOf({ revision: 1, bots, inbox: { items: [
    { id: 'approval:m1', kind: 'approval', group: 'decide', ref: 'm1', at: 1, botId: 'b1', sessionId: 's1', text: COST, money: true, amount: { fen: 124_000 } },
  ] } } as TeamState)
  assert.deepEqual(fromInbox[0].amount, { fen: 124_000 })
  const fromTeam = pendingItemsOf({ revision: 1, bots, work: { approvals: [
    { id: 'm1', sessionId: 's1', botId: 'b1', tool: 'video_generate', reason: COST, answerable: true, money: true, amount: { fen: null } },
  ] } } as TeamState)
  assert.deepEqual(fromTeam[0].amount, { fen: null })
})
