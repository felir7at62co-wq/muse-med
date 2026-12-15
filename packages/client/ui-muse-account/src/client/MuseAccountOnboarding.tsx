/** Muse first-run account step using the same Feishu sign-in flow as Settings. */

import { useCallback, useEffect, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { MuseAccountSection, type MuseAccountInjected } from './MuseAccountSection.tsx'
import css from './MuseAccountOnboarding.module.css'

/**
 * Offer Feishu sign-in before the model readiness step.
 * @param props - account operations and onboarding completion.
 * @returns the first-run dialog.
 */
export function MuseAccountOnboarding(props: PropsRuntime<'settings.onboarding'> & PropsLocale<'settings.museAccount'> & InjectFace<MuseAccountInjected>): ReactNode {
  const { complete, t } = props
  const keepOpen = (): void => {}
  const mounted = useCallback((element: HTMLDivElement | null) => {
    if (element !== null) props.onVisible()
  }, [props.onVisible])
  useEffect(() => {
    const root = document.getElementById('root')
    if (root === null) return
    const previous = root.inert
    root.inert = true
    return () => { root.inert = previous }
  }, [])
  return <Modal open title={t('onboardingTitle')} onClose={keepOpen} headless className={css.dialog as string}>
    <div ref={mounted} className={css.content}>
      <h2 className={css.title}>{t('onboardingTitle')}</h2>
      <p className={css.description}>{t(props.developmentLogin ? 'developmentOnboarding' : 'onboardingDescription')}</p>
      <MuseAccountSection {...props} close={keepOpen} onSignedIn={complete} />
      <div className={css.actions}>
        <Button onClick={complete}>{t('onboardingLater')}</Button>
      </div>
    </div>
  </Modal>
}
