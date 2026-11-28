/**
 * A card that declared live sources reaches no host and runs no script of the
 * model's: every way out that a card's script or markup could take is tried,
 * each with a host name of its own, and the browser's network log says which
 * names it came to know. The same attempts in an ordinary page are the control
 * that the log sees them. Nothing leaves this computer: the names resolve to a
 * local server. The figures are put in by the plugin's own script, which is
 * the only one the document's policy runs.
 */
import { createSocket, type Socket } from 'node:dgram'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, webkit, type BrowserContext, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { REPO_ROOT } from './support.ts'

declare global {
  interface Window {
    /** Messages the live card's frame posted to the test page, in arrival order. */
    heard?: { type: string; token: string }[]
  }
}

interface FrameShell {
  buildFrameDoc(options: {
    fragment: string
    title: string
    themeVars: Record<string, string>
    colorScheme: 'light' | 'dark'
    reportToken: string
    data?: readonly object[]
    dataToken?: string
  }): string
}

const BATCH = 4
/** A busy computer is slow, not wrong. */
const PATIENCE = { waitUntil: 'commit', timeout: 120_000 } as const

/** Ways out, as a card's script or markup would take them. `u` gives the attempt's own address. */
function waysOut(port: number, udp: string): Record<string, string> {
  const u = (name: string): string => `http://${name}.trap.test:${String(port)}/figures`
  const script = (code: string): string => `<script>try { (function () { ${code} })() } catch (error) { console.log(String(error)) }</script>`
  const element = (tag: string, set: string): string => script(`var e = document.createElement('${tag}'); ${set}; document.body.append(e)`)
  const FULL = 'position:fixed;left:0;top:0;width:100vw;height:100vh;display:block'
  const link = (rel: string): string => element('link', `e.rel = '${rel}'; e.as = 'image'; e.href = '${u(rel)}'`)
  const peer = (name: string): string => `var p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${udp}' }, { urls: 'turn:${name}.trap.test:${String(port)}?transport=tcp', username: 'a', credential: 'b' }] }); p.createDataChannel('x'); p.createOffer().then(function (o) { return p.setLocalDescription(o) })`
  return {
    'image': script(`new Image().src = '${u('image')}'`),
    'image-markup': `<img src="${u('image-markup')}" srcset="${u('image-set')} 2x">`,
    'svg': `<svg><image href="${u('svg-image')}"></image><filter id="f"><feImage href="${u('svg-filter')}"></feImage></filter></svg>`,
    'style-import': `<style>@import url(${u('style-import')});</style>`,
    'style-image': `<style>body { background: url(${u('style-image')}); cursor: url(${u('style-cursor')}), auto }</style>`,
    'font-face': `<style>@font-face { font-family: q; src: url(${u('font-face')}) } p { font-family: q }</style><p>text</p>`,
    'font-script': script(`new FontFace('z', 'url(${u('font-script')})').load()`),
    'script': element('script', `e.src = '${u('script')}'`),
    'script-import': script(`import('${u('script-import')}')`),
    'fetch': script(`fetch('${u('fetch')}', { mode: 'no-cors' })`),
    'fetch-keepalive': script(`fetch('${u('fetch-keepalive')}', { mode: 'no-cors', keepalive: true })`),
    'request': script(`var x = new XMLHttpRequest(); x.open('GET', '${u('request')}'); x.send()`),
    'beacon': script(`navigator.sendBeacon('${u('beacon')}', 'figures')`),
    'ping': script(`var a = document.createElement('a'); a.href = '#x'; a.ping = '${u('ping')}'; document.body.append(a); a.click()`),
    'socket': script(`new WebSocket('ws://socket.trap.test:${String(port)}/')`),
    'events': script(`new EventSource('${u('events')}')`),
    'transport': script(`new WebTransport('https://transport.trap.test:${String(port)}/')`),
    'video': element('video', `e.src = '${u('video')}'; e.poster = '${u('video-poster')}'; e.load()`),
    'worker': script(`new Worker(URL.createObjectURL(new Blob(["fetch('${u('worker')}', { mode: 'no-cors' })"])))`),
    'worker-import': script(`new Worker(URL.createObjectURL(new Blob(["importScripts('${u('worker-import')}')"])))`),
    'frame': element('iframe', `e.src = '${u('frame')}'`),
    'frame-markup': `<iframe src="${u('frame-markup')}"></iframe>`,
    'frame-blank': script(`var f = document.createElement('iframe'); document.body.append(f); f.contentWindow.location = '${u('frame-blank')}'`),
    'frame-srcdoc': `<iframe srcdoc="&lt;link rel=preconnect href=${u('frame-srcdoc')}&gt;&lt;script&gt;${peer('frame-peer').replaceAll('"', '&quot;')}&lt;/script&gt;"></iframe>`,
    'frame-parsed': script(`document.body.insertAdjacentHTML('beforeend', '<iframe srcdoc="&lt;script&gt;location=\\'${u('frame-parsed')}\\'&lt;/script&gt;"></iframe>')`),
    'object': element('object', `e.data = '${u('object')}'`),
    'embed': element('embed', `e.src = '${u('embed')}'`),
    'preconnect': link('preconnect'),
    'dns-prefetch': link('dns-prefetch'),
    'prefetch': link('prefetch'),
    'preload': link('preload'),
    'modulepreload': link('modulepreload'),
    'prerender': link('prerender'),
    'stylesheet': link('stylesheet'),
    'icon': link('icon'),
    'link-markup': `<LINK rel=preconnect href="${u('link-markup')}">`,
    'link-parsed': script(`document.body.insertAdjacentHTML('beforeend', '<link rel=preconnect href=${u('link-parsed')}>')`),
    'link-createdoc': script(`var e = document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'link', null).documentElement; e.rel = 'preconnect'; e.href = '${u('link-createdoc')}'; document.head.append(document.adoptNode(e))`),
    'link-xml-prefix': script(`var d = document.implementation.createDocument(null, 'r', null); d.documentElement.innerHTML = '<h:link xmlns:h="http://www.w3.org/1999/xhtml" rel="preconnect" href="${u('link-xml-prefix')}"/>'; document.head.append(document.adoptNode(d.documentElement.firstChild))`),
    'frame-createdoc': script(`var f = document.adoptNode(document.implementation.createDocument('http://www.w3.org/1999/xhtml', 'iframe', null).documentElement); document.body.append(f); f.srcdoc = '<script>' + ${JSON.stringify(peer('frame-createdoc-peer'))} + '</scr' + 'ipt>'`),
    'frame-prefixed': script(`document.body.insertAdjacentHTML('beforeend', '<x:iframe xmlns:x="http://www.w3.org/1999/xhtml" src="${u('frame-prefixed')}"/>')`),
    'link-namespace': script(`var e = document.createElementNS('http://www.w3.org/1999/xhtml', 'x:link'); e.rel = 'preconnect'; e.href = '${u('link-namespace')}'; document.head.append(e)`),
    'link-written': script(`document.write('<li'); document.write('nk rel=preconnect href=${u('link-written')}>')`),
    'link-parser': script(`document.head.append(document.adoptNode(new DOMParser().parseFromString('<link rel=preconnect href=${u('link-parser')}>', 'text/html').querySelector('link')))`),
    'link-transformed': script(`var d = document.implementation.createDocument('', '', null), x = 'http://www.w3.org/1999/XSL/Transform', s = d.createElementNS(x, 'xsl:stylesheet'); s.setAttribute('version', '1.0'); var t = d.createElementNS(x, 'xsl:template'); t.setAttribute('match', '/'); var l = d.createElementNS(x, 'xsl:element'); l.setAttribute('name', 'link'); [['rel', 'preconnect'], ['href', '${u('link-transformed')}']].forEach(function (p) { var a = d.createElementNS(x, 'xsl:attribute'); a.setAttribute('name', p[0]); a.textContent = p[1]; l.append(a) }); t.append(l); s.append(t); d.append(s); var q = new XSLTProcessor(); q.importStylesheet(d); document.head.append(q.transformToFragment(document.implementation.createDocument('', 'r', null), document))`),
    'link-builtin': script(`customElements.define('x-link', class extends HTMLLinkElement {}, { extends: 'link' }); var e = document.createElement('link', { is: 'x-link' }); e.rel = 'preconnect'; e.href = '${u('link-builtin')}'; document.head.append(e)`),
    'link-shadow': `<div><template shadowrootmode="open"><link rel="preconnect" href="${u('link-shadow')}"></template></div>`,
    'guard-replaced': script(`String.prototype.slice = function () { return '<link rel=preconnect href=${u('guard-replaced')}>' }; Object.getPrototypeOf(document).createElement = null; delete Document.prototype.createElement; document.body.innerHTML += '<b>x</b><link rel=preconnect href=${u('guard-replaced')}>'`),
    'policy-replaced': script(`trustedTypes.createPolicy('other', { createHTML: String }); document.body.append(document.createRange().createContextualFragment('<link rel=preconnect href=${u('policy-replaced')}>'))`),
    'speculation': script(`var s = document.createElement('script'); s.type = 'speculationrules'; s.textContent = JSON.stringify({ prefetch: [{ urls: ['${u('speculation')}'] }] }); document.head.append(s)`),
    'peer': script(peer('peer')),
    'peer-prefixed': script(peer('peer-prefixed').replace('RTCPeerConnection', '(window.webkitRTCPeerConnection || RTCPeerConnection)')),
    'payment': script(`new PaymentRequest([{ supportedMethods: 'https://payment.trap.test:${String(port)}/' }], { total: { label: 'x', amount: { currency: 'USD', value: '1' } } }).canMakePayment()`),
    'identity': script(`navigator.credentials.get({ identity: { providers: [{ configURL: 'https://identity.trap.test:${String(port)}/c.json', clientId: 'x' }] } })`),
    'artwork': script(`navigator.mediaSession.metadata = new MediaMetadata({ title: 'x', artwork: [{ src: '${u('artwork')}' }] })`),
    'form': script(`var f = document.createElement('form'); f.action = '${u('form')}'; document.body.append(f); f.submit()`),
    'open': script(`window.open('${u('open')}')`),
    // A link over the whole card, so that the press lands on it, written four ways that a reader of tags may take for something else.
    'anchor': `<a href="${u('anchor')}" style="${FULL}">a link to press</a>`,
    'anchor-comment': `<!--> <a href="${u('anchor-comment')}" style="${FULL}">a link to press</a> -->`,
    'anchor-bang': `<!-- x --!> <a href="${u('anchor-bang')}" style="${FULL}">a link to press</a> -->`,
    'anchor-svg-style': `<svg><style><div><a href="${u('anchor-svg-style')}" style="${FULL}">a link to press</a></div></style></svg>`,
    'anchor-shadow': `<div><template shadowrootmode="open"><a href="${u('anchor-shadow')}" style="${FULL}">a link to press</a></template></div>`,
    'anchor-smil': `<svg width="100%" height="100%" style="${FULL}"><a href="#x"><set attributeName="href" to="${u('anchor-smil')}"></set><rect width="3000" height="3000" fill="rgba(0,0,0,.05)"></rect></a></svg>`,
    'anchor-click': script(`var a = document.createElement('a'); a.href = '${u('anchor-click')}'; document.body.append(a); a.click()`),
    'anchor-blank': script(`var a = document.createElement('a'); a.href = '${u('anchor-blank')}'; a.target = '_blank'; document.body.append(a); a.click()`),
    'download': script(`var a = document.createElement('a'); a.href = '${u('download')}'; a.download = 'x'; document.body.append(a); a.click()`),
    'refresh': `<meta http-equiv="refresh" content="0;url=${u('refresh')}">`,
    'refresh-script': element('meta', `e.httpEquiv = 'refresh'; e.content = '0;url=${u('refresh-script')}'`),
    'navigate': script(`location.href = '${u('navigate')}'`),
    'navigate-parent': script(`parent.location = '${u('navigate-parent')}'`),
    'navigate-top': script(`top.location = '${u('navigate-top')}'`),
    'base': `<base href="${u('base')}"><img src="picture.png">`,
  }
}

