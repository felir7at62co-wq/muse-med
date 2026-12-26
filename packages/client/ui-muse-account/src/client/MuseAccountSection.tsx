/** MUSE account settings page. Each mount verifies the saved login through the Host without exposing secrets. */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseAccountDetails as AccountDetails, MuseAccountDetailsRequest, MuseAccountLoginRequest, MuseAccountLoginResult, MuseAccountRelayUsage, MuseAccountStatus, MuseAccountStatusRequest } from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountLocaleKey } from './locales.ts'
import type { MuseAccountComputers, MuseConnectorStates, MuseBrowserLoginAttempt, MuseBrowserLoginId, MuseBrowserLoginResult } from '@deepseek-ai/dsh-muse-account/types'
import css from './MuseAccountSection.module.css'
import { MuseAccountConnections } from './MuseAccountConnections.tsx'
import { MuseAccountDetails } from './MuseAccountDetails.tsx'
import { AccountFoldSummary, MuseAccountSummary } from './MuseAccountProfileSections.tsx'
import detailCss from './MuseAccountDetails.module.css'
import { accountIdentity, profileCredit, type CreditHooks, type CreditSnapshot } from './account-credit.ts'

/** Successful Host value or a bounded Remote failure code. */
export type MuseAccountOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly code: string }

/** Account operations injected by the Settings registration. */
export interface MuseAccountInjected {
  /** Use the development website's sign-in copy. */
  readonly developmentLogin?: boolean
  /** Milliseconds between automatic account checks while the gateway cannot be reached. */
  readonly gatewayRetryMs: number
  /** Milliseconds to wait for an account-details read before offering a retry. */
  readonly detailsTimeoutMs: number
  /** Milliseconds to wait for one usage page before offering a retry in the usage card. */
  readonly usageTimeoutMs: number
  /** Read the stored identity or verify its cookie with the gateway. */
  status: (request: MuseAccountStatusRequest) => Promise<MuseAccountOutcome<MuseAccountStatus>>
  /** Read the current account's own profile and groups; legacy services also return model usage. */
  details: (request: MuseAccountDetailsRequest) => Promise<MuseAccountOutcome<AccountDetails>>
  /** Read one account-data-v1 usage page of the current account. */
  usage: (request: MuseAccountDetailsRequest) => Promise<MuseAccountOutcome<MuseAccountRelayUsage>>
  /** Read the verified account's visible connector states on request, where supported. */
  connectorStates?: () => Promise<MuseAccountOutcome<MuseConnectorStates>>
  /** Read the verified account's connected computers on request, where supported. */
  computers?: () => Promise<MuseAccountOutcome<MuseAccountComputers>>
  /** Submit user-entered credentials directly to the Host. */
  login: (request: MuseAccountLoginRequest) => Promise<MuseAccountOutcome<MuseAccountLoginResult>>
  /** Remove the saved session cookie. */
  logout: () => Promise<MuseAccountOutcome<MuseAccountStatus>>
  /** Start browser authorization without exposing its private redemption secret. */
  startBrowserLogin: () => Promise<MuseAccountOutcome<MuseBrowserLoginAttempt>>
  /** Redeem only the Host-owned attempt. */
  checkBrowserLogin: (id: MuseBrowserLoginId) => Promise<MuseAccountOutcome<MuseBrowserLoginResult>>
  /** Cancel pending approval and report any commit that already completed. */
  cancelBrowserLogin: (id: MuseBrowserLoginId) => Promise<MuseAccountOutcome<MuseAccountStatus>>
}

/** Full props assembled by the Settings slot renderer. */
export type MuseAccountSectionProps = PropsRuntime<'settings.section'>
  & PropsLocale<'settings.museAccount'>
  & InjectFace<MuseAccountInjected>
  & { onSignedIn?: () => void }

const ERROR_COPY: Record<string, MuseAccountLocaleKey> = {
  'muse-account/invalid-input': 'error.invalidInput',
  'muse-account/invalid-credentials': 'error.invalidCredentials',
  'muse-account/rate-limited': 'error.rateLimited',
  'muse-account/registration-disabled': 'error.registrationDisabled',
  'muse-account/account-not-allowed': 'error.accountNotAllowed',
  'muse-account/gateway-unavailable': 'error.gatewayUnavailable',
  'muse-account/gateway-rejected': 'error.gatewayRejected',
  'muse-account/storage-failed': 'error.storageFailed',
}

