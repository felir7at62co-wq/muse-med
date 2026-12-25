// Builds the edit card into dist/edit-card.js and dist/edit-card.css. Run with Node 24:
//   node build.mjs [--node-modules <folder with react and react-dom>] [--esbuild <path to the esbuild package>] [--out <folder>]
// Standalone editors use --out or the ignored ./dist directory. Desktop excludes the card bundles.
// The imports of the modules in third_party/openchatcut-card/stubs are pointed at their stand-ins, and Vite-style `?raw`
// imports are read as text.
import { createRequire } from 'node:module'
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const arg = name => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const upstream = resolve(here, '../../../third_party/openchatcut-card')
const nodeModules = arg('--node-modules') ?? resolve(here, '../../../node_modules')
const outDir = resolve(arg('--out') ?? join(here, 'dist'))
const esbuildPath = arg('--esbuild') ?? join(nodeModules, 'esbuild')
const { build } = createRequire(join(esbuildPath, 'package.json'))('./lib/main.js')

const walk = dir => readdirSync(dir).flatMap(name => { const p = join(dir, name); return statSync(p).isDirectory() ? walk(p) : [p] })
const stubs = new Map(walk(join(upstream, 'stubs')).map(file => [relative(join(upstream, 'stubs'), file).replace(/\.tsx?$/, ''), file]))
const exts = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']

const plugin = {
  name: 'openchatcut-card',
  setup(b) {
    b.onResolve({ filter: /^\./ }, (args) => {
      const raw = args.path.endsWith('?raw')
      const spec = raw ? args.path.slice(0, -4) : args.path
      const base = resolve(args.resolveDir, spec)
      if (raw) return { path: base, namespace: 'raw' }
      // A module that was not copied is answered by its stand-in, whatever its file extension was.
      const key = relative(join(upstream, 'src'), base).replace(/\.(tsx?|js)$/, '')
      if (!key.startsWith('..') && stubs.has(key)) return { path: stubs.get(key) }
      for (const ext of exts) {
        const file = base + ext
        if (existsSync(file) && statSync(file).isFile()) return { path: file }
      }
      return undefined
    })
    b.onLoad({ filter: /.*/, namespace: 'raw' }, args => ({ contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))}`, loader: 'js' }))
  },
}

await build({
  entryPoints: [join(here, 'main.tsx')], bundle: true, format: 'iife', globalName: 'EditCard', platform: 'browser', target: 'es2022', jsx: 'automatic',
  outfile: join(outDir, 'edit-card.js'), nodePaths: [nodeModules], plugins: [plugin], external: ['/fonts/*'],
  loader: { '.woff2': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"' },
  legalComments: 'none', logLevel: 'error',
})
for (const name of ['LICENSE', 'NOTICE']) copyFileSync(join(here, name), join(outDir, name))
console.log(`built ${join(outDir, 'edit-card.js')} and ${join(outDir, 'edit-card.css')}`)
