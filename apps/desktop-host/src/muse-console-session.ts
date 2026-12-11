/** Keeps Electron's console browser partition signed in as the person's Muse account. */
import type { Context } from '@deepseek-ai/cordis'
import { isMuseSessionCookieName, type MuseSessionCookieName } from '@deepseek-ai/dsh-muse-account'

/** The console login Electron's main process stores in its console browser partition. */
export interface MuseConsoleLogin {
  /** Gateway origin the console pages are served from. */
  readonly origin: string
  /** Name of the gateway session cookie: the release gateway's or the development site's. */
  readonly name: MuseSessionCookieName
  /** Value of the gateway session cookie. */
  readonly token: string
}

/** The shape `museConsoleSession` provides; checked at runtime because the service is optional and untyped here. */
interface ConsoleSessionSource {
  readonly origin: string
  current(): Promise<unknown>
}

/** RFC 6265 cookie-octets, the values Electron's main process accepts. */
const COOKIE_VALUE = /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]{1,4096}$/u

function isSource(value: unknown): value is ConsoleSessionSource {
  return typeof value === 'object' && value !== null && 'origin' in value && typeof value.origin === 'string'
    && 'current' in value && typeof value.current === 'function'
}

function isConsoleOrigin(value: string): boolean {
  if (!URL.canParse(value)) return false
  const url = new URL(value)
  return url.origin === value && (url.protocol === 'https:'
    || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
}

/** The login `current()` read, when it names a Muse sign-in cookie and holds a value Electron accepts. */
function consoleLogin(origin: string, login: unknown): MuseConsoleLogin {
  if (typeof login !== 'object' || login === null || !('name' in login) || !('token' in login)) throw new Error('unusable console login')
  const { name, token } = login
  if (!isMuseSessionCookieName(name) || typeof token !== 'string' || !COOKIE_VALUE.test(token)) throw new Error('unusable console login')
  return { origin, name, token }
}

/**
 * Publish the console login while `museConsoleSession` is provided: once on mount, again after every
 * `muse-account/session-changed`, and null on removal. A read that fails or yields an unusable value publishes null.
 * @param ctx - Host context owning the service subscription.
 * @param publish - Synchronous private IPC delivery; never forwards the login to the renderer.
 */
export function installMuseConsoleSessionPublisher(ctx: Context, publish: (session: MuseConsoleLogin | null) => void): void {
  ctx.inject(['museConsoleSession'], (scope) => {
    const logger = scope.logger('desktop-console')
    scope.effect(() => {
      const source: unknown = scope.get('museConsoleSession')
      let active = true
      let latest = 0
      const read = async (): Promise<void> => {
        const serial = ++latest
        let session: MuseConsoleLogin | null = null
        try {
          if (!isSource(source) || !isConsoleOrigin(source.origin)) throw new Error('unusable console session service')
          const login = await source.current()
          session = login === null ? null : consoleLogin(source.origin, login)
        } catch {
          if (active) logger.warn('Muse console login could not be read')
        }
        if (active && serial === latest) publish(session)
      }
      void read()
      const off = scope.on('muse-account/session-changed', () => { void read() })
      return () => {
        active = false
        off()
        publish(null)
      }
    }, 'desktop: console login for the console browser')
  })
}
