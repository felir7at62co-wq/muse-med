/** The community source review check accepts the committed sources and names each source that changed without review. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const check = join(import.meta.dirname, 'source-review-check.mjs')
const pins = JSON.parse(readFileSync(join(import.meta.dirname, 'sources.json'), 'utf8'))
const run = (...args) => spawnSync(process.execPath, [check, ...args], { encoding: 'utf8', timeout: 110_000 })
const sha256 = text => createHash('sha256').update(text).digest('hex')

/** A source root holding a copy of the retained Hongguo source and a source without an overlay, with their pins. */
function sourceRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'community-source-review-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync(join(import.meta.dirname, 'muse-hongguo-search'), join(root, 'muse-hongguo-search'), { recursive: true, filter: path => !/[\\/]node_modules(?:[\\/]|$)/u.test(path) })
  mkdirSync(join(root, 'example', 'src'), { recursive: true })
  writeFileSync(join(root, 'example', 'package.json'), JSON.stringify({ name: 'example', version: '1.0.0', license: 'MIT' }))
  writeFileSync(join(root, 'example', 'LICENSE'), 'MIT License\n')
  writeFileSync(join(root, 'example', 'src', 'index.js'), 'export const value = 1\n')
  const example = { repository: 'https://github.com/example/example', version: '1.0.0', license: 'MIT', localModifications: { files: { 'src/index.js': { sha256: sha256('export const value = 1\n') } } } }
  writeFileSync(join(root, 'sources.json'), JSON.stringify({ 'muse-hongguo-search': pins['muse-hongguo-search'], example }))
  return root
}

test('accepts every committed source', { timeout: 120_000 }, () => {
  const result = run()
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
  assert.match(result.stdout, new RegExp(`${Object.keys(pins).length} sources match their reviews`, 'u'))
})

test('accepts sources that match their reviews', { timeout: 120_000 }, t => {
  const result = run('--root', sourceRoot(t))
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
})

test('names every source that changed without a review update', { timeout: 120_000 }, t => {
  const root = sourceRoot(t)
  appendFileSync(join(root, 'muse-hongguo-search', 'README.md'), '\nEdited without review.\n')
  appendFileSync(join(root, 'example', 'src', 'index.js'), 'export const other = 2\n')
  const result = run('--root', root)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /2 source\(s\) changed without a review update/u)
  assert.match(result.stderr, /muse-hongguo-search: community plugins: Hongguo README\.md requires source review/u)
  assert.match(result.stderr, /example: community plugins: local source hash mismatch: src\/index\.js/u)
})

for (const [label, change, message] of [
  ['a version that disagrees with its pin', root => writeFileSync(join(root, 'example', 'package.json'), JSON.stringify({ name: 'example', version: '1.0.1', license: 'MIT' })), /example disagrees with sources\.json/u],
  ['an empty license', root => writeFileSync(join(root, 'example', 'LICENSE'), '\n'), /example has no license/u],
]) {
  test(`rejects ${label}`, { timeout: 120_000 }, t => {
    const root = sourceRoot(t)
    change(root)
    const result = run('--root', root)
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  })
}
