/** The plugin client check accepts the committed bundles and rejects a stale one. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const check = join(import.meta.dirname, 'plugin-client-check.mjs')
const run = (...args) => spawnSync(process.execPath, [check, ...args], { encoding: 'utf8', timeout: 110_000 })

test('accepts the committed ds-bot and deep-view bundles', { timeout: 120_000 }, () => {
  const result = run()
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
})

for (const [plugin, file, message] of [
  ['ds-bot', 'client.js', /client\.js or office\.js is stale/],
  ['ds-bot', 'office.js', /client\.js or office\.js is stale/],
  ['deep-view', 'client.js', /client\.js is stale/],
]) {
  test(`rejects a ${plugin} ${file} that differs from its sources`, { timeout: 120_000 }, () => {
    const copy = mkdtempSync(join(tmpdir(), `${plugin}-client-stale-`))
    try {
      cpSync(join(import.meta.dirname, plugin), copy, { recursive: true, filter: path => !/[\\/]node_modules(?:[\\/]|$)/u.test(path) })
      appendFileSync(join(copy, file), '// edited by hand\n')
      const result = run('--plugin', plugin, '--source', copy, '--skip-install')
      assert.equal(result.status, 1)
      assert.match(result.stderr, message)
    } finally {
      rmSync(copy, { recursive: true, force: true })
    }
  })
}
