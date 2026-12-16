// Builds the shot card into dist/shot-card.js and dist/shot-card.css. Run with Node 24:
//   node build.mjs [--esbuild <path to the esbuild package>] [--out <folder>]
// The product ships the result from apps/desktop-host/muse-cut-card (`--out ../../../apps/desktop-host/muse-cut-card`); the default
// folder is ./dist, which git ignores. The card is Muse's own code: no third-party module goes into it.
import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const outDir = resolve(arg('--out') ?? join(here, 'dist'))
const esbuildPath = arg('--esbuild') ?? resolve(here, '../../../node_modules/esbuild')
const { build } = createRequire(join(esbuildPath, 'package.json'))('./lib/main.js')

mkdirSync(outDir, { recursive: true })
await build({
  entryPoints: [join(here, 'main.ts')], bundle: true, format: 'iife', globalName: 'EditCard', platform: 'browser', target: 'es2022',
  outfile: join(outDir, 'shot-card.js'), charset: 'utf8', legalComments: 'none', logLevel: 'error',
})
copyFileSync(join(here, 'card.css'), join(outDir, 'shot-card.css'))
console.log(`built ${join(outDir, 'shot-card.js')} and ${join(outDir, 'shot-card.css')}`)