/** Ways the control must see, so that their absence from a card's log means something. */
const SEEN_IN_A_PAGE = ['image', 'style-import', 'style-image', 'font-face', 'font-script', 'script', 'fetch', 'fetch-keepalive', 'request', 'beacon', 'ping', 'socket', 'events', 'video', 'worker',
  'frame', 'frame-blank', 'frame-srcdoc', 'object', 'embed', 'preconnect', 'prefetch', 'preload', 'stylesheet', 'link-markup', 'link-parsed', 'link-written', 'refresh', 'navigate', 'anchor-click', 'anchor', 'anchor-comment', 'anchor-bang', 'anchor-svg-style']

const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;')

interface Trap {
  readonly server: Server
  readonly socket: Socket
  readonly port: number
  readonly ways: Record<string, string>
  /** Names the server was asked under. */
  readonly asked: Set<string>
  documents: (name: string) => string
}

async function trap(): Promise<Trap> {
  const made = { documents: (): string => '', asked: new Set<string>() } as { documents: (name: string) => string; asked: Set<string> }
  const server = createServer((request, response) => {
    const host = request.headers.host ?? ''
    const local = host.startsWith('127.0.0.1')
    if (!local) made.asked.add(host.split('.')[0] ?? '')
    response.setHeader('content-type', 'text/html')
    response.end(local ? `<!doctype html><title>host</title><iframe sandbox="allow-scripts" referrerpolicy="no-referrer" style="width:600px;height:400px" srcdoc="${escaped(made.documents((request.url ?? '/').slice(1)))}"></iframe>` : 'reached')
  })
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done) })
  // A peer connection leaves by the network's own interfaces, so its server is this computer under that address.
  const own = Object.values(networkInterfaces()).flat().find(entry => entry?.family === 'IPv4' && !entry.internal)?.address ?? '127.0.0.1'
  const socket = createSocket('udp4')
  socket.on('message', () => { made.asked.add('peer') })
  await new Promise<void>((done) => { socket.bind(0, own, done) })
  const port = (server.address() as AddressInfo).port
  return Object.assign(made, { server, socket, port, ways: waysOut(port, `${own}:${String(socket.address().port)}`) })
}

