/** Activity reports of the running video inspection, so a slot that stops making progress can be told from a slow one. */
import { AsyncLocalStorage } from 'node:async_hooks'

const reporters = new AsyncLocalStorage<() => void>()

/**
 * Run one inspection so that every media command it starts reports its activity.
 * @param report - Called whenever the inspection starts, feeds or finishes a command.
 * @param work - The inspection; commands started anywhere inside it report to `report`.
 * @returns The inspection's result.
 */
export function withActivityReports<T>(report: () => void, work: () => Promise<T>): Promise<T> {
  return reporters.run(report, work)
}

/** Report activity to the inspection that owns the calling code; outside any inspection this does nothing. */
export function reportActivity(): void {
  reporters.getStore()?.()
}

/**
 * Capture the calling inspection's reporter for event callbacks, which do not run in the inspection's async context.
 * @returns The reporter of the inspection that owns the calling code, or a function that does nothing.
 */
export function activityReporter(): () => void {
  return reporters.getStore() ?? (() => undefined)
}
