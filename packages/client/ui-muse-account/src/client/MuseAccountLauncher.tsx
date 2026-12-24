/** Muse account entry in the desktop sidebar. */

import type { ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './MuseAccountLauncher.module.css'
import { spaceMark } from './space-mark.ts'

/**
 * Open Muse account settings from the desktop sidebar; the data marker supports locale-independent UI navigation.
 * @param props - sidebar geometry, Settings navigation, and the accepted compatibility feedback URL.
 * @returns the account button with its localized tooltip.
 */
export function MuseAccountLauncher({ wide, openSection, openSettings, t }: PropsRuntime<'settings.launcher'> & PropsLocale<'settings.museAccount'> & { feedbackUrl: string }): ReactNode {
  return <div className={css.root} data-settings-launcher-layout={wide ? 'inline' : undefined}>
    <Tooltip label={t('space')} disabled={wide} side="right" portal>
      <button type="button" className={css.trigger} data-muse-account-launcher="" data-collapsed={!wide} aria-label={t('space')}
        onClick={() => { if (openSection) openSection('muse-account'); else openSettings() }}>
        <svg viewBox="0 0 32 32" aria-hidden="true" className={css.spaceMark}>
          <rect width="32" height="32" fill="var(--dsw-alias-muse-paper)" />
          <path d={spaceMark} fill="var(--dsw-alias-muse-ink)" />
        </svg>
        {wide ? <span className={css.label}>{t('space')}</span> : null}
      </button>
    </Tooltip>
  </div>
}
