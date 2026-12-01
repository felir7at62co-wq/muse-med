/** Replay recorded video entries, review drafts and Agent suggestions. */
import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession, watchConsole, webSnapshotMode } from './scaffold.ts'
import { newEnglishPage } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/session-video-inline', import.meta.url))
const CLOUD_DIR = fileURLToPath(new URL('../../../snapshots/web/session-video-cloud-first-play', import.meta.url))
const CLOUD_FILE = 'recorded-cloud-lanterns.mp4'
const CLOUD_URL = `https://101.aigc.jubianai.net/${CLOUD_FILE}`
const SUGGESTION_DIR = fileURLToPath(new URL('../../../snapshots/web/session-video-suggestion', import.meta.url))
const VIEW_REQUEST_DIR = fileURLToPath(new URL('../../../snapshots/web/session-video-view-request', import.meta.url))
const OWNER = fileURLToPath(new URL('../../../snapshots/session/muse-media-import-safe-filename', import.meta.url))
const VIDEO = 'source/media/company/91000000-0000-4000-8000-000000000001-video (1).mp4'
const SESSION = 'session-video-inline-recorded'
const MODE = webSnapshotMode()

function launchVideoScaffold() {
  return launchWebScaffold({ extraOverlayPath: [fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    fileURLToPath(new URL('./session-video.overlay.yml', import.meta.url))], profile: { hmr: false, packages: [
    { dir: fileURLToPath(new URL('../../../packages/drama/session-video', import.meta.url)) },
    { dir: fileURLToPath(new URL('../../../packages/client/ui-session-video', import.meta.url)) },
    { dir: fileURLToPath(new URL('../../../packages/bundle/muse-video-ui', import.meta.url)), enabled: true },
  ] } })
}

it('replays an automatic video director with in-chat segment selection and an unsent review draft', async () => {
  const scaffold = await launchVideoScaffold()
  let browser: Browser | undefined
  try {
    const videoPath = join(scaffold.workspaceCwd, VIDEO)
    await mkdir(dirname(videoPath), { recursive: true })
    await copyFile(join(OWNER, 'workspace.expected', VIDEO), videoPath)
    await seedSession(scaffold, await readFile(join(OWNER, 'session.v4.jsonl'), 'utf8'), SESSION)
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const group = page.getByRole('treeitem').first()
    await group.waitFor({ timeout: 15000 })
    await group.click()
    const session = page.getByRole('treeitem').nth(1)
    await session.waitFor({ timeout: 10000 })
    await session.click()
    const card = page.locator('[data-chat-flow] [data-muse-inline-video]')
    await card.waitFor({ timeout: 15000 })
    await card.scrollIntoViewIfNeeded()
    const editor = page.locator('[data-composer-input][contenteditable="true"]').last()
    const draft = 'Keep this unfinished instruction.'
    await editor.fill(draft)
    const before = await scaffold.ctx.sessionQuery.readSession(SessionId(SESSION))
    const userCount = before.events.filter(event => event.type === 'user/message').length
    const workspace = card.getByRole('region', { name: 'Video director', exact: true })
    expect(await workspace.getByRole('group', { name: 'Timeline zoom' }).isVisible()).toBe(false)
    await workspace.getByText('Select a segment', { exact: true }).click()
    const shot = workspace.getByRole('button', { name: /^Video segment 1 ·/u })
    await expect.poll(() => shot.count(), { timeout: 30000 }).toBe(1)
    expect(await card.getByRole('button', { name: /^Switch video:/u }).count()).toBe(0)
    expect(await workspace.locator('[data-muse-video-close]').count()).toBe(0)
    expect(await page.locator('[data-dockkit-tab]').filter({ hasText: 'Conversation videos' }).count()).toBe(0)
    expect(await workspace.locator('[data-muse-shelf-video]').count()).toBe(1)
    await shot.focus()
    await page.keyboard.press('Enter')
    expect(await shot.getAttribute('aria-pressed')).toBe('true')
    const currentRange = 'Video segment 1 · 00:00–00:01'
    const composerScope = page.locator('[data-muse-composer-scope]:visible')
    const previewScope = workspace.locator('[data-muse-preview-scope]')
    await expect.poll(() => composerScope.innerText()).toContain(currentRange)
    expect(await previewScope.innerText()).toContain(currentRange)
    expect(await editor.innerText()).toBe(draft)
    const currentShot = await captureStableAria(page, '[data-muse-composer-scope]:visible', scaffold.workspaceCwd)
    const review = workspace.getByRole('button', { name: 'Review selected videos', exact: true })
    expect(await review.isEnabled()).toBe(true)
    await review.click()
    await expect.poll(() => editor.innerText()).toContain('Review the selected footage against the script and delivery requirements, and suggest specific fixes for any issues.')
    expect((await editor.innerText()).startsWith(draft)).toBe(true)
    expect(await editor.locator('[data-composer-chip="muse-video"]').count()).toBe(1)
    const reviewMode = editor.locator('[data-composer-chip="muse-video-review"]')
    expect(await reviewMode.count()).toBe(1)
    expect(await reviewMode.getAttribute('contenteditable')).toBe('false')
    expect(await reviewMode.getByText('Read-only review', { exact: true }).count()).toBe(1)
    expect(await editor.innerText()).not.toMatch(/<!--\s*muse-video-review|muse_video/u)
    await editor.focus()
    await page.keyboard.press('ControlOrMeta+A')
    const copied = await editor.evaluate((element) => {
      const clipboardData = new DataTransfer()
      element.dispatchEvent(new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData }))
      return clipboardData.getData('text/plain')
    })
    expect(copied).toContain(draft)
    expect(copied).toContain('Read-only review')
    expect(copied).not.toMatch(/<!--\s*muse-video-review|muse_video/u)
    await page.keyboard.press('ArrowRight')
    const after = await scaffold.ctx.sessionQuery.readSession(SessionId(SESSION))
    expect(after.events.filter(event => event.type === 'user/message')).toHaveLength(userCount)
    const preview = await captureStableAria(page, '[data-muse-inline-video] [data-muse-video-director]', scaffold.workspaceCwd)
    const composer = await captureStableAria(page, '[data-composer-input][contenteditable="true"]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(DIR, 'ui.expected.md'),
      `## Video director\n\n${preview}\n\n## Current shot in chat\n\n${currentShot}\n\n## Unsent review draft\n\n${composer}`, MODE)
    expect(await workspace.isVisible()).toBe(true)
    expect(await shot.getAttribute('aria-pressed')).toBe('true')
    expect(await reviewMode.count()).toBe(1)
    expect((await scaffold.ctx.sessionQuery.readSession(SessionId(SESSION))).events.filter(event => event.type === 'user/message'))
      .toHaveLength(userCount)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
}, 180000)

