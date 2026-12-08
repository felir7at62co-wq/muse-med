/** Report-only labels on paid gateway calls fit the gateway's rules or are left out. */
import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { callBotOf, museCallLabelHeaders } from '../src/call-labels.ts'

const digest = (value: string): string => createHash('sha256').update(value).digest('hex')

it('sends the Session as a digest, a plain Bot id as it is and the Bot name percent-encoded within 40 characters', () => {
  expect(museCallLabelHeaders({ sessionId: 's-1', bot: { id: 'bot_1.a:b-c', name: '剧本管理' }, batch: 'vb0123456789' })).toEqual({
    'x-muse-session': digest('s-1'), 'x-muse-bot-id': 'bot_1.a:b-c', 'x-muse-bot-name': encodeURIComponent('剧本管理'),
    'x-muse-batch': 'vb0123456789' })
  const long = '名'.repeat(50)
  expect(decodeURIComponent(museCallLabelHeaders({ bot: { id: 'b', name: long } })['x-muse-bot-name'] ?? '')).toBe('名'.repeat(40))
  // Four-byte characters are cut so the encoded name stays within the gateway's 400 characters.
  const wide = museCallLabelHeaders({ bot: { id: 'b', name: '😀'.repeat(40) } })['x-muse-bot-name'] ?? ''
  expect(wide.length).toBeLessThanOrEqual(400)
  expect(Array.from(decodeURIComponent(wide)).length).toBe(33)
  expect(museCallLabelHeaders({ bot: { id: 'x'.repeat(65), name: '\u0001' }, batch: 'not a batch!' }))
    .toEqual({ 'x-muse-bot-id': digest('x'.repeat(65)) })
  expect(museCallLabelHeaders({})).toEqual({})
})

it('reads the Bot from the Host service and treats anything unexpected as no Bot', () => {
  const with_ = (service: unknown) => ({ get: (name: string) => (name === 'museCallLabels' ? service : undefined) })
  expect(callBotOf(with_({ bot: (id: string) => ({ id: `bot-of-${id}`, name: 'Writer' }) }), 's')).toEqual({ id: 'bot-of-s', name: 'Writer' })
  expect(callBotOf(with_(undefined), 's')).toBeUndefined()
  expect(callBotOf(with_({ bot: () => undefined }), 's')).toBeUndefined()
  expect(callBotOf(with_({ bot: () => ({ id: 1, name: 'x' }) }), 's')).toBeUndefined()
  expect(callBotOf(with_({ bot: () => null }), 's')).toBeUndefined()
  expect(callBotOf(with_({ bot: () => { throw new Error('team not loaded') } }), 's')).toBeUndefined()
  expect(callBotOf(with_({ bot: () => ({ id: 'b', name: 'n' }) }), undefined)).toBeUndefined()
})
