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

async function geometry(page: Page) {
  return page.evaluate(() => {
    const column = document.querySelector<HTMLElement>('.bt-leftcol')
    const native = document.querySelector('[data-slot="sidebar"]')!.parentElement!
    const center = document.querySelector('[class*="_centerCol"]')!
    const mainBot = column?.querySelector('[data-bot-id="chief"]')
    const list = column?.querySelector('.bt-list')
    const rect = (element: Element | null | undefined) => {
      if (!element) return null
      const box = element.getBoundingClientRect()
      return { left: Math.round(box.left), width: Math.round(box.width) }
    }
    const hit = (element: Element | null | undefined) => {
      if (!element) return false
      const box = element.getBoundingClientRect()
      const target = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return target !== null && element.contains(target)
    }
    return {
      mode: column?.dataset.left ?? 'hidden',
      column: rect(column), center: rect(center), native: rect(native),
      leaving: column?.hasAttribute('data-leaving') ?? false,
      botHit: hit(mainBot), listScrollable: list ? list.scrollHeight > list.clientHeight : false,
      viewportWidth: innerWidth, pageWidth: document.documentElement.scrollWidth,
    }
  })
}

async function sidebarToggle(page: Page) {
  const contributed = page.locator('.bt-leftcol button.bt-side-collapse, button.bt-title-toggle')
  const native = page.getByRole('button', { name: /^(Open|Expand|Collapse) sidebar$/u })
  for (const group of [contributed, native]) {
    const candidates = group.filter({ visible: true })
    const count = await candidates.count()
    for (let index = 0; index < count; index++) {
      const candidate = candidates.nth(index)
      if (await candidate.evaluate((button) => {
        const rect = button.getBoundingClientRect()
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        return hit !== null && button.contains(hit)
      })) return candidate
    }
  }
  throw new Error('The visible Bot sidebar toggle is unreachable')
}

async function waitForColumn(page: Page, mode: 'open' | 'rail' | 'drawer', width: number, centerLeft = width): Promise<void> {
  await expect.poll(async () => {
    const info = await geometry(page)
    return {
      mode: info.mode, column: info.column, leaving: info.leaving,
      centerOffset: Math.abs((info.center?.left ?? -1) - centerLeft) <= 1,
    }
  }, { timeout: 10_000 }).toEqual({ mode, column: { left: 0, width }, centerOffset: true, leaving: false })
}

async function dragColumn(page: Page, x: number): Promise<void> {
  const grip = page.getByRole('separator', { name: 'Resize sidebar', exact: true })
  const box = await grip.boundingBox()
  if (box === null) throw new Error('Bot sidebar resize grip is unavailable')
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width / 2, y)
  await page.mouse.down()
  await page.mouse.move(x, y, { steps: 8 })
  await page.mouse.up()
}

/** Read the Bot column's painted slide between the open and hidden states. */
async function paintedHide(page: Page): Promise<{ left: number; width: number }[]> {
  const toggle = await sidebarToggle(page)
  return await toggle.evaluate(async (button) => {
    const column = document.querySelector<HTMLElement>('.bt-leftcol')!
    const frames: { left: number; width: number }[] = []
    const start = performance.now()
    if (!(button instanceof HTMLButtonElement)) throw new Error('The Bot sidebar toggle is not a button')
    button.click()
    await new Promise<void>((resolve, reject) => {
      const paint = (now: number) => {
        if (!column.isConnected) { resolve(); return }
        const rect = column.getBoundingClientRect()
        frames.push({ left: rect.left, width: rect.width })
        if (now - start > 3500) { reject(new Error('Bot sidebar remained mounted after closing')); return }
        requestAnimationFrame(paint)
      }
      requestAnimationFrame(paint)
    })
    return frames
  })
}