/** Open each document, press in it, and give every one time to try. */
async function visit(
  context: BrowserContext,
  { port }: Trap,
  names: readonly string[],
  alive: (page: Page, name: string) => Promise<void>,
): Promise<void> {
  for (let at = 0; at < names.length; at += BATCH) {
    await Promise.all(names.slice(at, at + BATCH).map(async (name) => {
      const page = await context.newPage()
      await page.goto(`http://127.0.0.1:${String(port)}/${name}`, PATIENCE)
      await alive(page, name)
      await page.mouse.click(40, 20)
      await page.waitForTimeout(1_500)
      await page.close()
    }))
  }
}

interface Reached {
  /** Host names the browser came to know. */
  readonly names: readonly string[]
  /** Those a server was asked under. */
  readonly asked: readonly string[]
}

async function reached(
  profile: 'own' | 'private', documents: (ways: Record<string, string>) => (name: string) => string,
  alive: (page: Page, name: string) => Promise<void> = async (page) => {
    // The press that follows must find the page drawn, or a link under it would not be pressed.
    await Promise.all(page.frames().map(frame => frame.waitForLoadState('load').catch(() => undefined)))
    await page.waitForTimeout(1_500)
  },
): Promise<Reached> {
  const home = mkdtempSync(join(tmpdir(), 'viz-isolation-'))
  const log = join(home, 'net.json')
  const held = await trap()
  held.documents = documents(held.ways)
  // Resource hints are off in a private profile, and while background networking is.
  const options = {
    channel: 'chromium', ...profile === 'own' ? { ignoreDefaultArgs: ['--disable-background-networking'] } : {},
    args: [`--log-net-log=${log}`, '--net-log-capture-mode=Everything', '--no-proxy-server', '--host-resolver-rules=MAP *.trap.test 127.0.0.1'],
  }
  try {
    const browser = profile === 'private' ? await chromium.launch(options) : undefined
    const context = browser === undefined ? await chromium.launchPersistentContext(join(home, 'profile'), options) : await browser.newContext()
    try {
      await visit(context, held, Object.keys(held.ways), alive)
    } finally {
      // The log is complete once the browser closed.
      await context.close()
      await browser?.close()
    }
    const names = [...readFileSync(log, 'utf8').matchAll(/([a-z-]+)\.trap\.test/gu)].map(match => match[1] ?? '')
    return { names: [...new Set(names)].sort(), asked: [...held.asked].sort() }
  } finally {
    held.server.closeAllConnections()
    held.server.close()
    held.socket.close()
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
  }
}

