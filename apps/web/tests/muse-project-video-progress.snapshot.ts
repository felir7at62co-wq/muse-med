/** Replay project progress and verify clip selection and bounded playback in the same conversation. */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser } from 'playwright'
import { expect, it, vi } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession, watchConsole, webSnapshotMode,
  type WebScaffold } from './scaffold.ts'
import { REPO_ROOT, ZH_BROWSER_LOCALE } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/muse-project-video-progress', import.meta.url))
const PROJECT_ID = 4543
const PROJECT_NAME = '样片进度验收项目'
const PROJECT_PAGE = 'https://web.jubianai.net/script/detail'
const TARGET = 'https://web.jubianai.net/script/detail?id=4543'
const TOKEN = 'jubian-progress-snapshot-token'
const REQUEST = '看一下项目 4543 的出片进度'
const DISCUSSION = '项目 4543 的周会约在下午。'
const FOLLOW_UP = '看看刚完成的镜头'
const LATEST_ATTEMPT = 105
const OTHER_ATTEMPT = 104
const MEDIA_ORIGIN = 'https://jubian-aigc.tos-cn-beijing.volces.com'
const LATEST_VIDEO = `${MEDIA_ORIGIN}/progress-${LATEST_ATTEMPT}.mp4`
const OTHER_VIDEO = `${MEDIA_ORIGIN}/progress-${OTHER_ATTEMPT}.mp4`
const DIRECTOR = '[data-chat-flow] [data-muse-video-view-request] [data-muse-video-director]'
const SHOTS = [1, 2, 3, 4, 5].map(id => ({ id, scriptId: PROJECT_ID, storyboardName: `测试镜头 ${id}` }))
const ATTEMPTS = [
  { id: 101, storyboardId: 1, taskStatus: 'succeeded' },
  { id: 102, storyboardId: 2, taskStatus: 'running' },
  { id: 103, storyboardId: 3, taskStatus: 'failed' },
  { id: 104, storyboardId: 4, taskStatus: 'succeeded' },
  { id: 105, storyboardId: 1, taskStatus: 'succeeded' },
].map(attempt => ({ ...attempt, scriptId: PROJECT_ID, taskType: 1,
  createTime: attempt.id === LATEST_ATTEMPT ? '2026-11-29 10:04:00' : '2026-11-29 10:00:00' }))
const LABELS = [
  { locale: ZH_BROWSER_LOCALE, card: '项目出片进度', open: '打开项目', counts: ['已完成', '生成中', '失败'] },
  { locale: 'en-US', card: 'Project video progress', open: 'Open project', counts: ['Completed', 'Generating', 'Failed'] },
] as const

