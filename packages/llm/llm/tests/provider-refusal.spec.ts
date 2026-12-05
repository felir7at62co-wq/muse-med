/** Content-check and size refusals read only fixed body fields and never keep the provider's text. */
import { expect, it } from 'vitest'
import { providerRefusal } from '@deepseek-ai/dsh-llm/provider-refusal'

it('names the refused part of a content check, keeping only a bounded image position', () => {
  expect(providerRefusal({ error: { code: 'content_filter', reason: 'image', image_index: 0, message: 'Secret' } }, 400))
    .toEqual({ code: 'CONTENT_FILTER', message: 'Provider content check refused the request (image 1)' })
  expect(providerRefusal({ error: { code: 'content_filter', reason: 'text' } }, 400)?.message)
    .toBe('Provider content check refused the request (text)')
  expect(providerRefusal({ error: { code: 'content_filter', reason: 'image', image_index: -1 } }, 400)?.message)
    .toBe('Provider content check refused the request (image)')
  expect(providerRefusal({ error: { code: 'content_filter', reason: 'Secret', image_index: 2 } }, 400)?.message)
    .toBe('Provider content check refused the request')
  expect(providerRefusal({ error: { code: 'invalid_request_error', reason: 'content_risk' } }, 400)?.code).toBe('CONTENT_FILTER')
})

it('reads a size refusal from HTTP 413 or its code at any status, stating the limit or the refused size', () => {
  expect(providerRefusal({ error: { code: 'payload_too_large', request_bytes: 8100000, message: 'Secret' } }, 400))
    .toEqual({ code: 'REQUEST_TOO_LARGE', message: 'Provider refused the request as too large (request 8100000 bytes)' })
  expect(providerRefusal({ error: { code: 'payload_too_large', limit_bytes: 2048 } }, 413))
    .toEqual({ code: 'REQUEST_TOO_LARGE', message: 'Provider refused the request as too large (limit 2048 bytes)' })
  expect(providerRefusal('<html>413</html>', 413))
    .toEqual({ code: 'REQUEST_TOO_LARGE', message: 'Provider refused the request as too large' })
  expect(providerRefusal({ error: { code: 'payload_too_large', limit_bytes: '2048' } }, 400)?.message)
    .toBe('Provider refused the request as too large')
})

it('ignores other refusals', () => {
  expect(providerRefusal({ error: { code: 'invalid_request_error', reason: 'image' } }, 400)).toBeUndefined()
  expect(providerRefusal({ error: { message: 'content_filter' } }, 400)).toBeUndefined()
  expect(providerRefusal(null, 500)).toBeUndefined()
})
