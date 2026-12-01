/** Public production-panel options projected from Host deployment configuration. */
import { z } from 'zod'

/** No credentials or project data are included in this bootstrap value. */
export const EPISODE_UI_CONFIG_GLOBAL = '__DSH_JUBIAN_EPISODE_UI__'
/** Validated pending-status interval and optional Jubian project-detail page accepting an `id` query. */
export const EpisodeUiConfig = z.strictObject({
  episodePollIntervalMs: z.number().int().min(100).max(60000).default(1000),
  projectPageUrl: z.string().refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || (loopback && url.protocol === 'http:')) && url.username === '' && url.password === ''
      && !value.includes('\\')
  }).optional(),
})
/** Parsed public browser observation settings. */
export type EpisodeUiConfig = z.infer<typeof EpisodeUiConfig>
