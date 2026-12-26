/** Web acceptance that startup Session opening preserves the resident Hero tree. */
import type { Browser, Page } from 'playwright'
import { chromium } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from 'vitest'
import {
  acknowledgeReloadConnectionLoss, launchWebScaffold, watchConsole, type WebScaffold,
} from './scaffold.ts'
import { connectFreshWorkspace, newEnglishPage, saveFailureShot, workspaceComposer } from './support.ts'

/** The contenteditable composer also has a phase of its own. */
const ROOT_PHASE = 'div[data-phase]:not([data-composer-input])'

/** Check the visible greeting while the Session snapshot may still be held. */
async function expectGreeting(page: Page, brand: 'muse' | 'native'): Promise<void> {
  const hero = page.locator(`${ROOT_PHASE}[data-phase="hero"]`)
  const headline = hero.getByText('Into the Unknown', { exact: true })
  const poetry = hero.locator('[data-muse-poetry]')
  expect(await page.locator('html[data-muse]').count()).toBe(brand === 'muse' ? 1 : 0)
  if (brand === 'native') {
    expect(await poetry.count()).toBe(0)
    expect(await headline.isVisible()).toBe(true)
    expect(await hero.locator('[data-slot="conversation.hero.brand.mark"] svg[width="34"]').isVisible()).toBe(true)
    return
  }

  expect(await headline.count()).toBe(0)
  const verse = poetry.locator('[data-muse-poetry-line]')
  expect(await verse.isVisible()).toBe(true)
  expect(await verse.textContent()).toBe('你站在桥上看风景，')
  const mark = poetry.locator('[data-slot="conversation.hero.brand.mark"] canvas[width="192"][height="192"][aria-hidden="true"]')
  expect(await mark.isVisible()).toBe(true)
  // Both upper legs are dotted around a transparent gap even as the particles move.
  await expect.poll(() => mark.evaluate((canvas: HTMLCanvasElement) => {
    const row = canvas.getContext('2d')?.getImageData(0, 16, canvas.width, 1).data
    if (!row) throw new Error('Missing Muse canvas context')
    const ink = (x: number) => row[x * 4 + 3] !== 0
    return [ink(57), ink(96), ink(135)]
  })).toEqual([true, false, true])
}

/** Every distinct conversation-root phase observed during one page load. */
function recordedPhases(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as typeof window & { __conversationPhases: string[] }).__conversationPhases)
}