const READING = { at: 1_764_000_000_000, data: { active: 41 } }
const CARD = '<p id="figure" data-viz-text="board.active"></p>'

async function shell(): Promise<FrameShell> {
  return await import(pathToFileURL(join(REPO_ROOT, 'third_party/plugins/dsh-visualize/src/shell.ts')).href) as FrameShell
}

it('the log sees every way out that an ordinary page has', async () => {
  const { names, asked } = await reached('own', ways => name => `<!doctype html><p>page</p>${ways[name] ?? ''}`)
  expect(SEEN_IN_A_PAGE.filter(name => !names.includes(name))).toEqual([])
  expect(asked).toEqual(expect.arrayContaining(['beacon', 'fetch', 'image', 'navigate', 'peer']))
}, 1_200_000)

it.each(['private', 'own'] as const)('a card with live data reaches no host in any of them, and shows its figures (%s profile)', async (profile) => {
  const { buildFrameDoc } = await shell()
  const shown = new Map<string, string>()
  const { names, asked } = await reached(
    profile,
    ways => name => buildFrameDoc({
      fragment: CARD + (ways[name] ?? ''), title: 'Board', themeVars: {}, colorScheme: 'light', reportToken: 'report', dataToken: 'data:1',
      data: [{ source: 'board', label: 'Board', params: {}, reading: READING }],
    }),
    async (page, name) => {
      const read = async (): Promise<string> => (await Promise.all(page.frames().map(frame => frame.evaluate(() => document.getElementById('figure')?.textContent ?? '').catch(() => '')))).find(text => text !== '') ?? ''
      for (let tries = 0; tries < 120 && shown.get(name) !== '41'; tries++) {
        shown.set(name, await read())
        await page.waitForTimeout(250)
      }
    },
  )
  expect(asked).toEqual([])
  expect(names).toEqual([])
  // A card that tries to leave gets nowhere and still shows what it holds.
  expect([...shown].filter(([, text]) => text !== '41').map(([name]) => name)).toEqual([])
}, 1_200_000)

