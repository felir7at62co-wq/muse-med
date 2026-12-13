/** Reuse document-preview's authored Session to read a user's own screenplay without delivery claims. */
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

it('reads plain screenplay lines by default, respects manual Markdown and rechecks changed contents through Files', async () => {
  const script = await readFile(new URL('../../desktop-host/tests/fixtures/manuscript-reading/plain.md', import.meta.url), 'utf8')
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./fixtures/manuscript-reading.patch.yml', import.meta.url)),
  })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch()
    await writeFile(join(scaffold.workspaceCwd, 'script.md'), script)
    await seedSession(scaffold,
      await readFile(new URL('../../../snapshots/web/lifecycle-chrome/session.v4.jsonl', import.meta.url), 'utf8'),
      'plain-screenplay-reading')
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.locator('[role="treeitem"]').first().click()
    await page.locator('[role="treeitem"]').nth(1).click()
    await page.getByText('LIGHTHOUSE', { exact: true }).waitFor()
    const column = page.locator('[data-rightbar-col]')
    await page.locator('[data-sidebar-right-expand]').click()
    await column.locator('[data-sidebar-right-guide-entry="files"]').click()
    await column.locator('[data-files-state="tree"]').waitFor({ state: 'visible' })
    const files = column.locator('[data-dockkit-tab]').filter({ has: page.getByText('Files', { exact: true }) })
    const preview = column.locator('[data-textpreview-url]')
    const open = async () => {
      await files.click()
      await column.locator('[data-files-entry="file"]').getByRole('button', { name: 'script.md', exact: true }).click()
      await preview.waitFor({ state: 'visible' })
    }
    const close = async () => {
      const tab = column.locator('[data-dockkit-tab]').filter({ has: page.getByText('script.md', { exact: true }) })
      await tab.hover()
      await tab.locator('[data-dockkit-tab-close]').click()
    }
    await open()
    await expect.poll(() => preview.locator('[data-textpreview-line]').count()).toBe(14)
    expect((await preview.locator('[data-textpreview-line]').allTextContents()).join('')).toBe(script)
    await preview.locator('[data-document-viewer-menu]').click()
    await page.getByRole('menuitem', { name: 'Markdown', exact: true }).click()
    await preview.locator('[data-document-markdown]').waitFor()
    await close()
    await open()
    await expect.poll(() => preview.locator('[data-textpreview-line]').count()).toBe(14)
    const ordinary = '# Ordinary note\n\n- first\n- second\n\n```txt\nexample\n```\n'
    await writeFile(join(scaffold.workspaceCwd, 'script.md'), ordinary)
    await close()
    await open()
    await preview.locator('[data-document-markdown]').waitFor()
    await preview.getByRole('heading', { name: 'Ordinary note', exact: true }).waitFor()
    expect(await preview.locator('li').count()).toBe(2)
    expect(await preview.locator('pre code').textContent()).toContain('example')
    expect(await readFile(join(scaffold.workspaceCwd, 'script.md'), 'utf8')).toBe(ordinary)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
}, 120_000)
