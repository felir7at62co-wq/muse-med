// Muse: the phone's sign-in to the Muse gateway. The gateway is the one way in: it signs
// people in with Feishu and relays each of their computers (「我的电脑」). The app keeps
// the gateway's session credential in the phone's secure store and sends it as the
// gateway's session cookie; the native cookie jar keeps its own copy as well.
import * as SecureStore from '../storage'

/** The gateway this build talks to; a test build for a gateway on this computer sets EXPO_PUBLIC_MUSE_ORIGIN. */
export const MUSE_ORIGIN = (process.env.EXPO_PUBLIC_MUSE_ORIGIN ?? 'https://muse.aigc-pipeline.cn').trim().replace(/\/+$/u, '')

/** The gateway's session cookie (services/muse-accounts, MUSE_COOKIE_NAME's default). */
export const SESSION_COOKIE = '__Host-muse'
// The session cookie's value in a Set-Cookie answer (several cookies may share one header).
const SESSION_SET_COOKIE = /(?:^|[;,]\s*)__Host-muse=([A-Za-z0-9_-]+)/u

const SESSION = 'muse.session'
const LOCAL = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

interface StoredSession { origin: string; credential: string | null }

let cached: StoredSession | null | undefined

async function readSession(): Promise<StoredSession | null> {
  if (cached !== undefined) return cached
  const text = await SecureStore.getItemAsync(SESSION, LOCAL)
  let parsed: Partial<StoredSession> | null = null
  try { parsed = text === null ? null : JSON.parse(text) as Partial<StoredSession> } catch { parsed = null }
  if (parsed === null || parsed.origin !== MUSE_ORIGIN) cached = null
  else cached = { origin: MUSE_ORIGIN, credential: typeof parsed.credential === 'string' && /^[A-Za-z0-9_-]+$/u.test(parsed.credential) ? parsed.credential : null }
  return cached
}

/**
 * Remembers a sign-in. `setCookie` is the gateway's Set-Cookie answer when the platform
 * shows it; without it the native cookie jar carries the session alone.
 * @param setCookie - The Set-Cookie header of the sign-in answer, or null.
 */
export async function saveSession(setCookie: string | null): Promise<void> {
  const match = setCookie === null ? null : SESSION_SET_COOKIE.exec(setCookie)
  cached = { origin: MUSE_ORIGIN, credential: match?.[1] ?? null }
  await SecureStore.setItemAsync(SESSION, JSON.stringify(cached), LOCAL)
}

/** Forgets the sign-in on this phone. */
export async function clearSession(): Promise<void> {
  cached = null
  await SecureStore.deleteItemAsync(SESSION, LOCAL)
}

/** Ends the phone session at the gateway and clears its local record after confirmation. */
export async function signOut(): Promise<void> {
  const response = await museFetch('/logout', { method: 'POST' })
  if (!response.ok && !refusedSession(response.status, response.url)) throw new Error(`logout ${response.status}`)
  await clearSession()
  notifySignedOut()
}

const signedOutListeners = new Set<() => void>()

/**
 * Hears that the gateway refused this phone's session (it expired, or the person signed out elsewhere).
 * @param listener - Called once per refusal.
 * @returns Stops listening.
 */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener)
  return () => { signedOutListeners.delete(listener) }
}

/** Tells the app the gateway refused the session; it shows the sign-in page again. */
export function notifySignedOut(): void {
  for (const listener of [...signedOutListeners]) listener()
}

/**
 * Whether the gateway refused the session. It answers a request without a valid session by
 * sending the browser to its sign-in page (303 to /login), which fetch and XMLHttpRequest
 * follow, so a refusal arrives as the sign-in page; some routes answer 401.
 * @param status - HTTP status of the final answer.
 * @param url - URL of the final answer, after redirects.
 * @returns True when the person has to sign in again.
 */
export function refusedSession(status: number, url: string | null | undefined): boolean {
  if (status === 401) return true
  try { return new URL(url ?? '').pathname === '/login' } catch { return false }
}

/** Whether this phone has signed in to this build's gateway (the gateway may still have ended the session). */
export async function hasSession(): Promise<boolean> {
  return (await readSession()) !== null
}

/**
 * Headers every gateway request carries: the gateway's own Origin, which it requires on
 * writes, and the session cookie when the phone holds the credential.
 * @param extra - Further headers for this request.
 * @returns The headers.
 */
export async function museHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const session = await readSession()
  return {
    origin: MUSE_ORIGIN,
    ...(session?.credential ? { cookie: `${SESSION_COOKIE}=${session.credential}` } : {}),
    ...extra,
  }
}

/**
 * A request to the gateway with the session attached.
 * @param path - Path on the gateway, starting with '/'.
 * @param init - The fetch options; headers are merged over museHeaders().
 * @returns The response.
 */
export async function museFetch(path: string, init: RequestInit & { headers?: Record<string, string> } = {}): Promise<Response> {
  return fetch(`${MUSE_ORIGIN}${path}`, { ...init, credentials: 'include', headers: await museHeaders(init.headers ?? {}) })
}
