/** Revision-fenced cloud review; local installation and defaults are separate actions. */
import { useRef, useState, type ReactNode } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MarketActions, MarketIdentity, MarketInjected, MarketPublication, MarketTranslate } from './market-actions.ts'
import css from './MarketSection.module.css'
import { MarketResourceCard, type MarketResourceAction } from './MarketResource.tsx'

type ReviewAction = Parameters<MarketActions['review']>[2]

/** Render only review actions allowed by the current server identity and publication status.
 * @param props - Publications, current access, localized copy and actions supplied by the panel.
 * @returns Publication cards and the confirmation dialog for a selected review action.
 */
export function MarketPublications({
  accessRevision, isCurrentAccess, items, identity, actions, busy, onReplace, onDetails, onInstall, reportOutcome, t,
}: {
  readonly accessRevision: number
  readonly isCurrentAccess: (revision: number) => boolean
  readonly items: readonly MarketPublication[]
  readonly identity: MarketIdentity
  readonly actions: Pick<MarketActions, 'review' | 'getPublication'>
  readonly busy: boolean
  readonly onReplace: (item: MarketPublication) => void
  readonly onDetails: (item: MarketPublication) => void
  readonly onInstall: (item: MarketPublication) => void
  readonly reportOutcome: MarketInjected['reportOutcome']
  readonly t: MarketTranslate
}): ReactNode {
  const [selection, setSelection] = useState<{ item: MarketPublication; action: ReviewAction }>()
  const [note, setNote] = useState('')
  const [pending, setPending] = useState(false)
  const reviewPending = useRef(false)
  const review = async (): Promise<void> => {
    if (!selection || reviewPending.current || !isCurrentAccess(accessRevision)) return
    const { item, action } = selection
    reviewPending.current = true
    setPending(true)
    try {
      const returned = await actions.review(item.id, item.revision, action, note.trim())
      if (!isCurrentAccess(accessRevision)) return
      onReplace(returned); setSelection(undefined); reportOutcome('reviewDone', false)
    } catch (error) {
      if (!isCurrentAccess(accessRevision)) return
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'muse-market/access-changed') return
      // Read the original publication after an uncertain reply; never repeat the review automatically.
      try { const observed = await actions.getPublication(item.id); if (isCurrentAccess(accessRevision)) onReplace(observed) }
      catch (_readError) { /* The existing row remains visible if original-identity readback also fails. */ }
      if (isCurrentAccess(accessRevision)) { setSelection(undefined); reportOutcome('reviewUnconfirmed', true) }
    } finally { reviewPending.current = false; setPending(false) }
  }
  return <><div className={css.grid}>{items.map((item) => {
    const owned = identity.admin || identity.publishers.some(row => row.id === item.publisherId)
    const choices: ReviewAction[] = []
    if (owned && (item.status === 'draft' || item.status === 'rejected')) choices.push('submit')
    if (identity.admin && item.status === 'pending') choices.push('approve', 'reject')
    if (owned && item.status === 'published') choices.push('withdraw')
    const cardActions: MarketResourceAction[] = [
      { id: 'details', label: t('details'), variant: 'outline', onSelect: () => { onDetails(item) } },
      { id: 'download', label: t('install'), disabled: busy || pending, onSelect: () => { onInstall(item) } },
      ...choices.map(action => ({ id: action, label: t(`review.${action}`), disabled: busy || pending,
        onSelect: () => { setSelection({ item, action }); setNote('') } })),
    ]
    return <MarketResourceCard key={item.id} metadata={item.manifest} publisher={item.publisher}
      source={{ kind: 'publication', id: item.id }} status={item.status} note={item.reviewNote} actions={cardActions} t={t} />
  })}</div><Modal open={Boolean(selection)} title={selection ? t(`review.${selection.action}`) : t('publish')}
    closeLabel={t('close')} onClose={() => { if (!pending) setSelection(undefined) }}>
    {selection && <form className={css.form} onSubmit={(event) => { event.preventDefault(); void review() }}>
      <p>{selection.item.manifest.title} · {selection.item.manifest.version}</p><p>{t('reviewConfirm')}</p>
      {selection.action === 'approve' && <p>{t('reviewPackageFirst')}</p>}
      {selection.action === 'reject' && <label>{t('reviewNote')}<textarea required rows={3} maxLength={2000}
        disabled={pending} value={note} onChange={(event) => { setNote(event.target.value) }} /></label>}
      <Button variant="primary" type="submit" disabled={pending || selection.action === 'reject' && !note.trim()}>{t('confirm')}</Button>
    </form>}
  </Modal></>
}