it('replays a video viewing request beneath its message using previously recorded footage', async () => {
  const scaffold = await launchVideoScaffold()
  let browser: Browser | undefined
  try {
    const original = 'lantern-first.mp4'
    const later = 'lantern-next.mp4'
    const media = join(scaffold.workspaceCwd, 'source', 'media')
    await mkdir(media, { recursive: true })
    await Promise.all([original, later].map(name => copyFile(join(OWNER, 'workspace.expected', VIDEO), join(media, name))))
    const id = await seedSession(scaffold, await readFile(join(VIEW_REQUEST_DIR, 'session.v4.jsonl'), 'utf8'),
      'session-video-view-request-recorded')
    const before = await scaffold.ctx.sessionQuery.readSession(id)
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const group = page.getByRole('treeitem').first()
    await group.waitFor({ timeout: 15000 })
    if (await group.getAttribute('aria-expanded') === 'false') await group.click()
    await page.locator(`[data-row-key="session:${id}"]`).click({ timeout: 15000 })
    const requestText = page.getByText('Show me the video.', { exact: true })
    const replyText = page.getByText('Here is the first lantern clip.', { exact: true })
    const wrapperSelector = '[data-chat-flow] [data-muse-video-view-request]'
    const cardSelector = `${wrapperSelector} [data-muse-video-director]`
    const card = page.locator(cardSelector)
    await card.waitFor({ timeout: 15000 })
    await card.scrollIntoViewIfNeeded()
    await page.getByText('Please play the video.', { exact: true }).waitFor()
    await page.getByText('Please generate a new video.', { exact: true }).waitFor()
    await page.getByText('Does the shot list already mention the video?', { exact: true }).waitFor()
    await page.getByText('为这次验收准备一段新的《湖心夜灯》，核对分镜和云端规格。', { exact: true }).waitFor()
    const wrappers = page.locator(wrapperSelector)
    expect(await wrappers.count()).toBe(2)
    expect(await wrappers.first().locator('video, [data-muse-video-director]').count()).toBe(0)
    expect(await card.count()).toBe(1)
    expect(await page.locator('[data-muse-video-footer] [data-muse-video-view-request]').count()).toBe(0)
    expect(await card.locator('video').getAttribute('aria-label')).toBe(original)

    const request = await requestText.elementHandle()
    const reply = await replyText.elementHandle()
    try {
      if (request === null || reply === null) throw new Error('The viewing request or reply left the conversation')
      expect(await card.evaluate((element, { request, reply }) =>
        Boolean(request.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
        && Boolean(element.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING), { request, reply })).toBe(true)
    } finally {
      await Promise.all([request?.dispose(), reply?.dispose()])
    }

    const heading = await captureStableAria(page, `${cardSelector} h2`, scaffold.workspaceCwd)
    const selection = await captureStableAria(page, `${cardSelector} select`, scaffold.workspaceCwd)
    const play = await captureStableAria(page, `${cardSelector} button[aria-label="Play"]`, scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(VIEW_REQUEST_DIR, 'ui.expected.md'),
      `## Director beneath the viewing request\n\n${heading}\n${selection}\n${play}`, MODE)
    await card.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => card.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)

    const requestedVideo = card.locator('video')
    const delivered = page.locator('[data-chat-flow] [data-muse-inline-video] [data-muse-video-director]').first()
    const editor = page.locator('[data-composer-input][contenteditable="true"]').last()
    const draft = 'Keep this unfinished instruction.'
    await editor.fill(draft)
    const chooseVideo = card.getByRole('combobox', { name: 'Video selection', exact: true })
    expect(await chooseVideo.locator('option:checked').innerText()).toBe(original)
    const originalUrl = await requestedVideo.getAttribute('src')
    await chooseVideo.selectOption({ label: later })
    await expect.poll(() => requestedVideo.getAttribute('aria-label')).toBe(later)
    await expect.poll(async () => {
      const url = await requestedVideo.getAttribute('src')
      return url !== null && url !== originalUrl
    }).toBe(true)
    expect(await requestedVideo.evaluate((video: HTMLVideoElement) => video.paused && video.currentTime === 0)).toBe(true)
    expect(await delivered.locator('video').getAttribute('aria-label')).toBe(original)
    expect(await editor.innerText()).toBe(draft)
    expect(await editor.locator('[data-composer-chip="muse-video"]').count()).toBe(0)
    await card.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => requestedVideo.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)

    const after = await scaffold.ctx.sessionQuery.readSession(id)
    const actions = new Set(['user/message', 'request/header', 'assistant/message', 'tool/call', 'tool/result'])
    expect(after.events.filter(event => actions.has(event.type))).toEqual(before.events.filter(event => actions.has(event.type)))
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
}, 180000)