describe.each(['muse', 'native'] as const)('web e2e: startup auto-selection (%s)', (brand) => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let tripwire: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({})
    if (brand === 'native') {
      const official = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'ui-brand-official')
      if (!official) throw new Error('Missing official Web brand entry')
      await official.update({ disabled: true })
      await scaffold.ctx.loader.await()
    }
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    // A slow Workspace opening can span several verses. Pin only the Muse greeting
    // for the layout assertions, leaving the native hover animation enabled.
    if (brand === 'muse') await page.emulateMedia({ reducedMotion: 'reduce' })
    tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30_000 })
  }, 180_000)

  afterAll(async () => {
    try { await browser?.close() }
    finally { await scaffold?.close() }
  })

  it('keeps the resident Hero and composer nodes when the first Workspace session appears', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-first-workspace-stable-tree-${brand}`))
    await page.locator(`${ROOT_PHASE}[data-phase="hero"]`).waitFor({ timeout: 15_000 })
    await expectGreeting(page, brand)
    if (brand === 'muse') {
      const artwork = page.locator('[data-slot="sidebar.brand.mark"] img')
      await expect.poll(() => artwork.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBe(1254)
      expect(await artwork.getAttribute('src')).toBe('./muse-med-logo-black.webp')
      await artwork.hover()
      expect(await artwork.getAttribute('src')).toBe('./muse-med-logo-black.webp')
    } else {
      const fish = page.locator('[data-slot="conversation.hero.brand.mark"] svg')
      const swim = fish.locator('path > animate[attributeName="d"][dur="1.6s"][repeatCount="indefinite"]')
      expect(await swim.count()).toBe(0)
      await fish.hover()
      await expect.poll(() => swim.count()).toBe(1)
      await page.mouse.move(0, 0)
      await expect.poll(() => swim.count()).toBe(0)
    }
    await page.evaluate(() => {
      const refs = {
        root: document.querySelector('div[data-phase="hero"]'),
        workspaceChip: document.querySelector('button[aria-label="Choose workspace"]'),
        scrollBody: document.querySelector('[data-conversation-scroll]'),
        composerSeat: document.querySelector('[data-composer-seat]'),
        composerCard: document.querySelector('[data-composer-card]'),
        composer: document.querySelector('[data-composer-input]'),
      }
      if (Object.values(refs).some(node => node === null)) throw new Error('incomplete initial Hero tree')
      Object.assign(window, { __heroTree: refs })
    })
    // The input card's distance from the conversation top, once it holds for three frames.
    const heroCardOffset = (): Promise<number> => page.evaluate(async () => {
      const read = (): number => {
        const root = document.querySelector('div[data-phase="hero"]')
        const card = document.querySelector('[data-composer-card]')
        if (root === null || card === null) throw new Error('incomplete Hero composer')
        return card.getBoundingClientRect().top - root.getBoundingClientRect().top
      }
      const deadline = performance.now() + 5_000
      let previous = read()
      let stableFrames = 0
      while (performance.now() < deadline) {
        await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
        const current = read()
        stableFrames = Math.abs(current - previous) < 0.01 ? stableFrames + 1 : 0
        if (stableFrames >= 3) return current
        previous = current
      }
      throw new Error('Hero input card did not settle')
    })
    const sessionlessOffset = await heroCardOffset()

    // A registered Workspace is the precondition for the reload case below;
    // this first connection is also the no-Workspace → Workspace path.
    await connectFreshWorkspace(page, scaffold.workspaceCwd, 'startup-auto-selection')
    await page.locator('[data-slot="conversation.session.header"]').waitFor({ timeout: 15_000 })
    await expectGreeting(page, brand)
    // Binding the Workspace keeps the input card at the same height in the Hero.
    // This holds for the default plugin set: `conversation.hero.options` entries
    // render only with a Session and can change the Hero's height.
    expect(Math.abs(await heroCardOffset() - sessionlessOffset)).toBeLessThanOrEqual(0.5)

    expect(await page.evaluate(() => {
      const before = (window as typeof window & { __heroTree: Record<string, Element> }).__heroTree
      return {
        phase: document.querySelector('div[data-phase]:not([data-composer-input])')?.getAttribute('data-phase'),
        root: document.querySelector('div[data-phase="hero"]') === before.root,
        workspaceChip: document.querySelector('button[aria-label^="Choose workspace, currently "]') === before.workspaceChip,
        scrollBody: document.querySelector('[data-conversation-scroll]') === before.scrollBody,
        composerSeat: document.querySelector('[data-composer-seat]') === before.composerSeat,
        composerCard: document.querySelector('[data-composer-card]') === before.composerCard,
        composer: document.querySelector('[data-composer-input]') === before.composer,
        composerEnabled: document.querySelector('[data-composer-input]')?.getAttribute('aria-disabled') !== 'true',
      }
    })).toEqual({
      phase: 'hero',
      root: true,
      workspaceChip: true,
      scrollBody: true,
      composerSeat: true,
      composerCard: true,
      composer: true,
      composerEnabled: true,
    })
    expect(tripwire.pageErrors).toEqual([])
  }, 120_000)

  it('keeps the hero and composer visible while the opening follow snapshot is pending', async () => {
    onTestFailed(() => saveFailureShot(page, `web-e2e-startup-auto-selection-${brand}`))
    await page.addInitScript((rootPhase) => {
      const phases: string[] = []
      Object.assign(window, { __conversationPhases: phases })
      setInterval(() => {
        const phase = document.querySelector(rootPhase)?.getAttribute('data-phase')
        if (phase === null || phase === undefined) return
        if (phases[phases.length - 1] !== phase) phases.push(phase)
      }, 8)
    }, ROOT_PHASE)

    let releaseOpening = (): void => {}
    const openingHeld = new Promise<void>((resolve) => { releaseOpening = resolve })
    let openingRequested = (): void => {}
    const openingInFlight = new Promise<void>((resolve) => { openingRequested = resolve })
    let gated = false
    const readObservation = scaffold.ctx.sessionQuery.observeSession
      .bind(scaffold.ctx.sessionQuery)
    const observe = vi.spyOn(scaffold.ctx.sessionQuery, 'observeSession')
      .mockImplementation(async (sessionId, options) => {
        const observation = await readObservation(sessionId, options)
        if (gated) return observation
        gated = true
        openingRequested()
        await openingHeld
        return observation
      })

    const warningsBefore = tripwire.warnings.length
    try {
      await page.reload({ waitUntil: 'commit' })
      await openingInFlight

      // The frame a user sees while the session is still opening: hero phase, the
      // hero title, and a composer that is actually painted (`settling` hides the
      // seat with `visibility:hidden`, which Playwright reports as not visible).
      await page.waitForSelector(ROOT_PHASE, { timeout: 15_000 })
      expect(await page.locator(ROOT_PHASE).first().getAttribute('data-phase')).toBe('hero')
      await expectGreeting(page, brand)
      expect(await page.locator('[data-composer-input]').first().isVisible()).toBe(true)

      releaseOpening()
      await workspaceComposer(page)
        .waitFor({ timeout: 15_000 })
      acknowledgeReloadConnectionLoss(tripwire, warningsBefore)

      // Settling is not merely absent from the frame sampled above: the root
      // never entered it at any point of the load.
      expect(await recordedPhases(page)).toEqual(['hero'])
      expect(tripwire.pageErrors).toEqual([])
    } finally {
      releaseOpening()
      observe.mockRestore()
    }
  }, 120_000)
})
