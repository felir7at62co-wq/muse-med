/** Desktop exposes the official MCP key editor. Standalone recovery has its own Host and no key editor. */
import type { ReactNode } from 'react'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { OfficialKeySection, type OfficialKeyActions } from './OfficialKeySection.tsx'
import type { RecoveryInjected } from './VideoRecoverySection.tsx'
import type { EpisodeInjected } from './EpisodeExportSection.tsx'

/** Public status projection for clients of the standalone direct deployment. */
export interface JubianTokenStatus {
  /** Whether the standalone provider can resolve its reference. */
  readonly configured: boolean
  /** Supplying layer, omitted for an unconfigured reference. */
  readonly source?: string
  /** Whether that provider accepts changes. */
  readonly writable: boolean
}

/** Standalone status result. Desktop actions use the account-scoped official status. */
export type JubianTokenOutcome =
  | { readonly ok: true; readonly status: JubianTokenStatus }
  | { readonly ok: false; readonly code: string; readonly message: string }

/** Slot actions and account identity changes are scoped to this registration. */
export interface JubianTokenInjected extends Omit<RecoveryInjected, 'hooks'>, Omit<EpisodeInjected, 'hooks'>, OfficialKeyActions {
  /** An account or connection change invalidates drafts and pending answers. */
  hooks: RecoveryInjected['hooks'] & EpisodeInjected['hooks'] & {
    credentialSession: ObservableSnapshot<{ revision: number; connected: boolean }>
  }
}

/** Props derived from the Settings registration, including any available standalone recovery controls. */
export type JubianTokenSectionProps =
  PropsRuntime<'settings.section'>
  & PropsLocale<'settings.jubian'>
  & InjectFace<JubianTokenInjected>

/**
 * Keep a standalone deployment's recovery controls separate from the official credential editor.
 * @param props - Current Host connection, credential actions and locale.
 * @returns The editor for the current login or the standalone project controls.
 */
export function JubianTokenSection(props: JubianTokenSectionProps): ReactNode {
  const session = props.useCredentialSession(value => value)
  const recoveryReady = props.useRecoveryState(state => state.connected && state.status !== null)
  const { t, officialStatus, officialSet, officialCheck, officialUnset } = props
  return <OfficialKeySection key={session.revision} connected={session.connected} t={t}
    standalone={recoveryReady ? props : undefined}
    officialStatus={officialStatus} officialSet={officialSet} officialCheck={officialCheck} officialUnset={officialUnset} />
}
