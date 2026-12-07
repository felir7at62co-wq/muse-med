/**
 * Jubian credential settings and project-video recovery controls.
 *
 * The credential form receives only configured/source/writable status and
 * clears the input after a successful write; it never reads the token back.
 * Where muse-account copies the token to the company console, the page says so
 * and shows how the latest copy went, without the token.
 * Recovery reports and explicit decisions use the registration-owned domain
 * controller, while transient outcomes remain in the shell after navigation.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { VideoRecoverySection, type RecoveryInjected } from './VideoRecoverySection.tsx'
import { EpisodeExportSection, type EpisodeInjected } from './EpisodeExportSection.tsx'
import css from './JubianTokenSection.module.css'

/**
 * What the Host reports about the stored token. Mirrors the credential seam's
 * `CredentialInfo`, and holds no field a value could ride in.
 */
export interface JubianTokenStatus {
  /** Whether resolving the reference would currently return a value. */
  readonly configured: boolean
  /** Source layer currently supplying the value; absent while unconfigured. */
  readonly source?: string
  /** Whether this deployment can write the reference. */
  readonly writable: boolean
}

/** What one call resolves to, or the failure it reported. */
export type JubianTokenOutcome =
  | { readonly ok: true; readonly status: JubianTokenStatus }
  | { readonly ok: false; readonly code: string; readonly message: string }

/**
 * The latest copy of the token to the company console, as muse-account's
 * `jubianConsoleSave` reports it.
 */
export type JubianConsoleSave = (
  | { readonly state: 'idle' }
  | { readonly state: 'signed-out' }
  | { readonly state: 'saved'; readonly connector: 'ready' | 'expired' | 'failed'; readonly reason?: string }
  | { readonly state: 'failed'; readonly code: string; readonly reason?: string }
) & {
  /** Set when the latest 剧变 call on this computer was refused for the saved login, with when (milliseconds since the epoch). */
  readonly lastUseFailed?: { readonly at: number }
}

/** Registration-side face the page calls; every method reports failures as values. */
export interface JubianTokenInjected extends Omit<RecoveryInjected, 'hooks'>, Omit<EpisodeInjected, 'hooks'> {
  /** Existing recovery and episode hooks share this registration. */
  hooks: RecoveryInjected['hooks'] & EpisodeInjected['hooks']
  /** Read the current status of the stored token. */
  describe: () => Promise<JubianTokenOutcome>
  /**
   * Store one token value.
   * @param value - the non-empty token the person pasted.
   */
  set: (value: string) => Promise<JubianTokenOutcome>
  /** Remove the stored token. */
  unset: () => Promise<JubianTokenOutcome>
  /**
   * Read how the latest copy to the company console went, after any copy still running.
   * @returns the copy's status, or undefined where this Muse does not copy the token or the read failed.
   */
  consoleSave: () => Promise<JubianConsoleSave | undefined>
}

/** Full component props assembled by the Settings slot renderer. */
export type JubianTokenSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.jubian'>
  & InjectFace<JubianTokenInjected>

/**
 * Human text for one failure.
 *
 * The Host diagnostic is shown as it stands, and a failure that carried none
 * falls back to its stable code, so a new Host failure is visible rather than
 * silently mapped onto an unrelated sentence.
 * @param code - the Remote failure code.
 * @param message - the Host diagnostic.
 * @returns the text to show the user.
 */
function failureText(code: string, message: string): string {
  return message.length > 0 ? message : code
}

/**
 * The line for one console copy.
 * @param t - the page's localized copy.
 * @param save - the copy's status.
 * @returns the text to show, or undefined when no copy ran.
 */
function consoleLine(t: JubianTokenSectionProps['t'], save: JubianConsoleSave): string | undefined {
  switch (save.state) {
    case 'idle': return undefined
    case 'signed-out': return t('consoleSignedOut')
    case 'saved': return save.connector === 'ready' ? t('consoleSaved') : t('consoleUnchecked', { reason: save.reason ?? save.connector })
    case 'failed': return t('consoleFailed', { reason: save.reason ?? save.code })
  }
}

/**
 * Render the Jubian token page.
 * @param props - composed slot props (see {@link JubianTokenSectionProps}).
 * @returns the settings page element tree.
 */
