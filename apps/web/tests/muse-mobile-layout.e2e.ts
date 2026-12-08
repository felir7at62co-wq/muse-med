/** Phone navigation and confirmation cards in the shared Muse Bot interface. */
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const engines: BrowserType[] = process.env.DSH_MOBILE_WEBKIT === '1' ? [chromium, webkit] : [chromium]

for (const engine of engines) {
  describe(`Muse phone layout (${engine.name()})`, () => {
    let browser: Browser
    let page: Page
    let script: string

    beforeAll(async () => {
      const bundled = await build({
        stdin: {
          contents: `import { SHELL_CSS, CONVERSATION_CSS } from './third_party/plugins/ds-bot/src/client/styles.js';
import { frameLayout, switchColumn } from './third_party/plugins/ds-bot/src/client/frame-layout.js';
const style = document.createElement('style');
style.textContent = SHELL_CSS + CONVERSATION_CSS;
document.head.append(style);
const frame = document.getElementById('frame');
if (frame) {
  let selection = { pref: 'open', drawer: false };
  function update() {
    const layout = frameLayout({ viewport: window.innerWidth, sidebarWidth: 270, ...selection });
    frame.dataset.mode = layout.left;
    frame.dataset.room = String(layout.room);
  }
  frame.querySelector('button').addEventListener('click', () => {
    selection = switchColumn({ viewport: window.innerWidth, shown: 'open', ...selection });
    update();
  });
  update();
}`,
          resolveDir: root,
          sourcefile: 'mobile-layout-fixture.js',
        },
        nodePaths: [join(root, 'node_modules/.pnpm/node_modules')],
        bundle: true,
        platform: 'browser',
        format: 'iife',
        write: false,
      })
      script = bundled.outputFiles[0]!.text
      browser = await engine.launch()
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
      page = await context.newPage()
    })

    afterAll(async () => { await browser?.close() })

    it('keeps the phone drawer clear of the conversation and returns to the desktop column', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="frame"><button>Toggle conversation list</button></div>')
      await page.addScriptTag({ content: script })
      const frame = page.locator('#frame'), toggle = page.getByRole('button', { name: 'Toggle conversation list' })
      expect(await frame.getAttribute('data-mode')).toBe('hidden')
      await toggle.tap()
      expect(await frame.getAttribute('data-mode')).toBe('drawer')
      expect(await frame.getAttribute('data-room')).toBe('390')
      await toggle.tap()
      expect(await frame.getAttribute('data-mode')).toBe('hidden')

      await page.setViewportSize({ width: 1280, height: 850 })
      await toggle.click()
      expect(await frame.getAttribute('data-mode')).toBe('rail')
      await toggle.click()
      expect(await frame.getAttribute('data-mode')).toBe('open')
      expect(await frame.getAttribute('data-room')).toBe('1010')
    })

    it('keeps the bottom action of a long Bot confirmation reachable by touch in both themes', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      const options = Array.from({ length: 18 }, (_, index) => `<button type="button" class="bt-q-opt"><span class="bt-q-body"><span class="bt-q-label">Candidate ${index + 1}: review this source before continuing</span></span></button>`).join('')
      await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:var(--bt-main);color:var(--bt-ink);font-family:system-ui}#conversation{width:calc(100vw - 56px);margin-left:56px;padding:16px;box-sizing:border-box}.bt-q{box-sizing:border-box}</style>
<main id="conversation"><div class="bt-q-dock"><form class="bt-q bt-q-raised"><div class="bt-q-head"><div class="bt-q-text"><p class="bt-q-title">Confirm the selected candidates</p></div><button type="button" class="bt-q-x" aria-label="Dismiss">×</button></div><div class="bt-q-list">${options}</div><textarea class="bt-q-input" aria-label="Your answer"></textarea><div class="bt-q-foot"><button class="bt-q-submit" type="button">Confirm</button></div></form></div></main>`)
      await page.addScriptTag({ content: script })
      await page.getByRole('button', { name: 'Confirm', exact: true }).evaluate((button) =>{  button.addEventListener('click', () =>{  button.setAttribute('data-confirmed', 'true') }) })
      for (const dark of [false, true]) {
        await page.locator('body').evaluate((body, on) => body.toggleAttribute('data-ds-dark-theme', on), dark)
        const geometry = await page.locator('.bt-q-dock').evaluate(() => ({
          canScrollToBottom: document.documentElement.scrollHeight > innerHeight,
          overflow: document.documentElement.scrollWidth > innerWidth,
          fieldFont: getComputedStyle(document.querySelector('.bt-q-input')!).fontSize,
        }))
        // The Bot card scrolls with its conversation. The resident question
        // composer's internal scrollport is covered by question-composer.e2e.ts.
        expect(geometry.canScrollToBottom).toBe(true)
        expect(geometry.overflow).toBe(false)
        expect(geometry.fieldFont).toBe('16px')
        const submit = page.getByRole('button', { name: 'Confirm', exact: true })
        await submit.scrollIntoViewIfNeeded()
        const bounds = await submit.boundingBox()
        expect(bounds!.height).toBeGreaterThanOrEqual(44)
        expect(bounds!.width).toBeGreaterThanOrEqual(44)
        await submit.tap()
        await expect.poll(() => submit.getAttribute('data-confirmed')).toBe('true')
        await submit.evaluate((button) =>{  button.removeAttribute('data-confirmed') })
      }
      const output = join(root, '.playwright-mcp/mobile-layout')
      await mkdir(output, { recursive: true })
      await page.screenshot({ path: join(output, `${engine.name()}-confirmation.png`) })
    })

    it('keeps the installed shortcut on the selected computer mount', async () => {
      const manifest = JSON.parse(await readFile(join(root, 'apps/web/public/manifest.webmanifest'), 'utf8')) as { id?: string; start_url: string; scope: string; display: string }
      expect(manifest).not.toHaveProperty('id')
      expect(manifest.start_url).toBe('./')
      const mounts = ['https://muse.example/desktop/350f8add-15ed-475b-99b0-c629f438d06e/', 'https://muse.example/desktop/another-computer/']
      const identities = mounts.map((mount) => {
        const manifestUrl = new URL('manifest.webmanifest', mount)
        const startUrl = new URL(manifest.start_url, manifestUrl)
        expect(startUrl.href).toBe(mount)
        expect(new URL(manifest.scope, manifestUrl).href).toBe(mount)
        // Without an explicit id, manifest processing uses start_url as the application identity.
        return startUrl.href
      })
      expect(identities[0]).not.toBe(identities[1])
      expect(manifest.display).toBe('standalone')
    })

    it('keeps the remote computer selector below the header without shifting the phone page', async () => {
      const origin = 'http://muse-layout.test'
      const presence = await readFile(join(root, 'services/muse-accounts/desktop-presence.js'), 'utf8')
      await page.setViewportSize({ width: 390, height: 844 })
      await page.route(origin + '/**', async (route) => {
        const path = new URL(route.request().url()).pathname
        if (path === '/desktop/presence.js') {
          await route.fulfill({ contentType: 'text/javascript', body: presence })
        } else if (path === '/desktop/api/desktop/status') {
          await route.fulfill({ json: { state: 'online' } })
        } else {
          const remote = path === '/desktop/'
          await route.fulfill({ contentType: 'text/html',
            body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0}header{height:40px}</style><div id="root"><header>Conversation</header></div>'
              + (remote ? '<script src="/desktop/presence.js" data-name="Fixture computer"></script>' : '') })
        }
      })
      await page.goto(origin + '/local/')
      const selector = page.locator('#muse-desktop-context')
      expect(await selector.count()).toBe(0)
      await page.goto(origin + '/desktop/?mobile=1')
      await selector.waitFor()
      const position = await selector.evaluate((element) => {
        const box = element.getBoundingClientRect()
        const header = document.querySelector('#root header')!.getBoundingClientRect()
        return {
          belowHeader: box.top - header.bottom,
          rightGutter: innerWidth - box.right,
          bodyPadding: getComputedStyle(document.body).paddingTop,
        }
      })
      expect(position).toEqual({ belowHeader: 8, rightGutter: 12, bodyPadding: '0px' })
      expect(await selector.getAttribute('href')).toBe('/computers?mobile=1')
      expect(await selector.getAttribute('target')).toBe('_blank')
    })
  })
}
