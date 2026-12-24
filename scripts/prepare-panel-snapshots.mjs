/** Build the subscription and Skill/MCP packages once each for plain-Node Session replay. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { x } from 'tar'
import { resolvePnpmEntrypoint } from './pnpm-entrypoint.mjs'

const repository = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const pnpm = resolvePnpmEntrypoint(join(repository, 'node_modules/pnpm/package.json'))
const pins = JSON.parse(readFileSync(join(repository, 'third_party/plugins/sources.json'), 'utf8'))
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/KEY|SECRET|TOKEN|PASSWORD/iu.test(key)))

function outputDirectory(parent, name) {
  const path = join(parent, name)
  mkdirSync(path, { recursive: true })
  if (lstatSync(path).isSymbolicLink() || realpathSync(path) !== path) {
    throw new Error(`Snapshot output must stay in its own directory: ${name}`)
  }
  return path
}

const artifacts = outputDirectory(repository, '.artifacts')
for (const [name, artifact, entries] of [
  ['dsh-plugin-subscriptions', 'subscriptions-snapshot-artifact', ['muse-image-tool.js', 'muse-accounts.js']],
  ['dsh-skill-mcp-panel', 'skill-panel-snapshot-artifact', ['index.js', 'mcp/gateway.js', 'oauth.js', 'skill-import.js']],
]) {
  const directory = outputDirectory(artifacts, artifact)
  const result = spawnSync(process.execPath, [pnpm, '--dir', 'third_party/plugins/toolchain', 'run', 'build',
    '--only', name, '--out', directory], { cwd: repository, env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${name} snapshot: build failed (${String(result.status ?? result.signal)})`)

  const pin = pins[name]
  const target = join(directory, 'package')
  const existing = lstatSync(target, { throwIfNoEntry: false })
  if (existing !== undefined) {
    if (!existing.isDirectory() || realpathSync(target) !== target) {
      throw new Error(`${name} snapshot: unexpected extraction target`)
    }
    rmSync(target, { recursive: true })
  }
  await x({ file: join(directory, `${name}-${pin.version}.tgz`), cwd: directory })
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'))
  const receipt = JSON.parse(readFileSync(join(target, 'SOURCE.json'), 'utf8'))
  assert.equal(manifest.name, name)
  assert.equal(manifest.version, pin.version)
  assert.deepEqual(receipt.upstream, pin)
  for (const file of entries) {
    assert.ok(lstatSync(join(target, 'lib', file)).isFile(), `${name} snapshot: missing built ${file}`)
  }
}
