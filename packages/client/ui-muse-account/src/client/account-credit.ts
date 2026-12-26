/** A desktop account's current personal credit, shared by the avatar and the verified profile. */

import type { Context } from '@deepseek-ai/cordis'
import type { HostObservable, PropsHooks } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseAccountStatus, MuseCreditMe } from '@deepseek-ai/dsh-muse-account/types'

/** Only a funded ledger has a denominator. Off, record-only and unreadable ledgers never imply zero. */
export type AccountCredit =
  | { readonly state: 'funded'; readonly leftFen: number; readonly totalFen: number; readonly mode: 'enforce' | 'record' }
  | { readonly state: 'pending' | 'offline' | 'unknown' | 'changed' | 'signedOut' | 'unallocated' | 'off' | 'record' | 'denied' | 'limited' }

/** The verified profile is cleared before a replacement account's credit can appear. */
export interface CreditSnapshot {
  readonly credit: AccountCredit
  readonly visible: boolean
  readonly verifiedFor?: string
}

/** One desktop registration owns the balance and receives identity changes from Settings. */
interface AccountCreditBinding {
  readonly source: HostObservable<CreditSnapshot>
  readonly observe: (status: MuseAccountStatus) => void
  readonly revoke: (previous: string | undefined) => void
}

/** Renderer-owned selector for the shared credit source. */
export type CreditHooks = PropsHooks<{ accountCredit: AccountCreditBinding['source'] }>

/**
 * Keep the ledger's own available amount: it already excludes pending holds.
 * @param balance - Current person's ledger. Negative availability has no spendable value.
 * @returns The displayable amount and scale, or the reason no amount can be displayed.
 */
export function personalCredit(balance: Pick<MuseCreditMe, 'mode' | 'left_fen' | 'total_fen'>): AccountCredit {
  const { mode, left_fen: leftFen, total_fen: totalFen } = balance
  if (mode === 'off') return { state: 'off' }
  if (!Number.isFinite(totalFen) || !Number.isFinite(leftFen) || totalFen < 0) return { state: 'unknown' }
  if (totalFen === 0 && leftFen > 0) return { state: 'unknown' }
  if (mode === 'record' && leftFen <= 0) return { state: 'record' }
  if (totalFen === 0) return { state: 'unallocated' }
  return { state: 'funded', mode, leftFen: Math.max(0, leftFen), totalFen }
}

/**
 * Identify one profile across Settings and the credit reader.
 * @param status - Signed-in account, including the host environment where supplied.
 * @returns A local comparison key without a cookie or account details.
 */
export function accountIdentity(status: Extract<MuseAccountStatus, { state: 'signed-in' }>): string {
  return JSON.stringify([status.environment, status.username])
}

/**
 * Bind the profile to the account verified by the same host generation.
 * @param snapshot - Current credit and verified owner, absent on non-Muse hosts.
 * @param status - Identity displayed in the profile.
 * @returns The person's own credit, never a replacement account's amount.
 */
export function profileCredit(snapshot: CreditSnapshot | undefined, status: Extract<MuseAccountStatus, { state: 'signed-in' }>): AccountCredit | undefined {
  if (snapshot === undefined) return undefined
  return snapshot.verifiedFor === accountIdentity(status) ? snapshot.credit : { state: 'unknown' }
}

function unavailable(code: string): AccountCredit {
  if (code === 'muse-credit/login-changed') return { state: 'changed' }
  if (code === 'muse-credit/sign-in-required') return { state: 'signedOut' }
  if (code === 'muse-credit/forbidden') return { state: 'denied' }
  if (code === 'muse-credit/rate-limited') return { state: 'limited' }
  return { state: 'unknown' }
}

/**
 * Bind once per Muse desktop registration. Idle notifications can coalesce into one trailing read.
 * Denials and throttling stop background reads until a new login. No polling or disk cache.
 * @param ctx - Client scope that owns the account remote, events and disposal.
 * @returns A stable observable and the account page's identity notifications.
 */
