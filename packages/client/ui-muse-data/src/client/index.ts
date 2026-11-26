/** The Muse data tab of the Bot drawer and the workspace tab of the right sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-muse-account/remote'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { installNative } from './native.ts'
import { en, zh, ja, es, fr, de, ru, pt } from './locales.ts'

/** Declares the data tab's drawer slot and resource protocols for the packages that read them. */
export type { Read, Text } from './resources.ts'

/** Required client services. */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

/**
 * Register the copy, then the workspace tab and the data tab.
 * @param ctx - Client extension registries.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('museData', { en, zh, ja, es, fr, de, ru, pt }), 'muse-data: copy')
  installNative(ctx)
}
