// @vitest-environment jsdom
/** The page opens with or without the console's data, and the main button follows the visitor's machine. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import App from '../src/App'
import { en } from '../src/locales'

// The animated layer needs a GPU; these tests only need to know whether the hero asked for it.
vi.mock('../src/shader-stack', () => ({ default: () => <canvas data-testid="shader-canvas" /> }))

const sha256 = 'a'.repeat(64)
const win = { schemaVersion: 1, target: 'win-x64', version: '1.3.3', releasedAt: '2026-11-25T10:03:26.746Z', name: 'muse-med-1.3.3-win-x64.exe', size: 695243081, sha256,
  url: 'https://muse.tos-cn-beijing.volces.com/releases/1.3.3/win-x64/muse-med-1.3.3-win-x64.exe' }
const mac = { ...win, target: 'mac-arm64', version: '1.3.0', name: 'muse-med-1.3.0-mac-arm64.dmg', size: 665118893, sha256: 'b'.repeat(64),
  url: 'https://muse.tos-cn-beijing.volces.com/releases/1.3.0/mac-arm64/muse-med-1.3.0-mac-arm64.dmg' }
/** Synthetic feed entry: exercises the published-Android path while the public Android feed is still missing. */
const android = { ...win, target: 'android', version: '0.2.0', releasedAt: '2026-12-02T06:00:00.000Z', name: 'Muse-0.2.0.apk', size: 87645894, sha256: 'c'.repeat(64),
  url: 'https://muse.tos-cn-beijing.volces.com/releases/android/0.2.0/Muse-0.2.0.apk' }
const feed = { releases: { 'win-x64': win, 'mac-arm64': mac }, stale: false, readAt: '2026-11-29T00:00:00.000Z' }
const withAndroid = { ...feed, releases: { ...feed.releases, android } }

function stubFetch(answer: (url: string) => Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(answer))
}
function appearAs(userAgent: string, platform: string): void {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true })
}
/** The hero's eyebrow and headline, the two lines that name what the page is for. */
function heroTitle(): { eyebrow: string; headline: string } {
  const headline = within(screen.getByTestId('hero')).getByRole('heading', { level: 1 })
  return { eyebrow: headline.previousElementSibling?.textContent ?? '', headline: headline.textContent ?? '' }
}
function offerMotion(webgpu: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query }))
  if (webgpu) Object.defineProperty(window.navigator, 'gpu', { value: {}, configurable: true })
}
function cardOf(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { name })
  const card = heading.closest('article')
  if (!card) throw new Error(`no card around ${name}`)
  return card
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Reflect.deleteProperty(window.navigator, 'gpu')
  document.documentElement.lang = 'zh-CN'
})

