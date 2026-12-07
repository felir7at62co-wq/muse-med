/** Silent native notices that the product document raises for its sessions, owned by the Desktop main process. */

import type { Event, NotificationConstructorOptions } from 'electron'
import type { DesktopSessionNoticeRequest, DesktopSessionNoticeResult } from './ipc.ts'

/**
 * How long a request waits for the operating system's show or failure event, in ms. A system that sends neither still leaves the
 * document with an answer.
 */
export const SESSION_NOTICE_SETTLE_MS = 5_000
/** Longest notice title, in characters; a longer title is cut. */
export const SESSION_NOTICE_TITLE_MAX = 120
/** Longest notice body, in characters; a longer body is cut. */
export const SESSION_NOTICE_BODY_MAX = 400
const SESSION_ID_MAX = 256

/** Native notification operations used by the session notices. */
export interface SessionNoticeNotification {
  /**
   * Register the OS rejection callback.
   * @param event - Native failure event name.
   * @param listener - Receives the operating system's rejection message.
   */
  on(event: 'failed', listener: (event: Event, error: string) => void): void
  /**
   * Register a one-time callback.
   * @param event - `show` when the operating system presents the notice, `click` when the user activates it.
   * @param listener - Settles the request or opens the session.
   */
  once(event: 'show' | 'click', listener: () => void): void
  /** Detach every callback before closing. */
  removeAllListeners(): void
  /** Ask the operating system to present this notice. */
  show(): void
  /** Withdraw this notice. */
  close(): void
}

/** Operating-system operations supplied by the Desktop main process. */
export interface SessionNoticeNative {
  /** @returns Whether the operating system supports native notifications. */
  isSupported(): boolean
  /** @returns Whether a live, visible, non-minimized Muse window currently has focus. */
  isForeground(): boolean
  /**
   * Create one native notice.
   * @param options - The document's title and body, silent.
   * @returns The notification owned until a click, replacement, failure, focus or disposal.
   */
  create(options: NotificationConstructorOptions): SessionNoticeNotification
  /**
   * Observe any Muse window gaining focus.
   * @param listener - Withdraws the outstanding notices.
   * @returns The focus listener's disposer.
   */
  onFocus(listener: () => void): () => void
}

/** What the notices need from the Desktop main process besides native notifications. */
export interface DesktopSessionNoticesOptions {
  readonly native: SessionNoticeNative
  /**
   * Bring Muse forward and tell the product document which session the clicked notice named.
   * @param sessionId - The session of the clicked notice.
   */
  readonly open: (sessionId: string) => void
  /** Called when the operating system refuses a notice, such as macOS without notification permission. */
  readonly refused: () => void
  /** How long a request waits for the operating system's show or failure event before it answers `shown`, in ms. */
  readonly settleMs: number
}

interface OwnedNotice {
  readonly notification: SessionNoticeNotification
  /** Answers the request once; later calls do nothing. */
  readonly settle: (result: DesktopSessionNoticeResult) => void
}

/**
 * Read one notice request from the product document.
 * @param value - The IPC argument.
 * @returns The request, or undefined when it is not one: a session id of 1 to 256 characters and string title and body.
 */
export function parseSessionNoticeRequest(value: unknown): DesktopSessionNoticeRequest | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const { sessionId, title, body } = value as Record<string, unknown>
  if (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > SESSION_ID_MAX) return undefined
  if (typeof title !== 'string' || typeof body !== 'string') return undefined
  return { sessionId, title, body }
}

const cut = (text: string, max: number): string => {
  const characters = Array.from(text)
  return characters.length <= max ? text : characters.slice(0, max).join('')
}

/**
 * Keeps at most one notice per session: a new notice for the same session replaces the old one, a click withdraws it, brings Muse
 * forward and reports the session, and a Muse window gaining focus withdraws them all.
 */
export class DesktopSessionNotices {
  private readonly current = new Map<string, OwnedNotice>()
  private disposed = false
  private readonly stopFocus: () => void

  /** @param options - Native notifications, the session opener, the refusal report and the settle wait. */
  constructor(private readonly options: DesktopSessionNoticesOptions) {
    this.stopFocus = options.native.onFocus(() => {
      this.attempt(() => {
        if (options.native.isForeground()) this.clear()
      }, 'could not inspect focus')
    })
  }

  /**
   * Show one silent notice for a session, replacing that session's previous notice.
   * @param request - The session and the document's already localized title and body, cut to 120 and 400 characters.
   * @returns `shown` once the operating system presents the notice or does not answer within `settleMs`, `refused` when it
   * rejects the notice, and `unsupported` when this system cannot show notices or Desktop is shutting down. Never rejects.
   */
  notify(request: DesktopSessionNoticeRequest): Promise<DesktopSessionNoticeResult> {
    this.withdraw(request.sessionId)
    const notification = this.disposed ? undefined : this.create(request)
    if (notification === undefined) return Promise.resolve('unsupported')
    return new Promise<DesktopSessionNoticeResult>((resolve) => {
      let settled = false
      const settle = (result: DesktopSessionNoticeResult): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(result)
      }
      const timer = setTimeout(() => { settle('shown') }, this.options.settleMs)
      const owns = (): boolean => this.current.get(request.sessionId)?.notification === notification
      this.current.set(request.sessionId, { notification, settle })
      notification.once('show', () => { settle('shown') })
      notification.on('failed', (_event, error) => {
        if (!owns()) return
        console.warn('desktop session notice: native notification failed', error)
        settle('refused')
        this.withdraw(request.sessionId)
        this.attempt(this.options.refused, 'could not report the refusal')
      })
      notification.once('click', () => {
        if (this.disposed || !owns()) return
        this.withdraw(request.sessionId)
        this.attempt(() => { this.options.open(request.sessionId) }, 'could not open the session')
      })
      try { notification.show() } catch (error) {
        console.warn('desktop session notice: native notification unavailable', error)
        settle('unsupported')
        this.withdraw(request.sessionId)
      }
    })
  }

  /** Withdraw every outstanding notice. */
  clear(): void {
    for (const sessionId of [...this.current.keys()]) this.withdraw(sessionId)
  }

  /** Stop accepting notices and withdraw every outstanding one. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.attempt(this.stopFocus, 'could not detach focus listener')
    this.clear()
  }

  private create(request: DesktopSessionNoticeRequest): SessionNoticeNotification | undefined {
    try {
      if (!this.options.native.isSupported()) return undefined
      return this.options.native.create({ title: cut(request.title, SESSION_NOTICE_TITLE_MAX),
        body: cut(request.body, SESSION_NOTICE_BODY_MAX), silent: true })
    } catch (error) {
      console.warn('desktop session notice: native notification unavailable', error)
      return undefined
    }
  }

  // A notice withdrawn before the operating system answered was handed to it, so its request answers `shown`.
  private withdraw(sessionId: string): void {
    const owned = this.current.get(sessionId)
    if (owned === undefined) return
    this.current.delete(sessionId)
    owned.settle('shown')
    this.attempt(() => { owned.notification.removeAllListeners() }, 'could not detach notification listeners')
    this.attempt(() => { owned.notification.close() }, 'could not close notification')
  }

  private attempt(action: () => void, message: string): void {
    try { action() }
    catch (error) { console.warn(`desktop session notice: ${message}`, error) }
  }
}
