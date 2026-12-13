import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

test('a running part blocks Send and composer Enter but keeps Stop accessible by keyboard and mouse', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.BROWSER_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  await page.setContent('<section data-composer-card><div id="dock"></div><textarea></textarea><button aria-label="Send">Send</button></section>')
  const bundle = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
      contents: `
        import { createElement as h, useEffect } from 'react'
        import { createRoot } from 'react-dom/client'
        import { ReadOnlyDock } from './src/client/read-only-dock.js'

        const events = window.events = []
        const send = document.querySelector('button[aria-label=Send]')
        send.addEventListener('click', () => events.push('send'))
        document.addEventListener('keydown', e => {
          if (e.key === 'Enter' && !e.shiftKey) events.push('composer-enter')
        })
        const useUi = select => select({ readOnlyPart: 'part-2' })
        const useRoster = select => select({ byId: { writer: { id: 'writer', sessionId: 'part-2' } }, partsRunning: { 'part-2': true } })
        function Harness() {
          useEffect(() => { window.ready = true }, [])
          return h(ReadOnlyDock, {
            sessionId: 'part-2', useUi, useRoster,
            actions: { stopChat: id => events.push('stop:' + id) },
          })
        }
        const root = createRoot(document.getElementById('dock'))
        window.unmountDock = () => root.unmount()
        root.render(h(Harness))
      `,
    },
    bundle: true,
    format: 'iife',
    platform: 'browser',
    write: false,
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.waitForFunction(() => window.ready)
  const send = page.getByRole('button', { name: 'Send' })
  const stop = page.locator('.bt-readonly-dock button')
  const editor = page.locator('textarea')
  await editor.press('Enter')
  await send.click()
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.equal(await editor.inputValue(), '')
  await stop.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), ['stop:writer'])
  await stop.click()
  assert.deepEqual(await page.evaluate(() => window.events), ['stop:writer', 'stop:writer'])
  await page.evaluate(() => window.unmountDock())
  await editor.press('Enter')
  await send.click()
  assert.deepEqual(await page.evaluate(() => window.events.slice(2)), ['composer-enter', 'send'])
})
