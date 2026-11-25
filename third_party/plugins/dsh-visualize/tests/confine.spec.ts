import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { DENIED_ELEMENTS, liveCsp, newNonce, withoutDenied } from '../src/confine.ts'
import { buildFrameDoc, FRAME_CSP, RESOURCE_ORIGINS } from '../src/shell.ts'
import { STYLE_IDS } from '../src/style.ts'

/**
 * What a card with live data is held to. `apps/web/tests/visualize-live-isolation.e2e.ts`
 * tries the ways out in browsers; here is what the documents say.
 */
const BASE = { title: 'T', themeVars: {}, colorScheme: 'dark', reportToken: 'r', nonce: 'NONCE' } as const
const DATA = [{ source: 'board', label: 'Board', params: {}, reading: { at: 1, data: { n: 3 } } }]
const CARD = '<p data-viz-text="board.n">x</p>'

/** The document's scripts, as the parser sees them. */
function scriptsOf(doc: string): { nonce: string | null; inBody: boolean }[] {
  const { document } = new JSDOM(doc).window
  return [...document.querySelectorAll('script')].map(script => ({ nonce: script.getAttribute('nonce'), inBody: document.body.contains(script) }))
}

describe('the document of a card with live data', () => {
  it('names no host, in any style', () => {
    for (const style of STYLE_IDS) {
      const doc = buildFrameDoc({ ...BASE, style, data: DATA, fragment: CARD })
      expect(doc.replaceAll('http://www.w3.org/', '').match(/https?:\/\//gu) ?? [], style).toEqual([])
      expect(doc).not.toContain('<link')
    }
    for (const origin of RESOURCE_ORIGINS) expect(liveCsp('N')).not.toContain(origin)
    expect(liveCsp('N')).toContain("connect-src 'none'")
    expect(liveCsp('N')).toContain("frame-src 'none'")
    expect(liveCsp('N')).toContain("script-src 'nonce-N'")
    expect(liveCsp('N')).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline|script-src[^;]*(?:blob|data):/u)
  })

  it('runs only scripts with its nonce, all of them before the markup of the card', () => {
    const doc = buildFrameDoc({ ...BASE, data: DATA, fragment: `${CARD}<script>run()</script><img src=x onerror="run()">` })
    expect(doc).toContain(`content="${liveCsp('NONCE')}"`)
    const scripts = scriptsOf(doc)
    expect(scripts.length).toBeGreaterThan(1)
    // The card's own script is not one: its tag is text.
    for (const script of scripts) expect(script).toEqual({ nonce: 'NONCE', inBody: false })
    expect(doc).toContain('< script>run()')
    // Nothing of the plugin's stands after the card's markup, where an unclosed tag could take its nonce.
    expect(doc.slice(doc.indexOf(CARD)).includes('nonce=')).toBe(false)
  })

  it('gives each document a nonce of its own', () => {
    const a = buildFrameDoc({ ...BASE, nonce: undefined, data: DATA, fragment: CARD })
    const b = buildFrameDoc({ ...BASE, nonce: undefined, data: DATA, fragment: CARD })
    expect(/nonce="([A-Za-z0-9+/]{24})"/u.exec(a)?.[1]).toBeDefined()
    expect(/nonce="([^"]+)"/u.exec(a)?.[1]).not.toBe(/nonce="([^"]+)"/u.exec(b)?.[1])
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]{24}$/u)
  })

  it('puts no text of the card into the chat composer, which a reader\'s click would fill with its figures', () => {
    const live = buildFrameDoc({ ...BASE, data: DATA, promptable: true, fragment: CARD })
    expect(live).toContain('var PROMPT_TOKEN = null;')
    const plain = buildFrameDoc({ ...BASE, promptable: true, fragment: CARD })
    expect(plain).toContain('var PROMPT_TOKEN = "r";')
  })

  it('gets and keeps no saved state, which a later version of the card without live data would run scripts on', () => {
    const live = buildFrameDoc({ ...BASE, data: DATA, savedState: { 'keep:pick': 'k7secret' }, savesState: true, fragment: CARD })
    expect(live).not.toContain('k7secret')
    expect(live).toContain('var STATE_TOKEN = null;')
    expect(live).toContain('var saved = {};')
    const plain = buildFrameDoc({ ...BASE, savedState: { 'keep:pick': 'k7secret' }, savesState: true, fragment: CARD })
    expect(plain).toContain('k7secret')
    expect(plain).toContain('var STATE_TOKEN = "r";')
  })

  it('leaves a card without live data as it was', () => {
    for (const data of [undefined, []]) {
      const doc = buildFrameDoc({ ...BASE, data, fragment: '<link rel="stylesheet" href="https://esm.sh/a@1.0.0/b.css"><script>run()</script>' })
      expect(doc).toContain(`content="${FRAME_CSP}"`)
      expect(doc).toContain('<link rel="stylesheet" href="https://esm.sh/a@1.0.0/b.css"><script>run()</script>')
      expect(doc).not.toContain('nonce=')
    }
  })
})

describe('markup without the denied elements', () => {
  it('breaks their start tags, however they are written, and no other', () => {
    for (const name of DENIED_ELEMENTS) {
      for (const tag of [`<${name}>`, `<${name.toUpperCase()} a=b>`, `<${name}/>`, `<${name}\n>`]) {
        expect(new JSDOM(`<!doctype html><body><div>${withoutDenied(tag)}</div>`).window.document.querySelectorAll(`div ${name}`), tag).toHaveLength(0)
      }
    }
    for (const kept of ['<p>link</p>', '<frame-chart></frame-chart>', '<links>', 'a</link>', '<svg><metadata/></svg>', '<h:links>', '<x:link-card>', '<h:p link>', '<scripts>', '<script-x>']) {
      expect(withoutDenied(kept)).toBe(kept)
    }
  })

  it('takes out a script wherever it stands, the svg one included', () => {
    for (const markup of ['<script>1</script>', '<svg><script>1</script></svg>', '<SCRIPT\n src=x>', '<svg:script xmlns:svg="http://www.w3.org/2000/svg">1</svg:script>']) {
      expect(withoutDenied(markup), markup).toMatch(/^(?:<svg>)?< /u)
      expect(new JSDOM(`<!doctype html><body>${withoutDenied(markup)}`).window.document.querySelectorAll('script')).toHaveLength(0)
    }
  })

  it('breaks them under a prefix too, where an XML document reads the name after the colon', () => {
    for (const name of DENIED_ELEMENTS) {
      for (const tag of [`<h:${name} xmlns:h="http://www.w3.org/1999/xhtml"/>`, `<a:b:${name.toUpperCase()}>`, `<ünï:${name}\n>`, `<:${name}>`]) {
        expect(withoutDenied(tag), tag).toMatch(/^< /u)
      }
    }
  })

  it('reads a long run of tags in one pass', () => {
    const many = '<'.repeat(200_000) + 'p:link'
    const start = performance.now()
    withoutDenied(many)
    expect(performance.now() - start).toBeLessThan(1_000)
  })

  it('leaves a script that compares with a variable of such a name the same', () => {
    const run = (script: string) => new Function('a', 'base', withoutDenied(script))(1, 2) as unknown
    expect(run('return a<base && !(a<base-1)')).toBe(true)
  })
})
