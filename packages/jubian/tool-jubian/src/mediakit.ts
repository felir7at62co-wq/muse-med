/** Dispatch approved MediaKit pilot clips without replaying an ambiguous paid operation. */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { JubianError } from '@deepseek-ai/dsh-jubian'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { MuseAccountService, MuseMediaPostprocessInput, MuseMediaPostprocessJobKey,
  MuseMediaPostprocessSubmission, MuseMediaPostprocessStatus } from '@deepseek-ai/dsh-muse-account'
import { z } from 'zod'
import { erasureOriginSchema, resumeMediaDownload } from './media-download.ts'
import { bodyHash, recordedWriteBudget, writeUnderLedger, type WriteOptions } from './write.ts'

/** Host-only MediaKit access. */
export type MediaPostprocessClient = Pick<MuseAccountService,
  'previewMediaPostprocess' | 'submitMediaPostprocess' | 'statusMediaPostprocess' | 'claimMediaPostprocessFallback'>

type PostprocessStage = MuseMediaPostprocessInput['operation']
type Decision = { route: 'jubian' }
  | { route: 'backup'; jobKey: MuseMediaPostprocessJobKey; ledgerKey: string; reason: string | undefined; beforeReserve: () => Promise<void> }
  | { route: 'mediakit'; result: Record<string, unknown> }
const bindingSchema = z.object({ stage: z.enum(['upscale', 'erase_subtitle']), taskId: z.number().int().positive(),
  requestDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  jobKey: z.string().regex(/^[a-f0-9]{64}$/u).transform(value => brandString<MuseMediaPostprocessJobKey>(value)) })

/**
 * Locate a gateway reservation, including those created before per-source erasure receipts.
 * @param key - Caller idempotency key.
 * @returns The gateway's private ledger key.
 */
export function mediaPostprocessLedgerKey(key: string): string {
  return 'muse-mediakit-' + createHash('sha256').update(key).digest('hex')
}

function bindingPath(ledger: JubianLedger, key: string) {
  return join(ledger.root, 'media-postprocess', createHash('sha256').update(key).digest('hex') + '.json')
}

/**
 * Serialize the primary and legacy paths on their shared caller key, including fallback admission.
 * @param ledger - Shared Desktop project ledger.
 * @param key - Original caller idempotency key.
 * @param run - One complete processing submission or replay.
 * @param signal - Foreground cancellation.
 * @param upscaleSource - Also serialize new and legacy HD selectors for this original task across caller keys.
 * @returns The processing result.
 */
export async function withMediaPostprocessLock<T>(ledger: JubianLedger, key: string, run: () => Promise<T>,
  signal?: AbortSignal, upscaleSource?: number): Promise<T> {
  const dir = join(ledger.root, 'media-postprocess')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const options = signal === undefined ? undefined : { signal }
  const runKey = () => withFileLock(bindingPath(ledger, key), run, options)
  return upscaleSource === undefined ? await runKey() : await withFileLock(join(dir, `upscale-source-${upscaleSource}`), runKey, options)
}

/**
 * Recover a previous HD gateway intent when a different key selects ordinary Jubian HD.
 * @param ledger - Persistent account ledger.
 * @param key - Current caller key; same-key recovery is handled by the gateway router.
 * @param scriptId - Identity read from the source task.
 * @param taskId - Original generation task.
 * @returns The original gateway job to query, when one exists.
 */
export async function priorUpscaleGateway(ledger: JubianLedger, key: string, scriptId: number, taskId: number):
Promise<MuseMediaPostprocessJobKey | undefined> {
  const current = mediaPostprocessLedgerKey(key)
  for (const row of await ledger.records()) {
    if (row.method === 'video_upscale' && row.script_id === scriptId && row.upscale_source_task_id === taskId
      && row.idempotency_key !== key && row.outcome !== 'not_sent') {
      throw new JubianError('CONTRACT_CHANGED', `原片已有本地高清预留，尚未核实对应云单。请用原提交键 ${row.idempotency_key} 核对；本次未发出新的申请。`)
    }
    const hash = /^muse-mediakit-([a-f0-9]{64})$/u.exec(row.idempotency_key)?.[1]
    if (!hash || row.idempotency_key === current || row.method !== 'video_upscale' || row.script_id !== scriptId
      || row.outcome === 'not_sent') continue
    let binding: z.infer<typeof bindingSchema>
    try {
      binding = bindingSchema.parse(JSON.parse(await readFile(join(ledger.root, 'media-postprocess', hash + '.json'), 'utf8')))
      if (binding.stage !== 'upscale') throw new Error('Unrelated gateway binding')
    } catch {
      throw new JubianError('CONTRACT_CHANGED', '本地账本有未核对来源的火山高清单，请查原处理记录。本次未发出新的高清申请。')
    }
    if (binding.taskId === taskId) return binding.jobKey
  }
  return undefined
}

