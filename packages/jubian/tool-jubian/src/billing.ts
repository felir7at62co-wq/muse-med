/**
 * Settle the local budget at the actual charge: each paid request is linked to the
 * provider tasks it created, and a finished task's `real_cost` is recorded against
 * the request that owns it.
 */
import type { JubianClient, JubianLedger, JubianLedgerRecord, JubianLedgerTaskCharge } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, SUCCESS_STATUSES, readTaskPage, type VideoTask } from '@deepseek-ai/dsh-jubian-api'
import { providerBilling, type WriteBudgetReceipt } from './write.ts'
import { JubianError } from '@deepseek-ai/dsh-jubian'

/**
 * Stop background reads on an explicit authority or rate refusal.
 * @param error - Provider error or local payer check failure.
 * @returns True if the Host must wait for a person before the next read.
 */
export function stopDirectRead(error: unknown): boolean {
  return error instanceof JubianError
    && ['AUTHENTICATION_REQUIRED', 'PERMISSION_DENIED', 'RATE_LIMITED'].includes(error.code)
}

/**
 * Verify that a background task still belongs to the original direct payment.
 * @param ledger - Shared Host ledger.
 * @param key - Frozen original order key.
 * @param taskId - Task assigned to this key, when known.
 * @returns Recorded intent after its account and original task have been checked.
 */
export async function directWatchRecord(ledger: JubianLedger, key: string, taskId?: number): Promise<JubianLedgerRecord> {
  const record = await ledger.find(key)
  if (!record || record.method !== 'storyboard_native_submit'
    || taskId !== undefined && !record.task_ids?.includes(taskId)) {
    throw new JubianError('PERMISSION_DENIED', '原单或任务归属未核实，暂停自动读取。')
  }
  await ledger.assertPayer(record)
  return record
}

/** Provider task type of an image operation. */
const IMAGE_TASK_TYPE = 2

const FINISHED: readonly string[] = [...SUCCESS_STATUSES, ...FAILED_STATUSES]

/** One actual charge written to the ledger, as a tool result reports it. */
export interface SettledCharge extends JubianLedgerTaskCharge {
  /** Key of the request the task belongs to. */
  idempotency_key: string
  unit: 'CNY'
}

/**
 * Record the `real_cost` of every finished task row that exactly one recorded request owns.
 * @param ledger - The write-path ledger.
 * @param rows - Task rows as read from the provider.
 * @returns The charges written; empty when no row belongs to a recorded request or each charge is already recorded.
 */
export async function settleTaskRows(ledger: JubianLedger, rows: readonly VideoTask[]): Promise<SettledCharge[]> {
  const costs = rows.flatMap(row => row.real_cost !== null && FINISHED.includes((row.status ?? '').trim().toLowerCase())
    ? [{ task_id: row.task_id, script_id: row.script_id, amount: row.real_cost }] : [])
  return (await ledger.recordTaskCharges(costs)).map(charge => ({ ...charge, unit: 'CNY' as const }))
}

/**
 * Record the actual charge of one processing task, such as an upscale or a subtitle erasure, from its own row.
 * Progress reads of such a task list its child results, which state no charge, so this reads the task row
 * itself — but only while exactly one recorded request owns the task and has no charge for it yet. An
 * unrelated or already settled task costs no extra provider read.
 * @param client - Provider transport.
 * @param ledger - The write-path ledger.
 * @param taskId - Accepted operation task ID, never its source task ID.
 * @param signal - Optional cancellation for the read.
 * @returns The charges written; empty when nothing was due, the task has not finished with a stated cost, or the row could not be read.
 */
export async function settleLinkedTask(client: Pick<JubianClient, 'request'>, ledger: JubianLedger, taskId: number,
  signal?: AbortSignal): Promise<SettledCharge[]> {
  const owners = (await ledger.records()).filter(record => record.task_ids?.includes(taskId))
  if (owners.length !== 1 || owners[0]?.task_charges?.some(charge => charge.task_id === taskId)) return []
  if (owners[0] && ledger.directPayer) await ledger.assertPayer(owners[0])
  let task: VideoTask
  try {
    task = readTaskPage((await client.request({ method: 'GET', path: `/admin/aigc/video/task/${taskId}`,
      ...(signal === undefined ? {} : { signal }) })).data)
  } catch (error) {
    signal?.throwIfAborted()
    // The caller's own read already succeeded; the charge is read again on the next progress read.
    void error
    return []
  }
  return task.task_id === taskId ? await settleTaskRows(ledger, [task]) : []
}

/**
 * Link an image request to the task its generated-image row named, and record that task's actual charge
 * when the row states one. The task row is read once; a row that is not an image task of the request's
 * project links nothing.
 * @param client - Provider transport.
 * @param ledger - The write-path ledger.
 * @param key - The image request's idempotency key.
 * @param taskId - Task ID from the generated-image row.
 * @param scriptId - The request's project.
 * @returns The request's billing evidence after the read.
 */
export async function settleImageTask(client: Pick<JubianClient, 'request'>, ledger: JubianLedger, key: string, taskId: number,
  scriptId: number): Promise<WriteBudgetReceipt['this_submission']['provider_billing']> {
  let task: VideoTask
  try {
    task = readTaskPage((await client.request({ method: 'GET', path: `/admin/aigc/video/task/${taskId}` })).data)
  } catch (error) {
    // The image is already accepted; without a readable task row its actual charge stays unobserved.
    void error
    return 'not_observed'
  }
  if (task.task_id !== taskId || task.task_type !== IMAGE_TASK_TYPE || task.script_id !== scriptId) return 'not_observed'
  if (await ledger.linkTasks(key, [taskId]) === undefined) return 'not_observed'
  await settleTaskRows(ledger, [task])
  return providerBilling(await ledger.find(key) as JubianLedgerRecord)
}
