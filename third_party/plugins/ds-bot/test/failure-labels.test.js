import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DICTIONARY } from '../src/client/i18n.js'
import { failureLabel, knownFailure } from '../src/client/diagnostics.js'

test('credential and account failures have short words, in both languages', () => {
  const labels = {
    MISSING_CREDENTIAL: 'The model has no API key',
    INVALID_CREDENTIAL: 'The API key is not in the right format',
    ACCOUNT_SIGN_IN_REQUIRED: 'The DeepSeek account needs a sign-in',
    ACCOUNT_SIGNED_OUT: 'The DeepSeek account is signed out',
    ACCOUNT_TOKEN_INVALID: 'The DeepSeek account sign-in has expired',
  }
  for (const [code, label] of Object.entries(labels)) {
    assert.equal(failureLabel(code, 'llm-deepseek: no API key for provider route'), label)
    assert.ok(Object.hasOwn(DICTIONARY.zh, label), label)
  }
})

test('every failure code has its short words in every interface language', async () => {
  const { FAILURES } = await import('../src/client/diagnostics.js')
  for (const [code, label] of Object.entries(FAILURES)) {
    for (const [lang, dictionary] of Object.entries(DICTIONARY)) {
      assert.ok(Object.hasOwn(dictionary, label), `${code} has no ${lang} words: ${label}`)
    }
  }
  assert.equal(failureLabel('MUSE_PROVIDERS_EXHAUSTED', 'All compatible Muse model providers are unavailable. Please retry later.'),
    'Every Muse model route is unavailable right now')
})

test('an unknown code has no short words, and its label falls back to the message', () => {
  assert.equal(knownFailure('SOMETHING_NEW'), undefined)
  assert.equal(knownFailure(undefined), undefined)
  assert.equal(knownFailure('toString'), undefined)
  assert.equal(failureLabel('SOMETHING_NEW', 'raw text'), 'raw text')
  assert.equal(failureLabel('SOMETHING_NEW', ''), 'SOMETHING_NEW')
})

// Muse: what a failed start sends to the administrator: the reason first, this window's facts,
// and its recent errors, the newest kept when the report would run past its cap.
test('a failed start\'s report leads with the reason and keeps the newest errors within its cap', async () => {
  const { noteClientError, clearClientErrors, startFailureReport, START_REPORT_MAX } = await import('../src/client/diagnostics.js')
  const hadWindow = 'window' in globalThis
  if (!hadWindow) globalThis.window = {}
  try {
    clearClientErrors()
    assert.match(startFailureReport('The Bot team could not start.'), /^The Bot team could not start\.\nSurface: DSH Web\n[\s\S]*Recent errors in this window:\n- none$/)
    for (let index = 0; index < 30; index += 1) noteClientError('state', new Error(`HTTP 404 ${index} ${'x'.repeat(200)}`))
    const report = startFailureReport('The Bot team could not start: state: HTTP 404')
    assert.ok(report.length <= START_REPORT_MAX)
    assert.match(report, /HTTP 404 29 /)
    assert.doesNotMatch(report, /HTTP 404 0 /)
  } finally {
    clearClientErrors()
    if (!hadWindow) delete globalThis.window
  }
})
