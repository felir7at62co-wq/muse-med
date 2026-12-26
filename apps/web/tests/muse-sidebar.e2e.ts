/** The shipped Muse shell keeps the conversation sheet above a plain, edge-to-edge sidebar. */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Locator } from 'playwright'
import { expect, it } from 'vitest'
import { launchWebScaffold, seedSession, watchConsole } from './scaffold.ts'

it('keeps the Muse sheet flush through sidebar toggles and narrow drawer dismissal', async () => {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
  })
  try {
    const workspace = await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd)
    const seed = await readFile(new URL('../../../snapshots/web/seeded-history/session.v3.jsonl', import.meta.url), 'utf8')
    const sessionId = await seedSession(scaffold, seed, 'session-c4421b66-252e-44c0-80ed-6e320abeba25')
    await workspace.attachSession(sessionId)
    const browser = await chromium.launch()
    try {
      const wide = { width: 1280, height: 820 }
      const page = await browser.newPage({ viewport: wide, locale: 'en-US', colorScheme: 'light' })
      await page.clock.install()
      const tripwire = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl)
      const sidebar = page.locator('html[data-muse] [data-slot="sidebar"]')
      const column = sidebar.locator('..')
      const sheet = page.locator('[class*="centerCol"]')
      const opener = page.getByRole('button', { name: 'Open sidebar', exact: true })
      const row = sidebar.locator(`[data-row-key="session:${sessionId}"]`)
      await row.waitFor()

      // Check the backing and pseudo-elements too. The composer keeps its own reflections.
      const expectPlainSidebar = async () => {
        expect(await sidebar.evaluate((slot) => {
          const rail = slot.parentElement!
          const layers = [rail.parentElement!, rail, slot.firstElementChild!]
          return layers.flatMap(layer => [null, '::before', '::after']
            .map(pseudo => getComputedStyle(layer, pseudo).backgroundImage)
            .filter(image => image !== 'none'))
        })).toEqual([])
      }
      const expectSheet = async (left: number, width: number) => {
        await expect.poll(() => sheet.boundingBox(), { timeout: 5000 })
          .toEqual({ x: left, y: 0, width: width - left, height: wide.height })
        const radius = left === 0 ? '0px' : '20px'
        await expect.poll(() => sheet.evaluate((el) => {
          const css = getComputedStyle(el)
          return {
            corners: [css.borderTopLeftRadius, css.borderBottomLeftRadius],
            shadow: css.boxShadow !== 'none',
            fill: css.backgroundColor,
            inert: el.hasAttribute('inert'),
          }
        }), { timeout: 5000 }).toEqual({
          corners: [radius, radius], shadow: left > 0, fill: 'rgb(255, 255, 255)', inert: false,
        })
      }
      const expectWide = async (width: number) => {
        await expectSheet(width, wide.width)
        expect(await column.boundingBox()).toEqual({ x: 0, y: 0, width, height: wide.height })
        expect(await column.evaluate(el => getComputedStyle(el).borderRadius)).toBe('0px')
        await expectPlainSidebar()
      }

      const rows = () => sidebar.evaluate((slot) => {
        const measure = (selector: string) => {
          const label = slot.querySelector<HTMLElement>(selector)
          const item = label?.closest<HTMLElement>('button, [data-row-key]')
          if (!label || !item || !label.offsetWidth || !label.offsetHeight) {
            throw new Error(`Missing wide sidebar label: ${selector}`)
          }
          const text = document.createRange()
          text.selectNodeContents(label)
          return {
            row: [item.offsetWidth, item.offsetHeight],
            label: [label.offsetWidth, label.offsetHeight],
            lines: text.getClientRects().length,
          }
        }
        return {
          menu: measure('[class*="newSessionContent"] > span'),
          workspace: measure('[data-row-key^="workspace:"] [class*="title"]'),
          footer: measure('[data-slot="sidebar.settings"] [class*="triggerLabel"]'),
        }
      })
      await expectWide(244)
      await page.evaluate(async () => { await document.fonts.ready })
      // A non-default width makes a reset on reopen observable.
      const draggedWidth = 364
      await page.locator('[data-side="sidebar"]').hover()
      await page.mouse.down()
      await page.mouse.move(draggedWidth, wide.height / 2, { steps: 5 })
      await page.mouse.up()
      await expectWide(draggedWidth)
      const expanded = await rows()
      // CSS runs on the compositor clock. Advance React's timers separately past
      // the native 150 ms switch to compact labels while the sheet is mid-slide.
      const toggleAtMidpoint = async (toggle: Locator) => {
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
        try {
          await toggle.click()
          const track = await column.evaluateHandle((el) => {
            const grid = el.parentElement!.getAnimations().find(animation =>
              animation instanceof CSSTransition && animation.transitionProperty === 'grid-template-columns')
            if (!grid) throw new Error('Missing sidebar grid transition')
            grid.pause()
            grid.currentTime = 240
            return grid
          })
          try {
            await page.clock.runFor(240)
            const visible = await column.evaluate(el => el.getBoundingClientRect().width)
            expect(visible).toBeGreaterThan(0)
            expect(visible).toBeLessThan(draggedWidth)
            expect(await rows()).toEqual(expanded)
          } finally {
            try { await track.evaluate((animation) => { animation.finish() }) }
            finally { await track.dispose() }
          }
        } finally {
          await page.clock.resume()
        }
      }
      await toggleAtMidpoint(sidebar.getByRole('button', { name: 'Collapse sidebar', exact: true }))
      await expectSheet(0, wide.width)
      expect(await opener.evaluate(el => getComputedStyle(el).backgroundImage)).toBe('none')
      await toggleAtMidpoint(opener)
      await expectWide(draggedWidth)
      await row.click()
      await sheet.getByRole('tab', { name: 'Chat', exact: true }).waitFor()

      await page.setViewportSize({ width: 520, height: wide.height })
      await page.locator('[data-sidebar-drawer][data-sidebar-hidden]').waitFor()
      await opener.click()
      const drawer = page.getByRole('dialog', { name: 'Navigation', exact: true })
      await drawer.waitFor()
      await expect.poll(() => column.evaluate(el => el.getBoundingClientRect().left), { timeout: 5000 }).toBe(0)
      const drawerWidth = await column.evaluate(el => el.getBoundingClientRect().width)
      expect(drawerWidth).toBe(draggedWidth)
      await expect.poll(() => sheet.boundingBox(), { timeout: 5000 })
        .toEqual({ x: drawerWidth, y: 0, width: 520, height: wide.height })
      expect(await sheet.evaluate(el => el.hasAttribute('inert'))).toBe(true)
      await expectPlainSidebar()
      await page.keyboard.press('Escape')
      await drawer.waitFor({ state: 'hidden' })
      await expectSheet(0, 520)
      await expect.poll(() => opener.evaluate(el => document.activeElement === el)).toBe(true)
      await page.setViewportSize(wide)
      await expectWide(draggedWidth)
      expect(await row.isVisible()).toBe(true)
      expect(tripwire).toEqual({ warnings: [], pageErrors: [] })
    } finally {
      await browser.close()
    }
  } finally {
    await scaffold.close()
  }
})
