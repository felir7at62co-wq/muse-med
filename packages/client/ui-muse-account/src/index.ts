/** Public Muse account-page configuration for the account Settings client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { MuseAccountPageConfig, PAGE_CONFIG_GLOBAL } from './page-config.ts'

/** Validate the feedback page, the retry and video batch read intervals and the details and usage waits before mounting. */
export const Config = MuseAccountPageConfig

/**
 * Publish the page configuration without account credentials.
 * @param ctx - Host page initialization events.
 * @param config - Validated feedback URL, retry interval, video batch read interval and account-details and usage waits.
 */
export function apply(ctx: Context, config: MuseAccountPageConfig): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: PAGE_CONFIG_GLOBAL, value: config })
  })
}
