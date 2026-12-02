/** Recover gateway erasure bindings written before source-scoped receipts existed. */
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JubianError, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { MuseMediaPostprocessJobKey } from '@deepseek-ai/dsh-muse-account'
import { z } from 'zod'
import type { MediaPostprocessClient } from './mediakit.ts'

const historicalBinding = z.object({ stage: z.enum(['erase_subtitle', 'upscale']), taskId: z.number().int().positive(),
  jobKey: z.hash('sha256'), requestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u) })
const indexedBindings = z.array(z.object({ keyHash: z.hash('sha256'), jobKey: z.hash('sha256') }))

async function readOptional(path: string) {
  try { return await readFile(path, 'utf8') } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function legacyBindings(root: string, taskId: number, signal?: AbortSignal) {
  const directory = join(root, 'subtitle-erasure', 'legacy')
  const ready = join(directory, 'complete')
  if (await readOptional(ready) === undefined) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await withFileLock(ready, async () => {
      if (await readOptional(ready) !== undefined) return
      const previous = join(root, 'media-postprocess')
      await mkdir(previous, { recursive: true, mode: 0o700 })
      const groups = new Map<number, z.infer<typeof indexedBindings>>()
      for (const name of await readdir(previous)) {
        if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue
        const binding = historicalBinding.parse(JSON.parse(await readFile(join(previous, name), 'utf8')))
        if (binding.stage !== 'erase_subtitle') continue
        const group = groups.get(binding.taskId) ?? []
        group.push({ keyHash: name.slice(0, 64), jobKey: binding.jobKey })
        groups.set(binding.taskId, group)
      }
      for (const [id, group] of groups) await writeFileAtomic(join(directory, `${id}.json`), JSON.stringify(group), { mode: 0o600 })
      await writeFileAtomic(ready, '1\n', { mode: 0o600 })
    }, signal === undefined ? undefined : { signal })
  }
  const saved = await readOptional(join(directory, `${taskId}.json`))
  return saved === undefined ? [] : indexedBindings.parse(JSON.parse(saved))
}

/**
 * Query historical gateway jobs for this source before allowing a different key to submit on Jubian.
 * @param ledger - Private ledger shared with the older gateway implementation.
 * @param gateway - Signed-in gateway for read-only job status.
 * @param taskId - Source task of the new request.
 * @param key - Current caller key; original-key recovery uses its existing reservation.
 * @param explicitRoute - Explicitly selected model for a separately reviewed replacement.
 * @param signal - Caller cancellation for the initial index and status lookups.
 * @returns Whether another key previously attempted gateway erasure for the source.
 */
export async function checkLegacyGatewayErasure(ledger: JubianLedger, gateway: MediaPostprocessClient | undefined,
  taskId: number, key: string, explicitRoute?: string, signal?: AbortSignal): Promise<boolean> {
  const hash = createHash('sha256').update(key).digest('hex')
  let tried = false
  for (const { keyHash, jobKey } of await legacyBindings(ledger.root, taskId, signal)) {
    if (keyHash === hash && await ledger.find('muse-mediakit-' + hash)) continue
    const backup = await ledger.find('muse-mediakit-backup-' + jobKey)
    const status = backup === undefined && gateway !== undefined
      ? await gateway.statusMediaPostprocess(brandString<MuseMediaPostprocessJobKey>(jobKey), signal) : undefined
    if (explicitRoute === 'volcengine-mediakit' || (status?.state !== 'failed' && !(status?.state === 'completed' && explicitRoute !== undefined))) {
      throw new JubianError('CONTRACT_CHANGED', `源片已有火山去字幕记录，请用原 key 和处理编号 ${jobKey} 核对原单及剧变备用记录。`)
    }
    tried = true
  }
  return tried
}
