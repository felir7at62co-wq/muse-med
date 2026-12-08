/**
 * Painted geometry from the shipped frame/sidebar and source-built Bot navigation.
 * Only roster data and row operations are synthetic; this browser lane does not certify native window chrome.
 */
import { build } from 'vite'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { initialShortcutConfig } from '@deepseek-ai/dsh-client-shortcuts/protocol'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode } from './scaffold.ts'
import { REPO_ROOT } from './support.ts'

const SOURCE = fileURLToPath(new URL('./fixtures/plugins/fixture-bot-sidebar-rail/', import.meta.url))
const ARTIFACTS = join(REPO_ROOT, '.artifacts', 'sidebar-rail')

function watchSidebarCrashes(page: Page): string[] {
  const errors: string[] = []
  // Slot supervision can replace a failed Bot entry with the native Workspace region without a pageerror.
  page.on('console', (message) => {
    if (message.text().startsWith("slot entry crashed in 'sidebar.workspaces':")) errors.push(message.text())
  })
  return errors
}

async function markPlatform(page: Page, platform: 'web' | 'darwin' | 'windows'): Promise<void> {
  await page.addInitScript(({ value, snapshot }) => {
    if (value !== 'web') {
      Object.assign(window, { dshDesktop: { protocolVersion: 1,
        keyboard: { subscribe: () => () => {}, closeWindow: async () => {} },
        shortcuts: { get: async () => ({ ...snapshot, status: 'ready' }),
          subscribe: () => () => {}, recording: async () => {},
          edit: async () => ({ status: 'not-ready', snapshot }) },
      } })
    }
    const mark = () => {
      if (value === 'darwin') document.documentElement.dataset.platform = 'darwin'
      if (value === 'windows') {
        document.documentElement.dataset.platform = 'win32'
        document.documentElement.setAttribute('data-windows-titlebar', '')
        document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
      }
    }
    if (document.documentElement === null) document.addEventListener('DOMContentLoaded', mark, { once: true })
    else mark()
  }, { value: platform, snapshot: initialShortcutConfig() })
}

