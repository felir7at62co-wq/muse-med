import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TeamState } from '../connection.ts'
import { pendingItemsOf } from '../nav/pending.ts'
import { MONEY_CARD_TITLE, moneySummary } from './money.ts'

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
