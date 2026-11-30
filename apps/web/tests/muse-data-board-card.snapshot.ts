/** Replay in-chat Muse console destinations and the Data Board member API preview. */
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { expect, it } from 'vitest'
import { captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession, watchConsole,
  webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { REPO_ROOT, ZH_BROWSER_LOCALE } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/muse-data-board-card', import.meta.url))
const CONSOLE = 'https://muse.aigc-pipeline.cn/console'
const TARGET = `${CONSOLE}/data`
const REQUEST = '我想看一下榜单数据'
const REPLY = '可以在这里查看。'
const DISCUSSION = '项目说明里也提到了榜单数据。先别打开剧本库或我的用量。'
const CONSOLE_REQUEST = '打开剧本库，也打开我的用量'
const CONSOLE_REPLY = '这是你要查看的两个页面。'
const CONSOLE_PATHS = ['scripts', 'usage'] as const
const MEMBER_PATH = '/data/api/muse-client/data'
const COMPREHENSIVE = '综合热播榜'
const COMIC = '漫剧热播榜'
const BOARDS = {
  [COMPREHENSIVE]: {
    date: '2026-11-29',
    titles: ['海风来信', '月下归途', '山间的灯火照过归途却照不见十年前等在渡口的人也照不见她未曾寄出的那封信', '综合榜第四名'],
  },
  [COMIC]: { date: '2026-11-30', titles: ['雪原异闻', '星河画卷', '幻境旅人', '漫剧榜第四名'] },
} as const
type Board = keyof typeof BOARDS

interface HeldResponse {
  complete?: () => void
}

const ACCOUNT = 'snapshot-account'
const MEMBER_TOKEN = 'snapshot-data-board-member'
const labels = [
  { locale: ZH_BROWSER_LOCALE, title: '数据榜', select: '选择榜单', open: '打开完整榜单',
    openConsole: '打开', features: { scripts: '剧本库', usage: '我的用量' } },
  { locale: 'en-US', title: 'Data Board', select: 'Select ranking', open: 'Open full rankings',
    openConsole: 'Open', features: { scripts: 'Script Library', usage: 'My Usage' } },
] as const

async function expectRanks(surface: Locator, board: Board, count: number): Promise<void> {
  const { date, titles } = BOARDS[board]
  const dateText = surface.locator('time')
  await expect.poll(() => dateText.getAttribute('datetime')).toBe(date)
  const entries = surface.getByRole('listitem')
  await expect.poll(() => entries.count()).toBe(count)
  for (const [index, title] of titles.slice(0, count).entries()) {
    expect(await entries.nth(index).getByText(title, { exact: true }).count()).toBe(1)
  }
}

function completeBoardUrl(board: Board): string {
  const target = new URL(TARGET)
  target.search = new URLSearchParams({ platform: 'hongguo', board, period: 'day', date: BOARDS[board].date }).toString()
  return target.href
}

async function openDestination(page: Page, link: Locator, target: string, heading: string): Promise<void> {
  expect(await link.getAttribute('href')).toBe(target)
  const [destination] = await Promise.all([page.waitForEvent('popup'), link.click()])
  try {
    await destination.waitForURL(target)
    await destination.getByRole('heading', { name: heading, exact: true }).waitFor()
    expect(await destination.evaluate(() => window.opener === null)).toBe(true)
  } finally { await destination.close() }
}

it('opens requested console features and switches ranking previews without replacing the chat', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-data-board-card-'))
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  let holdNextComicRead: HeldResponse | undefined
  const stationReads: URL[] = []
  const station = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const { pathname } = url
    if (pathname === '/api/muse.account' && request.headers.cookie === `__Host-muse=${MEMBER_TOKEN}`) {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ username: ACCOUNT }))
      return
    }
    if (request.method !== 'GET' || pathname !== `${MEMBER_PATH}/boards/period`) {
      response.writeHead(404).end()
      return
    }
    if (request.headers['x-muse-account-token'] !== MEMBER_TOKEN) {
      response.writeHead(401).end()
      return
    }
    stationReads.push(url)
    const send = (result: object): void => {
      response.writeHead(200, { 'content-type': 'application/json', 'x-muse-data-authenticated': '1' }).end(JSON.stringify(result))
    }
    const board = url.searchParams.get('board')
    if (board !== COMPREHENSIVE && board !== COMIC) {
      response.writeHead(400).end()
      return
    }
    const { date, titles } = BOARDS[board]
    const complete = (): void => {
      if (response.destroyed) return
      send({ platform: 'hongguo', board, period: 'day', origin: 'live', date, start: date, end: date,
        days: [{ date, observedAt: `${date}T07:00:00Z` }],
        items: titles.map((title, index) => ({ position: index + 1,
          work: { id: `hongguo:${board === COMIC ? 'comic' : 'comprehensive'}-${index + 1}`, title, origin: 'live' } })),
      })
    }
    if (board === COMIC && holdNextComicRead !== undefined) {
      holdNextComicRead.complete = complete
      holdNextComicRead = undefined
      return
    }
    complete()
  })
  try {
    const listening = once(station, 'listening')
    station.listen(0, '127.0.0.1')
    await listening
    const address = station.address()
    if (address === null || typeof address === 'string') throw new Error('Missing Data Board fixture port')
    const origin = `http://127.0.0.1:${address.port}`
    const accountHome = join(root, 'account')
    await mkdir(accountHome, { mode: 0o700 })
    await writeFile(join(accountHome, 'session.json'), JSON.stringify({
      baseUrl: origin, cookie: `__Host-muse=${MEMBER_TOKEN}`, username: ACCOUNT, revision: 'recorded-board-account',
    }), { mode: 0o600 })
    const overlay = join(root, 'account.patch.json')
    await writeFile(overlay, JSON.stringify([{ insert: [
      { id: 'muse-account', name: '@deepseek-ai/dsh-muse-account',
        config: { baseUrl: origin, accountHome, remoteAccess: false } },
      { id: 'ui-muse-account', name: '@deepseek-ai/dsh-client-ui-muse-account',
        config: { feedbackUrl: 'https://account.example.invalid/feedback', dataBoardUrl: TARGET, consoleUrl: CONSOLE } },
    ] }]))
    scaffold = await launchWebScaffold({ extraOverlayPath: [overlay, join(REPO_ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml')],
      extraInstallAnchors: [join(REPO_ROOT, 'apps/desktop-host/package.json')] })
    const session = await seedSession(scaffold, await readFile(join(DIR, 'session.v4.jsonl'), 'utf8'), 'muse-data-board-card-recorded')
    const workspaceCwd = scaffold.workspaceCwd
    browser = await chromium.launch()
    const snapshots: string[] = []
    for (const { locale, title, select, open, openConsole, features } of labels) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 960 }, locale })
      try {
        const outgoing: string[] = []
        await page.context().route(`${new URL(TARGET).origin}/**`, async (route) => {
          const url = route.request().url()
          outgoing.push(url)
          const board = ([COMPREHENSIVE, COMIC] as const).find(value => completeBoardUrl(value) === url)
          const feature = CONSOLE_PATHS.find(path => `${CONSOLE}/${path}` === url)
          const heading = board ?? (feature === undefined ? undefined : features[feature])
          if (heading === undefined) { await route.abort(); return }
          await route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<link rel="icon" href="data:,"><h1>${heading}</h1>` })
        })
        const tripwire = watchConsole(page)
        await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
        const workspace = page.getByRole('treeitem').first()
        await workspace.waitFor({ timeout: 15000 })
        if (await workspace.getAttribute('aria-expanded') === 'false') await workspace.click()
        await page.locator(`[data-row-key="session:${session}"]`).click({ timeout: 15000 })

        const flow = page.locator('[data-chat-flow]').first()
        const card = flow.getByRole('region', { name: title, exact: true })
        const selector = card.getByRole('combobox', { name: select, exact: true })
        const openLink = card.getByRole('link', { name: open, exact: true })
        await selector.waitFor({ timeout: 15000 })
        const documentTimeOrigin = await page.evaluate(() => performance.timeOrigin)
        expect(await selector.inputValue()).toBe('comprehensive')
        await expectRanks(card, COMPREHENSIVE, 3)
        expect(await card.getByText(BOARDS[COMPREHENSIVE].titles[3], { exact: true }).count()).toBe(0)
        await flow.getByText(DISCUSSION, { exact: true }).waitFor()
        expect(await card.count()).toBe(1)
        expect(await page.locator('[data-rightbar-col]').getByRole('link', { name: open, exact: true }).count()).toBe(0)
        const request = await flow.getByText(REQUEST, { exact: true }).elementHandle()
        const reply = await flow.getByText(REPLY, { exact: true }).elementHandle()
        try {
          if (request === null || reply === null) throw new Error('Missing the recorded messages around the Data Board card')
          expect(await card.evaluate((element, { request, reply }) =>
            Boolean(request.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
            && Boolean(element.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING), { request, reply })).toBe(true)
        } finally {
          await Promise.all([request?.dispose(), reply?.dispose()])
        }
        const capture = async (board: Board): Promise<void> => {
          const aria = await captureStableAria(page, `[data-chat-flow] section[aria-label="${title}"]`, workspaceCwd)
          snapshots.push(`## ${locale} · ${board}\n\n${aria}`)
        }
        await capture(COMPREHENSIVE)
        await openDestination(page, openLink, completeBoardUrl(COMPREHENSIVE), COMPREHENSIVE)

        if (locale === ZH_BROWSER_LOCALE) {
          const held: HeldResponse = {}
          holdNextComicRead = held
          try {
            await selector.selectOption('comic')
            await expect.poll(() => held.complete !== undefined, { timeout: 15000 }).toBe(true)
            expect(await card.getByText(BOARDS[COMPREHENSIVE].titles[0], { exact: true }).count()).toBe(0)
            expect(await openLink.count()).toBe(0)
            await selector.selectOption('comprehensive')
            await expectRanks(card, COMPREHENSIVE, 3)
          } finally {
            holdNextComicRead = undefined
            held.complete?.()
          }
          await expectRanks(card, COMPREHENSIVE, 3)
        }

        await selector.selectOption('comic')
        await expectRanks(card, COMIC, 3)
        expect(await card.getByText(BOARDS[COMIC].titles[3], { exact: true }).count()).toBe(0)
        await capture(COMIC)
        await openDestination(page, openLink, completeBoardUrl(COMIC), COMIC)
        expect(await selector.inputValue()).toBe('comic')
        await expectRanks(card, COMIC, 3)

        const consoleRequest = await flow.getByText(CONSOLE_REQUEST, { exact: true }).elementHandle()
        const consoleReply = await flow.getByText(CONSOLE_REPLY, { exact: true }).elementHandle()
        try {
          if (consoleRequest === null || consoleReply === null) throw new Error('Missing the recorded messages around the console cards')
          for (const path of CONSOLE_PATHS) {
            const feature = features[path]
            const region = flow.getByRole('region', { name: feature, exact: true })
            const link = region.getByRole('link', { name: openConsole, exact: true })
            expect(await region.count()).toBe(1)
            expect(await region.evaluate((element, { consoleRequest, consoleReply }) =>
              Boolean(consoleRequest.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING)
              && Boolean(element.compareDocumentPosition(consoleReply) & Node.DOCUMENT_POSITION_FOLLOWING),
            { consoleRequest, consoleReply })).toBe(true)
            const aria = await captureStableAria(page, `[data-chat-flow] section[aria-label="${feature}"]`, workspaceCwd)
            snapshots.push(`## ${locale} · ${feature}\n\n${aria}`)
            await openDestination(page, link, `${CONSOLE}/${path}`, feature)
          }
        } finally {
          await Promise.all([consoleRequest?.dispose(), consoleReply?.dispose()])
        }
        expect(await selector.inputValue()).toBe('comic')
        await expectRanks(card, COMIC, 3)
        await selector.selectOption('comprehensive')
        await expectRanks(card, COMPREHENSIVE, 3)
        expect(await page.locator('[data-conversation-content]').getAttribute('data-conversation-session')).toBe(session)
        expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTimeOrigin)
        expect(await flow.locator('[data-chat-flow-kind="user"]').count()).toBe(3)
        expect(outgoing).toEqual([completeBoardUrl(COMPREHENSIVE), completeBoardUrl(COMIC),
          ...CONSOLE_PATHS.map(path => `${CONSOLE}/${path}`)])
        expect(page.context().pages()).toHaveLength(1)

        if (locale === ZH_BROWSER_LOCALE) {
          const narrowWidth = 390
          await page.setViewportSize({ width: narrowWidth, height: 844 })
          const drawer = page.locator('[data-sidebar-drawer]')
          await drawer.waitFor()
          if (await drawer.getAttribute('data-sidebar-collapsed') === null) {
            await page.locator('[data-slot="sidebar"]').getByRole('button', { name: '收起侧边栏', exact: true }).click()
          }
          await card.scrollIntoViewIfNeeded()
          expect(await openLink.isVisible()).toBe(true)
          const bounds = await card.boundingBox()
          if (bounds === null) throw new Error('Missing the visible Data Board card')
          expect(bounds.x).toBeGreaterThanOrEqual(0)
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(narrowWidth)
          await expect.poll(() => card.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
          await expect.poll(() => card.evaluate((element) => {
            const { x, y, height } = element.getBoundingClientRect()
            return element.contains(document.elementFromPoint(x + 10, y + height / 2))
          })).toBe(true)
        }
        expect(tripwire.pageErrors).toEqual([])
      } finally { await page.close() }
    }
    await compareOrRefreshGolden(join(DIR, 'ui.expected.md'), snapshots.join('\n\n'), webSnapshotMode())
    expect(stationReads.map(request => ({ path: request.pathname, query: Object.fromEntries(request.searchParams) })))
      .toEqual(expect.arrayContaining([
        { path: `${MEMBER_PATH}/boards/period`, query: { platform: 'hongguo', board: COMPREHENSIVE, period: 'day', origin: 'live' } },
        { path: `${MEMBER_PATH}/boards/period`, query: { platform: 'hongguo', board: COMIC, period: 'day', origin: 'live' } },
      ]))
  } finally {
    try { await browser?.close() } finally {
      try { await scaffold?.close() } finally {
        try {
          await new Promise<void>((resolve) => { station.close(() => { resolve() }); station.closeAllConnections() })
        } finally { await rm(root, { recursive: true, force: true }) }
      }
    }
  }
})
