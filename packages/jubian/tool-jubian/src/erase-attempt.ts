/** Durable per-source erasure attempts: the first one, and each later one the person asked for after the previous one failed. */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { JubianError, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { z } from 'zod'

const sha256 = z.string().regex(/^sha256:[0-9a-f]{64}$/u)
const route = z.object({ key: z.string().min(1), platform: z.string().min(1) })
const attemptSchema = route.extend({ rejectedResponseSha256: sha256.optional() })
const stateSchema = z.object({ attempts: z.array(attemptSchema).min(1) })
/** The single-fallback state an earlier version of this file wrote; it is read as two attempts. */
const legacySchema = z.object({ primary: route, rejectedResponseSha256: sha256.optional(), fallback: route.optional() })
type Attempt = z.infer<typeof attemptSchema>

/** How an earlier erasure task ended, as the provider's task and child reads show it. */
export type ErasureOutcome = 'failed' | 'running' | 'succeeded' | 'unreadable'

/** Local ownership operations used by the paid-write flow. */
export interface EraseAttempt {
  /** Record this attempt after the paid-write budget approves it, or refuse it. */
  readonly reserve: (platform: string) => Promise<void>
  /** Bind a recognized provider rejection to the latest recorded attempt. */
  readonly rememberRejection: (sha: string) => Promise<void>
}

/** When a new key may erase a source again; every refusal ends with it. */
const RESEND_RULE = '只有用户明确要求重交时，才用新的 idempotency_key 再交一次：erasure_fallback_for_key 填这段原片上一次的 key，'
  + 'resubmit_basis 填用户要求重交的原话，渠道可以相同也可以换。上一次必须是被剧变明确拒收、没有受理，或已受理但剧变明确报失败、没有成功结果；'
  + '上一次还在跑、结果不明或读不到时，先用原 key 回读对账，不重交。'

const OUTCOME_WORDS: Readonly<Record<Exclude<ErasureOutcome, 'failed'>, string>> = {
  running: '还在跑，等它结束再说',
  succeeded: '已经有成功的结果，不用重交',
  unreadable: '现在读不到，结果不明',
}

function refusal(detail: string): JubianError {
  return new JubianError('CONTRACT_CHANGED', `${detail}${RESEND_RULE}`)
}

async function readAttempts(path: string): Promise<Attempt[] | undefined> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
    throw error
  }
  const current = stateSchema.safeParse(parsed)
  if (current.success) return current.data.attempts
  const legacy = legacySchema.parse(parsed)
  const rejection = legacy.rejectedResponseSha256 === undefined ? {} : { rejectedResponseSha256: legacy.rejectedResponseSha256 }
  return [{ ...legacy.primary, ...rejection }, ...(legacy.fallback === undefined ? [] : [legacy.fallback])]
}

/**
 * Serialize a source's erasures: the first one, and each later one that names the previous key after the person asked
 * for it. A later one passes only when the previous attempt was definitively rejected before 剧变 created a task, or was
 * accepted and every task it created is confirmed failed with no successful result.
 * @param ledger - Private per-account history used to corroborate the previous attempt.
 * @param source - Provider project, task, and first result identities.
 * @param keys - The current write key and, for a later attempt, the previous attempt's key.
 * @param previous - How each task of the previous attempt ended, read before the lock; absent for a first attempt.
 * @param submit - The existing budgeted write, with a post-budget reservation hook.
 * @param signal - Cancels lock acquisition while the caller no longer needs the write.
 * @returns The existing write's result.
 */
export async function withEraseAttempt<T>(
  ledger: JubianLedger,
  source: { projectId: number; taskId: number; originalResultId: number },
  keys: { key: string; originalKey?: string | undefined },
  previous: ReadonlyMap<number, ErasureOutcome> | undefined,
  submit: (attempt: EraseAttempt) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const dir = join(ledger.root, 'subtitle-erasures')
  const identity = JSON.stringify([source.projectId, source.taskId, source.originalResultId])
  const path = join(dir, createHash('sha256').update(identity).digest('hex') + '.json')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  return await withFileLock(path, async () => {
    let attempts = await readAttempts(path)
    const save = async (next: Attempt[]) => {
      await writeFileAtomic(path, JSON.stringify({ attempts: next }) + '\n', { mode: 0o600, dirMode: 0o700 })
      attempts = next
    }
    return await submit({
      async reserve(platform) {
        const last = attempts?.at(-1)
        // The latest attempt resuming before its ledger intent was written.
        if (last !== undefined && last.key === keys.key) {
          if (last.platform !== platform) throw refusal(`key ${keys.key} 已经用在 ${last.platform} 渠道上，换渠道要用新 key。`)
          return
        }
        if (keys.originalKey === undefined) {
          if (attempts === undefined) { await save([{ key: keys.key, platform }]); return }
          throw refusal(`这段原片已经有去字幕提交了（最近一次的 key 是 ${String(last?.key)}），没有再交。`)
        }
        if (attempts === undefined || last === undefined) throw refusal('erasure_fallback_for_key 填的 key 在这段原片上没有去字幕记录，没有再交。')
        if (attempts.some(attempt => attempt.key === keys.key)) throw refusal(`key ${keys.key} 已经用过了，没有再交。`)
        if (last.key !== keys.originalKey) throw refusal(`erasure_fallback_for_key 要填这段原片最近一次的 key（${last.key}），没有再交。`)
        const original = await ledger.find(keys.originalKey)
        if (original?.method !== 'erase_subtitle' || original.script_id !== source.projectId) {
          throw refusal('上一次的 key 在账本里不是这段原片的去字幕记录，没有再交。')
        }
        const rejected = last.rejectedResponseSha256 !== undefined && original.outcome === 'unknown'
          && original.http_status === 200 && original.application_code === 500
          && original.response_sha256 === last.rejectedResponseSha256
          && (original.task_ids?.length ?? 0) === 0 && (original.task_charges?.length ?? 0) === 0
        if (!rejected) {
          const taskIds = original.task_ids ?? []
          if (original.outcome !== 'accepted' || taskIds.length === 0) {
            throw refusal('上一次没有被剧变明确拒收，也没有能回读的受理任务，结果不明，没有再交。')
          }
          for (const taskId of taskIds) {
            const outcome = previous?.get(taskId) ?? 'unreadable'
            if (outcome !== 'failed') throw refusal(`上一次的去字幕任务 ${String(taskId)} ${OUTCOME_WORDS[outcome]}，没有再交。`)
          }
        }
        await save([...attempts, { key: keys.key, platform }])
      },
      async rememberRejection(sha) {
        const last = attempts?.at(-1)
        if (attempts === undefined || last?.key !== keys.key) return
        await save([...attempts.slice(0, -1), { ...last, rejectedResponseSha256: sha }])
      },
    })
  }, { waitMs: 30_000, ...(signal === undefined ? {} : { signal }) })
}
