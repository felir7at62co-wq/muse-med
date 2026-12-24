// Shared plumbing for the web smoke tests (dist location, free port, failure shots).
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8 } from 'fflate'
import type { Browser, Locator, Page } from 'playwright'
import { expect, vi, type MockInstance } from 'vitest'
import type { RegionRect } from '@deepseek-ai/dsh-client-web/src/window-drag/regions.ts'

/** The built page under test; `pnpm run test:web` rebuilds it before running. */
export const DIST_INDEX = fileURLToPath(new URL('../dist/index.html', import.meta.url))

export const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url))

/** A visible control, including controls that declare no native window region. */
interface WindowControlBox extends Omit<RegionRect, 'draggable'> {
  /** Sample points where the browser hit test reaches this control or its content. */
  readonly hits: readonly (readonly [number, number])[]
}

/** Native region owners and optional control probes from one browser evaluation. */
export interface CollectedWindowSurface {
  readonly regions: readonly RegionRect[]
  /** Empty when no control probe was requested. */
  readonly controls: readonly WindowControlBox[]
}

/** Controls to probe alongside the native region owners. */
interface WindowControlProbe {
  readonly selector: string
  /** Containers whose nested drag rows own their pixels independently of the container. */
  readonly containersWithDragRows: string
}

/**
 * Collect visible native window regions in DOM order and optionally probe controls in the same frame.
 * Controls with computed `none` contribute no native rectangle but still receive hit-test probes.
 * @param page - Page whose current layout is sampled.
 * @param controlProbe - Control selectors; omit when only native regions are needed.
 * @returns Native regions with unclipped bounds and independently sampled controls.
 */
export async function collectWindowSurface(page: Page, controlProbe?: WindowControlProbe): Promise<CollectedWindowSurface> {
  return page.evaluate((probe) => {
    const regions: RegionRect[] = []
    const controls: WindowControlBox[] = []
    for (const element of document.querySelectorAll('*')) {
      const style = getComputedStyle(element)
      const region = style.getPropertyValue('-webkit-app-region')
      if (style.visibility === 'hidden' || style.display === 'none') continue
      const rect = element.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) continue
      const box = { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      if (region === 'drag' || region === 'no-drag') regions.push({ ...box, draggable: region === 'drag' })
      if (probe === undefined || !element.matches(probe.selector)) continue
      const insetX = Math.min(2, rect.width / 4)
      const insetY = Math.min(2, rect.height / 4)
      const samples: [number, number][] = [
        [rect.x + rect.width / 2, rect.y + rect.height / 2],
        [rect.x + insetX, rect.y + insetY],
        [rect.x + rect.width - insetX, rect.y + insetY],
        [rect.x + insetX, rect.y + rect.height - insetY],
        [rect.x + rect.width - insetX, rect.y + rect.height - insetY],
      ]
      const hits = samples.filter(([x, y]) => {
        const top = document.elementFromPoint(x, y)
        const strip = top?.closest('[data-window-drag]')
        if (element.matches(probe.containersWithDragRows) && strip != null && element.contains(strip)) return false
        return top !== null && (top === element || element.contains(top))
      })
      controls.push({ ...box, hits })
    }
    return { regions, controls }
  }, controlProbe)
}

/**
 * Read the `meta.description` an experimental bundle's plugin page shows for one locale.
 * @param bundle - Package directory under `packages/experimental`.
 * @param locale - Locale resource name, such as `en` or `zh`.
 * @returns The description text from `locale/<locale>.json`.
 */
export function experimentalBundleDescription(bundle: string, locale: string): string {
  const resource = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/experimental', bundle, 'locale', `${locale}.json`), 'utf8')) as { meta: { description: string } }
  return resource.meta.description
}

const installationRequire = createRequire(join(REPO_ROOT, 'apps/cli/package.json'))

/**
 * Check the shared warning title, theme color, and compact body alignment.
 * @param dialog - visible warning dialog under test.
 */
