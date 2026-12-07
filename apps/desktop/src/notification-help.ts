/** One-time help after the operating system refuses a Muse notification, such as macOS without notification permission. */

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { DesktopLocale } from './locale.ts'

/** The operating system's notification settings page, opened with `shell.openExternal`. */
const SETTINGS_PAGES: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.notifications',
  win32: 'ms-settings:notifications',
}

/**
 * The notification settings page of a platform.
 * @param platform - The running platform.
 * @returns The page address, or undefined where Muse knows no such page.
 */
export function notificationSettingsPage(platform: NodeJS.Platform): string | undefined {
  return SETTINGS_PAGES[platform]
}

/** Persistent record, shared shell dialog and window focus for the help. */
export interface DesktopNotificationHelpOptions {
  /** Record under Electron userData that the help was shown; updates retain it and uninstall removes it. */
  readonly markerPath: string
  readonly locale: () => DesktopLocale
  readonly show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
  /** @returns Whether a visible Muse window has focus. */
  readonly isForeground: () => boolean
  /**
   * Observe any Muse window gaining focus.
   * @param listener - Shows help that waited for the user to come back.
   * @returns The focus listener's disposer.
   */
  readonly onFocus: (listener: () => void) => () => void
  /** The settings page the help's first button opens; undefined shows only the dismiss button. */
  readonly settingsPage: string | undefined
  /**
   * Open the settings page outside Muse.
   * @param page - {@link settingsPage}.
   */
  readonly openExternal: (page: string) => Promise<void>
}

/**
 * Tells the user once that system notifications are off and where to turn them on. A failure while Muse is in the background
 * waits for a Muse window to gain focus; a shown dialog writes the marker, so later failures and later runs stay quiet.
 */
export class DesktopNotificationHelp {
  private told = false
  private waiting = false
  private pending = false
  private disposed = false
  private readonly stopFocus: () => void

  /** @param options - Marker path, localized copy, shell dialog, focus and the settings page. */
  constructor(private readonly options: DesktopNotificationHelpOptions) {
    this.stopFocus = options.onFocus(() => {
      if (this.waiting && options.isForeground()) this.prompt()
    })
  }

  /** Report that the operating system refused a notification; the help shows now in the foreground, else on the next focus. */
  failed(): void {
    if (this.disposed || this.told || this.pending || this.waiting) return
    if (existsSync(this.options.markerPath)) {
      this.told = true
      return
    }
    this.waiting = true
    if (this.options.isForeground()) this.prompt()
  }

  /** Stop listening for focus and ignore a dialog answer that arrives after shutdown begins. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.waiting = false
    this.stopFocus()
  }

  private prompt(): void {
    this.waiting = false
    this.pending = true
    void this.tell()
  }

  private async tell(): Promise<void> {
    try {
      const { messages } = this.options.locale()
      const page = this.options.settingsPage
      const buttons = page === undefined ? [messages.notificationsHelpDismiss]
        : [messages.notificationsHelpOpen, messages.notificationsHelpDismiss]
      const result = await this.options.show({ type: 'info', title: messages.aboutProduct, message: messages.notificationsHelpTitle,
        detail: messages.notificationsHelpBody, buttons, defaultId: 0, cancelId: buttons.length - 1 })
      if (this.disposed) return
      this.told = true
      try {
        mkdirSync(dirname(this.options.markerPath), { recursive: true })
        writeFileSync(this.options.markerPath, '')
      } catch (error) { console.warn('desktop notifications: could not record the shown help', error) }
      if (page !== undefined && result.response === 0) {
        await this.options.openExternal(page).catch((error: unknown) => {
          console.warn('desktop notifications: could not open notification settings', error)
        })
      }
    } catch (error) { console.warn('desktop notifications: help unavailable', error) }
    finally { this.pending = false }
  }
}
