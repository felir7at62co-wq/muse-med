/** Compact navigation to a Muse product page from the conversation. */

import { useState, type ReactNode } from 'react'
import type { ResourceSnapshot } from '@deepseek-ai/dsh-client-resources/client'
import { Button, LinkIconMedium } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MuseDataBoardChoice, MuseDataBoardPreview } from '@deepseek-ai/dsh-muse-account/types'
import type { FeedbackConfig } from '../feedback-config.ts'
import { consoleFeaturePages } from './console-feature-pages.ts'
import { dataBoardChoice, dataBoardRankingAddress } from './data-board-resource.ts'
import type { LocalFeature } from './feature-local-navigation.ts'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './FeaturePageCard.module.css'

type FeaturePageCardProps = PropsRuntime<'conversation.chat.node', 'muse-feature-page'>
  & PropsLocale<'settings.museAccount'> & InjectFace<{
    readonly pages: FeedbackConfig
    readonly hooks: {
      readonly localFeatures: HostObservable<readonly LocalFeature[]>
      readonly accountRevision: HostObservable<number>
    }
  }>

type RankingProps = PropsLocale<'settings.museAccount'> & { readonly preview: ResourceSnapshot<MuseDataBoardPreview> }

function RankingEntries({ preview, t }: RankingProps): ReactNode {
  if (preview.status === 'loading') {
    return <div className={css.loading} role="status" aria-label={t('dataBoardLoading')}>
      <span /><span /><span />
    </div>
  }
  if (preview.status !== 'live' || preview.value === undefined) {
    const noticeKey = preview.failure?.code === 'muse-data-board/sign-in-required' ? 'dataBoardSignIn' : 'dataBoardUnavailable'
    return <p className={css.notice} role="status">{t(noticeKey)}</p>
  }
  const { rows } = preview.value
  if (rows.length === 0) return <p className={css.notice} role="status">{t('dataBoardEmpty')}</p>
  return <ol className={css.ranks} role="list">
    {rows.map(row => <li className={css.rank} key={row.id}>
      <span className={css.position}>{row.position ?? '—'}</span>
      <span>{row.title ?? t('dataBoardUntitled')}</span>
    </li>)}
  </ol>
}

const boardLabels = {
  comprehensive: 'dataBoardOverall',
  comic: 'dataBoardAnimation',
} satisfies Record<MuseDataBoardChoice, MuseAccountLocaleKey>

function PageCard({ title, action, children }: {
  readonly title: string
  readonly action: ReactNode
  readonly children?: ReactNode
}): ReactNode {
  return <section aria-label={title} className={css.card}>
    <div className={css.header}>
      <div className={css.title}>
        <LinkIconMedium kind="url" size={16} />
        <span>{title}</span>
      </div>
      {action}
    </div>
    {children}
  </section>
}

function fullRankingHref(base: string, { boardName, date }: MuseDataBoardPreview): string {
  const url = new URL(base)
  url.searchParams.set('platform', 'hongguo')
  url.searchParams.set('board', boardName)
  url.searchParams.set('period', 'day')
  if (date === null) url.searchParams.delete('date')
  else url.searchParams.set('date', date)
  return url.href
}

type PreviewProps = Pick<FeaturePageCardProps, 'useResource' | 't'> & {
  readonly requestId: string
  readonly initialBoard: MuseDataBoardChoice
  readonly url: string
  readonly title: string
  readonly action: string
}

function DataBoardCard({ requestId, initialBoard, url, title, action, useResource, t }: PreviewProps): ReactNode {
  const [board, setBoard] = useState(initialBoard)
  const preview = useResource<'muse-data-board'>(dataBoardRankingAddress(requestId, board))
  const ranking = preview.status === 'live' ? preview.value : undefined
  const date = ranking?.date ?? null
  const href = ranking === undefined ? undefined : fullRankingHref(url, ranking)

  return <PageCard title={title} action={<a className={css.link} href={href} aria-disabled={href === undefined ? true : undefined}
    target="_blank" rel="noopener noreferrer">{action}</a>}>
    <div className={css.preview}>
      <div className={css.board}>
        <span>{t('dataBoardSource')}</span>
        <select className={css.select} aria-label={t('dataBoardSelect')} value={board} onChange={(event) => {
          const choice = dataBoardChoice(event.currentTarget.value)
          if (choice !== undefined) setBoard(choice)
        }}>
          {Object.entries(boardLabels).map(([choice, label]) => <option key={choice} value={choice}>{t(label)}</option>)}
        </select>
        {date !== null && <time dateTime={date}>{date}</time>}
      </div>
      <RankingEntries preview={preview} t={t} />
    </div>
  </PageCard>
}

function FeatureLink({ title, action, href, open }: {
  readonly title: string
  readonly action: string
  readonly href?: string
  readonly open?: () => void
}): ReactNode {
  return <PageCard title={title} action={href === undefined
    ? <Button variant="outline" onClick={open}>{action}</Button>
    : <a className={css.link} href={href} target="_blank" rel="noopener noreferrer">{action}</a>} />
}

/**
 * Open requested destinations while preserving the conversation.
 * @param props - The committed requests, product configuration and local navigation.
 * @returns An inline card for each requested destination available to the user.
 */
export function FeaturePageCard({ node, pages, useLocalFeatures, useAccountRevision, t, useResource }: FeaturePageCardProps): ReactNode {
  const needsAdmin = node.data.some(id => id in consoleFeaturePages && 'audience' in consoleFeaturePages[id as keyof typeof consoleFeaturePages])
  const revision = useAccountRevision(value => value)
  const access = useResource<'muse-feature-admin'>(needsAdmin
    ? `dsh-resource://muse-feature-admin/current/${String(revision)}` : 'muse-feature://inactive')
  const local = useLocalFeatures(features => features)
  const action = t('featureOpen')
  return <div className={css.cards}>{node.data.map((id) => {
    if (id === 'data-board' || id === 'data-board:comic') {
      const url = pages.dataBoardUrl
      return url === undefined ? null : <DataBoardCard key={id} requestId={node.id} url={url} initialBoard={id === 'data-board:comic' ? 'comic' : 'comprehensive'}
        title={t('dataBoardTitle')} action={t('dataBoardOpen')} useResource={useResource} t={t} />
    }
    if (!(id in consoleFeaturePages)) {
      const feature = local.find(candidate => candidate.id === id)
      return feature === undefined ? null : <FeatureLink key={id} title={feature.label} action={action} open={feature.open} />
    }
    const page = consoleFeaturePages[id as keyof typeof consoleFeaturePages]
    if ('audience' in page && (access.status !== 'live' || access.value !== true)) return null
    const href = pages.consoleUrl === undefined
      ? id === 'feedback' ? pages.feedbackUrl : undefined
      : new URL(page.path, pages.consoleUrl).href
    return href === undefined ? null : <FeatureLink key={id} title={t(page.titleKey)} action={action} href={href} />
  })}</div>
}