export async function assertWarningDialogLayout(dialog: Locator): Promise<void> {
  const layout = await dialog.evaluate((element) => {
    const title = element.querySelector('h2')!
    const icon = title.querySelector('svg')!
    const paragraph = element.querySelector('p')!
    const titleRect = title.getBoundingClientRect()
    const bodyRect = paragraph.getBoundingClientRect()
    const color = getComputedStyle(icon).color
    const previous = icon.style.color
    icon.style.color = 'var(--dsw-alias-state-warn-primary)'
    const warningColor = getComputedStyle(icon).color
    icon.style.color = previous
    return {
      decorative: icon.getAttribute('aria-hidden'),
      matchesWarningColor: color === warningColor,
      leftGap: Math.abs(bodyRect.left - titleRect.left),
      topGap: bodyRect.top - titleRect.bottom,
    }
  })
  expect(layout.decorative).toBe('true')
  expect(layout.matchesWarningColor).toBe(true)
  expect(layout.leftGap).toBeLessThan(1)
  expect(layout.topGap).toBeGreaterThanOrEqual(0)
  expect(layout.topGap).toBeLessThanOrEqual(16)
}

/**
 * The built copy of a workspace package, as the dsh installation resolves it.
 * The Host plugins a scaffold profile loads run from built packages through
 * Node's own loader; a scaffold call that must share their module state
 * (app-boot keeps the root Include it mounted per context) has to run that
 * same copy, not the source a bare import gets through the tsconfig paths,
 * and not the test runner's own inlined copy of the built file either.
 * `require` of an ES module goes through Node's loader and shares its
 * module map with the plugins' imports; it needs a graph without top-level
 * await, which the built Host packages keep.
 * @param name - the workspace package name.
 * @returns the package's built module namespace, for the caller to type as the package's own.
 */
export function requireBuilt(name: string): unknown {
  return installationRequire(name)
}

/**
 * Browser language a page must advertise to boot into the product's Chinese
 * surface: with no stored preference the client derives its initial locale
 * from the browser, and Playwright's default browser asks for English.
 */
export const ZH_BROWSER_LOCALE = 'zh-CN'

/** Same-day anchor for seeded event times and the Asia/Shanghai browser clock. */
export const WEB_FIXTURE_TIME = Date.parse('2026-01-15T12:00:00+08:00')

/**
 * Budget for a plugin-manager switch to republish its state after a click: the
 * click starts a Host profile write, and the store's follow-up `load()` re-reads
 * its inventory before the switch shows the new value. That chain measured
 * 0.5-0.8 s on an idle host and 2.0-4.8 s across 32 samples in a 16-worker lane,
 * so Vitest's 1-second `expect.poll` default expires first.
 */
export const PLUGIN_TOGGLE_SETTLE_MS = 10_000

/**
 * Pin the Host clock to the shared fixture day for one scenario suite.
 *
 * A rendered message clock gains a `clock.md` / `clock.ymd` date prefix as soon
 * as the message's local day differs from the renderer's, so a scenario whose
 * message times are stamped by the Host wall clock — a live composer send, or a
 * seed anchored from `Date.now()` — renders a different aria line once the run
 * spans `Asia/Shanghai` midnight. Reading the fixture day on both clocks makes
 * that calendar fact part of the scenario rather than of the run.
 *
 * The pinned clock advances with real elapsed time, so turn deadlines, session
 * ordering, and durations keep running.
 * @param sharedOrigin - optional native `performance.timeOrigin + performance.now()`
 * anchor shared with a browser; without it, this call starts its own fixture clock.
 * @returns the installed `Date.now` spy, restored by the caller in teardown.
 */
