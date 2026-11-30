/** Video director cards appear with their own recordings and share the conversation draft. */
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { chromium, type Browser, type Page, type Route } from 'playwright'
import { afterAll, beforeAll, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest'
import { createMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-title'
import type {} from '@deepseek-ai/dsh-tool-present'
import type {} from '@deepseek-ai/dsh-session-query'
import { launchWebScaffold, seedSession, watchConsole, type WebScaffold } from './scaffold.ts'
import { newEnglishPage, saveFailureShot } from './support.ts'

const OVERLAY = fileURLToPath(new URL('./session-video.overlay.yml', import.meta.url))
const SESSION = 'session-inline-video-independent-cards'
const FIRST = 'first-three-shots.mp4'
const SECOND = 'second-three-shots.mp4'
const TITLE = 'Inline video card inspection'

function fixture(): string {
  const session = Session.create(SessionId('session-inline-video-fixture'))
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'Review the two existing videos in this conversation.' },
  ] }), { surfaceOp: 'append' })
  session.append('session/title', { title: TITLE, messageSeqs: [user.seq], source: { kind: 'fallback' } })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({ role: 'assistant',
    content: [{ type: 'text', text: 'Both videos are ready for review.' }],
    source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('deliverables/presented', { turn: 1, callId: ToolCallId('present-two-videos'), files: [
    { path: FIRST, description: 'Black, white, black video with three visual cuts.' },
    { path: SECOND, description: 'Red, blue, red video with three visual cuts.' },
  ] })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 0,
    cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }), ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}

function makeVideo(destination: string, colors: readonly [string, string, string]): void {
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin',
    '-f', 'lavfi', '-i', `color=c=${colors[0]}:s=64x64:r=10:d=1`,
    '-f', 'lavfi', '-i', `color=c=${colors[1]}:s=64x64:r=10:d=1`,
    '-f', 'lavfi', '-i', `color=c=${colors[2]}:s=64x64:r=10:d=1`,
    '-filter_complex_threads', '1', '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0',
    '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', destination])
}

