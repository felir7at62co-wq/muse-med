/** Authorized task editing and live Console summaries in the conversation. */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react'
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {
  MuseConsoleBoard, MuseConsoleCardRequest, MuseConsoleCardValue, MuseConsoleTaskRow, MuseConsoleTaskUpdate, MuseConsoleViewer,
} from '@deepseek-ai/dsh-muse-account/types'
import type { MuseAccountOutcome } from './MuseAccountSection.tsx'
import type { MuseAccountLocaleKey } from './locales.ts'
import css from './MuseConsoleCard.module.css'

/** Current-account operations used by the Console card. */
export interface MuseConsoleCardInjected {
  readonly accountRevision: HostObservable<number>
  readonly read: (request: MuseConsoleCardRequest) => Promise<MuseAccountOutcome<MuseConsoleCardValue>>
  readonly save: (update: MuseConsoleTaskUpdate) => Promise<MuseAccountOutcome<{ readonly version: number }>>
}

const boards = {
  tasks: 'consoleTasks', candidates: 'consoleCandidates', scripts: 'consoleScripts', projects: 'consoleProjects',
  usage: 'consoleUsage', quota: 'consoleQuota', records: 'consoleRecords', feedback: 'consoleFeedback',
} satisfies Record<MuseConsoleBoard, MuseAccountLocaleKey>

const failureNotices = {
  signIn: 'consoleSignIn',
  forbidden: 'consoleForbidden',
  conflict: 'consoleConflict',
  unconfirmed: 'consoleUnconfirmed',
  unavailable: 'consoleUnavailable',
} satisfies Record<string, MuseAccountLocaleKey>

type ConsoleCardLocale = PropsLocale<'settings.museAccount'>
type CardProps = ConsoleCardLocale & Pick<MuseConsoleCardInjected, 'read' | 'save'> & { readonly request: MuseConsoleCardRequest }
type CardState = {
  readonly value: MuseConsoleCardValue | undefined
  readonly busy: boolean
  readonly notice: MuseAccountLocaleKey | undefined
}
type TaskDraft = { readonly id: number; readonly note: string; readonly due: string }

function accessChanged(code: string): boolean {
  return code === 'muse-console/sign-in-required' || code === 'muse-console/account-changed'
}

function failureCopy(code: string): MuseAccountLocaleKey {
  if (accessChanged(code)) return failureNotices.signIn
  if (code === 'muse-console/forbidden') return failureNotices.forbidden
  if (code === 'muse-console/conflict') return failureNotices.conflict
  if (code === 'muse-console/unconfirmed') return failureNotices.unconfirmed
  return failureNotices.unavailable
}

type TaskListProps = ConsoleCardLocale & {
  readonly rows: readonly MuseConsoleTaskRow[]
  readonly busy: boolean
  readonly draft: TaskDraft | undefined
  readonly setDraft: (draft: TaskDraft | undefined) => void
  readonly onSave: (row: MuseConsoleTaskRow, draft: TaskDraft) => void
}

function TaskList({ rows, busy, draft, setDraft, onSave, t }: TaskListProps): ReactNode {
  return <ul className={css.list}>{rows.map((row) => {
    const current = row.canEdit && draft?.id === row.id ? draft : undefined
    return <li className={css.row} key={row.id} data-muse-console-task={row.id}>
      <div className={css.rowHeading}>
        <span className={css.title}>{row.title}</span>
        {row.canEdit && current === undefined ? <Button size="sm" disabled={busy}
          onClick={() => { setDraft({ id: row.id, note: row.note, due: row.due ?? '' }) }}>
          {t('consoleEdit')}
        </Button> : null}
      </div>
      <div className={css.metadata}>
        <span>{row.stage}</span>
        {row.due === null ? null : <span>{t('consoleDate', { date: row.due })}</span>}
      </div>
      {current === undefined ? (row.note === '' ? null : <p className={css.detail}>{row.note}</p>) :
        <form className={css.form} onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault()
          onSave(row, current)
        }}>
          <label className={css.field}>
            <span>{t('consoleNote')}</span>
            <textarea className={css.textarea} disabled={busy} value={current.note} rows={2} maxLength={500}
              onChange={(event) => { setDraft({ ...current, note: event.target.value }) }} />
          </label>
          <label className={css.field}>
            <span>{t('consoleDue')}</span>
            <Input type="date" disabled={busy} value={current.due}
              onChange={(event) => { setDraft({ ...current, due: event.target.value }) }} />
          </label>
          <div className={css.actions}>
            <Button size="sm" variant="primary" type="submit"
              disabled={busy || (current.note === row.note && current.due === (row.due ?? ''))}>{t('consoleSave')}</Button>
            <Button size="sm" disabled={busy} onClick={() => { setDraft(undefined) }}>{t('consoleCancel')}</Button>
          </div>
        </form>}
    </li>
  })}</ul>
}

