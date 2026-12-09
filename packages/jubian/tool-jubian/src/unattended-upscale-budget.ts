/** Bind an unattended episode's explicit, separate HD ceiling to its accepted source orders. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { JubianError, type BudgetApproval, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { budgetCents } from './budget.ts'
import type { GenerationWatchStore } from './generation-watch-store.ts'
import { paymentTarget, readVideoBatchPreviews } from './native.ts'
import { sameVideoProjectDirectory, type paidVideoIntent } from './video-intent.ts'
import { bodyHash } from './write.ts'

type VideoIntent = ReturnType<typeof paidVideoIntent.stateSchema.parse>

/** Prefix used to recognize allowances tied to a verified unattended episode. */
export const unattendedUpscaleBatchPrefix = 'unattended-episode-hd-'

/** Read one unambiguous, separate HD ceiling in yuan from the original request.
 * @param text - The original operator message.
 * @returns The approved amount in cents, or undefined if the message lacks a single valid ceiling.
 */
export function separateUpscaleCents(text: string): number | undefined {
  const clauses = text.normalize('NFKC').split(/[。!?;,\n]/u).map(clause => clause.trim())
  const [limit, ...otherLimits] = clauses.filter(clause => /(?:高清|1080p)[^。!?;,]*(?:\d\s*(?:元|CNY|USD|美元|EUR|欧元)|[¥$]\s*\d)/iu.test(clause))
  if (limit === undefined || otherLimits.length !== 0) return undefined
  const amount = /^(?:同源\s*)?(?:转高清|云高清|高清转码)\s*(?:另列|单列|单独计费)\s*(?:最多|不超过|上限(?:为)?)\s*¥?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|CNY)$/iu
    .exec(limit)?.[1]
  return amount === undefined ? undefined : budgetCents(amount)
}

interface UpscaleConsent {
  authorization: BudgetApproval
  episode: number
}

function unattendedUpscaleConsent(ctx: Context, agent: Agent, state: VideoIntent | undefined, projectDir: string,
  scriptId: number, cents: number): UpscaleConsent | undefined {
  const service: unknown = ctx.get('sessionCoordinator')
  if (agent.session.header.origin === 'subagent' || service === null || typeof service !== 'object') return undefined
  const coordinator = service as { isUnattendedProduction?(worker: Agent): boolean }
  if (coordinator.isUnattendedProduction?.(agent) !== true
    || [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some(message => message.source.kind === 'user')) return undefined
  const source = state?.latestOwnUpscaleInput
  if (!state || !source || state.messageId !== source.id || state.grantId !== source.id || state.projectId !== scriptId || !state.cwd
    || !sameVideoProjectDirectory(state.cwd, projectDir)) return undefined
  const grant = state.grant
  if (grant?.kind !== 'episodes' || grant.first !== grant.last || grant.pack !== null
    || grant.directory !== undefined && !sameVideoProjectDirectory(grant.directory, projectDir)) return undefined
  const { text } = source
  const hasExactSources = /(?:来源任务|原任务|source[_ ](?:task[_ ]?)?ids?)\s*[:：=]?\s*(?:\[|\d)/iu.test(text)
  if (separateUpscaleCents(text) !== cents || hasExactSources) return undefined
  return { episode: grant.first, authorization: { kind: 'user-message', reference: agent.session.id + '/' + source.id, text } }
}

/** Bind the complete accepted source orders to an allowance for the worker's current episode.
 * @param ctx - Context providing the unattended production coordinator.
 * @param agent - The session worker requesting the allowance.
 * @param readIntent - Synchronous reader of the worker's current projected input.
 * @param watchStore - Recorded generation runs for the original orders.
 * @param ledger - Ledger containing the accepted original submissions.
 * @param projectDir - Verified local project directory.
 * @param scriptId - Verified provider project ID.
 * @param cents - Requested separate HD ceiling in cents.
 * @param sourceTaskIds - Complete original source tasks for the episode.
 * @param signal - Cancellation for allowance verification.
 * @returns The episode ID and authorization with a live recheck, or undefined without matching consent.
 */
export async function unattendedUpscaleAllowance(ctx: Context, agent: Agent, readIntent: () => VideoIntent | undefined,
  watchStore: GenerationWatchStore, ledger: JubianLedger, projectDir: string, scriptId: number, cents: number,
  sourceTaskIds: readonly number[], signal: AbortSignal):
Promise<{ episodeId: number; authorization: BudgetApproval; assertCurrent(): void } | undefined> {
  const initial = unattendedUpscaleConsent(ctx, agent, readIntent(), projectDir, scriptId, cents)
  if (!initial) return undefined
  const refuse = (): never => { throw new JubianError('INVALID_ARGUMENT', '无法将高清额度对应到本集工作会话的完整原视频订单，未登记或提交。') }
  const requested = new Set(sourceTaskIds)
  if (!requested.size || requested.size !== sourceTaskIds.length
    || sourceTaskIds.some(id => !Number.isSafeInteger(id) || id < 1)) return refuse()
  const matches = (await watchStore.listAll()).filter(run => run.sessionId === agent.session.id
    && run.binding !== undefined && sameVideoProjectDirectory(run.binding.workingDirectory, projectDir)
    && !run.dispatchOnly && run.groupOrigin === undefined && run.reviewRequired !== true
    && run.packs.length === requested.size && run.packs.every(pack => pack.taskId !== undefined && requested.has(pack.taskId))
    && new Set(run.packs.map(pack => pack.taskId)).size === requested.size)
  const [run] = matches
  if (!run || matches.length !== 1 || await watchStore.isRetired(run.id)) return refuse()
  const items = await readVideoBatchPreviews(run.packs.map(pack => ({
    preview_path: pack.previewPath, idempotency_key: pack.key,
  })), requested.size)
  const episodeId = Number(items[0]?.preview.payload.episodeId)
  if (!Number.isSafeInteger(episodeId) || episodeId < 1) return refuse()
  for (const item of items) {
    const target = paymentTarget(item.preview_path, item.preview)
    const paid = await ledger.find(item.idempotency_key)
    if (target.scriptId !== scriptId || target.episode !== initial.episode
      || Number(item.preview.payload.episodeId) !== episodeId || !sameVideoProjectDirectory(target.projectDir, projectDir)
      || paid?.method !== 'storyboard_native_submit' || paid.outcome !== 'accepted' || paid.script_id !== scriptId
      || paid.quote_unit !== 'CNY' || !/^\d+(?:\.\d{1,6})?$/u.test(paid.quoted_amount ?? '') || Number(paid.quoted_amount) <= 0
      || paid.request_sha256 !== bodyHash(item.preview.payload)) return refuse()
  }
  const assertCurrent = () => {
    signal.throwIfAborted()
    const current = unattendedUpscaleConsent(ctx, agent, readIntent(), projectDir, scriptId, cents)
    if (current?.authorization.reference !== initial.authorization.reference || current.episode !== initial.episode) {
      throw new JubianError('INVALID_ARGUMENT', '本集无人值守高清授权已变化，未登记或提交。')
    }
  }
  assertCurrent()
  return { episodeId, authorization: initial.authorization, assertCurrent }
}
