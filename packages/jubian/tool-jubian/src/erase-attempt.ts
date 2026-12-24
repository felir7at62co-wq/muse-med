/** Coordinate erasure attempts on the original Jubian clip, including requests under a new caller key. */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import type { MuseMediaPostprocessJobKey } from '@deepseek-ai/dsh-muse-account'
import { z } from 'zod'
import type { MediaPostprocessClient } from './mediakit.ts'
import { checkLegacyGatewayErasure } from './legacy-erase-binding.ts'
import { observeWatchTask } from './watch.ts'

const attemptSchema = z.object({ key: z.string().min(1), model: z.string().min(1),
  gatewayJob: z.hash('sha256').optional(), jubianJob: z.number().int().positive().optional(),
  rejectedResponseSha256: z.string().regex(/^sha256:[0-9a-f]{64}$/u).optional(),
  fallback: z.boolean().optional(), tried: z.array(z.string().min(1)).optional() })
type Attempt = z.infer<typeof attemptSchema>

// Exact pre-upgrade wire bytes from the rejection of the second EP11 P4 erasure attempt:
// {"msg":"字幕位置信息不能为空","code":500}
const LEGACY_MISSING_POSITION_RESPONSE_SHA = 'sha256:5cd4258e62775637c09b62795c4b19673378764163a2e763f9a69e716baad7d2'

async function rejectedWithoutJob(ledger: JubianLedger, prior: Attempt): Promise<boolean> {
  if (prior.gatewayJob !== undefined || prior.jubianJob !== undefined || prior.fallback === true) return false
  const response = await ledger.find(prior.key)
  return response?.method === 'erase_subtitle' && response.outcome === 'unknown'
    && response.http_status === 200 && response.application_code === 500
    && response.response_sha256 === (prior.rejectedResponseSha256 ?? LEGACY_MISSING_POSITION_RESPONSE_SHA)
}

/** Save an original-source attempt, its accepted operation ID or the digest of its definitive rejection. */
export type RememberEraseAttempt = (origin: Omit<Attempt, 'key' | 'tried'>) => Promise<void>

/**
 * Serialize alternate requests for the same original clip. An intent without a provider ID needs definitive rejection evidence.
 * @param ledger - Private Desktop ledger and receipt root.
 * @param client - Current authenticated Jubian client for read-only status.
 * @param gateway - Current account gateway used to query the original primary.
 * @param taskId - Original source task ID.
 * @param key - Caller key; a replay still goes through its original ledger.
 * @param model - Route that the new request would attempt first.
 * @param run - The existing ledger-backed submit or replay.
 * @param signal - Cancellation for lock acquisition and provider reads.
 * @returns The original tool result.
 */
export async function withEraseAttempt<T>(ledger: JubianLedger, client: JubianClient,
  gateway: MediaPostprocessClient | undefined, taskId: number, key: string,
  model: string | ((tried: ReadonlySet<string>) => Promise<string>),
  run: (remember: RememberEraseAttempt, acceptedJob: number | undefined, selected: string, tried: ReadonlySet<string>) => Promise<T>,
  signal?: AbortSignal): Promise<T> {
  if (!Number.isSafeInteger(taskId) || taskId < 1) throw new JubianError('INVALID_ARGUMENT', 'task_id')
  const directory = join(ledger.root, 'subtitle-erasure')
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, String(taskId) + '.json')
  return await withFileLock(path, async () => {
    let prior: Attempt | undefined
    try { prior = attemptSchema.parse(JSON.parse(await readFile(path, 'utf8'))) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const tried = new Set(prior?.tried)
    if (prior === undefined && await checkLegacyGatewayErasure(ledger, gateway, taskId, key,
      typeof model === 'string' ? model : undefined, signal)) tried.add('volcengine-mediakit')
    if (prior !== undefined) tried.add(prior.model)
    if (prior !== undefined && prior.key !== key) {
      let terminal = false, succeeded = false
      if (prior.gatewayJob !== undefined && gateway !== undefined) {
        const status = await gateway.statusMediaPostprocess(brandString<MuseMediaPostprocessJobKey>(prior.gatewayJob), signal)
        succeeded = status.state === 'completed'
        terminal = succeeded || status.state === 'failed'
      } else if (prior.jubianJob !== undefined) {
        const outcome = await observeWatchTask(client, { stage: 'erase_subtitle', task_id: prior.jubianJob },
          signal ?? new AbortController().signal)
        succeeded = outcome?.status === 'succeeded'
        terminal = outcome !== undefined
      } else {
        terminal = await rejectedWithoutJob(ledger, prior)
      }
      if (!terminal || (typeof model === 'string' ? tried.has(model) : succeeded)) {
        throw new JubianError('CONTRACT_CHANGED', '该源片已有去字幕操作，请沿用原 key 核对原任务。新 key 不能重复受理或回到已用渠道。')
      }
    }
    const selected = typeof model === 'string' ? model : prior?.key === key ? prior.model : await model(tried)
    return await run(async (origin) => {
      tried.add(origin.model)
      if (origin.fallback === true) tried.add('volcengine-mediakit')
      await writeFileAtomic(path, JSON.stringify({ ...origin, key, tried: [...tried] }) + '\n', { mode: 0o600 })
    }, prior?.key === key ? prior.jubianJob : undefined, selected, tried)
  }, signal === undefined ? undefined : { signal })
}
