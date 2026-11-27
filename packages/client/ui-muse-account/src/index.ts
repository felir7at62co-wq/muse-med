/** Public website destinations for the Muse account client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { FeedbackConfig, FEEDBACK_CONFIG_GLOBAL } from './feedback-config.ts'

/** Validate the product website URLs before mounting the client. */
export const Config = FeedbackConfig

/**
 * Publish website destinations without account credentials.
 * @param ctx - Host page initialization events.
 * @param config - Validated product website URLs.
 */
export function apply(ctx: Context, config: FeedbackConfig): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: FEEDBACK_CONFIG_GLOBAL, value: config })
  })
}
