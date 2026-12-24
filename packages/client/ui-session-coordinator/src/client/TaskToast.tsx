/** Main Session navigation failures stay visible across conversation changes. */
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import { Toast } from '@deepseek-ai/dsh-client-ui-primitives'
import type { HostObservable, PropsHooks, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { CoordinationKey } from './locales.ts'

/** One transient operation result owned by the plugin's root viewing source. */
export interface TaskNotice {
  readonly seq: number
  readonly key: CoordinationKey
}

/** Renderer-bound feedback source and dismissal. */
export interface TaskToastInjected {
  readonly hooks: { readonly taskNotice: HostObservable<TaskNotice | null> }
  readonly dismiss: () => void
}

type Props = PropsRuntime<'shell.overlay'> & PropsHooks<TaskToastInjected['hooks']>
  & Pick<TaskToastInjected, 'dismiss'> & PropsLocale<'muse-coordination'>

/**
 * Show a Main Session navigation failure.
 * @param props - Root feedback hook, localized text and dismissal.
 * @returns floating toast, or no overlay.
 */
export function TaskToast({ useTaskNotice, dismiss, t }: Props) {
  const notice = useTaskNotice(current => current)
  return notice === null ? null : <Toast key={notice.seq} text={t(notice.key)} onDone={dismiss} />
}
