import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanIdleDays, DAY_MS, IDLE_BOT_DAYS, idleDaysOf, judge } from '../src/host/im/idle-bots.js'

const NOW = 1_800_000_000_000
const MADE = 'You answer one Feishu group chat; its messages come from the people in it, so reply in their language. When the work needs the rest of the team, pass it on with message_bot and tell the chat what you passed on.'

// A chat Bot made `days` ago for a group, never used.
const facts = ({ days = 40, bot = {}, chat = {}, conn = {}, ...rest } = {}) => {
  const made = NOW - days * DAY_MS
  const base = { id: 'bot1', name: 'Writers', role: 'Feishu group', instructions: MADE, createdAt: made, createdBy: null, capabilities: [], ...bot }
  return {
    conn: { id: 'c1', ...conn },
    chat: { kind: 'group', title: 'Writers', at: made, auto: true, botName: 'Writers', target: { botId: 'bot1' }, ...chat },
    bot: base,
    now: NOW,
    ready: true,
    main: false,
    shared: false,
    busy: false,
    sessions: [{ sessionId: 'bot1', updatedAt: made, blank: true, running: false }],
    sessionCount: 1,
    parts: false,
    schedules: { available: true, tasks: [] },
    ...rest,
  }
}

test('the days default to 30, are kept per connection and 0 means never', () => {
  assert.equal(IDLE_BOT_DAYS, 30)
  assert.equal(idleDaysOf({}), 30)
  assert.equal(idleDaysOf({ idleBotDays: 7 }), 7)
  assert.equal(idleDaysOf({ idleBotDays: 0 }), 0)
  // A stored value that makes no sense falls back to the default instead of deleting early.
  for (const bad of [-1, 1, 6, 1.5, 366, '7', null, NaN]) assert.equal(idleDaysOf({ idleBotDays: bad }), 30)
  assert.equal(cleanIdleDays(14), 14)
  assert.equal(cleanIdleDays('90'), 90)
  assert.equal(cleanIdleDays(0), 0)
  assert.equal(cleanIdleDays(7), 7)
  // Less than a week is refused: the cleanup deletes.
  for (const bad of [-1, 1, 6, 1.5, 366, '', 'x', null, NaN, '7.5']) assert.throws(() => cleanIdleDays(bad), /0 \(never\), or 7 to 365/)
})

test('a chat Bot that never held a conversation and whose chat was quiet for the whole limit is deleted', () => {
  const verdict = judge(facts({ days: 40 }))
  assert.equal(verdict.verdict, 'delete')
  assert.equal(verdict.idleDays, 40)
  assert.match(verdict.reason, /no conversation, no message and no scheduled task for 40 days \(limit 30\)/)
  // The limit itself counts: 30 days quiet is deleted, one day less is not.
  assert.equal(judge(facts({ days: 30 })).verdict, 'delete')
  const near = judge(facts({ days: 29.5 }))
  assert.deepEqual([near.verdict, near.reason], ['keep', 'recent'])
  assert.equal(judge(facts({ days: 40, conn: { idleBotDays: 90 } })).reason, 'recent')
  assert.equal(judge(facts({ days: 40, conn: { idleBotDays: 7 } })).verdict, 'delete')
})

test('the latest sign of use counts: the chat writing, a Session update or a newer Bot', () => {
  assert.equal(judge(facts({ days: 40, chat: { seenAt: NOW - DAY_MS } })).reason, 'recent')
  assert.equal(judge(facts({ days: 40, sessions: [{ sessionId: 'bot1', updatedAt: NOW - 2 * DAY_MS, blank: true }] })).reason, 'recent')
  assert.equal(judge(facts({ days: 40, bot: { createdAt: NOW - 3 * DAY_MS } })).reason, 'recent')
  // A chat that wrote 35 days ago, long enough, is deleted.
  assert.equal(judge(facts({ days: 60, chat: { seenAt: NOW - 35 * DAY_MS } })).verdict, 'delete')
})

