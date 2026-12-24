/** Desktop tool authorization uses only the live Session controller's verified native turn. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'

/**
 * Check whether this tool execution still belongs to the native shell's active turn.
 * @param ctx - Host scope of the account tool.
 * @param exec - tool execution bound to the live Agent.
 * @returns false without a verified local root turn, including replay, scheduled and delegated work.
 */
export function isDesktopOwnerTurn(ctx: Context, exec: ToolExecution): boolean {
  const controller = ctx.get('sessionController')
  if (exec.agent === undefined || exec.signal.aborted || typeof controller?.isDesktopOwnerTurn !== 'function') return false
  return controller.isDesktopOwnerTurn(exec.agent)
}
