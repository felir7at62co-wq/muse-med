/** Public Muse account-page configuration for the account Settings client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { MuseAccountPageConfig, PAGE_CONFIG_GLOBAL } from './page-config.ts'

/** Validate the product feedback page and the retry and video batch read intervals before mounting the client. */
export const Config = MuseAccountPageConfig

/**
 * Publish the page configuration without account credentials.
 * @param ctx - Host page initialization events.
 * @param config - Validated feedback URL, retry interval and video batch read interval.
 */
export function apply(ctx: Context, config: MuseAccountPageConfig): void {
  ctx.on('webserver/index-inject', (table) => {
    table.push({ kind: 'global', name: PAGE_CONFIG_GLOBAL, value: config })
  })
}
