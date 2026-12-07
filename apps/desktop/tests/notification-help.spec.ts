import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { DesktopNotificationHelp, notificationSettingsPage, type DesktopNotificationHelpOptions } from '../src/notification-help.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

const roots: string[] = []
const focusSources: EventEmitter<{ focus: [] }>[] = []
afterEach(() => {
  try {
    for (const source of focusSources.splice(0)) expect(source.listenerCount('focus')).toBe(0)
  } finally {
    vi.restoreAllMocks()
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  }
})

const PAGE = 'x-apple.systempreferences:com.apple.preference.notifications'

function setup(overrides: Partial<DesktopNotificationHelpOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-desktop-notification-help-'))
  roots.push(root)
  const markerPath = join(root, 'notification-help-shown')
  const response = Promise.withResolvers<MessageBoxReturnValue>()
  const show = vi.fn<(options: MessageBoxOptions) => Promise<MessageBoxReturnValue>>(() => response.promise)
  const focus = new EventEmitter<{ focus: [] }>()
  focusSources.push(focus)
  let foreground = true
  const openExternal = vi.fn<(page: string) => Promise<void>>(async () => {})
  const options: DesktopNotificationHelpOptions = {
    markerPath, locale: () => resolveDesktopLocale('zh'), show, isForeground: () => foreground,
    onFocus: (listener) => {
      focus.on('focus', listener)
      return () => { focus.off('focus', listener) }
    },
    settingsPage: PAGE, openExternal, ...overrides,
  }
  const help = new DesktopNotificationHelp(options)
  return { root, markerPath, response, show, focus, openExternal, options, help,
    background: (value: boolean) => { foreground = !value } }
}

it('tells a user in the foreground once, opens notification settings and stays quiet in later runs', async () => {
  const f = setup()
  f.help.failed()
  f.help.failed()
  expect(f.show).toHaveBeenCalledExactlyOnceWith({ type: 'info', title: 'Muse', message: '系统通知没打开',
    detail: '去系统设置 → 通知里打开 Muse，任务做完时才能提醒你。', buttons: ['打开系统设置', '知道了'], defaultId: 0, cancelId: 1 })
  f.response.resolve({ response: 0, checkboxChecked: false })
  await vi.waitFor(() => { expect(f.openExternal).toHaveBeenCalledExactlyOnceWith(PAGE) })
  expect(existsSync(f.markerPath)).toBe(true)
  f.help.failed()
  f.help.dispose()
  const later = new DesktopNotificationHelp(f.options)
  later.failed()
  later.failed()
  later.dispose()
  expect(f.show).toHaveBeenCalledOnce()
})

it('waits for a focused Muse window when the refusal arrives in the background', async () => {
  const f = setup()
  f.background(true)
  f.help.failed()
  f.help.failed()
  f.focus.emit('focus')
  expect(f.show).not.toHaveBeenCalled()
  f.background(false)
  f.focus.emit('focus')
  f.focus.emit('focus')
  expect(f.show).toHaveBeenCalledOnce()
  f.response.resolve({ response: 1, checkboxChecked: false })
  await vi.waitFor(() => { expect(existsSync(f.markerPath)).toBe(true) })
  f.help.failed()
  f.focus.emit('focus')
  expect(f.show).toHaveBeenCalledOnce()
  expect(f.openExternal).not.toHaveBeenCalled()
  f.help.dispose()
})

it('offers only the dismiss button where no settings page is known', async () => {
  const f = setup({ settingsPage: undefined, locale: () => resolveDesktopLocale('en') })
  f.help.failed()
  expect(f.show.mock.calls[0]?.[0]).toMatchObject({ message: 'System notifications are off', buttons: ['OK'], defaultId: 0, cancelId: 0 })
  f.response.resolve({ response: 0, checkboxChecked: false })
  await vi.waitFor(() => { expect(existsSync(f.markerPath)).toBe(true) })
  expect(f.openExternal).not.toHaveBeenCalled()
  f.help.dispose()
})

it('neither records nor opens settings for an answer after disposal, and ignores later refusals', async () => {
  const f = setup()
  f.help.failed()
  f.help.dispose()
  f.help.dispose()
  f.response.resolve({ response: 0, checkboxChecked: false })
  await f.response.promise
  f.help.failed()
  expect(existsSync(f.markerPath)).toBe(false)
  expect(f.openExternal).not.toHaveBeenCalled()
  expect(f.show).toHaveBeenCalledOnce()
})

it('drops waiting help on disposal', () => {
  const f = setup()
  f.background(true)
  f.help.failed()
  f.help.dispose()
  f.background(false)
  f.focus.emit('focus')
  expect(f.show).not.toHaveBeenCalled()
})

it('keeps a refusal eligible after a dialog failure', async () => {
  const f = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  f.help.failed()
  f.response.reject(new Error('dialog unavailable'))
  await vi.waitFor(() => { expect(console.warn).toHaveBeenCalledWith('desktop notifications: help unavailable', expect.any(Error)) })
  expect(existsSync(f.markerPath)).toBe(false)
  f.show.mockResolvedValue({ response: 1, checkboxChecked: false })
  f.help.failed()
  await vi.waitFor(() => { expect(existsSync(f.markerPath)).toBe(true) })
  expect(f.show).toHaveBeenCalledTimes(2)
  f.help.dispose()
})

it('stays quiet for the rest of the run when the marker cannot be written', async () => {
  const f = setup()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  writeFileSync(join(f.root, 'blocker'), '')
  f.help.dispose()
  const help = new DesktopNotificationHelp({ ...f.options, markerPath: join(f.root, 'blocker', 'shown') })
  help.failed()
  f.response.resolve({ response: 1, checkboxChecked: false })
  await vi.waitFor(() => {
    expect(console.warn).toHaveBeenCalledWith('desktop notifications: could not record the shown help', expect.anything())
  })
  help.failed()
  expect(f.show).toHaveBeenCalledOnce()
  help.dispose()
})

it('reports a settings page that does not open', async () => {
  const error = new Error('no handler')
  const f = setup({ openExternal: async () => { throw error } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  f.help.failed()
  f.response.resolve({ response: 0, checkboxChecked: false })
  await vi.waitFor(() => {
    expect(console.warn).toHaveBeenCalledWith('desktop notifications: could not open notification settings', error)
  })
  expect(existsSync(f.markerPath)).toBe(true)
  f.help.dispose()
})

it.each([
  ['darwin', PAGE], ['win32', 'ms-settings:notifications'], ['linux', undefined],
] as const)('names the notification settings page of %s', (platform, page) => {
  expect(notificationSettingsPage(platform)).toBe(page)
})