describe('web e2e: conversation video directors', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let consoleWatch: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: [fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)), OVERLAY],
      profile: { hmr: false, packages: [
        { dir: fileURLToPath(new URL('../../../packages/drama/session-video', import.meta.url)) },
        { dir: fileURLToPath(new URL('../../../packages/client/ui-session-video', import.meta.url)) },
        { dir: fileURLToPath(new URL('../../../packages/bundle/muse-video-ui', import.meta.url)), enabled: true },
      ] },
    })
    makeVideo(join(scaffold.workspaceCwd, FIRST), ['black', 'white', 'black'])
    makeVideo(join(scaffold.workspaceCwd, SECOND), ['red', 'blue', 'red'])
    await seedSession(scaffold, fixture(), SESSION)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    consoleWatch = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30000 })
    await page.getByRole('treeitem').first().click({ timeout: 15000 })
    await page.getByRole('treeitem').nth(1).click({ timeout: 15000 })
    await page.getByText('Both videos are ready for review.', { exact: true }).waitFor({ timeout: 15000 })
  }, 180000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('automatically shows both deliveries and keeps their selections separate in the same draft', async () => {
    onTestFailed(() => saveFailureShot(page, 'session-video-director-deliveries'))
    const cards = page.locator('[data-chat-flow] [data-muse-inline-video]')
    await expect.poll(() => cards.count(), { timeout: 30000 }).toBe(2)
    const first = cards.nth(0), second = cards.nth(1)
    const firstDirector = first.getByRole('region', { name: 'Video director', exact: true })
    const workspace = second.getByRole('region', { name: 'Video director', exact: true })
    const firstVideo = firstDirector.locator('[data-muse-shelf-video]')
    const video = workspace.locator('[data-muse-shelf-video]')
    await expect.poll(() => cards.locator('[data-muse-shelf-video]').count()).toBe(2)
    expect(await cards.locator('[data-muse-video-close]').count()).toBe(0)
    const editor = page.locator('[data-composer-input][contenteditable="true"]').last()
    const draft = 'Keep this unfinished instruction.'
    await editor.fill(draft)
    const before = await scaffold.ctx.sessionQuery.readSession(SessionId(SESSION))
    await firstVideo.scrollIntoViewIfNeeded()
    await expect.poll(() => firstVideo.getAttribute('aria-label')).toBe(FIRST)
    await expect.poll(() => firstVideo.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1)
    expect(await firstVideo.evaluate(element => (element as HTMLVideoElement).duration)).toBeCloseTo(3)
    const firstPlayback = await firstVideo.evaluate(element => (element as HTMLVideoElement).currentSrc)
    expect(new URL(firstPlayback).origin).toBe(new URL(page.url()).origin)
    expect(new URL(firstPlayback).pathname).toBe('/api/session-video')
    await firstDirector.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => firstVideo.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
    await firstDirector.getByRole('button', { name: 'Pause', exact: true }).click()
    expect(await firstDirector.getByRole('group', { name: 'Timeline zoom' }).isVisible()).toBe(false)
    await firstDirector.getByText('Select a segment', { exact: true }).click()
    await firstDirector.getByRole('group', { name: 'Timeline zoom' }).waitFor()
    const firstShots = firstDirector.getByRole('button', { name: /^Video segment \d+ ·/u })
    await expect.poll(() => firstShots.count(), { timeout: 30000 }).toBe(3)
    await firstShots.nth(1).press('Enter')
    await expect.poll(() => firstVideo.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(1)
    expect(await editor.innerText()).toBe(draft)
    await video.scrollIntoViewIfNeeded()
    const shots = workspace.getByRole('button', { name: /^Video segment \d+ ·/u })
    await expect.poll(() => video.getAttribute('aria-label')).toBe(SECOND)
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1)
    expect(await video.evaluate(element => (element as HTMLVideoElement).duration)).toBeCloseTo(3)
    await workspace.getByText('Select a segment', { exact: true }).click()
    await expect.poll(() => shots.count(), { timeout: 30000 }).toBe(3)
    const secondPlayback = await video.evaluate(element => (element as HTMLVideoElement).currentSrc)
    expect(new URL(secondPlayback).origin).toBe(new URL(page.url()).origin)
    expect(new URL(secondPlayback).pathname).toBe('/api/session-video')
    expect(secondPlayback).not.toBe(firstPlayback)
    await shots.nth(2).press('Enter')
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(2)
    expect(await shots.nth(2).getAttribute('aria-pressed')).toBe('true')
    expect(await firstShots.nth(1).getAttribute('aria-pressed')).toBe('true')
    expect(await firstVideo.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(1)
    const viewport = page.viewportSize()
    if (viewport === null) throw Error('Inline director has no browser viewport')
    const capture = process.env.DSH_VIDEO_SCREENSHOT
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      await page.emulateMedia({ colorScheme: 'dark' })
      const drawer = page.locator('[data-sidebar-drawer]')
      await drawer.waitFor({ state: 'attached' })
      if (await drawer.getAttribute('data-sidebar-collapsed') === null) {
        await drawer.getByRole('button', { name: 'Collapse sidebar', exact: true }).click()
      }
      await page.locator('[data-sidebar-drawer][data-sidebar-collapsed]').waitFor({ state: 'attached' })
      await workspace.scrollIntoViewIfNeeded()
      expect(await workspace.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
      const sourcePicker = workspace.getByRole('combobox', { name: 'Video selection', exact: true })
      const pickerBounds = await sourcePicker.boundingBox()
      const review = workspace.getByRole('button', { name: 'Review selected videos', exact: true })
      await review.evaluate((element) => { element.scrollIntoView({ block: 'center', inline: 'nearest' }) })
      const cardBounds = await workspace.boundingBox(), actionBounds = await review.boundingBox()
      if (cardBounds === null || actionBounds === null) throw Error('The narrow director is missing review controls')
      if (pickerBounds === null) throw Error('The narrow director is missing its video selector')
      expect(pickerBounds.x).toBeGreaterThanOrEqual(cardBounds.x - 1)
      expect(pickerBounds.x + pickerBounds.width).toBeLessThanOrEqual(cardBounds.x + cardBounds.width + 1)
      expect(actionBounds.x).toBeGreaterThanOrEqual(cardBounds.x - 1)
      expect(actionBounds.x + actionBounds.width).toBeLessThanOrEqual(cardBounds.x + cardBounds.width + 1)
      await review.click({ trial: true, timeout: 5000 })
      expect(await video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(2)
      if (capture !== undefined) {
        await mkdir(dirname(capture), { recursive: true })
        await page.screenshot({ path: join(dirname(capture), 'session-video-message-card-narrow.png') })
      }
    } finally {
      await page.setViewportSize(viewport)
      await page.emulateMedia({ colorScheme: 'light' })
    }
    if (capture !== undefined) {
      await expect.poll(() => video.evaluate(element => element instanceof HTMLVideoElement
        && element.readyState >= 2 && !element.seeking)).toBe(true)
      await workspace.scrollIntoViewIfNeeded()
      await mkdir(dirname(capture), { recursive: true })
      await page.screenshot({ path: join(dirname(capture), 'session-video-message-card.png') })
    }
    await workspace.getByRole('button', { name: 'Add selected segment', exact: true }).click()
    await workspace.getByRole('button', { name: 'Prepare edit', exact: true }).click()
    await expect.poll(() => editor.innerText()).toContain('Apply my requested changes to the videos or visual segments selected in this message.')
    const text = await editor.innerText()
    expect(text.startsWith(draft)).toBe(true)
    expect(text).toContain('2.00–3.00 s · ' + SECOND)
    expect(text).not.toContain(FIRST)
    const after = await scaffold.ctx.sessionQuery.readSession(SessionId(SESSION))
    expect(after.events.filter(event => event.type === 'user/message')).toHaveLength(before.events.filter(event => event.type === 'user/message').length)
    expect(after.events.filter(event => event.type === 'request/header')).toHaveLength(0)
    expect(await page.locator('[data-muse-video-anchor]').count()).toBe(1)
    expect(await page.locator('[data-muse-video-launcher]').count()).toBe(0)
    expect(await cards.locator('[data-muse-shelf-video]').count()).toBe(2)
    expect(consoleWatch.pageErrors).toEqual([])
  }, 180000)
})