it.each(['web', 'darwin', 'windows'] as const)(
  'slides the Bot sidebar away and restores an accessible opener on %s', async (platform) => {
    const packageDir = await fixturePackage()
    let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
    try {
      scaffold = await launchWebScaffold({ profile: { hmr: false, packages: [{ dir: packageDir, enabled: true }] } })
      browser = await chromium.launch()
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US', reducedMotion: 'no-preference' })
      try {
        await markPlatform(page, platform)
        const tripwire = watchConsole(page)
        const sidebarCrashes = watchSidebarCrashes(page)
        await page.goto(scaffold.authenticatedUrl)
        await page.locator('.bt-leftcol').waitFor()
        await waitForColumn(page, 'open', 280)
        await expect.poll(() => page.locator('.bt-leftcol').evaluate(column =>
          column.getAnimations().every(animation => animation.playState !== 'running'))).toBe(true)
        const frames = await paintedHide(page)
        expect(frames.some(frame => frame.left < -1 && frame.left > -frame.width + 1), JSON.stringify(frames.slice(0, 10))).toBe(true)
        const hidden = await geometry(page)
        expect(hidden.column).toBeNull()
        expect(Math.abs(hidden.center?.left ?? -2)).toBeLessThanOrEqual(1)
        await (await sidebarToggle(page)).click()
        await waitForColumn(page, 'open', 280)
        expect((await geometry(page)).botHit).toBe(true)
        expect(tripwire.pageErrors).toEqual([])
        expect(tripwire.warnings).toEqual([])
        expect(sidebarCrashes).toEqual([])
      } finally { await page.close() }
    } finally {
      try { await browser?.close() }
      finally { try { await scaffold?.close() } finally { await rm(packageDir, { recursive: true, force: true }) } }
    }
  },
)

it('paints the avatar rail and its drawer at narrow widths and releases the Bot frame in classic mode', async () => {
  const packageDir = await fixturePackage()
  let scaffold: Awaited<ReturnType<typeof launchWebScaffold>> | undefined
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined
  try {
    scaffold = await launchWebScaffold({ profile: { hmr: false, packages: [{ dir: packageDir, enabled: true }] } })
    browser = await chromium.launch()
    await mkdir(ARTIFACTS, { recursive: true })
    const expected: string[] = []
    for (const platform of ['web', 'darwin', 'windows'] as const) {
      for (const colorScheme of ['light', 'dark'] as const) {
        const page = await browser.newPage({
          viewport: { width: 1280, height: 800 }, locale: 'en-US', colorScheme, reducedMotion: 'reduce', hasTouch: true,
        })
        try {
          await markPlatform(page, platform)
          const tripwire = watchConsole(page)
          const sidebarCrashes = watchSidebarCrashes(page)
          await page.goto(scaffold.authenticatedUrl)
          await page.locator('.bt-leftcol').waitFor()
          await waitForColumn(page, 'open', 280)
          const wide = await geometry(page)
          expect(wide.botHit).toBe(true)
          expect(wide.native?.width ?? 2).toBeLessThanOrEqual(1)
          expect(wide.pageWidth).toBe(wide.viewportWidth)
          await page.getByRole('button', { name: 'New production conversation', exact: true }).click()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('production')
          await page.locator('.bt-leftcol [data-bot-id="chief"]').click()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('chief')
          await waitForColumn(page, 'open', 280)

          await page.setViewportSize({ width: 390, height: 600 })
          await waitForColumn(page, 'rail', 88)
          const narrow = await geometry(page)
          expect(narrow.botHit).toBe(true)
          expect(narrow.listScrollable).toBe(true)
          expect(narrow.pageWidth).toBe(narrow.viewportWidth)
          await page.getByRole('button', { name: 'New production conversation', exact: true }).tap()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('production')
          await page.screenshot({ path: join(ARTIFACTS, `${platform}-${colorScheme}-rail.png`) })

          await dragColumn(page, 300)
          await waitForColumn(page, 'drawer', 300, 88)
          const drawer = await geometry(page)
          await page.locator('.bt-leftcol[data-left="drawer"] [data-bot-id="writer-23"]').tap()
          expect(await page.locator('html').getAttribute('data-fixture-bot-selected')).toBe('writer-23')
          await waitForColumn(page, 'rail', 88)

          await page.getByRole('button', { name: 'Leave fixture Bot mode', exact: true }).click()
          await page.locator('.bt-leftcol').waitFor({ state: 'detached' })
          await expect.poll(async () => (await geometry(page)).center?.left ?? -1).toBe(0)
          const classic = await geometry(page)
          expect(classic.pageWidth).toBe(classic.viewportWidth)

          await page.setViewportSize({ width: 1280, height: 800 })
          await page.getByRole('button', { name: 'Restore fixture Bot mode', exact: true }).click()
          await waitForColumn(page, 'open', 300)
          expect(tripwire.pageErrors).toEqual([])
          expect(tripwire.warnings).toEqual([])
          expect(sidebarCrashes).toEqual([])
          const readable = ({ mode, column, viewportWidth }: Awaited<ReturnType<typeof geometry>>) => ({ mode, column, viewportWidth })
          const views = { wide: readable(wide), narrow: readable(narrow), drawer: readable(drawer), classic: readable(classic) }
          expected.push(`${platform}/${colorScheme}: ${JSON.stringify(views)}`)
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