export function pinHostClock(sharedOrigin?: number): MockInstance<typeof Date.now> {
  if (sharedOrigin !== undefined) {
    return vi.spyOn(Date, 'now').mockImplementation(() =>
      WEB_FIXTURE_TIME + Math.floor(performance.timeOrigin + performance.now() - sharedOrigin))
  }
  const startedAt = performance.now()
  return vi.spyOn(Date, 'now').mockImplementation(() =>
    WEB_FIXTURE_TIME + Math.floor(performance.now() - startedAt))
}

/**
 * Pin a scenario page's calendar to the shared fixture day, advancing with real
 * time. Pair it with {@link pinHostClock} for a scenario that stamps its own
 * message times, and with `seedSession`'s `createdAt` for a seeded one.
 *
 * Only Date reads are offset. Native performance, timers, and animation frames
 * keep running even when the Host's Date.now is also pinned; Playwright's full
 * clock derives timer history from that Host clock and cannot provide this isolation.
 * @param page - page whose clock is pinned.
 * @param sharedOrigin - optional native epoch anchor shared with the Host; it
 * preserves elapsed time across reloads. Without it, each document starts its own clock.
 * @returns the disposer that restores the current document's native Date. Page
 * closure releases the navigation initializer; call the disposer in teardown.
 */
export async function pinBrowserClock(page: Page, sharedOrigin?: number): Promise<() => Promise<void>> {
  const install = ({ time, origin }: { time: number; origin?: number }): void => {
    const state = globalThis as typeof globalThis & { __dshFixtureNativeDate?: DateConstructor }
    if (state.__dshFixtureNativeDate !== undefined) return
    const NativeDate = Date
    state.__dshFixtureNativeDate = NativeDate
    const startedAt = performance.now()
    const now = origin === undefined
      ? (): number => time + Math.floor(performance.now() - startedAt)
      : (): number => time + Math.floor(performance.timeOrigin + performance.now() - origin)
    globalThis.Date = new Proxy(NativeDate, {
      construct: (target, args, newTarget) => Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as Date,
      apply: () => new NativeDate(now()).toString(),
      get: (target, key, receiver) => {
        if (key === 'now') return now
        const value: unknown = Reflect.get(target, key, receiver)
        return value
      },
    })
  }
  const clock = { time: WEB_FIXTURE_TIME, ...sharedOrigin === undefined ? {} : { origin: sharedOrigin } }
  await page.addInitScript(install, clock)
  await page.evaluate(install, clock)
  return async () => {
    if (page.isClosed()) return
    try {
      await page.evaluate(() => {
        const state = globalThis as typeof globalThis & { __dshFixtureNativeDate?: DateConstructor }
        if (state.__dshFixtureNativeDate === undefined) return
        globalThis.Date = state.__dshFixtureNativeDate
        delete state.__dshFixtureNativeDate
      })
    } catch (error) {
      // Browser closure can race teardown's Date restoration.
      if (!page.isClosed()) throw error
    }
  }
}

/**
 * Open the standard browser-test page advertising English before client boot.
 * This keeps role locators and goldens deterministic while leaving the Host
 * settings document free to override the provisional browser-derived locale;
 * scenarios asserting the Chinese surface advertise
 * {@link ZH_BROWSER_LOCALE} instead. The context uses Asia/Shanghai to preserve
 * the recorded Web user-source timezone independently of the host timezone.
 * @param browser - Playwright browser owning the page.
 * @param height - Viewport height; width is fixed to the lane baseline.
 * @returns the initialized page.
 */
export async function newEnglishPage(browser: Browser, height = 1000): Promise<Page> {
  return await browser.newPage({ viewport: { width: 1680, height }, locale: 'en-US', timezoneId: 'Asia/Shanghai' })
}

/**
 * Scroll a locator whose rendered element can be replaced during layout.
 * @param target - locator resolved again when its previous element detached.
 */
export async function scrollIntoView(target: Locator): Promise<void> {
  await expect.poll(() => target.evaluate((element) => {
    if (!element.isConnected) return false
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return true
  }), { timeout: 10_000 }).toBe(true)
}

