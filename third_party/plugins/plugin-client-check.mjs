/**
 * Check that the committed generated files of ds-bot (client.js, office.js and
 * src/shared/release-notes-generated.js) and deep-view (client.js) are what each
 * plugin's `scripts/build-client.mjs` makes from its sources.
 *
 * Each check runs in a fresh copy of the plugin whose `node_modules` links to the
 * toolchain's frozen install, the dependency set the package build also uses, so
 * it needs no install inside the plugin and cannot pass by reading files a write
 * in the same directory has just made.
 *
 *   node third_party/plugins/plugin-client-check.mjs [--plugin <name> [--source <copy>]] [--skip-install]
 *
 * Exits 1 when a generated file is stale.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { resolvePnpmEntrypoint } from '../../scripts/pnpm-entrypoint.mjs'

const sourceRoot = import.meta.dirname
const repository = resolve(sourceRoot, '../..')
const toolchain = join(sourceRoot, 'toolchain')
// What each build-client.mjs reads (src/, package.json and the builder in scripts/) and the outputs it compares.
const PLUGINS = {
  'ds-bot': ['src', 'scripts', 'package.json', 'client.js', 'office.js'],
  'deep-view': ['src', 'scripts', 'package.json', 'client.js'],
}

const { values } = parseArgs({ options: { plugin: { type: 'string' }, source: { type: 'string' }, 'skip-install': { type: 'boolean' } } })
if (values.plugin !== undefined && !Object.hasOwn(PLUGINS, values.plugin)) throw new Error(`plugin client check: unknown plugin ${values.plugin}`)
if (values.source !== undefined && values.plugin === undefined) throw new Error('plugin client check: --source needs --plugin')
const selected = values.plugin === undefined ? Object.keys(PLUGINS) : [values.plugin]

function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

if (!values['skip-install']) {
  const pnpm = resolvePnpmEntrypoint(join(repository, 'node_modules/pnpm/package.json'))
  if (run([pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--reporter=silent'], toolchain) !== 0) {
    throw new Error('plugin client check: the toolchain install failed')
  }
}

let failed = false
for (const name of selected) {
  const plugin = resolve(values.source ?? join(sourceRoot, name))
  const staging = mkdtempSync(join(tmpdir(), `${name}-client-check-`))
  try {
    const directory = join(staging, name)
    mkdirSync(directory)
    for (const entry of PLUGINS[name]) {
      if (!existsSync(join(plugin, entry))) throw new Error(`plugin client check: ${entry} is missing from ${plugin}`)
      cpSync(join(plugin, entry), join(directory, entry), { recursive: true })
    }
    symlinkSync(join(toolchain, 'node_modules'), join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
    if (run(['scripts/build-client.mjs', '--check'], directory) !== 0) failed = true
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}
if (failed) process.exitCode = 1
