/**
 * Default summarization call, its transient retries under the summary route's
 * retry policy, and durable checkpoint framing.
 *
 * @module @deepseek-ai/dsh-compaction-basic/summarizer
 */

import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { contentHasImage, BlockAssembler, LlmError, createUserMessage } from '@deepseek-ai/dsh-llm'
import { deepFreeze } from '@deepseek-ai/dsh-util-values'
import type {
  ContentBlock, FinishReason, GenerateOptions, Message, RequestMessage, TokenUsage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionSeq } from '@deepseek-ai/dsh-session'
import type { TokenSurfaceNode } from '@deepseek-ai/dsh-token-meter'

interface SummaryConfig {
  readonly adaptiveBudget: boolean
  readonly thresholdRatio: number
  readonly headroomTokens: number
  readonly summarizationProvider: string
  readonly summarizationModel: string
  readonly maxTokens: number
}

/**
 * Local refusal before dispatch. A pressure pass can leave the first message
 * that exceeds the summary model's window and its complete tail verbatim.
 */
export class SummaryWindowError extends Error {
  constructor(message: string, readonly firstExcludedSeq: SessionSeq | undefined) {
    super(message)
  }
}

/** Output capacity after the replayed prefix and adaptive summary headroom. */
function summaryOutputCapacity(config: SummaryConfig, available: number, seq?: SessionSeq): number {
  if (available <= 0) throw new SummaryWindowError('estimated summary input exceeds the summary model context window', seq)
  const headroom = config.headroomTokens >= available ? Math.floor(available * config.thresholdRatio) : config.headroomTokens
  if (config.headroomTokens > 0 && headroom === 0) {
    throw new SummaryWindowError('estimated summary input leaves no safety headroom', seq)
  }
  return available - headroom
}

/** Tags wrapping the structured summary inside the landed checkpoint node. */
const SUMMARY_OPEN_TAG = '<compacted-summary>'
const SUMMARY_CLOSE_TAG = '</compacted-summary>'

/**
 * The summarization directive, delivered as the FINAL user message after the
 * replayed conversation rather than as a distinct summarizer system prompt.
 * Keeping the conversation's own system prompt, tools, and message prefix in
 * front of it makes the auxiliary call a genuine prefix of the last routed
 * request, so the provider's KV cache is reused instead of invalidated.
 */
const COMPACTION_INSTRUCTION = [
  'You are now acting as a compaction engine for this AI coding assistant. Condense the conversation ABOVE into a structured checkpoint that lets another model resume the work with no loss of essential context.',
  '',
  'Output EXACTLY the Markdown structure below: keep every section, in order. Use terse bullets, not prose paragraphs. Write "(none)" for an empty section — never drop a section.',
  '',
  '## Primary Request and Intent',
  "- [the user's original and evolving goals; quote verbatim where the exact wording matters]",
  '',
  '## Key Technical Concepts',
  '- [technologies, frameworks, patterns, and conventions in play]',
  '',
  '## Files and Code',
  '- [exact path: why it matters, key changes or snippets]',
  '',
  '## Errors and Fixes',
  '- [error: how it was resolved, plus any related user feedback]',
  '',
  '## Pending Jobs',
  '- [every requested item not yet completed or verified; delegated items with exact scope, owner, identifiers, progress, pending replies, output locations, and completion checks]',
  '',
  '## Current Work',
  '- [precisely what was in progress at this checkpoint]',
  '',
  '## Next Step',
  '- [the single next action toward the unfinished objective, incorporating the latest steering, or "(none)" only when nothing remains]',
  '',
  '## Critical Context',
  '- [decisions and their rationale, constraints, user preferences, open questions, data needed to continue]',
  '',
  'Rules:',
  '- Write concise English engineering prose. Preserve exact file paths, commands, error strings, identifiers, numeric values, function signatures, and syntax fragments.',
  '- Capture user feedback and explicit instructions faithfully, especially corrections.',
  '- Preserve the full unfinished objective across status questions and corrections unless the user explicitly cancels or replaces it. Distinguish requested scope, assigned scope, reported progress, and verified completion; a finished turn, idle agent, or partial reply does not establish task completion.',
  '- Preserve the existing todo and active goal state when present, including unfinished items and the next continuation. Treat current files, tool results, and durable session state as evidence to check before repeating work; do not invent completion or perform pending work in this summary.',
  '- Do NOT mention this summarization request or that the context was compacted.',
  '- Output only the checkpoint text: do not call any tool or take any other action.',
  `- If the conversation already contains a ${SUMMARY_OPEN_TAG} block, it is a PRIOR checkpoint. Do not copy it forward verbatim: preserve still-true facts, drop stale ones, and merge newer information into a single consolidated summary under the same structure.`,
].join('\n')