/**
 * Expand every eligible Turn process and secondary group so a Tool-focused
 * scenario can exercise the original row contract beneath product-default
 * compact Chat presentation.
 * @param page - page containing the Chat view.
 */
export async function expandTurnProcesses(page: Page): Promise<void> {
  const controls = page.locator('[data-turn-process], [data-process-activity]')
  await controls.first().waitFor({ state: 'visible', timeout: 10_000 })
  const count = await controls.count()
  for (let index = 0; index < count; index++) {
    const control = controls.nth(index)
    if (await control.isVisible() && await control.getAttribute('aria-expanded') === 'false') await control.click()
  }
}

/**
 * Expand the settled Turn process and secondary group containing a hidden descendant.
 * @param page - page containing the Chat view.
 * @param target - descendant whose outer process disclosures should open.
 */
export async function expandOwningTurnProcess(page: Page, target: Locator): Promise<void> {
  if (await target.isVisible()) return
  const turn = await target.evaluate(element => element.closest<HTMLElement>('[data-chat-turn]')?.dataset.chatTurn)
  if (turn !== undefined) {
    const control = page.locator(`[data-turn-process="${turn}"]`)
    if (await control.count() > 0) {
      await control.waitFor({ state: 'visible', timeout: 10_000 })
      if (await control.getAttribute('aria-expanded') === 'false') await control.click()
    }
  }
  const group = target.locator('xpath=ancestor::*[@data-chat-group-key][1]')
  const header = group.locator('[data-process-activity]').first()
  if (await header.isVisible() && await header.getAttribute('aria-expanded') === 'false') await header.click()
}

/** Fail loud on a stale checkout instead of testing yesterday's bundle. */
export function requireDist(): void {
  if (!existsSync(DIST_INDEX)) {
    throw new Error('web app dist not built — run `pnpm run build` from the repository root (`pnpm run test:web` does this first)')
  }
}

/** OS-assigned free port, released before use (the spawned `dsh web` needs a concrete --port). */
export function probeFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      if (address === null || typeof address === 'string') {
        probe.close(() => { reject(new Error('port probe returned no address')) })
        return
      }
      probe.close(() => { resolvePort(address.port) })
    })
  })
}

/**
 * Open collapsed mobile navigation before using a sidebar action.
 * @param page - browser page with the mounted sidebar.
 * @param locale - current UI language.
 */
export async function revealNavigationDrawer(page: Page, locale: 'en' | 'zh' | 'ja'): Promise<void> {
  const drawer = await page.evaluate(() => window.innerWidth < 768
    && !document.documentElement.hasAttribute('data-windows-titlebar'))
  await page.waitForFunction(expected => Boolean(document.querySelector('[data-sidebar-drawer]')) === expected, drawer)
  const closed = page.locator('[data-sidebar-drawer][data-sidebar-collapsed]')
  if (await closed.count() === 0) return
  await page.locator('[data-shell-leading]').getByRole('button', {
    name: { en: 'Open sidebar', zh: '打开侧边栏', ja: 'サイドバーを開く' }[locale], exact: true,
  }).click()
  await closed.waitFor({ state: 'detached' })
}

/**
 * Drive the hero's workspace picker through the composed directory dialog
 * until the live composer unlocks. A fresh world has no Workspace, so the boot
 * lands in the Workspace-trigger view state (startup auto-selection has nothing to
 * select); every scenario that types into the composer must connect one
 * first. With nothing to list, activating the composer surface raises the dialog directly —
 * adding a workspace is the picker's only entry. The directory is staged here
 * and adopted through the path editor, which is idempotent across the repeated
 * connects a scenario may make; creating a folder from inside the dialog (the
 * product's other half of the same route) is covered by
 * workspace-management.e2e.ts. The default name 'workspace' keeps the session
 * header cwd at <root>/workspace, the materialization proof several scenarios
 * assert.
 * @param page - the page under test.
 * @param root - host directory the workspace folder is staged in (the scaffold's `workspaceCwd`).
 * @param name - folder name staged and adopted as the workspace.
 */