async function fixturePackage(): Promise<string> {
  const target = await mkdtemp(join(tmpdir(), 'dsh-bot-rail-client-'))
  try {
    for (const name of ['package.json', 'index.js', 'cordis.patch.yml']) {
      await copyFile(join(SOURCE, name), join(target, name))
    }
    const result = await build({ configFile: false, root: SOURCE, logLevel: 'error',
      define: { 'process.env.NODE_ENV': JSON.stringify('production') },
      build: { write: false, minify: false, target: 'es2022',
        lib: { entry: join(SOURCE, 'client-entry.js'), formats: ['cjs'] },
        rollupOptions: { external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'] },
      },
    })
    if ('on' in result) throw new Error('Expected an in-memory build, not a watcher')
    const outputs = (Array.isArray(result) ? result : [result]).flatMap(bundle => bundle.output)
    const script = outputs.flatMap(output => output.type === 'chunk' ? [output.code] : []).join('\n')
    await writeFile(join(target, 'client.js'), `window.__ModuleLoader__.load({
      id: '@fixture/bot-sidebar-rail', factory: (require) => {
        const module = { exports: {} }; const exports = module.exports;
        ${script}
        return Object.defineProperty({ ...module.exports }, Symbol.toStringTag, { value: 'Module' });
      }
    });\n`)
    return target
  } catch (error) {
    await rm(target, { recursive: true, force: true })
    throw error
  }
}

const PLATFORMS = ['web', 'darwin', 'windows'] as const

async function geometry(page: Page) {
  return page.evaluate(() => {
    const shell = document.querySelector('[data-slot="sidebar"]')!.parentElement!
    const frame = shell.parentElement!
    const main = document.querySelector('[data-slot="main"]')!.parentElement!
    const column = document.querySelector('.bt-leftcol')
    const row = column?.querySelector('[data-bot-id="chief"]')
    const grip = column?.querySelector('.bt-leftcol-grip')
    const list = column?.querySelector('.bt-list')
    const inbox = column?.querySelector('.bt-ib-trigger')
    const rect = (element: Element) => {
      const box = element.getBoundingClientRect()
      const round = (value: number) => Math.round(value * 100) / 100
      return { left: round(box.left), right: round(box.right), top: round(box.top), width: round(box.width) }
    }
    const hit = (element: Element | null | undefined) => {
      if (element == null) return false
      const box = element.getBoundingClientRect()
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return target !== null && element.contains(target)
    }
    const opener = document.querySelector('.bt-title-toggle')
    const shellOpener = document.querySelector('[data-sidebar-opener]')
    const footer = [...column?.querySelectorAll('.bt-leftcol-foot-rail > button') ?? []]
    return {
      shell: rect(shell), main: rect(main), column: column ? rect(column) : null,
      mode: column?.getAttribute('data-left') ?? null, row: row ? rect(row) : null,
      gripHit: hit(grip), rowHit: hit(row), inboxHit: hit(inbox),
      footerHit: footer.length === 3 && footer.every(hit),
      listScrollable: list != null && list.scrollHeight > list.clientHeight,
      openerHit: hit(opener) || hit(shellOpener),
      viewportWidth: innerWidth, pageWidth: document.documentElement.scrollWidth,
      viewportHeight: innerHeight, pageHeight: document.documentElement.scrollHeight,
      shellCollapsed: frame.hasAttribute('data-sidebar-collapsed'),
      shellRail: frame.hasAttribute('data-sidebar-rail'),
      shellDrawer: frame.hasAttribute('data-sidebar-drawer'),
    }
  })
}

async function grabGrip(page: Page): Promise<number> {
  const grip = page.getByRole('separator', { name: 'Resize sidebar', exact: true })
  await expect.poll(async () => (await geometry(page)).gripHit).toBe(true)
  const box = await grip.boundingBox()
  if (box === null) throw new Error('Bot sidebar resize separator has no bounding box')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  return y
}

async function dragGrip(page: Page, x: number): Promise<void> {
  const y = await grabGrip(page)
  try { await page.mouse.move(x, y, { steps: 6 }) }
  finally { await page.mouse.up() }
}

async function expectDocked(page: Page, mode: 'open' | 'rail', width: number): Promise<void> {
  await expect.poll(async () => {
    const info = await geometry(page)
    return { mode: info.mode, width: info.column?.width, trackAligned: Math.abs(info.main.left - width) <= 1,
      accessible: info.gripHit && info.rowHit }
  }).toEqual({ mode, width, trackAligned: true, accessible: true })
}

async function waitForSidebar(page: Page, crashes: string[]): Promise<void> {
  await expect.poll(async () => crashes.length > 0 ? crashes : page.locator('.bt-side').isVisible(),
    { timeout: 30_000 }).toBe(true)
}

async function expectDrawerClosed(page: Page): Promise<void> {
  await expect.poll(async () => {
    const info = await geometry(page)
    return { column: info.column, mainLeft: info.main.left, mainWidth: info.main.width, openerHit: info.openerHit }
  }).toEqual({ column: null, mainLeft: 0, mainWidth: 390, openerHit: true })
  expect(await drawerOpener(page).count()).toBe(1)
}

function drawerOpener(page: Page) {
  return page.locator('.bt-title-toggle, [data-sidebar-opener]').filter({ visible: true })
}

it.each(PLATFORMS)('tracks the pointer and restores the Bot sidebar after a narrow drawer on %s', async (platform) => {
  const packageDir = await fixturePackage()
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    scaffold = await launchWebScaffold({ profile: { hmr: false, packages: [{ dir: packageDir, enabled: true }] },
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)) })
    browser = await chromium.launch()
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'no-preference' })
    try {
      await markPlatform(page, platform)
      const tripwire = watchConsole(page)
      const sidebarCrashes = watchSidebarCrashes(page)
      await page.goto(scaffold.authenticatedUrl)
      await waitForSidebar(page, sidebarCrashes)
      await expectDocked(page, 'open', 280)
      expect(await drawerOpener(page).count()).toBe(0)
      const y = await grabGrip(page)
      try {
        await page.mouse.move(320, y)
        await expectDocked(page, 'open', 320)
        await page.mouse.move(360, y)
        await expectDocked(page, 'open', 360)
      } finally { await page.mouse.up() }
      await expectDocked(page, 'open', 360)
      await dragGrip(page, 104)
      await expectDocked(page, 'rail', 88)
      expect(await drawerOpener(page).count()).toBe(0)
      await dragGrip(page, 340)
      await expectDocked(page, 'open', 340)

      await page.setViewportSize({ width: 390, height: 600 })
      await expectDrawerClosed(page)
      await drawerOpener(page).click()
      const openDrawer = page.locator('.bt-leftcol[data-left="drawer"]')
      await openDrawer.waitFor()
      const drawer = await geometry(page)
      expect(drawer.main.left).toBe(0)
      expect(drawer.main.width).toBe(390)
      expect(drawer.pageWidth).toBe(390)
      await openDrawer.locator('[data-bot-id="chief"]').click()
      expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('chief')
      await expectDrawerClosed(page)

      await drawerOpener(page).focus()
      await page.keyboard.press('Enter')
      await openDrawer.waitFor()
      await page.keyboard.press('Escape')
      await expectDrawerClosed(page)

      await page.emulateMedia({ reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 1280, height: 800 })
      await expectDocked(page, 'open', 340)
      await dragGrip(page, 100)
      await expectDocked(page, 'rail', 88)
      await dragGrip(page, 340)
      await expectDocked(page, 'open', 340)
      expect(tripwire.pageErrors).toEqual([])
      expect(tripwire.warnings).toEqual([])
      expect(sidebarCrashes).toEqual([])
    } finally { await page.close() }
  } finally {
    try { await browser?.close() }
    finally { try { await scaffold?.close() } finally { await rm(packageDir, { recursive: true, force: true }) } }
  }
})

