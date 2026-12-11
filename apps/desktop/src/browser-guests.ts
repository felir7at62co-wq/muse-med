/** Main-process ownership and fixed isolation policy for Sidebar webview guests. */
import { randomUUID } from 'node:crypto'
import { session, shell, type BrowserWindow, type Session, type WebContents } from 'electron'
import type {
  DesktopBrowserLeaseId,
  DesktopBrowserOpenRequest,
  DesktopBrowserReservation,
} from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { DESKTOP_IPC } from './ipc.ts'
import { DesktopDouyinTaskGuests, isolatedBrowserPreferences } from './douyin-task-guests.ts'
import { DesktopDouyinDownloads } from './douyin-downloads.ts'
import { DesktopDouyinData } from './douyin-data.ts'
import type { DouyinDesktopRequest, DouyinDesktopResult, DouyinDesktopDataRequest, DouyinDesktopDataResult } from '@deepseek-ai/dsh-client-ui-sidebar-browser/types'
import { douyinStorageNavigation, douyinStoragePartition } from './douyin-storage.ts'

/** Workspace key of browser leases that show the team web console signed in as the person. */
export const MUSE_CONSOLE_BROWSER_WORKSPACE = 'muse-console'

/** The person's console login as the Host reports it; never reaches a renderer. */
export interface DesktopMuseConsoleSession {
  /** Gateway origin the console pages are served from. */
  readonly origin: string
  /** Name of the gateway session cookie: `__Host-muse`, or `__Host-muse-dev` from the development site. */
  readonly name: string
  /** Value of the gateway session cookie. */
  readonly token: string
}

const sameOrigin = (value: string, origin: string): boolean => URL.canParse(value) && new URL(value).origin === origin

interface GuestLease {
  readonly owner: WebContents
  readonly partition: string
  attached: boolean
  guest?: WebContents
  releaseInput?: () => void
  readonly workspace: string
  readonly sessionId: string | undefined
  readonly douyin: boolean
  /** Console leases only: the one origin their main frame may show. */
  readonly consoleOrigin?: string
}

/** Owns workspace storage partitions independently from individual tab guests. */
export class DesktopBrowserGuests {
  private readonly partitions = new Map<string, string>()
  private readonly leases = new Map<DesktopBrowserLeaseId, GuestLease>()
  private consoleSession: DesktopMuseConsoleSession | null = null
  /** Last known gateway origin; the console partition's main frames stay on it. */
  private consoleOrigin: string | undefined
  /** In-memory partition shared by console leases in this process, created on first console acquire. */
  private consolePartition: string | undefined
  /** Origin and name of the cookie the console partition may hold after an installation attempt. */
  private consoleCookieHeld: { readonly origin: string; readonly name: string } | undefined
  /** Login whose cookie was installed successfully. */
  private consoleCookieSession: DesktopMuseConsoleSession | undefined
  /** The last queued cookie update, shared by reservations for that same login. */
  private consoleCookieWrite: { readonly login: DesktopMuseConsoleSession | null; readonly done: Promise<void> } | undefined
  private readonly taskGuests = new DesktopDouyinTaskGuests(
    (workspace, url) => this.storagePartition(workspace, url),
    url => this.allowedNavigation(url),
    (lease, code) => { this.downloads.released(lease, code) },
  )
  readonly downloads = new DesktopDouyinDownloads((owner, sessionId, url) => {
    owner.send(DESKTOP_IPC.browserDownloadPage, { sessionId, url })
  }, undefined, (owner, request) => this.taskGuests.open(owner, request))
  readonly observations = new DesktopDouyinData((owner, sessionId, url) => {
    owner.send(DESKTOP_IPC.browserDownloadPage, { sessionId, url })
  }, () => this.downloads.isActive)

  /** @param owner - authenticated application. @param request - validated Host operation. @returns task answer. */
  download(owner: WebContents, request: DouyinDesktopRequest): Promise<DouyinDesktopResult> {
    if (request.action === 'prepare' && this.observations.isActive) return Promise.resolve({
      type: 'douyin-browser-result', requestId: request.requestId, code: 'BUSY',
    })
    return this.downloads.request(owner, request)
  }

  /**
   * @param owner - Authenticated application.
   * @param request - Validated data operation.
   * @returns Sanitized exact-work page facts.
   */
  data(owner: WebContents, request: DouyinDesktopDataRequest): Promise<DouyinDesktopDataResult> {
    return this.observations.request(owner, request)
  }

  /** @param hostUrl - current authenticated DSH Host, which guests cannot request. */
  constructor(private readonly hostUrl: () => string | undefined) {}