const GENERATED_A = 'first-generated-three-shots.mp4'
const GENERATED_B = 'second-generated-three-shots.mp4'
const GENERATED_SESSION_A = 'session-inline-generated-a'
const GENERATED_SESSION_B = 'session-inline-generated-b'
const GENERATED_TITLE_A = 'Generated video alpha'
const GENERATED_TITLE_B = 'Generated video beta'
const LIVE_SESSION = 'session-inline-generated-live'
const LIVE_VIDEO = 'settled-generated-three-shots.mp4'
const LIVE_CLOUD_SESSION = 'session-inline-cloud-progress'
const LIVE_CLOUD_VIDEO = 'settled-cloud-video.mp4'
const LIVE_CLOUD_URL = `https://101.aigc.jubianai.net/${LIVE_CLOUD_VIDEO}`

function generatedFixture(title: string, file: string): string {
  const session = Session.create(SessionId('session-inline-generated-fixture'))
  session.append('turn/start', { turn: 1 })
  const user = session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'Review the generated video in this conversation.' },
  ] }), { surfaceOp: 'append' })
  session.append('session/title', { title, messageSeqs: [user.seq], source: { kind: 'fallback' } })
  session.append('step/start', { turn: 1, step: 1 })
  const callId = ToolCallId('recorded-generated-video')
  const args = JSON.stringify({ media_kind: 'video' })
  session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({ role: 'assistant',
    content: [{ type: 'tool-call', id: callId, name: 'jubian_media', arguments: args }],
    source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
  session.append('tool/call', { turn: 1, step: 1, callId, name: 'jubian_media', arguments: args })
  session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false, content: [
    { type: 'text', text: JSON.stringify({ path: file }) },
  ] }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 1 })
  session.append('step/start', { turn: 1, step: 2 })
  session.append('assistant/message', { stream: [], turn: 1, step: 2, message: createMessage({ role: 'assistant',
    content: [{ type: 'text', text: `The generated video for ${title} is ready.` }],
    source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 1, step: 2 })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return [JSON.stringify({ type: 'session', version: SESSION_FORMAT_VERSION, id: '{{sessionId}}', createdAt: 0,
    cwd: '{{cwd}}', isSeeded: false, delegationDepth: 0 }), ...session.snapshotEvents().map(event => JSON.stringify(event)), ''].join('\n')
}

describe('web e2e: generated inline videos stay in their own conversations', () => {
  let scaffold: WebScaffold
  let browser: Browser
  let page: Page
  let consoleWatch: ReturnType<typeof watchConsole>

  beforeAll(async () => {
    scaffold = await launchWebScaffold({
      extraOverlayPath: [fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)), OVERLAY],
      profile: { hmr: false, packages: [
        { dir: fileURLToPath(new URL('../../../packages/drama/session-video', import.meta.url)) },
        { dir: fileURLToPath(new URL('../../../packages/client/ui-session-video', import.meta.url)) },
        { dir: fileURLToPath(new URL('../../../packages/bundle/muse-video-ui', import.meta.url)), enabled: true },
      ] },
    })
    makeVideo(join(scaffold.workspaceCwd, GENERATED_A), ['black', 'white', 'black'])
    makeVideo(join(scaffold.workspaceCwd, GENERATED_B), ['red', 'blue', 'red'])
    await seedSession(scaffold, generatedFixture(GENERATED_TITLE_A, GENERATED_A), GENERATED_SESSION_A)
    await seedSession(scaffold, generatedFixture(GENERATED_TITLE_B, GENERATED_B), GENERATED_SESSION_B)
    browser = await chromium.launch()
    page = await newEnglishPage(browser)
    consoleWatch = watchConsole(page)
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await page.waitForSelector('[class*="frame"]', { timeout: 30000 })
    await page.getByRole('treeitem').first().click({ timeout: 15000 })
  }, 180000)

  afterAll(async () => {
    try { await browser?.close() } finally { await scaffold?.close() }
  })

  it('keeps recorded generated videos, selections and modification drafts inside their owning Sessions', async () => {
    onTestFailed(() => saveFailureShot(page, 'session-video-generated-workspace-isolation'))
    const openSession = async (id: string, title: string) => {
      await page.locator('[data-row-key="session:' + id + '"]').click({ timeout: 15000 })
      await page.getByText('The generated video for ' + title + ' is ready.', { exact: true }).waitFor({ timeout: 15000 })
    }
    const findDirector = async (label: string, otherLabel: string) => {
      const cards = page.locator('[data-chat-flow] [data-muse-inline-video]')
      await expect.poll(() => cards.count(), { timeout: 30000 }).toBe(1)
      const card = cards.first()
      await card.scrollIntoViewIfNeeded()
      const workspace = card.getByRole('region', { name: 'Video director', exact: true })
      await workspace.waitFor()
      const video = workspace.locator('[data-muse-shelf-video]')
      await expect.poll(() => video.getAttribute('aria-label')).toBe(label)
      await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState),
        { timeout: 30000 }).toBeGreaterThanOrEqual(1)
      const playback = await video.evaluate(element => (element as HTMLVideoElement).currentSrc)
      expect(new URL(playback).origin).toBe(new URL(page.url()).origin)
      expect(new URL(playback).pathname).toBe('/api/session-video')
      expect(await page.locator('[data-muse-shelf-video]').count()).toBe(1)
      expect(await cards.locator(`video[aria-label="${otherLabel}"]`).count()).toBe(0)
      expect(await card.getByRole('button', { name: /^Switch video:/u }).count()).toBe(0)
      const shots = workspace.getByRole('button', { name: /^Video segment \d+ ·/u })
      await workspace.getByText('Select a segment', { exact: true }).click()
      await expect.poll(() => shots.count(), { timeout: 30000 }).toBe(3)
      return { workspace, video, shots, playback }
    }
    const input = page.locator('[data-composer-input][contenteditable="true"]').last()
    const composedText = () => input.evaluate(element => [...element.children].map(paragraph => paragraph.textContent).join('\n'))
    const prepare = async (draft: string, label: string, selection: Awaited<ReturnType<typeof findDirector>>) => {
      await selection.shots.nth(1).press('Enter')
      await expect.poll(() => selection.video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeCloseTo(1)
      await input.fill(draft)
      await selection.workspace.getByRole('button', { name: 'Add selected segment', exact: true }).click()
      await selection.workspace.getByRole('button', { name: 'Prepare edit', exact: true }).click()
      await expect.poll(() => input.innerText()).toContain('Apply my requested changes to the videos or visual segments selected in this message.')
      expect((await input.innerText()).startsWith(draft)).toBe(true)
      expect(await input.innerText()).toContain('1.00–2.00 s · ' + label)
    }
    await openSession(GENERATED_SESSION_A, GENERATED_TITLE_A)
    const first = await findDirector(GENERATED_A, GENERATED_B)
    await first.workspace.getByRole('button', { name: 'Play', exact: true }).click()
    await expect.poll(() => first.video.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
    await first.workspace.getByRole('button', { name: 'Pause', exact: true }).click()
    await prepare('Keep alpha draft.', GENERATED_A, first)
    const alphaDraft = await composedText()
    await openSession(GENERATED_SESSION_B, GENERATED_TITLE_B)
    expect(await input.innerText()).not.toContain('Keep alpha draft.')
    expect(await input.innerText()).not.toContain(GENERATED_A)
    const second = await findDirector(GENERATED_B, GENERATED_A)
    expect(second.playback).not.toBe(first.playback)
    await prepare('Keep beta draft.', GENERATED_B, second)
    expect(await input.innerText()).not.toContain(GENERATED_A)
    const betaDraft = await composedText()
    await openSession(GENERATED_SESSION_A, GENERATED_TITLE_A)
    await findDirector(GENERATED_A, GENERATED_B)
    expect(await composedText()).toBe(alphaDraft)
    expect(await input.innerText()).not.toContain(GENERATED_B)
    await openSession(GENERATED_SESSION_B, GENERATED_TITLE_B)
    await findDirector(GENERATED_B, GENERATED_A)
    expect(await composedText()).toBe(betaDraft)
    expect(await input.innerText()).not.toContain(GENERATED_A)
    for (const id of [GENERATED_SESSION_A, GENERATED_SESSION_B]) {
      const session = await scaffold.ctx.sessionQuery.readSession(SessionId(id))
      expect(session.events.filter(event => event.type === 'user/message')).toHaveLength(1)
      expect(session.events.filter(event => event.type === 'request/header')).toHaveLength(0)
    }
    expect(consoleWatch.pageErrors).toEqual([])
  }, 180000)

  it('shows a director as soon as the live generation result settles without waiting for the final reply', async () => {
    onTestFailed(() => saveFailureShot(page, 'session-video-live-director'))
    const handle = await scaffold.ctx.agents.create({ sessionId: SessionId(LIVE_SESSION), meta: { cwd: scaffold.workspaceCwd } })
    onTestFinished(() => handle.dispose())
    const { session } = handle.agent
    const args = JSON.stringify({ media_kind: 'video' })
    const callId = ToolCallId('live-generated-video')
    const prompt = 'Generate a three-shot video for review.'
    session.append('turn/start', { turn: 1 })
    session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
      { type: 'text', text: prompt },
    ] }), { surfaceOp: 'append' })
    session.append('step/start', { turn: 1, step: 1 })
    session.append('assistant/message', { stream: [], turn: 1, step: 1, message: createMessage({ role: 'assistant',
      content: [{ type: 'tool-call', id: callId, name: 'jubian_media', arguments: args }],
      source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
    session.append('tool/call', { turn: 1, step: 1, callId, name: 'jubian_media', arguments: args })
    await scaffold.ctx.sessions.flush(session)
    await page.locator(`[data-row-key="session:${LIVE_SESSION}"]`).click({ timeout: 15000 })
    await page.getByText(prompt, { exact: true }).waitFor()
    const cards = page.locator('[data-chat-flow] [data-muse-inline-video]')
    expect(await cards.count()).toBe(0)

    makeVideo(join(scaffold.workspaceCwd, LIVE_VIDEO), ['black', 'white', 'black'])
    session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false, content: [
      { type: 'text', text: JSON.stringify({ path: LIVE_VIDEO }) },
    ] }) }, { surfaceOp: 'append' })
    await scaffold.ctx.sessions.flush(session)
    const director = cards.getByRole('region', { name: 'Video director', exact: true })
    await director.waitFor({ timeout: 15000 })
    const video = director.locator('[data-muse-shelf-video]')
    await expect.poll(() => video.getAttribute('aria-label')).toBe(LIVE_VIDEO)
    await expect.poll(() => video.evaluate(element => (element as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(1)
    expect(await video.evaluate(element => (element as HTMLVideoElement).paused)).toBe(true)

    const player = await video.elementHandle()
    if (player === null) throw Error('No mounted player after generation')
    try {
      session.append('step/end', { turn: 1, step: 1 })
      session.append('step/start', { turn: 1, step: 2 })
      session.append('deliverables/presented', { turn: 1, callId: ToolCallId('present-live-generated-video'), files: [{ path: LIVE_VIDEO }] })
      session.append('assistant/message', { stream: [], turn: 1, step: 2, message: createMessage({ role: 'assistant',
        content: [{ type: 'text', text: 'The new video is ready for review.' }],
        source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
      session.append('step/end', { turn: 1, step: 2 })
      session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await scaffold.ctx.sessions.flush(session)
      const file = page.locator('[data-presented-file]').filter({ hasText: LIVE_VIDEO })
      await file.waitFor()
      expect(await file.locator('video').count()).toBe(0)
      expect(await cards.count()).toBe(1)
      expect(await video.evaluate((element, original) => element === original, player)).toBe(true)
    } finally { await player.dispose() }
    expect(consoleWatch.pageErrors).toEqual([])
  }, 180000)

  it('replaces live cloud progress in place and plays the matched result on the first click', async () => {
    onTestFailed(() => saveFailureShot(page, 'session-video-live-cloud-progress'))
    const handle = await scaffold.ctx.agents.create({ sessionId: SessionId(LIVE_CLOUD_SESSION), meta: { cwd: scaffold.workspaceCwd } })
    onTestFinished(() => handle.dispose())
    const { session } = handle.agent
    const taskId = 123
    const browserRequested = Promise.withResolvers<undefined>()
    const releaseBrowser = Promise.withResolvers<undefined>()
    const videoPath = join(scaffold.workspaceCwd, LIVE_CLOUD_VIDEO)
    makeVideo(videoPath, ['black', 'white', 'black'])
    const bytes = await readFile(videoPath)
    const originalFetch = globalThis.fetch
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString()
      if (url !== LIVE_CLOUD_URL) return originalFetch(input, init)
      await browserRequested.promise
      return new Response(Uint8Array.from(bytes), { headers: { 'content-type': 'video/mp4' } })
    })
    const routeCloud = async (route: Route) => {
      browserRequested.resolve(undefined)
      await releaseBrowser.promise
      await route.abort().catch((_error: unknown) => { /* Source promotion may have already cancelled the request. */ })
    }
    try {
      await page.route(LIVE_CLOUD_URL, routeCloud)
      const startTool = (turn: number, key: string, name: string, input: object) => {
        const callId = ToolCallId(key)
        const args = JSON.stringify(input)
        session.append('step/start', { turn, step: 1 })
        session.append('assistant/message', { stream: [], turn, step: 1, message: createMessage({ role: 'assistant',
          content: [{ type: 'tool-call', id: callId, name, arguments: args }],
          source: { kind: 'model', provider: 'fixture', model: 'fixture' } }) }, { surfaceOp: 'append' })
        session.append('tool/call', { turn, step: 1, callId, name, arguments: args })
        return callId
      }
      const settleTool = (turn: number, callId: ToolCallId, output: object) => {
        session.append('tool/result', { turn, step: 1, message: createToolResultMessage({ callId, isError: false, content: [
          { type: 'text', text: JSON.stringify(output) },
        ] }) }, { surfaceOp: 'append' })
      }
      const prompt = 'Generate a cloud video with lanterns over water.'
      session.append('turn/start', { turn: 1 })
      session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [
        { type: 'text', text: prompt },
      ] }), { surfaceOp: 'append' })
      const submission = startTool(1, 'submit-live-cloud-video', 'jubian_storyboard', {
        method: 'submit_video', preview_path: join(scaffold.workspaceCwd, 'preview.json'), idempotency_key: 'one-live-cloud-video',
      })
      await scaffold.ctx.sessions.flush(session)
      await page.locator(`[data-row-key="session:${LIVE_CLOUD_SESSION}"]`).click({ timeout: 15000 })
      await page.getByText(prompt, { exact: true }).waitFor()
      const generation = page.locator('[data-chat-flow] [data-muse-video-generation]')
      await generation.waitFor({ timeout: 15000 })
      const progress = generation.getByRole('status')
      const director = generation.getByRole('region', { name: 'Video director', exact: true })
      await progress.waitFor()
      await expect.poll(() => progress.innerText()).toBe('Submitting video…')
      expect(await director.count()).toBe(0)
      const shell = await generation.elementHandle()
      const document = await page.locator('html').elementHandle()
      if (shell === null || document === null) throw Error('No mounted generation card')
      try {
        settleTool(1, submission, { status: 'submitted', task_id: String(taskId), task_status: 'running', put_sent: true })
        session.append('step/end', { turn: 1, step: 1 })
        session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
        await scaffold.ctx.sessions.flush(session)
        await expect.poll(() => progress.innerText()).toBe('Generating video…')
        expect(await director.count()).toBe(0)

        session.append('turn/start', { turn: 2 })
        const status = startTool(2, 'check-live-cloud-status', 'jubian_video', { method: 'task', task_id: taskId })
        settleTool(2, status, { task: { task_id: taskId, status: 'succeeded' } })
        session.append('step/end', { turn: 2, step: 1 })
        session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
        await scaffold.ctx.sessions.flush(session)
        await expect.poll(() => progress.innerText()).toBe('Preparing video for playback…')
        expect(await director.count()).toBe(0)

        session.append('turn/start', { turn: 3 })
        const poll = startTool(3, 'check-live-cloud-video', 'jubian_video', { method: 'subtasks', task_id: taskId })
        settleTool(3, poll, { subtasks: { rows: [{ parent_task_id: taskId, status: 'succeeded', video_url: LIVE_CLOUD_URL }] } })
        await scaffold.ctx.sessions.flush(session)
        await director.waitFor({ timeout: 15000 })
        expect(await page.locator('[data-chat-flow] [data-muse-video-director]').count()).toBe(1)
        expect(await generation.evaluate((element, original) => element === original, shell)).toBe(true)
        expect(await progress.count()).toBe(0)
        const player = director.locator('[data-muse-shelf-video]')
        await expect.poll(() => player.getAttribute('src')).toBe(LIVE_CLOUD_URL)
        expect(await director.getByRole('group', { name: 'Timeline zoom' }).isVisible()).toBe(false)
        await director.getByRole('button', { name: 'Play', exact: true }).click()
        await expect.poll(() => player.evaluate(element => (element as HTMLVideoElement).currentSrc), { timeout: 30000 })
          .toContain(`${new URL(page.url()).origin}/api/session-video?`)
        await expect.poll(() => player.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0)
        expect(await page.locator('html').evaluate((element, original) => element === original, document)).toBe(true)
      } finally {
        await shell.dispose()
        await document.dispose()
      }
      expect(consoleWatch.pageErrors).toEqual([])
    } finally {
      releaseBrowser.resolve(undefined)
      browserRequested.resolve(undefined)
      transport.mockRestore()
      await page.unroute(LIVE_CLOUD_URL, routeCloud)
    }
  }, 180000)
})