function mediaKitResult(jobKey: MuseMediaPostprocessJobKey,
  reported: MuseMediaPostprocessSubmission | MuseMediaPostprocessStatus,
  budget: ReturnType<typeof recordedWriteBudget>, replayed: boolean, gateway: MediaPostprocessClient,
  signal?: AbortSignal): Decision {
  if (reported.state === 'rejected') return {
    route: 'backup', jobKey, ledgerKey: 'muse-mediakit-backup-' + jobKey, reason: reported.code,
    beforeReserve: async () => {
      const claimed = await gateway.claimMediaPostprocessFallback(jobKey, signal)
      if (!claimed) throw new JubianError('CONTRACT_CHANGED',
        '剧变备用提交未获网关许可。请核对原火山任务及剧变任务列表，避免重复提交。')
    },
  }
  return { route: 'mediakit', result: {
    provider: 'volcengine-mediakit', processing_job_key: jobKey, status: reported.state,
    ...('code' in reported && reported.code !== undefined ? { reason: reported.code } : {}),
    replayed, budget,
    next: '用 jubian_media status 查询这笔火山任务，完成后用 download_processed 下载。状态不明或已受理后的失败不自动重提。',
  } }
}

/**
 * Reserve the approved MediaKit estimate in the project budget before dispatch.
 * @param client - Existing Jubian client whose history policy controls submission.
 * @param ledger - Project spending ledger shared with the existing Jubian route.
 * @param key - Original caller idempotency key, retained on the legacy route.
 * @param stage - Requested operation.
 * @param taskId - Jubian task identifying the source clip.
 * @param gateway - Current optional account gateway.
 * @param readInput - Read the exact Jubian media used by the corresponding legacy operation.
 * @param signal - Cancellation of foreground work.
 * @param readJubianCredential - Host-only credential resolver for official provider requests.
 * @param beforeErasure - Bind a fresh gateway job to the original source before transport.
 * @param recoveryGateway - Read the original primary and obtain its fallback grant for an explicitly selected backup.
 * @param checkUpscale - Optional live authorization and source check used during HD processing.
 * @returns The persisted primary result, or permission to enter the existing separately budgeted backup.
 */
export async function routeMediaPostprocess(client: Pick<JubianClient, 'assertHistoryWritable'>, ledger: JubianLedger,
  key: string, stage: PostprocessStage, taskId: number,
  gateway: MediaPostprocessClient | undefined, readInput: () => Promise<MuseMediaPostprocessInput>,
  signal?: AbortSignal, readJubianCredential?: () => Promise<string | undefined>,
  beforeErasure?: (job: MuseMediaPostprocessJobKey) => Promise<void>, recoveryGateway?: MediaPostprocessClient,
  checkUpscale?: WriteOptions['checkUpscale']): Promise<Decision> {
  const primaryKey = mediaPostprocessLedgerKey(key)
  if (await ledger.find(key)) return { route: 'jubian' }
  const prior = await ledger.find(primaryKey)
  if (prior !== undefined) {
    const binding = await readFile(bindingPath(ledger, key), 'utf8')
      .then(text => bindingSchema.parse(JSON.parse(text)))
      .catch((_error: unknown) => undefined)
    if (binding === undefined || binding.stage !== stage || binding.taskId !== taskId) {
      throw new JubianError('CONTRACT_CHANGED', '无法核对该 key 的原火山任务。请保留原 key 与任务编号。')
    }
    const ledgerKey = 'muse-mediakit-backup-' + binding.jobKey
    if (stage === 'erase_subtitle' && await ledger.find(ledgerKey) !== undefined) return {
      route: 'backup', jobKey: binding.jobKey, ledgerKey, reason: undefined,
      beforeReserve: () => Promise.reject(new JubianError('CONTRACT_CHANGED', '已登记的剧变备用任务缺失，请用原 key 对账。')),
    }
    const account = gateway ?? recoveryGateway
    if (account === undefined) throw new JubianError('CONTRACT_CHANGED',
      '火山原提交尚未核对，请查询原处理任务。换渠道或换 key 可能重复扣费。')
    const decision = mediaKitResult(binding.jobKey, await account.statusMediaPostprocess(binding.jobKey, signal),
      recordedWriteBudget(prior), true, account, signal)
    if (decision.route === 'backup' && await ledger.find(decision.ledgerKey) === undefined
      && bodyHash({ ...await readInput() }) !== binding.requestDigest) {
      throw new JubianError('CONTRACT_CHANGED', '原视频地址或规格已变化，不能用此前的火山拒收记录发起剧变处理。')
    }
    return decision
  }
  if (gateway === undefined) return { route: 'jubian' }
  const input = await readInput()
  const jubianToken = await readJubianCredential?.()
  signal?.throwIfAborted()
  let preview
  try {
    preview = await gateway.previewMediaPostprocess(input, signal, jubianToken)
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof HarnessError) {
      if (error.code === 'MEDIAKIT_ACCOUNT_CHANGED') throw error
      if (error.code === 'MEDIAKIT_SOURCE_UNVERIFIED') {
        throw new HarnessError('火山预检未能验证剧变源视频，请核对当前账号及原任务。', error.code)
      }
      if (error.code === 'MEDIAKIT_EXISTING_PROCESSING') {
        throw new HarnessError('此源视频已有一笔火山处理，请使用原任务编号查询。', error.code)
      }
    }
    throw new JubianError('NETWORK_ERROR', '火山接入预检不可用，本次仅预检，未向火山提交付费请求。此前的处理单请按原编号查询。')
  }
  if (preview.state !== 'ready') return { route: 'jubian' }

  const request = { ...input, jobKey: preview.jobKey }
  let submitted: MuseMediaPostprocessSubmission = { state: 'unknown' }
  const receipt = await writeUnderLedger(client, ledger, primaryKey, stage === 'upscale' ? 'video_upscale' : 'erase_subtitle',
    () => request, async () => {
      await writeFileAtomic(bindingPath(ledger, key),
        JSON.stringify({ stage, taskId, jobKey: preview.jobKey, requestDigest: bodyHash({ ...input }) }) + '\n', { mode: 0o600 })
      if (stage === 'erase_subtitle') {
        const origin = { provider: 'volcengine-mediakit', stage, processing_job_key: preview.jobKey,
          source_task_id: taskId, script_id: input.scriptId, source_url_sha256: createHash('sha256').update(input.videoUrl).digest('hex') }
        await writeFileAtomic(join(ledger.root, 'media-postprocess', `erasure-${preview.jobKey}.json`),
          JSON.stringify(origin) + '\n', { mode: 0o600 })
        await beforeErasure?.(preview.jobKey)
      }
      if (checkUpscale) await checkUpscale('dispatch')
      submitted = await gateway.submitMediaPostprocess(preview.defaultRouting === true
        ? { ...request, quoteAmount: preview.amount } : request, signal, jubianToken)
      return {
        transport: { http_status: 200, application_code: submitted.state === 'accepted' ? 200 : null },
        response_sha256: null, data: null,
      }
    }, () => ({ amount: preview.amount, unit: preview.unit, scriptId: input.scriptId }),
    { scriptId: input.scriptId, verifyReplayBody: true, checkUpscale, beforeReserve: () => { signal?.throwIfAborted() } })
  const reported = receipt.replayed ? await gateway.statusMediaPostprocess(preview.jobKey, signal) : submitted
  return mediaKitResult(preview.jobKey, reported, receipt.budget, receipt.replayed, gateway, signal)
}