it('replays the cloud director at its submission and plays it as the cache replaces the remote URL', async () => {
  const scaffold = await launchVideoScaffold()
  const browserRequested = Promise.withResolvers<undefined>()
  const releaseBrowser = Promise.withResolvers<undefined>()
  const originalFetch = globalThis.fetch
  let downloads = 0
  let browser: Browser | undefined
  try {
    const videoPath = join(scaffold.workspaceCwd, CLOUD_FILE)
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=8',
      '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', videoPath])
    const bytes = await readFile(videoPath)
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString()
      if (url !== CLOUD_URL) return originalFetch(input, init)
      downloads++
      await browserRequested.promise
      return new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'video/mp4' } })
    })
    onTestFinished(() => { transport.mockRestore() })
    const id = 'session-video-cloud-first-play-recorded'
    await seedSession(scaffold, await readFile(join(CLOUD_DIR, 'session.v4.jsonl'), 'utf8'), id)
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.route(CLOUD_URL, async (route) => {
      browserRequested.resolve(undefined)
      await releaseBrowser.promise
      await route.abort().catch((_error: unknown) => { /* The source swap may have already cancelled the request. */ })
    })
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    const group = page.getByRole('treeitem').first()
    await group.waitFor({ timeout: 15000 })
    if (await group.getAttribute('aria-expanded') === 'false') await group.click()
    await page.locator(`[data-row-key="session:${id}"]`).click({ timeout: 15000 })
    const cardSelector = '[data-chat-flow] [data-muse-video-generation] [data-muse-video-director]'
    const director = page.locator(cardSelector)
    await director.waitFor({ timeout: 15000 })
    expect(await page.locator('[data-chat-flow] [data-muse-video-director]').count()).toBe(1)
    const laterRequest = await page.getByText('Check the submitted lantern video.', { exact: true }).elementHandle()
    if (laterRequest === null) throw Error('Missing the later cloud result turn')
    try {
      expect(await director.evaluate((element, later) =>
        Boolean(element.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING), laterRequest)).toBe(true)
    } finally { await laterRequest.dispose() }
    const video = director.locator('video')
    await expect.poll(() => video.getAttribute('src')).toBe(CLOUD_URL)
    expect(await video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true)
    expect(await director.getByRole('group', { name: 'Timeline zoom' }).isVisible()).toBe(false)
    const controls = `${cardSelector} [data-muse-video-controls]`
    const before = await captureStableAria(page, controls, scaffold.workspaceCwd)
    expect(downloads).toBe(0)
    await director.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentSrc), { timeout: 30000 })
      .toContain(`${new URL(page.url()).origin}/api/session-video?`)
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime), { timeout: 5000 }).toBeGreaterThan(0)
    expect(downloads).toBe(1)
    expect(await director.getByRole('slider', { name: 'Playback position', exact: true }).isEnabled()).toBe(true)
    const after = await captureStableAria(page, `${controls} button[aria-label="Pause"]`, scaffold.workspaceCwd)
    await director.getByRole('button', { name: 'Pause', exact: true }).click()
    expect(await video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true)
    await compareOrRefreshGolden(join(CLOUD_DIR, 'ui.expected.md'),
      `## Cloud director before playback\n\n${before}\n\n## During first playback\n\n${after}`, MODE)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    releaseBrowser.resolve(undefined)
    browserRequested.resolve(undefined)
    try { await browser?.close() } finally { await scaffold.close() }
  }
}, 180000)

