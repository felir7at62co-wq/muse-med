/**
 * The Muse gateway's sign-in cookie. The release gateway names it `__Host-muse` and the development site
 * `__Host-muse-dev`; the Host keeps whichever of the two the gateway issued and sends it back as it came, so a Host
 * signed in to the development site needs no setting of its own. Any other name is not a Muse sign-in.
 */

/** The sign-in cookie names, the release gateway's first. */
export const MUSE_SESSION_COOKIE_NAMES = ['__Host-muse', '__Host-muse-dev'] as const

/** One of {@link MUSE_SESSION_COOKIE_NAMES}. */
export type MuseSessionCookieName = (typeof MUSE_SESSION_COOKIE_NAMES)[number]

/** A cookie without attributes: a name, then a value without separators or spaces. */
const COOKIE_PAIR = /^([^=;\s]+)=([^;\s]+)$/u

/**
 * Whether a cookie name is one the Muse gateway signs in with.
 * @param name - A cookie name.
 * @returns True for `__Host-muse` and `__Host-muse-dev` only.
 */
export function isMuseSessionCookieName(name: unknown): name is MuseSessionCookieName {
  return MUSE_SESSION_COOKIE_NAMES.some(allowed => allowed === name)
}

/**
 * Split a sign-in cookie as the session file stores it.
 * @param cookie - `name=value`.
 * @returns Its name and value, or null for another name or a malformed pair.
 */
export function parseMuseSessionCookie(cookie: string): { readonly name: MuseSessionCookieName; readonly value: string } | null {
  const [, name, value] = COOKIE_PAIR.exec(cookie) ?? []
  return isMuseSessionCookieName(name) && value !== undefined ? { name, value } : null
}

/**
 * The sign-in cookie a gateway response sets.
 * @param headers - The response's `Set-Cookie` values, in order.
 * @returns The first one under an allowed name, as `name=value` without attributes; undefined when there is none.
 */
export function issuedMuseSessionCookie(headers: readonly string[]): string | undefined {
  return headers.map(header => header.split(';', 1)[0]?.trim() ?? '').find(pair => parseMuseSessionCookie(pair) !== null)
}

/**
 * The value of a saved sign-in cookie, which the gateway's other services take as the account token.
 * @param cookie - `name=value` from the session file.
 * @returns The value, or an empty string when the cookie is not a Muse sign-in.
 */
export function museSessionToken(cookie: string): string {
  return parseMuseSessionCookie(cookie)?.value ?? ''
}
