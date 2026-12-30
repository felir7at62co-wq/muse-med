/** Local confirmation, fresh account and project checks, and durable single-dispatch receipts for official Jubian. */
import { randomBytes, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { stableSha256 } from '@deepseek-ai/dsh-jubian-api'
import { HarnessError } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { readEpisodeBytes } from './episode-delivery.ts'
import { proposedPromptReview, type ReviewedShot, savedShotReview } from './official-advisory.ts'
import { buildOfficialChangeRequest, prepareOfficialChange, summarizeOfficialChange, verifyOfficialTarget } from './official-change.ts'
import {
  dispatchOfficialOnce, dispatchOfficialVideoBatchOnce, lookupOfficialReceipt, lookupOfficialVideoBatchReceipt,
} from './official-ledger.ts'
import { withOfficialOwner } from './official-owner.ts'
import { OfficialProductionError } from './official-production-error.ts'
import { OfficialQuoteError, quoteOfficialGeneration, readOfficialReceiptPayer } from './official-quote.ts'
import { prepareOfficialRead } from './official-read.ts'
import { registerOfficialScope } from './official-scope.ts'
import { callOfficialMcp, OfficialMcpError } from './official-transport.ts'
import type { PromptRiskReviewOptions } from './prompt-risk.ts'

type Change = ReturnType<typeof prepareOfficialChange>
type Quote = Awaited<ReturnType<typeof quoteOfficialGeneration>>
type Wire = { name: string; args: Readonly<Record<string, unknown>> }
type Read = (request: Wire) => Promise<unknown>
type Ticket = {
  readonly previewId: string
  readonly change: Change
  readonly validUntil: number
  readonly binding: string
  readonly workspace: string
  readonly target: string
  readonly quote?: Quote
}
type Review = { target: string; request?: Wire; quote?: Quote }
type SubmitScope = 'report' | 'continue'
type ProductionHandler = (method: 'prepare' | 'submit', params: unknown, exec: ToolExecution) => Promise<object>

const proposal = z.strictObject({ name: z.string(), args: z.record(z.string(), z.unknown()) })
const preview = z.strictObject({ previewId: z.uuid() })
const config = z.object({ jubian_script_id: z.union([z.int().positive(), z.string().regex(/^[1-9][0-9]*$/u)]).optional() })
const ticketLifetime = 10 * 60 * 1000
const denied = 'JUBIAN_MCP_APPROVAL'
const expired = 'JUBIAN_MCP_PREVIEW'
const project = 'JUBIAN_MCP_PROJECT'

function fail(code: ConstructorParameters<typeof OfficialProductionError>[0]): never {
  throw new OfficialProductionError(code)
}

/** Only fixed host diagnostics may pass the credential boundary. A provider's message is never trusted. */
function redact(error: unknown, signal: AbortSignal): never {
  if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) fail('ABORTED')
  if (error instanceof OfficialProductionError || error instanceof OfficialMcpError || error instanceof OfficialQuoteError) throw error
  if (error instanceof HarnessError) {
    switch (error.code) {
      case 'INVALID_ARGS':
      case 'JUBIAN_MCP_TARGET_CHANGED':
      case 'JUBIAN_MCP_TARGET_UNVERIFIED':
      case 'JUBIAN_MCP_LEDGER': fail(error.code)
    }
  }
  fail('JUBIAN_MCP_TARGET_UNVERIFIED')
}

/** Bind an operation to the live Host grant and exact local configuration. Never use a model-supplied directory. */
async function projectBinding(ctx: Context, session: Session, change: Change,
  signal: AbortSignal): Promise<{ root: string; digest: string }> {
  const root = await ctx.get('jubianOfficialWorkspace')?.(session, signal)
  if (!root) fail(project)
  try {
    const bytes = await readEpisodeBytes(join(root, 'project_config.json'), 1_048_576, signal)
    const saved = bytes ? config.parse(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))).jubian_script_id : undefined
    if (change.name === 'create_workflow_project' ? saved !== undefined : !saved || Number(saved) !== change.args.scriptId) fail(project)
    return { root, digest: stableSha256([root, bytes?.toString('base64') ?? null]) }
  } catch {
    signal.throwIfAborted()
    fail(project)
  }
}

async function inspect(change: Change, read: Read, observe?: (shot: ReviewedShot) => void): Promise<Review> {
  if (!change.paid) return { target: await verifyOfficialTarget(change, read) }
  const request = await buildOfficialChangeRequest(change, read)
  const quote = await quoteOfficialGeneration(request, read, observe)
  return { request, quote, target: stableSha256([request, quote.fingerprint]) }
}

/** Version IDs belong to the local intent. Signed transport links, price changes and login refreshes are not new work. */
function receiptScope(change: Change) {
  const ids = change.name === 'generate_video' ? z.array(z.int().positive()).min(1).parse(change.args.storyboardIds) : undefined
  return {
    identity: stableSha256([change.name, change.args]),
    videos: ids?.map(id => stableSha256([change.name, change.args.scriptId, id])),
  }
}

