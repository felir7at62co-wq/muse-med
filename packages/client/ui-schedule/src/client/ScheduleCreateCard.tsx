import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import type { ScheduleId, ScheduleRecord } from '@deepseek-ai/dsh-schedule/client'
import { formatScheduleFrequency, nextRunParts, taskName } from './schedule-format.ts'
import { useRelativeClock } from './relative-clock.ts'
import { taskNextRunAt } from './task-record.ts'
import { scheduleCreateCardModel } from './schedule-create-card.ts'
import css from './ScheduleCreateCard.module.css'

/** Task navigation the card receives from its Turn-tail registration. */
export interface ScheduleCreateCardInjected {
  /**
   * Show one created task's detail in the right Sidebar.
   * @param id - Task created by this call.
   */
  readonly openTaskDetail: (id: ScheduleId) => void
}

/** Props of the `schedule_create` transcript card. */
export type ScheduleCreateCardProps = ToolCallViewProps
  & PropsLocale<'schedule.manager'>
  & InjectFace<ScheduleCreateCardInjected>
  & { readonly currentTask?: ScheduleRecord | null }

/**
 * Fields one card reads.
 *
 * The keyed Tool seat also carries the owner's file opener, image loader, and
 * workspace facts; this card reads none of them, so the Turn tail that renders
 * it supplies these fields alone and a template that starts reading another
 * owner field fails to compile here.
 */
export type ScheduleCreateCardInput = Pick<ScheduleCreateCardProps,
  'callId' | 'toolName' | 'block' | 'openTaskDetail' | 't' | 'currentTask'>

/**
 * Render one `schedule_create` call as one line of text: the created task's title, its localized
 * frequency, and when it runs next.
 *
 * A settled result opens that task's right-Sidebar detail from the title. A running call, a failed
 * creation, or a replayed result with no complete task renders its title and raw result text with no
 * open action, so the line never presents an identity it does not have. A task the catalog no longer
 * holds says it was deleted in place of its rule, and a paused or ended task has no next time.
 * @param props - the settled card payload, injected task navigation, and copy.
 * @returns the created task's transcript line.
 */
export function ScheduleCreateCard({ block, toolName, openTaskDetail, t, currentTask }: ScheduleCreateCardInput) {
  const model = scheduleCreateCardModel(block, toolName)
  const task = currentTask ?? model.task
  const deleted = currentTask === null
  const title = currentTask === undefined || currentTask === null ? model.title : taskName(currentTask)
  const openable = task !== undefined && !deleted
  // The next time states how long remains, so it follows the shared ticking clock.
  const now = useRelativeClock()
  const next = task !== undefined && !deleted && (!('status' in task) || task.status === 'active')
    ? nextRunParts(taskNextRunAt(task), t('time.locale'), now, t) : undefined
  return (
    <div className={css.line} data-tool="schedule_create">
      <div className={css.text}>
        {openable
          ? (
            <button
              type="button"
              className={css.titleButton}
              aria-label={t('card.openLabel', { title })}
              onClick={() => { openTaskDetail(task.id) }}
            >{title}</button>
          )
          : <span className={css.title}>{title}</span>}
        {task !== undefined
          ? <span className={css.meta}>{deleted ? t('card.deleted') : formatScheduleFrequency(task, t)}</span>
          : null}
        {next !== undefined
          ? <span className={css.meta}>{t('card.next', { time: `${next.absolute} ${next.relative}` })}</span>
          : null}
      </div>
      {task === undefined && model.output !== null ? <pre className={css.fallback}>{model.output}</pre> : null}
    </div>
  )
}
