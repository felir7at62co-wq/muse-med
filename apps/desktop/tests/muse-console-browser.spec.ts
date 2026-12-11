/** Console browser leases carry the person's console login in one in-memory partition and stay on the console origin. */
import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi, type Mock } from 'vitest'
import type { DesktopBrowserReservation } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'

type RequestDetails = { url: string; resourceType: string; webContentsId?: number }
type RequestListener = (details: RequestDetails, callback: (response: { cancel: boolean }) => void) => void

const electron = vi.hoisted(() => {
  const sessions = new Map<string, {
    cookies: { set: Mock<(details: object) => Promise<void>>; remove: Mock<(url: string, name: string) => Promise<void>> }
    beforeRequest?: RequestListener
  }>()
  const fromPartition = vi.fn((partition: string) => {
    let entry = sessions.get(partition)
    if (entry === undefined) {
      entry = { cookies: {
        set: vi.fn<(details: object) => Promise<void>>(async () => {}),
        remove: vi.fn<(url: string, name: string) => Promise<void>>(async () => {}),
      } }
      sessions.set(partition, entry)
    }
    const owned = entry
    return {
      cookies: owned.cookies,
      setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(), setDevicePermissionHandler: vi.fn(),
      setDisplayMediaRequestHandler: vi.fn(), on: vi.fn(),
      webRequest: { onBeforeRequest: vi.fn((listener: RequestListener) => { owned.beforeRequest = listener }), onResponseStarted: vi.fn() },
    }
  })
  return { sessions, fromPartition, openExternal: vi.fn(async () => {}) }
})
vi.mock('electron', () => ({ app: { isPackaged: true }, session: { fromPartition: electron.fromPartition }, shell: { openExternal: electron.openExternal } }))
const { DesktopBrowserGuests, MUSE_CONSOLE_BROWSER_WORKSPACE } = await import('../src/browser-guests.ts')
const { DESKTOP_IPC } = await import('../src/ipc.ts')

const origin = 'https://console.example'
const login = { origin, name: '__Host-muse', token: 'fixture-token' }
const cookie = { url: origin, name: '__Host-muse', value: 'fixture-token', secure: true, httpOnly: true, sameSite: 'strict', path: '/' }

afterEach(() => {
  electron.sessions.clear()
  vi.clearAllMocks()
})

function cookies(partition: string) {
  const entry = electron.sessions.get(partition)
  if (entry === undefined) throw new Error(`no session for ${partition}`)
  return entry.cookies
}

function owner() { return Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() }) }

function attach(contents: ReturnType<typeof owner>, reservation: DesktopBrowserReservation) {
  const guest = Object.assign(new EventEmitter(), {
    id: 7, url: `about:blank#${reservation.lease}`, opener: undefined as ((details: { url: string }) => { action: string }) | undefined,
    getURL() { return this.url },
    isDestroyed: () => false,
    close: vi.fn(),
    setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) { this.opener = handler },
  })
  const attachEvent = { preventDefault: vi.fn() }
  contents.emit('will-attach-webview', attachEvent, {}, { src: guest.url, partition: reservation.partition })
  expect(attachEvent.preventDefault).not.toHaveBeenCalled()
  contents.emit('did-attach-webview', {}, guest)
  guest.emit('dom-ready')
  const navigate = (url: string, isMainFrame = true) => {
    const event = { url, isMainFrame, preventDefault: vi.fn() }
    guest.emit('will-frame-navigate', event)
    return event.preventDefault.mock.calls.length > 0
  }
  const redirect = (url: string) => {
    const event = { preventDefault: vi.fn() }
    guest.emit('will-redirect', event, url, false, true)
    return event.preventDefault.mock.calls.length > 0
  }
  const press = (key: string, extra: Record<string, boolean> = {}) => { guest.emit('before-input-event', {}, { type: 'keyDown', key, ...extra }) }
  return { guest, navigate, redirect, press }
}

function guests() {
  const browser = new DesktopBrowserGuests(() => 'http://127.0.0.1:4100/')
  const contents = owner()
  browser.bind({ webContents: contents } as never, () => () => {})
  return { browser, contents }
}