function receiptSummary(name: string, prior: { state: string; receipt?: object }, reused: boolean, issue?: string) {
  return {
    operation: name, ...prior, reused, settlement: 'unverified', delivery: 'not_checked',
    ...(issue ? { issue } : {}),
    next: prior.state === 'unknown' ? '受理未确认。只查原项目和任务，不再提交。' : '以原单核对结果和实扣。回执不能证明成片已交付。',
  }
}

function reviewDetails(ticket: Ticket): string {
  const { change, quote } = ticket
  const ids = change.args.storyboardIds
  const rows: [string, unknown][] = [
    ['项目', change.args.scriptId], ['分集', change.args.episodeId], ['分镜', change.args.storyboardId],
    ['分镜', Array.isArray(ids) ? ids.join('、') : undefined], ['收费行', change.args.standardId],
    ['新卡数', Array.isArray(change.args.storyboards) ? change.args.storyboards.length : undefined],
    ['素材数', Array.isArray(change.args.materials) ? change.args.materials.length : undefined],
  ]
  const targets = rows.filter(pair => pair[1] !== undefined).map(([label, id]) => label + ' ' + String(id)).join(' · ')
  return [
    targets, quote?.basis, quote ? '可用余额 ' + quote.balanceCny + ' 元。预估金额不代表实扣或费用上限。' : undefined,
    quote?.rightsNotice, '确认仅限本次操作，并确认有权使用所选素材、人物肖像及声音。', '本次预览 ' + ticket.previewId.slice(0, 8),
  ].filter(Boolean).join('\n')
}

async function askOwner(ctx: Context, exec: ToolExecution, ticket: Ticket, signal: AbortSignal): Promise<SubmitScope> {
  const service = ctx.get('userQuestions')
  if (!exec.agent || !service || ctx.tools.checkGuards({ ...exec, name: 'ask_user_question', arguments: {} })) fail(denied)
  const { change, quote } = ticket
  const question = quote
    ? quote.label + '，预估共 ' + quote.estimateCny + ' 元。确认素材授权和这一次费用吗？'
    : '确认通过剧变官方 MCP ' + change.label + '吗？'
  const id = 'jubian-official-' + ticket.previewId
  const once = quote ? '同意这一次费用' : '同意这一次操作'
  const report = quote ? '同意费用，仅提交并汇报' : '仅提交并汇报'
  const { answers } = await service.ask({
    agent: exec.agent, signal,
    questions: [{ id, header: quote ? '剧变费用' : '剧变项目', question, detail: reviewDetails(ticket),
      options: [{ label: '不同意' }, { label: once }, { label: report }] }],
  })
  const [answer] = answers
  if (answers.length !== 1 || answer?.id !== id || answer.custom?.trim() || answer.selected.length !== 1) fail(denied)
  if (answer.selected[0] === once) return 'continue'
  if (answer.selected[0] === report) return 'report'
  fail(denied)
}

/**
 * Install one preview cache per official tool registration. A ticket is single-use, expires locally, and
 * belongs to one user message. A different tool call cannot stand in for the Host's own confirmation.
 * @param ctx - The local official tool's service scope.
 * @param home - Host-selected DSH_HOME. Schema-only registrations have no authority to write.
 * @param options - Local advisory terms. Findings do not affect the submitted fields or approvals.
 * @returns A handler for prepare and submit. No other method reaches the dispatch path.
 */
