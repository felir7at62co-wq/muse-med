/** Device-local Electron resolver preference and save feedback. */
import { SettingsSwitchRow, Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SystemDnsView } from './system-dns-source.ts'

/** Accepted preference and commands supplied by the Desktop bridge owner. */
export interface SystemDnsInjected {
  hooks: { systemDns: ObservableSnapshot<SystemDnsView> }
  setEnabled(enabled: boolean): Promise<void>
  reload(): Promise<void>
  dismiss(): void
}

type Face = InjectFace<SystemDnsInjected> & PropsLocale<'settings'>

/** Render the resolver preference and indicate when a restart is needed. */
export function SystemDnsRow({ useSystemDns, setEnabled, reload, t }: PropsRuntime<'settings.general.item'> & Face) {
  const state = useSystemDns(value => value)
  const error = state.unknown ? t('systemDns.unknown') : state.loadFailed ? t('systemDns.loadError') : undefined
  const restart = state.preference !== undefined && state.preference.saved !== state.preference.active
  return <SettingsSwitchRow label={t('systemDns.title')} description={t('systemDns.description')}
    note={restart ? t('systemDns.restart') : undefined}
    error={error === undefined ? undefined : <>{error} <button type="button" disabled={state.unknown && state.loading}
      onClick={() => { void reload() }}>{t('systemDns.retry')}</button></>}
    hideSwitch={state.unknown} checked={state.preference?.saved === true}
    disabled={state.loading || state.busy || state.preference === undefined}
    onChange={(enabled) => { void setEnabled(enabled) }} />
}

/** Keep save feedback visible after the Settings panel closes. */
export function SystemDnsToast({ useSystemDns, dismiss, t }: PropsRuntime<'shell.overlay'> & Face) {
  const state = useSystemDns(value => value)
  if (state.notice === null) return null
  const message = state.notice === 'saved' ? 'systemDns.saved' : state.notice === 'failed' ? 'systemDns.saveError' : 'systemDns.unknown'
  return <Toast key={state.noticeSequence} text={t(message)}
    onDone={dismiss} {...state.notice === 'saved' ? { tone: 'success' as const } : {}} />
}
