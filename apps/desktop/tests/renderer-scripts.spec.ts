/**
 * Shell documents load several classic scripts that share one global scope, where a second top-level `let`, `const`
 * or `class` of the same name is a SyntaxError that stops that whole script. These tests read every shell document's
 * scripts for such clashes and run the boot document's scripts in one page.
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInContext } from 'node:vm'
import { JSDOM } from 'jsdom'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import type { BootSceneApi, BootSceneView } from '../src/boot-scene.ts'

const renderer = new URL('../renderer/', import.meta.url)

/** One top-level name a classic script declares; `lexical` names (`let`, `const`, `class`) may not be declared twice. */
interface Declared { readonly name: string; readonly lexical: boolean }

function bound(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap(element => ts.isOmittedExpression(element) ? [] : bound(element.name))
}

function declared(file: string, source: string): Declared[] {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS).statements.flatMap((statement): Declared[] => {
    if (ts.isVariableStatement(statement)) {
      const lexical = (statement.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
      return statement.declarationList.declarations.flatMap(declaration => bound(declaration.name).map(name => ({ name, lexical })))
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) return [{ name: statement.name.text, lexical: false }]
    if (ts.isClassDeclaration(statement) && statement.name) return [{ name: statement.name.text, lexical: true }]
    return []
  })
}

/**
 * Names that more than one classic script of a document declares where one of them is lexical.
 * @param scripts - Each script's name and source, in document order.
 * @returns `name: first script, later script` for every clash.
 */
function clashes(scripts: ReadonlyArray<readonly [string, string]>): string[] {
  const seen = new Map<string, Declared & { readonly file: string }>()
  const found: string[] = []
  for (const [file, source] of scripts) {
    for (const entry of declared(file, source)) {
      const earlier = seen.get(entry.name)
      if (earlier === undefined) seen.set(entry.name, { ...entry, file })
      else if (earlier.file !== file && (earlier.lexical || entry.lexical)) found.push(`${entry.name}: ${earlier.file}, ${file}`)
    }
  }
  return found
}

/**
 * A document's classic scripts in document order: inline ones, and those under `renderer/`. Module scripts have their own
 * scope, and bundles under `lib/` are build output that is not on a clean tree.
 */
function classicScripts(document: string): Array<[string, string]> {
  const page = new JSDOM(readFileSync(new URL(document, renderer), 'utf8')).window.document
  return [...page.querySelectorAll('script')].flatMap((script, index): Array<[string, string]> => {
    if (script.type === 'module') return []
    const src = script.getAttribute('src')
    if (src === null) return [[`${document} inline #${index}`, script.text]]
    return src.includes('/') ? [] : [[src, readFileSync(new URL(src, renderer), 'utf8')]]
  })
}

it('finds a top-level name declared lexically by two scripts, and allows repeated var and function names', () => {
  expect(clashes([['a.js', 'const palette = 1\nvar shared = 1\nfunction twice() {}'],
    ['b.js', 'let [palette] = [2]\nvar shared = 2\nfunction twice() {}\nclass Fresh {}']])).toEqual(['palette: a.js, b.js'])
  expect(clashes([['a.js', 'function name() {}'], ['b.js', 'class name {}']])).toEqual(['name: a.js, b.js'])
  expect(clashes([['a.js', 'const { inner } = {}; { const block = 1 }'], ['b.js', 'const block = 2']])).toEqual([])
})

it.each(readdirSync(renderer).filter(file => file.endsWith('.html')))('%s declares each top-level name in one script', (document) => {
  expect(clashes(classicScripts(document))).toEqual([])
})

it('ships the greeting particle mark used by the welcome screen and installer', () => {
  const generator = fileURLToPath(new URL('../scripts/render-muse-mark.mjs', import.meta.url))
  execFileSync(process.execPath, [generator, '--check'], { env: {}, timeout: 10_000 })
  const svg = readFileSync(new URL('assets/muse-mark.svg', renderer), 'utf8')
  const dom = new JSDOM(svg, { contentType: 'image/svg+xml' })
  try {
    const mark = dom.window.document.documentElement
    expect(mark.getAttribute('viewBox')).toBe('0 0 192 192')
    expect(mark.children.length).toBeGreaterThan(0)
    expect(mark.querySelectorAll(':not(rect)')).toHaveLength(0)
    expect(mark.querySelector('[style], [href]')).toBeNull()
  } finally { dom.window.close() }
})