/** Framing that makes the replacement user message established context. */
const CHECKPOINT_PREAMBLE =
  'This is an automatically generated checkpoint condensing an earlier span of the conversation to free up context. Treat the captured context as established background and build on it without restating it. Continue the task directly from the messages that follow, without acknowledging this checkpoint.'

/**
 * The replayed conversation surface the summarizer condenses. Reproducing the
 * last routed request's system prompt, tools, and leading messages verbatim
 * lets the auxiliary call reuse the provider's warm prefix cache; the trailing
 * compaction instruction is then the only novel input.
 */
export interface SummarizationInput {
  /** The conversation's tool schemas, reused for prefix-cache alignment; absent when the request carried none. */
  readonly tools?: readonly ToolSchema[]
  /** The derived system head, when present, followed by the shadowed region in surface order. */
  readonly messages: readonly Message[]
}

/** Safe summary content plus the exact auxiliary call envelope recorded with it. */
export type SummaryResult = {
  summary: ContentBlock[]
  provider: string
  model: string
  maxTokens?: number
  /** Provider-reported usage for this summarization request. */
  usage?: TokenUsage
} & (
  | {
    /** Complete provider output before the text-only summary projection. */
    rawOutput: ContentBlock[]
    /** Identifies the successful call through this context's `ctx.llm.stream()` that produced `rawOutput`. */
    llmStreamCall: true
  }
  | {
    /** Optional complete output from an unmarked template, remote, or other summarizer. */
    rawOutput?: ContentBlock[]
    /** An unmarked result does not identify a call through this context's LLM seam. */
    llmStreamCall?: never
  }
)

/**
 * Run the default cache-reusing `ctx.llm.stream()` summarization call: replay
 * the conversation prefix, then append the compaction instruction as the final
 * user message so the provider's warm prefix cache is reused. A terminal
 * `error` finish whose code the summary route's normal-mode retry policy lists
 * re-sends the identical request after that policy's backoff, up to its retry
 * count; failed attempts' output is discarded.
 * @param ctx - context providing the LLM service.
 * @param config - resolved backend configuration.
 * @param input - replayed conversation prefix (system, tools, and leading messages) to condense.
 * @param agent - supplies routed-model history, fallback model, and session id.
 * @param signal - optional cancellation forwarded to the adapter and the retry wait.
 * @returns safe text-only summary blocks and the exact call envelope and output.
 */
export async function summarizeWithLlm(
  ctx: Context,
  config: SummaryConfig,
  input: SummarizationInput,
  agent: Agent,
  signal?: AbortSignal,
): Promise<SummaryResult> {
  const latest = agent.session.requestHeader()?.config
  const configured = config.summarizationProvider.length === 0
    ? undefined
    : { provider: config.summarizationProvider, model: config.summarizationModel }
  const agentTarget = agent.model.current()
  const target = configured ?? latest ?? agentTarget
  if (target === undefined) {
    throw new Error(
      'no provider/model available for summarization: set both BasicCompactionConfig summarization fields, route one request, or select an Agent model',
    )
  }

  let maxTokens = config.maxTokens
  if (config.adaptiveBudget) {
    const info = await ctx.llm.resolveModelInfo(target.provider, target.model, signal)
    signal?.throwIfAborted()
    // The adapter default is not a provider hard limit, but is a conservative cap.
    if (info.defaultMaxTokens !== undefined) maxTokens = Math.min(maxTokens, info.defaultMaxTokens)
    if (info.context !== undefined) {
      const meter = ctx.tokenMeter
      const current = meter.measure(agent.session)
      const prices = new Map<Message['id'], TokenSurfaceNode>()
      for (const node of current.nodes) {
        // Existing Session history read; migration deferred.
        // oxlint-disable-next-line typescript/no-deprecated
        const event = agent.session.eventAt(node.seq)
        if (event === undefined) continue
        const message = agent.session.deriveEventMessage(event)
        if (message !== null) prices.set(message.id, node)
      }
      const instruction = createUserMessage({
        content: [{ type: 'text', text: COMPACTION_INSTRUCTION }], source: { kind: 'user' },
      })
      const tools = input.tools === undefined || input.tools.length === 0 ? 0 : meter.estimateMessage(createUserMessage({
        content: [{ type: 'text', text: JSON.stringify(input.tools) }], source: { kind: 'user' },
      }))
      let available = info.context.contextWindow - tools - meter.estimateMessage(instruction)
      let outputCapacity = summaryOutputCapacity(config, available)
      for (const message of input.messages) {
        const node = prices.get(message.id)
        available -= node === undefined ? meter.estimateMessage(message) : Math.max(node.tokens, node.heuristicTokens)
        outputCapacity = summaryOutputCapacity(config, available, node?.seq)
      }
      maxTokens = Math.min(maxTokens, outputCapacity)
    }
  }

  const messages: RequestMessage[] = [
    ...input.messages,
    deepFreeze({
      role: 'user',
      content: [{ type: 'text', text: COMPACTION_INSTRUCTION }],
    }),
  ]
  const options: GenerateOptions = {
    provider: target.provider,
    model: target.model,
    messages,
    toolHistory: agent.session.toolHistory(),
    ...input.tools === undefined ? {} : { tools: [...input.tools] },
    maxTokens,
    sessionId: agent.session.id,
    purpose: 'compaction',
    ...signal === undefined ? {} : { signal },
  }
  let assembler = await streamSummary(ctx, options)
  for (let retry = 1; ; retry++) {
    const scheduled = summaryRetry(ctx, options.provider, assembler.finish, retry)
    if (scheduled === undefined) break
    ctx.logger.warn(`compaction summary request to ${options.provider} failed with ${scheduled.code};`
      + ` retry ${retry} of ${scheduled.maxRetries} after ${Math.round(scheduled.delayMs)} ms`)
    await sleep(scheduled.delayMs, undefined, signal === undefined ? {} : { signal })
      .catch((_aborted: unknown) => { /* The wait rejects only on abort; the signal's own reason is thrown next. */ })
    signal?.throwIfAborted()
    assembler = await streamSummary(ctx, options)
  }
  const error = finishError(assembler.finish)
  if (error !== undefined) throw error

  const rawOutput = assembler.blocks()
  const summary = summaryText(rawOutput)
  if (!summary.some(block => block.text.trim().length > 0)) {
    throw new Error('summarization produced no text summary content')
  }
  return {
    summary,
    rawOutput,
    llmStreamCall: true,
    provider: options.provider,
    model: options.model,
    maxTokens,
    ...(assembler.usage === undefined ? {} : { usage: assembler.usage }),
  }
}

