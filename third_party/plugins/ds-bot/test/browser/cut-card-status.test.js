import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { chromium } from 'playwright-core'

const cardAsset = name => fileURLToPath(new URL('../../../../../apps/desktop-host/muse-cut-card/' + name, import.meta.url))

test('a finished clip without media shows its unavailable status and reason in the distributed cut card', async (t) => {
  const executablePath = process.env.BROWSER_EXECUTABLE_PATH
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  await page.setContent('<div id="card"></div>')
  await page.addStyleTag({ path: cardAsset('edit-card.css') })
  await page.addScriptTag({ path: cardAsset('edit-card.js') })

  const shots = [{ id: 'sh_0000000000000001', ms: 4000 }]
  const pkg = { package: 1, name: '镜头 1', shots, status: 'making' }
  const episode = { number: 1, state: 'plan', shots, packages: [pkg], byShot: true }
  await page.evaluate((episode) => {
    window.cutCard = window.EditCard.mount(document.getElementById('card'), {
      episodes: [episode], host: {}, setting: { language: 'zh-CN' },
    })
  }, episode)
  const making = page.locator('.ec-wait-blk[data-state="making"]')
  await making.waitFor({ state: 'visible' })
  assert.equal(await making.locator('b').textContent(), '生成中')

  const reason = '成片已完成，暂未取得可播放文件'
  await page.evaluate(episode => window.cutCard.update([episode]), {
    ...episode, packages: [{ ...pkg, status: 'media-unavailable', reason }],
  })
  const unavailable = page.locator('.ec-wait-blk[data-state="media-unavailable"]')
  await unavailable.waitFor({ state: 'visible' })
  assert.equal(await unavailable.locator('b').textContent(), '待取成片')
  assert.equal(await unavailable.getAttribute('title'), '镜头 1 · 待取成片 · ' + reason)
  assert.equal(await making.count(), 0)
})
