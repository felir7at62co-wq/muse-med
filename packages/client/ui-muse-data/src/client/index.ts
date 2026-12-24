/** Workspace tab and private connector history for Muse. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import { installNative } from './native.ts'
import { en, zh, ja, es, fr, de, ru, pt } from './locales.ts'

/** Required client services. */
export const inject = ['slots', 'locale', 'sidebarRightTabs']

/**
 * Register the labels, workspace tab and connector history row.
 * @param ctx - Client extension registries.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('museData', { en, zh, ja, es, fr, de, ru, pt }), 'muse-data: copy')
  installNative(ctx)
}