it('refuses console leases while signed out and for pages on another origin', async () => {
  const { browser, contents } = guests()
  await expect(browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)).rejects.toThrow('not signed in')
  browser.setMuseConsoleSession(login)
  await expect(browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE, undefined, 'https://other.example/tasks'))
    .rejects.toThrow('console origin')
  const reservation = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE, undefined, `${origin}/console/tasks?embed=card`)
  expect(reservation.partition).toMatch(/^muse-console-[0-9a-f-]{36}$/u)
})

it('stores the login in one in-memory partition, follows session changes and clears it on sign-out', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const first = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(first.partition.startsWith('persist:')).toBe(false)
  expect(cookies(first.partition).set.mock.calls).toEqual([[cookie]])
  const second = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(second.partition).toBe(first.partition)
  expect(second.lease).not.toBe(first.lease)
  expect(cookies(first.partition).set).toHaveBeenCalledOnce()

  browser.setMuseConsoleSession({ origin, name: '__Host-muse', token: 'fixture-switched' })
  await expect.poll(() => cookies(first.partition).set.mock.calls.at(-1)).toEqual([{ ...cookie, value: 'fixture-switched' }])
  expect(cookies(first.partition).remove).not.toHaveBeenCalled()
  browser.setMuseConsoleSession(null)
  await expect.poll(() => cookies(first.partition).remove.mock.calls).toEqual([[origin, '__Host-muse']])
  await expect(browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)).rejects.toThrow('not signed in')

  browser.setMuseConsoleSession({ origin: 'https://moved.example', name: '__Host-muse', token: 'fixture-moved' })
  await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE, undefined, 'https://moved.example/console')
  expect(cookies(first.partition).set.mock.calls.at(-1)).toEqual([{ ...cookie, url: 'https://moved.example', value: 'fixture-moved' }])
})

it('leaves other workspaces without the login and without the origin pin', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const other = browser.acquire(contents as never, 'session:test')
  const consoleLease = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(other.partition).not.toBe(consoleLease.partition)
  expect(cookies(other.partition).set).not.toHaveBeenCalled()
  const page = attach(contents, other)
  expect(page.navigate('https://other.example/')).toBe(false)
  expect(page.redirect('https://other.example/')).toBe(false)
  const request = vi.fn()
  electron.sessions.get(other.partition)?.beforeRequest?.({ url: 'https://other.example/', resourceType: 'mainFrame' }, request)
  await expect.poll(() => request.mock.calls).toEqual([[{ cancel: false }]])
})

async function consoleRequest(partition: string, url = origin, resourceType = 'xhr') {
  const listener = electron.sessions.get(partition)?.beforeRequest
  if (listener === undefined) throw new Error('missing console request listener')
  return await new Promise<boolean>((resolve) => { listener({ url, resourceType }, (answer) => { resolve(answer.cancel) }) })
}

it('refuses a reservation and blocks existing requests when a same-origin account switch cannot write its cookie', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const first = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  const operations = cookies(first.partition)
  operations.set.mockRejectedValue(new Error('write failed'))
  browser.setMuseConsoleSession({ origin, name: '__Host-muse', token: 'fixture-switched' })
  await expect(browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)).rejects.toThrow('console login')
  expect(await consoleRequest(first.partition)).toBe(true)

  operations.set.mockResolvedValue(undefined)
  const next = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(next.partition).toBe(first.partition)
  expect(operations.set.mock.calls.at(-1)).toEqual([{ ...cookie, value: 'fixture-switched' }])
  expect(await consoleRequest(next.partition)).toBe(false)
})

it('rejects a waiting reservation when the Host switches to another login', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const first = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  const started = Promise.withResolvers<undefined>()
  const pending = Promise.withResolvers<undefined>()
  cookies(first.partition).set.mockImplementationOnce(() => {
    started.resolve(undefined)
    return pending.promise
  })
  browser.setMuseConsoleSession({ origin, name: '__Host-muse', token: 'fixture-pending' })
  const outcome = browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE).then(
    () => undefined,
    (error: unknown) => error,
  )
  await started.promise
  browser.setMuseConsoleSession({ origin, name: '__Host-muse', token: 'fixture-latest' })
  const blocked = await consoleRequest(first.partition).finally(() => { pending.resolve(undefined) })
  const failure = await outcome
  expect(failure instanceof Error ? failure.message : failure).toContain('console login')
  expect(blocked).toBe(true)
  const latest = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(cookies(latest.partition).set.mock.calls.at(-1)).toEqual([{ ...cookie, value: 'fixture-latest' }])
  expect(await consoleRequest(latest.partition)).toBe(false)
})

