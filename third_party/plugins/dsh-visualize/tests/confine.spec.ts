import { JSDOM } from 'jsdom'
import { describe, expect, it, vi } from 'vitest'
import { canConfine, confineDoc, DENIED_ELEMENTS, guardScript, GUARD_CSP, LIVE_FRAME_CSP, withoutDenied } from '../src/confine.ts'
import { buildFrameDoc, FRAME_CSP, RESOURCE_ORIGINS } from '../src/shell.ts'
import { STYLE_IDS } from '../src/style.ts'
import { innerDoc } from './run-frame.ts'

/**
 * What a card with live data is held to. `apps/web/tests/visualize-live-isolation.e2e.ts`
 * tries the ways out in browsers; here is what the documents say.
 */
const BASE = { title: 'T', themeVars: {}, colorScheme: 'dark', reportToken: 'r' } as const
const DATA = [{ source: 'board', label: 'Board', params: {}, reading: { at: 1, data: { n: 3 } } }]

describe('the document of a card with live data', () => {
  it('names no host, in any style', () => {
    for (const style of STYLE_IDS) {
      const doc = buildFrameDoc({ ...BASE, style, data: DATA, fragment: '<p>x</p>' })
      const allowed = innerDoc(doc).replaceAll('http://www.w3.org/', '')
      expect(allowed.match(/https?:\/\//gu) ?? [], style).toEqual([])
      expect(doc).not.toContain('<link')
    }
    for (const origin of RESOURCE_ORIGINS) expect(LIVE_FRAME_CSP).not.toContain(origin)
    expect(LIVE_FRAME_CSP).toContain("connect-src 'none'")
    expect(LIVE_FRAME_CSP).toContain("frame-src 'none'")
  })

  it('stands in one of the plugin\'s own that frames nothing else, and adds the guard\'s policy', () => {
    const doc = buildFrameDoc({ ...BASE, data: DATA, fragment: '<p>"x" & y</p>' })
    expect(doc).toContain(`content="${LIVE_FRAME_CSP}"`)
    expect(doc.indexOf('<script>')).toBeLessThan(doc.indexOf('<iframe'))
    const inner = innerDoc(doc)
    expect(inner).toContain(`content="${LIVE_FRAME_CSP}; ${GUARD_CSP}"`)
    expect(inner).toContain('<p>"x" & y</p>')
    // The guard is the first script the inner document runs.
    expect(inner.indexOf('<script>')).toBe(inner.indexOf(`<script>${guardScript()}`))
  })

  it('puts no text of the card into the chat composer, which a reader\'s click would fill with its figures', () => {
    const live = innerDoc(buildFrameDoc({ ...BASE, data: DATA, promptable: true, fragment: '<p>x</p>' }))
    expect(live).toContain('var PROMPT_TOKEN = null;')
    const plain = buildFrameDoc({ ...BASE, promptable: true, fragment: '<p>x</p>' })
    expect(plain).toContain('var PROMPT_TOKEN = "r";')
  })

  it('leaves a card without live data as it was', () => {
    for (const data of [undefined, []]) {
      const doc = buildFrameDoc({ ...BASE, data, fragment: '<link rel="stylesheet" href="https://esm.sh/a@1.0.0/b.css">' })
      expect(doc).toContain(`content="${FRAME_CSP}"`)
      expect(doc).toContain('<link rel="stylesheet" href="https://esm.sh/a@1.0.0/b.css">')
      expect(doc).not.toContain('trustedTypes')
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
    for (const kept of ['<p>link</p>', '<frame-chart></frame-chart>', '<links>', 'a</link>', '<svg><metadata/></svg>', '<h:links>', '<x:link-card>', '<h:p link>']) {
      expect(withoutDenied(kept)).toBe(kept)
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

  it('leaves a script that compares with such a variable the same', () => {
    const run = (script: string) => new Function('a', 'base', withoutDenied(script))(1, 2) as unknown
    expect(run('return a<base && !(a<base-1)')).toBe(true)
  })
})

describe('the guard', () => {
  function run(script = '') {
    const policies: Record<string, { createHTML(text: string, type?: string, sink?: string): string }> = {}
    const dom = new JSDOM(`<!doctype html><body><script>${guardScript()}</script><script>${script}</script>`, {
      runScripts: 'dangerously',
      beforeParse(window) {
        Object.assign(window, {
          trustedTypes: { createPolicy: (name: string, policy: typeof policies[string]) => { policies[name] = policy } },
          RTCPeerConnection: class {},
        })
      },
    })
    return {
      window: dom.window,
      document: dom.window.document,
      parse: (text: string, sink?: string) => policies['default']!.createHTML(text, 'TrustedHTML', sink),
    }
  }

  it('refuses to make a denied element, under any name', () => {
    const { document, window } = run()
    for (const name of DENIED_ELEMENTS) {
      expect(() => document.createElement(name.toUpperCase())).toThrow('live data')
      expect(() => document.createElementNS('http://www.w3.org/1999/xhtml', `x:${name}`)).toThrow('live data')
    }
    expect(document.createElement('div').tagName).toBe('DIV')
    expect(document.createElementNS('http://www.w3.org/2000/svg', 'svg').tagName).toBe('svg')
    expect(document.createElement('link-card').tagName).toBe('LINK-CARD')
    expect(() => document.write('x')).toThrow('live data')
    expect(() => { document.implementation.createHTMLDocument().createElement('link') }).toThrow('live data')
    for (const name of ['RTCPeerConnection', 'XMLHttpRequest', 'DOMParser', 'open']) expect((window as unknown as Record<string, unknown>)[name]).toBeUndefined()
  })

  it('parses no denied element, also after a script replaced what it uses', () => {
    const { parse } = run('String.prototype.slice = function () { return "<link>" }; Object.prototype.link = false; Array.prototype.forEach = null; String.prototype.charCodeAt = null')
    expect(parse('<b>x</b><LINK rel=preconnect><iFrame/><p>a<base</p>')).toBe('<b>x</b>< LINK rel=preconnect>< iFrame/><p>a< base</p>')
    expect(parse('<frame-chart><links>')).toBe('<frame-chart><links>')
  })

  it('makes no document of its own, whose root would be a denied element in any namespace', () => {
    const { document } = run()
    for (const name of DENIED_ELEMENTS) {
      expect(() => document.implementation.createDocument('http://www.w3.org/1999/xhtml', name, null), name).toThrow('live data')
      expect(() => document.implementation.createDocument('http://www.w3.org/1999/xhtml', `h:${name}`, null), name).toThrow('live data')
    }
    expect(() => document.implementation.createDocument(null, 'r', null)).toThrow('live data')
    expect(document.implementation.createHTMLDocument('t').body.tagName).toBe('BODY')
  })

  it('reads a prefixed tag as the element it is in an XML document', () => {
    const { parse } = run()
    expect(parse('<h:link xmlns:h="http://www.w3.org/1999/xhtml" rel=preconnect/>')).toBe('< h:link xmlns:h="http://www.w3.org/1999/xhtml" rel=preconnect/>')
    expect(parse('<a:b:IFRAME srcdoc=x><ünï:object\n>')).toBe('< a:b:IFRAME srcdoc=x>< ünï:object\n>')
    expect(parse('<h:links><x:link-card><h:p>')).toBe('<h:links><x:link-card><h:p>')
  })

  it('lets no markup into a frame\'s srcdoc, whatever it holds', () => {
    const { parse } = run('String.prototype.slice = function () { return "" }')
    expect(() => parse('<script>1</script>', 'HTMLIFrameElement srcdoc')).toThrow('live data')
    expect(parse('<b>x</b>', 'Element innerHTML')).toBe('<b>x</b>')
  })

  it('cannot be taken back', () => {
    const { document } = run('"use strict"; try { Document.prototype.createElement = null } catch (error) { void error } try { Object.defineProperty(Document.prototype, "createElement", { value: null }) } catch (error) { void error }')
    expect(() => document.createElement('link')).toThrow('live data')
  })

  it('stops the card where it cannot hold', () => {
    const stop = vi.fn()
    const dom = new JSDOM(`<!doctype html><body><script>${guardScript()}</script>`, {
      runScripts: 'dangerously',
      beforeParse(window) { Object.assign(window, { stop }); Object.defineProperty(window, 'RTCPeerConnection', { value: class {}, configurable: false }) },
    })
    dom.window.close()
    expect(stop).toHaveBeenCalledOnce()
  })
})

describe('the document between', () => {
  it('passes messages of its two sides on, and nobody else\'s', () => {
    const parentSaw: unknown[] = []
    const dom = new JSDOM(confineDoc('<p>x</p>', 'light'), { runScripts: 'dangerously', beforeParse(window) { window.postMessage = ((message: unknown) => { parentSaw.push(message) }) as typeof window.postMessage } })
    const { window } = dom
    const inner = window.frames[0] as unknown as Window
    const innerSaw: unknown[] = []
    inner.postMessage = ((message: unknown) => { innerSaw.push(message) }) as typeof inner.postMessage
    const say = (data: string, source: unknown) => { window.dispatchEvent(new window.MessageEvent('message', { data, source: source as Window })) }
    say('from the card', inner)
    say('from a stranger', null)
    // This window is its own parent here.
    say('from the page', window)
    expect(parentSaw).toEqual(['from the card'])
    expect(innerSaw).toEqual(['from the page'])
  })

  it('needs Trusted Types', () => {
    expect(canConfine({ trustedTypes: {} })).toBe(true)
    expect(canConfine({})).toBe(false)
    expect(canConfine()).toBe('trustedTypes' in globalThis)
  })
})