function ConsoleCardBody({ request, read, save, t }: CardProps): ReactNode {
  const { board, taskId, query } = request
  const generation = useRef(0)
  const [draft, setDraft] = useState<TaskDraft>()
  const [state, setState] = useState<CardState>({ value: undefined, busy: true, notice: undefined })
  const refresh = useCallback(async (notice?: MuseAccountLocaleKey): Promise<void> => {
    const id = ++generation.current
    setState(current => ({ ...current, busy: true, notice }))
    try {
      const result = await read({ board, ...(taskId === undefined ? {} : { taskId }), ...(query === undefined ? {} : { query }) })
      if (id !== generation.current) return
      if (result.ok) setState({ value: result.value, busy: false, notice })
      else setState(current => ({
        value: accessChanged(result.code) || result.code === 'muse-console/forbidden' ? undefined : current.value,
        busy: false, notice: failureCopy(result.code),
      }))
    } catch (_error) {
      if (id === generation.current) setState(current => ({ ...current, busy: false, notice: failureNotices.unavailable }))
    }
  }, [board, taskId, query, read])
  useEffect(() => {
    void refresh()
    return () => { generation.current++ }
  }, [refresh])

  const onSave = async (viewer: MuseConsoleViewer, row: MuseConsoleTaskRow, current: TaskDraft): Promise<void> => {
    if (state.busy) return
    const fields = {
      ...(current.note === row.note ? {} : { note: current.note }),
      ...(current.due === (row.due ?? '') ? {} : { due: current.due === '' ? null : current.due }),
    }
    if (fields.note === undefined && fields.due === undefined) return
    const id = ++generation.current
    setState(previous => ({ ...previous, busy: true, notice: undefined }))
    try {
      const result = await save({ viewer, id: row.id, version: row.version, fields })
      if (id !== generation.current) return
      if (!result.ok && result.code === 'muse-console/invalid') {
        setState(previous => ({ ...previous, busy: false, notice: 'consoleInvalid' }))
        return
      }
      setDraft(undefined)
      if (!result.ok && accessChanged(result.code)) {
        setState({ value: undefined, busy: false, notice: failureNotices.signIn })
      } else {
        if (!result.ok && result.code === 'muse-console/forbidden') {
          setState({ value: undefined, busy: true, notice: failureNotices.forbidden })
        }
        await refresh(result.ok ? 'consoleSaved' : failureCopy(result.code))
      }
    } catch (_error) {
      if (id !== generation.current) return
      setDraft(undefined)
      await refresh(failureNotices.unconfirmed)
    }
  }

  const heading = t(boards[board])
  const { value, busy, notice } = state
  const shown = value?.board === 'tasks' ? value.rows.length : value?.items.length ?? 0
  return <section aria-label={heading} aria-busy={busy} className={css.card} data-muse-console-card={board}>
    <header className={css.header}>
      <h2 className={css.title}>{heading}</h2>
      <div className={css.actions}>
        {value === undefined ? null : <a className={css.open} href={value.pageUrl} target="_blank" rel="noopener noreferrer">
          {t(board === 'tasks' ? 'consoleOpenTasks' : 'consoleOpen')}
        </a>}
        <Button size="sm" disabled={busy} onClick={() => { setDraft(undefined); void refresh() }}>{t('consoleRefresh')}</Button>
      </div>
    </header>
    {value?.board === 'tasks' ? <TaskList rows={value.rows} {...{ busy, draft, setDraft, t }}
      onSave={(row, edit) => { void onSave(value.viewer, row, edit) }} /> : null}
    {value !== undefined && value.board !== 'tasks' && shown > 0 ? <ul className={css.list}>
      {value.items.map((item, index) => <li className={css.row} key={index}>
        <span className={css.title}>{item.label}</span>
        {item.detail === undefined ? null : <p className={css.detail}>{item.detail}</p>}
      </li>)}
    </ul> : null}
    {notice !== undefined ? <p className={css.detail} role="status">{t(notice)}</p> : null}
    {value === undefined && busy ? <p className={css.detail} role="status">{t('consoleLoading')}</p> : null}
    {value !== undefined && shown === 0 ? <p className={css.detail}>{t('consoleEmpty')}</p> : null}
    {value !== undefined && value.total > shown ? <p className={css.detail}>{t('consoleShown', { shown, total: value.total })}</p> : null}
  </section>
}

/** Props populated by the keyed conversation registration. */
export type MuseConsoleCardProps = Pick<PropsRuntime<'conversation.chat.node', 'muse-console-card'>, 'node'>
  & ConsoleCardLocale & InjectFace<MuseConsoleCardInjected>

/**
 * Render the card for the current account, discarding any view left by another login.
 * @param props - The typed chat node, localized labels and authorized Host operations.
 * @returns A Console card anchored to the original tool result.
 */
export function MuseConsoleCard({ node, accountRevision, ...props }: MuseConsoleCardProps): ReactNode {
  const subscribe = useCallback((listener: () => void) => accountRevision.subscribe(listener), [accountRevision])
  const snapshot = useCallback(() => accountRevision.getSnapshot(), [accountRevision])
  const revision = useSyncExternalStore(subscribe, snapshot)
  const { board, taskId, query } = node.data
  return <ConsoleCardBody {...props} request={node.data} key={JSON.stringify([revision, board, taskId, query])} />
}
