import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TeamState } from '../connection.ts'
import { latestReplyOf, replyCandidates } from './inbox-replies.ts'

test('the Inbox looks for replies only in visible conversations with unread activity', () => {
  const team: TeamState = {
    revision: 1,
    bots: [
      { id: 'first', name: 'First', sessionId: 'open-part', lastAt: 100 },
      { id: 'seen', name: 'Already seen', lastAt: 600 },
      { id: 'hidden', name: 'Hidden', lastAt: 900, hidden: true },
      { id: 'older-host', name: 'Older host', lastBotAt: 200 },
    ],
    rooms: [{ id: 'room', name: 'Room', lastAt: 400 }],
    work: { completed: { 'open-part': 500 } },
  }
  const candidates = replyCandidates(team, id => id === 'seen' ? 600 : 100)
  assert.deepEqual(candidates.map(({ kind, item, changedAt }) => [kind, item.id, changedAt]), [
    ['bot', 'first', 500], ['room', 'room', 400], ['bot', 'older-host', 200],
  ])
})

test('a newer user message, a card, and a live row do not replace a real reply preview', () => {
  assert.equal(latestReplyOf([{ kind: 'user', text: 'User sent this', time: 200 }]), undefined)
  assert.deepEqual(latestReplyOf([
    { kind: 'bot', text: 'Bot sent this', time: 100 },
    { kind: 'user', text: 'User sent this', time: 200 },
    { kind: 'view', title: 'A form', time: 300 },
    { kind: 'bot', text: 'Still streaming', time: 400, live: true },
  ]), { at: 100, text: 'Bot sent this' })
})
