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

export const unattendedUpscaleBatchPrefix = 'unattended-episode-hd-'

/** Read one unambiguous, separate HD ceiling in yuan from the original request. */
export function separateUpscaleCents(text: string): number | undefined {
  const clauses = text.normalize('NFKC').split(/[。!?;,\n]/u).map(clause => clause.trim())
  const limits = clauses.filter(clause => /(?:高清|1080p)[^。!?;,]*(?:\d\s*(?:元|CNY|USD|美元|EUR|欧元)|[¥$]\s*\d)/iu.test(clause))
  if (limits.length !== 1) return undefined
  const amount = /^(?:同源\s*)?(?:转高清|云高清|高清转码)\s*(?:另列|单列|单独计费)\s*(?:最多|不超过|上限(?:为)?)\s*¥?\s*(\d+(?:\.\d{1,2})?)\s*(?:元|CNY)$/iu.exec(limits[0] ?? '')?.[1]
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
  const event = agent.session.ownEvents().findLast(event => event.type === 'user/message' && event.data.source.kind === 'user')
  const source = event?.type === 'user/message' ? event.data : undefined
  if (source?.source.kind !== 'user' || 'principal' in source.source
    || state?.messageId !== source.id || state.grantId !== source.id || state.projectId !== scriptId || !state.cwd
    || !sameVideoProjectDirectory(state.cwd, projectDir)) return undefined
  const grant = state.grant
  if (grant?.kind !== 'episodes' || grant.first !== grant.last || grant.pack !== null
    || grant.directory !== undefined && !sameVideoProjectDirectory(grant.directory, projectDir)) return undefined
  const text = source.content.length === 1 && source.content[0]?.type === 'text' ? source.content[0].text : ''
  const hasExactSources = /(?:来源任务|原任务|source[_ ](?:task[_ ]?)?ids?)\s*[:：=]?\s*(?:\[|\d)/iu.test(text)
  if (separateUpscaleCents(text) !== cents || hasExactSources) return undefined
  return { episode: grant.first, authorization: { kind: 'user-message', reference: agent.session.id + '/' + source.id, text } }
}

/** Resolve a single original, live worker's complete paid watch into a fixed episode allowance. */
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
