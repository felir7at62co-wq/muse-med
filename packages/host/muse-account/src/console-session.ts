/** Share the current console login with the desktop's isolated browser partition. */
import type { Context } from '@deepseek-ai/cordis'
import { parseMuseSessionCookie, type MuseSessionCookieName } from './session-cookie.ts'
import { readMuseSession } from './session.ts'

/** The person's saved login for the console's pages, for the desktop's own browser partition. */
export interface MuseConsoleSession {
  /** The gateway origin the console's pages are served from. */
  readonly origin: string
  /** The saved login's cookie name and value, or null when the person is not signed in. */
  current(): Promise<{ readonly name: MuseSessionCookieName; readonly token: string } | null>
}

/**
 * Provide the login independently of model tools. Read it again after every account change.
 * @param ctx - Host lifetime.
 * @param origin - Trusted gateway origin.
 * @param sessionFile - Private login for this gateway.
 */
export function provideMuseConsoleSession(ctx: Context, origin: string, sessionFile: string): void {
  const session: MuseConsoleSession = {
    origin,
    async current() {
      const saved = await readMuseSession(sessionFile, origin)
      const cookie = saved === null ? null : parseMuseSessionCookie(saved.cookie)
      return cookie === null ? null : { name: cookie.name, token: cookie.value }
    },
  }
  ctx.effect(() => ctx.provide('museConsoleSession', session), 'muse-account: console login for the desktop')
}
