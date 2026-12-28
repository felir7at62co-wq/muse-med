/** Desktop project editing and the optional local studio share the profile's editable drama settings. */
import type { Context } from '@deepseek-ai/cordis'
import { apply as applyDramaSettings, type Config as DramaConfig } from '@deepseek-ai/dsh-drama-settings'
import type {} from '@deepseek-ai/dsh-tool-jubian'

export { Config, name } from '@deepseek-ai/dsh-drama-settings'

/** The settings row can mount before Jubian. Only an active official verifier may authorize a later edit. */
function officialJubian(ctx: Context): boolean {
  const entry = [...ctx.get('loader')?.entries() ?? []].find(row => row.options.id === 'tool-jubian')
  if (!entry || entry.disabled || process.env.MUSE_JUBIAN_HISTORY_READ_ONLY === '1') return false
  const settings: unknown = entry.options.config
  return process.env.MUSE_DESKTOP_HOST === '1'
    || (typeof settings === 'object' && settings !== null && 'officialMcp' in settings && settings.officialMcp === true)
}

/**
 * Mount the desktop project's tools on the same settings row that owns user edits.
 * @param ctx - Desktop host context.
 * @param config - Resolved settings and optional local studio origin.
 */
export function apply(ctx: Context, config: DramaConfig): void {
  applyDramaSettings(ctx, Object.assign({}, config, {
    localProjectOnly: true,
    standaloneStudioAddress: process.env.MUSE_LOCALMINIDRAMA_URL ?? config.standaloneStudioAddress ?? '',
  }), officialJubian(ctx) ? () => ctx.get('jubianOfficialBinding') : undefined)
}
