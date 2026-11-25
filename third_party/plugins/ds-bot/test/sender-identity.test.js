import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { typedInMuse } from '../src/host/company.js'

// Muse: who sent a message. The Muse page gives the owner's own messages a bare UUID as their id; every other
// way in puts the name of where it came from in front, so no chat app, connected IM account or data station can
// pass for the owner at the Muse page.
const UUID = '5b6f2a4e-8c3d-4e1a-9f70-2d6c1b0a7e11'

test('every IM channel of dsh-im puts its own name in front of the ids of the messages it brings in', () => {
  const channels = new URL('../../dsh-im/src/channels/', import.meta.url)
  const prefixes = []
  for (const entry of readdirSync(channels, { withFileTypes: true })) {
    const file = new URL(`${entry.name}/harness-client.mjs`, channels)
    if (!entry.isDirectory() || !existsSync(file)) continue
    prefixes.push(/rpcIdPrefix:\s*'([^']+)'/u.exec(readFileSync(file, 'utf8'))?.[1] ?? 'im')
  }
  assert.ok(prefixes.length >= 7, `only ${prefixes.length} channels found`)
  assert.match(readFileSync(new URL('shared/harness-client.mjs', channels), 'utf8'), /rpcIdPrefix = 'im'/u)
  for (const prefix of new Set(prefixes)) {
    assert.match(prefix, /^[a-z][a-z-]*$/u)
    for (const id of [`${prefix}-${UUID}`, `${prefix}-steer-${UUID}`]) assert.equal(typedInMuse({ kind: 'user', rpcId: id }), false, id)
  }
  assert.ok(prefixes.includes('feishu'))
})

test('the ids built by the shared client and by the data station keep their prefix', () => {
  const shared = readFileSync(new URL('../../dsh-im/src/channels/shared/harness-client.mjs', import.meta.url), 'utf8')
  assert.equal((shared.match(/`\$\{this\.#rpcIdPrefix\}-/gu) ?? []).length >= 3, true)
  assert.match(readFileSync(new URL('../src/host/station-events.js', import.meta.url), 'utf8'), /requestId: `station:\$\{parsed\.deliveryId\}`/u)
})