export function JubianTokenSection(props: JubianTokenSectionProps): ReactNode {
  const { t, describe, set, unset, consoleSave } = props
  const [status, setStatus] = useState<JubianTokenStatus | undefined>(undefined)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)
  // Whether this Muse copies the token to the console, and the latest copy, or `kept` after a clear.
  const [copied, setCopied] = useState(false)
  const [copy, setCopy] = useState<JubianConsoleSave | 'kept' | undefined>(undefined)

  useEffect(() => {
    let current = true
    void describe().then((outcome) => {
      if (!current) return
      if (outcome.ok) setStatus(outcome.status)
      else setNotice(failureText(outcome.code, outcome.message))
    })
    return () => { current = false }
  }, [describe])

  useEffect(() => {
    let current = true
    void consoleSave().then((save) => {
      if (!current || save === undefined) return
      setCopied(true)
      setCopy(save)
    })
    return () => { current = false }
  }, [consoleSave])

  /**
   * Run one write, then publish the status the Host reports after it. The Host
   * answers with the post-write view, so the page never re-reads to learn what
   * it just did.
   * @param call - the write to run.
   * @param done - the notice a successful write shows.
   * @param after - runs after a successful write.
   */
  const write = (call: () => Promise<JubianTokenOutcome>, done: string, after: () => void): void => {
    setBusy(true)
    setNotice(undefined)
    void call().then((outcome) => {
      setBusy(false)
      if (!outcome.ok) {
        setNotice(t('failed', { reason: failureText(outcome.code, outcome.message) }))
        return
      }
      setStatus(outcome.status)
      setValue('')
      setNotice(done)
      after()
    })
  }

  // A saved token is copied to the console by the Host; the answer waits for that copy.
  const afterSave = (): void => {
    if (!copied) return
    setCopy(undefined)
    void consoleSave().then((save) => { setCopy(save) })
  }
  const afterClear = (): void => { if (copied) setCopy('kept') }
  const copyLine = copy === undefined ? undefined : copy === 'kept' ? t('consoleKept') : consoleLine(t, copy)
  const failedAt = typeof copy === 'object' ? copy.lastUseFailed?.at : undefined

  const writable = status?.writable === true
  const configured = status?.configured === true

  return (
    <div className={css.section}>
      {status === undefined
        ? <p className={css.status} aria-busy="true">{t('loading')}</p>
        : (
          <>
            <p className={css.status}>{`${t('statusLabel')}: ${configured ? t('statusConfigured') : t('statusMissing')}`}</p>
            {status.source === undefined ? null : <p className={css.status}>{t('sourceNamed', { source: status.source })}</p>}
            {status.writable ? null : <p className={css.status}>{t('readOnly')}</p>}
            {status.configured ? null : <p className={css.status}>{t('hint')}</p>}
            {copied ? <p className={css.status}>{t('consoleNote')}</p> : null}
          </>
        )}
      <label className={css.field}>
        <span className={css.label}>{t('fieldLabel')}</span>
        <input
          type="password"
          className={css.input}
          value={value}
          autoComplete="off"
          spellCheck={false}
          aria-label={t('fieldLabel')}
          onChange={(event) => { setValue(event.currentTarget.value) }}
        />
      </label>
      <div className={css.actions}>
        <Button
          variant="primary"
          size="sm"
          disabled={busy || !writable || value.trim().length === 0}
          onClick={() => { write(() => set(value), t('saved'), afterSave) }}
        >
          {busy ? t('saving') : t('save')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy || !writable || !configured}
          onClick={() => { write(unset, t('cleared'), afterClear) }}
        >
          {t('clear')}
        </Button>
      </div>
      {notice === undefined ? null : <p className={css.notice} role="status">{notice}</p>}
      {copyLine === undefined ? null : <p className={css.notice} role="status">{copyLine}</p>}
      {failedAt === undefined ? null : <p className={css.notice} role="status">{t('lastUseFailed', { time: new Date(failedAt).toLocaleString() })}</p>}
      <VideoRecoverySection {...props} />
      <EpisodeExportSection {...props} />
    </div>
  )
}