/** Drain one summarization call into a fresh assembler. */
async function streamSummary(ctx: Context, options: GenerateOptions): Promise<BlockAssembler> {
  const assembler = new BlockAssembler()
  for await (const chunk of ctx.llm.stream(options)) assembler.push(chunk)
  return assembler
}

/** One scheduled summary retry under the route's normal-mode policy. */
interface ScheduledSummaryRetry {
  readonly delayMs: number
  readonly code: string
  readonly maxRetries: number
}

/**
 * Decide whether a finished summary attempt is retried, mirroring dsh-llm-retry's
 * normal mode. Always-mode policies, non-error finishes, and withdrawn routes stop.
 */
function summaryRetry(ctx: Context, provider: string, finish: FinishReason, retry: number): ScheduledSummaryRetry | undefined {
  if (finish.kind !== 'error') return undefined
  // A withdrawn route has no policy; the original failure is reported instead.
  if (!ctx.llm.listProviders().some(route => route.id === provider)) return undefined
  const policy = ctx.llm.providerRetryPolicy(provider)
  if (policy.mode !== 'normal' || retry > policy.maxRetries) return undefined
  const { failure } = finish
  if (!policy.retryableCodes.includes(failure.code)) return undefined
  const requested = failure.providerRetryAfterMs
  let delayMs: number
  if (requested !== undefined && Number.isFinite(requested) && requested > 0) {
    if (requested > policy.maxDelayMs) return undefined
    delayMs = requested
  } else {
    const exponential = Math.min(policy.initialDelayMs * 2 ** Math.min(retry - 1, 1024), policy.maxDelayMs)
    const jitter = 1 - policy.jitterRatio + 2 * policy.jitterRatio * Math.random()
    delayMs = Math.min(exponential * jitter, policy.maxDelayMs)
  }
  return { delayMs, code: failure.code, maxRetries: policy.maxRetries }
}

/**
 * Wrap raw summary blocks in the durable checkpoint framing.
 * @param summary - safe text-only model output.
 * @returns content for the synthesized replacement user message.
 */
export function frameSummary(summary: readonly ContentBlock[]): ContentBlock[] {
  return [
    { type: 'text', text: `${CHECKPOINT_PREAMBLE}\n\n${SUMMARY_OPEN_TAG}` },
    ...summary,
    { type: 'text', text: SUMMARY_CLOSE_TAG },
  ]
}

/** Map a terminal summarization finish to its fail-closed error. */
function finishError(finish: FinishReason): Error | undefined {
  switch (finish.kind) {
    case 'error':
    case 'aborted': {
      return LlmError.fromFailure(finish.failure)
    }
    case 'max-tokens': {
      const error = new Error('summarization truncated at the token cap (incomplete checkpoint)') as Error & { code?: string }
      error.code = 'MAX_TOKENS'
      return error
    }
    default:
      return undefined
  }
}

/** Reject visual output and keep only text before synthesizing a user message. */
function summaryText(
  blocks: readonly ContentBlock[],
): Array<Extract<ContentBlock, { type: 'text' }>> {
  if (contentHasImage(blocks)) {
    throw new LlmError('compaction summary cannot contain image output', 'UNSUPPORTED_CONTENT')
  }
  return blocks.filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
}
