import type { Context } from '@deepseek-ai/cordis'
import type { UnbudgetedProjectPolicy } from '@deepseek-ai/dsh-jubian'
import type {} from '@deepseek-ai/dsh-settings'

/**
 * The settings namespace the short-drama settings row owns.
 *
 * A plugin's settings namespace is the composition entry id it is mounted under,
 * and both shipped compositions mount that row as `drama-settings`; the id is
 * spelled here rather than imported so this row keeps working — and keeps its
 * dependency list — whether or not the drama settings package is composed.
 */
export const DRAMA_SETTINGS_NAMESPACE = 'drama-settings'

/**
 * Read the short-drama section the settings row publishes.
 *
 * The section is another row's own `Config`, so it is read through the settings
 * service's describe pass rather than that row's internals: one declaration
 * stays the schema, and a deployment composing no such row reports none.
 * @param ctx - Host context that may carry the settings service.
 * @returns The resolved section, or undefined while no row serves that namespace.
 */
export function dramaSection(ctx: Context): Record<string, unknown> | undefined {
  const settings = ctx.get('settings')
  if (settings === undefined) return undefined
  const served = settings.describe().find(row => row.ns === DRAMA_SETTINGS_NAMESPACE)?.value
  return typeof served === 'object' && served !== null && !Array.isArray(served)
    ? served as Record<string, unknown>
    : undefined
}

/**
 * Choose the ledger policy for projects without a saved budget, at each paid claim and budget read.
 *
 * A composition serving the drama settings section is the product: such a project is sent
 * uncapped with its quote or estimate recorded, and a budget the user saves becomes that
 * project's ceiling. A composition with no settings provider keeps legacy manual
 * authorization, which is a supported shape for a Jubian-only deployment. A composition that
 * HAS a settings service but serves no readable {@link DRAMA_SETTINGS_NAMESPACE} section is a
 * misconfiguration, not a choice: the reader warns with the fix and keeps manual
 * authorization, which refuses a project with no saved budget.
 * @param ctx - Host context that may carry the settings service.
 * @returns `uncapped` while the drama section is served, otherwise `refuse`.
 */
export function unbudgetedProjectPolicy(ctx: Context): UnbudgetedProjectPolicy {
  if (dramaSection(ctx) !== undefined) return 'uncapped'
  if (ctx.get('settings') !== undefined) warnUnreadableSection(ctx)
  return 'refuse'
}

/**
 * Report a composed settings service that serves no readable drama section.
 *
 * The message names the two ways out — mount the row under the id every reader
 * addresses, or save the project's budget in the ledger's authorization file —
 * because otherwise every paid call of a project without a saved budget is refused
 * with no visible cause.
 * @param ctx - Host context carrying the settings service.
 */
function warnUnreadableSection(ctx: Context): void {
  ctx.logger.warn(
    'Jubian budget: the settings service serves no readable "%s" section, so projects without a saved budget are not sent uncapped. '
    + 'Compose @deepseek-ai/dsh-drama-settings with an explicit `id: %s` (a bare package row is mounted under a generated id), '
    + 'or save this project\'s budget in the ledger\'s authorization.json; without either, its paid calls are refused.',
    DRAMA_SETTINGS_NAMESPACE, DRAMA_SETTINGS_NAMESPACE,
  )
}