export async function connectFreshWorkspace(page: Page, root: string, name = 'workspace'): Promise<void> {
  mkdirSync(join(root, name), { recursive: true })
  await revealNavigationDrawer(page, 'en')
  await page.getByRole('button', { name: 'Add workspace', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Select Workspace Directory' })
  await dialog.waitFor({ timeout: 10_000 })
  await dialog.getByRole('button', { name: 'Edit path' }).click()
  const pathInput = dialog.getByRole('textbox', { name: 'Edit path' })
  await pathInput.fill(join(root, name))
  await pathInput.press('Enter')
  await dialog.getByRole('button', { name: 'Open', exact: true }).click()
  // The pick connected the workspace: the blank session's live composer
  // replaces the locked placeholder and enables.
  await page.locator('[data-composer-input][contenteditable="true"][data-placeholder="Describe what you want to build, / commands, @ files or sessions"]')
    .waitFor({ timeout: 15_000 })
}

/**
 * {@link connectFreshWorkspace} over a page that advertises
 * {@link ZH_BROWSER_LOCALE}: the English helper's anchors assume the locale
 * most other scenarios boot, so a scenario that deliberately keeps zh needs
 * the localized picker copy.
 * @param page - the browser page under test.
 * @param root - workspace parent directory.
 * @param name - directory created under `root` and connected.
 * @param modelAvailable - require an editable composer when the selected model is available.
 */
export async function connectFreshWorkspaceZh(page: Page, root: string, name = 'workspace', modelAvailable = true): Promise<void> {
  mkdirSync(join(root, name), { recursive: true })
  await revealNavigationDrawer(page, 'zh')
  await page.getByRole('button', { name: '添加工作区', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '选择工作区目录' })
  await dialog.waitFor({ timeout: 10_000 })
  await dialog.getByRole('button', { name: '编辑路径' }).click()
  const pathInput = dialog.getByRole('textbox', { name: '编辑路径' })
  await pathInput.fill(join(root, name))
  await pathInput.press('Enter')
  await dialog.getByRole('button', { name: '打开', exact: true }).click()
  const editable = modelAvailable ? '[contenteditable="true"]' : ''
  await page.locator(`[data-composer-input]${editable}[data-placeholder="描述你想要构建的内容, / 调用指令, @ 文件或对话"]`)
    .waitFor({ timeout: 15_000 })
}

/**
 * Replace the composer draft through per-key gestures. `fill()` issues
 * select-all and insertText inside one task; directly after a trigger-menu or
 * chip interaction Lexical's internal selection has not yet absorbed the DOM
 * selection, and the batched edit lands on a null selection and is silently
 * dropped, leaving the previous draft in place. Real keystrokes leave room for
 * `selectionchange` between keys, which is also what a user's typing does.
 *
 * Waits for the surface to be editable first. While the input machine is
 * adjudicating or submitting a send — and in every locked state (removed
 * session, no workspace, an owner block) — the composer renders read-only
 * with `contenteditable="false"` on the same element. `fill()` throws
 * immediately on that element, and `isEnabled()` reports `true` for a
 * `<div>` regardless of the attribute — so a gesture directly after a
 * submit must gate on the attribute, not on enablement. A running turn by
 * itself keeps the composer editable (that is what queueing types into).
 * @param page - the page under test.
 * @param input - the `[data-composer-input]` surface locator.
 * @param text - the replacement draft; `''` clears the draft. Must not
 * contain a newline: typed Enter submits the composer.
 */
export async function writeComposerDraft(
  page: Page,
  input: ReturnType<Page['locator']>,
  text: string,
): Promise<void> {
  await input.and(page.locator('[contenteditable="true"]')).waitFor({ timeout: 15_000 })
  await input.click()
  await page.keyboard.press('ControlOrMeta+A')
  if (text === '') await page.keyboard.press('Backspace')
  else await page.keyboard.type(text)
}

/** Failure evidence goes to the gitignored .artifacts/ (repo convention). */
export async function saveFailureShot(page: Page, name: string): Promise<void> {
  const dir = fileURLToPath(new URL('../../../.artifacts', import.meta.url))
  mkdirSync(dir, { recursive: true })
  try {
    await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true })
  } catch {
    // Best-effort evidence: a dead page/browser at failure time must not mask the real assertion error.
  }
}

