// @vitest-environment jsdom
/** The page opens with or without the console's data, and the main button follows the visitor's machine. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import App from '../src/App'

const sha256 = 'a'.repeat(64)
const win = { schemaVersion: 1, target: 'win-x64', version: '1.3.3', releasedAt: '2026-11-25T10:03:26.746Z', name: 'muse-med-1.3.3-win-x64.exe', size: 695243081, sha256,
  url: 'https://muse.tos-cn-beijing.volces.com/releases/1.3.3/win-x64/muse-med-1.3.3-win-x64.exe' }
const mac = { ...win, target: 'mac-arm64', version: '1.3.0', name: 'muse-med-1.3.0-mac-arm64.dmg', size: 665118893, sha256: 'b'.repeat(64),
  url: 'https://muse.tos-cn-beijing.volces.com/releases/1.3.0/mac-arm64/muse-med-1.3.0-mac-arm64.dmg' }
const android = { ...win, target: 'android', version: '0.2.0', releasedAt: '2026-12-02T06:00:00.000Z', name: 'Muse-0.2.0.apk', size: 87645894, sha256: 'c'.repeat(64),
  url: 'https://muse.tos-cn-beijing.volces.com/releases/android/0.2.0/Muse-0.2.0.apk' }
const feed = { releases: { 'win-x64': win, 'mac-arm64': mac }, stale: false, readAt: '2026-11-29T00:00:00.000Z' }
const withAndroid = { ...feed, releases: { ...feed.releases, android } }

function stubFetch(answer: () => Promise<Response>): void {
  vi.stubGlobal('fetch', vi.fn(answer))
}
function appearAs(userAgent: string, platform: string): void {
  Object.defineProperty(window.navigator, 'userAgent', { value: userAgent, configurable: true })
  Object.defineProperty(window.navigator, 'platform', { value: platform, configurable: true })
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('download page', () => {
  it('shows each platform with its version, size and digest, and puts Windows first for a Windows visitor', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
    const cards = (await screen.findAllByRole('heading', { level: 3 })).slice(0, 2)
    expect(cards.map(card => card.textContent)).toEqual(['Windows', 'Mac'])
    expect(screen.getAllByText('695.2 MB').length).toBeGreaterThan(0)
    expect(screen.getAllByText(sha256).length).toBeGreaterThan(0)
    const main = screen.getAllByRole('link', { name: /下载 Windows 版/u })[0]!
    expect(main.getAttribute('href')).toBe(win.url)
    expect(main.getAttribute('download')).not.toBeNull()
    expect(screen.getByText(/更新于 2026-11-25/u)).toBeTruthy()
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

  it('offers the Android app under 手机版, with a code to scan from a computer, and leaves the desktop cards as they were', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(withAndroid), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('1.3.3 · 最新')).toBeTruthy()
    expect(screen.getByText('电脑版')).toBeTruthy()
    expect(screen.getByText('手机版')).toBeTruthy()
    expect(screen.getByRole('link', { name: /下载安卓版/u }).getAttribute('href')).toBe(android.url)
    expect(screen.getByRole('img', { name: '用手机扫码下载' }).getAttribute('src')).toMatch(/^data:image\/svg\+xml/u)
    expect(screen.getByText('在安卓手机上打开')).toBeTruthy()
    expect(screen.getByText('iPhone')).toBeTruthy()
  })

  it('gives an Android phone visitor the Android app first, without a code to scan', async () => {
    appearAs('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Mobile Safari/537.36', 'Linux armv81')
    stubFetch(async () => new Response(JSON.stringify(withAndroid), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('0.2.0 · 最新')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: /下载安卓版/u }).at(0)?.getAttribute('href')).toBe(android.url)
    expect(screen.queryByRole('img', { name: '用手机扫码下载' })).toBeNull()
  })

  it('says the Android app is not out yet when the console has no Android manifest', async () => {
    appearAs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByText('安卓版还没有发布')).toBeTruthy()
  })

  it('asks a phone visitor to pass the link to a computer', async () => {
    appearAs('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'iPhone')
    stubFetch(async () => new Response(JSON.stringify(feed), { status: 200 }))
    render(<App />)
    expect(await screen.findByRole('button', { name: /复制下载页链接/u })).toBeTruthy()
    expect(screen.queryByText(/· 最新/u)).toBeNull()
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
