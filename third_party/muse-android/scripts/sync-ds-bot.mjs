#!/usr/bin/env node
// Keeps third_party/muse-android/ds-bot equal to what the phone app imports from DS Bot.
//
// The app (mobile/) imports DS Bot's client files from ../ds-bot/src, as upstream lays
// the folders out. Muse's DS Bot lives at third_party/plugins/ds-bot, so this folder holds
// copies: every file the app reaches (directly or through other DS Bot files) is copied from
// Muse's plugin, so the app shows Muse's spider, colors and wording. A file Muse's plugin
// does not carry (upstream's avatar engine, src/client/avatar) stays as staged from
// upstream and must already be here.
//
//   node scripts/sync-ds-bot.mjs           copy Muse's files in, drop files nothing imports
//   node scripts/sync-ds-bot.mjs --check   exit 1 if a copy differs, is missing or is extra
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const app = join(root, 'mobile')
const copies = join(root, 'ds-bot')
const plugin = join(root, '..', 'plugins', 'ds-bot')
const check = process.argv.includes('--check')

const IMPORT = /(?:import|export)\s[^'";]*?from\s+['"](\.{1,2}\/[^'"]+)['"]|import\s+['"](\.{1,2}\/[^'"]+)['"]/gs
const FROM_APP = /from\s+'(?:\.\.\/)+ds-bot\/(src\/[^']+)'/g

function walk(dir, keep) {
  const out = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'android' || name === 'ios') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...walk(path, keep))
    else if (keep(name)) out.push(path)
  }
  return out
}

// What the app imports from DS Bot (tests included: they run against the same files).
const seeds = new Set()
for (const file of walk(app, name => /\.(ts|tsx|js)$/.test(name))) {
  for (const match of readFileSync(file, 'utf8').matchAll(FROM_APP)) seeds.add(match[1])
}

// Follow DS Bot's own relative imports; a file is read from Muse's plugin when it has it.
const sourceOf = rel => existsSync(join(plugin, rel)) ? join(plugin, rel) : join(copies, rel)
const needed = new Map()
const todo = [...seeds]
while (todo.length > 0) {
  const rel = todo.pop()
  if (needed.has(rel)) continue
  const source = sourceOf(rel)
  if (!existsSync(source)) {
    console.error(`sync-ds-bot: ${rel} is imported but neither Muse's DS Bot nor the staged copies have it`)
    process.exit(1)
  }
  needed.set(rel, source)
  for (const match of readFileSync(source, 'utf8').matchAll(IMPORT)) {
    const target = normalize(join(dirname(rel), match[1] ?? match[2])).split(sep).join('/')
    // Files anywhere in DS Bot's folder (src/host/phone.js reaches the bundled link.js); never outside it.
    if (!target.startsWith('..') && !target.startsWith('node_modules/')) todo.push(target)
  }
}

let drift = 0
for (const [rel, source] of [...needed].sort()) {
  if (!source.startsWith(plugin)) continue
  const copy = join(copies, rel)
  const same = existsSync(copy) && readFileSync(copy).equals(readFileSync(source))
  if (same) continue
  drift += 1
  if (check) console.error(`sync-ds-bot: ${rel} differs from third_party/plugins/ds-bot`)
  else { mkdirSync(dirname(copy), { recursive: true }); copyFileSync(source, copy) }
}
for (const file of walk(copies, () => true)) {
  const rel = relative(copies, file).split(sep).join('/')
  if (needed.has(rel)) continue
  drift += 1
  if (check) console.error(`sync-ds-bot: ${rel} is not imported by the app`)
  else rmSync(file)
}
if (check && drift > 0) process.exit(1)
console.log(`sync-ds-bot: ${needed.size} files, ${check ? 'in step' : `${drift} updated`}`)
