/** Present verified shot counts and a project link at the requesting message. */

import type { ReactNode } from 'react'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { LinkIconMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, ResourceProtocolMap } from '@deepseek-ai/dsh-client-ui-slots'
import type { JubianProjectProgress } from '../types.ts'
import css from './ProjectProgressCard.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface ResourceProtocolMap {
    /** Current shot counts for the project named by the human input. */
    'jubian-project-progress': JubianProjectProgress
  }
}

type ProjectProgressProps = Pick<PropsRuntime<'conversation.chat.node', 'jubian-project-progress'>, 'node'>
  & PropsLocale<'settings.jubian'> & {
    readonly projectPageUrl: string
    readonly useResource: <Protocol extends 'jubian-project-progress'>(address: string) => ResourceSnapshot<ResourceProtocolMap[Protocol]>
  }

/**
 * Show confirmed shot counts with inline loading and failure states.
 * @param props - Exact project, configured page, and localized copy.
 * @returns The inline project progress card.
 */
export function ProjectProgressCard({ node, projectPageUrl, useResource, t }: ProjectProgressProps): ReactNode {
  const projectId = node.data
  const progress = useResource(`dsh-resource://jubian-project-progress/${projectId}/${encodeURIComponent(node.id)}`)
  const record = progress.status === 'live' ? progress.value : undefined
  const noticeKey = progress.status === 'loading' ? 'projectProgressLoading'
    : progress.failure?.code === 'jubian-project-progress/authentication' ? 'projectProgressSignIn' : 'projectProgressUnavailable'
  const url = new URL(projectPageUrl)
  url.searchParams.set('id', String(projectId))
  return <section className={css.card} aria-label={t('projectProgressTitle')}>
    <div className={css.header}>
      <span className={css.title}><LinkIconMedium kind="url" size={16} />{t('projectProgressTitle')}</span>
      <a className={css.open} href={url.href} target="_blank" rel="noopener noreferrer">{t('projectProgressOpen')}</a>
    </div>
    <div className={css.details}>
      <div className={css.project}>{record?.name || t('projectProgressNumber', { id: projectId })}</div>
      {record !== undefined ? <dl className={css.metrics}>
        <div><dt>{t('projectProgressCompleted')}</dt><dd>{record.completed}</dd></div>
        <div><dt>{t('projectProgressGenerating')}</dt><dd>{record.generating}</dd></div>
        <div><dt>{t('projectProgressFailed')}</dt><dd>{record.failed}</dd></div>
      </dl> : <p className={css.status} role="status">{t(noticeKey)}</p>}
    </div>
  </section>
}