test('a Bot that was used is never deleted and is told apart as having a conversation', () => {
  const used = judge(facts({ sessions: [{ sessionId: 'bot1', updatedAt: NOW - 50 * DAY_MS, blank: false }] }))
  assert.deepEqual([used.verdict, used.reason], ['keep', 'has-conversation'])
  const parted = judge(facts({ parts: true }))
  assert.deepEqual([parted.verdict, parted.reason], ['keep', 'has-conversation'])
  // Earlier parts are in the team's own state, so they count even when the Session list has no row.
  assert.equal(judge(facts({ parts: true, sessions: [undefined], sessionCount: 1 })).reason, 'has-conversation')
  // One used Session among blank ones is enough.
  const mixed = judge(facts({
    sessions: [{ sessionId: 'bot1', updatedAt: NOW - 50 * DAY_MS, blank: true }, { sessionId: 's2', updatedAt: NOW - 50 * DAY_MS, blank: false }],
    sessionCount: 2,
  }))
  assert.equal(mixed.reason, 'has-conversation')
})

test('what is not an automatic chat Bot, or was touched by hand, is left out', () => {
  const excluded = [
    ['off', { conn: { idleBotDays: 0 } }],
    ['not-chat-bot', { chat: { auto: undefined } }],
    ['not-chat-bot', { chat: { target: { botId: 'other' } } }],
    ['main', { main: true }],
    ['shared', { shared: true }],
    ['renamed', { bot: { name: 'Hand named' } }],
    ['renamed', { chat: { botName: undefined } }],
    ['customized', { bot: { pinned: true } }],
    ['customized', { bot: { hidden: true } }],
    ['customized', { bot: { avatar: { shape: 'cat' } } }],
    ['customized', { bot: { color: 'blue' } }],
    ['customized', { bot: { workDir: '/work' } }],
    ['customized', { bot: { private: true } }],
    ['customized', { bot: { capabilities: ['a'] } }],
    ['customized', { bot: { instructions: 'You write scripts.' } }],
    ['customized', { bot: { createdBy: 'bot2' } }],
  ]
  for (const [reason, change] of excluded) {
    const verdict = judge(facts(change))
    assert.deepEqual([verdict.verdict, verdict.reason], ['keep', `excluded:${reason}`], JSON.stringify(change))
  }
  // The platform's name in the instructions may differ (language), the rest may not.
  assert.equal(judge(facts({ bot: { instructions: MADE.replace('Feishu', '飞书') } })).verdict, 'delete')
  assert.equal(judge(facts({ bot: { instructions: MADE.replace('group chat', 'private chat') } })).verdict, 'delete')
  // A model picked by the team default, a role and a section are how every chat Bot is made.
  assert.equal(judge(facts({ bot: { model: 'deepseek/v4', effort: 'high', sectionId: 'sec-1' } })).verdict, 'delete')
})

test('anything it cannot confirm keeps the Bot', () => {
  const kept = (change, reason) => {
    const verdict = judge(facts(change))
    assert.deepEqual([verdict.verdict, verdict.reason], ['keep', reason], JSON.stringify(change))
  }
  kept({ chat: { at: undefined } }, 'unknown-time')
  kept({ bot: { createdAt: undefined } }, 'unknown-time')
  kept({ sessions: [{ sessionId: 'bot1', blank: true }] }, 'unknown-time')
  // Quiet by the clock, but the Session list lacks a row, or the Bot has no Session at all.
  kept({ sessions: [undefined], sessionCount: 1 }, 'unknown-session')
  kept({ sessions: [], sessionCount: 0 }, 'unknown-session')
  // The same Bot inside the limit is simply recent.
  kept({ days: 5, sessions: [undefined], sessionCount: 1 }, 'recent')
  kept({ sessions: [{ sessionId: 'bot1', updatedAt: NOW - 40 * DAY_MS, blank: true }], sessionCount: 2 }, 'unknown-session')
  kept({ sessions: [{ sessionId: 'bot1', updatedAt: NOW - 40 * DAY_MS, blank: true, running: true }] }, 'busy')
  kept({ busy: true }, 'busy')
  kept({ schedules: { available: false, tasks: [] } }, 'schedule-unknown')
  kept({ schedules: { available: true, tasks: [{ state: 'scheduled' }] } }, 'scheduled')
  kept({ schedules: { available: true, tasks: [{ state: 'paused' }] } }, 'scheduled')
  kept({ schedules: { available: true, tasks: [{ state: 'overdue' }] } }, 'scheduled')
  kept({ ready: false }, 'connection-not-ready')
  // A finished task is history, not a plan.
  assert.equal(judge(facts({ schedules: { available: true, tasks: [{ state: 'finished' }] } })).verdict, 'delete')
})