/**
 * Assert a visible tooltip paints above the element a user would read through
 * it, at the bubble's center and bottom edge. The bubble ignores pointer events
 * by design, so the measurement enables them for its own duration; each probe
 * reports the bubble or the covering element, so a failure names its cover.
 * @param tooltip - locator for the visible `[role="tooltip"]` bubble.
 */
export async function expectTooltipOnTop(tooltip: Locator): Promise<void> {
  const probes = await tooltip.evaluate((bubble) => {
    const rect = bubble.getBoundingClientRect()
    const previous = bubble.style.pointerEvents
    bubble.style.pointerEvents = 'auto'
    const probe = (y: number): string => {
      const hit = document.elementFromPoint(rect.left + rect.width / 2, y)
      if (hit === null) return 'none'
      return bubble.contains(hit) ? 'tooltip' : `${hit.tagName}.${hit.classList.value}`.slice(0, 120)
    }
    const probes = { center: probe(rect.top + rect.height / 2), bottom: probe(rect.bottom - 1) }
    bubble.style.pointerEvents = previous
    return probes
  })
  expect(probes).toEqual({ center: 'tooltip', bottom: 'tooltip' })
}

/**
 * The conversation engine's Context key format, restated here rather than
 * imported: these specs live in the Host compiler aggregate, which must not
 * reach the Client plane. The engine's own copy is
 * `conversationContextKey` in ui-conversation; a drift between them makes
 * the key miss its rendered node, so the assertion fails loudly.
 * @param kind - Definition kind.
 * @param id - Definition-local business identity.
 * @returns the engine-owned Context key.
 */
export function conversationContextKey(kind: string, id: string): string {
  return `${kind.length}:${kind}${id}`
}

/** Locate the current Settings entry without assuming an account menu is mounted.
 * @param page - browser page with the mounted sidebar.
 * @param locale - current UI language.
 * @returns The registered account-menu trigger or the direct Settings button.
 */
export function settingsLauncher(page: Page, locale: 'en' | 'zh' | 'ja'): Locator {
  const labels = { en: ['Account menu', 'Settings'], zh: ['账号菜单', '设置'], ja: ['アカウントメニュー', '設定'] } as const
  const account = page.getByRole('button', {
    name: labels[locale][0], exact: true, includeHidden: true,
  })
  const settings = page.getByRole('button', {
    name: labels[locale][1], exact: true, includeHidden: true,
  })
  return account.or(settings)
}

/** Open Settings through the registered sidebar launcher.
 * @param page - browser page with the mounted sidebar.
 * @param locale - current UI language.
 */
export async function openSettings(page: Page, locale: 'en' | 'zh' | 'ja'): Promise<void> {
  const labels = { en: ['Account menu', 'Settings'], zh: ['账号菜单', '设置'], ja: ['アカウントメニュー', '設定'] } as const
  const account = page.getByRole('button', { name: labels[locale][0], exact: true, includeHidden: true })
  const trigger = settingsLauncher(page, locale)
  await trigger.waitFor({ state: 'attached' })
  await revealNavigationDrawer(page, locale)
  if (!await trigger.isVisible()) {
    await page.getByRole('button', { name: { en: 'Open sidebar', zh: '打开侧边栏', ja: 'サイドバーを開く' }[locale], exact: true }).click()
  }
  await trigger.click()
  if (await account.count() > 0) {
    await page.getByRole('menuitem', { name: labels[locale][1], exact: true }).click()
  }
}

