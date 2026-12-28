/** Account-scoped official MCP credentials. Only a deliberate check reads the tool directory. */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { OfficialStatus } from '../types.ts'
import { EpisodeExportSection, type EpisodeSectionProps } from './EpisodeExportSection.tsx'
import { VideoRecoverySection, type RecoverySectionProps } from './VideoRecoverySection.tsx'
import css from './JubianTokenSection.module.css'

/** Each action returns status only. The owner comes from the last local status read. */
export interface OfficialKeyActions {
  /** Read the signed-in account and its saved-key state without contacting Jubian. */
  readonly officialStatus: () => Promise<OfficialStatus>
  /** Save the password input for the same signed-in account. */
  readonly officialSet: (value: string, owner: string) => Promise<OfficialStatus>
  /** Check only the official tool directory. */
  readonly officialCheck: (owner: string) => Promise<OfficialStatus>
  /** Remove only this account's official key. */
  readonly officialUnset: (owner: string) => Promise<OfficialStatus>
}

type OfficialProps = PropsLocale<'settings.jubian'> & OfficialKeyActions & {
  connected: boolean
  /** Present only after a standalone recovery Host has returned its project status. */
  standalone?: (RecoverySectionProps & EpisodeSectionProps) | undefined
}
type Operation = 'read' | 'save' | 'check' | 'clear'
const unavailable: OfficialStatus = { state: 'unavailable' }

/** Reject malformed replacements without truncating or overwriting the saved key. */
function validDraft(key: string): boolean {
  return /^[!-~]{1,2048}$/u.test(key)
}

/**
 * Render a new, empty form for each account and connection generation.
 * @param props - local status, explicit action callbacks, and localized copy.
 * @returns the official key controls, never a readback of a saved key.
 */