it('replays structured Agent advice after its recorded video is unavailable', async () => {
  const scaffold = await launchVideoScaffold()
  let browser: Browser | undefined
  try {
    const sessionId = await seedSession(scaffold, await readFile(join(SUGGESTION_DIR, 'session.v4.jsonl'), 'utf8'),
      'session-video-suggestion-recorded')
    const inventory = await scaffold.ctx.sessionVideo.list(sessionId, new AbortController().signal)
    expect(inventory.sources).toMatchObject([{ label: 'historical-review.mp4', status: 'missing' }])
    const before = await scaffold.ctx.sessionQuery.readSession(sessionId)
    const userCount = before.events.filter(event => event.type === 'user/message').length
    browser = await chromium.launch()
    const page = await newEnglishPage(browser)
    const tripwire = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.getByRole('treeitem').first().click()
    await page.getByRole('treeitem').nth(1).click()
    const card = page.locator('[data-muse-suggestion-card]')
    await card.waitFor()
    const earlierSuggestion = page.locator('[data-muse-suggestion]:not([data-muse-suggestion-card])')
    await earlierSuggestion.getByRole('link', { name: '00:00–00:10', exact: true }).waitFor()
    const rendered = await captureStableAria(page, '[data-muse-suggestion-card]', scaffold.workspaceCwd)
    await compareOrRefreshGolden(join(SUGGESTION_DIR, 'ui.expected.md'), rendered, MODE)

    const issueTime = card.getByRole('link', { name: '00:08.50', exact: true })
    const address = await issueTime.getAttribute('href')
    if (address === null) throw Error('Recorded advice has no source link')
    expect(new URL(address).searchParams.get('source')).toBe(inventory.sources[0]?.id)
    const viewport = page.viewportSize()
    if (viewport === null) throw Error('Shot advice review requires a desktop viewport')
    try {
      const narrowWidth = 390
      await page.setViewportSize({ width: narrowWidth, height: 844 })
      await page.emulateMedia({ colorScheme: 'dark' })
      await card.scrollIntoViewIfNeeded()
      const cardBox = await card.boundingBox()
      expect(cardBox !== null && cardBox.x >= 0 && cardBox.x + cardBox.width <= narrowWidth).toBe(true)
      await expect.poll(() => card.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
      expect(await issueTime.isVisible()).toBe(true)
      expect(await card.getByRole('link', { name: 'Use this suggestion in chat', exact: true }).isVisible()).toBe(true)
    } finally {
      await page.setViewportSize(viewport)
      await page.emulateMedia({ colorScheme: 'light' })
    }

    const editor = page.locator('[data-composer-input][contenteditable="true"]').last()
    const draft = 'Keep this follow-up.'
    await editor.fill(draft)
    await issueTime.click()
    const workspace = page.locator('[data-chat-flow] [data-muse-video-footer] [data-muse-video-workspace]:visible')
    await workspace.getByRole('status').filter({ hasText: 'This video or segment changed. Please select it again.' }).waitFor()
    expect(await workspace.locator('[data-muse-shelf-video]').count()).toBe(0)
    expect(await editor.innerText()).toBe(draft)
    const after = await scaffold.ctx.sessionQuery.readSession(sessionId)
    expect(after.events.filter(event => event.type === 'user/message')).toHaveLength(userCount)
    expect(tripwire.pageErrors).toEqual([])
  } finally {
    try { await browser?.close() } finally { await scaffold.close() }
  }
}, 180000)