/**
 * Inspect an account-owned post-processing result and optionally save it privately in the workspace.
 * @param gateway - Current authenticated Host-only MediaKit client.
 * @param jobKey - Key returned by the original processing call.
 * @param outputPath - Requested local output for a finished job.
 * @param signal - Cancellation of query or download.
 * @param ledger - Desktop ledger for the exact original erasure intent, when available.
 * @returns Status and verified local file metadata. Signed provider URLs stay private to the Host.
 */
export async function readMediaPostprocess(gateway: MediaPostprocessClient | undefined, jobKey: string,
  outputPath?: string, signal?: AbortSignal, ledger?: JubianLedger): Promise<Record<string, unknown>> {
  if (gateway === undefined) throw new JubianError('CONTRACT_CHANGED', '火山任务查询需要 Muse 账号网关。')
  if (!/^[a-f0-9]{64}$/u.test(jobKey)) throw new JubianError('INVALID_ARGUMENT', 'processing_job_key')
  const status = await gateway.statusMediaPostprocess(brandString<MuseMediaPostprocessJobKey>(jobKey), signal)
  const result = { provider: 'volcengine-mediakit', processing_job_key: jobKey, status: status.state,
    ...('code' in status && status.code !== undefined ? { reason: status.code } : {}) }
  if (status.state !== 'completed' || outputPath === undefined) return result
  let erasureOrigin: z.infer<typeof erasureOriginSchema> | undefined
  if (ledger !== undefined) {
    try {
      const bytes = await readFile(join(ledger.root, 'media-postprocess', `erasure-${jobKey}.json`), 'utf8')
      erasureOrigin = erasureOriginSchema.parse(JSON.parse(bytes))
      if (erasureOrigin.processing_job_key !== jobKey) throw new JubianError('CONTRACT_CHANGED', '火山去字幕来源记录与当前任务不符。')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  const saved = await resumeMediaDownload(status.videoUrl, 'video', resolve(outputPath), signal, [status.downloadOrigin], erasureOrigin)
  if (saved.subtitle_erasure !== undefined && erasureOriginSchema.parse(saved.subtitle_erasure).processing_job_key !== jobKey) {
    throw new JubianError('CONTRACT_CHANGED', '下载路径已经绑定其他去字幕任务。请使用当前任务自己的输出路径。')
  }
  return { ...result, ...saved }
}