  /**
   * Reserve one guest; official Douyin tabs retain workspace login across restarts.
   * {@link MUSE_CONSOLE_BROWSER_WORKSPACE} leases share one in-memory partition pinned to the console origin.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @param sessionId - owning Session identity.
   * @param initialUrl - requested first page; only official video pages select persistent storage.
   * @returns opaque lease and the partition approved for it.
   * @throws {Error} When the identities are malformed, or a console lease is requested while signed out or for another origin.
   */
  acquire(
    owner: WebContents,
    workspace: unknown,
    sessionId?: unknown,
    initialUrl?: unknown,
  ): DesktopBrowserReservation {
    if (typeof workspace !== 'string' || workspace.length === 0 || workspace.length > 4096) {
      throw new Error('desktop browser: a workspace storage identity is required')
    }
    if (sessionId !== undefined && (typeof sessionId !== 'string' || sessionId.length === 0 || sessionId.length > 256))
      throw new Error('Invalid browser Session')
    if (initialUrl !== undefined && (typeof initialUrl !== 'string' || initialUrl.length > 8192))
      throw new Error('Invalid initial browser URL')
    if (workspace === MUSE_CONSOLE_BROWSER_WORKSPACE) return this.acquireConsole(owner, sessionId, initialUrl)
    const persistent = douyinStoragePartition(workspace, initialUrl)
    const partition = this.storagePartition(workspace, initialUrl)
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, {
      owner,
      partition,
      attached: false,
      workspace,
      sessionId,
      douyin: persistent !== undefined,
    })
    return { lease, partition }
  }

  /**
   * Reserve one guest as {@link acquire} does; console reservations resolve once the partition holds the current login.
   * @param owner - authenticated primary application WebContents.
   * @param workspace - workspace identity received over IPC.
   * @param sessionId - owning Session identity.
   * @param initialUrl - requested first page; console leases require one on the console origin when given.
   * @returns opaque lease and the partition approved for it.
   * @throws {Error} If the console login changes or fails to install before a reservation is issued.
   */
  async reserve(owner: WebContents, workspace: unknown, sessionId?: unknown, initialUrl?: unknown): Promise<DesktopBrowserReservation> {
    const login = this.consoleSession
    const reservation = this.acquire(owner, workspace, sessionId, initialUrl)
    if (workspace === MUSE_CONSOLE_BROWSER_WORKSPACE) {
      await this.writeConsoleCookie(reservation.partition, login)
      if (login !== this.consoleSession || login !== this.consoleCookieSession) {
        this.leases.delete(reservation.lease)
        throw new Error('desktop browser: the console login changed or could not be installed; reopen the card')
      }
    }
    return reservation
  }

  /**
   * Record the person's console login; an existing console partition gains, replaces or loses the cookie.
   * @param next - Login from the Host, or null when signed out or the Host ended.
   */
  setMuseConsoleSession(next: DesktopMuseConsoleSession | null): void {
    if (next?.origin === this.consoleSession?.origin && next?.name === this.consoleSession?.name
      && next?.token === this.consoleSession?.token) return
    this.consoleSession = next === null ? null : { ...next }
    if (next !== null) this.consoleOrigin = next.origin
    if (this.consolePartition !== undefined) void this.writeConsoleCookie(this.consolePartition, this.consoleSession)
  }

  private acquireConsole(owner: WebContents, sessionId: string | undefined, initialUrl: string | undefined): DesktopBrowserReservation {
    const origin = this.consoleSession?.origin
    if (origin === undefined) throw new Error('desktop browser: the Muse console is not signed in')
    if (initialUrl !== undefined && !sameOrigin(initialUrl, origin))
      throw new Error('desktop browser: console pages must stay on the console origin')
    let partition = this.consolePartition
    if (partition === undefined) {
      partition = `muse-console-${randomUUID()}`
      this.configureSession(session.fromPartition(partition), true)
      this.consolePartition = partition
    }
    const lease = randomUUID() as DesktopBrowserLeaseId
    this.leases.set(lease, {
      owner, partition, attached: false, workspace: MUSE_CONSOLE_BROWSER_WORKSPACE, sessionId, douyin: false, consoleOrigin: origin,
    })
    return { lease, partition }
  }

  /** Serialize writes and leave the cookie unverified until the current login has been installed. */
  private writeConsoleCookie(partition: string, next: DesktopMuseConsoleSession | null): Promise<void> {
    const pending = this.consoleCookieWrite
    if (pending !== undefined && pending.login === next) return pending.done
    if (this.consoleCookieSession === next) return Promise.resolve()
    const done = (pending?.done ?? Promise.resolve()).then(async () => {
      if (this.consoleSession !== next) return
      this.consoleCookieSession = undefined
      const cookies = session.fromPartition(partition).cookies
      const held = this.consoleCookieHeld
      if (held !== undefined && (held.origin !== next?.origin || held.name !== next.name)) {
        await cookies.remove(held.origin, held.name)
        this.consoleCookieHeld = undefined
      }
      if (next === null || this.consoleSession !== next) return
      this.consoleCookieHeld = { origin: next.origin, name: next.name }
      await cookies.set({
        url: next.origin, name: next.name, value: next.token, secure: true, httpOnly: true, sameSite: 'strict', path: '/',
      })
      this.consoleCookieSession = next
    }).catch(() => {
      console.warn('desktop browser: the console login could not be updated')
    }).finally(() => {
      if (this.consoleCookieWrite?.done === done) this.consoleCookieWrite = undefined
    })
    this.consoleCookieWrite = { login: next, done }
    return done
  }

  /**
   * Release only a lease issued to this application window; workspace storage survives.
   * @param owner - authenticated IPC sender.
   * @param id - lease received over IPC.
   */
  async release(owner: WebContents, id: unknown): Promise<void> {
    if (typeof id !== 'string') throw new Error('desktop browser: invalid guest lease')
    const key = id as DesktopBrowserLeaseId
    const lease = this.leases.get(key)
    if (lease === undefined) return
    if (lease.owner !== owner) throw new Error('desktop browser: guest belongs to another window')
    this.downloads.released(key)
    this.observations.released(key)
    lease.releaseInput?.()
    this.leases.delete(key)
    const guest = lease.guest
    if (guest !== undefined && !guest.isDestroyed()) {
      const destroyed = new Promise<void>((resolve) => {
        guest.once('destroyed', resolve)
      })
      guest.close({ waitForBeforeUnload: false })
      await destroyed
    }
  }

  /**
   * Install attachment checks before the application document can create a webview.
   * @param window - primary application window.
   * @param attachInput - attaches native input after guest ownership is verified and returns its disposer.
   */
  bind(window: BrowserWindow, attachInput: (guest: WebContents, name: DesktopBrowserLeaseId) => () => void): void {
    const owner = window.webContents
    owner.on('will-attach-webview', (event, preferences, params) => {
      const id =
        typeof params.src === 'string' && params.src.startsWith('about:blank#')
          ? params.src.slice('about:blank#'.length)
          : ''
      const lease = this.leases.get(id as DesktopBrowserLeaseId)
      if (lease === undefined || lease.owner !== owner || lease.attached || params.partition !== lease.partition) {
        event.preventDefault()
        return
      }
      lease.attached = true
      // Keep Electron's allowpopups dispatch flag; the guest handler still denies native windows.
      for (const key of Object.keys(preferences)) {
        if (key !== 'disablePopups') Reflect.deleteProperty(preferences, key)
      }
      Object.assign(preferences, isolatedBrowserPreferences(lease.partition))
      params.httpreferrer = ''
    })
    owner.on('did-attach-webview', (_event, guest) => {
      let attachedLease: DesktopBrowserLeaseId | undefined
      // The first document is an inert about:blank carrying the approved lease.
      // Bind on the main-process event before the renderer can navigate the ready guest.
      guest.once('dom-ready', () => {
        const url = guest.getURL()
        const id = (url.startsWith('about:blank#') ? url.slice('about:blank#'.length) : '') as DesktopBrowserLeaseId
        const lease = this.leases.get(id)
        if (lease === undefined || lease.owner !== owner || lease.guest !== undefined) {
          guest.close({ waitForBeforeUnload: false })
          return
        }
        lease.guest = guest
        this.downloads.attached({ lease: id, owner, guest, workspace: lease.workspace, sessionId: lease.sessionId })
        this.observations.attached({ lease: id, owner, guest, workspace: lease.workspace, sessionId: lease.sessionId })
        attachedLease = id
        // Escape inside a console page reaches the chat too, where it leaves the card's full screen; the page still gets the key.
        if (lease.consoleOrigin !== undefined) {
          guest.on('before-input-event', (_event, input) => {
            if (input.type === 'keyDown' && input.key === 'Escape' && !input.alt && !input.control && !input.meta && !input.shift && !owner.isDestroyed()) {
              owner.send(DESKTOP_IPC.browserEscape, { lease: id })
            }
          })
        }
        lease.releaseInput = attachInput(guest, id)
        guest.once('destroyed', () => {
          this.downloads.released(id)
          this.observations.released(id)
          lease.releaseInput?.()
          this.leases.delete(id)
        })
      })
      guest.setWindowOpenHandler(({ url, postBody }) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (
          attachedLease !== undefined &&
          lease?.guest === guest &&
          lease.owner === owner &&
          !owner.isDestroyed() &&
          postBody === undefined &&
          this.allowedNavigation(url)
        ) {
          if (lease.consoleOrigin !== undefined && !sameOrigin(url, lease.consoleOrigin)) {
            void shell.openExternal(new URL(url).href)
            return { action: 'deny' }
          }
          const request: DesktopBrowserOpenRequest = { lease: attachedLease, url: new URL(url).href }
          owner.send(DESKTOP_IPC.browserOpenRequested, request)
        }
        return { action: 'deny' }
      })
      guest.on('will-frame-navigate', (event) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (event.isMainFrame && lease?.consoleOrigin !== undefined && !sameOrigin(event.url, lease.consoleOrigin)) {
          event.preventDefault()
          if (this.allowedNavigation(event.url)) void shell.openExternal(new URL(event.url).href)
          return
        }
        if (
          event.isMainFrame &&
          (!this.allowedNavigation(event.url) || (lease?.douyin && !douyinStorageNavigation(event.url)))
        )
          event.preventDefault()
      })
      guest.on('will-redirect', (event, url, _inPlace, mainFrame) => {
        const lease = attachedLease === undefined ? undefined : this.leases.get(attachedLease)
        if (mainFrame && (!this.allowedNavigation(url) || (lease?.douyin && !douyinStorageNavigation(url))
          || (lease?.consoleOrigin !== undefined && !sameOrigin(url, lease.consoleOrigin))))
          event.preventDefault()
      })
      guest.on('will-attach-webview', (event) => {
        event.preventDefault()
      })
      guest.on('login', (event, _details, _authInfo, callback) => {
        event.preventDefault()
        callback()
      })
    })
    const releaseAll = (): void => {
      for (const [id, lease] of this.leases) {
        if (lease.owner === owner)
          void this.release(owner, id).catch((error: unknown) => {
            console.error(error)
          })
      }
    }
    owner.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) releaseAll()
    })
    owner.on('render-process-gone', releaseAll)
    owner.once('destroyed', releaseAll)
  }

  private storagePartition(workspace: string, initialUrl: unknown): string {
    const persistent = douyinStoragePartition(workspace, initialUrl)
    const storageKey = persistent ?? workspace
    let partition = this.partitions.get(storageKey)
    if (partition === undefined) {
      partition = persistent ?? `dsh-sidebar-browser-${randomUUID()}`
      this.configureSession(session.fromPartition(partition))
      this.partitions.set(storageKey, partition)
    }
    return partition
  }

  /**
   * @param browserSession - partition session to harden.
   * @param consolePinned - the console partition, whose main-frame requests stay on the console origin, including programmatic loads.
   */
  private configureSession(browserSession: Session, consolePinned = false): void {
    browserSession.setPermissionRequestHandler((_contents, _permission, callback) => {
      callback(false)
    })
    browserSession.setPermissionCheckHandler(() => false)
    browserSession.setDevicePermissionHandler(() => false)
    browserSession.setDisplayMediaRequestHandler((_request, callback) => {
      callback({})
    })
    browserSession.on('will-download', (event, item, guest) => {
      if (!this.downloads.accept(item, guest)) event.preventDefault()
    })
    browserSession.webRequest.onResponseStarted((details) => {
      this.downloads.response(details)
    })
    browserSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url)
      const network = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
      const consoleReady = () => !consolePinned || this.consoleCookieSession === this.consoleSession
      const denied = network
        ? url.username !== '' || url.password !== '' || this.isApplicationHost(url)
          || !consoleReady()
          || (consolePinned && details.resourceType === 'mainFrame' && url.origin !== this.consoleOrigin)
        : !['about:', 'data:', 'blob:'].includes(url.protocol)
      if (denied) {
        callback({ cancel: true })
        return
      }
      void this.downloads.blocksRequest(details.url, details.webContentsId).then(
        (cancel) => {
          callback({ cancel: cancel || (network && !consoleReady()) })
        },
        () => {
          callback({ cancel: true })
        },
      )
    })
  }

  private allowedNavigation(value: string): boolean {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      url.username === '' &&
      url.password === '' &&
      !this.isApplicationHost(url)
    )
  }

  private isApplicationHost(url: URL): boolean {
    const value = this.hostUrl()
    if (value === undefined) return false
    const host = new URL(value)
    return (
      url.port === host.port &&
      (url.hostname === host.hostname || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
  }
}