export function officialProduction(ctx: Context, home?: string, options?: PromptRiskReviewOptions): ProductionHandler {
  const scope = home && registerOfficialScope(ctx, home)
  let tickets = new WeakMap<Session, Ticket>()
  const active = new WeakSet<Session>()
  let generation = randomBytes(32).toString('hex')
  const invalidate = () => {
    tickets = new WeakMap()
    generation = randomBytes(32).toString('hex')
  }
  ctx.on('muse-account/session-changed', invalidate)
  ctx.on('credentials/record-updated', (key) => {
    if (key.startsWith('tool-jubian/official-')) invalidate()
  })
  return async (method: 'prepare' | 'submit', params: unknown, exec: ToolExecution): Promise<object> => {
    const session = exec.agent?.session
    if (!home || !scope || !session || active.has(session)) fail(denied)
    const message = scope.current(exec)
    if (!message) fail('JUBIAN_MCP_SCOPE')
    const previous = tickets.get(session)
    const parse = () => {
      if (method === 'prepare') {
        const input = proposal.safeParse(params)
        if (!input.success) fail('INVALID_ARGS')
        return prepareOfficialChange(input.data.name, input.data.args)
      }
      const input = preview.safeParse(params)
      if (!input.success || !previous || input.data.previewId !== previous.previewId || previous.validUntil <= Date.now()) fail(expired)
      return previous.change
    }
    const change = parse()
    // Consume before the first await, even if the question is declined or the connection fails.
    tickets.delete(session)
    active.add(session)
    const epoch = generation
    try {
      return await withOfficialOwner(ctx, async (key, owner, signal, revalidate) => {
        try {
          const binding = stableSha256([epoch, owner, key, session.id, message])
          const ticket = method === 'submit' ? previous : undefined
          if (method === 'submit' && ticket?.binding !== binding) fail(expired)
          const { root, digest: workspace } = await projectBinding(ctx, session, change, signal)
          if (ticket && ticket.workspace !== workspace) fail(project)
          const current = () => {
            signal.throwIfAborted()
            if (epoch !== generation || scope.current(exec) !== message) fail('JUBIAN_MCP_SCOPE')
            if (ticket && Date.now() >= ticket.validUntil) fail(expired)
          }
          const checkWorkspace = async () => {
            if ((await projectBinding(ctx, session, change, signal)).digest !== workspace) fail(project)
            current()
          }
          const mayPost = (): boolean => {
            try {
              current()
              return true
            } catch { return false }
          }
          let first = !ticket
          const read: Read = async (request) => {
            const approved = prepareOfficialRead(request.name, request.args)
            if (!first) await revalidate()
            first = false
            current()
            return await callOfficialMcp(key, approved, signal, mayPost)
          }

          current()
          const { identity, videos } = receiptScope(change)
          const lookup = (tag?: string) => videos
            ? lookupOfficialVideoBatchReceipt(home, owner, videos, tag)
            : lookupOfficialReceipt(home, owner, change.name, identity, tag)
          const visibility = (payer?: string | null) => stableSha256([owner, payer ? ['payer', payer] : ['key', stableSha256(key)]])
          // A claim survives key rotation and a spent balance. Release IDs only after verifying current access.
          if (change.paid && await lookup()) {
            const payer = await readOfficialReceiptPayer(change.args.scriptId, read)
            const prior = await lookup(visibility(payer))
            await revalidate()
            await checkWorkspace()
            return receiptSummary(change.name, prior ?? { state: 'unknown' }, true)
          }
          const cards: ReviewedShot[] = []
          const review = ticket ?? await inspect(change, read, (card) => { cards.push(card) })
          const accessTag = visibility(review.quote?.payerId)
          const existing = await lookup(accessTag)
          await checkWorkspace()
          if (existing) return receiptSummary(change.name, existing, true)
          if (!ticket) {
            const advice = cards.length ? await savedShotReview(cards, root, signal, options) : proposedPromptReview(change.args, options)
            if (cards.length) await checkWorkspace()
            const previewId = randomUUID()
            const validUntil = Date.now() + ticketLifetime
            const { quote, target } = review
            tickets.set(session, { previewId, validUntil, change, binding, workspace, target, ...(quote ? { quote } : {}) })
            return {
              ...advice, operation: change.name, previewId, validUntil, label: quote?.label ?? change.label,
              ...(quote ? { estimateCny: quote.estimateCny, basis: quote.basis, balanceCny: quote.balanceCny } : {}),
              submitted: false, spendingAuthorized: false, settlement: 'unverified', confirmation: 'host_required',
            }
          }
          const mode = await askOwner(ctx, exec, ticket, signal)
          current()
          if (mode === 'report') await scope.finish(exec, message)
          await checkWorkspace()
          let request: Wire
          if (change.paid) {
            const fresh = await inspect(change, read)
            if (fresh.target !== ticket.target || !fresh.request) fail('JUBIAN_MCP_TARGET_CHANGED')
            request = fresh.request
          } else {
            request = await buildOfficialChangeRequest(change, read, ticket.target)
          }
          if (request.name !== change.name) fail('JUBIAN_MCP_TARGET_CHANGED')
          await revalidate()
          await checkWorkspace()
          current()
          let issue: string | undefined
          const dispatch = async () => {
            try {
              await checkWorkspace()
              const data = await callOfficialMcp(key, request, signal, mayPost)
              return summarizeOfficialChange(change.name, data, change)
            } catch (error) {
              if (error instanceof OfficialMcpError) issue = error.code
              throw error
            }
          }
          const result = videos
            ? await dispatchOfficialVideoBatchOnce(home, owner, videos, signal, dispatch, accessTag)
            : await dispatchOfficialOnce(home, owner, change.name, identity, signal, dispatch, accessTag)
          return {
            ...receiptSummary(change.name, result, result.reused, issue),
            ...(ticket.quote ? { estimateCny: ticket.quote.estimateCny } : {}),
            ...(mode === 'report' ? { scope: 'submit_only', next: '仅汇报本次受理情况和未确认项，保留原单，等待用户后续指示。' } : {}),
          }
        } catch (error) {
          return redact(error, signal)
        }
      }, exec.signal)
    } finally {
      active.delete(session)
    }
  }
}
