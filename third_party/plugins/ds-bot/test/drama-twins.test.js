// Feedback 4a7fc9b9: other folders of the same drama, by Hongguo id or by name when they hold drama work.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { dramaTwinsOf } from '../src/host/drama-twins.js'

test('other folders of a drama are found by Hongguo id, or by name when they hold drama work', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ds-bot-twins-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const id = '7451234567890123456'
  const make = (...parts) => { const dir = join(root, ...parts); mkdirSync(dir, { recursive: true }); return dir }
  const standard = make('转写生产', `剧A-${id}`)
  make('转写生产', `剧A-${id}`, '原片')
  const copy = make('workspace', `剧A_${id}`)
  make('workspace', '.hidden', `剧A-${id}`)
  const named = make('转写生产', '无编号剧')
  writeFileSync(join(named, '原片-已移到TOS.json'), '{}')
  const plain = make('别处', '无编号剧')
  const unrelated = make('别处', 'scripts')
  make('转写生产', 'scripts')
  const roots = [{ path: root, depth: 3 }]
  assert.deepEqual(await dramaTwinsOf(copy, { roots }), [standard])
  assert.deepEqual(await dramaTwinsOf(standard, { roots }), [copy])
  // Without an id the name counts only where the other folder holds drama work.
  assert.deepEqual(await dramaTwinsOf(plain, { roots }), [named])
  assert.deepEqual(await dramaTwinsOf(named, { roots }), [])
  assert.deepEqual(await dramaTwinsOf(unrelated, { roots }), [])
  // A subfolder of the folder is not another copy of it, and a root too shallow finds nothing.
  assert.deepEqual(await dramaTwinsOf(join(standard, '原片'), { roots }), [])
  assert.deepEqual(await dramaTwinsOf(copy, { roots: [{ path: root, depth: 1 }] }), [])
  assert.deepEqual(await dramaTwinsOf(copy, { roots: [{ path: join(root, 'missing'), depth: 3 }] }), [])
})