export function createAccountCredit(ctx: Context): AccountCreditBinding {
  const supported = typeof ctx.remote.museAccount.credit === 'function'
  const listeners = new Set<() => void>()
  let snapshot: CreditSnapshot = { credit: { state: supported ? 'pending' : 'unknown' }, visible: !document.hidden }
  let generation = 0
  let reading = false
  let changedDuringRead = false
  let stopped = false
  let disposed = false

  function publish(next: CreditSnapshot): void {
    snapshot = next
    for (const notify of listeners) notify()
  }

  function invalidate(credit: AccountCredit): void {
    generation++
    reading = changedDuringRead = false
    publish({ visible: snapshot.visible, credit })
  }

  async function read(at: number): Promise<void> {
    let credit: AccountCredit
    try {
      const result = await ctx.remote.museAccount.credit()
      if (at !== generation) return
      credit = result.ok ? personalCredit(result.value) : unavailable(result.error.code)
      if (credit.state === 'changed' || credit.state === 'signedOut') {
        stopped = true
        invalidate(credit)
        return
      }
    } catch (_error) {
      // Only a transport failure escapes the Remote. Never retain the previous amount or show its error text.
      if (at !== generation) return
      credit = { state: 'unknown' }
    }
    reading = false
    stopped = credit.state === 'denied' || credit.state === 'limited'
    publish({ ...snapshot, credit })
    if (changedDuringRead && credit.state === 'funded') refresh()
  }

  function refresh(afterTurn = false): void {
    if (!supported || disposed || stopped || !snapshot.visible || !listeners.size) return
    if (!navigator.onLine) { offline(); return }
    if (reading) { changedDuringRead ||= afterTurn; return }
    reading = true
    changedDuringRead = false
    void read(generation)
  }

  function changed(): void {
    stopped = false
    invalidate({ state: 'pending' })
    refresh()
  }

  function observe(status: MuseAccountStatus): void {
    if (disposed) return
    if (status.state === 'signed-out') {
      stopped = true
      invalidate({ state: 'signedOut' })
    } else if (status.verified) {
      const verifiedFor = accountIdentity(status)
      if (!supported) {
        // A verified login on an older Host can show its own details even though it has no ledger.
        publish({ visible: snapshot.visible, credit: { state: 'unknown' }, verifiedFor })
        return
      }
      if (snapshot.verifiedFor !== verifiedFor && (snapshot.verifiedFor !== undefined || snapshot.credit.state === 'funded')) changed()
      publish({ ...snapshot, verifiedFor })
      refresh()
    }
  }

  function offline(): void {
    if (stopped) return
    generation++
    reading = changedDuringRead = false
    publish({ ...snapshot, credit: { state: 'offline' } })
  }

  function visibility(): void {
    publish({ ...snapshot, visible: !document.hidden })
    refresh()
  }

  const source = {
    getSnapshot: (): CreditSnapshot => snapshot,
    subscribe: (notify: () => void) => {
      listeners.add(notify)
      if (listeners.size === 1) refresh()
      return () => { listeners.delete(notify) }
    },
  }

  if (supported) {
    ctx.effect(() => ctx.remote.$on('muse-account/session-changed', changed), 'muse-account: invalidate personal credit')
    ctx.effect(() => ctx.remote.$on('api-session/status', (_session, running) => {
      if (!running) refresh(true)
    }), 'muse-account: refresh personal credit after activity')
    ctx.on('connection/reset', () => {
      if (!stopped) changed()
    })
    ctx.effect(() => {
      const online = (): void => { refresh() }
      window.addEventListener('offline', offline)
      window.addEventListener('online', online)
      document.addEventListener('visibilitychange', visibility)
      return () => {
        disposed = true
        generation++
        listeners.clear()
        window.removeEventListener('offline', offline)
        window.removeEventListener('online', online)
        document.removeEventListener('visibilitychange', visibility)
      }
    }, 'muse-account: pause credit updates when hidden')
  }

  function revoke(previous: string | undefined): void {
    if (previous !== undefined && snapshot.verifiedFor === previous) observe({ state: 'signed-out' })
  }

  return { source, observe, revoke }
}
