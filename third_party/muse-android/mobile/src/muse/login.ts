// Muse: signing the phone in, the way Muse on a computer signs in (the gateway's device
// login, services/muse-accounts/desktop-login.mjs). The app asks the gateway for a sign-in
// attempt, opens its authorize page in the Feishu app or, without Feishu, the phone's browser
// (signin-page.ts), shows the attempt's code, and checks the attempt until the person has
// confirmed that code on the gateway's page. The gateway then answers with its session.
import { forgetGatewayComputers } from '../store.ts'
import { MUSE_ORIGIN, museFetch, saveSession } from './session.ts'

/** A pending sign-in. `secret` stays on the phone; `code` is what the person compares. */
export interface SignInAttempt {
  id: string
  secret: string
  code: string
  expiresAt: number
  pollIntervalMs: number
  authorizeUrl: string
}

export type SignInState = 'pending' | 'signed-in' | 'expired' | 'cancelled'

export class SignInError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

function form(values: Record<string, string>): string {
  return Object.entries(values).map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')
}

async function post(path: string, values: Record<string, string>): Promise<Response> {
  return museFetch(path, { method: 'POST', body: form(values), headers: { 'content-type': 'application/x-www-form-urlencoded' } })
}

/**
 * Starts a sign-in with Feishu.
 * @returns The attempt; open `authorizeUrl` with openSignInPage() and show `code`.
 */
export async function startSignIn(): Promise<SignInAttempt> {
  let response: Response
  try {
    response = await post('/api/desktop-login/start', { provider: 'feishu' })
  } catch {
    throw new SignInError('unreachable', 'gateway unreachable')
  }
  const body = await response.json().catch(() => null) as Partial<SignInAttempt> & { state?: string } | null
  if (!response.ok || body === null || typeof body.id !== 'string' || typeof body.secret !== 'string' || typeof body.authorizeUrl !== 'string') {
    throw new SignInError(body?.state ?? `http-${response.status}`, 'sign-in did not start')
  }
  // The gateway names its own public address; anything else is not a page to open.
  if (!body.authorizeUrl.startsWith(`${MUSE_ORIGIN}/`)) throw new SignInError('bad-authorize-url', 'unexpected sign-in page')
  return {
    id: body.id,
    secret: body.secret,
    code: String(body.code ?? ''),
    expiresAt: Number(body.expiresAt ?? Date.now() + 600_000),
    pollIntervalMs: Math.max(1000, Number(body.pollIntervalMs ?? 2000)),
    authorizeUrl: body.authorizeUrl,
  }
}

/**
 * Asks the gateway whether the attempt was confirmed; a confirmed attempt signs this phone in.
 * @param attempt - The attempt from startSignIn().
 * @returns The attempt's state.
 */
export async function checkSignIn(attempt: SignInAttempt): Promise<SignInState> {
  let response: Response
  try {
    response = await post('/api/desktop-login/check', { id: attempt.id, secret: attempt.secret })
  } catch {
    return 'pending'
  }
  const body = await response.json().catch(() => null) as { state?: string } | null
  if (response.status === 410 || body?.state === 'expired') return 'expired'
  if (body?.state === 'cancelled') return 'cancelled'
  if (response.ok && body?.state === 'signed-in') {
    await forgetGatewayComputers()
    await saveSession(response.headers.get('set-cookie'))
    return 'signed-in'
  }
  if (response.status === 429) return 'pending'
  if (!response.ok) throw new SignInError(body?.state ?? `http-${response.status}`, 'sign-in check failed')
  return 'pending'
}

/**
 * Withdraws an attempt the person gave up on.
 * @param attempt - The attempt from startSignIn().
 */
export async function cancelSignIn(attempt: SignInAttempt): Promise<void> {
  await post('/api/desktop-login/cancel', { id: attempt.id, secret: attempt.secret }).catch(() => undefined)
}