describe('download page', () => {
  it('shows each desktop platform in its own block, with version, file name, size and digest, and puts Windows first for a Windows visitor', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
    const desktop = screen.getByTestId('desktop-downloads')
    expect(within(desktop).getByText('桌面端')).toBeTruthy()
    expect(within(screen.getByTestId('android-downloads')).getByText('手机端（安卓）')).toBeTruthy()
    const cards = (await screen.findAllByRole('heading', { level: 3 })).slice(0, 2)
    expect(cards.map(card => card.textContent)).toEqual(['Windows', 'Mac'])
    expect(within(desktop).getByText(win.name)).toBeTruthy()
    expect(within(desktop).getByText(mac.name)).toBeTruthy()
    expect(within(desktop).getAllByText('695.2 MB').length).toBeGreaterThan(0)
    expect(within(desktop).getAllByText(sha256).length).toBeGreaterThan(0)
    expect(within(desktop).getAllByText('文件名').length).toBe(2)
    const main = screen.getAllByRole('link', { name: /下载 Windows 版/u })[0]!
    expect(main.getAttribute('href')).toBe(win.url)
    expect(main.getAttribute('download')).not.toBeNull()
    expect(screen.getByText(/更新于 2026-11-25/u)).toBeTruthy()
  })

  it('copies a card digest from the folded checksum control', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    const writeText = vi.fn(async () => {})
    Object.defineProperty(window.navigator, 'clipboard', { value: { writeText }, configurable: true })
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
    const button = within(cardOf('Windows')).getByRole('button', { name: '复制校验值' })
    button.click()
    await waitFor(() => { expect(writeText).toHaveBeenCalledWith(sha256) })
    expect(await screen.findByText('已复制')).toBeTruthy()
  })

  it('offers the Mac installer to a Mac visitor', async () => {
    appearAs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    const links = await screen.findAllByRole('link', { name: /下载 Mac 版/u })
    expect(links[0]?.getAttribute('href')).toBe(mac.url)
    expect(screen.getAllByRole('heading', { level: 3 })[0]?.textContent).toBe('Mac')
  })

  it('tells an Intel Mac there is no installer for it instead of offering one', async () => {
    appearAs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')
    Object.defineProperty(window.navigator, 'userAgentData', { value: { getHighEntropyValues: async () => ({ architecture: 'x86' }) }, configurable: true })
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText(/这台 Mac 是 Intel 芯片/u)).toBeTruthy()
    const main = screen.getByRole('link', { name: /只有 Apple 芯片版/u })
    expect(main.getAttribute('aria-disabled')).toBe('true')
    expect(main.getAttribute('href')).toBeNull()
    expect(screen.queryByText('你的系统')).toBeNull()
    Object.defineProperty(window.navigator, 'userAgentData', { value: undefined, configurable: true })
  })

  it('still renders when the console has no data, and says so instead of failing', async () => {
    appearAs('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')
    stubFetch(async () => new Response('unavailable', { status: 503 }))
    render(<App />)
    await waitFor(() => { expect(screen.getAllByText('数据暂时读不到').length).toBeGreaterThan(0) })
    expect(screen.getAllByRole('button', { name: '重试' }).length).toBeGreaterThan(0)
    expect(screen.getAllByText(/没签名的包/u).length).toBeGreaterThan(0)
  })

  it('keeps the Android card in the phone block, with its own version, file, size and checksum, and a code to scan from a computer', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(withAndroid), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
    const desktop = screen.getByTestId('desktop-downloads')
    const mobile = screen.getByTestId('android-downloads')
    expect(within(desktop).queryByRole('link', { name: /下载安卓版/u })).toBeNull()
    expect(within(desktop).queryByText('安卓')).toBeNull()
    expect((await within(mobile).findByRole('link', { name: /下载安卓版/u })).getAttribute('href')).toBe(android.url)
    expect(within(mobile).getByText(android.name)).toBeTruthy()
    expect(within(mobile).getByText('87.6 MB')).toBeTruthy()
    expect(within(mobile).getByText(android.sha256)).toBeTruthy()
    expect(within(mobile).getByRole('img', { name: '用手机扫码下载' }).getAttribute('src')).toMatch(/^data:image\/svg\+xml/u)
    expect(screen.getByText('在安卓手机上打开')).toBeTruthy()
    expect(screen.getByText('iPhone')).toBeTruthy()
  })

  it('gives an Android phone visitor the Android app first in the phone block, without a code to scan', async () => {
    appearAs('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36', 'Linux armv81')
    stubFetch(async () => new Response(JSON.stringify(withAndroid), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('0.2.0 · 最新')).toBeTruthy()
    const mobile = screen.getByTestId('android-downloads')
    expect(within(mobile).getAllByRole('link', { name: /下载安卓版/u }).at(0)?.getAttribute('href')).toBe(android.url)
    expect(within(mobile).getByText('你的系统')).toBeTruthy()
    expect(screen.queryByRole('img', { name: '用手机扫码下载' })).toBeNull()
  })

  it('says the Android app is not out yet in the phone block, without a card or a dead link, while the desktop cards stay', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText(/安卓版还没有发布/u)).toBeTruthy()
    const desktop = screen.getByTestId('desktop-downloads')
    const mobile = screen.getByTestId('android-downloads')
    expect(within(mobile).queryByRole('link', { name: /下载安卓版/u })).toBeNull()
    expect(within(mobile).queryByRole('img', { name: '用手机扫码下载' })).toBeNull()
    expect(within(desktop).getByText(win.name)).toBeTruthy()
    expect(within(desktop).getByText(mac.name)).toBeTruthy()
  })

  it('makes desktop installers available during a mobile feed failure and retries Android from its own card', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    const mobile = Promise.withResolvers<Response>()
    let androidRequests = 0
    stubFetch(async (url) => {
      if (!url.endsWith('?target=android')) return Response.json(feed)
      if (++androidRequests === 1) return mobile.promise
      return Response.json({ ...withAndroid, releases: { android } })
    })
    render(<App />)
    expect((await screen.findAllByRole('link', { name: /下载 Windows 版/u }))[0]?.getAttribute('href')).toBe(win.url)
    expect(screen.queryByText(/安卓版还没有发布/u)).toBeNull()
    mobile.resolve(Response.json({ releases: {}, stale: false, readAt: null, unavailable: ['android'] }))
    const error = await screen.findByText('安卓版下载信息暂时读不到')
    expect(screen.queryByText(/安卓版还没有发布/u)).toBeNull()
    const card = error.closest('article')
    if (!card) throw Error('Android download card is missing')
    fireEvent.click(within(card).getByRole('button', { name: '重试' }))
    expect((await screen.findByRole('link', { name: /下载安卓版/u })).getAttribute('href')).toBe(android.url)
    expect(androidRequests).toBe(2)
  })

  it('asks a phone visitor to pass the link to a computer', async () => {
    appearAs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByRole('button', { name: /复制下载页链接/u })).toBeTruthy()
    expect(screen.queryByText(/· 最新/u)).toBeNull()
  })

  it('offers the desktop and the phone block from the first screen, desktop first on a computer', async () => {
    appearAs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')
    stubFetch(async () => Response.json(withAndroid))
    render(<App />)
    expect((await screen.findAllByRole('link', { name: /下载 Mac 版/u }))[0]?.getAttribute('href')).toBe(mac.url)
    const choices = within(screen.getByTestId('platform-choice')).getAllByRole('link')
    expect(choices.map(choice => [choice.textContent, choice.getAttribute('href')])).toEqual([
      ['桌面端（Mac / Windows）桌面端（Mac / Windows）', '#desktop'],
      ['手机端（安卓）手机端（安卓）', '#mobile'],
    ])
    expect(choices.every(choice => choice.getAttribute('download') === null)).toBe(true)
    expect(heroTitle()).toEqual({ eyebrow: 'MUSE 桌面端', headline: '把一整部短剧的工作，收进一台电脑。' })
    expect(screen.getByTestId('desktop-downloads').id).toBe('desktop')
    expect(screen.getByTestId('android-downloads').id).toBe('mobile')
    const order = screen.getByTestId('desktop-downloads').compareDocumentPosition(screen.getByTestId('android-downloads'))
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('leads with the phone block on an Android phone, in the choice and in the downloads section', async () => {
    appearAs('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36', 'Linux armv81')
    stubFetch(async () => Response.json(withAndroid))
    render(<App />)
    expect(await screen.findByText('0.2.0 · 最新')).toBeTruthy()
    const choices = within(screen.getByTestId('platform-choice')).getAllByRole('link')
    expect(choices.map(choice => choice.getAttribute('href'))).toEqual(['#mobile', '#desktop'])
    expect(heroTitle()).toEqual({ eyebrow: 'MUSE', headline: '把一整部短剧的工作，交给 Muse。' })
    const order = screen.getByTestId('android-downloads').compareDocumentPosition(screen.getByTestId('desktop-downloads'))
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('tells an iPhone visitor there is no iPhone app, first in the phone block, without offering a download for it', async () => {
    appearAs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone')
    stubFetch(async () => Response.json(withAndroid))
    render(<App />)
    expect((await screen.findAllByText('还没有 iPhone 版')).length).toBe(2)
    expect(heroTitle()).toEqual({ eyebrow: 'MUSE', headline: '把一整部短剧的工作，交给 Muse。' })
    const mobile = screen.getByTestId('android-downloads')
    const order = mobile.compareDocumentPosition(screen.getByTestId('desktop-downloads'))
    expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const cards = within(mobile).getAllByRole('heading', { level: 3 })
    expect(cards.map(card => card.textContent)).toEqual(['iPhone', '安卓'])
    const iphone = cardOf('iPhone')
    expect(within(iphone).getByText('你的系统')).toBeTruthy()
    expect(within(iphone).getByText('还没有 iPhone 版')).toBeTruthy()
    expect(within(iphone).queryByText(/主屏幕|Safari/u)).toBeNull()
    expect(within(iphone).queryByRole('link')).toBeNull()
    expect(screen.queryByRole('link', { name: /iPhone|iOS/u })).toBeNull()
  })

  it('fills the first screen only when the hero can run its animation, and otherwise keeps the hero to its content', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => Response.json(feed))
    offerMotion(false)
    render(<App />)
    expect(screen.getByTestId('hero').className).not.toMatch(/min-h-\[100svh\]/u)
    cleanup()
    offerMotion(true)
    render(<App />)
    expect(screen.getByTestId('hero').className).toMatch(/min-h-\[100svh\]/u)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
  })

  it('keeps a card for a desktop platform with no release, says it is not out, and offers no dead download for it', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => Response.json({ ...feed, releases: { 'mac-arm64': mac } }))
    render(<App />)
    const windows = await waitFor(() => cardOf('Windows'))
    expect(within(windows).getByText('Windows 版还没有发布')).toBeTruthy()
    expect(within(windows).queryByRole('link')).toBeNull()
    expect(within(windows).queryByRole('button', { name: '重试' })).toBeNull()
    expect(within(cardOf('Mac')).getByRole('link', { name: /下载 Mac 版/u }).getAttribute('href')).toBe(mac.url)
    const hero = screen.getAllByRole('link', { name: /Windows 版还没有发布/u })[0]!
    expect(hero.getAttribute('aria-disabled')).toBe('true')
    expect(hero.getAttribute('href')).toBeNull()
  })

  it('retries a desktop platform whose manifest could not be read from its own card', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    let desktopRequests = 0
    stubFetch(async (url) => {
      if (url.endsWith('?target=android')) return Response.json(withAndroid)
      return Response.json(++desktopRequests === 1 ? { ...feed, releases: { 'mac-arm64': mac }, unavailable: ['win-x64'] } : feed)
    })
    render(<App />)
    const windows = await waitFor(() => cardOf('Windows'))
    expect(within(windows).getByText('数据暂时读不到')).toBeTruthy()
    fireEvent.click(within(windows).getByRole('button', { name: '重试' }))
    expect((await screen.findAllByRole('link', { name: /下载 Windows 版/u }))[0]?.getAttribute('href')).toBe(win.url)
    expect(desktopRequests).toBe(2)
  })

  it('renders both blocks in English with sentence-case copy when the document declares English', async () => {
    document.documentElement.lang = 'en'
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · Latest')).toBeTruthy()
    expect(within(screen.getByTestId('desktop-downloads')).getByText('Desktop')).toBeTruthy()
    expect(within(screen.getByTestId('android-downloads')).getByText('Mobile (Android)')).toBeTruthy()
    expect(screen.getByText(en.desktopBody)).toBeTruthy()
    expect(screen.getByText(en.androidEmpty)).toBeTruthy()
    expect(screen.getAllByText('File name').length).toBe(2)
    expect(screen.getAllByText('Version').length).toBeGreaterThan(0)
    expect(en.desktopHeading).toBe('Desktop')
    expect(en.androidHeading).toBe('Mobile (Android)')
    expect(en.androidEmpty.startsWith('The Android app has not been released yet.')).toBe(true)
    expect(en.desktopBody.startsWith('One installer each for Mac and Windows')).toBe(true)
    expect(document.title).toBe('Download Muse')
  })
})

describe('promotional videos', () => {
  it('shows each video as a poster that loads nothing until play, then plays it from the public store with controls', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    const { container } = render(<App />)
    expect(container.querySelector('video')).toBeNull()
    const play = screen.getByRole('button', { name: '播放「这次更新了什么」' })
    expect(play.querySelector('img')?.getAttribute('src')).toMatch(/\/shots\/promo-1\.2\.9\.jpg$/u)
    expect(screen.getByRole('button', { name: '播放「有了故事，接下来呢？」' })).toBeTruthy()
    expect(screen.getByText('0:52')).toBeTruthy()
    play.click()
    const video = await waitFor(() => { const found = container.querySelector('video'); if (!found) throw new Error('no video'); return found })
    expect(video.getAttribute('src')).toBe('https://muse.tos-cn-beijing.volces.com/site/promo/muse-1.2.9.mp4')
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.getAttribute('preload')).toBe('none')
    // A video the store cannot serve goes back to its poster with a note, not a broken player.
    video.dispatchEvent(new Event('error'))
    expect(await screen.findByText('视频暂时放不出来，稍后再试。')).toBeTruthy()
    expect(container.querySelector('video')).toBeNull()
  })
})
