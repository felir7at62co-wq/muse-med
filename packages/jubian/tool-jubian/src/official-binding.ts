/** The Desktop project editor may verify one official ID without receiving the key or the provider's project data. */
import { createHmac, randomBytes } from 'node:crypto'
import { type Context, FiberState } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import { withOfficialOwner } from './official-owner.ts'
import { prepareOfficialRead, summarizeOfficialRead } from './official-read.ts'
import { callOfficialMcp } from './official-transport.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** A local Host operation. Supply the reviewed fingerprint only when applying a preview. */
    jubianOfficialBinding: (
      scriptId: number, localFingerprint: string, signal: AbortSignal, reviewed?: string,
    ) => Promise<{ fingerprint: string; assertCurrent: () => void }>
  }
}

/**
 * Check the official account's access to this project on both preview and save. Each fingerprint belongs
 * to one plugin lifetime, login, key and local revision. No credentials or provider details enter the project.
 * @param ctx - Official Jubian scope with access to local credentials and the verified Muse login.
 * @returns Nothing. Unloading the plugin withdraws the verifier and invalidates outstanding previews.
 */
export function registerOfficialBinding(ctx: Context): void {
  let generation = randomBytes(32)
  const invalidate = () => { generation = randomBytes(32) }
  ctx.on('muse-account/session-changed', invalidate)
  ctx.on('credentials/record-updated', (address) => {
    if (address.startsWith('tool-jubian/official-')) invalidate()
  })

  const verify: Context['jubianOfficialBinding'] = async (scriptId, localFingerprint, signal, reviewed) => {
    const request = prepareOfficialRead('get_script_detail', { scriptId })
    const issued = generation
    // This synchronous check also covers local revocation after the read and before an atomic rename.
    const assertCurrent = () => {
      signal.throwIfAborted()
      if (issued !== generation || ctx.fiber.state !== FiberState.ACTIVE || !ctx.get('museAccount')) {
        throw new HarnessError('The Jubian connection changed. Check the signed-in account and preview again.', 'JUBIAN_MCP_OWNER_CHANGED')
      }
    }
    const result = await withOfficialOwner(ctx, async (key, owner, active) => {
      const login = await ctx.get('museAccount')?.loginIdentity()
      if (!login) return { status: 'changed' } as const
      const fingerprint = createHmac('sha256', issued)
        .update(JSON.stringify([owner, login, key, scriptId, localFingerprint])).digest('hex')
      if (reviewed !== undefined && reviewed !== fingerprint) return { status: 'changed' } as const
      const data = await callOfficialMcp(key, request, active)
      // The provider may send either ID. Check both raw fields when both are present, including malformed aliases.
      const detail = summarizeOfficialRead(request.name, data, { scriptId, projectId: scriptId })
      if (!('state' in detail) || detail.state !== 'observed') return { status: 'unconfirmed' } as const
      return { status: 'verified', fingerprint } as const
    }, signal)
    if (result.status === 'changed') {
      throw new ToolArgsError(['The reviewed project, Muse login or official key changed. Preview the binding again.'])
    }
    if (result.status === 'unconfirmed') {
      throw new HarnessError('Jubian did not confirm the requested project ID. Check its number and access.', 'JUBIAN_MCP_PROJECT_UNCONFIRMED')
    }
    assertCurrent()
    return { fingerprint: result.fingerprint, assertCurrent }
  }
  ctx.effect(() => ctx.provide('jubianOfficialBinding', verify))
}
