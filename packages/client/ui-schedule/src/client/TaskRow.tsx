/** One task of the Automation tasks list as a text row: its name and rule, with pause, resume, and delete in place. */
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import clsx from 'clsx'
import { Button, IconPauseOutlineRegular, IconPlayOutlineRegular, IconTrashOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ScheduleCatalogEntry } from '@deepseek-ai/dsh-schedule/client'
import type { CatalogDeleteOutcome } from './catalog-source.ts'
import type { HostEditFailure } from './TaskDetail.tsx'
import { formatScheduleFrequency, nextRunParts, taskName } from './schedule-format.ts'
import type { FrequencyZone } from './schedule-format.ts'
import { taskNextRunAt } from './task-record.ts'
import css from './TaskManagerPage.module.css'

/** How long the first press of Delete waits for the second before it takes the question back. */
export const DELETE_CONFIRM_MS = 6000

/** Props of one task row. */
export type TaskRowProps = PropsLocale<'schedule.manager'> & {
  /** Catalog row this line shows. */
  readonly record: ScheduleCatalogEntry
  /** Element id of the detail this row opens, shared with the detail's panels. */
  readonly detailId: string
  /** Whether this row's task is the one the detail shows. */
  readonly selected: boolean
  /** Shared clock the next-run distance reads, in epoch milliseconds. */
  readonly now: number
  /** Zone the frequency line names when it differs from the host's. */
  readonly zone: FrequencyZone
  /** Whether the catalog read has settled; the actions wait for it. */
  readonly ready: boolean
  /** Whether a deletion of this task is in flight. */
  readonly deleting: boolean
  /**
   * Open this task's detail.
   * @param trigger - the row's button, to which focus returns when the detail closes.
   */
  readonly onOpen: (trigger: HTMLButtonElement) => void
  /**
   * Pause an active task or resume a paused one.
   * @param record - the row's task, whose `updatedAt` the edit starts from.
   * @returns `saved`, or the localized reason the Host did not apply it.
   */
  readonly onToggle: (record: ScheduleCatalogEntry) => Promise<'saved' | { readonly failed: HostEditFailure }>
  /**
   * Delete the row's task after the second press; the wiring reports the outcome as the app-wide toast.
   * @param record - the row's task.
   * @returns the deletion's outcome once the catalog has refreshed.
   */
  readonly onDelete: (record: ScheduleCatalogEntry) => Promise<CatalogDeleteOutcome>
}

/**
 * Render one task as a text row: the name, then its state, rule, and next time on one line, and at its end
 * the pause or resume button and a delete button that asks again before it deletes.
 * @param props - the task, shared clock, catalog state, copy, and the three row actions.
 * @returns the row and, beneath it, the question or failure it is stating.
 */
export function TaskRow(props: TaskRowProps): ReactNode {
  const { record, detailId, selected, now, zone, ready, deleting, onOpen, onToggle, onDelete, t } = props
  const [confirming, setConfirming] = useState(false)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<HostEditFailure | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!confirming) return undefined
    const timer = setTimeout(() => { setConfirming(false) }, DELETE_CONFIRM_MS)
    return () => { clearTimeout(timer) }
  }, [confirming])
  const active = record.status === 'active'
  const nextRunAt = taskNextRunAt(record)
  const nextRun = nextRunParts(nextRunAt, t('time.locale'), now, t)
  // A task that is running or was just delivered cannot be edited or deleted until it settles.
  const held = !ready || pending || deleting || record.executionActive === true
  const toggle = (): void => {
    // The button stays focusable while a request runs, so a second press is ignored here.
    if (held) return
    setPending(true)
    setFailure(null)
    void onToggle(record).then((outcome) => {
      if (!mounted.current) return
      setPending(false)
      setFailure(outcome === 'saved' ? null : outcome.failed)
    })
  }
  const remove = (): void => {
    if (held) return
    if (!confirming) { setConfirming(true); return }
    setConfirming(false)
    void onDelete(record)
  }
  return <>
    <div className={clsx(css.row, selected && css.selectedRow, !active && css.endedRow)}
      data-confirm={confirming || undefined} aria-busy={pending || deleting || undefined}>
      <Button
        className={css.rowMain}
        aria-label={taskName(record)}
        aria-describedby={`${detailId}-metadata-${record.id}`}
        aria-expanded={selected}
        aria-controls={selected ? detailId : undefined}
        onClick={(event) => { onOpen(event.currentTarget) }}
      >
        <span className={css.rowContent}>
          <span className={css.rowTitle}>{taskName(record)}</span>
          <span className={css.rowSummary} id={`${detailId}-metadata-${record.id}`}>
            {!active && <span className={css.metadata}>{t(`status.${record.status}`)}</span>}
            <span className={css.metadata}>{formatScheduleFrequency(record, t, zone)}</span>
            {active && <span className={css.metadata}>
              {t('list.nextPrefix')}<time dateTime={nextRunAt}>{nextRun.absolute}</time>
              {' '}<span className={css.nextRunRelative}>{nextRun.relative}</span>
            </span>}
          </span>
        </span>
      </Button>
      <span className={css.rowActions}>
        {record.status !== 'ended' && <Button size="sm" className={css.rowAction} aria-disabled={held || undefined}
          aria-label={t(active ? 'row.pause' : 'row.resume', { title: taskName(record) })}
          title={t(active ? 'row.pause' : 'row.resume', { title: taskName(record) })}
          onClick={toggle}>
          {active ? <IconPauseOutlineRegular /> : <IconPlayOutlineRegular />}
        </Button>}
        <Button size="sm" className={clsx(css.rowAction, confirming && css.rowActionDanger)} aria-disabled={held || undefined}
          aria-label={confirming ? t('row.deleteAgain') : t('row.deleteTask', { title: taskName(record) })}
          title={confirming ? undefined : t('row.deleteTask', { title: taskName(record) })}
          onClick={remove}>
          {confirming ? t('row.delete') : <IconTrashOutlineRegular />}
        </Button>
      </span>
    </div>
    {confirming && <p className={css.rowQuestion} role="status">{t('row.confirmDelete', { title: taskName(record) })}</p>}
    {failure !== null && <p className={css.rowFailure} role="alert">{t(failure)}</p>}
  </>
}
