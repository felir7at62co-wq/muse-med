/** Muse account and Web console entries in the desktop sidebar. */

import type { ReactNode } from 'react'
import { IconGlobeOutlineMedium, IconUserOutlineMedium, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { FeedbackConfig } from '../feedback-config.ts'
import css from './MuseAccountLauncher.module.css'

/**
 * Open account settings or the configured Web console from the desktop sidebar.
 * @param props - Sidebar geometry, Settings navigation and the optional Web console URL.
 * @returns Localized sidebar launchers for the available destinations.
 */
export function MuseAccountLauncher({ wide, openSection, openSettings, consoleUrl, t }: PropsRuntime<'settings.launcher'> & PropsLocale<'settings.museAccount'> & Pick<FeedbackConfig, 'consoleUrl'>): ReactNode {
  return <div className={css.root} data-settings-launcher-layout={wide ? 'inline' : undefined}>
    <Tooltip label={t('nav')} disabled={wide} side="right" portal>
      <button type="button" className={css.trigger} data-muse-account-launcher="" data-collapsed={!wide} aria-label={t('nav')}
        onClick={() => { if (openSection) openSection('muse-account'); else openSettings() }}>
        <IconUserOutlineMedium size={16} />
        {wide ? <span className={css.label}>{t('nav')}</span> : null}
      </button>
    </Tooltip>
    {consoleUrl !== undefined && <Tooltip label={t('webConsole')} disabled={wide} side="right" portal>
      <a className={`${css.trigger} ${css.consoleLink}`} href={consoleUrl} target="_blank" rel="noopener noreferrer"
        data-muse-web-console="" data-collapsed={!wide} aria-label={t('webConsole')}>
        <IconGlobeOutlineMedium size={16} />
        {wide ? <span className={css.label}>{t('webConsole')}</span> : null}
      </a>
    </Tooltip>}
  </div>
}