it('blocks console requests after sign-out even when clearing the cookie fails', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const first = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  cookies(first.partition).remove.mockRejectedValueOnce(new Error('remove failed'))
  browser.setMuseConsoleSession(null)
  await expect.poll(() => cookies(first.partition).remove.mock.calls.length).toBe(1)
  expect(await consoleRequest(first.partition)).toBe(true)
  await expect(browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)).rejects.toThrow('not signed in')

  browser.setMuseConsoleSession({ origin: 'https://moved.example', name: '__Host-muse', token: 'fixture-moved' })
  const latest = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE, undefined, 'https://moved.example/console')
  expect(cookies(first.partition).remove.mock.calls).toEqual([[origin, '__Host-muse'], [origin, '__Host-muse']])
  expect(await consoleRequest(latest.partition, 'https://moved.example')).toBe(false)
})

it('keeps a console lease on the console origin and opens other http(s) links in the system browser', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const reservation = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  const page = attach(contents, reservation)
  expect(page.navigate(`${origin}/console/scripts/3`)).toBe(false)
  expect(page.navigate('https://other.example/help')).toBe(true)
  expect(electron.openExternal.mock.calls).toEqual([['https://other.example/help']])
  expect(page.navigate('file:///etc/hosts')).toBe(true)
  expect(page.navigate('http://127.0.0.1:4100/')).toBe(true)
  expect(electron.openExternal).toHaveBeenCalledOnce()
  expect(page.navigate('https://other.example/frame', false)).toBe(false)
  expect(page.redirect('https://other.example/sso')).toBe(true)
  expect(page.redirect(`${origin}/console/tasks`)).toBe(false)

  expect(page.guest.opener?.({ url: 'https://other.example/popup' })).toEqual({ action: 'deny' })
  expect(electron.openExternal.mock.calls.at(-1)).toEqual(['https://other.example/popup'])
  expect(contents.send).not.toHaveBeenCalled()
  expect(page.guest.opener?.({ url: `${origin}/console/feedback` })).toEqual({ action: 'deny' })
  expect(contents.send).toHaveBeenCalledOnce()

  const beforeRequest = electron.sessions.get(reservation.partition)?.beforeRequest
  const answer = async (url: string, resourceType: string) => {
    const callback = vi.fn()
    beforeRequest?.({ url, resourceType }, callback)
    await expect.poll(() => callback.mock.calls.length).toBe(1)
    return callback.mock.calls[0]?.[0] as { cancel: boolean }
  }
  expect(await answer('https://other.example/', 'mainFrame')).toEqual({ cancel: true })
  expect(await answer(`${origin}/console/tasks`, 'mainFrame')).toEqual({ cancel: false })
  expect(await answer('https://cdn.example/app.js', 'script')).toEqual({ cancel: false })
})

it('sends Escape pressed inside a console page to the chat, and only for console leases', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession(login)
  const reservation = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  const page = attach(contents, reservation)
  page.press('Escape')
  expect(contents.send).toHaveBeenCalledWith(DESKTOP_IPC.browserEscape, { lease: reservation.lease })
  page.press('Escape', { shift: true })
  page.press('a')
  expect(contents.send).toHaveBeenCalledOnce()

  const other = await browser.reserve(contents as never, 'workspace-a')
  attach(contents, other).press('Escape')
  expect(contents.send).toHaveBeenCalledOnce()
})

it('installs the development site cookie under its own name and removes it when the name changes', async () => {
  const { browser, contents } = guests()
  browser.setMuseConsoleSession({ origin, name: '__Host-muse-dev', token: 'fixture-dev' })
  const first = await browser.reserve(contents as never, MUSE_CONSOLE_BROWSER_WORKSPACE)
  expect(cookies(first.partition).set.mock.calls).toEqual([[{ ...cookie, name: '__Host-muse-dev', value: 'fixture-dev' }]])
  browser.setMuseConsoleSession(login)
  await expect.poll(() => cookies(first.partition).set.mock.calls.at(-1)).toEqual([cookie])
  expect(cookies(first.partition).remove.mock.calls).toEqual([[origin, '__Host-muse-dev']])
})
