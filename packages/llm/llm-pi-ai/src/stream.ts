/**
 * pi-ai assistant event translation into the Harness streaming protocol.
 *
 * pi-ai tool-call arguments are parsed objects while the Harness keeps their
 * raw JSON representation. pi-ai also reports failures as terminal stream
 * events, which this module maps into Harness finish chunks.
 *
 * @module dsh-llm-pi-ai/stream
 */

import { brandString } from '@deepseek-ai/dsh-brand'
import { CONTEXT_WINDOW_EXCEEDED_CODE, EMPTY_RESPONSE_CODE, isContextWindowExceededError, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, FinishReason, LlmFailure, ProviderRefusal, StreamChunk, TokenUsage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import type { AssistantMessage, AssistantMessageEvent, Usage as PiUsage } from '@earendil-works/pi-ai'
import { toPiReplayState } from './replay.ts'

/**
 * Map pi-ai usage (reasoning folded into output by pi-ai).
 * @param usage - cumulative usage from the terminal pi-ai event.
 * @returns harness counts with pi-ai's exact total; cache fields appear only
 *   when non-zero (pi-ai reports zeros, not absence).
 */
export function mapUsage(usage: PiUsage): TokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    totalTokens: usage.totalTokens,
    ...usage.cacheRead > 0 ? { cacheReadTokens: usage.cacheRead } : {},
    ...usage.cacheWrite > 0 ? { cacheWriteTokens: usage.cacheWrite } : {},
  }
}

/**
 * Credential check the Muse gateway named when it refused a request.
 *
 * The gateway answers a refused supplier credential, a missing route configuration and an
 * ended sign-in with the same HTTP status for the first two, so it names which one it was in
 * `x-muse-auth`. Any other value is ignored.
 */
export type ProviderAuthReason = 'upstream' | 'missing' | 'session'

/** Structured non-success response facts captured at the HTTP boundary, before pi-ai flattens its SDK error into text. */
export interface ProviderResponseFacts extends Pick<LlmFailure, 'status' | 'providerRetryAfterMs' | 'requestId'> {
  /** Which credential check the gateway named, when it named one; never persisted with the failure. */
  readonly authReason?: ProviderAuthReason
  /**
   * The undici or Node code of a connection that never produced a response, such as `UND_ERR_CONNECT_TIMEOUT`;
   * it classifies the failure as `TRANSPORT` and is appended to its message instead of persisting as a field.
   */
  readonly transportCode?: string
  /** A content-check or request-size refusal named by the error body; its code and fixed message replace pi-ai's text. */
  readonly refusal?: ProviderRefusal
}

// pi-ai's SDK-backed providers render an HTTP failure as `<status> <body>`
// (Anthropic and OpenAI SDK `APIError`, pi-messages `<status> <statusText>: …`).
// The body can quote another hop's status, such as a gateway 500 that embeds its
// upstream's 401, so when a message leads with a status the status rules read
// only that status; other wordings scan the whole message.
const LEADING_HTTP_STATUS = /^[45]\d\d\b/

// XXX(pi-ai upstream): pi-ai flattens the caught error to `error.message`
// (api/anthropic-messages.js: `errorMessage = error instanceof Error ?
// error.message : JSON.stringify(error)`), discarding the original Error and its
// `cause` chain before it reaches us. undici carries the actionable transport
// detail on `cause` (e.g. `SocketError: other side closed`) but hands the fetch
// wrapper a bare `terminated`, so transport failures still require matching
// terse words here. HTTP response facts are captured before this conversion; if
// pi-ai forwards the original Error, classify transport on `code`/`cause` instead.
function classifyPiAiError(message: string, status?: number, authReason?: ProviderAuthReason,
  transportCode?: string): BuiltinLlmFailureCode {
  // These are SDK-owned terminal protocol labels, not provider prose.
  if (message === 'Provider finish_reason: content_filter') return 'CONTENT_FILTER'
  if (message === 'Provider finish_reason: network_error') return 'TRANSPORT'
  // The OpenAI SDK reports a body that ends inside an SSE event, before any
  // finish reason, with this fixed text; the response is truncated like one
  // that ends between events.
  if (message === 'Error reading response: malformed server-sent event JSON.') return 'TRANSPORT'
  // A request whose connection never opened got no response at all: the SDK's `Request timed out` for an undici
  // connect timeout is a connection failure, not a slow model.
  if (transportCode !== undefined) return 'TRANSPORT'
  // A gateway that names the failed credential check outranks the status: a refused supplier key,
  // an ended sign-in and an unconfigured route are three different things to fix, and the first
  // two share an HTTP status.
  if (authReason === 'upstream') return 'AUTH'
  if (authReason === 'session') return 'MISSING_CREDENTIAL'
  if (authReason === 'missing') return 'INVALID_CONFIG'
  // Prefer the response boundary over provider prose. Quota wording remains a
  // deliberate refinement of HTTP 429 because resending it cannot recover.
  if (status === 401 || status === 403) return 'AUTH'
  if (status === 429) return isQuotaExceededError(message) ? QUOTA_EXCEEDED_CODE : 'RATE_LIMIT'
  if (status !== undefined && status >= 500 && status <= 599) return 'SERVER'
  if (status === 402) return QUOTA_EXCEEDED_CODE
  if (status === 413) return 'REQUEST_TOO_LARGE'
  if (status === 400) return 'INVALID_REQUEST'
  const statusSource = LEADING_HTTP_STATUS.exec(message)?.[0] ?? message
  if (/\b(?:401|403)\b/.test(statusSource)) return 'AUTH'
  if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE
  if (/\b429\b/.test(statusSource) || /rate.?limit/i.test(message)) return 'RATE_LIMIT'
  // A rejected request body (gateway or provider size cap): resending the
  // same request cannot succeed, so it is not transient.
  if (/\b413\b/.test(statusSource) || /failed to buffer the request body:\s*length limit exceeded|payload too large|request body too large/i.test(message)) return 'REQUEST_TOO_LARGE'
  if (/\b400\b/.test(statusSource) || /invalid.?request/i.test(message)) return 'INVALID_REQUEST'
  if (/\b5\d\d\b/.test(statusSource)) return 'SERVER'
  if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return 'TIMEOUT'
  // A stream truncated before the provider's terminal event: each pi-ai provider
  // throws its own wording when the wire closes mid-response without a terminal
  // event (`… stream ended before message_stop`, `… before a terminal response
  // event`, `… ended without a terminal event`, `Stream ended without
  // finish_reason`). The connection dropped mid-response, so this is a transport
  // truncation, not a model-level error.
  if (/stream ended (?:before|without)\b/i.test(message)) return 'TRANSPORT'
  if (/\b(?:network|connection|socket|fetch)\b|\bECONN[A-Z]+\b/i.test(message)
    || /\b(?:other side closed|HTTP2 request did not get a response|WebSocket closed unexpectedly)\b/i.test(message)
    // undici renders a mid-stream socket drop as a bare `terminated` (its
    // `cause` — the real SocketError — was flattened away upstream); Node's
    // stream layer says `Premature close`.
    || /\bterminated\b|premature close/i.test(message)) {
    return 'TRANSPORT'
  }
  return 'PI_AI_ERROR'
}