export function OfficialKeySection(props: OfficialProps): ReactNode {
  const { t, connected, officialStatus, officialSet, officialCheck, officialUnset } = props
  const [status, setStatus] = useState<OfficialStatus>(unavailable)
  const [busy, setBusy] = useState<Operation | undefined>(connected ? 'read' : undefined)
  const [last, setLast] = useState<Operation>('read')
  const [draft, setDraft] = useState<'empty' | 'invalid' | 'ready'>('empty')
  const [confirm, setConfirm] = useState(false)
  const noticeId = useId()
  // An uncontrolled password avoids copying key bytes into React state or HTML attributes.
  const input = useRef<HTMLInputElement | null>(null)
  const attach = useCallback((node: HTMLInputElement | null) => {
    if (input.current) input.current.value = ''
    input.current = node
  }, [])

  useEffect(() => {
    if (!connected) return
    let current = true
    void officialStatus().then((value) => {
      if (!current) return
      setStatus(value)
      setBusy(undefined)
    })
    return () => { current = false }
  }, [connected, officialStatus])

  const owner = status.owner
  const active = connected && !!owner && (status.state === 'missing' || status.state === 'configured' || status.state === 'verified')
  const saved = active && status.state !== 'missing'
  const invalid = draft === 'invalid'
  const hasDraft = draft !== 'empty'
  const failed = busy === undefined && (invalid || status.checkFailure !== undefined || (!active && status.state !== 'signed-out'))
  const message = (): string => {
    if (busy === 'read') return t('officialReading')
    if (!connected) return t('officialOffline')
    if (status.state === 'signed-out') return t('officialSignIn')
    if (status.state === 'disabled') return t('officialDisabled')
    if (busy === 'save') return t('saving')
    if (busy === 'clear') return t('officialClearing')
    if (busy === 'check') return t('officialChecking')
    if (confirm) return t('officialConfirmHint')
    if (invalid) return t('officialInvalid')
    if (hasDraft) return t('officialDraft')
    if (status.checkFailure === 'denied') return t('officialDenied')
    if (status.checkFailure === 'rate-limited') return t('officialLimited')
    if (status.checkFailure === 'timeout') return t('officialTimeout')
    if (status.checkFailure === 'connection') return t('officialConnection')
    if (failed) {
      if (last === 'read') return t('officialUnavailable')
      return t(last === 'check' ? 'officialCheckFailed' : 'officialWriteUnknown')
    }
    if (!saved) return t(status.selected || last === 'clear' ? 'officialCleared' : 'officialMissing')
    if (status.state === 'verified' && status.toolCount !== undefined && status.toolCount > 0) {
      return t('officialVerified', { count: status.toolCount })
    }
    return t('officialConfigured')
  }

  const run = (operation: Operation): void => {
    if (busy !== undefined || !connected) return
    let answer: Promise<OfficialStatus>
    if (operation === 'read') {
      answer = officialStatus()
    } else {
      if (!active || !owner) return
      if (operation === 'save') {
        const field = input.current
        const key = field?.value.trim()
        if (!field || !key || draft !== 'ready' || !validDraft(key)) return
        field.value = ''
        setDraft('empty')
        answer = officialSet(key, owner)
      } else {
        if (!saved || hasDraft || (operation === 'clear') !== confirm) return
        answer = operation === 'clear' ? officialUnset(owner) : officialCheck(owner)
      }
    }
    setBusy(operation)
    void answer.then((value) => {
      setStatus(operation !== 'read' && value.owner && value.owner !== owner ? unavailable : value)
      setConfirm(false)
      setLast(operation)
      setBusy(undefined)
    })
  }

  const cancel = (): void => {
    if (input.current) input.current.value = ''
    setConfirm(false)
    setDraft('empty')
  }

  // A missing key or a failed Muse lookup never authorizes a switch to standalone controls.
  if (connected && status.state === 'disabled' && props.standalone) {
    return <>
      <VideoRecoverySection {...props.standalone} />
      <EpisodeExportSection {...props.standalone} />
    </>
  }

  return (
    <section className={css.official} aria-label={t('officialTitle')} aria-busy={busy !== undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || busy || !(confirm || hasDraft)) return
        event.preventDefault()
        event.stopPropagation()
        cancel()
      }}>
      <div className={css.heading}>
        <h3 className={css.title}>{t('officialTitle')}</h3>
        <p id={noticeId} className={css.notice} role={failed ? 'alert' : 'status'}>{message()}</p>
      </div>
      {active ? (
        <>
          <Input type="password" ref={attach} autoComplete="off" spellCheck={false}
            className={css.field} autoCapitalize="off" autoCorrect="off"
            placeholder={t(saved ? 'officialReplacement' : 'officialField')}
            disabled={busy !== undefined || confirm} aria-label={t('officialField')}
            aria-invalid={invalid} aria-describedby={noticeId}
            onChange={(event) => {
              const key = event.currentTarget.value.trim()
              setDraft(!key ? 'empty' : validDraft(key) ? 'ready' : 'invalid')
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.repeat) return
              event.preventDefault()
              run('save')
            }} />
          <div className={css.actions}>
            {!confirm && <>
              <Button size="sm" variant={saved && !hasDraft ? 'outline' : 'primary'}
                disabled={busy !== undefined || draft !== 'ready'} onClick={() => { run('save') }}>
                {t(saved ? 'officialReplace' : 'officialSave')}
              </Button>
              {saved && <Button size="sm" variant={hasDraft ? 'outline' : 'primary'}
                disabled={busy !== undefined || hasDraft}
                onClick={() => { run('check') }}>{t('officialCheck')}</Button>}
            </>}
            {saved && !hasDraft && <Button size="sm" variant={confirm ? 'primary' : 'ghost'} disabled={busy !== undefined}
              onClick={() => { if (confirm) run('clear'); else setConfirm(true) }}>
              {t(confirm ? 'officialConfirm' : 'officialClear')}
            </Button>}
            {(confirm || hasDraft) && <Button size="sm" variant="ghost" disabled={busy !== undefined}
              onClick={cancel}>{t('recoveryCancel')}</Button>}
          </div>
          <p className={css.status}>{t('officialScope')}</p>
        </>
      ) : connected && busy === undefined && status.state !== 'disabled' ? (
        <div className={css.actions}>
          <Button size="sm" variant="outline" onClick={() => { run('read') }}>{t('officialRefresh')}</Button>
        </div>
      ) : null}
    </section>
  )
}
