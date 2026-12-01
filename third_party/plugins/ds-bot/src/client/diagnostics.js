// What went wrong in this browser, for Settings → Feedback and the report it builds.
// Calls whose failures the interface swallows (polls, previews) still land here.
import { t, language } from './i18n.js'

const MAX = 30
// The same failure again within this window bumps a count instead of a new line.
const REPEAT_MS = 5 * 60 * 1000
const entries = []
// An API failure is noted where it happens; the menu or form that shows it must not add it again.
const noted = new WeakSet()
export const markNoted = (error) => {
  if (error !== null && typeof error === 'object') noted.add(error)
  return error
}

export function noteClientError(where, error) {
  if (error !== null && typeof error === 'object') {
    if (noted.has(error)) return
    noted.add(error)
  }
  const message = String(error?.message ?? error ?? 'error').slice(0, 300)
  const code = typeof error?.code === 'string' ? error.code : undefined
  const text = `${where}: ${message}`
  const now = Date.now()
  const last = entries.at(-1)
  if (last && last.text === text && now - last.time < REPEAT_MS) {
    last.time = now
    last.count = (last.count ?? 1) + 1
    return
  }
  entries.push({ time: now, level: 'error', text, ...(code ? { code } : {}) })
  if (entries.length > MAX) entries.splice(0, entries.length - MAX)
}

// A catch handler that keeps the failure without bothering the user.
export const quietly = where => error => noteClientError(where, error)

export const clearClientErrors = () => { entries.length = 0 }

export const clientErrors = () => entries.map(entry => (entry.count > 1 ? { ...entry, text: `${entry.text} (×${entry.count})` } : { ...entry }))

// Muse: what a failed start sends to the administrator: the reason, this window's facts and
// its recent errors, newest kept when it runs long. The account plugin redacts keys, tokens
// and cookies on the way and attaches the account.
export const START_REPORT_MAX = 4000
/** Where a failed start keeps the request its first press froze. */
export const START_REPORT_KEY = 'ds-bot:start-report'

const windowStorage = (name) => {
  try {
    return typeof window === 'undefined' ? undefined : window[name]
  } catch {
    // A page that may not use storage keeps no report: each press freezes a new one.
    return undefined
  }
}

/**
 * The storage one failed start keeps its report in: this window's session storage. It
 * outlasts a layout change and a reload; a new window starts the next failure afresh, and a
 * start that works ends it (`forgetStartReport`).
 * @returns the window's session storage, or undefined where the page has none
 */
export const startReportStorage = () => windowStorage('sessionStorage')

/**
 * Read the request a failed start's first press froze, so pressing again sends the same one.
 * The whole request is frozen: the text carries this window's error log and the inbox files
 * the report under a conversation, both of which change while a start keeps failing, and the
 * inbox refuses one request id with two different bodies.
 * @param storage - the window's session storage, or undefined where the page has none
 * @returns the frozen request and whether the inbox took it, or null when nothing was frozen
 */
export function keptStartReport(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(START_REPORT_KEY) ?? 'null')
    if (saved === null || typeof saved !== 'object' || typeof saved.text !== 'string' || typeof saved.requestId !== 'string' || typeof saved.sessionId !== 'string') return null
    return { requestId: saved.requestId, text: saved.text, sessionId: saved.sessionId, sent: saved.sent === true }
  } catch {
    return null
  }
}

/**
 * Freeze a failed start's request before its first send, so a later press sends it again.
 * @param storage - the window's session storage, or undefined where the page has none
 * @param report - the id every press sends under, the text and the conversation as they
 *   stood at the first press, and whether the inbox already took it
 * @returns the frozen request
 */
export function keepStartReport(storage, { requestId, text, sessionId, sent = false }) {
  const kept = { requestId, text, sessionId, sent }
  try {
    storage?.setItem(START_REPORT_KEY, JSON.stringify(kept))
  } catch {
    // A page without storage still sends once: the press after it builds a new report.
  }
  return kept
}

/**
 * End a failed start's report once the team answers: the next failure freezes its own.
 * @param storage - the storage that may hold one, or undefined where the page has none
 */
export function forgetStartReport(storage) {
  try {
    storage?.removeItem(START_REPORT_KEY)
  } catch {
    // Storage that refuses the removal refused the write too, so it holds no report.
  }
}

/** Remove the report an earlier version kept in local storage, where it outlived its failure. */
export const forgetLocalStartReport = () => forgetStartReport(windowStorage('localStorage'))

/**
 * Follow one window's start, so the first answer from the team after a failure ends that
 * failure's report and the next failure freezes its own. A window starts as failing: a
 * failure before a reload may have left its report behind.
 * @param storage - the window's session storage, or undefined where the page has none
 * @returns `failed` for a start that failed, `answered` for an answer from the team
 */
