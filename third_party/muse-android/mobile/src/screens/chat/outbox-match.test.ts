import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reconcileOutbox, type PendingSend } from './outbox-match.ts'

const row = (seq: number, text: string, kind: 'user' | 'bot' = 'user') => ({ kind, text, seq } as const)
const sent = (text: string, known: string[], photos = 0): PendingSend => ({ item: { kind: 'user', text, localImages: Array.from({ length: photos }, (_, i) => `file:${i}`) }, known: new Set(known) })

test('an echo that came before the send answered still clears its pending bubble', () => {
  // The rows were taken before sending; the feed then brought the echo (seq 3) and the reply.
  const pending = [sent('你好', ['s1', 's2'])]
  const rows = [row(1, '旧消息'), row(2, '旧回复', 'bot'), row(3, '你好'), row(4, '你好，在。', 'bot')]
  assert.deepEqual(reconcileOutbox(pending, rows, ['s1', 's2', 's3', 's4']), [])
})

test('a row that was already there before sending is not the echo', () => {
  const pending = [sent('你好', ['s1', 's2'])]
  const rows = [row(1, '你好'), row(2, '你好，在。', 'bot')]
  assert.equal(reconcileOutbox(pending, rows, ['s1', 's2']), pending)
})

test('two sends of the same text each take their own row', () => {
  const first = sent('好', ['s1'])
  const second = sent('好', ['s1'])
  const firstPage = [row(1, 'x'), row(2, '好')]
  const remaining = reconcileOutbox([first, second], firstPage, ['s1', 's2'])
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].item, second.item)
  assert.equal(reconcileOutbox(remaining, firstPage, ['s1', 's2']), remaining)
  assert.deepEqual(reconcileOutbox(remaining, [...firstPage, row(3, '好')], ['s1', 's2', 's3']), [])
  assert.deepEqual(reconcileOutbox([first, second], [...firstPage, row(3, '好')], ['s1', 's2', 's3']), [])
})

test('a message still waiting for its first try, or with other photos, is not matched', () => {
  const unsent: PendingSend = { item: { kind: 'user', text: '你好' } }
  const withPhoto = sent('看图', ['s1'], 1)
  const rows = [row(1, 'x'), row(2, '你好'), row(3, '看图')]
  const pending = [unsent, withPhoto]
  assert.equal(reconcileOutbox(pending, rows, ['s1', 's2', 's3']), pending)
})
