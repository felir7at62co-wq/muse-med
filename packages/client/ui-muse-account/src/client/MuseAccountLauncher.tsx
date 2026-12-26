/** Muse account entry in the desktop sidebar. */

import type { ReactNode } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './MuseAccountLauncher.module.css'
import type { CreditHooks } from './account-credit.ts'
import { CreditAvatar } from './CreditAvatar.tsx'
import { creditDescription } from './MuseAccountBalance.tsx'

/**
 * Open Muse account settings from the desktop sidebar; the data marker supports locale-independent UI navigation.
 * @param props - sidebar geometry, Settings navigation, and the accepted compatibility feedback URL.
 * @returns the account button with its localized tooltip.
 */
export function MuseAccountLauncher({ wide, openSection, openSettings, t, useAccountCredit }: PropsRuntime<'settings.launcher'> & PropsLocale<'settings.museAccount'> & CreditHooks & { feedbackUrl: string }): ReactNode {
  const { credit, visible } = useAccountCredit(value => value)
  return <div className={css.root} data-settings-launcher-layout={wide ? 'inline' : undefined}>
    <Tooltip label={t('space')} disabled={wide} side="right" portal>
      <button type="button" className={css.trigger} data-muse-account-launcher="" data-collapsed={!wide} aria-label={t('space')}
        aria-description={creditDescription(credit, t)}
        onClick={() => { if (openSection) openSection('muse-account'); else openSettings() }}>
        <CreditAvatar credit={credit} visible={visible} />
        {wide ? <span className={css.label}>{t('space')}</span> : null}
      </button>
    </Tooltip>
  </div>
}
