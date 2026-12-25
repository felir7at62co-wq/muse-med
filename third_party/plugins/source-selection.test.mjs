/** Offline source selection checks for Desktop, Cloud Bot and explicit builds. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CLOUD_BOT_SOURCES, selectCommunitySources } from './source-selection.mjs'

const pins = JSON.parse(readFileSync(new URL('./sources.json', import.meta.url), 'utf8'))
const owned = JSON.parse(readFileSync(new URL('./owned-downloads.json', import.meta.url), 'utf8'))
const desktop = [
  'dshmarket', 'dsh-plugin-subscriptions', 'dsh-bridge', 'dsh-ffmpeg',
  'dsh-skill-mcp-panel', 'muse-hongguo-search', 'dsh-im',
]
const cloudExtras = ['deep-view', 'dsh-visualize', 'ds-bot']

test('default and explicit Desktop builds select only the active community sources in inventory order', () => {
  assert.deepEqual(selectCommunitySources(pins), desktop)
  assert.deepEqual(selectCommunitySources(pins, undefined, 'desktop'), desktop)
  assert.equal(pins['dsh-plugin-subscriptions'].version, '0.9.12')
  assert.equal(pins['dsh-plugin-subscriptions'].license, 'MIT')
  assert.equal(owned['muse-skill-evolution'].version, '0.1.0')
})

test('Cloud Bot adds only the two card providers and the Bot, in that order', () => {
  assert.deepEqual(CLOUD_BOT_SOURCES, cloudExtras)
  assert.deepEqual(selectCommunitySources(pins, undefined, 'cloud-bot'), [...desktop, ...cloudExtras])
  assert.deepEqual(selectCommunitySources(pins), desktop)
})

test('Cloud Bot appends each source once, after any owned tools in a combined profile', () => {
  const combined = { ...pins, ...owned, 'ds-bot': { desktop: true } }
  assert.deepEqual(selectCommunitySources(combined, undefined, 'cloud-bot'), [
    ...desktop, ...Object.keys(owned), ...cloudExtras,
  ])
})

for (const name of cloudExtras) {
  test(`Cloud Bot requires its own pin for ${name} while Desktop builds can omit it`, () => {
    const partial = { ...pins }
    delete partial[name]
    assert.throws(() => selectCommunitySources(partial, undefined, 'cloud-bot'), {
      message: `community plugins: cloud-bot requires source ${name}`,
    })
    assert.deepEqual(selectCommunitySources(partial), desktop)
  })
}

for (const name of [...cloudExtras, 'dsh-feishu', 'dsh-codex-subscription']) {
  test(`retains ${name} for --only without adding it to Desktop builds`, () => {
    assert.equal(pins[name].desktop, false)
    assert.deepEqual(selectCommunitySources(pins, name), [name])
    assert.ok(!selectCommunitySources(pins).includes(name))
  })
}

test('an explicit active source also excludes all other sources', () => {
  assert.deepEqual(selectCommunitySources(pins, 'dsh-ffmpeg'), ['dsh-ffmpeg'])
})

test('rejects unknown --only values without falling back to the default build', () => {
  for (const name of ['', '../unlisted', 'constructor', '@nagi-ovo/dsh-visualize', 'muse-skill-evolution']) {
    assert.throws(() => selectCommunitySources(pins, name), /unknown source/u)
  }
})

test('rejects unknown targets and mixing --only with either target', () => {
  for (const target of ['', 'cloud', 'ds-bot']) {
    assert.throws(() => selectCommunitySources(pins, undefined, target), /unknown target/u)
  }
  for (const target of ['desktop', 'cloud-bot']) {
    assert.throws(() => selectCommunitySources(pins, 'ds-bot', target), /--only and --target cannot be combined/u)
  }
})
