// ux-test 12-01: in a 1280×820 window the Create Bot form's Back and Create buttons sat half below the window,
// so a click landed on the window edge and nothing was created. The form scrolls inside its pane and keeps
// its buttons in view at any height.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'

const require = createRequire(import.meta.url)
const { outputFiles } = await build({
  stdin: {
    contents: "export { SHELL_CSS, botOwnCss } from './src/client/styles.js'",
    resolveDir: fileURLToPath(new URL('../..', import.meta.url)),
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const module = { exports: {} }
runInNewContext(outputFiles[0].text, { module, exports: module.exports, require })
const { SHELL_CSS, botOwnCss } = module.exports

// The new-chat pane as new-chat.js and create-bot.js draw it, with a form taller than the window.
const fixture = `<!doctype html><style>
  ${botOwnCss(SHELL_CSS)}
  *{animation:none!important;transition:none!important}
  body{margin:0}
  .tall{height:900px}
</style>
<div class="bt-pane" style="left:280px">
  <div class="bt-create" role="dialog">
    <div class="bt-create-head"><span class="bt-create-gap"></span><span class="bt-create-title">Create Bot</span><button class="bt-icon-btn">×</button></div>
    <div class="bt-create-body">
      <div class="bt-create-card">
        <div class="tall">preview, name, role, looks, model, instructions</div>
        <div class="bt-create-foot"><button class="bt-soft" id="back">Back</button><button class="bt-send bt-create-go" id="go">Create</button></div>
      </div>
    </div>
  </div>
</div>`

async function launchBrowser() {
  const options = { headless: true, ...(process.env.BROWSER_EXECUTABLE_PATH ? { executablePath: process.env.BROWSER_EXECUTABLE_PATH } : {}) }
  try {
    return await chromium.launch(options)
  } catch (error) {
    if (process.env.BROWSER_EXECUTABLE_PATH) throw error
    return chromium.launch({ channel: 'chrome', headless: true }).catch(() => { throw error })
  }
}

test('the Create Bot form scrolls inside its pane and keeps Back and Create inside the window', async (t) => {
  let browser
  try {
    browser = await launchBrowser()
  } catch (error) {
    if (!process.env.CI && /not found|doesn't exist|not installed/i.test(error.message)) {
      t.skip('Chromium or Chrome is required for the create form layout regression')
      return
    }
    throw error
  }
  try {
    for (const [width, height] of [[1280, 820], [1100, 700], [900, 520]]) {
      const page = await browser.newPage({ viewport: { width, height } })
      await page.setContent(fixture)
      const inside = async (where) => {
        for (const id of ['back', 'go']) {
          const box = await page.locator(`#${id}`).boundingBox()
          assert.ok(box, `${id} is drawn (${width}×${height}, ${where})`)
          assert.ok(box.y >= 0 && box.y + box.height <= height, `${id} is inside the window (${width}×${height}, ${where}): ${JSON.stringify(box)}`)
        }
      }
      // The body is the part that scrolls, not the page.
      const scroll = await page.locator('.bt-create-body').evaluate(el => ({ client: el.clientHeight, content: el.scrollHeight }))
      assert.ok(scroll.content > scroll.client, `the form body scrolls (${width}×${height})`)
      assert.equal(await page.evaluate(() => document.scrollingElement.scrollHeight <= innerHeight), true)
      await inside('top of the form')
      await page.locator('.bt-create-body').evaluate((el) => { el.scrollTop = el.scrollHeight })
      await inside('bottom of the form')
      // A real click reaches the button.
      assert.equal(await page.evaluate(() => { const go = document.getElementById('go'); const r = go.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === go }), true)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