it.each(['avatar', 'fade', 'reduced', 'disposed'] as const)('renders Muse Bot milestones and handles the %s handoff', async (mode) => {
  const dom = new JSDOM(readFileSync(new URL('boot.html', renderer), 'utf8'), { runScripts: 'outside-only', pretendToBeVisual: true })
  try {
    dom.window.matchMedia = vi.fn((media: string) => Object.assign(new dom.window.EventTarget(),
      { matches: mode === 'reduced' && media.includes('reduced-motion'), media, onchange: null, addListener: vi.fn(), removeListener: vi.fn() }))
    const stages = ['改编', '分镜', '资产', '出片', '配音', '剪辑', '交付']
    const steps = stages.length
    const view: BootSceneView = { revision: 1, locale: 'zh', label: '启动中', stages,
      captions: Array.from({ length: steps }, (_, i) => `说明${i}`), readyCaption: '好了', slowCaption: '稍等', done: Array<boolean>(steps).fill(false) }
    const unsubscribe = vi.fn()
    const api = { status: vi.fn(async () => view), finished: vi.fn(async () => {}),
      subscribe: vi.fn((_listener: (next: BootSceneView) => void) => unsubscribe) } satisfies BootSceneApi
    Object.assign(dom.window, { dshBootScene: api })
    for (const [file, source] of classicScripts('boot.html')) {
      expect(() => { runInContext(source, dom.getInternalVMContext(), { filename: file }) }, file).not.toThrow()
    }
    const page = dom.window.document
    expect(api.subscribe).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(page.getElementById('scene')?.hidden).toBe(false) })
    expect(page.querySelector('script[src="boot-cast.js"]')).not.toBeNull()
    expect(page.querySelectorAll('#stage .bot')).toHaveLength(steps)
    expect(page.querySelector('#stage .muse .bt-leg')).not.toBeNull()
    expect([...page.querySelectorAll('#stage .label')].map(label => label.textContent)).toEqual(stages)
    expect(page.querySelectorAll('#dots i')).toHaveLength(steps)
    expect(page.getElementById('caption')?.textContent).toBe('说明0')
    const publish = api.subscribe.mock.calls[0]![0]
    publish({ ...view, revision: 2, done: [true, false, true, false, false, false, false] })
    publish(view)
    await vi.waitFor(() => { expect(page.querySelector('#caption')?.textContent).toBe('说明1') })
    expect(page.querySelectorAll('#dots .done')).toHaveLength(2)
    expect(page.querySelector('#dots i:nth-child(2)')?.className).toBe('now')
    expect(page.querySelector('.bot.now')?.getAttribute('data-i')).toBe('1')
    expect(api.finished).not.toHaveBeenCalled()
    const stage = page.getElementById('stage')!
    const { DOMRect } = page.defaultView!
    stage.getBoundingClientRect = () => new DOMRect(40, 30, 600, 300)
    Object.assign(dom.window, { DOMMatrixReadOnly: class { readonly m41 = 300 } })
    const landing = mode === 'fade' ? null : { x: 65, y: 117, size: 60 }
    publish({ ...view, revision: 3, done: view.done.map(() => true), landing })
    publish({ ...view, revision: 4 })
    expect(page.body.classList.contains('leaving')).toBe(true)
    const quick = mode === 'fade' || mode === 'reduced'
    expect(page.body.classList.contains('quick')).toBe(quick)
    const flyer = page.getElementById('flyer')!
    if (quick) expect(flyer.childElementCount).toBe(0)
    else {
      expect(flyer.style.left).toBe('35px')
      expect(flyer.style.top).toBe('87px')
      expect(flyer.querySelector('.bt-leg')).not.toBeNull()
      expect(page.querySelectorAll('#boot-muse')).toHaveLength(1)
    }
    if (mode !== 'disposed') {
      await vi.waitFor(() => { expect(api.finished).toHaveBeenCalledOnce() }, { timeout: 2500 })
      expect(page.querySelector('#caption')?.textContent).toBe('好了')
      if (!quick) expect(flyer.classList.contains('flying')).toBe(true)
    }
    dom.window.dispatchEvent(new dom.window.Event('pagehide'))
    expect(unsubscribe).toHaveBeenCalledOnce()
    if (mode === 'disposed') {
      await new Promise(resolve => setTimeout(resolve, 900))
      expect(api.finished).not.toHaveBeenCalled()
    }
  } finally { dom.window.close() }
})
