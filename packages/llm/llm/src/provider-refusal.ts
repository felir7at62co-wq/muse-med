/**
 * Content-check and request-size refusals read from a provider error body. The
 * message is built here and holds no provider text.
 * @module @deepseek-ai/dsh-llm/provider-refusal
 */

import type { ProviderRefusal } from './error.ts'

const REFUSED_PARTS = new Set(['image', 'text', 'input'])

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined
}

function byteSize(value: unknown): number | undefined {
  return boundedInteger(value, 1, Number.MAX_SAFE_INTEGER)
}

/**
 * Read a content-check or request-size refusal from a decoded error body. Recognises
 * `error.code: 'content_filter'` (with `reason` `image`, `text` or `input` and the supplier's
 * 0-based `image_index`), an `invalid_request_error` whose `reason` is `content_risk`, and
 * `error.code: 'payload_too_large'` at any status (with `limit_bytes` or `request_bytes`) or a bare
 * HTTP 413. Anthropic's `request_too_large` names a context overflow, which compaction can recover,
 * so it is not read here.
 * @param raw - decoded response body; any other shape is ignored.
 * @param status - HTTP status of the response.
 * @returns the refusal, or undefined when the body and status name neither.
 */
export function providerRefusal(raw: unknown, status: number | undefined): ProviderRefusal | undefined {
  const envelope = typeof raw === 'object' && raw !== null ? raw as Record<string, unknown> : {}
  const error = typeof envelope.error === 'object' && envelope.error !== null ? envelope.error as Record<string, unknown> : {}
  if (error.code === 'content_filter' || (error.code === 'invalid_request_error' && error.reason === 'content_risk')) {
    const part = typeof error.reason === 'string' && REFUSED_PARTS.has(error.reason) ? error.reason : undefined
    const index = part === 'image' ? boundedInteger(error.image_index, 0, 9998) : undefined
    const image = index === undefined ? undefined : index + 1
    const named = image !== undefined ? ` (image ${image})` : part === undefined ? '' : ` (${part})`
    return { code: 'CONTENT_FILTER', message: `Provider content check refused the request${named}` }
  }
  if (status === 413 || error.code === 'payload_too_large') {
    const limit = byteSize(error.limit_bytes)
    const request = byteSize(error.request_bytes)
    const stated = limit !== undefined ? ` (limit ${limit} bytes)` : request !== undefined ? ` (request ${request} bytes)` : ''
    return { code: 'REQUEST_TOO_LARGE', message: `Provider refused the request as too large${stated}` }
  }
  return undefined
}
