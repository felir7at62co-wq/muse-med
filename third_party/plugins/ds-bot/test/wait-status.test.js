import assert from 'node:assert/strict'
import { test } from 'node:test'
import { botWaitPreview, botWaitRows } from '../src/client/wait-status.js'

test('questions and child handbacks retain their distinct waiting states', () => {
  const rows = botWaitRows({ childRuns: [
    { id: 'active', name: 'Scout', state: 'running', since: 25 },
    { id: 'complete', name: 'Writer', state: 'returned', since: 32 },
    { id: 'lost', name: 'Reader', state: 'ended', since: 30 },
    { id: 'restored', name: 'Editor', state: 'unknown', since: 12 },
  ] }, [{ sessionId: 'old-part', id: 'choice', askedAt: 11, overdue: true }])
  assert.deepEqual(rows.map(({ label, since }) => [label, since]), [
    ['Still waiting for your answer', 11],
    ['Scout is still working', 25],
    ['Writer returned a result', 32],
    ['Reader ended without handing back', 30],
    ['Editor has no confirmed run status', 12],
  ])
  assert.equal(botWaitPreview(rows), 'Still waiting for your answer · +4')
})

test('older payloads keep their previous wait preview and answered cards disappear', () => {
  assert.equal(botWaitPreview(botWaitRows({ bots: ['child'] })), '')
  const rows = botWaitRows(null, [{ sessionId: 'p', id: 'card', askedAt: 1, overdue: false }])
  assert.equal(botWaitPreview(rows), 'Waiting for your answer')
  assert.equal(botWaitPreview(botWaitRows(null, [])), '')
})