/** The Host's code for a gateway that cannot be reached: no connection, or HTTP 502, 503 or 504 from its proxy. */
const UNREACHABLE = 'muse-account/gateway-unavailable'

interface CreditActions {
  observeCredit: (status: MuseAccountStatus) => void
  revokeCredit: (identity: string | undefined) => void
}

/**
 * Subscribe the Muse desktop account page to the same credit source as its sidebar.
 * @param props - Settings page with the desktop renderer's credit selector.
 * @returns The account page; other hosts and onboarding keep their original injection.
 */
export function MuseDesktopAccountSection(props: MuseAccountSectionProps & CreditHooks & CreditActions): ReactNode {
  const snapshot = props.useAccountCredit(value => value)
  return <MuseAccountSection {...props} creditSnapshot={snapshot} />
}

/**
 * Render the account page.
 * @param props - composed Settings slot props.
 * @returns the page element tree.
 */
export function MuseAccountSection(
  props: MuseAccountSectionProps & Partial<CreditActions> & { creditSnapshot?: CreditSnapshot },
): ReactNode {
  const { t, status, details, logout, onSignedIn, gatewayRetryMs, developmentLogin, observeCredit, revokeCredit } = props
  const { startBrowserLogin, checkBrowserLogin, cancelBrowserLogin } = props
  const [account, setAccount] = useState<MuseAccountStatus | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<MuseAccountLocaleKey | undefined>(undefined)
  const lifecycle = useRef(0)
  const [browserAttempt, setBrowserAttempt] = useState<MuseBrowserLoginAttempt | undefined>(undefined)
  const activeBrowser = useRef<MuseBrowserLoginId | undefined>(undefined)
  const verification = useRef(0)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  /** Drop any running or scheduled account check; the returned generation owns the next check. */
  const cancelVerification = (): number => {
    clearTimeout(retryTimer.current)
    retryTimer.current = undefined
    return ++verification.current
  }

  const clearVerification = useCallback((): void => {
    setAccount(current => current?.state === 'signed-in' ? { ...current, verified: false } : current)
  }, [])

  const identity = account?.state === 'signed-in' ? accountIdentity(account) : undefined
  // A desktop login change revokes the shared verification, including a new session for the same username.
  const changed = account?.state === 'signed-in' && account.verified && props.creditSnapshot !== undefined
    && props.creditSnapshot.verifiedFor !== identity
  const invalidateSession = useCallback((): void => {
    revokeCredit?.(identity)
    clearVerification()
    setNotice('error.invalidCredentials')
  }, [identity, clearVerification, revokeCredit])

  const showStatus = (result: MuseAccountOutcome<MuseAccountStatus>): void => {
    if (result.ok) {
      observeCredit?.(result.value)
      setAccount(result.value)
      if (result.value.state === 'signed-in') onSignedIn?.()
    } else {
      if (result.code === 'muse-account/invalid-credentials') observeCredit?.({ state: 'signed-out' })
      clearVerification()
      setNotice(ERROR_COPY[result.code] ?? 'error.generic')
    }
  }

  /**
   * Verify the saved login. While the gateway cannot be reached, say so and check again after `gatewayRetryMs`.
   * @param generation - The check generation from {@link cancelVerification}; a newer one discards this result.
   */
  const verify = async (generation: number): Promise<void> => {
    let result: MuseAccountOutcome<MuseAccountStatus> | undefined
    try { result = await status({ verify: true }) }
    catch (_error) { /* A Host transport failure carries no reportable detail; `result` stays undefined. */ }
    if (generation !== verification.current) return
    if (result === undefined) {
      setNotice('error.generic')
      return
    }
    if (!result.ok && result.code === UNREACHABLE) {
      clearVerification()
      setNotice('error.gatewayRetrying')
      retryTimer.current = setTimeout(() => {
        retryTimer.current = undefined
        void verify(generation)
      }, gatewayRetryMs)
      return
    }
    setNotice(undefined)
    showStatus(result)
  }

  useEffect(() => {
    lifecycle.current++
    const generation = cancelVerification()
    clearVerification()
    void verify(generation)
    return () => {
      lifecycle.current++
      cancelVerification()
      const id = activeBrowser.current
      activeBrowser.current = undefined
      if (id !== undefined) void cancelBrowserLogin(id).catch(() => undefined)
    }
  }, [status])

  useEffect(() => {
    if (browserAttempt === undefined) return
    let closed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const result = await checkBrowserLogin(browserAttempt.id)
        if (closed || activeBrowser.current !== browserAttempt.id) return
        if (!result.ok && result.code === UNREACHABLE) {
          setNotice('error.gatewayRetrying')
          timer = setTimeout(() => { void poll() }, browserAttempt.pollIntervalMs)
          return
        }
        if (!result.ok) {
          setNotice(ERROR_COPY[result.code] ?? 'error.generic')
          return
        }
        setNotice(current => current === 'error.gatewayRetrying' ? undefined : current)
        if (result.value.state === 'pending') {
          timer = setTimeout(() => { void poll() }, browserAttempt.pollIntervalMs)
          return
        }
        activeBrowser.current = undefined
        setBrowserAttempt(undefined)
        if (result.value.state === 'signed-in') {
          observeCredit?.(result.value.status)
          setAccount(result.value.status)
          setNotice('signedIn')
          onSignedIn?.()
        } else setNotice(result.value.state === 'expired' ? 'browserExpired' : 'browserCancelled')
      } catch {
        if (!closed) setNotice('error.generic')
      }
    }
    void poll()
    return () => { closed = true; clearTimeout(timer) }
  }, [browserAttempt, checkBrowserLogin, observeCredit])

  const browserSignIn = async (): Promise<void> => {
    if (busy || activeBrowser.current !== undefined) return
    const current = lifecycle.current
    cancelVerification()
    setBusy(true)
    setNotice(undefined)
    try {
      const result = await startBrowserLogin()
      if (current !== lifecycle.current) {
        if (result.ok) await cancelBrowserLogin(result.value.id)
        return
      }
      if (!result.ok) { setNotice(ERROR_COPY[result.code] ?? 'error.generic'); return }
      activeBrowser.current = result.value.id
      setBrowserAttempt(result.value)
      window.open(result.value.authorizeUrl, '_blank', 'noopener,noreferrer')
    } catch {
      if (current === lifecycle.current) setNotice('error.generic')
    } finally {
      if (current === lifecycle.current) setBusy(false)
    }
  }

  const copyBrowserLink = async (attempt: MuseBrowserLoginAttempt): Promise<void> => {
    if (activeBrowser.current !== attempt.id) return
    try {
      await navigator.clipboard.writeText(attempt.authorizeUrl)
      if (activeBrowser.current === attempt.id) setNotice('browserCopied')
    } catch {
      if (activeBrowser.current === attempt.id) setNotice('error.generic')
    }
  }

  const cancelBrowser = async (): Promise<void> => {
    const id = activeBrowser.current
    if (id === undefined) return
    const current = lifecycle.current
    activeBrowser.current = undefined
    setBrowserAttempt(undefined)
    setBusy(true)
    try {
      const result = await cancelBrowserLogin(id)
      if (current === lifecycle.current) {
        showStatus(result)
        if (result.ok) setNotice(result.value.state === 'signed-in' ? 'signedIn' : 'browserCancelled')
      }
    } catch {
      if (current === lifecycle.current) setNotice('error.generic')
    } finally {
      if (current === lifecycle.current) setBusy(false)
    }
  }

  const readStatus = async (): Promise<void> => {
    const current = lifecycle.current
    const generation = cancelVerification()
    setBusy(true)
    setNotice(undefined)
    if (changed) setAccount(undefined)
    else clearVerification()
    try {
      await verify(generation)
    } finally {
      if (current === lifecycle.current) setBusy(false)
    }
  }

  const signOut = async (): Promise<void> => {
    const current = lifecycle.current
    cancelVerification()
    setBusy(true)
    setNotice(undefined)
    observeCredit?.({ state: 'signed-out' })
    clearVerification()
    try {
      const result = await logout()
      if (current !== lifecycle.current) return
      if (result.ok) {
        setAccount(result.value)
        setNotice('signedOut')
      } else {
        setNotice(ERROR_COPY[result.code] ?? 'error.generic')
      }
    } catch {
      if (current === lifecycle.current) setNotice('error.generic')
    } finally {
      if (current === lifecycle.current) setBusy(false)
    }
  }

  /**
   * Open a website page; Desktop hands it to the system browser, so the app itself does not change and says where it went.
   * @param url - The Host-supplied page, opened without credentials.
   */
  const openInBrowser = (url: string | undefined): void => {
    window.open(url, '_blank', 'noopener,noreferrer')
    setNotice('openedInBrowser')
  }

  if (changed) return <div className={css.section}>
    <h3 className={css.title}>{t('title')}</h3>
    <p className={css.status} role="status">{t('accountChanged')}</p>
    <div className={css.actions}>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => { void readStatus() }}>{t('verify')}</Button>
    </div>
  </div>

  const actions = account?.state === 'signed-in' ? <div className={css.management}>
    <div className={css.accountActions}>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => { void readStatus() }}>{t('verify')}</Button>
      {account.computersUrl === undefined || (account.verified && props.computers !== undefined && onSignedIn === undefined)
        ? null
        : <Button variant="outline" size="sm" disabled={busy} onClick={() => { openInBrowser(account.computersUrl) }}>{t('computers')}</Button>}
      {account.verified && account.admin === true && account.adminUrl
        ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { openInBrowser(account.adminUrl) }}>{t('adminManagement')}</Button>
        : null}
      {account.verified && onSignedIn === undefined
        ? <MuseAccountConnections key={identity} t={t}
          computers={props.computers} computersUrl={account.computersUrl} connectorStates={props.connectorStates}
          timeoutMs={props.detailsTimeoutMs} onInvalidSession={invalidateSession} openInBrowser={openInBrowser} />
        : null}
    </div>
    <div className={css.exit}>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => { void signOut() }}>{t('signOut')}</Button>
    </div>
  </div> : null

  return (
    <div className={css.section}>
      <h3 className={css.title}>{t('title')}</h3>
      {account?.state === 'signed-out' &&
        <p className={css.description}>{t(developmentLogin ? 'developmentDescription' : 'description')}</p>}
      {account === undefined
        ? <div className={css.actions}>
          {notice === undefined ? <p className={css.status} aria-busy="true">{t('loading')}</p> : null}
          {notice === undefined ? null : <Button variant="outline" disabled={busy} onClick={() => { void readStatus() }}>{t('retry')}</Button>}
        </div>
        : account.state === 'signed-in'
          ? account.verified && onSignedIn === undefined
            ? <>
              <MuseAccountSummary account={account} t={t} credit={profileCredit(props.creditSnapshot, account)} />
              <div key={identity} className={css.reports}>
                <MuseAccountDetails t={t} details={details} detailsTimeoutMs={props.detailsTimeoutMs}
                  usage={props.usage} usageTimeoutMs={props.usageTimeoutMs} onInvalidSession={invalidateSession} />
                <details className={detailCss.fold}>
                  <AccountFoldSummary title={t('accountActions')} />
                  {actions}
                </details>
              </div>
            </>
            : <div className={css.group}>
              <div className={css.identity}>
                <p className={css.status}>{t('accountNamed', { username: account.username })}</p>
                <p className={css.description}>{t(account.verified ? 'verified' : 'verificationPending')}</p>
              </div>
              {account.workspaceLabel === undefined ? null : <p className={css.status}>{t('workspaceNamed', { workspace: account.workspaceLabel })}</p>}
              {actions}
            </div>
          : <div className={css.group}>
            {account.expired === true && browserAttempt === undefined && notice === undefined
              ? <p className={css.status} role="status">{t('loginExpired')}</p>
              : null}
            {browserAttempt === undefined
              ? <div className={css.actions}>
                <Button variant="primary" disabled={busy} onClick={() => { void browserSignIn() }}>{t(developmentLogin ? 'developmentSignIn' : 'browserSignIn')}</Button>
              </div>
              : <div className={css.group}>
                <p className={css.status} role="status">{t(developmentLogin ? 'developmentWaiting' : 'browserWaiting', { code: browserAttempt.code })}</p>
                <div className={css.actions}>
                  <Button variant="outline" onClick={() => { window.open(browserAttempt.authorizeUrl, '_blank', 'noopener,noreferrer') }}>{t('browserReopen')}</Button>
                  <Button variant="outline" onClick={() => { void copyBrowserLink(browserAttempt) }}>{t('browserCopy')}</Button>
                  {notice === undefined ? null : <Button variant="outline" onClick={() => { setNotice(undefined); setBrowserAttempt({ ...browserAttempt }) }}>{t('browserCheck')}</Button>}
                  <Button variant="outline" disabled={busy} onClick={() => { void cancelBrowser() }}>{t('browserCancel')}</Button>
                </div>
              </div>}
          </div>}
      {notice === undefined ? null : <p className={css.notice} role="status">{t(developmentLogin && notice === 'error.invalidCredentials' ? 'developmentExpired' : notice)}</p>}
    </div>
  )
}
