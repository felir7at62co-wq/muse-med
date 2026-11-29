/**
 * Check that ds-bot's committed generated files (client.js, office.js and
 * src/shared/release-notes-generated.js) are what `scripts/build-client.mjs`
 * makes from its sources.
 *
 * The check runs in a fresh copy of the plugin whose `node_modules` links to the
 * toolchain's frozen install, the dependency set the package build also uses, so
 * it needs no install inside `ds-bot` and cannot pass by reading files a write
 * in the same directory has just made.
 *
 *   node third_party/plugins/ds-bot-client-check.mjs [--source <ds-bot copy>] [--skip-install]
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
// build-client.mjs reads src/ and package.json and compares against the committed outputs; scripts/ is the builder.
const COPIED = ['src', 'scripts', 'package.json', 'client.js', 'office.js']

const { values } = parseArgs({ options: { source: { type: 'string' }, 'skip-install': { type: 'boolean' } } })
const plugin = resolve(values.source ?? join(sourceRoot, 'ds-bot'))

function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}

if (!values['skip-install']) {
  const pnpm = resolvePnpmEntrypoint(join(repository, 'node_modules/pnpm/package.json'))
  if (run([pnpm, 'install', '--frozen-lockfile', '--ignore-scripts', '--reporter=silent'], toolchain) !== 0) {
    throw new Error('ds-bot client check: the toolchain install failed')
  }
}

const staging = mkdtempSync(join(tmpdir(), 'ds-bot-client-check-'))
try {
  const directory = join(staging, 'ds-bot')
  mkdirSync(directory)
  for (const entry of COPIED) {
    if (!existsSync(join(plugin, entry))) throw new Error(`ds-bot client check: ${entry} is missing from ${plugin}`)
    cpSync(join(plugin, entry), join(directory, entry), { recursive: true })
  }
  symlinkSync(join(toolchain, 'node_modules'), join(directory, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  process.exitCode = run(['scripts/build-client.mjs', '--check'], directory)
} finally {
  rmSync(staging, { recursive: true, force: true })
}