const TIMING_REPORT_FILE = 'turn-phases.json'
const counters = [
  'completedMessages', 'interruptedOrFailedAttempts', 'timeoutAttempts', 'timeoutBeforeContent', 'timeoutAfterContent',
  'timeoutContentUnknown', 'attemptsMissingStream', 'failedCompactions',
] as const
const durations = [
  'contextToFirstStreamMs', 'remainingStreamMs', 'attemptMs', 'timeoutMs', 'toolUnionMs',
  'askUserQuestionUnionMs', 'compactionUnionMs',
] as const
const turnFields = [...counters, ...durations, 'aborted'].sort()

interface TurnCounts {
  completedMessages: number
  interruptedOrFailedAttempts: number
  aborted: boolean | null
}

type TurnTiming = TurnCounts & Record<typeof counters[number], number> & Record<typeof durations[number], number | null>

function turnCounts(content: string): TurnCounts[] {
  const turns: TurnCounts[] = []
  let current: TurnCounts | undefined
  for (const line of content.split('\n')) {
    if (line.trim() === '') continue
    const event = JSON.parse(line) as { type: string; data?: { reason?: { kind?: string }; interrupted?: boolean } }
    if (event.type === 'turn/start') {
      current = { completedMessages: 0, interruptedOrFailedAttempts: 0, aborted: null }
      turns.push(current)
    } else if (current !== undefined) {
      if (event.type === 'turn/end') {
        const kind = event.data?.reason?.kind
        current.aborted = kind === undefined ? null : kind === 'aborted'
        current = undefined
      } else if (event.type === 'assistant/attempt' || (event.type === 'assistant/message' && event.data?.interrupted === true)) {
        current.interruptedOrFailedAttempts++
      } else if (event.type === 'assistant/message') {
        current.completedMessages++
      }
    }
  }
  return turns
}

/** Validate a timed export of a single Session without attachments and return its root log.
 * @param files - Every unpacked ZIP entry from the download.
 * @param version - The current Session log format version.
 * @returns Verbatim root log content.
 */
export function readTimedSessionExport(files: Record<string, Uint8Array>, version: number): string {
  const logFile = `session.v${version}.jsonl`
  expect(Object.keys(files).sort()).toEqual([logFile, TIMING_REPORT_FILE])
  const log = files[logFile]
  const timings = files[TIMING_REPORT_FILE]
  if (log === undefined || timings === undefined) throw new Error('Session ZIP is missing its log or timing report')
  const content = strFromU8(log)
  const { turns, ...metadata } = JSON.parse(strFromU8(timings)) as { turns: TurnTiming[] }
  expect(metadata).toEqual({
    independentOverlappingMetrics: true,
    firstStreamIsNotVisibleTextOrServerLatency: true,
    askUserQuestionIncludesToolOverhead: true,
  })
  expect(Array.isArray(turns)).toBe(true)
  expect(turns.some(turn => turn.completedMessages > 0)).toBe(true)
  for (const turn of turns) {
    expect(Object.keys(turn).sort()).toEqual(turnFields)
    for (const field of counters) expect(Number.isSafeInteger(turn[field]) && turn[field] >= 0, field).toBe(true)
    for (const field of durations) {
      const duration = turn[field]
      expect(duration === null || (Number.isSafeInteger(duration) && duration >= 0), field).toBe(true)
    }
    expect(turn.timeoutAttempts).toBe(turn.timeoutBeforeContent + turn.timeoutAfterContent + turn.timeoutContentUnknown)
  }
  expect(turns.map(({ completedMessages, interruptedOrFailedAttempts, aborted }) => ({
    completedMessages, interruptedOrFailedAttempts, aborted,
  }))).toEqual(turnCounts(content))
  return content
}
