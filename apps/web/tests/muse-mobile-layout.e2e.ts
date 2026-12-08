/** Phone navigation and confirmation cards in the shared Muse Bot interface. */
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium, webkit, type Browser, type BrowserType, type Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const webRequire = createRequire(new URL('../package.json', import.meta.url))
const engines: BrowserType[] = process.env.DSH_MOBILE_WEBKIT === '1' ? [chromium, webkit] : [chromium]

for (const engine of engines) {
  describe(`Muse phone layout (${engine.name()})`, () => {
    let browser: Browser
    let page: Page
    let script: string

    beforeAll(async () => {
      const bundled = await build({
        entryPoints: [join(root, 'apps/web/tests/fixtures/muse-mobile-layout.js')],
        nodePaths: [join(root, 'node_modules/.pnpm/node_modules')],
        bundle: true,
        platform: 'browser',
        alias: {
          react: dirname(webRequire.resolve('react/package.json')),
          'react-dom': dirname(webRequire.resolve('react-dom/package.json')),
        },
        plugins: [{
          name: 'shell-primitives',
          setup(builder) {
            // TeamSidebar delegates the shell's primitives to Web. This fixture only mounts its own controls.
            builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'primitives', namespace: 'fixture' }))
            builder.onLoad({ filter: /^primitives$/, namespace: 'fixture' }, () => ({ contents: 'module.exports = {}', loader: 'js' }))
          },
        }],
        format: 'iife',
        write: false,
      })
      script = bundled.outputFiles[0]!.text
      browser = await engine.launch()
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' })
      page = await context.newPage()
    })

    afterAll(async () => { await browser?.close() })

    it('closes the phone conversation drawer after a row is picked and keeps the desktop column open', async () => {
      const content = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="navigation-fixture"></div>'
      const navigation = page.locator('#navigation-fixture')
      const row = page.getByRole('button', { name: 'Open conversation', exact: true })

      await page.setContent(content)
      await page.addScriptTag({ content: script })
      await page.getByRole('button', { name: 'Expand sidebar', exact: true }).tap()
      expect(await page.locator('.bt-leftcol[data-left="drawer"]').isVisible()).toBe(true)
      await row.tap()
      await row.waitFor({ state: 'hidden' })
      expect(await navigation.getAttribute('data-opened')).toBe('writer')

      await page.goto('about:blank')
      await page.setViewportSize({ width: 1280, height: 850 })
      await page.setContent(content)
      await page.addScriptTag({ content: script })
      await row.click()
      expect(await page.locator('.bt-leftcol[data-left="open"]').isVisible()).toBe(true)
      expect(await navigation.getAttribute('data-opened')).toBe('writer')
    })

    it('keeps a long confirmation scrollable with reachable touch controls in both themes', async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      const content = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="confirmation-fixture"></div>'
      const option = 'Candidate 1: review this source before continuing'
      const output = join(root, '.playwright-mcp/mobile-layout')
      await mkdir(output, { recursive: true })
      for (const dark of [false, true]) {
        await page.goto('about:blank')
        await page.setContent(content)
        await page.addScriptTag({ content: script })
        await page.locator('body').evaluate((body, on) => body.toggleAttribute('data-ds-dark-theme', on), dark)
        const geometry = await page.locator('.bt-q-dock').evaluate(node => ({
          height: node.getBoundingClientRect().height,
          scroll: node.scrollHeight > node.clientHeight,
          overflow: document.documentElement.scrollWidth > innerWidth,
          fieldFont: getComputedStyle(document.querySelector('.bt-q-input')!).fontSize,
        }))
        expect(geometry.height).toBeLessThanOrEqual(844 * 0.52 + 1)
        expect(geometry.scroll).toBe(true)
        expect(geometry.overflow).toBe(false)
        expect(geometry.fieldFont).toBe('16px')
        await page.getByRole('button', { name: option, exact: true }).tap()
        const submit = page.getByRole('button', { name: 'Submit', exact: true })
        await submit.scrollIntoViewIfNeeded()
        const bounds = await submit.boundingBox()
        expect(bounds!.height).toBeGreaterThanOrEqual(44)
        expect(bounds!.width).toBeGreaterThanOrEqual(44)
        if (dark) await page.screenshot({ path: join(output, engine.name() + '-confirmation.png') })
        await submit.tap()
        await expect.poll(() => page.locator('#confirmation-fixture').getAttribute('data-confirmed')).toBe(option)
      }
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

    it('keeps the remote computer switch below the chat header and within the phone viewport', async () => {
      await page.goto('about:blank')
      await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><main>Conversation</main>')
      expect(await page.locator('#muse-desktop-context').count()).toBe(0)

      const mount = '/desktop/fixture/'
      const presence = await readFile(join(root, 'services/muse-accounts/desktop-presence.js'), 'utf8')
      const server = createServer((request, response) => {
        switch (request.url) {
          case mount:
            response.setHeader('Content-Type', 'text/html; charset=utf-8')
            response.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><div id="root"><header style="height:36px">Conversation toolbar</header><main>Conversation</main></div><script src="desktop-presence.js" data-name="Editing computer" defer></script>')
            break
          case mount + 'desktop-presence.js':
            response.setHeader('Content-Type', 'text/javascript; charset=utf-8')
            response.end(presence)
            break
          case mount + 'api/desktop/status':
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify({ state: 'online' }))
            break
          default:
            response.writeHead(404).end()
        }
      })
      try {
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        const address = server.address()
        if (!address || typeof address === 'string') throw new Error('Desktop fixture requires a TCP listener')
        await page.goto(`http://127.0.0.1:${address.port}${mount}`)
        const bubble = page.getByRole('link', { name: '切换电脑：Editing computer', exact: true })
        await bubble.waitFor()
        const geometry = await bubble.evaluate((node) => {
          const banner = node.getBoundingClientRect()
          const header = document.querySelector('#root header')!.getBoundingClientRect()
          return { gap: banner.top - header.bottom, fits: banner.left >= 0 && banner.right <= innerWidth }
        })
        expect(geometry).toEqual({ gap: 8, fits: true })
        expect(await page.locator('body').evaluate(body => getComputedStyle(body).paddingTop)).toBe('0px')
      } finally {
        const closed = new Promise<void>((resolve) => {
          server.close(() => { resolve() })
        })
        server.closeAllConnections()
        await closed
      }
    })
  })
}
