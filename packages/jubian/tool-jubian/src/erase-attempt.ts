/** Durable per-source route ownership for explicitly authorized subtitle erasure. */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'

const route = z.object({ key: z.string().min(1), platform: z.string().min(1) })
const stateSchema = z.object({
  primary: route,
  rejectedResponseSha256: z.string().regex(/^sha256:[0-9a-f]{64}$/u).optional(),
  fallback: route.optional(),
})
type EraseAttemptState = z.infer<typeof stateSchema>

/** Local ownership operations used by the paid-write flow. */
export interface EraseAttempt {
  /** Reserve the canonical provider route after the paid-write budget approves it. */
  readonly reserve: (platform: string) => Promise<void>
  /** Bind a recognized provider rejection to the recorded primary intent. */
  readonly rememberRejection: (sha: string) => Promise<void>
}

function reconcile(): JubianError {
  return new JubianError('CONTRACT_CHANGED',
    '该源片已有去字幕操作，请沿用原 key 核对原任务。只有明确拒收且未受理任务时，才允许尝试一次未用渠道。')
}

async function readAttempt(path: string): Promise<EraseAttemptState | undefined> {
  try {
    return stateSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
    throw error
  }
}

/**
 * Serialize a source's first erasure and one explicitly linked alternate.
 * @param ledger - Private per-account history used to corroborate rejection and acceptance.
 * @param source - Provider project, task, and first result identities.
 * @param keys - The current write key and the optional original key for an alternate.
 * @param submit - The existing budgeted write, with a post-budget reservation hook.
 * @param signal - Cancels lock acquisition while the caller no longer needs the write.
 * @returns The existing write's result.
 */
export async function withEraseAttempt<T>(
  ledger: JubianLedger,
  source: { projectId: number; taskId: number; originalResultId: number },
  keys: { key: string; originalKey?: string | undefined },
  submit: (attempt: EraseAttempt) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const dir = join(ledger.root, 'subtitle-erasures')
  const identity = JSON.stringify([source.projectId, source.taskId, source.originalResultId])
  const path = join(dir, createHash('sha256').update(identity).digest('hex') + '.json')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return await withFileLock(path, async () => {
    let state = await readAttempt(path)
    const save = async (next: EraseAttemptState) => {
      await writeFileAtomic(path, JSON.stringify(next) + '\n', { mode: 0o600, dirMode: 0o700 })
      state = next
    }
    return await submit({
      async reserve(platform) {
        if (keys.originalKey === undefined) {
          if (state === undefined) await save({ primary: { key: keys.key, platform } })
          else if (state.primary.key !== keys.key || state.primary.platform !== platform || state.fallback !== undefined) {
            throw reconcile()
          }
          return
        }
        if (state === undefined || state.primary.key !== keys.originalKey || keys.key === keys.originalKey
          || state.primary.platform === platform || state.rejectedResponseSha256 === undefined) throw reconcile()
        const original = await ledger.find(keys.originalKey)
        if (original?.method !== 'erase_subtitle' || original.script_id !== source.projectId
          || original.outcome !== 'unknown' || original.http_status !== 200 || original.application_code !== 500
          || original.response_sha256 !== state.rejectedResponseSha256
          || (original.task_ids?.length ?? 0) > 0 || (original.task_charges?.length ?? 0) > 0) throw reconcile()
        if (state.fallback === undefined) await save({ ...state, fallback: { key: keys.key, platform } })
        else if (state.fallback.key !== keys.key || state.fallback.platform !== platform) throw reconcile()
      },
      async rememberRejection(sha) {
        if (keys.originalKey !== undefined || state?.primary.key !== keys.key) return
        await save({ ...state, rejectedResponseSha256: sha })
      },
    })
  }, { waitMs: 30_000, ...(signal === undefined ? {} : { signal }) })
}
