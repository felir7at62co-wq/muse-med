/** Desktop is the authority for granting an official download a local, writable Session root. */
import { isAbsolute } from 'node:path'
import { type Context, symbols } from '@deepseek-ai/cordis'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-tool-jubian'

// Cordis wraps service reads for each caller. Compare the underlying filesystem instead.
function backend(service?: Context['fs']) {
  if (!service) return
  return (service as Context['fs'] & { [symbols.original]?: Context['fs'] })[symbols.original] ?? service
}

/**
 * Resolve the local file backend and the live Session policy on every recovery. Decline remote,
 * read-only, remapped or linked workspaces. The download service checks the child entries too.
 * @param ctx - Current desktop application scope.
 * @returns Nothing. The grant disappears with the Desktop scope.
 */
export function registerOfficialWorkspace(ctx: Context): void {
  ctx.effect(() => ctx.provide('jubianOfficialWorkspace', async (session: Session, signal: AbortSignal) => {
    const fs = ctx.get('fs')
    const root = session.header.cwd
    // A Session without a working directory must never inherit the Host process directory.
    const authorized = () => {
      if (ctx.get('sessions')?.get(session.id) !== session || backend(ctx.get('fs')) !== backend(fs)) return false
      const policy = ctx.get('sandboxPolicy')?.resolve({ session })
      return policy && policy.workspaceRoot === root
        && (policy.mode === 'workspace-write' || policy.mode === 'danger-full-access')
    }
    if (!fs || !root || !isAbsolute(root) || !authorized() || /^[/\\]{2}/u.test(root) || fs.processPathFromHostPath(root) !== root) return
    const directory = await fs.resolve(root, { signal })
    if (fs.processPath(directory) !== root || (await fs.stat(directory, signal))?.type !== 'directory') return
    signal.throwIfAborted()
    return authorized() ? root : undefined
  }))
}