/**
 * Map a terminal pi-ai event to the harness finish reason.
 * @param message - the assistant message carried by the `done` or `error` event.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param providerFailure - structured non-success response facts captured at
 *   the HTTP boundary, when the Host opted into them.
 * @returns the mapped harness reason. Recognized error text, empty `stop` usage
 *   above `contextWindow`, and zero-output `length` usage that fills the window
 *   map to `CONTEXT_WINDOW_EXCEEDED`. A nonempty successful `stop` is preserved
 *   even when reported usage exceeds the local catalog capacity. An otherwise
 *   empty `stop` maps to `EMPTY_RESPONSE`, while terminal `pending` and `deferred` states map
 *   to non-retryable `PI_AI_ERROR` failures.
 */
export function mapStopReason(
  message: AssistantMessage,
  contextWindow?: number,
  providerFailure?: ProviderResponseFacts,
): FinishReason {
  const { authReason, transportCode, refusal, ...retained } = providerFailure ?? {}
  // A content check refuses whatever the request says; overflow wording in it must not start compaction.
  if (message.stopReason === 'error' && refusal?.code === 'CONTENT_FILTER') {
    return { kind: 'error', failure: { message: refusal.message, code: refusal.code, ...retained } }
  }
  const piAiOverflow = (message.stopReason !== 'stop' || message.content.length === 0)
    && isContextOverflow(message, contextWindow)
  const harnessOverflow = message.stopReason === 'error'
    && message.errorMessage !== undefined
    && isContextWindowExceededError(message.errorMessage)
  if (piAiOverflow || harnessOverflow) {
    return {
      kind: 'error',
      failure: {
        message: message.errorMessage ?? `pi-ai detected context overflow for model "${message.model}"`,
        code: CONTEXT_WINDOW_EXCEEDED_CODE,
        ...retained,
      },
    }
  }

  switch (message.stopReason) {
    case 'stop':
      // A terminal stop that produced no content blocks is a degenerate
      // provider completion, not a successful (empty) assistant message.
      if (message.content.length === 0) {
        return {
          kind: 'error',
          failure: {
            message: `model "${message.model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
          },
        }
      }
      return { kind: 'stop' }
    case 'length': return { kind: 'max-tokens' }
    case 'toolUse': return { kind: 'tool-calls' }
    case 'pending': return {
      kind: 'error',
      failure: { message: `pi-ai stream for model "${message.model}" ended pending`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'deferred': return {
      kind: 'error',
      failure: { message: `pi-ai deferred response for model "${message.model}" is not supported`, code: 'PI_AI_ERROR' satisfies BuiltinLlmFailureCode },
    }
    case 'aborted': return {
      kind: 'aborted',
      failure: { message: message.errorMessage ?? 'pi-ai stream aborted', code: 'ABORTED' satisfies BuiltinLlmFailureCode },
    }
    case 'error': {
      if (refusal !== undefined) return { kind: 'error', failure: { message: refusal.message, code: refusal.code, ...retained } }
      const text = message.errorMessage ?? 'pi-ai stream error'
      return {
        kind: 'error',
        failure: { message: transportCode === undefined ? text : `${text} [${transportCode}]`,
          code: classifyPiAiError(text, retained.status, authReason, transportCode), ...retained },
      }
    }
  }
}

/**
 * Translate the pi-ai event stream into StreamChunks. pi-ai never throws
 * mid-stream — failures arrive as `error` events, which become error/aborted
 * `finish` chunks (the harness protocol's other error-delivery style).
 * @param events - one assistant turn's pi-ai event stream.
 * @param contextWindow - resolved catalog capacity for usage-based overflow detection.
 * @param callerSignal - caller cancellation state; an aborted caller makes any
 *   in-band terminal error an aborted finish.
 * @param requestedModel - request model identity recorded for durable replay.
 * @param providerFailure - structured non-success response facts captured
 *   before pi-ai flattens its SDK error into text.
 * @param prefixDigest - request-context digest recorded for durable replay.
 * @returns the harness chunks, ending with `usage` then `finish`; throws
 *   `LlmError` (`STREAM_CLOSED`) if the source ends without a terminal event, or
 *   `INVALID_TOOL_ARGUMENTS` when completed tool arguments are invalid. Length-limited
 *   output retains its terminal reason so the assembler can discard incomplete calls.
 */
export async function* toStreamChunks(
  events: AsyncIterable<AssistantMessageEvent>,
  contextWindow?: number,
  callerSignal?: AbortSignal,
  requestedModel?: string,
  providerFailure?: () => ProviderResponseFacts | undefined,
  prefixDigest?: string,
): AsyncGenerator<StreamChunk> {
  // pi-ai contentIndex ↔ our block index map 1:1 (both count blocks from 0
  // in stream order), but we track ids per index for tool calls.
  const toolIds = new Map<number, { id: string; name: string }>()
  let argumentsError: string | undefined

  for await (const event of events) {
    switch (event.type) {
      case 'start':
        break
      case 'text_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'text' }
        break
      case 'text_delta':
        yield { type: 'text-delta', index: event.contentIndex, text: event.delta }
        break
      case 'text_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'text', text: event.content } }
        break
      case 'thinking_start':
        yield { type: 'block-start', index: event.contentIndex, blockType: 'reasoning' }
        break
      case 'thinking_delta':
        yield { type: 'reasoning-delta', index: event.contentIndex, text: event.delta }
        break
      case 'thinking_end':
        yield { type: 'block-end', index: event.contentIndex, block: { type: 'reasoning', text: event.content } }
        break
      case 'toolcall_start': {
        // The id/name live on the partial's content at this index.
        const partial = event.partial.content[event.contentIndex]
        const id = partial?.type === 'toolCall' ? partial.id : ''
        const name = partial?.type === 'toolCall' ? partial.name : ''
        toolIds.set(event.contentIndex, { id, name })
        yield { type: 'block-start', index: event.contentIndex, blockType: 'tool-call' }
        break
      }
      case 'toolcall_delta': {
        const known = toolIds.get(event.contentIndex)
        yield {
          type: 'tool-call-delta',
          index: event.contentIndex,
          id: brandString<ToolCallId>(known?.id ?? ''),
          ...known?.name !== undefined && known.name.length > 0 ? { name: known.name } : {},
          argumentsDelta: event.delta,
        }
        break
      }
      case 'toolcall_end':
        if (event.toolCall.argumentsError !== undefined) {
          argumentsError ??= `Tool call "${event.toolCall.name}": ${event.toolCall.argumentsError}`
          break
        }
        yield {
          type: 'block-end',
          index: event.contentIndex,
          block: {
            type: 'tool-call',
            id: brandString<ToolCallId>(event.toolCall.id),
            name: event.toolCall.name,
            // pi-ai hands back the PARSED arguments; the harness vocabulary
            // keeps the raw string.
            arguments: JSON.stringify(event.toolCall.arguments),
          },
        }
        break
      case 'done':
        yield { type: 'usage', usage: mapUsage(event.message.usage) }
        if (argumentsError !== undefined && event.message.stopReason !== 'length') {
          throw new LlmError(argumentsError, 'INVALID_TOOL_ARGUMENTS')
        }
        yield {
          type: 'finish',
          reason: mapStopReason(event.message, contextWindow, providerFailure?.()),
          replayState: toPiReplayState(event.message, requestedModel, prefixDigest),
        }
        return
      case 'error':
        // In-stream error delivery (pi-ai's style) → error finish chunk
        // (the harness's other sanctioned error path besides throwing).
        yield { type: 'usage', usage: mapUsage(event.error.usage) }
        yield {
          type: 'finish',
          reason: mapStopReason(
            callerSignal?.aborted ? { ...event.error, stopReason: 'aborted' } : event.error,
            contextWindow,
            providerFailure?.(),
          ),
        }
        return
      // no default: AssistantMessageEvent is pi-ai's closed union; a new
      // event type should fail compilation here via tsc's exhaustiveness
      // when one is added (switch covers all current variants).
    }
  }
  throw new LlmError('pi-ai event stream ended without done/error', 'STREAM_CLOSED')
}