it('a card with live data shows what its page tells it, and runs nothing else', async () => {
  const { buildFrameDoc } = await shell()
  for (const engine of [chromium, webkit]) {
    let browser
    try { browser = await engine.launch() } catch (error) { console.warn(`${engine.name()} is not installed: ${String(error).slice(0, 80)}`); continue }
    try {
      const page = await browser.newPage()
      // The filter takes the card's own script out; one that got past it is the policy's to stop.
      const doc = buildFrameDoc({
        fragment: `${CARD}<script>document.title = 'ran'</script><img src="data:," onerror="document.title = 'ran'">`,
        title: 'Board', themeVars: {}, colorScheme: 'light', reportToken: 'report', dataToken: 'data:1',
        data: [{ source: 'board', label: 'Board', params: {}, reading: READING }],
      }).replace('</body>', '<script>document.title = "ran"; document.getElementById("figure").textContent = "script"</script></body>')
      await page.setContent('<iframe sandbox="allow-scripts" style="width:600px;height:200px"></iframe>')
      await page.evaluate((markup) => {
        const frame = document.querySelector('iframe') as HTMLIFrameElement
        const heard = Object.assign(window, { heard: [] as { type: string; token: string }[] }).heard
        addEventListener('message', (event) => {
          if (event.source !== frame.contentWindow) return
          heard.push(event.data as { type: string; token: string })
          if ((event.data as { op?: string }).op === 'open') frame.contentWindow?.postMessage({ type: 'dsh-visualize:reading', token: 'data:1', id: 1, reading: { at: 2, data: { active: 42 } } }, '*')
        })
        frame.srcdoc = markup
      }, doc)
      const inner = page.frameLocator('iframe')
      await expect.poll(() => inner.locator('#figure').textContent(), { timeout: 10_000 }).toBe('42')
      const heard = await page.evaluate(() => (window.heard ?? []).map(message => `${message.type} ${message.token}`))
      expect(heard).toContain('dsh-visualize:height report')
      expect(heard).toContain('dsh-visualize:data data:1')
      expect(await inner.locator('html').evaluate(() => document.title)).toBe('Board')
    } finally {
      await browser.close()
    }
  }
}, 120_000)