it('opens the project, switches completed videos and plays a selected segment without refreshing the conversation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-project-video-progress-'))
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  const reads: string[] = []
  const station = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    if (request.headers.authorization !== `Bearer ${TOKEN}`) { response.writeHead(401).end(); return }
    reads.push(url.pathname)
    const send = (data: object): void => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ code: 200, data }))
    }
    if (request.method === 'GET' && url.pathname === `/prod-api/aigc/script/${PROJECT_ID}`) {
      send({ id: PROJECT_ID, scriptName: PROJECT_NAME, productionType: 0 })
      return
    }
    const inventory = '/prod-api/aigc/storyboard/list'
    const tasks = '/prod-api/admin/aigc/video/task/list'
    const subtasks = '/prod-api/admin/aigc/video/task/sub/list'
    const page = 'pageNum=1&pageSize=100'
    const listQuery = `?scriptId=${PROJECT_ID}&${page}`
    if (request.method === 'GET' && url.pathname === inventory && url.search === listQuery) {
      send({ rows: SHOTS, total: SHOTS.length })
      return
    }
    if (request.method === 'GET' && url.pathname === tasks && url.search === `${listQuery}&orderByColumn=createTime&orderBy=desc`) {
      send({ rows: ATTEMPTS, total: ATTEMPTS.length })
      return
    }
    if (request.method === 'POST' && url.pathname === subtasks && url.search === `?${page}`) {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => { body += chunk })
      request.once('end', () => {
        const attempt = ATTEMPTS.find(row => body === JSON.stringify({ aigcVideoTaskId: row.id }))
        if (attempt === undefined) { response.writeHead(400).end(); return }
        const playbackUrl = attempt.id === LATEST_ATTEMPT ? LATEST_VIDEO : attempt.id === OTHER_ATTEMPT ? OTHER_VIDEO : undefined
        const rows = attempt.taskStatus === 'succeeded' ? [{
          id: 100 + attempt.id, aigcVideoTaskId: attempt.id, scriptId: PROJECT_ID, storyboardId: attempt.storyboardId,
          taskStatus: 'succeeded', resultList: playbackUrl === undefined ? [] : [{ tosVideoUrl: playbackUrl }],
        }] : []
        send({ rows, total: rows.length })
      })
      return
    }
    response.writeHead(404).end()
  })
  vi.stubEnv('JUBIANAI_ADMIN_TOKEN', TOKEN)
  try {
    const listening = once(station, 'listening')
    station.listen(0, '127.0.0.1')
    await listening
    const address = station.address()
    if (address === null || typeof address === 'string') throw new Error('Missing Jubian fixture port')
    const baseUrl = `http://127.0.0.1:${address.port}/prod-api`
    const overlay = join(root, 'project-progress.patch.json')
    await writeFile(overlay, JSON.stringify([{ insert: [
      { id: 'tool-jubian', name: '@deepseek-ai/dsh-tool-jubian',
        config: { baseUrl, workspaceSecrets: false, projectPageUrl: PROJECT_PAGE } },
    ] }]))
    const fixturePath = join(DIR, 'session.v4.jsonl')
    scaffold = await launchWebScaffold({
      extraOverlayPath: [overlay, join(REPO_ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml'),
        join(REPO_ROOT, 'apps/web/tests/session-video.overlay.yml')],
      extraInstallAnchors: [join(REPO_ROOT, 'packages/jubian/tool-jubian/package.json')],
      profile: { hmr: false, packages: [
        { dir: join(REPO_ROOT, 'packages/drama/session-video') },
        { dir: join(REPO_ROOT, 'packages/client/ui-session-video') },
        { dir: join(REPO_ROOT, 'packages/bundle/muse-video-ui'), enabled: true },
      ] },
      replayFixture: fixturePath,
      compareReplaySession: false,
    })
    const fixture = await readFile(fixturePath, 'utf8')
    const split = fixture.indexOf('\n{"type":"turn/start","data":{"turn":3}}\n')
    if (split < 0) throw new Error('The project recording lacks the follow-up turn')
    const session = await seedSession(scaffold, fixture.slice(0, split + 1), 'muse-project-video-progress-recorded')
    const videoPath = join(root, 'progress.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=10:d=6',
      '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', videoPath])
    const videoBytes = await readFile(videoPath)
    const snapshots: string[] = []
    browser = await chromium.launch()
    for (const { locale, card: name, open, counts } of LABELS) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale })
      try {
        const outgoing: string[] = []
        const clips: string[] = []
        await page.context().route(`${MEDIA_ORIGIN}/**`, async (route) => {
          const request = route.request()
          clips.push(request.url())
          if (request.url() !== LATEST_VIDEO && request.url() !== OTHER_VIDEO) { await route.abort(); return }
          const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' }
          const range = request.headers().range
          if (range === undefined) { await route.fulfill({ headers, body: videoBytes }); return }
          const match = /^bytes=(\d+)-(\d*)$/u.exec(range)
          const start = Number(match?.[1])
          const end = match?.[2] ? Math.min(Number(match[2]), videoBytes.length - 1) : videoBytes.length - 1
          if (!Number.isSafeInteger(start) || start < 0 || start > end) {
            await route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${videoBytes.length}` } })
            return
          }
          await route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${videoBytes.length}` },
            body: videoBytes.subarray(start, end + 1) })
        })
        await page.context().route(`${new URL(PROJECT_PAGE).origin}/**`, async (route) => {
          const url = route.request().url()
          outgoing.push(url)
          if (url !== TARGET) { await route.abort(); return }
          await route.fulfill({ contentType: 'text/html; charset=utf-8',
            body: `<link rel="icon" href="data:,"><h1>${PROJECT_NAME}</h1>` })
        })
        const tripwire = watchConsole(page)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        const workspace = page.getByRole('treeitem').first()
        await workspace.waitFor({ timeout: 15000 })
        if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
        await page.locator(`[data-row-key="session:${session}"]`).click({ timeout: 15000 })

        const flow = page.locator('[data-chat-flow]').first()
        const card = flow.getByRole('region', { name, exact: true })
        const link = card.getByRole('link', { name: open, exact: true })
        await card.getByText(PROJECT_NAME, { exact: true }).waitFor({ timeout: 15000 })
        await flow.getByText(DISCUSSION, { exact: true }).waitFor()
        expect(await card.count()).toBe(1)
        const request = await flow.getByText(REQUEST, { exact: true }).elementHandle()
        if (request === null) throw new Error('The project progress request left the conversation')
        try {
          expect(await card.evaluate((element, earlier) =>
            Boolean(element.compareDocumentPosition(earlier) & Node.DOCUMENT_POSITION_PRECEDING), request)).toBe(true)
        } finally { await request.dispose() }
        expect(await card.locator('dt').allTextContents()).toEqual(counts)
        expect(await card.locator('dd').allTextContents()).toEqual(['2', '1', '1'])
        expect(await link.getAttribute('href')).toBe(TARGET)
        expect(await link.getAttribute('rel')).toContain('noopener')
        expect(outgoing).toEqual([])
        const selection = page.locator('[data-conversation-content]')
        const time = await page.evaluate(() => performance.timeOrigin)
        const [project] = await Promise.all([page.waitForEvent('popup'), link.click()])
        try {
          await project.waitForURL(TARGET)
          await project.getByRole('heading', { name: PROJECT_NAME, exact: true }).waitFor()
          expect(await project.evaluate(() => window.opener === null)).toBe(true)
          expect(outgoing).toEqual([TARGET])
        } finally { await project.close() }
        expect(await selection.getAttribute('data-conversation-session')).toBe(session)
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(time)
        expect(await card.locator('dd').allTextContents()).toEqual(['2', '1', '1'])
        const aria = await captureStableAria(page, `[data-chat-flow] section[aria-label="${name}"]`, scaffold.workspaceCwd)
        snapshots.push(`## ${locale}\n\n${aria}`)
        if (locale === ZH_BROWSER_LOCALE) {
          const director = page.locator(DIRECTOR)
          expect(await director.count()).toBe(0)
          expect(clips).toEqual([])
          const input = page.locator('[data-composer-input][contenteditable="true"]').last()
          await input.fill(FOLLOW_UP)
          const [settledSession] = await Promise.all([scaffold.whenTurnSettled(), input.press('Enter')])
          expect(settledSession).toBe(session)
          await flow.getByText(FOLLOW_UP, { exact: true }).waitFor()
          await director.waitFor({ timeout: 15000 })
          const player = director.locator('video')
          const picker = director.getByRole('combobox', { name: '选择视频', exact: true })
          await picker.waitFor()
          expect(await picker.locator('option').allTextContents()).toEqual(['测试镜头 1', '测试镜头 4'])
          expect(await picker.locator('option:checked').textContent()).toBe('测试镜头 1')
          expect(await player.getAttribute('src')).toBe(LATEST_VIDEO)
          expect(await player.evaluate((video: HTMLVideoElement) => video.paused && video.currentTime === 0)).toBe(true)
          const heading = await captureStableAria(page, `${DIRECTOR} h2`, scaffold.workspaceCwd)
          const choices = await picker.ariaSnapshot()
          const play = director.getByRole('button', { name: '播放', exact: true })
          await play.click()
          await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)

          await picker.selectOption({ label: '测试镜头 4' })
          await expect.poll(() => player.getAttribute('src')).toBe(OTHER_VIDEO)
          expect(await player.evaluate((video: HTMLVideoElement) => video.paused && video.currentTime === 0)).toBe(true)
          await play.click()
          await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0)
          expect(clips).toContain(LATEST_VIDEO)
          expect(clips).toContain(OTHER_VIDEO)
          await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.ended), { timeout: 12000 }).toBe(true)

          const zoom = director.getByRole('group', { name: '视频轨道缩放', exact: true })
          const details = director.getByText('选择片段', { exact: true })
          expect(await zoom.isVisible()).toBe(false)
          await details.click()
          await zoom.waitFor()
          const start = director.getByRole('spinbutton', { name: '片段起点（秒）', exact: true })
          const end = director.getByRole('spinbutton', { name: '片段终点（秒）', exact: true })
          const playSegment = director.getByRole('button', { name: '播放所选片段', exact: true })
          await start.fill('1')
          await end.fill('2')
          const segment = director.getByRole('button', { name: '画面片段 1 · 1.00–2.00', exact: true })
          expect(await segment.getAttribute('aria-pressed')).toBe('true')
          const segmentControls = await Promise.all([start.ariaSnapshot(), end.ariaSnapshot(), playSegment.ariaSnapshot()])
          await player.evaluate((video: HTMLVideoElement) => {
            video.addEventListener('playing', () => { video.dataset.segmentStartTime = String(video.currentTime) }, { once: true })
          })
          await playSegment.click()
          await expect.poll(() => player.evaluate((video: HTMLVideoElement) => Number(video.dataset.segmentStartTime))).toBeCloseTo(1, 1)
          await expect.poll(() => player.evaluate((video: HTMLVideoElement) => ({
            paused: video.paused, ended: video.ended, time: Number(video.currentTime.toFixed(2)),
          })), { timeout: 8000 }).toEqual({ paused: true, ended: false, time: 2 })
          await details.click()
          await zoom.waitFor({ state: 'hidden' })

          expect(await selection.getAttribute('data-conversation-session')).toBe(session)
          expect(await page.evaluate(() => performance.timeOrigin)).toBe(time)
          snapshots.push(`## Completed videos and segment selection in the same conversation\n\n${[heading, choices, ...segmentControls].join('\n')}`)
        }
        expect(tripwire.pageErrors).toEqual([])
      } finally { await page.close() }
    }
    expect(reads).toContain(`/prod-api/aigc/script/${PROJECT_ID}`)
    expect(reads).toContain('/prod-api/aigc/storyboard/list')
    expect(reads).toContain('/prod-api/admin/aigc/video/task/list')
    expect(reads).toContain('/prod-api/admin/aigc/video/task/sub/list')
    await compareOrRefreshGolden(join(DIR, 'ui.expected.md'), snapshots.join('\n\n'), webSnapshotMode())
  } finally {
    try { await browser?.close() }
    finally {
      try { await scaffold?.close() }
      finally {
        await new Promise<void>((resolve) => {
          station.close(() => { resolve() })
          station.closeAllConnections()
        })
        vi.unstubAllEnvs()
        await rm(root, { recursive: true, force: true })
      }
    }
  }
})