export function startFailures(storage) {
  let failing = true
  return {
    failed: () => { failing = true },
    answered: () => {
      if (!failing) return
      failing = false
      forgetStartReport(storage)
    },
  }
}

export function startFailureReport(reason) {
  const facts = clientFacts()
  const head = [reason, `Surface: ${facts.surface}`, `Language: ${facts.language}`, `User agent: ${facts.userAgent}`, 'Recent errors in this window:'].join('\n')
  const lines = clientErrors().map(entry => `- ${new Date(entry.time).toISOString()} ${entry.text}${entry.code ? ` [${entry.code}]` : ''}`)
  const kept = []
  let size = head.length
  for (const line of [...lines].reverse()) {
    if (size + line.length + 1 > START_REPORT_MAX) break
    kept.unshift(line)
    size += line.length + 1
  }
  return [head, ...(kept.length > 0 ? kept : ['- none'])].join('\n').slice(0, START_REPORT_MAX)
}

export function clientFacts() {
  return {
    surface: globalThis.dsBotApp ? 'DS Bot Desktop' : window.dshDesktop ? 'DSH Desktop' : 'DSH Web',
    language: language(),
    userAgent: navigator.userAgent,
  }
}

// Short words for the provider-neutral failure codes of DSH's LLM layer.
export const FAILURES = {
  MISSING_CREDENTIAL: 'The model has no API key',
  INVALID_CREDENTIAL: 'The API key is not in the right format',
  AUTH: 'The API key was rejected',
  CONTENT_POLICY: 'The model service blocked the content',
  CONTENT_REFUSED: 'The model service refused the content',
  QUOTA: 'The account is out of quota',
  ACCOUNT_QUOTA: 'The account is out of quota',
  ACCOUNT_SIGN_IN_REQUIRED: 'The DeepSeek account needs a sign-in',
  ACCOUNT_SIGNED_OUT: 'The DeepSeek account is signed out',
  ACCOUNT_TOKEN_INVALID: 'The DeepSeek account sign-in has expired',
  RATE_LIMIT: 'Too many requests to the model',
  CONTEXT_WINDOW_EXCEEDED: 'The conversation is too long for the model',
  LOCAL_AGENT_SESSION_LOST: 'The local agent session could not be resumed',
  INVALID_REQUEST: 'The model service refused the request',
  SERVER: 'The model service failed',
  NO_ADAPTER: 'The model service this Bot is set to no longer exists',
  EMPTY_RESPONSE: 'The model returned an empty answer',
  STREAM_CLOSED: 'The model stopped partway through its answer',
  MALFORMED_RESPONSE: 'The model service sent an answer that could not be read',
  INVALID_RESPONSE: 'The model service sent an answer that could not be read',
  UNKNOWN: 'The model request failed',
  TIMEOUT: 'The model took too long to answer',
  TRANSPORT: 'Could not reach the model service',
  MODEL_SWITCH_COMPACTION_FAILED: "The conversation could not be compacted for the model switch",
  TURN_PAUSED_LOOP: 'Paused to prevent a repeating loop',
  TURN_PAUSED_SWITCH_LIMIT: 'Paused after repeated automatic part switches',
  // Muse: every account route that could take over a failing one has failed too.
  MUSE_PROVIDERS_EXHAUSTED: 'Every Muse model route is unavailable right now',
  SESSION: 'Its group conversation could not open',
  SESSION_RESET: 'Its group conversation could not open, so it starts a new one next time',
}

// The short words for a known code, or undefined.
export const knownFailure = code => (Object.hasOwn(FAILURES, code ?? '') ? t(FAILURES[code]) : undefined)

export function failureLabel(code, message) {
  return knownFailure(code) ?? (message || code || t('Unknown error'))
}

// GitHub refuses very long addresses; past this the diagnostics go by the clipboard.
const URL_LIMIT = 7000
export const WHAT_MAX = 2000
const PASTE_NOTE = 'DS Bot copied the diagnostics to the clipboard. Paste them here.'
const REST_NOTE = 'The recent errors do not fit in the link. DS Bot copied the diagnostics to the clipboard: paste them below this line.'

export function issueUrl(base, { what = '', diagnostics }) {
  const text = what.trim().slice(0, WHAT_MAX)
  const title = text.split('\n')[0].slice(0, 80)
  const build = body => `${base}?${new URLSearchParams({ template: 'bug.yml', ...(title ? { title } : {}), ...(text ? { what: text } : {}), diagnostics: body })}`
  const full = build(diagnostics)
  if (full.length <= URL_LIMIT) return { url: full, inline: true }
  // The versions table leads the report and stays short; only the errors make it
  // long, and a report that lost the versions is hard to act on.
  const facts = build(`${diagnostics.split('\n\n')[0]}\n\n${REST_NOTE}`)
  return { url: facts.length <= URL_LIMIT ? facts : build(PASTE_NOTE), inline: false }
}