it('keeps the Bot rail clickable and restores the classic sidebar on release', async () => {
  const packageDir = await fixturePackage()
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    scaffold = await launchWebScaffold({ profile: { hmr: false, packages: [{ dir: packageDir, enabled: true }] },
      extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)) })
    browser = await chromium.launch()
    await mkdir(ARTIFACTS, { recursive: true })
    const expected: string[] = []
    for (const platform of PLATFORMS) {
      for (const colorScheme of ['light', 'dark'] as const) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', colorScheme,
          reducedMotion: 'reduce' })
        try {
          await markPlatform(page, platform)
          const tripwire = watchConsole(page)
          const sidebarCrashes = watchSidebarCrashes(page)
          await page.goto(scaffold.authenticatedUrl)
          await waitForSidebar(page, sidebarCrashes)
          await expectDocked(page, 'open', 280)
          await page.locator('.bt-side-top .bt-ib-trigger').click()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('inbox')
          await dragGrip(page, 100)
          await expectDocked(page, 'rail', 88)
          const wide = await geometry(page)
          const railRight = wide.column!.right
          expect(Math.abs(wide.main.left - railRight)).toBeLessThanOrEqual(1)
          expect(wide.shellCollapsed).toBe(true)
          expect(wide.shell.width).toBeLessThanOrEqual(1)
          expect(wide.shellRail).toBe(false)
          expect(wide.openerHit).toBe(false)
          expect(wide.inboxHit && wide.footerHit && wide.listScrollable).toBe(true)
          expect(wide.row!.top).toBeGreaterThanOrEqual(platform === 'web' ? 0 : 40)
          expect(wide.row!.left).toBeGreaterThanOrEqual(wide.column!.left)
          expect(wide.row!.right).toBeLessThanOrEqual(wide.column!.right)
          expect(wide.pageWidth).toBe(wide.viewportWidth)
          expect(wide.pageHeight).toBe(wide.viewportHeight)
          await page.locator('.bt-rail [data-bot-id="chief"]').click()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('chief')
          await page.locator('.bt-leftcol-foot-rail .bt-ib-trigger').click()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('inbox')
          await page.screenshot({ path: join(ARTIFACTS, `${platform}-${colorScheme}-collapsed.png`) })
          const scrollTop = await page.locator('.bt-rail .bt-list').evaluate((element) => {
            element.scrollTop = element.scrollHeight
            return element.scrollTop
          })
          expect(scrollTop).toBeGreaterThan(0)

          await page.setViewportSize({ width: 390, height: 600 })
          await expectDrawerClosed(page)
          const narrow = await geometry(page)
          await page.setViewportSize({ width: 1280, height: 800 })
          await expectDocked(page, 'rail', 88)
          await page.getByRole('button', { name: 'Leave fixture Bot mode' }).click()
          await expect.poll(async () => {
            const info = await geometry(page)
            const classicWidth = platform === 'web' ? 56 : 0
            return info.column === null && !info.shellDrawer && info.shellCollapsed && info.shellRail === (platform === 'web')
              && Math.abs(info.shell.width - classicWidth) <= 1 && Math.abs(info.main.left - info.shell.right) <= 1
              && info.pageWidth === info.viewportWidth
          }).toBe(true)
          const restored = await geometry(page)
          const classicToggle = platform === 'darwin' ? '[data-sidebar-opener]' : '[data-sidebar-toggle]'
          const classicOpener = page.getByRole('button', { name: 'Open sidebar', exact: true }).and(page.locator(classicToggle))
          await classicOpener.click()
          await expect.poll(async () => {
            const info = await geometry(page)
            return !info.shellCollapsed && info.shell.width > 56 && Math.abs(info.main.left - info.shell.right) <= 1
          }).toBe(true)
          const classicOpen = await geometry(page)
          await page.getByRole('button', { name: 'Restore fixture Bot mode' }).click()
          await expectDocked(page, 'rail', 88)
          // The web seam can differ by one CSS pixel within the alignment asserted above.
          const alignedWide = { ...wide, main: { ...wide.main, left: railRight, width: wide.main.right - railRight } }
          expected.push(`${platform}/${colorScheme}: ${JSON.stringify({ wide: alignedWide, narrow, restored, classicOpen })}`)
          expect(tripwire.pageErrors).toEqual([])
          expect(tripwire.warnings).toEqual([])
          expect(sidebarCrashes).toEqual([])
        } catch (error) {
          try { await page.screenshot({ path: join(ARTIFACTS, `${platform}-${colorScheme}-failure.png`) }) }
          catch (screenshotError) {
            // Optional diagnostics must preserve the original assertion failure.
            void screenshotError
          }
          throw error
        } finally { await page.close() }
      }
    }
    await compareOrRefreshGolden(fileURLToPath(new URL('./expected/bot-sidebar-rail/geometry.expected.md', import.meta.url)),
      expected.join('\n'), webSnapshotMode())
  } finally {
    try { await browser?.close() }
    finally { try { await scaffold?.close() } finally { await rm(packageDir, { recursive: true, force: true }) } }
  }
})
